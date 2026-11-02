// npm run new-feature <name> (scripts/new-feature.js), run on a copy of the driver: the new feature is
// registered, its stub setting works through every front end, and its generated test passes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

test('new-feature: a skeleton that is registered and works at once', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'max68he-new-feature-'));
  try {
    for (const d of ['src', 'web']) fs.cpSync(path.join(ROOT, d), path.join(tmp, d), { recursive: true, filter: (f) => !f.includes(`${path.sep}vendor`) });
    fs.mkdirSync(path.join(tmp, 'tests'));
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'), 'junction');
    const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'new-feature.js'), 'glow-timer', '--root', tmp]).toString();
    assert.match(out, /left to do/);
    for (const f of ['src/features/glow-timer/index.js', 'src/features/glow-timer/protocol.js', 'src/schema/glow-timer.json', 'tests/glow-timer.test.js']) {
      assert.ok(fs.existsSync(path.join(tmp, f)), f);
    }
    // registered: the copy's server, MCP and CLI see it
    const probe = `const R = require('./src/features'); const f = R.FEATURES.find((x) => x.id === 'glow-timer');
      const { Keyboard } = require('./src/keyboard');
      console.log(JSON.stringify({ found: !!f, method: typeof Keyboard.prototype.getGlowTimer,
        routes: Object.keys(require('./src/web/server').ROUTES).filter((r) => r.includes('glowTimer')),
        tools: Object.keys(require('./src/mcp').server._registeredTools).filter((t) => t.includes('glow')),
        cli: Object.keys(R.cliCommands()).filter((c) => c.includes('glow')),
        schema: R.schemaOf().blocks.some((b) => b.id === 'glowTimer') }));`;
    const got = JSON.parse(execFileSync(process.execPath, ['-e', probe], { cwd: tmp }).toString());
    assert.deepEqual(got, { found: true, method: 'function', routes: ['GET /api/settings/glowTimer', 'POST /api/settings/glowTimer'],
      tools: ['get_glow_timer', 'set_glow_timer'], cli: ['glow-timer'], schema: true });
    execFileSync(process.execPath, ['--test', path.join(tmp, 'tests', 'glow-timer.test.js')], { cwd: tmp });
    assert.throws(() => execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'new-feature.js'), 'glow-timer', '--root', tmp], { stdio: 'pipe' }), 'refuses to overwrite');
  } finally {
    // the junction goes first, so the delete can never follow it into the real node_modules
    const link = path.join(tmp, 'node_modules');
    try { fs.unlinkSync(link); } catch { /* not made */ }
    if (!fs.existsSync(link)) fs.rmSync(tmp, { recursive: true, force: true });
  }
});
