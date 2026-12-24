// Light baked into the vertices by prep-model.mjs, so the viewer needs no
// ambient-occlusion pass and no extra lights:
//   ao    how much of the sky and the ground a point sees (the ground counts as open as
//         it is itself, so the paving in the house's shadow or inside it is dark), plus
//         the daylight that the surfaces around it bounce back,
//   lamp  light from the lamp inside the house, direct plus what the room bounces back,
//         so the night view glows through the glass and spills onto the ground,
//   key   whether the point sees the key light (sun by day, moon by night); only used by
//         the viewer's low-power tier, which has no shadow map.
// Glass is not an occluder for any of them.
import { BVH } from './bvh.mjs';

const RAYS = 128;
const OFFSET = 4e-4; // start rays 0.4 mm off the surface
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

// cosine-weighted directions around +z; the same pattern for every point, so that
// neighbouring vertices differ by what they see and not by sampling noise
const PATTERN = new Float64Array(RAYS * 3);
for (let i = 0; i < RAYS; i++) {
  const r = Math.sqrt((i + 0.5) / RAYS), phi = i * GOLDEN;
  PATTERN[i * 3] = r * Math.cos(phi); PATTERN[i * 3 + 1] = r * Math.sin(phi); PATTERN[i * 3 + 2] = Math.sqrt(1 - r * r);
}

export class Baker {
  /**
   * @param {Float64Array} triangles opaque occluders, nine numbers each
   * @param {object} o  lamp: { centre, size, samples }, key: unit vector towards the key light
   */
  constructor(triangles, { lamp, key, keySpread = 0.035, bounce = 0.6 }) {
    this.bvh = new BVH(triangles);
    this.tri = triangles;
    this.key = key;
    this.bounce = bounce;
    // lamp: a square panel under the roof, facing down
    this.lamp = [];
    const n = lamp.samples;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      this.lamp.push(lamp.centre[0] + ((i + 0.5) / n - 0.5) * lamp.size, lamp.centre[1], lamp.centre[2] + ((j + 0.5) / n - 0.5) * lamp.size);
    }
    // a small cone of directions around the key light for a soft edge
    this.keyDirs = [];
    const [kx, ky, kz] = key;
    const ax = Math.abs(ky) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const t = norm(cross(ax, key)), b = cross(key, t);
    for (let i = 0; i < 12; i++) {
      const r = keySpread * Math.sqrt((i + 0.5) / 12), phi = i * GOLDEN;
      this.keyDirs.push(norm([kx + (t[0] * Math.cos(phi) + b[0] * Math.sin(phi)) * r, ky + (t[1] * Math.cos(phi) + b[1] * Math.sin(phi)) * r, kz + (t[2] * Math.cos(phi) + b[2] * Math.sin(phi)) * r]));
    }
    this.cache = new Map();
    this.sky = new Map();
    this.bounceSky = new Map();
    // daylight keeps bouncing between light surfaces (a room behind glass is not black):
    // the first bounce, carried on as a geometric series
    this.daylight = bounce / (1 - bounce);
    this.rays = 0;
  }

  /** Direct light from the lamp on a point with normal n (arbitrary units: 1 = facing the lamp from 1 m). */
  lampDirect(px, py, pz, nx, ny, nz) {
    const L = this.lamp, count = L.length / 3;
    let sum = 0;
    const ox = px + nx * OFFSET, oy = py + ny * OFFSET, oz = pz + nz * OFFSET;
    for (let i = 0; i < count; i++) {
      let dx = L[i * 3] - ox, dy = L[i * 3 + 1] - oy, dz = L[i * 3 + 2] - oz;
      const r = Math.hypot(dx, dy, dz);
      dx /= r; dy /= r; dz /= r;
      const cosSurface = nx * dx + ny * dy + nz * dz;
      if (cosSurface <= 0 || dy <= 0) continue; // the panel only shines down
      this.rays++;
      if (this.bvh.cast(ox, oy, oz, dx, dy, dz, r, true) < Infinity) continue;
      sum += cosSurface * dy / Math.max(r * r, 0.09);
    }
    return sum / count;
  }

  /** How much of the key light a point sees; `spread` is the softness of its edge (radians). */
  keySeen(px, py, pz, nx, ny, nz, spread) {
    const [kx, ky, kz] = this.key;
    if (nx * kx + ny * ky + nz * kz <= 0) return 0;
    const t = norm(cross([0, 1, 0], this.key)), b = cross(this.key, t), rays = spread > 0.05 ? 48 : 16;
    let seen = 0;
    for (let i = 0; i < rays; i++) {
      const r = spread * Math.sqrt((i + 0.5) / rays), phi = i * GOLDEN, c = Math.cos(phi) * r, s = Math.sin(phi) * r;
      const d = norm([kx + t[0] * c + b[0] * s, ky + t[1] * c + b[1] * s, kz + t[2] * c + b[2] * s]);
      if (this.bvh.cast(px + nx * OFFSET, py + ny * OFFSET, pz + nz * OFFSET, d[0], d[1], d[2], Infinity, true) === Infinity) seen++;
    }
    return seen / rays;
  }

  // lamp light on whatever a bounce ray hits, cached on a 6 cm grid per facing
  lampAt(px, py, pz, nx, ny, nz) {
    const axis = Math.abs(nx) > Math.abs(ny) ? (Math.abs(nx) > Math.abs(nz) ? 0 : 2) : (Math.abs(ny) > Math.abs(nz) ? 1 : 2);
    const facing = axis * 2 + ([nx, ny, nz][axis] > 0 ? 1 : 0);
    const key = ((Math.floor((px + 8) / 0.06) * 512 + Math.floor((py + 1) / 0.06)) * 512 + Math.floor((pz + 8) / 0.06)) * 8 + facing;
    let v = this.cache.get(key);
    if (v === undefined) {
      v = this.lampDirect(px, py, pz, nx, ny, nz);
      this.cache.set(key, v);
    }
    return v;
  }

  // how much sky a surface that a ray hit sees itself (cached like lampAt): what it bounces back
  skyAt(px, py, pz, nx, ny, nz) {
    const axis = Math.abs(nx) > Math.abs(ny) ? (Math.abs(nx) > Math.abs(nz) ? 0 : 2) : (Math.abs(ny) > Math.abs(nz) ? 1 : 2);
    const sign = [nx, ny, nz][axis] > 0 ? 1 : -1;
    const key = ((Math.floor((px + 8) / 0.06) * 512 + Math.floor((py + 1) / 0.06)) * 512 + Math.floor((pz + 8) / 0.06)) * 8 + axis * 2 + (sign > 0 ? 1 : 0);
    let v = this.bounceSky.get(key);
    if (v === undefined) {
      // rays around the facing axis (the pattern is around +z)
      const ox = px + nx * OFFSET, oy = py + ny * OFFSET, oz = pz + nz * OFFSET;
      let open = 0;
      for (let i = 0; i < RAYS; i += 4) {
        const a = PATTERN[i * 3], b = PATTERN[i * 3 + 1], c = PATTERN[i * 3 + 2] * sign;
        const d = axis === 0 ? [c, a, b] : axis === 1 ? [a, c, b] : [a, b, c];
        if (d[1] < 0 && oy > 0) {
          const g = -oy / d[1];
          if (this.bvh.cast(ox, oy, oz, d[0], d[1], d[2], g, true) === Infinity) open += this.groundSky(ox + d[0] * g, oz + d[2] * g);
        } else if (this.bvh.cast(ox, oy, oz, d[0], d[1], d[2], Infinity, true) === Infinity) open++;
      }
      this.rays += RAYS / 4;
      v = open / (RAYS / 4);
      this.bounceSky.set(key, v);
    }
    return v;
  }

  // how much sky a point of the ground sees, cached on an 8 cm grid
  groundSky(x, z) {
    const key = Math.floor((x + 64) / 0.08) * 4096 + Math.floor((z + 64) / 0.08);
    let v = this.sky.get(key);
    if (v === undefined) {
      let open = 0;
      for (let i = 0; i < RAYS; i += 2) {
        if (this.bvh.cast(x, OFFSET, z, PATTERN[i * 3], PATTERN[i * 3 + 2], PATTERN[i * 3 + 1], Infinity, true) === Infinity) open++;
      }
      this.rays += RAYS / 2;
      v = open / (RAYS / 2);
      this.sky.set(key, v);
    }
    return v;
  }

  /** @returns {number[]} [ao, lamp, key] for a point p with unit normal n */
  bake(px, py, pz, nx, ny, nz, out = [0, 0, 0]) {
    const bvh = this.bvh, tri = this.tri;
    const ox = px + nx * OFFSET, oy = py + ny * OFFSET, oz = pz + nz * OFFSET;
    // tangent frame
    let tx, ty, tz;
    if (Math.abs(ny) < 0.9) { const l = Math.hypot(nz, nx); tx = nz / l; ty = 0; tz = -nx / l; } else { const l = Math.hypot(ny, nz); tx = 0; ty = -nz / l; tz = ny / l; }
    const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
    let open = 0, bounced = 0;
    for (let i = 0; i < RAYS; i++) {
      const a = PATTERN[i * 3], b = PATTERN[i * 3 + 1], c = PATTERN[i * 3 + 2];
      const dx = tx * a + bx * b + nx * c, dy = ty * a + by * b + ny * c, dz = tz * a + bz * b + nz * c;
      const ground = dy < -1e-6 && oy > 0 ? -oy / dy : Infinity;
      const t = bvh.cast(ox, oy, oz, dx, dy, dz, ground, false);
      if (t < Infinity) {
        const h = bvh.hitTri * 9;
        // geometric normal of the hit triangle, turned towards the ray
        const e1x = tri[h + 3] - tri[h], e1y = tri[h + 4] - tri[h + 1], e1z = tri[h + 5] - tri[h + 2];
        const e2x = tri[h + 6] - tri[h], e2y = tri[h + 7] - tri[h + 1], e2z = tri[h + 8] - tri[h + 2];
        let gx = e1y * e2z - e1z * e2y, gy = e1z * e2x - e1x * e2z, gz = e1x * e2y - e1y * e2x;
        const l = Math.hypot(gx, gy, gz) || 1, s = (gx * dx + gy * dy + gz * dz) > 0 ? -1 / l : 1 / l;
        gx *= s; gy *= s; gz *= s;
        bounced += this.lampAt(ox + dx * t, oy + dy * t, oz + dz * t, gx, gy, gz);
        // only from across a room: a crease or a rebate has nothing bright next to it
        if (t > 0.25) open += this.skyAt(ox + dx * t, oy + dy * t, oz + dz * t, gx, gy, gz) * this.daylight;
      } else if (ground < Infinity) {
        open += this.groundSky(ox + dx * ground, oz + dz * ground);
        bounced += 0.5 * this.lampAt(ox + dx * ground, 0, oz + dz * ground, 0, 1, 0);
      } else open += 1;
    }
    this.rays += RAYS;
    out[0] = open / RAYS;
    // the room keeps bouncing the light around: a geometric series on the first bounce
    out[1] = this.lampDirect(px, py, pz, nx, ny, nz) + bounced / RAYS * this.bounce / (1 - this.bounce * 0.75);
    let seen = 0;
    if (nx * this.key[0] + ny * this.key[1] + nz * this.key[2] > 0) {
      for (const d of this.keyDirs) if (bvh.cast(ox, oy, oz, d[0], d[1], d[2], Infinity, true) === Infinity) seen++;
      this.rays += this.keyDirs.length;
    }
    out[2] = seen / this.keyDirs.length;
    return out;
  }
}

function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm(a) { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; }
