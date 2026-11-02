'use strict';
// kb.curve(...) values in kbcode -> what each place's option takes. A curve arrives from the sandbox as
// { $curve: spec } (kbcode-api.js clone). The keyboard evaluates every place on curve.c (glide.c, gamepad.c,
// the rule walker; docs/HANDOFF.md "Curve: the rewire"); each place keeps its own stored option:
//   mouse keys        { curve, power / steps, invert, start / max (.range), pressFrom / pressTo mm or rampMs (.from) }:
//                     every shape but points (a parameter set has no room for them)
//   a sequence glide  { curve, power / steps / points (4), invert } (move ... over ms): every shape, points as 4
//   gamepad settings  { curve: linear | smooth | aggressive (sqrt) | custom (4 points), deadzoneMm / fullMm (.from) }
//                     (the stored settings hold no exponent / invert / more points)
//   axis from depth   { from, to } mm from .from (linear only: the shape is the gamepad settings' curve)
//   kb.onKeyboard     curve('name', x) on the VM itself (curve.c, VM 5): every shape
// What a place's stored option can't hold is refused with the reason, never approximated. Pure.
const C = require('../../vm/curve');

const isCurve = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && v.$curve !== undefined;
const fail = (msg) => { throw new Error(msg); };
const spec = (v) => { const s = typeof v.$curve === 'string' ? { shape: v.$curve } : { ...v.$curve }; if (s.points && !s.shape) s.shape = 'points'; return s; };
const range = (s, k) => (Array.isArray(s[k]) && s[k].length === 2 && s[k].every(Number.isFinite) ? s[k] : s[k] === undefined ? null : fail(`curve .${k === 'in' ? 'from' : 'range'}(from, to): two numbers`));

// shape + power / steps / invert for the GLIDE_* curves (glide.h: mouse keys, sequences); power = easeIn
function easeOf(s, where, extra = []) {
  const inv = s.invert ? { invert: true } : {};
  if (['linear', 'smooth', 'sqrt'].includes(s.shape)) return { curve: s.shape, ...inv };
  if (['easeIn', 'easeOut', 'easeInOut'].includes(s.shape)) return { curve: s.shape, ...(s.power !== undefined && { power: s.power }), ...inv };
  if (s.shape === 'power') return { curve: 'easeIn', power: s.power, ...inv };
  if (s.shape === 'steps') return { curve: 'steps', steps: s.steps, ...inv };
  if (extra.includes(s.shape)) return null;
  fail(`${where}: curve '${s.shape}' doesn't fit here (no room for its points; use kb.onKeyboard); here: linear, easeIn, easeOut, easeInOut, smooth, sqrt, power, steps${extra.length ? ', ' + extra.join(', ') : ''}`);
}

function mouseKeys(o) {
  const s = spec(o.curve), out = { ...o, ...easeOf(s, 'mouse keys') };
  const r = range(s, 'out'), i = range(s, 'in');
  if (r) { out.start = r[0]; out.max = r[1]; }
  if (i) {
    if (o.speedBy === 'pressure' || o.speedBy === 'both') { out.pressFrom = i[0]; out.pressTo = i[1]; } else {
      if (i[0] !== 0) fail('mouse keys by time: curve .from(0, rampMs) (the ramp starts at the press)');
      out.rampMs = i[1];
    }
  }
  return out;
}

function gamepad(set) {
  const s = spec(set.curve), out = { ...set };
  if (s.invert) fail('gamepad curve: inverted comes with the curve rewire');
  const map = { linear: 'linear', smooth: 'smooth', sqrt: 'aggressive' };
  if (map[s.shape]) out.curve = map[s.shape];
  else if (s.shape === 'points' && s.points?.length === 4) { out.curve = 'custom'; out.points = s.points.map(([x, y]) => [Math.round(x * 255), Math.round(y * 255)]); } else fail(`gamepad curve: linear, smooth, sqrt or 4 points for now, not '${s.shape}'${s.shape === 'points' ? ` with ${s.points?.length} points` : ''}`);
  const i = range(s, 'in');
  if (i) { out.deadzoneMm = i[0]; out.fullMm = i[1]; }
  if (s.out) fail('gamepad curve: the output is the stick (0..100 %), no .range');
  return out;
}

function axisDepth(o) {
  const s = spec(o.from);
  if (s.shape !== 'linear' || s.invert || s.out) fail('axis from depth: a linear curve with .from(mm, mm) for now (other shapes come with the curve rewire)');
  const i = range(s, 'in') ?? fail('axis from depth: kb.curve(\'linear\').from(fromMm, toMm)');
  const { from, ...rest } = o;
  return { ...rest, from: i[0], to: i[1] };
}

function seqMove(st) {
  const s = spec(st.curve), out = { ...st };
  const e = easeOf(s, 'sequence glide', ['points']);
  if (e) Object.assign(out, e);
  else if (s.points.length === 4) {
    out.curve = 'points'; out.points = s.points.map(([x, y]) => [Math.round(x * 255), Math.round(y * 255)]);
    if (s.invert) out.invert = true;
  } else fail(`sequence glide: 4 curve points, not ${s.points.length}`);
  if (s.in || s.out) fail('sequence glide: the move sets dx, dy and ms; the curve takes no .from / .range');
  return out;
}

// every { $curve } in the ops, translated in place where a place takes it; elsewhere an error.
// script ops keep theirs (kbcode-core passes them to the compiler). err(at, message)
function translateOps(ops, err) {
  const walk = (v, at, ctx) => {
    if (Array.isArray(v)) return v.map((x) => walk(x, at, ctx));
    if (v === null || typeof v !== 'object') return v;
    if (isCurve(v)) { err(at, `a kb.curve isn't taken here${ctx ? ` (${ctx})` : ''}: mouse keys (curve), gamepad settings (curve), axisDepth(axis, curve), a sequence move (curve) and kb.onKeyboard(fn, { curves })`); return undefined; }
    let o = v;
    try {
      if (typeof o.mouseKeys === 'string' && isCurve(o.curve)) o = mouseKeys(o);
      else if (o.axis !== undefined && isCurve(o.from)) o = axisDepth(o);
      else if (o.event === 'move' && isCurve(o.curve)) o = seqMove(o);
    } catch (e) { err(at, e.message); o = { ...o }; if (isCurve(o.curve)) delete o.curve; else return undefined; }   // one error, not two
    const r = {};
    for (const [k, x] of Object.entries(o)) { const y = walk(x, at, k); if (y !== undefined) r[k] = y; }
    return r;
  };
  for (const op of ops) {
    if (!op || typeof op !== 'object' || op.op === 'script') continue;
    if (op.op === 'gamepad' && op.settings && isCurve(op.settings.curve)) {
      try { op.settings = gamepad(op.settings); } catch (e) { err(op.at, e.message); delete op.settings.curve; }
    }
    for (const k of Object.keys(op)) if (k !== 'at' && k !== 'op') op[k] = walk(op[k], op.at, null);
  }
}

// kb.onKeyboard(fn, { curves: { name: kb.curve(...) } }) -> { name: spec } checked by curve.js; err(message)
function scriptCurves(curves, err) {
  if (curves === undefined || curves === null) return {};
  if (typeof curves !== 'object' || Array.isArray(curves)) { err('kb.onKeyboard(fn, { curves: { name: kb.curve(...) } })'); return {}; }
  const out = {};
  for (const [name, v] of Object.entries(curves)) {
    if (!isCurve(v)) { err(`curves.${name} is not a kb.curve(...)`); continue; }
    try { C.normalise(spec(v)); out[name] = spec(v); } catch (e) { err(`curves.${name}: ${e.message}`); }
  }
  return out;
}

module.exports = { isCurve, spec, translateOps, scriptCurves, mouseKeys, gamepad, axisDepth, seqMove };
