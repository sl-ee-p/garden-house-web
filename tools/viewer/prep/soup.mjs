// Triangle soups with welded positions, used by prep-model.mjs. A soup keeps
// positions (welded on a 0.01 mm grid), vertices (a position plus a normal and
// optional extra values that are interpolated when an edge is split) and
// triangles. Edges are identified by their two positions, so every triangle
// that touches an edge is split with it and no T-junctions appear.
const GRID = 1e5; // 0.01 mm

export class Soup {
  constructor(extras = 0) {
    this.extras = extras;
    this.pos = []; // xyz per position
    this.posKey = new Map();
    this.vpos = []; // position index per vertex
    this.vnrm = []; // xyz per vertex
    this.vext = []; // `extras` numbers per vertex
    this.vertKey = new Map();
    this.tri = []; // three vertices per triangle
    this.tag = []; // one number per triangle (kept through splits)
  }

  position(x, y, z) {
    const key = `${Math.round(x * GRID)},${Math.round(y * GRID)},${Math.round(z * GRID)}`;
    let id = this.posKey.get(key);
    if (id === undefined) {
      id = this.pos.length / 3;
      this.posKey.set(key, id);
      this.pos.push(x, y, z);
    }
    return id;
  }

  vertex(p, nx, ny, nz, ext = null) {
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    let key = `${p},${Math.round(nx * 2000)},${Math.round(ny * 2000)},${Math.round(nz * 2000)}`;
    if (ext) for (let i = 0; i < ext.length; i++) key += ',' + Math.round(ext[i] * 2e4);
    let id = this.vertKey.get(key);
    if (id === undefined) {
      id = this.vpos.length;
      this.vertKey.set(key, id);
      this.vpos.push(p);
      this.vnrm.push(nx, ny, nz);
      for (let i = 0; i < this.extras; i++) this.vext.push(ext ? ext[i] : 0);
    }
    return id;
  }

  add(x, y, z, nx, ny, nz, ext = null) {
    return this.vertex(this.position(x, y, z), nx, ny, nz, ext);
  }

  triangle(a, b, c, tag = 0) {
    const pa = this.vpos[a], pb = this.vpos[b], pc = this.vpos[c];
    if (pa === pb || pb === pc || pa === pc) return; // collapsed by the weld
    this.tri.push(a, b, c);
    this.tag.push(tag);
  }

  get triangles() { return this.tri.length / 3; }
  get vertices() { return this.vpos.length; }

  p(v, out) {
    const o = this.vpos[v] * 3;
    out[0] = this.pos[o]; out[1] = this.pos[o + 1]; out[2] = this.pos[o + 2];
    return out;
  }

  /** A vertex on the edge a-b, `t` of the way from a to b (normal and extras interpolated),
      optionally at an existing position `at`. */
  between(a, b, t = 0.5, at = -1) {
    const pa = this.vpos[a] * 3, pb = this.vpos[b] * 3, s = 1 - t;
    const ext = this.extras ? new Array(this.extras) : null;
    for (let i = 0; i < this.extras; i++) ext[i] = this.vext[a * this.extras + i] * s + this.vext[b * this.extras + i] * t;
    const p = at >= 0 ? at
      : this.position(this.pos[pa] * s + this.pos[pb] * t, this.pos[pa + 1] * s + this.pos[pb + 1] * t, this.pos[pa + 2] * s + this.pos[pb + 2] * t);
    return this.vertex(p, this.vnrm[a * 3] * s + this.vnrm[b * 3] * t, this.vnrm[a * 3 + 1] * s + this.vnrm[b * 3 + 1] * t,
      this.vnrm[a * 3 + 2] * s + this.vnrm[b * 3 + 2] * t, ext);
  }

  edgeKey(a, b) {
    const pa = this.vpos[a], pb = this.vpos[b];
    return pa < pb ? pa * 67108864 + pb : pb * 67108864 + pa;
  }

  /** Split every triangle along the marked edges (`cuts`: edge key -> t measured from the
      edge's lower position index, or { t, p } to cut at the existing position p).
      Returns the number of triangles that were split. */
  split(cuts) {
    const tri = this.tri, tag = this.tag;
    this.tri = []; this.tag = [];
    let changed = 0;
    const cut = (a, b) => {
      const c = cuts.get(this.edgeKey(a, b));
      if (c === undefined) return -1;
      const t = typeof c === 'number' ? c : c.t;
      return this.between(a, b, this.vpos[a] < this.vpos[b] ? t : 1 - t, typeof c === 'number' ? -1 : c.p);
    };
    for (let i = 0; i < tri.length; i += 3) {
      const g = tag[i / 3];
      let a = tri[i], b = tri[i + 1], c = tri[i + 2];
      let ab = cut(a, b), bc = cut(b, c), ca = cut(c, a);
      const n = (ab >= 0) + (bc >= 0) + (ca >= 0);
      if (!n) { this.triangle(a, b, c, g); continue; }
      changed++;
      if (n === 3) {
        this.triangle(a, ab, ca, g); this.triangle(ab, b, bc, g); this.triangle(ca, bc, c, g); this.triangle(ab, bc, ca, g);
        continue;
      }
      // rotate so that the cut edges come first
      if (n === 1) {
        if (bc >= 0) { [a, b, c] = [b, c, a]; ab = bc; } else if (ca >= 0) { [a, b, c] = [c, a, b]; ab = ca; }
        this.triangle(a, ab, c, g); this.triangle(ab, b, c, g);
        continue;
      }
      if (ab < 0) { [a, b, c] = [b, c, a]; [ab, bc] = [bc, ca]; } else if (bc < 0) { [a, b, c] = [c, a, b]; [ab, bc] = [ca, ab]; }
      // cuts on a-b and b-c: the corner at b comes off, the rest is a quad split on its shorter diagonal
      this.triangle(ab, b, bc, g);
      const p = [0, 0, 0], q = [0, 0, 0];
      const d1 = dist2(this.p(a, p), this.p(bc, q)), d2 = dist2(this.p(c, p), this.p(ab, q));
      if (d1 <= d2) { this.triangle(a, ab, bc, g); this.triangle(a, bc, c, g); } else { this.triangle(a, ab, c, g); this.triangle(ab, bc, c, g); }
    }
    return changed;
  }
}

const CELL = 0.02;
const cellKey = (x, y, z) => (Math.floor(x / CELL) + 512) * 1048576 + (Math.floor(y / CELL) + 512) * 1024 + Math.floor(z / CELL) + 512;

/** Cut every edge at the vertices of the same part that lie on it (the T-junctions a
    tessellation leaves between faces, which open into hairline cracks once the positions
    are quantized), then drop the zero-area triangles that used to bridge them.
    Returns [cuts, dropped]. */
export function repair(soup, tolerance = 3e-5) {
  let total = 0;
  for (let pass = 0; pass < 24; pass++) {
    const pos = soup.pos;
    const owner = new Int32Array(pos.length / 3).fill(-1);
    for (let i = 0; i < soup.tri.length; i++) owner[soup.vpos[soup.tri[i]]] = soup.tag[(i / 3) | 0];
    const grid = new Map();
    for (let p = 0; p < owner.length; p++) {
      if (owner[p] < 0) continue;
      const keys = new Set();
      for (let c = 0; c < 8; c++) {
        keys.add(cellKey(pos[p * 3] + (c & 1 ? tolerance : -tolerance), pos[p * 3 + 1] + (c & 2 ? tolerance : -tolerance), pos[p * 3 + 2] + (c & 4 ? tolerance : -tolerance)));
      }
      for (const k of keys) { const list = grid.get(k); if (list) list.push(p); else grid.set(k, [p]); }
    }
    const cuts = new Map(), seen = new Set();
    for (let i = 0; i < soup.tri.length; i += 3) {
      const tag = soup.tag[i / 3];
      for (let k = 0; k < 3; k++) {
        const a = soup.tri[i + k], b = soup.tri[i + (k + 1) % 3];
        const edge = soup.edgeKey(a, b);
        if (seen.has(edge)) continue;
        seen.add(edge);
        let pa = soup.vpos[a], pb = soup.vpos[b];
        if (pa > pb) [pa, pb] = [pb, pa];
        const ax = pos[pa * 3], ay = pos[pa * 3 + 1], az = pos[pa * 3 + 2];
        const dx = pos[pb * 3] - ax, dy = pos[pb * 3 + 1] - ay, dz = pos[pb * 3 + 2] - az;
        const len = Math.hypot(dx, dy, dz);
        if (len < 2e-4) continue;
        const steps = Math.ceil(len / (CELL / 8));
        let best = -1, bestT = 0, last = -1;
        for (let st = 0; st <= steps; st++) {
          const f = st / steps;
          const key = cellKey(ax + dx * f, ay + dy * f, az + dz * f);
          if (key === last) continue;
          last = key;
          const list = grid.get(key);
          if (!list) continue;
          for (const p of list) {
            if (p === pa || p === pb || owner[p] !== tag) continue;
            const qx = pos[p * 3] - ax, qy = pos[p * 3 + 1] - ay, qz = pos[p * 3 + 2] - az;
            const t = (qx * dx + qy * dy + qz * dz) / (len * len);
            if (t * len < 5e-5 || (1 - t) * len < 5e-5) continue;
            if (Math.hypot(qx - dx * t, qy - dy * t, qz - dz * t) > tolerance) continue;
            if (best < 0 || Math.abs(t - 0.5) < Math.abs(bestT - 0.5)) { best = p; bestT = t; }
          }
        }
        if (best >= 0) cuts.set(edge, { t: bestT, p: best });
      }
    }
    if (!cuts.size) break;
    total += cuts.size;
    soup.split(cuts);
  }
  // zero-area leftovers
  const tri = soup.tri, tag = soup.tag;
  soup.tri = []; soup.tag = [];
  let dropped = 0;
  const a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0];
  for (let i = 0; i < tri.length; i += 3) {
    soup.p(tri[i], a); soup.p(tri[i + 1], b); soup.p(tri[i + 2], c);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const area2 = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    const longest = Math.sqrt(Math.max(dist2(a, b), dist2(b, c), dist2(c, a)));
    if (area2 / longest < 1e-5) { dropped++; continue; }
    soup.tri.push(tri[i], tri[i + 1], tri[i + 2]);
    soup.tag.push(tag[i / 3]);
  }
  return [total, dropped];
}

function dist2(a, b) {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

/** Keep the part of a triangle list (arrays of [x,y,z,nx,ny,nz] corners) where
    coordinate `axis` is >= `min` (or <= when `keepBelow`). */
export function clip(triangles, axis, limit, keepBelow = false) {
  const sign = keepBelow ? -1 : 1;
  const out = [];
  for (const t of triangles) {
    const poly = [];
    for (let i = 0; i < 3; i++) {
      const a = t[i], b = t[(i + 1) % 3];
      const da = (a[axis] - limit) * sign, db = (b[axis] - limit) * sign;
      if (da >= 0) poly.push(a);
      if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
        const s = da / (da - db);
        poly.push(a.map((v, k) => v + (b[k] - v) * s));
      }
    }
    for (let i = 1; i + 1 < poly.length; i++) out.push([poly[0], poly[i], poly[i + 1]]);
  }
  return out;
}
