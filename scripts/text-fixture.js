#!/usr/bin/env node
// The text / macro library's scenarios (the old firmware tests test_text.c and test_macro.c, ported to
// the program) and the firmware fixture made from them: every pass of every scenario on the reference VM
// (inputs, the program's key outputs and muted keys) -> tests/fixtures/text_vm.h, which the firmware's
// test_textvm.c replays on the real VM (script.c). `node scripts/text-fixture.js` writes it; copy it to
// x68max-firmware/firmware/common/test/fixtures/. tests/text-vm.test.js runs the same scenarios.
'use strict';
const { SUB, Sim, compileLib, key, text, macro } = require('../src/vm/stdlib/text-sim');

const K_TEXT = 0, K_A = 1, K_SHIFT = 2, K_ESC = 3, K_B = 4;
const GATE_VALUES = { [K_TEXT]: text(0), [K_A]: key(0x04), [K_SHIFT]: key(0xe1), [K_ESC]: key(0x29), [K_B]: key(0x05) };
const KEEP = 0, BLOCK = 1, STOP = 2;
const b = (...x) => x;

// the library as firmware with the native builtins gets it (CAPS textStep / macroStep: text-native.js,
// macros-native.js; the fixture), or the whole programs (text.js, macros.js) for firmware without them
const CAPS = ['textProgram', 'textTyping', 'macroProgram'], NATIVE = ['textStep', 'macroStep'];
const LIB = {};
let native = true;
const useNative = (on) => { native = Boolean(on); };
const lib = (n = native) => (LIB[n] ??= compileLib(n ? [...CAPS, ...NATIVE] : CAPS));

// a Sim that also lists the text's key presses (the program's non-modifier output going down)
class TextSim extends Sim {
  pass() {
    this.typed ??= []; this.prevKey ??= 0;
    const o = super.pass();
    const k = o.usages.find((u) => u !== 0x04 || !this.replaying) ?? 0;
    if (k && k !== this.prevKey) this.typed.push({ mods: o.mods, key: k });
    this.prevKey = k;
    return o;
  }
  untilIdle() { for (let f = 0; this.typing && f < 1000; f++) this.pass(); }
  // the text key's press pass (sim_frame(start) in test_text.c), then let go
  start(uni = 0, numlock = 1, release = true) {
    this.opts[9] = uni; this.hostLeds = numlock ? 1 : 0;
    this.phys.add(K_TEXT); this.pass();
    if (release) this.phys.delete(K_TEXT);
    this.hostLeds = 1;
  }
}

const TEXT_SCENARIOS = [
  { name: 'keep: other keys mix in', str: 'abcdef', gate: KEEP, run(s, a) {
    s.start(); s.run(10); s.phys.add(K_A); s.pass();
    a.ok(s.sent(K_A) && s.typing, 'keep: a key pressed while typing is sent, the text goes on');
    s.phys.delete(K_A); s.untilIdle();
    a.strictEqual(s.typed.length, 6, 'keep: the whole text is typed');
  } },
  { name: 'block: keys held back until let go', str: 'abcdef', gate: BLOCK, run(s, a) {
    s.phys.add(K_SHIFT); s.start(0, 1, false);
    a.ok(!s.sent(K_SHIFT) && !s.sent(K_TEXT) && s.typed[0].key === 0x04 && s.typed[0].mods === 0, 'block: Shift held at the start doesn\'t reach the first character');
    s.phys.delete(K_TEXT);
    s.run(10); s.phys.add(K_A); s.pass();
    a.ok(!s.sent(K_A) && s.typing, 'block: a key pressed while typing is held back');
    s.untilIdle();
    a.ok(s.typed.length === 6 && s.typed[5].key === 0x09, 'block: the whole text is typed');
    s.run(20);
    a.ok(!s.sent(K_A) && !s.sent(K_SHIFT), 'block: keys still held at the end stay off');
    s.phys.delete(K_A); s.pass(); s.phys.add(K_A); s.pass();
    a.ok(s.sent(K_A) && !s.sent(K_SHIFT), 'block: let go and pressed again: sent');
    s.phys.delete(K_SHIFT); s.pass(); s.phys.add(K_SHIFT); s.pass();
    a.ok(s.sent(K_SHIFT), 'block: Shift works again after a release');
  } },
  { name: 'block: Esc stops at once and is swallowed', str: 'abcdefgh', gate: BLOCK, run(s, a) {
    s.start(); s.run(33);
    s.phys.add(K_ESC); s.pass();
    a.ok(!s.typing && s.out.usages.length === 0 && s.out.mods === 0 && !s.sent(K_ESC), 'block: Esc stops at once, nothing held, Esc not sent');
    const typed = s.typed.length;
    s.run(50);
    a.ok(s.typed.length === typed && typed === 3 && !s.sent(K_ESC), 'block: no more text after Esc, Esc still swallowed');
    s.phys.add(K_A); s.pass();
    a.ok(s.sent(K_A), 'block: other keys work again after Esc');
    s.phys.delete(K_ESC); s.pass(); s.phys.add(K_ESC); s.pass();
    a.ok(s.sent(K_ESC), 'block: a later Esc press is an Esc again');
  } },
  { name: 'block: Esc mid Windows code finishes the character', str: b(0xc2, 0xb0, 0x78, 0x79, 0x7a), gate: BLOCK, run(s, a) {
    s.start(0, 0); s.run(20);
    a.ok(s.typing && s.out.mods === 4, 'Windows code under way, Alt held');
    s.phys.add(K_ESC); s.pass();
    a.ok(s.typing && !s.sent(K_ESC), 'block: Esc mid code: the character is finished first');
    s.untilIdle();
    a.ok(s.typed.length === 5 && s.typed[4].key === 0x53 && s.out.mods === 0 && s.out.usages.length === 0, 'block: the code completes, Num Lock back off, x y z not typed');
    s.run(5);
    a.ok(!s.sent(K_ESC), 'block: Esc swallowed');
  } },
  { name: 'stop: a press stops the text and is sent', str: 'abcdefgh', gate: STOP, run(s, a) {
    s.start(0, 1, false); s.run(20);
    a.ok(s.typing, 'stop: the text key held doesn\'t stop its own text');
    s.phys.delete(K_TEXT); s.run(4);
    s.phys.add(K_SHIFT); s.pass();
    a.ok(!s.typing && s.out.usages.length === 0 && s.out.mods === 0 && s.sent(K_SHIFT), 'stop: Shift stops the text and is sent');
    const typed = s.typed.length; s.run(50);
    a.ok(s.typed.length === typed && typed === 2, 'stop: no more text');
    s.phys.add(K_A); s.pass();
    a.ok(s.sent(K_A) && s.sent(K_SHIFT), 'stop: keys work as usual afterwards');
  } },
  { name: 'stop: Linux entry finished with Space, the key waits', str: b(0xca, 0x96, 0x7a, 0x7a), gate: STOP, run(s, a) {
    s.start(1, 1); s.run(20);
    s.phys.add(K_B); s.pass();
    a.ok(s.typing && !s.sent(K_B), 'stop: mid sequence the key is held back');
    s.untilIdle();
    a.ok(s.typed.length === 6 && s.typed[5].key === 0x2c, 'stop: Linux sequence finished with Space, zz not typed');
    s.pass();
    a.ok(s.sent(K_B), 'stop: the key, still held, is sent once the character is done');
  } },
  { name: 'stop: a tap that ended meanwhile is replayed once', str: b(0xc2, 0xb0, 0xc2, 0xb0), gate: STOP, run(s, a) {
    s.start(); s.run(12);
    s.phys.add(K_A); s.run(3); s.phys.delete(K_A);
    s.replaying = true;
    let seen = 0, on = 0;
    for (let f = 0; s.typing && f < 500; f++) { s.pass(); seen |= s.sent(K_A) || s.has(0x04); }
    a.ok(!seen && s.typed.length === 3 && s.out.mods === 0, 'stop: tap held back while the first degree sign finishes, the second isn\'t typed');
    for (let f = 0; f < 30; f++) { s.pass(); on += s.has(0x04) ? 1 : 0; }
    a.strictEqual(on, 8, 'stop: the tap is replayed once, TEXT_PRESS_MS long');
  } },
  { name: 'a text key on the Fn layer / typeText while typing restarts', str: 'abc', gate: KEEP, run(s, a) {
    s.values[6] = text(1); s.setText(1, 'xy');
    s.start(); s.run(3);
    s.phys.add(6); s.pass();
    a.deepStrictEqual(s.out.usages, [0x1b], 'another text key: its text starts at once (the old one stops)');
    s.untilIdle();
    a.deepStrictEqual(s.typed.map((x) => x.key), [0x04, 0x1b, 0x1c]);
  } },
];

function textSim(sc, n = native) {
  const s = new TextSim({ lib: lib(n), values: { ...GATE_VALUES }, texts: [sc.str] });
  s.opts[11] = sc.gate;
  return s;
}

// test_macro.c: slots S = 12, T = 13
const MS = 12, MT = 13;
function body(...x) { const out = new Array(256).fill(0); x.forEach((v, i) => { out[i] = v; }); return out; }
const M0 = body(2, 0, 0xe1, 0x80 | 1, 0x04, 0x80 | 5, 0x04, 0x00 | 1, 0xe1, 0x00 | 1);   // Shift, A 5 ms, A up, Shift up; repeat 2
const M1 = body(1, 0, 0x05, 0x80, 0x2c, 0x01, 0x05, 0x01);                                  // B down 300 ms (long form), B up
const M2 = new Array(256).fill(0xff);                                                        // erased

class MacroSim extends Sim {
  // frame(now, down, slot) of test_macro.c: only that key down this pass (times relative to the start)
  frame(t, down, slot) {
    while (this.t < this.t0 + t) { this.pass(); }
    this.phys.clear(); if (down) this.phys.add(slot);
    return this.pass();
  }
}
const MACRO_SCENARIOS = [
  { name: 'repeat 2: steps, delays, nothing left held', bind: { [MS]: macro(0, 0) }, run(s, a) {
    let o = s.frame(0, 1, MS);
    a.ok(o.mods === 2 && o.usages.length === 0, 'step 1: Shift down');
    o = s.frame(1, 1, MS); a.ok(o.mods === 2 && s.has(0x04), 'step 2: A down');
    o = s.frame(3, 0, MS); a.ok(s.has(0x04), '5 ms delay holds A');
    o = s.frame(6, 0, MS); a.ok(!s.has(0x04) && o.mods === 2, 'step 3: A up');
    o = s.frame(7, 0, MS); a.strictEqual(o.mods, 0, 'step 4: Shift up');
    o = s.frame(8, 0, MS); a.strictEqual(o.mods, 2, 'repeat 2: second play starts');
    for (let t = 9; t < 40; t++) o = s.frame(t, 0, MS);
    a.ok(!s.macroOn && o.mods === 0 && o.usages.length === 0, 'stops after two plays, nothing left held');
  } },
  { name: 'long delay form', bind: { [MS]: macro(1, 0) }, run(s, a) {
    s.frame(100, 1, MS); a.ok(s.has(0x05), 'B down');
    s.frame(399, 1, MS); a.ok(s.has(0x05), '300 ms still held at 299 ms');
    s.frame(400, 1, MS); a.ok(!s.has(0x05), 'released after 300 ms');
  } },
  { name: 'hold mode loops while held', bind: { [MS]: macro(0, 2) }, run(s, a) {
    s.frame(0, 0, MS); s.frame(1, 1, MS);
    for (let t = 2; t < 100; t++) s.frame(t, 1, MS);
    a.ok(s.macroOn, 'hold mode keeps looping while held');
    const o = s.frame(100, 0, MS);
    a.ok(!s.macroOn && o.mods === 0 && o.usages.length === 0, 'hold mode stops on release');
  } },
  { name: 'toggle mode: second press stops', bind: { [MS]: macro(0, 1) }, run(s, a) {
    s.frame(0, 1, MS); s.frame(1, 0, MS);
    for (let t = 2; t < 100; t++) s.frame(t, 0, MS);
    a.ok(s.macroOn, 'toggle mode loops after release');
    const o = s.frame(100, 1, MS);
    a.ok(!s.macroOn && o.mods === 0, 'second press stops it');
  } },
  { name: 'another macro key takes over', bind: { [MS]: macro(0, 1), [MT]: macro(1, 0) }, run(s, a) {
    s.frame(0, 1, MS); s.frame(1, 0, MS);
    const o = s.frame(2, 1, MT);
    a.ok(s.macroOn && s.get('__mi') === 2 && s.has(0x05) && o.mods === 0, 'pressing another macro key switches cleanly');
  } },
  { name: 'an erased macro is inert', bind: { [MS]: macro(2, 0) }, run(s, a) {
    const o = s.frame(0, 1, MS);
    a.ok(!s.macroOn && o.usages.length === 0 && o.mods === 0, 'erased macro is inert');
  } },
];
function macroSim(sc, n = native) {
  const s = new MacroSim({ lib: lib(n), values: { ...sc.bind }, macros: [M0, M1, M2] });
  s.t0 = s.t;
  return s;
}

// ---- the fixture ----
const NOP = new Proxy({}, { get: () => () => {} });
function cases() {
  const out = [];
  for (const sc of TEXT_SCENARIOS) { const s = textSim(sc); sc.run(s, NOP); out.push({ name: `text: ${sc.name}`, s }); }
  for (const sc of MACRO_SCENARIOS) { const s = macroSim(sc); sc.run(s, NOP); out.push({ name: `macro: ${sc.name}`, s }); }
  return out;
}
const hex = (a) => a.map((x) => `0x${(x & 0xff).toString(16).padStart(2, '0')}`).join(', ');
function header() {
  const L = lib();
  const all = cases();
  const lines = ['/* Generated by max68he scripts/text-fixture.js: the text / macro library (script VM 5) on the',
    ' * reference VM, every pass of the ported test_text.c / test_macro.c scenarios. test_textvm.c replays it. */',
    '#ifndef TEXT_VM_H', '#define TEXT_VM_H', '#include <stdint.h>', '',
    `#define TEXT_VM_SUB ${SUB}u                /* main-loop passes per ms, same now */`,
    `#define TEXT_VM_PROG_LEN ${L.bytes.length}u`,
    `static const uint8_t text_vm_prog[TEXT_VM_PROG_LEN] = { ${hex(L.bytes)} };`, '',
    'typedef struct { uint32_t t; uint16_t phys, mute; uint8_t uni, gate, leds, mods, n, us[8]; } text_vm_pass_t;',
    'typedef struct { uint8_t slot; uint32_t value; } text_vm_value_t;',
    'typedef struct { const char *name; uint8_t nvalues; const text_vm_value_t *values; uint8_t ntexts; const uint8_t (*texts)[120];',
    '                 uint8_t nmacros; const uint8_t (*macros)[256]; uint16_t npasses; const text_vm_pass_t *passes; } text_vm_case_t;', ''];
  const bits = (slots) => slots.reduce((m, s) => m | (1 << s), 0);
  all.forEach((c, i) => {
    const vals = Object.entries(c.s.values).map(([k, v]) => `{ ${k}, 0x${(v >>> 0).toString(16)}u }`);
    lines.push(`static const text_vm_value_t tv_values_${i}[] = { ${vals.join(', ')} };`);
    const texts = c.s.m.data.texts;
    if (texts.length) lines.push(`static const uint8_t tv_texts_${i}[][120] = { ${texts.map((t) => `{ ${hex([t.length, ...t])} }`).join(', ')} };`);
    const macros = c.s.m.data.macros;
    if (macros.length) lines.push(`static const uint8_t tv_macros_${i}[][256] = { ${macros.map((m) => `{ ${hex(m)} }`).join(', ')} };`);
    const sMute = (p) => bits(p.mute.map((site) => [...Array(16).keys()].find((sl) => c.s.m.siteOf(sl) === site)).filter((x) => x !== undefined));
    lines.push(`static const text_vm_pass_t tv_passes_${i}[] = {`);
    for (const p of c.s.trace) {
      lines.push(`  { ${p.t}u, 0x${bits(p.phys).toString(16)}, 0x${sMute(p).toString(16)}, ${p.uni}, ${p.gate}, ${p.leds}, 0x${p.mods.toString(16)}, ${p.usages.length}, { ${hex(p.usages.length ? p.usages : [0])} } },`);
    }
    lines.push('};');
  });
  lines.push('', `#define TEXT_VM_CASES ${all.length}u`, 'static const text_vm_case_t text_vm_cases[TEXT_VM_CASES] = {');
  all.forEach((c, i) => {
    const nt = c.s.m.data.texts.length, nm = c.s.m.data.macros.length;
    lines.push(`  { ${JSON.stringify(c.name)}, ${Object.keys(c.s.values).length}, tv_values_${i}, ${nt}, ${nt ? `tv_texts_${i}` : '0'}, ${nm}, ${nm ? `tv_macros_${i}` : '0'}, ${c.s.trace.length}, tv_passes_${i} },`);
  });
  lines.push('};', '', '#endif /* TEXT_VM_H */', '');
  return lines.join('\n');
}

module.exports = { TEXT_SCENARIOS, MACRO_SCENARIOS, textSim, macroSim, header, cases, useNative, lib, K_TEXT, K_A, K_SHIFT, K_ESC, K_B };

if (require.main === module) {
  const fs = require('node:fs');
  const path = require('node:path');
  const out = path.join(__dirname, '..', 'tests', 'fixtures', 'text_vm.h');
  fs.writeFileSync(out, header());
  console.log(`wrote ${out}`);
}
