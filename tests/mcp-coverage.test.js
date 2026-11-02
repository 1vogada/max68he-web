// MCP tools ported from the wip-mcp-coverage branch onto the feature folders: profile library, layers, macros by
// steps, text keys / typing mode, mode flash and modes 1..32, calibration, key stats, sequence check, firmware
// features. Every tool runs against a stubbed keyboard (no HID): the handler as the MCP server registered it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMcpServer } = require('../src/mcp');
const profiles = require('../src/profiles');

const KEYS = [{ slot: 9, name: 'A' }, { slot: 14, name: 'W' }];
// a keyboard stub: info, caps, keys; `extra` overrides or adds methods; `log` records the calls that write
function stub({ custom = true, features = [], api = 2, ...extra } = {}) {
  const log = [];
  const k = {
    info: { boardId: 2755, firmware: 'test', custom, model: 'max68he' },
    getCaps: async () => ({ api, features }),
    listKeys: async () => KEYS,
    log,
    ...extra,
  };
  return k;
}
function tools(k, host) {
  const s = createMcpServer({ conn: { run: (fn) => fn(), get: async () => k }, host });
  const call = async (name, args = {}) => {
    const r = await s._registeredTools[name].handler(args);
    const text = r.content[0].text;
    return r.isError ? { error: text } : JSON.parse(text);
  };
  return { t: s._registeredTools, call };
}
const schema = (t) => t.inputSchema;

test('every ported tool is registered, says what it touches, and the frozen names stay', () => {
  const { t } = tools(stub());
  const ported = ['list_saved_profiles', 'save_profile_to_library', 'load_saved_profile', 'swap_profiles', 'set_profile_label',
    'set_profile_rules', 'get_layer', 'set_macro', 'set_text_typing', 'set_mode_flash', 'get_firmware_features', 'get_calibration',
    'get_key_stats', 'reset_key_stats', 'get_sequence_status'];
  for (const n of ported) assert.ok(t[n], `${n} is registered`);
  for (const n of ['set_macro_text', 'remap_key', 'get_text_keys', 'set_text_key', 'get_info']) assert.ok(t[n], `${n} still there`);
  for (const n of ['set_text_typing', 'set_mode_flash', 'get_calibration', 'get_key_stats', 'reset_key_stats', 'get_text_keys', 'get_layer']) {
    assert.match(t[n].description, /open X68MAX firmware/, `${n} says open firmware`);
  }
  assert.match(t.get_info.description, /X82HE Pro always runs stock firmware/);
  assert.match(t.get_firmware_options.description, /modes 4\.\.32: get_modes/);
  assert.match(t.set_firmware_options.inputSchema.shape.modeFlash.description, /Modes 4\.\.32: set_mode_flash/);
});

test('set_key_actions / set_mode_name / set_mode_flash take modes 1..32; set_board_gamepad takes mouseSpeed', () => {
  const { t } = tools(stub());
  const ka = schema(t.set_key_actions);
  assert.ok(ka.safeParse({ modes: [{ id: 32, name: 'Last' }], maps: [] }).success);
  assert.ok(!ka.safeParse({ modes: [{ id: 33, name: 'x' }], maps: [] }).success);
  assert.match(t.set_key_actions.description, /1\.\.32 on key action engine 6/);
  assert.ok(schema(t.set_mode_name).safeParse({ id: 32, name: 'x' }).success);
  const mf = schema(t.set_mode_flash);
  assert.ok(mf.safeParse({ mode: 32, enter: false, enterColor: [255, 0, 255] }).success);
  for (const bad of [{ mode: 0 }, { mode: 33 }, { mode: 4, enterColor: [0, 0, 0] }, { mode: 4, leaveColor: [1, 2] }]) assert.ok(!mf.safeParse(bad).success, JSON.stringify(bad));
  const gp = schema(t.set_board_gamepad);
  assert.ok(gp.safeParse({ mouseSpeed: 1200 }).success && !gp.safeParse({ mouseSpeed: 10 }).success && !gp.safeParse({ mouseSpeed: 5200 }).success);
});

test('set_mode_flash: modes 1..3 go to firmware options modeFlash, 4..32 to the mode record; nothing given is refused', async () => {
  const k = stub({
    setFirmwareOptions: async (c) => { k.log.push(['fw', c]); return { modeFlash: [{ mode: 1 }, { mode: 2, enter: false }, { mode: 3 }] }; },
    setModeFlash: async (id, f) => { k.log.push(['mode', id, f]); return [{ id: 4, flash: { enter: true } }, { id: 5, flash: f }]; },
  });
  const { call } = tools(k);
  assert.deepStrictEqual(await call('set_mode_flash', { mode: 2, enter: false }), { mode: 2, enter: false });
  assert.deepStrictEqual(await call('set_mode_flash', { mode: 5, leaveColor: [1, 2, 3] }), { id: 5, flash: { leaveColor: [1, 2, 3] } });
  assert.deepStrictEqual(k.log, [['fw', { modeFlash: [{ mode: 2, enter: false }] }], ['mode', 5, { leaveColor: [1, 2, 3] }]]);
  assert.match((await call('set_mode_flash', { mode: 1 })).error, /nothing to change/);
});

test('get_layer / remap_key: every layer, many keys at once checked before the first write, open-firmware layers refused on stock', async () => {
  const layer = (v) => async () => Object.assign(new Array(128).fill([0, 0, 0, 0]), { 9: v });
  const k = stub({
    features: ['fnLayers'],
    getKeymap: layer([0, 0, 4, 0]), getFnKeymap: layer([0, 0, 5, 0]), getLayer: layer([0, 0, 6, 0]), getFnLayer: layer([0, 0, 7, 0]),
    setKey: async (slot, v, o) => { k.log.push(['key', slot, o.layer]); return v; },
    setLayerKey: async (n, slot, v) => { k.log.push(['l', n, slot]); return v; },
    setFnLayerKey: async (n, slot, v) => { k.log.push(['fn', n, slot]); return v; },
  });
  const { call, t } = tools(k);
  assert.deepStrictEqual(await call('get_layer', { layer: 'base' }), [{ slot: 9, key: 'A', does: 'A' }]);
  assert.deepStrictEqual(await call('get_layer', { layer: 'l2' }), [{ slot: 9, key: 'A', does: 'C' }]);
  assert.deepStrictEqual(await call('get_layer', { layer: 'fn3' }), [{ slot: 9, key: 'A', does: 'D' }]);
  assert.deepStrictEqual(await call('remap_key', { key: 'W', value: 'B' }), { slot: 14, layer: 'base', now: 'B' }, 'one key: the old form');
  const many = await call('remap_key', { layer: 'l1', keys: [{ key: 'A', value: 'Text3' }, { key: 14, value: 'Esc' }] });
  assert.deepStrictEqual(many.map((x) => [x.slot, x.layer]), [[9, 'l1'], [14, 'l1']]);
  await call('remap_key', { layer: 'fn4', key: 'A', value: 'Disabled' });
  assert.deepStrictEqual(k.log, [['key', 14, 'base'], ['l', 1, 9], ['l', 1, 14], ['fn', 4, 9]]);
  k.log.length = 0;
  assert.match((await call('remap_key', { keys: [{ key: 'A', value: 'B' }, { key: 'Nope', value: 'C' }] })).error, /no key named Nope/);
  assert.match((await call('remap_key', { key: 'A' })).error, /give key and value, or keys/);
  assert.deepStrictEqual(k.log, [], 'a bad entry writes nothing');
  const stock = tools(stub({ custom: false }));
  assert.match((await stock.call('get_layer', { layer: 'l1' })).error, /user layers need the open firmware/);
  assert.match((await stock.call('remap_key', { layer: 'fn2', key: 'A', value: 'B' })).error, /Fn layers 2-4 need the open firmware/);
  assert.ok(!schema(t.get_layer).safeParse({ layer: 'l4' }).success);
});

test('set_macro: text or plain-key steps, one of them; set_macro_text still types text', async () => {
  const k = stub({ setMacro: async (i, steps, repeat) => { k.log.push([i, steps, repeat]); return i % 2 ? null : { steps, repeat }; } });
  const { call, t } = tools(k);
  const r = await call('set_macro', { index: 2, steps: [{ key: 'LShift', down: true }, { key: 'A', down: true, delayMs: 40 }, { key: 'A', down: false }, { key: 'LShift', down: false }], delayMs: 20 });
  assert.strictEqual(r.index, 2);
  assert.deepStrictEqual(k.log[0][1].map((s) => [s.usage, s.down, s.delayMs]), [[225, true, 20], [4, true, 40], [4, false, 20], [225, false, 20]]);
  assert.strictEqual((await call('set_macro', { index: 3, text: 'hi' })).steps, 'not readable (odd index on stock firmware)');
  assert.match((await call('set_macro', { index: 1, steps: [{ key: 'Ctrl+C', down: true }] })).error, /step 1: Ctrl\+C is not a plain key/);
  assert.match((await call('set_macro', { index: 1 })).error, /give text or steps/);
  assert.match((await call('set_macro', { index: 1, text: 'a', steps: [{ key: 'A', down: true }] })).error, /give text or steps/);
  assert.strictEqual(k.log.length, 2, 'refusals write nothing');
  assert.ok(!schema(t.set_macro).safeParse({ index: 16, text: 'a' }).success && !schema(t.set_macro).safeParse({ index: 0, text: 'x'.repeat(61) }).success);
  assert.deepStrictEqual(await call('set_macro_text', { index: 4, text: 'ok' }), { index: 4, stored: true, steps: 4 });
});

test('text keys: get_text_keys with the typing mode, set_text_key and set_text_typing need their CAPS features', async () => {
  const texts = ['hello', '', 'ünïcode'];
  const k = stub({
    features: ['textKeys', 'textTyping'],
    getTexts: async () => texts,
    getFirmwareOptions: async () => ({ textTyping: 'block', unicode: 'windows' }),
    setText: async (i, s) => { k.log.push(['text', i, s]); return s; },
    setFirmwareOptions: async (c) => { k.log.push(['fw', c]); return { textTyping: c.textTyping }; },
  });
  const { call, t } = tools(k);
  assert.deepStrictEqual(await call('get_text_keys'), { texts: [{ index: 0, text: 'hello' }, { index: 2, text: 'ünïcode' }], maxBytes: 119, textTyping: 'block', unicode: 'windows' });
  assert.deepStrictEqual(await call('set_text_key', { index: 5, text: 'yo' }), { index: 5, text: 'yo' });
  assert.deepStrictEqual(await call('set_text_typing', { mode: 'stop' }), { textTyping: 'stop' });
  assert.deepStrictEqual(k.log, [['text', 5, 'yo'], ['fw', { textTyping: 'stop' }]]);
  assert.ok(!schema(t.set_text_typing).safeParse({ mode: 'pause' }).success);
  const older = tools(stub({ features: ['textKeys'], getTexts: async () => texts, getFirmwareOptions: async () => ({ unicode: 'linux' }) }));
  assert.match((await older.call('get_text_keys')).textTyping, /^keep \(this firmware has no text typing mode\)/);
  assert.match((await older.call('set_text_typing', { mode: 'block' })).error, /needs a newer open firmware \(feature "textTyping"\)/);
  assert.match((await tools(stub({ custom: false })).call('set_text_key', { index: 0, text: 'x' })).error, /Text keys: Needs the open X68MAX firmware/);
});

test('get_calibration: status, and with spans every named key; get_key_stats / reset_key_stats', async () => {
  const k = stub({
    calibration: async (a) => { k.log.push(a); return { running: false, keys: 68, calibratedKeys: 2 }; },
    calibrationSpans: async () => [{ slot: 9, span: 700, peak: 0 }, { slot: 10, span: 0, peak: 0 }, { slot: 14, span: 0, peak: 650 }],
    getPressCounts: async () => ({ total: 7, counts: Object.assign(new Array(128).fill(0), { 9: 2, 14: 5 }) }),
    resetPressCounts: async () => { k.log.push('reset'); return { total: 0, counts: [] }; },
  });
  const { call } = tools(k);
  assert.deepStrictEqual(await call('get_calibration'), { running: false, keys: 68, calibratedKeys: 2 });
  assert.deepStrictEqual((await call('get_calibration', { spans: true })).keys, [{ key: 'A', slot: 9, span: 700, peak: 0 }, { key: 'W', slot: 14, span: 0, peak: 650 }]);
  assert.deepStrictEqual(k.log, ['status', 'status'], 'only reads');
  assert.deepStrictEqual(await call('get_key_stats'), { total: 7, keys: [{ key: 'W', presses: 5 }, { key: 'A', presses: 2 }] });
  assert.deepStrictEqual(await call('reset_key_stats'), { total: 0 });
  for (const s of [stub({ custom: false }), stub({ api: 1 })]) {
    assert.match((await tools(s).call('get_key_stats')).error, /key stats need the open firmware \(stats build\)/);
    assert.match((await tools(s).call('reset_key_stats')).error, /key stats need the open firmware/);
  }
});

test('get_sequence_status: with text it only parses (no keyboard), without it asks the keyboard', async () => {
  let gets = 0;
  const k = stub({ sequenceStatus: async () => ({ playing: true, step: 3 }) });
  const s = createMcpServer({ conn: { run: (fn) => fn(), get: async () => { gets++; return k; } } });
  const h = s._registeredTools.get_sequence_status.handler;
  const ok = JSON.parse((await h({ text: 'W down; 120ms; release' })).content[0].text);
  assert.deepStrictEqual([ok.ok, ok.steps, ok.lengthMs], [true, 2, 120]);
  const bad = await h({ text: 'jump 3' });
  assert.ok(bad.isError);
  assert.strictEqual(JSON.parse(bad.content[0].text).ok, false);
  assert.strictEqual(gets, 0, 'a check never opens the keyboard');
  assert.deepStrictEqual(JSON.parse((await h({})).content[0].text), { playing: true, step: 3 });
  assert.strictEqual(gets, 1);
});

test('get_firmware_features: the builder manifest or why there is none, without the keyboard', async () => {
  let gets = 0;
  const s = createMcpServer({ conn: { run: (fn) => fn(), get: async () => { gets++; throw new Error('no keyboard'); } } });
  const r = JSON.parse((await s._registeredTools.get_firmware_features.handler({})).content[0].text);
  assert.strictEqual(typeof r.available, 'boolean');
  if (r.available) assert.ok(r.features.every((f) => f.id && 'cost' in f));
  else assert.ok(r.reason);
  assert.strictEqual(gets, 0);
});

test('profile library tools: list, save, load into a slot, swap, labels and rules on a test store', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'max68he-mcp-profiles-'));
  const st = profiles.store(dir);
  let active = 1, changed = 0;
  const slots = [0, 1, 2, 3].map((p) => ({ tag: `slot${p}` }));
  const k = stub({
    getProfile: async () => active,
    setProfile: async (p) => { active = p; },
    exportProfile: async () => ({ format: 'max68he-profile', version: 1, profile: active, tag: slots[active].tag }),
    importProfile: async (d) => { slots[active] = { tag: d.tag }; return { keyWrites: 1 }; },
  });
  const { call } = tools(k, { profiles: st, profilesChanged: () => { changed++; } });
  st.setOnboard(1, { name: 'Games', color: '#00ff00' });
  const saved = await call('save_profile_to_library', {});
  assert.deepStrictEqual([saved.entry.name, saved.entry.color, saved.entry.from], ['Games', '#00ff00', 1]);
  const list = await call('list_saved_profiles');
  assert.deepStrictEqual([list.onboard[1].name, list.library.length, list.autoSwitch], ['Games', 1, false]);

  assert.deepStrictEqual(await call('load_saved_profile', { id: saved.entry.id, profile: 3 }), { keyWrites: 1 });
  assert.deepStrictEqual([active, slots[3].tag, st.meta().onboard[3].name], [3, 'slot1', 'Games']);
  assert.match((await call('load_saved_profile', { id: 'nope', profile: 0 })).error, /unknown saved profile/);

  active = 2;
  await call('swap_profiles', { a: 0, b: 3 });
  assert.deepStrictEqual([slots[0].tag, slots[3].tag, active], ['slot1', 'slot0', 2], 'contents swapped, the active slot kept');
  assert.strictEqual(st.meta().onboard[0].name, 'Games');
  assert.match((await call('swap_profiles', { a: 1, b: 1 })).error, /two different profiles/);

  assert.deepStrictEqual(await call('set_profile_label', { profile: 2, name: 'Work' }), { name: 'Work', color: st.meta().onboard[2].color });
  assert.strictEqual((await call('set_profile_label', { id: saved.entry.id, color: '#123456' })).color, '#123456');
  assert.match((await call('set_profile_label', { name: 'x' })).error, /give profile or id/);
  assert.match((await call('set_profile_label', { profile: 0 })).error, /nothing to change/);

  const m = await call('set_profile_rules', { rules: [{ app: 'CS2.exe', profile: 1 }], autoSwitch: true, defaultProfile: 0 });
  assert.deepStrictEqual([m.rules, m.autoSwitch, m.defaultProfile, changed], [[{ app: 'cs2', profile: 1 }], true, 0, 1]);
  assert.match((await call('set_profile_rules', { rules: [{ app: '', profile: 1 }] })).error, /app name/);
});

test('the Assistant: the new get_ / list_ tools run without asking, set_mode_flash is a setting (not a firmware flash)', () => {
  const { readOnly, never } = require('../src/assistant');
  for (const n of ['list_saved_profiles', 'get_layer', 'get_calibration', 'get_key_stats', 'get_sequence_status', 'get_firmware_features']) assert.ok(readOnly(n, {}), n);
  for (const n of ['save_profile_to_library', 'load_saved_profile', 'swap_profiles', 'set_profile_rules', 'reset_key_stats', 'set_mode_flash']) assert.ok(!readOnly(n, {}), `${n} asks first`);
  assert.ok(!never('set_mode_flash'));
  assert.ok(never('flash_firmware'));
});

// MCP audit (2026-10-29): app actions that had no tool: keyboard picker, Settings > Reset, My profiles > Delete
test('list_keyboards / select_keyboard: the web UI header picker through MCP', async () => {
  const picked = [];
  const { t, call } = tools(stub(), { selectKeyboard: async (key) => { picked.push(key); }, selectedKeyboard: () => 'x82he' });
  const list = await call('list_keyboards');
  assert.strictEqual(list.selected, 'x82he');
  assert.ok(Array.isArray(list.keyboards));
  assert.deepStrictEqual(await call('select_keyboard', { key: 'max68he' }), { selected: 'max68he' });
  assert.deepStrictEqual(picked, ['max68he']);
  assert.ok(!t.select_keyboard.inputSchema.safeParse({ key: 'other' }).success);
  assert.match(t.list_keyboards.description, /X82HE Pro, stock firmware only/);
  // a host that cannot switch (a test, an embedder) says where to pick it
  assert.match((await tools(stub()).call('select_keyboard', { key: 'x82he' })).error, /web UI header/);
  // npm run mcp wires its own picker
  const { server } = require('../src/mcp');
  assert.ok(server._registeredTools.select_keyboard && server._registeredTools.list_keyboards);
});

test('factory_reset: only with confirm "reset all", runs the keyboard\'s full reset; says what it wipes', async () => {
  let resets = 0;
  const { t, call } = tools(stub({ factoryReset: async () => { resets++; return { reset: true }; } }));
  const s = t.factory_reset.inputSchema;
  assert.ok(s.safeParse({ confirm: 'reset all' }).success);
  for (const bad of [{}, { confirm: 'yes' }, { confirm: 'RESET ALL' }]) assert.ok(!s.safeParse(bad).success, JSON.stringify(bad));
  assert.deepStrictEqual(await call('factory_reset', { confirm: 'reset all' }), { reset: true });
  assert.strictEqual(resets, 1);
  assert.match(t.factory_reset.description, /cannot\s+be undone/);
  assert.match(t.factory_reset.description, /calibration is kept/);
  assert.match(t.factory_reset.description, /open X68MAX firmware/);
  const { readOnly } = require('../src/assistant');
  assert.ok(!readOnly('factory_reset', { confirm: 'reset all' }), 'the Assistant asks first');
});

test('delete_saved_profile: removes a library entry on this PC, never the keyboard', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'max68he-mcp-delete-'));
  const st = profiles.store(dir);
  const k = stub({ getProfile: async () => 0, exportProfile: async () => ({ format: 'max68he-profile', version: 1, profile: 0 }) });
  const { call } = tools(k, { profiles: st });
  const saved = await call('save_profile_to_library', { name: 'Old' });
  assert.strictEqual(st.list().length, 1);
  assert.deepStrictEqual(await call('delete_saved_profile', { id: saved.entry.id }), { library: [] });
  assert.match((await call('delete_saved_profile', { id: saved.entry.id })).error, /unknown saved profile/);
  fs.rmSync(dir, { recursive: true, force: true });
});
