// Controller mode (the on-board gamepad on / off, its USB mode, "bound keys stop typing"): a switch changes
// only what it sends. POST /api/gamepad/board/set and the MCP tool set_board_gamepad must leave the
// keyboard's curve, response and bindings alone; only { mapping: 'analog' } (the Gamepad page's
// "On the keyboard" Save) writes the Analog page's mapping to the keyboard.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { Keyboard } = require('../src/keyboard');

// a keyboard on the open firmware with xinput: 0xFD 0 reads / 1 writes the gamepad block,
// 2 writes / 3 reads the bindings (one target per slot). Curve linear, 0.3 / 3.2 / 1.2 mm, off,
// WASD on the left stick, like the user's keyboard.
function fakeKeyboard(features = ['gamepad', 'gamepadPlus', 'xinput']) {
  const block = new Array(64).fill(0);
  block[8] = 0; block[10] = 0; block[11] = 30; block[13] = 0x40; block[14] = 1; block[15] = 120;
  block[18] = 3; block[22] = 0; block[23] = 0; block[24] = 85; block[25] = 85; block[26] = 170; block[27] = 170; block[28] = 255; block[29] = 255;
  block[30] = 1;   // stored mode xinput
  const table = new Array(128).fill(0);
  table[14] = 3; table[15] = 4; table[9] = 1; table[21] = 2;   // W ly-, S ly+, A lx-, D lx+
  const sent = [];
  const t = {
    busy: Promise.resolve(),
    async query(p) {
      sent.push([...p]);
      const r = new Array(64).fill(0);
      r[0] = p[0]; r[1] = p[1]; r[2] = p[2];
      if (p[0] === 0xFD && p[1] === 1) for (let i = 8; i < 31; i++) block[i] = p[i];
      if (p[0] === 0xFD && (p[1] === 0 || p[1] === 1)) { for (let i = 8; i < 31; i++) r[i] = block[i]; r[31] = block[30]; }
      if (p[0] === 0xFD && p[1] === 2) for (let i = 0; i < p[3]; i++) table[p[2] + i] = p[8 + i];
      if (p[0] === 0xFD && p[1] === 3) { r[3] = Math.max(0, Math.min(56, 128 - p[2])); for (let i = 0; i < r[3]; i++) r[8 + i] = table[p[2] + i]; }
      return r;
    },
    async send() {},
  };
  const k = new Keyboard(t);
  k.info = { boardId: 2755, custom: true, unitMm: 0.005, model: 'max68he' };
  k.getCaps = async () => ({ features });
  k.close = () => {};
  const writes = () => sent.filter((p) => p[0] === 0xFD && (p[1] === 1 || p[1] === 2));
  return { k, sent, block, table, writes };
}

// what the keyboard's response settings are (everything but the switches a toggle may change)
const response = (block) => block.slice(10, 30).join(',');

// ---- the web route, against the real server with this keyboard -------------------------------------

const f = fakeKeyboard();
const realOpen = Keyboard.open;
Keyboard.open = async () => Object.assign(f.k, { model: require('../src/models').byKey('max68he') });
const { server } = require('../src/web/server');

let port;
test.before(() => new Promise((r) => server.listen(0, '127.0.0.1', () => { port = server.address().port; r(); })));
test.after(() => { Keyboard.open = realOpen; server.close(); });

function post(p, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: p,
      headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json' } }, (res) => {
      let out = '';
      res.on('data', (c) => { out += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(out || 'null') }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('route: { enabled } switches the controller on and off, curve and bindings untouched', async () => {
  const before = { resp: response(f.block), table: [...f.table] };
  f.sent.length = 0;
  const on = await post('/api/gamepad/board/set', { enabled: true });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(on.body.board.enabled, true);
  assert.equal(f.block[8], 1);
  assert.equal(response(f.block), before.resp, 'curve / dead zone / points / mode as they were');
  assert.deepStrictEqual(f.table, before.table, 'bindings as they were');
  assert.ok(!f.writes().some((p) => p[1] === 2), 'no bindings written');
  assert.equal(on.body.board.bindings.length, 4);
  const off = await post('/api/gamepad/board/set', { enabled: false });
  assert.equal(off.body.board.enabled, false);
  assert.equal(response(f.block), before.resp);
  assert.deepStrictEqual(f.table, before.table);
});

test('route: { keysStopTyping } and { enabled, output } change only those', async () => {
  const before = { table: [...f.table] };
  f.sent.length = 0;
  const r = await post('/api/gamepad/board/set', { keysStopTyping: true });
  assert.equal(r.body.board.keysStopTyping, true);
  assert.equal(f.block[9], 1);
  const hid = await post('/api/gamepad/board/set', { enabled: true, output: 'hid' });
  assert.deepStrictEqual([hid.body.board.enabled, hid.body.board.output, hid.body.board.reconnects], [true, 'hid', true]);
  assert.equal(f.block[11], 30, 'dead zone kept');
  assert.equal(f.block[10], 0, 'curve kept (linear)');
  assert.deepStrictEqual(f.table, before.table);
  assert.ok(!f.writes().some((p) => p[1] === 2), 'no bindings written');
});

test('route: nothing to change, bad mapping, bad output are refused; nothing written', async () => {
  f.sent.length = 0;
  assert.equal((await post('/api/gamepad/board/set', {})).status, 400);
  assert.equal((await post('/api/gamepad/board/set', { mapping: 'pc' })).status, 400);
  const bad = await post('/api/gamepad/board/set', { output: 'xbox' });
  assert.deepStrictEqual([bad.status, bad.body.error], [400, 'output is hid, xinput, off']);
  assert.deepStrictEqual(f.writes(), []);
});

test('route: { mapping: "analog" } (the Gamepad page Save) writes the Analog page mapping', async () => {
  const cfg = (await post('/api/analog/get', {})).body;
  f.sent.length = 0;
  const r = await post('/api/gamepad/board/set', { mapping: 'analog', enabled: true, keysStopTyping: false });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(f.writes().some((p) => p[1] === 2), 'bindings written');
  const want = cfg.bindings.filter((b) => !b.invert).map(({ slot, target }) => ({ slot, target }));
  const sort = (a) => [...a].sort((x, y) => x.slot - y.slot);
  assert.deepStrictEqual(sort(r.body.board.bindings), sort(want));
  assert.equal(r.body.board.curve, cfg.settings.curve);
  assert.equal(r.body.board.output, 'hid', 'the USB mode stays');
});

// ---- MCP: set_board_gamepad is partial too -----------------------------------------------------

test('MCP: set_board_gamepad { enabled } / { enabled, output } leave curve and bindings alone', async () => {
  const { createMcpServer } = require('../src/mcp');
  const g = fakeKeyboard();
  const s = createMcpServer({ conn: { run: (fn) => fn(), get: async () => g.k } });
  const tool = s._registeredTools.set_board_gamepad;
  assert.match(tool.description, /Partial: only the fields given change/);
  assert.match(tool.description, /Controller mode on \/ off/);
  const before = { resp: response(g.block), table: [...g.table] };
  for (const args of [{ enabled: true }, { enabled: false }, { keysStopTyping: true }, { enabled: true, output: 'hid' }, { enabled: true, output: undefined }]) {
    const res = await tool.handler(args);
    assert.ok(!res.isError, res.content[0].text);
  }
  assert.equal(g.block[8], 1);
  assert.equal(g.block[9], 1);
  assert.equal(g.block[30], 0, 'hid');
  assert.deepStrictEqual(g.block.slice(10, 30).join(','), before.resp);
  assert.deepStrictEqual(g.table, before.table);
  assert.ok(!g.writes().some((p) => p[1] === 2), 'no bindings written');
});
