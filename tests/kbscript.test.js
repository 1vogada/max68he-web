// On-keyboard scripts: the JS subset parser, the compiler (codegen, inlining, errors with line
// numbers), the reference VM (kbscript-vm.js, the firmware's twin), the 0xED upload over a fake
// firmware, kbcode check / apply with kb.onKeyboard, and the end-to-end fixture the firmware's
// test_script replays (tests/fixtures/script_vm.h, scripts/script-fixture.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { compileScript } = require('../src/kbscript');
const V = require('../src/kbscript-vm');
const P = require('../src/protocol');
const C = require('../src/kbcode-core');
const K = require('../src/kbcode');
const { Keyboard } = require('../src/keyboard');
const F = require('../scripts/script-fixture');

const KEYS = { q: 14, w: 13, a: 9, s: 15, d: 21, space: 41, caps: 3, esc: 1 };
const OPTS = { keySlot: (n) => KEYS[n.toLowerCase()], usages: (n) => ({ A: [4], B: [5], 'Ctrl+C': [0xe0, 6], LShift: [0xe1] })[n] ?? null,
  color: (c) => ({ red: 0xff0000, blue: 0x0000ff })[c] ?? null, modes: [{ id: 2, name: 'Nav' }] };
const compile = (src) => compileScript(src, OPTS);
const ok = (src) => { const r = compile(src); assert.deepStrictEqual(r.errors, [], src); return r; };
const errs = (src) => compile(src).errors.map((e) => `${e.line}:${e.col} ${e.message}`);

// run a program's LOAD (and passes) on the reference VM -> globals by name
function run(src, passes = 100) {
  const r = ok(src);
  const m = new V.Machine(r.bytes);
  assert.ok(m.start(0));
  const io = { travel: new Array(120).fill(0), down: new Set() };
  for (let t = 0; t < passes; t++) m.process(io, t);
  const out = {};
  for (const [n, g] of Object.entries(r.info.globals)) out[n] = g.length ? [...m.var.slice(g.slot, g.slot + g.length)] : m.var[g.slot];
  return { out, m, r };
}

test('subset: arithmetic is int32 like the VM, constants fold the same way', () => {
  const { out } = run(`() => {
    let a = 7 / 2, b = -7 / 2, c = -7 % 2, d = 0x7fffffff + 1, e = 1 << 33, f = -1 >>> 0, g = ~5, h = 3 * -4;
    let x = 9; let y = 2;
    let ra = x / y, rb = -x / y, rc = -x % y, rd = (x << 3) >> 1, re = x ^ y, rf = !x, rg = -x;
  }`);
  assert.deepStrictEqual(out, { a: 3, b: -3, c: -1, d: -2147483648, e: 2, f: -1, g: -6, h: -12, x: 9, y: 2, ra: 4, rb: -4, rc: -1, rd: 36, re: 11, rf: 0, rg: -9 });
});

test('subset: if / else, loops, break / continue, ternary, logic, ++ / --, compound assignment', () => {
  const { out } = run(`() => {
    let s = 0, n = 0, w = 0, t = 0, l = 0, m = 0;
    for (let i = 0; i < 10; i++) { if (i === 3) continue; if (i === 8) break; s += i; }
    while (n < 100) n = n * 2 + 1;
    do { w++; } while (w < 5);
    t = s > 20 ? (n > 50 ? 1 : 2) : 3;
    l = (0 || 7) + (5 && 6) + (0 && 9) + !0;
    m = 10; m -= 3; m *= 4; m /= 3; m %= 5; m <<= 2; m >>= 1; m |= 1; m &= 7; m ^= 2;
    let p = 5, q = p++ + ++p;
  }`);
  assert.deepStrictEqual(out, { s: 25, n: 127, w: 5, t: 1, l: 14, m: 3, p: 7, q: 12 });
});

test('subset: arrays (literal, new Array, index, for-of, .length), functions inlined, const folding', () => {
  const { out, r } = run(`() => {
    const N = 4, M = N * 2;
    let a = [1, 2, 3, N], z = new Array(3), sum = 0, len = a.length + M;
    function sq(v) { return v * v; }
    const add = (u, v) => u + v;
    function noReturn(v) { sum += v; }
    for (const v of a) sum = add(sum, sq(v));
    z[1] = 9; z[2] += 4; z[0]++;
    noReturn(100);
    let early = 0;
    function firstOver(lim) { for (const v of [5, 10, 15, 20]) if (v > lim) return v; return -1; }
    early = firstOver(11) * 100 + firstOver(99);
  }`);
  assert.deepStrictEqual(out, { a: [1, 2, 3, 4], z: [1, 9, 4], sum: 130, len: 12, early: 1499 });
  assert.ok(!('N' in r.info.globals) && !('M' in r.info.globals), 'constants take no variable');
});

test('codegen: a small handler compiles to exactly these bytes', () => {
  const r = ok(`({ on, tap }) => { on('press', 'Q', () => tap('A')); }`);
  // header [format, vars, handlers, 0], handler [PRESS, slot 14, 0, 0, entry 10, 0], PUSH8 4, CALL tap, DROP, HALT
  assert.deepStrictEqual(r.bytes, [1, 1, 1, 0, V.EV.PRESS, 14, 0, 0, 10, 0, V.OP.PUSH8, 4, V.OP.CALL, V.FN.tap, V.OP.DROP, V.OP.HALT]);
  const two = ok(`() => { let n = 0; on('down', ['W', 'A'], 250, (k) => { n = k; }); every(10, () => {}); }`);
  assert.deepStrictEqual(two.info.handlers.map((h) => [h.ev, h.key, h.p]), [[V.EV.DOWN, 13, 250], [V.EV.DOWN, 9, 250], [V.EV.EVERY, 0, 10]]);
  assert.strictEqual(two.bytes[4 + 4], two.bytes[10 + 4], 'two keys share one entry');
  // tap of a combination: every part tapped; key names / colours / modes resolved at compile time
  const c = ok(`() => { on('press', 'Q', () => { tap('Ctrl+C'); led('W', 'red'); setMode('Nav', 'toggle'); }); }`);
  const code = c.bytes.slice(10);
  assert.deepStrictEqual(code.slice(0, 8), [V.OP.PUSH16, 0xe0, 0, V.OP.CALL, V.FN.tap, V.OP.DROP, V.OP.PUSH8, 6]);
  assert.ok(Buffer.from(code).includes(Buffer.from([V.OP.PUSH32, 0, 0, 0xff, 0])), 'red as 0xff0000');
  assert.ok(Buffer.from(code).includes(Buffer.from([V.OP.PUSH8, 2, V.OP.PUSH8, 2, V.OP.CALL, V.FN.mode])), 'mode 2, toggle');
  // every program the compiler makes passes the firmware's check
  for (const p of [c, two, r]) assert.strictEqual(V.verify(p.bytes).code, V.VERIFY.OK);
});

test('errors: anything outside the subset is refused with its line and column, in keyboard words', () => {
  const cases = [
    ['() => {\n  let x = 2.5;\n}', '2:11 floats aren\'t supported on the keyboard: use integers, like mm*100 (2.5 mm = 250)'],
    ['() => {\n  on(\'press\', \'Q\', () => { const f = () => 1; });\n}', '2:38 closures aren\'t supported on the keyboard: declare functions at the top of kb.onKeyboard'],
    ['() => { let o = { a: 1 }; }', '1:17 objects aren\'t supported on the keyboard: use variables or arrays of integers'],
    ['() => { let s = "hi"; }', '1:17 strings only name keys, colours, events or modes, as an argument of a keyboard function (use key(\'W\') for a key\'s slot)'],
    ['() => { function f(n) { return f(n - 1); } let y = f(2); }', '1:32 recursion isn\'t supported on the keyboard (f -> f)'],
    ['() => { y = 3; }', '1:9 "y" is not defined on the keyboard'],
    ['() => { const c = 1; c = 2; }', '1:22 "c" is a const'],
    ['() => { switch (1) {} }', '1:9 switch isn\'t supported on the keyboard: use if / else if'],
    ['() => { on(\'down\', \'Q\', 2, () => {}); }', '1:25 depth is mm*100, 10..400 (0.1..4 mm), not 2 (did you mean 200?)'],
    ['() => { on(\'jump\', \'Q\', () => {}); }', '1:12 on(event, ...): event is \'press\', \'release\', \'down\', \'up\', \'hold\', \'timer\' (and every(ms, fn))'],
    ['() => { on(\'press\', \'Nope\', () => {}); }', '1:21 no key named "Nope" on this keyboard'],
    ['() => { break; }', '1:9 break outside a loop'],
    ['() => { on(\'press\', \'Q\', () => { on(\'press\', \'W\', () => {}); }); }', '1:34 on(...) registers a handler: only at the top level of kb.onKeyboard'],
    ['() => { let led = 1; }', '1:13 "led" is a keyboard function; pick another name'],
    ['() => { kb.key(\'W\'); }', '1:11 kb.* runs on the PC: inside kb.onKeyboard use the keyboard functions (led, tap, depth, ...)'],
    ['() => { console.log(1); }', '1:16 console.log doesn\'t reach the PC from the keyboard: keep values in variables (check shows them)'],
    ['() => { let a = `x`; }', '1:17 template strings aren\'t supported on the keyboard'],
    ['() => { let p = 2 ** 3; }', '1:19 ** isn\'t supported on the keyboard: multiply in a loop'],
    ['() => { try { } catch (e) { } }', '1:9 try / catch isn\'t supported on the keyboard (a fault stops the script instead)'],
    ['async () => { }', '1:1 async functions aren\'t supported on the keyboard: use timer(id, ms) and on(\'timer\', id, ...)'],
    ['() => { timer(9, 10); }', '1:15 timer id is 0..7, not 9'],
    ['() => { led(\'W\', \'nope\'); }', '1:18 "nope" isn\'t a colour (\'#ff4400\', \'red\', \'rgb(255, 68, 0)\')'],
    ['() => { setMode(\'Gaming\'); }', '1:17 no mode named "Gaming" (declare it with kb.mode("Gaming"), or use 1..3)'],
    ['() => { let a = [1, 2]; let b = a; }', '1:33 "a" is an array: use a[i]'],
    ['() => { let x = Math.hypot(4); }', '1:21 Math.hypot isn\'t supported on the keyboard (integers only: Math.min, max, abs, trunc, sqrt; sin cos pow exp2 log2 atan2 as integers)'],
    ['(a, b) => { }', '1:1 the kb.onKeyboard function takes one parameter (the keyboard API)'],
    ['() => 5', '1:1 the kb.onKeyboard function needs a { } body'],
  ];
  for (const [src, want] of cases) assert.deepStrictEqual(errs(src), [want], src);
  // several problems at once (one per statement; a syntax error stops at the first)
  assert.deepStrictEqual(errs('() => {\n  led(\'W\', \'nope\');\n  b = 2;\n  on(\'press\', \'Q\', () => { c++; });\n}').map((e) => e.split(' ')[0]), ['2:12', '3:3', '4:28']);
});

test('limits: variables, program size and handler count are checked before anything reaches the keyboard', () => {
  assert.match(errs(`() => { let a = new Array(64), b = new Array(64), c = 1; }`)[0], /more than 128 variables/);
  const big = `() => { let x = 0; on('press', 'Q', () => { ${'x = x * 3 + 100000; '.repeat(700)} }); }`;
  assert.match(errs(big)[0], /the program is \d+ bytes; the keyboard holds 7936/);
  const many = `() => { ${Array.from({ length: 33 }, (_, i) => `every(${i + 1}, () => {});`).join(' ')} }`;
  assert.match(errs(many)[0], /33 handlers .* at most 32/);
  assert.match(errs(`() => { let x = 1; x = ${'(x + '.repeat(40)}x${')'.repeat(40)}; }`)[0], /nested too deeply/);
});

test('reference VM: the verifier refuses what the firmware refuses', () => {
  const good = ok('() => { let x = 1; }').bytes;
  assert.strictEqual(V.verify(good).code, V.VERIFY.OK);
  const bad = (f) => { const b = [...good]; f(b); return V.verify(b).code; };
  assert.strictEqual(bad((b) => { b[0] = 9; }), V.VERIFY.HEADER);
  assert.strictEqual(bad((b) => { b[b.length - 1] = 0xee; }), V.VERIFY.OPCODE);
  assert.strictEqual(bad((b) => { b.pop(); }), V.VERIFY.FALLOFF);
  assert.strictEqual(bad((b) => { b[4] = V.EV.COUNT; }), V.VERIFY.HANDLER);
  assert.strictEqual(V.verify([1, 1, 1, 0, 0, 0, 0, 0, 10, 0, V.OP.ADD, V.OP.HALT]).code, V.VERIFY.UNDERFLOW);
  assert.strictEqual(V.verify([1, 1, 1, 0, 0, 0, 0, 0, 10, 0, V.OP.PUSH8, 1, V.OP.JMP, 10, 0]).code, V.VERIFY.DEPTH);
  assert.strictEqual(V.verify([1, 1, 1, 0, 0, 0, 0, 0, 10, 0, V.OP.JMP, 11, 0, V.OP.HALT]).code, V.VERIFY.JUMP);
  assert.strictEqual(V.crc32([...Buffer.from('123456789')]), 0xcbf43926);
});

test('reference VM: events, budget and faults behave as the firmware documents', () => {
  const { r } = run(`() => {
    let presses = 0, spin = 0;
    on('press', 'Q', () => { presses++; tap('A'); });
    on('press', 'W', () => { while (true) spin++; });
  }`);
  const m = new V.Machine(r.bytes);
  m.start(0);
  const io = { travel: new Array(120).fill(0), down: new Set() };
  m.process(io, 0);
  io.down.add(m.siteOf(14)); m.process(io, 1);
  assert.ok(m.var[0] === 1 && m.keyActive(4, 2) && !m.keyActive(4, 1 + V.LIMITS.TAP_MS + 1));
  io.down.add(m.siteOf(13));
  let passes = 0;
  for (let t = 2; m.state === V.ST.RUN && t < 1000; t++) { m.process(io, t); passes++; }
  assert.deepStrictEqual([m.state, m.fault], [V.ST.FAULT, V.FAULT.STEPS]);
  assert.ok(Math.abs(passes - V.LIMITS.RUN_STEPS / V.LIMITS.PASS_STEPS) <= 2, `${passes} passes`);
  assert.strictEqual(m.keys.size, 0, 'outputs released');
});

// ---- the keyboard side: 0xED over a fake firmware -------------------------------------------
function fakeScriptFirmware({ script = true, vm = 2 } = {}) {
  const fw = { state: 0, code: [], loaded: 0, len: 0, src: 0, fmt: 0, crc: 0, saved: 0, fault: 0, faultPc: 0, faultH: 0, begin: false, sent: [] };
  const status = (r) => {
    r[8] = fw.state; r[9] = fw.fault; r[10] = fw.faultPc & 0xff; r[11] = fw.faultPc >> 8; r[12] = fw.faultH; r[13] = vm;
    r[14] = 2032 & 0xff; r[15] = 2032 >> 8; r[16] = fw.len & 0xff; r[17] = fw.len >> 8;
    [r[18], r[19], r[20], r[21]] = [fw.crc & 0xff, (fw.crc >>> 8) & 0xff, (fw.crc >>> 16) & 0xff, fw.crc >>> 24];
    r[22] = 128; r[23] = 32; r[28] = fw.saved;
    if (vm >= 2) { r[35] = fw.src & 0xff; r[36] = fw.src >> 8; r[37] = fw.fmt; }
  };
  const t = {
    async query(p) {
      fw.sent.push(p);
      const r = [...p];
      if (p[0] === 0xf8) { r.fill(0, 1); r[1] = 4; r[11] = 0x80; r[36] = script ? 1 : 0; r[37] = 0x80; return r; }
      if (p[0] !== 0xed) return r;
      r.fill(0, 2);
      const n = p[2], off = p[3] | (p[4] << 8), src = p[5] | (p[6] << 8);
      switch (p[1]) {
      case 0:
        if (fw.begin) { fw.begin = false; fw.state = 1; fw.loaded = 0; r[2] = 0; status(r); break; }   // the main loop stops it
        if (fw.commit) {
          fw.commit = false;
          const v = V.verify(fw.code.slice(0, fw.len));
          if (v.code) { fw.state = 3; fw.fault = 1; fw.faultPc = v.off; fw.faultH = v.code; fw.len = 0; } else { fw.state = fw.len ? 2 : 0; fw.saved = fw.save; }
        }
        status(r);
        break;
      case 1: fw.begin = true; break;
      case 2:
        if (fw.state !== 1 || fw.begin) r[2] = 1;
        else if (off !== fw.loaded) r[2] = 2;
        else { fw.code.splice(off, n, ...p.slice(8, 8 + n)); fw.loaded = off + n; }
        break;
      case 3: {
        const crc = (p[8] | (p[9] << 8) | (p[10] << 16) | (p[11] << 24)) >>> 0;
        if (fw.state !== 1 || fw.begin) r[2] = 1;
        else if (off + (vm >= 2 ? src : 0) !== fw.loaded) r[2] = 2;
        else if (V.crc32(fw.code.slice(0, off)) !== crc) r[2] = 4;
        else { fw.len = off; fw.crc = crc; fw.save = n & 1; fw.commit = true; fw.src = vm >= 2 ? src : 0; fw.fmt = fw.src ? p[12] : 0; }
        break;
      }
      case 6: r.splice(8, n, ...fw.code.slice(off, off + n)); break;
      default: r[2] = 0xff;
      }
      return r;
    },
    async send(p) { fw.sent.push(p); },
    close() {},
  };
  const kb = new Keyboard(t);
  kb.info = { boardId: 2755, firmware: 'test', custom: true, unitMm: 0.005, model: 'max68he' };
  return { kb, fw };
}

test('upload: BEGIN, wait for loading, WRITE in 56-byte chunks in order, COMMIT with CRC, verified and running', async () => {
  const { kb, fw } = fakeScriptFirmware();
  const prog = ok(`() => { let n = 0; on('press', 'Q', () => { ${'n = n + 1000; '.repeat(20)} }); }`).bytes;
  assert.ok(prog.length > 112);
  const st = await kb.uploadScript(prog);
  assert.deepStrictEqual([st.state, st.length, st.crc, st.saved], ['running', prog.length, V.crc32(prog), true]);
  const writes = fw.sent.filter((p) => p[0] === 0xed && p[1] === 2);
  assert.deepStrictEqual(writes.map((p) => [p[2], p[3] | (p[4] << 8)]), Array.from({ length: Math.ceil(prog.length / 56) }, (_, i) => [Math.min(56, prog.length - i * 56), i * 56]));
  assert.ok(writes.every((p) => p[7] === P.checksum(p, 7)), 'Bit7 checksum');
  assert.deepStrictEqual(await kb.readScript(), prog);
  // a program the keyboard refuses: the reason comes back
  await assert.rejects(kb.uploadScript([1, 1, 1, 0, 0, 0, 0, 0, 10, 0, V.OP.ADD, V.OP.HALT]), /refused the script: refused: stack underflow \(byte 10\)/);
  // remove it
  const cleared = await kb.clearScript();
  assert.deepStrictEqual([cleared.state, cleared.length], ['empty', 0]);
  const old = fakeScriptFirmware({ script: false });
  await assert.rejects(old.kb.uploadScript(prog), /need a newer open firmware \(feature "script"\)/);
});

test('kbcode: kb.onKeyboard compiles with the script\'s line numbers, check diffs, apply uploads once', async () => {
  const code = `kb.key('W').actuation(1.2);
// a comment
kb.onKeyboard(({ on, led }) => {
  let n = 0;
  on('press', 'Q', () => { n++; led('Q', 'red'); });
});`;
  const state = { model: 'max68he', open: true, features: ['script'], engine: 0, entries: 0, modes: null, profile: 0, unitMm: 0.005 };
  const r = await C.compile(code, { state, run: K.runScript });
  assert.deepStrictEqual(r.errors, []);
  assert.ok(r.plan.script.size > 10 && r.plan.script.size <= 2032 && r.plan.script.handlers.join() === 'press Q');
  assert.ok(r.notes.some((n) => /^On-keyboard script: \d+ of 7936 bytes, 1 of 128 variables, 1 handler \(press Q\)/.test(n)));
  const bad = await C.compile(code.replace('n++;', 'n += 0.5;'), { state, run: K.runScript });
  assert.deepStrictEqual(bad.errors.map((e) => [e.line, e.col]), [[5, 33]]);
  const old = await C.compile(code, { state: { ...state, features: [] }, run: K.runScript });
  assert.match(old.errors[0].message, /An on-keyboard script needs a newer open firmware \(feature "script" is missing/);
  assert.deepStrictEqual((await C.compile('kb.onKeyboard(5);', { state, run: K.runScript })).errors[0].message,
    'kb.onKeyboard takes a function: kb.onKeyboard(({ on, led }) => { ... })');
  // diff against the keyboard's status
  const plan = r.plan;
  const same = { length: plan.script.size, crc: plan.script.crc, state: 'running', saved: true };
  assert.deepStrictEqual(C.diff({ ...plan, switches: undefined }, { script: same }).changes, []);
  assert.match(C.diff(plan, { script: { length: 0, crc: 0, state: 'empty' } }).changes.find((c) => c.section === 'script').text, /\(new\)$/);
  assert.match(C.diff(plan, { script: { ...same, state: 'fault', faultText: 'divided by 0 (handler 0, byte 20)' } }).changes.find((c) => c.section === 'script').text,
    /the same program, fault: divided by 0 .*uploaded again/);
  assert.match(C.diff(plan, { script: { length: 99, crc: 1, state: 'running' } }).changes.find((c) => c.section === 'script').text, /replaces the keyboard's: 99 bytes, running/);
  // apply through the driver: uploads, a second apply writes nothing
  const { kb, fw } = fakeScriptFirmware();
  kb.getProfile = async () => 0;
  const calls = [];
  kb.setAllSwitches = async (...a) => { calls.push(a); };
  kb.getSwitches = async () => Array.from({ length: 128 }, (_, slot) => ({ slot, actuation: 2, release: 2, rapidTrigger: false, continuousRt: false, rtPress: 0.3, rtRelease: 0.3, deadZone: 0, kind: 0 }));
  const a1 = await K.apply(kb, code);
  assert.ok(a1.ok, JSON.stringify(a1.errors));
  assert.ok(a1.applied.some((x) => /^On-keyboard script: \d+ of 7936 bytes, 1 handler \(new\)$/.test(x)));
  assert.deepStrictEqual([fw.state, fw.len], [2, plan.script.size]);
  const before = fw.sent.filter((p) => p[0] === 0xed && p[1] === 3).length;
  assert.ok(fw.src > 0 && fw.fmt, 'the script text is stored next to the program');
  const a2 = await K.apply(kb, code);
  assert.ok(a2.ok && !a2.applied.some((x) => x.startsWith('On-keyboard script')), JSON.stringify(a2.applied));   // the fake switches always differ
  assert.strictEqual(fw.sent.filter((p) => p[0] === 0xed && p[1] === 3).length, before, 'no second upload');
  // the same program from a changed script: uploaded again so the stored setup matches the script
  const a2b = await K.apply(kb, code.replace("kb.key('W').actuation(1.2);\n", ''));
  assert.ok(a2b.ok);
  assert.strictEqual(fw.sent.filter((p) => p[0] === 0xed && p[1] === 3).length, before + 1);
  assert.match((await kb.readScriptSource()).text, /kb\.onKeyboard/);
  // kb.onKeyboard(null) removes it
  const a3 = await K.apply(kb, 'kb.onKeyboard(null);');
  assert.ok(a3.ok && /On-keyboard script: removed \(was \d+ bytes, running\)/.test(a3.applied[0]) && fw.len === 0);
});

test('every kb-* example compiles to a program the firmware accepts', async () => {
  const { EXAMPLES } = require('../src/kbcode-examples');
  const kbEx = EXAMPLES.filter((e) => e.name.startsWith('kb-'));
  assert.ok(kbEx.length >= 4);
  for (const e of kbEx) {
    const r = await C.compile(e.code, { state: null, run: K.runScript });
    assert.deepStrictEqual(r.errors, [], e.name);
    assert.strictEqual(V.verify(r.plan.script.bytes).code, V.VERIFY.OK, e.name);
  }
});

test('end to end: the committed fixture the firmware replays is what the compiler and the reference VM make now', async () => {
  const want = F.header(await F.build());
  assert.strictEqual(fs.readFileSync(F.FILE, 'utf8'), want, 'regenerate: node scripts/script-fixture.js (and copy it to the firmware)');
  assert.ok(F.CASES.length >= 8 && want.split('\n').length > 500);
});

test('docs: the declaration and the guide describe the keyboard API', () => {
  const dts = fs.readFileSync(path.join(__dirname, '..', 'docs', 'kb.d.ts'), 'utf8');
  const md = fs.readFileSync(path.join(__dirname, '..', 'docs', 'SCRIPT-VM.md'), 'utf8');
  for (const name of require('../src/kbscript').API) assert.ok(dts.includes(`${name}(`), `kb.d.ts lacks ${name}`);
  assert.ok(dts.includes('onKeyboard(') && md.includes('0xED') && md.includes('SC_PASS_STEPS'));
  // CAPS word 4 bit 0 at [36..37] (word 3 bit 1 is the memory report)
  const caps = new Array(64).fill(0); caps.splice(0, 12, 0xf8, 4, 90, 68, 15, 6, 0, 0, 0, 0, 0, 0x80); caps[36] = 1; caps[37] = 0x80;
  assert.deepStrictEqual(P.parseCaps(caps).features, ['script']);
  caps[37] = 0; assert.deepStrictEqual(P.parseCaps(caps).features, [], 'word 4 without bit 15 is not read');
});

test('stored setup: LZSS round trip, kinds, CRC; uploaded next to the program and read back', async () => {
  const S = require('../src/kbscript-store');
  const text = ['kb.onKeyboard(({ on, led }) => {', ...Array(20).fill("  on('press', 'A', () => led('A', 'red'));"), '});', '// ü €'].join(String.fromCharCode(10));
  const enc = S.encodeSource(text, 'kbcode');
  assert.ok(enc.blob.length < text.length / 3, `${enc.blob.length} packed of ${text.length}`);
  assert.deepStrictEqual(S.decodeSource(enc.fmt, enc.blob), { kind: 'kbcode', text });
  const bad = [...enc.blob]; bad[10] ^= 1;
  assert.throws(() => S.decodeSource(enc.fmt, bad), /CRC|back reference/);
  for (const t of ['', 'x', 'abcabcabcabcabc', JSON.stringify({ maps: [{ key: 'W', rules: [] }] })]) {
    const e = S.encodeSource(t, 'rules');
    assert.deepStrictEqual(S.decodeSource(e.fmt, e.blob), { kind: 'rules', text: t });
  }
  const { kb, fw } = fakeScriptFirmware();
  const prog = compile("({ on, tap }) => { on('press', 13, () => tap(0x04)); }").bytes;
  const st = await kb.uploadScript(prog, { source: { text, kind: 'kbcode' } });
  assert.ok(st.sourceStored && st.srcLength === enc.blob.length && fw.len === prog.length);
  assert.deepStrictEqual(await kb.readScriptSource(), { kind: 'kbcode', text });
  // too big: the program still goes, the note says why
  const big = await kb.uploadScript(prog, { source: { text: (() => { let x = 7, o = ''; for (let i = 0; i < 3000; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; o += String.fromCharCode(33 + ((x >>> 0) % 90)); } return o; })() } });
  assert.ok(!big.sourceStored && /not stored/.test(big.sourceNote) && fw.len === prog.length);
  assert.strictEqual(await kb.readScriptSource(), null);
  // VM 1 firmware: no source, and VM 2 builtins are refused before anything is written
  const old = fakeScriptFirmware({ vm: 1 });
  const s1 = await old.kb.uploadScript(prog, { source: { text } });
  assert.ok(!s1.sourceStored && /VM 2/.test(s1.sourceNote));
  const p2 = compile("({ on, typeText }) => { on('press', 13, () => typeText(1)); }").bytes;
  await assert.rejects(old.kb.uploadScript(p2), /VM 2/);
});

test('VM 2 builtins on the reference VM: typeText, media, flash, setting, sys, modes 1..32', () => {
  const r = compile("({ on, typeText, media, flash, setting, profile, hostLeds, typing, setMode, modeOn }) => { let a = 0, b = 0; on('press', 13, () => { typeText(3); media('VolumeUp'); flash(2); a = setting(1) * 10 + profile() + (hostLeds() & 2) + typing(); setMode(20, 'toggle'); b = modeOn(32); }); }");
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.strictEqual(r.info.vm, 2);
  const m = new V.Machine(r.bytes);
  m.start(0);
  const io = { travel: new Array(120).fill(0), down: new Set() };
  m.process(io, 1, { ctx: { opts: [0, 7], profile: 1, hostLeds: 2 }, modes: 1 << 31 });
  io.down = new Set([m.siteOf(13)]); io.travel[m.siteOf(13)] = 400;
  m.process(io, 2, { modes: 1 << 31 });
  assert.deepStrictEqual([m.rq.text, m.media, m.rq.flash, m.rq.flashRgb, m.var[0], m.var[1]], [2, 0xe9, 2, 0x00ff00, 73, 1]);
  assert.strictEqual(m.rq.tog, 1 << 19);
  assert.match(compile("({ setMode }) => { setMode(33); }").errors[0].message, /1\.\.32/);
});

test('flasher: the script and its stored setup are kept before a flash and uploaded again after', async () => {
  const os = require('os');
  const { keepScript, restoreScript } = require('../src/flash-script');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kbscript-'));
  const before = fakeScriptFirmware();
  const prog = compile("({ on, tap }) => { on('press', 13, () => tap(0x04)); }").bytes;
  const text = "kb.onKeyboard(({ on, tap }) => { on('press', 13, () => tap(0x04)); });";
  await before.kb.uploadScript(prog, { source: { text, kind: 'kbcode' } });
  const log = [];
  const kept = await keepScript(before.kb, { backupDir: dir, say: (m) => log.push(m) });
  assert.ok(kept && kept.running && fs.existsSync(kept.file));
  assert.deepStrictEqual([kept.bytes, kept.source], [prog, { kind: 'kbcode', text }]);
  const after = fakeScriptFirmware();             // the flash erased the sector
  const r = await restoreScript(async () => after.kb, kept, { say: (m) => log.push(m), tries: 1 });
  assert.ok(r.restored, log.join(' | '));
  assert.deepStrictEqual([after.fw.state, after.fw.len, after.fw.crc], [2, prog.length, V.crc32(prog)]);
  assert.deepStrictEqual(await after.kb.readScriptSource(), { kind: 'kbcode', text });
  // nothing on the keyboard: nothing kept
  assert.strictEqual(await keepScript(fakeScriptFirmware().kb, { backupDir: dir, say: () => {} }), null);
  fs.rmSync(dir, { recursive: true, force: true });
});
