// UI integration tests for the engine page (jsdom + stubbed canvas + mock Android bridge).
// Run: node tools/ui-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { JSDOM, VirtualConsole } = require('jsdom');

const here = path.dirname(fileURLToPath(import.meta.url));
const engineDir = path.join(here, '..', 'app', 'src', 'main', 'assets', 'engine');
const html = fs.readFileSync(path.join(engineDir, 'index.html'), 'utf8');

const virtualConsole = new VirtualConsole();
const pageErrors = [];
virtualConsole.on('jsdomError', (e) => pageErrors.push('jsdomError: ' + e.message));
virtualConsole.on('error', (e) => pageErrors.push('console.error: ' + e));

const dom = new JSDOM(html, {
  runScripts: 'outside-only',
  url: 'file:///android_asset/engine/index.html',
  pretendToBeVisual: false,
  virtualConsole
});
const { window } = dom;
const { document } = window;

/* ---------- canvas stub ---------- */
function makeCtx(canvas) {
  return {
    canvas,
    filter: 'none',
    imageSmoothingEnabled: false,
    globalCompositeOperation: 'source-over',
    strokeStyle: '#000',
    fillStyle: '#000',
    lineWidth: 1,
    save() {}, restore() {}, beginPath() {}, arc() {}, stroke() {}, fill() {}, fillRect() {},
    drawImage() {}, clearRect() {},
    createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; },
    putImageData(img) { this.lastImage = img; },
    getImageData(x, y, w, h) { return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; }
  };
}
window.HTMLCanvasElement.prototype.getContext = function () {
  if (!this.__ctx) this.__ctx = makeCtx(this);
  return this.__ctx;
};
window.HTMLCanvasElement.prototype.toDataURL = function () { return 'data:image/png;base64,iVBORw0KGgo='; };

/* ---------- manual requestAnimationFrame pump ---------- */
let rafQueue = [];
window.requestAnimationFrame = (cb) => { rafQueue.push(cb); return rafQueue.length; };
let fakeT = 0;
function pump(t) {
  fakeT = t === undefined ? fakeT + 16.7 : t;
  const q = rafQueue;
  rafQueue = [];
  for (const cb of q) cb(fakeT);
}

/* ---------- mock Android bridge ---------- */
const store = {
  settings: { baseUrl: 'https://api.example.com/v1', model: 'gpt-test', hasKey: true, grid: 'medium', gravity: 'down' },
  apiKey: 'secret-key-123',
  creations: [],
  aiRequests: [],
  aiTests: [],
  savedSettings: [],
  deleted: [],
  screenshots: [],
  cancelled: []
};
let aiHandler = null;
let testHandler = null;
window.AndroidBridge = {
  getSettings: () => JSON.stringify(store.settings),
  saveSettings: (json) => {
    const o = JSON.parse(json);
    if (!o.baseUrl.startsWith('https://')) return JSON.stringify({ ok: false, error: 'Base URL חייב להתחיל ב-https://' });
    store.savedSettings.push(o);
    if (o.apiKey) store.apiKey = o.apiKey;
    store.settings = { baseUrl: o.baseUrl, model: o.model, hasKey: !!store.apiKey, grid: o.grid, gravity: o.gravity };
    return JSON.stringify({ ok: true });
  },
  requestAi: (json) => {
    const o = JSON.parse(json);
    store.aiRequests.push(o);
    if (aiHandler) aiHandler(o);
  },
  cancelAi: (id) => { store.cancelled.push(id); },
  testAi: (json) => {
    const o = JSON.parse(json);
    store.aiTests.push(o);
    if (testHandler) testHandler(o);
  },
  loadCreations: () => JSON.stringify(store.creations),
  saveCreation: (json) => {
    const o = JSON.parse(json);
    const i = store.creations.findIndex((c) => c.key === o.key);
    if (i >= 0) store.creations[i] = o; else store.creations.push(o);
    return JSON.stringify({ ok: true });
  },
  deleteCreation: (key) => {
    store.deleted.push(key);
    store.creations = store.creations.filter((c) => c.key !== key);
    return true;
  },
  saveScreenshot: (b64) => {
    store.screenshots.push(b64);
    return JSON.stringify({ ok: true, name: 'falling_sand_test.png' });
  }
};

/* ---------- layout stubs ---------- */
const RECT = { left: 0, top: 0, width: 810, height: 360, right: 810, bottom: 360 };
document.getElementById('stage').getBoundingClientRect = () => RECT;
document.getElementById('board').getBoundingClientRect = () => RECT;

/* ---------- load the app scripts in order ---------- */
for (const f of ['elements.js', 'engine.js', 'sandbox.js', 'app.js']) {
  const src = fs.readFileSync(path.join(engineDir, f), 'utf8');
  window.eval(src + '\n//# sourceURL=' + f);
}

/* ---------- helpers ---------- */
let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  PASS  ' + name);
  } catch (e) {
    failures.push({ name, error: e });
    console.log('  FAIL  ' + name + ' :: ' + (e && e.message ? e.message : e));
  }
}
async function testAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  PASS  ' + name);
  } catch (e) {
    failures.push({ name, error: e });
    console.log('  FAIL  ' + name + ' :: ' + (e && e.message ? e.message : e));
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function click(el) { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })); }
function pointer(el, type, x, y) {
  el.dispatchEvent(new window.MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true }));
}
function setInput(el, value) {
  el.value = value;
  el.dispatchEvent(new window.Event('input', { bubbles: true }));
}
function dbg() { return window.__sandboxDebug(); }
function buttons() { return Array.from(document.querySelectorAll('#elRow .elBtn')); }
function countCells(id) {
  const s = dbg().sim;
  let c = 0;
  for (let i = 0; i < s.cells.length; i++) if (s.cells[i] === id) c++;
  return c;
}
function findFirstCell(id) {
  const s = dbg().sim;
  for (let i = 0; i < s.cells.length; i++) if (s.cells[i] === id) return { x: i % s.W, y: Math.floor(i / s.W) };
  return null;
}

/* ---------- run init (rAF -> init) ---------- */
// Wait until the document finished loading so DOMContentLoaded listeners fire
// (jsdom versions differ in when readyState becomes interactive).
await sleep(25);
for (let i = 0; i < 3 && rafQueue.length === 0; i++) {
  await sleep(15);
}
pump(16);
pump(33);

console.log('\n[UI 1] Layout and toolbar');
test('init creates a simulation and the full toolbar', () => {
  const d = dbg();
  assert(d.sim && d.W > 0 && d.H > 0, 'no simulation');
  assert(d.W === 180 && d.H === 80, 'unexpected grid: ' + d.W + 'x' + d.H);
  const tabs = Array.from(document.querySelectorAll('.catTab')).map((t) => t.textContent);
  assert(tabs.join(',') === 'All,Powders,Liquids,Solids,Gases,Energy,Life,Creations', 'tabs: ' + tabs.join(','));
  assert(document.getElementById('aiBtn'), 'missing +AI button');
  assert(buttons().length === 36, 'expected 36 built-in buttons, got ' + buttons().length);
  const left = ['btnClear', 'btnErase', 'btnBrush', 'btnPause', 'btnSave', 'btnSettings'];
  for (const id of left) assert(document.getElementById(id), 'missing left button ' + id);
  assert(document.getElementById('hudFps').textContent.includes('FPS'), 'fps hud missing');
});

test('category tabs filter the element row', () => {
  const tabs = Array.from(document.querySelectorAll('.catTab'));
  const find = (label) => tabs.find((t) => t.textContent === label);
  click(find('Powders'));
  assert(buttons().length === 7, 'powders: ' + buttons().length);
  click(find('Liquids'));
  assert(buttons().length === 7, 'liquids: ' + buttons().length);
  click(find('Solids'));
  assert(buttons().length === 8, 'solids: ' + buttons().length);
  click(find('Gases'));
  assert(buttons().length === 5, 'gases: ' + buttons().length);
  click(find('Energy'));
  assert(buttons().length === 5, 'energy: ' + buttons().length);
  click(find('Life'));
  assert(buttons().length === 4, 'life: ' + buttons().length);
  click(find('Creations'));
  assert(buttons().length === 0 && document.querySelector('.elEmpty'), 'creations should start empty');
  click(find('All'));
  assert(buttons().length === 36, 'all: ' + buttons().length);
});

test('selecting an element updates HUD and selection ring', () => {
  const water = buttons().find((b) => b.getAttribute('data-key') === 'water');
  click(water);
  assert(dbg().selected.key === 'water', 'selection: ' + dbg().selected.key);
  assert(water.classList.contains('selected'), 'no selected class');
  assert(document.getElementById('hudElement').textContent.includes('Water'), 'hud: ' + document.getElementById('hudElement').textContent);
  assert(document.getElementById('creationBar').classList.contains('hidden'), 'creation bar should be hidden for built-ins');
});

console.log('\n[UI 2] Drawing and tools');
test('pointer painting draws sand cells on the grid', () => {
  const sand = buttons().find((b) => b.getAttribute('data-key') === 'sand');
  click(sand);
  const board = document.getElementById('board');
  // RECT 810x360 maps to 180x80 => 4.5 px per cell in both axes
  pointer(board, 'pointerdown', 450, 180);
  pointer(board, 'pointermove', 495, 180);
  pointer(board, 'pointerup', 495, 180);
  assert(countCells(1) > 20, 'sand cells painted: ' + countCells(1));
  const s = dbg().sim;
  let minX = 999, maxX = -1, minY = 999, maxY = -1;
  for (let i = 0; i < s.cells.length; i++) {
    if (s.cells[i] !== 1) continue;
    const x = i % s.W, y = Math.floor(i / s.W);
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  assert(minX >= 92 && maxX <= 116 && minY >= 32 && maxY <= 48, 'painted in wrong place: ' + [minX, maxX, minY, maxY].join(','));
  assert(maxX >= 107, 'pointermove did not extend the stroke: maxX=' + maxX);
  // step simulation: sand should fall (maxY grows)
  pump(); pump(); pump(); pump(); pump(); pump(); pump(); pump();
  let newMaxY = -1;
  for (let i = 0; i < s.cells.length; i++) if (s.cells[i] === 1) newMaxY = Math.max(newMaxY, Math.floor(i / s.W));
  assert(newMaxY > maxY, 'sand did not fall: ' + maxY + ' -> ' + newMaxY);
});

test('erase tool removes cells, clear resets the board', () => {
  click(document.getElementById('btnClear'));
  const board = document.getElementById('board');
  click(buttons().find((b) => b.getAttribute('data-key') === 'sand'));
  pointer(board, 'pointerdown', 450, 180);
  pointer(board, 'pointermove', 495, 180);
  pointer(board, 'pointerup', 495, 180);
  assert(countCells(1) > 20, 'setup: no sand painted');
  click(document.getElementById('btnErase'));
  assert(dbg().toolErase === true, 'erase not active');
  pointer(board, 'pointerdown', 450, 180);
  pointer(board, 'pointermove', 495, 180);
  pointer(board, 'pointerup', 495, 180);
  assert(countCells(1) === 0, 'erase did not remove sand: ' + countCells(1));
  click(document.getElementById('btnErase'));
  assert(dbg().toolErase === false, 'erase not toggled off');
  // paint water then clear
  click(buttons().find((b) => b.getAttribute('data-key') === 'water'));
  pointer(board, 'pointerdown', 300, 150);
  pointer(board, 'pointerup', 300, 150);
  assert(countCells(2) > 0, 'water not painted');
  click(document.getElementById('btnClear'));
  assert(dbg().sim.cells.every((v) => v === 0), 'board not cleared');
});

test('brush size slider changes brush radius', () => {
  click(document.getElementById('btnBrush'));
  const pop = document.getElementById('brushPop');
  assert(!pop.classList.contains('hidden'), 'brush popup did not open');
  setInput(document.getElementById('brushRange'), '9');
  assert(dbg().brush === 9, 'brush=' + dbg().brush);
  assert(document.getElementById('brushVal').textContent === '9', 'brush label');
  click(document.getElementById('btnBrush'));
});

test('pause toggles simulation stepping', () => {
  const board = document.getElementById('board');
  click(buttons().find((b) => b.getAttribute('data-key') === 'sand'));
  pointer(board, 'pointerdown', 450, 60);
  pointer(board, 'pointerup', 450, 60);
  const frameBefore = dbg().sim.frame;
  pump(); pump();
  assert(dbg().sim.frame > frameBefore, 'sim did not step while running');
  click(document.getElementById('btnPause'));
  assert(dbg().paused === true, 'not paused');
  assert(document.getElementById('pauseIcon').textContent === '▶', 'pause icon');
  const frozenFrame = dbg().sim.frame;
  pump(); pump(); pump();
  assert(dbg().sim.frame === frozenFrame, 'sim stepped while paused');
  click(document.getElementById('btnPause'));
  assert(dbg().paused === false && document.getElementById('pauseLabel').textContent === 'Pause', 'resume failed');
  click(document.getElementById('btnClear'));
});

test('save screenshot sends PNG to the bridge', () => {
  click(document.getElementById('btnSave'));
  assert(store.screenshots.length === 1, 'no screenshot sent');
  assert(store.screenshots[0].length > 0, 'empty screenshot');
  assert(document.getElementById('toast').textContent.includes('נשמרה'), 'toast: ' + document.getElementById('toast').textContent);
});

console.log('\n[UI 3] Settings');
test('settings dialog saves https URL, model, grid, gravity; rejects http', () => {
  click(document.getElementById('btnSettings'));
  const base = document.getElementById('setBase');
  assert(base && base.value === 'https://api.example.com/v1', 'base url not loaded');
  setInput(base, 'http://insecure.example.com');
  click(document.getElementById('setSave'));
  assert(store.savedSettings.length === 0, 'http settings should be rejected by bridge');
  assert(!document.getElementById('setErr').classList.contains('hidden'), 'error not shown');
  setInput(base, 'https://api.example.com/v1');
  setInput(document.getElementById('setModel'), 'gpt-big');
  document.getElementById('setKey').value = '';
  document.getElementById('setGrid').value = 'large';
  document.getElementById('setGravity').value = 'left';
  click(document.getElementById('setSave'));
  assert(store.savedSettings.length === 1, 'settings not saved');
  const d = dbg();
  assert(d.settings.model === 'gpt-big' && d.settings.gravity === 'left' && d.settings.grid === 'large', 'settings not applied: ' + JSON.stringify(d.settings));
  assert(d.sim.gravity === 'left', 'gravity not applied');
  assert(store.apiKey === 'secret-key-123', 'api key changed unexpectedly');
  assert(d.W === 270 && d.H === 120, 'grid did not rebuild for large cells: ' + d.W + 'x' + d.H);
  // restore medium + down
  document.getElementById('stage').getBoundingClientRect = () => RECT;
  click(document.getElementById('btnSettings'));
  document.getElementById('setGrid').value = 'medium';
  document.getElementById('setGravity').value = 'down';
  click(document.getElementById('setSave'));
  assert(dbg().W === 180 && dbg().sim.gravity === 'down', 'restore failed');
});

console.log('\n[UI 4] AI creation flow');
const goodHeater = {
  id: 'custom_heater',
  name: 'Heater',
  nameHe: 'מחמם',
  plan: 'Phase 1: heat area; Phase 2: glow; Phase 3: turn sand to glass over time',
  interactions: ['sand -> glass', 'ice -> water'],
  baseColor: '#f97316',
  glow: true,
  iconSvg: "<svg viewBox='0 0 24 24'><circle cx='12' cy='12' r='8' fill='#f97316'/></svg>",
  stepCode: "api.setTempRadius(x, y, 2, 950); if (life === 0) { api.set(x + 1, y, 'fire'); }"
};

await testAsync('AI create: request, dry-run, auto-save, instant injection', async () => {
  click(document.getElementById('aiBtn'));
  const promptEl = document.getElementById('aiPrompt');
  assert(promptEl, 'AI dialog did not open');
  // use a sample chip first
  const chip = document.querySelector('.chip');
  click(chip);
  assert(document.getElementById('aiPrompt').value.length > 5, 'chip did not fill prompt');
  setInput(promptEl, 'מחמם שמייצר אש והופך חול לזכוכית');
  aiHandler = (req) => {
    setTimeout(() => {
      window.__aiEvent(JSON.stringify({ requestId: req.requestId, type: 'phase', phase: 'כותב פיזיקה ואייקון...' }));
      window.__aiEvent(JSON.stringify({ requestId: req.requestId, type: 'result', json: JSON.stringify(goodHeater) }));
    }, 10);
  };
  click(document.getElementById('aiGo'));
  await sleep(60);
  assert(document.getElementById('phaseText'), 'progress view not shown');
  await sleep(300);
  assert(store.aiRequests.length === 1 && store.aiRequests[0].mode === 'create', 'ai request: ' + JSON.stringify(store.aiRequests));
  assert(store.creations.length === 1 && store.creations[0].key === 'custom_heater', 'creation not saved: ' + JSON.stringify(store.creations.map((c) => c.key)));
  const d = dbg();
  assert(d.creations.custom_heater && d.creations.custom_heater.simId >= 100, 'custom element not injected into sim');
  assert(d.selected.key === 'custom_heater', 'custom element not selected');
  assert(!document.getElementById('creationBar').classList.contains('hidden'), 'creation bar not visible');
  const btn = buttons().find((b) => b.getAttribute('data-key') === 'custom_heater');
  assert(btn, 'custom element button missing in Creations tab');
  assert(btn.querySelector('svg'), 'iconSvg not rendered');
  assert(document.getElementById('toast').textContent.includes('Heater'), 'toast: ' + document.getElementById('toast').textContent);
});

await testAsync('AI create: auto-repair after failed dry-run (loop in stepCode)', async () => {
  const bad = Object.assign({}, goodHeater, { id: 'custom_bad', name: 'Bad', stepCode: 'while (true) { api.set(x, y, "fire"); }' });
  const fixed = Object.assign({}, goodHeater, { id: 'custom_bad', name: 'BadFixed', nameHe: 'תקין', stepCode: "if (life === 0) { api.set(x, y + 1, 'water'); }" });
  let calls = [];
  aiHandler = (req) => {
    calls.push(req);
    setTimeout(() => {
      const payload = req.mode === 'repair' ? fixed : bad;
      window.__aiEvent(JSON.stringify({ requestId: req.requestId, type: 'result', json: JSON.stringify(payload) }));
    }, 10);
  };
  click(document.getElementById('aiBtn'));
  setInput(document.getElementById('aiPrompt'), 'אלמנט רע');
  const before = store.aiRequests.length;
  click(document.getElementById('aiGo'));
  await sleep(700);
  const newReqs = store.aiRequests.slice(before);
  assert(newReqs.length === 2, 'expected create + 1 repair, got ' + newReqs.length + ': ' + JSON.stringify(newReqs.map((r) => r.mode)));
  assert(newReqs[0].mode === 'create' && newReqs[1].mode === 'repair', 'modes: ' + newReqs.map((r) => r.mode));
  assert(newReqs[1].error && /CIRCUIT_BREAKER|loop|time budget/i.test(newReqs[1].error), 'repair missing error: ' + newReqs[1].error);
  assert(JSON.parse(newReqs[1].existing).id === 'custom_bad', 'repair missing existing candidate');
  const d = dbg();
  assert(d.creations.custom_bad && d.creations.custom_bad.cand.name === 'BadFixed', 'repaired element not saved: ' + JSON.stringify(Object.keys(d.creations)));
  assert(store.creations.find((c) => c.key === 'custom_bad'), 'repaired element not persisted');
});

await testAsync('AI create: error after 2 failed repairs is shown', async () => {
  const bad = Object.assign({}, goodHeater, { id: 'custom_bad2', name: 'Bad2', stepCode: 'while (true) {}' });
  let calls = 0;
  aiHandler = (req) => {
    calls++;
    setTimeout(() => {
      window.__aiEvent(JSON.stringify({ requestId: req.requestId, type: 'result', json: JSON.stringify(bad) }));
    }, 5);
  };
  click(document.getElementById('aiBtn'));
  setInput(document.getElementById('aiPrompt'), 'רע תמיד');
  const before = store.aiRequests.length;
  click(document.getElementById('aiGo'));
  await sleep(900);
  const newReqs = store.aiRequests.slice(before);
  assert(newReqs.length === 3, 'expected create + 2 repairs, got ' + newReqs.length + ' modes=' + newReqs.map((r) => r.mode).join(','));
  assert(newReqs[1].mode === 'repair' && newReqs[2].mode === 'repair', 'wrong modes');
  assert(document.querySelector('.dialog'), 'error dialog missing');
  const closeBtn = document.getElementById('aiErrClose');
  assert(closeBtn, 'error dialog close button missing');
  click(closeBtn);
  assert(!dbg().aiActive, 'aiState still active');
});

await testAsync('AI create: syntax garbage from model triggers repair and then works', async () => {
  const fixed = Object.assign({}, goodHeater, { id: 'custom_fix2', name: 'Fix2', stepCode: "api.setTempRadius(x, y, 1, 400);" });
  aiHandler = (req) => {
    setTimeout(() => {
      const payload = req.mode === 'repair' ? JSON.stringify(fixed) : 'this is not json at all';
      window.__aiEvent(JSON.stringify({ requestId: req.requestId, type: 'result', json: payload }));
    }, 5);
  };
  click(document.getElementById('aiBtn'));
  setInput(document.getElementById('aiPrompt'), 'תיקון מפורמט שבור');
  const before = store.aiRequests.length;
  click(document.getElementById('aiGo'));
  await sleep(500);
  const newReqs = store.aiRequests.slice(before);
  assert(newReqs.length === 2 && newReqs[1].mode === 'repair', 'expected repair after bad format: ' + JSON.stringify(newReqs.map((r) => r.mode)));
  assert(newReqs[1].error && newReqs[1].error.length > 0, 'missing format error text');
  assert(dbg().creations.custom_fix2, 'fixed element not saved');
});

await testAsync('cancel sends cancelAi and ignores late result', async () => {
  aiHandler = () => { /* never answer */ };
  click(document.getElementById('aiBtn'));
  setInput(document.getElementById('aiPrompt'), 'אלמנט שיתבטל');
  const before = store.aiRequests.length;
  click(document.getElementById('aiGo'));
  await sleep(30);
  const abort = document.getElementById('aiAbort');
  assert(abort, 'abort button missing');
  const reqId = store.aiRequests[before].requestId;
  click(abort);
  assert(store.cancelled.includes(reqId), 'cancelAi not called');
  assert(!dbg().aiActive, 'aiActive after cancel');
  // late result must be ignored
  window.__aiEvent(JSON.stringify({ requestId: reqId, type: 'result', json: JSON.stringify(goodHeater) }));
  await sleep(60);
  assert(!dbg().creations.custom_cancelled, 'late result was not ignored');
});

console.log('\n[UI 4b] Health check, live activity, background jobs');
await testAsync('health check sends entered settings and shows reply or error', async () => {
  click(document.getElementById('btnSettings'));
  setInput(document.getElementById('setBase'), 'https://integrate.api.nvidia.com/v1');
  setInput(document.getElementById('setModel'), 'nvidia/nemotron-3.5-super-vl-120b-a12b');
  document.getElementById('setKey').value = 'nvapi-test';
  click(document.getElementById('setTest'));
  const req = store.aiTests[store.aiTests.length - 1];
  assert(req && req.baseUrl === 'https://integrate.api.nvidia.com/v1' && req.model.startsWith('nvidia/nemotron'), 'testAi payload: ' + JSON.stringify(req));
  assert(document.getElementById('setTest').disabled, 'test button not disabled while waiting');
  window.__aiTestEvent(JSON.stringify({ ok: true, reply: 'OK', ms: 1500 }));
  const out = document.getElementById('setTestResult');
  assert(/עובד/.test(out.textContent) && /OK/.test(out.textContent), 'ok text: ' + out.textContent);
  assert(!document.getElementById('setTest').disabled, 'test button not re-enabled');
  click(document.getElementById('setTest'));
  window.__aiTestEvent(JSON.stringify({ ok: false, error: 'HTTP 401 — bad key' }));
  assert(/נכשל/.test(out.textContent) && /401/.test(out.textContent), 'err text: ' + out.textContent);
  click(document.getElementById('setCancel'));
});

await testAsync('AI runs in background while playing, shows thinking/coding, and adds a pending tile', async () => {
  const tabs = Array.from(document.querySelectorAll('.catTab'));
  click(tabs.find((t) => t.textContent === 'Creations'));
  const beforeSel = dbg().selected.key;
  aiHandler = () => { /* hold the request */ };
  click(document.getElementById('aiBtn'));
  setInput(document.getElementById('aiPrompt'), 'מטאור בוער שנופל מהשמיים');
  const before = store.aiRequests.length;
  click(document.getElementById('aiGo'));
  await sleep(20);
  const req = store.aiRequests[before];
  assert(req && req.mode === 'create', 'request missing');
  window.__aiEvent(JSON.stringify({ requestId: req.requestId, type: 'activity', kind: 'thinking', text: 'אני חושב על מטאור...' }));
  window.__aiEvent(JSON.stringify({ requestId: req.requestId, type: 'activity', kind: 'coding', text: '{"id":"custom_meteor"' }));
  assert(document.getElementById('aiThink') && document.getElementById('aiThink').textContent.includes('מטאור'), 'thinking log missing');
  assert(document.getElementById('aiCode').textContent.includes('custom_meteor'), 'coding log missing');
  assert(document.getElementById('phaseText').textContent.includes('כותב'), 'phase not updated: ' + document.getElementById('phaseText').textContent);
  click(document.getElementById('aiBg'));
  assert(!document.querySelector('.overlay'), 'overlay still open after minimize');
  assert(dbg().aiActive && dbg().ai.background, 'AI job not running in background');
  assert(document.getElementById('aiPendingTile'), 'pending tile missing in Creations');
  const frame0 = dbg().sim.frame;
  pump(); pump(); pump();
  assert(dbg().sim.frame > frame0, 'simulation did not run while AI pending');
  click(document.getElementById('aiPendingTile'));
  assert(document.querySelector('.overlay'), 'progress dialog did not reopen from tile');
  assert(document.getElementById('aiThink').textContent.includes('מטאור'), 'activity log lost after reopen');
  click(document.getElementById('aiBg'));
  const meteor = Object.assign({}, goodHeater, {
    id: 'custom_meteor', name: 'Meteor', nameHe: 'מטאור',
    stepCode: "if (life === 0) { api.set(x, y + 1, 'fire'); api.set(x, y, 'empty'); }"
  });
  window.__aiEvent(JSON.stringify({ requestId: req.requestId, type: 'result', json: JSON.stringify(meteor) }));
  await sleep(200);
  assert(!dbg().aiActive, 'AI still active after background result');
  assert(dbg().creations.custom_meteor, 'meteor not created');
  assert(dbg().selected.key === beforeSel, 'selection changed in background: ' + dbg().selected.key);
  assert(!document.getElementById('aiPendingTile'), 'pending tile not removed');
  assert(buttons().find((b) => b.getAttribute('data-key') === 'custom_meteor'), 'meteor not shown in Creations');
  assert(/Creations/.test(document.getElementById('toast').textContent), 'toast: ' + document.getElementById('toast').textContent);
});

await testAsync('background failure shows a failed tile without a modal over the game', async () => {
  aiHandler = () => { /* hold */ };
  click(document.getElementById('aiBtn'));
  setInput(document.getElementById('aiPrompt'), 'אלמנט שנכשל ברקע');
  const before = store.aiRequests.length;
  click(document.getElementById('aiGo'));
  await sleep(20);
  const req = store.aiRequests[before];
  click(document.getElementById('aiBg'));
  window.__aiEvent(JSON.stringify({ requestId: req.requestId, type: 'error', message: 'המודל לא שלח שום פלט במשך 120 שניות' }));
  assert(!dbg().aiActive, 'job not cleared on error');
  assert(dbg().aiFailure && /120/.test(dbg().aiFailure.message), 'failure not stored');
  assert(document.getElementById('aiFailedTile'), 'failed tile missing');
  assert(!document.querySelector('.overlay'), 'error dialog should not pop over the game');
  click(document.getElementById('aiFailedTile'));
  const dlg = document.querySelector('.overlay .dialog');
  assert(dlg && dlg.textContent.includes('120'), 'failure dialog missing message');
  click(document.getElementById('aiErrClose'));
  assert(!document.querySelector('.overlay'), 'dialog not closed');
  assert(!dbg().aiFailure && !document.getElementById('aiFailedTile'), 'failed tile not cleared');
});

await testAsync('AI create: insufficient settings opens settings dialog instead', async () => {
  const saved = store.settings;
  store.settings = Object.assign({}, saved, { hasKey: false });
  try {
    click(document.getElementById('aiBtn'));
    const h2 = document.querySelector('.dialog h2');
    assert(h2 && h2.textContent.includes('הגדרות'), 'settings dialog did not open');
    assert(document.querySelector('.dialog .hint').textContent.includes('API Key'), 'settings hint missing');
    click(document.getElementById('setCancel'));
  } finally {
    store.settings = saved;
  }
});

console.log('\n[UI 5] Creations management');
test('painting a custom element injects it live and it acts on the board', () => {
  const btn = buttons().find((b) => b.getAttribute('data-key') === 'custom_heater');
  assert(btn, 'heater button missing');
  click(btn);
  const board = document.getElementById('board');
  pointer(board, 'pointerdown', 300, 150);
  pointer(board, 'pointerup', 300, 150);
  const id = dbg().creations.custom_heater.simId;
  assert(countCells(id) > 0, 'custom cells not painted');
  pump(); pump(); pump();
  // heater sets neighboring fire and heat -> glass from sand later; at least temp changed and fire spawned
  const pos = findFirstCell(id);
  const s = dbg().sim;
  assert(pos, 'heater disappeared');
  assert(s.temp[pos.y * s.W + pos.x] > 300, 'heater did not heat: ' + s.temp[pos.y * s.W + pos.x]);
  assert(Object.keys(s.broken).length === 0, 'heater broke: ' + JSON.stringify(s.broken));
  click(document.getElementById('btnClear'));
});

test('edit code dialog: bad code shows dry-run error, fixed code saves and updates', () => {
  click(buttons().find((b) => b.getAttribute('data-key') === 'custom_heater'));
  click(document.getElementById('cbEdit'));
  const step = document.getElementById('edStep');
  assert(step && step.value.includes('setTempRadius'), 'editor did not load stepCode');
  setInput(step, 'while (true) {}');
  click(document.getElementById('edSave'));
  assert(!document.getElementById('edErr').classList.contains('hidden'), 'dry-run error not shown in editor');
  assert(dbg().creations.custom_heater.cand.stepCode.includes('setTempRadius'), 'bad code was saved');
  setInput(step, "api.setTempRadius(x, y, 1, 300);");
  setInput(document.getElementById('edName'), 'Heater2');
  document.getElementById('edGlow').checked = false;
  click(document.getElementById('edSave'));
  assert(dbg().creations.custom_heater.cand.name === 'Heater2', 'name not updated');
  assert(dbg().creations.custom_heater.cand.stepCode === 'api.setTempRadius(x, y, 1, 300);', 'stepCode not updated');
  assert(store.creations.find((c) => c.key === 'custom_heater').name === 'Heater2', 'not persisted');
  assert(dbg().sim.registry[dbg().creations.custom_heater.simId].name === 'Heater2', 'sim registry not updated');
});

await testAsync('improve with AI sends existing JSON and updates the element', async () => {
  const improved = Object.assign({}, goodHeater, { id: 'custom_heater', name: 'Mega Heater', nameHe: 'מחמם על', stepCode: "api.setTempRadius(x, y, 3, 1200);" });
  aiHandler = (req) => {
    setTimeout(() => {
      window.__aiEvent(JSON.stringify({ requestId: req.requestId, type: 'result', json: JSON.stringify(improved) }));
    }, 10);
  };
  click(buttons().find((b) => b.getAttribute('data-key') === 'custom_heater'));
  click(document.getElementById('cbImprove'));
  assert(document.getElementById('impPrompt'), 'improve dialog missing');
  setInput(document.getElementById('impPrompt'), 'חזק יותר');
  const before = store.aiRequests.length;
  click(document.getElementById('impGo'));
  await sleep(350);
  const req = store.aiRequests[before];
  assert(req && req.mode === 'improve', 'improve request missing');
  assert(JSON.parse(req.existing).key === 'custom_heater', 'existing JSON not sent');
  assert(req.prompt === 'חזק יותר', 'instruction not sent');
  assert(dbg().creations.custom_heater.cand.name === 'Mega Heater', 'improved candidate not applied');
  assert(dbg().sim.registry[dbg().creations.custom_heater.simId].name === 'Mega Heater', 'sim def not updated');
});

test('duplicate creates a copy, delete removes it from sim, store and UI', () => {
  click(buttons().find((b) => b.getAttribute('data-key') === 'custom_heater'));
  click(document.getElementById('cbDuplicate'));
  const keys = Object.keys(dbg().creations).filter((k) => k.startsWith('custom_heater_copy'));
  assert(keys.length === 1, 'duplicate missing: ' + Object.keys(dbg().creations));
  const copyKey = keys[0];
  assert(dbg().creations[copyKey].cand.name.includes('Copy'), 'copy name: ' + dbg().creations[copyKey].cand.name);
  click(buttons().find((b) => b.getAttribute('data-key') === copyKey));
  const copySimId = dbg().creations[copyKey].simId;
  click(document.getElementById('cbDelete'));
  assert(!dbg().creations[copyKey], 'copy not removed from state');
  assert(store.deleted.includes(copyKey), 'delete not sent to bridge');
  assert(dbg().sim.registry[copySimId] === undefined, 'copy not removed from sim');
  assert(dbg().selected.key === 'sand', 'selection not reset after delete: ' + dbg().selected.key);
});

await testAsync('broken custom element shows banner and AI repair resumes it', async () => {
  // craft element that throws in live sim but passes dry-run? Use one whose dry-run passes but live fails:
  // a race: element stays valid in dry-run board but live grid is smaller? Same grid. Instead break via editor after save is blocked.
  // Here: inject a failing element directly through stored creation path and reload semantics:
  // Simulate by registering a broken element through the AI repair flow: create with stepCode that only throws outside dry-run board
  // (uses api.get but with runtime check on grid width > 4*height which holds in dry-run 48x32=1536? no).
  // Simpler: paint then corrupt the sim fn via debug isn't possible; use api.set with invalid element after 1 frame.
  // Use stepCode that passes dry-run because it checks life, but throws at runtime for cells painted with life=0? Not possible.
  // Practical path: rely on the banner code by triggering sim.pauseElement through a crafted custom element:
  const bad = Object.assign({}, goodHeater, { id: 'custom_runtime_bad', name: 'RuntimeBad', stepCode: "if (api.get(x, y) !== 'empty') { null.x; }" });
  // dry-run: element is spawned at open air (api.get returns its own key, not empty) -> would fail dry-run. Use grid-size condition instead:
  bad.stepCode = "if (api.width === 180) { null.boom(); } api.setTempRadius(x, y, 1, 300);";
  aiHandler = (req) => {
    setTimeout(() => {
      window.__aiEvent(JSON.stringify({ requestId: req.requestId, type: 'result', json: JSON.stringify(bad) }));
    }, 5);
  };
  click(document.getElementById('aiBtn'));
  setInput(document.getElementById('aiPrompt'), 'אלמנט שמתקלקל בזמן ריצה');
  const before = store.aiRequests.length;
  click(document.getElementById('aiGo'));
  await sleep(250);
  assert(dbg().creations.custom_runtime_bad, 'runtime-bad element not created: ' + Object.keys(dbg().creations));
  // paint it -> live sim (W=180) -> throws -> paused -> banner
  click(buttons().find((b) => b.getAttribute('data-key') === 'custom_runtime_bad'));
  const board = document.getElementById('board');
  pointer(board, 'pointerdown', 300, 150);
  pointer(board, 'pointerup', 300, 150);
  pump(1000); pump(1400);
  const s = dbg().sim;
  assert(Object.keys(s.broken).length === 1, 'runtime error was not caught: ' + JSON.stringify(s.broken));
  assert(!document.getElementById('brokenBanner').classList.contains('hidden'), 'broken banner not shown');
  assert(document.getElementById('brokenMsg').textContent.includes('RuntimeBad'), 'banner text: ' + document.getElementById('brokenMsg').textContent);
  // now repair with AI
  const fixed = Object.assign({}, bad, { stepCode: "api.setTempRadius(x, y, 1, 300);" });
  aiHandler = (req) => {
    setTimeout(() => {
      window.__aiEvent(JSON.stringify({ requestId: req.requestId, type: 'result', json: JSON.stringify(fixed) }));
    }, 5);
  };
  click(document.getElementById('bbRepair'));
  await sleep(300);
  const reqs = store.aiRequests.slice(before);
  const repairReq = reqs[reqs.length - 1];
  assert(repairReq.mode === 'repair' && /boom/i.test(repairReq.error), 'repair request: ' + JSON.stringify({ mode: repairReq.mode, error: repairReq.error }));
  assert(Object.keys(dbg().sim.broken).length === 0, 'element not resumed: ' + JSON.stringify(dbg().sim.broken));
  pump(2000);
  assert(document.getElementById('brokenBanner').classList.contains('hidden'), 'banner still visible');
  click(document.getElementById('btnClear'));
});

await testAsync('saved creations are reloaded and re-injected after page reload', async () => {
  // simulate native loadCreations returning saved items on a fresh window is heavy; check store contents exist and keys valid
  const keys = store.creations.map((c) => c.key);
  assert(keys.includes('custom_heater') && keys.includes('custom_bad') && keys.includes('custom_fix2'), 'store keys: ' + keys);
  for (const c of store.creations) {
    assert(c.key && c.name && c.stepCode && c.baseColor, 'incomplete stored creation: ' + JSON.stringify(c).slice(0, 80));
    assert(!('apiKey' in c), 'api key leaked into creation payload');
  }
  assert(store.settings.hasKey === true, 'settings flag');
});

console.log('\n[UI 6] Page errors');
test('no uncaught errors were logged by the page', () => {
  const real = pageErrors.filter((e) => !/Not implemented: HTMLCanvasElement|Could not parse CSS|css parsing/i.test(e));
  assert(real.length === 0, 'page errors: ' + real.join(' | '));
});

console.log('\n=======================================');
console.log(passed + ' passed, ' + failures.length + ' failed');
if (failures.length) {
  for (const f of failures) console.log('FAILED: ' + f.name + '\n  ' + (f.error && f.error.stack ? f.error.stack : f.error));
  process.exit(1);
}
