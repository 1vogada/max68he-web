// Switch types (firmware x68max-firmware switch-presets: SWITCHES=1, CAPS word 4 bit 14 'switchTypes',
// 0xFE 21 read / 22 write, the 56-byte block of src/schema/switches.json; firmware switches.c + hall.c).
// The bytes here are the ones the firmware's test_switches.c / switches.h read: 2 bits per stock slot,
// then three 8-byte models [full u16 0.01 mm, span %, shape (curve.h order), exponent tenths].
const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/protocol');
const R = require('../src/features');
const S = require('../src/schema');
const SP = require('../src/features/switch-types/protocol');
const PR = require('../src/features/switch-types/presets');
const F = require('../src/features/switch-types');
const { Keyboard } = require('../src/keyboard');
const { createMcpServer } = require('../src/mcp');
const C = require('../src/kbcode-core');
const K = require('../src/kbcode');

const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const NAMES = { 8: 'A', 9: 'Z', 14: 'W', 15: 'S', 20: 'D', 2: 'Q' };

// a keyboard with switch types: the block as stored bytes, answered as the firmware's generic block handler does
function fakeKeyboard({ features = ['switchTypes'], oldFirmware = false } = {}) {
  const block = new Array(56).fill(0);
  const sent = [], switchWrites = [];
  const t = {
    async query(p) {
      sent.push([...p]);
      assert.equal(p[7], P.checksum(p, 7), 'checksummed header');
      const r = new Array(64).fill(0);
      r[0] = p[0]; r[1] = p[1];
      if (oldFirmware) { r[2] = 44; return r; }                  // older firmware: the options reply
      if (p[0] === 0xFE && p[1] === 22) block.splice(0, 56, ...p.slice(8, 64));
      if (p[0] === 0xFE && (p[1] === 21 || p[1] === 22)) { r[2] = 56; r.splice(8, 56, ...block); }
      return r;
    },
  };
  const k = new Keyboard(t);
  k.info = { custom: true, model: 'max68he', unitMm: 0.005 };
  k.getCaps = async () => ({ features });
  k.listKeys = async () => Object.entries(NAMES).map(([slot, name]) => ({ slot: Number(slot), name }));
  k.setAllSwitches = async (settings, slots) => { switchWrites.push({ settings, slots }); };
  return { k, sent, block, switchWrites };
}

test('CAPS word 4 bit 14 = switchTypes (13 is xinput)', () => {
  const r = new Array(64).fill(0);
  r[0] = 0xF8; r[36] = 0x00; r[37] = 0xC0;   // bit 15 present + bit 14
  assert.ok(P.parseCaps(r).features.includes('switchTypes'));
  r[37] = 0x80;
  assert.ok(!P.parseCaps(r).features.includes('switchTypes'));
});

test('the block: 0xFE 21 / 22, 56 bytes at [8], stored in the options sector at 132; the codecs make the firmware\'s bytes', () => {
  const D = S.block('switchTypes');
  assert.deepStrictEqual([D.get, D.set, D.base, D.size, D.needs, D.fw.saved.at], [[254, 21], [254, 22], 8, 56, 'switchTypes', 132]);
  const keys = new Array(128).fill(0);
  keys[5] = 3; keys[6] = 1; keys[127] = 2;
  const types = [{ fullMm: 4, spanPct: 100, shape: 'linear', exponent: 2 }, { fullMm: 4.1, spanPct: 60, shape: 'easeOut', exponent: 1.8 }, null];
  const p = SP.setPacket({ keys, types });
  assert.deepStrictEqual(p.slice(0, 2), [0xFE, 22]);
  assert.equal(p[8 + 1], 0x1C, 'slot 5 = 3 at bits 2..3, slot 6 = 1 at bits 4..5 (as test_switches.c)');
  assert.equal(p[8 + 31], 0x80, 'slot 127 = 2 at bits 6..7');
  assert.deepStrictEqual(p.slice(40, 45), [400 & 255, 400 >> 8, 100, 0, 0], 'type 1: 4.00 mm, 100 %, linear (no exponent)');
  assert.deepStrictEqual(p.slice(48, 53), [410 & 255, 410 >> 8, 60, 2, 18], 'type 2: 4.10 mm, 60 %, easeOut (curve.h 2), 1.8');
  assert.deepStrictEqual(p.slice(56, 61), [0, 0, 0, 0, 0], 'type 3 empty');
  const r = [...p]; r[2] = 56;
  assert.deepStrictEqual(SP.decode(r), { keys, types });
  assert.throws(() => SP.setPacket({ keys, types: [{ fullMm: 9 }, null, null] }), /fullMm is 1..6/);
  assert.throws(() => SP.setPacket({ keys, types: [{ fullMm: 4, shape: 'wobbly' }, null, null] }), /shape is linear/);
});

test('presets: every one with a source, inside the limits, estimates named; the stock one is today\'s travel', () => {
  for (const p of PR.PRESETS) {
    assert.ok(p.sources.length && p.name && p.id, p.id);
    assert.ok(p.fullMm >= 1 && p.fullMm <= 6 && PR.SHAPES.includes(p.shape), p.id);
    assert.ok(Array.isArray(p.estimates), p.id);
    assert.ok(p.defaults.actuation >= 0.1 && p.defaults.actuation <= 3.4, p.id);
  }
  assert.deepStrictEqual(PR.model(PR.byId.stock), { fullMm: 3.5, spanPct: 100, shape: 'linear', exponent: 2 });
  assert.ok(PR.PRESETS.filter((p) => p.id !== 'stock' && !p.id.startsWith('stock')).length >= 3, 'three other switches');
  assert.equal(PR.byId['wooting-lekker-l60-v2'].fullMm, 4.0);
  assert.equal(PR.byId['gateron-ks20-orange'].fullMm, 4.1);
});

test('setSwitchTypes: presets get type slots, a slot is reused, stock frees it, more than three are refused', async () => {
  const { k, block } = fakeKeyboard();
  let v = await k.setSwitchTypes({ W: 'wooting-lekker-l60-v2', A: 'wooting-lekker-l60-v2', S: 'gateron-ks20-orange' });
  assert.deepStrictEqual(v.types.map((t) => [t.type, t.preset]), [[1, 'wooting-lekker-l60-v2'], [2, 'gateron-ks20-orange']]);
  assert.deepStrictEqual(v.keys.filter((x) => x.type).map((x) => `${x.key}=${x.type}`).sort(), ['A=1', 'S=2', 'W=1']);
  assert.equal((block[14 >> 2] >> ((14 & 3) * 2)) & 3, 1, 'W (slot 14) is type 1 in the stored map');
  v = await k.setSwitchTypes({ S: 'stock', D: 'gateron-jade-pro' });
  assert.deepStrictEqual(v.types.map((t) => [t.type, t.preset]), [[1, 'wooting-lekker-l60-v2'], [2, 'gateron-jade-pro']], 'the freed slot 2 is reused');
  v = await k.setSwitchTypes({ Q: { fullMm: 2.2, shape: 'sqrt' } });
  assert.equal(v.keys.find((x) => x.key === 'Q').switch, 'custom');
  await assert.rejects(k.setSwitchTypes({ Z: 'stock-vendor-curve' }), /at most 3 switch types/);
  await assert.rejects(k.setSwitchTypes({ Z: 'cherry-mx' }), /unknown switch "cherry-mx"/);
  await assert.rejects(k.setSwitchTypes({ Nope: 'stock' }), /no key named Nope/);
});

test('defaults: also set the keys\' actuation / rapid trigger to the preset\'s suggestion; refused on older firmware', async () => {
  const { k, switchWrites } = fakeKeyboard();
  await k.setSwitchTypes({ W: 'wooting-lekker-l60-v2', A: 'wooting-lekker-l60-v2' }, { defaults: true });
  assert.deepStrictEqual(switchWrites, [{ settings: PR.byId['wooting-lekker-l60-v2'].defaults, slots: [14, 8] }]);
  await assert.rejects(fakeKeyboard({ features: [] }).k.getSwitchTypes(), /feature "switchTypes"/);
  await assert.rejects(fakeKeyboard({ oldFirmware: true }).k.getSwitchTypes(), /newer open firmware/, 'the options reply is not read as switch types');
});

test('REST, MCP, CLI and the gallery', async () => {
  const { k } = fakeKeyboard();
  const routes = R.routes({ keyboard: async () => k, httpError });
  assert.ok(routes['GET /api/switch-types'] && routes['POST /api/switch-types']);
  const v = await routes['POST /api/switch-types']({ keys: ['W', 'A'], switch: 'gateron-jade-pro' });
  assert.equal(v.keys.filter((x) => x.switch === 'gateron-jade-pro').length, 2);
  await assert.rejects(routes['POST /api/switch-types']({}), (e) => e.status === 400);

  const s = createMcpServer({ conn: { run: (fn) => fn(), get: async () => k } });
  const t = s._registeredTools;
  assert.ok(t.get_switch_types && t.set_switch_types);
  assert.match(t.set_switch_types.description, /open X68MAX firmware/);
  assert.match(t.set_switch_types.description, /wooting-lekker-l60-v2 \(4 mm\)/);
  const res = await t.set_switch_types.handler({ keys: { D: 'wooting-lekker-l60-v2' } });
  assert.ok(!res.isError, res.content[0].text);
  assert.equal(JSON.parse(res.content[0].text).keys.find((x) => x.key === 'D').switch, 'wooting-lekker-l60-v2');
  const got = JSON.parse((await t.get_switch_types.handler({})).content[0].text);
  assert.ok(got.presets.length >= 5 && got.types.length === 2);

  const cli = R.cliCommands();
  assert.ok(cli['switch-types'] && cli['set-switch-type']);
  assert.ok(require('../src/features/gallery').BUILT_IN['switch-types']);
  assert.ok(F._plan, 'the plan is exported for tests');
});

test('kbcode: kb.keys.<group>.switchType(...) checks, plans, compares and writes once', async () => {
  const STATE = { model: 'max68he', open: true, features: ['switchTypes'], hostApi: 4, profile: 0, unitMm: 0.005 };
  const compile = (code, state = STATE) => C.compile(code, { state, run: K.runScript });
  const r = await compile("kb.keys.wasd.switchType('wooting-lekker-l60-v2'); kb.key('W').switchType('stock');");
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.plan.switchTypes.map((x) => `${x.key}=${x.switch}`).sort(), ['A=wooting-lekker-l60-v2', 'D=wooting-lekker-l60-v2', 'S=wooting-lekker-l60-v2', 'W=stock']);
  const slot = Object.fromEntries(r.plan.switchTypes.map((x) => [x.key, x.slot]));
  const cur = { switchTypes: { keys: [{ key: 'A', slot: slot.A, switch: 'wooting-lekker-l60-v2' }, { key: 'W', slot: slot.W, switch: 'stock' },
    { key: 'S', slot: slot.S, switch: 'stock' }, { key: 'D', slot: slot.D, switch: 'stock' }], types: [] } };
  const d = C.diff(r.plan, cur, STATE);
  assert.deepStrictEqual(d.writes.switchTypes, { [slot.S]: 'wooting-lekker-l60-v2', [slot.D]: 'wooting-lekker-l60-v2' }, 'A and W already are');
  assert.match(d.changes.map((c) => c.text).join('\n'), /S, D: switch wooting-lekker-l60-v2 \(was stock\)/);

  const { k } = fakeKeyboard();
  const applied = await K.apply(k, "kb.key('Q').switchType({ fullMm: 4, shape: 'easeOut', exponent: 1.5 });");
  assert.ok(applied.ok, JSON.stringify(applied.errors ?? applied));
  const raw = await k.readSwitchTypes();
  assert.deepStrictEqual(raw.types, [{ fullMm: 4, spanPct: 100, shape: 'easeOut', exponent: 1.5 }, null, null]);
  assert.equal(raw.keys.filter((t) => t === 1).length, 1, 'one key (Q) on the custom type');

  const errs = async (code, state) => (await compile(code, state)).errors.map((e) => e.message).join(' | ');
  assert.match(await errs("kb.key('W').switchType('cherry')"), /unknown switch "cherry"/);
  assert.match(await errs("kb.key('W').switchType({ fullMm: 12 })"), /fullMm is the full travel, 1..6 mm/);
  assert.match(await errs("kb.key('W').switchType({ fullMm: 4, color: 1 })"), /not "color"/);
  assert.match(await errs("kb.key('W').switchType('stock')", { ...STATE, features: [] }), /feature "switchTypes"/);
  assert.match(await errs("kb.key('W').switchType('stock')", { ...STATE, open: false }), /needs the open firmware/);
  assert.match(await errs("kb.key('W').switchType({fullMm:2});kb.key('A').switchType({fullMm:3});kb.key('S').switchType({fullMm:4});kb.key('D').switchType({fullMm:5})"),
    /at most 3 switch types/);
});
