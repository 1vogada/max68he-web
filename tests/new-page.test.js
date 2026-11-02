// npm run new-page (scripts/new-page.js): the page skeleton it makes is valid code and registers in the nav
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { main } = require('../scripts/new-page');

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newpage-'));
  fs.mkdirSync(path.join(root, 'web', 'pages'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'web', 'pages', 'index.js'), path.join(root, 'web', 'pages', 'index.js'));
  return root;
}
// runs pages/index.js and a page module against a stand-in App
function run(root, file, App) { vm.runInNewContext(fs.readFileSync(path.join(root, 'web', file), 'utf8'), { window: { App }, App, document: {} }); }

for (const kind of ['page', 'key', 'settings', 'schema']) {
  test(`new-page --kind ${kind}: module and nav entry`, () => {
    const root = tempRoot();
    const r = main(['glow', '--label', 'Glow', '--group', 'Settings', '--kind', kind, '--root', root]);
    const reg = [];
    const App = { page: Object.assign((p) => reg.push(p), { define: (id, Cls) => { App.defined = [id, Cls]; } }) };
    class Page {} App.Page = App.KeyPage = App.SettingsPage = Page;
    run(root, 'pages/index.js', App);
    const e = reg.find((p) => p.id === 'glow');
    assert.ok(e, 'registered');
    assert.strictEqual(e.group, 'Settings');
    if (kind === 'schema') {
      assert.strictEqual(JSON.stringify(e.schema), '{"block":"glow"}');
      assert.deepStrictEqual(r.made, ['web/pages/index.js']);
      return;
    }
    assert.strictEqual(JSON.stringify(e.files), '["pages/glow.css","pages/glow.js"]');
    run(root, 'pages/glow.js', App);
    assert.strictEqual(App.defined[0], 'glow');
    const p = new App.defined[1]();
    assert.match(p.markup(), /data-views="glow"/);
    if (kind === 'key') assert.strictEqual(typeof p.paint, 'function');
    assert.throws(() => main(['glow', '--root', root]), /already/);
  });
}

test('new-page refuses a bad id or kind', () => {
  const root = tempRoot();
  assert.throws(() => main(['Bad Id', '--root', root]), /usage/);
  assert.throws(() => main(['ok', '--kind', 'odd', '--root', root]), /--kind/);
});
