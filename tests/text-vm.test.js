// Text keys and macros as programs (script VM 5): the standard library's text / macro libraries (src/vm/stdlib) on the reference VM, checked
// against the old firmware tests test_text.c and test_macro.c (the answer key; their native code is gone).
// The same scenarios are the firmware fixture (scripts/text-fixture.js -> tests/fixtures/text_vm.h).
const test = require('node:test');
const assert = require('node:assert');
const V = require('../src/kbscript-vm');
const { compileScript } = require('../src/kbscript');
const SL = require('../src/vm/stdlib');
const { forKeyboard } = require('../src/vm/squeeze');
const PP = require('../src/vm/program-parts');
const { usKey } = require('../src/vm/stdlib/text');
const { Sim, compileLib, key, text, macro } = require('../src/vm/stdlib/text-sim');
const S = require('../scripts/text-fixture');

const bytes = (...b) => b;
const LENNY = bytes(0x28, 0x20, 0xcd, 0xa1, 0xc2, 0xb0, 0x20, 0xcd, 0x9c, 0xca, 0x96, 0x20, 0xcd, 0xa1, 0xc2, 0xb0, 0x29);

test('library: in the standard library, VM 5, added to any program and taken off again', () => {
  assert.deepStrictEqual(SL.libsFor(['textProgram', 'macroProgram']).map((l) => l.id), ['text', 'macros']);
  assert.deepStrictEqual(SL.libsFor(['textKeys', 'macros']), [], 'older firmware (native players): none');
  const caps = ['textProgram', 'textTyping', 'macroProgram'];
  const user = forKeyboard(compileScript("() => { let n = 0; on('press', 'any', () => { n++; }); every(50, () => { led(1, n); }); }").bytes, 5);
  const linked = SL.withLibs(user, { features: caps, vm: 5 });
  assert.strictEqual(V.verify(linked).code, V.VERIFY.OK);
  assert.strictEqual(V.vmNeeds(linked), 5);
  assert.deepStrictEqual(SL.stripLibs(linked).libs, ['text', 'macros']);
  assert.deepStrictEqual(SL.withLibs(linked, { features: caps, vm: 5 }), linked, 'adding twice = once');
  assert.deepStrictEqual(SL.withLibs(linked, { features: [], vm: 5 }).slice(4), V.withAbi(user, 5).slice(4), 'no caps: taken off');
  assert.deepStrictEqual(SL.withLibs(linked, { features: caps, vm: 4 }).slice(4), V.withAbi(user, 5).slice(4), 'VM 4: never');
  for (const f of [caps, [...caps, 'kaProgram']]) {
    const alone = SL.withLibs([], { features: f, vm: 5 });
    assert.ok(alone.length > 0 && V.verify(alone).code === V.VERIFY.OK, 'an empty program gets the text / macro libraries alone (also next to maps)');
  }
  const withMaps = PP.withSections(linked, { rules: [0] });
  assert.deepStrictEqual(SL.stripLibs(withMaps).libs, ['text', 'macros'], 'the writer of the maps keeps them');
  const sz = SL.withLibs([], { features: caps, vm: 5 }).length;
  assert.ok(sz < 5000, `text + macros: ${sz} bytes`);
});

test('text: US layout', () => {
  assert.strictEqual(usKey(97), 0x04);
  assert.strictEqual(usKey(90), 0x1d | 256);
  assert.strictEqual(usKey(33), 0x1e | 256);
  assert.strictEqual(usKey(10), 0x28);
  assert.strictEqual(usKey(126), 0x35 | 256);
  assert.strictEqual(usKey(127), 0);
});

// every answer-key test runs on both forms of the library: the whole programs (firmware without builtins
// 42..43) and the native ones (CAPS textStep / macroStep)
for (const native of [false, true]) {
  // type text 0 by pressing the text key (slot 0): every key press with its modifiers, the modifiers at the end
  function type(str, uni, numlock) {
    const s = new Sim({ lib: S.lib(native), values: { 0: text(0) }, texts: [str] });
    s.opts[9] = uni; s.hostLeds = numlock ? 1 : 0;
    const out = [];
    let prev = 0;
    s.phys.add(0); s.pass(); s.phys.delete(0);
    const rec = () => { const k = s.out.usages[0] ?? 0; if (k && k !== prev) out.push({ mods: s.out.mods, key: k }); prev = k; };
    rec();
    for (let f = 0; f < 20000 && s.typing; f++) { s.pass(); rec(); }
    return { k: out, lm: s.out.mods, s };
  }

  test(`text: ASCII, Windows / Linux / macOS Unicode input, UTF-8 (test_text.c) (${native ? 'native' : 'whole program'})`, () => {
    let { k } = type('Hi!', 0, 1);
    assert.deepStrictEqual(k, [{ mods: 2, key: 0x0b }, { mods: 0, key: 0x0c }, { mods: 2, key: 0x1e }], 'Hi! = H (shift), i, ! (shift)');
    let r = type(bytes(0xc2, 0xb0), 0, 1);
    assert.deepStrictEqual(r.k.map((x) => x.key), [0x57, 0x05, 0x62], 'Windows: numpad +, b, numpad 0');
    assert.ok(r.k.every((x) => x.mods === 4) && r.lm === 0, 'Windows: Alt held for the code, let go at the end');
    r = type(bytes(0xc2, 0xb0), 0, 0);
    assert.ok(r.k.length === 5 && r.k[0].key === 0x53 && r.k[0].mods === 0 && r.k[4].key === 0x53, 'Windows: Num Lock on before, off after');
    r = type(bytes(0xca, 0x96), 1, 1);
    assert.deepStrictEqual(r.k.map((x) => x.key), [0x18, 0x27, 0x1f, 0x26, 0x23, 0x2c], 'Linux: Ctrl+Shift+U 0296 Space');
    assert.strictEqual(r.k[0].mods, 3);
    r = type(bytes(0xf0, 0x9f, 0x98, 0x80), 2, 1);
    assert.ok(r.k.length === 8 && r.k[0].mods === 4 && r.k[0].key === 0x07 && r.k[4].key === 0x07 && r.lm === 0, 'macOS: D83D DE00 with Option');
    r = type(LENNY, 0, 1);
    assert.ok(r.k.filter((x) => x.key === 0x57).length === 6 && r.lm === 0, 'Lenny face: 6 Unicode characters, Alt let go');
    ({ k } = type('ll', 0, 1));
    assert.strictEqual(k.length, 2, 'll = two separate presses');
    r = type(bytes(0xe2, 0x82), 1, 1);   // a cut-off character: U+FFFD, then the lone byte too
    assert.deepStrictEqual(r.k.map((x) => x.key), [0x18, 9, 9, 9, 7, 0x2c, 0x18, 9, 9, 9, 7, 0x2c], 'a cut-off character = U+FFFD, then the lone byte too');
    assert.ok(!r.s.typing && r.lm === 0);
    r = type('', 0, 1);
    assert.strictEqual(r.k.length, 0, 'an empty text types nothing');
  });

  test(`text: timing as the native player, 8 ms down / 8 ms up (${native ? 'native' : 'whole program'})`, () => {
    const s = new Sim({ lib: S.lib(native), values: { 0: text(0) }, texts: ['ab'] });
    s.phys.add(0); s.pass();
    assert.deepStrictEqual(s.out.usages, [0x04], 'the first key goes down in the pass of the press');
    s.run(7); assert.ok(s.has(0x04));
    s.pass(); assert.ok(!s.has(0x04), 'up after 8 ms');
    s.run(7); assert.ok(!s.has(0x05));
    s.pass(); assert.ok(s.has(0x05), 'next key 8 ms later');
  });

  // the gate scenarios of test_text.c (keys: 0 text, 1 A, 2 Shift, 3 Esc, 4 B)
  for (const sc of S.TEXT_SCENARIOS) {
    test(`text gate: ${sc.name} (${native ? 'native' : 'whole program'})`, () => { sc.run(S.textSim(sc, native), assert); });
  }

  test(`text: typeText() in a program and the key's map on any layer use the library (${native ? 'native' : 'whole program'})`, () => {
    const lib = compileLib(['textProgram', 'textTyping', ...(native ? ['textStep'] : [])], "() => { on('press', 'any', (k) => { if (k == 5) typeText(2); }); }");
    const s = new Sim({ lib, values: { 5: key(0x10) }, texts: ['x', 'y'] });
    s.phys.add(5); s.pass();
    assert.deepStrictEqual(s.out.usages, [0x1c], 'typeText(2) types text 2 (1-based) at once');
    assert.ok(s.typing);
  });

  for (const sc of S.MACRO_SCENARIOS) {
    test(`macro: ${sc.name} (${native ? 'native' : 'whole program'})`, () => { sc.run(S.macroSim(sc, native), assert); });
  }
}

test('fixture: tests/fixtures/text_vm.h is current', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const want = S.header();
  const have = fs.readFileSync(path.join(__dirname, 'fixtures', 'text_vm.h'), 'utf8');
  assert.ok(have === want, 'run node scripts/text-fixture.js and copy the header to the firmware');
});
