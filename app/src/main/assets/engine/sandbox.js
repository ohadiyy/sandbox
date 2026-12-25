/* AI Falling Sand — sandboxed JS runtime: compile, instrument, dry-run, sanitize. */
(function (root) {
  'use strict';

  var Sand = root.SandCore;
  var Eng = root.SandEngine;
  var ID = Sand.ID;

  var DRY_FRAMES = 40;
  var DRY_FRAME_BUDGET_MS = 25;
  var DRY_TOTAL_BUDGET_MS = 1200;

  /* ---------- loop instrumentation ----------
   * Inserts __tick() into loop conditions:
   *   while (cond)      -> while (__tick(), cond)
   *   do {..} while (c) -> do {..} while (__tick(), c)
   *   for (a; b; c)     -> for (a; __tick(), b; c)
   *   for (;;)          -> for (; __tick(), true; )
   * Skips strings, comments and for-of / for-in loops.
   */
  function instrumentLoops(code) {
    var out = '';
    var i = 0;
    var n = code.length;
    var prevMeaning = ''; // last non-space char of output

    function isIdent(ch) {
      return /[A-Za-z0-9_$]/.test(ch);
    }

    function skipString(pos) {
      var q = code[pos];
      pos++;
      while (pos < n) {
        var c = code[pos];
        if (c === '\\') { pos += 2; continue; }
        if (c === q) return pos + 1;
        if (q === '`' && c === '$' && code[pos + 1] === '{') {
          // skip template expression with brace counting
          pos += 2;
          var depth = 1;
          while (pos < n && depth > 0) {
            var cc = code[pos];
            if (cc === '{') depth++;
            else if (cc === '}') depth--;
            else if (cc === '"' || cc === "'" || cc === '`') { pos = skipString(pos) - 1; }
            pos++;
          }
          continue;
        }
        pos++;
      }
      return pos;
    }

    function findCloseParen(pos) {
      // pos points at '('
      var depth = 0;
      while (pos < n) {
        var c = code[pos];
        if (c === '"' || c === "'" || c === '`') { pos = skipString(pos); continue; }
        if (c === '/' && code[pos + 1] === '/') {
          while (pos < n && code[pos] !== '\n') pos++;
          continue;
        }
        if (c === '/' && code[pos + 1] === '*') {
          pos += 2;
          while (pos < n && !(code[pos] === '*' && code[pos + 1] === '/')) pos++;
          pos += 2;
          continue;
        }
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) return pos;
        }
        pos++;
      }
      return -1;
    }

    function splitTopLevel(parenContent) {
      var parts = [];
      var cur = '';
      var depth = 0;
      var p = 0;
      while (p < parenContent.length) {
        var c = parenContent[p];
        if (c === '"' || c === "'" || c === '`') {
          var end = skipStringIn(parenContent, p);
          cur += parenContent.slice(p, end);
          p = end;
          continue;
        }
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') depth--;
        if (c === ';' && depth === 0) {
          parts.push(cur);
          cur = '';
          p++;
          continue;
        }
        cur += c;
        p++;
      }
      parts.push(cur);
      return parts;
    }

    function skipStringIn(str, pos) {
      var q = str[pos];
      pos++;
      while (pos < str.length) {
        if (str[pos] === '\\') { pos += 2; continue; }
        if (str[pos] === q) return pos + 1;
        pos++;
      }
      return pos;
    }

    while (i < n) {
      var c = code[i];
      if (c === '"' || c === "'" || c === '`') {
        var e = skipString(i);
        out += code.slice(i, e);
        prevMeaning = 'x';
        i = e;
        continue;
      }
      if (c === '/' && code[i + 1] === '/') {
        var nl = code.indexOf('\n', i);
        if (nl < 0) nl = n;
        out += code.slice(i, nl);
        i = nl;
        continue;
      }
      if (c === '/' && code[i + 1] === '*') {
        var ce = code.indexOf('*/', i + 2);
        ce = ce < 0 ? n : ce + 2;
        out += code.slice(i, ce);
        i = ce;
        continue;
      }
      if (isIdent(c) && (i === 0 || !isIdent(code[i - 1])) && code[i - 1] !== '.') {
        // read identifier
        var j = i;
        while (j < n && isIdent(code[j])) j++;
        var word = code.slice(i, j);
        if (word === 'while' || word === 'for') {
          // find next '(' skipping whitespace
          var k = j;
          while (k < n && /\s/.test(code[k])) k++;
          if (code[k] === '(') {
            var close = findCloseParen(k);
            if (close > 0) {
              var inner = code.slice(k + 1, close);
              var transformed = inner;
              if (word === 'while') {
                transformed = '__tick(), ' + inner;
              } else {
                var parts = splitTopLevel(inner);
                // classic for has 2 semicolons => 3 parts. for-of / for-in has 1 part.
                if (parts.length === 3) {
                  var cond = parts[1].trim();
                  var init = parts[0];
                  var upd = parts[2];
                  if (cond === '') {
                    transformed = init + '; __tick(), true; ' + upd;
                  } else {
                    transformed = init + '; __tick(), ' + cond + '; ' + upd;
                  }
                }
              }
              out += word + code.slice(j, k + 1) + transformed + ')';
              prevMeaning = ')';
              i = close + 1;
              continue;
            }
          }
        }
        out += word;
        prevMeaning = 'x';
        i = j;
        continue;
      }
      out += c;
      if (!/\s/.test(c)) prevMeaning = c;
      i++;
    }
    return out;
  }

  /* Compiles stepCode into fn(api, x, y, life, temp, __tick). */
  function compileStep(stepCode) {
    if (typeof stepCode !== 'string' || !stepCode.trim()) {
      throw new Error('stepCode is empty');
    }
    var instrumented;
    try {
      instrumented = instrumentLoops(stepCode);
    } catch (e) {
      instrumented = stepCode;
    }
    var body = '"use strict";\n' + instrumented;
    var factory = new Function('api', 'x', 'y', 'life', 'temp', '__tick', body);
    return function (api, x, y, life, temp, tick) {
      return factory(api, x, y, life, temp, tick);
    };
  }

  /* ---------- icon SVG sanitizer ---------- */
  var ALLOWED_TAGS = /^(svg|g|path|circle|ellipse|rect|line|polyline|polygon|defs|lineargradient|radialgradient|stop|title|desc|clippath)$/i;

  function sanitizeIconSvg(svg) {
    if (typeof svg !== 'string') return '';
    var s = svg.trim();
    if (!s || s.length > 6000) return '';
    if (!/^<svg[\s>]/i.test(s)) return '';
    // remove forbidden elements with content
    s = s.replace(/<\s*(script|foreignObject|iframe|object|embed|style|image|use|animate|set|a)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
    s = s.replace(/<\s*(script|foreignObject|iframe|object|embed|style|image|use|animate|set|a)\b[^>]*\/?>/gi, '');
    // remove on* attributes
    s = s.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    // remove javascript: and data: urls in attributes
    s = s.replace(/(href|xlink:href|src)\s*=\s*("[^"]*"|'[^']*')/gi, '');
    // drop tags that are not in allow list
    s = s.replace(/<\/?\s*([a-zA-Z][\w:-]*)([^>]*)>/g, function (m, tag) {
      if (ALLOWED_TAGS.test(tag)) return m;
      return '';
    });
    // remove any remaining event-ish attributes and style expressions
    s = s.replace(/\son\w+\s*=/gi, ' data-blocked=');
    if (!/<\/svg>/i.test(s)) return '';
    return s;
  }

  /* ---------- metadata normalization ---------- */
  function normalizeCandidate(raw) {
    if (!raw || typeof raw !== 'object') throw new Error('AI response is not an object');
    var name = String(raw.name || '').trim();
    if (!name) throw new Error('missing name');
    var key = String(raw.id || raw.key || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (!key) key = 'custom_' + name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!/^[a-z0-9_]{2,40}$/.test(key)) key = 'custom_' + Math.random().toString(36).slice(2, 8);
    if (!/^custom_/.test(key)) key = 'custom_' + key;
    var baseColor = String(raw.baseColor || '#4ade80').trim();
    if (!/^#[0-9a-fA-F]{3,8}$/.test(baseColor)) baseColor = '#4ade80';
    var stepCode = String(raw.stepCode || '');
    if (!stepCode.trim()) throw new Error('missing stepCode');
    if (stepCode.length > 8000) throw new Error('stepCode is too long');
    var interactions = [];
    if (Array.isArray(raw.interactions)) {
      interactions = raw.interactions.slice(0, 12).map(function (x) { return String(x).slice(0, 80); });
    }
    var colors = [baseColor];
    var lighter = lighten(baseColor, 0.25);
    var darker = lighten(baseColor, -0.25);
    colors = [baseColor, lighter, darker];
    return {
      id: key,
      key: key,
      name: name.slice(0, 40),
      nameHe: String(raw.nameHe || name).slice(0, 40),
      plan: String(raw.plan || '').slice(0, 800),
      interactions: interactions,
      baseColor: baseColor,
      colors: colors,
      glow: !!raw.glow,
      iconSvg: sanitizeIconSvg(raw.iconSvg || ''),
      stepCode: stepCode
    };
  }

  function lighten(hex, amt) {
    var rgb = Sand.hexToRgb(hex);
    var out = rgb.map(function (v) {
      var n = amt >= 0 ? v + (255 - v) * amt : v * (1 + amt);
      n = Math.max(0, Math.min(255, Math.round(n)));
      return ('0' + n.toString(16)).slice(-2);
    });
    return '#' + out.join('');
  }

  /* ---------- dry run ---------- */
  function buildDryBoard(sim) {
    var W = sim.W, H = sim.H;
    function fill(x0, y0, x1, y1, id) {
      for (var y = y0; y <= y1; y++) {
        for (var x = x0; x <= x1; x++) {
          if (x < 0 || x >= W || y < 0 || y >= H) continue;
          sim._setRaw(y * W + x, id, undefined);
        }
      }
    }
    // wall border (also the "wall" contact test)
    fill(0, H - 1, W - 1, H - 1, ID.STONE);
    fill(0, 0, 0, H - 1, ID.STONE);
    fill(W - 1, 0, W - 1, H - 1, ID.STONE);
    // sand pile (left)
    fill(3, H - 9, 14, H - 2, ID.SAND);
    // water pool (right)
    fill(33, H - 9, W - 4, H - 2, ID.WATER);
    // wood wall (middle)
    fill(23, H - 13, 25, H - 2, ID.WOOD);
    // fire patch (top left)
    fill(8, 8, 12, 10, ID.FIRE);
    sim.frame = 1;
  }

  function dryRun(candidate) {
    var start = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    var now = function () {
      return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    };
    var sim;
    try {
      sim = new Eng.Simulation(48, 32);
      buildDryBoard(sim);
      var fn = compileStep(candidate.stepCode);
      var def = {
        key: candidate.key,
        name: candidate.name,
        nameHe: candidate.nameHe,
        baseColor: candidate.baseColor,
        colors: candidate.colors,
        glow: candidate.glow,
        iconSvg: candidate.iconSvg,
        plan: candidate.plan,
        interactions: candidate.interactions,
        stepCode: candidate.stepCode,
        fn: fn
      };
      var id = sim.registerCustom(def);
      // spawn on open air near the center, life = 0 so "if (life === 0)" triggers
      sim._setRaw(16 * sim.W + 24, id, 0);
      for (var f = 0; f < DRY_FRAMES; f++) {
        var f0 = now();
        sim.step();
        var fms = now() - f0;
        if (fms > DRY_FRAME_BUDGET_MS) {
          return {
            ok: false,
            error: 'Dry-run failed: frame ' + f + ' took ' + Math.round(fms) + 'ms (limit ' + DRY_FRAME_BUDGET_MS + 'ms)',
            frames: f + 1,
            ms: Math.round(now() - start)
          };
        }
        if (now() - start > DRY_TOTAL_BUDGET_MS) {
          return {
            ok: false,
            error: 'Dry-run failed: total dry-run time exceeded ' + DRY_TOTAL_BUDGET_MS + 'ms at frame ' + f,
            frames: f + 1,
            ms: Math.round(now() - start)
          };
        }
        for (var bid in sim.broken) {
          return {
            ok: false,
            error: 'Dry-run failed at frame ' + f + ': ' + sim.broken[bid].error,
            frames: f + 1,
            ms: Math.round(now() - start)
          };
        }
      }
      return { ok: true, frames: DRY_FRAMES, ms: Math.round(now() - start) };
    } catch (e) {
      return {
        ok: false,
        error: 'Dry-run failed: ' + ((e && e.message) ? e.message : String(e)),
        frames: 0,
        ms: Math.round(now() - start)
      };
    }
  }

  root.Sandbox = {
    instrumentLoops: instrumentLoops,
    compileStep: compileStep,
    sanitizeIconSvg: sanitizeIconSvg,
    normalizeCandidate: normalizeCandidate,
    dryRun: dryRun,
    DRY_FRAMES: DRY_FRAMES
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
