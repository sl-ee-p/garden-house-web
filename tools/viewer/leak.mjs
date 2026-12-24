// Checks that nothing in the project gives the construction of the house away.
//
//   npm run leak            (PRIVATE=dir: where the real data is kept, outside the repository)
//
// Always: the only 3D files in the project are the ones that are meant to be there, the model
// has no names but its own, and no text of the project uses the words of the private word list.
// With the private folder at hand (construction.glb and words.txt in it): the points of the
// model are compared with the real ones. A few always coincide by chance, so the same count is
// made with the model shifted by a couple of millimetres: the two have to be alike.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

const root = path.resolve(import.meta.dirname, '../..');
const secret = process.env.PRIVATE || path.join(homedir(), 'garden-house-private');
const EXPECTED = ['assets/model/sally.glb', 'tools/viewer/source/hardware.glb'];
const GROUPS = /^(open-)?(door-)?(structure|panel|panel-inner|glass|steel|lining|handle|ground|base|base-ground|door)$/;
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok   ' : 'FAIL '} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failed++; };

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root }).toString().trim().split('\n').filter((f) => existsSync(path.join(root, f)));
const models = files.filter((f) => /\.(glb|gltf|step|stp|iges|igs|dwg|dxf|skp|stl|obj|fbx|3dm|sldprt|sldasm|ipt|iam)$/i.test(f));
check('only the expected 3D files', models.every((f) => EXPECTED.includes(f)), models.join(', '));

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
function points(doc) {
  const out = [];
  for (const node of doc.getRoot().listNodes()) {
    if (!node.getMesh() || /ground|base/.test(node.getName())) continue;
    const m = node.getWorldMatrix(), p = [0, 0, 0];
    for (const prim of node.getMesh().listPrimitives()) {
      const at = prim.getAttribute('POSITION');
      for (let i = 0; i < at.getCount(); i++) { at.getElement(i, p); out.push([0, 1, 2].map((r) => m[r] * p[0] + m[r + 4] * p[1] + m[r + 8] * p[2] + m[r + 12])); }
    }
  }
  return out;
}
const model = await io.read(path.join(root, EXPECTED[0]));
const names = model.getRoot().listNodes().map((n) => n.getName()).filter((n) => !GROUPS.test(n));
check('no foreign names in the model', !names.length, names.slice(0, 5).join(', '));

if (existsSync(path.join(secret, 'words.txt'))) {
  const words = readFileSync(path.join(secret, 'words.txt'), 'utf8').split('\n').map((w) => w.trim()).filter(Boolean);
  const found = files.filter((f) => { const text = readFileSync(path.join(root, f), 'latin1'); return words.some((w) => text.includes(w)); });
  check('no part numbers or file names of the project', !found.length, found.join(', '));
} else console.log('skip  part numbers: no private word list here');
if (existsSync(path.join(secret, 'construction.glb'))) {
  const STEP = 0.0004, key = (p) => p.map((v) => Math.round(v / STEP)).join();
  const real = new Set(points(await io.read(path.join(secret, 'construction.glb'))).map(key));
  const mine = points(model);
  const share = (d) => mine.filter(([x, y, z]) => real.has(key([x + d, y + d, z + d]))).length / mine.length * 100;
  const here = share(0), chance = Math.max(share(0.0021), share(-0.0029), share(0.0037));
  check('its points are not the real ones', here < Math.max(0.5, chance * 2), `${here.toFixed(2)}% coincide, ${chance.toFixed(2)}% by chance`);
} else console.log('skip  comparison: no private data here');
process.exit(failed ? 1 : 0);
