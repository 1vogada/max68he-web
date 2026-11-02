// The on-keyboard script's built-in ABI is frozen: a stored program calls builtins by number, so a
// number or its arguments may never change (new builtins are appended, with the VM version that brings
// them). The firmware's test_script.c holds the same table. Also: VM 3's ABI byte, the sized BEGIN and
// the STATUS fields it adds.
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../src/kbscript-vm');
const P = require('../src/features/script/protocol');

// [name, number, arguments, VM version]: the answer key, never edit a line, only append
const ABI = [
  ['depth', 0, 1, 1], ['pressed', 1, 1, 1], ['held', 2, 1, 1], ['now', 3, 0, 1], ['modes', 4, 0, 1], ['random', 5, 1, 1],
  ['min', 6, 2, 1], ['max', 7, 2, 1], ['abs', 8, 1, 1], ['hsv', 9, 3, 1], ['tap', 10, 1, 1], ['press', 11, 1, 1],
  ['release', 12, 1, 1], ['releaseAll', 13, 0, 1], ['mouseMove', 14, 2, 1], ['mouseButton', 15, 2, 1], ['wheel', 16, 1, 1],
  ['padButton', 17, 2, 1], ['padAxis', 18, 2, 1], ['mode', 19, 2, 1], ['led', 20, 2, 1], ['ledAll', 21, 1, 1],
  ['timer', 22, 2, 1], ['stopTimer', 23, 1, 1], ['mute', 24, 2, 1], ['playSequence', 25, 0, 1], ['evkey', 26, 0, 1],
  ['typeText', 27, 1, 2], ['media', 28, 1, 2], ['flash', 29, 2, 2], ['setting', 30, 1, 2], ['sys', 31, 1, 2],
  ['barHold', 32, 0, 5], ['modeChanges', 33, 1, 5], ['modeFlashColor', 34, 2, 5], ['takeFlash', 35, 0, 5], ['ledTop', 36, 3, 5],
  ['curve', 37, 2, 5],
  ['keyValue', 38, 1, 5], ['textByte', 39, 2, 5], ['macroByte', 40, 2, 5], ['textRequest', 41, 0, 5],
  ['typeStep', 42, 1, 5], ['macroStep', 43, 2, 5], ['barDraw', 44, 3, 5],
  ['sin', 45, 1, 6], ['cos', 46, 1, 6], ['pow', 47, 2, 6], ['sqrt', 48, 1, 6], ['exp2', 49, 1, 6], ['log2', 50, 1, 6], ['atan2', 51, 2, 6],
];

test('built-in ABI: every number, its arguments and its VM version stay as they were', () => {
  for (const [name, id, args, since] of ABI) {
    assert.equal(V.FN[name], id, `${name} keeps number ${id}`);
    assert.deepEqual(V.FNS[id], [name, args], `${name} keeps ${args} arguments`);
    assert.equal(V.fnSince(id), since, `${name} came with VM ${since}`);
  }
  assert.ok(V.FNS.length >= ABI.length, 'builtins are only appended');
  for (let i = 0; i < V.FNS.length; i++) assert.ok(V.fnSince(i) >= 1 && V.fnSince(i) <= V.VM_VERSION);
});

test('VM 3 ABI byte: the version a program needs; a newer one is refused by the verifier', () => {
  // LOAD handler: led(0, 1); halt  -> VM 1;  typeText(0) -> VM 2
  const prog = (fn, args) => [1, 1, 1, 0, V.EV.LOAD, 0, 0, 0, 10, 0, ...args.flatMap((a) => [V.OP.PUSH8, a]), V.OP.CALL, fn, V.OP.DROP, V.OP.HALT];
  const p1 = prog(V.FN.led, [0, 1]), p2 = prog(V.FN.typeText, [0]);
  assert.equal(V.verify(p1).code, V.VERIFY.OK);
  assert.deepEqual(V.withAbi(p1, 3).slice(0, 4), [1, 1, 1, 1], 'VM 3 keyboard: [3] = 1');
  assert.equal(V.withAbi(p2, 3)[3], 2, 'a VM 2 builtin: [3] = 2');
  assert.equal(V.withAbi(p2, 2)[3], 0, 'a VM 2 keyboard wants 0 there');
  assert.equal(V.verify(V.withAbi(p2, 3)).code, V.VERIFY.OK, 'the reference VM takes [3] <= its version');
  const newer = [...p1]; newer[3] = V.VM_VERSION + 1;
  assert.deepEqual(V.verify(newer), { code: V.VERIFY.ABI, off: 3 }, 'needs a newer VM: refused');
  assert.match(V.VERIFY_TEXT[V.VERIFY.ABI], /newer firmware/);
  assert.match(V.VERIFY_TEXT[V.VERIFY.CRC], /CRC/);
  assert.match(V.FAULT_TEXT[V.FAULT.STORE], /store/);
});

test('VM 3 wire: sized BEGIN, STATUS progMax (older VMs: the code max)', () => {
  const b = P.scriptPacket(P.SCRIPT.BEGIN, [0x1234]);
  assert.deepEqual([b[0], b[1], b[2], b[3], b[4]], [0xed, 1, 0, 0x34, 0x12]);
  const plain = P.scriptPacket(P.SCRIPT.BEGIN);
  assert.deepEqual([plain[0], plain[1], plain[3], plain[4]], [0xed, 1, 0, 0]);
  const r = new Array(64).fill(0);
  r[8] = 2; r[13] = 3; r[14] = 0xe0; r[15] = 0x27; r[38] = 0x00; r[39] = 0x1f;
  const st = P.parseScriptStatus(r);
  assert.equal(st.codeMax, 10208); assert.equal(st.progMax, 7936);
  r[13] = 2; r[14] = 0xf0; r[15] = 0x07;
  assert.equal(P.parseScriptStatus(r).progMax, 2032, 'VM 2: the sector');
});

// VM 4, the dense format: opcode numbers, the VM each came with, the data section numbers. Never edit,
// only append (the firmware's test_vm4.c holds the same table).
test('VM 4 opcode ABI: numbers, sizes and versions stay; data sections and STATUS [40]', () => {
  assert.equal(V.VM_VERSION >= 4, true);
  const named = { PUSHK: 0x22, ADDV: 0x23, JMPS: 0x24, JZS: 0x25, JNZS: 0x26, JFEQ: 0x27, JFNE: 0x28, JFLT: 0x29, JFLE: 0x2a, JFGT: 0x2b, JFGE: 0x2c,
    PUSHS: 0x40, LDS: 0x80, STS: 0xa0, CALLS: 0xc0 };
  for (const [n, v] of Object.entries(named)) assert.equal(V.OP[n], v, `${n} keeps 0x${v.toString(16)}`);
  for (let o = 0; o < 256; o++) {
    const want = o <= 0x21 ? 1 : o <= 0x2c ? 4 : o < 0x40 ? 0 : o < 0xe0 ? 4 : 0;
    assert.equal(V.opSince(o), want, `opcode 0x${o.toString(16)}`);
  }
  const sizes = { 0x22: 2, 0x23: 3, 0x24: 2, 0x25: 2, 0x26: 2, 0x27: 3, 0x2c: 3, 0x40: 1, 0x7f: 1, 0x80: 1, 0xbf: 1, 0xc0: 1, 0xdf: 1 };
  for (const [o, n] of Object.entries(sizes)) assert.equal(V.opSize(+o), n, `opcode ${o} size`);
  assert.deepEqual([V.EV.DATA, V.DATA.RULES, V.DATA.CONSTS, V.DATA.MODES, V.DATA.LAYERS], [8, 0, 1, 2, 3]);
  assert.equal(V.VERIFY.DATA, 13);
  const r = new Array(64).fill(0);
  r[13] = 4; r[40] = 3;
  assert.deepEqual([P.parseScriptStatus(r).rulesWalker, P.parseScriptStatus(r).modeLayers], [true, true]);
  r[40] = 2;
  assert.deepEqual([P.parseScriptStatus(r).rulesWalker, P.parseScriptStatus(r).modeLayers], [false, true]);
});
