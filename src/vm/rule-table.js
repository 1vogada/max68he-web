// Key action rules as dense data inside a program (script VM 4, the SC_D_RULES section), walked natively
// by the firmware (common/script_rules.c; the PC twin is rules-walker.js). The densest form of a
// rule-shaped behaviour: one trigger, its condition, one output, 4-8 bytes a rule, no empty slots,
// conditions inline (a mode test is one byte, no condition table). Plus the program's mode sections:
// SC_D_MODES (enter / leave flash colours, only for modes that change them) and SC_D_LAYERS (sparse
// per-mode key overrides for any mode, 3 bytes a key). Pure.
//
//   table := nmk, nmk x MKP, then per key: slot, h (bits0-2 rules - 1, bit3 also types, bit4 press / gap
//            follow), [press u16 cmm, gap u8 cmm], rules
//   MKP   := flags (bit0 share, bits1-2 speed by), keep (10 ms), ramp u16 ms, curve, param i16 (P x 100)
//            [+ from, to in 0.1 mm when speed by != time]: shared by the mouse keys rules that use it
//   rule  := b0 (bits0-2 trigger, bits3-5 mode, bit6 condition, bit7 value), [value varint ms / cmm],
//            [c (bits0-1 keys, bits2-4 mode tests, bit5 depth test), keys (slot | 0x80 = not held), tests (mode - 1 |
//            0x20 = must be off), [slot | 0x80 = not, depth 0.1 mm]], out (bits0-3 kind, bits4-7 argument), payload
//   Trigger 7 = a mode starts / ends (value mode | 0x40 = ends), the depth test and a glide's curve (argument
//   curve + 1; 0 = sine): STATUS [40] bit4 (walkerExtras)
// Engine 7 numbers throughout (the wire records of features/key-actions/spec.js), so the walker runs them as the
// native engine does.
const P = require('../protocol');
const { parseSpec } = require('../features/key-actions/spec');
const { keyToMods } = require('../keys');
const { flashColor } = require('../features/key-actions/modes');
const { glideParamOk } = require('./curve');

const O = { KEY: 1, GP_BUTTON: 2, GP_AXIS: 3, AXIS_DEPTH: 4, MOUSE_BUTTON: 5, MOUSE_MOVE: 6, GLIDE: 7, WHEEL: 8, MOUSE_KEYS: 9, MODE: 10, FLASH: 11, TEXT: 12 };
const ARG = 15, MAX_RULES = 8, MAX_KEYS = 32, DEF_PRESS = 30, DEF_GAP = 10;
const payLen = (out, arg) => ({ 1: 1 + (arg & 1), 2: 1, 3: 2, 4: 3, 5: 0, 6: 2, 7: 3, 8: 1, 9: 3, 10: 1, 11: 3, 12: 1 }[out] ?? 0xff);
const once = (o) => (o >= O.MOUSE_MOVE && o <= O.WHEEL) || o === O.FLASH || o === O.TEXT;
const varint = (v) => { const out = []; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b); } while (v); return out; };

// one wire rule (+ its ARG / DEPTH tails) -> bytes; mkp(tail bytes) -> the shared parameter set's index
function ruleBytes(x, arg, depth, mkp) {
  const need = x.need;
  const keys = need ? [...need.keys, ...(need.notKeys ?? []).map((s) => s | 0x80)] : [];
  const tests = need ? [...need.on.map((m) => m - 1), ...need.off.map((m) => (m - 1) | 0x20)] : [];
  if (keys.length > 3) throw new Error('a condition names at most 3 keys');
  if (tests.length > 7) throw new Error('a condition tests at most 7 modes');
  const flash = x.output === O.FLASH;
  const dp = need?.depth;
  if (dp && !Number.isInteger(dp.slot)) throw new Error('a depth test names a key');
  const b0 = x.trigger | ((flash ? 0 : x.mode) << 3) | (need ? 0x40 : 0) | (x.tval ? 0x80 : 0);
  const out = [b0, ...(x.tval ? varint(x.tval) : []),
    ...(need ? [keys.length | (tests.length << 2) | (dp ? 0x20 : 0), ...keys, ...tests, ...(dp ? [dp.slot | (dp.not ? 0x80 : 0), dp.mm10] : [])] : [])];
  switch (x.output) {
  case O.KEY: return [...out, x.a ? 0x11 : 0x01, x.b, ...(x.a ? [x.a] : [])];
  case O.GP_BUTTON: return [...out, O.GP_BUTTON, x.a];
  case O.GP_AXIS: return [...out, O.GP_AXIS, x.a, x.b];
  case O.AXIS_DEPTH: return [...out, O.AXIS_DEPTH, x.a, x.b, x.c];   // axis, from, to (0.1 mm): needs STATUS [40] bit2
  case O.MOUSE_BUTTON: return [...out, O.MOUSE_BUTTON | (x.a << 4)];
  case O.MOUSE_MOVE: return [...out, O.MOUSE_MOVE, x.a & 0xff, x.b & 0xff];
  case O.GLIDE: return [...out, O.GLIDE | (x.curve !== undefined ? (x.curve + 1) << 4 : 0), x.a & 0xff, x.b & 0xff, x.c];   // dx / 4, dy / 4, time / 10 ms: needs STATUS [40] bit2 (a curve: bit4)
  case O.WHEEL: return [...out, O.WHEEL, x.a & 0xff];
  case O.MOUSE_KEYS: {
    const m = [arg.c, arg.mode, arg.tval & 0xff, arg.tval >> 8, arg.output, arg.a, arg.b, ...(((arg.c >> 1) & 3) ? [depth.output, depth.a] : [])];
    return [...out, O.MOUSE_KEYS | (x.a << 4), x.b, x.c, mkp(m)];
  }
  case O.MODE: return [...out, O.MODE | (x.b << 4), x.a];
  case O.FLASH: return [...out, O.FLASH | (x.mode << 4), x.a, x.b, x.c];
  case O.TEXT: return [...out, O.TEXT, x.a];
  default: throw new Error(`output ${x.output}`);
  }
}

// a resolving context like the driver's setKeyActions: key names -> slots, mode names -> ids, texts
function contextFor(table, { keySlot, textSlot }) {
  const modes = table.modes ?? [];
  const slotOf = (k, where) => {
    const s = Number.isInteger(k) ? k : keySlot(String(k));
    if (s == null) throw Object.assign(new Error(`${where ?? ''}: no key ${k}`), { status: 400 });
    return s;
  };
  const modeOf = (m, where) => {
    if (Number.isInteger(m)) return m;
    const x = modes.find((y) => y.name && y.name.toLowerCase() === String(m).toLowerCase());
    if (!x) throw Object.assign(new Error(`${where ?? ''}: no mode ${m}`), { status: 400 });
    return x.id;
  };
  return { slotOf, modeOf, textSlot };
}

// table { modes, maps } -> { rules (section bytes or null), modes, layers, perKey [{ key, slot, bytes }],
// unsupported [text], errors [text] }
function encode(table, { keySlot, textSlot = () => 0 } = {}) {
  const ctx0 = contextFor(table, { keySlot, textSlot });
  const mkps = [], body = [], perKey = [], unsupported = [], errors = [];
  const mkp = (m) => { const k = m.join(); let i = mkps.findIndex((x) => x.join() === k); if (i < 0) { i = mkps.length; mkps.push(m); } return i; };
  const seen = new Set();
  for (const [ki, spec] of (table.maps ?? []).entries()) {
    const where = `maps[${ki}] (${spec.key ?? spec.slot})`;
    try {
      const slot = ctx0.slotOf(spec.slot ?? spec.key, where);
      if (seen.has(slot)) throw new Error(`${where}: the key has two maps`);
      seen.add(slot);
      if (!(spec.rules ?? []).length) continue;
      const wire = parseSpec(spec, { slotOf: (k, w) => ctx0.slotOf(k, w), modeOf: ctx0.modeOf, self: slot, parts: true, textSlot });
      const rs = [];
      const bad = [];
      const save = mkps.length;
      for (let i = 0; i < wire.rules.length; i++) {
        const x = wire.rules[i];
        if (x.trigger === ARG) continue;
        const arg = wire.rules[i + 1]?.trigger === ARG ? wire.rules[i + 1] : null;
        const depth = arg && wire.rules[i + 2]?.trigger === ARG ? wire.rules[i + 2] : null;
        try { rs.push(ruleBytes(x, arg, depth, mkp)); } catch (e) { bad.push(e.message); }
      }
      if (bad.length) { mkps.length = save; unsupported.push(`${where}: ${bad.join(', ')} (the key stays on the native engine)`); continue; }
      if (rs.length > MAX_RULES) throw new Error(`${where}: at most ${MAX_RULES} rules a key in a rule table, not ${rs.length}`);
      const custom = (wire.press || DEF_PRESS) !== DEF_PRESS || (wire.gap || DEF_GAP) !== DEF_GAP;
      const head = [slot, (rs.length - 1) | ((wire.flags & 1) << 3) | (custom ? 0x10 : 0), ...(custom ? [wire.press & 0xff, wire.press >> 8, wire.gap] : [])];
      const bytes = [...head, ...rs.flat()];
      perKey.push({ key: spec.key ?? spec.slot, slot, bytes: bytes.length, rules: rs.length });
      body.push(...bytes);
    } catch (e) { errors.push(e.message); }
  }
  if (perKey.length > MAX_KEYS) errors.push(`at most ${MAX_KEYS} keys with rules in one program, not ${perKey.length}`);
  const rules = perKey.length ? [mkps.length, ...mkps.flat(), ...body] : null;
  const m = modeSections(table, ctx0, keySlot, errors);
  return { rules, modes: m.modes, layers: m.layers, perKey, unsupported, errors };
}

// modes[].flash { flash, leaveFlash } (as kb.mode's options: true = the default colour, false = no flash,
// or a colour) and modes[].layer { key: 'Key' | null }
function modeSections(table, ctx0, keySlot, errors) {
  const colours = [], layers = [];
  for (const md of table.modes ?? []) {
    const where = `mode ${md.name ?? md.id}`;
    try {
      if (!Number.isInteger(md.id) || md.id < 1 || md.id > 32) throw new Error(`${where}: id is 1..32`);
      if (md.flash) {
        const f = md.flash;
        const rgb = (v) => (v === undefined || v === null || v === true || v === false ? [0, 0, 0] : flashColor(v, where));
        colours.push(md.id, (f.flash === false ? 1 : 0) | (f.leaveFlash === false ? 2 : 0), ...rgb(f.flash), ...rgb(f.leaveFlash));
      }
      for (const [k, v] of Object.entries(md.layer ?? {})) {
        const slot = ctx0.slotOf(Number.isInteger(+k) && String(+k) === k ? +k : k, where);
        let code = 0;
        if (v !== null && v !== 'none' && v !== '') {
          const { mods, usage } = keyToMods(String(v));
          code = usage || (mods ? 0xe0 + Math.log2(mods & -mods) : 0);
          if (!code || code > 0xe7 || (usage && mods)) throw new Error(`${where}: layer ${k} -> "${v}" is one keyboard key (no combos)`);
        }
        layers.push(md.id, slot, code);
      }
    } catch (e) { errors.push(e.message); }
  }
  return { modes: colours.length ? colours : null, layers: layers.length ? layers : null };
}

// sc_rules_check: { ok, at }
function check(t, board = { cols: 15, stockRows: 6, rows: 8 }) {
  const slots = board.cols * board.stockRows, rowsOk = (s) => s % board.stockRows < board.rows;
  const e = t.length, seen = new Set();
  let q = 0, at = 0;
  const no = () => ({ ok: false, at });
  if (e < 1) return no();
  const nmk = t[q++];
  for (let i = 0; i < nmk; i++) {
    at = q;
    if (q + 7 > e) return no();
    const by = (t[q] >> 1) & 3, len = by ? 9 : 7;
    if (q + len > e) return no();
    const param = ((t[q + 5] | (t[q + 6] << 8)) << 16) >> 16, curve = t[q + 4];
    const pok = glideParamOk(curve, param) && (curve & 0x7f) !== 7;   // script_rules.c: every glide curve but points
    if ((t[q] & 0xf8) || by === 3 || t[q + 1] > 100 || (t[q + 2] | (t[q + 3] << 8)) > 10000 || !pok) return no();
    if (by && !(t[q + 7] < t[q + 8] && t[q + 8] <= 40)) return no();
    q += len;
  }
  let nkeys = 0;
  while (q < e) {
    at = q;
    if (q + 2 > e) return no();
    const slot = t[q], h = t[q + 1];
    if (slot >= slots || !rowsOk(slot) || seen.has(slot) || (h & 0xe0) || ++nkeys > MAX_KEYS) return no();
    seen.add(slot);
    q += 2;
    if (h & 0x10) {
      const pr = t[q] | (t[q + 1] << 8);
      if (q + 3 > e || pr < 1 || pr > 400 || t[q + 2] < 1 || t[q + 2] > 50) return no();
      q += 3;
    }
    for (let j = 0; j <= (h & 7); j++) {
      at = q;
      if (q >= e) return no();
      const b0 = t[q];
      let x = q + 1;
      if (b0 & 0x80) { let n = 0; do { if (x >= e || ++n > 3) return no(); } while (t[x++] & 0x80); }
      if (b0 & 0x40) { if (x >= e || (t[x] & 0xc0)) return no(); x += 1 + (t[x] & 3) + ((t[x] >> 2) & 7) + ((t[x] & 0x20) ? 2 : 0); }
      if (x >= e || payLen(t[x] & 15, t[x] >> 4) === 0xff || x + 1 + payLen(t[x] & 15, t[x] >> 4) > e) return no();
      // decode (as rdec)
      let v = 0, sh = 0, c = q + 1, nk = 0, nm = 0, kk = c, mt = c, dp = -1;
      if (b0 & 0x80) { let y; do { y = t[c++]; v |= (y & 0x7f) << sh; sh += 7; } while (y & 0x80); v &= 0xffff; }
      if (b0 & 0x40) { const cc = t[c++]; nk = cc & 3; nm = (cc >> 2) & 7; kk = c; c += nk; mt = c; c += nm; if (cc & 0x20) { dp = c; c += 2; } }
      const out = t[c] & 15, a = t[c] >> 4, p = c + 1;
      q = p + payLen(out, a);
      const tr = b0 & 7, md = (b0 >> 3) & 7;
      if (tr < 1) return no();
      if (tr === 1 || tr === 2) { if (v < 10 || v > 400) return no(); } else if (tr === 3 || tr === 4) { if (v < 1) return no(); }
      else if (tr === 7) { if (v > 0x7f || (v & 0x3f) < 1 || (v & 0x3f) > 32) return no(); }   // a mode starts / ends (STATUS [40] bit4)
      else if (v) return no();
      if (out === O.FLASH ? md !== 0 : md < 1 || md > 5) return no();
      if (md === 5 && (tr === 2 || tr === 4 || tr === 6 || tr === 7)) return no();
      if (once(out) && out !== O.FLASH && md !== 1 && md !== 3) return no();
      if ((b0 & 0x40) && !nk && !nm && dp < 0) return no();
      if (dp >= 0 && ((t[dp] & 0x7f) >= slots || !rowsOk(t[dp] & 0x7f) || t[dp + 1] < 1 || t[dp + 1] > 40)) return no();
      for (let k = 0; k < nk; k++) {
        const s = t[kk + k] & 0x7f;
        if (s >= slots || s === slot) return no();
        for (let m = 0; m < k; m++) if ((t[kk + m] & 0x7f) === s) return no();
      }
      for (let k = 0; k < nm; k++) if (t[mt + k] & 0xc0) return no();
      switch (out) {
      case O.KEY: if ((a & ~1) || (t[p] && (t[p] < 4 || t[p] > 0xe7)) || (!t[p] && !((a & 1) && t[p + 1]))) return no(); break;
      case O.GP_BUTTON: if (a || t[p] < 11 || t[p] > 24) return no(); break;
      case O.GP_AXIS: if (a || t[p] < 1 || t[p] > 10 || t[p + 1] < 1 || t[p + 1] > 100) return no(); break;
      case O.AXIS_DEPTH: if (a || ![1, 4, 5].includes(md) || t[p] < 1 || t[p] > 10 || t[p + 1] >= t[p + 2] || t[p + 2] > 40) return no(); break;
      case O.GLIDE: if (a > 9 || a === 8 || !t[p + 2]) return no(); break;
      case O.MOUSE_BUTTON: if (a < 1 || a > 7) return no(); break;
      case O.MOUSE_MOVE: if (a || (!t[p] && !t[p + 1])) return no(); break;
      case O.WHEEL: if (a || !t[p]) return no(); break;
      case O.MOUSE_KEYS: if (a < 1 || a > 6 || t[p + 2] >= nmk) return no(); break;
      case O.MODE: if (a < 1 || a > 3 || t[p] > 32) return no(); break;
      case O.FLASH: if (a < 1 || a > 15) return no(); break;
      case O.TEXT: if (a || t[p] >= 64) return no(); break;
      default: return no();
      }
    }
  }
  return { ok: true, at: e };
}

// section bytes -> maps of wire rules { slot, press, gap, flags, rules: [{ trigger, mode, tval, output, a, b, c, need }, ARG, DEPTH] }
// (features/key-actions/spec.js fromRecord turns each into the JSON form)
function decode(t) {
  const mk = [];
  let q = 1;
  for (let i = 0; i < t[0]; i++) { const len = ((t[q] >> 1) & 3) ? 9 : 7; mk.push(t.slice(q, q + len)); q += len; }
  const maps = [];
  while (q < t.length) {
    const slot = t[q], h = t[q + 1];
    q += 2;
    let press = DEF_PRESS, gap = DEF_GAP;
    if (h & 0x10) { press = t[q] | (t[q + 1] << 8); gap = t[q + 2]; q += 3; }
    const rules = [];
    for (let j = 0; j <= (h & 7); j++) {
      const b0 = t[q++];
      let tval = 0, sh = 0, y, need = null;
      if (b0 & 0x80) do { y = t[q++]; tval |= (y & 0x7f) << sh; sh += 7; } while (y & 0x80);
      if (b0 & 0x40) {
        const c = t[q++], ks = t.slice(q, q + (c & 3)), ts = t.slice(q + (c & 3), q + (c & 3) + ((c >> 2) & 7));
        q += (c & 3) + ((c >> 2) & 7);
        const dp = c & 0x20 ? { slot: t[q] & 0x7f, mm10: t[q + 1], ...(t[q] & 0x80 && { not: true }) } : null;
        if (dp) q += 2;
        need = { keys: ks.filter((k) => !(k & 0x80)), ...(ks.some((k) => k & 0x80) && { notKeys: ks.filter((k) => k & 0x80).map((k) => k & 0x7f) }),
          on: ts.filter((m) => !(m & 0x20)).map((m) => (m & 31) + 1), off: ts.filter((m) => m & 0x20).map((m) => (m & 31) + 1), ...(dp && { depth: dp }) };
      }
      const out = t[q] & 15, a = t[q] >> 4, p = q + 1;
      q = p + payLen(out, a);
      const base = { trigger: b0 & 7, mode: (b0 >> 3) & 7, tval, ...(need && { need }) };
      switch (out) {
      case O.KEY: rules.push({ ...base, output: O.KEY, a: a & 1 ? t[p + 1] : 0, b: t[p], c: 0 }); break;
      case O.GP_BUTTON: rules.push({ ...base, output: out, a: t[p], b: 0, c: 0 }); break;
      case O.GP_AXIS: rules.push({ ...base, output: out, a: t[p], b: t[p + 1], c: 0 }); break;
      case O.AXIS_DEPTH: rules.push({ ...base, output: out, a: t[p], b: t[p + 1], c: t[p + 2] }); break;
      case O.GLIDE: rules.push({ ...base, output: out, a: t[p], b: t[p + 1], c: t[p + 2], ...(a && { curve: a - 1 }) }); break;
      case O.MOUSE_BUTTON: rules.push({ ...base, output: out, a, b: 0, c: 0 }); break;
      case O.MOUSE_MOVE: rules.push({ ...base, output: out, a: t[p], b: t[p + 1], c: 0 }); break;
      case O.WHEEL: rules.push({ ...base, output: out, a: t[p], b: 0, c: 0 }); break;
      case O.MODE: rules.push({ ...base, output: out, a: t[p], b: a, c: 0 }); break;
      case O.FLASH: rules.push({ ...base, mode: a, output: out, a: t[p], b: t[p + 1], c: t[p + 2] }); break;
      case O.TEXT: rules.push({ ...base, output: out, a: t[p], b: 0, c: 0 }); break;
      case O.MOUSE_KEYS: {
        const m = mk[t[p + 2]];
        rules.push({ ...base, output: out, a, b: t[p], c: t[p + 1] },
          { trigger: ARG, mode: m[1], tval: m[2] | (m[3] << 8), output: m[4], a: m[5], b: m[6], c: m[0] },
          ...(m.length > 7 ? [{ trigger: ARG, mode: 0, tval: 0, output: m[7], a: m[8], b: 0, c: 0 }] : []));
        break;
      }
      default: break;
      }
    }
    maps.push({ slot, press, gap, flags: (h >> 3) & 1, rules });
  }
  return maps;
}

// a program from its parts: data sections, then the code (bytecode with its own handler table, or none)
// code: { nvars, handlers: [[ev, key, param, entry]], body: [] } with entries relative to body
function assemble({ rules = null, consts = null, modes = null, layers = null, code = null }) {
  const data = [[0, rules], [1, consts], [2, modes], [3, layers]].filter(([, b]) => b && b.length);
  const hs = code?.handlers ?? [];
  const nh = data.length + hs.length;
  if (nh > 32) throw new Error('a program takes at most 32 handlers and data sections');
  let at = 4 + 6 * nh;
  const out = [1, Math.max(1, code?.nvars ?? 1), nh, 4];
  for (const [kind, b] of data) out.push(8, kind, b.length & 0xff, b.length >> 8, 0, 0);
  const bodyAt = at + data.reduce((n, [, b]) => n + b.length, 0);
  for (const [ev, key, p, entry] of hs) out.push(ev, key, p & 0xff, p >> 8, (bodyAt + entry) & 0xff, (bodyAt + entry) >> 8);
  for (const [, b] of data) out.push(...b);
  out.push(...(code?.body?.length ? code.body : [0]));
  at = out.length;
  return out;
}

module.exports = { encode, check, decode, assemble, ruleBytes, O, MAX_RULES, MAX_KEYS };
