// Feature gallery (src/features/gallery, src/plugins.js): every feature listed with its switch;
// plugins switch in config/plugins.json, firmware parts only mark a choice for the next build.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const plugins = require('../src/plugins');
const G = require('../src/features/gallery');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'max68he-gallery-'));
const real = { plugins: { ...plugins.deps }, gallery: { ...G.deps } };

// two plugin folders, a firmware manifest with one part that needs another
function setup() {
  const root = path.join(tmp, `plugins-${Math.random().toString(36).slice(2)}`);
  for (const [id, name] of [['alpha', 'Alpha'], ['beta', 'Beta']]) {
    fs.mkdirSync(path.join(root, id, 'web'), { recursive: true });
    fs.writeFileSync(path.join(root, id, 'index.js'), `module.exports = { name: '${name}', description: '${name} does things' };`);
    fs.writeFileSync(path.join(root, id, 'web', `${id}.js`), '');
  }
  Object.assign(plugins.deps, { root, config: path.join(root, 'plugins.json') });
  const features = [
    { id: 'games', make: 'GAMES', name: 'Games', description: 'on-board games', default: true, requires: [], caps: ['games'], group: 'games', storage: null, cost: { flash: 9000, ram: 600 } },
    { id: 'fx', make: 'FX', name: 'Effects', description: 'open effects', default: true, requires: [], caps: ['openFx'], group: 'lighting', storage: null, cost: null },
    { id: 'pfx', make: 'PFX', name: 'Pressure effects', description: 'needs effects', default: true, requires: ['fx'], caps: [], group: 'lighting', storage: null, cost: null },
  ];
  const fwb = require('../src/fw-builder');
  Object.assign(G.deps, {
    file: path.join(root, 'gallery.json'),
    fwb: () => ({ features: () => ({ available: true, features, sizes: null }), normalizeFlags: fwb.normalizeFlags }),
    plugins: () => plugins,
    loaded: () => ['alpha'],
  });
  return root;
}
test.after(() => {
  Object.assign(plugins.deps, real.plugins);
  Object.assign(G.deps, real.gallery);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const keyboard = (features) => ({ info: { custom: true }, model: { key: 'max68he' }, async getCaps() { return { features } } });

test('the gallery lists firmware parts, programs, plugins and built-in features', async () => {
  setup();
  const g = await G.gallery(keyboard(['games', 'optionsLayers']));
  assert.deepStrictEqual(g.keyboard, { connected: true, custom: true, model: 'max68he', features: ['games', 'optionsLayers'] });
  assert.deepStrictEqual(g.firmware.items.map((f) => [f.id, f.onKeyboard, f.enabled, f.marked]),
    [['games', true, true, false], ['fx', false, false, false], ['pfx', null, true, false]]);
  assert.deepStrictEqual(g.firmware.items[0].cost, { flash: 9000, ram: 600 });
  assert.deepStrictEqual(g.plugins.items.map((p) => [p.id, p.name, p.enabled, p.loaded]), [['alpha', 'Alpha', true, true], ['beta', 'Beta', true, false]]);
  assert.strictEqual(g.programs.available, false);
  assert.match(g.programs.reason, /no program store/);
  const bi = Object.fromEntries(g.builtIn.items.map((f) => [f.id, f]));
  assert.ok(bi.switches.mcp.includes('set_switch'));
  assert.ok(bi['key-actions'].mcp.includes('set_key_actions'));        // a feature that registers its tools on the server itself
  assert.deepStrictEqual(bi.gallery.mcp, ['list_features', 'set_feature_enabled']);
  for (const f of g.builtIn.items) assert.ok(f.description, `${f.id} has a description in the gallery`);
  // without a keyboard: nothing is known about the parts, the rest still lists
  const none = await G.gallery(null);
  assert.strictEqual(none.keyboard.connected, false);
  assert.ok(none.firmware.items.every((f) => f.onKeyboard === null && f.enabled === f.default));
});

test('a plugin switches in config/plugins.json and only enabled plugins load', async () => {
  const root = setup();
  assert.deepStrictEqual(plugins.loadPlugins().map((p) => p.id), ['alpha', 'beta']);
  const r = await G.toggle({ kind: 'plugin', id: 'beta', enabled: false });
  assert.deepStrictEqual([r.id, r.enabled], ['beta', false]);
  assert.match(r.note, /Restart the app/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(root, 'plugins.json'), 'utf8')), { disabled: ['beta'] });
  assert.deepStrictEqual(plugins.loadPlugins().map((p) => p.id), ['alpha']);
  assert.deepStrictEqual(plugins.loadPlugins()[0].scripts, ['/plugins/alpha/alpha.js']);
  assert.match((await G.toggle({ kind: 'plugin', id: 'beta', enabled: true })).note, /Beta on: saved. Restart the app/);
  assert.deepStrictEqual(plugins.loadPlugins().map((p) => p.id), ['alpha', 'beta']);
  await assert.rejects(G.toggle({ kind: 'plugin', id: 'nope', enabled: true }), (e) => e.status === 404);
  await assert.rejects(G.toggle({ kind: 'plugin', id: 'beta' }), (e) => e.status === 400);
});

test('a firmware part only marks the next build; one that needs another is refused', async () => {
  const root = setup();
  const r = await G.toggle({ kind: 'firmware', id: 'games', enabled: false });
  assert.match(r.note, /has not changed: build and flash/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(root, 'gallery.json'), 'utf8')), { firmware: { games: false } });
  const g = await G.gallery(keyboard(['games']));
  assert.deepStrictEqual(g.firmware.items.find((f) => f.id === 'games'), { ...g.firmware.items.find((f) => f.id === 'games'), enabled: false, onKeyboard: true, marked: true });
  // off takes what needs it along, on takes what it needs
  const off = await G.toggle({ kind: 'firmware', id: 'fx', enabled: false });
  assert.deepStrictEqual([off.also, off.choice], [['pfx'], { games: false, fx: false, pfx: false }]);
  assert.match(off.note, /with Pressure effects, which need it/);
  const on = await G.toggle({ kind: 'firmware', id: 'pfx', enabled: true });
  assert.deepStrictEqual([on.also, on.choice], [['fx'], { games: false, fx: true, pfx: true }]);
  // a choice file that breaks a need (edited by hand) is refused by the builder's check
  fs.writeFileSync(path.join(root, 'gallery.json'), JSON.stringify({ firmware: { fx: false, pfx: true } }));
  await assert.rejects(G.toggle({ kind: 'firmware', id: 'games', enabled: true }), (e) => e.status === 400 && /needs Effects/.test(e.message));
  await assert.rejects(G.toggle({ kind: 'firmware', id: 'zzz', enabled: true }), (e) => e.status === 404);
  const c = await G.toggle({ kind: 'firmware', clear: true });
  assert.ok(c.cleared);
  assert.strictEqual((await G.gallery(null)).firmware.choice, null);
  await assert.rejects(G.toggle({ kind: 'program', id: 'x', enabled: true }), (e) => e.status === 404);
  await assert.rejects(G.toggle({ kind: 'program', id: 'main', enabled: true }), (e) => e.status === 503);   // no keyboard
  await assert.rejects(G.toggle({ kind: 'app', id: 'switches', enabled: false }), (e) => e.status === 400);
});

test('REST and MCP: GET /api/gallery, POST /api/gallery/toggle, list_features, set_feature_enabled', async () => {
  setup();
  const features = require('../src/features');
  const httpError = (status, message) => Object.assign(new Error(message), { status });
  const routes = features.routes({ keyboard: async () => { throw new Error('no keyboard'); }, httpError, intIn: () => 0 }, [G]);
  const g = await routes['GET /api/gallery']({});
  assert.strictEqual(g.keyboard.connected, false);
  await assert.rejects(routes['POST /api/gallery/toggle']({ kind: 'nope' }), (e) => e.status === 400);
  // the real MCP server has both tools
  const { server } = require('../src/mcp');
  for (const name of ['list_features', 'set_feature_enabled']) assert.ok(server._registeredTools[name], name);
  assert.match(server._registeredTools.set_feature_enabled.description, /does not change/);
  const tools = Object.fromEntries(features.mcpTools({ z: require('zod').z, tool: (f) => f, conn: { get: async () => keyboard(['games']) } }, [G]).map((t) => [t.name, t]));
  const list = JSON.parse((await tools.list_features.run({})).content[0].text);
  assert.strictEqual(list.keyboard.connected, true);
  const set = await tools.set_feature_enabled.run({ kind: 'plugin', id: 'alpha', enabled: false });
  assert.match(set.content[0].text, /"enabled": false/);
  const refused = await tools.set_feature_enabled.run({ kind: 'program', id: 'x', enabled: true });
  assert.ok(refused.isError);
  assert.match(refused.content[0].text, /^error: no program "x"/);
});

test('programs: the program in the keyboard store, its switch runs / stops it (REST and MCP)', async () => {
  setup();
  let state = 'running';
  const k = { ...keyboard(['script']),
    async scriptStatus() { return { state, length: 84, saved: true }; },
    async readScriptSource() { return { kind: 'kbcode', text: 'kb.onKeyboard(() => {})' }; },
    async stopScript() { state = 'stopped'; return { state }; },
    async startScript() { state = 'running'; return { state }; } };
  const g = await G.gallery(k);
  assert.strictEqual(g.programs.available, true);
  assert.deepStrictEqual(g.programs.items.map((p) => [p.kind, p.id, p.name, p.enabled]), [['program', 'main', 'Code (kbcode) program', true]]);
  assert.match(g.programs.items[0].description, /84 bytes, running, saved in flash/);
  const off = await G.toggle({ kind: 'program', id: 'main', enabled: false }, async () => k);
  assert.deepStrictEqual([off.enabled, state], [false, 'stopped']);
  assert.strictEqual((await G.gallery(k)).programs.items[0].enabled, false);
  const features = require('../src/features');
  const tools = Object.fromEntries(features.mcpTools({ z: require('zod').z, tool: (f) => f, conn: { get: async () => k } }, [G]).map((t) => [t.name, t]));
  const on = JSON.parse((await tools.set_feature_enabled.run({ kind: 'program', id: 'main', enabled: true })).content[0].text);
  assert.deepStrictEqual([on.enabled, state], [true, 'running']);
  // an empty store: supported, nothing listed
  state = 'empty';
  const empty = await G.gallery(k);
  assert.deepStrictEqual([empty.programs.available, empty.programs.items.length], [true, 0]);
  assert.match(empty.programs.reason, /No program on the keyboard/);
});
