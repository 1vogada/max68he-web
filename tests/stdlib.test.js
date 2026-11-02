// The standard library (src/vm/stdlib): the hold bar / mode flash program goes after the user's program on a
// VM 5 'barProgram' keyboard, comes off again (any version, by its marker), never doubles, never reaches older
// firmware; it behaves like the deleted native holdbar.c on the reference VM; its runs stay short; the
// firmware's fixture (tests/fixtures/stdlib_bar.h, scripts/stdlib-fixture.js) is current.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const V = require('../src/kbscript-vm');
const SL = require('../src/vm/stdlib');
const F = require('../scripts/stdlib-fixture');

const FEAT = ['script', 'holdBar', 'modeFlash', 'barProgram'];
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

test('stdlib: added, taken off again, never twice, never for older firmware', () => {
  const { user } = F.programs();
  const both = SL.withLibs(user, { features: FEAT });
  assert.equal(V.verify(both).code, V.VERIFY.OK);
  assert.equal(V.vmNeeds(both), 5);
  assert.ok(same(SL.stripLibs(both).code, user), 'stripped: the user program byte for byte');
  assert.deepEqual(SL.stripLibs(both).libs, ['holdbar']);
  assert.ok(same(SL.withLibs(both, { features: FEAT }), both), 'idempotent');
  assert.ok(same(SL.withLibs(both, { features: ['script'] }), user), 'no barProgram: taken off');
  assert.ok(same(SL.withLibs(both, { features: FEAT, vm: 4 }), user), 'VM 4: taken off');
  assert.equal(SL.withLibs([], { features: [...FEAT, 'kaProgram'] }).length, 0, 'maps in the program, none: nothing');
  const alone = SL.withLibs([], { features: FEAT });
  assert.ok(alone.length > 0 && SL.stripLibs(alone).code.length === 0, 'engine keyboard: the bar alone, and off again');
});

test('stdlib: the firmware fixture is current', () => {
  assert.strictEqual(fs.readFileSync(F.FILE, 'utf8'), F.header(), 'regenerate: node scripts/stdlib-fixture.js (and copy it to the firmware)');
});

// the bar on the reference VM: LED k = bar key k
function machine() {
  const T = require('../src/kbcode-core').keyTable('max68he');
  const slots = ['Home', 'Del', 'PgUp', 'PgDn', 'Right'].map((n) => T.byName.get(n.toLowerCase()).slot);
  const m0 = new V.Machine([]);
  const sites = slots.map((s) => m0.siteOf(s));
  const m = new V.Machine(SL.withLibs([], { features: FEAT }), { ledOfSite: (s) => sites.indexOf(s) });
  m.start(0);
  m.ctx.opts = new Array(44).fill(0);
  let t = 0, runMax = 0;
  const run0 = m.run.bind(m);
  m.run = (b) => { const f = run0(b); if (!m.running) runMax = Math.max(runMax, m.steps); return f; };
  const lv = () => [0, 1, 2, 3, 4].map((k) => m.top.get(k)?.[1] ?? 0);
  return { m, step: (n) => { for (let i = 0; i < (n ?? 1); i++) { for (let p = 0; p < 3; p++) m.process({ travel: new Array(128).fill(0), down: new Set() }, t); t++; } }, lv, runMax: () => runMax };
}

test('stdlib bar: fill, fire flashes, mode flash, colours (the native answers)', () => {
  const { m, step, lv, runMax } = machine();
  step(3);
  m.bar.hold = 500; step(2);
  assert.deepEqual(lv(), [255, 255, 127, 0, 0], '50 %');
  assert.equal(m.top.get(0)[0], 0x00ff00, 'green');
  m.bar.hold = 0; m.bar.fired = 1; step(2);
  assert.deepEqual(lv(), [511, 511, 511, 511, 511], 'fires: all five on, over black');
  step(80);
  assert.deepEqual(lv(), [256, 256, 256, 256, 256], 'then the off phase');
  step(420);
  assert.deepEqual(lv(), [0, 0, 0, 0, 0], '3 flashes, then clear');
  m.bar.off = 1; step(2);
  assert.equal(m.top.get(0)[0], 0x404040, 'mode 1 off: dim white');
  step(170);
  assert.equal(m.top.size, 0, 'one flash (160 ms)');
  m.ctx.opts[24] = 0x01; m.bar.on = 1; step(5);
  assert.equal(m.top.size, 0, 'mode 1 enter flash off (options)');
  m.rq.flash = 2; m.rq.flashRgb = 0x123456; step(2);
  assert.equal(m.top.get(0)[0], 0x123456, 'flash(): its colour');
  assert.ok(runMax() <= 400, `a run stays short (${runMax()} instructions)`);
});

test('stdlib bar: idle costs little', () => {
  const { m, step } = machine();
  step(3);
  const used = m.runs;
  step(100);
  assert.ok(m.runs - used <= 300, 'three handlers a millisecond');
  assert.equal(m.top.size, 0);
});
