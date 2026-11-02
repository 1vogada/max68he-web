// kbcode's kb.<name>() calls come from the registry (src/features/index.js kbcodeCalls): a schema block marked
// "generate": true gets one for free (kb.onboard, tests/feature-from-schema.test.js kb.glowTimer), a feature
// folder can declare its own (kbcode.calls: { name, label, needs?, check?, read, write }); the API's own names
// can't be taken.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../src/features');
const C = require('../src/kbcode-core');
const K = require('../src/kbcode');
const { Keyboard } = require('../src/keyboard');

test('the shipped calls: kb.onboard from the schema block "onboard" (schema:firmware)', () => {
  const calls = R.kbcodeCalls();
  const ob = calls.find((c) => c.name === 'onboard');
  assert.ok(ob, 'kb.onboard is a registry call');
  assert.equal(ob.feature, 'schema:firmware');
  assert.equal(ob.needs, 'indicators');
  assert.ok(C.metaFor(null).calls.includes('onboard'));
  assert.deepEqual(C.kbcodeCalls().map((c) => c.name), calls.map((c) => c.name));
  const dts = require('fs').readFileSync(require('path').join(__dirname, '..', 'docs', 'kb.d.ts'), 'utf8');
  for (const c of calls) assert.ok(dts.includes(`${c.name}(o: {`), `docs/kb.d.ts documents kb.${c.name}()`);
});

test('two features giving the same kb call is an error', () => {
  const one = { id: 'a', kbcode: { calls: [{ name: 'demo', label: 'Demo', read: () => ({}), write: () => {} }] } };
  assert.throws(() => R.kbcodeCalls([one, { ...one, id: 'b' }]), /feature b: kbcode call kb\.demo is already defined/);
  assert.throws(() => R.kbcodeCalls([{ id: 'c', kbcode: { calls: [{ name: 'x', label: 'X' }] } }]), /needs read and write/);
});

test('a feature folder\'s own call: check, compare, apply through its read / write', async () => {
  const store = { level: 2 };
  R.register({ id: 'demo-calls', kbcode: { calls: [{
    name: 'demoLevel', label: 'Demo level', needs: 'demo',
    check: (v) => {
      if (!Number.isInteger(v.level) || v.level < 0 || v.level > 9) throw new Error('level is 0..9');
      return { level: v.level };
    },
    read: async () => ({ ...store }),
    write: async (k, changes) => { Object.assign(store, changes); },
  }] } });
  const k = new Keyboard({ query: async (p) => [...p] });
  k.info = { custom: true, model: 'max68he', unitMm: 0.005 };
  k.getCaps = async () => ({ features: ['demo'], api: 4 });
  k.getProfile = async () => 0;
  const r = await K.check('kb.demoLevel({ level: 5 });', { keyboard: k });
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.deepEqual(r.summary, ['Demo level: level 5 (was 2)']);
  assert.match((await K.check('kb.demoLevel({ level: 12 });', { keyboard: k })).errors[0].message, /level is 0..9/);
  assert.ok((await K.apply(k, 'kb.demoLevel({ level: 5 });')).ok);
  assert.equal(store.level, 5);
  assert.equal((await K.check('kb.demoLevel({ level: 5 });', { keyboard: k })).changes, 0);
  k.getCaps = async () => ({ features: [], api: 4 });
  assert.match((await K.check('kb.demoLevel({ level: 1 });', { keyboard: k })).errors[0].message, /Demo level: needs a newer open firmware \(feature "demo"\)/);
});

// docs/kb.d.ts: an interface's member names (the lines "  name(" / "  readonly name:" at its top level)
function documented(iface) {
  const dts = require('fs').readFileSync(require('path').join(__dirname, '..', 'docs', 'kb.d.ts'), 'utf8');
  const start = dts.search(new RegExp(`^interface ${iface}\\b`, 'm'));
  const body = dts.slice(start, dts.indexOf('\n}', start));
  return [...new Set([...body.matchAll(/^ {2}(?:readonly )?([A-Za-z]\w*)\s*[(:?<]/gm)].map((m) => m[1]))];
}

test('every documented kb call and key setter comes from a feature folder or the schema (the engine has only its core)', async () => {
  const API = require('../src/kbcode-api');
  const parts = R.kbcodeParts(), calls = R.kbcodeCalls();
  const from = new Map();             // name -> who gives it
  for (const n of API.CORE_KB) from.set(`kb.${n}`, 'engine');
  for (const n of API.CORE_KEY) from.set(`key.${n}`, 'engine');
  for (const p of parts) {
    assert.ok(p.feature && !p.feature.startsWith('schema:') ? require('fs').existsSync(require('path').join(__dirname, '..', 'src', 'features', p.feature)) : true,
      `part ${p.name} comes from a feature folder`);
    const n = C.partNames(p);
    for (const k of n.kb) { assert.ok(!from.has(`kb.${k}`), `kb.${k} given twice`); from.set(`kb.${k}`, p.feature); }
    for (const k of n.key) { assert.ok(!from.has(`key.${k}`), `key.${k} given twice`); from.set(`key.${k}`, p.feature); }
  }
  for (const c of calls) from.set(`kb.${c.name}`, c.feature);
  for (const n of documented('KB')) assert.ok(from.has(`kb.${n}`), `kb.${n} (docs/kb.d.ts) comes from a feature folder, the schema or the engine core`);
  for (const n of documented('KeyGroup')) assert.ok(from.has(`key.${n}`), `key.${n}() (docs/kb.d.ts) comes from a feature folder or the engine core`);
  // the engine itself keeps only its core: nothing documented beyond it is given by kbcode-api.js / kbcode-core.js
  const engine = [...from].filter(([, who]) => who === 'engine').map(([n]) => n);
  assert.deepStrictEqual(engine.sort(), [...API.CORE_KB.map((n) => `kb.${n}`), ...API.CORE_KEY.map((n) => `key.${n}`)].sort());
  for (const n of ['lighting', 'mode', 'macro', 'onKeyboard', 'actuation', 'remap', 'modTap', 'when']) {
    assert.ok(!require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'kbcode-api.js'), 'utf8').includes(`${n}(`), `kbcode-api.js has no ${n}()`);
  }
  // and the sandbox's kb / key group have exactly these names
  const r = await K.check('console.log(Object.keys(kb).join(","), Object.keys(kb.key("A")).join(","));', { noKeyboard: 'test' });
  const [kbNames, keyNames] = r.logs[0].text.split(' ').map((s) => s.split(','));
  assert.deepStrictEqual(kbNames.sort(), [...from.keys()].filter((n) => n.startsWith('kb.')).map((n) => n.slice(3)).sort());
  assert.deepStrictEqual(keyNames.sort(), [...from.keys()].filter((n) => n.startsWith('key.')).map((n) => n.slice(4)).sort());
});

test('a new feature\'s kbcode call lives only in its folder: an API part with its own member, check, compare and write', async () => {
  const store = { glow: 1 };
  R.register({ id: 'demo-part', kbcode: { calls: [{
    name: 'demoGlow', sections: ['demoGlow'],
    api: function (H) { return { kb: { demoGlow(n) { H.rec('demoGlow', { value: H.clone(n) }); return H.kb; } }, key: (each) => ({ glow(n) { return each('demoKeyGlow', { value: H.clone(n) }); } }) }; },
    keyOps: ['demoKeyGlow'],
    plan: (x) => ({ ops: {
      demoGlow(o, at) { if (!Number.isInteger(o.value) || o.value < 0 || o.value > 3) x.err(at, 'glow is 0..3'); else x.plan.demoGlow = { glow: o.value }; },
      demoKeyGlow(o) { x.plan.demoGlow = { ...x.plan.demoGlow, keys: o.slots.map(x.keyName) }; },
    } }),
    diff(plan, d) {
      if (!plan.demoGlow?.glow || plan.demoGlow.glow === d.c.demoGlow) return;
      d.writes.demoGlow = plan.demoGlow.glow;
      d.add('options', `Demo glow: ${plan.demoGlow.glow}${d.was(d.c.demoGlow)}`);
    },
    read: async (k, plan, cur) => { if (plan.demoGlow) cur.demoGlow = store.glow; },
    section: 'options',
    write: async (k, w) => { if (!w.demoGlow) return false; store.glow = w.demoGlow; return true; },
  }] } });
  const k = new Keyboard({ query: async (p) => [...p] });
  k.info = { custom: true, model: 'max68he', unitMm: 0.005 };
  k.getCaps = async () => ({ features: [], api: 4 });
  k.getProfile = async () => 0;
  const r = await K.check('kb.demoGlow(2); kb.key("A").glow(1);', { keyboard: k });
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.deepStrictEqual(r.plan.demoGlow, { glow: 2, keys: ['A'] });
  assert.deepStrictEqual(r.summary, ['Demo glow: 2 (was 1)']);
  assert.match((await K.check('kb.demoGlow(7);', { keyboard: k })).errors[0].message, /glow is 0..3/);
  assert.match((await K.check('kb.key("Nope").glow(1);', { keyboard: null })).errors[0].message, /no key named "Nope"/);
  assert.ok((await K.apply(k, 'kb.demoGlow(3);')).ok);
  assert.equal(store.glow, 3);
  assert.equal((await K.check('kb.demoGlow(3);', { keyboard: k })).changes, 0);
  // a plain settings call can't take a part's plan section or member
  assert.throws(() => R.kbcodeCalls([{ id: 'p', kbcode: { calls: [{ name: 'demoGlow', sections: [] }] } }, { id: 'q', kbcode: { calls: [{ name: 'demoGlow', label: 'X', read: () => ({}), write: () => {} }] } }]),
    /feature q: kb\.demoGlow\(\) would replace a part of the kbcode API/);
  assert.throws(() => R.kbcodeParts([{ id: 'm', kbcode: { calls: [{ name: 'x', sections: [], api: { m(H) { return H; } }.m }] } }]), /api is a plain function/);
});

// last: it leaves a bad feature registered in this process
test('a call can\'t take a name the kbcode API already has', () => {
  R.register({ id: 'bad-calls', kbcode: { calls: [{ name: 'lighting', label: 'L', read: () => ({}), write: () => {} }] } });
  assert.throws(() => C.metaFor(null), /feature bad-calls: kb\.lighting\(\) would replace a part of the kbcode API/);
});
