"""Load and frame-time numbers for the 3D viewer on a throttled phone profile.

usage: python tools/model_perf.py [--runs N] [--switches N] [--tier high|low]

Mounts js/viewer3d.js in a bare page at 390x844, DPR 2, with the CPU throttled 4x (Chrome
DevTools protocol), and prints:
  - download sizes of the viewer bundle, the model and the default finish texture,
  - time from the start of the import to the first rendered frame,
  - frame times while the model turns (and, when the viewer has a night state, during the
    day/night switch),
  - GPU-side counters from renderer.info and the JS heap before and after a loop of finish
    switches (default 50), to catch leaks.

Headless Chromium renders WebGL in software (SwiftShader), so frame times are far slower than
on a real GPU and only make sense as a before/after comparison on the same machine.
"""
import argparse
import json
import statistics

from playwright.sync_api import sync_playwright

from _server import ROOT, serve

FINISHES = sorted(p.stem for p in (ROOT / "assets/img/finiture/tex").glob("*.webp"))

HARNESS = """<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:#0a0a0a}#host{width:390px;height:317px}</style></head>
<body><div id="host"></div><script type="module">
const t0 = performance.now();
const V = await import('./js/viewer3d.js');
const tImport = performance.now();
const api = await V.mount(document.getElementById('host'), {
  modelUrl: 'assets/model/sally.glb', label: 'perf', tier: '%(tier)s',
  colors: { structure: '#F9FAF7', panel: '#e9e4db', panelTexture: 'assets/img/finiture/tex/doga-goffrato-ral9010.webp' },
});
const tMount = performance.now();
requestAnimationFrame(() => requestAnimationFrame(() => {
  window.timing = { import: tImport - t0, mount: tMount - tImport, firstFrame: performance.now() - t0, tier: api.tier || '' };
}));
window.api = api;
window.frames = (ms) => new Promise((resolve) => {
  const out = []; let last = performance.now(); const end = last + ms;
  const tick = (now) => { out.push(now - last); last = now; if (now < end) requestAnimationFrame(tick); else resolve(out.slice(1)); };
  requestAnimationFrame(tick);
});
</script></body></html>"""


def stats(frames):
    frames = sorted(frames)
    if not frames:
        return "no frame in the interval"
    return f"median {statistics.median(frames):.1f} ms, p95 {frames[int(len(frames) * .95) - 1]:.1f} ms, n={len(frames)}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--switches", type=int, default=50)
    ap.add_argument("--throttle", type=float, default=4)
    ap.add_argument("--tier", default="", help="force the viewer's 'high' or 'low' tier (default: its own choice)")
    args = ap.parse_args()
    httpd, base = serve()
    for f in ("js/viewer3d.js", "assets/model/sally.glb", "assets/img/finiture/tex/doga-goffrato-ral9010.webp"):
        print(f"{f}: {(ROOT / f).stat().st_size / 1024:.1f} KB")
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist",
                                          "--enable-precise-memory-info", "--js-flags=--expose-gc"])
        loads = []
        for run in range(args.runs):
            ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
            page = ctx.new_page()
            errors = []
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(str(e)))
            cdp = ctx.new_cdp_session(page)
            cdp.send("Emulation.setCPUThrottlingRate", {"rate": args.throttle})
            html = HARNESS % {"tier": args.tier}
            page.route(base + "__perf.html", lambda r: r.fulfill(body=html, content_type="text/html"))
            page.goto(base + "__perf.html")
            page.wait_for_function("window.timing", timeout=180000)
            t = page.evaluate("window.timing")
            loads.append(t)
            print(f"run {run + 1}: import {t['import']:.0f} ms, mount {t['mount']:.0f} ms, first frame {t['firstFrame']:.0f} ms"
                  + (f", tier {t['tier']}" if t["tier"] else ""))
            if run < args.runs - 1:
                ctx.close()
                continue
            page.evaluate("window.api.setTurntable(true)")
            print("turntable frames:", stats(page.evaluate("window.frames(4000)")))
            if page.evaluate("typeof window.api.setNight === 'function'"):
                page.evaluate("window.api.setNight(true)")
                print("day>night switch frames:", stats(page.evaluate("window.frames(1400)")))
                print("night turntable frames:", stats(page.evaluate("window.frames(3000)")))
                page.evaluate("window.api.setNight(false)")
                page.evaluate("window.frames(1400)")
            page.evaluate("window.api.setTurntable(false)")

            def counters():
                page.evaluate("window.gc && window.gc()")
                page.wait_for_timeout(300)
                return page.evaluate("""() => ({
                  heapMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1),
                  info: window.api.info ? window.api.info() : null })""")

            before = counters()
            for i in range(args.switches):
                name = FINISHES[i % len(FINISHES)]
                page.evaluate("""([tex, i]) => window.api.setColors({ structure: i % 2 ? '#F9FAF7' : '#738762', panel: '#888888',
                  panelTexture: 'assets/img/finiture/tex/' + tex + '.webp' })""", [name, i])
                page.wait_for_timeout(120)
            page.wait_for_timeout(1500)
            after = counters()
            print(f"{args.switches} finish switches: before {json.dumps(before)}")
            print(f"{' ' * len(str(args.switches))}                  after  {json.dumps(after)}")
            if errors:
                print("console errors:", *sorted(set(errors)), sep="\n  ")
            ctx.close()
        browser.close()
    httpd.shutdown()
    print(f"first frame, median of {args.runs}: {statistics.median(t['firstFrame'] for t in loads):.0f} ms (CPU x{args.throttle:g})")


if __name__ == "__main__":
    main()
