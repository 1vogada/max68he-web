// The web UI's console logger (web/log.js): one line per action, reads at debug level, no secrets
const test = require('node:test');
const assert = require('node:assert');
const { createLogger, describe, isRead, redact } = require('../web/log');

function capture(debug = false) {
  const lines = [];
  const out = {};
  for (const level of ['log', 'info', 'debug', 'warn', 'error']) out[level] = (...a) => lines.push([level, ...a]);
  return { log: createLogger({ out, debug: () => debug }), lines };
}

test('a write logs "[apply] <page>: <what changed> -> ok (ms)"', () => {
  const { log, lines } = capture();
  const names = { 14: 'W', 9: 'A' };
  log.request({ method: 'POST', url: '/api/switches', body: { slots: [14, 9, 15, 21], actuation: 1.2 }, page: 'Switches', ok: true, ms: 230 });
  log.request({ method: 'POST', url: '/api/remap', body: { slot: 14, value: 'Up', layer: 'base' }, page: 'Remap', ok: true, ms: 41, nameOf: (s) => names[s] });
  log.request({ method: 'POST', url: '/api/fw-options', body: { perf: true }, page: 'Quick settings', ok: true, ms: 12 });
  assert.deepStrictEqual(lines, [
    ['info', '[apply] Switches: 4 keys, actuation 1.20 mm -> ok (230 ms)'],
    ['info', '[apply] Remap: W, value "Up", layer "base" -> ok (41 ms)'],
    ['info', '[apply] Quick settings: perf on -> ok (12 ms)'],
  ]);
});

test('a failure is an error line with the reason and the request', () => {
  const { log, lines } = capture();
  log.request({ method: 'POST', url: '/api/lighting', body: { mode: 99 }, page: 'RGB effects', ok: false, ms: 8, error: 'mode is 0..19', status: 400 });
  assert.strictEqual(lines[0][0], 'error');
  assert.strictEqual(lines[0][1], '[apply] RGB effects: mode 99 -> failed (8 ms): mode is 0..19');
  assert.deepStrictEqual(lines[0][2], { method: 'POST', url: '/api/lighting', status: 400, body: { mode: 99 } });
});

test('reads are debug lines: hidden unless debug is on, always in the history', () => {
  const quiet = capture(false);
  quiet.log.request({ method: 'GET', url: '/api/state', ok: true, ms: 41 });
  quiet.log.request({ method: 'POST', url: '/api/advanced/list', ok: true, ms: 5 });
  assert.strictEqual(quiet.lines.length, 0);
  assert.deepStrictEqual(quiet.log.history.map((e) => [e.level, e.line]), [
    ['debug', '[read] GET /api/state -> ok (41 ms)'], ['debug', '[read] POST /api/advanced/list -> ok (5 ms)']]);
  const loud = capture(true);
  loud.log.request({ method: 'GET', url: '/api/state', ok: true, ms: 41 });
  assert.deepStrictEqual(loud.lines, [['debug', '[read] GET /api/state -> ok (41 ms)']]);
  // a failed read still shows
  quiet.log.request({ method: 'GET', url: '/api/state', ok: false, ms: 3, error: 'keyboard not found' });
  assert.strictEqual(quiet.lines[0][0], 'error');
});

test('which requests only read', () => {
  for (const [m, u, b] of [['GET', '/api/state'], ['POST', '/api/ping'], ['POST', '/api/macro/get'], ['POST', '/api/texts'], ['POST', '/api/stats'],
    ['POST', '/api/calibration', { action: 'status' }], ['POST', '/api/sequence/preview'], ['POST', '/api/firmware/size'], ['POST', '/api/export']]) {
    assert.ok(isRead(m, u, b), `${m} ${u}`);
  }
  for (const [m, u, b] of [['POST', '/api/switches'], ['POST', '/api/calibration', { action: 'start' }], ['POST', '/api/stats/reset'],
    ['DELETE', '/api/key-actions'], ['PUT', '/api/key-blocks'], ['POST', '/api/import'], ['POST', '/api/gallery/toggle'], ['POST', '/api/firmware/flash']]) {
    assert.ok(!isRead(m, u, b), `${m} ${u}`);
  }
});

test('no secrets: API keys, tokens and passwords are hidden, also deep inside', () => {
  const { log, lines } = capture();
  const key = 'sk-test.not.a.key.WXYZ';
  log.request({ method: 'POST', url: '/api/assistant/key', body: { key }, page: 'AI assistant', ok: true, ms: 3 });
  log.request({ method: 'POST', url: '/api/assistant/key', body: { key }, page: 'AI assistant', ok: false, ms: 3, error: 'bad key' });
  log('ui', 'nested', { cfg: { apiKey: key, list: [{ token: key, password: key }] } });
  assert.ok(!JSON.stringify(lines).includes(key), JSON.stringify(lines));
  assert.ok(!JSON.stringify(log.history).includes(key));
  assert.match(lines[0][1], /key "\(hidden\)"/);
  assert.deepStrictEqual(redact({ key: 'A', slot: 3 }, '/api/remap'), { key: 'A', slot: 3 });   // a key name elsewhere is not a secret
});

test('describe keeps lines short: long text, arrays and objects are summarised', () => {
  assert.strictEqual(describe('/api/text/set', { index: 3, text: 'x'.repeat(100) }), `index 3, text "${'x'.repeat(37)}…" (100 chars)`);
  assert.strictEqual(describe('/api/key-actions/batch', { maps: [1, 2, 3], remove: [] }), 'maps: 3 items, remove: 0 items');
  assert.strictEqual(describe('/api/picture', { picture: 1, colors: [[1, 'ff0000']], show: true }), 'picture 1, colors: 1 item, show on');
  assert.strictEqual(describe('/api/fw-reset', { confirm: 'reset all' }), '');
  const { log } = capture();
  log.request({ method: 'POST', url: '/api/fw-reset', body: { confirm: 'reset all' }, page: 'Reset', ok: true, ms: 900 });
  assert.strictEqual(log.history[0].line, '[apply] Reset: POST /api/fw-reset -> ok (900 ms)');
});

test('the history keeps the last lines only', () => {
  const out = { info() {}, log() {} };
  const log = createLogger({ out, keep: 3 });
  for (let i = 0; i < 5; i++) log('ui', `line ${i}`);
  assert.deepStrictEqual(log.history.map((e) => e.message), ['line 2', 'line 3', 'line 4']);
});
