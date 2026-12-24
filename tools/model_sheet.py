"""Contact sheet of the 3D model: six fixed cameras plus the finish picker.

usage: python tools/model_sheet.py OUT_DIR [--finish NAME] [--structure HEX] [--only CAM[,CAM]] [--no-picker]
       python tools/model_sheet.py OUT_DIR --finishes

Renders js/viewer3d.js + assets/model/sally.glb as they are in the working tree, on a white
and on a black page (the two ends of the site's --t theme), in the day state and, when the
viewer has one, in the night state. The cameras are set from outside through `api.camera`
(position on the orbit, then a view offset for the close-ups), so the same script frames
any version of the viewer the same way. Used for before/after comparisons:

    .venv/bin/python tools/model_sheet.py /tmp/model-before
    ... change the model or the viewer, rebuild ...
    .venv/bin/python tools/model_sheet.py /tmp/model-after

The pages are opened with reduced motion: headless Chromium has no GPU, and every frame of
the animated transitions would queue up behind the screenshots.
Needs Playwright and Pillow (see tools/README.md).
"""
import argparse
import io
import pathlib

from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright

from _server import ROOT, serve

W, H = 900, 720
# name: azimuth (deg, 0 = door side), elevation (deg), distance (m), then the close-up as a
# zoom factor and the model-space point (metres, house coordinates) to centre on.
CAMERAS = {
    "front": (0, 7, 8.4, 1, None),
    "left34": (-35, 14, 8.4, 1, None),
    "right34": (35, 14, 8.4, 1, None),
    "door": (14, 6, 5.2, 2.1, (0.34, 1.12, 0.9)),
    "window": (-24, 5, 5.2, 2.6, (-0.68, 1.25, 0.9)),
    "roofedge": (38, 2, 5.0, 3.2, (1.25, 2.38, 0.86)),
}
THEMES = {"light": "#ffffff", "dark": "#0a0a0a"}
MODEL_CENTRE = (0.0, 0.0, 0.0)  # the viewer centres the model on it

HARNESS = """<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:%(bg)s}#host{width:%(w)dpx;height:%(h)dpx;position:relative}</style></head>
<body><div id="host"></div><script type="module">
import * as V from './js/viewer3d.js';
window.errors = [];
window.addEventListener('error', (e) => window.errors.push(String(e.message)));
try {
  window.api = await V.mount(document.getElementById('host'), {
    modelUrl: 'assets/model/sally.glb', label: 'sheet', tier: '%(tier)s',
    colors: { structure: '%(structure)s', panel: '%(panel)s', panelTexture: '%(texture)s' },
  });
  window.ready = true;
} catch (e) { window.errors.push(String(e)); window.ready = true; }
</script></body></html>"""

SET_CAMERA = """([az, el, dist, zoom, focus, centre, w, h]) => {
  const cam = window.api.camera;
  const rad = Math.PI / 180;
  const ty = window.api.roofY * 0.45;
  cam.clearViewOffset();
  cam.position.set(dist * Math.cos(el * rad) * Math.sin(az * rad), ty + dist * Math.sin(el * rad),
    dist * Math.cos(el * rad) * Math.cos(az * rad));
  cam.lookAt(0, ty, 0);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  if (focus) {
    // project the focus point by hand (three's classes are not exposed by the bundle)
    const p = [focus[0] - centre[0], focus[1], focus[2] - centre[2], 1];
    const mul = (m, v) => [0, 1, 2, 3].map((r) => m[r] * v[0] + m[r + 4] * v[1] + m[r + 8] * v[2] + m[r + 12] * v[3]);
    const c = mul(cam.projectionMatrix.elements, mul(cam.matrixWorldInverse.elements, p));
    const x = (c[0] / c[3] + 1) / 2 * w;
    const y = (1 - c[1] / c[3]) / 2 * h;
    cam.setViewOffset(w, h, x - w / zoom / 2, y - h / zoom / 2, w / zoom, h / zoom);
  }
  // nudge so the orbit controls notice and the viewer renders
  cam.position.x += 1e-4;
}"""


def shoot_cameras(browser, base, out, tag, theme, bg, args, cams):
    ctx = browser.new_context(viewport={"width": W, "height": H}, device_scale_factor=1, reduced_motion="reduce")
    page = ctx.new_page()
    page.set_default_timeout(120000)
    logs = []
    page.on("console", lambda m: logs.append(m.text) if m.type in ("error", "warning") else None)
    page.on("pageerror", lambda e: logs.append(str(e)))
    html = HARNESS % {"bg": bg, "w": W, "h": H, "structure": args.structure, "panel": args.panel, "tier": args.tier,
                      "texture": f"assets/img/finiture/tex/{args.finish}.webp" if args.finish else ""}
    page.route(base + "__sheet.html", lambda r: r.fulfill(body=html, content_type="text/html"))
    page.goto(base + "__sheet.html")
    page.wait_for_function("window.ready", timeout=120000)
    errors = page.evaluate("window.errors")
    if errors:
        raise SystemExit(f"viewer failed: {errors}")
    states = ["day"]
    if page.evaluate("typeof window.api.setNight === 'function'"):
        states.append("night")
    shots = {}
    for state in states:
        if state == "night":
            page.evaluate("window.api.setNight(true, { instant: true })")
        for name in cams:
            az, el, dist, zoom, focus = CAMERAS[name]
            page.evaluate(SET_CAMERA, [az, el, dist, zoom, focus, MODEL_CENTRE, W, H])
            page.wait_for_timeout(4500 if name == cams[0] else 600)
            target = out / f"{tag}{state}-{theme}-{name}.png"
            page.screenshot(path=str(target), clip={"x": 0, "y": 0, "width": W, "height": H})
            shots[(state, name)] = target
    ctx.close()
    if logs:
        print(f"console ({theme}):", *sorted(set(logs)), sep="\n  ")
    return states, shots


def shoot_picker(browser, base, out, tag):
    shots = {}
    for theme in THEMES:
        ctx = browser.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1, reduced_motion="reduce")
        page = ctx.new_page()
        page.goto(base + "configura.html", wait_until="networkidle")
        if theme == "light":
            page.evaluate("document.documentElement.style.setProperty('--t', '0')")
        page.mouse.move(400, 400)  # first sign of life: switches to the 3D model
        page.wait_for_timeout(6000)
        page.locator(".swatches--finish").scroll_into_view_if_needed()
        page.wait_for_timeout(600)
        target = out / f"{tag}picker-{theme}.png"
        page.screenshot(path=str(target))
        shots[theme] = target
        ctx.close()
    return shots


def sheet(out, tag, state, cams, shots_by_theme, picker):
    cell_w, cell_h, pad, head = W // 2, H // 2, 8, 22
    rows = len(THEMES) + (1 if picker else 0)
    canvas = Image.new("RGB", (pad + len(cams) * (cell_w + pad), pad + rows * (cell_h + head + pad)), "#808080")
    draw = ImageDraw.Draw(canvas)
    for r, theme in enumerate(THEMES):
        for c, name in enumerate(cams):
            im = Image.open(shots_by_theme[theme][(state, name)]).convert("RGB").resize((cell_w, cell_h), Image.LANCZOS)
            x, y = pad + c * (cell_w + pad), pad + r * (cell_h + head + pad)
            draw.text((x, y + 4), f"{state} / {theme} / {name}", fill="white")
            canvas.paste(im, (x, y + head))
    if picker:
        y = pad + len(THEMES) * (cell_h + head + pad)
        for c, theme in enumerate(THEMES):
            im = Image.open(picker[theme]).convert("RGB")
            im = im.resize((int(im.width * cell_h / im.height), cell_h), Image.LANCZOS)
            x = pad + c * (im.width + pad)
            draw.text((x, y + 4), f"picker / {theme}", fill="white")
            canvas.paste(im, (x, y + head))
    target = out / f"{tag}sheet-{state}.jpg"
    canvas.save(target, quality=88)
    print("saved", target)


def shoot_finishes(browser, base, out, tag, args):
    """Every finish from the same corner, by day and by night, on the dark page."""
    ctx = browser.new_context(viewport={"width": W, "height": H}, device_scale_factor=1, reduced_motion="reduce")
    page = ctx.new_page()
    page.set_default_timeout(120000)
    html = HARNESS % {"bg": THEMES["dark"], "w": W, "h": H, "structure": args.structure, "panel": args.panel, "tier": args.tier, "texture": ""}
    page.route(base + "__sheet.html", lambda r: r.fulfill(body=html, content_type="text/html"))
    page.goto(base + "__sheet.html")
    page.wait_for_function("window.ready", timeout=120000)
    names = sorted(p.stem for p in (ROOT / "assets/img/finiture/tex").glob("*.webp"))
    cell_w, cell_h, head = W // 3, H // 3, 18
    canvas = Image.new("RGB", (8 * cell_w, 4 * (cell_h + head)), "#0a0a0a")
    draw = ImageDraw.Draw(canvas)
    az, el, dist, zoom, focus = CAMERAS["right34"]
    for i, name in enumerate(names):
        page.evaluate("(url) => window.api.setColors({ panel: '#888', panelTexture: url })", f"assets/img/finiture/tex/{name}.webp")
        page.evaluate(SET_CAMERA, [az, el, dist, 1.5, (0, 1.2, 0), MODEL_CENTRE, W, H])
        page.wait_for_timeout(4500)
        for row, night in enumerate((False, True)):
            page.evaluate("(on) => window.api.setNight && window.api.setNight(on, { instant: true })", night)
            page.wait_for_timeout(900)
            shot = Image.open(io.BytesIO(page.screenshot(clip={"x": 0, "y": 0, "width": W, "height": H}))).convert("RGB")
            x, y = (i % 8) * cell_w, ((i // 8) * 2 + row) * (cell_h + head)
            draw.text((x + 4, y + 3), f"{name} / {'night' if night else 'day'}", fill="white")
            canvas.paste(shot.resize((cell_w, cell_h), Image.LANCZOS), (x, y + head))
    ctx.close()
    target = out / f"{tag}finishes.jpg"
    canvas.save(target, quality=86)
    print("saved", target)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--finish", default="doga-goffrato-ral9010")
    ap.add_argument("--panel", default="#e9e4db")
    ap.add_argument("--structure", default="#F9FAF7")
    ap.add_argument("--only", default="")
    ap.add_argument("--tag", default="")
    ap.add_argument("--no-picker", action="store_true")
    ap.add_argument("--tier", default="high", help="high or low; headless Chromium has no GPU and would pick low by itself")
    ap.add_argument("--finishes", action="store_true", help="only a sheet of all the finishes, by day and by night")
    args = ap.parse_args()
    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    if args.finishes:
        httpd, base = serve()
        with sync_playwright() as p:
            browser = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
            shoot_finishes(browser, base, out, args.tag + "-" if args.tag else "", args)
            browser.close()
        httpd.shutdown()
        return
    cams = [c for c in CAMERAS if not args.only or c in args.only.split(",")]
    tag = args.tag + "-" if args.tag else ""
    httpd, base = serve()
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        shots, states = {}, ["day"]
        for theme, bg in THEMES.items():
            states, shots[theme] = shoot_cameras(browser, base, out, tag, theme, bg, args, cams)
        picker = None if args.no_picker else shoot_picker(browser, base, out, tag)
        browser.close()
    httpd.shutdown()
    for state in states:
        sheet(out, tag, state, cams, shots, picker)


if __name__ == "__main__":
    main()
