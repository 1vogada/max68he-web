// Writes tests/fixtures/curve_vectors.h: stored curves (src/vm/curve.js encode) and what curve.js says
// for many inputs. The firmware's test_curve replays them through curve.c: the two must agree bit for bit.
// Copy the file to x68max-firmware firmware/common/test/fixtures/curve_vectors.h (or pass that path).
// Run: node scripts/curve-fixture.js [out.h]
const fs = require('fs');
const path = require('path');
const C = require('../src/vm/curve');

const SPECS = [
  'linear', 'easeIn', 'easeOut', 'easeInOut', 'smooth', 'sqrt',
  { shape: 'power', power: 2.2, in: [0, 400], out: [0, 1500] },
  { shape: 'power', power: 0.1 }, { shape: 'power', power: 0.7, in: [-1000, 1000] }, { shape: 'power', power: 25.5 },
  { shape: 'easeIn', power: 3 }, { shape: 'easeOut', power: 1.7, out: [255, 0] }, { shape: 'easeInOut', power: 4.5, in: [0, 500] },
  { shape: 'steps', steps: 2 }, { shape: 'steps', steps: 5, in: [0, 350], out: [0, 100] }, { shape: 'steps', steps: 255 },
  { points: [[0, 0], [0.5, 0.2], [1, 1]] },
  { points: [[0.1, 0.05], [0.4, 0.8], [0.4, 0.9], [0.95, 1]], in: [50, 330], out: [0, 32767] },
  { points: Array.from({ length: 16 }, (_, i) => [i / 15, ((i * 7) % 16) / 15]), invert: true },
  { shape: 'linear', invert: true, in: [0, 400], out: [0, 255] },
  { shape: 'smooth', in: [400, 0], out: [-1, -10] },
  { shape: 'sqrt', in: [100, 100], out: [3, 9] },
  { shape: 'linear', in: [-2147483648, 2147483647], out: [2147483647, -2147483648] },
  { shape: 'easeOut', in: [0, 1000000], out: [-50000, 2000000000] },
];

function inputs(c) {
  const lo = Math.min(c.in0, c.in1), hi = Math.max(c.in0, c.in1), xs = new Set([lo - 1, lo, hi, hi + 1, c.in0, c.in1]);
  for (let i = 0; i <= 96; i++) xs.add(Math.round(lo + ((hi - lo) * i) / 96));
  let r = 12345;   // a fixed xorshift: the same file every run
  for (let i = 0; i < 64; i++) { r ^= r << 13; r ^= r >>> 17; r ^= r << 5; xs.add(Math.round(lo + ((hi - lo) * ((r >>> 0) / 2 ** 32)))); }
  return [...xs].filter((x) => x >= -2147483648 && x <= 2147483647).sort((a, b) => a - b);
}

const bytes = [], vecs = [];
for (const s of SPECS) {
  const b = C.encode(s), off = bytes.length, c = C.decode(b).curve;
  bytes.push(...b);
  for (const x of inputs(c)) vecs.push([off, b.length, x, C.evalDecoded(c, x)]);
}
// the places on the curve: glide.c glide_shape (glides, mouse keys) and gamepad.c gp_level
const PTS = [[0, 0, 64, 200, 192, 40, 255, 255], [0, 0, 128, 0, 128, 255, 255, 255], [50, 40, 100, 90, 200, 200, 220, 230], [0, 0, 0, 0, 0, 0, 0, 0]];
const GLIDES = [[0, 0], [1, 200], [1, 30], [1, 2550], [1, 10], [1, 225], [2, 170], [3, 800], [3, 333], [4, 0], [5, 500], [5, -500], [5, 2000],
  [5, -2000], [5, 1], [5, -1], [6, 0], [7, 0, 0], [7, 0, 1], [7, 0, 2], [7, 0, 3], [8, 0], [9, 2], [9, 5], [9, 255], [0x81, 220], [0x84, 0], [0x85, 300], [0x87, 0, 2]];
const ts = [0, 1, 2, 31, 32, 33, 1000, 8191, 8192, 16383, 16384, 16385, 20000, 24576, 32000, 32767, 32768];
for (let i = 0; i <= 64; i++) ts.push(Math.round((i * C.ONE) / 64) + (i % 3) - 1);
const glv = [];
for (const [curve, param, pi] of GLIDES) for (const t of [...new Set(ts)].filter((v) => v >= 0 && v <= C.ONE)) glv.push([curve, param, pi ?? 0, t, C.glideShape(curve, param, PTS[pi ?? 0], t)]);
const GPS = [[0, 100, 1100], [1, 100, 1100], [2, 100, 1100], [3, 100, 1100], [4, 100, 1100, 0], [4, 0, 255, 2], [4, 30, 900, 3], [1, -5, 3], [0, 50, 50], [2, 0, 1]];
const gpv = [];
for (const [curve, dead, full, pi] of GPS) for (let tr = -10; tr <= 1300; tr += 7) gpv.push([curve, dead, full, pi ?? 0, tr, C.gpLevel({ curve, dead, full, pts: PTS[pi ?? 0] }, tr)]);
// the VM 6 maths built-ins (curve.c curve_math): [op, a, b, y]
const mv = [];
{
  let r = 98765;
  const rnd = () => { r ^= r << 13; r ^= r >>> 17; r ^= r << 5; return r | 0; };
  const edge = [0, 1, -1, 2, 3, 7, 100, 1000, 16383, 16384, 32767, 32768, 32769, 65535, 65536, 65537, 1 << 20, 2 ** 30, 2147483647, -2147483648, -32768, -65536, -65537];
  const xs = [...edge]; for (let i = 0; i < 160; i++) xs.push(rnd(), rnd() >> 12, rnd() >> 20);
  for (let a = 0; a < 65536; a += 509) xs.push(a);
  for (const x of xs) for (const op of [0, 1, 3, 4, 5]) mv.push([op, x, 0, C.math(op, x)]);
  for (let x = -40 * 65536; x <= 33 * 65536; x += 12289) mv.push([4, x, 0, C.math(4, x)]);
  const ts = [0, 1, 100, 5000, 16384, 20000, 32767, 32768, 40000, -5], ps = [0, 1, 50, 100, 150, 220, 300, 800, 801, 2550, 9999, 10000, 20000, -3];
  for (const t of ts) for (const p of ps) mv.push([2, t, p, C.math(2, t, p)]);
  for (let i = 0; i < 300; i++) { const t = (rnd() >>> 0) % 32769, p = (rnd() >>> 0) % 10001; mv.push([2, t, p, C.math(2, t, p)]); }
  const vs = [0, 1, -1, 2, 1000, -1000, 65535, 65536, -65536, 2147483647, -2147483648, 12345678, -7654321];
  for (const y of vs) for (const x of vs) mv.push([6, y, x, C.math(6, y, x)]);
  for (let i = 0; i < 400; i++) { const y = rnd() >> (i % 24), x = rnd() >> ((i * 7) % 24); mv.push([6, y, x, C.math(6, y, x)]); }
  for (let d = 0; d < 360; d += 5) { const y = Math.round(1000 * Math.sin((d * Math.PI) / 180)), x = Math.round(1000 * Math.cos((d * Math.PI) / 180)); mv.push([6, y, x, C.math(6, y, x)]); }
}
const hex = (a) => a.map((v) => '0x' + v.toString(16).padStart(2, '0')).join(',');
const lines = [];
for (let i = 0; i < bytes.length; i += 24) lines.push('  ' + hex(bytes.slice(i, i + 24)) + ',');
const n32 = (v) => (v === -2147483648 ? '(-2147483647 - 1)' : String(v));
const out = `/* Generated by max68he scripts/curve-fixture.js (src/vm/curve.js): do not edit. */
#ifndef CURVE_VECTORS_H
#define CURVE_VECTORS_H
#include <stdint.h>
typedef struct { uint16_t off, len; int32_t x, y; } curve_vector_t;
static const uint8_t curve_vector_bytes[${bytes.length}] = {
${lines.join('\n')}
};
#define CURVE_VECTOR_COUNT ${vecs.length}u
static const curve_vector_t curve_vectors[CURVE_VECTOR_COUNT] = {
${vecs.map((v) => `  { ${v[0]}, ${v[1]}, ${n32(v[2])}, ${n32(v[3])} },`).join('\n')}
};
/* glide.c glide_shape(curve, param, points[pts], t) = y, and gamepad.c gp_level({ curve, dead, full, points[pts] }, travel) = y */
static const uint8_t curve_glide_pts[${PTS.length}][8] = {
${PTS.map((p) => `  { ${p.join(', ')} },`).join('\n')}
};
typedef struct { uint8_t curve; int16_t param; uint8_t pts; int32_t t, y; } curve_glide_vector_t;
#define CURVE_GLIDE_COUNT ${glv.length}u
static const curve_glide_vector_t curve_glide_vectors[CURVE_GLIDE_COUNT] = {
${glv.map((v) => `  { ${v.join(', ')} },`).join('\n')}
};
typedef struct { uint8_t curve; int16_t dead, full; uint8_t pts; int16_t travel; int32_t y; } curve_gp_vector_t;
#define CURVE_GP_COUNT ${gpv.length}u
static const curve_gp_vector_t curve_gp_vectors[CURVE_GP_COUNT] = {
${gpv.map((v) => `  { ${v.join(', ')} },`).join('\n')}
};
/* curve.c curve_math(op, a, b) = y: the script VM 6 maths built-ins (op 0 sin .. 6 atan2) */
typedef struct { uint8_t op; int32_t a, b, y; } curve_math_vector_t;
#define CURVE_MATH_COUNT ${mv.length}u
static const curve_math_vector_t curve_math_vectors[CURVE_MATH_COUNT] = {
${mv.map((v) => `  { ${v[0]}, ${n32(v[1])}, ${n32(v[2])}, ${n32(v[3])} },`).join('\n')}
};
#endif
`;
const file = process.argv[2] || path.join(__dirname, '..', 'tests', 'fixtures', 'curve_vectors.h');
fs.writeFileSync(file, out);
console.log(`${file}: ${SPECS.length} curves, ${bytes.length} B, ${vecs.length} vectors, ${glv.length} glide, ${gpv.length} gamepad, ${mv.length} maths`);
