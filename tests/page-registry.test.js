// Web UI page registry (web/page-core.js): nav order, tabs, aliases of merged pages, lazy-load plans
const test = require('node:test');
const assert = require('node:assert');
const { createRegistry } = require('../web/page-core');

function sample() {
  const r = createRegistry();
  r.add({ id: 'quick', group: 'Profiles', label: 'Quick settings' });
  r.add({ id: 'actuation', group: 'Keyboard', label: 'Switches', tab: 'Actuation point', aliases: ['switches'], files: ['pages/switches.js'] });
  r.add({ id: 'rt', parent: 'actuation', label: 'Rapid trigger', files: ['pages/switches.js'] });
  r.add({ id: 'travel', parent: 'actuation', label: 'Live depth', title: 'Analog view', files: ['pages/switches.js', 'pages/travel.js'] });
  r.add({ id: 'analog', group: 'Keyboard', label: 'Gamepad', files: ['gp.js', 'analog.js'] });
  r.add({ id: 'wizard', after: 'actuation', label: 'Key wizard', needs: ['analog'], files: ['analog.js', 'kw.js'] });
  r.add({ id: 'texts', group: 'Keyboard', label: 'Typing', tab: 'Text keys', aliases: ['typing'] });
  r.add({ id: 'macros', parent: 'texts', label: 'Macros' });
  return r;
}

test('nav: groups in order of first use, after places a page behind another', () => {
  const nav = sample().nav().map((g) => [g.group, g.pages.map((p) => p.id)]);
  assert.deepStrictEqual(nav, [['Profiles', ['quick']], ['Keyboard', ['actuation', 'wizard', 'analog', 'texts']]]);
});

test('after takes the group of the page it follows; unknown after goes last', () => {
  const r = sample();
  r.add({ id: 'games', label: 'Games', after: 'travel' });       // a tab id: placed after its nav entry
  r.add({ id: 'lost', label: 'Lost', after: 'nope' });
  assert.strictEqual(r.get('games').group, 'Keyboard');
  const ids = r.nav().flatMap((g) => g.pages.map((p) => p.id));
  assert.deepStrictEqual(ids, ['quick', 'actuation', 'games', 'wizard', 'analog', 'texts', 'lost']);
});

test('tabs: the nav entry first, then its tabs; none for a page without tabs', () => {
  const r = sample();
  assert.deepStrictEqual(r.tabs('rt'), ['actuation', 'rt', 'travel']);
  assert.deepStrictEqual(r.tabs('actuation'), ['actuation', 'rt', 'travel']);
  assert.deepStrictEqual(r.tabs('quick'), []);
  assert.strictEqual(r.get('actuation').tab, 'Actuation point');
  assert.strictEqual(r.get('rt').tab, 'Rapid trigger');
});

test('aliases: an old id lands on the merged page; unknown ids resolve to null', () => {
  const r = sample();
  assert.strictEqual(r.resolve('switches'), 'actuation');
  assert.strictEqual(r.resolve('typing'), 'texts');
  assert.strictEqual(r.resolve('rt'), 'rt');
  assert.strictEqual(r.resolve('nope'), null);
  r.alias('older', 'switches');                                  // chains
  assert.strictEqual(r.resolve('older'), 'actuation');
  assert.strictEqual(r.top('older'), 'actuation');
});

test('titles: own title, else the nav entry\'s', () => {
  const r = sample();
  assert.strictEqual(r.title('rt'), 'Switches');
  assert.strictEqual(r.title('travel'), 'Analog view');
  assert.strictEqual(r.title('macros'), 'Typing');
});

test('plan: needs load first, every file once', () => {
  const r = sample();
  assert.deepStrictEqual(r.plan('wizard'), { pages: ['analog', 'wizard'], files: ['gp.js', 'analog.js', 'kw.js'] });
  assert.deepStrictEqual(r.plan('travel').files, ['pages/switches.js', 'pages/travel.js']);
  assert.deepStrictEqual(r.plan('nope'), { pages: [], files: [] });
});

test('refuses duplicates, a missing parent, and an alias that is a page id', () => {
  const r = sample();
  assert.throws(() => r.add({ id: 'rt' }), /twice/);
  assert.throws(() => r.add({ id: 'switches' }), /twice/);
  assert.throws(() => r.add({ id: 'x', parent: 'none' }), /parent/);
  assert.throws(() => r.alias('quick', 'texts'), /page id/);
  assert.throws(() => r.add({}), /id/);
});

// The real nav (web/pages/index.js), as the page builds it
function realNav() {
  const r = createRegistry();
  const prev = global.window;
  global.window = { App: { page: (p) => r.add(p) } };
  try {
    delete require.cache[require.resolve('../web/pages/index.js')];
    require('../web/pages/index.js');
  } finally { global.window = prev; }
  return r;
}

test('the 2026-12-07 overhaul: Home, then one nav entry per job in three groups, the rest are tabs', () => {
  const nav = realNav().nav().map((g) => [g.group, g.pages.map((p) => p.id)]);
  assert.deepStrictEqual(nav, [
    ['', ['quick']],                                                   // Home, no heading
    ['Customise', ['actuation', 'keymap', 'advanced', 'texts', 'wizard', 'lighting', 'analog']],
    ['Extras', ['stats', 'gamepad-test', 'assistant']],
    ['Keyboard', ['profiles', 'program', 'updates', 'settings']],
  ]);
  // every nav entry has a one-line blurb for the Home map and search
  for (const g of realNav().nav()) for (const p of g.pages) assert.ok(p.blurb, `${p.id}: blurb`);
});

test('every page id from before the regroup still opens a page (App.goto(old id))', () => {
  const r = realNav();
  // ids and aliases as of master e707e3d (before the regroup) -> where they land now
  const OLD = {
    quick: 'quick', profiles: 'profiles', actuation: 'actuation', switches: 'actuation', rt: 'rt', lighting: 'lighting', paint: 'paint',
    keymap: 'keymap', fn: 'fn', layers: 'layers', wizard: 'wizard', advanced: 'advanced', texts: 'texts', typing: 'texts', macros: 'macros',
    sequences: 'sequences', analog: 'analog', travel: 'travel', stats: 'stats', assistant: 'assistant', fwopts: 'fwopts', features: 'features',
    updates: 'updates', settings: 'settings', interface: 'interface',
  };
  for (const [old, now] of Object.entries(OLD)) assert.strictEqual(r.resolve(old), now, old);
  // new names for the same pages
  for (const [alias, now] of Object.entries({ firmware: 'fwopts', update: 'updates', flash: 'updates', effects: 'lighting', remap: 'keymap',
    gamepad: 'analog', calib: 'calibration', reset: 'kb-reset' })) assert.strictEqual(r.resolve(alias), now, alias);
  // ids of the 2026-10-29 nav that became tabs in the 2026-12-07 overhaul, and new names
  for (const [id, top] of Object.entries({ travel: 'actuation', paint: 'lighting', lightlayers: 'lighting',
    gallery: 'updates', features: 'updates', fwopts: 'updates', onboard: 'updates', selftest: 'updates' })) assert.strictEqual(r.top(id), top, id);
  for (const [alias, now] of Object.entries({ home: 'quick', backup: 'profiles', restore: 'profiles', 'my-profiles': 'profiles',
    'per-key': 'paint', 'custom-build': 'features', depth: 'travel', 'gamepad-tester': 'gamepad-test' })) assert.strictEqual(r.resolve(alias), now, alias);
});

test('split pages: tabs where a page was overloaded, the gallery holds the builder', () => {
  const r = realNav();
  assert.deepStrictEqual(r.tabs('actuation'), ['actuation', 'rt', 'travel', 'switch-types', 'learn', 'bounce', 'calibration']);
  assert.deepStrictEqual(r.tabs('stats'), ['stats', 'speed']);
  assert.deepStrictEqual(r.tabs('settings'), ['settings', 'interface', 'ai-key', 'kb-reset']);
  assert.deepStrictEqual(r.tabs('features'), ['updates', 'gallery', 'features', 'fwopts', 'onboard', 'selftest']);
  assert.deepStrictEqual(r.tabs('texts'), ['texts', 'macros', 'sequences']);
  assert.deepStrictEqual(r.tabs('paint'), ['lighting', 'paint', 'lightlayers']);
  assert.deepStrictEqual(r.tabs('analog'), []);   // its own tab row (Setup, Configuration, Gamepad tester)
  // the views Settings' module draws all load it; General is a SchemaPage (no module)
  for (const id of ['calibration', 'speed', 'ai-key', 'kb-reset']) assert.ok(r.plan(id).files.includes('pages/settings.js'), id);
  assert.ok(!r.plan('settings').files.includes('pages/settings.js'), 'General draws itself from the schema');
  // plugins land in Extras (their after:)
  r.add({ id: 'games', label: 'Games', after: 'stats' });
  r.add({ id: 'synth', label: 'Synth', after: 'assistant' });
  assert.strictEqual(r.get('games').group, 'Extras');
  assert.strictEqual(r.get('synth').group, 'Extras');
});

test('schema pages: every block they show is in the driver schema and has its REST route', () => {
  const r = realNav();
  const feats = require('../src/features');
  const routes = new Set(Object.keys(feats.routes({ keyboard: async () => null, httpError: (s, m) => new Error(m) })));
  const all = feats.schemaOf().blocks;
  const pages = r.all().filter((p) => p.schema);
  assert.ok(pages.some((p) => p.id === 'settings') && pages.some((p) => p.id === 'onboard'));
  for (const p of pages) {
    for (const part of p.schema.blocks ?? [p.schema]) {
      const b = all.find((x) => x.id === part.block);
      assert.ok(b, `${p.id}: block ${part.block}`);
      if (part.settings || b.generate) assert.ok(routes.has(`GET /api/settings/${part.block}`), `${p.id}: GET /api/settings/${part.block}`);
      if (!part.readOnly && !part.route && !b.rest) assert.ok(routes.has(`POST /api/settings/${part.block}`), `${p.id}: POST /api/settings/${part.block}`);
    }
  }
});

test('search: finds pages and tabs by name, old name or hint, names first; path says where they are', () => {
  const r = realNav();
  const first = (q) => r.search(q)[0]?.id;
  assert.strictEqual(first('rapid'), 'rt');
  assert.strictEqual(first('macro'), 'macros');
  assert.strictEqual(first('flash'), 'updates');
  assert.strictEqual(first('calib'), 'calibration');
  assert.strictEqual(first('gamepad test'), 'gamepad-test');
  assert.strictEqual(first('backup'), 'profiles');
  assert.strictEqual(first('per-key'), 'paint');
  assert.strictEqual(first('key depth'), 'lighting');            // the Key depth effect
  assert.strictEqual(first('code on keyboard'), 'program');
  assert.strictEqual(first('polling'), 'settings');            // only in the hint
  assert.deepStrictEqual(r.search(''), []);
  assert.deepStrictEqual(r.search('zzzz'), []);
  assert.ok(r.search('a', 3).length <= 3);
  assert.strictEqual(r.path('rt'), 'Switches › Rapid trigger');
  assert.strictEqual(r.path('actuation'), 'Switches › Actuation point');
  assert.strictEqual(r.path('assistant'), 'Assistant');
  assert.strictEqual(r.path('gallery'), 'Firmware › Feature gallery');
});
