// Lighting layers (firmware x68max-firmware branch rgb-layers: LED_LAYERS, CAPS word 5 bit 0 'ledLayers'):
// two schema blocks ('ledLayers' 0xFE 23 / 24, 28 bytes; 'ledLayerKeys' 0xFE 25 / 26, 48 bytes), one JSON
// shape (src/features/lighting/layers.js) for the Keyboard methods, REST, MCP, CLI and kbcode
// kb.lighting.layers([...]); old firmware refused (CAPS first, then the reply's length byte).
const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/protocol');
const R = require('../src/features');
const S = require('../src/schema');
const { Keyboard } = require('../src/keyboard');
const { createMcpServer } = require('../src/mcp');
const C = require('../src/kbcode-core');
const K = require('../src/kbcode');
const LL = require('../src/features/lighting/layers');

const CFG = S.block('ledLayers'), KEYS = S.block('ledLayerKeys');
const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const BOARD = [{ slot: 2, name: 'Esc' }, { slot: 9, name: 'A' }, { slot: 14, name: 'W' }, { slot: 15, name: 'S' }, { slot: 21, name: 'D' }];

function factory(def) {
  const out = new Array(def.size).fill(0);
  for (const [name, v] of Object.entries(def.fw.factory)) {
    const f = def.fields.find((x) => x.name === name);
    (Array.isArray(v) ? v : [v]).forEach((b, i) => { out[f.at - def.base + i] = b; });
  }
  return out;
}

// a keyboard on the layers firmware (or an older one: `old` answers 0xFE 21..24 with the options reply)
function fakeKeyboard({ features = ['ledLayers', 'fxEffects'], api = 4, old = false } = {}) {
  const cfg = factory(CFG), keys = factory(KEYS), sent = [];
  const t = {
    async query(p) {
      sent.push([...p]);
      assert.equal(p[7], P.checksum(p, 7), 'checksummed header');
      const r = new Array(64).fill(0);
      r[0] = p[0]; r[1] = p[1];
      if (old || p[0] !== 0xFE || p[1] < 23 || p[1] > 26) { r[2] = 44; return r; }   // the options reply
      const [store, size] = p[1] <= 24 ? [cfg, 28] : [keys, 48];
      if (p[1] === 24 || p[1] === 26) store.splice(0, size, ...p.slice(8, 8 + size));
      r[2] = size; r.splice(8, size, ...store);
      return r;
    },
  };
  const k = new Keyboard(t);
  k.info = { custom: true, model: 'max68he' };
  k.getCaps = async () => ({ api, caps3: true, features });
  k.listKeys = async () => BOARD;
  return { k, cfg, keys, sent };
}

test('CAPS word 5 ([38..39], bit 15 = present) bit 0 is ledLayers; the blocks sit where the firmware has them', () => {
  const r = new Array(64).fill(0);
  r[38] = 0x01; r[39] = 0x80;
  assert.ok(P.parseCaps(r).features.includes('ledLayers'));
  r[39] = 0x00;
  assert.ok(!P.parseCaps(r).features.includes('ledLayers'), 'older firmware: the word is not there');
  assert.deepStrictEqual([CFG.get, CFG.set, CFG.size, CFG.lenAt, CFG.needs, CFG.fw.saved.at], [[254, 23], [254, 24], 28, 2, 'ledLayers', 200]);
  assert.deepStrictEqual([KEYS.get, KEYS.set, KEYS.size, KEYS.fw.saved.at], [[254, 25], [254, 26], 48, 268]);
  for (const n of [2, 3, 4]) {
    const at = (name) => CFG.fields.find((f) => f.name === `layer${n}${name}`).at;
    assert.deepStrictEqual([at('Flags'), at('Blend'), at('Opacity'), at('Effect'), at('Speed'), at('Brightness'), at('Color')],
      [0, 1, 2, 3, 4, 5, 6].map((d) => 9 + 9 * (n - 2) + d), `layer ${n} at [9 + 9 (n - 2)], ll_layer_t order`);
    assert.equal(KEYS.fields.find((f) => f.name === `layer${n}Keys`).at, 8 + 16 * (n - 2));
  }
});

test('getLightingLayers: the factory state is every layer off, every key, full opacity', async () => {
  const { k } = fakeKeyboard();
  const v = await k.getLightingLayers();
  assert.equal(v.enabled, true);
  assert.deepStrictEqual(v.layers.map((l) => [l.layer, l.on, l.effect, l.speed, l.brightness, l.color, l.blend, l.opacity, l.keys]),
    [2, 3, 4].map((n) => [n, false, 'Static', 3, 4, '#ffffff', 'over', 100, 'all']));
  assert.ok(v.effects.some((e) => e.name === 'Reactive') && v.effects.some((e) => e.name === 'Per-key colour'));
  assert.ok(!v.effects.some((e) => e.mode === 0x41), 'Live (the PC\'s frames) is not a layer');
  assert.ok(!v.effects.some((e) => e.name === 'Gravity'), 'pressure effects only with host API 3+');
});

test('setLightingLayers: a Reactive layer added over the effect, Per-key colour on WASD, at the firmware offsets', async () => {
  const { k, cfg, keys } = fakeKeyboard();
  const v = await k.setLightingLayers({ layers: [
    { effect: 'reactive', blend: 'add', color: '#ff8000', opacity: 50, speed: 4 },
    { effect: 'Per-key colour', keys: ['W', 'A', 'S', 'D'], direction: 3, rainbow: true },
  ] });
  assert.deepStrictEqual(cfg.slice(1, 10), [0x01, 1, 128, 0x43, 4, 4, 0xff, 0x80, 0x00], 'layer 2: on, add, 50 %, Reactive');
  assert.deepStrictEqual(cfg.slice(10, 14), [0x01 | 0x02 | 0x04 | 0x08, 0, 255, 13], 'layer 3: on, rainbow, direction 3, Per-key colour');
  assert.equal(cfg[19] & 1, 0, 'layer 4 untouched (off)');
  assert.deepStrictEqual(keys.slice(0, 16), new Array(16).fill(0xff), 'layer 2: every key');
  assert.deepStrictEqual(LL.slotsOf(keys.slice(16, 32)), [9, 14, 15, 21], 'layer 3: W A S D by slot');
  assert.deepStrictEqual([v.layers[0].effect, v.layers[0].opacity, v.layers[1].keys, v.layers[1].direction], ['Reactive', 50, ['A', 'W', 'S', 'D'], 3]);
  await k.setLightingLayers({ layers: [{ layer: 3, opacity: 20 }] });
  assert.equal(cfg[12], 51, 'merged: only layer 3 opacity');
  assert.equal(cfg[1] & 1, 1, 'layer 2 still on');
  await k.setLightingLayers({ layers: [{ effect: 'Starlight', blend: 'max' }] }, { replace: true });
  assert.deepStrictEqual([cfg[1] & 1, cfg[10] & 1, cfg[4], cfg[2]], [1, 0, 0x47, 3], 'replace: layer 3 off, layer 2 Starlight max');
  await k.setLightingLayers({ enabled: false });
  assert.equal(cfg[0], 0, 'the whole stack off, layers kept');
});

test('refusals: stock firmware, no ledLayers feature, old firmware replies, bad values, an effect the board lacks', async () => {
  await assert.rejects(fakeKeyboard({ features: [] }).k.getLightingLayers(), /newer open firmware \(feature "ledLayers"\)/);
  const stock = fakeKeyboard(); stock.k.info = { custom: false };
  await assert.rejects(stock.k.setLightingLayers({ enabled: true }), /open firmware/);
  await assert.rejects(fakeKeyboard({ old: true }).k.getLightingLayers(), /answered something else/);
  const { k, sent } = fakeKeyboard();
  const n = sent.length;
  await assert.rejects(k.setLightingLayers({ layers: [{ effect: 'Gravity' }] }), /Gravity is not in the firmware on this keyboard/);
  await assert.rejects(k.setLightingLayers({ layers: [{ effect: 'Disco' }] }), /effect is one of: Static/);
  await assert.rejects(k.setLightingLayers({ layers: [{ layer: 1 }] }), /layer is 2\.\.4/);
  await assert.rejects(k.setLightingLayers({ layers: [{ opacity: 101 }] }), /opacity is 0\.\.100/);
  await assert.rejects(k.setLightingLayers({ layers: [{ blend: 'screen' }] }), /blend is over, add, multiply, max/);
  await assert.rejects(k.setLightingLayers({ layers: [{ keys: ['Nope'] }] }), /no key named Nope/);
  await assert.rejects(k.setLightingLayers({ layers: [{}, {}, {}, {}] }), /up to 3 layers/);
  await assert.rejects(k.setLightingLayers({ layers: [{ layer: 2 }, { layer: 2 }] }), /given twice/);
  await assert.rejects(k.setLightingLayers({ glow: 1 }), /unknown setting "glow"/);
  assert.ok(sent.slice(n).every((p) => p[1] === 23 || p[1] === 25), 'nothing written by a refused call');
  const pfx = fakeKeyboard({ api: 4, features: ['ledLayers', 'fxEffects', 'pressureFx'] });
  await pfx.k.setLightingLayers({ layers: [{ effect: 'Gravity' }] });
  assert.equal(pfx.cfg[4], 0x54);
});

test('REST, MCP and CLI', async () => {
  const { k, cfg } = fakeKeyboard();
  const routes = R.routes({ keyboard: async () => k, httpError });
  assert.equal((await routes['GET /api/lighting/layers']({})).layers.layers.length, 3);
  const r = await routes['POST /api/lighting/layers']({ layers: [{ effect: 'Ripple', blend: 'max' }], replace: true });
  assert.deepStrictEqual([r.layers.layers[0].effect, r.layers.layers[0].on, cfg[4]], ['Ripple', true, 5]);

  const s = createMcpServer({ conn: { run: (fn) => fn(), get: async () => k } });
  const t = s._registeredTools;
  assert.ok(t.get_lighting_layers && t.set_lighting_layers);
  for (const n of ['get_lighting_layers', 'set_lighting_layers']) assert.match(t[n].description, /open X68MAX firmware/i, `${n} says open firmware`);
  assert.match(t.set_lighting_layers.description, /add = adds light/);
  assert.ok(t.set_lighting_layers.inputSchema.safeParse({ layers: [{ effect: 'Reactive', opacity: 40, keys: ['W'] }] }).success);
  assert.ok(!t.set_lighting_layers.inputSchema.safeParse({ layers: [{ opacity: 140 }] }).success);
  const res = await t.set_lighting_layers.handler({ layers: [{ layer: 4, effect: 'Wave', color: '00ff00', keys: ['Esc'] }] });
  assert.ok(!res.isError, res.content[0].text);
  const got = JSON.parse(res.content[0].text);
  assert.deepStrictEqual([got.layers[2].on, got.layers[2].effect, got.layers[2].color, got.layers[2].keys], [true, 'Wave', '#00ff00', ['Esc']]);
  const g = JSON.parse((await t.get_lighting_layers.handler({})).content[0].text);
  assert.equal(g.layers[2].effect, 'Wave');
  const cli = R.cliCommands();
  assert.ok(cli['lighting-layers'] && cli['set-lighting-layers']);
});

test('kbcode: kb.lighting.layers([...]) plans layers 2.. in order (the rest off), compares, writes what differs', async () => {
  const STATE = { model: 'max68he', open: true, features: ['ledLayers', 'fxEffects', 'optionsLayers'], hostApi: 4, profile: 0, unitMm: 0.005 };
  const compile = (code, state = STATE) => C.compile(code, { state, run: K.runScript });
  const r = await compile("kb.lighting.layers([{ effect: 'Reactive', blend: 'add', color: 'white' }, { effect: 'per-key colour', keys: kb.keys.wasd, opacity: 60 }]);");
  assert.deepStrictEqual(r.errors, []);
  const wasd = ['W', 'A', 'S', 'D'].map((n) => C.metaFor({ model: 'max68he' }).keys.find((x) => x.name === n).slot).sort((a, b) => a - b);
  assert.deepStrictEqual(r.plan.lightingLayers.layers, [
    { layer: 2, on: true, effect: 'Reactive', speed: 3, brightness: 4, color: '#ffffff', rainbow: false, direction: 0, blend: 'add', opacity: 100, keys: 'all' },
    { layer: 3, on: true, effect: 'Per-key colour', speed: 3, brightness: 4, color: '#ffffff', rainbow: false, direction: 0, blend: 'over', opacity: 60, keys: wasd },
    { layer: 4, on: false },
  ]);
  // the keyboard has exactly that: nothing to write; layer 3 at another opacity: the layers are written
  const cur = { lightingLayers: { enabled: true, layers: r.plan.lightingLayers.layers } };
  assert.equal(C.diff(r.plan, cur, STATE).writes.lightingLayers, undefined);
  const other = { lightingLayers: { enabled: true, layers: [r.plan.lightingLayers.layers[0], { ...r.plan.lightingLayers.layers[1], opacity: 10 }, { layer: 4, on: false }] } };
  assert.deepStrictEqual(Object.keys(C.diff(r.plan, other, STATE).writes.lightingLayers), ['layers']);
  // kb.lightingLayers is the same call; enabled alone
  const e = await compile('kb.lighting.layers([], { enabled: false });');
  assert.deepStrictEqual(e.plan.lightingLayers, { enabled: false, layers: [{ layer: 2, on: false }, { layer: 3, on: false }, { layer: 4, on: false }] });
  const errs = async (code, state) => (await compile(code, state)).errors.map((x) => x.message).join(' | ');
  assert.match(await errs("kb.lighting.layers([{ effect: 'Disco' }])"), /effect is one of/);
  assert.match(await errs("kb.lighting.layers([{ effect: 'Reactive', blend: 'screen' }])"), /blend is over, add, multiply, max/);
  assert.match(await errs("kb.lighting.layers([{ effect: 'Reactive', color: 'nope' }])"), /colour/);
  assert.match(await errs("kb.lighting.layers([{ effect: 'Reactive' }])", { ...STATE, features: [] }), /feature "ledLayers"/);

  // apply through the call's read / write on a fake keyboard
  const { k, cfg, keys } = fakeKeyboard();
  const call = R.kbcodeCalls().find((c) => c.name === 'lightingLayers');
  const before = await call.read(k);
  assert.deepStrictEqual(before.layers.map((l) => l.on), [false, false, false]);
  const d = C.diff(r.plan, { lightingLayers: before }, STATE);
  await call.write(k, d.writes.lightingLayers);
  assert.deepStrictEqual([cfg[1] & 1, cfg[2], cfg[4], cfg[10] & 1, cfg[12], cfg[13], cfg[19] & 1], [1, 1, 0x43, 1, 153, 13, 0]);
  assert.deepStrictEqual(LL.slotsOf(keys.slice(16, 32)), wasd.filter((s) => BOARD.some((b) => b.slot === s)));
  const after = await call.read(k);
  assert.deepStrictEqual(after.layers[0], r.plan.lightingLayers.layers[0], 'read back = the plan (layer 2)');
});

test('the effects a layer can be: every one the firmware draws, by name or number', () => {
  assert.equal(LL.resolveEffect('Liquid dye'), 0x4d);
  assert.equal(LL.resolveEffect('PER KEY'), 13);
  assert.equal(LL.resolveEffect(0x43), 0x43);
  assert.throws(() => LL.resolveEffect(0x41), /effect is one of/);
  const fx = LL.effectsFor({ api: 4, caps3: true, features: ['fxEffects', 'droplet'] }).map((e) => e.name);
  assert.ok(fx.includes('Neon') && fx.includes('Droplet') && fx.includes('Aurora') && !fx.includes('Trampoline'));
  assert.ok(!LL.effectsFor({ api: 4, features: [] }).some((e) => e.name === 'Neon'), 'Neon / Ripple are fx.c: need fxEffects');
});
