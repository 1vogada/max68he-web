// The rule walker (script VM 4) on the PC: the firmware's script_rules.c line by line, so the reference
// VM (kbscript-vm.js) runs a program's rule table (SC_D_RULES) exactly like the keyboard: claims,
// triggers, modes, outputs, mouse keys (curves in single precision, shared speed, speed by pressure),
// momentary modes, the mode glue. The table format is in rule-table.js. Pure.
const { ONE, glideShape, glidePos, gpLevel } = require('./curve');
const f32 = Math.fround;

const T = { DOWN: 1, UP: 2, HOLD: 3, TAP: 4, PRESS: 5, RELEASE: 6, MODE: 7 };
const M = { PRESS: 1, RELEASE: 2, TAP: 3, TOGGLE: 4, WHILE: 5 };
const O = { KEY: 1, GP_BUTTON: 2, GP_AXIS: 3, AXIS_DEPTH: 4, MOUSE_BUTTON: 5, MOUSE_MOVE: 6, GLIDE: 7, WHEEL: 8, MOUSE_KEYS: 9, MODE: 10, FLASH: 11, TEXT: 12 };
const RS = { DOWN: 1, CLAIM: 2, WU1: 4, WU2: 8, ASKED: 16, LIVE: 32 };
const HATCH_MS = 2000, HATCH_USAGE = 0x29, GLIDES = 4;
const TAP_MS = 15, DEF_PRESS = 30, DEF_GAP = 10, NOISE = 16, RKEYS = 32, OUT_KEYS = 12;
const GP_RS = 20, GP_UP = 21, GP_A = 11, GP_RY_POS = 8;

const payLen = (out, arg) => ({ 1: 1 + (arg & 1), 2: 1, 3: 2, 4: 3, 5: 0, 6: 2, 7: 3, 8: 1, 9: 3, 10: 1, 11: 3, 12: 1 }[out] ?? 0xff);
const onceOut = (o) => (o >= O.MOUSE_MOVE && o <= O.WHEEL) || o === O.FLASH || o === O.TEXT;
const mkpLen = (t, i) => (((t[i] >> 1) & 3) ? 9 : 7);
const le16 = (t, i) => t[i] | (t[i + 1] << 8);
const i8 = (v) => (v << 24) >> 24;

// one rule at q -> { r, next }
function rdec(t, q) {
  const b0 = t[q++];
  const r = { trig: b0 & 7, mode: (b0 >> 3) & 7, tval: 0, nk: 0, nm: 0, keys: q, mt: q };
  if (b0 & 0x80) { let v = 0, sh = 0, x; do { x = t[q++]; v |= (x & 0x7f) << sh; sh += 7; } while (x & 0x80); r.tval = v & 0xffff; }
  r.dp = -1;
  if (b0 & 0x40) { const c = t[q++]; r.nk = c & 3; r.nm = (c >> 2) & 7; r.keys = q; q += r.nk; r.mt = q; q += r.nm; if (c & 0x20) { r.dp = q; q += 2; } }
  r.out = t[q] & 15; r.arg = t[q] >> 4; q++;
  r.p = q;
  return { r, next: q + payLen(r.out, r.arg) };
}
function rules(t, k) { const out = []; let q = k.off; for (let j = 0; j < k.n; j++) { const d = rdec(t, q); out.push(d.r); q = d.next; } return out; }
const mkpAt = (t, i) => { let m = 1; while (i--) m += mkpLen(t, m); return m; };

class Walker {
  constructor(vm, table) {
    this.vm = vm; this.t = table;
    this.rk = []; this.profile = 0xff; this.seen = vm.modes >>> 0; this.mt = vm.modes >>> 0; this.mkLast = 0;
    this.mkT0 = [0, 0]; this.mkOff = [0, 0]; this.mkKeep = [0, 0]; this.hFired = 0; this.mfOn = 0; this.mfOff = 0;
    let q = mkpAt(table, table[0]);
    while (q < table.length && this.rk.length < RKEYS) {
      const k = { slot: table[q], hdr: table[q + 1], n: (table[q + 1] & 7) + 1, st: 0, past: 0, done: 0, on: 0, latch: 0, tap: 0, mk: 0, hc: 0, hl: 0,
        tPress: 0, tTap: 0, tCond: 0, tMk: 0 };
      k.site = vm.siteOf(k.slot);
      let press = DEF_PRESS;
      q += 2;
      if (k.hdr & 0x10) { press = le16(table, q); q += 3; }
      k.off = q;
      let p = this.counts(press);
      if (p < 2 * NOISE) p = 2 * NOISE;
      k.press = Math.min(0x7fff, Math.max(1, p));
      k.up = Math.min(0x7fff, Math.max(1, p - this.gapOf(k)));
      k.rules = rules(table, k);
      q = k.rules.length ? rdecEnd(table, k) : q;
      this.rk.push(k);
    }
    this.release();
  }
  counts(cmm) { return this.vm.cmmToCounts(cmm); }
  gapOf(k) { const g = this.counts((k.hdr & 0x10) ? this.t[k.off - 1] : DEF_GAP); return g < NOISE ? NOISE : g; }
  release() {
    for (const k of this.rk) this.keyReset(k);
    this.rmute = new Set(); this.keys = []; this.mods = 0; this.btn = 0; this.gpAny = 0;
    this.gp = { buttons: 0, dpad: 0, half: new Array(8).fill(0), trig: [0, 0] };
    this.acc = [0, 0, 0]; this.mkGrp = 0; this.mom = 0; this.momPrev = 0; this.asked = 0;
    this.gl = [];
  }
  // glides (keyact.c start_glide / glide_tick): dx, dy x 4 px over time x 10 ms, the rule's curve (arg - 1, 0 = sine)
  // at its default power (ease 2, expo 5)
  startGlide(p, arg, now) {
    const t = this.t, vm = this.vm;
    if (this.gl.length >= GLIDES) { const o = this.gl.shift(); vm.mdx += o.dx - o.sx; vm.mdy += o.dy - o.sy; }
    const curve = arg ? arg - 1 : 4, param = curve >= 1 && curve <= 3 ? 200 : curve === 5 ? 500 : 0;
    this.gl.push({ dx: i8(t[p]) * 4, dy: i8(t[p + 1]) * 4, dur: t[p + 2] * 10, sx: 0, sy: 0, start: now, curve, param });
    this.glNew = 1;
  }
  glideTick(now) {
    if (!this.gl.length || (now === this.glMs && !this.glNew)) return;
    this.glMs = now; this.glNew = 0;
    const vm = this.vm;
    for (let i = 0; i < this.gl.length;) {
      const g = this.gl[i], el = (now - g.start) | 0, tt = el > 0 ? el : 0;
      const [x, y] = glidePos(g.dx, g.dy, g.dur, g.curve, g.param, null, tt);
      vm.mdx += x - g.sx; g.sx = x;
      vm.mdy += y - g.sy; g.sy = y;
      if (tt >= g.dur) this.gl.splice(i, 1); else i++;
    }
  }
  // the Fn + Esc hatch (kamode.c ka_modes): base map Fn and Esc held HATCH_MS leave every mode
  hatch(down, now) {
    const ctx = this.vm.ctx, base = ctx.base;
    let fn = false, esc = false;
    this.rHatch = 0;
    if (base) for (const site of [...down].sort((a, b) => a - b)) {
      if (base[site] === ctx.fnCode) fn = true; else if (base[site] === HATCH_USAGE) { esc = true; this.hatchSite = site; }
    }
    if (!fn || !esc) { this.hatchSt = 0; return; }
    if (!this.hatchSt) { this.hatchSt = 1; this.hatchT = now; return; }
    if (this.hatchSt !== 1 || ((now - this.hatchT) >>> 0) < HATCH_MS) return;
    this.hatchSt = 2; this.hatchFired = 1; this.rHatch = 1; this.asked = 1;
    const rq = this.vm.rq;
    rq.on = 0; rq.tog = 0; rq.off = 0xffffffff;
  }
  keyReset(k) { k.st = (k.st & RS.CLAIM) | RS.WU1; k.past = k.done = k.on = k.latch = k.tap = k.mk = k.hc = k.hl = 0; }
  condOk(r, down) {
    const t = this.t, vm = this.vm;
    for (let i = 0; i < r.nk; i++) {
      const b = t[r.keys + i], site = vm.siteOf(b & 0x7f);
      if (site < 0) return false;
      if ((down.has(site) ? 1 : 0) === (b >> 7)) return false;
    }
    for (let i = 0; i < r.nm; i++) {
      const m = t[r.mt + i];
      if (((vm.modes >>> (m & 31)) & 1) === ((m >> 5) & 1)) return false;
    }
    if (r.dp >= 0) {   // the key at least that deep (live travel, counts)
      const site = vm.siteOf(t[r.dp] & 0x7f), tv = this.trv && site >= 0 ? this.trv[site] : 0;
      const deep = this.trv && site >= 0 && tv >= this.counts(t[r.dp + 1] * 10) ? 1 : 0;
      if (deep === (t[r.dp] >> 7)) return false;
    }
    return true;
  }
  claimNow(k, down) { return k.rules.some((r) => r.trig !== T.MODE && this.condOk(r, down)); }
  // MODE rules of the modes in ch that started (value bit6 0) or ended (bit6 1): fire once, as a key all the way up
  modeTrig(ch, down, now) {
    const modes = this.vm.modes >>> 0;
    for (const k of this.rk) {
      k.rules.forEach((r, j) => {
        const m = (r.tval & 0x3f) - 1;
        if (r.trig === T.MODE && ((ch >>> m) & 1) && ((modes >>> m) & 1) !== ((r.tval >> 6) & 1) && this.condOk(r, down)) this.fire(k, j, r, true, now);
      });
    }
  }
  outId(r) {
    const t = this.t, p = r.p, id = (r.out === O.AXIS_DEPTH ? O.GP_AXIS : r.out) * 0x1000000;   // one axis kind
    switch (r.out) {
    case O.KEY: return id + ((r.arg & 1 ? t[p + 1] : 0) << 8) + t[p];
    case O.MOUSE_BUTTON: case O.MOUSE_KEYS: return id + r.arg;
    case O.GP_BUTTON: case O.GP_AXIS: case O.AXIS_DEPTH: case O.MODE: return id + t[p];
    default: return id;
    }
  }
  fire(k, j, r, allUp, now) {
    const vm = this.vm, t = this.t, p = r.p, b = 1 << j;
    switch (r.out) {
    case O.MOUSE_MOVE: vm.mdx += i8(t[p]); vm.mdy += i8(t[p + 1]); return;
    case O.WHEEL: vm.mwh += i8(t[p]); return;
    case O.FLASH: vm.rq.flash = r.arg; vm.rq.flashRgb = ((t[p] << 16) | (t[p + 1] << 8) | t[p + 2]) || 0x00ff00; return;
    case O.TEXT: vm.rq.text = t[p]; return;
    case O.GLIDE: this.startGlide(p, r.arg, now); return;
    case O.MODE: {
      const m = t[p] ? (1 << (t[p] - 1)) >>> 0 : 0xffffffff;
      if (r.arg === 1) vm.rq.on = (vm.rq.on | m) >>> 0; else if (r.arg === 2) vm.rq.off = (vm.rq.off | m) >>> 0; else vm.rq.tog = (vm.rq.tog ^ m) >>> 0;
      k.st |= RS.ASKED; this.asked = 1;
      return;
    }
    default: break;
    }
    if (r.out === O.MOUSE_KEYS && r.mode === M.PRESS && allUp) return;
    switch (r.mode) {
    case M.PRESS:
      if (!allUp) { k.on |= b; break; }
      // falls through: already all the way up, so a tap
    case M.TAP: k.tap |= b; k.tTap = (now + TAP_MS) >>> 0; break;
    case M.TOGGLE: k.latch ^= b; break;
    case M.RELEASE: {
      const id = this.outId(r);
      k.rules.forEach((x, i) => { if (this.outId(x) === id) { const nb = ~(1 << i); k.on &= nb; k.latch &= nb; k.tap &= nb; } });
      break;
    }
    default: break;
    }
  }
  step(k, t, down, now) {
    if (k.tap && ((now - k.tTap) | 0) >= 0) k.tap = 0;
    if (k.st & RS.WU1) { if (t >= k.up) return; k.st &= ~RS.WU1; }
    const wu = (k.st & RS.WU2) !== 0, was = k.st & RS.DOWN;
    if (!was && t >= k.press) { k.st |= RS.DOWN; k.tPress = now; k.hc = 0xff; k.hl = 0; } else if (was && t < k.up) k.st &= ~RS.DOWN;
    const dn = (k.st & RS.DOWN) !== 0, rise = dn && !was, fall = was && !dn;
    const held = (now - k.tPress) >>> 0, allUp = !dn && t < k.up;
    if (allUp) { k.on = 0; k.done = 0; k.st &= ~RS.WU2; }
    if (!(k.st & RS.CLAIM)) { k.on = 0; return; }
    const gap = this.gapOf(k);
    k.rules.forEach((r, j) => {
      const b = 1 << j, tr = r.trig, rc = this.condOk(r, down);
      let fires = false, cond = false;
      switch (tr) {
      case T.DOWN: case T.UP: {
        let d = this.counts(r.tval);
        if (d < 2 * NOISE) d = 2 * NOISE;
        const ru = d - gap < 1 ? 1 : d - gap;
        if (!(k.past & b) && t >= d) { k.past |= b; fires = tr === T.DOWN; } else if ((k.past & b) && t < ru) { k.past &= ~b; fires = tr === T.UP; }
        cond = tr === T.DOWN && (k.past & b) !== 0;
        break;
      }
      case T.HOLD: {
        if (rise) { if (rc) k.hc |= b; else k.hc &= ~b; } else if (rc && !(k.hc & b)) { k.hc |= b; if (dn) { k.hl |= b; k.tCond = now; } } else if (!rc) k.hc &= ~b;
        const h = (k.hl & b) ? (now - k.tCond) >>> 0 : held;
        if (!rc) k.done &= ~b; else if (dn && !(k.done & b) && h >= r.tval) { k.done |= b; fires = true; }
        cond = dn && (k.done & b) !== 0;
        break;
      }
      case T.TAP: fires = fall && held < r.tval; break;
      case T.PRESS: fires = rise; cond = dn; break;
      case T.RELEASE: fires = fall; break;
      default: break;
      }
      if (wu && tr !== T.RELEASE && tr !== T.UP) fires = cond = false;
      if (tr === T.HOLD && fires && rc) this.hFired = this.rk.indexOf(k) + 1;
      if (r.mode === M.WHILE && !onceOut(r.out)) { if (cond && rc) k.on |= b; else k.on &= ~b; } else if (fires && rc) this.fire(k, j, r, allUp, now);
    });
  }
  addKey(mods, usage) {
    this.mods |= mods;
    if (!usage || this.keys.includes(usage)) return;
    if (this.keys.length < OUT_KEYS) this.keys.push(usage);
  }
  outputs(k, tv, now) {
    const t = this.t, vm = this.vm, act = k.on | k.latch | k.tap;
    let mk = 0;
    k.rules.forEach((r, j) => {
      if (!(act & (1 << j))) return;
      const p = r.p;
      switch (r.out) {
      case O.KEY: this.addKey(r.arg & 1 ? t[p + 1] : 0, t[p]); break;
      case O.MOUSE_BUTTON: this.btn |= r.arg; break;
      case O.MOUSE_KEYS: if (!(k.mk & (1 << j))) k.tMk = now; mk |= 1 << j; break;
      case O.MODE: this.mom = (this.mom | (t[p] ? (1 << (t[p] - 1)) >>> 0 : 0xffffffff)) >>> 0; k.st |= RS.ASKED; this.asked = 1; break;
      case O.GP_BUTTON:
        if (t[p] <= GP_RS) this.gp.buttons |= 1 << (t[p] - GP_A); else this.gp.dpad |= 1 << (t[p] - GP_UP);
        this.gpAny = 1;
        break;
      case O.GP_AXIS: {
        const lv = Math.trunc((t[p + 1] * 32767) / 100);
        if (t[p] <= GP_RY_POS) this.gp.half[t[p] - 1] = Math.max(this.gp.half[t[p] - 1], lv); else this.gp.trig[t[p] - 9] = Math.max(this.gp.trig[t[p] - 9], lv);
        this.gpAny = 1;
        break;
      }
      case O.AXIS_DEPTH: {   // the gamepad curve between from and to
        const g = vm.ctx.gp ?? {}, cl = (v) => (v > 0x7fff ? 0x7fff : v);
        const lv = gpLevel({ ...g, dead: cl(this.counts(t[p + 1] * 10)), full: cl(this.counts(t[p + 2] * 10)) }, tv);
        if (t[p] <= GP_RY_POS) this.gp.half[t[p] - 1] = Math.max(this.gp.half[t[p] - 1], lv); else this.gp.trig[t[p] - 9] = Math.max(this.gp.trig[t[p] - 9], lv);
        this.gpAny = 1;
        break;
      }
      default: break;
      }
    });
    k.mk = mk;
  }
  mkShares(m) { const t = this.t; return (t[m] & 1) && ((t[m] >> 1) & 3) !== 1; }
  mkFrac(m, x, dur) {
    if (!dur || x >= dur) return 1;
    const t = this.t;
    return f32(glideShape(t[m + 4], (le16(t, m + 5) << 16) >> 16, null, Math.floor((x * ONE) / dur)) / ONE);
  }
  mkRun(k, r, depth, now) {
    const t = this.t, m = mkpAt(t, t[r.p + 2]), by = (t[m] >> 1) & 3;
    let fr = 1;
    if (by !== 0) {
      const from = this.counts(t[m + 7] * 10), to = this.counts(t[m + 8] * 10);
      if (depth < from) return;
      const span = to - from;
      fr = this.mkFrac(m, depth - from, span > 0 ? span : 0);
    }
    if (by !== 1) fr = f32(fr * this.mkFrac(m, (now - (this.mkShares(m) ? this.mkT0[r.arg >= 5 ? 1 : 0] : k.tMk)) >>> 0, le16(t, m + 2)));
    const b = t[r.p], c = t[r.p + 1];
    const v = Math.trunc(f32(f32(10 * f32(b + f32((c - b) * fr))) + 0.5));
    const axis = [1, 1, 0, 0, 2, 2][r.arg - 1], sign = [-1, 1, -1, 1, 1, -1][r.arg - 1];
    this.acc[axis] = (this.acc[axis] + sign * v * this.mkDt) | 0;
    this.mkAxes |= 1 << axis;
  }
  mkTick(travel, now) {
    const t = this.t;
    let on = 0, fresh = 0, cont = 0;
    const kp = [0, 0];
    for (const k of this.rk) {
      if (!k.mk) continue;
      k.rules.forEach((r, j) => {
        if (!(k.mk & (1 << j))) return;
        const m = mkpAt(t, t[r.p + 2]);
        if (!this.mkShares(m)) return;
        const g = r.arg >= 5 ? 1 : 0, b = 1 << g;
        on |= b;
        if (k.tMk === now) fresh |= b; else cont |= b;
        if (t[m + 1] > kp[g]) kp[g] = t[m + 1];
      });
    }
    for (let gi = 0; gi < 2; gi++) {
      const b = 1 << gi, run = b << 2;
      if ((this.mkGrp & b) && !(cont & b)) this.mkOff[gi] = now;
      if ((fresh & b) && !(cont & b) && (!(this.mkGrp & run) || ((now - this.mkOff[gi]) >>> 0) >= this.mkKeep[gi] * 10)) this.mkT0[gi] = now;
      if (on & b) { this.mkGrp |= b | run; this.mkKeep[gi] = kp[gi]; } else this.mkGrp &= ~b;
    }
    for (const k of this.rk) {
      if (!k.mk) continue;
      const tv = travel[k.site] > 0 ? travel[k.site] : 0;
      k.rules.forEach((r, j) => { if (k.mk & (1 << j)) this.mkRun(k, r, tv, now); });
    }
    const div = [1000, 1000, 100000], vm = this.vm;
    for (let a = 0; a < 3; a++) {
      if (!(this.mkAxes & (1 << a))) { this.acc[a] = 0; continue; }
      const q = Math.trunc(this.acc[a] / div[a]);
      this.acc[a] -= q * div[a];
      if (a === 0) vm.mdx += q; else if (a === 1) vm.mdy += q; else vm.mwh += q;
    }
  }
  modeRelease(mask) {
    this.mkGrp = 0;
    for (const k of this.rk) {
      k.rules.forEach((r, j) => {
        for (let i = 0; i < r.nm; i++) if ((mask >>> (this.t[r.mt + i] & 31)) & 1) { const nb = ~(1 << j); k.on &= nb; k.latch &= nb; k.tap &= nb; break; }
      });
    }
  }
  // sc_rules_pass
  pass(travel, down, now, blocked) {
    const vm = this.vm;
    this.keys = []; this.mods = 0; this.btn = 0; this.gpAny = 0; this.mom = 0; this.asked = 0;
    this.trv = travel;
    this.gp = { buttons: 0, dpad: 0, half: new Array(8).fill(0), trig: [0, 0] };
    if (blocked || vm.ctx.profile !== this.profile) {
      this.release(); this.profile = vm.ctx.profile;
      if (blocked) { this.mt = vm.modes >>> 0; this.hatch(down, now); return; }
    }
    if ((vm.modes >>> 0) !== this.mt) { const ch = ((vm.modes >>> 0) ^ this.mt) >>> 0; this.mt = vm.modes >>> 0; this.modeTrig(ch, down, now); }
    if ((vm.modes >>> 0) !== (this.seen >>> 0)) { this.modeRelease((vm.modes ^ this.seen) >>> 0); this.seen = vm.modes >>> 0; }
    const dt = (now - this.mkLast) >>> 0;
    this.mkDt = dt > 50 ? 50 : dt;
    this.mkLast = now; this.mkAxes = 0;
    for (const k of this.rk) {
      const t = travel[k.site] > 0 ? travel[k.site] : 0;
      k.st &= ~RS.ASKED;
      if (!t && !(k.st & (RS.DOWN | RS.WU1 | RS.WU2)) && !(k.on | k.latch | k.tap | k.past | k.done | k.mk)) { k.st &= ~RS.LIVE; continue; }
      if (!(k.st & RS.DOWN) && (t < k.up || !(k.st & RS.LIVE))) k.st = (k.st & ~RS.CLAIM) | (this.claimNow(k, down) ? RS.CLAIM : 0);
      k.st |= RS.LIVE;
      if ((k.st & RS.CLAIM) && !(k.hdr & 0x08)) this.rmute.add(k.site); else this.rmute.delete(k.site);
      this.step(k, t, down, now);
      this.outputs(k, t, now);
    }
    if (this.mom !== this.momPrev) {
      vm.rq.on = (vm.rq.on | (this.mom & ~this.momPrev)) >>> 0;
      vm.rq.off = (vm.rq.off | (this.momPrev & ~this.mom)) >>> 0;
      this.momPrev = this.mom;
      this.asked = 1;
    }
    this.hatch(down, now);
    this.mkTick(travel, now);
    this.glideTick(now);
  }
  // script_rules_modes: after the main loop changed the modes by ch
  modes(ch, down) {
    if (!ch || (!this.rk.length && !this.rHatch)) return false;
    const was = this.vm.modes >>> 0, nowM = (was ^ ch) >>> 0, asked = this.asked;
    this.modeRelease(ch);
    this.seen = nowM;
    if (!asked) return false;
    this.mfOn = (this.mfOn | (ch & nowM)) >>> 0; this.mfOff = (this.mfOff | (ch & ~nowM)) >>> 0;
    for (const k of this.rk) {
      if (!((k.st & RS.DOWN) || down.has(k.site)) || (!this.rHatch && (k.st & RS.ASKED))) continue;
      if ((k.st & RS.DOWN) && (k.st & RS.CLAIM)) { k.st |= RS.WU2; k.on = 0; continue; }
      k.st = (k.st & ~RS.DOWN) | RS.WU1;
      k.on = k.done = k.past = 0;
    }
    this.asked = 0; this.rHatch = 0;
    return true;
  }
}
function rdecEnd(t, k) { let q = k.off; for (let j = 0; j < k.n; j++) q = rdec(t, q).next; return q; }

module.exports = { Walker, rdec, payLen, mkpLen, mkpAt, T, M, O, onceOut, RKEYS };
