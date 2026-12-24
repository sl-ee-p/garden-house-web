// The light atlas, used by prep-model.mjs. Wide flat faces take their baked light from a
// texture, so they need no more triangles than their shape. A chart is a connected flat
// region of a soup; it gets a rectangle of the atlas whose outermost texels lie exactly on
// the region's edges, plus a gutter that repeats them. What is narrower than MIN_WIDTH (the
// flanks of grooves, the webs and soft edges of profiles) keeps its light per vertex.
const MIN_WIDTH = 0.018;
const MIN_AREA = 0.0015;
const GUTTER = 2;
const INSET = 0.0015; // samples on an edge are taken this far inside it

/** Sets the soup's tags to `tag | chart << 1` (chart 0: light per vertex) and returns the charts.
    Triangles with a vertex that `skip` picks stay out of them. */
export function chartsOf(s, first, texel, minWidth = MIN_WIDTH, minArea = MIN_AREA, skip = () => false) {
  const count = s.triangles, normals = [], p = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], areas = [];
  const parent = Array.from({ length: count }, (_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const flat = [];
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) s.p(s.tri[t * 3 + k], p[k]);
    const c = cross(sub(p[1], p[0]), sub(p[2], p[0])), l = Math.hypot(...c) || 1;
    const n = c.map((v) => v / l);
    normals.push(n); areas.push(l / 2);
    // bent normals belong to a rounded surface
    flat.push(![0, 1, 2].some((k) => skip(s.tri[t * 3 + k])) && [0, 1, 2].every((k) => dot(n, s.vnrm.slice(s.tri[t * 3 + k] * 3, s.tri[t * 3 + k] * 3 + 3)) > 0.999));
  }
  const edges = new Map();
  for (let t = 0; t < count; t++) for (let k = 0; k < 3; k++) {
    const e = s.edgeKey(s.tri[t * 3 + k], s.tri[t * 3 + (k + 1) % 3]);
    const o = edges.get(e);
    if (o === undefined) edges.set(e, t);
    else if (flat[t] && flat[o] && dot(normals[t], normals[o]) > 0.99995) parent[find(t)] = find(o);
  }
  const groups = new Map();
  for (let t = 0; t < count; t++) if (flat[t]) { const r = find(t); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(t); }
  const charts = [];
  for (const list of groups.values()) {
    // the mean of its triangles, by area: a sliver's own normal is off by enough to matter 2 m away
    const n = unit([0, 1, 2].map((k) => list.reduce((sum, t) => sum + normals[t][k] * areas[t], 0)));
    const axis = [0, 1, 2].find((k) => Math.abs(n[k]) > 1 - 1e-12); // (some boards lean by half a degree)
    const u = axis === 0 ? [0, 0, 1] : axis !== undefined ? [1, 0, 0] : unit(cross(Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], n));
    const v = axis === 1 ? [0, 0, 1] : axis !== undefined ? [0, 1, 0] : cross(n, u);
    const tris = [], min = [Infinity, Infinity], max = [-Infinity, -Infinity];
    let area = 0, plane = 0;
    for (const t of list) {
      area += areas[t];
      tris.push([0, 1, 2].map((k) => {
        s.p(s.tri[t * 3 + k], p[0]);
        const q = [dot(p[0], u), dot(p[0], v), dot(p[0], n)]; // the third: its height
        plane += q[2] * areas[t] / 3;
        for (let m = 0; m < 2; m++) { min[m] = Math.min(min[m], q[m]); max[m] = Math.max(max[m], q[m]); }
        return q;
      }));
    }
    const size = [max[0] - min[0], max[1] - min[1]];
    // the mean width counts, not the box: a thin frame round an opening is thin
    if (Math.min(...size) < minWidth || area < minArea || area / Math.max(...size) < minWidth * 0.8) continue;
    const id = first + charts.length;
    for (const t of list) s.tag[t] |= id << 1;
    charts.push({ id, n, u, v, plane: plane / area, min, max, tris, texel });
  }
  return charts;
}

/** Place the charts in a square of `size` texels; their texels grow until they fit. */
export function pack(charts, size) {
  for (let scale = 1; ; scale *= 1.04) {
    for (const c of charts) {
      const n = [0, 1].map((k) => Math.max(2, Math.ceil((c.max[k] - c.min[k]) / (c.texel * scale)) + 1));
      c.turned = n[1] > n[0]; // lie down
      c.cells = n;
      c.w = Math.max(...n); c.h = Math.min(...n);
    }
    const order = [...charts].sort((a, b) => b.h - a.h || b.w - a.w);
    const sky = [{ x: 0, y: 0, w: size }]; // skyline
    // the block that stays white, for vertices with light of their own
    const fit = (w, h) => {
      let best = null;
      for (let i = 0; i < sky.length; i++) {
        const x = sky[i].x;
        if (x + w > size) break;
        let y = 0;
        for (let j = i, left = w; left > 0; j++) { y = Math.max(y, sky[j].y); left -= sky[j].w; }
        if (y + h <= size && (!best || y < best.y)) best = { x, y };
      }
      if (!best) return null;
      const end = best.x + w, next = [];
      for (const s of sky) {
        const e = s.x + s.w;
        if (e <= best.x || s.x >= end) { next.push(s); continue; }
        if (s.x < best.x) next.push({ x: s.x, y: s.y, w: best.x - s.x });
        if (e > end) next.push({ x: end, y: s.y, w: e - end });
      }
      next.push({ x: best.x, y: best.y + h, w });
      sky.splice(0, sky.length, ...next.sort((a, b) => a.x - b.x));
      return best;
    };
    const white = fit(16, 16);
    let ok = true, used = 0;
    for (const c of order) {
      const at = fit(c.w + GUTTER * 2, c.h + GUTTER * 2);
      if (!at) { ok = false; break; }
      c.x = at.x + GUTTER; c.y = at.y + GUTTER; used += c.w * c.h;
    }
    if (ok) return { scale, used: used / size / size, white: [white.x + 8, white.y + 8] };
  }
}

/** Atlas position (in texels, centres at .5) of a point in space. */
export function place(c, p) {
  const f = [0, 1].map((k) => (dot(p, k ? c.v : c.u) - c.min[k]) / (c.max[k] - c.min[k]) * (c.cells[k] - 1));
  return c.turned ? [c.x + f[1] + 0.5, c.y + f[0] + 0.5] : [c.x + f[0] + 0.5, c.y + f[1] + 0.5];
}

/** The height of a triangle over q: a chart may be bent a little, and a point that lies half a
    millimetre inside the part gets no light at all. */
function heightAt(q, [a, b, c]) {
  const d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
  const f = ((q[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (q[1] - a[1])) / d;
  const g = ((b[0] - a[0]) * (q[1] - a[1]) - (q[0] - a[0]) * (b[1] - a[1])) / d;
  // (a sliver says little about the points beside it)
  return Math.min(Math.max(a[2] + f * (b[2] - a[2]) + g * (c[2] - a[2]), Math.min(a[2], b[2], c[2])), Math.max(a[2], b[2], c[2]));
}

/** The sample points of a chart: { x, y (texel), p, size }; texels off the face are left out. */
export function samples(c) {
  const out = [];
  const step = [0, 1].map((k) => (c.max[k] - c.min[k]) / (c.cells[k] - 1));
  const reach = Math.hypot(...step) * 1.1;
  for (let j = 0; j < c.cells[1]; j++) for (let i = 0; i < c.cells[0]; i++) {
    let q = [i, j].map((n, k) => Math.min(c.max[k] - INSET, Math.max(c.min[k] + INSET, c.min[k] + n * step[k])));
    const clear = Math.min(q[0] - c.min[0], c.max[0] - q[0], q[1] - c.min[1], c.max[1] - q[1]);
    let size = Math.min(Math.min(...step) * 0.6, clear * 1.6);
    let on = c.tris.find((t) => inside(q, t));
    if (!on) {
      let best = Infinity, at = null;
      for (const t of c.tris) for (let k = 0; k < 3; k++) {
        const e = nearest(q, t[k], t[(k + 1) % 3]), d = Math.hypot(e[0] - q[0], e[1] - q[1]);
        if (d < best) {
          best = d;
          on = t;
          const m = [0, 1].map((a) => (t[0][a] + t[1][a] + t[2][a]) / 3 - e[a]), l = Math.hypot(...m) || 1;
          at = [e[0] + m[0] / l * Math.min(INSET, l / 2), e[1] + m[1] / l * Math.min(INSET, l / 2)];
        }
      }
      if (best > reach) continue;
      q = at; size = INSET;
    }
    const height = heightAt(q, on);
    out.push({
      x: c.x + (c.turned ? j : i), y: c.y + (c.turned ? i : j), size,
      p: [0, 1, 2].map((k) => c.u[k] * q[0] + c.v[k] * q[1] + c.n[k] * height),
    });
  }
  return out;
}

/** Smooth out the noise of the bake inside each chart and keep its edges (contact shadows, the
    rim of a pool of light): a bilateral filter, `range` in stored units (0 to 1). */
export function smooth(tile, known, charts, size, range, passes = 2) {
  const R = 6, near = Array.from({ length: R * 2 + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * 3 ** 2)));
  for (const c of charts) for (let pass = 0; pass < passes; pass++) {
    const out = new Float32Array(c.w * c.h);
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) {
      const at = (c.y + y) * size + c.x + x, v = tile[at];
      if (!known[at]) continue;
      let sum = 0, total = 0;
      for (let b = Math.max(0, y - R); b <= Math.min(c.h - 1, y + R); b++) for (let a = Math.max(0, x - R); a <= Math.min(c.w - 1, x + R); a++) {
        const o = (c.y + b) * size + c.x + a;
        if (!known[o]) continue;
        const d = (tile[o] - v) / range, w = near[a - x + R] * near[b - y + R] * Math.exp(-d * d / 2);
        sum += tile[o] * w; total += w;
      }
      out[y * c.w + x] = sum / total;
    }
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) if (known[(c.y + y) * size + c.x + x]) tile[(c.y + y) * size + c.x + x] = out[y * c.w + x];
  }
}

/** Fill the texels that no sample reached: inside a chart from their neighbours
    (far from any sample: the chart's mean, which compresses to nothing), then the gutters. */
export function dilate(tile, known, charts, size) {
  for (const c of charts) {
    let mean = 0, count = 0;
    for (let y = c.y; y < c.y + c.h; y++) for (let x = c.x; x < c.x + c.w; x++) if (known[y * size + x]) { mean += tile[y * size + x]; count++; }
    for (let round = 0; round < 3; round++) {
      const found = [];
      for (let y = c.y; y < c.y + c.h; y++) for (let x = c.x; x < c.x + c.w; x++) {
        if (known[y * size + x]) continue;
        let sum = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const a = x + dx, b = y + dy;
          if (a < c.x || b < c.y || a >= c.x + c.w || b >= c.y + c.h || !known[b * size + a]) continue;
          sum += tile[b * size + a]; n++;
        }
        if (n) found.push([y * size + x, sum / n]);
      }
      for (const [i, v] of found) { tile[i] = v; known[i] = 1; }
    }
    for (let y = c.y; y < c.y + c.h; y++) for (let x = c.x; x < c.x + c.w; x++) if (!known[y * size + x]) tile[y * size + x] = mean / count;
    for (let y = c.y - GUTTER; y < c.y + c.h + GUTTER; y++) for (let x = c.x - GUTTER; x < c.x + c.w + GUTTER; x++) {
      const a = Math.min(c.x + c.w - 1, Math.max(c.x, x)), b = Math.min(c.y + c.h - 1, Math.max(c.y, y));
      if (a !== x || b !== y) tile[y * size + x] = tile[b * size + a];
    }
  }
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
function inside(q, [a, b, c]) {
  const side = (p, r) => (r[0] - p[0]) * (q[1] - p[1]) - (r[1] - p[1]) * (q[0] - p[0]);
  const x = side(a, b), y = side(b, c), z = side(c, a), e = 1e-9;
  return (x >= -e && y >= -e && z >= -e) || (x <= e && y <= e && z <= e);
}
function nearest(q, a, b) {
  const d = [b[0] - a[0], b[1] - a[1]], l = d[0] * d[0] + d[1] * d[1];
  const t = l ? Math.min(1, Math.max(0, ((q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1]) / l)) : 0;
  return [a[0] + d[0] * t, a[1] + d[1] * t];
}
