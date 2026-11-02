// Key action rules -> the on-keyboard VM (src/vm/ka-to-vm.js): the real fixtures compile, verify and
// behave like the engine on the reference VM (same semantics as the firmware's script.c).
const test = require('node:test');
const assert = require('node:assert');
const V = require('../src/kbscript-vm');
const { rulesToVm } = require('../src/vm/ka-to-vm');
const { keyTable } = require('../src/kbcode-core');

const T = keyTable('max68he');
const slot = (n) => T.byName.get(String(n).toLowerCase())?.slot;
const fixture = (f) => require(`./fixtures/${f}.json`);

// a keyboard around the VM: keys by name, modes applied from the script's requests like main.c
function sim(table) {
  const r = rulesToVm(table, { keySlot: slot });
  assert.ok(r.ok, `${r.errors.join('; ')}\n${r.source}`);
  const m = new V.Machine(r.bytes);
  assert.ok(m.start(0));
  const io = { travel: new Array(120).fill(0), down: new Set() };
  let now = 0, modes = 0;
  const step = (ms = 1) => {
    for (let i = 0; i < ms; i++) {
      m.process(io, ++now, { modes });
      modes = (((modes | m.rq.on) & ~m.rq.off) ^ m.rq.tog) >>> 0; m.rq.on = m.rq.off = m.rq.tog = 0;
    }
  };
  const key = (n, down) => { const s = m.siteOf(slot(n)); if (down) { io.down.add(s); io.travel[s] = 400; } else { io.down.delete(s); io.travel[s] = 0; } };
  const muted = (n) => m.mute.has(m.siteOf(slot(n)));
  step();                                  // LOAD runs on the first pass
  const active = (u) => m.keyActive(u, now);
  return { r, m, step, key, muted, active, modes: () => modes };
}

test('tilde fixture: claims, tap vs hold, toggle by Fn + LCtrl + B, Fn + Esc types Esc', () => {
  const s = sim(fixture('ka-tilde-mode'));
  assert.ok(s.muted('Esc'), 'mapped keys start muted');
  s.key('Esc', 1); s.step();
  assert.ok(!s.muted('Esc'), 'no mode: Esc is not claimed and types');
  s.key('Esc', 0); s.step();
  s.key('Fn', 1); s.key('LCtrl', 1); s.step(); s.key('B', 1); s.step(); s.key('B', 0); s.key('Fn', 0); s.key('LCtrl', 0); s.step();
  assert.strictEqual(s.modes(), 2, 'Tilde on');
  s.key('Esc', 1); s.step(100); assert.ok(s.muted('Esc'), 'claimed in Tilde');
  s.key('Esc', 0); s.step();
  assert.ok(s.active(0x35), 'a tap types `');
  s.step(30);
  s.key('Esc', 1); s.step(3001);
  assert.strictEqual(s.modes(), 0, 'held 3 s: Tilde off');
  s.key('Esc', 0); s.step();
  assert.ok(!s.active(0x35), 'no ` after a hold');
  s.key('Fn', 1); s.key('LCtrl', 1); s.step(); s.key('B', 1); s.step(); s.key('B', 0); s.key('LCtrl', 0); s.step();
  s.key('Esc', 1); s.step(5);
  assert.ok(s.active(0x29) && s.m.keys.get(0x29) === 0, 'Fn + Esc in Tilde holds Esc');
  s.key('Esc', 0); s.step();
  assert.ok(!s.active(0x29), 'released with the key');
});

test('mouse fixture: Fn + LCtrl + M held 3 s enters, buttons, mouse keys ramp, Esc leaves', () => {
  const s = sim(fixture('ka-mouse-mode'));
  s.key('Fn', 1); s.key('LCtrl', 1); s.step(); s.key('M', 1); s.step(2999);
  assert.strictEqual(s.modes(), 0);
  s.step(2);
  assert.strictEqual(s.modes(), 1, 'Mouse on at 3 s');
  s.key('M', 0); s.key('Fn', 0); s.key('LCtrl', 0); s.step();
  s.key('RShift', 1); s.step(); assert.strictEqual(s.m.mbtn & 1, 1, 'left button');
  s.key('RShift', 0); s.step(); assert.strictEqual(s.m.mbtn & 1, 0);
  s.key('Up', 1);
  let y = 0;
  for (let t = 0; t < 2000; t++) { s.step(); y += s.m.mdy; s.m.mdy = 0; }
  assert.ok(y < -1500 && y > -2400, `moved up ${y} px in 2 s (100 -> 1200 px/s over 1 s)`);
  s.key('Up', 0); s.step(20);
  s.m.mdy = 0; s.step(50); assert.strictEqual(s.m.mdy, 0, 'stops with the key');
  s.key('Esc', 1); s.step(); s.key('Esc', 0); s.step();
  assert.strictEqual(s.modes(), 0, 'Esc leaves');
  s.key('Up', 1); s.step(); assert.ok(!s.muted('Up'), 'outside the mode Up types');
});

test('unsupported outputs are listed and their keys left out; errors name the rule', () => {
  const r = rulesToVm({ maps: [{ key: 'G', rules: [{ when: 'press', do: { glide: [10, 0], ms: 100 } }] },
    { key: 'H', rules: [{ when: 'press', do: { key: 'X' } }] }] }, { keySlot: slot });
  assert.ok(r.ok && r.unsupported.length === 1 && /glide/.test(r.unsupported[0]));
  assert.ok(!r.source.includes(`${slot('G')},`) && r.source.includes(`mute(${slot('H')})`));
  const bad = rulesToVm({ maps: [{ key: 'H', rules: [{ when: 'press', if: { mode: 'Nope' }, do: { key: 'X' } }] }] }, { keySlot: slot });
  assert.ok(!bad.ok && /no mode Nope/.test(bad.errors[0]));
});
