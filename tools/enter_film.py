"""The entrance (viewer3d.js, `enter` and `arrive`) on a fake clock: checks of the camera's path and films.

usage: python tools/enter_film.py [--film DIR] [--fps N]

Without --film it only checks, with the drawing switched off (seconds). For the full walk from 24
starting angles, the one from the front, and the way out on the next page, on a wide and on a tall screen:
  - the camera never stops, and its speed never jumps from one frame to the next,
  - it stays 25 cm or more away from the walls and the door's leaf,
  - the handle and the door only move while the camera is in front of them,
  - the first frame draws the house where the box on the page had it, within a pixel, and as bright.
--film renders every frame of the two walks and the way out into DIR, with a contact sheet of each,
and a video if there is an ffmpeg. Needs Playwright and Pillow (see tools/README.md).
"""
import argparse
import base64
import math
import pathlib
import shutil
import subprocess
import sys

from PIL import Image
from playwright.sync_api import sync_playwright

from _server import serve

SCREENS = {"wide": ((1440, 900), (596, 130, 748, 641)), "tall": ((390, 844), (21, 560, 348, 348))}  # screen, box (x, y, w, h)
VEIL = "#F5C78F"
HTML = """<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%%;background:#0a0a0a;overflow:hidden}#host{position:fixed;left:%dpx;top:%dpx;width:%dpx;height:%dpx}
#host.full{inset:0;width:auto;height:auto}</style></head><body><div id="host"></div><script>
let T = 1000, queue = [];
performance.now = () => T;
window.requestAnimationFrame = (f) => queue.push(f);
window.cancelAnimationFrame = () => {};
window.tick = (ms) => { T += ms; const q = queue; queue = []; q.forEach((f) => f(T)); };
</script><script type="module">
const V = await import('./js/viewer3d.js');
const host = document.getElementById('host');
const api = window.api = await V.mount(host, { modelUrl: 'assets/model/sally.glb', label: 'film', tier: 'high', night: %s,
  colors: { structure: '#F9FAF7', panel: '#e9e4db', panelTexture: '%s' } });
const { model, renderer, controls } = api.internals;
await api.finishReady();
await api.prepare();
tick(16); tick(1000); tick(16);
const V3 = api.camera.position.constructor;
// one frame of a film: the clock runs at 60 frames a second (slower looks like a weak device to
// the viewer), only the last of them is drawn
window.advance = (ms) => {
  const draw = renderer.render, n = Math.ceil(ms / 17);
  renderer.render = () => {};
  for (let i = 1; i < n; i++) tick(ms / n);
  renderer.render = draw;
  tick(ms / n);
};
window.quiet = () => { renderer.render = () => {}; };
window.turnTo = (deg) => {
  const c = api.camera, t = controls.target, d = c.position.clone().sub(t), flat = Math.hypot(d.x, d.z), a = deg * Math.PI / 180;
  c.position.set(t.x + flat * Math.sin(a), c.position.y, t.z + flat * Math.cos(a));
  controls.update(); tick(16);
};
// the corners of the house on the screen
const corners = () => {
  const r = host.getBoundingClientRect(), out = [];
  api.camera.updateMatrixWorld();
  for (const x of [-1.3191, 1.3191]) for (const y of [0, 2.5425]) for (const z of [-0.9314, 0.9039]) {
    const p = new V3(x, y, z).add(model.position).project(api.camera);
    out.push([r.left + (p.x + 1) / 2 * r.width, r.top + (1 - p.y) / 2 * r.height]);
  }
  return out;
};
window.go = (mode) => {
  const before = corners(), box = host.getBoundingClientRect(), exposure = renderer.toneMappingExposure;
  api.setNight(mode !== 'arrive', { instant: true });
  window.veil = 0; window.done = false; window.settled = 0;
  const onVeil = (v, u) => { window.veil = v; window.settled = u; }, onEnd = () => { window.done = true; };
  host.classList.add('full');
  if (mode === 'arrive') api.arrive({ box: () => box, onVeil, onEnd });
  else api.enter({ box: mode === 'grow' ? box : null, onVeil, onEnd });
  const after = corners();
  window.sameLight = renderer.toneMappingExposure === exposure;
  return Math.max(...before.map((p, i) => Math.hypot(p[0] - after[i][0], p[1] - after[i][1])));
};
window.back = () => { host.classList.remove('full'); api.leave(); return corners(); };
window.corners = corners;
const door = model.getObjectByName('door'), handle = model.getObjectByName('handle');
window.state = () => ({ at: api.camera.position.clone().sub(model.position).toArray(), door: door.rotation.y, handle: -handle.rotation.z, veil, done });
window.shot = () => { const c = api.canvas; renderer.render(api.internals.scene, api.camera); return c.toDataURL('image/png').split(',')[1]; };
window.ready = 1;
</script></body></html>"""
FINISH = "assets/img/finiture/tex/doga-goffrato-ral9010.webp"
HINGE, LEAF = (0.786, 0.9082), 0.884
failures = []


def check(name, ok, detail=""):
    print(("ok    " if ok else "FAIL  ") + name + (f"  ({detail})" if detail else ""), flush=True)
    if not ok:
        failures.append(name)


def to_box(p, lo, hi):
    return math.dist(p, [min(max(v, a), b) for v, a, b in zip(p, lo, hi)])


def clearance(p, door):
    """From the camera to the nearest wall or to the leaf, turned by `door`."""
    walls = [((-1.32, 0, 0.80), (-0.064, 2.54, 0.905)), ((0.743, 0, 0.80), (1.32, 2.54, 0.905)), ((-1.32, 1.95, 0.80), (1.32, 2.54, 0.905)),
             ((-1.32, 0, -0.932), (1.32, 2.54, -0.87)), ((-1.32, 0, -0.93), (-1.26, 2.54, 0.9)), ((1.26, 0, -0.93), (1.32, 2.54, 0.9)),
             ((-1.32, 2.3, -0.93), (1.32, 2.54, 0.9))]
    near = min(to_box(p, *w) for w in walls)
    dx, dz = -math.cos(door), math.sin(door)  # along the leaf, from the hinge
    t = min(max((p[0] - HINGE[0]) * dx + (p[2] - HINGE[1]) * dz, 0), LEAF)
    return min(near, math.hypot(p[0] - HINGE[0] - t * dx, p[2] - HINGE[1] - t * dz) - 0.05)


def run(page, mode, dt=1000 / 60):
    jump = page.evaluate("(m) => go(m)", mode)
    states = [page.evaluate("state()")]
    while not states[-1]["done"]:
        page.evaluate("(dt) => tick(dt)", dt)
        states.append(page.evaluate("state()"))
        if len(states) > 600:
            raise RuntimeError("the shot does not end")
    return jump, states


def verify(page, screen):
    page.evaluate("quiet()")
    worst = {}

    def note(name, value, where, low):
        old = worst.get(name)
        if old is None or (value < old[0] if low else value > old[0]):
            worst[name] = (value, where)

    times = {}
    for mode, angles in (("grow", range(-165, 196, 15)), ("front", [35]), ("arrive", [35])):
        for angle in angles:
            page.evaluate("(a) => turnTo(a)", angle)
            jump, states = run(page, mode)
            if mode == "arrive":
                states.reverse()  # the same walk backwards has to pass the same checks
            where = f"{mode} {angle}"
            if mode == "grow":
                note("jump", jump, where, False)
                note("light", page.evaluate("+sameLight"), where, True)
            times.setdefault(mode, []).append(len(states) / 60)
            # speed as the eye takes it: metres over the distance to what is looked at
            aim = (0.34, 1.4, -0.93)
            speed = [math.dist(a["at"], b["at"]) / math.dist(b["at"], aim) * 60 for a, b in zip(states, states[1:])]
            settled = speed[24:-1]
            note("slowest", min(settled), where, True)
            note("jerk", max(abs(b - a) for a, b in zip(speed, speed[1:-1])), where, False)
            note("room", min(clearance(s["at"], s["door"]) for s in states), where, True)
            for s in states:
                x, _, z = s["at"]
                if 0.02 < s["door"] < 1.55 or s["handle"] > 0.02:
                    note("angle", abs(math.degrees(math.atan2(x - 0.34, z - 0.9))) if z > 1 else 0, where, False)
            outside = max(i for i, s in enumerate(states) if s["at"][2] >= 1.8)  # (it may start behind the house)
            opened = states[outside + 1]
            note("open", math.degrees(opened["door"]), where, True)
            note("veil", states[-1]["veil"], where, True)
            page.evaluate("back()")
    show = lambda k: f"{worst[k][0]:.2f} at {worst[k][1]}"
    check(f"{screen}: the first full-screen frame is the picture in the box", worst["jump"][0] < 1, show("jump") + " px")
    check(f"{screen}: and just as bright", worst["light"][0] == 1)
    check(f"{screen}: the camera never stops", worst["slowest"][0] > 0.12, show("slowest"))
    check(f"{screen}: its speed never jumps", worst["jerk"][0] < 0.35, show("jerk"))
    check(f"{screen}: 25 cm from the walls and the leaf", worst["room"][0] >= 0.25, show("room") + " m")
    check(f"{screen}: handle and door move in view", worst["angle"][0] < 60, show("angle") + " degrees")
    check(f"{screen}: the door is open when the camera reaches it", worst["open"][0] > 80, show("open") + " degrees")
    check(f"{screen}: the plain colour covers everything at the end", worst["veil"][0] == 1)
    print("      seconds:", ", ".join(f"{m} {min(t):.1f} to {max(t):.1f}" for m, t in times.items()))
    # the arrival ends where the page has the model
    page.evaluate("turnTo(35)")
    home = page.evaluate("back()")
    page.evaluate("go('arrive')")
    while not page.evaluate("done"):
        page.evaluate("tick(16)")
    end = page.evaluate("corners()")
    box = page.evaluate("back()")
    off = max(math.dist(a, b) for a, b in zip(end, box))
    check(f"{screen}: the arrival ends in the box", off < 1 and max(math.dist(a, b) for a, b in zip(home, box)) < 1, f"{off:.2f} px")


def over(png, veil, back=(10, 10, 10)):
    image = Image.open(png).convert("RGBA")
    flat = Image.alpha_composite(Image.new("RGBA", image.size, back + (255,)), image).convert("RGB")
    return Image.blend(flat, Image.new("RGB", flat.size, VEIL), veil)


def film(page, screen, out, fps):
    ffmpeg = shutil.which("ffmpeg")
    for mode in ("grow", "front", "arrive"):
        page.evaluate("turnTo(35)")
        page.evaluate("(m) => go(m)", mode)
        frames = []
        while True:
            # read back in the task that drew it: afterwards the browser may have cleared it
            data = page.evaluate("(dt) => { advance(dt); return [shot(), state()]; }", 1000 / fps)
            path = out / f"{screen}-{mode}-{len(frames):03d}.png"
            path.write_bytes(base64.b64decode(data[0]))
            over(path, data[1]["veil"]).save(path)
            frames.append(path)
            if data[1]["done"]:
                break
        page.evaluate("back()")
        pick = [frames[round(i * (len(frames) - 1) / 11)] for i in range(12)]
        images = [Image.open(p) for p in pick]
        w = 400 if screen == "wide" else 200
        h = round(images[0].height * w / images[0].width)
        cols = 4 if screen == "wide" else 6
        sheet = Image.new("RGB", (cols * (w + 4), 12 // cols * (h + 4)))
        for i, im in enumerate(images):
            sheet.paste(im.resize((w, h)), (i % cols * (w + 4), i // cols * (h + 4)))
        sheet.save(out / f"sheet-{screen}-{mode}.png")
        print("film", screen, mode, len(frames), "frames", flush=True)
        if ffmpeg:
            subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-framerate", str(fps), "-i", out / f"{screen}-{mode}-%03d.png",
                            "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-pix_fmt", "yuv420p", "-crf", "18", out / f"{screen}-{mode}.mp4"], check=True)


def serve_html(html):
    return lambda route: route.fulfill(body=html, content_type="text/html")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--film", type=pathlib.Path)
    ap.add_argument("--fps", type=int, default=20)
    args = ap.parse_args()
    httpd, base = serve()
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        for screen, ((w, h), box) in SCREENS.items():
            scale = 0.6 if args.film and screen == "wide" else 1
            page = browser.new_page(viewport={"width": round(w * scale), "height": round(h * scale)})
            page.on("pageerror", lambda e: check("no errors", False, str(e)))
            page.on("console", lambda m: check("no console errors", False, m.text) if m.type == "error" else None)
            html = HTML % (*(round(v * scale) for v in box), "true", FINISH)
            page.route(base + "__film.html", serve_html(html))
            page.goto(base + "__film.html")
            page.wait_for_function("window.ready === 1", polling=200, timeout=180000)
            if args.film:
                args.film.mkdir(parents=True, exist_ok=True)
                film(page, screen, args.film, args.fps)
            else:
                verify(page, screen)
            page.close()
        browser.close()
    httpd.shutdown()
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
