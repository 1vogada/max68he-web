// kbcode core: script -> plan -> changes. Pure and environment-neutral (no fs, no vm, no process):
// the Node runner (kbcode.js) and the browser-only web version both use it. The device part (reading the
// keyboard, writing) is in kbcode.js.
//
// Only the generic engine lives here: running the script (compile), walking the recorded operations
// (buildPlan), comparing a plan with the keyboard (diff), the key tables, colours and the settings calls.
// Every kb.* call is a feature's: its folder's kbcode.calls (src/features/index.js kbcodeCalls / kbcodeParts):
//   a settings call  kb.<name>({ ... }), checked by its schema block's field rules or its check(value),
//                    compared field by field (options section), read / written through the feature;
//   an API part      (e.g. src/features/lighting/kbcode.js) gives its sandbox members (api), the operations it
//                    records and checks (plan(x) -> { prepare?(ops), ops: { <op>(o, at) }, finish?() }), its plan
//                    sections, diff(plan, d), read(k, plan, cur, r) and write(k, writes, x) -> wrote?, each
//                    stage in order (part.order.plan / diff / read / write, default 500).
//
// compile(code, { state, run }) (async) runs the script through `run` (a sandbox runner: kbcode.js has the Node
// one: a worker thread with node:vm) with the `kb` API (kbcode-api.js + the parts), then checks every recorded
// operation and returns { ok, plan, errors: [{ line, col, message }], logs, notes }.
// diff(plan, cur, state) compares a plan with what was read from the keyboard (cur; null = no keyboard)
// -> { changes: [{ section, text }], writes, problems }; writes is what apply sends.
//
// state (what the keyboard is; null = none connected, no feature checks): { model, open, features,
// engine, entries, conditions, modeCount (INFO), hostApi, openModes, modes: [{ id, name }] | null, profile, unitMm }
const { apiSource, CORE_KB } = require('./kbcode-api');

// the registry's calls, asked each time (a feature registered later counts; the registry is required on first
// use: it loads every feature). A settings call may not take a name the API or a plan section has.
const PLAN_META = ['format', 'version', 'model'];
const ORDER_DEFAULT = 500;
const orderOf = (stage) => (p) => p.order?.[stage] ?? ORDER_DEFAULT;
function kbcodeParts() {
  return require('./features').kbcodeParts();
}
// the names a part takes: its kb members and key-group setters (its api run with a stand-in kit) and plan sections
const NAMES = new WeakMap();
function partNames(p) {
  if (NAMES.has(p.api ?? p)) return NAMES.get(p.api ?? p);
  const out = { kb: [], key: [], sections: [...(p.sections ?? [])] };
  if (typeof p.api === 'function') {
    const real = { freeze: Object.freeze, keysOf: Object.keys, isArray: Array.isArray, stringify: JSON.stringify, clone: (v) => v,
      opts: (o) => o ?? {}, ref: (o) => o, open: () => ({}), lookup: () => [], keyList: () => [], slotsOf: () => [] };
    const H = new Proxy({}, { get: (t, k) => (k in real ? real[k] : () => {}) });
    const r = p.api(H) ?? {};
    out.kb = Object.keys(r.kb ?? {});
    if (typeof r.key === 'function') out.key = Object.keys(r.key(() => ({}), [], {}));
  }
  NAMES.set(p.api ?? p, out);
  return out;
}
// every name the API and the plan already have: the engine's, and every part's
function builtIn() {
  const s = new Set([...CORE_KB, ...PLAN_META]);
  for (const p of kbcodeParts()) { const n = partNames(p); for (const x of [p.name, ...n.kb, ...n.sections]) s.add(x); }
  return s;
}
function kbcodeCalls() {
  const list = require('./features').kbcodeCalls();
  const taken = builtIn();
  const bad = list.find((c) => taken.has(c.name) || !/^[a-z][A-Za-z0-9]*$/.test(c.name));
  if (bad) throw new Error(`feature ${bad.feature}: kb.${bad.name}() would replace a part of the kbcode API`);
  return list;
}
const callOf = (name) => kbcodeCalls().find((c) => c.name === name);

const FILE = 'kbcode.js';         // the script's file name in stack traces (line numbers)

// ---- layouts ------------------------------------------------------------------------------
// MAX68HE: slot = matrix column * 6 + row (the board's physical keys; the factory keymap names
// them, tests/fixtures/max68he-keys.js). Keys are physical: a key keeps its name after a remap.
const MAX68HE_COLUMNS = [
  [null, 'Esc', 'Tab', 'Caps', 'LShift', 'LCtrl'], [null, '1', 'Q', 'A', null, 'LWin'], [null, '2', 'W', 'S', 'Z', 'LAlt'],
  [null, '3', 'E', 'D', 'X'], [null, '4', 'R', 'F', 'C'], [null, '5', 'T', 'G', 'V'], [null, '6', 'Y', 'H', 'B', 'Space'],
  [null, '7', 'U', 'J', 'N'], [null, '8', 'I', 'K', 'M'], [null, '9', 'O', 'L', ',', 'RAlt'], [null, '0', 'P', ';', '.', 'Fn'],
  [null, '-', '[', "'", '/', 'RCtrl'], [null, '=', ']', null, 'RShift', 'Left'], [null, 'Bksp', '\\', 'Enter', 'Up', 'Down'],
  [null, 'Home', 'Del', 'PgUp', 'PgDn', 'Right'],
];
const MAX68HE_SLOT = Object.fromEntries(MAX68HE_COLUMNS.flatMap((rows, col) => rows.map((n, row) => n && [n, col * 6 + row]).filter(Boolean)));
const MAX68HE_ROWS = [
  ['Esc', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '=', 'Bksp', 'Home'],
  ['Tab', 'Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', '[', ']', '\\', 'Del'],
  ['Caps', 'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', "'", 'Enter', 'PgUp'],
  ['LShift', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/', 'RShift', 'Up', 'PgDn'],
  ['LCtrl', 'LWin', 'LAlt', 'Space', 'RAlt', 'Fn', 'RCtrl', 'Left', 'Down', 'Right'],
].map((r) => r.map((n) => [n, MAX68HE_SLOT[n]]));
// X82HE Pro: fixed slots from its stock keymap (web/layout.js)
const x82 = (names, first, step = 6) => names.map((n, i) => [n, first + i * step]);
const X82_ROWS = [
  [['Esc', 0], ...x82(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'], 6), ['Knob', 92], ['Del', 78], ['Ins', 84]],
  [...x82(['`', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '='], 1), ['Bksp', 79], ['Home', 85]],
  [['Tab', 2], ...x82(['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', '[', ']'], 8), ['\\', 80], ['PgUp', 86]],
  [['Caps', 3], ...x82(['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', "'"], 9), ['Enter', 81], ['PgDn', 87]],
  [['LShift', 4], ...x82(['Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/'], 16), ['RShift', 76], ['Up', 82], ['End', 88]],
  [['LCtrl', 5], ['LWin', 17], ['LAlt', 23], ['Space', 41], ['RAlt', 59], ['Fn', 65], ['RCtrl', 71], ['Left', 77], ['Down', 83], ['Right', 89]],
];
const LAYOUTS = { max68he: { name: 'MAX68HE', rows: MAX68HE_ROWS }, x82he: { name: 'X82HE Pro', rows: X82_ROWS } };
const ALIASES = [['ctrl', 'LCtrl'], ['shift', 'LShift'], ['alt', 'LAlt'], ['win', 'LWin'], ['gui', 'LWin'], ['cmd', 'LWin'],
  ['lctrl', 'LCtrl'], ['rctrl', 'RCtrl'], ['lshift', 'LShift'], ['rshift', 'RShift'], ['lalt', 'LAlt'], ['ralt', 'RAlt'],
  ['escape', 'Esc'], ['backspace', 'Bksp'], ['return', 'Enter'], ['capslock', 'Caps'], ['delete', 'Del'], ['insert', 'Ins'],
  ['pageup', 'PgUp'], ['pagedown', 'PgDn'], ['spacebar', 'Space'], ['arrowup', 'Up'], ['arrowdown', 'Down'], ['arrowleft', 'Left'],
  ['arrowright', 'Right'], ['minus', '-'], ['equal', '='], ['equals', '='], ['backslash', '\\'], ['semicolon', ';'], ['quote', "'"],
  ['comma', ','], ['period', '.'], ['dot', '.'], ['slash', '/'], ['lbracket', '['], ['rbracket', ']'], ['grave', '`'], ['backtick', '`']];
// key groups, by name (the web UI's quick picks: typing = letters, digits, punctuation and arrows)
const GROUPS = {
  typing: (n) => /^([A-Z0-9]|[-=[\]\\;',./`])$/.test(n) || ['Left', 'Right', 'Up', 'Down'].includes(n),
  letters: (n) => /^[A-Z]$/.test(n),
  digits: (n) => /^[0-9]$/.test(n),
  wasd: (n) => ['W', 'A', 'S', 'D'].includes(n),
  arrows: (n) => ['Up', 'Down', 'Left', 'Right'].includes(n),
  mods: (n) => /Shift|Ctrl|Alt|Win|Fn|Caps|Tab|Esc|Enter|Space|Bksp|Del|PgUp|PgDn/.test(n),
  modifiers: (n) => /^[LR](Ctrl|Shift|Alt|Win)$/.test(n),
  nav: (n) => ['Home', 'End', 'Ins', 'Del', 'PgUp', 'PgDn'].includes(n),
};

function layoutOf(model) { return LAYOUTS[model] ?? LAYOUTS.max68he; }
function keyTable(model) {
  const keys = layoutOf(model).rows.flat().map(([name, slot]) => ({ name, slot }));
  const byName = new Map(keys.map((k) => [k.name.toLowerCase(), k]));
  for (const [a, n] of ALIASES) if (!byName.has(a) && byName.has(n.toLowerCase())) byName.set(a, byName.get(n.toLowerCase()));
  return { keys, byName, bySlot: new Map(keys.map((k) => [k.slot, k])) };
}

// keys another board has and this one lacks -> a hint for kb.key(name): which key types it here, how to remap
function missingKeys(model) {
  const L = layoutOf(model), have = new Set(L.rows.flat().map(([n]) => n.toLowerCase()));
  const out = {};
  for (const [id, other] of Object.entries(LAYOUTS)) {
    if (id === model) continue;
    for (const [n] of other.rows.flat()) {
      const low = n.toLowerCase();
      if (have.has(low) || out[low]) continue;
      out[low] = n === '`'
        ? `the ${L.name} has no \` key (Esc sits there): Fn + Esc types \` (Shift + Fn + Esc: ~). kb.key() names a physical key; `
          + `to type \` from one, remap it: kb.key('Esc').remap('\`'), or in a rule .do(kb.send('\`'))`
        : `the ${L.name} has no ${n} key (the ${other.name} has one). kb.key() names a physical key (see kb.layout); `
          + `to type ${n}, remap a key to it: kb.key('Home').fn(${JSON.stringify(n)})`;
    }
  }
  for (const [a, n] of ALIASES) if (out[n.toLowerCase()] && !have.has(a)) out[a] = out[n.toLowerCase()];
  return out;
}

// what the sandbox's `kb` is built from
function metaFor(state) {
  const model = state?.model ?? 'max68he';
  const L = layoutOf(model);
  const keys = L.rows.flat().map(([name, slot]) => ({ name, slot }));
  const have = new Set(keys.map((k) => k.name.toLowerCase()));
  return {
    file: FILE, model, modelName: L.name, keys,
    aliases: ALIASES.filter(([a, n]) => have.has(n.toLowerCase()) && !have.has(a)),
    missing: missingKeys(model),
    rows: L.rows.map((r) => r.map(([, s]) => s)),
    calls: kbcodeCalls().map((c) => c.name),
    groups: Object.fromEntries(Object.entries(GROUPS).map(([g, f]) => [g, keys.filter((k) => f(k.name)).map((k) => k.slot)])),
    firmware: state ? { known: true, open: Boolean(state.open), engine: state.engine ?? 0, features: [...(state.features ?? [])] }
      : { known: false, open: true, engine: 4, features: [] },
  };
}

// ---- colours --------------------------------------------------------------------------------
const NAMED = Object.fromEntries(('black:000000 silver:c0c0c0 gray:808080 grey:808080 white:ffffff maroon:800000 red:ff0000 purple:800080 '
  + 'fuchsia:ff00ff magenta:ff00ff green:008000 lime:00ff00 olive:808000 yellow:ffff00 navy:000080 blue:0000ff teal:008080 aqua:00ffff '
  + 'cyan:00ffff orange:ffa500 aliceblue:f0f8ff antiquewhite:faebd7 aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 '
  + 'blanchedalmond:ffebcd blueviolet:8a2be2 brown:a52a2a burlywood:deb887 cadetblue:5f9ea0 chartreuse:7fff00 chocolate:d2691e '
  + 'coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c darkblue:00008b darkcyan:008b8b darkgoldenrod:b8860b '
  + 'darkgray:a9a9a9 darkgrey:a9a9a9 darkgreen:006400 darkkhaki:bdb76b darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 '
  + 'darkorchid:9932cc darkred:8b0000 darksalmon:e9967a darkseagreen:8fbc8f darkslateblue:483d8b darkslategray:2f4f4f '
  + 'darkslategrey:2f4f4f darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493 deepskyblue:00bfff dimgray:696969 dimgrey:696969 '
  + 'dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0 forestgreen:228b22 gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700 '
  + 'goldenrod:daa520 greenyellow:adff2f honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ivory:fffff0 khaki:f0e68c '
  + 'lavender:e6e6fa lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080 lightcyan:e0ffff '
  + 'lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgrey:d3d3d3 lightgreen:90ee90 lightpink:ffb6c1 lightsalmon:ffa07a '
  + 'lightseagreen:20b2aa lightskyblue:87cefa lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de lightyellow:ffffe0 '
  + 'limegreen:32cd32 linen:faf0e6 mediumaquamarine:66cdaa mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db '
  + 'mediumseagreen:3cb371 mediumslateblue:7b68ee mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585 '
  + 'midnightblue:191970 mintcream:f5fffa mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead oldlace:fdf5e6 olivedrab:6b8e23 '
  + 'orangered:ff4500 orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee palevioletred:db7093 '
  + 'papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6 rebeccapurple:663399 '
  + 'rosybrown:bc8f8f royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072 sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee '
  + 'sienna:a0522d skyblue:87ceeb slateblue:6a5acd slategray:708090 slategrey:708090 snow:fffafa springgreen:00ff7f '
  + 'steelblue:4682b4 tan:d2b48c thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 whitesmoke:f5f5f5 '
  + 'yellowgreen:9acd32 off:000000').split(' ').map((p) => p.split(':')));

const hex2 = (v) => v.toString(16).padStart(2, '0');
const toHex = ([r, g, b]) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;
function hslToRgb(h, s, l) {
  const S = s / 100, L = l / 100, k = (n) => (n + h / 30) % 12, a = S * Math.min(L, 1 - L);
  const f = (n) => L - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)].map((v) => Math.round(v * 255));
}
// '#ff4400' | 'ff4400' | '#f40' | 'rgb(255, 68, 0)' | 'hsl(16, 100%, 50%)' | 'cyan' | [r, g, b] -> [r, g, b]; throws
function parseColor(c) {
  const bad = () => new Error(`${JSON.stringify(c)} is not a colour (use '#ff4400', 'rgb(255, 68, 0)', 'hsl(16, 100%, 50%)', a CSS name like 'cyan', or [r, g, b])`);
  if (Array.isArray(c)) {
    if (c.length !== 3 || !c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) throw bad();
    return [...c];
  }
  if (typeof c !== 'string') throw bad();
  const s = c.trim().toLowerCase();
  if (NAMED[s]) return parseColor(NAMED[s]);
  let m = /^#?([0-9a-f]{6})$/.exec(s);
  if (m) { const v = parseInt(m[1], 16); return [v >> 16, (v >> 8) & 0xff, v & 0xff]; }
  m = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
  if (m) return m.slice(1).map((d) => parseInt(d + d, 16));
  m = /^rgb\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(s);
  if (m) {
    const v = m.slice(1).map(Number);
    if (!v.every((x) => x >= 0 && x <= 255)) throw bad();
    return v.map(Math.round);
  }
  m = /^hsl\(\s*(-?[\d.]+)(?:deg)?\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)$/.exec(s);
  if (m) {
    const [h, sat, l] = m.slice(1).map(Number);
    if (sat > 100 || l > 100) throw bad();
    return hslToRgb(((h % 360) + 360) % 360, sat, l);
  }
  throw bad();
}


// ---- small helpers (the parts use them too) ---------------------------------------------------
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const fmtMm = (v) => `${Number(v).toFixed(2)} mm`;
const show = (v) => (typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v) ?? String(v));
const badValue = (v) => isObj(v) && '$bad' in v;
function listNames(names, max = 8) {
  return names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}
const ON = (b) => (b ? 'on' : 'off');

// ---- compile ---------------------------------------------------------------------------------

// The script -> Promise<{ ok, plan, errors, logs, notes }>. run(apiSource, meta, code) -> (a promise of) { json } | { error: { message, line, col } }
// (kbcode.js: runScript). state: see the top; null = no keyboard.
// boardModes: the keyboard's mode names [{ id, name }] for a check without a keyboard (state null): rules may
// name them as when the keyboard is connected, and no feature checks are turned on (a state would do both)
async function compile(code, { state = null, run, boardModes = null } = {}) {
  if (typeof code !== 'string') return { ok: false, plan: null, errors: [{ line: 0, col: 0, message: 'code is a string' }], logs: [], notes: [] };
  if (typeof run !== 'function') throw new Error('compile needs a sandbox runner (run)');
  const r = await run(apiSource(kbcodeParts().map((p) => p.api).filter((f) => typeof f === 'function')), metaFor(state), code);
  if (r.error) return { ok: false, plan: null, errors: [r.error], logs: [], notes: [] };
  let data;
  try { data = JSON.parse(r.json); } catch { data = null; }
  if (!isObj(data) || !Array.isArray(data.ops)) {
    return { ok: false, plan: null, errors: [{ line: 0, col: 0, message: 'the script broke the kb API (its result was not readable)' }], logs: [], notes: [] };
  }
  return buildPlan(data.ops, state, code, { boardModes });
}

// recorded operations -> plan, checked like the driver checks a write; code = the script's text
// (kb.onKeyboard's function is found in it for line numbers); opts: { boardModes } (compile). Each part checks its own operations
// (x below is what it gets); the engine keeps errors, logs, notes and the settings calls.
function buildPlan(ops, state = null, code = '', opts = {}) {
  const known = Boolean(state);
  const model = state?.model ?? 'max68he';
  const T = keyTable(model);
  const errors = [], logs = [], notes = [];
  const has = (f) => !known || state.features?.includes(f);
  const at0 = { line: 0, col: 0 };
  const err = (at, message) => { errors.push({ line: at?.line ?? 0, col: at?.col ?? 0, message }); };
  const keyName = (slot) => T.bySlot.get(slot)?.name ?? `slot ${slot}`;
  const needOpen = (at, what) => { if (known && !state.open) { err(at, `${what} needs the open firmware (this keyboard runs the stock firmware)`); return false; } return true; };
  const needFeature = (at, f, what) => {
    if (!needOpen(at, what)) return false;
    if (!has(f)) { err(at, `${what} needs a newer open firmware (feature "${f}" is missing on this keyboard)`); return false; }
    return true;
  };
  const list = Array.isArray(ops) ? ops.filter((o) => isObj(o) && typeof o.op === 'string') : [];
  for (const o of list) if (!isObj(o.at)) o.at = at0;
  const plan = { format: 'kbcode-plan', version: 1, model };
  // what a part's plan(x) gets; share: what one part leaves for another (keymap's remaps for advanced keys);
  // modeByName / allModes: the script's and the keyboard's modes (set by the key-actions part)
  const x = { plan, state, opts, known, model, T, code, at0, err, notes, logs, has, needOpen, needFeature, keyName, share: {},
    modeByName: () => undefined, allModes: () => [] };

  const parts = kbcodeParts().filter((p) => typeof p.plan === 'function').sort((a, b) => orderOf('plan')(a) - orderOf('plan')(b));
  const runs = parts.map((p) => ({ p, r: p.plan(x) ?? {} }));
  const handler = new Map();          // op -> { fn, keyOp }
  for (const { p, r } of runs) {
    for (const [op, fn] of Object.entries(r.ops ?? {})) handler.set(op, { fn, keyOp: (p.keyOps ?? []).includes(op) });
  }
  for (const { r } of runs) r.prepare?.(list);

  // ---- every operation, in script order ----
  const slotsOk = (o) => Array.isArray(o.slots) && o.slots.every((s) => T.bySlot.has(s));
  for (const o of list) {
    const at = o.at;
    if (o.op === 'error') { err(at, String(o.message)); continue; }
    if (o.op === 'log') { logs.push({ line: at.line, text: String(o.text) }); continue; }
    if (o.op === 'setting') { parseSetting(o.name, o.value, at); continue; }
    const h = handler.get(o.op);
    if (!h) { err(at, `unknown operation ${o.op}`); continue; }
    if (h.keyOp && !slotsOk(o)) { err(at, 'unknown key'); continue; }
    h.fn(o, at);
  }

  // ---- after the walk: things that depend on each other, in the parts' order ----
  for (const { r } of runs) r.finish?.();
  if (!known) notes.push('No keyboard connected: firmware features were not checked and nothing was compared with the keyboard.');
  errors.sort((a, b) => a.line - b.line || a.col - b.col);
  return { ok: errors.length === 0, plan, errors, logs, notes };

  // a feature's kb.<name>({ ... }) (kbcodeCalls), e.g. kb.onboard({ settingsMode, timeoutS, modesColor: 'teal' }) ->
  // plan[name]: a settings block's values, each checked by the block's own field rules (colours as anywhere
  // in kbcode); a hand-written call checks with its own check(value) -> changes
  function parseSetting(name, v, at) {
    const c = callOf(name);
    if (!c) { err(at, `kb.${name}() is not part of this kbcode`); return; }
    const fields = c.block ? c.block.writable() : [];
    if (!isObj(v) || v.$bad || !Object.keys(v).length) {
      err(at, `kb.${name}({ ${fields.length ? `${fields.slice(0, 3).map((g) => `${g.name}?`).join(', ')}, ...` : '...'} })`); return;
    }
    if (c.open !== false && !needOpen(at, c.label)) return;
    if (c.needs && known && !has(c.needs)) { err(at, `${c.label}: needs a newer open firmware (feature "${c.needs}")`); return; }
    const out = { ...plan[name] };
    if (!c.block) {
      try { Object.assign(out, c.check ? c.check(v) : v); } catch (e) { err(at, e.message); return; }
      if (Object.keys(out).length) plan[name] = out;
      return;
    }
    const block = c.block, noun = String(c.label).split(' ')[0].toLowerCase();
    for (const [k, val] of Object.entries(v)) {
      const f = fields.find((g) => g.name === k);
      if (!f) { err(at, `unknown ${noun} setting "${k}" (${fields.map((g) => g.name).join(', ')})`); continue; }
      let value = val;
      if (f.type === 'rgb') { try { value = parseColor(val); } catch (e) { err(at, `${k}: ${e.message}`); continue; } }
      try { Object.assign(out, block.check({ [k]: value })); } catch (e) { err(at, e.message); continue; }
      if (f.needs && known && !has(f.needs) && JSON.stringify(value) !== JSON.stringify(f.off)) {
        err(at, `${k} needs a newer open firmware (feature "${f.needs}")`); delete out[k];
      }
    }
    if (Object.keys(out).length) plan[name] = out;
  }
}

// ---- diff -------------------------------------------------------------------------------------

// The settings calls as one stage of the engine's own (diffed with the options, written after the firmware
// options): { order, diff, read, write, section } like a part's.
const SETTINGS_STAGE = {
  name: 'settings calls',
  order: { diff: 110, read: 75, write: 110 },
  diff(plan, d) {
    for (const call of kbcodeCalls()) {
      if (!plan[call.name]) continue;
      const o = d.fields('options', call.label, plan[call.name], d.c[call.name], (v) => (Array.isArray(v) && v.length === 3 ? toHex(v) : JSON.stringify(v)));
      if (o) d.writes[call.name] = o;
    }
  },
  read: async (k, plan, cur) => { for (const c of kbcodeCalls()) if (plan[c.name]) cur[c.name] = await c.read(k); },
  section: 'options',
  write: async (k, w, x) => {
    const calls = kbcodeCalls().filter((c) => w[c.name]);
    for (const c of calls) { x.onStep(String(c.label).toLowerCase()); await c.write(k, w[c.name]); }
    return calls.length > 0;
  },
};
// the parts (and the settings calls) that take part in a stage, in its order
function stages(stage) {
  return [...kbcodeParts(), SETTINGS_STAGE].filter((p) => typeof p[stage] === 'function').sort((a, b) => orderOf(stage)(a) - orderOf(stage)(b));
}

// plan + what the keyboard has (cur, null = no keyboard) -> { changes: [{ section, text }], writes, problems }.
// cur: what each part's read gave: { profile, unitMm, switches: [per slot], keymaps: { base | fn | fn:mac | fn2 | l1 ...:
//   [128 x 4 bytes] }, lighting, advanced: getAdvancedKeys(), options, pollingRateHz, fwOptions, gamepad,
//   macros: { n: macro | null }, texts: { n: text }, keyActions: { maps: getKeyActions(), modes, entries }, script,
//   <settings call>: its read }. Sections the plan names but cur lacks are written as planned (e.g. another
//   profile is about to become active).
function diff(plan, cur, state = null) {
  const changes = [], writes = {}, problems = [];
  const T = keyTable(plan.model);
  const c = cur ?? {};
  const was = (text) => (cur ? ` (was ${text})` : '');
  const add = (section, text) => changes.push({ section, text });
  // planned fields vs the keyboard's: one change line "label: k v (was old), ..." -> the changed fields, or null
  const fields = (section, label, planned, old, fmt = (v) => JSON.stringify(v)) => {
    const out = {};
    for (const [k, v] of Object.entries(planned)) if (!old || JSON.stringify(old[k]) !== JSON.stringify(v)) out[k] = v;
    if (!Object.keys(out).length) return null;
    add(section, `${label}: ${Object.entries(out).map(([k, v]) => `${k} ${fmt(v, k)}${old ? was(fmt(old[k], k)) : ''}`).join(', ')}`);
    return out;
  };
  const d = { plan, cur, c, state, T, keyName: (slot) => T.bySlot.get(slot)?.name ?? `slot ${slot}`, add, was, fields, writes, problems };
  for (const p of stages('diff')) p.diff(plan, d);
  return { changes, writes, problems };
}

module.exports = Object.assign(module.exports, {
  compile, buildPlan, diff, metaFor, kbcodeCalls, kbcodeParts, partNames, stages, parseColor, keyTable, LAYOUTS, GROUPS, NAMED_COLORS: NAMED, FILE,
  toHex, isObj, fmtMm, show, badValue, listNames, ON,
});
// the lighting effects (features/lighting/kbcode.js), for the IDE's names
Object.defineProperty(module.exports, 'EFFECTS', { enumerable: true, get: () => require('./features/lighting/kbcode').EFFECTS });
