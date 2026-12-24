# The 3D model and its viewer, version 3

How the Sally model, its light, the panel finishes, the camera views and the day/night switch
work. The commands are in `tools/README.md`.

## Where things come from

| What | Source | Made by |
| --- | --- | --- |
| `tools/viewer/source/hardware.glb` | the site's photos | `tools/viewer/blender/hardware.py` |
| `assets/model/sally.glb`, `sally-light-open.webp` | `tools/viewer/prep/house.mjs`, `hardware.glb` | `tools/viewer/prep-model.mjs`, which calls `blender/light.py` |
| `assets/img/finiture/tex/*.webp` (and `tex/flat/` for the 2D drawing) | the brochure's panel photos | `tools/panel_textures.py` |
| `assets/img/modello-3d-poster.webp`, `og-configuratore-1200x630.jpg` | the model, path traced | `tools/model_stills.py`, `blender/still.py` |
| `assets/img/finiture/sw/*.webp` | the model in the viewer | `tools/model_stills.py` |
| `js/viewer3d.js` | `tools/viewer/viewer3d.js` | `npm run build` |

Nothing is edited by hand and nothing is downloaded: the sky and the garden behind the glass are
computed in the viewer.

## The model

**It is a likeness, not the project.** Everything on a web page can be downloaded and measured, so nothing that
would help to build the house goes in (owner's decision, 2026-12-23):

- `prep/house.mjs` draws the house from scratch: solid bars, boards with a simple groove, a slab for the roof.
  It reads no construction data.
- Left out: how profiles are made inside, joints, fixings and their holes, drains, seals.
- The measurements are round numbers, off by a few millimetres to a centimetre on purpose, so parts made from them do not
  fit. The proportions and the look stay.
- Handle, lock and hinges are modelled by eye from the photos. The paved base is an addition, with an off switch.
- The inner skin of the walls and of the roof is a fixed light grey (`panel-inner`), as in the
  interior photos, so the finish picker only paints the outside.

`npm run leak` (`tools/viewer/leak.mjs`) checks this before a release.

What no camera can see is dropped: the orbit outside (`VIEWS`), the view from inside the room
(`EYE`), and both states of the door count as cameras. If the limits in `viewer3d.js` change, change
those constants too. Faces that only show with the door open are in meshes named `open-*`.

### Baked light

`blender/light.py` lights about 540,000 points twice (door shut, door open) with Cycles. Every
point is a tiny square of its own that nothing else can see, so texels and vertices go through the
same light. Four values:

| Value | What | Stored as |
| --- | --- | --- |
| sky | light from the open sky, with what ground and walls bounce back, as a share of what the same direction gets with nothing around it | square root |
| lamp | the lamp under the roof beam, direct and bounced | square root of value / `LAMP_MAX` |
| sun | the key light after at least one bounce: what warms the shaded walls and lights the room by day | square root of value / `SUN_MAX` |
| key | whether the key light reaches the point (soft indoors); from `prep/bake.mjs` | as it is |

- Wide flat faces, the ground and the base keep them in an **atlas** (`prep/atlas.mjs`): one grey
  WebP of 2048 x 2048 with four tiles. The one for the shut door is inside `sally.glb`, so model and
  light cannot get out of step in a cache; the open one is fetched when the door first opens.
- Narrow faces (flanks of grooves, webs, soft edges) keep them **per vertex** (`_BAKE`, `_OPEN`).
  Their atlas coordinates point at a white corner: the shader always multiplies the two.
- `_PIANO` is the light of the board's face, for the "piano" finishes, whose groove is flattened.

The slow steps (visibility, light) are cached in `tools/viewer/.cache/` and only repeated when what
goes into them changes. A full bake takes about 30 minutes on the dev box, a cached run 2.

## The viewer

- **Light.** The key light, an environment map from a computed sky, and the baked values. There is
  no live shadow map: the atlas has the shadows, so both tiers look alike.
- **Day and night** are mixed by one number. The night sky is built when it is needed or 1.5 s after
  the start, whichever comes first.
- **Views** (`PLACES`, `goTo`): outside, door, punto luce, inside. The camera goes in through the
  door, which opens for it. Inside, exposure adapts, there is a garden out of focus behind the
  glass, and the paving is always there as a floor.
- **Entrance** (`prepare`, `enter`, `arrive`, `leave`): the walk from the home page's buttons into the house, and
  the same walk backwards in the configurator. One clock, a lens given in pixels so the full screen starts and ends exactly
  as the box on the page. The pages' side is in `js/signature.js` and `js/arrive.js`; see `docs/enter-house-plan.md`.
- **Handle:** the levers are a node of their own (`handle`, split off after the bake) and go down before the door opens.
- **Door** (`setDoor`): turns 90 degrees about the hinges while the light fades from one bake to the
  other. No contact on the way, checked with `tools/enter_film.py`.
- **Glass** reflects by Fresnel; by day the inside is dark, as in the photos.
- **Finishes** as in version 2. The relief of the embossed ones is now drawn: the brochure photo
  has one pixel every 2 mm, and what looked like embossing were its JPEG blocks.
- **Fillets thinner than a pixel** are interpolated `centroid` and drawn 2 mm deeper: without the
  first, grooves are dotted lines; without the second, hidden webs prick through as dashes.
- **Tiers.** `high`: relief, halos, `centroid`, pixel ratio up to 2. `low`: none of those, a smaller sky,
  pixel ratio up to 1.5.
- **Caches.** `js/main.js`, `js/signature.js` and `js/arrive.js` ask for `viewer3d.js?v=6` and `sally.glb?v=7`. Raise the number
  when viewer and model change together.

## Budget

| | v2 | v3 | Target |
| --- | --- | --- | --- |
| Triangles | 58,398 | 27,933 | 35,000 |
| Model with its light | 414 KB | 448 KB (+83 KB when the door first opens) | 650 KB |
| Viewer bundle | 608 KB | 620 KB | |
| Default finish texture | 51 KB | 18 KB | |
| First 3D frame, first visit, 390x844, DPR 2, CPU x4, software rendering | 1.26 s | 1.17 s | 1.25 s |
| First 3D frame on a Redmi Note 10 Pro (Adreno 618) | 0.57 to 0.67 s | 0.57 to 0.65 s | |
| Turning, same phone, high tier | 60 frames/s | 60 frames/s | |

Medians, 2026-12-23. Without `centroid` the phone reaches 120 frames/s, with dotted grooves.

## Checks

`tools/model_verify.py` (the real pages under the production CSP), `tools/model_sheet.py` (contact
sheets, `--finishes` for all 16), `tools/model_perf.py` (sizes, first frame, a loop of finish changes). In `model_perf.py` only the
first run of a browser compares with a first visit: use `--runs 1` several times.
