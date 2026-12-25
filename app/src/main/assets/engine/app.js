/* AI Falling Sand — UI, renderer, AI flow, creations management. */
(function () {
  'use strict';

  var Sand = window.SandCore;
  var Eng = window.SandEngine;
  var Sandbox = window.Sandbox;
  var ID = Sand.ID;

  var GRID_PX = { small: 7, medium: 4.5, large: 3 };
  var BG = [9, 9, 11];
  var STEP_MS = 1000 / 60;
  var DEFAULT_SETTINGS = {
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    hasKey: false,
    grid: 'medium',
    gravity: 'down'
  };
  var GRAVITY_OPTIONS = [
    { value: 'down', label: 'למטה' },
    { value: 'up', label: 'למעלה' },
    { value: 'left', label: 'שמאלה' },
    { value: 'right', label: 'ימינה' },
    { value: 'off', label: 'כבוי' }
  ];

  /* ---------------- bridge (native Kotlin or browser shim) ---------------- */
  function makeBridge() {
    var native = window.AndroidBridge;
    if (native) {
      return {
        isNative: true,
        getSettings: function () {
          try { return JSON.parse(native.getSettings() || '{}'); } catch (e) { return {}; }
        },
        saveSettings: function (o) {
          try { return JSON.parse(native.saveSettings(JSON.stringify(o)) || '{}'); } catch (e) { return { ok: false, error: String(e) }; }
        },
        requestAi: function (o) { native.requestAi(JSON.stringify(o)); },
        cancelAi: function (id) { try { native.cancelAi(id); } catch (e) {} },
        testAi: function (o) { native.testAi(JSON.stringify(o)); },
        loadCreations: function () {
          try { return JSON.parse(native.loadCreations() || '[]'); } catch (e) { return []; }
        },
        saveCreation: function (o) {
          try { return JSON.parse(native.saveCreation(JSON.stringify(o)) || '{}'); } catch (e) { return { ok: false, error: String(e) }; }
        },
        deleteCreation: function (key) { try { return !!native.deleteCreation(key); } catch (e) { return false; } },
        saveScreenshot: function (b64) {
          try { return JSON.parse(native.saveScreenshot(b64) || '{}'); } catch (e) { return { ok: false, error: String(e) }; }
        }
      };
    }
    // Browser fallback for local UI preview only. No network access here.
    var LS = window.localStorage;
    var KEY = 'sandbox_settings';
    var CR = 'sandbox_creations';
    function readSettings() {
      try { return JSON.parse(LS.getItem(KEY) || '{}'); } catch (e) { return {}; }
    }
    return {
      isNative: false,
      getSettings: function () {
        var s = readSettings();
        return {
          baseUrl: s.baseUrl || DEFAULT_SETTINGS.baseUrl,
          model: s.model || DEFAULT_SETTINGS.model,
          hasKey: !!s.apiKey,
          grid: s.grid || DEFAULT_SETTINGS.grid,
          gravity: s.gravity || DEFAULT_SETTINGS.gravity
        };
      },
      saveSettings: function (o) {
        var prev = readSettings();
        LS.setItem(KEY, JSON.stringify({
          baseUrl: o.baseUrl || DEFAULT_SETTINGS.baseUrl,
          model: o.model || DEFAULT_SETTINGS.model,
          apiKey: o.apiKey ? o.apiKey : (prev.apiKey || ''),
          grid: o.grid || DEFAULT_SETTINGS.grid,
          gravity: o.gravity || DEFAULT_SETTINGS.gravity
        }));
        return { ok: true };
      },
      requestAi: function (o) {
        setTimeout(function () {
          if (window.__aiEvent) {
            window.__aiEvent(JSON.stringify({
              requestId: o.requestId,
              type: 'error',
              message: 'יצירת קוד AI פועלת רק באפליקציית Android. זהו מצב תצוגה בדפדפן.'
            }));
          }
        }, 120);
      },
      cancelAi: function () {},
      testAi: function (o) {
        setTimeout(function () {
          if (window.__aiTestEvent) {
            window.__aiTestEvent(JSON.stringify({ ok: false, error: 'בדיקת חיים פועלת רק באפליקציית Android. זהו מצב תצוגה בדפדפן.' }));
          }
        }, 80);
      },
      loadCreations: function () {
        try { return JSON.parse(LS.getItem(CR) || '[]'); } catch (e) { return []; }
      },
      saveCreation: function (o) {
        var arr = [];
        try { arr = JSON.parse(LS.getItem(CR) || '[]'); } catch (e) { arr = []; }
        var found = false;
        for (var i = 0; i < arr.length; i++) {
          if (arr[i] && arr[i].key === o.key) { arr[i] = o; found = true; }
        }
        if (!found) arr.push(o);
        LS.setItem(CR, JSON.stringify(arr));
        return { ok: true };
      },
      deleteCreation: function (key) {
        var arr = [];
        try { arr = JSON.parse(LS.getItem(CR) || '[]'); } catch (e) { arr = []; }
        arr = arr.filter(function (c) { return c && c.key !== key; });
        LS.setItem(CR, JSON.stringify(arr));
        return true;
      },
      saveScreenshot: function (b64) {
        try {
          var a = document.createElement('a');
          a.href = 'data:image/png;base64,' + b64;
          a.download = 'falling-sand.png';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          return { ok: true, name: 'falling-sand.png' };
        } catch (e) {
          return { ok: false, error: String(e) };
        }
      }
    };
  }

  var bridge = makeBridge();

  /* ---------------- DOM ---------------- */
  var $ = function (id) { return document.getElementById(id); };
  var frameEl = $('frame');
  var stageEl = $('stage');
  var board = $('board');
  var ctx = board.getContext('2d', { alpha: false });
  var hudElement = $('hudElement');
  var hudBrush = $('hudBrush');
  var hudFps = $('hudFps');
  var catRow = $('catRow');
  var elRow = $('elRow');
  var creationBar = $('creationBar');
  var creationName = $('creationName');
  var brokenBanner = $('brokenBanner');
  var brokenMsg = $('brokenMsg');
  var toastEl = $('toast');
  var modalRoot = $('modalRoot');

  /* ---------------- state ---------------- */
  var sim = null;
  var W = 0, H = 0;
  var baseImg = null, glowImg = null;
  var baseData = null, glowData = null;
  var baseU32 = null, glowU32 = null;
  var baseCanvas = null, baseCtx = null;
  var glowCanvas = null, glowCtx = null;
  var settings = Object.assign({}, DEFAULT_SETTINGS);
  var category = 'all';
  var selected = { type: 'builtin', key: 'sand', id: ID.SAND, name: 'Sand' };
  var toolErase = false;
  var brush = 4;
  var paused = false;
  var creations = {}; // key -> {cand, simId, fn}
  var activeCreationKey = null;
  var aiState = null;
  var aiLastFailure = null;
  var brokenKey = null;
  var brokenError = '';
  var toastTimer = null;
  var pointerPos = null;
  var painting = false;
  var lastPaint = null;
  var lastBrokenPoll = 0;

  /* ---------------- helpers ---------------- */
  function toast(msg, ms) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.add('hidden'); }, ms || 2600);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function nextFrame(cb) { setTimeout(cb, 30); }

  /* ---------------- grid + renderer ---------------- */
  function gridDims() {
    var r = stageEl.getBoundingClientRect();
    var px = GRID_PX[settings.grid] || GRID_PX.medium;
    var w = Math.max(48, Math.min(480, Math.round(r.width / px)));
    var h = Math.max(32, Math.min(360, Math.round(r.height / px)));
    return { w: w, h: h };
  }

  function buildGrid() {
    var d = gridDims();
    W = d.w; H = d.h;
    sim = new Eng.Simulation(W, H);
    sim.gravity = settings.gravity || 'down';
    board.width = W;
    board.height = H;
    board.style.width = '100%';
    board.style.height = '100%';
    baseCanvas = document.createElement('canvas');
    baseCanvas.width = W; baseCanvas.height = H;
    baseCtx = baseCanvas.getContext('2d');
    baseImg = baseCtx.createImageData(W, H);
    baseData = baseImg.data;
    baseU32 = new Uint32Array(baseData.buffer);
    glowCanvas = document.createElement('canvas');
    glowCanvas.width = W; glowCanvas.height = H;
    glowCtx = glowCanvas.getContext('2d');
    glowImg = glowCtx.createImageData(W, H);
    glowData = glowImg.data;
    glowU32 = new Uint32Array(glowData.buffer);
    // clear cells
    sim.reset();
    // re-register all saved creations in the new simulation
    var keys = Object.keys(creations);
    for (var i = 0; i < keys.length; i++) {
      var entry = creations[keys[i]];
      try {
        entry.simId = sim.registerCustom(makeEngineDef(entry.cand, entry.fn));
      } catch (e) {
        entry.simId = -1;
      }
    }
    brokenKey = null;
    brokenBanner.classList.add('hidden');
    if (selected.type === 'custom') {
      var e2 = creations[selected.key];
      if (e2 && e2.simId >= 0) selected.id = e2.simId;
    }
  }

  var bgR = BG[0], bgG = BG[1], bgB = BG[2];
  var bgPacked = (255 << 24) | (bgB << 16) | (bgG << 8) | bgR;

  function render() {
    if (!sim) return;
    var cells = sim.cells;
    var registry = sim.registry;
    var n = W * H;
    glowU32.fill(0);
    var anyGlow = false;
    var frame = sim.frame;
    for (var y = 0; y < H; y++) {
      var row = y * W;
      for (var x = 0; x < W; x++) {
        var i = row + x;
        var id = cells[i];
        if (id === 0) {
          baseU32[i] = bgPacked;
          continue;
        }
        var def = registry[id];
        if (!def) { baseU32[i] = bgPacked; continue; }
        var rgbs = def.colorsRgb;
        var c = rgbs[(x * 7 + y * 13 + id * 3) % rgbs.length];
        var t = sim.temp[i];
        var r = c[0], g = c[1], b = c[2];
        if (t > 150) {
          var h = Math.min(1, (t - 150) / 1200) * 0.75;
          r = r + (255 - r) * h * 0.6;
          g = g + (180 - g) * h * 0.4;
          b = b * (1 - h * 0.3);
        } else if (t < -20) {
          var cc = Math.min(1, (-20 - t) / 120) * 0.5;
          r = r * (1 - cc * 0.4);
          g = g + (220 - g) * cc * 0.3;
          b = b + (255 - b) * cc * 0.6;
        }
        baseU32[i] = (255 << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255);
        if (def.glow) {
          anyGlow = true;
          var gr = def.glowRgb;
          var inten = 0.75 + 0.25 * Math.sin((frame * 0.35) + x * 0.9 + y * 0.7);
          var a = 0.62 * inten;
          var gr2 = glowData[i * 4], gg2 = glowData[i * 4 + 1], gb2 = glowData[i * 4 + 2];
          glowData[i * 4] = Math.min(255, gr2 + gr[0] * a);
          glowData[i * 4 + 1] = Math.min(255, gg2 + gr[1] * a);
          glowData[i * 4 + 2] = Math.min(255, gb2 + gr[2] * a);
          glowData[i * 4 + 3] = 255;
        }
      }
    }
    baseCtx.putImageData(baseImg, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(baseCanvas, 0, 0);
    if (anyGlow) {
      glowCtx.putImageData(glowImg, 0, 0);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      try { ctx.filter = 'blur(3.5px)'; } catch (e) {}
      ctx.drawImage(glowCanvas, 0, 0);
      ctx.restore();
    }
    // brush cursor
    if (pointerPos && !paused) {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = toolErase ? 'rgba(248,113,113,0.9)' : 'rgba(250,204,21,0.9)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(pointerPos.x + 0.5, pointerPos.y + 0.5, Math.max(1, brush), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  /* ---------------- simulation loop ---------------- */
  var lastT = 0;
  var acc = 0;
  var fpsFrames = 0;
  var fpsStart = 0;

  function loop(t) {
    requestAnimationFrame(loop);
    if (!lastT) { lastT = t; fpsStart = t; }
    var dt = Math.min(120, t - lastT);
    lastT = t;
    acc += dt;
    var steps = 0;
    while (acc >= STEP_MS && steps < 2) {
      if (sim && !paused) sim.step();
      acc -= STEP_MS;
      steps++;
    }
    if (acc > 120) acc = 0;
    render();
    fpsFrames++;
    if (t - fpsStart >= 500) {
      var fps = Math.round(fpsFrames * 1000 / (t - fpsStart));
      hudFps.textContent = fps + ' FPS';
      fpsFrames = 0;
      fpsStart = t;
    }
    if (t - lastBrokenPoll > 350) {
      lastBrokenPoll = t;
      pollBroken();
    }
  }

  /* ---------------- painting ---------------- */
  function eventToGrid(e) {
    var rect = board.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    var gx = (e.clientX - rect.left) / rect.width * W;
    var gy = (e.clientY - rect.top) / rect.height * H;
    return { x: gx, y: gy };
  }

  function paintDisc(cx, cy) {
    var r = brush;
    var r2 = r * r;
    var empty = toolErase || selected.id === 0;
    var id = selected.id;
    var custom = selected.type === 'custom';
    var lifeVal = custom ? 0 : undefined;
    var x0 = Math.max(0, Math.floor(cx - r));
    var x1 = Math.min(W - 1, Math.ceil(cx + r));
    var y0 = Math.max(0, Math.floor(cy - r));
    var y1 = Math.min(H - 1, Math.ceil(cy + r));
    for (var y = y0; y <= y1; y++) {
      for (var x = x0; x <= x1; x++) {
        var dx = x + 0.5 - cx, dy = y + 0.5 - cy;
        if (dx * dx + dy * dy > r2) continue;
        var i = y * W + x;
        if (sim.cells[i] === 0 && empty) continue;
        if (empty) {
          sim._setRaw(i, 0, 0);
        } else {
          sim._setRaw(i, id, lifeVal);
        }
        sim.stamp[i] = sim.frame;
      }
    }
  }

  function paintAt(pt) {
    if (!pt) return;
    if (lastPaint) {
      var dx = pt.x - lastPaint.x, dy = pt.y - lastPaint.y;
      var dist = Math.sqrt(dx * dx + dy * dy);
      var stepLen = Math.max(1, brush * 0.45);
      var steps = Math.min(80, Math.ceil(dist / stepLen));
      for (var s = 1; s <= steps; s++) {
        paintDisc(lastPaint.x + dx * s / steps, lastPaint.y + dy * s / steps);
      }
      if (steps === 0) paintDisc(pt.x, pt.y);
    } else {
      paintDisc(pt.x, pt.y);
    }
    lastPaint = pt;
  }

  board.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    try { board.setPointerCapture(e.pointerId); } catch (err) {}
    painting = true;
    lastPaint = null;
    var pt = eventToGrid(e);
    pointerPos = pt ? { x: Math.floor(pt.x), y: Math.floor(pt.y) } : null;
    paintAt(pt);
  });

  board.addEventListener('pointermove', function (e) {
    var pt = eventToGrid(e);
    pointerPos = pt ? { x: Math.floor(pt.x), y: Math.floor(pt.y) } : null;
    if (!painting) return;
    e.preventDefault();
    var list = null;
    try {
      if (typeof e.getCoalescedEvents === 'function') list = e.getCoalescedEvents();
    } catch (err) { list = null; }
    if (list && list.length) {
      for (var i = 0; i < list.length; i++) paintAt(eventToGrid(list[i]));
    } else {
      paintAt(pt);
    }
  });

  function endPaint(e) {
    painting = false;
    lastPaint = null;
    try { if (e && e.pointerId !== undefined) board.releasePointerCapture(e.pointerId); } catch (err) {}
  }
  board.addEventListener('pointerup', endPaint);
  board.addEventListener('pointercancel', endPaint);
  board.addEventListener('pointerleave', function () { pointerPos = null; lastPaint = null; });

  /* ---------------- selections ---------------- */
  function selectBuiltin(def) {
    selected = { type: 'builtin', key: def.key, id: def.id, name: def.name };
    toolErase = false;
    activeCreationKey = null;
    refreshSelectionUI();
  }

  function selectCustom(key) {
    var entry = creations[key];
    if (!entry || entry.simId < 0) return;
    selected = { type: 'custom', key: key, id: entry.simId, name: entry.cand.name };
    toolErase = false;
    activeCreationKey = key;
    refreshSelectionUI();
  }

  function refreshSelectionUI() {
    var btns = elRow.querySelectorAll('.elBtn');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var isSel = b.getAttribute('data-key') === selected.key;
      b.classList.toggle('selected', isSel);
      var key = b.getAttribute('data-key');
      var br = sim && sim.broken[creations[key] ? creations[key].simId : -1];
      b.classList.toggle('broken', !!br && creations[key] && creations[key].simId === br.id);
    }
    hudElement.textContent = selected.name + (toolErase ? ' (Erase)' : '');
    hudBrush.textContent = String(brush);
    if (selected.type === 'custom' && creations[selected.key]) {
      creationName.textContent = creations[selected.key].cand.name + ' · ' + creations[selected.key].cand.nameHe;
      creationBar.classList.remove('hidden');
    } else {
      creationBar.classList.add('hidden');
    }
    var eraseBtn = $('btnErase');
    if (eraseBtn) eraseBtn.classList.toggle('active', toolErase);
  }

  /* ---------------- custom elements registry ---------------- */
  function makeEngineDef(cand, fn) {
    var colors = cand.colors && cand.colors.length ? cand.colors : [cand.baseColor];
    var rgb = colors.map(Sand.hexToRgb);
    return {
      key: cand.key,
      name: cand.name,
      nameHe: cand.nameHe,
      baseColor: cand.baseColor,
      colors: colors,
      glow: !!cand.glow,
      iconSvg: cand.iconSvg || '',
      plan: cand.plan || '',
      interactions: cand.interactions || [],
      stepCode: cand.stepCode,
      icon: '✦',
      fn: fn
    };
  }

  function addCreationToSim(cand) {
    var fn = Sandbox.compileStep(cand.stepCode);
    var entry = creations[cand.key];
    if (!entry) {
      entry = { cand: cand, simId: -1, fn: fn };
      creations[cand.key] = entry;
    }
    if (sim) {
      entry.simId = sim.registerCustom(makeEngineDef(cand, fn));
      entry.fn = fn;
    }
    return entry;
  }

  function updateCreation(cand) {
    var entry = creations[cand.key];
    if (!entry) {
      addCreationToSim(cand);
      persistCreation(cand);
      return;
    }
    var fn;
    try {
      fn = Sandbox.compileStep(cand.stepCode);
    } catch (e) {
      fn = entry.fn;
    }
    entry.cand = cand;
    entry.fn = fn;
    if (sim && entry.simId >= 0) {
      var def = sim.registry[entry.simId];
      if (def) {
        def.name = cand.name;
        def.nameHe = cand.nameHe;
        def.baseColor = cand.baseColor;
        def.colors = cand.colors && cand.colors.length ? cand.colors : [cand.baseColor];
        def.colorsRgb = def.colors.map(Sand.hexToRgb);
        def.glow = !!cand.glow;
        def.glowRgb = Sand.hexToRgb(cand.baseColor);
        def.iconSvg = cand.iconSvg || '';
        def.plan = cand.plan || '';
        def.desc = cand.plan || '';
        def.interactions = cand.interactions || [];
        def.stepCode = cand.stepCode;
        def.fn = fn;
        sim.resumeElement(entry.simId);
      } else {
        entry.simId = sim.registerCustom(makeEngineDef(cand, fn));
      }
    }
    persistCreation(cand);
  }

  function persistCreation(cand) {
    var res = bridge.saveCreation(cand);
    if (!res || res.ok === false) {
      toast('שגיאת שמירה: ' + ((res && res.error) || 'לא ידוע'));
    }
  }

  function removeCreation(key) {
    var entry = creations[key];
    if (!entry) return;
    if (sim && entry.simId >= 0) sim.unregisterCustom(entry.simId);
    delete creations[key];
    bridge.deleteCreation(key);
    if (activeCreationKey === key) {
      activeCreationKey = null;
      selected = { type: 'builtin', key: 'sand', id: ID.SAND, name: 'Sand' };
    }
    if (category === 'creations') renderElementRow();
    refreshSelectionUI();
  }

  function uniqueKey(base) {
    var k = String(base || 'custom_elem').toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (!/^custom_/.test(k)) k = 'custom_' + k;
    if (!creations[k]) return k;
    return k + '_' + Math.random().toString(36).slice(2, 6);
  }

  function loadCreationsFromStore() {
    var list = bridge.loadCreations();
    if (!Array.isArray(list)) list = [];
    for (var i = 0; i < list.length; i++) {
      try {
        var cand = Sandbox.normalizeCandidate(list[i]);
        Sandbox.compileStep(cand.stepCode);
        creations[cand.key] = { cand: cand, simId: -1, fn: Sandbox.compileStep(cand.stepCode) };
      } catch (e) {
        // skip invalid stored creation, keep the app working
      }
    }
  }

  /* ---------------- toolbar rendering ---------------- */
  function renderCatRow() {
    catRow.innerHTML = '';
    for (var i = 0; i < Sand.CATS.length; i++) {
      (function (cat) {
        var b = document.createElement('button');
        b.className = 'catTab' + (cat.key === category ? ' active' : '');
        b.textContent = cat.label;
        b.addEventListener('click', function () {
          category = cat.key;
          renderCatRow();
          renderElementRow();
        });
        catRow.appendChild(b);
      })(Sand.CATS[i]);
    }
    var ai = document.createElement('button');
    ai.id = 'aiBtn';
    ai.textContent = aiState ? '✦ מייצר…' : '✦ + AI';
    ai.title = aiState ? 'יצירה רצה ברקע — לחץ לצפייה' : 'צור אלמנט חדש עם AI';
    ai.addEventListener('click', function () {
      if (aiState) reopenAiProgress();
      else openAiCreate();
    });
    catRow.appendChild(ai);
  }

  function makeElButton(def, isCustom) {
    var b = document.createElement('button');
    b.className = 'elBtn';
    b.setAttribute('data-key', def.key);
    b.title = (def.desc || def.nameHe || def.name) + '';
    var sw = document.createElement('span');
    sw.className = 'elSwatch';
    sw.style.background = def.baseColor || (def.colors && def.colors[0]) || '#888';
    b.appendChild(sw);
    var ic = document.createElement('span');
    ic.className = 'elIcon';
    if (isCustom && def.iconSvg) {
      ic.innerHTML = Sandbox.sanitizeIconSvg(def.iconSvg);
    } else if (isCustom) {
      ic.textContent = '✦';
      ic.style.color = def.baseColor || '#4ade80';
      ic.style.textShadow = '0 0 10px ' + (def.glow ? (def.baseColor || '#4ade80') : 'transparent');
    } else {
      ic.textContent = def.icon;
      if (def.glow) ic.style.textShadow = '0 0 10px ' + (def.colors ? def.colors[0] : '#facc15');
    }
    b.appendChild(ic);
    var lb = document.createElement('span');
    lb.className = 'elLabel';
    lb.textContent = def.name;
    b.appendChild(lb);
    b.addEventListener('click', function () {
      if (isCustom) selectCustom(def.key);
      else selectBuiltin(def);
    });
    return b;
  }

  function makeJobTile() {
    var b = document.createElement('button');
    b.className = 'elBtn elPending';
    b.id = 'aiPendingTile';
    b.title = 'היצירה רצה ברקע — לחץ לצפייה בפירוט';
    var sp = document.createElement('span');
    sp.className = 'spinner sm';
    b.appendChild(sp);
    var lb = document.createElement('span');
    lb.className = 'elLabel';
    lb.textContent = aiState.mode === 'create' ? 'יוצר…' : aiState.mode === 'improve' ? 'משפר…' : 'מתקן…';
    b.appendChild(lb);
    b.addEventListener('click', function () { reopenAiProgress(); });
    return b;
  }

  function makeFailedTile() {
    var b = document.createElement('button');
    b.className = 'elBtn elFailed';
    b.id = 'aiFailedTile';
    b.title = 'היצירה נכשלה — לחץ לפרטים';
    var ic = document.createElement('span');
    ic.className = 'elIcon';
    ic.textContent = '⚠';
    b.appendChild(ic);
    var lb = document.createElement('span');
    lb.className = 'elLabel';
    lb.textContent = 'נכשל';
    b.appendChild(lb);
    b.addEventListener('click', function () { openAiFailureDialog(); });
    return b;
  }

  function renderElementRow() {
    elRow.innerHTML = '';
    if (category === 'creations') {
      if (aiState) elRow.appendChild(makeJobTile());
      if (aiLastFailure) elRow.appendChild(makeFailedTile());
      var keys = Object.keys(creations);
      if (!keys.length && !aiState && !aiLastFailure) {
        var empty = document.createElement('div');
        empty.className = 'elEmpty';
        empty.textContent = 'אין עדיין אלמנטים של AI. לחץ על "✦ + AI" כדי ליצור אחד.';
        elRow.appendChild(empty);
      } else {
        for (var k = 0; k < keys.length; k++) {
          var cand = creations[keys[k]].cand;
          elRow.appendChild(makeElButton({
            key: cand.key,
            name: cand.name,
            nameHe: cand.nameHe,
            baseColor: cand.baseColor,
            colors: cand.colors,
            glow: cand.glow,
            iconSvg: cand.iconSvg,
            desc: cand.plan
          }, true));
        }
      }
    } else {
      for (var i = 0; i < Sand.DEFS.length; i++) {
        var d = Sand.DEFS[i];
        if (d.id === 0) continue;
        if (category !== 'all' && d.cat !== category) continue;
        elRow.appendChild(makeElButton(d, false));
      }
    }
    refreshSelectionUI();
  }

  /* ---------------- broken elements ---------------- */
  function pollBroken() {
    if (!sim) return;
    var ids = Object.keys(sim.broken);
    if (!ids.length) {
      if (brokenKey) {
        brokenKey = null;
        brokenBanner.classList.add('hidden');
      }
      return;
    }
    var b = sim.broken[ids[0]];
    brokenKey = b.key;
    brokenError = b.error;
    brokenMsg.textContent = b.name + ': ' + b.error;
    brokenBanner.classList.remove('hidden');
    refreshSelectionUI();
  }

  /* ---------------- modals ---------------- */
  function openOverlay(build, opts) {
    var dismissOnBackdrop = !opts || opts.dismissOnBackdrop !== false;
    var ov = document.createElement('div');
    ov.className = 'overlay';
    var dlg = document.createElement('div');
    dlg.className = 'dialog';
    ov.appendChild(dlg);
    var closed = false;
    function close() {
      if (closed) return;
      closed = true;
      if (ov.parentNode) ov.parentNode.removeChild(ov);
    }
    ov.addEventListener('click', function (e) { if (dismissOnBackdrop && e.target === ov) close(); });
    modalRoot.appendChild(ov);
    build(dlg, close);
    return { close: close, dialog: dlg };
  }

  function openSettings(hint) {
    openOverlay(function (dlg, close) {
      dlg.innerHTML =
        '<h2>⚙ הגדרות</h2>' +
        (hint ? '<p class="hint" style="color:#fca5a5">' + escapeHtml(hint) + '</p>' : '') +
        '<p class="hint">ברירת המחדל: NVIDIA Nemotron 3.5 Super (Base URL: https://integrate.api.nvidia.com/v1, Model: nvidia/nemotron-3.5-super-vl-120b-a12b). אפשר להזין כל ספק שתואם OpenAI.</p>' +
        '<p class="hint">מפתח ה-API נשמר מוצפן ב-Android Keystore במכשיר. הוא לא נשלח לשום מקום מלבד ספק ה-AI שהוגדר כאן.</p>' +
        '<div class="field"><label>Base URL (תואם OpenAI)</label><input type="text" id="setBase" dir="ltr" placeholder="https://integrate.api.nvidia.com/v1"></div>' +
        '<div class="field"><label>Model</label><input type="text" id="setModel" dir="ltr" placeholder="nvidia/nemotron-3.5-super-vl-120b-a12b"></div>' +
        '<div class="field"><label>API Key ' + (settings.hasKey ? '(שמור — השאר ריק כדי לא לשנות)' : '') + '</label><input type="password" id="setKey" dir="ltr" autocomplete="off" placeholder="' + (settings.hasKey ? '•••••••• (שמור)' : 'sk-...') + '"></div>' +
        '<div class="field row2">' +
        '  <div><label>גודל תאים (רשת)</label><select id="setGrid">' +
        '    <option value="small">קטן (תאים גדולים)</option>' +
        '    <option value="medium">בינוני</option>' +
        '    <option value="large">גדול (תאים קטנים)</option>' +
        '  </select></div>' +
        '  <div><label>כיוון כבידה</label><select id="setGravity">' +
        GRAVITY_OPTIONS.map(function (g) { return '<option value="' + g.value + '">' + g.label + '</option>'; }).join('') +
        '  </select></div>' +
        '</div>' +
        '<div id="setErr" class="dialogErr hidden"></div>' +
        '<div id="setTestResult" class="dialogResult hidden"></div>' +
        '<div class="dialogActions">' +
        '  <button class="btn primary" id="setSave">שמור</button>' +
        '  <button class="btn" id="setTest">בדיקת חיים</button>' +
        '  <button class="btn" id="setCancel">ביטול</button>' +
        '</div>';
      $('setBase').value = settings.baseUrl || '';
      $('setModel').value = settings.model || '';
      $('setGrid').value = settings.grid || 'medium';
      $('setGravity').value = settings.gravity || 'down';
      $('setCancel').addEventListener('click', close);
      $('setTest').addEventListener('click', function () {
        var out = $('setTestResult');
        if (!out) return;
        out.className = 'dialogResult';
        out.textContent = 'שולח "היי" למודל ובודק אם הוא עונה...';
        $('setTest').disabled = true;
        try {
          bridge.testAi({
            baseUrl: $('setBase').value.trim() || DEFAULT_SETTINGS.baseUrl,
            model: $('setModel').value.trim() || DEFAULT_SETTINGS.model,
            apiKey: $('setKey').value
          });
        } catch (e) {
          out.className = 'dialogResult err';
          out.textContent = 'שגיאה: ' + (e.message || e);
          $('setTest').disabled = false;
        }
      });
      $('setSave').addEventListener('click', function () {
        var payload = {
          baseUrl: $('setBase').value.trim() || DEFAULT_SETTINGS.baseUrl,
          model: $('setModel').value.trim() || DEFAULT_SETTINGS.model,
          apiKey: $('setKey').value,
          grid: $('setGrid').value,
          gravity: $('setGravity').value
        };
        var res = bridge.saveSettings(payload);
        if (res && res.ok === false) {
          var err = $('setErr');
          err.textContent = res.error || 'שגיאה בשמירת ההגדרות';
          err.classList.remove('hidden');
          return;
        }
        var oldGrid = settings.grid;
        settings = Object.assign({}, DEFAULT_SETTINGS, bridge.getSettings());
        if (settings.grid !== oldGrid) {
          buildGrid();
          renderElementRow();
        }
        if (sim) sim.gravity = settings.gravity || 'down';
        close();
        toast('ההגדרות נשמרו');
      });
    });
  }

  window.__aiTestEvent = function (jsonStr) {
    var ev;
    try { ev = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr; } catch (e) { return; }
    var btn = $('setTest');
    if (btn) btn.disabled = false;
    var out = $('setTestResult');
    if (!out || !ev) return;
    if (ev.ok) {
      var secs = ev.ms ? (ev.ms / 1000).toFixed(1) + ' שניות' : '...';
      out.className = 'dialogResult ok';
      out.textContent = 'החיבור עובד. המודל ענה תוך ' + secs + ': ' + (ev.reply || 'OK');
    } else {
      out.className = 'dialogResult err';
      out.textContent = 'החיבור נכשל: ' + (ev.error || 'שגיאה לא ידועה');
    }
  };

  /* ---------------- AI dialog ---------------- */
  function aiOverlay(dlg, close) { return { dlg: dlg, close: close }; }

  function hasKeyFresh() {
    try {
      var fresh = bridge.getSettings();
      if (fresh && typeof fresh.hasKey === 'boolean') settings.hasKey = fresh.hasKey;
    } catch (e) {}
    return !!settings.hasKey;
  }

  function openAiCreate() {
    if (aiState) { reopenAiProgress(); return; }
    if (!hasKeyFresh()) {
      openSettings('כדי ליצור אלמנטים עם AI, הגדר קודם API Key.');
      return;
    }
    openOverlay(function (dlg, close) {
      dlg.innerHTML =
        '<h2><span class="spark">✦</span> צור אלמנט עם AI</h2>' +
        '<p class="hint">כתוב מה תרצה. ה-AI מתכנן התנהגות, כותב קוד פיזיקה, מייצר אייקון, והאפליקציה בודקת את הקוד בניסוי לפני ההזרקה.</p>' +
        '<div class="chips">' +
        '  <button class="chip" data-p="פצצת אטום שעושה הבזק לבן, גל הדף שמעיף דברים, פטריית עשן והופכת חול לזכוכית">פצצת אטום</button>' +
        '  <button class="chip" data-p="חור שחור שמושך אליו את כל החומרים ומעלים אותם לאט">חור שחור</button>' +
        '  <button class="chip" data-p="מטאור בוער שנופל מהשמיים, מתפוצץ בפגיעה ומדליק הכל סביבו">מטאור</button>' +
        '  <button class="chip" data-p="מקפיא-על שמקפיא מים לקרח ומייצר פתיתי שלג">מקפיא-על</button>' +
        '  <button class="chip" data-p="מעיין חם שמוציא מים רותחים, אדים ובועות מהאדמה">מעיין חם</button>' +
        '</div>' +
        '<div class="field"><label>תיאור האלמנט</label><textarea id="aiPrompt" rows="3" placeholder="לדוגמה: פצצת אטום שעושה הבזק לבן, גל הדף, פטריית עשן והופכת חול לזכוכית"></textarea></div>' +
        '<div id="aiErr" class="dialogErr hidden"></div>' +
        '<div class="dialogActions">' +
        '  <button class="btn primary" id="aiGo">✦ צור</button>' +
        '  <button class="btn" id="aiCancel">ביטול</button>' +
        '</div>';
      var chips = dlg.querySelectorAll('.chip');
      for (var i = 0; i < chips.length; i++) {
        chips[i].addEventListener('click', function () {
          var p = this.getAttribute('data-p');
          if (p) $('aiPrompt').value = p;
        });
      }
      $('aiCancel').addEventListener('click', close);
      $('aiGo').addEventListener('click', function () {
        var prompt = $('aiPrompt').value.trim();
        if (prompt.length < 2) {
          var err = $('aiErr');
          err.textContent = 'כתוב תיאור קצר לאלמנט.';
          err.classList.remove('hidden');
          return;
        }
        close();
        startAiRequest({ mode: 'create', prompt: prompt });
      });
    });
  }

  function openAiImprove(key) {
    var entry = creations[key];
    if (!entry) return;
    if (!hasKeyFresh()) {
      openSettings('כדי לשפר אלמנט עם AI, הגדר קודם API Key.');
      return;
    }
    openOverlay(function (dlg, close) {
      dlg.innerHTML =
        '<h2><span class="spark">✦</span> שפר עם AI — ' + escapeHtml(entry.cand.name) + '</h2>' +
        '<p class="hint">ה-AI יקבל את האלמנט הקיים וישפר אותו. אפשר להוסיף הנחיה ספציפית (לא חובה).</p>' +
        '<div class="planBox">' + escapeHtml(entry.cand.plan || 'אין תיאור תוכנית.') + '</div>' +
        '<div class="field"><label>הנחיה לשיפור (אופציונלי)</label><textarea id="impPrompt" rows="2" placeholder="לדוגמה: הפוך אותו ליציב יותר והוסף אפקט זוהר"></textarea></div>' +
        '<div class="dialogActions">' +
        '  <button class="btn primary" id="impGo">✦ שפר</button>' +
        '  <button class="btn" id="impCancel">ביטול</button>' +
        '</div>';
      $('impCancel').addEventListener('click', close);
      $('impGo').addEventListener('click', function () {
        var instr = $('impPrompt').value.trim();
        close();
        startAiRequest({
          mode: 'improve',
          prompt: instr,
          existing: JSON.stringify(entry.cand),
          targetKey: key
        });
      });
    });
  }

  function openAiRepair(key, error) {
    if (!hasKeyFresh()) {
      openSettings('כדי לתקן אלמנט עם AI, הגדר קודם API Key.');
      return;
    }
    var entry = creations[key];
    if (!entry) return;
    startAiRequest({
      mode: 'repair',
      prompt: entry.cand.plan || '',
      existing: JSON.stringify(entry.cand),
      error: error || '',
      targetKey: key
    });
  }

  function aiModeTitle(mode) {
    return mode === 'create' ? 'יוצר אלמנט עם AI' : mode === 'improve' ? 'משפר אלמנט עם AI' : 'מתקן אלמנט עם AI';
  }

  function renderAiProgress(dlg, close) {
    var st = aiState;
    dlg.innerHTML =
      '<h2><span class="spark">✦</span> ' + aiModeTitle(st.mode) + '</h2>' +
      '<div class="phaseBox"><div class="spinner"></div><div><div id="phaseText"></div><div class="phaseSub">אפשר להמשיך לשחק: היצירה רצה ברקע ותופיע בקטגוריית Creations. אין הגבלת זמן; הבקשה תופסק רק אם המודל לא שולח שום פלט במשך 2 דקות.</div></div></div>' +
      (st.mode === 'create' && st.prompt ? '<div class="planBox">' + escapeHtml(st.prompt) + '</div>' : '') +
      '<div id="aiThinkWrap" class="aiLogWrap hidden"><div class="aiLogTitle">מה המודל חושב</div><div id="aiThink" class="aiLog"></div></div>' +
      '<div id="aiCodeWrap" class="aiLogWrap hidden"><div class="aiLogTitle">מה המודל כותב</div><div id="aiCode" class="aiLog code" dir="ltr"></div></div>' +
      '<div class="dialogActions">' +
      '  <button class="btn" id="aiBg">המשך לשחק (רקע)</button>' +
      '  <button class="btn danger" id="aiAbort">בטל יצירה</button>' +
      '</div>';
    setPhaseText(st.phase || 'מתכנן התנהגות...');
    updateAiLogs();
    $('aiAbort').addEventListener('click', function () {
      cancelAi();
    });
    $('aiBg').addEventListener('click', function () {
      if (aiState) aiState.background = true;
      if (aiOverlayObj) { try { aiOverlayObj.close(); } catch (e) {} aiOverlayObj = null; }
      toast('היצירה ממשיכה ברקע — היא מופיעה בטאב Creations');
      renderCatRow();
      if (category === 'creations') renderElementRow();
    });
  }

  function updateAiLogs() {
    var st = aiState;
    if (!st) return;
    var tw = $('aiThinkWrap'), th = $('aiThink');
    if (tw && th && st.thinking) {
      th.textContent = st.thinking;
      tw.classList.remove('hidden');
      th.scrollTop = th.scrollHeight;
    }
    var cw = $('aiCodeWrap'), cd = $('aiCode');
    if (cw && cd && st.coding) {
      cd.textContent = st.coding;
      cw.classList.remove('hidden');
      cd.scrollTop = cd.scrollHeight;
    }
  }

  function setPhaseText(text) {
    var el = $('phaseText');
    if (el) el.textContent = text;
    if (aiState) aiState.phase = text;
  }

  var aiOverlayObj = null;

  function reopenAiProgress() {
    if (!aiState) return;
    if (aiOverlayObj) { try { aiOverlayObj.close(); } catch (e) {} }
    aiState.background = false;
    aiOverlayObj = openOverlay(function (dlg, close) {
      renderAiProgress(dlg, close);
    }, { dismissOnBackdrop: false });
    renderCatRow();
    if (category === 'creations') renderElementRow();
  }

  function startAiRequest(opts) {
    var requestId = 'ai_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
    aiLastFailure = null;
    aiState = {
      requestId: requestId,
      mode: opts.mode || 'create',
      prompt: opts.prompt || '',
      existing: opts.existing || null,
      error: opts.error || '',
      targetKey: opts.targetKey || null,
      attempts: 0,
      phase: 'מתכנן התנהגות...',
      cancelled: false,
      background: false,
      thinking: '',
      coding: ''
    };
    if (aiOverlayObj) { try { aiOverlayObj.close(); } catch (e) {} }
    aiOverlayObj = openOverlay(function (dlg, close) {
      renderAiProgress(dlg, close);
    }, { dismissOnBackdrop: false });
    renderCatRow();
    if (category === 'creations') renderElementRow();
    bridge.requestAi({
      requestId: requestId,
      mode: aiState.mode,
      prompt: aiState.prompt,
      existing: aiState.existing || '',
      error: aiState.error || ''
    });
  }

  function cancelAi() {
    if (!aiState) return;
    var st = aiState;
    st.cancelled = true;
    bridge.cancelAi(st.requestId);
    aiState = null;
    if (aiOverlayObj) { try { aiOverlayObj.close(); } catch (e) {} aiOverlayObj = null; }
    renderCatRow();
    if (category === 'creations') renderElementRow();
    toast('היצירה בוטלה');
  }

  function aiShowError(dlg, close, message) {
    dlg.innerHTML =
      '<h2>⚠ היצירה נכשלה</h2>' +
      '<div class="dialogErr" style="max-height:220px">' + escapeHtml(message || 'שגיאה לא ידועה') + '</div>' +
      '<div class="dialogActions"><button class="btn primary" id="aiErrClose">סגור</button></div>';
    $('aiErrClose').addEventListener('click', function () {
      aiState = null;
      aiLastFailure = null;
      aiOverlayObj = null;
      close();
      renderCatRow();
      if (category === 'creations') renderElementRow();
    });
  }

  function failAi(message) {
    if (!aiState) return;
    var st = aiState;
    aiState = null;
    aiLastFailure = { message: message || 'שגיאה לא ידועה', prompt: st.prompt || '', mode: st.mode || 'create' };
    var ov = aiOverlayObj;
    aiOverlayObj = null;
    if (!ov) {
      toast('היצירה נכשלה — פרטים בכרטיס האדום בקטגוריית Creations', 4200);
    } else {
      aiShowError(ov.dialog, ov.close, message);
    }
    renderCatRow();
    if (category === 'creations') renderElementRow();
  }

  function openAiFailureDialog() {
    if (!aiLastFailure) return;
    if (aiOverlayObj) { try { aiOverlayObj.close(); } catch (e) {} aiOverlayObj = null; }
    var failure = aiLastFailure;
    aiOverlayObj = openOverlay(function (dlg, close) {
      aiShowError(dlg, close, failure.message);
    });
  }

  window.__aiEvent = function (jsonStr) {
    var ev;
    try { ev = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr; } catch (e) { return; }
    if (!ev || !aiState) return;
    if (ev.requestId && ev.requestId !== aiState.requestId) return;
    if (aiState.cancelled) return;
    if (ev.type === 'phase') {
      if (ev.phase) setPhaseText(ev.phase);
      return;
    }
    if (ev.type === 'activity') {
      var st = aiState;
      if (ev.kind === 'thinking') {
        st.thinking = (st.thinking + (ev.text || '')).slice(-12000);
        if (st.phase.indexOf('מתכנן') === 0) setPhaseText('חושב...');
      } else if (ev.kind === 'coding') {
        st.coding = (st.coding + (ev.text || '')).slice(-20000);
        setPhaseText('כותב פיזיקה ואייקון...');
      }
      updateAiLogs();
      return;
    }
    if (ev.type === 'error') {
      failAi(ev.message || 'שגיאת AI');
      return;
    }
    if (ev.type === 'cancelled') {
      aiState = null;
      aiOverlayObj = null;
      renderCatRow();
      if (category === 'creations') renderElementRow();
      return;
    }
    if (ev.type === 'result') {
      handleAiResult(ev.json !== undefined ? ev.json : ev.result);
    }
  };

  function handleAiResult(raw) {
    if (!aiState || aiState.cancelled) return;
    var obj = raw;
    if (typeof obj === 'string') {
      var txt = obj.trim();
      // strip markdown code fences if the model added them
      txt = txt.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '');
      var first = txt.indexOf('{');
      var last = txt.lastIndexOf('}');
      if (first > 0) txt = txt.slice(first, last + 1);
      try { obj = JSON.parse(txt); } catch (e) { obj = null; }
    }
    setPhaseText('כותב פיזיקה ואייקון...');
    var cand;
    try {
      cand = Sandbox.normalizeCandidate(obj);
    } catch (e) {
      handleCandidateFailure(null, 'פורמט לא תקין מהמודל: ' + (e.message || e));
      return;
    }
    var st = aiState;
    nextFrame(function () {
      if (!aiState || aiState !== st || aiState.cancelled) return;
      verifyAndCommit(cand);
    });
  }

  function verifyAndCommit(cand) {
    setPhaseText('בודק בניסוי... (Dry-Run 40 פריימים)');
    var st = aiState;
    nextFrame(function () {
      if (!aiState || aiState !== st || aiState.cancelled) return;
      var res = Sandbox.dryRun(cand);
      if (res.ok) {
        onCandidateReady(cand, res);
      } else {
        handleCandidateFailure(cand, res.error || 'Dry-Run failed');
      }
    });
  }

  function handleCandidateFailure(cand, error) {
    if (!aiState || aiState.cancelled) return;
    if (aiState.attempts < 2) {
      aiState.attempts++;
      aiState.lastCandidate = cand;
      aiState.lastError = error;
      aiState.thinking = '';
      aiState.coding = '';
      aiState.phase = 'מבצע תיקון אוטומטי... (ניסיון ' + aiState.attempts + ' מתוך 2)';
      var st = aiState;
      if (aiOverlayObj) {
        setPhaseText(st.phase);
        updateAiLogs();
      }
      nextFrame(function () {
        if (!aiState || aiState !== st || aiState.cancelled) return;
        bridge.requestAi({
          requestId: aiState.requestId,
          mode: 'repair',
          prompt: aiState.prompt || '',
          existing: cand ? JSON.stringify(cand) : '',
          error: error || ''
        });
      });
      return;
    }
    failAi('האלמנט לא עבר בדיקת ניסוי גם לאחר 2 ניסיונות תיקון אוטומטי.\n\n' + (error || ''));
  }

  function onCandidateReady(cand, dry) {
    var st = aiState;
    if (!st) return;
    var bg = !!st.background || !aiOverlayObj;
    aiState = null;
    aiLastFailure = null;
    if (aiOverlayObj) { try { aiOverlayObj.close(); } catch (e) {} aiOverlayObj = null; }

    if (st.mode === 'create') {
      cand.key = uniqueKey(cand.key);
      cand.id = cand.key;
      addCreationToSim(cand);
      persistCreation(cand);
      if (!bg) {
        category = 'creations';
        renderCatRow();
        renderElementRow();
        selectCustom(cand.key);
        toast('האלמנט "' + cand.name + '" נוצר והוזרק בזמן אמת (' + dry.ms + 'ms בדיקה)');
      } else {
        renderCatRow();
        renderElementRow();
        toast('האלמנט "' + cand.name + '" נוצר! הוא ממתין בקטגוריית Creations', 4200);
      }
    } else if (st.mode === 'improve') {
      cand.key = st.targetKey;
      cand.id = cand.key;
      updateCreation(cand);
      renderCatRow();
      renderElementRow();
      if (!bg) selectCustom(cand.key);
      toast('האלמנט "' + cand.name + '" שופר ועודכן');
    } else {
      // repair
      cand.key = st.targetKey;
      cand.id = cand.key;
      updateCreation(cand);
      renderCatRow();
      if (category === 'creations') renderElementRow();
      if (!bg) selectCustom(cand.key);
      brokenKey = null;
      brokenBanner.classList.add('hidden');
      toast('התיקון הוחל והאלמנט חזר לפעול');
    }
  }

  /* ---------------- code editor ---------------- */
  function openCodeEditor(key) {
    var entry = creations[key];
    if (!entry) return;
    var cand = entry.cand;
    openOverlay(function (dlg, close) {
      dlg.innerHTML =
        '<h2>✎ קוד האלמנט — ' + escapeHtml(cand.name) + '</h2>' +
        '<p class="hint">ערוך את החבילה. "שמור ובדוק" מריץ Dry-Run של 40 פריימים לפני שהשינוי מוחל.</p>' +
        '<div class="field row2">' +
        '  <div><label>Name (אנגלית)</label><input type="text" id="edName" dir="ltr" maxlength="40"></div>' +
        '  <div><label>שם בעברית</label><input type="text" id="edNameHe" maxlength="40"></div>' +
        '</div>' +
        '<div class="field row2">' +
        '  <div><label>צבע בסיס</label><div class="colorRow"><input type="color" id="edColor"><input type="text" id="edColorHex" dir="ltr" maxlength="9"></div></div>' +
        '  <div><label>&nbsp;</label><label class="checkRow"><input type="checkbox" id="edGlow"> אפקט זוהר (Glow)</label></div>' +
        '</div>' +
        '<div class="field"><label>אינטראקציות (מופרדות בפסיק)</label><input type="text" id="edInter" dir="ltr" placeholder="sand -&gt; glass, water -&gt; steam"></div>' +
        '<div class="field"><label>תוכנית (plan)</label><textarea id="edPlan" rows="2" dir="ltr"></textarea></div>' +
        '<div class="field"><label>אייקון SVG</label><textarea id="edIcon" class="code" rows="2" style="min-height:52px" placeholder="&lt;svg viewBox=...&gt;...&lt;/svg&gt;"></textarea></div>' +
        '<div class="field"><label>stepCode (JavaScript)</label><textarea id="edStep" class="code" rows="8" spellcheck="false"></textarea></div>' +
        '<div id="edErr" class="dialogErr hidden"></div>' +
        '<div class="dialogActions">' +
        '  <button class="btn primary" id="edSave">שמור ובדוק</button>' +
        '  <button class="btn" id="edAi">תקן עם AI</button>' +
        '  <button class="btn" id="edClose">ביטול</button>' +
        '</div>';
      $('edName').value = cand.name;
      $('edNameHe').value = cand.nameHe;
      $('edColor').value = /^#[0-9a-fA-F]{6}$/.test(cand.baseColor) ? cand.baseColor : '#4ade80';
      $('edColorHex').value = cand.baseColor;
      $('edGlow').checked = !!cand.glow;
      $('edInter').value = (cand.interactions || []).join(', ');
      $('edPlan').value = cand.plan || '';
      $('edIcon').value = cand.iconSvg || '';
      $('edStep').value = cand.stepCode;
      $('edColor').addEventListener('input', function () { $('edColorHex').value = this.value; });
      $('edClose').addEventListener('click', close);
      var lastBad = null;
      $('edAi').addEventListener('click', function () {
        var c, errText = '';
        try {
          c = collectEditorCandidate(key, lastBad ? lastBad : null);
          errText = lastBad ? lastBad.error : '';
        } catch (e) {
          errText = e.message || String(e);
        }
        close();
        openAiRepairWithCandidate(key, lastBad ? lastBad.cand : null, errText || 'הקוד לא עבר בדיקת ניסוי');
      });
      $('edSave').addEventListener('click', function () {
        var newCand;
        try {
          newCand = collectEditorCandidate(key, null);
        } catch (e) {
          showEdError(e.message || String(e));
          return;
        }
        var errEl = $('edErr');
        errEl.classList.add('hidden');
        var res = Sandbox.dryRun(newCand);
        if (!res.ok) {
          lastBad = { cand: newCand, error: res.error };
          showEdError(res.error);
          return;
        }
        updateCreation(newCand);
        close();
        renderElementRow();
        selectCustom(key);
        toast('הקוד נשמר ועבר בדיקת ניסוי');
      });
      function showEdError(msg) {
        var errEl = $('edErr');
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
      }
    });

    function collectEditorCandidate(key, fallback) {
      var hex = $('edColorHex').value.trim() || $('edColor').value;
      var raw = {
        id: key,
        name: $('edName').value.trim(),
        nameHe: $('edNameHe').value.trim(),
        baseColor: hex,
        glow: $('edGlow').checked,
        interactions: $('edInter').value.split(',').map(function (s) { return s.trim(); }).filter(function (s) { return !!s; }),
        plan: $('edPlan').value.trim(),
        iconSvg: $('edIcon').value.trim(),
        stepCode: $('edStep').value
      };
      if (fallback && fallback.id) raw.id = key;
      var c = Sandbox.normalizeCandidate(raw);
      c.key = key; c.id = key;
      Sandbox.compileStep(c.stepCode);
      return c;
    }
  }

  function openAiRepairWithCandidate(key, cand, error) {
    var entry = creations[key];
    if (!entry) return;
    if (!hasKeyFresh()) {
      openSettings('כדי לתקן אלמנט עם AI, הגדר קודם API Key.');
      return;
    }
    var base = cand || entry.cand;
    startAiRequest({
      mode: 'repair',
      prompt: entry.cand.plan || '',
      existing: JSON.stringify(base),
      error: error || '',
      targetKey: key
    });
  }

  /* ---------------- save screenshot ---------------- */
  function saveScreenshot() {
    if (!sim) return;
    try {
      var scale = 4;
      var tmp = document.createElement('canvas');
      tmp.width = W * scale;
      tmp.height = H * scale;
      var tctx = tmp.getContext('2d');
      tctx.imageSmoothingEnabled = false;
      tctx.fillStyle = '#09090b';
      tctx.fillRect(0, 0, tmp.width, tmp.height);
      // render base without cursor
      var savedPos = pointerPos;
      pointerPos = null;
      render();
      tctx.drawImage(baseCanvas, 0, 0, tmp.width, tmp.height);
      if (glowCanvas) {
        try {
          tctx.save();
          tctx.globalCompositeOperation = 'lighter';
          tctx.filter = 'blur(12px)';
          tctx.drawImage(glowCanvas, 0, 0, tmp.width, tmp.height);
          tctx.restore();
        } catch (e) {}
      }
      pointerPos = savedPos;
      var dataUrl = tmp.toDataURL('image/png');
      var b64 = dataUrl.split(',')[1];
      var res = bridge.saveScreenshot(b64);
      if (res && res.ok) {
        toast('התמונה נשמרה' + (res.name ? ': ' + res.name : (res.path ? ': ' + res.path : '')));
      } else {
        toast('שמירת התמונה נכשלה: ' + ((res && res.error) || 'שגיאה'));
      }
    } catch (e) {
      toast('שמירת התמונה נכשלה: ' + (e.message || e));
    }
  }

  /* ---------------- bindings ---------------- */
  function bindUI() {
    $('btnClear').addEventListener('click', function () {
      if (!sim) return;
      sim.reset();
      toast('הלוח נוקה');
    });
    $('btnErase').addEventListener('click', function () {
      toolErase = !toolErase;
      refreshSelectionUI();
    });
    $('btnBrush').addEventListener('click', function () {
      var pop = $('brushPop');
      pop.classList.toggle('hidden');
      $('btnBrush').classList.toggle('active', !pop.classList.contains('hidden'));
    });
    var range = $('brushRange');
    range.addEventListener('input', function () {
      brush = parseInt(range.value, 10) || 4;
      $('brushVal').textContent = String(brush);
      hudBrush.textContent = String(brush);
    });
    $('btnPause').addEventListener('click', function () {
      paused = !paused;
      $('pauseIcon').textContent = paused ? '▶' : '⏸';
      $('pauseLabel').textContent = paused ? 'Play' : 'Pause';
      $('btnPause').classList.toggle('active', paused);
      if (paused) {
        // single step while paused: long press not needed; next tap on Play resumes
      }
    });
    $('btnSave').addEventListener('click', saveScreenshot);
    $('btnSettings').addEventListener('click', function () { openSettings(''); });

    $('cbEdit').addEventListener('click', function () {
      if (activeCreationKey) openCodeEditor(activeCreationKey);
    });
    $('cbImprove').addEventListener('click', function () {
      if (activeCreationKey) openAiImprove(activeCreationKey);
    });
    $('cbDuplicate').addEventListener('click', function () {
      var key = activeCreationKey;
      if (!key || !creations[key]) return;
      var cand = JSON.parse(JSON.stringify(creations[key].cand));
      cand.key = uniqueKey(cand.key + '_copy');
      cand.id = cand.key;
      cand.name = (cand.name + ' Copy').slice(0, 40);
      addCreationToSim(cand);
      persistCreation(cand);
      renderElementRow();
      selectCustom(cand.key);
      toast('נוצר עותק: ' + cand.name);
    });
    $('cbDelete').addEventListener('click', function () {
      var key = activeCreationKey;
      if (!key || !creations[key]) return;
      var name = creations[key].cand.name;
      removeCreation(key);
      toast('האלמנט "' + name + '" נמחק');
    });

    $('bbRepair').addEventListener('click', function () {
      if (brokenKey) openAiRepair(brokenKey, brokenError);
    });
    $('bbDismiss').addEventListener('click', function () {
      brokenBanner.classList.add('hidden');
    });

    // hide brush popup when clicking elsewhere
    document.addEventListener('pointerdown', function (e) {
      var pop = $('brushPop');
      if (!pop.classList.contains('hidden') && !pop.contains(e.target) && e.target.id !== 'btnBrush') {
        pop.classList.add('hidden');
        $('btnBrush').classList.remove('active');
      }
    });

    var resizeTimer = null;
    window.addEventListener('resize', function () {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        var d = gridDims();
        if (d.w !== W || d.h !== H) {
          buildGrid();
          renderElementRow();
        }
      }, 220);
    });
  }

  /* ---------------- test hook (read-only snapshot for automated UI tests) ---------------- */
  window.__sandboxDebug = function () {
    return {
      sim: sim,
      W: W,
      H: H,
      creations: creations,
      selected: selected,
      paused: paused,
      settings: settings,
      aiActive: !!aiState,
      aiFailure: aiLastFailure,
      ai: aiState ? {
        mode: aiState.mode,
        phase: aiState.phase,
        background: !!aiState.background,
        thinking: aiState.thinking,
        coding: aiState.coding,
        prompt: aiState.prompt,
        attempts: aiState.attempts
      } : null,
      toolErase: toolErase,
      brush: brush
    };
  };

  /* ---------------- init ---------------- */
  function init() {
    settings = Object.assign({}, DEFAULT_SETTINGS, bridge.getSettings());
    loadCreationsFromStore();
    buildGrid();
    renderCatRow();
    renderElementRow();
    bindUI();
    hudElement.textContent = selected.name;
    requestAnimationFrame(loop);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { requestAnimationFrame(init); });
  } else {
    requestAnimationFrame(init);
  }
})();
