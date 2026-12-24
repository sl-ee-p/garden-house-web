# Garden House 3D: next steps (after feat/model-v2)

Ideas to pick up later. Ordered by value for effort.

## 1. Shareable configuration URL (recommended)
Encode finish, colour groups and day/night in the URL (hash or query), so a
customer can send their exact setup. Restore it on load.
- Cost: low, no new assets, no CSP change.
- Check: invalid or old values fall back to defaults; the URL updates without
  adding history entries on every click.

## 2. Poster and og:image renders: done in v3
Render the finished model from fixed cameras (day and night) with the existing
headless pipeline and use them as:
- the static poster fallback when WebGL is unavailable,
- og:image / twitter:image for the home and configurator pages.
- Cost: low. Original model renders only, so the asset rule is respected.
- Note: the Aruba edge cache can serve stale pages; test with `?nc=1`.

## 3. A "Misure" overlay (the camera presets are done in v3)
Preset views (door, window, roof) with eased transitions. An optional
dimension overlay, only with figures the owner wants to publish.
- Cost: medium. The overlay copy must be Italian and English.
- Check: the orbit clamp below the roof plane still applies.

## 4. Visual regression script
A script that re-shoots the fixed contact sheet (6 cameras x day/night x
light/dark theme) and diffs it against a stored reference, so future edits
cannot silently break the look. Build on tools/shoot.py.
- Cost: low to medium. Keep the reference images out of the deployed bundle.

## 5. AR "see it in my garden" (later project)
USDZ for iOS Quick Look and WebXR / Scene Viewer on Android.
- Most impressive, but needs a new dependency or exports, may conflict with the
  CSP (test the configurator in a browser before touching it), and needs
  real-world scale checks against the brochure dimensions.
- Prototype behind a lab flag first; decide on shipping after testing on real
  devices.

## Housekeeping
- Review the Fable "Not verified" list and close each item on a real phone.
- Keep the "Homelab Setup Record" artifact and the CI/CD record updated if the
  deploy or headers change.
