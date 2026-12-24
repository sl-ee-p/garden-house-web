/* GardenHouse — shared behaviour. No dependencies; every feature is optional
   and only runs when its markup is on the page. */
(function () {
  'use strict';

  var root = document.documentElement;
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  /* ---------- Mobile navigation ---------- */
  function initNav() {
    var header = document.querySelector('[data-header]');
    var toggle = document.querySelector('[data-nav-toggle]');
    var nav = document.querySelector('[data-nav]');
    if (!header || !toggle || !nav) return;

    var desktop = window.matchMedia('(min-width: 48em)');

    function setOpen(open) {
      toggle.setAttribute('aria-expanded', String(open));
      header.classList.toggle('is-open', open);
      root.classList.toggle('nav-open', open);
    }

    toggle.addEventListener('click', function () {
      setOpen(toggle.getAttribute('aria-expanded') !== 'true');
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && header.classList.contains('is-open')) {
        setOpen(false);
        toggle.focus();
      }
    });

    nav.addEventListener('click', function (e) {
      if (e.target.closest('a')) setOpen(false);
    });

    desktop.addEventListener('change', function (e) {
      if (e.matches) setOpen(false);
    });
  }

  /* ---------- Header scroll state ----------
     Sets data-scrolled ("true"/"false") and data-scroll-dir ("up"/"down")
     on the header so designs can react in CSS. */
  function initHeaderScroll() {
    var header = document.querySelector('[data-header]');
    if (!header) return;
    var lastY = window.scrollY;
    var ticking = false;

    function update() {
      var y = window.scrollY;
      header.dataset.scrolled = String(y > 8);
      if (Math.abs(y - lastY) > 4) {
        header.dataset.scrollDir = y > lastY && y > 120 ? 'down' : 'up';
        lastY = y;
      }
      ticking = false;
    }

    window.addEventListener('scroll', function () {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(update);
      }
    }, { passive: true });
    update();
  }

  /* ---------- Reveal on scroll ----------
     Elements with [data-reveal] get .is-visible when they enter the viewport.
     The html.reveal-ready class is only set once this works, so content is
     never hidden if JS fails or motion is reduced. */
  function initReveal() {
    var items = document.querySelectorAll('[data-reveal]');
    if (!items.length || reduceMotion.matches || !('IntersectionObserver' in window)) return;

    root.classList.add('reveal-ready');
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });

    items.forEach(function (el, i) {
      el.style.setProperty('--reveal-index', String(i % 4));
      io.observe(el);
    });
  }

  /* ---------- Gallery lightbox ---------- */
  function initLightbox() {
    var dialog = document.querySelector('[data-lightbox-dialog]');
    var links = Array.prototype.slice.call(document.querySelectorAll('[data-lightbox]'));
    if (!dialog || !links.length || typeof dialog.showModal !== 'function') return;

    var img = dialog.querySelector('[data-lightbox-img]');
    var caption = dialog.querySelector('[data-lightbox-caption]');
    var count = dialog.querySelector('[data-lightbox-count]');
    var current = 0;

    function show(index) {
      current = (index + links.length) % links.length;
      var link = links[current];
      var thumb = link.querySelector('img');
      var fig = link.closest('figure');
      var cap = fig && fig.querySelector('figcaption');
      img.src = link.getAttribute('href');
      img.alt = thumb ? thumb.alt : '';
      if (thumb) {
        img.setAttribute('width', thumb.getAttribute('width'));
        img.setAttribute('height', thumb.getAttribute('height'));
      }
      caption.textContent = cap ? cap.textContent.replace(/^\s*\d+\s*/, '').trim() : '';
      count.textContent = (current + 1) + ' / ' + links.length;
    }

    links.forEach(function (link, i) {
      link.addEventListener('click', function (e) {
        e.preventDefault();
        show(i);
        dialog.showModal();
        root.classList.add('lightbox-open');
      });
    });

    dialog.querySelector('[data-lightbox-prev]').addEventListener('click', function () { show(current - 1); });
    dialog.querySelector('[data-lightbox-next]').addEventListener('click', function () { show(current + 1); });
    dialog.querySelector('[data-lightbox-close]').addEventListener('click', function () { dialog.close(); });

    dialog.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); show(current - 1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); show(current + 1); }
    });

    // Click on the backdrop (the dialog element itself) closes it.
    dialog.addEventListener('click', function (e) {
      if (e.target === dialog) dialog.close();
    });

    dialog.addEventListener('close', function () {
      root.classList.remove('lightbox-open');
      links[current].focus();
    });
  }

  /* ---------- Configurator ---------- */
  /* ---------- Language: strings and asset root of the English pages (/en/) ---------- */
  var EN = document.documentElement.lang === 'en';
  var ROOT = document.documentElement.getAttribute('data-root') || '';
  window.GH_I18N = {
    root: ROOT,
    loading: EN ? 'Loading the 3D model…' : 'Caricamento del modello 3D…',
    model: EN ? '3D model: ' : 'Modello 3D: ',
    failed: EN ? 'The 3D model could not be shown on this device. The drawing is still available.'
               : 'Non è stato possibile mostrare il modello 3D su questo dispositivo. Il disegno resta disponibile.'
  };

  function initConfigurator() {
    var form = document.querySelector('[data-configurator]');
    var house = document.querySelector('[data-house]');
    if (!form || !house) return;

    var desc = document.querySelector('[data-house-desc]');
    var summary = document.querySelector('[data-summary]');
    var quote = form.querySelector('[data-quote]');
    var parts = EN ? { struttura: 'Frame', pannelli: 'Panels' } : { struttura: 'Struttura', pannelli: 'Pannelli' };
    var cssVar = { struttura: '--house-structure', pannelli: '--house-panel' };
    var colorKey = { struttura: 'structure', pannelli: 'panel' };
    var colors = {};
    var viewer = null;

    function selected(part) {
      return form.querySelector('input[name="' + part + '"]:checked');
    }

    function label(input) {
      return input.closest('label').querySelector('.swatch__name').textContent.trim();
    }

    function render(updateHash) {
      var bits = [];
      var hash = [];
      Object.keys(parts).forEach(function (part) {
        var input = selected(part);
        if (!input) return;
        house.style.setProperty(cssVar[part], input.dataset.color);
        colors[colorKey[part]] = input.dataset.color;
        // Optional finish texture (data-texture): the drawing's <image data-texture-for>
        // patterns and the 3D model use it, the flat colour stays as the fallback.
        var texture = input.dataset.texture || '';
        colors[colorKey[part] + 'Texture'] = texture;
        // (the drawing takes the plain colour image next to the 3D model's colour-and-relief one)
        house.querySelectorAll('[data-texture-for="' + part + '"]').forEach(function (img) {
          img.setAttribute('href', texture.replace('/tex/', '/tex/flat/'));
        });
        house.toggleAttribute('data-textured-' + part, !!texture);
        var name = label(input);
        bits.push(parts[part] + ' ' + name);
        hash.push(part + '=' + input.value);
        var current = form.querySelector('[data-current="' + part + '"]');
        if (current) current.textContent = name;
      });
      if (viewer) {
        viewer.setColors(colors);
        viewer.canvas.setAttribute('aria-label', window.GH_I18N.model + bits.join(', ') + '.');
      }
      var text = bits.join(' · ');
      if (summary) summary.textContent = text;
      if (desc) desc.textContent = bits.join(', ') + '.';
      if (quote) {
        var body = EN
          ? 'Hello,\nI would like a quote for this configuration:\n' + bits.join('\n') + '\n\nThank you.'
          : 'Buongiorno,\nvorrei un preventivo con questa configurazione:\n' + bits.join('\n') + '\n\nGrazie.';
        quote.href = 'mailto:vailfabio05@gmail.com?subject=' +
          encodeURIComponent(EN ? 'Quote' : 'Preventivo') + '&body=' + encodeURIComponent(body);
      }
      if (updateHash && window.history.replaceState) {
        window.history.replaceState(null, '', '#' + hash.join('&'));
      }
    }

    // Restore a shared configuration from the URL hash, e.g. #struttura=ral-6018&pannelli=bianco
    function applyHash() {
      window.location.hash.replace(/^#/, '').split('&').forEach(function (pair) {
        var kv = pair.split('=');
        if (!parts[kv[0]] || !kv[1]) return;
        var input = form.querySelector('input[name="' + kv[0] + '"][value="' + CSS.escape(kv[1]) + '"]');
        if (input) input.checked = true;
      });
    }
    applyHash();
    window.addEventListener('hashchange', function () { applyHash(); render(false); });

    form.addEventListener('change', function () { render(true); });
    form.addEventListener('submit', function (e) { e.preventDefault(); });
    form.addEventListener('reset', function () {
      // Inputs reset after this event fires.
      window.setTimeout(function () {
        render(false);
        if (window.history.replaceState) {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        }
      }, 0);
    });
    render(false);
    initViewSwitch();

    /* 2D drawing / interactive 3D model. The 3D viewer (three.js + the
       original model) is only downloaded when the visitor asks for it. */
    function initViewSwitch() {
      var group = document.querySelector('[data-view-switch]');
      var stage = document.querySelector('[data-viewer-stage]');
      var status = document.querySelector('[data-viewer-status]');
      if (!group || !stage || !('ResizeObserver' in window)) return;
      var buttons = group.querySelectorAll('[data-view]');
      var night = document.querySelector('[data-viewer-night]');
      var base = document.querySelector('[data-viewer-base]');
      var places = document.querySelector('[data-viewer-places]');
      var door = document.querySelector('[data-viewer-door]');
      var loading = null;
      var hint = '';

      // the viewer says where the camera is going and what the door does
      function sync(state) {
        places.querySelectorAll('[data-viewer-place]').forEach(function (b) {
          b.setAttribute('aria-pressed', String(b.dataset.viewerPlace === state.place));
        });
        door.setAttribute('aria-pressed', String(state.door));
      }

      function show(view) {
        buttons.forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.view === view)); });
        document.querySelectorAll('[data-view-panel]').forEach(function (p) {
          p.hidden = p.dataset.viewPanel !== view;
        });
        if (viewer) { if (view === '3d') viewer.start(); else viewer.stop(); }
      }

      function load() {
        if (loading) return loading;
        status.textContent = window.GH_I18N.loading;
        loading = import('./viewer3d.js?v=6').then(function (mod) {
          if (!mod.supported()) throw new Error('webgl');
          return mod.mount(stage, {
            modelUrl: ROOT + 'assets/model/sally.glb?v=7',
            colors: colors,
            label: window.GH_I18N.model + (desc ? desc.textContent : ''),
            base: !base || base.getAttribute('aria-pressed') === 'true',
            onChange: places ? sync : null,
            ahead: !!window.GH_ARRIVE
          });
        }).then(function (v) {
          viewer = v;
          viewer.setColors(colors);
          if (base && viewer.setBase) viewer.setBase(base.getAttribute('aria-pressed') === 'true');
          if (night && viewer.setNight) viewer.setNight(night.getAttribute('aria-checked') === 'true', { instant: true });
          if (places) places.hidden = false;
          status.textContent = hint;
          if (group.querySelector('[data-view="3d"]').getAttribute('aria-pressed') !== 'true') viewer.stop();
          document.dispatchEvent(new CustomEvent('gh:viewer', { detail: viewer })); // js/signature.js, for the arrival
        }).catch(function () {
          loading = null;
          status.textContent = window.GH_I18N.failed;
          document.dispatchEvent(new CustomEvent('gh:viewer', { detail: null }));
          // the model's own render stands in, in the same box
          if (!stage.querySelector('.viewer-poster')) {
            var poster = new Image();
            poster.className = 'viewer-poster';
            poster.alt = '';
            poster.src = ROOT + 'assets/img/modello-3d-poster.webp';
            stage.appendChild(poster);
          }
          if (night) night.hidden = true;
          if (base) base.hidden = true;
        });
        return loading;
      }

      buttons.forEach(function (b) {
        b.addEventListener('click', function () {
          show(b.dataset.view);
          if (b.dataset.view === '3d') load();
        });
      });
      document.querySelectorAll('[data-viewer-rotate]').forEach(function (b) {
        b.addEventListener('click', function () { if (viewer) viewer.rotate(Number(b.dataset.viewerRotate)); });
      });
      if (night) night.addEventListener('click', function () {
        var on = night.getAttribute('aria-checked') !== 'true';
        night.setAttribute('aria-checked', String(on));
        if (viewer && viewer.setNight) viewer.setNight(on);
      });
      if (base) base.addEventListener('click', function () {
        var on = base.getAttribute('aria-pressed') !== 'true';
        base.setAttribute('aria-pressed', String(on));
        if (viewer && viewer.setBase) viewer.setBase(on);
      });
      if (places) places.addEventListener('click', function (e) {
        var b = e.target.closest('button');
        if (!b || !viewer) return;
        if (b === door) viewer.setDoor(door.getAttribute('aria-pressed') !== 'true');
        else viewer.goTo(b.dataset.viewerPlace);
      });
      var reset = document.querySelector('[data-viewer-reset]');
      if (reset) reset.addEventListener('click', function () { if (viewer) viewer.reset(); });
      group.hidden = false;
    }
  }

  /* ---------- Pillars: horizontal track (buttons, drag, progress) ---------- */
  function initPillars() {
    var track = document.querySelector('[data-pillars-track]');
    if (!track) return;
    var cards = Array.prototype.slice.call(track.querySelectorAll('.pillar'));
    var nav = document.querySelector('[data-pillars-nav]');
    var bar = document.querySelector('[data-pillars-bar]');
    var count = document.querySelector('[data-pillars-current]');
    var prev = document.querySelector('[data-pillars-prev]');
    var next = document.querySelector('[data-pillars-next]');
    var active = -1;

    function update() {
      var max = track.scrollWidth - track.clientWidth;
      var ratio = max > 0 ? track.scrollLeft / max : 1;
      var left = track.scrollLeft + parseFloat(getComputedStyle(track).paddingLeft || 0);
      var best = 0;
      cards.forEach(function (card, i) {
        if (Math.abs(card.offsetLeft - left) < Math.abs(cards[best].offsetLeft - left)) best = i;
      });
      if (ratio > .98) best = cards.length - 1;
      if (bar) bar.style.transform = 'scaleX(' + Math.max(ratio, 1 / cards.length).toFixed(3) + ')';
      if (best !== active) {
        active = best;
        cards.forEach(function (card, i) { card.classList.toggle('is-active', i === best); });
        if (count) count.textContent = '0' + (best + 1);
      }
      if (prev) prev.disabled = ratio <= .01;
      if (next) next.disabled = ratio >= .99;
    }

    function go(dir) {
      var target = Math.min(Math.max(active + dir, 0), cards.length - 1);
      var pad = parseFloat(getComputedStyle(track).paddingLeft || 0);
      track.scrollTo({ left: cards[target].offsetLeft - pad, behavior: 'smooth' });
    }

    if (nav) nav.hidden = false;
    if (prev) prev.addEventListener('click', function () { go(-1); });
    if (next) next.addEventListener('click', function () { go(1); });
    track.addEventListener('scroll', function () { window.requestAnimationFrame(update); }, { passive: true });
    window.addEventListener('resize', update);
    track.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    });

    // pointer spotlight on the cards
    cards.forEach(function (card) {
      card.addEventListener('pointermove', function (e) {
        var r = card.getBoundingClientRect();
        card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
        card.style.setProperty('--my', (e.clientY - r.top) + 'px');
      });
    });

    // mouse drag (touch and trackpads already scroll natively)
    var startX = 0, startLeft = 0, down = false, moved = false;
    track.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      down = true; moved = false; startX = e.clientX; startLeft = track.scrollLeft;
    });
    window.addEventListener('pointermove', function (e) {
      if (!down) return;
      var dx = e.clientX - startX;
      if (!moved && Math.abs(dx) > 5) { moved = true; track.classList.add('is-dragging'); }
      if (moved) track.scrollLeft = startLeft - dx;
    });
    window.addEventListener('pointerup', function () {
      if (!down) return;
      down = false;
      if (moved) {
        track.classList.remove('is-dragging');
        var left = track.scrollLeft + parseFloat(getComputedStyle(track).paddingLeft || 0);
        var best = 0;
        cards.forEach(function (card, i) {
          if (Math.abs(card.offsetLeft - left) < Math.abs(cards[best].offsetLeft - left)) best = i;
        });
        go(best - active);
      }
    });
    update();
  }

  /* ---------- Back to top (the #top target is the fixed header, which never scrolls) ---------- */
  function initToTop() {
    document.querySelectorAll('.site-footer__top').forEach(function (link) {
      link.addEventListener('click', function (e) {
        e.preventDefault();
        var smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
        var skip = document.querySelector('.skip-link');
        if (skip) skip.focus({ preventScroll: true });
      });
    });
  }

  /* ---------- Footer year ---------- */
  function initYear() {
    document.querySelectorAll('[data-year]').forEach(function (el) {
      el.textContent = String(new Date().getFullYear());
    });
  }

  initNav();
  initHeaderScroll();
  initReveal();
  initLightbox();
  initConfigurator();
  initPillars();
  initToTop();
  initYear();
})();
