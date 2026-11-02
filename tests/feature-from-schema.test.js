// Proof that a new setting needs only a schema entry: a made-up settings block and a made-up paged
// table (tests/fixtures/schema-made-up.json, not shipped) appear as Keyboard methods, REST routes with
// input checks, MCP tools with zod inputs, CLI commands, kbcode fields and in GET /api/schema, with no
// hand-written code — the same path (fromSchema) the registry takes for every shipped schema area.
const test = require('node:test');
const assert = require('node:assert');
const { z } = require('zod');
const R = require('../src/features');
const { fromSchema } = require('../src/base/feature');
const { Keyboard } = require('../src/keyboard');
const { checksum } = require('../src/protocol/core');
const AREA = require('./fixtures/schema-made-up.json');

const feature = R.register(fromSchema(AREA));
const httpError = (status, msg) => Object.assign(new Error(msg), { status });

// a keyboard with the open firmware and the 'glowTimer' feature: block 0xFE 40 / 41, table 0xFE 42 / 43
function fakeKeyboard() {
  const block = new Array(56).fill(0);
  const notes = Array.from({ length: 8 }, () => ({ len: 0, bytes: new Array(112).fill(0) }));
  const sent = [];
  const t = {
    async query(p) {
      sent.push(p);
      assert.equal(p[7], checksum(p, 7), 'checksummed header');
      const r = new Array(64).fill(0);
      r[0] = p[0]; r[1] = p[1];
      if (p[1] === 41) block.splice(0, 56, ...p.slice(8));
      if (p[1] === 40 || p[1] === 41) r.splice(8, 56, ...block);
      if (p[1] === 43) { const n = notes[p[2]]; n.len = p[4]; n.bytes.splice(p[3] * 56, 56, ...p.slice(8)); }
      if (p[1] === 42) { const n = notes[p[2]]; r[4] = n.len; r.splice(8, 56, ...n.bytes.slice(p[3] * 56, p[3] * 56 + 56)); }
      return r;
    },
  };
  const k = new Keyboard(t);
  k.info = { custom: true, model: 'max68he' };
  k.getCaps = async () => ({ features: ['glowTimer'] });
  return { k, sent, block };
}

test('schema only: Keyboard methods read and write the block and the table', async () => {
  const { k, block } = fakeKeyboard();
  assert.equal(typeof Keyboard.prototype.getGlowTimer, 'function');
  assert.deepEqual(await k.getGlowTimer(), { enabled: false, minutes: 0, color: [0, 0, 0], style: 'soft' });
  const after = await k.setGlowTimer({ enabled: true, minutes: 30, style: 'hard' });
  assert.deepEqual(after, { enabled: true, minutes: 30, color: [0, 0, 0], style: 'hard' });
  assert.deepEqual(block.slice(0, 6), [1, 30, 0, 0, 0, 1], 'bytes at the schema offsets');
  await assert.rejects(k.setGlowTimer({ minutes: 121 }), /minutes is 0..120/);
  assert.equal(await k.writeNotes(3, 'héllo'), 'héllo');
  assert.equal(await k.readNotes(3), 'héllo');
  await assert.rejects(k.writeNotes(3, 'x'.repeat(101)), /too long: 101 of 100 bytes/);
  await assert.rejects(k.readNotes(8), /index is 0..7/);
  const stock = fakeKeyboard().k;
  stock.info.custom = false;
  await assert.rejects(stock.getGlowTimer(), /needs the open firmware/);
});

test('schema only: REST routes with input checks', async () => {
  const { k } = fakeKeyboard();
  const routes = R.routes({ keyboard: async () => k, httpError }, [feature]);
  assert.deepEqual(Object.keys(routes).sort(), ['GET /api/settings/glowTimer', 'GET /api/tables/notes', 'POST /api/settings/glowTimer', 'POST /api/tables/notes']);
  assert.equal((await routes['POST /api/settings/glowTimer']({ minutes: 5, color: [1, 2, 3] })).minutes, 5);
  assert.deepEqual((await routes['GET /api/settings/glowTimer']({})).color, [1, 2, 3]);
  await assert.rejects(routes['POST /api/settings/glowTimer']({ minutes: 500 }), (e) => e.status === 400 && /minutes is 0..120/.test(e.message));
  await assert.rejects(routes['POST /api/settings/glowTimer']({ style: 'loud' }), (e) => e.status === 400 && /style is soft, hard/.test(e.message));
  await assert.rejects(routes['POST /api/settings/glowTimer']({ enabled: 'yes' }), (e) => e.status === 400);
  assert.deepEqual(await routes['POST /api/tables/notes']({ index: 2, value: 'abc' }), { index: 2, value: 'abc' });
  assert.deepEqual(await routes['GET /api/tables/notes']({ index: '2' }), { index: 2, value: 'abc' });
  await assert.rejects(routes['POST /api/tables/notes']({ index: 9, value: 'x' }), (e) => e.status === 400);
});

test('schema only: MCP tools with zod inputs', async () => {
  const { k } = fakeKeyboard();
  const tools = {};
  const server = { registerTool: (name, def, fn) => { tools[name] = { def, fn }; } };
  const tool = (fn) => async (args) => fn(k, args);
  R.registerMcp(server, { z, tool, OPEN_FW: '', WRITE_NOTE: '' }, [feature]);
  assert.deepEqual(Object.keys(tools).sort(), ['get_glow_timer', 'get_notes', 'set_glow_timer', 'set_notes']);
  const input = z.object(tools.set_glow_timer.def.inputSchema);
  assert.ok(input.safeParse({ minutes: 120, style: 'hard', color: [0, 0, 255] }).success);
  assert.ok(!input.safeParse({ minutes: 121 }).success && !input.safeParse({ style: 'loud' }).success);
  assert.match(tools.set_glow_timer.def.description, /keys glow after a press/);
  assert.equal((await tools.set_glow_timer.fn({ enabled: true })).enabled, true);
  assert.ok(!z.object(tools.set_notes.def.inputSchema).safeParse({ index: 1, value: 'x'.repeat(101) }).success);
  assert.equal(await tools.set_notes.fn({ index: 1, value: 'hi' }), 'hi');
});

test('schema only: CLI commands with flags', async () => {
  const { k } = fakeKeyboard();
  const c = R.cliCommands([feature]);
  assert.match(c['glow-timer'].help, /--minutes v/);
  const printed = [];
  const h = { out: (d) => printed.push(d), num: Number };
  await c['glow-timer'].run(k, [], { enabled: 'on', minutes: '15', color: '00ff00' }, h);
  assert.deepEqual(printed.pop(), { enabled: true, minutes: 15, color: [0, 255, 0], style: 'soft' });
  await assert.rejects(c['glow-timer'].run(k, [], { enabled: 'maybe' }, h), /--enabled is on or off/);
  await c.notes.run(k, ['4', 'note four'], {}, h);
  await c.notes.run(k, ['4'], {}, h);
  assert.deepEqual(printed, ['note four', 'note four']);
});

test('schema only: kbcode fields and GET /api/schema', async () => {
  assert.deepEqual(feature.kbcode.settings.glowTimer.map((f) => f.name), ['enabled', 'minutes', 'color', 'style']);
  assert.equal(feature.kbcode.settings.glowTimer[1].max, 120);
  assert.deepEqual(feature.kbcode.tables.notes.index, { name: 'index', min: 0, max: 7 });
  const { k } = fakeKeyboard();
  const schemaRoute = R.routes({ keyboard: async () => k, httpError }, [require('../src/features/schema')])['GET /api/schema'];
  const s = await schemaRoute({});
  assert.ok(s.blocks.some((b) => b.id === 'glowTimer') && s.tables.some((t) => t.id === 'notes'));
  assert.ok(s.blocks.some((b) => b.id === 'fwOptions'), 'the shipped schema too');
  assert.deepEqual(s.board.features, ['glowTimer']);
  assert.equal(s.available.blocks.glowTimer, true);
  assert.equal(s.available.blocks.fwOptions, false, 'the fake board has no optionsLayers');
  assert.equal(s.available.blocks.options, true, 'stock settings: every board');
});

test('schema only: kbcode kb.glowTimer({ ... }) is there, checked by the block, compared and written', async () => {
  const K = require('../src/kbcode');
  const C = require('../src/kbcode-core');
  assert.ok(C.metaFor(null).calls.includes('glowTimer'), 'the sandbox gets kb.glowTimer');
  assert.deepEqual(feature.kbcode.calls.map((c) => c.name), ['glowTimer']);
  const { k, block } = fakeKeyboard();
  k.getProfile = async () => 0;
  await k.setGlowTimer({ minutes: 30 });
  const code = "kb.glowTimer({ enabled: true, minutes: 30, color: 'teal' });";
  const r = await K.check(code, { keyboard: k });
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.deepEqual(r.plan.glowTimer, { enabled: true, minutes: 30, color: [0, 128, 128] });
  assert.equal(r.changes, 1);
  assert.match(r.summary[0], /glowTimer: enabled true \(was false\), color #008080 \(was #000000\)/);
  assert.doesNotMatch(r.summary[0], /minutes/, 'minutes is already 30');
  const a = await K.apply(k, code);
  assert.ok(a.ok, JSON.stringify(a));
  assert.deepEqual(block.slice(0, 5), [1, 30, 0, 128, 128]);
  assert.equal((await K.check(code, { keyboard: k })).changes, 0);
  const errs = async (c, keyboard = k) => (await K.check(c, { keyboard })).errors.map((e) => e.message).join('; ');
  assert.match(await errs('kb.glowTimer({ minutes: 121 })'), /minutes is 0..120/);
  assert.match(await errs('kb.glowTimer({ blink: 1 })'), /unknown glowtimer setting "blink"/);
  assert.match(await errs('kb.glowTimer()'), /kb\.glowTimer\(\{ enabled\?, minutes\?, color\?, \.\.\. \}\)/);
  const old = fakeKeyboard().k; old.getProfile = async () => 0; old.getCaps = async () => ({ features: [] });
  assert.match(await errs('kb.glowTimer({ enabled: true })', old), /needs a newer open firmware \(feature "glowTimer"\)/);
});
