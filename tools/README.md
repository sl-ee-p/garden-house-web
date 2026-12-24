# QA tools (optional)

These scripts are **not needed to view the site**. They automate the checks used during development.

```bash
python3 -m venv .venv && .venv/bin/pip install playwright
.venv/bin/python -m playwright install chromium

.venv/bin/python tools/audit.py path/to/axe.min.js   # overflow, console, links, axe, interactions
.venv/bin/python tools/shoot.py docs/screenshots/<branch>   # desktop + mobile full-page shots
LIGHTHOUSE=lighthouse CHROME_PATH=/path/to/chrome .venv/bin/python tools/lighthouse.py
```

`axe.min.js` comes from the [axe-core](https://github.com/dequelabs/axe-core) package (MPL-2.0).

## 3D viewer and model

`js/viewer3d.js`, `assets/model/`, the finish textures and the stills rendered from the model are
generated files, committed so the site has no build step. Rebuild them from `tools/viewer/` (needs
Node.js and Blender 4.3) and with the Python tools:

```bash
cd tools/viewer && npm install
npm run hardware  # handle, lock, hinges and dark lines (Blender) into source/hardware.glb
npm run model   # the house (prep/house.mjs) + hardware + baked light into assets/model/: about 30 minutes, 2 when the light is cached
npm run leak    # nothing in the project gives the construction away
npm run build   # bundles viewer3d.js with three.js (MIT) into js/viewer3d.js

.venv/bin/pip install pillow numpy scipy
.venv/bin/python tools/panel_textures.py   # brochure panel photos -> assets/img/finiture/tex/*.webp (colour + relief)
.venv/bin/python tools/model_stills.py     # poster and share image (path traced, about 30 minutes), finish swatches
```

`SAMPLES=64 npm run model` gives a quick, noisy bake to try things. **Never commit construction data here** (drawings,
CAD exports, real measurements): the model is a likeness with measurements that are deliberately off, and `npm run leak` checks it.

Checks for the model (headless Chromium renders in software, so use them to compare, not as absolute numbers):

```bash
.venv/bin/python tools/model_verify.py                   # the real pages: finishes, switches, views, door, fallbacks (10 minutes)
.venv/bin/python tools/model_sheet.py /tmp/model-after   # contact sheet: six cameras, day and night, both themes, the picker
.venv/bin/python tools/model_perf.py --runs 1            # sizes, first frame on a throttled phone, frame times, leak loop
.venv/bin/python tools/enter_film.py                     # the walk into the house: checks its path (1 minute); --film DIR renders it
.venv/bin/python tools/enter_verify.py                   # the same in the real pages: change of page, skip, Back, fallbacks (5 minutes)
```

`docs/model-v3.md` describes how the model, its light and the viewer work.
