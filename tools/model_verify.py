"""Checks of the 3D viewer in the real pages, served with the production Content-Security-Policy.

usage: python tools/model_verify.py

The pages are served from the working tree with the CSP header of .htaccess, so anything the
policy would block on the live site fails here too. It checks, and prints one line per check:
  - the configurator loads the 3D model with no console error, CSP violation or failed request,
    and asks for nothing but its own files;
  - every panel finish and a few frame colours apply (label and texture request);
  - the day/night switch darkens the picture, and the state survives a rotation of the
    screen and a lost-and-restored WebGL context;
  - the paved base goes away and comes back with its switch (configurator and home page);
  - the camera places (door, light window, inside) and the opening door work, in Italian and in
    English, and the light of the open door is only fetched then;
  - the orbit stays under the roof plane and above the ground;
  - without WebGL, or when the model cannot be fetched, the poster takes the stage with no
    change of layout (configurator and home page);
  - the phone layout has no horizontal overflow and the views fit;
  - on the home page the model follows the page into the night until the switch is used.
Needs Playwright and Pillow (see tools/README.md).
"""
import functools
import http.server
import io
import re
import threading

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import sync_playwright

from _server import ROOT

CSP = re.search(r'Content-Security-Policy "([^"]+)"', (ROOT / ".htaccess").read_text()).group(1)
ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
NO_WEBGL = "HTMLCanvasElement.prototype.getContext = () => null;"
failures = []


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Content-Security-Policy", CSP)
        super().end_headers()

    def log_message(self, *args):
        pass


def check(name, ok, detail=""):
    print(("ok    " if ok else "FAIL  ") + name + (f"  ({detail})" if detail else ""), flush=True)
    if not ok:
        failures.append(name)


def watch(page, base):
    seen = {"errors": [], "requests": []}
    page.on("console", lambda m: seen["errors"].append(m.text) if m.type == "error" or "content security policy" in m.text.lower() else None)
    page.on("pageerror", lambda e: seen["errors"].append(str(e)))
    page.on("requestfailed", lambda r: seen["errors"].append("failed " + r.url))
    page.on("request", lambda r: seen["requests"].append(r.url.replace(base, "")))
    page.set_default_timeout(120000)
    return seen


def brightness(page, selector):
    image = Image.open(io.BytesIO(page.locator(selector).screenshot())).convert("L")
    return ImageStat.Stat(image).mean[0]


def differ(a, b):
    a, b = (Image.open(io.BytesIO(x)).convert("L") for x in (a, b))
    return ImageStat.Stat(ImageChops.difference(a, b)).mean[0]


def start_3d(page):
    page.mouse.move(300, 300)  # the first sign of life switches the configurator to 3D
    page.wait_for_selector("[data-viewer-stage] canvas")
    page.wait_for_timeout(5000)


def configurator(browser, base):
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    page = ctx.new_page()
    seen = watch(page, base)
    page.goto(base + "configura.html", wait_until="networkidle")
    start_3d(page)
    foreign = [u for u in seen["requests"] if u.startswith("http")]
    check("configurator: 3D model loads under the production CSP", not seen["errors"], "; ".join(seen["errors"][:3]))
    check("configurator: only the site's own files are requested", not foreign, ", ".join(foreign[:3]))
    # (the 2D drawing asks for its own small copy of the texture, in tex/flat/)
    wanted = sorted({u for u in seen["requests"] if "sally.glb" in u or ("/tex/" in u and "/tex/flat/" not in u) or "viewer3d" in u})
    check("configurator: the 3D view asks for the viewer, the model and one texture", len(wanted) == 3, ", ".join(wanted))

    names = page.locator('input[name="pannelli"]').evaluate_all("els => els.map(e => e.value)")
    for value in names:
        page.locator(f'input[name="pannelli"][value="{value}"]').check(force=True)
        page.wait_for_timeout(250)
    page.wait_for_timeout(3000)
    textures = {u for u in seen["requests"] if "/tex/" in u and "/tex/flat/" not in u}
    flat = {u for u in seen["requests"] if "/tex/flat/" in u}
    label = page.locator("[data-viewer-stage] canvas").get_attribute("aria-label")
    check(f"configurator: all {len(names)} finishes apply", len(textures) == len(names) == len(flat) and not seen["errors"], f"{len(textures)} textures, {len(flat)} for the drawing, label: {label}")
    for value in ("ral-6011", "ral-2003", "ral-9010"):
        page.locator(f'input[name="struttura"][value="{value}"]').check(force=True)
        page.wait_for_timeout(300)
    check("configurator: frame colours apply", not seen["errors"])

    stage = "[data-viewer-stage]"
    base = page.locator("[data-viewer-base]")
    shots = [page.locator(stage).screenshot()]  # by day: at night the paving is too dark to tell apart
    for _ in range(2):
        base.click()
        page.wait_for_timeout(2500)
        shots.append(page.locator(stage).screenshot())
    check("base: the switch hides the paving and brings it back", differ(shots[0], shots[1]) > 2 and differ(shots[0], shots[2]) < 0.5 and base.get_attribute("aria-pressed") == "true" and not seen["errors"],
          f"difference {differ(shots[0], shots[1]):.1f}, then {differ(shots[0], shots[2]):.1f}")
    day = brightness(page, stage)
    switch = page.locator("[data-viewer-night]")
    switch.click()
    page.wait_for_timeout(4000)
    night = brightness(page, stage)
    check("day/night: the switch darkens the model", switch.get_attribute("aria-checked") == "true" and night < day * 0.75, f"mean {day:.0f} -> {night:.0f}")
    page.set_viewport_size({"width": 900, "height": 1280})
    page.wait_for_timeout(1500)
    page.set_viewport_size({"width": 1280, "height": 900})
    page.wait_for_timeout(2500)
    turned = brightness(page, stage)
    check("day/night: the state survives a change of orientation", abs(turned - night) < 6 and switch.get_attribute("aria-checked") == "true", f"mean {turned:.0f}")
    page.evaluate("""() => { const gl = document.querySelector('[data-viewer-stage] canvas').getContext('webgl2');
      window.lose = gl.getExtension('WEBGL_lose_context'); window.lose.loseContext(); }""")
    page.wait_for_timeout(800)
    page.evaluate("window.lose.restoreContext()")
    page.wait_for_timeout(5000)
    restored = brightness(page, stage)
    check("day/night and finish: the picture comes back after a lost WebGL context", abs(restored - night) < 6 and not seen["errors"], f"mean {restored:.0f}; " + "; ".join(seen["errors"][:2]))
    ctx.close()


def orbit(browser, base):
    ctx = browser.new_context(viewport={"width": 900, "height": 720})
    page = ctx.new_page()
    watch(page, base)
    html = """<!doctype html><body style="margin:0"><div id="host" style="width:900px;height:720px"></div><script type="module">
      import * as V from './js/viewer3d.js';
      window.api = await V.mount(document.getElementById('host'), { modelUrl: 'assets/model/sally.glb', label: 'x', colors: { structure: '#fff', panel: '#ddd' } });
    </script></body>"""
    page.route(base + "__orbit.html", lambda r: r.fulfill(body=html, content_type="text/html"))
    page.goto(base + "__orbit.html")
    page.wait_for_function("window.api")
    worst_high, worst_low = 0, 9
    for dy, wheel in ((900, 0), (900, -4000), (900, 4000), (-900, 0)):
        page.mouse.move(450, 360)
        if wheel:
            page.mouse.wheel(0, wheel)
        page.mouse.down()
        page.mouse.move(450, 360 + dy, steps=12)
        page.mouse.up()
        page.wait_for_timeout(1500)
        y, roof = page.evaluate("[window.api.camera.position.y, window.api.roofY]")
        worst_high, worst_low = max(worst_high, y / roof), min(worst_low, y)
    check("orbit: the camera stays under the roof plane and above the ground", worst_high <= 0.975 and worst_low > 0.3, f"highest {worst_high:.3f} of the roof height, lowest {worst_low:.2f} m")
    ctx.close()


def fallback(browser, base):
    for why in ("no WebGL", "model not found"):
        ctx = browser.new_context(viewport={"width": 1280, "height": 900})
        if why == "no WebGL":
            ctx.add_init_script(NO_WEBGL)
        else:
            ctx.route("**/sally.glb*", lambda r: r.abort())
        page = ctx.new_page()
        page.set_default_timeout(120000)
        page.goto(base + "configura.html", wait_until="networkidle")
        page.locator('[data-view="3d"]').click()
        page.wait_for_selector("[data-viewer-stage] .viewer-poster")
        for _ in range(100):  # (wait_for_function would need 'unsafe-eval', which the policy refuses)
            if page.evaluate("document.querySelector('.viewer-poster').naturalWidth > 0"):
                break
            page.wait_for_timeout(200)
        box = page.locator("[data-viewer-stage]").bounding_box()
        check(f"fallback ({why}): the configurator shows the poster in the same box", abs(box["width"] / box["height"] - 640 / 520) < 0.01, f"{box['width']:.0f} x {box['height']:.0f}")
        page.goto(base + "index.html", wait_until="networkidle")
        before = page.locator("[data-showcase-stage]").bounding_box()
        page.locator("[data-showcase]").scroll_into_view_if_needed()
        page.wait_for_selector("[data-showcase-canvas] .viewer-poster")
        after = page.locator("[data-showcase-stage]").bounding_box()
        check(f"fallback ({why}): the home page shows the poster with no layout shift", abs(before["height"] - after["height"]) < 1 and abs(before["width"] - after["width"]) < 1)
        ctx.close()


def places(browser, base):
    for path, names in (("configura.html", ["Esterno", "Porta", "Punto luce", "Interno", "Porta aperta"]),
                        ("en/configure.html", ["Outside", "Door", "Light window", "Inside", "Open door"])):
        ctx = browser.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
        page = ctx.new_page()
        seen = watch(page, base)
        page.goto(base + path, wait_until="networkidle")
        start_3d(page)
        stage, bar = "[data-viewer-stage]", page.locator("[data-viewer-places]")
        check(f"places ({path}): the buttons are named in the page's language", bar.locator("button").all_inner_texts() == names, ", ".join(bar.locator("button").all_inner_texts()))
        fetched = lambda: sum("sally-light-open" in u for u in seen["requests"])
        before = fetched()
        shots = {"home": page.locator(stage).screenshot()}
        for place in ("door", "window", "inside", "home"):
            page.locator(f'[data-viewer-place="{place}"]').click()
            page.wait_for_timeout(4000)
            shots[place + "-after" if place == "home" else place] = page.locator(stage).screenshot()
            pressed = page.locator('[data-viewer-place][aria-pressed="true"]').evaluate_all("els => els.map((e) => e.dataset.viewerPlace)")
            if pressed != [place]:
                check(f"places ({path}): {place} is marked as the current view", False, str(pressed))
        moved = [differ(shots["home"], shots[p]) for p in ("door", "window", "inside")]
        check(f"places ({path}): each view shows something else", min(moved) > 5 and differ(shots["door"], shots["window"]) > 5, ", ".join(f"{m:.0f}" for m in moved))
        door = page.locator("[data-viewer-door]")
        was = door.get_attribute("aria-pressed")
        door.click()
        page.wait_for_timeout(3000)
        shut = differ(shots["home"], page.locator(stage).screenshot())
        check(f"door ({path}): going in opens it, the button shuts it again", was == "true" and door.get_attribute("aria-pressed") == "false" and shut < 0.6 and differ(shots["home"], shots["home-after"]) > 1, f"difference with the first picture {shut:.2f}")
        check(f"door ({path}): its light is fetched once, when it first opens", before == 0 and fetched() == 1 and not seen["errors"], f"{before} then {fetched()}; " + "; ".join(seen["errors"][:2]))
        ctx.close()


def phone(browser, base):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    seen = watch(page, base)
    page.goto(base + "configura.html", wait_until="networkidle")
    page.locator('[data-view="3d"]').tap()
    page.wait_for_selector("[data-viewer-stage] canvas")
    page.wait_for_timeout(6000)
    overflow = page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
    boxes = page.locator("[data-viewer-night], [data-viewer-places] button").evaluate_all("els => els.map((e) => e.getBoundingClientRect()).map((r) => [r.left, r.right, r.height])")
    check("phone: no horizontal overflow, the switch and the views are on screen", overflow <= 0 and len(boxes) == 6 and all(b[0] >= 0 and b[1] <= 390 and b[2] >= 44 for b in boxes) and not seen["errors"], f"overflow {overflow}px")
    ctx.close()


def home(browser, base):
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    page = ctx.new_page()
    seen = watch(page, base)
    page.goto(base + "index.html", wait_until="networkidle")
    page.evaluate("document.querySelector('[data-showcase]').scrollIntoView()")
    page.wait_for_selector("[data-showcase-canvas] canvas")
    page.wait_for_timeout(6000)
    switch = page.locator("[data-showcase-night]")
    followed = switch.get_attribute("aria-checked")
    dark = brightness(page, "[data-showcase-canvas]")
    switch.click()
    page.wait_for_timeout(4000)
    light = brightness(page, "[data-showcase-canvas]")
    check("home: the model follows the page into the night, and the switch brings the day back",
          followed == "true" and switch.get_attribute("aria-checked") == "false" and light > dark * 1.2 and not seen["errors"],
          f"mean {dark:.0f} -> {light:.0f}; " + "; ".join(seen["errors"][:2]))
    page.evaluate("document.querySelector('[data-showcase-pause]').getAttribute('aria-pressed') === 'true' || document.querySelector('[data-showcase-pause]').click()")
    page.wait_for_timeout(2500)
    before = page.locator("[data-showcase-canvas]").screenshot()
    page.locator("[data-showcase-base]").click()
    page.wait_for_timeout(2500)
    gone = differ(before, page.locator("[data-showcase-canvas]").screenshot())
    check("home: the base's switch hides the paving", gone > 1 and page.locator("[data-showcase-base]").get_attribute("aria-pressed") == "false", f"difference {gone:.1f}")
    ctx.close()
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    watch(page, base)
    page.goto(base + "index.html", wait_until="networkidle")
    page.evaluate("document.querySelector('[data-showcase]').scrollIntoView()")
    page.wait_for_selector("[data-showcase-canvas] canvas")
    page.wait_for_timeout(5000)
    overflow = page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
    box = page.locator("[data-showcase-tools]").bounding_box()
    check("home, phone: the switches fit on the screen", overflow <= 0 and box["x"] >= 0 and box["x"] + box["width"] <= 390, f"overflow {overflow}px, tools from {box['x']:.0f} to {box['x'] + box['width']:.0f}")
    ctx.close()


def main():
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(ROOT)))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{httpd.server_address[1]}/"
    with sync_playwright() as p:
        browser = p.chromium.launch(args=ARGS)
        for part in (configurator, places, orbit, fallback, phone, home):
            try:
                part(browser, base)
            except Exception as e:  # keep going: one broken check must not hide the others
                check(part.__name__, False, str(e).splitlines()[0])
        browser.close()
    httpd.shutdown()
    print("all checks passed" if not failures else f"{len(failures)} failed")
    raise SystemExit(1 if failures else 0)


if __name__ == "__main__":
    main()
