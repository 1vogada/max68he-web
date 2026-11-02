// docs/tutorials/code.md: every ```js block compiles with no errors, both with no keyboard (what the CLI
// and the Code tab do unplugged) and against a keyboard with every feature (so firmware checks run too).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const C = require('../src/kbcode-core');
const K = require('../src/kbcode');

const MD = fs.readFileSync(path.join(__dirname, '..', 'docs', 'tutorials', 'code.md'), 'utf8');
const blocks = [...MD.matchAll(/^```js\r?\n([\s\S]*?)^```/gm)].map((m) => ({ code: m[1], line: MD.slice(0, m.index).split('\n').length }));

const FULL = ['keyActions', 'dksLevels', 'fnLayers', 'textKeys', 'gamepad', 'gamepadPlus', 'sequence', 'sequenceGlide', 'textTyping',
  'compatMode', 'releaseDebounce', 'idleDim', 'optionsLayers', 'fxEffects', 'modeFlash', 'holdBar'];
const STATE = { model: 'max68he', open: true, features: FULL, engine: 7, entries: 16, hostApi: 3, openModes: [0x40, 0x42, 0x46],
  modes: [{ id: 1, name: '' }, { id: 2, name: '' }, { id: 3, name: '' }], profile: 0, unitMm: 0.005 };

test('docs/tutorials/code.md has its examples', () => {
  assert.ok(blocks.length >= 20, `only ${blocks.length} js blocks`);
});

test('every js block in docs/tutorials/code.md compiles with no errors', async () => {
  for (const b of blocks) {
    const where = `code.md block at line ${b.line}`;
    const dry = await K.check(b.code, { noKeyboard: 'tutorial test' });
    assert.deepStrictEqual(dry.errors, [], where);
    assert.ok(dry.ok, where);
    const full = await C.compile(b.code, { state: STATE, run: K.runScript });
    assert.deepStrictEqual(full.errors, [], `${where} (full-featured keyboard)`);
  }
});
