// Learn from mistakes, not from bottoming out (docs/learn-mistakes.md): the press curve, and every mistake read
// from it instead of from depth alone.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TypingLearner, crossed } = require('../src/typing-learn');
const { MistakeTracker, near, DECAY_HITS } = require('../src/typing-mistakes');
const { typingLearnRoutes } = require('../src/web/typing-learn-routes');

// a press of `slot` as a travel stream: [mm, ms after t] readings, then back to 0
function stream(l, slot, t, pts) {
  for (const [mm, dt] of pts) l.update(slot, mm, t + dt);
}
const bottomOut = (l, slot, t) => stream(l, slot, t, [[0.4, 0], [2, 10], [3.5, 20], [1, 40], [0, 50]]);

test('press curve: rebounds at the bottom, the time it crossed a depth, bottomed out', () => {
  const l = new TypingLearner();
  for (let i = 0; i < 6; i++) bottomOut(l, 5, i * 100);
  // down to 3.5, up 0.12, down 0.12 again, up 0.02 (noise), release
  stream(l, 5, 1000, [[0.4, 0], [1.2, 8], [3.5, 16], [3.38, 20], [3.5, 24], [3.48, 26], [3.5, 28], [0, 40]]);
  const p = l.pressesNear(5, 1000, 1100)[0];
  assert.strictEqual(p.peak, 3.5);
  assert.deepStrictEqual(p.rebounds.map((r) => [r.rise, r.fall]), [[0.12, 0.12]], 'one rebound; 0.02 mm is noise');
  assert.strictEqual(p.bottomed, true);
  assert.strictEqual(crossed(p, 1.2), 1008);
  assert.strictEqual(crossed(p, 0.8), 1004, 'between two readings');
  assert.strictEqual(crossed(p, 3.6), null);
  assert.strictEqual(l.bottom(5), 3.5);
});

test('depth learner: presses that bottom out learn nothing; light ones still do', () => {
  const l = new TypingLearner({ minPresses: 10 });
  for (let i = 0; i < 30; i++) bottomOut(l, 7, i * 100);
  assert.strictEqual(l.learnt(7), null, 'every press at the bottom: no actuation from depth (it used to be 70 % of 3.5 = 2.45 mm)');
  assert.strictEqual(l.bottomedShare(7), 1);
  const light = new TypingLearner({ minPresses: 10 });
  for (let i = 0; i < 12; i++) stream(light, 8, i * 100, [[0.4, 0], [1.5, 10], [0, 30]]);
  assert.strictEqual(light.learnt(8), 1.05, 'consistently light presses: no bottom, the old rule');
  for (let i = 0; i < 18; i++) bottomOut(light, 8, 5000 + i * 100);
  assert.strictEqual(light.bottomedShare(8), 0.6);
  assert.strictEqual(light.learnt(8), 1.05, 'the light ones count, the bottomed ones do not');
});

// a tracker with keys by name -> slot, their presses and switch settings
function setup(sw = { rtPress: 0.1, rtRelease: 0.1, rapidTrigger: true, actuation: 1.2 }) {
  const slots = { A: 9, S: 10, D: 11, L: 57, K: 51, O: 52, I: 50, T: 30, H: 33, Space: 41 };
  const press = {};
  const ctx = { slotOf: (n) => slots[n], presses: (s, a, b) => (press[s] ?? []).filter((p) => p.t1 >= a && p.t0 <= b),
    actuation: () => sw.actuation, switch: () => sw };
  const add = (key, p) => (press[slots[key]] ??= []).push(p);
  return { m: new MistakeTracker(), ctx, add, slots };
}

test('a wrong key pressed fully is a typo, not a ghost: no nudge when both keys bottom out', () => {
  const { m, ctx, add } = setup();
  let t = 1000;
  for (let i = 0; i < 5; i++) {        // wanted K, typed L: both pressed to the bottom
    t += 400;
    add('K', { t0: t - 60, t1: t + 20, peak: 3.5, bottomed: true }); add('L', { t0: t - 50, t1: t + 20, peak: 3.5, bottomed: true });
    m.addEvents([{ t, expected: 'k', typed: 'l' }], ctx);
  }
  assert.strictEqual(m.keys.get('L')?.ghosts ?? 0, 0);
  assert.strictEqual(m.keys.get('K').typos, 5);
  assert.strictEqual(m.offsets.size, 0, 'nothing nudged (the old rule made L deeper here)');
  // a real brush: L only went to 1.4 mm while K bottomed out, three times -> L deeper
  for (let i = 0; i < 3; i++) {
    t += 400;
    add('K', { t0: t - 60, t1: t + 20, peak: 3.5, bottomed: true }); add('L', { t0: t - 40, t1: t, peak: 1.4 });
    m.addEvents([{ t, expected: 'k', typed: 'l' }], ctx);
  }
  assert.strictEqual(m.keys.get('L').ghosts, 3);
  assert.strictEqual(m.offsets.get(57), 0.1);
  // pressed before the wanted key started: the finger went there first, a typo
  t += 400;
  add('K', { t0: t - 20, t1: t + 20, peak: 3.5 }); add('L', { t0: t - 90, t1: t, peak: 1.4 });
  m.addEvents([{ t, expected: 'k', typed: 'l' }], ctx);
  assert.strictEqual(m.keys.get('L').ghosts, 3);
  assert.ok(near('K', 'I') && near('K', 'O') && near('K', ',') && !near('K', 'P'), 'brushing distance includes one row up / down');
});

test('a graze is not a miss', () => {
  const { m, ctx, add } = setup();
  for (let i = 0; i < 4; i++) {
    const t = 1000 + i * 400;
    add('A', { t0: t - 60, t1: t - 20, peak: 0.5 });                 // under half of 1.2 mm
    m.addEvents([{ t, expected: 'a', typed: 's' }], ctx);
  }
  assert.strictEqual(m.keys.get('A').misses, 0);
  assert.strictEqual(m.offsets.size, 0);
});

test('double: one press with a bottom rebound is a bounce, with an rtRelease to suggest; two presses are a double tap', () => {
  const { m, ctx, add } = setup();
  let t = 1000;
  for (let i = 0; i < 3; i++) {         // D: two presses 50 ms apart, the finger
    t += 500;
    add('D', { t0: t - 30, t1: t + 5, peak: 3.5 }); add('D', { t0: t + 15, t1: t + 70, peak: 3.5 });
    m.addEvents([{ t, expected: 'd', typed: 'd' }, { t: t + 50, expected: 'a', typed: 'd' }], ctx);
  }
  assert.strictEqual(m.keys.get('D').doubles, 0);
  assert.strictEqual(m.keys.get('D').doubleTaps, 3);
  for (let i = 0; i < 3; i++) {         // A: one press, a 0.13 mm rebound re-triggers rapid trigger (0.1 / 0.1)
    t += 500;
    add('A', { t0: t - 30, t1: t + 80, peak: 3.5, rebounds: [{ t: t + 20, rise: 0.13, fall: 0.12 }] });
    m.addEvents([{ t, expected: 'a', typed: 'a' }, { t: t + 40, expected: 's', typed: 'a' }], ctx);
  }
  assert.deepStrictEqual(m.patterns().suggestions, [{ key: 'A', slot: 9, why: 'doubles', count: 3, rtReleaseMm: 0.15, riseMm: 0.13, rtNowMm: 0.1 }]);
  // one press, but the finger came up 0.6 mm: that's a re-press, not a bounce
  for (let i = 0; i < 3; i++) {
    t += 500;
    add('S', { t0: t - 30, t1: t + 80, peak: 3.5, rebounds: [{ t: t + 20, rise: 0.6, fall: 0.6 }] });
    m.addEvents([{ t, expected: 's', typed: 's' }, { t: t + 40, expected: 'a', typed: 's' }], ctx);
  }
  assert.strictEqual(m.keys.get('S').doubles, 0);
  // no travel data at all: it can't tell, so nothing is suggested
  for (let i = 0; i < 3; i++) { t += 500; m.addEvents([{ t, expected: 'k', typed: 'k' }, { t: t + 40, expected: 'l', typed: 'k' }], ctx); }
  assert.strictEqual(m.keys.get('K').doubles, 0);
  assert.strictEqual(m.patterns().suggestions.length, 1);
});

test('lost repeat: one press for "ll", the finger lifted less than rtRelease -> an rtRelease suggestion; no lift is a typo', () => {
  const { m, ctx, add } = setup({ rtPress: 0.1, rtRelease: 0.1, rapidTrigger: true, actuation: 1.2 });
  let t = 1000;
  for (let i = 0; i < 3; i++) {          // "hello" typed "helo": L held through both, came up 0.07 mm between
    t += 1000;
    add('L', { t0: t - 40, t1: t + 150, peak: 3.5, rebounds: [{ t: t + 60, rise: 0.07, fall: 0.07 }] });
    add('O', { t0: t + 80, t1: t + 140, peak: 3.5 });
    m.addEvents([{ t, expected: 'l', typed: 'l' }, { t: t + 120, expected: 'l', typed: 'o' }], ctx);
  }
  assert.strictEqual(m.keys.get('L').repeats, 3);
  assert.deepStrictEqual(m.patterns().suggestions, [{ key: 'L', slot: 57, why: 'repeats', count: 3, rtReleaseMm: 0.05, liftMm: 0.07, rtNowMm: 0.1 }]);
  assert.strictEqual(m.keys.get('O')?.ghosts ?? 0, 0, 'O is not blamed');
  // the finger never came up: a typo
  t += 1000;
  add('K', { t0: t - 40, t1: t + 150, peak: 3.5, rebounds: [] });
  add('I', { t0: t + 80, t1: t + 140, peak: 3.5 });
  m.addEvents([{ t, expected: 'k', typed: 'k' }, { t: t + 120, expected: 'k', typed: 'i' }], ctx);
  assert.strictEqual(m.keys.get('K').repeats, 0);
  assert.strictEqual(m.keys.get('K').typos, 1);
});

test('late swap: the first key started first but actuated later -> its actuation shallower; a finger swap is only counted', () => {
  const { m, ctx, add } = setup();
  let t = 1000;
  for (let i = 0; i < 3; i++) {          // wanted "th", typed "ht": T started 30 ms earlier, slowly
    t += 500;
    add('T', { t0: t - 70, t1: t + 60, peak: 3.5, path: [[t - 70, 0.4], [t - 20, 1.0], [t + 10, 2.0], [t + 30, 3.5]] });
    add('H', { t0: t - 40, t1: t + 40, peak: 3.5, path: [[t - 40, 0.4], [t - 30, 2.5], [t - 20, 3.5]] });
    m.addEvents([{ t, expected: 't', typed: 'h' }, { t: t + 30, expected: 'h', typed: 't' }], ctx);
  }
  assert.strictEqual(m.keys.get('T').lateSwaps, 3);
  assert.strictEqual(m.offsets.get(30), -0.1);
  for (let i = 0; i < 4; i++) {          // H started first: the fingers ran ahead
    t += 500;
    add('T', { t0: t - 30, t1: t + 60, peak: 3.5, path: [[t - 30, 0.4], [t - 20, 3.5]] });
    add('H', { t0: t - 60, t1: t + 40, peak: 3.5, path: [[t - 60, 0.4], [t - 50, 3.5]] });
    m.addEvents([{ t, expected: 't', typed: 'h' }, { t: t + 30, expected: 'h', typed: 't' }], ctx);
  }
  assert.strictEqual(m.keys.get('T').lateSwaps, 3);
  assert.strictEqual(m.keys.get('T').swaps, 7);
});

test('evidence fades: two misses, then DECAY_HITS clean presses, then one more miss changes nothing', () => {
  const { m, ctx, add } = setup();
  let t = 1000;
  const miss = () => { t += 300; add('A', { t0: t - 60, t1: t - 20, peak: 0.9 }); m.addEvents([{ t, expected: 'a', typed: 's' }], ctx); };
  miss(); miss();
  for (let i = 0; i < DECAY_HITS; i++) { t += 200; m.addEvents([{ t, expected: 'a', typed: 'a' }], ctx); }
  miss();
  assert.strictEqual(m.offsets.size, 0);
  miss();
  assert.strictEqual(m.offsets.get(9), -0.1, 'three close together do');
  assert.strictEqual(m.undoLast().why, 'misses');
  assert.strictEqual(m.offsets.size, 0, 'undone');
});

function fakeKeyboard() {
  const sw = Array.from({ length: 128 }, () => ({ actuation: 1.2, rtPress: 0.1, rtRelease: 0.1, rapidTrigger: true }));
  const writes = [], switchWrites = [];
  let guard = { windowMs: 50, depthCmm: 60, keys: new Array(16).fill(0) };
  const k = {
    listKeys: async () => [{ slot: 9, name: 'A' }, { slot: 10, name: 'S' }, { slot: 57, name: 'L' }, { slot: 52, name: 'O' }],
    getSwitches: async () => sw,
    setActuations: async (m) => { writes.push(m); for (const [s, v] of Object.entries(m)) sw[s].actuation = v; },
    setSwitch: async (s, v) => { switchWrites.push([s, v]); Object.assign(sw[s], v); },
    getCaps: async () => ({ features: ['bounceGuard', 'bounceGuard2'] }),
    getBounceGuard: async () => guard,
    setBounceGuard: async (c) => { guard = { ...guard, ...c }; return guard; },
  };
  return { k, sw, writes, switchWrites, guard: () => guard };
}

test('POST /api/learn/typing: accept an rtRelease suggestion, then undo puts back rtRelease, actuation and the guard', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tl-')), 'typing-learn.json');
  const fk = fakeKeyboard();
  const httpError = (status, msg) => Object.assign(new Error(msg), { status });
  const tl = typingLearnRoutes({ keyboard: async () => fk.k, httpError, ensureTravel: async () => {}, isFlashing: () => false, file });
  const r = tl.routes['POST /api/learn/typing'];
  await r({ action: 'on' });
  const now = Date.now(), evs = [];
  // L: "ll" lost three times (one press, lifted 0.07 mm between)
  for (let i = 0; i < 3; i++) {
    const t = now - 30000 + i * 1000;
    stream(tl, 57, t, [[0.4, -40], [3.5, -20], [3.43, 60], [3.5, 70], [0, 150]]);
    stream(tl, 52, t, [[0.4, 80], [3.5, 100], [0, 140]]);
    evs.push({ t, expected: 'l', typed: 'l' }, { t: t + 120, expected: 'l', typed: 'o' });
  }
  // A: missed three times (pressed to 0.9 mm)
  for (let i = 0; i < 3; i++) {
    const t = now - 20000 + i * 500;
    stream(tl, 9, t, [[0.4, -60], [0.9, -40], [0, -20]]);
    evs.push({ t, expected: 'a', typed: 's' });
  }
  // S: bounced three times (one press, a 0.13 mm rebound)
  for (let i = 0; i < 3; i++) {
    const t = now - 10000 + i * 500;
    stream(tl, 10, t, [[0.4, -40], [3.5, -20], [3.37, 15], [3.5, 25], [0, 70]]);
    evs.push({ t, expected: 's', typed: 's' }, { t: t + 40, expected: 'a', typed: 's' });
  }
  let s = await r({ action: 'events', events: evs });
  const sug = Object.fromEntries(s.patterns.suggestions.map((x) => [x.key, x]));
  assert.strictEqual(sug.L.why, 'repeats');
  assert.strictEqual(sug.L.rtReleaseMm, 0.05);
  assert.strictEqual(sug.S.why, 'doubles');
  assert.strictEqual(sug.S.rtReleaseMm, 0.15);
  assert.deepStrictEqual(fk.switchWrites, [], 'nothing written before a yes');
  await tl.apply();
  assert.deepStrictEqual(fk.writes, [{ 9: 1.1 }], 'A: the miss nudge, automatic (learn-as-you-type is on)');
  await r({ action: 'accept', key: 'L' });
  assert.deepStrictEqual(fk.switchWrites.at(-1), [57, { rtRelease: 0.05 }]);
  await r({ action: 'accept', key: 'S', fix: 'rt' });
  assert.deepStrictEqual(fk.switchWrites.at(-1), [10, { rtRelease: 0.15 }]);
  assert.strictEqual(fk.guard().keys[1] & 4, 0, 'fix rt: not in the bounce guard');
  await assert.rejects(r({ action: 'accept', key: 'Q' }), /no suggestion/);
  // undo L: rtRelease back to 0.1
  await r({ action: 'undo', key: 'L' });
  assert.deepStrictEqual(fk.switchWrites.at(-1), [57, { rtRelease: 0.1 }]);
  // undo A: its actuation back to 1.2 at once
  s = await r({ action: 'undo', key: 'a' });
  assert.deepStrictEqual(fk.writes.at(-1), { 9: 1.2 });
  assert.ok(s.patterns.adjusted.some((a) => a.why === 'undo'));
  await tl.apply();
  assert.strictEqual(fk.sw[9].actuation, 1.2, 'and it stays there');
  await assert.rejects(r({ action: 'undo', key: 'A' }), /nothing to undo/);
  await assert.rejects(r({ action: 'undo' }), /nothing to undo/);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(saved.rtBefore, { 10: 0.1 }, 'S still changed, its old rtRelease kept for an undo');
});

test('POST /api/learn/typing: a key put in the bounce guard by an accept leaves it on undo', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tl-')), 'typing-learn.json');
  const fk = fakeKeyboard();
  const httpError = (status, msg) => Object.assign(new Error(msg), { status });
  const tl = typingLearnRoutes({ keyboard: async () => fk.k, httpError, ensureTravel: async () => {}, isFlashing: () => false, file });
  const r = tl.routes['POST /api/learn/typing'];
  await r({ action: 'on' });
  const now = Date.now(), evs = [];
  for (let i = 0; i < 3; i++) {
    const t = now - 10000 + i * 500;
    stream(tl, 10, t, [[0.4, -40], [3.5, -20], [3.37, 15], [3.5, 25], [0, 70]]);
    evs.push({ t, expected: 's', typed: 's' }, { t: t + 40, expected: 'a', typed: 's' });
  }
  await r({ action: 'events', events: evs });
  await r({ action: 'accept', key: 'S', group: 1 });
  assert.strictEqual(fk.guard().keys[1] & 4, 4, 'S (slot 10) in group 1');
  assert.strictEqual(fk.guard().windowMs, 50, 'the group was on: its window kept');
  await r({ action: 'undo', key: 'S' });
  assert.strictEqual(fk.guard().keys[1] & 4, 0, 'out again');
  await assert.rejects(r({ action: 'accept', key: 'S', fix: 'x' }), /no suggestion/);
});
