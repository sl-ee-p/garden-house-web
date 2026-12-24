// The house as the site shows it: plain bars, boards and slabs, drawn here from scratch.
//
// This is a likeness, not the project. No construction data goes into it: profiles are solid
// bars, joints, fixings, drains and seals are left out, and the measurements are round numbers
// that are deliberately not the real ones. Keep it that way: everything in the web model can be
// downloaded and measured by anyone.
//
// All in metres: x right, y up, z towards the door side; the house stands around x = z = 0.
import { ShapeUtils, Vector2 } from 'three';

export const HALF = { x: 1.32, z: 0.905 }, HEIGHT = 2.55;
const POST = 0.12;
const WALL = { x: 1.31, z: 0.895, thick: 0.04 }; // outer faces
const FRAME = { back: 0.845, front: 0.9 }; // of the door's and the window's fixed frames
const LEAF = { x: [-0.098, 0.778], y: [0.018, 1.992], back: 0.856, front: 0.908, lip: 0.9025, bar: 0.09, body: 0.036 };
const MID = [0.725, 0.815]; // the door's middle rail
const WINDOW = { x: [-0.82, -0.535], y: [0.41, 2.035], bar: 0.075 };
const DOOR = { x: [-0.14, 0.82], top: 2.035, bar: 0.072 };
export const HINGE = { x: 0.786, z: 0.9082 }; // blender/hardware.py
export const HANDLE = { x: -0.05, y: 1.07, reach: 0.125, half: 0.016 };
const inset = 0.0012; // the glass is this much smaller than its opening
export const PANES = [
  { name: 'window', door: false, min: [WINDOW.x[0] + WINDOW.bar + inset, WINDOW.y[0] + WINDOW.bar + inset], max: [WINDOW.x[1] - WINDOW.bar - inset, WINDOW.y[1] - WINDOW.bar - inset], front: 0.8945, depth: 0.045 },
  { name: 'door', door: true, min: [LEAF.x[0] + LEAF.bar + inset, MID[1] + inset], max: [LEAF.x[1] - LEAF.bar - inset, LEAF.y[1] - LEAF.bar - inset], front: 0.903, depth: 0.045 },
];
// Where something covers the walls' faces: [3 mm behind its edge, which way the wall comes out]
export const COVERED = {
  x: [[-1.203, 1], [-0.817, -1], [-0.538, 1], [-0.137, -1], [0.817, 1], [1.203, -1]],
  z: [[-0.788, 1], [0.788, -1]],
};
// A board: 500 mm high, with a groove halfway up and a wider one along its top edge.
// [height, depth below the face, sharp corner]
export const GROOVE = { depth: 0.005, fillet: 0.011 };
const BOARD = 0.5, FIRST = 0.002;
const PROFILE = [[0, 0.008, true], [0, 0, true], [0.213, 0], [0.221, 0.005], [0.24, 0.005], [0.248, 0], [0.466, 0], [0.476, 0.008], [0.5, 0.008, true]];
const INNER = [[0, 0], [0.012, 0], [0.014, 0.004], [0.016, 0], [0.5, 0]];
const SOFT = 0.001;
// the ceiling falls towards the back
const SLOPE = 0.085, ceiling = 2.37;

// Every bar and slab as a box, for `buried`: [min, max, leaning]
const solids = [];
/** Whether a point on a face lies inside something else, where there is no light to take. */
export function buried([x, y, z]) {
  const e = 3e-4;
  for (const [lo, hi, leaning] of solids) {
    const h = leaning ? y - ceiling - SLOPE * z : y;
    if (x > lo[0] + e && x < hi[0] - e && h > lo[1] + e && h < hi[1] - e && z > lo[2] + e && z < hi[2] - e) return true;
  }
  // the walls; the grooves count as wall too: no texel is that small
  const ax = Math.abs(x), az = Math.abs(z);
  if (y < 0.003 || y > 2.5) return false;
  if (ax > WALL.x - WALL.thick + e && ax < WALL.x + e && az < HALF.z - POST + 0.01) return true;
  if (!(az > WALL.z - WALL.thick + e && az < WALL.z + e && ax < HALF.x - POST + 0.01)) return false;
  if (z < 0) return y < 2.21;
  const within = (a, [p, q]) => a > p + 0.01 && a < q - 0.01;
  return !(within(x, WINDOW.x) && within(y, WINDOW.y)) && !(within(x, DOOR.x) && y < DOOR.top - 0.01);
}

const at = { x: (t, u, v) => [t, u, v], y: (t, u, v) => [u, t, v], z: (t, u, v) => [u, v, t] };

/** Points and normals along an outline, with its corners softened. Outside is on the right. */
function outline(points, closed) {
  const n = points.length, runs = [];
  const edge = (i) => {
    const a = points[i], b = points[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return { d: [(b[0] - a[0]) / l, (b[1] - a[1]) / l], l };
  };
  const edges = Array.from({ length: closed ? n : n - 1 }, (_, i) => edge(i));
  const soft = (i) => {
    if (!closed && (i === 0 || i === n - 1)) return 0;
    if (points[i][2]) return 0;
    return Math.min(SOFT, edges[(i - 1 + n) % n].l / 3, edges[i % n].l / 3);
  };
  edges.forEach(({ d, l }, i) => {
    const a = points[i], normal = [d[1], -d[0]], s0 = soft(i), s1 = soft((i + 1) % n);
    runs.push({ a: [a[0] + d[0] * s0, a[1] + d[1] * s0], b: [a[0] + d[0] * (l - s1), a[1] + d[1] * (l - s1)], na: normal, nb: normal });
    if (s1) {
      const next = edges[(i + 1) % n], c = points[(i + 1) % n];
      runs.push({ a: runs.at(-1).b, b: [c[0] + next.d[0] * s1, c[1] + next.d[1] * s1], na: normal, nb: [next.d[1], -next.d[0]] });
    }
  });
  return runs;
}

const turnedOut = (a, b, c) => { // counterclockwise from outside
  const u = [0, 1, 2].map((k) => b[k] - a[k]), v = [0, 1, 2].map((k) => c[k] - a[k]);
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  return n[0] * (a[3] + b[3] + c[3]) + n[1] * (a[4] + b[4] + c[4]) + n[2] * (a[5] + b[5] + c[5]) < 0 ? [a, c, b] : [a, b, c];
};
const area = (points) => points.reduce((sum, p, i) => { const q = points[(i + 1) % points.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0);

/** Pull an outline along an axis: x takes [y, z], y takes [x, z], z takes [x, y]. */
function pull(axis, from, to, points, { closed = true, caps = closed } = {}) {
  const tris = [], place = at[axis];
  const runs = outline(closed && area(points) < 0 ? [...points].reverse() : points, closed);
  const corner = (t, p, n) => [...place(t, p[0], p[1]), ...place(0, n[0], n[1])];
  const add = (a, b, c) => tris.push(turnedOut(a, b, c));
  for (const { a, b, na, nb } of runs) {
    const q = [corner(from, a, na), corner(from, b, nb), corner(to, b, nb), corner(to, a, na)];
    add(q[0], q[1], q[2]); add(q[0], q[2], q[3]);
  }
  if (caps) {
    const ring = runs.map((r) => r.a), faces = ShapeUtils.triangulateShape(ring.map((p) => new Vector2(p[0], p[1])), []);
    for (const [t, way] of [[from, -1], [to, 1]]) for (const f of faces) {
      const n = place(way * Math.sign(to - from), 0, 0);
      add(...f.map((i) => [...place(t, ring[i][0], ring[i][1]), ...n]));
    }
  }
  return tris;
}
/** A frame in one piece round a rectangle; its outline is [how far in from the edge, z]. */
function ring([x0, x1], [y0, y1], points) {
  const tris = [];
  for (const { a, b, na, nb } of outline(area(points) < 0 ? [...points].reverse() : points, true)) {
    for (const [corner, normal] of [
      [(w, end) => [x0 + w, end ? y1 - w : y0 + w], (n) => [n, 0]], [(w, end) => [x1 - w, end ? y1 - w : y0 + w], (n) => [-n, 0]],
      [(w, end) => [end ? x1 - w : x0 + w, y0 + w], (n) => [0, n]], [(w, end) => [end ? x1 - w : x0 + w, y1 - w], (n) => [0, -n]],
    ]) {
      const at = (p, n, end) => [...corner(p[0], end), p[1], ...normal(n[0]), n[1]];
      const q = [at(a, na, 0), at(b, nb, 0), at(b, nb, 1), at(a, na, 1)];
      tris.push(turnedOut(q[0], q[1], q[2]), turnedOut(q[0], q[2], q[3]));
    }
  }
  return tris;
}
const rect = (u0, v0, u1, v1) => [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
function bar(axis, from, to, u, v, leaning = false) {
  const ends = [at[axis](from, u[0], v[0]), at[axis](to, u[1], v[1])];
  solids.push([0, 1].map((k) => ends[0].map((a, i) => Math[k ? 'max' : 'min'](a, ends[1][i]))).concat(leaning));
  const tris = pull(axis, from, to, rect(u[0], v[0], u[1], v[1]));
  return leaning ? lean(tris) : tris;
}

/** Lean along z with the ceiling. */
const lean = (tris) => tris.map((t) => t.map(([x, y, z, nx, ny, nz]) => {
  const m = nz - SLOPE * ny, l = Math.hypot(nx, ny, m);
  return [x, y + ceiling + SLOPE * z, z, nx / l, ny / l, m / l];
}));

/** One board of a wall: axis it runs along, from, to, which row, outward side, face, limits in height. */
function board(axis, from, to, row, side, face, thick = WALL.thick) {
  const y0 = FIRST + row * BOARD;
  // traversed upwards, outside must be on the right: [y, out] for x, [out, y] for z
  const points = (list, depth, way) => {
    const p = list.map(([y, d, sharp]) => { const out = side * (face - depth - way * d); return axis === 'x' ? [y0 + y, out, sharp] : [out, y0 + y, sharp]; });
    const up = axis === 'x' ? side * way < 0 : side * way > 0;
    return up ? p : p.reverse();
  };
  return [
    ...pull(axis, from, to, points(PROFILE, 0, 1), { closed: false }),
    ...pull(axis, from, to, points(INNER, thick, -1), { closed: false }),
  ];
}

/** `clip(tris, axis, at, below)`, from soup.mjs, keeps one side of a plane. */
export function house(clip) {
  const parts = [];
  const put = (group, tris, door = false) => parts.push({ name: `${group}-${parts.length}`, group, door, tris, keep: true });
  const between = (tris, y0, y1) => clip(clip(tris, 1, y0), 1, y1, true);
  const X = HALF.x, Z = HALF.z, px = X - POST, pz = Z - POST;

  // posts, bottom rails, top band
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) put('structure', bar('y', 0, HEIGHT, [sx * px, sx * X].sort((a, b) => a - b), [sz * pz, sz * Z].sort((a, b) => a - b)));
  for (const s of [-1, 1]) {
    const x = (a, b) => [s * a, s * b].sort((p, q) => p - q);
    put('structure', bar('z', -pz, pz, x(1.262, 1.317), [0, 0.05]));
    put('structure', bar('z', -pz, pz, x(1.225, 1.317), [2.495, HEIGHT]));
    put('structure', bar('z', -pz, pz, x(px, 1.268), [-0.024, 0.03], true));
  }
  put('structure', bar('x', -px, px, [0, 0.05], [-0.902, -0.853]));
  put('structure', bar('x', -px, DOOR.x[0], [0, 0.05], [0.853, 0.902]));
  put('structure', bar('x', DOOR.x[1], px, [0, 0.05], [0.853, 0.902]));
  put('structure', bar('x', DOOR.x[0] + DOOR.bar, DOOR.x[1] - DOOR.bar, [0, 0.013], [0.85, 0.898])); // threshold
  put('structure', bar('x', -px, px, [2.495, HEIGHT], [0.77, 0.902]));
  put('structure', bar('x', -px, px, [2.366, 2.495], [0.79, 0.857]));
  // the band at the back, and the step under the ceiling behind it
  put('structure', bar('x', -px, px, [2.165, HEIGHT], [-0.902, -0.89]));
  put('structure', bar('x', -px, px, [2.205, 2.4], [-0.89, -0.835]));
  put('structure', bar('x', -px, px, [2.288, 2.4], [-0.835, -pz]));
  // roof slab and the bar under it
  put('roof', bar('x', -1.275, 1.275, [0, 0.04], [-0.84, 0.85], true));
  put('structure', bar('x', -px, px, [-0.028, 0.02], [-0.03, 0.045], true));

  // walls
  for (let row = 0; row < 5; row++) {
    for (const s of [-1, 1]) put('panel', board('z', -pz - 0.01, pz + 0.01, row, s, WALL.x));
    const back = board('x', -px - 0.01, px + 0.01, row, -1, WALL.z);
    put('panel', row === 4 ? between(back, 0, 2.21) : back);
    for (const [x0, x1] of [[-px - 0.01, WINDOW.x[0] + 0.01], [WINDOW.x[1] - 0.01, DOOR.x[0] + 0.01], [DOOR.x[1] - 0.01, px + 0.01]]) put('panel', board('x', x0, x1, row, 1, WALL.z));
  }
  put('panel', between(board('x', WINDOW.x[0] + 0.01, WINDOW.x[1] - 0.01, 0, 1, WALL.z), 0, WINDOW.y[0] + 0.01));
  for (const [[x0, x1], y] of [[WINDOW.x, WINDOW.y[1]], [DOOR.x, DOOR.top]]) put('panel', between(board('x', x0 + 0.01, x1 - 0.01, 4, 1, WALL.z), y - 0.01, 3));

  // the two fixed frames
  const depth = [FRAME.back, FRAME.front];
  put('structure', ring(WINDOW.x, WINDOW.y, rect(0, depth[0], WINDOW.bar, depth[1])));
  put('structure', clip(ring(DOOR.x, [-0.2, DOOR.top], rect(0, depth[0], DOOR.bar, depth[1])), 1, 0));

  // the leaf: its lip closes on the frame
  const [x0, x1] = LEAF.x, [y0] = LEAF.y, { back, front, lip, bar: w, body: b } = LEAF;
  put('structure', ring(LEAF.x, LEAF.y, [[0, lip], [0, front], [w, front], [w, back], [b, back], [b, lip]]), true);
  put('structure', bar('x', x0 + w, x1 - w, MID, [back, front]), true);
  for (const row of [0, 1]) put('panel', between(board('x', x0 + w - 0.01, x1 - w + 0.01, row, 1, lip), y0 + w - 0.01, MID[0] + 0.01), true);
  return parts;
}
