// Script VM 6: the maths built-ins 45..51 (sin cos pow sqrt exp2 log2 atan2), integer, on the firmware's curve.h
// curve_math. src/vm/curve.js math() is the twin (bit-exact: the "maths" vectors in tests/fixtures/curve_vectors.h,
// replayed by the firmware's test_curve), the compiler calls them (or folds constants), the reference VM runs them.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const C = require('../src/vm/curve');
const V = require('../src/kbscript-vm');
const Q = require('../src/vm/squeeze');
const { compileScript } = require('../src/kbscript');

const TURN = 2 * Math.PI;

test('maths twin: close to the real functions', () => {
  let es = 0, ea = 0, el = 0;
  for (let a = 0; a < 65536; a += 3) {
    es = Math.max(es, Math.abs(C.math('sin', a) - 32768 * Math.sin((a / 65536) * TURN)), Math.abs(C.math('cos', a) - 32768 * Math.cos((a / 65536) * TURN)));
  }
  for (let y = -2000; y <= 2000; y += 53) for (let x = -2000; x <= 2000; x += 47) {
    const t = (Math.atan2(y, x) / TURN) * 65536;
    let d = Math.abs(C.math('atan2', y, x) - (t < 0 ? t + 65536 : t));
    if (d > 32768) d = 65536 - d;
    ea = Math.max(ea, d);
  }
  for (let v = 1; v < 2e9; v += Math.floor(v / 3) + 1) el = Math.max(el, Math.abs(C.math('log2', v) - 65536 * Math.log2(v)));
  assert.ok(es <= 1.1 && ea <= 1.1 && el <= 6, `sin ${es}, atan2 ${ea}, log2 ${el}`);
  assert.strictEqual(C.math('sin', 16384), 32768);
  assert.strictEqual(C.math('sin', 65536 + 16384), 32768, 'angles wrap');
  assert.strictEqual(C.math('cos', 32768), -32768);
  assert.strictEqual(C.math('pow', 16384, 200), 8192);
  assert.strictEqual(C.math('pow', 16384, -5), 32768, 'p < 0: as 0');
  assert.strictEqual(C.math('sqrt', 1000000), 1000);
  assert.strictEqual(C.math('sqrt', -9), 0);
  assert.strictEqual(C.math('exp2', 10 * 65536), 1024);
  assert.strictEqual(C.math('exp2', -2 * 65536), 0);
  assert.strictEqual(C.math('exp2', 32 * 65536), 2147483647);
  assert.strictEqual(C.math('log2', 1024), 10 * 65536);
  assert.strictEqual(C.math('log2', 0), -2147483648);
  assert.strictEqual(C.math('exp2', C.math('log2', 1000)), 1000, 'exp2 undoes log2');
  assert.deepStrictEqual([C.math('atan2', 0, 0), C.math('atan2', 0, 9), C.math('atan2', 9, 0), C.math('atan2', 0, -9), C.math('atan2', -9, 0)],
    [0, 0, 16384, 32768, 49152]);
});

test('maths vectors: the fixture the firmware replays is what curve.js says now', () => {
  const h = fs.readFileSync(path.join(__dirname, 'fixtures', 'curve_vectors.h'), 'utf8');
  const body = h.slice(h.indexOf('curve_math_vectors['));
  const rows = [...body.matchAll(/\{ (\d+), (-?\d+|\(-2147483647 - 1\)), (-?\d+|\(-2147483647 - 1\)), (-?\d+|\(-2147483647 - 1\)) \}/g)];
  const n = (s) => (s.startsWith('(') ? -2147483648 : Number(s));
  assert.ok(rows.length > 4000, `${rows.length} vectors`);
  for (const [, op, a, b, y] of rows) assert.strictEqual(C.math(+op, n(a), n(b)), n(y), `op ${op} (${a}, ${b})`);
});

function run(bytes, info) {
  const m = new V.Machine(bytes);
  assert.ok(m.start(0));
  for (let t = 0; t < 3; t++) m.process({ travel: new Array(120).fill(0), down: new Set() }, t);
  assert.strictEqual(m.fault, V.FAULT.NONE);
  return Object.fromEntries(Object.entries(info.globals).map(([k, g]) => [k, m.var[g.slot]]));
}

test('VM 6: the compiler calls the built-ins, the reference VM runs them, plain and squeezed', () => {
  const r = compileScript(`({ sin, cos, pow, sqrt, exp2, log2, atan2, setting }) => {
    let x = setting(200) + 16385;            // -1 + 16385: not a constant
    let s = sin(x), c = cos(x), p = pow(x, 220), q = sqrt(x * 100), e = exp2(x * 8), l = log2(x), a = atan2(x - 20000, -x);
    let m = Math.sqrt(x);
  }`);
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.info.vm, 6);
  const x = 16384;
  const want = { x, s: C.math('sin', x), c: C.math('cos', x), p: C.math('pow', x, 220), q: C.math('sqrt', x * 100), e: C.math('exp2', x * 8),
    l: C.math('log2', x), a: C.math('atan2', x - 20000, -x), m: 128 };
  const plain = V.withAbi(r.bytes, 6), dense = Q.forKeyboard(r.bytes, 6);
  assert.strictEqual(plain[3], 6, 'states ABI 6');
  for (const b of [plain, dense]) {
    assert.strictEqual(V.verify(b).code, V.VERIFY.OK);
    assert.deepStrictEqual(run(b, r.info), want);
  }
  assert.deepStrictEqual(V.verify([...plain.slice(0, 3), 7, ...plain.slice(4)]), { code: V.VERIFY.ABI, off: 3 });
});

test('VM 6: constant arguments fold at compile time (no VM 6 needed)', () => {
  const r = compileScript('({ sin, atan2, sqrt }) => { let a = sin(16384), b = atan2(1, 0), c = sqrt(81) + 1; }');
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.info.vm, 1);
  assert.deepStrictEqual(run(V.withAbi(r.bytes, 6), r.info), { a: 32768, b: 16384, c: 10 });
});

test('VM 6: errors say what to do', () => {
  const errs = (src) => compileScript(src).errors.map((e) => e.message).join(' | ');
  assert.match(errs('({ sin }) => { let a = sin(1, 2); }'), /sin\(angle\) takes 1 argument/);
  assert.match(errs('({ pow }) => { let a = pow(1); }'), /pow\(t, p\) takes 2 arguments/);
  assert.match(errs('() => { let a = Math.sin(1); }'), /65536ths of a turn/);
});
