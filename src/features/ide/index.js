// The Code tab as an IDE (web/kb-code.js, web/kb-ide-core.js): read-only helpers, nothing here writes to
// the keyboard.
// REST: GET /api/ide/names            key names (with aliases), keys to type, colours, effects, events,
//                                       the on-keyboard built-ins: for autocomplete
//       POST /api/ide/lint { code, modes? } kbcode check WITHOUT the keyboard (never opens it): errors as you type
//       POST /api/ide/simulate { code, modes? | from: 'keyboard', scenario }   (modes: the keyboard's [{ id, name }])
//                                     the script's program (its kb.onKeyboard code + its key action maps as a
//                                     rule table) run on the PC's reference VM / rule walker through a scenario
//                                     of key presses: which outputs each press makes (simulate.js)
//       GET /api/ide/setup              the one stored setup on the keyboard as the editors need it: the stored
//                                     kbcode text, the key action maps in the program, and one script that
//                                     reproduces both (in sync or not)
// MCP: simulate_kb_code (no keyboard needed).
const S = require('./simulate');

const MAX_CODE = 60000;
const kbcode = () => require('../../kbcode');

function codeOf(body, httpError) {
  if (typeof body?.code !== 'string') throw httpError(400, 'code is the script text');
  if (body.code.length > MAX_CODE) throw httpError(400, `the script is too long (${body.code.length} characters, at most ${MAX_CODE})`);
  return body.code;
}

function namesReply(model = 'max68he') {
  const C = require('../../kbcode-core');
  const K = require('../../keys');
  const { API } = require('../../kbscript');
  const T = C.keyTable(model);
  const aliases = [...T.byName].filter(([low, k]) => low !== k.name.toLowerCase()).map(([a, k]) => [a, k.name]);
  return {
    keys: T.keys.map((k) => k.name), aliases,
    typeKeys: [...new Set([...Object.values(K.USAGE), ...Object.keys(K.FUNCTIONS)])],
    colours: Object.keys(C.NAMED_COLORS), effects: C.EFFECTS.map((e) => e.name),
    triggers: ['press', 'release', 'down', 'up', 'past', 'above', 'hold', 'tap'], hows: ['press', 'while', 'tap', 'toggle', 'release'],
    events: ['press', 'release', 'down', 'up', 'hold', 'timer'], builtins: API,
  };
}

// The keyboard's own mode names (the page sends what GET /api/modes gave it: [{ id, name }]): kbcode without a
// keyboard knows only the modes a script declares, so they go in as check()'s boardModes (no feature checks).
const modeList = (modes) => (Array.isArray(modes) ? modes.filter((m) => m && typeof m.name === 'string' && m.name.length <= 40
  && Number.isInteger(m.id) && m.id >= 1 && m.id <= 32).slice(0, 32).map((m) => ({ id: m.id, name: m.name })) : []);

// compile a script without a keyboard -> { ok, plan, errors, notes, logs }
async function compileFree(code, modes) {
  const r = await kbcode().check(code, { keyboard: null, boardModes: modeList(modes) });
  return { ok: r.ok, plan: r.plan, errors: r.errors ?? [], notes: r.notes ?? [], logs: r.logs ?? [] };
}

async function simulateCode(code, scenario, modes) {
  const c = await compileFree(code, modes);
  if (!c.ok) return { ok: false, compiled: false, errors: c.errors, steps: [] };
  const n = S.names();
  const p = S.programOf(c.plan, n);
  if (p.errors.length) return { ok: false, compiled: false, errors: p.errors.map((message) => ({ line: 0, message })), steps: [] };
  const named = [...(c.plan?.keyActions?.modes ?? []), ...modeList(modes)];
  const r = S.run(p.bytes, scenario, { ...n, modeName: (id) => named.find((m) => m.id === id)?.name ?? String(id) });
  return { ...r, compiled: true, unsupported: p.unsupported, empty: !p.bytes.length };
}

const { keyboardTable, sameMaps, setupOf } = require('../script/setup');   // one setup, for every editor

const routes = {
  'GET /api/ide/names': async () => namesReply(),
  'POST /api/ide/lint': async (body, { httpError }) => {
    const c = await compileFree(codeOf(body, httpError), body.modes);
    return { ok: c.ok, errors: c.errors, notes: c.notes, logs: c.logs };
  },
  'POST /api/ide/simulate': async (body, { keyboard, httpError }) => {
    if (typeof body?.scenario !== 'string') throw httpError(400, 'scenario is the steps text (press Q, wait 300, release Q, tap Q, hold Esc 3000, depth Space 1.2)');
    if (body.from === 'keyboard') {
      const k = await keyboard();
      const bytes = (await k.scriptStatus()).length ? await k.readScript() : [];
      const t = await keyboardTable(k);
      const n = S.names(k.info?.model);
      return { ...S.run(Array.from(bytes), body.scenario, { ...n, modeName: (id) => t.modes.find((m) => m.id === id)?.name ?? String(id) }), compiled: true, empty: !bytes.length };
    }
    return simulateCode(codeOf(body, httpError), body.scenario, body.modes);
  },
  'GET /api/ide/setup': async (body, { keyboard }) => setupOf(await keyboard()),
};

const mcp = ({ z }) => [{
  name: 'simulate_kb_code',
  description: 'Run a kbcode script on the PC, without the keyboard: its kb.onKeyboard code and its key action rules (kb.key().when()...) are compiled '
    + 'into the program the keyboard would run and fed a scenario of key presses on the driver\'s reference VM and rule walker. Returns, per step, '
    + 'what the program would output (keys sent and let go, mouse buttons and movement in pixels, gamepad, LEDs, modes on / off, texts typed) and '
    + 'which pressed keys it claims (they do not type). Nothing is sent to the keyboard. Scenario: one step a line: press Q [mm, default 2.5], '
    + 'release Q, tap Q [ms, default 40], hold Esc 3000 [mm], depth Space 1.2, wait 500 (ms); join keys with + (press Fn+LCtrl+M).',
  input: { code: z.string().max(MAX_CODE).describe('the kbcode script'), scenario: z.string().max(20000).describe('steps, one a line') },
  raw: true,
  run: async ({ code, scenario }) => {
    try { return { content: [{ type: 'text', text: JSON.stringify(await simulateCode(code, scenario), null, 1) }] }; } catch (e) { return { content: [{ type: 'text', text: `error: ${e.message}` }], isError: true }; }
  },
}];

module.exports = { id: 'ide', routes, mcp, namesReply, simulateCode, setupOf, sameMaps };
