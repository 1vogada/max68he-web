const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TypingLearner } = require('../src/typing-learn');
const { typingLearnRoutes } = require('../src/web/typing-learn-routes');

// a press of `slot` down to `mm` and back, in 0.1 mm steps
function press(l, slot, mm) {
  for (let d = 0; d <= mm + 1e-9; d += 0.1) l.update(slot, d);
  l.update(slot, mm);
  for (let d = mm; d > 0; d -= 0.1) l.update(slot, d);
  l.update(slot, 0);
}

test('learn as you type: a press is its deepest point; brushes under 0.5 mm do not count', () => {
  const l = new TypingLearner();
  press(l, 14, 1.8);
  press(l, 14, 0.4);
  assert.strictEqual(l.presses(14), 1);
  assert.strictEqual(l.lightest(14), 1.8);
  assert.strictEqual(l.learnt(14), null, 'nothing before minPresses');
});

test('learn as you type: percent of a light press (10th percentile), floor, per key', () => {
  const l = new TypingLearner({ minPresses: 10 });
  for (let i = 0; i < 9; i++) press(l, 14, 2.0);
  press(l, 14, 1.0);                       // one light press among heavy ones
  press(l, 9, 1.0);
  assert.strictEqual(l.learnt(14), 0.7, '70 % of the light end (1.0 mm)');
  assert.strictEqual(l.learnt(9), null, 'another key learns on its own');
  for (let i = 0; i < 10; i++) press(l, 4, 0.6);
  assert.strictEqual(l.learnt(4), 0.6, 'never under the floor (0.6 mm)');
  l.configure({ percent: 50, floorMm: 0.2 });
  assert.strictEqual(l.learnt(4), 0.3);
  assert.deepStrictEqual(l.changes({ 14: 0.52, 4: 0.3, 9: 1 }), {}, 'within stepMm: nothing to write');
  assert.deepStrictEqual(l.changes({ 14: 1.2, 4: 0.3 }), { 14: 0.5 });
  const back = TypingLearner.fromJSON(JSON.parse(JSON.stringify(l)));
  assert.strictEqual(back.learnt(14), 0.5, 'samples and settings survive a save');
});

function fakeKeyboard() {
  const sw = Array.from({ length: 128 }, () => ({ actuation: 1.2 }));
  const writes = [];
  return { writes, sw, k: {
    listKeys: async () => [{ slot: 14, name: 'W' }, { slot: 9, name: 'A' }],
    getSwitches: async () => sw,
    setActuations: async (m) => { writes.push(m); for (const [s, v] of Object.entries(m)) sw[s].actuation = v; },
  } };
}

test('POST /api/learn/typing: on / off / status / reset, validation, saved to its file', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tl-')), 'typing-learn.json');
  const fk = fakeKeyboard();
  let streams = 0, stops = 0;
  const httpError = (status, msg) => Object.assign(new Error(msg), { status });
  const tl = typingLearnRoutes({ keyboard: async () => fk.k, httpError, ensureTravel: async () => { streams++; },
    maybeStopTravel: async () => { stops++; }, isFlashing: () => false, file });
  const r = tl.routes['POST /api/learn/typing'];
  let s = await r({});
  assert.strictEqual(s.on, false);
  assert.deepStrictEqual(s.keys.map((x) => x.key), ['W', 'A']);
  s = await r({ action: 'on', percent: 60 });
  assert.strictEqual(s.on, true);
  assert.strictEqual(s.percent, 60);
  assert.strictEqual(streams, 1, 'on starts the travel stream');
  for (let i = 0; i < 15; i++) press(tl, 14, 2.0);
  s = await r({ action: 'status' });
  assert.strictEqual(s.keys[0].presses, 15);
  assert.strictEqual(s.keys[0].learntMm, 1.2);
  assert.strictEqual(s.learningKeys, 1);
  await tl.apply();
  assert.deepStrictEqual(fk.writes, [], '1.2 mm already: nothing written');
  for (let i = 0; i < 15; i++) press(tl, 9, 1.0);
  await tl.apply();
  assert.deepStrictEqual(fk.writes, [{ 9: 0.6 }], 'A: 60 % of 1.0 mm, written by itself, W untouched');
  assert.strictEqual((await r({})).tunedKeys, 1);
  await assert.rejects(r({ action: 'nope' }), /action is/);
  await assert.rejects(r({ percent: 10 }), /percent must be/);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).on, true, 'saved');
  s = await r({ action: 'off' });
  assert.strictEqual(s.on, false);
  assert.strictEqual(stops, 1, 'off lets the stream stop');
  press(tl, 14, 2.0);
  assert.strictEqual((await r({})).keys[0].presses, 15, 'off: presses are not counted');
  s = await r({ action: 'reset' });
  assert.strictEqual(s.keys[0].presses, 0);
});

const { MistakeTracker, keyNameOf } = require('../src/typing-mistakes');

test('mistakes: keys by character (US layout)', () => {
  assert.deepStrictEqual(['a', 'K', ' ', '8', '*', ';', ':', '\n'].map(keyNameOf), ['A', 'K', 'Space', '8', '8', ';', ';', '\n']);
});

test('mistakes: miss / ghost / double / typo from what the keys did; a key moves after 3 of the same', () => {
  const slots = { 8: 49, 9: 55, I: 50, K: 51, L: 57, Space: 41 };
  const press = { 49: [], 55: [], 50: [], 51: [], 57: [] };
  const ctx = { slotOf: (n) => slots[n], presses: (s, a, b) => (press[s] ?? []).filter((p) => p.t1 >= a && p.t0 <= b), actuation: () => 1.2 };
  const m = new MistakeTracker();
  let t = 1000;
  const key = (expected, typed, extra) => { t += 200; if (extra) extra(t); m.addEvents([{ t, expected, typed }], ctx); };
  // missed 8: pressed to 0.9 mm (under its 1.2 actuation), the next key typed instead
  for (let i = 0; i < 3; i++) key('8', '9', (now) => { press[49].push({ t0: now - 60, t1: now - 20, peak: 0.9 }); press[55].push({ t0: now - 30, t1: now, peak: 2.5 }); });
  assert.strictEqual(m.keys.get('8').misses, 3);
  assert.strictEqual(m.offsets.get(49), -0.1, '3 misses: 8 types 0.1 mm earlier');
  // ghost L: aimed at K (3.2 mm), L brushed to 1.3 mm typed
  for (let i = 0; i < 2; i++) key('K', 'L', (now) => { press[51].push({ t0: now - 50, t1: now, peak: 3.2 }); press[57].push({ t0: now - 40, t1: now, peak: 1.3 }); });
  assert.strictEqual(m.keys.get('L').ghosts, 2);
  assert.strictEqual(m.offsets.get(57), undefined, 'not yet: 2 ghosts');
  // a plain typo: I typed for K, K never moved
  key('K', 'I', (now) => { press[50].push({ t0: now - 50, t1: now, peak: 3 }); });
  assert.strictEqual(m.keys.get('K').typos, 1);
  // doubles: the same key again within 80 ms, unwanted, three times, from ONE press that wobbled at the bottom
  press[41] = [];
  for (let i = 0; i < 3; i++) {
    t += 300;
    press[41].push({ t0: t - 40, t1: t + 60, peak: 3.5, rebounds: [{ t: t + 15, rise: 0.12, fall: 0.12 }] });
    m.addEvents([{ t, expected: ' ', typed: ' ' }, { t: t + 30, expected: 'k', typed: ' ' }], ctx);
  }
  assert.strictEqual(m.keys.get('Space').doubles, 3);
  // a key held down (autorepeat) or spammed: a run of more than two is not a bounce
  for (let i = 0; i < 2; i++) {
    t += 300;
    m.addEvents(Array.from({ length: 20 }, (_, j) => ({ t: t + j * 30, expected: j ? 'k' : 't', typed: '-' })), ctx);
  }
  assert.strictEqual(m.keys.get('-')?.doubles ?? 0, 0, 'held "-": no doubles');
  assert.deepStrictEqual(m.patterns().suggestions, [{ key: 'Space', slot: 41, why: 'doubles', count: 3 }], 'Space doubling: a suggestion, nothing changed');
  const p = m.patterns();
  assert.deepStrictEqual(p.pairs[0], { expected: '8', typed: '9', count: 3 });
  assert.strictEqual(p.keys[0].key, '8');
  assert.deepStrictEqual(p.adjusted.map((a) => [a.why, Boolean(a.suggested)]), [['doubles', true], ['misses', false]]);
  assert.strictEqual(m.answer(41, false).key, 'Space');
  assert.deepStrictEqual(m.patterns().suggestions, [], 'dismissed: gone');
  assert.strictEqual(MistakeTracker.fromJSON(JSON.parse(JSON.stringify(m))).offsets.get(49), -0.1, 'survives a save');
});

test('POST /api/learn/typing events: nudges are written, a doubling key is only suggested until accepted', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tl-')), 'typing-learn.json');
  const fk = fakeKeyboard();
  let guard = { windowMs: 0, depthCmm: 80, keys: new Array(16).fill(0) };
  Object.assign(fk.k, { getCaps: async () => ({ features: ['bounceGuard'] }), getBounceGuard: async () => guard,
    setBounceGuard: async (c) => { guard = { ...guard, ...c }; return guard; } });
  const httpError = (status, msg) => Object.assign(new Error(msg), { status });
  const tl = typingLearnRoutes({ keyboard: async () => fk.k, httpError, ensureTravel: async () => {}, isFlashing: () => false, file });
  const r = tl.routes['POST /api/learn/typing'];
  await assert.rejects(r({ action: 'events', events: [] }), /off/);
  await r({ action: 'on' });
  // W (slot 14) pressed to 0.8 mm three times, each time A typed instead
  const now = Date.now();
  const evs = [];
  for (let i = 0; i < 3; i++) {
    const t = now - 5000 + i * 500;
    tl.update(14, 0.4, t - 60); tl.update(14, 0.8, t - 40); tl.update(14, 0, t - 20);
    evs.push({ t, expected: 'w', typed: 'a' });
  }
  // A doubled three times, each from one press that wobbled 0.12 mm at the bottom
  for (let i = 0; i < 3; i++) {
    const t = now - 2000 + i * 300;
    tl.update(9, 0.4, t - 40); tl.update(9, 3.5, t - 20); tl.update(9, 3.38, t + 10); tl.update(9, 3.5, t + 20); tl.update(9, 0, t + 60);
    evs.push({ t, expected: 'a', typed: 'a' }, { t: t + 30, expected: 's', typed: 'a' });
  }
  const s = await r({ action: 'events', events: evs });
  assert.strictEqual(s.patterns.keys.find((k) => k.key === 'W').misses, 3);
  await tl.apply();
  assert.deepStrictEqual(fk.writes.at(-1), { 14: 1.1 }, 'W: its 1.2 mm - 0.1 (no learnt value yet: from where it was)');
  assert.strictEqual(guard.windowMs, 0, 'A doubled: nothing written to the bounce guard by itself');
  assert.deepStrictEqual(s.patterns.suggestions.map((x) => x.key), ['A']);
  await assert.rejects(r({ action: 'accept', key: 'Q' }), /no suggestion/);
  const after = await r({ action: 'accept', key: 'a' });
  assert.strictEqual(guard.windowMs, 40, 'accepted: group 1 was off, it gets 40 ms');
  assert.strictEqual(guard.keys[1] & 2, 2, 'A (slot 9) in the bounce guard');
  assert.deepStrictEqual(after.patterns.suggestions, []);
  assert.ok(after.patterns.adjusted[0].accepted);
  await tl.apply();
  assert.strictEqual(fk.writes.length, 1, 'the nudge is written once');
});

test('mistakes: the wrong finger (a neighbour pressed, the right key never moved): a depth suggestion only when they are apart', () => {
  const slots = { K: 51, L: 57, J: 45 };
  const press = { 51: [], 57: [], 45: [] };
  const ctx = { slotOf: (n) => slots[n], presses: (s, a, b) => (press[s] ?? []).filter((p) => p.t1 >= a && p.t0 <= b), actuation: () => 1.2 };
  const m = new MistakeTracker();
  let t = 1000;
  const key = (expected, typed, slot, peak) => { t += 300; press[slot].push({ t0: t - 60, t1: t - 10, peak }); m.addEvents([{ t, expected, typed }], ctx); };
  for (let i = 0; i < 5; i++) key('l', 'l', 57, 3.3);          // real L presses bottom out
  for (let i = 0; i < 4; i++) key('k', 'l', 57, 1.6);          // the ring finger, hesitant
  assert.strictEqual(m.keys.get('L').slips, 4);
  assert.deepStrictEqual(m.patterns().suggestions, [], 'not yet: 4 wrong-finger presses');
  key('k', 'l', 57, 1.6);
  const s = m.patterns().suggestions[0];
  assert.deepStrictEqual([s.key, s.why, s.actuationMm, s.slipMm, s.normalMm], ['L', 'slips', 2.45, 1.6, 3.3], 'between 1.6 and 3.3');
  assert.deepStrictEqual(m.patterns().fingers[0], { meant: 'K', typed: 'L', count: 5 });
  // J's wrong-finger presses are as deep as its real ones: nothing to suggest
  for (let i = 0; i < 5; i++) key('j', 'j', 45, 3.3);
  for (let i = 0; i < 6; i++) key('k', 'j', 45, 3.2);
  assert.strictEqual(m.patterns().suggestions.length, 1);
  assert.strictEqual(m.patterns().keys.find((k) => k.key === 'J').slipsSeparable, false);
  // not a neighbour (A for K): a plain typo
  key('k', 'a', 45, 3);
  assert.strictEqual(m.keys.get('K').typos, 1);
});

test('POST /api/learn/typing accept a wrong-finger suggestion: the key gets the depth and learning never goes under it', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tl-')), 'typing-learn.json');
  const fk = fakeKeyboard();
  const httpError = (status, msg) => Object.assign(new Error(msg), { status });
  const tl = typingLearnRoutes({ keyboard: async () => fk.k, httpError, ensureTravel: async () => {}, isFlashing: () => false, file });
  const r = tl.routes['POST /api/learn/typing'];
  await r({ action: 'on' });
  const now = Date.now(), evs = [];
  const press = (slot, t, peak) => { tl.update(slot, 0.4, t - 60); tl.update(slot, peak, t - 40); tl.update(slot, 0, t - 20); };
  for (let i = 0; i < 5; i++) { const t = now - 20000 + i * 400; press(9, t, 3.3); evs.push({ t, expected: 'a', typed: 'a' }); }
  for (let i = 0; i < 5; i++) { const t = now - 10000 + i * 400; press(9, t, 1.6); evs.push({ t, expected: 's', typed: 'a' }); }
  const s = await r({ action: 'events', events: evs });
  assert.deepStrictEqual(s.patterns.suggestions.map((x) => [x.key, x.why, x.actuationMm]), [['A', 'slips', 2.45]]);
  await tl.apply();
  assert.ok(!fk.writes.some((w) => w[9] === 2.45), 'nothing written before the yes');
  await r({ action: 'accept', key: 'A' });
  assert.deepStrictEqual(fk.writes.at(-1), { 9: 2.45 });
  for (let i = 0; i < 15; i++) press(9, now - 5000 + i * 100, 1.0);   // light presses would learn ~0.7 mm
  await tl.apply();
  assert.strictEqual(fk.sw[9].actuation, 2.45, 'learning keeps A at least at the accepted depth');
});

test('mistakes: two keys in the wrong order are one swap, never a ghost or a nudge', () => {
  const slots = { E: 20, Space: 41 };
  const press = { 20: [], 41: [] };
  const ctx = { slotOf: (n) => slots[n], presses: (s, a, b) => (press[s] ?? []).filter((p) => p.t1 >= a && p.t0 <= b), actuation: () => 2.4 };
  const m = new MistakeTracker();
  let t = 1000;
  for (let i = 0; i < 4; i++) {          // wanted "e ", typed " e": both keys down together, E deeper
    t += 500;
    press[20].push({ t0: t - 80, t1: t + 30, peak: 3.5 }); press[41].push({ t0: t - 60, t1: t + 20, peak: 3.4 });
    m.addEvents([{ t, expected: 'e', typed: ' ' }, { t: t + 40, expected: ' ', typed: 'e' }], ctx);
  }
  const p = m.patterns();
  assert.deepStrictEqual(p.swaps, [{ first: 'E', second: 'Space', count: 4 }]);
  assert.strictEqual(m.keys.get('E').swaps, 4);
  assert.strictEqual(m.keys.get('Space'), undefined, 'Space: no ghost counted');
  assert.strictEqual(m.offsets.size, 0, 'nothing nudged');
  assert.strictEqual(m.errors, 4, 'one mistake per swap');
});
