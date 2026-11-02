// The libraries' fixed work done natively (script VM 5 builtins 42..44, CAPS textStep / macroStep / barDraw):
// the twin of the firmware's script_lib.h, step for step (tests/fixtures/text_vm.h is replayed on both).
// typeStep(op): the text typer (UTF-8, the US layout, options [9]'s Unicode method, a key down / up a step);
// macroStep(n, p): one step of a stored macro; barDraw(keys, look, colour): the hold bar's five keys.
// The behaviour around them stays in the program (src/vm/stdlib/*-native.js). Pure: m is the Machine.
'use strict';

// ASCII 32..126 on the US layout: usage | shift << 7
const US = [0x2c, 0x9e, 0xb4, 0xa0, 0xa1, 0xa2, 0xa4, 0x34, 0xa6, 0xa7, 0xa5, 0xae, 0x36, 0x2d, 0x37, 0x38,
  0x27, 0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0xb3, 0x33, 0xb6, 0x2e, 0xb7, 0xb8,
  0x9f, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x8b, 0x8c, 0x8d, 0x8e, 0x8f, 0x90, 0x91, 0x92,
  0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0x9b, 0x9c, 0x9d, 0x2f, 0x31, 0x30, 0xa3, 0xad,
  0x35, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x12,
  0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0xaf, 0xb1, 0xb0, 0xb5];

const fresh = () => ({ seq: [], tn: 0, tp: 0, si: 0, dn: 0, us: 0, kp: 0, md: 0, tu: 0, tl: 0, fin: 0, mk: [0, 0, 0, 0, 0, 0], mo: 0 });

const hex = (d, np) => (d >= 10 ? d - 6 : np ? (d ? 0x58 + d : 0x62) : (d ? 0x1d + d : 0x27));
// steps: [usage, modifiers, modifiers once the key is up]
function load(t, cp) {
  const q = [];
  const hexs = (v, k, m, np) => { for (let j = 1; j <= k; j++) q.push([hex((v >>> (4 * (k - j))) & 15, np), m, j < k ? m : 0]); };
  let k = 1;
  for (let v = cp >>> 4; v; v >>>= 4) k++;
  if (cp < 0x80) {
    const b = cp === 10 ? 0x28 : cp === 9 ? 0x2b : cp >= 32 && cp <= 126 ? US[cp - 32] : 0;
    if (b) q.push([b & 127, b >> 7 ? 2 : 0, 0]);
  } else if (t.tu === 1) {
    q.push([0x18, 3, 0]); hexs(cp, Math.max(4, k), 0, 0); q.push([0x2c, 0, 0]);
  } else if (t.tu === 2) {
    if (cp > 0xffff) { hexs(0xd800 | ((cp - 0x10000) >> 10), 4, 4, 0); cp = 0xdc00 | ((cp - 0x10000) & 0x3ff); }
    hexs(cp, 4, 4, 0);
  } else {
    if (!t.tl) q.push([0x53, 0, 0]);
    q.push([0x57, 4, 4]); hexs(cp, k, 4, 1);
    if (!t.tl) q.push([0x53, 0, 0]);
  }
  t.seq = q; t.si = 0;
}

function keySet(m, u, down) { if (down) m.keyOut(u, 0); else m.keys.delete(u); }
function mods(m, t, v) {
  let d = v ^ t.md;
  for (let b = 0; d; b++, d >>>= 1) if (d & 1) keySet(m, 0xe0 + b, (v >> b) & 1);
  t.md = v;
}
let K = null;   // { FN, FAULT } of kbscript-vm (set by callNative)
const textByte = (m, n, i) => m.call(K.FN.textByte, [n, i])[1];

function typeStep(m, op) {
  const t = m.lib;
  if (op === 2) return +(t.tn !== 0);
  if (op === 3) return (t.fin = +(t.seq.length > 1 && t.si > 0 && (t.si < t.seq.length || t.dn > 0)));
  if (op) {
    if (t.us) keySet(m, t.us, 0);
    if (op === 1) mods(m, t, 0);
    t.us = t.tn = t.dn = t.fin = t.kp = t.tp = t.si = 0; t.seq = [];
    if (op === 1 || textByte(m, op - 4, 0) < 0) return 0;
    t.tn = op - 3;
    const o = m.ctx.opts ?? [];
    t.tu = 9 < Math.min(o.length, 255) ? o[9] & 0xff : 0xff;
    t.tl = (m.ctx.hostLeds ?? 0) & 1;
    return 1;
  }
  if (!t.tn) return 0;
  if (!t.dn) {
    while (t.si >= t.seq.length) {
      const c = t.fin ? -1 : textByte(m, t.tn - 1, t.tp);
      if (c < 0) return -1;
      const n = c < 0x80 ? 0 : (c & 0xe0) === 0xc0 ? 1 : (c & 0xf0) === 0xe0 ? 2 : (c & 0xf8) === 0xf0 ? 3 : 9;
      let cp = c;
      if (n) {
        cp = 0xfffd;
        if (n !== 9) {
          let v = c & (0x3f >> n), k = 1;
          for (; k <= n; k++) { const b = textByte(m, t.tn - 1, t.tp + k); if ((b & 0xc0) !== 0x80) break; v = (v << 6) | (b & 0x3f); }
          if (k > n) { cp = v; t.tp = (t.tp + n) & 255; }
        }
      }
      t.tp = (t.tp + 1) & 255;
      load(t, cp);
    }
  }
  let md;
  if (t.dn) { keySet(m, t.us, 0); t.us = 0; md = t.kp; t.dn = 0; } else { const [u, a, b] = t.seq[t.si++]; md = a; t.us = u; t.kp = b; t.dn = 1; }
  mods(m, t, md);
  if (t.dn) keySet(m, t.us, 1);
  return 1;
}

function macroStep(m, i, p) {
  const t = m.lib, mb = (q) => m.call(K.FN.macroByte, [i, q])[1];
  if (p < 0) {
    for (let j = 0; j < 6; j++) if (t.mk[j]) { keySet(m, t.mk[j], 0); t.mk[j] = 0; }
    for (let b = 0, d = t.mo; d; b++, d >>>= 1) if (d & 1) keySet(m, 0xe0 + b, 0);
    t.mo = 0;
    return 0;
  }
  const u = mb(p);
  if (p >= 255 || u === 0 || u === 255) return -1;
  const f = mb(p + 1), dn = f & 128;
  let d = f & 127;
  p += 2;
  if (d === 0 && p < 255) { d = mb(p) | (mb(p + 1) << 8); p += 2; }
  if (u >= 0xe0 && u <= 0xe7) {
    const bit = 1 << (u - 0xe0);
    t.mo = dn ? t.mo | bit : t.mo & ~bit;
    keySet(m, u, dn);
  } else {
    let j = 0, free = 6;
    for (; j < 6; j++) {
      if (t.mk[j] === u) { if (!dn) { keySet(m, u, 0); t.mk[j] = 0; } break; }
      if (!t.mk[j] && free === 6) free = j;
    }
    if (j === 6 && dn && free < 6 && u >= 4 && u <= 0xe7) { t.mk[free] = u; keySet(m, u, 1); }
  }
  return p | ((d || 1) << 16);
}

function barDraw(m, keys, look, rgb) {
  const mode = (look >> 8) & 3, v = look >> 12;
  for (let k = 0; k < 5; k++) {
    let lv = v;
    if (mode === 1) lv = Math.max(0, Math.min(255, v - k * 255));
    const slot = k < 4 ? (keys >> (8 * k)) & 255 : look & 255;
    m.call(K.FN.ledTop, [slot, rgb, mode ? lv : 0]);   // a bad slot: nothing drawn (no fault)
  }
}

// a builtin call from the Machine: [fault, result]
function callNative(m, name, a, k) {
  K = k;
  if (name === 'typeStep') return a[0] < 0 || a[0] > 67 ? [K.FAULT.ARG] : [0, typeStep(m, a[0])];
  if (name === 'macroStep') return a[0] < 0 || a[0] > 15 || a[1] < -1 || a[1] > 255 ? [K.FAULT.ARG] : [0, macroStep(m, a[0], a[1])];
  barDraw(m, a[0], a[1], a[2]);
  return [0, 0];
}

module.exports = { fresh, callNative, US };
