// The same likeness of the house for the phone app, as plain geometry (door shut, no light):
//
//   node export-app.mjs source/hardware.glb OUT.glb     then the app's tools/optimize_glb.py
//
// One node per material group; no construction data (see prep/house.mjs).
import { Document, NodeIO } from '@gltf-transform/core';
import { house } from './prep/house.mjs';
import { clip } from './prep/soup.mjs';

const [hardware, out] = process.argv.slice(2), io = new NodeIO();
const groups = new Map();
for (const { group, tris } of house(clip)) {
  if (!groups.has(group)) groups.set(group, []);
  for (const t of tris) for (const c of t) groups.get(group).push(c.slice(0, 6));
}
for (const node of (await io.read(hardware)).getRoot().listNodes()) {
  if (!node.getMesh()) continue;
  const m = node.getWorldMatrix(), p = [0, 0, 0], n = [0, 0, 0];
  for (const prim of node.getMesh().listPrimitives()) {
    const group = prim.getMaterial().getName(), at = prim.getAttribute('POSITION'), nor = prim.getAttribute('NORMAL');
    if (!groups.has(group)) groups.set(group, []);
    for (const i of prim.getIndices().getArray()) {
      at.getElement(i, p); nor.getElement(i, n);
      groups.get(group).push([0, 1, 2].map((r) => m[r] * p[0] + m[r + 4] * p[1] + m[r + 8] * p[2] + m[r + 12]).concat(n));
    }
  }
}
const doc = new Document(), scene = doc.createScene('house'), buffer = doc.createBuffer();
for (const [group, corners] of groups) {
  const array = (from) => new Float32Array(corners.flatMap((c) => c.slice(from, from + 3)));
  const prim = doc.createPrimitive().setMaterial(doc.createMaterial(group))
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(array(0)).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(array(3)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(Uint32Array.from(corners.keys())).setBuffer(buffer));
  scene.addChild(doc.createNode(group).setMesh(doc.createMesh(group).addPrimitive(prim)));
}
await io.write(out, doc);
