// Wooting Analog SDK plugin (plugins/analog-sdk): its answer key against the driver. The native plugin's
// own tests (bash plugins/analog-sdk/build.sh, cargo test) read the files checked here, so the Rust code,
// this JS twin and the driver all agree on the usage table, depth -> analog and the bytes on the wire.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const P = require('../src/protocol');
const { command } = require('../src/base/command');
const { PagedTable } = require('../src/base/paged-table');
const schema = require('../src/schema');
const { parseKey } = require('../src/keys');
const { MAX68HE_KEYS } = require('./fixtures/max68he-keys');
const { VID, MODELS } = require('../src/models');
const { loadPlugins } = require('../src/plugins');
const proto = require('../plugins/analog-sdk/protocol');

const DIR = path.join(__dirname, '..', 'plugins', 'analog-sdk');

test('the generated files the Rust tests read are up to date (node plugins/analog-sdk/protocol.js --write)', () => {
  for (const [file, gen] of Object.entries(proto.GENERATED)) {
    assert.equal(fs.readFileSync(path.join(DIR, file), 'utf8'), gen(), `${file} is stale`);
  }
});

test('usage table: every MAX68HE key but Fn, at its factory slot, with its HID usage', () => {
  const want = MAX68HE_KEYS.filter((k) => k.name !== 'Fn').map((k) => {
    const v = parseKey(k.name);
    assert.equal(v[0], 0, `${k.name} is a plain key`);
    return [k.slot, v[2], k.name];
  });
  assert.deepEqual(proto.USAGE_2755, want);
  assert.equal(new Set(proto.USAGE_2755.map((e) => e[0])).size, 67, 'slots unique');
  assert.equal(new Set(proto.USAGE_2755.map((e) => e[1])).size, 67, 'usages unique');
  assert.ok(proto.USAGE_2755.every(([s, u]) => s < P.SLOTS && u > 0 && u < 256));
  const by = Object.fromEntries(proto.USAGE_2755.map(([, u, n]) => [n, u]));
  assert.deepEqual([by.W, by.A, by.S, by.D, by.Space, by.LShift], [0x1a, 0x04, 0x16, 0x07, 0x2c, 0xe1]);
});

test('depth -> analog: 0 below 0.075 mm, linear to full travel, 1 beyond', () => {
  assert.equal(proto.analog(0), 0);
  assert.equal(proto.analog(14), 0);          // 0.07 mm
  assert.equal(proto.analog(15), 0.075 / 3.5); // the firmware's stream threshold
  assert.equal(proto.analog(350), 0.5);       // 1.75 mm
  assert.equal(proto.analog(700), 1);
  assert.equal(proto.analog(900), 1);
  assert.equal(proto.analog(400, 5, 2000), 1); // full travel set to 2 mm
  assert.equal(proto.analog(175, 10), 0.5);    // older stock units
  for (const rev of [0x200, 0x2ff, 0x300, 0x4ff, 0x500, 0x504]) assert.equal(proto.unitUm(rev) / 1000, P.unitMm(rev));
  for (let c = 0; c <= 800; c += 7) {
    const a = proto.analog(c);
    assert.ok(a >= 0 && a <= 1);
    if (c > 15) assert.ok(a >= proto.analog(c - 7), 'never decreases');
  }
});

test('the bytes: the same packets as the driver, the same travel report parse', () => {
  assert.deepEqual(proto.PACKETS.identify(), command('identify').packet());
  assert.deepEqual(proto.PACKETS.travelOn(), command('travelStream').packet({ on: 1 }));
  assert.deepEqual(proto.PACKETS.travelOff(), command('travelStream').packet({ on: 0 }));
  const snap = new PagedTable(schema.table('snapshot'));
  for (const start of [0, 28, 56, 84, 112]) assert.deepEqual(proto.PACKETS.snapshot(start), snap.packet(snap.def.read, { start }));
  for (const r of [[5, 0x1b, 0x2c, 1, 14], [0x1b, 0xbc, 2, 41], [5, 0xa1, 14, 1], [0x1b, 1], [5]]) {
    const a = proto.parseTravel(r), b = P.parseTravel(r);
    assert.deepEqual(a, b, JSON.stringify(r));
  }
  assert.equal(proto.VID, VID);
  const m = MODELS.find((x) => x.key === 'max68he');
  assert.deepEqual([proto.PID_2755, proto.BOARD_2755], [m.pid, m.boardId]);
});

test('the Rust source uses the generated table and the answer-key files', () => {
  const src = (f) => fs.readFileSync(path.join(DIR, 'native', 'src', f), 'utf8');
  assert.match(src('proto.rs'), /include_str!\("\.\.\/\.\.\/test\/vectors\.txt"\)/);
  assert.match(src('proto.rs'), /include_str!\("\.\.\/\.\.\/test\/packets\.txt"\)/);
  assert.match(src('proto.rs'), /pub const THRESHOLD_UM: u32 = 75;/);
  assert.match(src('proto.rs'), /pub const FULL_UM: u32 = 3500;/);
  assert.equal(proto.THRESHOLD_UM, 75);
  assert.equal(proto.FULL_UM, 3500);
  // the lock file it reads and writes is the app's (src/lock.js)
  assert.match(src('lock.rs'), /max68he-keyboard\.lock/);
  assert.match(src('lock.rs'), /MAX68HE_LOCK_FILE/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'lock.js'), 'utf8'), /'max68he-keyboard\.lock'/);
});

test('the app plugin: a gallery entry and a read-only MCP tool', async () => {
  const p = loadPlugins().find((x) => x.id === 'analog-sdk');
  assert.ok(p, 'plugins/analog-sdk is loaded');
  assert.equal(p.name, 'Wooting Analog SDK');
  assert.ok(p.description.length > 40);
  const tools = {};
  p.mcp({ server: { registerTool: (name, def, run) => { tools[name] = { def, run }; } } });
  assert.deepEqual(Object.keys(tools), ['get_analog_sdk_plugin']);
  const out = JSON.parse((await tools.get_analog_sdk_plugin.run({})).content[0].text);
  assert.equal(out.keys.length, 67);
  assert.deepEqual(out.keys.find((k) => k.key === 'W'), { slot: 14, key: 'W', usage: 0x1a });
  assert.equal(out.mapping.fullMm, 3.5);
});

test('install check: finds the DLL in the SDK plugin folder (and both builds at once)', () => {
  const { installStatus } = require('../plugins/analog-sdk');
  const tree = {
    'C:\\PF\\WootingAnalogPlugins': ['max68he', 'wooting-analog-plugin'],
    'C:\\PF\\WootingAnalogPlugins\\max68he': ['max68he_analog_plugin.dll', 'README.md'],
    'C:\\PF\\WootingAnalogPlugins\\wooting-analog-plugin': ['wooting_analog_plugin.dll'],
  };
  const fake = (t, sdk) => ({
    existsSync: (f) => f === sdk,
    readdirSync: (d, o) => {
      if (!t[d]) throw new Error('ENOENT');
      return o?.withFileTypes ? t[d].map((name) => ({ name, isDirectory: () => Boolean(t[`${d}\\${name}`]) })) : t[d];
    },
  });
  const opts = (t, sdk) => ({ fs: fake(t, sdk), path: path.win32, env: { ProgramFiles: 'C:\\PF' }, platform: 'win32' });
  const s = installStatus(opts(tree, 'C:\\PF\\WootingAnalogSDK\\wooting_analog_sdk.dll'));
  assert.deepEqual(s.found, ['C:\\PF\\WootingAnalogPlugins\\max68he\\max68he_analog_plugin.dll']);
  assert.equal(s.installed, true);
  assert.equal(s.twice, false);
  assert.equal(s.sdk, 'C:\\PF\\WootingAnalogSDK\\wooting_analog_sdk.dll');
  const two = { ...tree, 'C:\\PF\\WootingAnalogPlugins\\max68he': ['max68he_analog_plugin.dll', 'max68he_analog_plugin-abi2.dll'] };
  assert.equal(installStatus(opts(two)).twice, true);
  const none = installStatus(opts({}));
  assert.deepEqual([none.installed, none.sdk, none.installTo], [false, null, 'C:\\PF\\WootingAnalogPlugins\\max68he\\max68he_analog_plugin.dll']);
  assert.equal(installStatus({ platform: 'linux' }).checked, false);
});
