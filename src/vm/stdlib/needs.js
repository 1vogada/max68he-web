// Which standard libraries a program needs on this keyboard (index.js withLibs({ need })): a library goes
// with an upload only when something can use it, so the program store isn't spent on unused ones.
// - text: a text key ([11, 0, n, 0] on the base map, a Fn layer or a user layer), the program calls
//   typeText(), or a key action rule types a text (TEXT output);
// - macros: a macro key ([9, mode, n, 0] on any of those maps);
// - holdbar: a requested flash (the program calls flash(), a FLASH rule), or the hold bar / a mode flash is
//   on and some rule holds (HOLD) or changes a mode (a MODE output, the program calls mode()).
// Whatever can't be read counts as needed (a key must never go dead). codeNeeds / valueNeeds are pure;
// readNeeds reads the keyboard (kb: the Keyboard). Write paths call kb._ensureLibs() (features/script).
'use strict';
const V = require('../../kbscript-vm');
const PP = require('../program-parts');
const RT = require('../rule-table');

const ALL = { text: true, macros: true, holdbar: true };
const NONE = () => ({ text: false, macros: false, holdbar: false, holds: false });

function calls(code) {
  const out = new Set();
  const c = Array.from(code ?? []);
  if (c.length < 5 || V.sections(c).code !== V.VERIFY.OK) return out;
  for (let i = V.bodyOf(c); i < c.length; i += V.opSize(c[i])) {
    if (c[i] === V.OP.CALL) out.add(c[i + 1]);
    else if (c[i] >= V.OP.CALLS && c[i] < 0xe0) out.add(c[i] - V.OP.CALLS);
  }
  return out;
}

// the program alone: { text, macros: false, holdbar (a flash request), holds (a hold / mode rule or mode()) }
function codeNeeds(code) {
  const n = NONE();
  const f = calls(code);
  n.text = f.has(V.FN.typeText);
  n.holdbar = f.has(V.FN.flash);
  n.holds = f.has(V.FN.mode);
  const rules = PP.split(code)?.sections?.[V.DATA.RULES];
  if (rules?.length) {
    try {
      for (const m of RT.decode(rules)) for (const r of m.rules) {
        if (r.output === RT.O.TEXT) n.text = true;
        if (r.output === RT.O.FLASH) n.holdbar = true;
        if (r.output === RT.O.MODE || r.trigger === 3) n.holds = true;
      }
    } catch { Object.assign(n, ALL, { holds: true }); }
  }
  return n;
}

// 4-byte key values (any maps): text / macro keys
function valueNeeds(values, n = NONE()) {
  for (const v of values ?? []) {
    if (!v) continue;
    if (v[0] === 11) n.text = true;
    if (v[0] === 9) n.macros = true;
  }
  return n;
}

// the key action engine's maps (spec form, getKeyActions): text / flash / hold / mode rules
function ruleNeeds(maps, n = NONE()) {
  for (const m of maps ?? []) for (const r of m?.rules ?? []) {
    const d = r?.do ?? {};
    if (d.text !== undefined) n.text = true;
    if (d.flash !== undefined) n.holdbar = true;
    if (r.when === 'hold' || d.mode !== undefined || d.leaveAllModes) n.holds = true;
  }
  return n;
}

// the hold bar or a mode flash is on (firmware options; unreadable = on)
function barOn(o) {
  if (!o || o.holdBar !== false) return true;
  return !Array.isArray(o.modeFlash) || o.modeFlash.some((e) => e && (e.enter !== false || e.leave !== false));
}

// what the keyboard needs for this program (code: the program, libraries or not): { text, macros, holdbar }
async function readNeeds(kb, code, features) {
  const has = (f) => features.includes(f);
  const want = { text: has('textProgram'), macros: has('macroProgram'), holdbar: has('barProgram') };
  const n = codeNeeds(code);
  const safe = async (what, fn) => { try { await fn(); } catch { Object.assign(n, what); } };
  if (want.text || want.macros) {
    await safe({ text: true, macros: true }, async () => valueNeeds(await kb.getKeymap(), n));
    await safe({ text: true, macros: true }, async () => valueNeeds(await kb.getFnKeymap(), n));
    if (has('optionsLayers')) for (const l of [1, 2, 3]) await safe({ text: true, macros: true }, async () => valueNeeds(await kb.getLayer(l), n));
    if (has('fnLayers')) for (const l of [2, 3, 4]) await safe({ text: true, macros: true }, async () => valueNeeds(await kb.getFnLayer(l), n));
  }
  if (has('keyActions') && !has('kaProgram')) await safe({ text: true, holdbar: true }, async () => ruleNeeds(await kb.getKeyActions(), n));
  if (want.holdbar && !n.holdbar && n.holds) await safe({ holdbar: true }, async () => { if (barOn(await kb.getFirmwareOptions())) n.holdbar = true; });
  return { text: want.text && n.text, macros: want.macros && n.macros, holdbar: want.holdbar && n.holdbar };
}

module.exports = { ALL, codeNeeds, valueNeeds, ruleNeeds, barOn, readNeeds };
