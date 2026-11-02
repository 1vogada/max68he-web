#!/usr/bin/env node
// npm run new-page <id> [-- --label "Glow" --group "Keyboard configuration" --kind page|key|settings|schema --after <id>]
// Makes a web UI page: web/pages/<id>.js (a Page subclass with its markup), web/pages/<id>.css, and its
// App.page(...) line in web/pages/index.js (the nav). --kind schema: a page that is only a schema block
// (no module at all). Prints what is left to do. --root <dir>: another checkout (tests).
const fs = require('fs');
const path = require('path');

function args(argv) {
  const o = { kind: 'page' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) o[a.slice(2)] = argv[++i];
    else if (!o.id) o.id = a;
  }
  return o;
}

const BASE = { page: 'Page', key: 'KeyPage', settings: 'SettingsPage' };
const human = (id) => id.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase());

function moduleText({ id, label, kind }) {
  const base = BASE[kind];
  const key = kind === 'key';
  const settings = kind === 'settings';
  return `// ${label}: <say in one line what this page is for>. Registered in pages/index.js (the nav); this
// file loads the first time the page opens. Base classes: web/ui/page.js.
(() => {
  const App = window.App;

  App.page.define('${id}', class extends App.${base} {
    // the panels (data-views="${id}" shows them on this page only); head() puts controls in the title row
    markup() {
      return \`
  <section class="panel" data-views="${id}">
    <h2>${label}</h2>
    <p class="muted small">…</p>${settings ? `
    <form id="${id}-form" autocomplete="off"></form>` : ''}
  </section>\`;
    }

    // once, after the markup is on the page: wire it (this.$ looks inside this page's markup;
    // this.listen / this.every are dropped when the page unmounts)
    bind() {${settings ? `
      // a tracked form: a save bar, Discard puts the state back, leaving asks first
      this.form(this.$('#${id}-form'), {
        fill: (st) => { /* show st.… in the form */ },
        save: async () => { /* await App.api('POST', '/api/…', { … }); */ },
      });
      // or controls generated from a schema block: this.schema('<blockId>', box)` : ''}
    }

    // the keyboard's state (/api/state) arrived or changed
    state(st) {${settings ? '\n      super.state(st);   // refills the forms' : ''}
    }

    show() { /* opened: start streams / timers here */ }
    hide() { /* left: stop them */ }${key ? `

    // the board: draw a key (return true when this page drew it), a click on a key
    paint(slot, el) {
      App.$('.val', el).textContent = '';
      return true;
    }

    keyDown(slot) {
      this.select([slot]);
      return true;
    }

    selection() { /* this.key (one selected key) or this.selected changed */ }` : ''}
  });
})();
`;
}

function main(argv) {
  const o = args(argv);
  if (!o.id || !/^[a-z][a-z0-9-]*$/.test(o.id)) throw new Error('usage: npm run new-page <id> [-- --label "Name" --group "Group" --kind page|key|settings|schema --block <schemaBlock> --after <id>]  (id: lower case, a-z 0-9 -)');
  if (!BASE[o.kind] && o.kind !== 'schema') throw new Error(`--kind is page, key, settings or schema, not ${o.kind}`);
  const root = path.resolve(o.root ?? path.join(__dirname, '..'));
  const pages = path.join(root, 'web', 'pages');
  const index = path.join(pages, 'index.js');
  const label = o.label ?? human(o.id);
  let reg = fs.readFileSync(index, 'utf8');
  if (new RegExp(`id: '${o.id}'`).test(reg)) throw new Error(`a page "${o.id}" is already in web/pages/index.js`);
  const made = [];
  const files = [];
  if (o.kind !== 'schema') {
    const js = path.join(pages, `${o.id}.js`), css = path.join(pages, `${o.id}.css`);
    if (fs.existsSync(js)) throw new Error(`${path.relative(root, js)} exists already`);
    fs.writeFileSync(js, moduleText({ id: o.id, label, kind: o.kind }));
    fs.writeFileSync(css, `/* ${label} page: styles only this page uses (loaded with it). Colours: the tokens on :root (style.css), light and dark. */\n`);
    made.push(js, css);
    files.push(`pages/${o.id}.css`, `pages/${o.id}.js`);
  }
  const fields = [`id: '${o.id}'`, o.after ? `after: '${o.after}'` : `group: '${o.group ?? 'Tools'}'`, `label: '${label.replace(/'/g, "\\'")}'`, "icon: '•'",
    ...(o.kind === 'key' ? ["selects: 'one'"] : ['board: false']),
    ...(o.kind === 'schema' ? [`schema: { block: '${o.block ?? o.id}' }`] : [`files: [${files.map((f) => `'${f}'`).join(', ')}]`]),
    "hint: '<one sentence under the title: what to do on this page>'"];
  const line = `  page({ ${fields.join(', ')} });\n`;
  const end = reg.lastIndexOf('})();');
  reg = `${reg.slice(0, end)}${line}${reg.slice(end)}`;
  fs.writeFileSync(index, reg);
  made.push(index);
  return { made: made.map((f) => path.relative(root, f).replace(/\\/g, '/')), line: line.trim(), kind: o.kind, id: o.id };
}

if (require.main === module) {
  try {
    const r = main(process.argv.slice(2));
    console.log(`made / changed:\n${r.made.map((f) => `  ${f}`).join('\n')}\n`);
    console.log(`left to do:
  1. web/pages/index.js: the new line is at the end (${r.line.slice(0, 60)}…): move it where the page
     belongs in the nav, set its icon and hint.${r.kind === 'schema' ? `
  2. The schema block '${r.id}' (src/schema/*.json) needs a label on each field to show, "needs" for its
     CAPS feature and "rest" for the route that saves it. Nothing else to write.` : `
  2. web/pages/${r.id}.js: the markup and what the page does (the comments say where).
  3. Talks to the keyboard? Add the route on the driver side (src/features/<name>/, docs/REFACTOR.md).`}
  ${r.kind === 'schema' ? 3 : 4}. Check it in the browser: light and dark, phone width; npm test.`);
  } catch (e) { console.error(e.message); process.exit(1); }
}

module.exports = { main, moduleText };
