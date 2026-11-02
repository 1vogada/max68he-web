// One program, every editor: the Key wizard, Blocks and Code edit the same setup stored on the keyboard
// (maps in the program, CAPS 'kaProgram'): map writes keep the stored kbcode text in step, the Blocks layout
// lives with the program, GET /api/script/source = MCP read_script_source, check() takes the keyboard's mode
// names without a keyboard, glide / axis rules go into the rule table where the walker has them.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const K = require('../src/kbcode');
const BL = require('../src/features/key-actions/blocks-layout');
const ST = require('../src/features/key-actions/setup-text');
const TR = require('../src/vm/rule-tree');
const features = require('../src/features');
const { keyBlocksRoutes } = require('../src/web/key-blocks-routes');
const { compileScript } = require('../src/kbscript');
const { keyTable } = require('../src/kbcode-core');
const { fakeProgramKeyboard } = require('./fixtures/ka-program-fake');

const T = keyTable('max68he');
const USER = require('./fixtures/ka-user-maps.json');
const httpError = (status, message) => Object.assign(new Error(message), { status });
const SCRIPT = "kb.onKeyboard(({ on, led, hsv }) => {\n  on('press', 'A', () => { led('A', hsv(0, 255, 255)); });\n});\n";
const program = () => {
  const r = compileScript(SCRIPT.slice(SCRIPT.indexOf('({'), SCRIPT.lastIndexOf(')')), { keySlot: (n) => T.byName.get(String(n).toLowerCase())?.slot });
  assert.ok(r.ok, JSON.stringify(r.errors));
  return r.bytes;
};
const routesFor = (kb) => features.routes({ keyboard: async () => kb, httpError });
const opRun = (name) => features.all().flatMap((f) => f.ops ?? []).find((o) => o.name === name).run;
const userModes = () => USER.modes.map(({ id, name }) => ({ id, name }));
const keysOf = (plan) => (plan.keyActions?.maps ?? []).map((m) => `${m.key}:${JSON.stringify(m.rules.map((r) => r.do))}`).sort();

test('check(): boardModes names the keyboard\'s modes without a keyboard (and turns on no feature checks)', async () => {
  const code = "kb.key('Up').when('press').if({ mode: 'Mouse' }).do('Enter');\nkb.mode('Nav');";
  const without = await K.check(code, { keyboard: null });
  assert.ok(without.errors.some((e) => /no mode named "Mouse"/.test(e.message)));
  const r = await K.check(code, { keyboard: null, boardModes: [{ id: 1, name: 'Mouse' }, { id: 2, name: 'Tilde' }] });
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.deepStrictEqual(r.plan.keyActions.modes, [{ id: 3, name: 'Nav' }], 'a new mode takes a number the keyboard has free');
  assert.deepStrictEqual(r.plan.keyActions.maps[0].rules[0].if, { mode: 'Mouse' });
});

test('setup text: rule statements come out, the rest of the script stays', () => {
  const text = "// mine\nkb.mode('Nav', 1);\nkb.key('Q')\n  .when('press')\n  .do('Enter');\nkb.key('E').actuation(1.2);\n" + SCRIPT;
  assert.deepStrictEqual(ST.statements(text).length, 4);
  const out = ST.withoutRules(text);
  assert.ok(!/when\(|kb\.mode/.test(out) && /actuation/.test(out) && /onKeyboard/.test(out) && /\/\/ mine/.test(out), out);
  assert.ok(!ST.isRule("kb.key('E').actuation(1.2).when('press').do('B')"), 'a mixed chain is not taken out');
  assert.ok(ST.isRule("kb.mode('Nav', 3, { flash: true })"));
});

test('a Wizard write, then Code: the stored kbcode text\'s own rules follow the maps; its program stays', async () => {
  const { kb } = fakeProgramKeyboard();
  const text = `kb.mode('Nav', 1);\nkb.key('Q').when('press').do('Enter');\n${SCRIPT}`;
  await kb.uploadScript(program(), { source: { text, kind: 'kbcode' } });
  await kb.setKeyActionsBatch({ maps: [{ key: 'Q', rules: [{ when: 'press', do: { key: 'Enter' } }] }], modes: [{ id: 1, name: 'Nav' }] });
  assert.strictEqual((await kb.readScriptSource()).text, text, 'rules that match the maps: the text is kept as written');
  // the Wizard (POST /api/key-actions): Q types Tab now, W is new
  const r = await kb.setKeyActionsBatch({ maps: [{ key: 'Q', rules: [{ when: 'press', do: { key: 'Tab' } }] }, { key: 'W', rules: [{ when: 'press', if: { mode: 'Nav' }, do: { key: 'Up' } }] }] });
  assert.ok(!r.setupNote);
  const stored = (await kb.readScriptSource()).text;
  assert.ok(stored.includes(SCRIPT.trim()), 'the kb.onKeyboard part is still there');
  const c = await K.check(stored, { keyboard: null });
  assert.ok(c.ok, JSON.stringify(c.errors));
  assert.deepStrictEqual(keysOf(c.plan), ['Q:[{"key":"Tab"}]', 'W:[{"key":"Up"}]']);
  // Code opens it: GET /api/ide/setup and the source reply say it is in step
  const setup = await routesFor(kb)['GET /api/ide/setup']({});
  assert.ok(setup.inSync && !setup.drift && !setup.composed, JSON.stringify(setup));
  assert.strictEqual(setup.code, stored);
  // a script without rules of its own is left alone; readers add the maps
  const { kb: kb2 } = fakeProgramKeyboard();
  await kb2.uploadScript(program(), { source: { text: SCRIPT, kind: 'kbcode' } });
  await kb2.setKeyActionsBatch({ maps: [{ key: 'Q', rules: [{ when: 'press', do: { key: 'Tab' } }] }] });
  assert.strictEqual((await kb2.readScriptSource()).text, SCRIPT);
  const src = (await routesFor(kb2)['GET /api/script/source']({})).source;
  assert.strictEqual(src.text, SCRIPT);
  assert.ok(src.inSync && /kb\.key\("Q"\)\.when\("press"\).*\.do\(\{"key":"Tab"\}\)/.test(src.kbcode), src.kbcode);
});

test('kbcode apply of a script with rules keeps that text as the setup (not a rewrite of the old one)', async () => {
  const { kb } = fakeProgramKeyboard();
  kb.getProfile = async () => 0;
  await kb.uploadScript(program(), { source: { text: SCRIPT, kind: 'kbcode' } });
  const v2 = `${SCRIPT}// my rule\nkb.key('Q').when('press').do('Tab');\n`;
  const out = await K.apply(kb, v2);
  assert.ok(out.ok, JSON.stringify(out.errors));
  assert.strictEqual((await kb.readScriptSource()).text, v2);
});

test('GET /api/script/source = MCP read_script_source (a tree setup and a kbcode one)', async () => {
  const { kb } = fakeProgramKeyboard();
  await kb.setKeyActionsBatch({ maps: USER.maps, modes: userModes() });          // no script: the tree only
  const R = routesFor(kb), mcp = opRun('read_script_source');
  const a = await R['GET /api/script/source']({}), b = await mcp(kb, {});
  assert.deepStrictEqual(a, b);
  assert.strictEqual(a.source.kind, 'tree');
  assert.ok(a.source.kbcode.includes('kb.mode("Mouse", 1)') && a.source.table.maps.length === USER.maps.length);
  await kb.uploadScript(program(), { source: { text: SCRIPT, kind: 'kbcode' } });
  const c = await R['GET /api/script/source']({}), d = await mcp(kb, {});
  assert.deepStrictEqual(c, d);
  assert.strictEqual(c.source.text, SCRIPT);
  assert.ok(c.source.kbcode.startsWith(SCRIPT.trim()) && c.source.kbcode.includes('kb.mode("Mouse", 1)'));
});

test('the Blocks layout round trip through the keyboard store, its cost, and the PC file as fallback', async () => {
  const { kb, fw } = fakeProgramKeyboard();
  await kb.uploadScript(program(), { source: { text: SCRIPT, kind: 'kbcode' } });
  await kb.setKeyActionsBatch({ maps: USER.maps, modes: userModes() });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'max68he-op-'));
  const fileA = path.join(dir, 'a', 'key-blocks.json'), fileB = path.join(dir, 'b', 'key-blocks.json');
  const pcA = keyBlocksRoutes({ httpError, keyboard: async () => kb, file: fileA });
  const pcB = keyBlocksRoutes({ httpError, keyboard: async () => kb, file: fileB });   // another PC: no file
  // an older setup: nothing on the keyboard yet, an old file loads
  fs.mkdirSync(path.dirname(fileA), { recursive: true });
  fs.writeFileSync(fileA, JSON.stringify({ workspace: { blocks: { languageVersion: 0, blocks: [] } } }));
  assert.deepStrictEqual(await pcA['GET /api/key-blocks'](), { workspace: { blocks: { languageVersion: 0, blocks: [] } }, from: 'file' });
  // the blocks as the page would have them: rebuilt from the maps, moved about and reordered
  const cur = await kb._progRead();
  const ws = BL.rebuild(cur.maps, cur.modes);
  ws.blocks.blocks.reverse().forEach((b, i) => { b.x = 40 + i * 7; b.y = 30 + i * 150; });
  const before = fw.src;
  const put = await pcA['PUT /api/key-blocks']({ workspace: ws });
  assert.ok(put.stored && put.form === 'positions', JSON.stringify(put));
  const cost = fw.src - before;
  assert.ok(cost > 0 && cost < 80, `layout ${put.bytes} B, the stored setup grew by ${cost} B`);
  const got = await pcB['GET /api/key-blocks']();
  assert.strictEqual(got.from, 'keyboard');
  assert.deepStrictEqual(BL.canon(got.workspace), BL.canon(ws), 'the same blocks');
  assert.deepStrictEqual(got.workspace.blocks.blocks.map((b) => [b.x, b.y]), ws.blocks.blocks.map((b) => [b.x, b.y]), 'at the same places');
  assert.strictEqual((await kb.readScriptSource()).text, SCRIPT, 'the kbcode text is untouched');
  // remap blocks each on their own (the rebuild stacks them), checkboxes as Blockly saves them: still positions
  const loose = { blocks: { languageVersion: 0, blocks: ws.blocks.blocks.flatMap((t) => {
    if (t.type !== 'kb_remap') return [JSON.parse(JSON.stringify(t, (k, v) => (v === 'FALSE' ? false : v === 'TRUE' ? true : v)))];
    const out = [];
    for (let b = t, y = t.y; b; b = b.next?.block, y += 60) { const { next, ...one } = b; out.push({ ...one, x: t.x + 300, y }); }
    return out;
  }) } };
  const put1 = await pcA['PUT /api/key-blocks']({ workspace: loose });
  assert.strictEqual(put1.form, 'positions');
  const got1 = (await pcB['GET /api/key-blocks']()).workspace;
  assert.deepStrictEqual(BL.canon(got1), BL.canon(loose));
  assert.deepStrictEqual(got1.blocks.blocks.map((b) => [b.x, b.y]), loose.blocks.blocks.map((b) => [b.x, b.y]));
  // blocks the rebuild can't make (a loose block): the whole workspace, packed
  const odd = JSON.parse(JSON.stringify(ws));
  odd.blocks.blocks.push({ type: 'kb_key', id: 'loose', x: 900, y: 10, fields: { KEY: 'B' } });
  const put2 = await pcA['PUT /api/key-blocks']({ workspace: odd });
  assert.ok(put2.stored && put2.form === 'workspace');
  const strip = (w) => JSON.parse(JSON.stringify(w, (k, v) => (k === 'id' ? undefined : v)));
  assert.deepStrictEqual((await pcB['GET /api/key-blocks']()).workspace, strip(odd));
  // a Wizard write the layout no longer shows: Blocks rebuilds from the maps (the keyboard says none, the file is not used)
  await kb.setKeyActionsBatch({ maps: [{ key: 'Q', rules: [{ when: 'press', do: { key: 'Tab' } }] }] });
  assert.deepStrictEqual(await pcA['GET /api/key-blocks'](), { workspace: null, from: 'keyboard' });
  // a change the layout still shows (only a mode name) keeps a positions layout
  await pcA['PUT /api/key-blocks']({ workspace: BL.rebuild((await kb._progRead()).maps, (await kb._progRead()).modes) });
  await kb.setModeName(3, 'Nav');
  assert.strictEqual((await pcB['GET /api/key-blocks']()).from, 'keyboard');
  assert.ok((await pcB['GET /api/key-blocks']()).workspace);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the stored tree: a layout part after the modes; an older reader sees the modes only', () => {
  const t = TR.toTree({ modes: [{ id: 1, name: 'Mouse' }] }, { blocks: [1, 0] });
  assert.deepStrictEqual(TR.readTree(t), [{ id: 1, name: 'Mouse' }]);
  assert.deepStrictEqual(TR.treeParts(t).blocks, [1, 0]);
  assert.strictEqual(TR.treeParts(TR.toTree({ modes: [] })).blocks, null);
});

test('glide / axis from depth: in the rule table where the walker has them (STATUS ruleOutputs), refused before', async () => {
  const glide = { key: 'W', rules: [{ when: 'press', do: { glide: [0, -100], ms: 300 } }] };
  const axis = { key: 'E', rules: [{ when: 'press', mode: 'while', do: { axis: 'LT', from: 0.5, to: 3 } }] };
  const { kb: old } = fakeProgramKeyboard();
  await assert.rejects(old.setKeyActionsBatch({ maps: [glide] }), /glide/);
  const { kb } = fakeProgramKeyboard({ ruleOutputs: true });
  await kb.setKeyActionsBatch({ maps: [glide, axis] });
  const back = await kb.getKeyActions();
  assert.deepStrictEqual(back.map((m) => m.key), ['W', 'E'].sort((a, b) => T.byName.get(a.toLowerCase()).slot - T.byName.get(b.toLowerCase()).slot));
  // and the simulator runs them (no "not simulated")
  const out = await routesFor(kb)['POST /api/ide/simulate']({ code: "kb.key('W').when('press').do(kb.mouse.glide(0, -100, 300));\nkb.key('E').when('down', 0.1).do(kb.gamepad.axisDepth('LT', 0.5, 3));", scenario: 'press W\nwait 400\nrelease W\ndepth E 2' });
  assert.deepStrictEqual(out.unsupported, []);
  assert.strictEqual(out.steps.slice(0, 2).reduce((n, s) => n + s.mouse.dy, 0), -100);
  assert.ok(out.steps[3].events.some((e) => /gamepad LT: 60%/.test(e.text)), JSON.stringify(out.steps[3]));
});
