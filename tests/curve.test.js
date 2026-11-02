// The shared curve: src/vm/curve.js (twin of firmware curve.c; bit-exact vectors in tests/fixtures/curve_vectors.h,
// replayed by the firmware's test_curve), the VM 5 built-in curve(k, x) (compiler, constant pool, squeeze, reference
// VM), kb.curve(...) in kbcode and its translations, and the read-only preview (src/features/curve/).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const C = require('../src/vm/curve');
const V = require('../src/kbscript-vm');
const Q = require('../src/vm/squeeze');
const { compileScript } = require('../src/kbscript');
const K = require('../src/kbcode');
const F = require('../src/features/curve');

test('curve.js: shapes at a glance', () => {
  const at = (s, t) => C.evaluate(s, Math.round(t * C.ONE)) / C.ONE;
  assert.equal(at('linear', 0.3), Math.round(0.3 * C.ONE) / C.ONE);
  assert.equal(at('easeIn', 0.5), 0.25);
  assert.equal(at('easeOut', 0.5), 0.75);
  assert.ok(Math.abs(at('smooth', 0.25) - 0.15625) < 1e-4);
  assert.ok(Math.abs(at('sqrt', 0.25) - 0.5) < 1e-4);
  assert.ok(Math.abs(at({ shape: 'power', power: 2.2 }, 0.5) - 0.5 ** 2.2) < 1e-4);
  assert.deepStrictEqual([0, 0.2, 0.4, 0.7, 1].map((t) => at({ shape: 'steps', steps: 3 }, t)), [0, 0, 0.5, 1, 1]);
  assert.ok(Math.abs(at({ points: [[0, 0], [0.5, 0.2], [1, 1]] }, 0.75) - 0.6) < 0.01);
  assert.equal(at({ shape: 'linear', invert: true }, 0.25), 0.75);
  // ranges, clamping, backwards
  const glow = { shape: 'linear', in: [0, 350], out: [0, 255] };
  assert.deepStrictEqual([-10, 0, 175, 350, 999].map((x) => C.evaluate(glow, x)), [0, 0, 128, 255, 255]);
  assert.deepStrictEqual([0, 400].map((x) => C.evaluate({ shape: 'linear', in: [400, 0], out: [10, 20] }, x)), [20, 10]);
});

test('curve.js: the stored form, its sizes and refusals', () => {
  assert.equal(C.encode('easeIn').length, 1);
  assert.equal(C.encode({ shape: 'easeIn', power: 2 }).length, 1, 'the default power is not stored');
  assert.equal(C.encode({ shape: 'power', power: 2.2, in: [0, 400], out: [0, 1500] }).length, 8);
  assert.equal(C.encode({ points: [[0, 0], [0.5, 0.2], [1, 1]] }).length, 8);
  assert.equal(C.encode({ points: Array.from({ length: 16 }, (_, i) => [i / 15, i / 15]) }).length, 34);
  for (const s of ['sqrt', { shape: 'steps', steps: 9, invert: true }, { shape: 'easeOut', power: 0.7, in: [-5, 5], out: [-2147483648, 2147483647] },
    { points: [[0.1, 0], [0.1, 1], [1, 0.5]], in: [100, 300] }]) {
    const b = C.encode(s), d = C.decode(b);
    assert.equal(d.used, b.length);
    assert.deepStrictEqual(C.encode(C.toSpec(d.curve)), b, JSON.stringify(s));
  }
  for (const [s, re] of [['wobbly', /shape 'wobbly'/], [{ shape: 'power' }, /needs its exponent/], [{ shape: 'power', power: 30 }, /0.1..25.5/],
    [{ shape: 'steps', steps: 1 }, /2..255/], [{ points: [[0, 0]] }, /2..16/], [{ points: [[0.5, 0], [0.2, 1]] }, /go back/],
    [{ shape: 'sqrt', power: 2 }, /takes no power/], [{ shape: 'linear', in: [0, 0.5] }, /whole numbers/]]) {
    assert.throws(() => C.encode(s), re);
  }
  assert.equal(C.decode([9]), null);
  assert.equal(C.decode([C.SHAPES.indexOf('power')]), null);
});

test('curve.js: the fixture the firmware replays is current', () => {
  const file = path.join(__dirname, 'fixtures', 'curve_vectors.h');
  const before = fs.readFileSync(file, 'utf8');
  const tmp = path.join(require('os').tmpdir(), `curve_vectors_${process.pid}.h`);
  require('child_process').execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'curve-fixture.js'), tmp]);
  assert.equal(fs.readFileSync(tmp, 'utf8'), before, 'run node scripts/curve-fixture.js and copy it to the firmware');
  fs.unlinkSync(tmp);
});

// a program's LOAD on the reference VM -> its globals
function run(bytes, info) {
  const m = new V.Machine(bytes);
  assert.ok(m.start(0));
  const io = { travel: new Array(120).fill(0), down: new Set() };
  for (let t = 0; t < 5; t++) m.process(io, t);
  return Object.fromEntries(Object.entries(info.globals).map(([n, g]) => [n, m.var[g.slot]]));
}

test('VM 5: curve(k, x) from the constant pool, plain and squeezed', () => {
  const glow = { shape: 'power', power: 2.2, in: [0, 400], out: [0, 1500] };
  const r = compileScript(`({ curve }) => {
    let a = curve('glow', 200), b = curve('easeIn', 100, 0, 400, 0, 255), c = curve('glow', 999), d = curve('glow', 200);
    let big = 100000 + 100000 + 100000;   // a literal the squeezer pools after the curves
  }`, { curves: { glow } });
  assert.deepStrictEqual(r.errors, []);
  assert.equal(r.info.vm, 5);
  assert.deepStrictEqual(r.info.curves.map((c) => [c.name, c.k, c.bytes]), [['glow', 0, 8], ['easeIn', 2, 7]], 'one copy each, word aligned');
  const want = { a: C.evaluate(glow, 200), b: C.evaluate({ shape: 'easeIn', in: [0, 400], out: [0, 255] }, 100), c: 1500, d: C.evaluate(glow, 200), big: 300000 };
  const plain = V.withAbi(r.bytes, 5), dense = Q.forKeyboard(r.bytes, 5);
  assert.equal(plain[3], 5);
  assert.ok(dense.length < plain.length, `squeezed ${dense.length} < ${plain.length}`);
  for (const b of [plain, dense]) {
    assert.equal(V.verify(b).code, V.VERIFY.OK);
    assert.deepStrictEqual(run(b, r.info), want);
  }
});

test('VM 5: curve() errors say what to do', () => {
  const errs = (src, curves) => compileScript(src, { curves }).errors.map((e) => e.message).join(' | ');
  assert.match(errs("({ curve }) => { let a = curve('glo', 1); }"), /no curve named 'glo'/);
  assert.match(errs("({ curve }) => { let a = curve('power', 1); }"), /no curve named 'power'/);
  assert.match(errs("({ curve }) => { let a = curve('g', 1, 0, 2); }", { g: { shape: 'sqrt' } }), /has its ranges already/);
  assert.match(errs("({ curve, depth }) => { let a = curve('linear', 1, depth(0), 9); }"), /from must be a constant/);
  assert.match(errs("({ curve }) => { let a = curve('linear'); }"), /curve\('name', x\)/);
  // a bad k at run time: fault argument (as the firmware)
  const r = compileScript("({ curve }) => { let a = curve('linear', 1, 0, 9); }");
  const b = V.withAbi(r.bytes, 5), at = b.findIndex((x, i) => x === V.OP.PUSH8 && b[i + 1] === 0 && b[i + 4] === V.OP.CALL && b[i + 5] === V.FN.curve);
  assert.ok(at > 0);
  b[at + 1] = 7;
  const m = new V.Machine(b);
  m.start(0); m.process({ travel: [], down: new Set() }, 0);
  assert.equal(m.fault, V.FAULT.ARG);
});

test('kbcode: kb.curve where a number becomes another', async () => {
  const r = await K.check(`
kb.key('W').when('press').do(kb.mouse.move('up', { curve: kb.curve('power', 2.2).range(100, 1500).from(0.5, 3), speedBy: 'pressure' }));
kb.key('S').when('press').do(kb.mouse.move('down', { curve: kb.curve('easeOut').from(0, 600) }));
kb.key('E').when('down', 1).do(kb.gamepad.axisDepth('LT', kb.curve('linear').from(0.5, 3.5)));
kb.gamepad.settings({ curve: kb.curve({ points: [[0, 0], [0.3, 0.1], [0.7, 0.8], [1, 1]] }).from(0.2, 3.2) });
kb.onKeyboard(({ on, led, depth, curve }) => { on('down', 'Q', 10, (k) => { led(k, curve('glow', depth(k)) << 16); }); },
  { curves: { glow: kb.curve('easeIn').from(0, 350).range(0, 255) } });
`, { keyboard: null });
  assert.deepStrictEqual(r.errors, []);
  const rule = (k) => r.plan.keyActions.maps.find((m) => m.key === k).rules[0].do;
  assert.deepStrictEqual(rule('W'), { mouseKeys: 'up', curve: 'easeIn', power: 2.2, start: 100, max: 1500, pressFrom: 0.5, pressTo: 3, speedBy: 'pressure' });
  assert.deepStrictEqual(rule('S'), { mouseKeys: 'down', curve: 'easeOut', rampMs: 600 });
  assert.deepStrictEqual(rule('E'), { axis: 'LT', from: 0.5, to: 3.5 });
  assert.equal(r.plan.script.vm, 5);
  const bad = await K.check(`kb.key('A').when('press').do(kb.mouse.move('up', { curve: kb.curve({ points: [[0, 0], [1, 1]] }) }));
kb.onKeyboard(({ curve }) => { let a = curve('x', 1); }, { curves: { x: 'easeIn' } });`, { keyboard: null });
  const msgs = bad.errors.map((e) => `${e.line}: ${e.message}`);
  assert.ok(msgs.some((m) => /^1: mouse keys: curve 'points' doesn't fit here/.test(m)), msgs.join('\n'));
  assert.ok(msgs.some((m) => /curves.x is not a kb.curve/.test(m)), msgs.join('\n'));
  assert.equal(msgs.filter((m) => m.startsWith('1:')).length, 1, 'one error for the refused curve');
});

test('curve feature: preview (read only) and MCP', async () => {
  const p = await F.preview("kb.curve('power', 2.2).from(0, 400).range(0, 1500)", 8);
  assert.equal(p.size, 8);
  assert.equal(p.bytes, 'e6 16 00 a0 06 00 b8 17');
  assert.deepStrictEqual(p.samples[0], [0, 0]);
  assert.deepStrictEqual(p.samples[8], [400, 1500]);
  assert.equal(p.shape.length, 9);
  await assert.rejects(F.preview('process.exit()'), /one kb.curve/);
  const httpError = (s, m) => Object.assign(new Error(m), { status: s });
  const shapes = await F.routes['GET /api/curve/shapes']({}, { httpError });
  assert.ok(shapes.shapes.points);
  await assert.rejects(F.routes['POST /api/curve/preview']({ curve: { shape: 'nope' } }, { httpError }), (e) => e.status === 400);
  const tool = F.mcp({ z: require('zod').z })[0];
  const out = await tool.run({ curve: { shape: 'sqrt', in: [0, 100], out: [0, 10] }, samples: 4 });
  assert.deepStrictEqual(JSON.parse(out.content[0].text).samples, [[0, 0], [25, 5], [50, 7], [75, 9], [100, 10]]);
});

test('kbcode: kb.curve on a sequence glide and the gamepad', async () => {
  const r = await K.check(`kb.sequence([{ event: 'move', dx: 100, dy: 0, over: 400, curve: kb.curve('easeOut', 3) },
  { event: 'move', dx: 0, dy: 50, over: 300, curve: kb.curve({ points: [[0, 0], [0.2, 0.5], [0.8, 0.9], [1, 1]] }) }]);
kb.gamepad.settings({ curve: kb.curve('sqrt').from(0.3, 3) });`, { keyboard: null });
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.plan.sequence.text.map((s) => [s.curve, s.power ?? s.points]), [['easeOut', 3], ['points', [[0, 0], [51, 128], [204, 230], [255, 255]]]]);
  const g = await K.check("kb.gamepad.settings({ curve: kb.curve('steps', 4) });", { keyboard: null });
  assert.match(g.errors[0].message, /gamepad curve: linear, smooth, sqrt or 4 points/);
});

test('curve rewire: mouse keys and sequence glides take every shape (sqrt, steps, invert, power 0.1..25.5)', async () => {
  const T = require('../src/features/curve/translate');
  const c = (spec) => ({ $curve: spec });
  assert.deepStrictEqual(T.mouseKeys({ mouseKeys: 'up', curve: c('sqrt') }), { mouseKeys: 'up', curve: 'sqrt' });
  assert.deepStrictEqual(T.mouseKeys({ mouseKeys: 'up', curve: c({ shape: 'steps', steps: 3, invert: true }) }), { mouseKeys: 'up', curve: 'steps', steps: 3, invert: true });
  assert.deepStrictEqual(T.mouseKeys({ mouseKeys: 'up', curve: c({ shape: 'power', power: 12 }) }), { mouseKeys: 'up', curve: 'easeIn', power: 12 });
  assert.deepStrictEqual(T.seqMove({ event: 'move', curve: c({ shape: 'easeOut', invert: true }) }), { event: 'move', curve: 'easeOut', invert: true });
  assert.deepStrictEqual(T.seqMove({ event: 'move', curve: c({ points: [[0, 0], [0.2, 0.5], [0.8, 0.9], [1, 1]], invert: true }) }).invert, true);
  // the mouse keys rule: curve id 9 | 0x80, param 3; read back the same
  const M = require('../src/features/key-actions/modes');
  const r = await K.check(`kb.key('W').when('press').do(kb.mouse.move('up', { curve: kb.curve('steps', 3).invert(), rampMs: 300 }));
kb.key('S').when('press').do(kb.mouse.move('down', { curve: kb.curve('sqrt'), rampMs: 300 }));`, { keyboard: null });
  assert.deepStrictEqual(r.errors, []);
  const w = r.plan.keyActions.maps.find((m) => m.key === 'W').rules[0].do;
  assert.deepStrictEqual(w, { mouseKeys: 'up', curve: 'steps', steps: 3, invert: true, rampMs: 300 });
  assert.ok(M && typeof M === 'object');
  // the walker's check takes them, the glide twin evaluates them
  const C = require('../src/vm/curve');
  assert.ok(C.glideParamOk(9 | 0x80, 3) && C.glideParamOk(8, 0) && C.glideParamOk(1, 2550) && !C.glideParamOk(1, 9) && !C.glideParamOk(10, 0));
  assert.deepStrictEqual([0, 0.4, 0.8].map((t) => C.glideShape(9 | 0x80, 3, null, Math.round(t * C.ONE))), [C.ONE, C.ONE / 2, 0]);
  assert.ok(Math.abs(C.glideShape(4, 0, null, C.ONE / 4) / C.ONE - (1 - Math.cos(Math.PI / 4)) / 2) < 2e-5, 'sine');
  assert.ok(Math.abs(C.glideShape(5, 500, null, C.ONE / 2) / C.ONE - Math.expm1(2.5) / Math.expm1(5)) < 1e-4, 'expo');
  // a sequence glide: sqrt, steps, inverted in text and JSON
  const { parseSequence, sequenceMoves } = require('../src/features/sequences/sequence');
  const arg = (txt) => parseSequence(txt)[2];
  assert.deepStrictEqual([arg('move 100 0 over 1s sqrt').delay, arg('move 100 0 over 1s steps 5').a, arg('move 100 0 over 1s ease in inverted').delay], [8, 5, 0x81]);
  const mv = sequenceMoves([{ event: 'move', dx: 100, dy: 0, over: 1000, curve: 'steps', steps: 3, invert: true }]).moves[0];
  assert.deepStrictEqual([mv.curve, mv.steps, mv.invert, mv.f(0), mv.f(0.5)], ['steps', 3, true, 1, 0.5]);
});
