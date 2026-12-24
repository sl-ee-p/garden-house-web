// Builds the web model assets/model/sally.glb from the likeness of the house in prep/house.mjs.
//
//   node prep-model.mjs source/hardware.glb ../../assets/model/sally.glb
//
// (also writes sally-light-open.webp next to it; needs Blender 4.3)
//
// No construction data goes in: see prep/house.mjs. What it does, in order:
//  1. Takes the bars, boards and slabs of the house, in the materials that name the configurable
//     groups (structure, panel, glass, panel-inner for the inner skin of walls and roof, steel,
//     lining, base, ground), and the handle, lock and hinges of blender/hardware.py. The door
//     leaf goes into door-* meshes of its own, so the viewer can swing it open.
//  2. Repairs T-junctions and drops every triangle that no camera position can see. Gives the
//     boards a morph target without the central groove, for the brochure's "piano" finishes
//     (pitch 500 instead of 250).
//  3. Bakes light in Blender Cycles (blender/light.py): the sky's light, what the key
//     light sends back from the ground and the walls, the lamp inside the house; and here
//     (prep/bake.mjs) the key light's shadow. Twice: with the door shut and with it open.
//     Wide flat faces, the ground and the paved base keep it in an atlas (prep/atlas.mjs),
//     one grey WebP per state of the door with four tiles in it. Narrow faces keep it per
//     vertex (_BAKE, _OPEN) and are subdivided where it changes faster than their vertices
//     can follow; _PIANO is the same without the central groove.
//  4. Quantizes and meshopt-compresses the result.
// The viewer (viewer3d.js) reads the key light direction, the door hinge and the scales of
// the baked light from the scene's extras, so they stay in one place.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { quantize, meshopt } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';
import { Soup, clip, repair } from './prep/soup.mjs';
import { Baker } from './prep/bake.mjs';
import { chartsOf, pack, place, samples, smooth, dilate } from './prep/atlas.mjs';
import { BVH } from './prep/bvh.mjs';
import { house, HALF, HEIGHT, HINGE, HANDLE, PANES, COVERED, GROOVE, buried } from './prep/house.mjs';

const [hardware, out] = process.argv.slice(2);
const started = Date.now();
const log = (...a) => console.error(`[${((Date.now() - started) / 1000).toFixed(1)}s]`, ...a);

// ---------------------------------------------------------------- constants
// All in metres, in the space of prep/house.mjs (x right, y up, z towards the door side).
const CENTRE = [0, 0]; // x, z of the house's footprint centre
// Light. The key light stands front-left, so the door side is lit and the side
// wall next to it (in the default view) falls in shade.
const KEY = normalize([-0.412, 0.743, 0.527]);
const LAMP = { centre: [0, 2.25, CENTRE[1]], size: 0.4, samples: 4 }; // just under the roof beam
// Where the viewer's camera can be (viewer3d.js: orbit centre, distance limits, roof clamp).
const VIEWS = { centre: 1.144, near: 3.68, far: 12.3, roof: 2.467 };
// The inside view (viewer3d.js, PLACES): where the camera stands in the room, give or take SWAY.
const EYE = { at: [0, 1.5, -0.45], sway: 0.12 };
const DOOR_OPEN = Math.PI / 2; // how far the leaf turns
// Baked light is stored as sqrt(value / max); the sky's as sqrt(share of the open sky and ground).
const LAMP_MAX = 0.8;
const SUN_MAX = 0.12;
const ALBEDO = { structure: 0.8, panel: 0.75, 'panel-inner': 0.75, roof: 0.4, steel: 0.4, lining: 0.03, ground: 0.38 };
const SAMPLES = Number(process.env.SAMPLES || 512);
const ATLAS = 1024; // texels per tile, four tiles to the image
// metres per texel, by soup
const TEXEL = { panel: 0.013, 'door-panel': 0.01, structure: 0.008, 'door-structure': 0.0055, 'panel-inner': 0.02, base: 0.012, ground: 0.03, 'base-ground': 0.03 };
const GROUND = { x: [-4.2, 4.2], z: [-3.9, 5.7], cell: 0.3 };
// The paved base: slabs of 600 x 400 mm in half bond (the joints of sally-terrazza are about
// 390 mm apart), 5.5 slabs wide and 7 deep. Its top is at 0; the viewer draws the joints.
const BASE = { x: [-1.65, 1.65], z: [-1.25, 1.55], thick: 0.04, edge: 0.003, slab: [0.6, 0.4] };

const MATERIALS = {
  // name: [linear rgb, roughness, metalness]; the viewer refines these
  structure: [[0.9, 0.9, 0.88], 0.5, 0],
  panel: [[0.82, 0.8, 0.74], 0.55, 0],
  'panel-inner': [[0.75, 0.76, 0.76], 0.6, 0], // the inner skin: light grey, as in the interior photos
  glass: [[0.05, 0.08, 0.07], 0.05, 0],
  roof: [[0.35, 0.36, 0.37], 0.55, 0.2],
  lining: [[0.012, 0.012, 0.012], 0.85, 0], // the thin dark lines around the glass and the leaf
  ground: [[0, 0, 0], 1, 0],
  steel: [[0.5, 0.49, 0.46], 0.35, 0.9], // the lock cylinder
  base: [[0.38, 0.335, 0.265], 0.7, 0], // light travertine
};

// slow steps are kept in .cache/ and only done again when what goes into them changes
function cached(name, input, work) {
  const hash = createHash('sha1');
  for (const x of input) hash.update(ArrayBuffer.isView(x) ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength) : String(x));
  const file = path.join(import.meta.dirname, '.cache', `${name}-${hash.digest('hex').slice(0, 16)}`);
  if (existsSync(file)) { log(name, 'from the cache'); return readFileSync(file); }
  const result = work();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, result);
  return result;
}

// ---------------------------------------------------------------- the parts
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

// a node's triangles in world space
function triangles(node) {
  const mesh = node.getMesh();
  const m = node.getWorldMatrix();
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
  const tris = [];
  for (const prim of mesh.listPrimitives()) {
    const pos = prim.getAttribute('POSITION'), nor = prim.getAttribute('NORMAL'), idx = prim.getIndices().getArray();
    const corners = [];
    const p = [0, 0, 0], n = [0, 0, 0];
    for (let i = 0; i < pos.getCount(); i++) {
      pos.getElement(i, p); nor.getElement(i, n);
      const w = [0, 1, 2].map((r) => m[r] * p[0] + m[r + 4] * p[1] + m[r + 8] * p[2] + m[r + 12]);
      const wn = normalize([0, 1, 2].map((r) => m[r] * n[0] + m[r + 4] * n[1] + m[r + 8] * n[2]));
      corners.push([...w, ...wn]);
    }
    for (let t = 0; t < idx.length; t += 3) {
      const tri = [corners[idx[t]], corners[idx[t + 1]], corners[idx[t + 2]]];
      tris.push(det < 0 ? [tri[0], tri[2], tri[1]] : tri);
    }
  }
  return tris;
}

// parts: { name, group, door, tris: [[corner, corner, corner]] } with corner = [x, y, z, nx, ny, nz]
const regrouped = house(clip);
const houseBounds = { min: [-HALF.x, 0, -HALF.z], max: [HALF.x, HEIGHT, HALF.z] };
for (const node of (await io.read(hardware)).getRoot().listNodes()) {
  if (!node.getMesh()) continue;
  const [kind, name] = node.getName().split(':');
  regrouped.push({ name, group: node.getMesh().listPrimitives()[0].getMaterial().getName(), door: kind === 'door', tris: triangles(node) });
}
log('parts', regrouped.length, 'triangles', regrouped.reduce((s, p) => s + p.tris.length, 0));

function bounds(tris) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const t of tris) for (const c of t) for (let k = 0; k < 3; k++) { if (c[k] < min[k]) min[k] = c[k]; if (c[k] > max[k]) max[k] = c[k]; }
  return { min, max };
}

// Panels: split the inner skin from the outer one and prepare the morph without
// the central groove. Corners get four more numbers: the offset along the wall's
// outward normal that flattens the groove, and whether the corner lies near it.
const outward = (part) => {
  const b = bounds(part.tris);
  const size = b.max.map((v, k) => v - b.min[k]);
  const axis = size[0] < size[2] ? 0 : 2; // walls are thin along x or z
  const mid = (b.min[axis] + b.max[axis]) / 2;
  const sign = mid > (axis === 0 ? CENTRE[0] : CENTRE[1]) ? 1 : -1;
  return { axis, sign, mid, face: sign > 0 ? b.max[axis] : b.min[axis] };
};
// The walls run on a little behind the posts and the frames. Cut there (3 mm in from the edge of
// what covers them, see COVERED), the hidden stretch of a board can be dropped, and the visible
// one takes its light from outside the cover. [where, which way the board comes out]
let flattened = 0;
for (const part of [...regrouped]) {
  if (part.group === 'roof') {
    // the underside of the roof panels is the ceiling
    const under = part.tris.filter((t) => faceNormal(t)[1] < -0.3);
    part.tris = part.tris.filter((t) => !under.includes(t));
    regrouped.push({ ...part, group: 'panel-inner', tris: under });
    continue;
  }
  if (part.group !== 'panel') continue;
  const o = outward(part);
  const depth = (c) => (o.face - c[o.axis]) * o.sign;
  const inner = [];
  let outer = [];
  for (const t of part.tris) ((t[0][o.axis] + t[1][o.axis] + t[2][o.axis]) / 3 - o.mid) * o.sign < 0 ? inner.push(t) : outer.push(t);
  if (!part.door) {
    const b = bounds(part.tris), along = 2 - o.axis;
    const over = b.min[1] > 1.9 && b.min[1] < 2.1; // the board over the openings: its lower joint runs behind their frames
    for (const [at, way] of o.axis === 2 ? COVERED.x : COVERED.z) {
      const end = Math.min(at - b.min[along], b.max[along] - at);
      if (!(end > 1e-4 && (over || end < 0.06))) continue;
      // and once more a little way out, where the shade of the cover ends
      for (const cut of [at, at + way * 0.018]) outer = [...clip(outer, along, cut), ...clip(outer, along, cut, true)];
    }
  }
  // the groove's floor is the only surface 4 mm behind the face
  let g0 = Infinity, g1 = -Infinity;
  for (const t of outer) for (const c of t) if (Math.abs(depth(c) - GROOVE.depth) < 3e-4) { g0 = Math.min(g0, c[1]); g1 = Math.max(g1, c[1]); }
  part.tris = outer.map((t) => t.map((c) => {
    const d = depth(c);
    const inGroove = c[1] > g0 - GROOVE.fillet - 1e-4 && c[1] < g1 + GROOVE.fillet + 1e-4 && d < GROOVE.depth + 5e-4;
    const near = c[1] > g0 - 0.03 && c[1] < g1 + 0.03 && d < GROOVE.depth + 5e-4;
    if (inGroove && d > 1e-5) flattened++;
    return [...c, inGroove ? d * o.sign : 0, o.axis, o.sign, near ? 1 : 0];
  }));
  regrouped.push({ ...part, group: 'panel-inner', tris: inner });
}
log('groove corners flattened in the piano morph', flattened);

// Everything opaque, before anything is dropped: [x,y,z] per corner, and the same with
// the panels' grooves flattened.
const solid = [], solidPiano = [], solidGroup = []; // solidGroup: per triangle, [group, is it part of the leaf]
for (const part of regrouped) for (const t of part.tris) solidGroup.push([part.group, part.door]);
for (const part of regrouped) for (const t of part.tris) for (const c of t) {
  solid.push(c[0], c[1], c[2]);
  const flat = [c[0], c[1], c[2]];
  if (c.length > 6) flat[c[7]] += c[6];
  solidPiano.push(...flat);
}

// ---------------------------------------------------------------- soups
// extras per vertex: morph position delta (3), morph normal delta (3), flag (glass edge / near a groove)
const E = 7;
const soups = new Map();
const soup = (name) => { if (!soups.has(name)) soups.set(name, new Soup(E)); return soups.get(name); };
const partNames = [];
for (const part of regrouped) {
  const s = soup((part.door ? 'door-' : '') + part.group);
  const tag = partNames.push(part.name) - 1;
  for (const t of part.tris) {
    const v = t.map((c) => {
      const ext = new Array(E).fill(0);
      if (c.length > 6) {
        const [delta, axis, sign, near] = c.slice(6);
        ext[axis] = delta;
        if (delta) { ext[3] = -c[3]; ext[4] = -c[4]; ext[5] = -c[5]; ext[3 + axis] += sign; }
        ext[6] = near;
      }
      return s.add(c[0], c[1], c[2], c[3], c[4], c[5], ext);
    });
    s.triangle(v[0], v[1], v[2], tag);
  }
}

// Parts meet along edges that are not cut at the same places. Left alone they show as
// hairline cracks and streaks.
for (const [name, s] of soups) {
  const [cuts, dropped] = repair(s);
  if (cuts || dropped) log('repaired', name, 'T-junctions', cuts, 'zero-area triangles dropped', dropped, 'triangles', s.triangles);
}

// ---------------------------------------------------------------- drop what is never seen
// Ends of bars, backs of boards, the top of the roof. The viewer's camera only orbits the house
// from outside, never
// above the roof plane, so a triangle stays only if some of the VIEWS can see its front:
// with the door shut, with the door leaf taken away (for the faces it covers) or, for
// the leaf itself, on its own. The dropped triangles still take part in the bake as
// occluders, and the viewer lets the remaining faces cast shadows from both sides.
// What only shows once the door is open (the webs of the leaf's profiles, the rebate of
// its frame) goes into meshes of its own, open-*, which the viewer keeps hidden while
// the door is shut: lying a couple of millimetres under the visible skin and seen almost
// edge-on, those faces otherwise prick through it as dashes.
// The glazing units' dark edges hide the pocket behind them just as the gaskets hide the
// gap behind the leaf's lip: before both were counted, the bottoms of those slots passed as
// seen, edge-on, and were the last dashes on the stiles.
{
  const edges = (door) => PANES.filter((p) => door === undefined || p.door === door).flatMap(({ min: [x0, y0], max: [x1, y1], front, depth }) => {
    const ring = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    return ring.flatMap(([ax, ay], i) => {
      const [bx, by] = ring[(i + 1) % 4], b = front - depth;
      return [ax, ay, front, bx, by, front, bx, by, b, ax, ay, front, bx, by, b, ax, ay, b];
    });
  });
  const corners = (list) => new Float64Array(list.flatMap((p) => p.tris.flatMap((t) => t.flatMap((c) => c.slice(0, 3)))).concat(list.glazing));
  const only = (door) => Object.assign(regrouped.filter((p) => p.door === door), { glazing: edges(door) });
  const all = new BVH(new Float64Array(solid.concat(edges())));
  const noDoor = new BVH(corners(only(false)));
  const doorOnly = new BVH(corners(only(true)));
  // camera positions: the viewer keeps the camera between VIEWS.near and VIEWS.far from
  // the orbit centre, at least 2 degrees above it and under the roof plane
  const cameras = [];
  for (const r of [VIEWS.near, (VIEWS.near + VIEWS.far) / 2.6, VIEWS.far]) {
    const low = VIEWS.centre + r * Math.sin(2 * Math.PI / 180);
    for (let h = 0; h < 4; h++) {
      const y = low + (VIEWS.roof - low) * h / 3;
      const flat = Math.sqrt(Math.max(0.01, r * r - (y - VIEWS.centre) ** 2));
      for (let i = 0; i < 40; i++) {
        const phi = (i + (h % 2) / 2) / 40 * Math.PI * 2;
        cameras.push([CENTRE[0] + flat * Math.sin(phi), y, CENTRE[1] + flat * Math.cos(phi)]);
      }
    }
  }
  // and in the room, for the inside view
  const indoors = [];
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI * (3 - Math.sqrt(5)), r = EYE.sway * Math.sqrt((i + 0.5) / 12);
    indoors.push([EYE.at[0] + r * Math.cos(a), EYE.at[1] + EYE.sway * (i / 11 - 0.5), EYE.at[2] + r * Math.sin(a)]);
  }
  // A face only a few views catch through a slot or a hole is as good as hidden. The frames
  // of the door wall have more such slots than the rest: what they show for good is caught 60
  // times or more, the bottoms of their slots fewer than 25. The same goes for the ends of the
  // boards behind those frames.
  const enough = (name, z, n) => (z > 0.84 && (/structure|lining/.test(name) || Math.abs(n[0]) > 0.9) ? 25 : 8);
  const views = (bvh, o, n, need, from = cameras) => {
    let count = 0;
    for (const c of from) {
      const dx = c[0] - o[0], dy = c[1] - o[1], dz = c[2] - o[2];
      const l = Math.hypot(dx, dy, dz);
      if ((dx * n[0] + dy * n[1] + dz * n[2]) / l < 0.02) continue;
      if (bvh.cast(o[0], o[1], o[2], dx / l, dy / l, dz / l, l, true) === Infinity && ++count >= need) break;
    }
    return count;
  };
  // 0 never seen, 1 always, 2 only with the door open
  const look = () => Uint8Array.from([...soups].flatMap(([name, s]) => {
    const other = name.startsWith('door-') ? doorOnly : noDoor, result = [];
    const p = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < s.tri.length; i += 3) {
      for (let k = 0; k < 3; k++) s.p(s.tri[i + k], p[k]);
      const n = faceNormal(p);
      const c = [0, 1, 2].map((k) => (p[0][k] + p[1][k] + p[2][k]) / 3);
      const ENOUGH = enough(name, c[2], n);
      const points = [c];
      for (let j = 0; j < 3; j++) {
        points.push([0, 1, 2].map((k) => p[j][k] * 0.8 + c[k] * 0.2));
        points.push([0, 1, 2].map((k) => (p[j][k] + p[(j + 1) % 3][k]) * 0.45 + c[k] * 0.1));
      }
      const origins = points.map((q) => [0, 1, 2].map((k) => q[k] + n[k] * 4e-4));
      let seen = 0, open = 0;
      for (const o of origins) if ((seen += views(all, o, n, ENOUGH - seen)) >= ENOUGH) break;
      if (seen < ENOUGH && origins.some((o) => views(all, o, n, 6, indoors) >= 6)) seen = ENOUGH;
      if (seen < ENOUGH) for (const o of origins) if ((open += views(other, o, n, ENOUGH - seen - open)) >= ENOUGH - seen) break;
      if (seen + open < ENOUGH && origins.some((o) => views(other, o, n, 6, indoors) >= 6)) open = ENOUGH;
      result.push(seen >= ENOUGH ? 1 : seen + open >= ENOUGH ? 2 : 0);
    }
    return result;
  }));
  const input = [new Float64Array(cameras.flat()), new Float64Array(indoors.flat()), all.tri, look, enough, views];
  for (const [name, s] of soups) input.push(name, new Float64Array(s.pos), new Uint32Array(s.vpos), new Uint32Array(s.tri));
  const show = cached('visible', input, look);
  let at = 0;
  for (const s of soups.values()) {
    const tri = s.tri;
    s.tri = []; s.tag = [];
    // the tag now says when the triangle shows: 0 always, 1 only with the door open
    for (let i = 0; i < tri.length; i += 3) { const v = show[at++]; if (v) { s.tri.push(tri[i], tri[i + 1], tri[i + 2]); s.tag.push(v - 1); } }
  }
  const total = (v) => show.reduce((n, x) => n + (x === v), 0);
  log('visible triangles', total(1) + total(2), 'of which only with the door open', total(2), 'dropped', total(0));
}

// glazing units: the outer face, and the unit's edge all round (seen through the face at an angle)
for (const pane of PANES) {
  const s = soup((pane.door ? 'door-' : '') + 'glass');
  const [x0, y0] = pane.min, [x1, y1] = pane.max;
  const zf = pane.front, zb = pane.front - pane.depth;
  const quad = (corners, n, edge) => {
    const v = corners.map((c) => s.add(c[0], c[1], c[2], n[0], n[1], n[2], [0, 0, 0, 0, 0, 0, edge]));
    s.triangle(v[0], v[1], v[2]); s.triangle(v[0], v[2], v[3]);
  };
  quad([[x0, y0, zb], [x0, y0, zf], [x0, y1, zf], [x0, y1, zb]], [1, 0, 0], 1);
  quad([[x1, y0, zf], [x1, y0, zb], [x1, y1, zb], [x1, y1, zf]], [-1, 0, 0], 1);
  quad([[x0, y0, zb], [x1, y0, zb], [x1, y0, zf], [x0, y0, zf]], [0, 1, 0], 1);
  quad([[x0, y1, zf], [x1, y1, zf], [x1, y1, zb], [x0, y1, zb]], [0, -1, 0], 1);
  quad([[x0, y0, zf], [x1, y0, zf], [x1, y1, zf], [x0, y1, zf]], [0, 0, 1], 0);
}

// the ground, and the paved base with the ground around it
{
  const quad = (s, x0, x1, z0, z1, y) => {
    const v = [[x0, z0], [x0, z1], [x1, z1], [x1, z0]].map(([x, z]) => s.add(x, y, z, 0, 1, 0));
    s.triangle(v[0], v[1], v[2]); s.triangle(v[0], v[2], v[3]);
  };
  quad(soup('ground'), ...GROUND.x, ...GROUND.z, 0);
  const { x: [x0, x1], z: [z0, z1], thick, edge } = BASE;
  const top = soup('base');
  quad(top, x0 + edge, x1 - edge, z0 + edge, z1 - edge, 0);
  // the soft edge and the sides, corner by corner (outward normal n between corners a and b)
  const ring = [[x0, z1], [x1, z1], [x1, z0], [x0, z0]], out = [[0, 1], [1, 0], [0, -1], [-1, 0]];
  const inset = ([x, z]) => [x + (x === x0 ? edge : -edge), z + (z === z0 ? edge : -edge)];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % 4], [nx, nz] = out[i], [ia, ib] = [inset(a), inset(b)];
    const face = (p) => { const v = p.map(([[x, z], y, n]) => top.add(x, y, z, ...n)); top.triangle(v[0], v[1], v[2]); top.triangle(v[0], v[2], v[3]); };
    const up = [0, 1, 0], side = [nx, 0, nz];
    face([[a, -edge, side], [b, -edge, side], [ib, 0, up], [ia, 0, up]]);
    face([[a, -thick, side], [b, -thick, side], [b, -edge, side], [a, -edge, side]]);
  });
  const around = soup('base-ground');
  const gx = [GROUND.x[0], x0, x1, GROUND.x[1]], gz = [GROUND.z[0], z0, z1, GROUND.z[1]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) if (i !== 1 || j !== 1) quad(around, gx[i], gx[i + 1], gz[j], gz[j + 1], -thick);
}
for (const [name, s] of soups) log('soup', name, 'triangles', s.triangles, 'vertices', s.vertices);

// ---------------------------------------------------------------- charts
const triplets = (s, v) => { const p = s.vpos[v] * 3; return [s.pos[p], s.pos[p + 1], s.pos[p + 2]]; };
const normalAt = (s, v) => s.vnrm.slice(v * 3, v * 3 + 3);
const swung = ([x, y, z], about = [HINGE.x, HINGE.z]) => { // with the leaf, when the door opens
  const c = Math.cos(DOOR_OPEN), d = Math.sin(DOOR_OPEN), dx = x - about[0], dz = z - about[1];
  return [about[0] + dx * c + dz * d, y, about[1] - dx * d + dz * c];
};
const charts = [null];
for (const [name, s] of soups) {
  if (/glass/.test(name)) continue;
  const paving = /ground|^base$/.test(name);
  const groove = (v) => Math.hypot(s.vext[v * E], s.vext[v * E + 2]) > 5e-4; // moves in the piano morph, and its light changes with it
  for (const c of chartsOf(s, charts.length, TEXEL[name] || 0.01, paving ? 0.002 : undefined, paving ? 0 : undefined, groove)) charts.push({ ...c, soup: name });
}
const atlas = pack(charts.slice(1), ATLAS);
log('atlas', charts.length - 1, 'charts,', Math.round(atlas.used * 100) + '% used, texels', atlas.scale.toFixed(2), 'times the size asked for');

// ---------------------------------------------------------------- bake
const baseTris = (() => { const s = soups.get('base'); return s.tri.flatMap((v) => triplets(s, v)); })();
const solidOpen = solid.map((v, i) => i).filter((i) => i % 3 === 0).flatMap((i) => {
  const p = solid.slice(i, i + 3);
  return solidGroup[(i / 9) | 0][1] ? swung(p) : p;
});
const baker = new Baker(new Float64Array(solid), { lamp: LAMP, key: KEY });
const bakerPiano = new Baker(new Float64Array(solidPiano), { lamp: LAMP, key: KEY });
const encodeLamp = (v) => Math.sqrt(Math.min(1, v / LAMP_MAX));

// Estimates per vertex, to decide where a narrow face needs more of them:
// [ao, lamp (encoded), key, ao without the groove]
// A board's cut edge lies 3 mm under what covers it, in the dark; the light it hands to the
// visible face next to it is taken 1.5 mm outside the cover.
function uncovered(x, z) {
  if (Math.abs(z) > 0.84) for (const [at, way] of COVERED.x) if (Math.abs(x - at) < 0.004) return [at + way * 0.0045, z];
  if (Math.abs(x) > 1.25) for (const [at, way] of COVERED.z) if (Math.abs(z - at) < 0.004) return [x, at + way * 0.0045];
  return [x, z];
}
function refine(name, s, { minEdge, tolerance, rounds, keyWeight, dark = 0.1 }) {
  const values = new Map();
  const tmp = [0, 0, 0];
  const value = (v) => {
    let r = values.get(v);
    if (!r) {
      const p = s.vpos[v] * 3;
      const [x, z] = name === 'panel' ? uncovered(s.pos[p], s.pos[p + 2]) : [s.pos[p], s.pos[p + 2]];
      baker.bake(x, s.pos[p + 1], z, s.vnrm[v * 3], s.vnrm[v * 3 + 1], s.vnrm[v * 3 + 2], tmp);
      r = [tmp[0], encodeLamp(tmp[1]), tmp[2], tmp[0]];
      if (s.vext[v * E + 6] && /panel$/.test(name)) {
        const e = v * E;
        const n = normalize([s.vnrm[v * 3] + s.vext[e + 3], s.vnrm[v * 3 + 1] + s.vext[e + 4], s.vnrm[v * 3 + 2] + s.vext[e + 5]]);
        r[3] = bakerPiano.bake(x + s.vext[e], s.pos[p + 1] + s.vext[e + 1], z + s.vext[e + 2], n[0], n[1], n[2], tmp)[0];
      }
      values.set(v, r);
    }
    return r;
  };
  // An edge is cut where its values stray furthest from the straight line between its
  // ends (sampled along the edge), and the two halves are looked at again in the next
  // round. Edges between narrow strips (the fillets of the grooves) tolerate more.
  const fine = new Set();
  const a3 = [0, 0, 0], b3 = [0, 0, 0], c3 = [0, 0, 0];
  for (let round = 0; round < rounds; round++) {
    const width = new Map(); // edge -> the widest triangle on it, measured across the edge
    for (let i = 0; i < s.tri.length; i += 3) {
      s.p(s.tri[i], a3); s.p(s.tri[i + 1], b3); s.p(s.tri[i + 2], c3);
      const u = [b3[0] - a3[0], b3[1] - a3[1], b3[2] - a3[2]], v = [c3[0] - a3[0], c3[1] - a3[1], c3[2] - a3[2]];
      const area2 = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
      for (let k = 0; k < 3; k++) {
        const a = s.tri[i + k], b = s.tri[i + (k + 1) % 3];
        s.p(a, a3); s.p(b, b3);
        const w = area2 / Math.hypot(a3[0] - b3[0], a3[1] - b3[1], a3[2] - b3[2]);
        const edge = s.edgeKey(a, b);
        if (!(width.get(edge) >= w)) width.set(edge, w);
      }
    }
    const cuts = new Map();
    for (let i = 0; i < s.tri.length; i += 3) {
      if (s.tag[i / 3] > 1) continue; // its light is in the atlas
      for (let k = 0; k < 3; k++) {
        const a = s.tri[i + k], b = s.tri[i + (k + 1) % 3];
        const pair = a < b ? a * 67108864 + b : b * 67108864 + a;
        if (fine.has(pair)) continue;
        const edge = s.edgeKey(a, b);
        if (cuts.has(edge)) continue;
        s.p(a, a3); s.p(b, b3);
        const len = Math.hypot(a3[0] - b3[0], a3[1] - b3[1], a3[2] - b3[2]);
        const samples = Math.min(15, Math.floor(len / minEdge) - 1);
        if (samples < 1) { fine.add(pair); continue; }
        const va = value(a), vb = value(b);
        let worst = 0, at = 0, brightest = Math.max(va[0], vb[0], va[1], vb[1]);
        for (let j = 1; j <= samples; j++) {
          const t = j / (samples + 1), vm = value(s.between(a, b, t));
          const err = Math.max(
            Math.abs(vm[0] - (va[0] + (vb[0] - va[0]) * t)), Math.abs(vm[1] - (va[1] + (vb[1] - va[1]) * t)),
            Math.abs(vm[2] - (va[2] + (vb[2] - va[2]) * t)) * keyWeight, Math.abs(vm[3] - (va[3] + (vb[3] - va[3]) * t)),
          );
          if (err > worst) { worst = err; at = t; }
          brightest = Math.max(brightest, vm[0], vm[1]);
        }
        // nearly black all along (deep in a joint, behind a lip): nothing to resolve
        const allow = tolerance * Math.min(3, Math.max(1, Math.sqrt(0.004 / width.get(edge))));
        if (brightest < dark || worst <= allow) fine.add(pair);
        else cuts.set(edge, s.vpos[a] < s.vpos[b] ? at : 1 - at);
      }
    }
    if (!cuts.size) break;
    s.split(cuts);
    log(' ', name, 'round', round + 1, 'cuts', cuts.size, 'triangles', s.triangles);
  }
}

// what every scene has to light: points [x, y, z, nx, ny, nz, size] and where each value goes
const scenes = { shut: [], open: [], 'shut-low': [], 'open-low': [] };
const vertexLight = new Map(); // `${soup}:${vertex}` -> { shut, open }
const tiles = { shut: Array.from({ length: 4 }, () => new Float32Array(ATLAS * ATLAS)), open: Array.from({ length: 4 }, () => new Float32Array(ATLAS * ATLAS)) };
const known = new Uint8Array(ATLAS * ATLAS);
function light(p, n, size, { door = false, low = false, soft = false }, put) {
  scenes[low ? 'shut-low' : 'shut'].push({ p, n, size, soft, put: (v) => put('shut', v) });
  scenes[low ? 'open-low' : 'open'].push({ p: door ? swung(p) : p, n: door ? swung(n, [0, 0]) : n, size, soft, put: (v) => put('open', v) });
}
for (const [name, s] of soups) {
  if (/glass/.test(name)) continue;
  const before = s.triangles;
  if (!/ground|^base$/.test(name)) refine(name, s, /inner/.test(name) ? { minEdge: 0.08, tolerance: 0.15, rounds: 7, keyWeight: 0 }
    : { minEdge: 0.05, tolerance: name === 'panel' ? 0.17 : 0.13, rounds: 8, keyWeight: 0.4 });
  const where = { door: name.startsWith('door-'), soft: /inner/.test(name) };
  const done = new Set();
  s.tri.forEach((v, i) => {
    if (s.tag[(i / 3) | 0] > 1 || done.has(v)) return;
    done.add(v);
    const entry = {};
    vertexLight.set(`${name}:${v}`, entry);
    let [x, y, z] = triplets(s, v);
    if (name === 'panel') [x, z] = uncovered(x, z);
    const n = normalAt(s, v);
    light([x, y, z], n, 4e-4, where, (state, value) => { entry[state] = value; });
  });
  log('soup', name, 'triangles', before, '->', s.triangles, 'vertices with light of their own', done.size);
}
for (const c of charts.slice(1)) {
  const paving = /ground|^base$/.test(c.soup);
  const where = { door: c.soup.startsWith('door-'), soft: /inner/.test(c.soup), low: paving && (c.plane < -1e-6 || c.n[1] < 0.99) };
  for (const { x, y, p, size } of samples(c)) {
    if (c.soup === 'panel') [p[0], p[2]] = uncovered(p[0], p[2]);
    if (/^(structure|panel-inner)$/.test(c.soup) && buried(p)) continue; // (filled in from around it)
    const i = y * ATLAS + x;
    known[i] = 1;
    light(p, c.n, size, where, (state, value) => value.forEach((v, k) => { tiles[state][k][i] = v; }));
  }
}
{
  // a cone of directions around the key light: soft indoors, where the patch of sun through
  // the glass would otherwise be the hardest thing in the picture
  const keyOf = { shut: baker, open: new Baker(new Float64Array(solidOpen), { lamp: LAMP, key: KEY }) };
  keyOf['shut-low'] = new Baker(new Float64Array(solid.concat(baseTris)), { lamp: LAMP, key: KEY });
  keyOf['open-low'] = new Baker(new Float64Array(solidOpen.concat(baseTris)), { lamp: LAMP, key: KEY });
  const input = [readFileSync(path.join(import.meta.dirname, 'blender/light.py')), JSON.stringify([KEY, LAMP, ALBEDO, SAMPLES, BASE])];
  const files = new Map();
  const job = { key: KEY, lamp: LAMP, groundAlbedo: ALBEDO.ground, samples: SAMPLES, scenes: [] };
  for (const [name, points] of Object.entries(scenes)) {
    const spec = { name, ground: name.endsWith('-low') ? -BASE.thick : 0, points: `${name}.points`, out: `${name}.light`, solids: [] };
    files.set(spec.points, new Float32Array(points.flatMap(({ p, n, size }) => [...p, ...n, size])));
    const from = name.startsWith('open') ? solidOpen : solid;
    const groups = new Map();
    solidGroup.forEach(([group], t) => { if (!groups.has(group)) groups.set(group, []); for (let k = 0; k < 9; k++) groups.get(group).push(from[t * 9 + k]); });
    if (name.endsWith('-low')) groups.set('ground', baseTris);
    for (const [group, tris] of groups) {
      const file = `${name}-${group}.tris`;
      files.set(file, new Float32Array(tris));
      spec.solids.push({ file, albedo: ALBEDO[group] });
    }
    job.scenes.push(spec);
  }
  for (const [name, data] of files) input.push(name, data);
  const total = Object.values(scenes).reduce((n, list) => n + list.length, 0);
  log('points to light', total);
  const result = cached('light', input, () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sally-light-'));
    for (const [name, data] of files) writeFileSync(path.join(dir, name), data);
    writeFileSync(path.join(dir, 'job.json'), JSON.stringify(job));
    execFileSync('blender', ['-b', '--factory-startup', '--python-exit-code', '1', '-P', path.join(import.meta.dirname, 'blender/light.py'), '--', dir], { maxBuffer: 1 << 28 }).toString().split('\n').filter((line) => line.startsWith('LIGHT')).forEach((line) => log(line));
    const all = Buffer.concat(job.scenes.map((spec) => readFileSync(path.join(dir, spec.out))));
    rmSync(dir, { recursive: true });
    return all;
  });
  const values = new Float32Array(new Uint8Array(result).buffer);
  let at = 0;
  const peak = [0, 0];
  for (const [name, points] of Object.entries(scenes)) for (const { p, n, soft, put } of points) {
    const [sky, sun, lamp] = values.subarray(at, at + 3);
    at += 3;
    const open = (1 + n[1]) / 2 + ALBEDO.ground * (1 - n[1]) / 2; // the same normal with nothing around it
    peak[0] = Math.max(peak[0], sun); peak[1] = Math.max(peak[1], lamp * Math.PI);
    put([Math.sqrt(sky / open), encodeLamp(lamp * Math.PI), Math.sqrt(sun / SUN_MAX), keyOf[name].keySeen(...p, ...n, soft ? 0.09 : 0.03)].map((v) => Math.min(1, v)));
  }
  log('light done; highest bounce of the key light', peak[0].toFixed(3), 'highest lamp', peak[1].toFixed(2));
}

// the light atlas: four tiles (sky, lamp; key light sent back, key light) in one grey image. The
// one for the shut door goes into the model, so the two can never be out of step in a cache;
// the other is a file of its own, asked for when the door first opens
const images = {};
for (const [state, list] of Object.entries(tiles)) {
  const image = new Uint8Array(ATLAS * ATLAS * 4);
  list.forEach((tile, k) => {
    if (k < 3) smooth(tile, known, charts.slice(1), ATLAS, 0.035); // (the key light's shadow has no noise)
    dilate(tile, known.slice(), charts.slice(1), ATLAS);
    const [wx, wy] = atlas.white;
    for (let y = wy - 8; y < wy + 8; y++) tile.fill(1, y * ATLAS + wx - 8, y * ATLAS + wx + 8);
    for (let y = 0; y < ATLAS; y++) for (let x = 0; x < ATLAS; x++) image[(y + (k >> 1) * ATLAS) * ATLAS * 2 + x + (k & 1) * ATLAS] = Math.round(tile[y * ATLAS + x] * 255);
  });
  images[state] = await sharp(image, { raw: { width: ATLAS * 2, height: ATLAS * 2, channels: 1 } }).webp({ quality: 90, effort: 6 }).toBuffer();
  log('light atlas,', state, (images[state].length / 1024).toFixed(0), 'KB');
}

// The flattened groove of a piano board is part of the board's face: it takes the light of
// the face next to it.
function faceLight(name, s, v) {
  const e = v * E, p = triplets(s, v).map((x, k) => x + s.vext[e + k]);
  const n = normalize([0, 1, 2].map((k) => s.vnrm[v * 3 + k] + s.vext[e + 3 + k]));
  let best = null, nearest = Infinity;
  for (const c of charts.slice(1)) {
    if (c.soup !== name || c.n[0] * n[0] + c.n[1] * n[1] + c.n[2] * n[2] < 0.99) continue;
    const q = [c.u, c.v].map((a) => a[0] * p[0] + a[1] * p[1] + a[2] * p[2]);
    // (not from the face's rim, where the shade of the posts is)
    const inside = q.map((x, k) => Math.min(Math.max(c.max[k] - 0.025, (c.min[k] + c.max[k]) / 2), Math.max(Math.min(c.min[k] + 0.025, (c.min[k] + c.max[k]) / 2), x)));
    const d = Math.hypot(q[0] - inside[0], q[1] - inside[1], (c.n[0] * p[0] + c.n[1] * p[1] + c.n[2] * p[2] - c.plane) * 4);
    if (d < nearest) { nearest = d; best = place(c, [0, 1, 2].map((k) => c.u[k] * inside[0] + c.v[k] * inside[1] + c.n[k] * c.plane)); }
  }
  if (nearest > 0.08) return null;
  const x = Math.min(ATLAS - 2, best[0] - 0.5), y = Math.min(ATLAS - 2, best[1] - 0.5), a = Math.floor(x), b = Math.floor(y), fx = x - a, fy = y - b;
  return tiles.shut.map((t) => (t[b * ATLAS + a] * (1 - fx) + t[b * ATLAS + a + 1] * fx) * (1 - fy) + (t[(b + 1) * ATLAS + a] * (1 - fx) + t[(b + 1) * ATLAS + a + 1] * fx) * fy);
}

// ---------------------------------------------------------------- write
const doc = new Document();
doc.createBuffer();
const buffer = doc.getRoot().listBuffers()[0];
const scene = doc.createScene('sally');
const materials = {};
const materialOf = (name) => name.replace(/^door-|^base-/, '');
for (const [name, [rgb, rough, metal]] of Object.entries(MATERIALS)) {
  materials[name] = doc.createMaterial(name).setBaseColorFactor([...rgb, 1]).setRoughnessFactor(rough).setMetallicFactor(metal);
}
materials.glass.setAlphaMode('BLEND').setBaseColorFactor([...MATERIALS.glass[0], 0.35]);
materials.ground.setAlphaMode('BLEND').setBaseColorFactor([0, 0, 0, 0.5]);

const doorNode = doc.createNode('door');
scene.addChild(doorNode);
const handleNode = doc.createNode('handle');
doorNode.addChild(handleNode);

// The triangles of the levers: the connected pieces that fit in the lever's own box. Only told
// apart here, after the bake, which takes them where they rest.
function levers(s) {
  const parent = s.pos.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const at = s.tri.map((v) => s.vpos[v]);
  for (let i = 0; i < at.length; i += 3) { parent[find(at[i])] = find(at[i + 1]); parent[find(at[i + 1])] = find(at[i + 2]); }
  const other = new Set();
  for (const p of at) {
    const x = s.pos[p * 3] - HANDLE.x, y = s.pos[p * 3 + 1] - HANDLE.y;
    if (x < -HANDLE.half || x > HANDLE.reach + 0.002 || Math.abs(y) > HANDLE.half) other.add(find(p));
  }
  return at.filter((_, i) => i % 3 === 0).map((p) => !other.has(find(p)));
}

let total = 0;
for (const [soupName, s] of soups) for (const handle of soupName === 'door-structure' ? [false, true] : [false]) for (const open of [0, 1]) {
  const isLever = soupName === 'door-structure' ? levers(s) : null;
  const name = handle ? 'door-handle' : soupName;
  const wanted = (t) => (s.tag[t] & 1) === open && (!isLever || isLever[t] === handle);
  if (!s.tag.some((_, t) => wanted(t))) continue;
  const glazing = /glass/.test(name);
  const morph = /panel$/.test(name);
  // only the vertices that triangles use
  const remap = new Map();
  const pos = [], nor = [], bake = [], bakeOpen = [], piano = [], uv = [], dpos = [], dnor = [], idx = [];
  for (let i = 0; i < s.tri.length; i++) {
    const tag = s.tag[(i / 3) | 0];
    if (!wanted((i / 3) | 0)) continue;
    const v = s.tri[i], chart = charts[tag >> 1], key = v * 4096 + (tag >> 1);
    let id = remap.get(key);
    if (id === undefined) {
      id = remap.size; remap.set(key, id);
      const p = s.vpos[v] * 3, e = v * E;
      pos.push(s.pos[p], s.pos[p + 1], s.pos[p + 2]);
      nor.push(s.vnrm[v * 3], s.vnrm[v * 3 + 1], s.vnrm[v * 3 + 2]);
      // light per vertex, times what the atlas says: where one speaks, the other is white
      const own = vertexLight.get(`${soupName}:${v}`);
      const bytes = (list) => list.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255));
      if (glazing) bake.push(...bytes([1, 0, s.vext[e + 6], 1]));
      else {
        bake.push(...bytes(chart ? [1, 1, 1, 1] : own.shut));
        bakeOpen.push(...bytes(chart ? [1, 1, 1, 1] : own.open));
        uv.push(...(chart ? place(chart, triplets(s, v)) : atlas.white).map((x) => Math.round(x / ATLAS * 65535)));
      }
      if (morph) piano.push(...bytes(chart ? [1, 1, 1, 1] : (s.vext[e + 6] && faceLight(name, s, v)) || own.shut));
      if (morph) { dpos.push(s.vext[e], s.vext[e + 1], s.vext[e + 2]); dnor.push(s.vext[e + 3], s.vext[e + 4], s.vext[e + 5]); }
    }
    idx.push(id);
  }
  const acc = (type, array, normalized = false) => doc.createAccessor().setType(type).setArray(array).setNormalized(normalized).setBuffer(buffer);
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', acc('VEC3', new Float32Array(pos)))
    .setAttribute('NORMAL', acc('VEC3', new Float32Array(nor)))
    .setAttribute('_BAKE', acc('VEC4', new Uint8Array(bake), true))
    .setIndices(acc('SCALAR', remap.size > 65535 ? new Uint32Array(idx) : new Uint16Array(idx)))
    .setMaterial(materials[materialOf(soupName)]);
  if (!glazing) prim.setAttribute('_LIGHT', acc('VEC2', new Uint16Array(uv), true));
  // (the grooves of the walls outside hardly notice the door)
  if (!glazing && !morph) prim.setAttribute('_OPEN', acc('VEC4', new Uint8Array(bakeOpen), true));
  if (morph) {
    prim.setAttribute('_PIANO', acc('VEC4', new Uint8Array(piano), true));
    prim.addTarget(doc.createPrimitiveTarget('piano')
      .setAttribute('POSITION', acc('VEC3', new Float32Array(dpos)))
      .setAttribute('NORMAL', acc('VEC3', new Float32Array(dnor))));
  }
  const meshName = (open ? 'open-' : '') + name;
  const mesh = doc.createMesh(meshName).addPrimitive(prim);
  if (morph) mesh.setWeights([0]).setExtras({ targetNames: ['piano'] });
  const node = doc.createNode(meshName).setMesh(mesh);
  (handle ? handleNode : name.startsWith('door-') ? doorNode : scene).addChild(node);
  total += idx.length / 3;
  log('mesh', meshName, 'triangles', idx.length / 3, 'vertices', remap.size);
}
const openFile = out.replace(/\.glb$/, '-light-open.webp');
writeFileSync(openFile, images.open);

// the bounds are the whole CAD's, so the viewer frames the house as before whatever was dropped or added
scene.setExtras({
  bounds: houseBounds, keyLight: KEY, base: BASE, hinge: [HINGE.x, 0, HINGE.z], doorOpen: DOOR_OPEN, handle: [HANDLE.x, HANDLE.y], lampMax: LAMP_MAX, sunMax: SUN_MAX, eye: EYE.at, openLight: `${path.basename(openFile)}?v=${createHash('sha1').update(images.open).digest('hex').slice(0, 8)}`,
  panes: PANES.map((p) => ({ door: p.door, min: [...p.min, p.front], max: [...p.max, p.front] })),
});

await doc.transform(
  quantize({ quantizePosition: 14, quantizeNormal: 8 }),
  meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
);
// (a texture that no material uses is not written; the viewer replaces this material anyway)
doc.createExtension(EXTTextureWebP).setRequired(true);
materials.ground.setOcclusionTexture(doc.createTexture('light').setMimeType('image/webp').setImage(new Uint8Array(images.shut)));
await io.write(out, doc);
log('wrote', out, 'triangles', total);

// the whole house with nothing left out and nothing baked, for the rendered stills (blender/still.py)
{
  const plain = new Document(), sheet = plain.createScene('still'), data = plain.createBuffer();
  const lists = new Map();
  const add = (group, corners) => { if (!lists.has(group)) lists.set(group, [[], []]); for (const c of corners) { lists.get(group)[0].push(c[0], c[1], c[2]); lists.get(group)[1].push(c[3], c[4], c[5]); } };
  for (const part of regrouped) for (const t of part.tris) add(part.group, t);
  for (const { min: [x0, y0], max: [x1, y1], front } of PANES) add('glass', [[x0, y0], [x1, y0], [x1, y1], [x0, y0], [x1, y1], [x0, y1]].map((p) => [...p, front, 0, 0, 1]));
  const { tri, vpos, pos, vnrm } = soups.get('base');
  add('base', tri.map((v) => [...pos.slice(vpos[v] * 3, vpos[v] * 3 + 3), ...vnrm.slice(v * 3, v * 3 + 3)]));
  for (const [group, [p, n]] of lists) {
    const acc = (a) => plain.createAccessor().setType('VEC3').setArray(new Float32Array(a)).setBuffer(data);
    const prim = plain.createPrimitive().setAttribute('POSITION', acc(p)).setAttribute('NORMAL', acc(n)).setMaterial(plain.createMaterial(group));
    sheet.addChild(plain.createNode(group).setMesh(plain.createMesh(group).addPrimitive(prim)));
  }
  const file = path.join(import.meta.dirname, '.cache/still.glb');
  mkdirSync(path.dirname(file), { recursive: true });
  await io.write(file, plain);
  log('wrote', file);
}

function normalize(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
function faceNormal(t) {
  const a = [t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]], b = [t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]];
  return normalize([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]);
}
