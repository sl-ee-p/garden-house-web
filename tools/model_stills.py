"""Still images rendered from the 3D model itself.

usage: python tools/model_stills.py [poster] [share] [swatches] [--samples N]

  poster    assets/img/modello-3d-poster.webp: the house from the viewer's starting corner on a
            transparent background. The pages show it when WebGL is missing or the model fails.
  share     assets/img/og-configuratore-1200x630.jpg: the house by day and by night, for links to
            the configurator. (The other pages share a photo.)
  swatches  assets/img/finiture/sw/<finish>-240.webp: every panel finish as the model shows it,
            a lit, slightly angled close-up of the left wall. The configurator's finish picker
            uses them, so a swatch looks like what it does to the model.

The poster and the share image are path traced with Blender (tools/viewer/blender/still.py, a few
minutes each) from the copy of the house that `npm run model` leaves in tools/viewer/.cache/. The
swatches come out of js/viewer3d.js and assets/model/sally.glb as they are in the working tree.
Run it again after changing the model, the light or tools/panel_textures.py.
Needs Playwright, Pillow and Blender (see tools/README.md).
"""
import argparse
import io
import pathlib
import subprocess
import tempfile

from PIL import Image
from playwright.sync_api import sync_playwright

from _server import ROOT, serve
from model_sheet import MODEL_CENTRE, SET_CAMERA

PAGE = """<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:transparent}#host{width:%(w)dpx;height:%(h)dpx}</style></head>
<body><div id="host"></div><script type="module">
import * as V from './js/viewer3d.js';
window.api = await V.mount(document.getElementById('host'), {
  modelUrl: 'assets/model/sally.glb', label: 'still', tier: 'high',
  colors: { structure: '#F9FAF7', panel: '#e9e4db', panelTexture: '%(texture)s' },
});
window.ready = true;
</script></body></html>"""
ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
DEFAULT = "assets/img/finiture/tex/doga-goffrato-ral9010.webp"


def open_viewer(browser, base, w, h, texture):
    page = browser.new_context(viewport={"width": w, "height": h}, device_scale_factor=2, reduced_motion="reduce").new_page()
    page.set_default_timeout(120000)
    html = PAGE % {"w": w, "h": h, "texture": texture}
    page.route(base + "__still.html", lambda r: r.fulfill(body=html, content_type="text/html"))
    page.goto(base + "__still.html")
    page.wait_for_function("window.ready", timeout=120000)
    return page


def shot(page):
    size = page.viewport_size
    return Image.open(io.BytesIO(page.screenshot(clip={"x": 0, "y": 0, **size}, omit_background=True)))


def render(state, width, height, samples):
    """The house from the viewer's starting corner, path traced, on a transparent background."""
    viewer = ROOT / "tools/viewer"
    with tempfile.TemporaryDirectory() as tmp:
        relief, out = pathlib.Path(tmp) / "relief.png", pathlib.Path(tmp) / "still.png"
        # the bottom half of a finish is the relief of its two faces, one under the other
        sheet = Image.open(ROOT / DEFAULT).convert("L")
        sheet.crop((0, sheet.height // 2, sheet.width, sheet.height)).save(relief)
        subprocess.run(["blender", "-b", "--factory-startup", "--python-exit-code", "1", "-P", str(viewer / "blender/still.py"), "--",
                        str(viewer / ".cache/still.glb"), str(out), state, str(width), str(height), str(samples), str(relief)],
                       check=True, stdout=subprocess.DEVNULL)
        return Image.open(out).copy()


def save(image, name, **how):
    target = ROOT / "assets/img" / name
    image.save(target, **how)
    print("saved", target.relative_to(ROOT), f"{target.stat().st_size / 1024:.0f} KB")


def poster(samples):
    # the stage's own proportions (640 x 520), at twice the size it is shown
    save(render("day", 1280, 1040, samples), "modello-3d-poster.webp", quality=84, method=6)


def share(samples):
    canvas = Image.new("RGB", (1200, 630), "#0a0a0a")
    for i, state in enumerate(("day", "night")):
        house = render(state, 1000, 812, samples).resize((690, 560), Image.LANCZOS)
        half = house.crop((45, 0, 645, 560))
        canvas.paste(half, (600 * i, 30), half)
    save(canvas, "og-configuratore-1200x630.jpg", quality=88)


def swatches(browser, base):
    out = ROOT / "assets/img/finiture/sw"
    out.mkdir(exist_ok=True)
    # the proportions of the brochure photos the picker used before (378 x 423)
    page = open_viewer(browser, base, 378, 423, DEFAULT)
    for texture in sorted((ROOT / "assets/img/finiture/tex").glob("*.webp")):
        page.evaluate("(url) => window.api.setColors({ panel: '#888', panelTexture: url })", f"assets/img/finiture/tex/{texture.name}")
        # two boards of the left wall (the lit side), seen from the front corner
        page.evaluate(SET_CAMERA, [-58, 9, 6.0, 6.4, (-1.31, 1.26, 0.1), MODEL_CENTRE, 378, 423])
        page.wait_for_timeout(5000)  # the finish sweeps in, slowly without a GPU
        target = out / f"{texture.stem}-240.webp"
        shot(page).convert("RGB").resize((240, 269), Image.LANCZOS).save(target, quality=84, method=6)
        print("saved", target.relative_to(ROOT), f"{target.stat().st_size / 1024:.1f} KB")
    page.context.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("what", nargs="*", default=["poster", "share", "swatches"])
    ap.add_argument("--samples", type=int, default=500)
    args = ap.parse_args()
    if "poster" in args.what:
        poster(args.samples)
    if "share" in args.what:
        share(args.samples)
    if "swatches" in args.what:
        httpd, base = serve()
        with sync_playwright() as p:
            browser = p.chromium.launch(args=ARGS)
            swatches(browser, base)
            browser.close()
        httpd.shutdown()


if __name__ == "__main__":
    main()
