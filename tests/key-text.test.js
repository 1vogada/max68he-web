// A rule that types a whole text (key action engine 7, output 12): do: { text: 'string' | slot }.
// The driver puts a string into a text key slot (the same text reused, else a free one from 63 down),
// writes it before the rules, refuses on older firmware before anything is sent; the Blocks page has a
// "type …" block for it. The firmware side is in x68max-firmware test_keyact / test_keyact_cmd (TEXT).
const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/protocol');
const KA = require('../src/features/key-actions/spec');
const M = require('../src/features/key-actions/modes');
const { fakeKeyboard } = require('./fixtures/ka-fake');
const { MAX68HE_KEYS } = require('./fixtures/max68he-keys');
const K = require('../web/key-blocks-core');
const B = require('../web/key-blocks-compile');

// a fake keyboard at this engine whose 64 text keys are `texts`; log: every text write and record SET, in order
function board(engine, texts = {}) {
  const f = fakeKeyboard({ engine, entries: 32, keys: MAX68HE_KEYS });
  const cur = Array.from({ length: 64 }, (_, i) => texts[i] ?? '');
  const log = [];
  f.kb.getTexts = async () => [...cur];
  f.kb.getText = async (i) => cur[i];
  f.kb.setText = async (i, s) => { log.push(`text ${i} = ${s}`); cur[i] = s; return s; };
  const query = f.kb.t.query.bind(f.kb.t);
  f.kb.t.query = async (p) => { if (p[0] === P.KA.OP && p[1] === P.KA.SET) log.push(`rules ${p[2]}`); return query(p); };
  return { ...f, cur, log };
}
const rule = (rec, i = 0) => rec.slice(8 + i * 8, 16 + i * 8);
const TYPE = (key, text, more = {}) => ({ key, rules: [{ when: 'press', do: { text }, ...more }] });

test('wire: output 12 with the slot in a, mode press or tap; strings, slots, limits', () => {
  assert.strictEqual(P.KA.TEXT, 12);
  const w = KA.parseSpec(TYPE('M', 'Hello!'), { ...M.LOOSE, textSlot: (s) => (s === 'Hello!' ? 40 : null) });
  assert.deepStrictEqual(w.rules[0], { trigger: 5, mode: 1, tval: 0, output: 12, a: 40, b: 0, c: 0 });
  const held = KA.parseSpec({ key: 'M', rules: [{ when: 'hold', ms: 1000, mode: 'tap', do: { text: 63 } }] });
  assert.deepStrictEqual(rule(KA.toRecord(held, 52)), [3, 3, 0xe8, 0x03, 12, 63, 0, 0], 'hold 1 s, tap, text key 63');
  for (const [d, re] of [[{ text: '' }, /the string to type/], [{ text: 64 }, /slot 0\.\.63/], [{ text: -1 }, /slot 0\.\.63/],
    [{ text: 'x'.repeat(120) }, /at most 119 bytes/], [{ text: 'é'.repeat(60) }, /this one has 120/], [{ text: 'a', times: 2 }, /unknown field "times"/]]) {
    assert.throws(() => KA.parseSpec({ key: 'M', rules: [{ when: 'press', do: d }] }), re, JSON.stringify(d));
  }
  for (const mode of ['while', 'toggle', 'release']) {
    assert.throws(() => KA.parseSpec(TYPE('M', 'a', { mode })), /text takes mode press, tap/, mode);
  }
  assert.deepStrictEqual(M.summary({ rules: [{ when: 'hold', ms: 1000, do: { text: 'Hi!' } }, { when: 'press', do: { text: 5 } }] }),
    ['Hold 1.00 s: type "Hi!"', 'Press: type text key 5']);
});

test('older firmware: refused before anything is sent (no text, no rule)', async () => {
  for (const engine of [5, 6]) {
    const b = board(engine);
    const before = b.sent.length;
    await assert.rejects(b.kb.setKeyActionsBatch({ maps: [TYPE('M', 'Hello!')] }), /needs a newer open firmware \(key action engine 7\)/);
    assert.deepStrictEqual(b.log, [], `engine ${engine}: nothing written`);
    assert.ok(b.sent.slice(before).every((p) => !(p[0] === P.KA.OP && p[1] === P.KA.SET)), 'no SET packet');
  }
});

test('engine 7: a text already in a slot is reused, a new one takes the highest free slot, texts go first', async () => {
  const b = board(7, { 10: 'Hello!', 63: 'mine' });
  await b.kb.setKeyActionsBatch({ maps: [TYPE('M', 'Hello!'), { key: 'J', rules: [{ when: 'hold', ms: 1000, do: { text: 'see you' } }] }, TYPE('K', 'see you')] });
  assert.deepStrictEqual(b.log, ['text 62 = see you', 'rules 52', 'rules 45', 'rules 51'], 'one write for the new text, before every rule; slot 63 left alone');
  assert.deepStrictEqual(rule(b.table.get(52)), [5, 1, 0, 0, 12, 10, 0, 0], 'M types text key 10 (reused)');
  assert.deepStrictEqual(rule(b.table.get(45)), [3, 1, 0xe8, 0x03, 12, 62, 0, 0], 'J held 1 s types text key 62');
  assert.strictEqual(b.table.get(51)[12], 12);
  assert.strictEqual(b.table.get(51)[13], 62, 'the same new string twice: one slot');
  const maps = await b.kb.getKeyActions();
  assert.deepStrictEqual(maps.find((m) => m.key === 'M').rules, [{ when: 'press', mode: 'press', do: { text: 10 } }]);
  // saving again with the same strings writes no text
  b.log.length = 0;
  await b.kb.setKeyActionsBatch({ maps: [TYPE('M', 'Hello!')] });
  assert.deepStrictEqual(b.log, ['rules 52']);
});

test('every text key in use: refused with nothing written', async () => {
  const full = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [i, `t${i}`]));
  const b = board(7, full);
  await assert.rejects(b.kb.setKeyActionsBatch({ maps: [TYPE('M', 'new one')] }), /all 64 text keys hold a text: clear one on the Text keys page/);
  assert.deepStrictEqual(b.log, []);
  await b.kb.setKeyActionsBatch({ maps: [TYPE('M', 't5')] });   // one that is already there still works
  assert.deepStrictEqual(b.log, ['rules 52']);
});

test('the fake refuses output 12 below engine 7 like the firmware (a raw slot gets past the driver check)', async () => {
  const b = board(7);
  const rec = KA.toRecord(KA.parseSpec({ key: 'M', rules: [{ when: 'press', mode: 'tap', do: { text: 3 } }] }), 52);
  assert.strictEqual((await b.kb.t.query(P.kaSetPacket(52, rec)))[2], 0, 'engine 7: taken');
  const old = board(6);
  assert.strictEqual((await old.kb.t.query(P.kaSetPacket(52, rec)))[2], 3, 'engine 6: bad rule');
});

test('REST: GET /api/key-actions sends the strings of the text keys that rules type', async () => {
  const { keyActionRoutes } = require('../src/features/key-actions/routes');
  const b = board(7, { 10: 'Hello!' });
  const R = keyActionRoutes({ keyboard: async () => b.kb, httpError: (s, m) => Object.assign(new Error(m), { status: s }) });
  await R['POST /api/key-actions/batch']({ maps: [TYPE('M', 'Hello!'), TYPE('K', 'Bye')] });
  const all = await R['GET /api/key-actions']({});
  assert.deepStrictEqual(all.texts, { 10: 'Hello!', 63: 'Bye' });
  assert.strictEqual(all.engine, 7);
});

// ---- the Blocks page: the "type …" block -------------------------------------------------------

let n = 0;
const blk = (type, fields = {}, more = {}) => ({ type, id: `t${++n}`, fields, ...more });
const ws = (...tops) => ({ blocks: { languageVersion: 0, blocks: tops } });

test('Blocks: "type …" under a hat becomes one press rule with the string; empty text and old firmware warn', () => {
  const typeBlk = blk('kb_type_text', { TEXT: 'Hello, world!' });
  const hat = blk('kb_when_held', { KEY: 'M', SECS: 1 }, { next: { block: typeBlk } });
  const r = B.compile(ws(hat), { modes: [], engine: 7 });
  assert.ok(r.ok, JSON.stringify(r.warnings));
  assert.deepStrictEqual(r.batch().maps, [{ key: 'M', rules: [{ when: 'hold', ms: 1000, do: { text: 'Hello, world!' } }] }], 'press is the default: left out');
  assert.deepStrictEqual(K.kindOf({ text: 'x' }), 'text');
  assert.deepStrictEqual(K.allowedModes('press', { text: 'x' }), ['press', 'tap']);

  const empty = blk('kb_type_text', { TEXT: '' });
  assert.match(B.compile(ws(blk('kb_when_pressed', { KEY: 'M' }, { next: { block: empty } })), { engine: 7 }).warnings[empty.id].join(), /Write the text to type/);
  const old = blk('kb_type_text', { TEXT: 'Hi' });
  assert.match(B.compile(ws(blk('kb_when_pressed', { KEY: 'M' }, { next: { block: old } })), { engine: 6 }).warnings[old.id].join(), /key action engine 7/);
  const long = blk('kb_type_text', { TEXT: 'y'.repeat(120) });
  assert.match(B.compile(ws(blk('kb_when_pressed', { KEY: 'M' }, { next: { block: long } })), { engine: 7 }).warnings[long.id].join(), /at most 119 bytes/);
});

test('Blocks: rules from the keyboard (with their strings) rebuild as "type …" blocks and compile back the same', () => {
  const maps = [{ key: 'M', rules: [{ when: 'press', mode: 'press', do: { text: 'Hello!' } }] },
    { key: 'J', rules: [{ when: 'tap', ms: 200, mode: 'tap', do: { text: 'tapped' } }] }];
  const json = B.decompile(maps, []);
  const tops = json.blocks.blocks;
  assert.strictEqual(tops[0].next.block.type, 'kb_type_text');
  assert.strictEqual(tops[0].next.block.fields.TEXT, 'Hello!');
  assert.strictEqual(tops[1].next.block.type, 'kb_raw', 'a tap-mode text rule is kept as it is');
  assert.deepStrictEqual(B.compile(json, { engine: 7 }).batch().maps, [{ key: 'M', rules: [{ when: 'press', do: { text: 'Hello!' } }] }, maps[1]]);
});
