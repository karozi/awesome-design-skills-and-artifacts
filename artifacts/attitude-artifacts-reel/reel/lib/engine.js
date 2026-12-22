/*!
 * PwA Reels engine 1.0
 * One clock: every visible thing is a pure function of the time t.
 * The same file previews in a browser (double-click the HTML) and renders frame-exact to MP4.
 * No dependencies. Load with a classic <script src>, so it works from file://.
 */
(function (global) {
  'use strict';

  var VERSION = '1.0.0';
  var params = new URLSearchParams(global.location ? global.location.search : '');
  var RENDER = params.has('render') || global.__REEL_RENDER__ === true;

  /* ---------- math ---------- */
  function clamp(v, a, b) { a = a === undefined ? 0 : a; b = b === undefined ? 1 : b; return v < a ? a : v > b ? b : v; }
  function lerp(a, b, p) { return a + (b - a) * p; }
  function invlerp(a, b, v) { return b === a ? (v >= b ? 1 : 0) : clamp((v - a) / (b - a)); }
  function mix(a, b, p) {
    if (Array.isArray(a)) return a.map(function (x, i) { return lerp(x, b[i], p); });
    return lerp(a, b, p);
  }

  /* ---------- eases ---------- */
  var E = {
    linear: function (p) { return p; },
    in2: function (p) { return p * p; },
    out2: function (p) { return 1 - (1 - p) * (1 - p); },
    inOut2: function (p) { return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2; },
    in3: function (p) { return p * p * p; },
    out3: function (p) { return 1 - Math.pow(1 - p, 3); },
    inOut3: function (p) { return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; },
    in4: function (p) { return p * p * p * p; },
    out4: function (p) { return 1 - Math.pow(1 - p, 4); },
    inOut4: function (p) { return p < 0.5 ? 8 * p * p * p * p : 1 - Math.pow(-2 * p + 2, 4) / 2; },
    inExpo: function (p) { return p <= 0 ? 0 : Math.pow(2, 10 * p - 10); },
    outExpo: function (p) { return p >= 1 ? 1 : 1 - Math.pow(2, -10 * p); },
    inOutExpo: function (p) {
      if (p <= 0) return 0; if (p >= 1) return 1;
      return p < 0.5 ? Math.pow(2, 20 * p - 10) / 2 : (2 - Math.pow(2, -20 * p + 10)) / 2;
    },
    inSine: function (p) { return 1 - Math.cos(p * Math.PI / 2); },
    outSine: function (p) { return Math.sin(p * Math.PI / 2); },
    inOutSine: function (p) { return -(Math.cos(Math.PI * p) - 1) / 2; },
    outBack: function (p) { var s = 1.4; return 1 + (s + 1) * Math.pow(p - 1, 3) + s * Math.pow(p - 1, 2); }
  };
  // Eases by role. Use these names in scenes so a whole film can be retuned in one place.
  E.arrive = E.outExpo;   // things landing: long soft tail
  E.move = E.inOut3;      // camera moves, colour floods, things travelling
  E.leave = E.in3;        // exits and zooms through: accelerate away
  E.read = E.out3;        // values a viewer reads (count-ups, bars growing)

  function ease(e) {
    if (!e) return E.linear;
    if (typeof e === 'function') return e;
    if (!E[e]) throw new Error('Reel: unknown ease "' + e + '". Known: ' + Object.keys(E).join(', '));
    return E[e];
  }

  /** Progress 0..1 of a span [start, start+dur], eased. */
  function prog(t, start, dur, e) { return ease(e)(dur <= 0 ? (t >= start ? 1 : 0) : clamp((t - start) / dur)); }
  /** Value from `from` to `to` over [start, start+dur]. Works on numbers and arrays of numbers. */
  function tween(t, start, dur, from, to, e) { return mix(from, to, prog(t, start, dur, e)); }

  /**
   * Keyframes: keys(t, [[0, 0], [0.6, 100, 'arrive'], [2, 100], [2.3, 0, 'leave']])
   * Each key is [time, value, easeIntoThisKey]. Values hold before the first and after the last key.
   */
  function keys(t, frames) {
    if (!frames.length) return 0;
    if (t <= frames[0][0]) return frames[0][1];
    for (var i = 1; i < frames.length; i++) {
      var a = frames[i - 1], b = frames[i];
      if (t < b[0]) return mix(a[1], b[1], ease(b[2])((t - a[0]) / (b[0] - a[0])));
    }
    return frames[frames.length - 1][1];
  }

  /**
   * Closed-form damped spring, 0 at `start`, settling on 1. Any frame can be computed on its own.
   * damping: 1 never overshoots, 0.75-0.85 reads premium, 0.45-0.6 playful.
   * freq: oscillations per second of the undamped spring (higher = snappier).
   * Use on position and scale only, never on opacity or colour.
   */
  function spring(t, start, opts) {
    opts = opts || {};
    var z = opts.damping === undefined ? 0.8 : opts.damping;
    var f = opts.freq === undefined ? 1.6 : opts.freq;
    var x = t - start;
    if (x <= 0) return 0;
    var w = 2 * Math.PI * f;
    // Snap to rest once the motion is below a thousandth, so a settled spring is truly still.
    if (z >= 1) { var c = Math.exp(-w * x) * (1 + w * x); return c < 1e-3 ? 1 : 1 - c; }
    var env = Math.exp(-z * w * x);
    if (env * (1 + z * w / (w * Math.sqrt(1 - z * z))) < 1e-3) return 1;
    var wd = w * Math.sqrt(1 - z * z);
    return 1 - env * (Math.cos(wd * x) + (z * w / wd) * Math.sin(wd * x));
  }
  function springTo(t, start, from, to, opts) { return mix(from, to, spring(t, start, opts)); }

  function stagger(i, gap, base) { return (base || 0) + i * gap; }
  function within(t, a, b) { return t >= a && t < b; }

  /* ---------- determinism ---------- */
  /** Seeded random generator (mulberry32). rng(7)() -> 0..1, same sequence every time. */
  function rng(seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /** Hash of an integer and a seed to 0..1. */
  function hash(i, seed) {
    var h = Math.imul((i | 0) ^ 0x9E3779B9, 0x85EBCA6B) ^ Math.imul((seed | 0) + 0x27D4EB2F, 0xC2B2AE35);
    h ^= h >>> 15; h = Math.imul(h, 0x2C1B3C6D); h ^= h >>> 12; h = Math.imul(h, 0x297A2D39); h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  }
  /** Smooth 1D value noise, -1..1. Use for gentle, deterministic drift: noise(t * 0.5, 3). */
  function noise(x, seed) {
    var i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
    return lerp(hash(i, seed || 0), hash(i + 1, seed || 0), u) * 2 - 1;
  }

  /* ---------- DOM ---------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  var TRANSFORM_KEYS = { x: 1, y: 1, z: 1, scale: 1, sx: 1, sy: 1, rotate: 1, rx: 1, ry: 1, skew: 1 };
  /**
   * Write a state to an element. Transform keys: x, y (px), scale, sx, sy, rotate (deg), rx, ry, skew.
   * Also: opacity, blur (px), clip (inset % as [top, right, bottom, left] or a clip-path string),
   * and any CSS property by its JS name (color, background, width...). Opacity 0 also hides the element.
   */
  function set(el, s) {
    if (!el) return;
    if (Array.isArray(el) || (typeof NodeList !== 'undefined' && el instanceof NodeList)) {
      for (var n = 0; n < el.length; n++) set(el[n], s); return;
    }
    var st = el.style, cache = el.__reel || (el.__reel = {});
    var hasT = false, k;
    for (k in s) if (TRANSFORM_KEYS[k]) { hasT = true; break; }
    if (hasT) {
      var tr = 'translate3d(' + r2(s.x || 0) + 'px,' + r2(s.y || 0) + 'px,' + r2(s.z || 0) + 'px)';
      if (s.rx) tr += ' rotateX(' + r2(s.rx) + 'deg)';
      if (s.ry) tr += ' rotateY(' + r2(s.ry) + 'deg)';
      if (s.rotate) tr += ' rotate(' + r2(s.rotate) + 'deg)';
      if (s.skew) tr += ' skewX(' + r2(s.skew) + 'deg)';
      var sc = s.scale === undefined ? 1 : s.scale;
      var sx = (s.sx === undefined ? 1 : s.sx) * sc, sy = (s.sy === undefined ? 1 : s.sy) * sc;
      if (sx !== 1 || sy !== 1) tr += ' scale(' + r4(sx) + ',' + r4(sy) + ')';
      if (cache.transform !== tr) { st.transform = tr; cache.transform = tr; }
    }
    if (s.opacity !== undefined) {
      var o = clamp(s.opacity);
      var op = String(r4(o)), vis = o <= 0.001 ? 'hidden' : 'visible';
      if (cache.opacity !== op) { st.opacity = op; cache.opacity = op; }
      if (cache.visibility !== vis) { st.visibility = vis; cache.visibility = vis; }
    }
    if (s.blur !== undefined) {
      var f = s.blur > 0.05 ? 'blur(' + r2(s.blur) + 'px)' : 'none';
      if (cache.filter !== f) { st.filter = f; cache.filter = f; }
    }
    if (s.clip !== undefined) {
      var c = typeof s.clip === 'string' ? s.clip :
        'inset(' + s.clip.map(function (v) { return r2(v) + '%'; }).join(' ') + ')';
      if (cache.clip !== c) { st.clipPath = c; cache.clip = c; }
    }
    for (k in s) {
      if (TRANSFORM_KEYS[k] || k === 'opacity' || k === 'blur' || k === 'clip') continue;
      var v = s[k];
      if (cache[k] !== v) { st[k] = v; cache[k] = v; }
    }
  }
  function r2(v) { return Math.round(v * 100) / 100; }
  function r4(v) { return Math.round(v * 10000) / 10000; }

  /** Set the text of an element only when it changes. */
  function text(el, s) { if (el && el.__reelText !== s) { el.textContent = s; el.__reelText = s; } }

  /**
   * Split an element's text into spans for per-word or per-letter motion.
   * Returns { words: [span], chars: [span], lines: [[wordSpan]] }. Lines are measured, so call it in setup
   * (after fonts load) and after the element has its final size. Words never break inside.
   */
  function split(el) {
    var src = el.textContent;
    el.textContent = '';
    var words = [], chars = [];
    src.split(/(\s+)/).forEach(function (part) {
      if (!part) return;
      if (/^\s+$/.test(part)) { el.appendChild(document.createTextNode(' ')); return; }
      var w = document.createElement('span');
      w.className = 'w';
      w.style.display = 'inline-block';
      w.style.whiteSpace = 'nowrap';
      Array.from(part).forEach(function (ch) {
        var c = document.createElement('span');
        c.className = 'c';
        c.style.display = 'inline-block';
        c.textContent = ch;
        w.appendChild(c);
        chars.push(c);
      });
      el.appendChild(w);
      words.push(w);
    });
    var lines = [], top = null;
    words.forEach(function (w) {
      var y = w.offsetTop;
      if (top === null || Math.abs(y - top) > 2) { lines.push([]); top = y; }
      lines[lines.length - 1].push(w);
    });
    return { words: words, chars: chars, lines: lines };
  }

  /**
   * Size an element's font so its text fills `width` on one line, between min and max px.
   * Call in setup. Returns the font size used.
   */
  function fit(el, width, opts) {
    opts = opts || {};
    var lo = opts.min || 12, hi = opts.max || 600;
    el.style.whiteSpace = 'nowrap';
    el.style.display = el.style.display || 'inline-block';
    for (var i = 0; i < 24; i++) {
      var mid = (lo + hi) / 2;
      el.style.fontSize = mid + 'px';
      if (el.scrollWidth > width) hi = mid; else lo = mid;
    }
    el.style.fontSize = Math.floor(lo) + 'px';
    return Math.floor(lo);
  }

  var LOCALE = 'en-US';
  /** Format a number for reading: fmt(1287.4) -> "1,287". opts: decimals, prefix, suffix, compact. */
  function fmt(n, opts) {
    opts = opts || {};
    var d = opts.decimals || 0;
    var o = { minimumFractionDigits: d, maximumFractionDigits: d };
    if (opts.compact) o.notation = 'compact';
    return (opts.prefix || '') + new Intl.NumberFormat(opts.locale || LOCALE, o).format(n) + (opts.suffix || '');
  }

  /* ---------- the reel ---------- */
  var SAFE = {
    // Approximate areas the apps leave clear of their own buttons and captions, on a 1080x1920 frame.
    // Platforms change their UI; treat these as a guide and check on a phone before you publish.
    reels: { top: 220, bottom: 1500, left: 60, right: 960 },
    tiktok: { top: 160, bottom: 1440, left: 60, right: 900 },
    shorts: { top: 200, bottom: 1460, left: 60, right: 940 },
    all: { top: 220, bottom: 1440, left: 60, right: 900 }
  };

  function create(opts) {
    if (typeof opts.render !== 'function') throw new Error('Reel.create needs a render(t) function.');
    if (!(opts.duration > 0)) throw new Error('Reel.create needs a duration in seconds.');
    var W = opts.width || 1080, H = opts.height || 1920, FPS = opts.fps || 30, DUR = opts.duration;
    if (opts.locale) LOCALE = opts.locale;
    var stage = typeof opts.stage === 'string' ? $(opts.stage) : (opts.stage || $('#stage'));
    if (!stage) throw new Error('Reel: no stage. Add <div id="stage"> to the page.');

    injectBaseCSS(W, H, opts.letterbox);
    stage.classList.add('reel-stage');

    var reel = {
      version: VERSION, width: W, height: H, fps: FPS, duration: DUR, render: RENDER,
      stage: stage, t: 0, marks: (opts.marks || []).slice(), safe: SAFE[opts.platform || 'reels'] || SAFE.reels,
      beat: function (n) { if (!opts.bpm) throw new Error('Reel: set bpm to use beat()'); return n * 60 / opts.bpm; },
      frame: function (t) { return Math.round(t * FPS); },
      seek: seek
    };

    function seek(t) {
      t = clamp(t, 0, DUR);
      reel.t = t;
      opts.render(t, reel);
      if (ui) ui.update(t);
    }

    var ready = (async function () {
      // Load every declared font face, then every image, then the scene's own setup.
      if (document.fonts) {
        await Promise.all(Array.from(document.fonts).map(function (f) { return f.load().catch(function () {}); }));
        await document.fonts.ready;
      }
      await Promise.all($$('img').map(function (img) {
        if (img.complete && img.naturalWidth) return img.decode ? img.decode().catch(function () {}) : null;
        return new Promise(function (res) {
          img.addEventListener('load', res, { once: true });
          img.addEventListener('error', function () { console.error('Reel: image failed to load: ' + img.src); res(); }, { once: true });
        });
      }));
      if (opts.setup) await opts.setup(reel);
      seek(0);
      return true;
    })();
    reel.ready = ready;

    var ui = null;
    if (!RENDER) ui = preview(reel, stage, W, H, DUR, FPS);

    global.__reel = {
      version: VERSION, ready: ready, seek: seek, duration: DUR, fps: FPS, width: W, height: H,
      marks: reel.marks, safe: reel.safe, safeZones: SAFE
    };
    ready.catch(function (e) { console.error('Reel setup failed:', e); });
    return reel;
  }

  function injectBaseCSS(W, H, letterbox) {
    var css = 'html,body{margin:0;padding:0;}' +
      'body{background:' + (RENDER ? 'transparent' : (letterbox || '#0d0d0d')) + ';overflow:hidden;}' +
      '.reel-stage{position:relative;width:' + W + 'px;height:' + H + 'px;overflow:hidden;transform-origin:0 0;' +
      '-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision;}' +
      '.reel-stage *{box-sizing:border-box;}' +
      '.reel-ui{position:fixed;left:0;right:0;bottom:0;display:flex;gap:12px;align-items:center;padding:10px 14px;' +
      'background:rgba(20,20,20,.92);color:#eee;font:12px/1.2 ui-monospace,Menlo,Consolas,monospace;z-index:99999;}' +
      '.reel-ui input{flex:1}.reel-ui button{all:unset;cursor:pointer;padding:4px 8px;border:1px solid #555;border-radius:4px}' +
      '.reel-safe{position:absolute;border:2px dashed rgba(255,0,80,.8);pointer-events:none;z-index:99998}';
    var s = document.createElement('style');
    s.textContent = css;
    document.head.appendChild(s);
  }

  /* ---------- preview player (never runs in render mode) ---------- */
  function preview(reel, stage, W, H, DUR, FPS) {
    var playing = !params.has('t'), start = 0, offset = params.has('t') ? parseFloat(params.get('t')) || 0 : 0;
    var frozenAt = offset; // the first seek(0) resets offset, so remember where ?t= asked to stop
    var bar = null, range = null, label = null, safeBox = null;

    function layout() {
      var reserve = bar ? 44 : 0;
      var s = Math.min(innerWidth / W, (innerHeight - reserve) / H);
      var x = (innerWidth - W * s) / 2, y = (innerHeight - reserve - H * s) / 2;
      stage.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + s + ')';
      stage.style.position = 'absolute';
      stage.style.left = '0'; stage.style.top = '0';
    }
    function toggleBar() {
      if (bar) { bar.remove(); bar = null; layout(); return; }
      bar = document.createElement('div');
      bar.className = 'reel-ui';
      bar.innerHTML = '<button data-a="play">play/pause</button><input type="range" min="0" step="0.001"><span></span>' +
        '<button data-a="safe">safe zone</button>';
      range = bar.querySelector('input'); label = bar.querySelector('span');
      range.max = String(DUR);
      range.addEventListener('input', function () { playing = false; offset = parseFloat(range.value); reel.seek(offset); });
      bar.addEventListener('click', function (e) {
        var a = e.target.getAttribute('data-a');
        if (a === 'play') togglePlay();
        if (a === 'safe') toggleSafe();
      });
      document.body.appendChild(bar);
      layout();
    }
    function toggleSafe() {
      if (safeBox) { safeBox.remove(); safeBox = null; return; }
      var z = reel.safe;
      safeBox = document.createElement('div');
      safeBox.className = 'reel-safe';
      safeBox.style.left = z.left + 'px'; safeBox.style.top = z.top + 'px';
      safeBox.style.width = (z.right - z.left) + 'px'; safeBox.style.height = (z.bottom - z.top) + 'px';
      stage.appendChild(safeBox);
    }
    function togglePlay() {
      playing = !playing;
      if (playing) start = performance.now() - offset * 1000;
    }
    addEventListener('resize', layout);
    addEventListener('keydown', function (e) {
      var step = e.shiftKey ? 1 : 1 / FPS;
      if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
      else if (e.code === 'ArrowRight') { playing = false; offset = clamp(offset + step, 0, DUR); reel.seek(offset); }
      else if (e.code === 'ArrowLeft') { playing = false; offset = clamp(offset - step, 0, DUR); reel.seek(offset); }
      else if (e.code === 'Home' || e.key === 'r') { offset = 0; start = performance.now(); reel.seek(0); }
      else if (e.key === 'd') toggleBar();
      else if (e.key === 's') toggleSafe();
    });
    stage.addEventListener('click', togglePlay);
    if (params.has('debug')) toggleBar();
    if (params.has('safe')) toggleSafe();
    layout();

    reel.ready.then(function () {
      if (!playing) { offset = frozenAt; reel.seek(offset); return; }
      start = performance.now();
      (function loop(now) {
        if (playing) {
          offset = ((now - start) / 1000) % DUR; // preview loops; the rendered file does not
          reel.seek(offset);
        }
        requestAnimationFrame(loop);
      })(performance.now());
    });

    return {
      update: function (t) {
        offset = t;
        if (!bar) return;
        range.value = String(t);
        label.textContent = t.toFixed(2) + 's / ' + DUR + 's  f' + Math.round(t * FPS);
      }
    };
  }

  global.Reel = {
    version: VERSION, create: create, isRender: RENDER,
    clamp: clamp, lerp: lerp, invlerp: invlerp, mix: mix,
    ease: E, getEase: ease, prog: prog, tween: tween, keys: keys, spring: spring, springTo: springTo,
    stagger: stagger, within: within, rng: rng, hash: hash, noise: noise,
    $: $, $$: $$, set: set, text: text, split: split, fit: fit, fmt: fmt, safeZones: SAFE
  };
})(window);
