/* AI Falling Sand — simulation engine (pure logic, no DOM). */
(function (root) {
  'use strict';

  var Sand = root.SandCore;
  var ID = Sand.ID;

  var AMBIENT = 20;
  var API_OPS_LIMIT = 250;      // max api calls per element per frame
  var STEP_TIME_MS = 12;        // soft time budget per element step
  var LOOP_TICK_LIMIT = 200000; // max instrumented loop iterations per step
  var CUSTOM_CALLS_PER_FRAME = 4000;

  var DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  var DIRS8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];

  var CONDUCTOR = {};
  CONDUCTOR[ID.METAL] = 1;
  CONDUCTOR[ID.GOLD] = 1;
  CONDUCTOR[ID.STONE] = 1;
  CONDUCTOR[ID.WATER] = 1;

  var FLAMMABLE = {};
  FLAMMABLE[ID.WOOD] = 0.08;
  FLAMMABLE[ID.OIL] = 0.4;
  FLAMMABLE[ID.SAWDUST] = 0.32;
  FLAMMABLE[ID.PLANT] = 0.2;
  FLAMMABLE[ID.SEED] = 0.15;
  FLAMMABLE[ID.HONEY] = 0.04;
  FLAMMABLE[ID.MUD] = 0.02;

  var ORGANIC = {};
  ORGANIC[ID.WOOD] = 1;
  ORGANIC[ID.PLANT] = 1;
  ORGANIC[ID.SEED] = 1;
  ORGANIC[ID.OIL] = 1;
  ORGANIC[ID.SAWDUST] = 1;
  ORGANIC[ID.MUD] = 1;
  ORGANIC[ID.HONEY] = 1;

  function clampTemp(t) {
    if (t > 30000) return 30000;
    if (t < -200) return -200;
    return t | 0;
  }

  function Simulation(W, H) {
    this.W = W | 0;
    this.H = H | 0;
    var n = this.W * this.H;
    this.cells = new Uint16Array(n);
    this.aux = new Uint16Array(n);
    this.life = new Uint16Array(n);
    this.temp = new Float32Array(n);
    this.temp.fill(AMBIENT);
    this.stamp = new Int32Array(n);
    this.frame = 0;
    this.gravity = 'down';
    this.registry = {};
    this.keyToId = {};
    this.nextCustomId = Sand.FIRST_CUSTOM_ID;
    this.pausedIds = {};
    this.broken = {};
    this.customCalls = 0;
    this._ops = 0;
    this._tickCount = 0;
    this._deadline = 0;
    this._now = (typeof performance !== 'undefined' && performance.now)
      ? function () { return performance.now(); }
      : function () { return Date.now(); };
    for (var i = 0; i < Sand.DEFS.length; i++) this._addDef(Sand.DEFS[i]);
    this._api = this._makeApi();
    var self = this;
    this._tickBound = function () { self._tick(); };
  }

  Simulation.prototype._addDef = function (def) {
    this.registry[def.id] = def;
    if (def.key) this.keyToId[def.key.toLowerCase()] = def.id;
  };

  Simulation.prototype.resolveId = function (el) {
    if (typeof el === 'number') {
      return this.registry[el] ? el : null;
    }
    if (typeof el === 'string') {
      var id = this.keyToId[el.toLowerCase()];
      return id === undefined ? null : id;
    }
    return null;
  };

  Simulation.prototype.getKey = function (x, y) {
    x = x | 0; y = y | 0;
    if (x < 0 || x >= this.W || y < 0 || y >= this.H) return 'empty';
    var id = this.cells[y * this.W + x];
    var d = this.registry[id];
    return d ? d.key : 'empty';
  };

  Simulation.prototype.reset = function () {
    this.cells.fill(0);
    this.aux.fill(0);
    this.life.fill(0);
    this.temp.fill(AMBIENT);
    this.stamp.fill(0);
    this.frame = 0;
    for (var k in this.broken) delete this.broken[k];
    this.pausedIds = {};
  };

  Simulation.prototype.registerCustom = function (def) {
    // def: {key, name, nameHe, baseColor, colors?, glow, glowColor?, fn, iconSvg?}
    var existing = this.keyToId[String(def.key).toLowerCase()];
    if (existing !== undefined) return existing;
    var id = this.nextCustomId++;
    var colors = (def.colors && def.colors.length) ? def.colors : [def.baseColor || '#4ade80'];
    var rgb = colors.map(Sand.hexToRgb);
    var full = {
      id: id,
      key: def.key,
      name: def.name || def.key,
      nameHe: def.nameHe || def.name || def.key,
      cat: 'creations',
      kind: 'custom',
      custom: true,
      colors: colors,
      colorsRgb: rgb,
      density: 10,
      glow: !!def.glow,
      glowColor: def.glowColor || rgb[0],
      glowRgb: def.glowColor || rgb[0],
      icon: def.icon || '✦',
      iconSvg: def.iconSvg || '',
      desc: def.plan || '',
      plan: def.plan || '',
      interactions: def.interactions || [],
      stepCode: def.stepCode || '',
      baseColor: def.baseColor || '#4ade80',
      fn: def.fn
    };
    if (full.iconSvg) {
      // Pre-render custom icon into glowRgb fallback does not apply; keep as is.
    }
    full.glowRgb = Sand.hexToRgb(full.baseColor);
    this._addDef(full);
    return id;
  };

  Simulation.prototype.unregisterCustom = function (id) {
    var d = this.registry[id];
    if (!d) return;
    delete this.registry[id];
    delete this.keyToId[String(d.key).toLowerCase()];
    delete this.broken[id];
    this.pausedIds[id] = false;
  };

  Simulation.prototype.pauseElement = function (id, err) {
    if (this.broken[id]) return;
    var d = this.registry[id];
    this.broken[id] = {
      id: id,
      key: d ? d.key : String(id),
      name: d ? d.name : String(id),
      error: String(err || 'unknown error'),
      at: Date.now()
    };
    this.pausedIds[id] = true;
  };

  Simulation.prototype.resumeElement = function (id) {
    this.pausedIds[id] = false;
    delete this.broken[id];
  };

  Simulation.prototype._setRaw = function (idx, id, lifeVal) {
    var d = this.registry[id];
    this.cells[idx] = id;
    this.aux[idx] = 0;
    this.life[idx] = lifeVal !== undefined ? lifeVal : (d && d.life ? d.life : 0);
    if (id === 0) this.temp[idx] = AMBIENT;
  };

  Simulation.prototype._setAt = function (x, y, id, lifeVal) {
    if (x < 0 || x >= this.W || y < 0 || y >= this.H) return;
    var idx = y * this.W + x;
    this._setRaw(idx, id, lifeVal);
    this.stamp[idx] = this.frame;
  };

  Simulation.prototype.setCell = function (x, y, id) {
    this._setAt(x | 0, y | 0, id);
  };

  Simulation.prototype._become = function (x, y, id, lifeVal) {
    this._setAt(x, y, id, lifeVal);
  };

  Simulation.prototype._restoreOrEmpty = function (idx) {
    var a = this.aux[idx];
    this._setRaw(idx, a || 0, 0);
  };

  Simulation.prototype._transfer = function (i, j) {
    this.cells[j] = this.cells[i];
    this.aux[j] = this.aux[i];
    this.life[j] = this.life[i];
    this.temp[j] = this.temp[j] * 0.3 + this.temp[i] * 0.7;
    this.cells[i] = 0;
    this.aux[i] = 0;
    this.life[i] = 0;
    this.temp[i] = AMBIENT;
  };

  Simulation.prototype._swapCells = function (i, j) {
    var c = this.cells[i]; this.cells[i] = this.cells[j]; this.cells[j] = c;
    var a = this.aux[i]; this.aux[i] = this.aux[j]; this.aux[j] = a;
    var l = this.life[i]; this.life[i] = this.life[j]; this.life[j] = l;
    var t = this.temp[i]; this.temp[i] = this.temp[j]; this.temp[j] = t;
  };

  Simulation.prototype._copyCell = function (i, j) {
    this.cells[j] = this.cells[i];
    this.aux[j] = 0;
    var d = this.registry[this.cells[i]];
    this.life[j] = d && d.life ? d.life : 0;
    this.temp[j] = this.temp[i];
  };

  Simulation.prototype._g = function (dx, dy) {
    switch (this.gravity) {
      case 'up': return [dx, -dy];
      case 'left': return [-dy, dx];
      case 'right': return [dy, dx];
      default: return [dx, dy];
    }
  };

  Simulation.prototype._canSwap = function (def, td) {
    if (!td) return false;
    var tk = td.kind;
    if (tk !== 'powder' && tk !== 'liquid' && tk !== 'gas') return false;
    if (def.kind === 'gas') return td.density > def.density;
    return td.density < def.density;
  };

  Simulation.prototype.tryMove = function (x, y, def, dx, dy) {
    var nx = x + dx, ny = y + dy;
    if (nx < 0 || nx >= this.W || ny < 0 || ny >= this.H) return null;
    if (nx === x && ny === y) return null;
    var i = y * this.W + x;
    var j = ny * this.W + nx;
    var t = this.cells[j];
    if (t === 0) {
      this._transfer(i, j);
      this.stamp[j] = this.frame;
      return [nx, ny];
    }
    var td = this.registry[t];
    if (!this._canSwap(def, td)) return null;
    this._swapCells(i, j);
    this.stamp[j] = this.frame;
    return [nx, ny];
  };

  Simulation.prototype._powder = function (x, y, def) {
    if (this.gravity === 'off') return;
    var p = this._g(0, 1);
    if (this.tryMove(x, y, def, p[0], p[1])) return;
    var dir = Math.random() < 0.5 ? 1 : -1;
    p = this._g(dir, 1);
    if (this.tryMove(x, y, def, p[0], p[1])) return;
    p = this._g(-dir, 1);
    this.tryMove(x, y, def, p[0], p[1]);
  };

  Simulation.prototype._liquid = function (x, y, def) {
    if (this.gravity === 'off') return;
    var p = this._g(0, 1);
    if (this.tryMove(x, y, def, p[0], p[1])) return;
    var dir = Math.random() < 0.5 ? 1 : -1;
    p = this._g(dir, 1);
    if (this.tryMove(x, y, def, p[0], p[1])) return;
    p = this._g(-dir, 1);
    if (this.tryMove(x, y, def, p[0], p[1])) return;
    var disp = def.disp || 3;
    var cx = x, cy = y;
    for (var s = 1; s <= disp; s++) {
      p = this._g(dir * s, 0);
      var m = this.tryMove(cx, cy, def, p[0], p[1]);
      if (!m) break;
      cx = m[0]; cy = m[1];
    }
  };

  Simulation.prototype._gas = function (x, y, def) {
    var dir = Math.random() < 0.5 ? 1 : -1;
    if (this.gravity === 'off') {
      if (Math.random() < 0.6) {
        var ph = Math.random() < 0.5 ? [dir, 0] : [0, dir];
        this.tryMove(x, y, def, ph[0], ph[1]);
      }
      return;
    }
    var p = this._g(0, -1);
    if (this.tryMove(x, y, def, p[0], p[1])) return;
    p = this._g(dir, -1);
    if (this.tryMove(x, y, def, p[0], p[1])) return;
    p = this._g(-dir, -1);
    if (this.tryMove(x, y, def, p[0], p[1])) return;
    if (Math.random() < 0.5) {
      p = this._g(dir, 0);
      this.tryMove(x, y, def, p[0], p[1]);
    }
  };

  Simulation.prototype._nearId = function (x, y, id) {
    for (var d = 0; d < 4; d++) {
      var nx = x + DIRS4[d][0], ny = y + DIRS4[d][1];
      if (nx < 0 || nx >= this.W || ny < 0 || ny >= this.H) continue;
      if (this.cells[ny * this.W + nx] === id) return true;
    }
    return false;
  };

  Simulation.prototype._nearIdR = function (x, y, id, r) {
    var x0 = Math.max(0, x - r), x1 = Math.min(this.W - 1, x + r);
    var y0 = Math.max(0, y - r), y1 = Math.min(this.H - 1, y + r);
    for (var yy = y0; yy <= y1; yy++) {
      var row = yy * this.W;
      for (var xx = x0; xx <= x1; xx++) {
        if (this.cells[row + xx] === id) return true;
      }
    }
    return false;
  };

  Simulation.prototype._nearAny = function (x, y, ids) {
    for (var d = 0; d < 4; d++) {
      var nx = x + DIRS4[d][0], ny = y + DIRS4[d][1];
      if (nx < 0 || nx >= this.W || ny < 0 || ny >= this.H) continue;
      if (ids.indexOf(this.cells[ny * this.W + nx]) >= 0) return true;
    }
    return false;
  };

  Simulation.prototype._explode = function (cx, cy, r, coreId, gasId) {
    r = Math.max(1, Math.round(r || 4));
    coreId = coreId === undefined || coreId === null ? ID.FIRE : coreId;
    gasId = gasId === undefined || gasId === null ? ID.SMOKE : gasId;
    var coreR = r * 0.55;
    var W = this.W, H = this.H;
    for (var dy = -r; dy <= r; dy++) {
      for (var dx = -r; dx <= r; dx++) {
        var d = Math.sqrt(dx * dx + dy * dy);
        if (d > r) continue;
        var x = cx + dx, y = cy + dy;
        if (x < 0 || x >= W || y < 0 || y >= H) continue;
        var idx = y * W + x;
        var t = this.cells[idx];
        if (t === ID.OBSIDIAN || t === ID.BRICK) continue;
        if (d <= coreR) {
          this._setRaw(idx, coreId, undefined);
        } else {
          var explosive = (t === ID.TNT || t === ID.GUNPOWDER || t === ID.METHANE);
          if (explosive) this._setRaw(idx, ID.FIRE, undefined);
          else if (Math.random() < (1 - d / r) * 0.9) this._setRaw(idx, gasId, undefined);
          else if (Math.random() < 0.25) this._setRaw(idx, ID.FIRE, undefined);
        }
        this.temp[idx] = clampTemp(Math.max(this.temp[idx], 800));
        this.stamp[idx] = this.frame;
      }
    }
  };

  Simulation.prototype._igniteAround = function (x, y, mul) {
    var W = this.W, H = this.H, cells = this.cells;
    for (var d = 0; d < 8; d++) {
      var nx = x + DIRS8[d][0], ny = y + DIRS8[d][1];
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      var idx = ny * W + nx;
      var t = cells[idx];
      if (!t) continue;
      if (t === ID.GUNPOWDER) {
        if (mul >= 0.9 || Math.random() < 0.9 * mul) this._explode(nx, ny, 5, ID.FIRE, ID.SMOKE);
      } else if (t === ID.TNT) {
        if (mul >= 0.9 || Math.random() < 0.92 * mul) this._explode(nx, ny, 9, ID.FIRE, ID.SMOKE);
      } else if (t === ID.METHANE) {
        if (mul >= 0.9 || Math.random() < 0.8 * mul) this._explode(nx, ny, 3, ID.FIRE, ID.SMOKE);
      } else {
        var p = FLAMMABLE[t];
        if (p && Math.random() < p * mul) {
          this._setRaw(idx, ID.FIRE, 30 + ((Math.random() * 25) | 0));
          this.stamp[idx] = this.frame;
        }
      }
    }
  };

  Simulation.prototype._thermal = function () {
    var W = this.W, H = this.H, temp = this.temp;
    var n = W * H;
    for (var i = 0; i < n; i++) {
      var t = temp[i];
      if (t === AMBIENT) continue;
      if (t > AMBIENT) t = Math.max(AMBIENT, t - Math.max(3, (t - AMBIENT) * 0.05));
      else t = Math.min(AMBIENT, t + 3);
      temp[i] = t;
      var x = i % W, y = (i / W) | 0;
      var dir = (Math.random() * 4) | 0;
      var nx = x + DIRS4[dir][0], ny = y + DIRS4[dir][1];
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      var j = ny * W + nx;
      temp[j] = temp[j] + (t - temp[j]) * 0.3;
    }
  };

  Simulation.prototype.step = function () {
    this.frame++;
    this.customCalls = 0;
    var W = this.W, H = this.H, cells = this.cells, stamp = this.stamp;
    var frame = this.frame;
    for (var y = H - 1; y >= 0; y--) {
      var ltr = ((frame + y) & 1) === 0;
      for (var i = 0; i < W; i++) {
        var x = ltr ? i : W - 1 - i;
        var idx = y * W + x;
        var id = cells[idx];
        if (id === 0) continue;
        if (stamp[idx] === frame) continue;
        stamp[idx] = frame;
        var def = this.registry[id];
        if (!def) continue;
        if (this.pausedIds[id]) continue;
        if (def.custom) { this._runCustom(def, x, y, idx); continue; }
        this._updateBuiltin(def, x, y, idx);
      }
    }
    if ((frame & 3) === 0) this._thermal();
  };

  Simulation.prototype._updateBuiltin = function (def, x, y, idx) {
    var id = def.id;
    var cells = this.cells, life = this.life, temp = this.temp;
    var W = this.W, H = this.H;
    switch (id) {
      case ID.SAND:
        if (temp[idx] > 900 && Math.random() < 0.05) { this._become(x, y, ID.GLASS); return; }
        this._powder(x, y, def); return;

      case ID.SALT:
        if (Math.random() < 0.02 && this._nearId(x, y, ID.WATER)) { this._become(x, y, ID.EMPTY); return; }
        this._powder(x, y, def); return;

      case ID.SNOW:
        if (temp[idx] > 35 || this._nearAny(x, y, [ID.FIRE, ID.LAVA, ID.EMBER])) { this._become(x, y, ID.WATER); return; }
        if ((this.frame & 1) === 0) this._powder(x, y, def);
        return;

      case ID.GUNPOWDER:
        if (Math.random() < 0.7 && this._nearAny(x, y, [ID.FIRE, ID.EMBER, ID.LAVA, ID.LIGHTNING, ID.SPARK])) {
          this._explode(x, y, 5, ID.FIRE, ID.SMOKE); return;
        }
        this._powder(x, y, def); return;

      case ID.SEED:
        if (Math.random() < 0.03 && this._nearIdR(x, y, ID.WATER, 3)) {
          var belowY = this.gravity === 'up' ? y - 1 : y + 1;
          if (belowY >= 0 && belowY < H) {
            var b = cells[belowY * W + x];
            if (b === ID.SAND || b === ID.MUD) { this._become(x, y, ID.PLANT); return; }
          }
        }
        this._powder(x, y, def); return;

      case ID.SAWDUST:
      case ID.ASH:
      case ID.RUST:
        this._powder(x, y, def); return;

      case ID.WATER:
        if (temp[idx] > 95) { this._become(x, y, ID.STEAM); return; }
        this._liquid(x, y, def); return;

      case ID.LAVA: {
        if (temp[idx] < 1000) temp[idx] = 1100;
        for (var d = 0; d < 4; d++) {
          var nx = x + DIRS4[d][0], ny = y + DIRS4[d][1];
          if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
          var j = ny * W + nx;
          var t = cells[j];
          if (t === ID.WATER) {
            this._setRaw(j, ID.STEAM, undefined);
            this.stamp[j] = this.frame;
            if (Math.random() < 0.35) { this._become(x, y, ID.OBSIDIAN); return; }
          } else if (t === ID.ICE || t === ID.SNOW) {
            this._setRaw(j, ID.WATER, undefined);
            this.stamp[j] = this.frame;
          } else if (t === ID.SAND && Math.random() < 0.01) {
            this._setRaw(j, ID.GLASS, undefined);
            this.stamp[j] = this.frame;
          }
        }
        this._igniteAround(x, y, 0.9);
        if (Math.random() < 0.5) this._liquid(x, y, def);
        return;
      }

      case ID.OIL:
        this._liquid(x, y, def); return;

      case ID.ACID: {
        var ad = (Math.random() * 4) | 0;
        var ax = x + DIRS4[ad][0], ay = y + DIRS4[ad][1];
        if (ax >= 0 && ax < W && ay >= 0 && ay < H) {
          var ai = ay * W + ax;
          var at = cells[ai];
          var adef = this.registry[at];
          if (at && adef && !adef.custom && at !== ID.GLASS && at !== ID.OBSIDIAN &&
              (adef.kind === 'solid' || adef.kind === 'powder') && Math.random() < 0.08) {
            this._setRaw(ai, ID.TOXIC, 70);
            this.stamp[ai] = this.frame;
            if (Math.random() < 0.45) { this._become(x, y, ID.EMPTY); return; }
          }
        }
        this._liquid(x, y, def); return;
      }

      case ID.HONEY:
      case ID.MUD:
        if (Math.random() < 0.35) this._liquid(x, y, def);
        return;

      case ID.NITROGEN: {
        if (temp[idx] > -40) temp[idx] = -70;
        for (var nd = 0; nd < 4; nd++) {
          var n2x = x + DIRS4[nd][0], n2y = y + DIRS4[nd][1];
          if (n2x < 0 || n2x >= W || n2y < 0 || n2y >= H) continue;
          var n2 = n2y * W + n2x;
          if (cells[n2] === ID.WATER && Math.random() < 0.12) {
            this._setRaw(n2, ID.ICE, undefined);
            this.stamp[n2] = this.frame;
          }
        }
        this._liquid(x, y, def); return;
      }

      case ID.ICE:
        if (temp[idx] > 30 || this._nearAny(x, y, [ID.FIRE, ID.LAVA, ID.EMBER])) {
          this._become(x, y, ID.WATER);
          temp[idx] = 20;
        }
        return;

      case ID.STONE:
        if (temp[idx] > 1400 && Math.random() < 0.02) { this._become(x, y, ID.LAVA); return; }
        return;

      case ID.WOOD:
        return;
      case ID.BRICK:
      case ID.OBSIDIAN:
      case ID.GLASS:
      case ID.GOLD:
        return;
      case ID.METAL:
        if (temp[idx] > 1500 && Math.random() < 0.02) { this._become(x, y, ID.LAVA); return; }
        if (Math.random() < 0.002 && this._nearId(x, y, ID.RUST)) { this._become(x, y, ID.RUST); return; }
        return;
      case ID.TNT:
        return;

      case ID.PLANT: {
        if (Math.random() < 0.04 && this._nearIdR(x, y, ID.WATER, 2)) {
          var gx = x, gy = this.gravity === 'up' ? y + 1 : y - 1;
          if (gy < 0 || gy >= H) gy = y + 1;
          if (gy >= 0 && gy < H) {
            var gi = gy * W + gx;
            if (cells[gi] === 0) { this._setRaw(gi, ID.PLANT, 0); this.stamp[gi] = this.frame; }
          }
        }
        return;
      }

      case ID.VIRUS: {
        var vd = (Math.random() * 4) | 0;
        var vx = x + DIRS4[vd][0], vy = y + DIRS4[vd][1];
        if (vx >= 0 && vx < W && vy >= 0 && vy < H) {
          var vi = vy * W + vx;
          if (ORGANIC[cells[vi]] && Math.random() < 0.07) {
            this._setRaw(vi, ID.VIRUS, 0);
            this.stamp[vi] = this.frame;
          }
        }
        if (Math.random() < 0.25) this._liquid(x, y, def);
        return;
      }

      case ID.CLONE: {
        if (Math.random() < 0.25) {
          var sd = (Math.random() * 8) | 0;
          var dd = (Math.random() * 8) | 0;
          var sx = x + DIRS8[sd][0], sy = y + DIRS8[sd][1];
          var dx2 = x + DIRS8[dd][0], dy2 = y + DIRS8[dd][1];
          if (sx >= 0 && sx < W && sy >= 0 && sy < H && dx2 >= 0 && dx2 < W && dy2 >= 0 && dy2 < H) {
            var si = sy * W + sx, di = dy2 * W + dx2;
            var src = cells[si];
            if (src !== 0 && src !== ID.CLONE && cells[di] === 0) {
              this._copyCell(si, di);
              this.stamp[di] = this.frame;
            }
          }
        }
        return;
      }

      case ID.FIRE: {
        temp[idx] = Math.max(temp[idx], 550);
        var fl = life[idx] || 0;
        if (fl <= 0) fl = 30 + ((Math.random() * 25) | 0);
        fl--;
        if (fl <= 0) { this._become(x, y, Math.random() < 0.35 ? ID.SMOKE : ID.EMPTY); return; }
        life[idx] = fl;
        this._igniteAround(x, y, 1);
        for (var fd = 0; fd < 4; fd++) {
          var fx = x + DIRS4[fd][0], fy = y + DIRS4[fd][1];
          if (fx < 0 || fx >= W || fy < 0 || fy >= H) continue;
          var fi = fy * W + fx;
          if (cells[fi] === ID.ICE || cells[fi] === ID.SNOW) {
            this._setRaw(fi, ID.WATER, undefined);
            this.stamp[fi] = this.frame;
          }
        }
        if (this._nearId(x, y, ID.WATER) && Math.random() < 0.5) { this._become(x, y, ID.STEAM); return; }
        if (Math.random() < 0.4) this._gas(x, y, def);
        return;
      }

      case ID.EMBER: {
        temp[idx] = Math.max(temp[idx], 380);
        var el = life[idx] || 60;
        el--;
        if (el <= 0) { this._become(x, y, ID.EMPTY); return; }
        life[idx] = el;
        this._igniteAround(x, y, 0.4);
        if (Math.random() < 0.6) this._gas(x, y, def);
        return;
      }

      case ID.LIGHTNING:
        this._updateLightning(x, y, idx, def);
        return;

      case ID.SPARK:
        this._updateSpark(x, y, idx, def);
        return;

      case ID.STEAM: {
        var sl = life[idx] || def.life;
        sl--;
        if (sl <= 0 || (temp[idx] < 30 && Math.random() < 0.0015)) {
          this._become(x, y, Math.random() < 0.45 ? ID.WATER : ID.EMPTY);
          return;
        }
        life[idx] = sl;
        this._gas(x, y, def); return;
      }

      case ID.SMOKE: {
        var sm = life[idx] || def.life;
        sm--;
        if (sm <= 0) { this._become(x, y, ID.EMPTY); return; }
        life[idx] = sm;
        this._gas(x, y, def); return;
      }

      case ID.METHANE:
        if (this._nearAny(x, y, [ID.FIRE, ID.EMBER, ID.LAVA, ID.LIGHTNING, ID.SPARK]) && Math.random() < 0.5) {
          this._explode(x, y, 3, ID.FIRE, ID.SMOKE); return;
        }
        this._gas(x, y, def); return;

      case ID.TOXIC: {
        var tl = life[idx] || def.life;
        tl--;
        if (tl <= 0) { this._become(x, y, ID.EMPTY); return; }
        life[idx] = tl;
        if (this._nearAny(x, y, [ID.PLANT, ID.SEED])) {
          for (var td2 = 0; td2 < 4; td2++) {
            var tx = x + DIRS4[td2][0], ty = y + DIRS4[td2][1];
            if (tx < 0 || tx >= W || ty < 0 || ty >= H) continue;
            var ti = ty * W + tx;
            if (cells[ti] === ID.PLANT || cells[ti] === ID.SEED) {
              this._setRaw(ti, ID.ASH, undefined);
              this.stamp[ti] = this.frame;
              break;
            }
          }
        }
        this._gas(x, y, def); return;
      }

      case ID.CLOUD: {
        var cl = life[idx] || def.life;
        if (Math.random() < 0.02) {
          var rx = x + ((Math.random() * 5) | 0) - 2;
          var ry = y + (this.gravity === 'up' ? -2 : 2) + ((Math.random() * 3) | 0) - 1;
          if (rx >= 0 && rx < W && ry >= 0 && ry < H && cells[ry * W + rx] === 0) {
            this._setRaw(ry * W + rx, ID.WATER, 0);
            this.stamp[ry * W + rx] = this.frame;
            cl--;
            if (cl <= 0) { this._become(x, y, ID.EMPTY); return; }
            life[idx] = cl;
          }
        }
        if (this._nearAny(x, y, [ID.SPARK, ID.LIGHTNING]) && Math.random() < 0.2) {
          var lx = x + ((Math.random() * 5) | 0) - 2;
          var ly = y + 2;
          if (lx >= 0 && lx < W && ly < H && cells[ly * W + lx] === 0) {
            this._setRaw(ly * W + lx, ID.LIGHTNING, 10);
            this.stamp[ly * W + lx] = this.frame;
          }
        }
        if (Math.random() < 0.3) this._gas(x, y, def);
        return;
      }

      default:
        return;
    }
  };

  Simulation.prototype._updateLightning = function (x, y, idx, def) {
    var W = this.W, H = this.H, cells = this.cells;
    var temp = this.temp;
    temp[idx] = Math.max(temp[idx], 1200);
    var l = this.life[idx] || 12;
    l--;
    this._igniteAround(x, y, 1.4);
    // heat effects in a small radius
    for (var d = 0; d < 8; d++) {
      var ex = x + DIRS8[d][0], ey = y + DIRS8[d][1];
      if (ex < 0 || ex >= W || ey < 0 || ey >= H) continue;
      var ei = ey * W + ex;
      var et = cells[ei];
      if (et === ID.SAND && Math.random() < 0.2) { this._setRaw(ei, ID.GLASS, undefined); this.stamp[ei] = this.frame; }
      else if (et === ID.WATER && Math.random() < 0.1) { this._setRaw(ei, ID.STEAM, undefined); this.stamp[ei] = this.frame; }
      temp[ei] = Math.max(temp[ei], 500);
    }
    if (l <= 0) { this._restoreOrEmpty(idx); return; }
    if (Math.random() < 0.35) {
      // arc sideways to a conductor
      for (var a = 0; a < 4; a++) {
        var dd = (Math.random() * 8) | 0;
        var ax = x + DIRS8[dd][0], ay = y + DIRS8[dd][1];
        if (ax < 0 || ax >= W || ay < 0 || ay >= H) continue;
        var ai = ay * W + ax;
        if (cells[ai] === 0) {
          this._setRaw(ai, ID.LIGHTNING, l);
          this.aux[ai] = 0;
          this.stamp[ai] = this.frame;
          break;
        }
      }
    }
    var dx = (Math.random() < 0.5 ? 1 : -1) * (Math.random() < 0.45 ? 1 : 0);
    var dy = 1 + (Math.random() < 0.3 ? 1 : 0);
    if (this.gravity === 'up') dy = -dy;
    var nx = x + dx, ny = y + dy;
    if (nx < 0 || nx >= W || ny < 0 || ny >= H) { this._restoreOrEmpty(idx); return; }
    var j = ny * W + nx;
    var t = cells[j];
    var td = this.registry[t];
    if (t === ID.OBSIDIAN || t === ID.BRICK) { this._restoreOrEmpty(idx); return; }
    if (t && td && td.kind === 'solid' && !CONDUCTOR[t]) { this._restoreOrEmpty(idx); return; }
    this._restoreOrEmpty(idx);
    var remember = CONDUCTOR[t] ? t : 0;
    this._setRaw(j, ID.LIGHTNING, l);
    this.aux[j] = remember;
    this.stamp[j] = this.frame;
  };

  Simulation.prototype._updateSpark = function (x, y, idx, def) {
    var W = this.W, H = this.H, cells = this.cells;
    this.temp[idx] = Math.max(this.temp[idx], 300);
    var l = this.life[idx] || 8;
    l--;
    this._igniteAround(x, y, 1.1);
    if (l <= 0) { this._restoreOrEmpty(idx); return; }
    var order = [0, 1, 2, 3, 4, 5, 6, 7];
    for (var i = 7; i > 0; i--) {
      var k = (Math.random() * (i + 1)) | 0;
      var tmp = order[i]; order[i] = order[k]; order[k] = tmp;
    }
    for (var o = 0; o < 8; o++) {
      var nx = x + DIRS8[order[o]][0], ny = y + DIRS8[order[o]][1];
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      var j = ny * W + nx;
      var t = cells[j];
      if (!t || !CONDUCTOR[t]) continue;
      if (t === ID.GUNPOWDER || t === ID.TNT) continue;
      this._restoreOrEmpty(idx);
      this._setRaw(j, ID.SPARK, l);
      this.aux[j] = t;
      this.stamp[j] = this.frame;
      return;
    }
    this._restoreOrEmpty(idx);
  };

  /* ---------------- sandboxed custom element API ---------------- */

  Simulation.prototype._guard = function () {
    this._ops++;
    if (this._ops > API_OPS_LIMIT) {
      throw new Error('CIRCUIT_BREAKER: more than ' + API_OPS_LIMIT + ' API calls in one frame');
    }
    if (this._now() > this._deadline) {
      throw new Error('CIRCUIT_BREAKER: step exceeded time budget');
    }
  };

  Simulation.prototype._tick = function () {
    this._tickCount++;
    if ((this._tickCount & 255) === 0) {
      if (this._tickCount > LOOP_TICK_LIMIT) {
        throw new Error('CIRCUIT_BREAKER: loop budget exceeded');
      }
      if (this._now() > this._deadline) {
        throw new Error('CIRCUIT_BREAKER: step exceeded time budget (loop)');
      }
    }
  };

  Simulation.prototype._runCustom = function (def, x, y, idx) {
    if (!def.fn) return;
    if (this.customCalls >= CUSTOM_CALLS_PER_FRAME) return;
    this.customCalls++;
    this._ops = 0;
    this._tickCount = 0;
    this._deadline = this._now() + STEP_TIME_MS;
    try {
      def.fn(this._api, x, y, this.life[idx], this.temp[idx], this._tickBound);
    } catch (e) {
      this.pauseElement(def.id, (e && e.message) ? e.message : String(e));
    }
  };

  Simulation.prototype._makeApi = function () {
    var sim = this;
    return {
      get width() { return sim.W; },
      get height() { return sim.H; },
      get: function (x, y) { return sim.getKey(x, y); },
      set: function (x, y, el) { sim._guard(); sim.apiSet(x, y, el); },
      spawn: function (x, y, el) { sim._guard(); sim.apiSet(x, y, el); },
      empty: function (x, y) { sim._guard(); sim.apiSet(x, y, 'empty'); },
      swap: function (x1, y1, x2, y2) { sim._guard(); sim.apiSwap(x1, y1, x2, y2); },
      explode: function (x, y, r, coreEl, gasEl) {
        sim._guard();
        var c = sim.resolveId(coreEl);
        var g = sim.resolveId(gasEl);
        sim._explode(x | 0, y | 0, r, c === null ? ID.FIRE : c, g === null ? ID.SMOKE : g);
      },
      setTempRadius: function (x, y, r, t) { sim._guard(); sim.apiSetTemp(x, y, r, t); },
      convertRadius: function (x, y, r, fromEl, toEl) { sim._guard(); sim.apiConvert(x, y, r, fromEl, toEl); },
      attractRadius: function (x, y, r, strength) { sim._guard(); sim.apiAttract(x, y, r, strength); }
    };
  };

  Simulation.prototype.apiSet = function (x, y, el) {
    var id = this.resolveId(el);
    if (id === null) return;
    x = x | 0; y = y | 0;
    if (x < 0 || x >= this.W || y < 0 || y >= this.H) return;
    var idx = y * this.W + x;
    this._setRaw(idx, id, undefined);
    this.stamp[idx] = this.frame;
  };

  Simulation.prototype.apiSwap = function (x1, y1, x2, y2) {
    x1 = x1 | 0; y1 = y1 | 0; x2 = x2 | 0; y2 = y2 | 0;
    if (x1 < 0 || x1 >= this.W || y1 < 0 || y1 >= this.H) return;
    if (x2 < 0 || x2 >= this.W || y2 < 0 || y2 >= this.H) return;
    var i = y1 * this.W + x1, j = y2 * this.W + x2;
    this._swapCells(i, j);
    this.stamp[i] = this.frame;
    this.stamp[j] = this.frame;
  };

  Simulation.prototype.apiSetTemp = function (cx, cy, r, t) {
    cx = cx | 0; cy = cy | 0; r = Math.max(0, r || 0);
    var rr = Math.ceil(r);
    t = clampTemp(t);
    for (var dy = -rr; dy <= rr; dy++) {
      for (var dx = -rr; dx <= rr; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        var x = cx + dx, y = cy + dy;
        if (x < 0 || x >= this.W || y < 0 || y >= this.H) continue;
        this.temp[y * this.W + x] = t;
      }
    }
  };

  Simulation.prototype.apiConvert = function (cx, cy, r, fromEl, toEl) {
    var from = this.resolveId(fromEl), to = this.resolveId(toEl);
    if (from === null || to === null) return;
    cx = cx | 0; cy = cy | 0; r = Math.max(0, r || 0);
    var rr = Math.ceil(r);
    for (var dy = -rr; dy <= rr; dy++) {
      for (var dx = -rr; dx <= rr; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        var x = cx + dx, y = cy + dy;
        if (x < 0 || x >= this.W || y < 0 || y >= this.H) continue;
        var idx = y * this.W + x;
        if (this.cells[idx] === from) {
          this._setRaw(idx, to, undefined);
          this.stamp[idx] = this.frame;
        }
      }
    }
  };

  Simulation.prototype.apiAttract = function (cx, cy, r, strength) {
    cx = cx | 0; cy = cy | 0; r = Math.max(0, r || 0);
    strength = Math.max(0, Math.min(1, strength === undefined ? 0.5 : strength));
    var rr = Math.ceil(r);
    for (var dy = -rr; dy <= rr; dy++) {
      for (var dx = -rr; dx <= rr; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        var x = cx + dx, y = cy + dy;
        if (x < 0 || x >= this.W || y < 0 || y >= this.H) continue;
        if (x === cx && y === cy) continue;
        var idx = y * this.W + x;
        var id = this.cells[idx];
        if (!id) continue;
        var d = this.registry[id];
        if (!d || (d.kind !== 'powder' && d.kind !== 'liquid' && d.kind !== 'gas')) continue;
        if (Math.random() > strength) continue;
        var sx = cx - x, sy = cy - y;
        var mx = sx !== 0 ? (sx > 0 ? 1 : -1) : 0;
        var my = sy !== 0 ? (sy > 0 ? 1 : -1) : 0;
        var px = x, py = y;
        if (mx !== 0 && Math.random() < strength) {
          var rm = this.tryMove(px, py, d, mx, 0);
          if (rm) { px = rm[0]; py = rm[1]; }
        }
        if (my !== 0 && Math.random() < strength) {
          this.tryMove(px, py, d, 0, my);
        }
      }
    }
  };

  root.SandEngine = {
    Simulation: Simulation,
    AMBIENT: AMBIENT,
    API_OPS_LIMIT: API_OPS_LIMIT,
    STEP_TIME_MS: STEP_TIME_MS,
    LOOP_TICK_LIMIT: LOOP_TICK_LIMIT,
    DIRS4: DIRS4,
    DIRS8: DIRS8,
    CONDUCTOR: CONDUCTOR
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
