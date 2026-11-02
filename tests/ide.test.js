// The Code tab as an IDE: the read-only driver helpers (src/features/ide/: names, lint, simulate, the stored
// setup) and the page's pure parts (web/kb-ide-core.js: string completion, the .d.ts reader, scenario steps).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ide = require('../src/features/ide');
const S = require('../src/features/ide/simulate');
const I = require('../web/kb-ide-core');

const n = S.names();
const all = (r) => r.steps.flatMap((s) => s.events.map((e) => e.text));

test('scenario: steps, defaults, and every mistake with its line', () => {
  const r = S.parseScenario('# a comment\ntap Q\nhold Esc 3000 1.2\npress Fn+LCtrl+M\nwait 50\nrelease M\ndepth Space 0.8', n);
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.steps.map((s) => [s.line, s.op, s.keys.join('+'), s.mm, s.ms]),
    [[2, 'tap', 'Q', 2.5, 40], [3, 'hold', 'Esc', 1.2, 3000], [4, 'press', 'Fn+LCtrl+M', 2.5, 0], [5, 'wait', '', undefined, 50], [6, 'release', 'M', 2.5, 0], [7, 'depth', 'Space', 0.8, 0]]);
  const bad = S.parseScenario('jump Q\ntap Nokey\nhold Q\npress Q 9\nwait -1\ntap', n);
  assert.deepStrictEqual(bad.errors.map((e) => e.line), [1, 2, 3, 4, 5, 6]);
  assert.match(bad.errors[1].message, /no key named Nokey/);
});

test('simulate: rules (claims, key out, hold enters a mode, mouse keys) and the script (LEDs) in one program', async () => {
  const code = `kb.mode('Mouse');
kb.key('Q').when('press').do('Enter');
kb.key('M').when('hold', 1000).if({ held: ['Fn'] }).do(kb.mode('Mouse').toggle());
kb.key('Up').when('press').if({ mode: 'Mouse' }).do(kb.mouse.move('up', { start: 100, max: 1200, rampMs: 1000 }));
kb.onKeyboard(({ on, led, ledOff }) => { on('press', 'W', () => { led('W', 'red'); }); on('release', 'W', () => { ledOff('W'); }); });
`;
  const r = await ide.simulateCode(code, 'tap Q\npress W\nrelease W\npress Fn\nhold M 1100\nrelease Fn\nhold Up 500\ntap Up');
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.ok(r.program.rules, 'the maps are a rule table in the program');
  assert.deepStrictEqual(r.steps[0].events.map((e) => e.text), ['sends Enter (down)', 'lets go of Enter']);
  assert.deepStrictEqual(r.steps[0].claimed, ['Q'], 'Q is taken by its rule');
  assert.deepStrictEqual(r.steps[1].types, ['W'], 'W still types');
  assert.deepStrictEqual(r.steps[1].events.map((e) => e.text), ['lights W #ff0000']);
  assert.deepStrictEqual(r.steps[2].events.map((e) => e.text), ['LED off: W']);
  assert.ok(r.steps[4].events.some((e) => e.text === 'mode Mouse on' && e.t >= r.steps[4].at + 999), 'after the 1 s hold');
  assert.ok(r.steps[6].mouse.dy < 0, `Up moves the pointer up (${r.steps[6].mouse.dy})`);
  assert.strictEqual(r.modes, 1);
});

test('simulate: compile errors come back with the script line; nothing to run is said plainly', async () => {
  const bad = await ide.simulateCode("kb.key('Q').actuation(9);", 'tap Q');
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.compiled, false);
  assert.strictEqual(bad.errors[0].line, 1);
  const none = await ide.simulateCode("kb.key('Q').actuation(1.2);", 'tap Q');
  assert.ok(none.ok && none.empty, 'a settings-only script has no program');
  assert.deepStrictEqual(none.steps[0].events, []);
});

test('simulate: a run-time fault stops the program like on the keyboard', async () => {
  const r = await ide.simulateCode("kb.onKeyboard(({ on }) => { let z = 0; on('press', 'Q', () => { z = 5 / z; }); });", 'tap Q\ntap Q');
  assert.ok(r.ok);
  assert.ok(r.fault && /divided by 0/.test(r.fault.text));
  assert.strictEqual(r.steps.length, 1, 'stops at the step that faulted');
});

test('routes: names, lint and simulate never open the keyboard; MCP simulate_kb_code', async () => {
  const keyboard = () => { throw new Error('opened the keyboard'); };
  const httpError = (s, m) => Object.assign(new Error(m), { status: s });
  const R = ide.routes;
  const names = await R['GET /api/ide/names']({}, { keyboard });
  assert.ok(names.keys.includes('Space') && names.typeKeys.includes('Enter') && names.colours.includes('red') && names.builtins.includes('led'));
  const lint = await R['POST /api/ide/lint']({ code: "kb.key('Nokey').actuation(1);" }, { keyboard, httpError });
  assert.strictEqual(lint.ok, false);
  assert.strictEqual(lint.errors[0].line, 1);
  await assert.rejects(R['POST /api/ide/lint']({}, { keyboard, httpError }), /code is the script text/);
  const sim = await R['POST /api/ide/simulate']({ code: "kb.key('Q').when('press').do('Enter');", scenario: 'tap Q' }, { keyboard, httpError });
  assert.deepStrictEqual(all(sim), ['sends Enter (down)', 'lets go of Enter']);
  const tool = ide.mcp({ z: require('zod').z }).find((t) => t.name === 'simulate_kb_code');
  const out = await tool.run({ code: "kb.key('Q').when('press').do('Enter');", scenario: 'tap Q' });
  assert.match(out.content[0].text, /sends Enter/);
});

test('lint: the keyboard\'s own mode names (sent by the page) count; line 1 columns stay right', async () => {
  const h = { httpError: (s, m) => new Error(m) };
  const code = "kb.key('W').actuation(9);\nkb.key('Up').when('press').if({ mode: 'Mouse' }).do('Enter');";
  const without = await ide.routes['POST /api/ide/lint']({ code }, h);
  assert.ok(without.errors.some((e) => /no mode named "Mouse"/.test(e.message)));
  const withModes = await ide.routes['POST /api/ide/lint']({ code, modes: [{ id: 1, name: 'Mouse' }, { id: 2, name: "bad'name" }] }, h);
  assert.deepStrictEqual(withModes.errors.map((e) => [e.line, e.col]), [[1, 13]], 'only the real error, at its own column');
});

test('setup: the stored kbcode text and the maps in the program become one script; drift is reported', async () => {
  const table = { modes: [{ id: 1, name: 'Nav' }], maps: [{ key: 'Q', rules: [{ when: 'press', do: { key: 'Enter' } }] }] };
  const fake = (text) => ({
    info: { model: 'max68he' },
    scriptStatus: async () => ({ state: 'running', length: 120, progMax: 7936, vm: 4, srcLength: text ? 50 : 0 }),
    readScriptSource: async () => ({ kind: 'kbcode', text }),
    getCaps: async () => ({ features: ['script', 'kaProgram', 'keyActions'] }),
    readKeyActionsOnVm: async () => table,
  });
  const script = "kb.onKeyboard(({ on, led }) => { on('press', 'W', () => { led('W', 'red'); }); });\n";
  const a = await ide.setupOf(fake(script));
  assert.ok(a.composed && a.inSync);
  assert.ok(a.code.startsWith(script) && a.code.includes("kb.key(\"Q\").when(\"press\").do({\"key\":\"Enter\"})"), a.code);
  const b = await ide.setupOf(fake("kb.key('Q').when('press').do('Tab');\n"));
  assert.ok(b.drift && !b.inSync, 'the script\'s rule differs from the maps on the keyboard');
  const c = await ide.setupOf(fake(null));
  assert.strictEqual(c.text, null);
  assert.strictEqual(c.code, c.mapsCode);
  // the whole script compiles back to the same maps
  const again = await ide.simulateCode(a.code, 'tap Q');
  assert.deepStrictEqual(all(again), ['sends Enter (down)', 'lets go of Enter']);
});

test('page: quoted arguments know what they name', () => {
  const kind = (s) => I.stringContext(s)?.kind ?? null;
  assert.strictEqual(kind("kb.key('U"), 'key');
  assert.strictEqual(kind(".if({ held: ['Fn', 'LC"), 'key');
  assert.strictEqual(kind(".if({ mode: 'Mo"), 'mode');
  assert.strictEqual(kind("kb.mode('"), 'mode');
  assert.strictEqual(kind("on('press', 'W"), 'key');
  assert.strictEqual(kind("on('"), 'event');
  assert.strictEqual(kind("led('W', 're"), 'colour');
  assert.strictEqual(kind(".do('Ent"), 'typeKey');
  assert.strictEqual(kind("kb.lighting.effect('St"), 'effect');
  assert.strictEqual(kind(".when('h"), 'trigger');
  assert.strictEqual(kind(".how('t"), 'how');
  assert.strictEqual(kind("kb.key('Q').actuation("), null, 'not in a string');
  const names = { keys: ['Up', 'U', 'Space'], aliases: [['escape', 'Esc']], modes: ['Mouse', 'Nav'] };
  assert.deepStrictEqual(I.stringHints(I.stringContext("kb.key('u"), names), ['U', 'Up']);
  assert.deepStrictEqual(I.stringHints(I.stringContext(".if({ mode: 'n"), names), ['Nav']);
  assert.deepStrictEqual(I.scriptModes("kb.mode('Nav'); kb.mode(\"Mouse\", 1);"), ['Nav', 'Mouse']);
  assert.ok(I.inKeyboardFn("kb.onKeyboard(({ on }) => {\n  on('press', 'Q', () => { "));
  assert.ok(!I.inKeyboardFn("kb.onKeyboard(({ on }) => {});\nkb.key("));
  assert.strictEqual(I.scenarioLine('hold', 'Esc'), 'hold Esc 1000');
});

test('page: the kb.d.ts reader finds the API the completion offers', () => {
  const d = I.parseDts(fs.readFileSync(path.join(__dirname, '..', 'docs', 'kb.d.ts'), 'utf8'));
  assert.strictEqual(d.globals.kb, 'KB');
  for (const m of ['key', 'mode', 'onKeyboard', 'lighting']) assert.ok(d.types.KB.some((x) => x.name === m), m);
  for (const m of ['on', 'every', 'depth', 'led', 'tap']) assert.ok(d.types.KeyboardApi.some((x) => x.name === m), m);
  assert.deepStrictEqual(I.chainOf("kb.key('Up')\n  .when('press')"), ['kb', 'key', 'when']);
  const s = I.fromKeyActions({ maps: [{ key: 'Q', rules: [{ when: 'press', do: { text: 'hi' } }] }] });
  assert.match(s, /kb\.key\('Q'\)\.when\('press'\)\.do\(kb\.type\('hi'\)\);/);
  assert.match(I.md('# T\n\n```js\nkb.key(1);\n```').html, /data-snip="0"/);
});
