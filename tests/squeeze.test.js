// Bytecode squeezing (src/vm/squeeze.js, script VM 4): the dense form behaves like the program as
// compiled (it ends every scenario in the same state; it may finish a long handler in fewer passes, as
// it runs fewer instructions), is smaller, and uses each squeeze.
const test = require('node:test');
const assert = require('node:assert');
const V = require('../src/kbscript-vm');
const { squeeze, forKeyboard } = require('../src/vm/squeeze');
const { compileScript } = require('../src/kbscript');
const { build } = require('../scripts/script-fixture');

test('every end-to-end scenario: the dense program ends where the compiled one does, in fewer bytes', async () => {
  const cases = await build();
  let pairs = 0;
  for (const c of cases.filter((x) => x.name.endsWith(' (dense)'))) {
    const plain = cases.find((x) => x.name === c.name.replace(' (dense)', ''));
    const last = (x) => x.checks.filter((k) => k[0] === x.checks[x.checks.length - 1][0]);
    assert.deepStrictEqual(last(c), last(plain), c.name);
    assert.ok(c.code.length < plain.code.length, `${c.name}: ${c.code.length} < ${plain.code.length}`);
    assert.strictEqual(V.verify(c.code).code, V.VERIFY.OK);
    pairs++;
  }
  assert.strictEqual(pairs, 8);
});

const keySlot = (n) => ({ q: 8, w: 14, e: 3, r: 2 }[String(n).toLowerCase()]);
const compile = (src) => { const r = compileScript(src, { keySlot }); assert.ok(r.ok, JSON.stringify(r.errors)); return r.bytes; };
const ops = (bytes) => { const c = Array.from(bytes), out = []; for (let i = V.bodyOf(c); i < c.length; i += V.opSize(c[i])) out.push(c[i]); return out; };

test('the squeezes: one-byte forms, var += k, compare-and-branch, short jumps, the constant pool', () => {
  const src = `({ on, every, led, now }) => {
    let n = 0, t = 0;
    every(10, () => { n += 3; if (n > 100000) { n = 0; } t = now() & 123456789; if (t === 123456789) { led(0, 123456789); } });
  }`;
  const plain = compile(src), d = squeeze(plain);
  const o = ops(d.bytes);
  assert.ok(o.includes(V.OP.ADDV), 'n += 3 -> ADDV');
  assert.ok(o.some((x) => x >= V.OP.JFEQ && x <= V.OP.JFGE), 'n > 100000; JZ -> JFLE');
  assert.ok(o.some((x) => x >= V.OP.JMPS && x <= V.OP.JNZS) || o.some((x) => x >= V.OP.JFEQ), 'jumps');
  assert.ok(o.some((x) => x >= V.OP.LDS && x < V.OP.CALLS), 'LDS / STS');
  assert.ok(o.some((x) => x >= V.OP.CALLS && x < 0xe0), 'CALLS');
  assert.strictEqual(d.consts, 1, '123456789 three times -> one pool entry');
  assert.ok(d.bytes.length < plain.length * 0.8, `${d.bytes.length} of ${plain.length}`);
  // same behaviour
  const run = (code) => { const m = new V.Machine(code); m.start(0); const io = { travel: new Array(120).fill(0), down: new Set() }; for (let t = 0; t < 400; t++) m.process(io, t); return [...m.var.slice(0, 2)]; };
  assert.deepStrictEqual(run(d.bytes), run(plain));
});

test('identical handlers of different keys merge into one body that reads its key', () => {
  const src = `({ on, led }) => {
    on('press', 'Q', () => { led(8, 255); });
    on('press', 'W', () => { led(14, 255); });
    on('press', 'E', () => { led(3, 255); });
  }`;
  const plain = compile(src), d = squeeze(plain);
  assert.strictEqual(d.merged, 2, 'W and E use the body of Q');
  const entries = [0, 1, 2].map((h) => d.bytes[8 + 6 * h] | (d.bytes[9 + 6 * h] << 8));
  assert.strictEqual(new Set(entries).size, 1, 'one entry');
  const m = new V.Machine(d.bytes); m.start(0);
  const io = { travel: new Array(120).fill(0), down: new Set() };
  m.process(io, 0);
  const site = m.siteOf(14); io.down.add(site); io.travel[site] = 300;
  m.process(io, 1); m.process(io, 2);
  assert.strictEqual(m.ov.get(m.ledOfSite(site)), 255, 'W lights its own LED');
});

test('forKeyboard: a VM 4 keyboard gets the dense form, older ones the program as compiled', () => {
  const plain = compile('({ every, led }) => { every(30, () => { for (let k = 0; k < 90; k++) led(k, 1); }); }');
  assert.deepStrictEqual(forKeyboard(plain, 3).slice(4), Array.from(plain).slice(4));
  const d = forKeyboard(plain, 4);
  assert.ok(d.length < plain.length && d[3] === 4);
  assert.deepStrictEqual(forKeyboard(d, 4), d, 'dense stays as it is');
});
