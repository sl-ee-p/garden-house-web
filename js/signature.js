/* Techs Garden House — Signature design only.
   1. Home: the 3D showcase loads the viewer when the section comes near,
      turns slowly (with a pause button), pins labels to the model and stops
      rendering while off screen.
   2. Configurator: switches to the 3D model at the first interaction when
      WebGL2 works.
   3. Home: the page turns from white to black as the 3D model scrolls in, and
      the model goes from day to night with it until the visitor uses its
      day/night switch.
   4. Home to configurator: the links with data-enter walk into the 3D house; its light
      covers the change of page and clears on the configurator's model (js/arrive.js).
   Runs after js/main.js (both deferred, in order). */
(function () {
  'use strict';

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var themeNow = 1; // the page's --t: 0 white, 1 black (inner pages are black)
  var themeListeners = [];

  function webgl2() {
    try {
      return !!(window.WebGL2RenderingContext && document.createElement('canvas').getContext('webgl2'));
    } catch (e) {
      return false;
    }
  }

  // A layer over the whole page: black, the 3D canvas, and the plain light on top.
  function layer(host) {
    var el = document.createElement('div');
    el.className = 'entrance';
    var page = document.createElement('div');
    page.className = 'entrance__page';
    // the light: a glow that opens from the middle, and the plain colour that closes over it
    var glow = document.createElement('div');
    glow.className = 'entrance__glow';
    var light = document.createElement('div');
    light.className = 'entrance__light';
    el.appendChild(page);
    el.appendChild(host);
    el.appendChild(glow);
    el.appendChild(light);
    document.body.appendChild(el);
    var reach = Math.hypot(window.innerWidth, window.innerHeight) / 100; // the glow is 200px wide
    function veil(v) {
      glow.style.opacity = Math.min(1, v / 0.45);
      glow.style.transform = 'scale(' + (reach * (0.35 + 1.9 * v)).toFixed(3) + ')';
      light.style.opacity = Math.max(0, (v - 0.3) / 0.7);
    }
    return { el: el, page: page, veil: veil };
  }

  // The links with data-enter. "box": from the model in its box on the page; "front": from
  // the front of the house, through black. Whenever something is missing, the link is just a link.
  function initEntrance(showcase) {
    var links = document.querySelectorAll('[data-enter]');
    var host = showcase.host;
    var stage = host.parentNode;
    var after = host.nextSibling;
    var saving = navigator.connection && navigator.connection.saveData;
    var ready = null; // what the walk needs, on its way or there
    var walk = null;

    function prepare() {
      var viewer = showcase.viewer();
      if (ready || !links.length || !viewer || !viewer.prepare || saving || reduceMotion.matches) return;
      // (an older style sheet from the browser's cache knows nothing of the light)
      if (!getComputedStyle(document.documentElement).getPropertyValue('--light')) return;
      ready = viewer.prepare();
      [links[0].href, new URL((document.documentElement.getAttribute('data-root') || '') + 'js/arrive.js', document.baseURI).href].forEach(function (href) {
        var link = document.createElement('link');
        link.rel = 'prefetch';
        link.href = href;
        document.head.appendChild(link);
      });
    }

    function store(key, value) {
      try { sessionStorage.setItem(key, value); } catch (e) { /* then the next page opens as usual */ }
    }

    // `lit`: the light covers the page, and the next one starts from it
    function leave(lit) {
      if (walk.left && !lit) { window.location.href = walk.href; return; } // asked again: the page never came
      if (walk.left) return;
      walk.left = true;
      if (lit) store('gh-arrive', JSON.stringify({ at: Date.now() }));
      window.location.href = walk.href;
    }
    function onKey(e) {
      if (e.repeat || (e.key !== 'Escape' && e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      leave(false);
    }
    function onHide() { if (document.hidden) leave(false); }
    function hold(e) { e.preventDefault(); }

    function start(link) {
      var viewer = showcase.viewer();
      var box = link.dataset.enter === 'box' ? stage.getBoundingClientRect() : null;
      var parts;
      showcase.hold(true);
      viewer.start();
      // without the growing picture, a still one stays in the box while the page fades
      var still = box ? null : viewer.still();
      parts = layer(host);
      walk = { href: link.href, el: parts.el, still: still };
      if (still) { still.className = 'showcase__still'; stage.insertBefore(still, after); }
      if (!box) parts.el.classList.add('entrance--front');
      viewer.enter({
        box: box,
        onVeil: parts.veil,
        onEnd: function () { leave(true); }
      });
      walk.timer = window.setTimeout(function () { leave(false); }, 5500);
      parts.el.addEventListener('pointerdown', function () { leave(false); });
      parts.el.addEventListener('wheel', hold, { passive: false });
      parts.el.addEventListener('touchmove', hold, { passive: false });
      document.addEventListener('keydown', onKey);
      document.addEventListener('visibilitychange', onHide);
    }

    // The browser may keep this page for the Back button: leave it as it was found.
    window.addEventListener('pagehide', function () {
      if (!walk) return;
      window.clearTimeout(walk.timer);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onHide);
      stage.insertBefore(host, after);
      walk.el.remove();
      if (walk.still) walk.still.remove();
      walk = null;
      showcase.viewer().leave();
      showcase.hold(false);
    });

    links.forEach(function (link) {
      ['pointerenter', 'focus', 'touchstart'].forEach(function (e) { link.addEventListener(e, prepare, { passive: true }); });
      link.addEventListener('click', function (e) {
        if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        prepare();
        if (!ready || reduceMotion.matches) return;
        e.preventDefault();
        if (walk || link.dataset.waiting) return;
        link.dataset.waiting = 'true';
        // nearly always there already; a visitor never waits for it
        Promise.race([
          ready.then(function () { return true; }, function () { return false; }),
          new Promise(function (done) { window.setTimeout(done, 400, false); })
        ]).then(function (ok) {
          delete link.dataset.waiting;
          if (ok) start(link); else window.location.href = link.href;
        });
      });
    });
    return { prepare: prepare };
  }

  function initShowcase() {
    var section = document.querySelector('[data-showcase]');
    if (!section || !('IntersectionObserver' in window) || !('ResizeObserver' in window)) return;
    var host = section.querySelector('[data-showcase-canvas]');
    var poster = section.querySelector('[data-showcase-poster]');
    var status = section.querySelector('[data-showcase-status]');
    var tools = section.querySelector('[data-showcase-tools]');
    var pause = section.querySelector('[data-showcase-pause]');
    var pauseLabel = pause.querySelector('.visually-hidden');
    var reset = section.querySelector('[data-showcase-reset]');
    var night = section.querySelector('[data-showcase-night]');
    var base = section.querySelector('[data-showcase-base]');
    var chose = false; // the visitor used the day/night switch: it no longer follows the page
    var labels = {};
    section.querySelectorAll('[data-anchor]').forEach(function (el) { labels[el.dataset.anchor] = el; });
    var viewer = null;
    var onScreen = false;
    var held = false; // the canvas is away from this section, on its walk
    var entrance = initEntrance({
      host: host,
      viewer: function () { return viewer; },
      hold: function (on) {
        held = on;
        if (on) return;
        viewer.setTurntable(pause.getAttribute('aria-pressed') !== 'true');
        if (chose) viewer.setNight(night.getAttribute('aria-checked') === 'true', { instant: true }); else follow(themeNow);
        if (!onScreen) viewer.stop();
      }
    });

    var EN = document.documentElement.lang === 'en';
    var ROOT = document.documentElement.getAttribute('data-root') || '';

    // Until the visitor chooses, the model follows the page: day while it is white,
    // night once it has turned black around the model.
    function follow(t) {
      if (chose || held || !viewer || !viewer.setNightAmount) return;
      var x = Math.min(1, Math.max(0, (t - 0.35) / 0.6));
      viewer.setNightAmount(x * x * (3 - 2 * x));
      if (night) night.setAttribute('aria-checked', String(x > 0.5));
    }
    themeListeners.push(follow);

    function fail() {
      // the model's own render stands in, in the same box
      var image = new Image();
      image.className = 'viewer-poster';
      image.alt = '';
      image.src = ROOT + 'assets/img/modello-3d-poster.webp';
      host.appendChild(image);
      if (night) night.hidden = true;
      if (base) base.hidden = true;
      section.classList.add('is-failed');
      poster.textContent = EN ? 'The 3D model is not available on this device. You can also find it in the configurator.' : 'Il modello 3D non è disponibile su questo dispositivo. Lo trovi anche nel configuratore.';
      status.textContent = '';
    }

    function setPaused(paused) {
      pause.setAttribute('aria-pressed', String(paused));
      pauseLabel.textContent = EN ? (paused ? 'Resume the automatic rotation' : 'Stop the automatic rotation') : (paused ? 'Riprendi la rotazione automatica' : 'Ferma la rotazione automatica');
      if (viewer) viewer.setTurntable(!paused);
    }

    function place(points) {
      points.forEach(function (p) {
        var el = labels[p.id];
        if (!el) return;
        var x = Math.round(p.x);
        var y = Math.round(p.y);
        // The dot (9px) sits on the anchor: at the start, end or top of the label.
        el.style.transform = el.dataset.side === 'left'
          ? 'translate(' + (x + 5) + 'px,' + y + 'px) translate(-100%, -50%)'
          : el.dataset.side === 'below'
            ? 'translate(' + (x - 5) + 'px,' + (y - 5) + 'px)'
            : 'translate(' + (x - 5) + 'px,' + y + 'px) translateY(-50%)';
        el.classList.toggle('is-visible', p.visible);
      });
    }

    function load() {
      if (!webgl2()) { fail(); return; }
      poster.textContent = EN ? 'Loading the 3D model…' : 'Caricamento del modello 3D…';
      import('./viewer3d.js?v=6').then(function (mod) {
        return mod.mount(host, {
          modelUrl: ROOT + 'assets/model/sally.glb?v=7',
          colors: { structure: '#F5F5F5', panel: '#e9e4db' },
          label: EN ? '3D model, frame and white panels, with a glazed door and a vertical light window.' : 'Modello 3D, telaio e pannelli bianchi, con porta vetrata e punto luce verticale.',
          turntable: !reduceMotion.matches,
          onRender: place,
          base: !base || base.getAttribute('aria-pressed') === 'true'
        });
      }).then(function (v) {
        viewer = v;
        section.classList.add('is-live');
        tools.hidden = false;
        setPaused(reduceMotion.matches);
        follow(themeNow);
        // Grabbing the model stops the turntable inside the viewer: reflect it.
        viewer.canvas.addEventListener('pointerdown', function () { setPaused(true); });
        if (!onScreen) viewer.stop();
        // once the picture is up and the page has nothing better to do
        (window.requestIdleCallback || function (f) { window.setTimeout(f, 1200); })(entrance.prepare, { timeout: 2500 });
      }).catch(fail);
    }

    pause.addEventListener('click', function () {
      setPaused(pause.getAttribute('aria-pressed') !== 'true');
    });
    reset.addEventListener('click', function () { if (viewer) viewer.reset(); });
    if (night) night.addEventListener('click', function () {
      var on = night.getAttribute('aria-checked') !== 'true';
      chose = true;
      night.setAttribute('aria-checked', String(on));
      if (viewer && viewer.setNight) viewer.setNight(on);
    });

    if (base) base.addEventListener('click', function () {
      var on = base.getAttribute('aria-pressed') !== 'true';
      base.setAttribute('aria-pressed', String(on));
      if (viewer && viewer.setBase) viewer.setBase(on);
    });

    var started = false;
    new IntersectionObserver(function (entries) {
      onScreen = entries[0].isIntersecting;
      if (onScreen && !started) { started = true; load(); }
      if (viewer && !held) { if (onScreen) viewer.start(); else viewer.stop(); }
    }, { rootMargin: '300px 0px' }).observe(section);
  }

  // Coming through the door: the page is still covered by the light (js/arrive.js). It clears
  // inside the house; the camera backs out, the door shuts, and the model settles in its
  // place while the page appears around it. A tap, a key or a scroll hurries it.
  function arrive(button) {
    var root = document.documentElement;
    var host = document.querySelector('[data-viewer-stage]');
    var figure = host.closest('figure');
    var late = window.setTimeout(clear, 4000);

    // without the model the light just goes
    function clear() {
      late = 0;
      root.classList.add('arrived');
      window.setTimeout(function () { root.classList.remove('arriving', 'arrived'); }, 700);
    }
    document.addEventListener('gh:viewer', function (e) {
      var viewer = e.detail;
      if (!late) return;
      if (!viewer) { window.clearTimeout(late); clear(); return; }
      Promise.all([viewer.finishReady(), viewer.prepare()]).catch(function () {}).then(function () {
        if (!late) return;
        window.clearTimeout(late);
        var place = host.cloneNode(false); // keeps the room for the canvas on the page
        host.parentNode.insertBefore(place, host);
        var parts = layer(host);
        parts.el.classList.add('entrance--out');
        parts.veil(1);
        root.classList.remove('arriving');
        ['pointerdown', 'wheel'].forEach(function (e) { parts.el.addEventListener(e, viewer.hasten, { passive: true }); });
        document.addEventListener('keydown', viewer.hasten);
        viewer.arrive({
          box: function () { return place.getBoundingClientRect(); },
          onVeil: function (veil, page) {
            parts.veil(veil);
            parts.page.style.opacity = 1 - page;
          },
          onEnd: function () {
            document.removeEventListener('keydown', viewer.hasten);
            place.parentNode.replaceChild(host, place);
            viewer.leave();
            parts.el.remove();
          }
        });
      });
    }, { once: true });

    button.click();
    var r = host.getBoundingClientRect();
    if (r.bottom > window.innerHeight || r.top < 0) figure.scrollIntoView({ block: 'start', behavior: 'instant' });
  }

  // Switch on the visitor's first sign of life (pointer, touch, scroll or key)
  // so the 3D download and WebGL setup never compete with the first paint.
  function initConfigurator3d() {
    var group = document.querySelector('[data-view-switch]');
    var button = group && group.querySelector('[data-view="3d"]');
    if (!button || !webgl2()) { document.documentElement.classList.remove('arriving'); return; }
    var events = ['pointermove', 'pointerdown', 'touchstart', 'wheel', 'scroll', 'keydown'];
    var chose = false;
    if (window.GH_ARRIVE) { arrive(button); return; }
    group.addEventListener('click', function () { chose = true; });
    function go() {
      events.forEach(function (e) { window.removeEventListener(e, go, true); });
      if (!chose && button.getAttribute('aria-pressed') !== 'true') button.click();
    }
    events.forEach(function (e) { window.addEventListener(e, go, { capture: true, passive: true }); });
  }

  // --t (0 white, 1 black) follows the scroll position, so the transition
  // runs the same way up and down. The target ramps while the top of the 3D
  // section moves from the bottom of the viewport to 20% from the top, eased
  // at both ends (smoothstep); the shown value glides towards it (time-based,
  // ~0.3 s whatever the frame rate) so fast flicks and jumpy wheels still fade
  // instead of stepping.
  function initThemeScroll() {
    var section = document.querySelector('[data-theme-turn]');
    if (!section) return;
    var root = document.documentElement;
    var glide = !reduceMotion.matches;
    var shown = -1;
    var running = false;
    var last = 0;

    function target() {
      var vh = window.innerHeight;
      var x = (vh - section.getBoundingClientRect().top) / (vh * 0.8);
      x = Math.min(1, Math.max(0, x));
      return x * x * (3 - 2 * x);
    }
    function set(t) {
      shown = themeNow = t;
      root.style.setProperty('--t', t.toFixed(4));
      themeListeners.forEach(function (fn) { fn(t); });
    }
    function step(now) {
      var goal = target();
      var dt = Math.min(now - last, 250);
      last = now;
      var next = glide && shown >= 0 ? shown + (goal - shown) * (1 - Math.exp(-dt / 90)) : goal;
      if (Math.abs(goal - next) < 0.002) next = goal;
      if (next !== shown) set(next);
      running = next !== goal;
      if (running) window.requestAnimationFrame(step);
    }
    function queue() {
      if (!running) { running = true; last = performance.now(); window.requestAnimationFrame(step); }
    }
    set(target());
    root.classList.add('theme-scroll');
    window.addEventListener('scroll', queue, { passive: true });
    window.addEventListener('resize', queue);
  }

  initThemeScroll();
  initShowcase();
  initConfigurator3d();
})();
