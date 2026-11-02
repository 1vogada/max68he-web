// TEMPORARY keyboard self-test (open firmware 0xFE 18, caps 'selfTest'; the firmware's test tool is on
// for branch combined only): presses keys by simulated depth and checks what the keyboard did, with
// nobody at the keyboard; never writes a setting. Remove with the firmware tool.
// REST: POST /api/selftest/run (runs it, answers with the results), GET /api/selftest (the run in
//   progress or the last one: { running, results, ... }).
// MCP: run_self_test. Web: Firmware options -> Self-test tab (web/pages/selftest.js).
const P = require('./protocol');
const methods = require('./methods');
const { runSelfTest } = require('./run');

let current = null;                       // { running, startedAt, results, ...summary } (one at a time per process)
async function run(k) {
  if (current?.running) throw Object.assign(new Error('a self-test is already running'), { status: 409 });
  current = { running: true, startedAt: new Date().toISOString(), results: [] };
  try {
    const r = await runSelfTest(k, { onStep: (results) => { current.results = results; } });
    current = { running: false, startedAt: current.startedAt, ...r };
  } catch (e) {
    current = { running: false, startedAt: current.startedAt, ok: false, results: current.results, error: e.message };
  }
  return current;
}

const routes = {
  'GET /api/selftest': async () => current ?? { running: false, results: [] },
};

const ops = [{
  name: 'run_self_test',
  description: ({ OPEN_FW }) => 'Run the keyboard self-test (needs the firmware built with the temporary test tool, feature "selfTest"): '
    + 'presses keys by simulated depth, with nobody at the keyboard, and checks actuation / release, rapid trigger, the user\'s key action '
    + 'modes (enter combo, mouse keys, leave) and the on-keyboard script\'s LED colour. Reads the setup first and tests what exists; never '
    + 'writes a setting (it ends by comparing the key map, switches, key action maps and the script). The keys it presses do reach the '
    + `computer (a modifier, mouse movement): run it with nothing important focused. ~15 s. ${OPEN_FW}`,
  run: (k) => run(k),
  rest: 'POST /api/selftest/run',
  cli: { name: 'self-test', help: '  self-test                    press keys by simulated depth and check what the keyboard does (test firmware only)' },
}];

module.exports = { id: 'selftest', needs: ['selfTest'], protocol: P, methods, routes, ops };
