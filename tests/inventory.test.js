// The max68he-app skill's inventory script lists pages, REST routes, MCP tools and CLI commands from the live
// registries, so its counts match what the app really registers (it under-counted with static regexes after
// the refactor). The skill folder is private: the public snapshot has no script, and the test skips there.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const SCRIPT = path.join(__dirname, '..', '.claude', 'skills', 'max68he-app', 'scripts', 'inventory.js');
const run = (...sections) => cp.execFileSync(process.execPath, [SCRIPT, ...sections], { cwd: os.tmpdir(), encoding: 'utf8' });
const section = (out, name) => {
  const m = new RegExp(`^## ${name} \\((\\d+)\\)\\n([\\s\\S]*?)(?=\\n## |(?![\\s\\S]))`, 'm').exec(out);
  assert.ok(m, `section ${name}`);
  return { count: Number(m[1]), lines: m[2].split('\n').filter(Boolean) };
};

test('inventory: MCP tools, routes and CLI commands come from the live registries', { skip: !fs.existsSync(SCRIPT) && 'no skill folder (public snapshot)' }, () => {
  const out = run('mcp', 'routes', 'cli', 'pages');
  const { createMcpServer } = require('../src/mcp');
  const s = createMcpServer({ conn: { run: async () => {}, get: async () => { throw new Error('no keyboard'); } } });
  const live = Object.keys(s._registeredTools);
  const mcp = section(out, 'mcp');
  assert.strictEqual(mcp.count, live.length, 'every registered MCP tool, no more');
  for (const n of live) assert.ok(mcp.lines.some((l) => l.startsWith(`${n} `)), `${n} listed`);
  assert.ok(mcp.lines.some((l) => /^get_onboard\s+schema:firmware/.test(l)), 'schema-generated tools with their owner');
  assert.ok(mcp.lines.some((l) => /^run_kb_code\s+mcp-kbcode/.test(l)));

  const { ROUTES } = require('../src/web/server');
  const routes = section(out, 'routes');
  for (const r of Object.keys(ROUTES)) assert.ok(routes.lines.includes(r), `${r} listed`);
  assert.ok(routes.lines.includes('GET /api/travel  (SSE stream)'));
  assert.strictEqual(routes.count, Object.keys(ROUTES).length + 2);

  const cmds = require('../src/features').cliCommands();
  const cli = section(out, 'cli');
  for (const c of Object.values(cmds)) assert.ok(cli.lines.some((l) => l.startsWith(c.name)), `${c.name} listed`);
  assert.ok(cli.lines.some((l) => l.startsWith('kbcode')), 'commands src/cli.js handles itself');

  const pages = section(out, 'pages');
  for (const id of ['quick', 'actuation', 'wizard', 'updates', 'settings']) assert.ok(pages.lines.some((l) => l.includes(` ${id} `)), `page ${id}`);
  assert.ok(pages.lines.some((l) => /updates .*tabs: .*gallery.*onboard/.test(l)), 'tabs from the real registry');
});
