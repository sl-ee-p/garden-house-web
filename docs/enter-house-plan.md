# Entering the house: plan

Status: **E0 to E6 built, on the preview, not live** (2026-12-23). Section 8 has the results. Branch `feat/enter-house`, worktree `~/projects/garden-house-enter`,
started from `feat/model-v3`.

Goal: on the home page, "Scegli colori e finiture" in the 3D section no longer just changes page. The house
turns to its front, the handle goes down, the door opens, the camera walks in, and the visitor comes out in
the configurator. The closing "Configura la tua casetta" button gets the same entrance.

## 1. Owner's decisions (2026-12-23)

1. **Arrival:** the warm light covers the change of page; the visitor ends in front of the house in daylight, ready to colour.
2. **Dusk falls:** if the model is showing the day, it turns to night on click, so the lamp is always on.
3. **Two buttons**, Italian and English: the one in the 3D section and the closing one. Every other link to the
   configurator stays instant.
4. **The handle turns** before the door opens.
5. **The same walk every time** (after trying the preview; the shorter one from the second time is gone).
6. **The way out is the way in backwards** (after trying the preview).

## 2. What the visitor sees

### The full walk: 3D section, first time

| Seconds | On screen |
| --- | --- |
| 0 to 0.5 | Text, labels and buttons fade. The model grows out of its box to the whole screen, without a jump. |
| 0 to 1.3 | The house turns to its front by the shorter way. If it was day, dusk falls and the lamp comes on. |
| 0.9 to 1.2 | The handle goes down, once the camera can see it. The camera is already moving towards the door. |
| 1.1 to 2.2 | The door opens; the handle comes back up on the way. |
| 1.2 to 3.2 | One continuous walk through the door, towards the lit back wall. |
| 2.7 to 3.3 | The light grows until the screen is one plain warm colour. **The page changes here.** |
| then | The new page starts in that same colour and holds it until its 3D model is ready. |
| + 3.4 | The way out (below). |

About 3.3 s before the page changes, up to 3.8 s when the house starts from behind. Night outside, daylight
beyond the door: that contrast is the "new world".

### The closing button

It skips the turn and the growing box: the page fades through black to the front of the house, already full screen
and lit, a little back so the handle and the door are still seen. From there it is the same walk, about 3 s.

### The way out, on the configurator

The first walk played backwards, 3.4 s: the light clears on the lit room, the camera backs out through the open door,
the door shuts, the day breaks, and the house settles in its place as the page appears. A tap, a key or a scroll
makes it four times as fast.

## 3. What exists, and what was tested

- **The improved model** comes with `feat/model-v3`: the home page there already loads it. Releasing v3
  is the "replace the model" part of this request; nothing more to build.
- **v3's "Interno" view cannot be reused as it is.** Filmed frame by frame on 2026-12-23:
  - the door opens while the camera is still behind the house, so nobody sees it;
  - the camera comes to a full stop in front of the door, then again inside;
  - it ends close up on a blank wall, then turns round;
  - it builds the garden seen from inside halfway through, which risks a stutter.
- **A single straight path works.** `docs/enter-house/path-test.webp`: night, phone, day (test poses, not the
  final timing). No missing faces. By night the lit wall fills the screen by itself, on wide and tall
  screens. By day the room is grey: the reason for decision 2.
- **On the configurator the model is partly below the fold:** at 1440x900 its box runs from 585 to 1142 px.
  Without a scroll, the light would clear on half a house.
- **The closing photo is mirrored:** its door is on the left, the model's on the right. Blending the photo into the
  model would make the door jump sides, so that opening goes through black.
- **The handle is already modelled as its own piece** (`door:handle-lever` and its twin inside), but
  `prep-model.mjs` merges it with the door's frame.

## 4. How it works

**One shot, one clock.** A new `enterHouse()` in `tools/viewer/viewer3d.js`. Turn, approach, door, dusk and
light are overlapping curves of one timeline, not steps that each start and stop. The camera stays at
least 3.2 m away until it is within 15 degrees of the front, so it never cuts a corner of the house. The
starting distance depends on the screen's shape, so the whole front fits on a phone. `goTo('inside')` is
left alone.

**Two ways to begin.** The shot starts either from the box (`grow`) or from the front through black (`front`);
it is the same shot after that.

**The handle.** `prep-model.mjs` keeps the two levers, outside and inside, as one node of their own inside the door,
turning about the handle's axis. They go down about 35 degrees. The turn belongs to the door's
opening, so the configurator's "Porta aperta" button gets it too, starting about 0.3 s later than today. The plate
behind the lever must be complete, as the lever no longer hides the same part of it. With a model without that
node, the door opens as today.

**Growing without a jump.** The canvas moves to a full-screen layer. Its first frame uses a shifted
projection that draws the house exactly where the box had it; the shift then eases away. This also covers
phones, where the box sits below the button and may be partly off screen.

**A real page change, hidden by a plain colour.** The link stays a normal link to `configura.html`. An HTML
layer in one fixed colour (about `#F5C78F`, measured on the test) covers the canvas before leaving, and the
new page's first paint is the same colour. A slow connection only makes the light last longer.
- The home page leaves a short-lived note in `sessionStorage`. A tiny blocking script, `js/arrive.js`, reads
  it before the first paint. It is a file of the site, so the CSP does not change.
- Not chosen: loading the configurator into the same page. It saves a moment of plain light, but two
  pages' scripts, history and metadata would have to live together.

**Arrival.** The configurator starts its 3D at once (today it waits for the first movement), scrolls the
model into view under the light, and plays the whole walk backwards (`walkIn` is the one path for both ways). If the
model takes more than 4 s, the light clears anyway and the page works as today.

**Nothing loads during the walk.** Once the 3D section is on screen and idle: the open door's light
(87 KB), the night sky and the hidden door faces go to the GPU, and the configurator's page and first
finish are prefetched. Not with data saver on. Resolution is capped and fixed for the whole shot, as a
full screen has far more pixels than the box.

**The closing button** needs the 3D that the visitor normally loaded while scrolling past the 3D section. Someone who
jumped straight to the bottom gets the instant link; nothing is loaded just for this button. The viewer sleeps
off screen, so it is woken when the closing section comes near.

**When it does not play.** The link simply opens the page if the model is not ready, WebGL is missing,
reduced motion is on, or it is a ctrl, middle or new-tab click. During the shot:
- a click, Enter or Esc skips straight to the configurator;
- a hidden tab or a 5.5 s watchdog also goes there, so nobody can get stuck;
- if the first frames are too slow, the light comes early instead of a stuttering walk.

**Back button.** Browsers may restore the home page exactly as it was left, so it must be reset: door shut, handle
level, model in its box, same scroll position (the closing section, if the visitor left from there).

## 5. Milestones

### E0. Starting point (low)
- The other session commits and finishes `feat/model-v3`. It is editing `viewer3d.js` now, so work on that
  file starts after it. Rebase this branch on the result.
- Releasing v3 to the live site first, on its own, is recommended: two smaller releases are easier to check.

### E1. The handle (medium)
- Levers as their own node in the model, their turn in the viewer, model rebuilt and baked (30 minutes or more).
- It changes `sally.glb`, which cannot be merged: nobody else may rebuild the model in the meantime.
- **Done when** the lever touches nothing at any angle, the plate has no holes behind it, the light on it is right
  up and down, and the model stays within its budget (35,000 triangles, 650 KB).

### E2. The shot (high)
- `enterHouse()` with both openings and its pace, preloading, fixed resolution.
- `tools/enter_film.py`: films the shot with a fake clock, makes a contact sheet and checks the path.
- **Done when**, for the full walk from 24 starting angles, the closing one and the way out, on wide and tall
  screens: the camera never stops or jerks, never comes within 0.25 m of a wall or the door leaf, and the
  handle and the door only move in view.
- First frame-rate test on the Redmi.
- The owner judges the pace on the preview instead of a video (the pages were built in the same go). It is easy to change.

### E3. Leaving from the 3D section (medium)
- Full-screen layer, fades, skip, fallbacks, Back button; `index.html` and `en/index.html`.
- **Done when** the house moves by less than 1 px between the box and the first full-screen frame, and every
  case in "When it does not play" is tested.

### E4. Arriving in the configurator (medium)
- `js/arrive.js`, early 3D start, scroll, reveal; `configura.html` and `en/configure.html`.
- **Done when** a recording across the page change shows only the warm colour, also on a throttled
  connection, and opening the configurator any other way behaves exactly as today.

### E5. Closing button (low)
- The closing button in both languages. (The short walk was built, tried and removed.)
- **Done when** these are tested: first and second click from each button, a skipped first walk, a new tab, Back
  to the closing section, and a jump to the bottom without the 3D loaded.

### E6. Real devices and release (medium)
- The Redmi over adb: 50 frames/s or more, no frame over 50 ms during the walk. Safari on an iPhone if one
  is available, otherwise listed as not verified.
- `model_verify.py` with new checks, `model_perf.py`, Lighthouse with no drop, Italian and English.
- Raise the `?v=` numbers of the viewer and the model. Preview online first; main only with the owner's OK, as it
  deploys.

## 6. Risks

| Risk | Answer |
| --- | --- |
| Full screen too heavy for a phone | Pixel cap, then the early light. Measured on the Redmi in E2, not at the end |
| Colour flash between pages | Same HTML colour on both sides, not a rendered one; checked frame by frame |
| Clash with the model v3 session | Separate worktree; the viewer and the model are only touched after E0 |
| The handle holds everything up | The shot also works without it, so E2 can go ahead on the v3 model |
| Too long for returning visitors | Skippable at any moment, both ways |

## 8. Result (2026-12-23)

- **Handle:** no new bake was needed. The levers are told apart after it, where they rest. Model 453 KB, 27,933 triangles.
- **Later the same day** the model was rebuilt as a likeness without construction data (`docs/model-v3.md`); the walk is the same.
- **Path:** all checks of `tools/enter_film.py` pass: no jump out of the box (0.00 px), 31 cm or more from walls and leaf.
- **Pages:** all checks of `tools/enter_verify.py` pass; `model_verify.py` still passes, Lighthouse 98 to 100.
- **Redmi Note 10 Pro:** median 60 frames/s or more, 53 in the heaviest stretch, slowest single frame 42 ms. The first
  version ran at 20 to 25 there. What helped: the shaders do without `centroid` close to the house (`GH_NEAR`), only
  one light atlas is read once the door is open, and at most 0.7 million pixels are drawn on touch devices.
- **Found on the way:** a model with a plain colour (the home page's) had dark bands on its boards, from a
  stand-in texture that was smoothed. Fixed here; `feat/model-v3` alone still has it.
- **Way out** on the Redmi: median 60 frames/s or more; the one long frame (0.2 s) is under the plain light.
- The plain light lasts about one second on the Redmi while the configurator starts its 3D.
- **Found on the preview:** a black stretch on the ceiling beam. Its light was sampled inside the metal, because the
  face took its tilt from a sliver; samples now lie on the real surface (`prep/atlas.mjs`). `feat/model-v3` alone has it too.

Not verified: Safari and iPhone, a desktop with a real graphics card, a phone weaker than the Redmi.

## 9. Second pass on the motion (2026-12-24, on the preview, not live)

| | First version | Second |
| --- | --- | --- |
| Seconds with nothing but bare wall in view, phone, each way | 0.58 | 0 |
| Same, wide screen | 0.17 | 0 |
| Biggest jolt of the turn / of the approach (change of acceleration) | 2.3 / 0.4 | 0.3 / 0.04 |

- **Lens and distance:** on a tall screen the lens opens to at least 46 degrees across, and the camera stops 1.05 m from the wall
  instead of 0.78: ceiling, floor and corner of the room stay in view.
- **Easing:** everything starts and stops without a jolt (`glide`, `depart`). The length is the same.
- **Light:** it opens from the middle as a glow, then closes over; on the way out it draws back. The glow is a 200 px
  picture scaled up, which costs a phone next to nothing.
- **Behind the light:** the viewer is asked for before the page is read (`js/arrive.js`), and the light and shaders of the way out are
  prepared with the model (`ahead`). Not proven: headless Chromium spends its time drawing in software and shows no gain; measure on a phone.

To do with the Redmi unlocked: frame rate, how long the plain light really lasts, and whether the lighter model leaves room for a
sharper picture (`WALK_PIXELS`).
