// The standard library: default programs (behaviour that used to be native firmware) the driver adds to
// every program it uploads to a keyboard whose firmware runs them as code (REFACTOR.md "Every behaviour
// feature migrates to code"). Each entry: { id, caps (the CAPS name a firmware with it reports), SOURCE
// (kbcode kb.onKeyboard) }. Old firmware (without the caps) keeps its native path and gets nothing.
// A library is compiled for the keyboard's model with its variables after the user's (varBase), squeezed
// without a constant pool (one per program: the user's), and appended after the user's code: handlers
// after theirs, code after theirs. stripLibs takes it off again (a backup / re-upload never doubles it).
// Pure. Append new libraries to LIBS (keep both sides on a merge); never reorder.
const { compileScript } = require('../../kbscript');
const { squeeze } = require('../squeeze');
const { keyTable } = require('../../kbcode-core');
const PP = require('../program-parts');
const V = require('../../kbscript-vm');

// native: the smaller variant for firmware whose builtins 42..44 do the fixed work (its own CAPS name)
const LIBS = [
  { ...require('./holdbar'), caps: 'barProgram', native: { ...require('./holdbar-native'), caps: 'barDraw' } },   // the hold bar + mode flash (firmware holdbar.c before)
  { ...require('./text'), caps: 'textProgram', alone: true, native: { ...require('./text-native'), caps: 'textStep' } },     // text keys, typeText (text.c before); timer 7
  { ...require('./macros'), caps: 'macroProgram', alone: true, native: { ...require('./macros-native'), caps: 'macroStep' } },  // macro keys (macro.c before); timer 6
];
// the form of a library a keyboard with these features runs (its native variant when the firmware has it)
const variant = (lib, features = []) => (lib.native && features.includes(lib.native.caps) ? lib.native : lib);

const cache = new Map();
// a library's program for `model` with its globals from varBase: plain bytes, squeezed (no pool)
function compileLib(lib, { model = 'max68he', varBase = 0 } = {}) {
  const k = `${lib.id}/${lib.caps}/${model}/${varBase}`;
  if (cache.has(k)) return cache.get(k);
  const T = keyTable(model);
  const s = lib.SOURCE.trim();
  const fn = s.slice('kb.onKeyboard('.length, s.lastIndexOf(')'));
  const r = compileScript(fn, { keySlot: (n) => T.byName.get(String(n).trim().toLowerCase())?.slot, varBase });
  if (!r.ok) throw new Error(`standard library ${lib.id}: ${r.errors.map((e) => `${e.line}:${e.col} ${e.message}`).join('; ')}`);
  const out = squeeze(r.bytes, { noPool: true }).bytes;
  cache.set(k, out);
  return out;
}

const u16 = (c, i) => c[i] | (c[i + 1] << 8);
const isAbs = (op) => op === V.OP.JMP || op === V.OP.JZ || op === V.OP.JNZ || (op >= V.OP.JFEQ && op <= V.OP.JFGE);
// every library's code starts with a marker, PUSH32 0x5B1B<index><varBase>; DROP (2 instructions a run), so
// stripLibs finds it again whatever version of the library it is
const MARK = 0x5b1b0000;
const marker = (index, varBase) => { const m = (MARK | (index << 8) | varBase) >>> 0; return [V.OP.PUSH32, m & 0xff, (m >>> 8) & 0xff, (m >>> 16) & 0xff, m >>> 24, V.OP.DROP]; };
const markAt = (c, i) => c[i] === V.OP.PUSH32 && c[i + 5] === V.OP.DROP && c[i + 4] === 0x5b && c[i + 3] === 0x1b ? { index: c[i + 2], varBase: c[i + 1] } : null;

// program + library -> one program (the library's handlers and code after the program's)
function append(code, lib, model, features = []) {
  const index = LIBS.indexOf(lib);
  lib = variant(lib, features);
  const base = PP.split(code) ?? { nvars: 0, handlers: [], sections: {}, body: 4, code: [] };
  const varBase = base.code.length || base.handlers.length ? Math.max(1, base.nvars) : 0;
  const L = PP.split(compileLib(lib, { model, varBase }));
  const at = base.body + base.code.length;              // the library's code in the program's frame
  const mk = marker(index, varBase);
  const move = (t) => t - L.body + at + mk.length;
  const lc = L.code.slice();
  for (let i = 0; i < lc.length; i += V.opSize(lc[i])) {
    if (!isAbs(lc[i])) continue;
    const t = move(u16(lc, i + 1));
    lc[i + 1] = t & 0xff; lc[i + 2] = t >> 8;
  }
  if (L.handlers[0]?.[3] !== L.body) throw new Error(`standard library ${lib.id}: its handler must start the code`);
  const hs = L.handlers.map(([ev, key, p, e], i) => [ev, key, p, i ? move(e) : at]);   // the first runs the marker, then the library
  const out = PP.join({ nvars: L.nvars, handlers: [...base.handlers, ...hs], sections: base.sections, body: base.body, code: [...base.code, ...mk, ...lc] });
  return V.withAbi(out, 5);
}

// the libraries a keyboard with these CAPS names runs; need ({ holdbar, text, macros }: needs.js) keeps
// only those something on the keyboard uses (left out: all)
const libsFor = (features = [], need = null) => LIBS.filter((l) => features.includes(l.caps) && (!need || need[l.id]));

// code without the libraries at its end: { code, libs: [ids] } (by their markers: any version of them)
function stripLibs(code) {
  const c = Array.from(code ?? []);
  const p = PP.split(c);
  if (!p) return { code: c, libs: [] };
  let cut = -1, varBase = 0;
  const libs = [];
  for (const [, , , e] of p.handlers) {
    const m = markAt(c, e);
    if (!m) continue;
    libs.push(LIBS[m.index]?.id ?? `lib ${m.index}`);
    if (cut < 0 || e < cut) { cut = e; varBase = m.varBase; }
  }
  if (cut < 0) return { code: c, libs: [] };
  const handlers = p.handlers.filter(([, , , e]) => e < cut);
  const user = cut - p.body;
  if (!handlers.length && !Object.keys(p.sections).length) return { code: [], libs };
  return { code: V.withAbi(PP.join({ nvars: Math.max(1, varBase), handlers, sections: p.sections, body: p.body, code: user ? p.code.slice(0, user) : [] }), 5), libs };
}

// the program as a keyboard with these features gets it: the user's code (any library taken off) and
// the libraries its firmware runs. An empty program stays empty where nothing could drive a library
// without one (key action maps in the program: no program, no rules); on an engine keyboard the
// library runs alone.
// need: { holdbar, text, macros } (needs.js readNeeds), null = every library the firmware runs.
function withLibs(code, { features = [], model = 'max68he', vm = 5, need = null } = {}) {
  const libs = vm >= 5 ? libsFor(features, need) : [];
  if (!libs.length) return stripLibs(code).code;   // older firmware: never the library (it would be refused)
  let c = stripLibs(code).code;
  if (!c.length && features.includes('kaProgram') && !libs.some((l) => l.alone)) return [];   // alone: works without a program (text / macro keys)
  for (const lib of libs) c = append(c, lib, model, features);
  return c;
}

module.exports = { LIBS, compileLib, libsFor, variant, withLibs, stripLibs };
