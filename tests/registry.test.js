// The feature registry (src/features/index.js): methods onto Keyboard, routes, MCP tools and CLI
// commands from one feature object, and the real features wired into the server, MCP and protocol.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../src/features');

const httpError = (status, msg) => Object.assign(new Error(msg), { status });

test('mixin puts feature methods on a prototype and refuses a name defined twice', () => {
  const proto = { old() {} };
  const a = { id: 'a', methods: { hello() { return 1; } } };
  R.mixin(proto, [a]);
  assert.equal(proto.hello(), 1);
  R.mixin(proto, [a]);                                    // the same function again is fine
  assert.throws(() => R.mixin(proto, [{ id: 'b', methods: { old() {} } }]), /feature b: method old is already defined/);
});

test('routes: object form gets (body, ctx), function form gets ctx, ops get the keyboard; duplicates refused', async () => {
  const k = { name: 'kb' };
  const ctx = { keyboard: async () => k, httpError };
  const feats = [
    { id: 'obj', routes: { 'POST /api/a': async (body, c) => ({ body, same: c === ctx }) } },
    { id: 'fn', routes: (c) => ({ 'POST /api/b': async (body) => ({ b: body.x, has: typeof c.keyboard }) }) },
    { id: 'op', ops: [{ name: 'op_c', description: 'c', run: async (kb, args) => ({ kb: kb.name, args }),
      rest: { route: 'POST /api/c', args: (body) => ({ n: Number(body.n ?? 1) }), out: (d) => ({ wrapped: d }) } },
    { name: 'op_d', description: 'd', run: async () => 'd', rest: 'GET /api/d' }] },
  ];
  const r = R.routes(ctx, feats);
  assert.deepEqual(Object.keys(r).sort(), ['GET /api/d', 'POST /api/a', 'POST /api/b', 'POST /api/c']);
  assert.deepEqual(await r['POST /api/a']({ q: 1 }), { body: { q: 1 }, same: true });
  assert.deepEqual(await r['POST /api/b']({ x: 2 }), { b: 2, has: 'function' });
  assert.deepEqual(await r['POST /api/c']({ n: '3' }), { wrapped: { kb: 'kb', args: { n: 3 } } });
  assert.equal(await r['GET /api/d'](), 'd');
  assert.throws(() => R.routes(ctx, [feats[0], { id: 'again', routes: { 'POST /api/a': () => {} } }]), /route POST \/api\/a is already defined/);
});

test('registerMcp: tool lists, function form, ops and a plugin that registers its own tools', async () => {
  const seen = {};
  const server = { registerTool: (name, def, fn) => { seen[name] = { def, fn }; } };
  const z = require('zod').z;
  const tool = (fn) => async (args) => ({ ran: await fn({ k: 1 }, args) });
  const feats = [
    { id: 'list', mcp: [{ name: 't1', description: 'one', input: { a: z.number() }, run: (k, { a }) => a + k.k }] },
    { id: 'fn', mcp: ({ OPEN_FW }) => [{ name: 't2', description: `two ${OPEN_FW}`, run: () => 2 }] },
    { id: 'op', ops: [{ name: 't3', description: ({ OPEN_FW }) => `three ${OPEN_FW}`, input: (zz) => ({ b: zz.string() }), run: (k, { b }) => b }] },
    { id: 'self', mcp: ({ server: s }) => { s.registerTool('t4', { description: 'four' }, () => 4); } },
  ];
  const names = R.registerMcp(server, { z, tool, OPEN_FW: 'OPEN' }, feats);
  assert.deepEqual(names, ['t1', 't2', 't3']);
  assert.deepEqual(Object.keys(seen).sort(), ['t1', 't2', 't3', 't4']);
  assert.equal(seen.t2.def.description, 'two OPEN');
  assert.equal(seen.t3.def.description, 'three OPEN');
  assert.ok(!('inputSchema' in seen.t2.def));
  assert.deepEqual(await seen.t1.fn({ a: 2 }), { ran: 3 });
  assert.deepEqual(await seen.t3.fn({ b: 'x' }), { ran: 'x' });
});

test('cliCommands: commands and ops with a cli part', async () => {
  const printed = [];
  const feats = [
    { id: 'c', cli: [{ name: 'hello', help: '  hello   says hi', keyboard: false, run: () => 'hi' }] },
    { id: 'o', ops: [{ name: 'get_x', description: 'x', run: async (kb, args) => ({ kb, args }),
      cli: { name: 'x', help: '  x <n>', args: (rest, f, h) => ({ n: h.num(rest[0], 'n'), f: f.flag }), print: (d) => printed.push(d) } }] },
  ];
  const c = R.cliCommands(feats);
  assert.equal(c.hello.keyboard, false);
  assert.equal(c.x.keyboard, true);
  assert.equal(c.x.help, '  x <n>');
  await c.x.run('KB', ['4'], { flag: true }, { num: Number });
  assert.deepEqual(printed, [{ kb: 'KB', args: { n: 4, f: true } }]);
});

test('every core feature: an id, methods on Keyboard, routes on the server, tools in MCP, protocol re-exported', () => {
  const { Keyboard } = require('../src/keyboard');
  const P = require('../src/protocol');
  const { ROUTES } = require('../src/web/server');
  const tools = require('../src/mcp').server._registeredTools;
  const ids = new Set();
  for (const f of R.FEATURES) {
    assert.ok(f.id && !ids.has(f.id), `feature id ${f.id}`);
    ids.add(f.id);
    for (const [name, fn] of Object.entries(f.methods ?? {})) assert.strictEqual(Keyboard.prototype[name], fn, `${f.id}: ${name}`);
    for (const [key, v] of Object.entries(f.protocol ?? {})) assert.strictEqual(P[key], v, `${f.id}: protocol ${key}`);
    const r = typeof f.routes === 'function' ? f.routes({ keyboard: async () => ({}), httpError }) : f.routes ?? {};
    for (const key of [...Object.keys(r), ...(f.ops ?? []).filter((o) => o.rest).map((o) => o.rest.route ?? o.rest)]) {
      assert.ok(ROUTES[key], `${f.id}: route ${key}`);
    }
  }
  const names = [];                                       // every tool the features register, list or self-registered
  R.registerMcp({ registerTool: (name) => names.push(name) }, { z: require('zod').z, tool: (fn) => fn, OPEN_FW: '', WRITE_NOTE: '' }, R.FEATURES);
  assert.ok(names.length >= R.FEATURES.length);
  for (const name of names) assert.ok(tools[name], `tool ${name}`);
});

test('plugins load through the registry: their routes on the server, their tools in MCP', () => {
  const { ROUTES } = require('../src/web/server');
  const tools = require('../src/mcp').server._registeredTools;
  const ids = R.pluginFeatures().map((p) => p.id);
  assert.ok(ids.includes('games'));
  assert.ok(ROUTES['POST /api/games/play'] && ROUTES['POST /api/synth/glow']);
  assert.ok(tools.play_game && tools.get_games);
});
