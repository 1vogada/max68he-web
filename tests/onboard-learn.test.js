const test = require('node:test');
const assert = require('node:assert');
const { learnPacket, parseLearn } = require('../src/features/onboard-learn');

test('learn from software: 0xFE 27 [action], start carries the slots one bit each from byte 8', () => {
  const p = learnPacket('start', [0, 9, 127]);
  assert.deepStrictEqual(p.slice(0, 3), [0xfe, 27, 1]);
  assert.strictEqual(p[8], 1);
  assert.strictEqual(p[9], 2);
  assert.strictEqual(p[23], 0x80);
  assert.strictEqual(learnPacket('status')[2], 0);
  assert.strictEqual(learnPacket('save')[2], 2);
  assert.strictEqual(learnPacket('cancel')[2], 3);
  assert.ok(learnPacket('save').slice(8).every((b) => b === 0), 'only start sends keys');
});

test('learn from software: the status reply in mm', () => {
  const r = new Array(64).fill(0);
  r[8] = 3; r[9] = 4; r[10] = 100; r[11] = 0; r[12] = 70; r[13] = 0; r[14] = 2; r[15] = 0; r[16] = 3;
  assert.deepStrictEqual(parseLearn(r), { phase: 'learn', presses: 4, pressesNeeded: 3, keys: 2, lightestMm: 1, proposalMm: 0.7, lastResult: 'none' });
  const none = new Array(64).fill(0);
  none[10] = 0xff; none[11] = 0xff; none[15] = 1;
  const v = parseLearn(none);
  assert.strictEqual(v.phase, 'off');
  assert.strictEqual(v.lightestMm, null);
  assert.strictEqual(v.proposalMm, null);
  assert.strictEqual(v.lastResult, 'saved');
});
