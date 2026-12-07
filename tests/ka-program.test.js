// Key action maps that live in the program (CAPS word 4 'kaProgram', firmware KEYACT=0 + script VM 4):
// every key action write compiles into the program's rule table and keeps the script's handlers, every
// read decodes the program; the JSON is the engine's (features/key-actions/program.js, vm/program-parts.js).
const test = require('node:test');
const assert = require('node:assert');
const V = require('../src/kbscript-vm');
const PP = require('../src/vm/program-parts');
const KM = require('../src/features/key-actions/backup');
const { Keyboard } = require('../src/keyboard');
const { keyTable } = require('../src/kbcode-core');
const { compileScript } = require('../src/kbscript');
const { fakeKeyboard } = require('./fixtures/ka-fake');

const T = keyTable('max68he');
const KEYS = T.keys.map((k) => ({ slot: k.slot, name: k.name }));
const USER = require('./fixtures/ka-user-maps.json');
const DEPTH = 'kb.onKeyboard(({ every, depth, led, ledOff, hsv }) => {\n  every(30, () => {\n    for (let k = 0; k < 90; k++) {\n      const d = depth(k);\n'
  + '      if (d > 10) led(k, hsv(240 - d * 240 / 350, 255, 255));\n      else ledOff(k);\n    }\n  });\n});\n';
const depthProgram = () => {
  const src = DEPTH.slice(DEPTH.indexOf('({'), DEPTH.lastIndexOf(')'));
  const r = compileScript(src, { keySlot: (n) => T.byName.get(String(n).toLowerCase())?.slot });
  assert.ok(r.ok, JSON.stringify(r.errors));
  return r.bytes;
};

const { fakeProgramKeyboard } = require('./fixtures/ka-program-fake');

// the user's 11 maps on an engine 7 keyboard (the native engine's JSON)
async function engineMaps() {
  const e = fakeKeyboard({ engine: 7, entries: 40, keys: KEYS, caps3: 0x8200 });
  await e.kb.setKeyActionsBatch({ maps: USER.maps, modes: USER.modes.map(({ id, name }) => ({ id, name })) });
  return { e, maps: await e.kb.getKeyActions(), table: await KM.readTable(e.kb) };
}
const strip = (maps) => maps.map(({ summary, ...m }) => m);

test('program parts: maps swap in and out, the script code stays byte for byte (jumps moved)', () => {
  const code = depthProgram();
  assert.ok(!PP.hasKeyActions(code));
  const rules = require('../src/vm/ka-to-vm').rulesToProgram(USER, { keySlot: (n) => T.byName.get(String(n).toLowerCase())?.slot });
  const ks = PP.keySections(rules.bytes);
  const both = PP.withSections(code, ks);
  assert.strictEqual(V.verify(both).code, V.VERIFY.OK);
  assert.ok(PP.hasKeyActions(both));
  assert.deepStrictEqual(PP.keySections(both), ks);
  assert.deepStrictEqual(PP.codeOnly(both), code, 'the script comes back exactly');
  assert.deepStrictEqual(PP.codeOnly(PP.withSections(both, {})), code);
  // and it runs the same: the depth colours over the maps
  const a = new V.Machine(code), b = new V.Machine(both);
  assert.ok(a.start(0) && b.start(0));
  const io = { travel: new Array(120).fill(0), down: new Set() };
  io.travel[a.siteOf(20)] = 200;
  for (let ms = 1; ms <= 70; ms++) { a.process(io, ms); b.process(io, ms); }
  assert.ok(a.ov.size > 0); assert.deepStrictEqual([...b.ov.entries()], [...a.ov.entries()]);
  assert.deepStrictEqual(PP.codeOnly(PP.withSections([], ks)), []);
});

test('KEYACT=0 keyboard: the user\'s maps go into the program, read back as the engine\'s JSON, the script keeps running', async () => {
  const { maps: want } = await engineMaps();
  const { kb, fw, program } = fakeProgramKeyboard();
  await kb.uploadScript(depthProgram(), { source: { text: DEPTH, kind: 'kbcode' } });
  const script = program();
  const r = await kb.setKeyActionsBatch({ maps: USER.maps, modes: USER.modes.map(({ id, name }) => ({ id, name })) });
  assert.strictEqual(fw.state, 2, 'running (verified by the store)');
  assert.ok(!fw.sent.some((p) => p[0] === 0xee && p[1] !== 0), 'no engine write: 0xEE INFO only');
  assert.deepStrictEqual(strip(await kb.getKeyActions()), strip(want), 'GET /api/key-actions maps = the engine\'s');
  assert.deepStrictEqual(r.maps.map((m) => m.slot), want.map((m) => m.slot).sort((a, b) => a - b).filter((s) => r.maps.some((m) => m.slot === s)));
  assert.deepStrictEqual((await kb.getModes()).slice(0, 3).map(({ id, name, active }) => ({ id, name, active })),
    [{ id: 1, name: 'Mouse', active: false }, { id: 2, name: 'Tilde', active: false }, { id: 3, name: '', active: false }]);
  assert.strictEqual((await kb.getModes()).length, 32);
  assert.deepStrictEqual(PP.codeOnly(program()), PP.codeOnly(V.withAbi(script, 4)), 'the depth-colour script is in it unchanged');
  assert.deepStrictEqual(await kb.readScriptSource(), { kind: 'kbcode', text: DEPTH }, 'GET /api/script/source unchanged');
  assert.strictEqual((await kb.getKeyActions('Esc')).rules.length, 4);
  const info = await kb.keyActionsInfo();
  assert.ok(info.inProgram && info.engine === 7 && info.used === want.length && info.modes === 32);
  // and a size: the 11 maps are a small program next to the script
  assert.ok(program().length < script.length + 200, `${program().length} B`);
});

test('KEYACT=0: one map, a removal, a mode name and flash change only that; a new kbcode script keeps the maps', async () => {
  const { kb, fw, program } = fakeProgramKeyboard({ active: 1 });
  await kb.uploadScript(depthProgram(), { source: { text: DEPTH, kind: 'kbcode' } });
  await kb.setKeyActionsBatch({ maps: USER.maps, modes: USER.modes.map(({ id, name }) => ({ id, name })) });
  const before = strip(await kb.getKeyActions());
  const q = await kb.setKeyActions({ key: 'Q', rules: [{ when: 'press', mode: 'tap', if: { held: ['Fn'] }, do: { key: 'Tab' } }] });
  assert.deepStrictEqual(q.rules[0].do, { key: 'Tab' });
  await kb.removeKeyActions('PgUp');
  const after = strip(await kb.getKeyActions());
  assert.deepStrictEqual(after.filter((m) => !['Q', 'PgUp'].includes(m.key)), before.filter((m) => !['Q', 'PgUp'].includes(m.key)));
  assert.ok(!after.some((m) => m.key === 'PgUp'));
  const modes = await kb.setModeName(3, 'Game');
  assert.deepStrictEqual(modes.slice(0, 3).map((m) => m.name), ['Mouse', 'Tilde', 'Game']);
  assert.ok(modes[0].active, 'active modes from 0xEE INFO');
  await assert.rejects(kb.setModeName(3, 'mouse'), /already called "mouse"/i);
  const f = await kb.setModeFlash(1, { enterColor: [255, 0, 0], leave: false });
  assert.deepStrictEqual(f[0].flash, { enter: true, enterColor: [255, 0, 0], leave: false, leaveColor: [0, 0, 0] });
  assert.deepStrictEqual((await kb.getModes())[0].flash, f[0].flash);
  // a script upload (kbcode apply) keeps every map and the names
  await kb.uploadScript(depthProgram(), { source: { text: `${DEPTH}// v2\n`, kind: 'kbcode' } });
  assert.strictEqual(fw.state, 2);
  assert.deepStrictEqual(strip(await kb.getKeyActions()), after.map((m) => (m.key === 'Q' ? strip([q])[0] : m)));
  assert.deepStrictEqual((await kb.getModes()).slice(0, 3).map((m) => m.name), ['Mouse', 'Tilde', 'Game']);
  assert.strictEqual((await kb.readScriptSource()).text, `${DEPTH}// v2\n`);
  // clearing the script leaves the maps
  await kb.clearScript();
  assert.strictEqual(fw.state, 2);
  assert.ok(PP.codeOnly(program()).length === 0 && PP.hasKeyActions(program()));
  assert.strictEqual((await kb.getKeyActions()).length, after.length);
});

test('KEYACT=0: glide and axis-from-depth are refused with the reason, nothing written; text rules use a text key', async () => {
  const { kb, fw } = fakeProgramKeyboard();
  const writes = () => fw.sent.filter((p) => p[0] === 0xed && p[1] === 3).length;
  const n = writes();
  await assert.rejects(kb.setKeyActions({ key: 'W', rules: [{ when: 'press', do: { glide: [0, -100], ms: 300 } }] }),
    (e) => e.status === 400 && /glide/.test(e.message) && /program/.test(e.message));
  await assert.rejects(kb.setKeyActions({ key: 'W', rules: [{ when: 'press', mode: 'while', do: { axis: 'LX+', from: 0.2, to: 3 } }] }),
    (e) => e.status === 400 && /axis from depth|glide/.test(e.message));
  assert.strictEqual(writes(), n);
  const m = await kb.setKeyActions({ key: 'W', rules: [{ when: 'press', mode: 'tap', do: { text: 'hello' } }] });
  assert.strictEqual(fw.texts[63], 'hello');
  assert.deepStrictEqual(m.rules[0].do, { text: 63 });
});

test('the flasher\'s migration: engine records -> the program (with the script), and back to an engine keyboard', async () => {
  const { maps: want, table } = await engineMaps();
  assert.ok(table.maps.length && table.conditions, 'a records backup');
  const { kb } = fakeProgramKeyboard();
  await kb.uploadScript(depthProgram(), { source: { text: DEPTH, kind: 'kbcode' } });
  const r = await KM.restoreMaps(kb, table);
  assert.deepStrictEqual(r.problems, []);
  assert.strictEqual(r.restored, want.length);
  assert.deepStrictEqual(strip(await kb.getKeyActions()), strip(want));
  assert.deepStrictEqual(await kb.readScriptSource(), { kind: 'kbcode', text: DEPTH });
  // the backup of a KEYACT=0 keyboard is the program's table; it goes back into an engine keyboard
  const kept = await KM.readTable(kb);
  assert.ok(kept.program && kept.program.maps.length === want.length && kept.modeNames[0] === 'Mouse');
  const back = fakeKeyboard({ engine: 7, entries: 40, keys: KEYS, caps3: 0x8200 });
  const r2 = await KM.restoreMaps(back.kb, kept);
  assert.deepStrictEqual(r2.problems, []);
  assert.deepStrictEqual(strip(await back.kb.getKeyActions()), strip(want));
  assert.deepStrictEqual((await back.kb.getModes()).slice(0, 2).map((m) => m.name), ['Mouse', 'Tilde']);
});

test('the script restore after a rollback: a program with maps goes back as the script alone', async () => {
  const { keepScript, restoreScript } = require('../src/flash-script');
  const os = require('os'), path = require('path'), fs = require('fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaprog-'));
  const { kb } = fakeProgramKeyboard();
  await kb.uploadScript(depthProgram(), { source: { text: DEPTH, kind: 'kbcode' } });
  await kb.setKeyActionsBatch({ maps: USER.maps, modes: USER.modes.map(({ id, name }) => ({ id, name })) });
  const kept = await keepScript(kb, { backupDir: dir, say: () => {} });
  assert.ok(PP.hasKeyActions(kept.bytes) && kept.source.tree.length);
  // an engine firmware (no kaProgram) whose store still holds the VM 4 program
  const old = fakeProgramKeyboard({ vm: 4 });
  old.kb._kaProg = async () => false;
  await old.kb.uploadScript(kept.bytes, { source: null });
  const out = await restoreScript(async () => old.kb, kept, { say: () => {}, tries: 1, waitMs: 0 });
  assert.ok(out.restored && !out.error, JSON.stringify(out));
  assert.deepStrictEqual(PP.codeOnly(old.program()), PP.codeOnly(V.withAbi(require('../src/vm/squeeze').forKeyboard(depthProgram(), 4), 4)));
  assert.ok(!PP.hasKeyActions(old.program()));
  assert.deepStrictEqual(await old.kb.readScriptSource(), { kind: 'kbcode', text: DEPTH });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('kbcode check on a KEYACT=0 keyboard: the same script next to the maps is no change (the CRC covers the maps)', async () => {
  const K = require('../src/kbcode');
  const { kb } = fakeProgramKeyboard();
  kb.getProfile = async () => 0;
  await kb.uploadScript(depthProgram(), { source: { text: DEPTH, kind: 'kbcode' } });
  await kb.setKeyActionsBatch({ maps: USER.maps, modes: USER.modes.map(({ id, name }) => ({ id, name })) });
  const r = await K.check(DEPTH, { keyboard: kb });
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.strictEqual(r.changes, 0, JSON.stringify(r.summary));
  assert.ok(r.compared && r.summary.some((l) => /already matches/.test(l)));
  // a changed script is still a change, and says it replaces the keyboard's
  const v2 = DEPTH.replace('every(30', 'every(40');
  const r2 = await K.check(v2, { keyboard: kb });
  assert.ok(r2.summary.some((l) => /On-keyboard script: .*replaces the keyboard's/.test(l)), JSON.stringify(r2.summary));
  // after an apply of v2 its check is clean again, and the maps are still there
  await K.apply(kb, v2);
  assert.strictEqual((await K.check(v2, { keyboard: kb })).changes, 0);
  assert.strictEqual((await kb.getKeyActions()).length, USER.maps.length);
});

test('kbcode check on a KEYACT=0 keyboard: rules with conditions are not limited by a condition table (there is none)', async () => {
  const K = require('../src/kbcode');
  const { kb } = fakeProgramKeyboard();
  kb.getProfile = async () => 0;
  const src = `const t = kb.mode('Tilde');
kb.key('B').when('press').if({ held: ['Fn', 'LCtrl'] }).do(t.toggle());
kb.key('Esc').when('press').if({ mode: t, notHeld: 'Fn' }).mode('tap').do(kb.send('\`'));
kb.key('Esc').when('press').if({ mode: t, held: 'Fn' }).mode('press').do(kb.send('Esc'));
`;
  const r = await K.check(src, { keyboard: kb });
  assert.ok(r.ok, JSON.stringify(r.errors));
});

test('kbcode check on a KEYACT=0 keyboard: a script still in its VM 3 form (uploaded before VM 4, maps moved in next to it) is no change', async () => {
  const K = require('../src/kbcode');
  const { kb, program } = fakeProgramKeyboard();
  kb.getProfile = async () => 0;
  await kb.setKeyActionsBatch({ maps: USER.maps, modes: USER.modes.map(({ id, name }) => ({ id, name })) });
  const tree = (await kb.readScriptSetup()).bytes;
  // as the flasher's migration left it on the keyboard: the old script's code unsqueezed, the maps' sections
  await kb.uploadScript(PP.withSections(V.withAbi(depthProgram(), 3), PP.keySections(program())), { source: { text: DEPTH, kind: 'kbcode', tree }, keepKeyActions: false });
  assert.deepStrictEqual(PP.codeOnly(program()), PP.codeOnly(V.withAbi(depthProgram(), 3)), 'the VM 3 form is what the keyboard holds');
  const r = await K.check(DEPTH, { keyboard: kb });
  assert.strictEqual(r.changes, 0, JSON.stringify(r.summary));
});

// The web flasher (until 2026-12-07) passed the program's bare maps to restoreKeyMaps without the table: on a
// KEYACT=0 keyboard that failed before writing (the "Restore key maps" step showed a fail; the program kept the
// maps by itself). With the table, as the desktop flasher does, and from a backup file, the restore works.
test('flash restore on a KEYACT=0 keyboard: the kept table brings the rules back whole; a backup file restores them', async () => {
  const os = require('os'), path = require('path'), fs = require('fs');
  const { keepKeyMaps, restoreKeyMaps } = require('../src/flash-keymaps');
  const { tableFromBackup } = require('../web-build/web-flash');
  const { kb } = fakeProgramKeyboard();
  await kb.setKeyActionsBatch({ maps: USER.maps, modes: USER.modes.map(({ id, name }) => ({ id, name })) });
  const want = strip(await kb.getKeyActions());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-web-'));
  const open = async () => kb;
  kb.close = () => {};
  const kept = await keepKeyMaps(open, { backupDir: dir, say: () => {} });
  assert.ok(kept.table.program && kept.maps.length === want.length);
  // the old web call (bare maps): fails before writing, the maps stay as they were
  const old = { ...kept.keyMaps };
  await restoreKeyMaps(open, kept.maps, old, { say: () => {} });
  assert.match(old.error, /restoring failed/);
  assert.deepStrictEqual(strip(await kb.getKeyActions()), want, 'nothing written');
  // the fixed call: the table
  const km = { ...kept.keyMaps };
  await restoreKeyMaps(open, kept.maps, km, { say: () => {}, table: kept.table });
  assert.strictEqual(km.error, null);
  assert.deepStrictEqual(strip(await kb.getKeyActions()), want);
  assert.deepStrictEqual((await kb.getModes()).slice(0, 2).map((m) => m.name), ['Mouse', 'Tilde']);
  // clear them, then restore from the backup file as the Update page's "Restore key maps" does
  await kb.setKeyActionsBatch({ maps: [], remove: [1] });   // Esc's rules gone
  assert.strictEqual((await kb.getKeyActions()).length, want.length - 1);
  const t = tableFromBackup(JSON.parse(fs.readFileSync(kept.file, 'utf8')));
  const km2 = { kept: t.maps.length, restored: 0, file: kept.file, error: null };
  await restoreKeyMaps(open, t.maps, km2, { say: () => {}, table: t.table });
  assert.strictEqual(km2.error, null);
  assert.deepStrictEqual(strip(await kb.getKeyActions()), want);
  assert.throws(() => tableFromBackup({ format: 'other' }), /not a key map backup/);
});
