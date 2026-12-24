# Handoff: the walk into the house

Plan, results and what is not verified: docs/enter-house-plan.md (section 8). It contains model v3, rebuilt without construction data (docs/model-v3.md).
Preview: https://sl-ee-p.github.io/garden-house-web/model-v2/ (branch `design/model-v2`). The walk is live since 2026-12-24; the preview carries a second pass on its motion (plan, section 9), not live.

- Pace: the durations in `walkIn()` in tools/viewer/viewer3d.js (one path for both ways), then `npm run build` and `tools/enter_film.py`
- The colour of the light is `--light` in css/style.css; the last frame of the walk must stay close to it
- **Never commit drawings, CAD exports or real measurements.** They are kept outside the repository.

