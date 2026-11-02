// Web UI schema forms (web/ui/schema-form.js): settings controls generated from a schema v1 block.
// Runs on the sample fixture; also on refactor-drv's src/schema/*.json when that worktree is on this PC.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const F = require('../web/ui/schema-form');

const SAMPLE = require('./fixtures/schema-v1-sample.json');
const block = (id) => SAMPLE.blocks.find((b) => b.id === id);

test('fwOptions: one control per REST field, by type; reserved and json:false fields left out', () => {
  const c = F.controls(block('fwOptions'));
  const kind = Object.fromEntries(c.map((x) => [x.name, x.kind]));
  assert.strictEqual(kind.capsIndicator, 'toggle');
  assert.strictEqual(kind.capsColor, 'color');
  assert.strictEqual(kind.snapMode, 'select');
  assert.strictEqual(kind.idleMinutes, 'range');
  assert.strictEqual(kind.mode1EnterOff, 'toggle');                 // bits: one switch per bit name
  assert.ok(!c.some((x) => /^reserved/.test(x.name)));
  const idle = c.find((x) => x.name === 'idleMinutes');
  assert.deepStrictEqual([idle.min, idle.max, idle.step, idle.unit, idle.label], [0, 255, 1, 'min', 'Lighting off after idle']);
  assert.strictEqual(c.find((x) => x.name === 'compatMode').needs, 'compatMode');
});

test('skip: fields a page draws itself stay out', () => {
  const c = F.controls(block('fwOptions'), { skip: ['capsColor', 'mode1EnterOff'] });
  assert.ok(!c.some((x) => x.name === 'capsColor' || x.name === 'mode1EnterOff'));
  assert.ok(c.some((x) => x.name === 'mode2EnterOff'));
});

test('values: state / REST JSON <-> controls (colours as rrggbb, numeric enums as numbers)', () => {
  const c = Object.fromEntries(F.controls(block('options')).concat(F.controls(block('fwOptions'))).map((x) => [x.name, x]));
  assert.strictEqual(F.toInput(c.capsColor, [255, 0, 16]), '#ff0010');
  assert.strictEqual(F.fromInput(c.capsColor, '#ff0010'), 'ff0010');
  assert.strictEqual(F.fromInput(c.rtStability, '50'), 50);
  assert.strictEqual(F.fromInput(c.snapMode, 'first'), 'first');
  assert.strictEqual(F.fromInput(c.wasdSwap, 1), true);
  assert.strictEqual(F.fromInput(c.idleMinutes, '5'), 5);
  assert.strictEqual(F.outputText(c.idleMinutes, 5), '5 min');
});

test('html: names are the REST names, needs wraps the control, text is escaped', () => {
  const [c] = F.controls({ fields: [{ name: 'fancy', type: 'bool', label: 'A <b>', help: 'x & y', needs: 'fancyCap' }] });
  const h = F.html(c);
  assert.match(h, /name="fancy" data-schema="fancy"/);
  assert.match(h, /data-needs="fancyCap"/);
  assert.match(h, /A &lt;b&gt;/);
  assert.match(h, /x &amp; y/);
  assert.strictEqual(F.human('holdBarEscColor'), 'Hold bar esc color');
  assert.strictEqual(F.controls({ fields: [{ name: 'n', type: 'u16' }] })[0].kind, 'number');   // no range: a number box
});

const DRV = path.join(__dirname, '..', '..', 'drv-refactor', 'src', 'schema');
test('every settings block of the driver\'s schema makes controls without throwing', { skip: !fs.existsSync(DRV) && 'refactor-drv worktree not here' }, () => {
  for (const f of fs.readdirSync(DRV).filter((x) => x.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(DRV, f), 'utf8'));
    for (const b of j.blocks ?? []) for (const c of F.controls(b)) assert.ok(F.html(c).includes(`name="${c.name}"`), `${f} ${b.id} ${c.name}`);
  }
});

test('a settings block that exists only in the schema becomes a whole panel: fields, limits, units, labels, needs', () => {
  const demo = require('./fixtures/schema-demo.json').blocks[0];
  const h = F.panel(demo, { view: 'glow' });
  assert.match(h, /^<form class="panel wide" data-views="glow" data-schema-block="glow"/);
  assert.match(h, /<h2>Glow<\/h2>/);
  assert.match(h, /A made-up firmware feature/);
  assert.match(h, /name="enabled"[^>]*>.*Glow when idle/);
  assert.match(h, /Start after <output data-for="delay"><\/output><input type="range" name="delay" data-schema="delay" min="1" max="60" step="1">/);
  assert.match(h, /Seconds without a key press/);
  assert.match(h, /<select name="style"[^>]*><option value="soft">Soft<\/option><option value="pulse">Pulse<\/option><option value="wave">Wave<\/option>/);
  assert.match(h, /type="color" name="color"/);
  assert.ok(!h.includes('secret'), 'an unlabelled field is internal');
  const c = Object.fromEntries(F.controls(demo).map((x) => [x.name, x]));
  assert.strictEqual(F.outputText(c.fadeMs, 400), '400 ms');
  assert.strictEqual(F.fromInput(c.delay, '12'), 12);
});
