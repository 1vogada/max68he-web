// The TEMPORARY self-test: its packets (firmware common/selftest.h) and the runner against a modelled
// keyboard with the user's kind of setup (Mouse mode entered by Fn + LCtrl + M held 3 s, left with Esc,
// arrows move the mouse, Fn + LCtrl + B toggles Tilde, the depth-colour script).
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/features/selftest/protocol');
const { runSelfTest } = require('../src/features/selftest/run');
const V = require('../src/kbscript-vm');

test('packets: SET with slots and depths in centi-mm, 0xFFFF = real; the marker', () => {
  const p = P.selfTestSetPacket([{ slot: 71, mm: 1.25 }, { slot: 8, mm: null }], 300);
  assert.deepEqual(p.slice(0, 3), [0xfe, 18, 1]);
  assert.deepEqual(p.slice(8, 18), [2, 44, 1, 0, 71, 125, 0, 8, 0xff, 0xff]);
  assert.throws(() => P.selfTestSetPacket([]), /1\.\.14/);
  const r = new Array(64).fill(0); r[3] = 0x53; r[4] = 0x54; r[5] = 1;
  assert.ok(P.selfTestMarked(r));
  assert.ok(!P.selfTestMarked(new Array(64).fill(0)), 'older firmware: the options reply has no marker');
  r[8] = 1; r[12] = 1; r[16] = 0xfb; r[17] = 0xff; r[18] = 0xff; r[19] = 0xff; r[29] = 1;
  const rd = P.parseSelfTestRead(r);
  assert.equal(rd.simulating, true); assert.equal(rd.modes, 1); assert.equal(rd.mouse.x, -5); assert.equal(rd.mouse.buttonsSeen, 1);
  const k = new Array(64).fill(0); k[8 + (0x14 >> 3)] = 1 << (0x14 & 7); k[40] = 0x10;
  assert.deepEqual(P.parseSelfTestKeys(k), { usages: [0x14], mods: 0x10 });
});

// a keyboard modelled from the firmware's behaviour, on a virtual clock
function fakeKeyboard({ mouseOn = true, rtKey = false } = {}) {
  const names = { 1: 'Esc', 5: 'LCtrl', 8: 'Q', 40: 'B', 52: 'M', 65: 'Fn', 71: 'RCtrl', 77: 'Left', 89: 'Right' };
  const usage = { 1: 0x29, 5: 0xe0, 8: 0x14, 40: 0x05, 52: 0x10, 65: 0, 71: 0xe4, 77: 0x50, 89: 0x4f };
  const keys = Object.keys(names).map((s) => ({ slot: +s, name: names[s], value: [0, 0, usage[s], 0] }));
  const switches = keys.map((x) => ({ slot: x.slot, actuation: x.name.length === 1 ? 1.7 : 1, release: 0.15, rtPress: 0.06, rtRelease: 0.15,
    rapidTrigger: rtKey && x.name === 'Q', continuousRt: false }));
  const maps = [
    { key: 'Esc', slot: 1, rules: [{ when: 'press', mode: 'press', if: { mode: 'Mouse' }, do: { mode: 'Mouse', action: 'leave' } }] },
    { key: 'B', slot: 40, rules: [{ when: 'press', mode: 'press', if: { held: ['Fn', 'LCtrl'] }, do: { mode: 'Tilde', action: 'toggle' } }] },
    { key: 'M', slot: 52, rules: [{ when: 'hold', ms: 3000, mode: 'press', if: { held: ['Fn', 'LCtrl'] }, do: { mode: 'Mouse', action: 'enter' } }] },
    { key: 'Left', slot: 77, rules: [{ when: 'press', mode: 'while', if: { mode: 'Mouse' }, do: { mouseKeys: 'left' } }] },
    { key: 'Right', slot: 89, rules: [{ when: 'press', mode: 'while', if: { mode: 'Mouse' }, do: { mouseKeys: 'right' } }] },
  ];
  const s = { now: 0, mm: {}, down: {}, since: {}, modes: mouseOn ? 1 : 0, mx: 0, seen: 0 };
  const sw = (slot) => switches.find((x) => x.slot === slot);
  const isDown = (slot) => Boolean(s.down[slot]);
  function update() {
    for (const x of keys) {
      const mm = s.mm[x.slot] ?? 0, was = isDown(x.slot), c = sw(x.slot);
      let d = was;
      if (c.rapidTrigger) {
        s.ref ??= {};
        const ref = s.ref[x.slot] ?? mm;
        if (!was && (mm >= c.actuation && ref < c.actuation || (s.armed?.[x.slot] && mm - ref >= c.rtPress))) d = true;
        else if (was && ref - mm >= c.rtRelease) d = false;
        if (mm <= c.release) d = false;
        s.armed ??= {}; s.armed[x.slot] = mm > c.release && (s.armed[x.slot] || d);
        s.ref[x.slot] = d !== was ? mm : (d ? Math.max(ref, mm) : Math.min(ref, mm));
      } else d = was ? mm > c.release : mm >= c.actuation;
      if (d && !was) {                      // press edges: the rules
        s.since[x.slot] = s.now;
        if (x.slot === 1 && s.modes & 1) s.modes &= ~1;
        if (x.slot === 40 && isDown(65) && isDown(5)) s.modes ^= 2;
        if (x.slot === 52) s.armM = isDown(65) && isDown(5);   // the held keys count when they were down first
      }
      s.down[x.slot] = d;
    }
    if (s.armM && isDown(52) && isDown(65) && isDown(5) && s.now - s.since[52] >= 3000) s.modes |= 1;
  }
  const mods = () => keys.filter((x) => isDown(x.slot) && x.value[2] >= 0xe0 && !maps.some((m) => m.slot === x.slot))
    .reduce((m, x) => m | (1 << (x.value[2] - 0xe0)), 0);
  const k = {
    sleep: async (ms) => {
      for (let t = 0; t < ms; t += 10) {
        s.now += 10; update();
        if (s.modes & 1) s.mx += (isDown(89) ? 3 : 0) - (isDown(77) ? 3 : 0);
      }
    },
    getCaps: async () => ({ features: ['selfTest', 'keyActions', 'script'] }),
    listKeys: async () => keys, getSwitches: async () => switches, getKeyActions: async () => maps,
    getModes: async () => [{ id: 1, name: 'Mouse', active: mouseOn }, { id: 2, name: 'Tilde', active: false }],
    scriptStatus: async () => ({ state: 'running', fault: 0, crc: 1, length: 84, srcLength: 279 }),
    readScriptSource: async () => ({ kind: 'kbcode', text: 'led(k, hsv(240 - d * 240 / 350, 255, 255))' }),
    selfTestClear: async () => { s.mm = {}; update(); },
    selfTestReset: async () => { s.mx = 0; s.seen = 0; },
    selfTestSet: async (list) => { for (const { slot, mm } of list) if (mm === null) delete s.mm[slot]; else s.mm[slot] = mm; update(); },
    selfTestRead: async () => ({ modes: s.modes, mouse: { x: s.mx, y: 0 } }),
    selfTestKeys: async () => ({ mods: mods(), usages: keys.filter((x) => isDown(x.slot) && x.value[2] < 0xe0 && !maps.some((m) => m.slot === x.slot)).map((x) => x.value[2]) }),
    selfTestLed: async (slot) => {
      const d = Math.round((s.mm[slot] ?? 0) * 100) - 1;   // the firmware reads the counts back a little lower
      return { led: 1, shown: 0, script: d > 10 ? V.hsv(240 - Math.trunc(d * 240 / 350), 255, 255) : null };
    },
    state: s,
  };
  return k;
}

test('runner: actuation, mouse mode (found on, left, entered, moved, on again), toggle, script colour, nothing saved changed', async () => {
  const k = fakeKeyboard();
  const steps = [];
  const r = await runSelfTest(k, { sleep: k.sleep, onStep: (x) => steps.push(x.length) });
  const by = Object.fromEntries(r.results.map((x) => [x.id, x]));
  for (const x of r.results) if (x.status === 'fail') console.log(x);
  assert.equal(r.ok, true);
  assert.equal(by.actuation.status, 'pass'); assert.match(by.actuation.name, /RCtrl/);
  assert.equal(by.rapid.status, 'skip', 'no key has rapid trigger');
  assert.equal(by['mode-1'].status, 'pass'); assert.match(by['mode-1'].detail, /Esc leaves Mouse.*enters Mouse.*moves the mouse right.*moves the mouse left.*on again/);
  assert.equal(by['toggle-2'].status, 'pass');
  assert.equal(by.script.status, 'pass'); assert.equal(by.fault.status, 'skip'); assert.equal(by.unchanged.status, 'pass');
  assert.equal(k.state.modes, 1, 'Mouse mode is on again, as it was');
  assert.deepEqual(k.state.mm, {}, 'every simulated key let go');
  assert.ok(steps.length >= 6, 'progress per step');
});

test('runner: mouse mode found off is left off; rapid trigger on a key that has it', async () => {
  const k = fakeKeyboard({ mouseOn: false, rtKey: true });
  const r = await runSelfTest(k, { sleep: k.sleep });
  const by = Object.fromEntries(r.results.map((x) => [x.id, x]));
  for (const x of r.results) if (x.status === 'fail') console.log(x);
  assert.equal(by['mode-1'].status, 'pass'); assert.match(by['mode-1'].detail, /enters Mouse.*Esc leaves Mouse/);
  assert.equal(by.rapid.status, 'pass');
  assert.equal(k.state.modes, 0);
});

test('runner: a firmware without the tool fails at once, touching nothing', async () => {
  const r = await runSelfTest({ getCaps: async () => ({ features: ['script'] }) });
  assert.equal(r.ok, false); assert.match(r.results[0].detail, /no self-test tool/);
});
