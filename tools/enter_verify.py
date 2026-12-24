"""Checks of the entrance in the real pages, from the home page's buttons to the configurator.

usage: python tools/enter_verify.py [--shots DIR]

Served with the production Content-Security-Policy, like model_verify.py. It checks that:
  - both buttons, in Italian and in English, walk into the house and come out in the configurator,
    which ends as it always is (canvas in its box, daylight, working views);
  - what the browser shows around the change of page is only the plain colour of the light;
  - a click or Escape skips the walk, and hurries the way out; the second walk is like the first; Back finds the home page as it was;
  - ctrl-click, reduced motion, no WebGL, no storage and a model that never loaded give a plain link;
  - opening the configurator directly is untouched, and a model that fails does not leave it covered.
The camera's path is checked by enter_film.py. Software rendering cannot keep up with a full screen, so
the pages are drawn at 0.3 pixels per CSS pixel, and most walks end early by their rule for weak devices.
"""
import argparse
import base64
import functools
import http.server
import io
import pathlib
import threading

from PIL import Image, ImageStat
from playwright.sync_api import sync_playwright

from _server import ROOT
from model_verify import ARGS, NO_WEBGL, Handler, check, failures, watch

LIGHT = (0xF5, 0xC7, 0x8F)
PAGES = {"it": ("", "configura.html"), "en": ("en/", "en/configure.html")}
shots = None
# Software rendering lets frames pile up for a minute: wait for each of them, as a graphics card would,
# and look the finish up without its filtering, by far the most expensive part for a processor.
QUICK = """{
  const P = WebGL2RenderingContext.prototype, source = P.shaderSource, clear = P.clear, raf = window.requestAnimationFrame;
  let gl = null;
  P.shaderSource = function (s, text) {
    source.call(this, s, text.replace('#version 300 es', '#version 300 es\\n#define textureGrad(t, p, x, y) textureLod(t, p, 2.0)'));
  };
  P.clear = function (bits) { gl = this; clear.call(this, bits); };
  window.requestAnimationFrame = (f) => raf.call(window, (t) => {
    gl = null;
    f(t);
    if (gl) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  });
}"""


def context(browser, **more):
    ctx = browser.new_context(viewport={"width": 480, "height": 700}, device_scale_factor=0.3, **more)
    ctx.add_init_script(QUICK)
    return ctx


def home(ctx, base, path="", see3d=True):
    page = ctx.new_page()
    seen = watch(page, base)
    page.goto(base + path, wait_until="load")
    if see3d:
        page.evaluate("document.querySelector('[data-showcase]').scrollIntoView({ behavior: 'instant' })")
        page.wait_for_selector(".showcase.is-live")
        page.wait_for_selector('link[rel="prefetch"]', state="attached")
        page.wait_for_timeout(1500)
    return page, seen


def until(page, js, seconds=60):
    """wait_for_function compiles its text in the page, which the policy forbids."""
    for _ in range(seconds * 5):
        if page.evaluate(js):
            return
        page.wait_for_timeout(200)
    raise RuntimeError("never true: " + js)


def settled(page, path):
    """Wait for the configurator, whatever led to it, to be a page like any other."""
    page.wait_for_url("**/" + path)
    page.wait_for_selector("[data-viewer-stage] canvas", state="attached")
    until(page, "!document.querySelector('.entrance') && !document.documentElement.classList.contains('arriving')")


def record(page):
    frames = []
    cdp = page.context.new_cdp_session(page)

    def on_frame(e):
        frames.append((e["metadata"]["timestamp"], e["data"]))
        cdp.send("Page.screencastFrameAck", {"sessionId": e["sessionId"]})

    cdp.on("Page.screencastFrame", on_frame)
    cdp.send("Page.startScreencast", {"format": "png", "everyNthFrame": 1})
    return cdp, frames


def is_light(image):
    stat = ImageStat.Stat(image)
    return all(abs(m - c) < 3 for m, c in zip(stat.mean, LIGHT)) and max(stat.stddev) < 2


def crossing(browser, base):
    for lang, (path, target) in PAGES.items():
        for way in ("box", "front"):
            ctx = context(browser)
            page, seen = home(ctx, base, path)
            link = page.locator(f'[data-enter="{way}"]')
            link.scroll_into_view_if_needed()
            page.wait_for_timeout(400)
            cdp, frames = record(page)
            link.click()
            check(f"{lang}, {way}: the walk starts on the page", page.locator(".entrance canvas").count() == 1)
            settled(page, target)
            page.wait_for_timeout(500)
            cdp.send("Page.stopScreencast")
            images = [Image.open(io.BytesIO(base64.b64decode(f))).convert("RGB") for _, f in sorted(frames)]  # (they do not always come in order)
            if shots:
                for i, im in enumerate(images):
                    im.save(shots / f"{lang}-{way}-{i:03d}.png")
            lit = [i for i, im in enumerate(images) if is_light(im)]
            solid = bool(lit) and all(is_light(im) for im in images[lit[0]:lit[-1] + 1])
            check(f"{lang}, {way}: only the light around the change of page", solid and len(lit) > 1, f"{len(images)} frames, light {lit[:1]} to {lit[-1:]}")
            state = page.evaluate("""() => { const c = document.querySelector('[data-viewer-stage] canvas'), r = c.getBoundingClientRect();
              const s = document.querySelectorAll('[data-viewer-stage]'), p = c.closest('[data-viewer-stage]').getBoundingClientRect();
              return { stages: s.length, fits: Math.abs(r.width - p.width) < 1 && Math.abs(r.height - p.height) < 1, ratio: p.width / p.height,
                seen: p.top >= 0 && p.bottom <= innerHeight + 1, night: document.querySelector('[data-viewer-night]').getAttribute('aria-checked') } }""")
            check(f"{lang}, {way}: the configurator is itself again", state["stages"] == 1 and state["fits"] and abs(state["ratio"] - 640 / 520) < 0.01 and state["night"] == "false", str(state))
            check(f"{lang}, {way}: the whole model is on the screen", state["seen"])
            page.locator('[data-viewer-place="door"]').click()
            until(page, "document.querySelector('[data-viewer-place=\"door\"]').getAttribute('aria-pressed') === 'true'")
            check(f"{lang}, {way}: no errors under the production CSP", not seen["errors"], "; ".join(seen["errors"][:3]))
            ctx.close()


def again(browser, base):
    ctx = context(browser)
    page, seen = home(ctx, base)
    link = page.locator('[data-enter="box"]')
    link.scroll_into_view_if_needed()
    page.wait_for_timeout(400)
    before = page.evaluate("scrollY")
    link.click()
    page.wait_for_timeout(200)
    page.keyboard.press("Escape")
    page.wait_for_url("**/configura.html")
    page.wait_for_load_state("load")
    check("skip: Escape goes on at once, with no light", not page.evaluate("document.documentElement.classList.contains('arriving') || !!window.GH_ARRIVE"))
    page.go_back(wait_until="load")
    page.wait_for_selector(".showcase.is-live")
    page.wait_for_timeout(1500)
    state = page.evaluate("({ layer: !!document.querySelector('.entrance'), home: !!document.querySelector('[data-showcase-stage] > [data-showcase-canvas] canvas'), y: scrollY })")
    check("back: the home page is as it was", not state["layer"] and state["home"] and abs(state["y"] - before) < 5, f"{state}, was {before}")
    page.locator('[data-enter="box"]').click()
    check("again: the walk is the same", page.locator(".entrance:not(.entrance--front) canvas").count() == 1)
    settled(page, "configura.html")
    check("again: no errors", not seen["errors"], "; ".join(seen["errors"][:3]))
    ctx.close()

    # a page that the browser really froze and brought back runs pagehide and no new load
    ctx = context(browser)
    page, seen = home(ctx, base)
    page.evaluate("document.querySelector('[data-enter=\"box\"]').addEventListener('click', () => setTimeout(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })), 300))")
    page.locator('[data-enter="box"]').click()
    page.wait_for_timeout(1500)
    state = page.evaluate("({ layer: !!document.querySelector('.entrance'), home: !!document.querySelector('[data-showcase-stage] > [data-showcase-canvas] canvas') })")
    check("back, from the browser's memory: the canvas is in its box, the layer gone", not state["layer"] and state["home"] and not seen["errors"], f"{state} {seen['errors'][:2]}")
    ctx.close()


def plain(browser, base):
    def goes(name, page, click=None):
        link = page.locator('[data-enter="box"]')
        link.scroll_into_view_if_needed()
        (click or link.click)()
        page.wait_for_url("**/configura.html")
        check(f"plain link: {name}", not page.evaluate("!!window.GH_ARRIVE"))

    ctx = context(browser, reduced_motion="reduce")
    page = ctx.new_page()
    watch(page, base)
    page.goto(base)
    page.evaluate("document.querySelector('[data-showcase]').scrollIntoView({ behavior: 'instant' })")
    page.wait_for_selector(".showcase.is-live")
    goes("reduced motion", page)
    ctx.close()

    ctx = context(browser)
    ctx.add_init_script(NO_WEBGL)
    page, _ = home(ctx, base, see3d=False)
    goes("no WebGL", page)
    ctx.close()

    ctx = context(browser)
    page, _ = home(ctx, base)
    with ctx.expect_page() as other:
        page.locator('[data-enter="box"]').click(modifiers=["Control"])
    other.value.wait_for_load_state()
    check("plain link: ctrl-click opens a tab and leaves the page alone", "configura" in other.value.url and page.locator(".entrance").count() == 0)
    ctx.close()

    ctx = context(browser)
    page = ctx.new_page()
    watch(page, base)
    page.route("**/sally.glb*", lambda r: r.abort())
    page.goto(base)
    link = page.locator('[data-enter="front"]')
    link.scroll_into_view_if_needed()
    link.click()
    page.wait_for_url("**/configura.html")
    check("plain link: closing button with no model", not page.evaluate("!!window.GH_ARRIVE"))
    ctx.close()

    ctx = context(browser)
    ctx.add_init_script("Object.defineProperty(window, 'sessionStorage', { get() { throw new Error('blocked'); } })")
    page, seen = home(ctx, base)
    page.locator('[data-enter="box"]').click()
    page.wait_for_url("**/configura.html")
    page.wait_for_load_state("load")
    check("no storage: the walk ends in a configurator that opens as usual", page.locator(".entrance").count() == 0 and not seen["errors"], "; ".join(seen["errors"][:2]))
    ctx.close()


def direct(browser, base):
    ctx = context(browser)
    page = ctx.new_page()
    seen = watch(page, base)
    page.goto(base + "configura.html", wait_until="networkidle")
    # (whether it already turned to 3D says nothing: headless Chromium moves its pointer on its own)
    state = page.evaluate("({ covered: document.documentElement.classList.contains('arriving'), layer: !!document.querySelector('.entrance'), scroll: scrollY })")
    check("direct: the configurator opens as before, uncovered", state == {"covered": False, "layer": False, "scroll": 0} and not seen["errors"], f"{state} {seen['errors'][:2]}")
    ctx.close()

    ctx = context(browser)
    ctx.add_init_script("sessionStorage.setItem('gh-arrive', JSON.stringify({ at: Date.now() }))")
    page = ctx.new_page()
    watch(page, base)
    page.route("**/sally.glb*", lambda r: r.abort())
    page.goto(base + "configura.html", wait_until="load")
    until(page, "!document.documentElement.classList.contains('arriving')", 5)
    check("arrival with no model: the light goes and the poster stands in", page.locator("[data-viewer-stage] .viewer-poster").count() == 1)
    ctx.close()

    ctx = context(browser)
    ctx.add_init_script("sessionStorage.setItem('gh-arrive', JSON.stringify({ at: Date.now() }))")
    page = ctx.new_page()
    page.route("**/js/signature.js", lambda r: r.abort())
    page.goto(base + "configura.html", wait_until="load")
    page.wait_for_timeout(7000)
    hidden = page.evaluate("getComputedStyle(document.body, '::before').visibility")
    check("arrival with a broken script: the light still goes", hidden == "hidden", hidden)
    ctx.close()


def main():
    global shots
    ap = argparse.ArgumentParser()
    ap.add_argument("--shots", type=pathlib.Path)
    shots = ap.parse_args().shots
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(ROOT)))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{httpd.server_address[1]}/"
    with sync_playwright() as p:
        browser = p.chromium.launch(args=ARGS)
        for part in (direct, plain, again, crossing):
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
