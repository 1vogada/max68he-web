// A program's parts (script VM 4): the key action sections (rule table, mode colours, mode layers) and
// the code (handlers, constant pool, bytecode). On a keyboard whose key action maps live in the program
// (CAPS 'kaProgram', firmware KEYACT=0) one program holds both: the user's script (a kbcode
// kb.onKeyboard, e.g. the depth colours) and the maps. withSections swaps the key action sections and
// keeps the code byte for byte (absolute jumps and handler entries moved by the size difference), so a
// map write never recompiles or changes the script, and a script upload keeps the maps. Pure.
const V = require('../kbscript-vm');

const KA_KINDS = [V.DATA.RULES, V.DATA.MODES, V.DATA.LAYERS];
const u16 = (c, i) => c[i] | (c[i + 1] << 8);

// program -> { nvars, handlers: [[ev, key, param, entry]] (code only, entries absolute), sections: { kind: bytes },
// body (offset of the code), code (bytes from body) }; null for an empty or malformed program
function split(program) {
  const c = Array.from(program ?? []);
  if (c.length < 5) return null;
  const sec = V.sections(c);
  if (sec.code !== V.VERIFY.OK) return null;
  const handlers = [], sections = {};
  for (let h = 0; h < c[2]; h++) {
    const e = 4 + 6 * h;
    if (c[e] === V.EV.DATA) sections[c[e + 1]] = c.slice(sec.doff[c[e + 1]], sec.doff[c[e + 1]] + sec.len[c[e + 1]]);
    else handlers.push([c[e], c[e + 1], u16(c, e + 2), u16(c, e + 4)]);
  }
  return { nvars: c[1], handlers, sections, body: sec.body, code: c.slice(sec.body) };
}

// true when the program carries key action sections
function hasKeyActions(program) {
  const p = split(program);
  return Boolean(p && KA_KINDS.some((k) => p.sections[k]?.length));
}

// a program from its parts: sections in kind order, then the code moved to its new place
function join({ nvars = 1, handlers = [], sections = {}, body, code }) {
  const data = [V.DATA.RULES, V.DATA.CONSTS, V.DATA.MODES, V.DATA.LAYERS, V.DATA.SEQ, V.DATA.SEQ_ONCE].map((k) => [k, sections[k]]).filter(([, b]) => b && b.length);
  const nh = data.length + handlers.length;
  if (nh > V.LIMITS.HANDLERS) throw new Error(`a program takes at most ${V.LIMITS.HANDLERS} handlers and data sections, this one needs ${nh}`);
  const at = 4 + 6 * nh + data.reduce((n, [, b]) => n + b.length, 0);
  const shift = at - (body ?? at);
  const out = [1, Math.max(1, nvars), nh, data.length ? 4 : 0];   // [3]: the VM it needs (the upload sets it, withAbi)
  for (const [kind, b] of data) out.push(V.EV.DATA, kind, b.length & 0xff, b.length >> 8, 0, 0);
  for (const [ev, key, p, entry] of handlers) { const e = entry + shift; out.push(ev, key, p & 0xff, p >> 8, e & 0xff, e >> 8); }
  for (const [, b] of data) out.push(...b);
  const moved = Array.from(code?.length ? code : [V.OP.HALT]);
  if (shift && code?.length) {
    for (let i = 0; i < moved.length; i += V.opSize(moved[i])) {
      const op = moved[i];
      if (op === V.OP.JMP || op === V.OP.JZ || op === V.OP.JNZ || (op >= V.OP.JFEQ && op <= V.OP.JFGE)) {
        const t = u16(moved, i + 1) + shift;
        moved[i + 1] = t & 0xff; moved[i + 2] = t >> 8;
      }
    }
  }
  return [...out, ...moved];
}

// program with its key action sections replaced by ka = { rules, modes, layers } (null / missing = none);
// the code (handlers, constants, bytecode) stays. base: the program now on the keyboard (or empty).
function withSections(base, ka = {}) {
  const p = split(base) ?? { nvars: 1, handlers: [], sections: {}, body: undefined, code: [] };
  const sections = { ...p.sections, [V.DATA.RULES]: ka.rules ?? null, [V.DATA.MODES]: ka.modes ?? null, [V.DATA.LAYERS]: ka.layers ?? null,
    [V.DATA.SEQ_ONCE]: null };             // a one-off sequence lives until the next write (never kept); the program's own stays
  return join({ ...p, sections, code: p.handlers.length ? p.code : [] });
}

// VM 5: the program with a play sequence section set to steps (bytes, 5 a step; null / [] = none): own = the
// program's own (kept, playSequence() plays it), else the host's one-off. The code and other sections stay.
function withSequence(base, steps, { own = false } = {}) {
  const p = split(base) ?? { nvars: 1, handlers: [], sections: {}, body: undefined, code: [] };
  const kind = own ? V.DATA.SEQ : V.DATA.SEQ_ONCE;
  return join({ ...p, sections: { ...p.sections, [kind]: steps?.length ? Array.from(steps) : null }, code: p.handlers.length ? p.code : [] });
}

// a play sequence section of a program (bytes) or null
function sequenceOf(program, { own = false } = {}) {
  const s = split(program)?.sections[own ? V.DATA.SEQ : V.DATA.SEQ_ONCE];
  return s?.length ? s : null;
}

// true when the program's code calls playSequence() (builtin 25)
function callsPlaySequence(program) {
  const c = Array.from(program ?? []);
  if (c.length < 5 || V.sections(c).code !== V.VERIFY.OK) return false;
  for (let i = V.bodyOf(c); i < c.length; i += V.opSize(c[i])) {
    if ((c[i] === V.OP.CALL && c[i + 1] === V.FN.playSequence) || c[i] === V.OP.CALLS + V.FN.playSequence) return true;
  }
  return false;
}

// the code alone (key action sections dropped): what a keyboard without kaProgram can run; [] when only
// the maps were in it
function codeOnly(program) {
  const p = split(program);
  if (!p) return Array.from(program ?? []);
  if (!p.handlers.length) return [];
  return join({ ...p, sections: { [V.DATA.CONSTS]: p.sections[V.DATA.CONSTS] } });
}

// the key action sections of a program: { rules, modes, layers } (null when missing)
function keySections(program) {
  const p = split(program);
  const get = (k) => (p?.sections[k]?.length ? p.sections[k] : null);
  return { rules: get(V.DATA.RULES), modes: get(V.DATA.MODES), layers: get(V.DATA.LAYERS) };
}

module.exports = { split, join, withSections, withSequence, sequenceOf, callsPlaySequence, codeOnly, keySections, hasKeyActions, KA_KINDS };
