#!/usr/bin/env node
// npm run new-feature <name> [-- --root <dir>]: a new driver feature, ready to fill in.
// Creates src/features/<name>/index.js (the Feature object), protocol.js (packets), src/schema/<name>.json
// (a schema area with one settings block stub) and tests/<name>.test.js, registers the feature in
// src/features/index.js and the schema area in src/schema/index.js, then prints what is left to do.
// The stub block is a working setting: with the feature registered it already has Keyboard
// get / set methods, REST /api/settings/<id>, MCP get_<id> / set_<id>, a CLI command and kbcode fields.
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const rootAt = args.indexOf('--root');
const ROOT = rootAt >= 0 ? path.resolve(args[rootAt + 1]) : path.join(__dirname, '..');
const name = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--root');

if (!name || !/^[a-z][a-z0-9-]*$/.test(name)) {
  console.error('usage: npm run new-feature <name>   (lower case, a-z 0-9 -, e.g. glow-timer)');
  process.exit(1);
}
const camel = name.replace(/-(\w)/g, (m, c) => c.toUpperCase());
const dir = path.join(ROOT, 'src', 'features', name);
const files = {
  [path.join(dir, 'index.js')]: `// ${name}: <one line: what it does on the keyboard>. Built on the schema area src/schema/${name}.json.
// Settings blocks listed in 'settings' get their plumbing from src/base/feature.js: Keyboard get / set
// methods, REST GET / POST /api/settings/<id>, MCP get_<id> / set_<id>, a CLI command, kbcode fields.
// Add hand-written parts only for real behaviour (see .claude/skills/max68he-app/references/architecture.md).
const { defineFeature } = require('../../base/feature');
const P = require('./protocol');

module.exports = defineFeature({
  id: '${name}',
  needs: ['${camel}'],              // CAPS feature names (src/protocol/core.js HOST_CAPS*)
  protocol: P,                      // re-exported by src/protocol: add it to src/protocol/index.js when it has names
  settings: ['${camel}'],           // schema block ids (src/schema/${name}.json); { block, mcp: false, … } to keep frozen names
  tables: [],                       // schema table ids, or { table, codec } with a record codec
  methods: {},                      // Keyboard methods with real behaviour (this.t is the transport)
  routes: {},                       // 'POST /api/…': async (body, { keyboard, httpError, intIn }) => data
  mcp: () => [],                    // ({ z, OPEN_FW, WRITE_NOTE }) => [{ name, description, input, run(k, args) }]
  cli: [],                          // [{ name, help, run(kb, args, flags, { out, num }) }]
});
`,
  [path.join(dir, 'protocol.js')]: `// ${name} packets that the schema can't describe (pure, no I/O). Schema blocks and tables need nothing here.
module.exports = {};
`,
  [path.join(ROOT, 'src', 'schema', `${name}.json`)]: `${JSON.stringify({
    schema: 1,
    area: name,
    about: `<${name}: what the keyboard stores for it>`,
    blocks: [{
      id: camel, frame: 'host', get: [254, 0xf0], set: [254, 0xf1], base: 8, size: 2, needs: camel,
      help: `<one sentence for the UI and an AI>`,
      note: 'TODO: the real 0xFE sub-commands (the firmware assigns them), then the fields at their byte offsets',
      fields: [
        { name: 'enabled', at: 8, type: 'bool', label: 'On' },
        { name: 'level', at: 9, type: 'u8', min: 0, max: 10, default: 5, label: 'Level' },
      ],
    }],
    tables: [],
  }, null, 2)}\n`,
  [path.join(ROOT, 'tests', `${name}.test.js`)]: `// ${name}: the schema block's bytes and the feature's front ends.
const test = require('node:test');
const assert = require('node:assert');
const feature = require('../src/features/${name}');

test('${name}: the block encodes and decodes at the schema offsets', () => {
  const { block } = feature.settingsBlocks[0];
  const pkt = block.encode({ enabled: true, level: 7 });
  assert.deepEqual(pkt.slice(8, 10), [1, 7]);
  assert.deepEqual(block.decode(pkt), { enabled: true, level: 7 });
  assert.throws(() => block.encode({ level: 11 }), /level is 0..10/);
});

test('${name}: REST, MCP and CLI come from the schema', () => {
  assert.ok(feature.routes['GET /api/settings/${camel}'] && feature.routes['POST /api/settings/${camel}']);
  const z = require('zod').z;
  const names = feature.mcp({ z }).map((t) => t.name);
  assert.ok(names.includes('get_${camel.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}'));
  assert.ok(feature.cli.some((c) => c.name === '${name}'));
});
`,
};

for (const f of Object.keys(files)) if (fs.existsSync(f)) { console.error(`${path.relative(ROOT, f)} exists already`); process.exit(1); }
fs.mkdirSync(dir, { recursive: true });
for (const [f, text] of Object.entries(files)) fs.writeFileSync(f, text);

// register: one line each in the feature list and the schema area list
function insertAfterLast(file, marker, line) {
  const text = fs.readFileSync(file, 'utf8');
  const at = text.lastIndexOf(marker);
  if (at < 0) throw new Error(`${path.relative(ROOT, file)}: no "${marker}" to add after`);
  const end = text.indexOf('\n', at) + 1;
  fs.writeFileSync(file, text.slice(0, end) + line + text.slice(end));
}
insertAfterLast(path.join(ROOT, 'src', 'features', 'index.js'), "  require('./", `  require('./${name}'),\n`);
insertAfterLast(path.join(ROOT, 'src', 'schema', 'index.js'), "  require('./", `  require('./${name}.json'),\n`);

const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');
console.log(`created ${Object.keys(files).map(rel).join(', ')}
registered in src/features/index.js and src/schema/index.js

left to do:
  1. src/schema/${name}.json: the real opcodes / sub-commands and fields (the firmware owns the wire layout;
     copy the area to x68max-firmware/firmware/schema/ too, then npm run sync-schema keeps them equal)
  2. firmware: the CAPS bit '${camel}', a make flag, features.json, the handler (generated from the schema)
  3. npm test (tests/${name}.test.js), then try it: GET /api/settings/${camel}, node src/cli.js ${name}
  4. only for real behaviour: methods / routes / mcp / cli in src/features/${name}/index.js
  5. the web UI gets a settings form from GET /api/schema; a page of its own goes in web/pages/`);
