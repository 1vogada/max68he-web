// Feature gallery (docs/REFACTOR.md "Every feature: MCP support and a gallery entry"): one list of
// every feature with what it does, what it costs, whether the connected keyboard has it, and a switch.
//   firmware parts  firmware/features.json (src/fw-builder.js): the switch only marks a choice
//                   (config/gallery.json); a rebuild + flash makes it real, from the gallery page's
//                   Custom build tab (the existing builder and flasher, with their confirmations)
//   programs        the program in the keyboard's program store (the script VM, CAPS 'script', one at a
//                   time, id 'main'): the switch runs / stops it at once (startScript / stopScript)
//   app plugins     plugins/<name>/ (src/plugins.js): on / off in config/plugins.json, loaded when the
//                   server starts again
//   built in        the core feature folders (src/features/): always on, with their MCP tools
// REST: GET /api/gallery, POST /api/gallery/toggle { kind, id, enabled } | { kind: 'firmware', clear: true }
// MCP: list_features, set_feature_enabled.
const fs = require('fs');
const path = require('path');

// what tests replace
const deps = {
  file: path.join(__dirname, '..', '..', '..', 'config', 'gallery.json'),
  fwb: () => require('../../fw-builder'),
  plugins: () => require('../../plugins'),
  loaded: () => require('../index').pluginFeatures().map((p) => p.id),   // the plugins this process runs
};

// what each built-in feature folder does (the gallery's text; new folders show their id until added here)
const BUILT_IN = {
  schema: 'The keyboard schema: every stored setting described once (GET /api/schema)',
  device: 'Profiles on board, polling rate, firmware and model info, which keyboard (MAX68HE / X82HE Pro)',
  switches: 'Actuation point and rapid trigger per key',
  keymap: 'Remap keys on the main layer, the Fn layers and user layers',
  advanced: 'Advanced keys: snap tap, mod-tap, toggle, dynamic keystroke',
  host: 'Host link: the open firmware\'s host API (live depths, the overlay)',
  lighting: 'RGB effects, colours, brightness and per-key pictures; lighting layers: up to three more effects stacked on the keyboard, each on its keys with a blend and an opacity',
  profiles: 'Back up, restore and swap whole profiles; the profile library on this PC',
  options: 'Keyboard options: WASD swap, accidental-touch protection, rapid-trigger stability',
  'fw-options': 'Open firmware options: indicators, idle lighting, hold bar, mode flashes, text typing',
  gamepad: 'Keys as gamepad sticks, triggers, buttons and mouse; shows up as a game controller (HID) or an Xbox controller (XInput, every Windows game). Controller mode Off / Gamepad / Xbox at one click on Quick settings, Gamepad & mouse and Gamepad tester (MCP set_board_gamepad { enabled, output })',
  sequences: 'Timed key presses and mouse moves the keyboard plays on its own',
  texts: 'Text keys: strings the keyboard types by itself',
  macros: 'Macros: 16 slots of text the keyboard types',
  overlay: 'Per-key light overlay the PC can draw on (Synth, previews)',
  stats: 'Key press counters since power-up',
  scan: 'Sensor scan rate and timing',
  calibration: 'Key calibration: measure each key\'s real travel',
  'onboard-learn': 'Learn actuation from your presses, started from the app or the Assistant',
  'switch-types': 'Switch types: tell the keyboard which switch is in which key (stock, Gateron, Wooting Lekker or your own travel), so actuation and rapid trigger mean real millimetres',
  'key-actions': 'Key action maps: what a key does at which depth or hold time, modes, mouse keys',
  gallery: 'This list: every feature with an on / off switch',
  script: 'Programs that run on the keyboard itself: see, stop and start them',
  curve: 'Curves (kb.curve): one shape for every number that becomes another, key depth to speed, brightness, colour or a stick, time to a ramp; preview it before you use it',
  ide: 'The Code tab as an IDE: autocomplete, errors as you type, and a simulator that runs a script on the PC and shows what each key press would do',
  selftest: 'Keyboard self-test: presses keys by itself and checks what the keyboard did (temporary)',
  'schema:firmware': 'Settings made straight from the firmware schema: the on-board settings mode (Fn+Enter) and indicator lights',
};

function readChoice() {
  try {
    const c = JSON.parse(fs.readFileSync(deps.file, 'utf8'));
    return c?.firmware && typeof c.firmware === 'object' && !Array.isArray(c.firmware) ? c.firmware : null;
  } catch { return null; }
}
function writeChoice(firmware) {
  fs.mkdirSync(path.dirname(deps.file), { recursive: true });
  fs.writeFileSync(deps.file, `${JSON.stringify({ firmware }, null, 2)}\n`);
}

// the keyboard's CAPS features, or null (not connected, stock firmware answers none)
async function keyboardFacts(k) {
  if (!k) return { connected: false, custom: false, features: [] };
  let feats = [];
  try { if (k.info?.custom) feats = [...(await k.getCaps()).features]; } catch { /* older firmware */ }
  return { connected: true, custom: Boolean(k.info?.custom), model: k.model?.key ?? null, features: feats };
}

function firmwareSection(kb) {
  const r = deps.fwb().features();
  const choice = readChoice() ?? {};
  const items = (r.features ?? []).map((f) => {
    // on the keyboard: every CAPS feature the part brings is reported (null: can't tell)
    const onKeyboard = kb.custom && f.caps?.length ? f.caps.every((c) => kb.features.includes(c)) : null;
    const enabled = typeof choice[f.id] === 'boolean' ? choice[f.id] : onKeyboard ?? f.default;
    return { kind: 'firmware', id: f.id, name: f.name, description: f.description, group: f.group, cost: f.cost, default: f.default,
      requires: f.requires, onKeyboard, enabled, marked: typeof choice[f.id] === 'boolean' && choice[f.id] !== (onKeyboard ?? f.default) };
  });
  return { available: Boolean(r.available), reason: r.available ? null : r.reason ?? null, web: r.web === true, sizes: r.sizes ?? null,
    how: 'A firmware part changes when you build and flash the firmware again (Custom build tab). The switch only marks your choice.',
    choice: Object.keys(choice).length ? choice : null, items };
}

// the program in the keyboard's program store (script VM): one at a time today; its switch runs / stops it
const PROGRAM_KINDS = { kbcode: 'Code (kbcode) program', rules: 'Key action rules on the VM', blocks: 'Blocks program' };
async function programsSection(kb, k) {
  const supported = kb.features.includes('script');
  if (!supported) {
    return { available: false, supported, items: [],
      reason: kb.connected ? 'The firmware on this keyboard has no program store (the script VM build).' : 'Connect the keyboard to see its programs.' };
  }
  let st;
  try { st = await k.scriptStatus(); } catch (e) { return { available: false, supported, items: [], reason: `Could not read the program: ${e.message}` }; }
  if (st.state === 'empty') return { available: true, supported, items: [], reason: 'No program on the keyboard. Apply one from Key wizard > Code (kbcode with kb.onKeyboard).' };
  let kind = null;
  try { kind = (await k.readScriptSource())?.kind ?? null; } catch { /* the stored source is optional */ }
  return { available: true, supported, reason: 'The switch stops or starts the program at once; a stopped program runs again after a replug.',
    items: [{ kind: 'program', id: 'main', name: PROGRAM_KINDS[kind] ?? 'Program', enabled: st.state === 'running', state: st.state,
      description: `${st.length} bytes, ${st.state}${st.faultText ? `: ${st.faultText}` : ''}${st.saved ? ', saved in flash' : ', not saved (gone after a replug)'}` }] };
}

function pluginsSection() {
  const P = deps.plugins();
  if (typeof P.listPlugins !== 'function') {   // the web version bundles every plugin, always on
    return { available: false, reason: 'In the web version every plugin is built in.', items: (P.loadPlugins?.() ?? []).map((p) => ({
      kind: 'plugin', id: p.id, name: p.name ?? p.id, description: p.description ?? '', enabled: true, loaded: true })) };
  }
  let loaded = [];
  try { loaded = deps.loaded(); } catch { /* not loaded in this process */ }
  return { available: true, how: 'A plugin\'s switch is saved at once (config/plugins.json); it takes effect when the app (npm run web) and the MCP server start again.',
    items: P.listPlugins().map((p) => ({ kind: 'plugin', ...p, loaded: loaded.includes(p.id) })) };
}

// MCP tool names per feature: the registry's list, plus tools a feature registers on the server itself
let toolNames = null;
function mcpNames() {
  if (toolNames) return toolNames;
  const reg = require('../index');
  toolNames = {};
  // a stand-in for zod: only the names are wanted, and the web version must not bundle zod
  const z = new Proxy(function stub() {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : z), apply: () => z });
  for (const f of reg.FEATURES) {
    const own = [];
    const server = { registerTool: (name) => own.push(name), tool: (name) => own.push(name) };
    try {
      const listed = reg.mcpTools({ z, server, tool: (x) => x, OPEN_FW: '', WRITE_NOTE: '', conn: null, resolveSlot: () => 0, host: {} }, [f]);
      toolNames[f.id] = [...listed.map((t) => t.name), ...own];
    } catch { toolNames[f.id] = own; }
  }
  return toolNames;
}

function builtInSection() {
  const reg = require('../index');
  const names = mcpNames();
  return { items: reg.FEATURES.map((f) => ({ kind: 'app', id: f.id, name: f.id.replace(/^schema:/, ''), description: BUILT_IN[f.id] ?? '',
    enabled: true, fixed: true, mcp: names[f.id] ?? [] })) };
}

// the whole gallery; k: the open keyboard or null
async function gallery(k) {
  const kb = await keyboardFacts(k);
  return { keyboard: kb, firmware: firmwareSection(kb), programs: await programsSection(kb, k), plugins: pluginsSection(), builtIn: builtInSection() };
}

const bad = (status, message) => Object.assign(new Error(message), { status });

// one switch; returns { kind, id, enabled, note } (+ choice for firmware). keyboard(): opens the keyboard (programs only)
async function toggle(body = {}, keyboard = async () => { throw bad(503, 'no keyboard'); }) {
  const { kind, id } = body;
  if (kind === 'plugin') {
    if (typeof body.enabled !== 'boolean') throw bad(400, 'enabled: true or false');
    const P = deps.plugins();
    if (typeof P.setPluginEnabled !== 'function') throw bad(501, 'In the web version every plugin is built in.');
    const p = P.setPluginEnabled(String(id ?? ''), body.enabled);
    return { kind, id: p.id, enabled: p.enabled,
      note: `${p.name} ${p.enabled ? 'on' : 'off'}: saved. Restart the app (and the MCP server) to ${p.enabled ? 'load' : 'unload'} it.` };
  }
  if (kind === 'firmware') {
    const fwb = deps.fwb();
    const r = fwb.features();
    if (!r.available) throw bad(501, r.reason ?? 'no firmware feature list');
    if (body.clear) { writeChoice({}); return { kind, cleared: true, note: 'Firmware choice cleared: the next build has the default parts.' }; }
    if (typeof body.enabled !== 'boolean') throw bad(400, 'enabled: true or false');
    const f = r.features.find((x) => x.id === id);
    if (!f) throw bad(404, `no firmware part "${id}" (parts: ${r.features.map((x) => x.id).join(', ')})`);
    // what goes with it: on takes what it needs along, off takes what needs it
    const byId = new Map(r.features.map((x) => [x.id, x]));
    const along = new Set();
    const walk = (x) => {
      const next = body.enabled ? x.requires.map((q) => byId.get(q)) : r.features.filter((y) => y.requires.includes(x.id));
      for (const y of next) if (y && !along.has(y.id) && y.id !== f.id) { along.add(y.id); walk(y); }
    };
    walk(f);
    const next = { ...(readChoice() ?? {}), [f.id]: body.enabled };
    for (const a of along) next[a] = body.enabled;
    fwb.normalizeFlags({ features: r.features }, next);   // the builder's own check (400 on a part without what it needs)
    writeChoice(next);
    const also = [...along].map((a) => byId.get(a).name);
    return { kind, id: f.id, enabled: body.enabled, choice: next, also: [...along],
      note: `${f.name} ${body.enabled ? 'on' : 'off'}${also.length ? ` (with ${also.join(', ')}, ${body.enabled ? 'which it needs' : 'which need it'})` : ''} is marked for the next build. `
        + 'The keyboard has not changed: build and flash it in Feature gallery > Custom build (flashing asks first).' };
  }
  if (kind === 'program') {
    if (typeof body.enabled !== 'boolean') throw bad(400, 'enabled: true or false');
    if (id !== 'main') throw bad(404, `no program "${id}" (the keyboard holds one program: main)`);
    const k = await keyboard();
    const st = body.enabled ? await k.startScript() : await k.stopScript();
    if (body.enabled && st.state !== 'running') throw bad(400, `the program did not start: ${st.faultText ?? st.state}`);
    return { kind, id, enabled: st.state === 'running', state: st.state,
      note: body.enabled ? 'Program running on the keyboard.' : 'Program stopped (it runs again after a replug, or switch it back on).' };
  }
  if (kind === 'app') throw bad(400, 'Built-in features are always on.');
  throw bad(400, 'kind: plugin | firmware | program');
}

const routes = {
  'GET /api/gallery': async (body, { keyboard }) => {
    let k = null;
    try { k = await keyboard(); } catch { /* the gallery works without a keyboard */ }
    return gallery(k);
  },
  'POST /api/gallery/toggle': async (body, { httpError, keyboard }) => {
    try { return await toggle(body, keyboard); } catch (e) { throw e.status ? httpError(e.status, e.message) : e; }
  },
};

const text = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const fail = (e) => ({ content: [{ type: 'text', text: `error: ${e.message}` }], isError: true });

const mcp = ({ z, conn }) => [{
  name: 'list_features',
  description: 'The feature gallery: every feature with what it does and whether it is on. Sections: firmware (parts of the open '
    + 'firmware with flash / RAM cost in bytes, onKeyboard = the connected keyboard reports it, enabled = on in the next build), '
    + 'programs (the program in the keyboard\'s program store, id "main": enabled = running), plugins (app plugins: enabled, loaded = running now), '
    + 'builtIn (always on, with their MCP tool names). Works without a keyboard (keyboard.connected false).',
  raw: true,
  run: async () => {
    try {
      let k = null;
      try { k = conn ? await conn.get() : null; } catch { /* not connected */ }
      return text(await gallery(k));
    } catch (e) { return fail(e); }
  },
}, {
  name: 'set_feature_enabled',
  description: 'Switch one gallery feature on or off. kind "plugin": an app plugin (games, synth), saved in config/plugins.json, takes effect '
    + 'when the app / MCP server starts again. kind "firmware": a part of the open firmware (ids from list_features): only marks the '
    + 'choice for the next build, the keyboard does not change; building and flashing are done by the user in the web UI (Feature gallery '
    + '> Custom build). Refused when a part needs another that is off. kind "program", id "main": runs (true) or stops (false) the '
    + 'program on the keyboard at once (open firmware with the script VM; a stopped program runs again after a replug).',
  input: { kind: z.enum(['plugin', 'firmware', 'program']).describe('plugin | firmware | program'),
    id: z.string().describe('the feature id from list_features'), enabled: z.boolean().describe('true = on, false = off') },
  raw: true,
  run: async (args) => { try { return text(await toggle(args, () => conn.get())); } catch (e) { return fail(e); } },
}];

module.exports = { id: 'gallery', routes, mcp, gallery, toggle, deps, BUILT_IN };
