// The stored source of a rules program as a compact syntax tree (src/vm/rule-tree.js): program + tree
// rebuild the key action table, the Blocks workspace and kbcode text; round trips both ways.
const test = require('node:test');
const assert = require('node:assert');
const RT = require('../src/vm/rule-table');
const TR = require('../src/vm/rule-tree');
const S = require('../src/kbscript-store');
const { rulesToProgram } = require('../src/vm/ka-to-vm');
const { keyTable, compile } = require('../src/kbcode-core');
const { runScript } = require('../src/kbcode');
const B = require('../web/key-blocks-compile');

const T = keyTable('max68he');
const slot = (n) => (Number.isInteger(n) ? n : T.byName.get(String(n).toLowerCase())?.slot);
const keyName = (s) => T.bySlot.get(s)?.name ?? s;
const STATE = { model: 'max68he', open: true, features: ['script', 'keyActions', 'modeFlash'], engine: 7, entries: 150,
  modes: [{ id: 1, name: 'Mouse' }, { id: 2, name: 'Tilde' }], profile: 0, unitMm: 0.005 };
const FIXTURES = ['ka-mouse-mode', 'ka-tilde-mode', 'ka-user-maps'];
const byKey = (maps) => [...maps].sort((a, b) => String(a.key).localeCompare(String(b.key)));
const noIds = (ws) => JSON.parse(JSON.stringify(ws, (k, v) => (k === 'id' ? undefined : v)));

test('the tree is a few bytes: mode names only (the rules are in the program)', () => {
  const tab = require('./fixtures/ka-user-maps.json');
  const tree = TR.toTree(tab);
  assert.ok(tree.length <= 16, `${tree.length} bytes`);
  const json = S.encodeSource(JSON.stringify(tab), 'rules').blob.length;
  const stored = S.encodeSource(tree, 'tree');
  assert.ok(stored.blob.length < json / 10, `tree ${stored.blob.length} B vs rules JSON ${json} B packed`);
  assert.deepStrictEqual(S.decodeSource(stored.fmt, stored.blob).bytes, tree);
  assert.deepStrictEqual(TR.readTree(tree), tab.modes);
});

for (const f of FIXTURES) {
  test(`${f}: program + tree -> the same table; -> kbcode -> the same rules; -> Blocks -> the same rules`, async () => {
    const tab = require(`./fixtures/${f}.json`);
    const prog = rulesToProgram(tab, { keySlot: slot });
    const back = TR.fromProgram(prog.bytes, TR.toTree(tab), { keyName });
    assert.deepStrictEqual(TR.normal(back), TR.normal(tab), 'program + tree');
    assert.deepStrictEqual(back.modes.map(({ id, name }) => ({ id, name })), tab.modes);
    // kbcode text, both ways: it compiles to the same rules, and printing those again gives the same text
    const text = TR.toKbcode(back);
    const r = await compile(text, { state: STATE, run: runScript });
    assert.ok(r.ok, JSON.stringify(r.errors));
    assert.deepStrictEqual(TR.normal(r.plan.keyActions), TR.normal(tab), 'kbcode');
    const again = rulesToProgram({ modes: r.plan.keyActions.modes, maps: r.plan.keyActions.maps }, { keySlot: slot });
    assert.deepStrictEqual(again.bytes, prog.bytes, 'the same program from the kbcode');
    assert.strictEqual(TR.toKbcode(TR.fromProgram(again.bytes, TR.toTree(r.plan.keyActions), { keyName })), text, 'text is a fixed point');
    // Blocks, both ways: the workspace compiles to the same rules, and decompiling those gives the same workspace
    const ws = B.decompile(back.maps, back.modes);
    const blocks = B.compile(ws, { modes: back.modes, engine: 7, flash: true, maxKeys: 99 });
    const fromBlocks = blocks.batch({ modes: back.modes });
    const maps = (fromBlocks.maps ?? fromBlocks).map((m) => ({ ...m, key: m.key ?? keyName(m.slot) }));
    const set = (ms) => byKey(TR.normal({ maps: ms })).map((m) => m.rules.map((r) => JSON.stringify(r)).sort());   // Blocks groups a key's rules by trigger
    assert.deepStrictEqual(set(maps), set(tab.maps), 'Blocks');
    assert.deepStrictEqual(noIds(B.decompile(maps, back.modes)), noIds(ws), 'the workspace is a fixed point');
  });
}

test('mode colours and layers come back from the program sections', () => {
  const tab = { modes: [{ id: 3, name: 'Nav', flash: { flash: '#00ff00', leaveFlash: false }, layer: { H: 'Left', L: 'Right' } }], maps: [] };
  const r = RT.encode(tab, { keySlot: slot });
  const back = TR.fromProgram(RT.assemble(r), TR.toTree(tab), { keyName });
  assert.deepStrictEqual(back.modes, [{ id: 3, name: 'Nav', flash: { flash: '#00ff00', leaveFlash: false }, layer: { H: 'Left', L: 'Right' } }]);
});
