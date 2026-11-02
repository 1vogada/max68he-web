// The standard libraries go with an upload only when something uses them (src/vm/stdlib/needs.js, withLibs
// need), the native variants on firmware with builtins 42..44, and a write that gives a key a text / macro
// adds the library at once (_ensureLibs).
const test = require('node:test');
const assert = require('node:assert');
const SL = require('../src/vm/stdlib');
const N = require('../src/vm/stdlib/needs');
const { compileScript } = require('../src/kbscript');
const { forKeyboard } = require('../src/vm/squeeze');
const methods = require('../src/features/script/methods');

const ALL = ['script', 'barProgram', 'textProgram', 'macroProgram', 'holdBar', 'modeFlash'];
const NATIVE = [...ALL, 'barDraw', 'textStep', 'macroStep'];
const prog = (src) => { const r = compileScript(src, {}); assert.ok(r.ok, JSON.stringify(r.errors)); return forKeyboard(r.bytes, 5); };
const user = prog("({ on }) => { on('press', 'any', (k) => { led(k, 0xff0000); }); }");

test('needs: typeText() / flash() / mode() in the program', () => {
  assert.deepStrictEqual(N.codeNeeds(user), { text: false, macros: false, holdbar: false, holds: false });
  assert.strictEqual(N.codeNeeds(prog("({ on }) => { on('press', 'any', (k) => { typeText(1); }); }")).text, true);
  assert.strictEqual(N.codeNeeds(prog("({ on }) => { on('press', 'any', (k) => { flash(3, 0xff); }); }")).holdbar, true);
  assert.strictEqual(N.codeNeeds(prog("({ on }) => { on('press', 'any', (k) => { setMode(1, 'toggle'); }); }")).holds, true);
  const v = N.valueNeeds([[1, 0, 4, 0], [11, 0, 2, 0], [9, 1, 0, 0]]);
  assert.ok(v.text && v.macros);
  assert.ok(N.ruleNeeds([{ rules: [{ when: 'hold', do: { key: 'A' } }] }]).holds);
  assert.ok(N.ruleNeeds([{ rules: [{ when: 'tap', do: { text: 3 } }] }]).text);
  assert.strictEqual(N.barOn({ holdBar: false, modeFlash: [{ mode: 1, enter: false, leave: false }] }), false);
  assert.strictEqual(N.barOn({ holdBar: true }), true);
  assert.strictEqual(N.barOn(null), true, 'unreadable: on');
});

test('withLibs: only the libraries asked for, any of them stripped again; the native forms are smaller', () => {
  const none = SL.withLibs(user, { features: ALL, need: { text: false, macros: false, holdbar: false } });
  assert.deepStrictEqual(SL.stripLibs(none).libs, [], 'nothing used: the user program alone');
  const text = SL.withLibs(user, { features: ALL, need: { text: true } });
  assert.deepStrictEqual(SL.stripLibs(text).libs, ['text']);
  assert.deepStrictEqual(SL.withLibs([], { features: ALL, need: { macros: true } }).length > 0, true, 'a macro key alone: the library alone');
  for (const f of [ALL, NATIVE]) {
    const all = SL.withLibs(user, { features: f });
    assert.deepStrictEqual(SL.stripLibs(all).libs, ['holdbar', 'text', 'macros']);
    assert.deepStrictEqual(SL.withLibs(all, { features: f, need: { text: true } }), SL.withLibs(user, { features: f, need: { text: true } }), 'a re-link with fewer: the others come off');
  }
  const size = (f, id) => SL.compileLib(SL.variant(SL.LIBS.find((l) => l.id === id), f)).length;
  assert.ok(size(NATIVE, 'text') + size(NATIVE, 'macros') < 1200 && size(NATIVE, 'holdbar') < 650,
    `native: text ${size(NATIVE, 'text')}, macros ${size(NATIVE, 'macros')}, holdbar ${size(NATIVE, 'holdbar')} B`);
  assert.ok(size(NATIVE, 'text') < size(ALL, 'text') / 2 && size(NATIVE, 'macros') < size(ALL, 'macros') / 3);
});

// a keyboard as far as needs.js and _ensureLibs read it
function stub({ values = [], program = [], features = NATIVE, opts = { holdBar: true } } = {}) {
  const k = Object.create(methods);
  const ups = [];
  Object.assign(k, {
    info: { custom: true, model: 'max68he' },
    getCaps: async () => ({ features }),
    getKeymap: async () => values,
    getFnKeymap: async () => [],
    getFirmwareOptions: async () => opts,
    scriptStatus: async () => ({ vm: 5, state: 'running', length: program.length, saved: true, srcLength: 0 }),
    readScript: async () => program,
    uploadScript: async (code, o) => { ups.push({ code, o }); },
  });
  return { k, ups };
}

test('readNeeds: the maps decide; what can\'t be read counts as needed', async () => {
  let { k } = stub({ values: [[11, 0, 0, 0]] });
  assert.deepStrictEqual(await k.libNeeds(user), { text: true, macros: false, holdbar: false });
  ({ k } = stub({ values: [[9, 0, 1, 0]] }));
  assert.deepStrictEqual(await k.libNeeds(user), { text: false, macros: true, holdbar: false });
  ({ k } = stub());
  k.getKeymap = async () => { throw new Error('no'); };
  assert.deepStrictEqual(await k.libNeeds(user), { text: true, macros: true, holdbar: false });
  ({ k } = stub({ features: ['script', 'barProgram'] }));
  assert.deepStrictEqual(await k.libNeeds(prog("({ on }) => { on('press', 'any', (k) => { setMode(1, 'toggle'); }); }")), { text: false, macros: false, holdbar: true },
    'a mode change with the bar on: the bar');
  ({ k } = stub({ features: ['script', 'barProgram'], opts: { holdBar: false, modeFlash: [] } }));
  assert.strictEqual((await k.libNeeds(prog("({ on }) => { on('press', 'any', (k) => { setMode(1, 'toggle'); }); }"))).holdbar, false, 'bar and flashes off: no bar');
});

test('_ensureLibs: a new text key adds the library at once (warm, kept), nothing when it is there', async () => {
  let { k, ups } = stub({ values: [[11, 0, 0, 0]], program: SL.withLibs(user, { features: NATIVE, need: {} }) });
  assert.deepStrictEqual(await k._ensureLibs(), ['text']);
  assert.strictEqual(ups.length, 1);
  assert.ok(ups[0].o.warm && ups[0].o.save && ups[0].o.need.text && !ups[0].o.need.macros);
  assert.deepStrictEqual(Array.from(ups[0].code), Array.from(SL.stripLibs(user).code), 'the same program goes up');
  ({ k, ups } = stub({ values: [[11, 0, 0, 0]], program: SL.withLibs(user, { features: NATIVE, need: { text: true } }) }));
  assert.strictEqual(await k._ensureLibs(), null);
  assert.strictEqual(ups.length, 0, 'it has it: no upload');
  ({ k, ups } = stub({ values: [[9, 0, 0, 0]], program: [] }));
  assert.deepStrictEqual(await k._ensureLibs(), ['macros'], 'no program yet: the library alone');
});
