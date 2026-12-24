// A small bounding-volume hierarchy over a triangle soup, for the occlusion and
// light bakes in prep-model.mjs. Median split, flat typed arrays, no dependencies.
const LEAF = 4;

export class BVH {
  /** @param {Float64Array} tri nine numbers per triangle (three corners) */
  constructor(tri) {
    const n = tri.length / 9;
    this.tri = tri;
    this.order = new Uint32Array(n);
    const centre = new Float64Array(n * 3);
    const box = new Float64Array(n * 6);
    for (let i = 0; i < n; i++) {
      this.order[i] = i;
      for (let k = 0; k < 3; k++) {
        const a = tri[i * 9 + k], b = tri[i * 9 + 3 + k], c = tri[i * 9 + 6 + k];
        box[i * 6 + k] = Math.min(a, b, c);
        box[i * 6 + 3 + k] = Math.max(a, b, c);
        centre[i * 3 + k] = (a + b + c) / 3;
      }
    }
    // node: min xyz, max xyz in `bounds`; left child or first triangle, count (0 = inner) in `links`
    this.bounds = new Float64Array(n * 2 * 6);
    this.links = new Uint32Array(n * 2 * 2);
    this.nodes = 0;
    const build = (start, end) => {
      const node = this.nodes++;
      const b = this.bounds, o = node * 6;
      for (let k = 0; k < 3; k++) { b[o + k] = Infinity; b[o + 3 + k] = -Infinity; }
      const cmin = [Infinity, Infinity, Infinity], cmax = [-Infinity, -Infinity, -Infinity];
      for (let i = start; i < end; i++) {
        const t = this.order[i];
        for (let k = 0; k < 3; k++) {
          if (box[t * 6 + k] < b[o + k]) b[o + k] = box[t * 6 + k];
          if (box[t * 6 + 3 + k] > b[o + 3 + k]) b[o + 3 + k] = box[t * 6 + 3 + k];
          const c = centre[t * 3 + k];
          if (c < cmin[k]) cmin[k] = c;
          if (c > cmax[k]) cmax[k] = c;
        }
      }
      const axis = [0, 1, 2].sort((p, q) => (cmax[q] - cmin[q]) - (cmax[p] - cmin[p]))[0];
      if (end - start <= LEAF || cmax[axis] - cmin[axis] < 1e-9) {
        this.links[node * 2] = start; this.links[node * 2 + 1] = end - start;
        return node;
      }
      const mid = (cmin[axis] + cmax[axis]) / 2;
      let i = start, j = end - 1;
      while (i <= j) {
        if (centre[this.order[i] * 3 + axis] < mid) i++;
        else { const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t; j--; }
      }
      if (i === start || i === end) i = (start + end) >> 1;
      build(start, i);
      this.links[node * 2] = build(i, end); // the left child is always node + 1
      this.links[node * 2 + 1] = 0;
      return node;
    };
    build(0, n);
    this.stack = new Uint32Array(128);
    this.hitTri = -1;
  }

  /** Distance to the closest hit along origin + t * dir for t in (0, tmax), or Infinity.
      With `any` the first hit found ends the search. The triangle is left in `hitTri`. */
  cast(ox, oy, oz, dx, dy, dz, tmax = Infinity, any = false) {
    const { bounds: b, links, tri, order, stack } = this;
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
    let best = tmax, sp = 0;
    this.hitTri = -1;
    stack[sp++] = 0;
    while (sp) {
      const node = stack[--sp], o = node * 6;
      let t0 = (b[o] - ox) * ix, t1 = (b[o + 3] - ox) * ix;
      let lo = t0 < t1 ? t0 : t1, hi = t0 < t1 ? t1 : t0;
      t0 = (b[o + 1] - oy) * iy; t1 = (b[o + 4] - oy) * iy;
      let a = t0 < t1 ? t0 : t1, c = t0 < t1 ? t1 : t0;
      if (a > lo) lo = a; if (c < hi) hi = c;
      t0 = (b[o + 2] - oz) * iz; t1 = (b[o + 5] - oz) * iz;
      a = t0 < t1 ? t0 : t1; c = t0 < t1 ? t1 : t0;
      if (a > lo) lo = a; if (c < hi) hi = c;
      if (hi < 0 || lo > hi || lo > best) continue;
      const count = links[node * 2 + 1];
      if (!count) { stack[sp++] = links[node * 2]; stack[sp++] = node + 1; continue; }
      const first = links[node * 2];
      for (let i = first; i < first + count; i++) {
        const t = order[i], p = t * 9;
        // Moller-Trumbore
        const e1x = tri[p + 3] - tri[p], e1y = tri[p + 4] - tri[p + 1], e1z = tri[p + 5] - tri[p + 2];
        const e2x = tri[p + 6] - tri[p], e2y = tri[p + 7] - tri[p + 1], e2z = tri[p + 8] - tri[p + 2];
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (det > -1e-14 && det < 1e-14) continue;
        const inv = 1 / det;
        const sx = ox - tri[p], sy = oy - tri[p + 1], sz = oz - tri[p + 2];
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (dist > 1e-7 && dist < best) {
          best = dist; this.hitTri = t;
          if (any) return best;
        }
      }
    }
    return this.hitTri < 0 ? Infinity : best;
  }
}
