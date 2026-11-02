// The on-board settings mode and indicator lights (firmware x68max-firmware branch onboard: IND / ONBOARD /
// KEYTEST, CAPS word 4 at [36..37]) reach every front end from one schema block ("onboard", 0xFE 19 / 20,
// "generate": true) with no hand-written plumbing: CAPS parsing, the block's bytes (the firmware's factory
// state), Keyboard methods, REST, MCP (listed from the live server), CLI, kbcode kb.onboard().
const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/protocol');
const R = require('../src/features');
const S = require('../src/schema');
const { SettingsBlock } = require('../src/base/settings-block');
const { Keyboard } = require('../src/keyboard');
const { createMcpServer } = require('../src/mcp');
const C = require('../src/kbcode-core');
const K = require('../src/kbcode');

const DEF = S.block('onboard');
const httpError = (status, msg) => Object.assign(new Error(msg), { status });

// the block as the firmware stores it at first boot: gen_schema.py's factory bytes from fw.factory
function factoryBytes() {
  const out = new Array(DEF.size).fill(0);
  for (const [name, v] of Object.entries(DEF.fw.factory)) {
    const f = DEF.fields.find((x) => x.name === name);
    (Array.isArray(v) ? v : [v]).forEach((b, i) => { out[f.at - DEF.base + i] = b; });
  }
  return out;
}

// a keyboard on the onboard firmware: 0xFE 19 reads / 20 writes the 32 bytes at [8], [2] = 32
function fakeKeyboard(features = ['indicators', 'onboardSettings', 'keyTester']) {
  const block = factoryBytes();
  const sent = [];
  const t = {
    async query(p) {
      sent.push([...p]);
      assert.equal(p[7], P.checksum(p, 7), 'checksummed header');
      const r = new Array(64).fill(0);
      r[0] = p[0]; r[1] = p[1];
      if (p[0] === 0xFE && p[1] === 20) block.splice(0, 32, ...p.slice(8, 40));
      if (p[0] === 0xFE && (p[1] === 19 || p[1] === 20)) { r[2] = 32; r.splice(8, 32, ...block); }
      return r;
    },
  };
  const k = new Keyboard(t);
  k.info = { custom: true, model: 'max68he' };
  k.getCaps = async () => ({ features });
  return { k, sent, block };
}

test('CAPS word 4 ([36..37], bit 15 = present): indicators, onboardSettings, keyTester', () => {
  const r = new Array(64).fill(0);
  r[0] = 0xF8; r[1] = 4; r[10] = 0x00; r[11] = 0x80;
  r[36] = 0x1C; r[37] = 0x80;
  const f = P.parseCaps(r).features;
  assert.ok(['indicators', 'onboardSettings', 'keyTester'].every((x) => f.includes(x)), JSON.stringify(f));
  r[36] = 0x04;
  assert.deepStrictEqual(P.parseCaps(r).features.filter((x) => /indicators|onboard|keyTester/.test(x)), ['indicators']);
  r[37] = 0x00;   // older firmware: the word is not there (bytes as the request sent them)
  assert.ok(!P.parseCaps(r).features.includes('indicators'));
});

test('the block: 32 bytes at [8], the driver defaults are the firmware factory state, offsets inside', () => {
  assert.deepStrictEqual([DEF.get, DEF.set, DEF.base, DEF.size, DEF.needs, DEF.generate], [[254, 19], [254, 20], 8, 32, 'indicators', true]);
  const b = new SettingsBlock(DEF);
  const r = new Array(64).fill(0);
  r.splice(8, 32, ...factoryBytes()); r[2] = 32;
  const v = b.decode(r);
  assert.deepStrictEqual(v, b.defaults(), 'reading a fresh keyboard gives the schema defaults');
  assert.deepStrictEqual([v.settingsMode, v.timeoutS, v.learnPercent, v.chatterMs, v.numLockIndicator, v.okColor], [true, 30, 70, 20, false, [0, 255, 0]]);
  for (const f of DEF.fields) assert.ok(f.at >= 8 && f.at + (f.type === 'rgb' ? 3 : 1) <= 40, f.name);
});

test('Keyboard getOnboard / setOnboard: read-modify-write at the schema offsets, limits, refused without the feature', async () => {
  const { k, block } = fakeKeyboard();
  assert.equal((await k.getOnboard()).timeoutS, 30);
  const after = await k.setOnboard({ numLockIndicator: true, modesColor: [1, 2, 3], timeoutS: 60 });
  assert.deepStrictEqual([after.numLockIndicator, after.modesColor, after.timeoutS, after.learnPercent], [true, [1, 2, 3], 60, 70]);
  assert.deepStrictEqual([block[20 - 8], ...block.slice(13 - 8, 16 - 8), block[9 - 8]], [1, 1, 2, 3, 60]);
  await assert.rejects(k.setOnboard({ timeoutS: 200 }), /timeoutS is 10..120/);
  await assert.rejects(fakeKeyboard([]).k.getOnboard(), /needs a newer open firmware \(feature "indicators"\)/);
});

test('REST and MCP: generated from the schema; the MCP tools are on the live server', async () => {
  const { k } = fakeKeyboard();
  const routes = R.routes({ keyboard: async () => k, httpError });
  assert.ok(routes['GET /api/settings/onboard'] && routes['POST /api/settings/onboard']);
  assert.equal((await routes['POST /api/settings/onboard']({ chatterMs: 12 })).chatterMs, 12);
  await assert.rejects(routes['POST /api/settings/onboard']({ learnPercent: 10 }), (e) => e.status === 400);

  const s = createMcpServer({ conn: { run: (fn) => fn(), get: async () => k } });
  const t = s._registeredTools;
  assert.ok(t.get_onboard && t.set_onboard, 'get_onboard / set_onboard registered');
  assert.match(t.set_onboard.description, /Open firmware only/);
  assert.match(t.set_onboard.description, /Fn\+Enter/);
  const res = await t.set_onboard.handler({ profileColor: [9, 9, 9] });
  assert.ok(!res.isError, res.content[0].text);
  assert.deepStrictEqual(JSON.parse(res.content[0].text).profileColor, [9, 9, 9]);
  const cli = R.cliCommands();
  assert.ok(cli.onboard, 'CLI: onboard [--num-lock-indicator on ...]');
});

test('kbcode: kb.onboard({ ... }) checks by the block, colours by name, writes only what differs', async () => {
  const STATE = { model: 'max68he', open: true, features: ['indicators', 'onboardSettings', 'keyTester', 'optionsLayers'], hostApi: 4, profile: 0, unitMm: 0.005 };
  const compile = (code, state = STATE) => C.compile(code, { state, run: K.runScript });
  const r = await compile("kb.onboard({ numLockIndicator: true, modesColor: 'teal', timeoutS: 60 });");
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.plan.onboard, { numLockIndicator: true, modesColor: [0, 128, 128], timeoutS: 60 });
  const cur = { onboard: { ...new SettingsBlock(DEF).defaults(), timeoutS: 60 } };
  const d = C.diff(r.plan, cur, STATE);
  assert.deepStrictEqual(d.writes.onboard, { numLockIndicator: true, modesColor: [0, 128, 128] }, 'timeoutS is already 60');
  const errs = async (code, state) => (await compile(code, state)).errors.map((e) => e.message).join(' | ');
  assert.match(await errs('kb.onboard({ timeoutS: 5 })'), /timeoutS is 10..120/);
  assert.match(await errs('kb.onboard({ glow: true })'), /unknown on-board setting "glow"/);
  assert.match(await errs("kb.onboard({ okColor: 'nope' })"), /okColor: .*is not a colour/);
  assert.match(await errs('kb.onboard({ numLockIndicator: true })', { ...STATE, features: [] }), /feature "indicators"/);
  assert.match(await errs('kb.onboard({ chatterMs: 9 })', { ...STATE, features: ['indicators'] }), /chatterMs needs a newer open firmware \(feature "keyTester"\)/);
  assert.match(await errs('kb.onboard({ settingsMode: false })', { ...STATE, open: false }), /needs the open firmware/);
});
