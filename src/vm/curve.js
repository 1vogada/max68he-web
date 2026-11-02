'use strict';
// The shared curve, the driver's twin of x68max-firmware firmware/common/curve.c (bit-exact: every
// product stays below 2^53, divisions truncate like C). One number in -> one number out: key depth ->
// speed / brightness / axis / colour, time -> ramp, pressure -> speed.
//
// A curve spec (what kb.curve() builds, plain JSON):
//   { shape: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'smooth' | 'sqrt' | 'power' | 'steps' | 'points',
//     power?: 0.1..25.5 (easeIn / easeOut / easeInOut, default 2; power: required),
//     steps?: 2..255 (levels 0 .. 1), points?: [[x, y], ...] 2..16 points, x / y 0..1, x not going back,
//     invert?: bool (y -> 1 - y), in?: [from, to], out?: [from, to] (int32; default 0..CURVE_ONE) }
// The stored form (curve.h): [b0 shape | 0x10 invert | 0x20 in | 0x40 out | 0x80 param] [param u8]
// [n x (x u8, y u8)] [in0 in1 zigzag varints] [out0 out1 zigzag varints].

const ONE = 32768;
const SHAPES = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'smooth', 'sqrt', 'power', 'steps', 'points'];
const S = Object.fromEntries(SHAPES.map((n, i) => [n, i]));
const SINE = SHAPES.length, EXPO = SHAPES.length + 1;   // glides / mouse keys only, not in the stored form
const F = { INVERT: 0x10, IN: 0x20, OUT: 0x40, PARAM: 0x80 };
const MAX_POINTS = 16;
const INT_MIN = -2147483648, INT_MAX = 2147483647;

const clampT = (t) => (t < 0 ? 0 : t > ONE ? ONE : t);

function log2q16(t) {
  let msb = 14;
  while (!(t >> msb)) msb--;
  let m = t << (15 - msb), frac = 0;
  for (let b = 15; b >= 0; b--) {
    m = Math.floor((m * m) / 32768);
    if (m >= 0x10000) { m = Math.floor(m / 2); frac |= 1 << b; }
  }
  return (msb - 15) * 65536 + frac;
}

// 2^-u in Q30, u 0..65535 (Q16): curve.c exp2_q30
function exp2q30(u) {
  let f = 7346540;
  f = -57151955 + Math.floor((f * u) / 65536);
  f = 257096002 + Math.floor((f * u) / 65536);
  f = -744157529 + Math.floor((f * u) / 65536);
  return 1073739782 + Math.floor((f * u) / 65536);
}

function exp2neg(a) {
  const k = Math.floor(a / 65536);
  if (k > 15) return 0;
  return Math.floor((exp2q30(a % 65536) + 2 ** (14 + k)) / 2 ** (15 + k));
}

function exp2neg30(a) {
  const k = Math.floor(a / 65536);
  return k > 30 ? 0 : Math.floor(exp2q30(a % 65536) / 2 ** k);
}

// t^(p100 / 100)
function pow(t, p100) {
  if (t <= 0) return 0;
  if (t >= ONE) return ONE;
  if (p100 % 100 === 0 && p100 <= 800) {
    let r = ONE;
    for (let i = p100 / 100; i; i--) r = Math.floor((r * t) / 32768);
    return r;
  }
  return exp2neg(Math.trunc((-log2q16(t) * p100) / 100));
}

// (1 - cos(pi t)) / 2: curve.c sine_q15
function sine(t) {
  const v = 2 * t - ONE, w2 = Math.floor((v * v) / 32768);
  let f = 172272;
  f = -5026995 + Math.floor((f * w2) / 32768);
  f = 85569306 + Math.floor((f * w2) / 32768);
  f = -693598668 + Math.floor((f * w2) / 32768);
  f = 1686629713 + Math.floor((f * w2) / 32768);
  return Math.floor((Math.floor((f * v) / 32768) + 2 ** 30 + 32768) / 65536);
}

// (e^(k t) - 1) / (e^k - 1), k = p100 / 100: curve.c expo_q15
function expo(t, p100) {
  const neg = p100 < 0;
  if (neg) { p100 = -p100; t = ONE - t; }
  const q = Math.trunc((p100 * 94548) / 100), e = exp2neg30(q), a = exp2neg30(Math.floor((q * (ONE - t)) / 32768));
  const y = Math.trunc(((a - e) * 32768) / (2 ** 30 - e));
  return neg ? ONE - y : y;
}

function isqrt(v) {
  let r = 0, bit = 2 ** 30;
  while (bit > v) bit /= 4;
  while (bit >= 1) {
    if (v >= r + bit) { v -= r + bit; r = Math.floor(r / 2) + bit; } else r = Math.floor(r / 2);
    bit /= 4;
  }
  return r;
}

// c = a decoded curve ({ shape (number), invert, param, n, pts (bytes), in0, in1, out0, out1, p100? });
// p100: the exponent (EASE_* / POWER) or k (SINE / EXPO, glides) in hundredths, else param * 10
function shapeQ15(c, t) {
  let y;
  const p = c.param || 20, e = c.p100 || p * 10;
  t = clampT(t);
  switch (c.shape) {
    case S.easeIn: case S.power: y = pow(t, e); break;
    case S.easeOut: y = ONE - pow(ONE - t, e); break;
    case S.easeInOut: y = t < ONE / 2 ? pow(2 * t, e) >> 1 : ONE - (pow(2 * (ONE - t), e) >> 1); break;
    case SINE: y = sine(t); break;
    case EXPO: y = expo(t, c.p100); break;
    case S.smooth: y = Math.floor((t * t * (3 * ONE - 2 * t)) / 2 ** 30); break;
    case S.sqrt: y = isqrt(t * 32768); break;
    case S.steps: y = Math.trunc((Math.floor((t * p) / (ONE + 1)) * ONE) / (p - 1)); break;
    case S.points: {
      const q = c.pts, n = c.n;
      let x0 = Math.trunc((q[0] * ONE) / 255), y0 = Math.trunc((q[1] * ONE) / 255);
      y = y0;
      if (t > x0) {
        for (let i = 1; i < n; i++) {
          const x1 = Math.trunc((q[2 * i] * ONE) / 255), y1 = Math.trunc((q[2 * i + 1] * ONE) / 255);
          y = y1;
          if (t < x1) { y = y0 + Math.trunc(((y1 - y0) * (t - x0)) / (x1 - x0)); break; }
          x0 = x1; y0 = y1;
        }
      }
      break;
    }
    default: y = t;
  }
  return c.invert ? ONE - y : y;
}

function evalDecoded(c, x) {
  let t;
  if (c.in0 === c.in1) t = x >= c.in0 ? ONE : 0;
  else {
    const v = Math.trunc(((x - c.in0) * ONE) / (c.in1 - c.in0));
    t = v < 0 ? 0 : v > ONE ? ONE : v;
  }
  let d = (c.out1 - c.out0) * shapeQ15(c, t);
  d = d >= 0 ? Math.trunc((d + ONE / 2) / ONE) : -Math.trunc((-d + ONE / 2) / ONE);
  return (c.out0 + d) | 0;
}

// ---- the stored form ----
const zz = (v) => ((v << 1) ^ (v >> 31)) >>> 0;
function varint(v, out) {
  let u = zz(v);
  do { const b = u & 0x7f; u = Math.floor(u / 128); out.push(u ? b | 0x80 : b); } while (u);
}

// spec -> { shape, invert, param, n, pts, in0, in1, out0, out1 } (normalised, checked); throws on a bad one
function normalise(spec) {
  if (typeof spec === 'string') spec = { shape: spec };
  if (!spec || typeof spec !== 'object') throw new Error('a curve is a shape name or { shape, ... }');
  if (spec.points && !spec.shape) spec = { ...spec, shape: 'points' };
  const shape = S[spec.shape];
  if (shape === undefined) throw new Error(`curve shape '${spec.shape}': one of ${SHAPES.join(', ')}`);
  const c = { shape, invert: spec.invert ? 1 : 0, param: 0, n: 0, pts: null, in0: 0, in1: ONE, out0: 0, out1: ONE };
  const ease = shape >= S.easeIn && shape <= S.easeInOut;
  if (ease || shape === S.power) {
    if (spec.power === undefined) { if (shape === S.power) throw new Error("curve 'power' needs its exponent, e.g. kb.curve('power', 2.2)"); }
    else {
      const p10 = Math.round(Number(spec.power) * 10);
      if (!(p10 >= 1 && p10 <= 255)) throw new Error(`curve power ${spec.power}: 0.1..25.5`);
      if (p10 !== 20 || shape === S.power) c.param = p10;
    }
  } else if (shape === S.steps) {
    const n = Number(spec.steps);
    if (!Number.isInteger(n) || n < 2 || n > 255) throw new Error(`curve steps ${spec.steps}: 2..255 levels`);
    c.param = n;
  } else if (shape === S.points) {
    const p = spec.points;
    if (!Array.isArray(p) || p.length < 2 || p.length > MAX_POINTS) throw new Error(`curve points: 2..${MAX_POINTS} [x, y] pairs`);
    c.pts = [];
    for (const pt of p) {
      if (!Array.isArray(pt) || pt.length !== 2) throw new Error('curve points: each one [x, y] with x, y 0..1');
      for (const v of pt) {
        if (!(Number(v) >= 0 && Number(v) <= 1)) throw new Error(`curve point ${JSON.stringify(pt)}: x, y 0..1`);
        c.pts.push(Math.round(Number(v) * 255));
      }
    }
    for (let i = 2; i < c.pts.length; i += 2) if (c.pts[i] < c.pts[i - 2]) throw new Error('curve points: x must not go back');
    c.param = c.n = p.length;
  } else if (spec.power !== undefined || spec.steps !== undefined) {
    throw new Error(`curve '${spec.shape}' takes no power / steps`);
  }
  for (const k of ['in', 'out']) {
    if (spec[k] === undefined) continue;
    const r = spec[k];
    if (!Array.isArray(r) || r.length !== 2 || !r.every((v) => Number.isInteger(v) && v >= INT_MIN && v <= INT_MAX)) {
      throw new Error(`curve ${k} range: [from, to], whole numbers`);
    }
    c[k + '0'] = r[0]; c[k + '1'] = r[1];
  }
  return c;
}

function encode(spec) {
  const c = normalise(spec);
  const hasIn = c.in0 !== 0 || c.in1 !== ONE, hasOut = c.out0 !== 0 || c.out1 !== ONE;
  const out = [c.shape | (c.invert ? F.INVERT : 0) | (hasIn ? F.IN : 0) | (hasOut ? F.OUT : 0) | (c.param ? F.PARAM : 0)];
  if (c.param) out.push(c.param);
  if (c.pts) out.push(...c.pts);
  if (hasIn) { varint(c.in0, out); varint(c.in1, out); }
  if (hasOut) { varint(c.out0, out); varint(c.out1, out); }
  return Uint8Array.from(out);
}

// bytes -> { curve, used } or null (as curve_decode)
function decode(p, off = 0, len = p.length - off) {
  let i = 1;
  if (len <= 0) return null;
  const at = (k) => p[off + k];
  const b0 = at(0), sh = b0 & 15;
  if (sh >= SHAPES.length) return null;
  const c = { shape: sh, invert: b0 & F.INVERT ? 1 : 0, param: 0, n: 0, pts: null, in0: 0, in1: ONE, out0: 0, out1: ONE };
  const needs = sh === S.power || sh === S.steps || sh === S.points;
  const may = needs || (sh >= S.easeIn && sh <= S.easeInOut);
  if (b0 & F.PARAM) {
    if (!may || i >= len) return null;
    c.param = at(i++);
    if (!c.param || (sh === S.steps && c.param < 2) || (sh === S.points && (c.param < 2 || c.param > MAX_POINTS))) return null;
  } else if (needs) return null;
  if (sh === S.points) {
    c.n = c.param;
    if (len - i < 2 * c.n) return null;
    c.pts = Array.from({ length: 2 * c.n }, (_, k) => at(i + k));
    for (let k = 2; k < c.pts.length; k += 2) if (c.pts[k] < c.pts[k - 2]) return null;
    i += 2 * c.n;
  }
  const vi = () => {
    let u = 0;
    for (let s = 0; s < 35; s += 7) {
      if (i >= len) return null;
      const b = at(i++);
      u += (b & 0x7f) * 2 ** s;
      if (!(b & 0x80)) { u >>>= 0; return (u >>> 1) ^ -(u & 1); }
    }
    return null;
  };
  for (const k of [F.IN, F.OUT]) {
    if (!(b0 & k)) continue;
    const a = vi(), b = a === null ? null : vi();
    if (b === null) return null;
    if (k === F.IN) { c.in0 = a; c.in1 = b; } else { c.out0 = a; c.out1 = b; }
  }
  return { curve: c, used: i };
}

// the spec back from a decoded curve (for previews, kbcode text, read-back)
function toSpec(c) {
  const s = { shape: SHAPES[c.shape] };
  if (c.shape === S.steps) s.steps = c.param;
  else if (c.shape === S.points) s.points = Array.from({ length: c.n }, (_, i) => [c.pts[2 * i] / 255, c.pts[2 * i + 1] / 255]);
  else if (c.param) s.power = c.param / 10;
  if (c.invert) s.invert = true;
  if (c.in0 !== 0 || c.in1 !== ONE) s.in = [c.in0, c.in1];
  if (c.out0 !== 0 || c.out1 !== ONE) s.out = [c.out0, c.out1];
  return s;
}

const evaluate = (spec, x) => evalDecoded(normalise(spec), x);
// n + 1 evenly spaced samples over the input range: [[x, y], ...] (for drawing)
function sample(spec, n = 64) {
  const c = normalise(spec);
  n = Math.max(1, Math.min(1024, n | 0));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const x = Math.round(c.in0 + ((c.in1 - c.in0) * i) / n);
    pts.push([x, evalDecoded(c, x)]);
  }
  return pts;
}

// ---- the places on the shared curve (firmware glide.c / gamepad.c) ----
// A glide / mouse-keys curve id (glide.h GLIDE_*; | 0x80 inverted) + its int16 param (+ 4 points for 7):
// 0 linear, 1 easeIn, 2 easeOut, 3 easeInOut (param P x 100, 10..2550), 4 sine, 5 expo (K x 100,
// -2000..2000, not 0), 6 smooth, 7 points, 8 sqrt, 9 steps (param n, 2..255).
const GLIDE_SHAPE = [S.linear, S.easeIn, S.easeOut, S.easeInOut, SINE, EXPO, S.smooth, S.points, S.sqrt, S.steps];
const GLIDE_INVERT = 0x80;
const GP_DEF_PTS = [0, 0, 85, 85, 170, 170, 255, 255];
const gpPoints = (pts) => (pts && pts.some((v) => v) ? pts : GP_DEF_PTS);

function glideParamOk(curve, param) {
  switch (curve & ~GLIDE_INVERT) {
    case 1: case 2: case 3: return param >= 10 && param <= 2550;
    case 5: return param >= -2000 && param <= 2000 && param !== 0;
    case 9: return param >= 2 && param <= 255;
    case 0: case 4: case 6: case 7: case 8: return param === 0;
    default: return false;
  }
}

// glide.c glide_shape: t 0..ONE -> 0..ONE
function glideShape(curve, param, pts, t) {
  const id = curve & ~GLIDE_INVERT, shape = id < GLIDE_SHAPE.length ? GLIDE_SHAPE[id] : S.linear;
  const c = { shape, invert: curve >> 7 & 1, param: param & 0xff, p100: param, n: 0, pts: null };
  if (shape === S.points) { c.n = 4; c.pts = gpPoints(pts); }
  return shapeQ15(c, t);
}

// glide.c glide_pos: (dx, dy) at t ms of dur
function glidePos(dx, dy, dur, curve, param, pts, t) {
  if (t >= dur) return [dx, dy];
  const f = glideShape(curve, param, pts, Math.floor((t * ONE) / dur));
  const sc = (d) => { const v = d * f; return v >= 0 ? Math.floor((v + ONE / 2) / ONE) : -Math.floor((-v + ONE / 2) / ONE); };
  return [sc(dx), sc(dy)];
}

// gamepad.c gp_level: one key's travel -> 0..32767 after the dead zone, the full point and the curve.
// p { dead, full (counts), curve (0 linear, 1 smooth, 2 aggressive = sqrt, 3 instant, 4 custom), pts [8] }
const GP_SHAPE = [S.linear, S.smooth, S.sqrt, S.linear, S.points];
function gpLevel(p, travel) {
  const dead = p.dead > 0 ? p.dead : 0, full = p.full > dead ? p.full : dead + 1, cv = p.curve ?? 0;
  if (travel <= dead) return 0;
  const shape = cv < 5 ? GP_SHAPE[cv] : S.linear;
  const c = { shape, invert: 0, param: 0, n: 0, pts: null, in0: dead, in1: cv === 3 ? dead : full, out0: 0, out1: 32767 };
  if (shape === S.points) { c.n = 4; c.pts = gpPoints(p.pts); }
  return evalDecoded(c, travel);
}

// ---- the shared maths: curve.c curve_sin / cos / log2i / exp2i / atan2 / curve_math (script VM 6 built-ins
// 45..51, bit-exact). Angles in integer form are turns (2^32 = one turn; the built-ins take 2^16ths of a turn).

// sin(pi / 2 w) in Q30, w = v / ONE in -1..1: curve.c sin_q30
function sinQ30(v) {
  const w2 = Math.floor((v * v) / 32768);
  let f = 172272;
  f = -5026995 + Math.floor((f * w2) / 32768);
  f = 85569306 + Math.floor((f * w2) / 32768);
  f = -693598668 + Math.floor((f * w2) / 32768);
  f = 1686629713 + Math.floor((f * w2) / 32768);
  return Math.floor((f * v) / 32768);
}
// a (uint32 turns) folded into -1/4..1/4 turn with the same sine
function fold(a) {
  const s = a | 0;
  return s > 2 ** 30 || s < -(2 ** 30) ? ((0x80000000 - (a >>> 0)) >>> 0) | 0 : s;
}
// sin of a (2^32 = one turn) in Q15
const sinTurn = (a) => Math.floor((sinQ30(Math.floor((fold(a >>> 0) + 16384) / 32768)) + 16384) / 32768);
const cosTurn = (a) => sinTurn(((a >>> 0) + 0x40000000) >>> 0);

// log2(x) in Q16, x >= 1 (uint32); INT_MIN for 0
function log2i(x) {
  x >>>= 0;
  if (!x) return INT_MIN;
  const msb = 31 - Math.clz32(x);
  let m = msb >= 15 ? x >>> (msb - 15) : x << (15 - msb), frac = 0;
  for (let b = 15; b >= 0; b--) {
    m = Math.floor((m * m) / 32768);
    if (m >= 0x10000) { m = Math.floor(m / 2); frac |= 1 << b; }
  }
  return msb * 65536 + frac;
}

// 2^(x / 65536) rounded, x in Q16 (int32): 0 below 2^-1, INT_MAX above 2^31
function exp2i(x) {
  let k = x >> 16, u = x & 0xffff;
  if (u) { k++; u = 0x10000 - u; }
  if (k > 31) return INT_MAX;
  if (k < -1) return 0;
  const m = exp2q30(u);
  return k >= 30 ? m * 2 ** (k - 30) : Math.floor((m + 2 ** (29 - k)) / 2 ** (30 - k));
}

// the angle of (x, y) in 2^16ths of a turn, 0..65535
const ATAN = [683485429, -225984201, 124024094, -59572956, 14939347];
function atan2(y, x) {
  let ax = Math.abs(x), ay = Math.abs(y);
  while (ax >= 65536 || ay >= 65536) { ax = Math.floor(ax / 2); ay = Math.floor(ay / 2); }
  const swap = ay > ax, lo = swap ? ax : ay, hi = swap ? ay : ax;
  if (!hi) return 0;
  const r = Math.floor((lo * 32768) / hi), w2 = Math.floor((r * r) / 32768);
  let f = ATAN[4];
  for (let i = 3; i >= 0; i--) f = ATAN[i] + Math.floor((f * w2) / 32768);
  let a = Math.floor((f * r + 2 ** 30) / 2 ** 31);
  if (swap) a = 16384 - a;
  if (x < 0) a = 32768 - a;
  return (y < 0 ? -a : a) & 0xffff;
}

// the VM 6 built-ins (curve_math): op in built-in order from 45 (sin) on; a, b int32
const MATH = ['sin', 'cos', 'pow', 'sqrt', 'exp2', 'log2', 'atan2'];
function math(op, a, b = 0) {
  switch (typeof op === 'string' ? MATH.indexOf(op) : op) {
    case 0: return sinTurn((a << 16) >>> 0);
    case 1: return cosTurn((a << 16) >>> 0);
    case 2: return pow(a, b < 0 ? 0 : b > 10000 ? 10000 : b);
    case 3: return a < 0 ? 0 : isqrt(a);
    case 4: return exp2i(a);
    case 5: return a < 1 ? INT_MIN : log2i(a);
    case 6: return atan2(a, b);
    default: return 0;
  }
}

module.exports = { MATH, math, sinTurn, cosTurn, log2i, exp2i, atan2, ONE, SHAPES, FLAGS: F, MAX_POINTS, normalise, encode, decode, toSpec, evaluate, evalDecoded, shapeQ15, pow, sample,
  SINE, EXPO, GLIDE_INVERT, glideParamOk, glideShape, glidePos, gpLevel, isqrt };
