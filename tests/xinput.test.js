// The USB gamepad mode (firmware x68max-firmware branch xinput: XINPUT, CAPS word 4 bit 13 'xinput'):
// the gamepad block's output byte [30] (hid / xinput / off) and the mode in use at [31] (bit 7 = XInput
// fell back to HID), the refusal on older firmware, the reconnect note, MCP, kbcode kb.gamepadMode().
const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/protocol');
const R = require('../src/features');
const { Keyboard } = require('../src/keyboard');
const C = require('../src/kbcode-core');

// a keyboard on the xinput firmware: 0xFD 0 reads / 1 writes the gamepad block, bindings all none
function fakeKeyboard(features = ['gamepad', 'gamepadPlus', 'xinput'], { active = 0 } = {}) {
  const block = new Array(64).fill(0);
  block[8] = 1; block[10] = 0; block[11] = 30; block[13] = 0x40; block[14] = 1; block[15] = 120;   // en, linear, 0.3 / 3.2 / 1.2 mm
  block[18] = 3; block[22] = 0; block[23] = 0; block[24] = 85; block[25] = 85; block[26] = 170; block[27] = 170; block[28] = 255; block[29] = 255;
  const sent = [];
  const t = {
    async query(p) {
      sent.push([...p]);
      const r = new Array(64).fill(0);
      r[0] = p[0]; r[1] = p[1];
      if (p[0] === 0xFD && p[1] === 1) for (let i = 8; i < 31; i++) block[i] = p[i];
      if (p[0] === 0xFD && (p[1] === 0 || p[1] === 1)) { for (let i = 8; i < 31; i++) r[i] = block[i]; r[31] = active; }
      if (p[0] === 0xFD && p[1] === 3) r[3] = Math.max(0, Math.min(56, 128 - p[2]));
      return r;
    },
  };
  const k = new Keyboard(t);
  k.info = { custom: true, model: 'max68he' };
  k.getCaps = async () => ({ features });
  return { k, sent, block };
}

test('CAPS word 4 bit 13 = xinput', () => {
  const r = new Array(64).fill(0);
  r[0] = 0xF8; r[37] = 0x80 | 0x20;
  assert.ok(P.parseCaps(r).features.includes('xinput'));
  r[37] = 0x80;
  assert.ok(!P.parseCaps(r).features.includes('xinput'));
});

test('gamepad block: output at [30], the mode in use at [31], outputType kept', () => {
  assert.deepStrictEqual(P.GAMEPAD_OUTPUTS, ['hid', 'xinput', 'off']);
  const base = { curve: 'linear', deadzoneMm: 0.3, fullMm: 3.2, buttonMm: 1.2 };
  assert.equal(P.gamepadSetPacket(base)[30], 0, 'no output given = hid (what older drivers wrote)');
  assert.equal(P.gamepadSetPacket({ ...base, output: 'xinput' })[30], 1);
  assert.equal(P.gamepadSetPacket({ ...base, output: 'off' })[30], 2);
  assert.equal(P.gamepadSetPacket({ ...base, output: 'off', outputType: 0, activeOutput: 'xinput', xinputFellBack: true })[31], 0,
    'the read-only fields are never written');
  assert.throws(() => P.gamepadSetPacket({ ...base, output: 'xbox' }));
  const r = new Array(64).fill(0);
  r[0] = 0xFD; r[11] = 30; r[13] = 0x40; r[14] = 1; r[15] = 120;
  r[30] = 1; r[31] = 1;
  let g = P.parseGamepad(r);
  assert.deepStrictEqual([g.output, g.outputType, g.activeOutput, g.xinputFellBack], ['xinput', 1, 'xinput', false]);
  r[31] = 0x80;
  g = P.parseGamepad(r);
  assert.deepStrictEqual([g.output, g.activeOutput, g.xinputFellBack], ['xinput', 'hid', true], 'fell back: stored xinput, in use hid');
  r[30] = 9; r[31] = 0;
  assert.equal(P.parseGamepad(r).output, 'hid', 'unknown = hid');
});

test('setBoardGamepad: output only to firmware with xinput, says when the keyboard reconnects', async () => {
  const old = fakeKeyboard(['gamepad', 'gamepadPlus']);
  await assert.rejects(old.k.setBoardGamepad({ output: 'xinput' }), /newer open firmware \(feature "xinput"\)/);
  await assert.rejects(old.k.setBoardGamepad({ output: 'off' }), /xinput/);
  assert.ok(!old.sent.some((p) => p[0] === 0xFD && p[1] === 1), 'nothing written');
  const plain = await old.k.setBoardGamepad({ enabled: true });
  assert.equal(plain.output, 'hid');
  assert.equal(plain.reconnects, undefined);

  const f = fakeKeyboard();
  await assert.rejects(f.k.setBoardGamepad({ output: 'xbox' }), /output is hid, xinput, off/);
  const r = await f.k.setBoardGamepad({ output: 'xinput' });
  assert.equal(f.block[30], 1, 'written at [30]');
  assert.equal(r.output, 'xinput');
  assert.equal(r.reconnects, true);
  assert.equal(f.block[11], 30, 'the other settings kept');
  const again = await f.k.setBoardGamepad({ output: 'xinput', antiDeadzone: 10 });
  assert.equal(again.reconnects, undefined, 'same mode: no reconnect');
  const back = await f.k.setBoardGamepad({ output: 'hid' });
  assert.equal(f.block[30], 0);
  assert.equal(back.reconnects, true);
});


test('MCP: set_board_gamepad takes output, the reply says it reconnects', async () => {
  const { createMcpServer } = require('../src/mcp');
  const f = fakeKeyboard();
  const s = createMcpServer({ conn: { run: (fn) => fn(), get: async () => f.k } });
  const t = s._registeredTools;
  assert.ok(t.set_board_gamepad && t.get_board_gamepad);
  assert.match(t.get_board_gamepad.description, /USB gamepad mode/);
  const res = await t.set_board_gamepad.handler({ output: 'xinput' });
  assert.ok(!res.isError, res.content[0].text);
  const out = JSON.parse(res.content[0].text);
  assert.equal(out.output, 'xinput');
  assert.equal(out.reconnects, true);
  assert.equal(f.block[30], 1);
});

test('kbcode: kb.gamepadMode({ output }) from the gamepad folder, written only when it differs', async () => {
  const K = require('../src/kbcode');
  const call = R.kbcodeCalls().find((c) => c.name === 'gamepadMode');
  assert.ok(call && call.feature === 'gamepad' && call.needs === 'xinput');
  const STATE = { model: 'max68he', open: true, features: ['gamepad', 'gamepadPlus', 'xinput'], hostApi: 4, profile: 0, unitMm: 0.005 };
  const compile = (code, state = STATE) => C.compile(code, { state, run: K.runScript });
  const r = await compile("kb.gamepadMode({ output: 'xinput' });");
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.plan.gamepadMode, { output: 'xinput' });
  assert.deepStrictEqual(C.diff(r.plan, { gamepadMode: { output: 'xinput' } }, STATE).writes.gamepadMode, undefined, 'already xinput');
  assert.deepStrictEqual(C.diff(r.plan, { gamepadMode: { output: 'hid' } }, STATE).writes.gamepadMode, { output: 'xinput' });
  const errs = async (code, state) => (await compile(code, state)).errors.map((e) => e.message).join(' | ');
  assert.match(await errs("kb.gamepadMode({ output: 'xbox' })"), /output is hid, xinput, off/);
  assert.match(await errs("kb.gamepadMode({ mode: 'hid' })"), /unknown USB gamepad mode setting "mode"/);
  assert.match(await errs("kb.gamepadMode({ output: 'off' })", { ...STATE, features: ['gamepad'] }), /feature "xinput"/);
  assert.match(await errs("kb.gamepadMode({ output: 'off' })", { ...STATE, open: false }), /needs the open firmware/);
  const f = fakeKeyboard();
  assert.deepStrictEqual(await call.read(f.k), { output: 'hid' });
  await call.write(f.k, { output: 'off' });
  assert.equal(f.block[30], 2);
});
