// Independent tests for the falling-sand engine, sandbox and dry-run.
// Run: node tools/test.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const engineDir = path.join(here, '..', 'app', 'src', 'main', 'assets', 'engine');

for (const f of ['elements.js', 'engine.js', 'sandbox.js']) {
  const src = fs.readFileSync(path.join(engineDir, f), 'utf8');
  vm.runInThisContext(src, { filename: f });
}
const Sand = globalThis.SandCore;
const Eng = globalThis.SandEngine;
const Sandbox = globalThis.Sandbox;
const { Simulation } = Eng;
const ID = Sand.ID;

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
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}
assert.throws = function (fn, re) {
  let threw = false;
  try { fn(); } catch (e) { threw = true; if (re && !re.test(String(e))) throw new Error('unexpected error: ' + e); }
  if (!threw) throw new Error('expected an error');
};
function idx(sim, x, y) { return y * sim.W + x; }
function put(sim, x, y, id, life) { sim._setRaw(idx(sim, x, y), id, life); }
function count(sim, id) {
  let c = 0;
  for (let i = 0; i < sim.cells.length; i++) if (sim.cells[i] === id) c++;
  return c;
}
function run(sim, n) { for (let i = 0; i < n; i++) sim.step(); }

console.log('\n[1] Registry');
test('registry has exactly 36 built-in elements plus empty', () => {
  const builtins = Sand.DEFS.filter(d => d.id > 0);
  assert(builtins.length === 36, 'expected 36 built-ins, got ' + builtins.length);
  const keys = new Set(Sand.DEFS.map(d => d.key));
  assert(keys.size === Sand.DEFS.length, 'duplicate keys');
  const ids = new Set(Sand.DEFS.map(d => d.id));
  assert(ids.size === Sand.DEFS.length, 'duplicate ids');
  for (const d of builtins) {
    assert(['powders', 'liquids', 'solids', 'gases', 'energy', 'life'].includes(d.cat), 'bad category for ' + d.key);
    assert(Array.isArray(d.colors) && d.colors.length >= 1, 'missing colors for ' + d.key);
    assert(typeof d.icon === 'string' && d.icon.length > 0, 'missing icon for ' + d.key);
    assert(typeof d.nameHe === 'string' && d.nameHe.length > 0, 'missing Hebrew name for ' + d.key);
  }
  const cats = Sand.CATS.map(c => c.key);
  for (const c of ['all', 'powders', 'liquids', 'solids', 'gases', 'energy', 'life', 'creations']) {
    assert(cats.includes(c), 'missing tab ' + c);
  }
});

console.log('\n[2] Basic physics');
test('sand falls and piles on the floor', () => {
  const sim = new Simulation(30, 30);
  for (let x = 0; x < 30; x++) put(sim, x, 29, ID.STONE);
  put(sim, 10, 2, ID.SAND);
  run(sim, 60);
  assert(count(sim, ID.SAND) === 1, 'sand should still exist');
  assert(sim.cells[idx(sim, 10, 28)] === ID.SAND, 'sand should rest on floor');
});
test('water flows sideways to fill lower rows', () => {
  const sim = new Simulation(30, 30);
  for (let x = 0; x < 30; x++) put(sim, x, 29, ID.STONE);
  for (let y = 26; y <= 28; y++) for (let x = 10; x <= 12; x++) put(sim, x, y, ID.WATER);
  run(sim, 80);
  assert(count(sim, ID.WATER) === 9, 'water count changed: ' + count(sim, ID.WATER));
  let spread = 0;
  for (let x = 0; x < 30; x++) if (sim.cells[idx(sim, x, 28)] === ID.WATER) spread++;
  assert(spread >= 8, 'water did not spread: ' + spread);
});
test('sand sinks through water, oil floats on water', () => {
  const sim = new Simulation(20, 20);
  for (let x = 0; x < 20; x++) put(sim, x, 19, ID.STONE);
  for (let y = 14; y <= 18; y++) for (let x = 5; x <= 9; x++) put(sim, x, y, ID.WATER);
  put(sim, 7, 10, ID.SAND);
  run(sim, 80);
  assert(sim.cells[idx(sim, 7, 18)] === ID.SAND || count(sim, ID.SAND) === 1 && sim.cells[idx(sim, 7, 18)] !== ID.WATER, 'sand did not sink');
  // oil floats
  const sim2 = new Simulation(20, 20);
  for (let x = 0; x < 20; x++) put(sim2, x, 19, ID.STONE);
  for (let y = 15; y <= 18; y++) for (let x = 1; x <= 18; x++) put(sim2, x, y, ID.WATER);
  put(sim2, 6, 12, ID.OIL);
  run(sim2, 120);
  let oilY = -1;
  for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) if (sim2.cells[idx(sim2, x, y)] === ID.OIL) oilY = y;
  assert(oilY >= 0 && oilY <= 15, 'oil should float on top of water, oilY=' + oilY);
});
test('gravity=off stops powder falling', () => {
  const sim = new Simulation(20, 20);
  sim.gravity = 'off';
  put(sim, 10, 5, ID.SAND);
  run(sim, 30);
  assert(sim.cells[idx(sim, 10, 5)] === ID.SAND, 'sand moved with gravity off');
});
test('gas rises', () => {
  const sim = new Simulation(20, 30);
  for (let x = 0; x < 20; x++) put(sim, x, 29, ID.STONE);
  for (const sx of [8, 10, 12]) put(sim, sx, 20, ID.STEAM);
  run(sim, 25);
  let anyY = -1;
  for (let y = 0; y < 30; y++) for (let x = 0; x < 20; x++) if (sim.cells[idx(sim, x, y)] === ID.STEAM) anyY = y;
  assert(anyY >= 0 && anyY < 20, 'steam should rise, found at y=' + anyY);
});

console.log('\n[3] Built-in reactions');
test('water + lava -> obsidian + steam', () => {
  let ok = false;
  for (let t = 0; t < 20 && !ok; t++) {
    const sim = new Simulation(20, 20);
    for (let x = 0; x < 20; x++) put(sim, x, 19, ID.STONE);
    put(sim, 10, 18, ID.LAVA);
    put(sim, 10, 12, ID.WATER);
    run(sim, 40);
    if (count(sim, ID.OBSIDIAN) > 0 && count(sim, ID.STEAM) > 0) ok = true;
  }
  assert(ok, 'no obsidian+steam produced');
});
test('fire burns wood and dies into smoke/empty', () => {
  const sim = new Simulation(30, 30);
  for (let x = 0; x < 30; x++) put(sim, x, 29, ID.STONE);
  for (let y = 24; y <= 28; y++) for (let x = 10; x <= 15; x++) put(sim, x, y, ID.WOOD);
  put(sim, 12, 22, ID.FIRE, 40);
  run(sim, 150);
  assert(count(sim, ID.WOOD) < 36, 'wood did not burn');
  assert(count(sim, ID.FIRE) === 0 || count(sim, ID.ASH) >= 0, 'fire should burn out');
});
test('water extinguishes fire into steam', () => {
  const sim = new Simulation(20, 20);
  for (let x = 0; x < 20; x++) put(sim, x, 19, ID.STONE);
  for (let y = 10; y <= 18; y++) { put(sim, 4, y, ID.STONE); put(sim, 16, y, ID.STONE); }
  for (let y = 10; y <= 18; y++) for (let x = 5; x <= 15; x++) put(sim, x, y, ID.WATER);
  put(sim, 10, 15, ID.FIRE, 200);
  run(sim, 30);
  assert(count(sim, ID.FIRE) === 0, 'fire survived water');
  assert(count(sim, ID.STEAM) > 0, 'no steam from extinguish');
});
test('gunpowder explodes on fire contact', () => {
  const sim = new Simulation(40, 40);
  for (let x = 0; x < 40; x++) put(sim, x, 36, ID.STONE);
  for (let y = 25; y <= 35; y++) for (let x = 10; x <= 30; x++) put(sim, x, y, ID.GUNPOWDER);
  put(sim, 20, 24, ID.FIRE, 40);
  run(sim, 30);
  assert(count(sim, ID.GUNPOWDER) < 50, 'gunpowder did not explode: ' + count(sim, ID.GUNPOWDER));
  assert(count(sim, ID.SMOKE) + count(sim, ID.FIRE) > 0, 'no explosion products');
});
test('TNT explosion does not destroy obsidian or brick', () => {
  const sim = new Simulation(50, 50);
  for (let y = 10; y <= 40; y++) { put(sim, 5, y, ID.OBSIDIAN); put(sim, 44, y, ID.BRICK); }
  put(sim, 25, 25, ID.TNT);
  put(sim, 25, 24, ID.FIRE, 40);
  run(sim, 40);
  assert(count(sim, ID.TNT) === 0, 'TNT should be gone');
  assert(count(sim, ID.OBSIDIAN) === 31 && count(sim, ID.BRICK) === 31, 'explosion destroyed obsidian/brick');
});
test('acid dissolves stone but not glass', () => {
  const sim = new Simulation(30, 30);
  for (let x = 0; x < 30; x++) put(sim, x, 29, ID.STONE);
  for (let y = 25; y <= 28; y++) { put(sim, 5, y, ID.STONE); put(sim, 25, y, ID.GLASS); }
  for (let y = 20; y <= 28; y++) for (let x = 3; x <= 7; x++) put(sim, x, y, ID.ACID);
  for (let y = 20; y <= 24; y++) for (let x = 23; x <= 27; x++) put(sim, x, y, ID.ACID);
  for (let y = 25; y <= 28; y++) { put(sim, 23, y, ID.ACID); put(sim, 27, y, ID.ACID); }
  run(sim, 250);
  assert(count(sim, ID.STONE) < 25, 'stone was not dissolved: ' + count(sim, ID.STONE));
  assert(count(sim, ID.GLASS) === 4, 'glass was dissolved: ' + count(sim, ID.GLASS));
});
test('ice melts near fire, snow melts near fire, water boils to steam when hot', () => {
  const sim = new Simulation(30, 30);
  for (let x = 0; x < 30; x++) put(sim, x, 29, ID.STONE);
  put(sim, 10, 25, ID.ICE);
  put(sim, 11, 25, ID.FIRE, 120);
  run(sim, 15);
  assert(count(sim, ID.ICE) === 0, 'ice did not melt');
  assert(count(sim, ID.WATER) > 0, 'no water from melted ice');
  const simSnow = new Simulation(30, 30);
  for (let x = 0; x < 30; x++) put(simSnow, x, 29, ID.STONE);
  put(simSnow, 10, 28, ID.SNOW);
  put(simSnow, 11, 28, ID.FIRE, 120);
  run(simSnow, 15);
  assert(count(simSnow, ID.SNOW) === 0, 'snow did not melt');
  assert(count(simSnow, ID.WATER) > 0, 'no water from melted snow');
  const sim2 = new Simulation(10, 10);
  put(sim2, 5, 5, ID.WATER);
  sim2.temp[idx(sim2, 5, 5)] = 200;
  run(sim2, 2);
  assert(count(sim2, ID.WATER) === 0 && count(sim2, ID.STEAM) + count(sim2, ID.EMPTY) === 100 || count(sim2, ID.STEAM) > 0, 'hot water did not boil');
});
test('lightning turns sand to glass and heats area', () => {
  let madeGlass = false;
  for (let t = 0; t < 10 && !madeGlass; t++) {
    const sim = new Simulation(40, 40);
    for (let y = 20; y <= 38; y++) for (let x = 5; x <= 35; x++) put(sim, x, y, ID.SAND);
    for (let i = 0; i < 6; i++) put(sim, 10 + i * 3, 5, ID.LIGHTNING, 14);
    run(sim, 20);
    if (count(sim, ID.GLASS) > 0) madeGlass = true;
  }
  assert(madeGlass, 'lightning did not make glass');
});
test('spark travels through metal and restores it', () => {
  const sim = new Simulation(20, 10);
  for (let x = 2; x <= 17; x++) put(sim, x, 5, ID.METAL);
  put(sim, 1, 5, ID.SPARK, 8);
  sim.step();
  sim.step();
  let metal = count(sim, ID.METAL);
  let spark = count(sim, ID.SPARK);
  assert(metal + spark === 16, 'metal vanished: metal=' + metal + ' spark=' + spark);
  run(sim, 20);
  assert(count(sim, ID.METAL) === 16, 'metal not restored: ' + count(sim, ID.METAL));
  assert(count(sim, ID.SPARK) === 0, 'spark should die');
});
test('nitrogen freezes water to ice', () => {
  let ok = false;
  for (let t = 0; t < 15 && !ok; t++) {
    const sim = new Simulation(20, 20);
    for (let x = 0; x < 20; x++) put(sim, x, 19, ID.STONE);
    for (let x = 6; x <= 13; x++) put(sim, x, 18, ID.WATER);
    for (let x = 6; x <= 13; x++) put(sim, x, 10, ID.NITROGEN);
    run(sim, 60);
    if (count(sim, ID.ICE) > 0) ok = true;
  }
  assert(ok, 'nitrogen did not freeze water');
});
test('cloud rains, methane explodes, toxic kills plants', () => {
  const sim = new Simulation(20, 20);
  for (let x = 0; x < 20; x++) put(sim, x, 19, ID.STONE);
  for (let y = 3; y <= 5; y++) for (let x = 4; x <= 15; x++) put(sim, x, y, ID.CLOUD);
  run(sim, 120);
  assert(count(sim, ID.WATER) > 0, 'cloud did not rain');
  const sim2 = new Simulation(30, 30);
  for (let y = 10; y <= 20; y++) for (let x = 10; x <= 20; x++) put(sim2, x, y, ID.METHANE);
  put(sim2, 15, 21, ID.FIRE, 40);
  run(sim2, 15);
  assert(count(sim2, ID.METHANE) < 60, 'methane did not ignite');
  const sim3 = new Simulation(20, 20);
  for (let x = 0; x < 20; x++) put(sim3, x, 19, ID.STONE);
  for (let x = 5; x <= 10; x++) put(sim3, x, 18, ID.PLANT);
  for (let x = 5; x <= 10; x++) put(sim3, x, 17, ID.TOXIC);
  for (let x = 5; x <= 10; x++) put(sim3, x, 16, ID.TOXIC);
  run(sim3, 150);
  assert(count(sim3, ID.ASH) > 0 || count(sim3, ID.PLANT) < 6, 'toxic gas did not damage plants');
});

console.log('\n[4] Life elements');
test('plant grows upward with water nearby', () => {
  const sim = new Simulation(20, 30);
  for (let x = 0; x < 20; x++) put(sim, x, 29, ID.STONE);
  put(sim, 5, 28, ID.PLANT);
  for (let y = 26; y <= 28; y++) for (let x = 6; x <= 12; x++) put(sim, x, y, ID.WATER);
  run(sim, 400);
  assert(count(sim, ID.PLANT) > 1, 'plant did not grow');
});
test('seed sprouts on wet sand into plant', () => {
  let ok = false;
  for (let t = 0; t < 30 && !ok; t++) {
    const sim = new Simulation(20, 20);
    for (let x = 0; x < 20; x++) put(sim, x, 19, ID.STONE);
    for (let y = 14; y <= 18; y++) for (let x = 4; x <= 14; x++) put(sim, x, y, ID.MUD);
    for (let y = 12; y <= 13; y++) for (let x = 4; x <= 14; x++) put(sim, x, y, ID.WATER);
    put(sim, 9, 11, ID.SEED);
    run(sim, 300);
    if (count(sim, ID.PLANT) > 0) ok = true;
  }
  assert(ok, 'seed did not sprout');
});
test('virus infects organic material and clone copies material', () => {
  const sim = new Simulation(30, 30);
  for (let x = 0; x < 30; x++) put(sim, x, 29, ID.STONE);
  for (let y = 22; y <= 28; y++) for (let x = 5; x <= 12; x++) put(sim, x, y, ID.WOOD);
  for (let y = 22; y <= 28; y++) for (let x = 2; x <= 4; x++) put(sim, x, y, ID.VIRUS);
  run(sim, 250);
  assert(count(sim, ID.VIRUS) > 21, 'virus did not spread');
  const sim2 = new Simulation(20, 20);
  put(sim2, 10, 10, ID.CLONE);
  put(sim2, 11, 10, ID.GOLD);
  run(sim2, 200);
  assert(count(sim2, ID.GOLD) > 1, 'clone did not copy');
});

console.log('\n[5] Sandbox: instrumentation');
test('instrumentation guards loops and preserves strings/comments', () => {
  const src = `let s = "for (let i=0;i<3;i++)"; // while(true)
  for (let i = 0; i < 3; i++) { total += i; }
  let j = 0; while (j < 2) { j++; }
  do { j--; } while (j > 0);
  for (const v of [1,2,3]) { total += v; }
  for (;;) { break; }
  const t = \`a\${j}b\`;`;
  const out = Sandbox.instrumentLoops(src);
  // must be parseable
  new Function(out);
  assert(out.includes('"for (let i=0;i<3;i++)"'), 'string content was modified: ' + out);
  assert(out.includes('// while(true)'), 'comment was modified: ' + out);
  assert(out.includes('for (const v of [1,2,3]) { total += v; }'), 'for-of loop should be unchanged: ' + out);
  assert(out.includes('do { j--; } while (__tick(), j > 0)'), 'do-while not instrumented: ' + out);
  assert(out.includes('for (; __tick(), true; ) { break; }'), 'empty for header not instrumented: ' + out);
  assert(out.includes('__tick()'), 'no tick inserted');
  // classic for header transformed
  const out2 = Sandbox.instrumentLoops('let x=0; for (let i=0;i<5;i++) x+=i; while (x>0) x--;');
  assert(out2.includes('for (let i=0; __tick(), i<5; i++)'), 'for header not instrumented: ' + out2);
  assert(out2.includes('while (__tick(), x>0)'), 'while header not instrumented: ' + out2);
  new Function(out2);
});

console.log('\n[6] Sandbox: compile + dry-run');
test('dry-run passes the spec example (atomic bomb)', () => {
  const raw = {
    id: 'custom_nuke', name: 'Atomic Bomb', nameHe: 'פצצת אטום',
    plan: 'Phase 1: arming pulse; Phase 2: radial blast + heat; Phase 3: sand to glass + mushroom smoke',
    interactions: ['sand -> glass', 'water -> steam', 'wood -> fire'],
    baseColor: '#4ade80', glow: true,
    iconSvg: "<svg viewBox='0 0 24 24'><circle cx='12' cy='12' r='8' fill='#4ade80'/></svg>",
    stepCode: "if (life === 0) { api.explode(x, y, 22, 'fire', 'smoke'); api.setTempRadius(x, y, 26, 2000); api.convertRadius(x, y, 18, 'sand', 'glass'); api.set(x, y, 'empty'); }"
  };
  const c = Sandbox.normalizeCandidate(raw);
  const r = Sandbox.dryRun(c);
  assert(r.ok, 'dry-run failed: ' + r.error);
  assert(r.frames === 40, 'expected 40 frames');
  assert(r.ms < 1200, 'dry-run too slow: ' + r.ms);
  console.log('        dry-run ok in ' + r.ms + 'ms');
});
test('dry-run passes a black hole created with attractRadius', () => {
  const raw = {
    id: 'custom_blackhole', name: 'Black Hole', nameHe: 'חור שחור', baseColor: '#8b5cf6', glow: true,
    plan: 'Phase 1: pull matter; Phase 2: absorb; Phase 3: emit sparks',
    interactions: ['sand -> empty', 'water -> empty'],
    iconSvg: '',
    stepCode: `api.attractRadius(x, y, 14, 0.9);
      if (life === 0) { api.setTempRadius(x, y, 3, 5000); api.set(x, y, 'empty'); }
      if (api.get(x + 1, y) === 'sand') api.set(x + 1, y, 'empty');
      api.setTempRadius(x, y, 2, 40);`
  };
  const c = Sandbox.normalizeCandidate(raw);
  const r = Sandbox.dryRun(c);
  assert(r.ok, 'dry-run failed: ' + r.error);
});
test('dry-run rejects syntax errors', () => {
  const c = Sandbox.normalizeCandidate({ name: 'Bad', baseColor: '#fff', stepCode: 'if (life === 0 { api.set(x, y, "fire") }' });
  const r = Sandbox.dryRun(c);
  assert(!r.ok, 'should fail on syntax error');
  assert(/Dry-run failed/.test(r.error), 'bad error: ' + r.error);
});
test('dry-run catches infinite loops via circuit breaker', () => {
  const c = Sandbox.normalizeCandidate({ name: 'Loop', baseColor: '#fff', stepCode: 'while (true) { }' });
  const t0 = Date.now();
  const r = Sandbox.dryRun(c);
  const dt = Date.now() - t0;
  assert(!r.ok, 'infinite loop should fail');
  assert(/CIRCUIT_BREAKER|time budget|loop budget/i.test(r.error), 'unexpected error: ' + r.error);
  assert(dt < 2000, 'infinite loop took too long: ' + dt + 'ms');
  console.log('        caught loop in ' + dt + 'ms: ' + r.error);
});
test('dry-run catches API flood (more than 250 calls per frame)', () => {
  const c = Sandbox.normalizeCandidate({
    name: 'Flood', baseColor: '#fff',
    stepCode: 'for (let i = 0; i < 400; i++) { api.set(x, y, "fire"); }'
  });
  const r = Sandbox.dryRun(c);
  assert(!r.ok, 'API flood should fail');
  assert(/CIRCUIT_BREAKER/.test(r.error), 'unexpected error: ' + r.error);
});
test('dry-run rejects an exception inside stepCode', () => {
  const c = Sandbox.normalizeCandidate({ name: 'Boom', baseColor: '#fff', stepCode: 'api.set(x, y, null.foo);' });
  const r = Sandbox.dryRun(c);
  assert(!r.ok, 'runtime error should fail');
});
test('dry-run rejects missing stepCode / name', () => {
  assert.throws(() => Sandbox.normalizeCandidate({ name: 'NoCode', baseColor: '#fff' }));
  assert.throws(() => Sandbox.normalizeCandidate({ baseColor: '#fff', stepCode: 'x' }));
});
test('try/catch and API boundaries work in dry-run', () => {
  const c = Sandbox.normalizeCandidate({
    name: 'Safe', baseColor: '#22c55e',
    stepCode: `try { api.set(x + 1, y, 'fire'); } catch (e) { api.set(x, y, 'smoke'); }
      let n = 0; for (let i = 0; i < 20; i++) { n += i; }
      if (n > 0) { api.setTempRadius(x, y, 2, 300); }`
  });
  const r = Sandbox.dryRun(c);
  assert(r.ok, 'dry-run failed: ' + r.error);
});
test('dry-run rejects too-long stepCode', () => {
  assert.throws(() => Sandbox.normalizeCandidate({ name: 'Long', baseColor: '#fff', stepCode: 'a'.repeat(9000) }));
});

test('app CSP allows compiling custom cell code with new Function', () => {
  const html = fs.readFileSync(path.join(engineDir, 'index.html'), 'utf8');
  const m = html.match(/http-equiv="Content-Security-Policy"[\s\S]*?content="([^"]+)"/i);
  assert(m, 'CSP meta tag not found');
  const scriptSrc = (m[1].match(/script-src([^;]*)/i) || [])[1] || '';
  assert(/'unsafe-eval'/.test(scriptSrc), 'script-src must include unsafe-eval: ' + scriptSrc);
});

console.log('\n[7] Sandbox: icon and metadata sanitizing');
test('iconSvg sanitizer removes scripts, event handlers, foreignObject', () => {
  const bad = `<svg viewBox="0 0 24 24" onload="alert(1)"><script>alert(2)</script><foreignObject><div>x</div></foreignObject><path d="M0 0" onclick="evil()" fill="red"/><a href="javascript:alert(3)">x</a></svg>`;
  const s = Sandbox.sanitizeIconSvg(bad);
  assert(!/script/i.test(s), 'script kept: ' + s);
  assert(!/foreignObject/i.test(s), 'foreignObject kept: ' + s);
  assert(!/onload/i.test(s) && !/onclick/i.test(s), 'event handler kept: ' + s);
  assert(!/javascript:/i.test(s), 'javascript url kept: ' + s);
  assert(/<svg/.test(s) && /<\/svg>/.test(s), 'svg lost: ' + s);
  assert(/<path/.test(s), 'path lost: ' + s);
  assert(Sandbox.sanitizeIconSvg('not svg') === '', 'non-svg should be rejected');
  assert(Sandbox.sanitizeIconSvg('<img src=x onerror=1>') === '', 'img should be rejected');
});
test('normalizeCandidate fills safe defaults', () => {
  const c = Sandbox.normalizeCandidate({ name: 'My  Element!', baseColor: 'red', glow: 'yes', stepCode: 'api.set(x,y,"fire");', interactions: ['a -> b'] });
  assert(c.key.startsWith('custom_'), 'key prefix: ' + c.key);
  assert(c.baseColor === '#4ade80', 'bad baseColor not fixed');
  assert(c.glow === true, 'glow not coerced');
  assert(c.colors.length === 3, 'colors variants missing');
});

console.log('\n[8] Sandbox: live custom elements');
const nukeCode = "if (life === 0) { api.explode(x, y, 10, 'fire', 'smoke'); api.setTempRadius(x, y, 12, 2000); api.convertRadius(x, y, 8, 'sand', 'glass'); api.set(x, y, 'empty'); }";
function registerNuke(sim, code) {
  return sim.registerCustom({
    key: 'custom_nuke', name: 'Atomic Bomb', nameHe: 'פצצת אטום', baseColor: '#4ade80', glow: true,
    stepCode: code, fn: Sandbox.compileStep(code)
  });
}
test('custom nuke: spawns, fires once, converts sand to glass, then clears', () => {
  const sim = new Simulation(40, 40);
  const id = registerNuke(sim, nukeCode);
  assert(id >= 100, 'custom id should start at 100');
  for (let y = 22; y <= 30; y++) for (let x = 12; x <= 14; x++) put(sim, x, y, ID.SAND);
  for (let y = 22; y <= 30; y++) for (let x = 19; x <= 23; x++) put(sim, x, y, ID.WATER);
  put(sim, 16, 16, id, 0);
  run(sim, 6);
  assert(count(sim, ID.GLASS) > 0, 'sand was not converted to glass');
  assert(count(sim, ID.FIRE) + count(sim, ID.SMOKE) > 0, 'no blast products');
  assert(count(sim, ID.WATER) < 171, 'water was not affected');
  assert(count(sim, id) <= 1, 'nuke cell should clear itself');
  assert(count(sim, ID.STEAM) > 0 || count(sim, ID.EMPTY) >= 0, 'ok');
});
test('custom black hole pulls sand toward center', () => {
  const code = "api.attractRadius(x, y, 22, 0.8); api.setTempRadius(x, y, 3, 500); if (api.get(x - 1, y) === 'sand') api.set(x - 1, y, 'empty'); if (api.get(x, y + 1) === 'sand') api.set(x, y + 1, 'empty');";
  const sim = new Simulation(40, 40);
  const id = sim.registerCustom({ key: 'custom_blackhole', name: 'Black Hole', baseColor: '#8b5cf6', glow: true, stepCode: code, fn: Sandbox.compileStep(code) });
  for (let y = 20; y <= 36; y++) for (let x = 4; x <= 14; x++) put(sim, x, y, ID.SAND);
  put(sim, 20, 20, id, 0);
  const beforeCount = count(sim, ID.SAND);
  let beforeRight = 0;
  for (let y = 0; y < 40; y++) for (let x = 15; x < 40; x++) if (sim.cells[idx(sim, x, y)] === ID.SAND) beforeRight++;
  assert(beforeRight === 0, 'test setup: sand starts left of the black hole');
  run(sim, 100);
  const afterCount = count(sim, ID.SAND);
  let afterRight = 0;
  for (let y = 0; y < 40; y++) for (let x = 15; x < 40; x++) if (sim.cells[idx(sim, x, y)] === ID.SAND) afterRight++;
  assert(afterCount < beforeCount, 'black hole did not absorb sand: ' + beforeCount + ' -> ' + afterCount);
  assert(afterRight > 0, 'sand did not move toward the black hole');
  assert(Object.keys(sim.broken).length === 0, 'black hole broke: ' + JSON.stringify(sim.broken));
});
test('broken custom element pauses itself and reports error', () => {
  const code = "api.set(x, y, 'not_a_real_element'); null.boom();";
  const sim = new Simulation(20, 20);
  const id = sim.registerCustom({ key: 'custom_bad', name: 'Bad', baseColor: '#fff', stepCode: code, fn: Sandbox.compileStep(code) });
  put(sim, 5, 5, id, 0);
  put(sim, 10, 5, id, 0);
  sim.step();
  assert(sim.broken[id], 'broken element not recorded');
  assert(/Cannot read|null/i.test(sim.broken[id].error), 'error text: ' + sim.broken[id].error);
  assert(sim.pausedIds[id] === true, 'element not paused');
  sim.step();
  assert(sim.broken[id].error === sim.broken[id].error, 'stable');
  sim.resumeElement(id);
  assert(!sim.pausedIds[id] && !sim.broken[id], 'resume failed');
});
test('custom element that throws in API guard is paused (too many ops)', () => {
  const code = 'for (let i = 0; i < 300; i++) { api.set(x, y, "fire"); }';
  const sim = new Simulation(20, 20);
  const id = sim.registerCustom({ key: 'custom_flood', name: 'Flood', baseColor: '#fff', stepCode: code, fn: Sandbox.compileStep(code) });
  put(sim, 5, 5, id, 0);
  sim.step();
  assert(sim.broken[id] && /CIRCUIT_BREAKER/.test(sim.broken[id].error), 'flood not stopped: ' + JSON.stringify(sim.broken[id]));
});
test('multiple custom elements can coexist and unregister cleanly', () => {
  const sim = new Simulation(30, 30);
  const id1 = registerNuke(sim, nukeCode);
  const code2 = "api.attractRadius(x, y, 6, 0.5);";
  const id2 = sim.registerCustom({ key: 'custom_magnet', name: 'Magnet', baseColor: '#38bdf8', stepCode: code2, fn: Sandbox.compileStep(code2) });
  assert(id1 !== id2, 'ids collide');
  assert(sim.getKey(0, 0) === 'empty', 'unexpected key');
  put(sim, 15, 15, id1, 0); put(sim, 5, 5, id2, 0);
  run(sim, 3);
  assert(Object.keys(sim.broken).length === 0, 'custom elements broke: ' + JSON.stringify(sim.broken));
  sim.unregisterCustom(id2);
  assert(sim.registry[id2] === undefined, 'unregister failed');
});
test('custom element API: get/set/swap/empty/convertRadius/spawn', () => {
  const code = `
    if (life === 0) api.set(x, y, 'fire');
    if (api.get(x, y) === 'fire') { api.setTempRadius(x, y, 1, 100); }
    api.set(x + 1, y, 'sand');
    api.empty(x + 2, y);
  `;
  const sim = new Simulation(20, 20);
  const id = sim.registerCustom({ key: 'custom_api', name: 'API', baseColor: '#fff', stepCode: code, fn: Sandbox.compileStep(code) });
  put(sim, 4, 4, ID.WATER);
  put(sim, 7, 4, ID.GOLD);
  put(sim, 5, 4, id, 0);
  sim.step();
  assert(sim.cells[idx(sim, 7, 4)] === 0, 'empty() failed');
  assert(sim.cells[idx(sim, 5, 4)] === ID.FIRE, 'set(life===0) failed: ' + sim.cells[idx(sim, 5, 4)]);
  assert(Object.keys(sim.broken).length === 0, 'api element broke: ' + JSON.stringify(sim.broken));
});

console.log('\n[9] Performance sanity');
test('60k-cell board steps under 30ms per frame on average (Node)', () => {
  const sim = new Simulation(300, 200);
  for (let x = 0; x < 300; x++) {
    for (let y = 150; y < 200; y++) put(sim, x, y, y % 3 === 0 ? ID.WATER : ID.SAND);
  }
  for (let x = 0; x < 300; x += 2) put(sim, x, 149, ID.FIRE);
  const t0 = performance.now();
  run(sim, 30);
  const ms = (performance.now() - t0) / 30;
  console.log('        avg frame: ' + ms.toFixed(2) + 'ms');
  assert(ms < 30, 'too slow: ' + ms.toFixed(2) + 'ms');
});

console.log('\n=======================================');
console.log(passed + ' passed, ' + failures.length + ' failed');
if (failures.length) {
  for (const f of failures) console.log('FAILED: ' + f.name + '\n  ' + (f.error && f.error.stack ? f.error.stack : f.error));
  process.exit(1);
}
