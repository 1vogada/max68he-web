// Mode start / end triggers, depth tests and glide curves (the rule walker's extras, STATUS [40] bit4), and
// "or" / "not" conditions as exclusive rules: blocks -> rules JSON -> wire -> dense table -> the walker twin.
const test = require('node:test');
const assert = require('node:assert');
const B = require('../web/key-blocks-compile');
const K = require('../web/key-blocks-core');
const RT = require('../src/vm/rule-table');
const { parseSpec, fromRecord, walkerOnly } = require('../src/features/key-actions/spec');
const { Walker } = require('../src/vm/rules-walker');

const MODES = [{ id: 1, name: 'Mouse' }, { id: 2, name: 'Game' }, { id: 3, name: '' }];
let n = 0;
const blk = (type, fields = {}, extra = {}) => ({ type, id: `b${++n}`, fields, ...extra });
const SLOT = { Esc: 0, W: 14, A: 28, F: 31, X: 45, Fn: 80, LCtrl: 5 };
const keySlot = (k) => SLOT[k];

test('when mode starts / ends: the hat compiles to modeStart / modeEnd rules on a spare key, and back', () => {
  const start = blk('kb_when_mode', { MODE: '2', EDGE: 'start' }, { x: 0, y: 0 });
  start.next = { block: blk('kb_flash', { TIMES: 2, COLOR: 'default' }) };
  const end = blk('kb_when_mode', { MODE: '2', EDGE: 'end' }, { x: 0, y: 100 });
  end.next = { block: blk('kb_key', { OP: 'tap', KEY: 'F' }) };
  const r = B.compile({ blocks: { blocks: [start, end] } }, { modes: MODES, walkerExtras: true });
  assert.deepStrictEqual(r.warnings, {});
  const { maps } = r.batch();
  assert.deepStrictEqual(maps, [{ key: 'Esc', rules: [{ when: 'modeStart', of: 'Game', do: { flash: true, times: 2 } }, { when: 'modeEnd', of: 'Game', do: { key: 'F' } }] }]);
  assert.strictEqual(K.sentence(r.blocks[0], MODES), 'When mode Game starts: flash the hold bar 2 times (green)');
  const ws = JSON.stringify(B.decompile(maps, MODES));
  assert.match(ws, /"type":"kb_when_mode","id":"[^"]+","fields":\{"MODE":"2","EDGE":"start"\}/);
  assert.match(ws, /"type":"kb_when_mode","id":"[^"]+","fields":\{"MODE":"2","EDGE":"end"\}/);
  // it rides on a key that already has blocks when that key has room
  const hat = blk('kb_when_pressed', { KEY: 'W' }, { x: 0, y: 200 });
  hat.next = { block: blk('kb_key', { OP: 'tap', KEY: 'A' }) };
  const r2 = B.compile({ blocks: { blocks: [start, hat] } }, { modes: MODES, walkerExtras: true });
  assert.deepStrictEqual(r2.batch().maps.map((m) => m.key), ['W']);
  // older firmware: warned
  assert.match(Object.values(B.compile({ blocks: { blocks: [start] } }, { modes: MODES, walkerExtras: false }).warnings).flat().join(), /newer open firmware/);
});

test('modeStart / modeEnd, deeper / notDeeper and a glide curve: wire, dense bytes, decode, JSON back', () => {
  const ctx = { slotOf: (k) => keySlot(k), modeOf: (m) => (Number.isInteger(m) ? m : MODES.find((x) => x.name === m).id), self: SLOT.Esc, parts: true };
  const spec = { key: 'Esc', rules: [
    { when: 'modeStart', of: 'Game', do: { key: 'F' } },
    { when: 'modeEnd', of: 2, mode: 'toggle', do: { key: 'A' } },
    { when: 'press', mode: 'while', if: { deeper: { key: 'W', mm: 1.5 } }, do: { key: 'X' } },
    { when: 'press', if: { notDeeper: { key: 'W', mm: 2 }, mode: 'Mouse' }, do: { glide: [100, 0], ms: 200, curve: 'linear' } },
  ] };
  const wire = parseSpec(spec, ctx);
  assert.deepStrictEqual(wire.rules.slice(0, 2).map((x) => [x.trigger, x.tval]), [[7, 2], [7, 0x42]]);
  assert.deepStrictEqual(wire.rules[2].need.depth, { slot: SLOT.W, mm10: 15 });
  assert.deepStrictEqual(wire.rules[3].need.depth, { slot: SLOT.W, mm10: 20, not: true });
  assert.strictEqual(wire.rules[3].curve, 0);
  assert.ok(wire.rules.every(walkerOnly), 'all four need the walker');
  const enc = RT.encode({ modes: MODES, maps: [spec] }, { keySlot });
  assert.deepStrictEqual(enc.errors, []);
  assert.ok(RT.check(enc.rules).ok, 'the dense table checks');
  const back = RT.decode(enc.rules)[0];
  assert.deepStrictEqual(back.rules.map((x) => [x.trigger, x.tval, x.need?.depth ?? null, x.curve ?? null]),
    [[7, 2, null, null], [7, 0x42, null, null], [5, 0, { slot: SLOT.W, mm10: 15 }, null], [5, 0, { slot: SLOT.W, mm10: 20, not: true }, 0]]);
  const json = fromRecord(back, 'Esc', { modeName: (id) => MODES.find((m) => m.id === id)?.name ?? '', keyName: (s) => Object.keys(SLOT).find((k) => SLOT[k] === s) });
  assert.deepStrictEqual(json.rules.map((x) => [x.when, x.of ?? null, x.if ?? null]), [['modeStart', 'Game', null], ['modeEnd', 'Game', null],
    ['press', null, { deeper: { key: 'W', mm: 1.5 } }], ['press', null, { mode: 'Mouse', notDeeper: { key: 'W', mm: 2 } }]]);
  assert.strictEqual(json.rules[3].do.curve, 'linear');
  // refusals
  const bad = (r, re) => assert.throws(() => parseSpec({ key: 'Esc', rules: [r] }, ctx), re);
  bad({ when: 'modeStart', do: { key: 'F' } }, /takes of/);
  bad({ when: 'modeStart', of: 2, mode: 'while', do: { key: 'F' } }, /mode "while"/);
  bad({ when: 'press', of: 2, do: { key: 'F' } }, /of \(the mode\) goes with/);
  bad({ when: 'press', if: { deeper: { key: 'W', mm: 4.5 } }, do: { key: 'F' } }, /0\.1\.\.4\.0 mm/);
  bad({ when: 'press', if: { deeper: { key: 'W', mm: 1 }, notDeeper: { key: 'W', mm: 2 } }, do: { key: 'F' } }, /one depth test/);
  bad({ when: 'press', do: { glide: [100, 0], ms: 200, curve: 'points' } }, /curve is/);
  // a hold of any length up to 65.535 s
  assert.strictEqual(parseSpec({ key: 'Esc', rules: [{ when: 'hold', ms: 65535, do: { key: 'F' } }] }, ctx).rules[0].tval, 65535);
});

test('the walker twin: a mode starting / ending fires its rules once; the key keeps typing; depth tests are live', () => {
  const spec = [{ key: 'Esc', rules: [{ when: 'modeStart', of: 2, do: { key: 'F' } }, { when: 'modeEnd', of: 2, do: { key: 'A' } }] },
    { key: 'X', rules: [{ when: 'press', mode: 'while', if: { deeper: { key: 'W', mm: 1.5 } }, do: { key: 'F' } }] }];
  const enc = RT.encode({ modes: MODES, maps: spec }, { keySlot });
  const site = (slot) => slot;   // a flat test board: site = slot
  const vm = { modes: 0, ctx: { profile: 0 }, rq: { on: 0, off: 0, tog: 0 }, mdx: 0, mdy: 0, mwh: 0, siteOf: site, cmmToCounts: (c) => c };
  const w = new Walker(vm, enc.rules);
  const travel = new Array(128).fill(0), down = new Set();
  let now = 0;
  const pass = () => { w.pass(travel, down, now, false); now++; };
  pass(); pass();
  assert.deepStrictEqual(w.keys, []);
  vm.modes = 2; pass();
  assert.deepStrictEqual(w.keys, [0x09], 'mode 2 starts: F taps');
  for (let i = 0; i < 20; i++) pass();
  assert.deepStrictEqual(w.keys, [], 'once');
  vm.modes = 0; pass();
  assert.deepStrictEqual(w.keys, [0x04], 'mode 2 ends: A taps');
  for (let i = 0; i < 20; i++) pass();
  travel[SLOT.Esc] = 200; down.add(SLOT.Esc); pass(); pass();
  assert.ok(!w.rmute.has(SLOT.Esc), 'Esc still types (a mode rule never claims its key)');
  travel[SLOT.Esc] = 0; down.delete(SLOT.Esc); pass(); pass();
  travel[SLOT.W] = 200; down.add(SLOT.W); pass();
  travel[SLOT.X] = 200; down.add(SLOT.X); pass(); pass();
  assert.deepStrictEqual(w.keys, [0x09], 'W at 2 mm: X holds F');
  travel[SLOT.W] = 100; pass();
  assert.deepStrictEqual(w.keys, [], 'W back to 1 mm: F let go');
});

test('kbcode: key.when("modeStart", mode) and the rebuilt text compile back to the same rules', () => {
  const TR = require('../src/vm/rule-tree');
  const table = { modes: [{ id: 2, name: 'Game' }], maps: [{ key: 'Esc', rules: [{ when: 'modeStart', of: 'Game', do: { key: 'F' } }, { when: 'modeEnd', of: 2, do: { key: 'A' } }] }] };
  const text = TR.toKbcode(table);
  assert.match(text, /kb\.key\("Esc"\)\.when\("modeStart", "Game"\)\.do\(\{"key":"F"\}\);/);
  assert.match(text, /kb\.key\("Esc"\)\.when\("modeEnd", 2\)\.do\(\{"key":"A"\}\);/);
});

test('kbcode: the modeStart text compiles to the rules', async () => {
  const C = require('../src/kbcode-core');
  const K = require('../src/kbcode');
  const r = await C.compile('kb.mode("Game", 2);\nkb.key("Esc").when("modeStart", "Game").do({ key: "F" });', { state: null, run: K.runScript });
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.deepStrictEqual(r.plan.keyActions.maps[0].rules[0], { when: 'modeStart', of: 'Game', do: { key: 'F' } });
});
