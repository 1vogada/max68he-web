// kbcode part: kb.macro(index, text | { text | steps, repeat?, delayMs? }) -> plan.macros. Engine: src/kbcode-core.js.
const P = require('../../protocol');
const { parseKey, textToSteps } = require('../../keys');
const core = require('../../kbcode-core');

module.exports = { calls: [{
  name: 'macro',
  sections: ['macros'],
  api: function (H) {
    return { kb: { macro(index, def) { H.rec('macro', { index: H.clone(index), def: typeof def === 'string' ? { text: def } : H.clone(def) }); return H.kb; } } };
  },
  plan: (x) => ({ ops: {
    macro(o, at) {
      try { P.checkMacroIndex(o.index); } catch (e) { x.err(at, e.message); return; }
      const d = o.def;
      if (!core.isObj(d)) { x.err(at, 'kb.macro(index, "text") or kb.macro(index, { text | steps, repeat?, delayMs? })'); return; }
      const bad = Object.keys(d).filter((k) => !['text', 'steps', 'repeat', 'delayMs'].includes(k));
      if (bad.length) { x.err(at, `macro takes text, steps, repeat and delayMs, not "${bad[0]}"`); return; }
      const repeat = d.repeat ?? 1;
      if (!Number.isInteger(repeat) || repeat < 1 || repeat > 100) { x.err(at, 'macro repeat is 1..100'); return; }
      const delay = d.delayMs ?? 15;
      if (!Number.isInteger(delay) || delay < 1 || delay > 1000) { x.err(at, 'macro delayMs is 1..1000'); return; }
      let steps;
      try {
        if ((d.text === undefined) === (d.steps === undefined)) throw new Error('give text or steps');
        if (d.text !== undefined) {
          if (typeof d.text !== 'string' || !d.text.length || d.text.length > 60) throw new Error('macro text is 1..60 characters');
          steps = textToSteps(d.text, delay);
        } else {
          if (!Array.isArray(d.steps) || !d.steps.length) throw new Error('steps is a list of { key, down, delayMs? }');
          steps = d.steps.map((s, i) => {
            if (!core.isObj(s) || typeof s.down !== 'boolean') throw new Error(`step ${i + 1} is { key, down: true | false, delayMs? }`);
            const v = parseKey(String(s.key));
            if (v[0] !== 0 || v[1] !== 0 || v[3] !== 0 || !v[2]) throw new Error(`step ${i + 1}: ${s.key} is not a plain key (one key per step; hold a modifier with its own step)`);
            const ms = s.delayMs ?? delay;
            if (!Number.isInteger(ms) || ms < 1 || ms > 65535) throw new Error(`step ${i + 1}: delayMs is 1..65535`);
            return { usage: v[2], down: s.down, delayMs: ms };
          });
        }
        P.encodeMacro(steps, repeat);
      } catch (e) { x.err(at, `macro ${o.index}: ${e.message}`); return; }
      x.plan.macros = [...(x.plan.macros ?? []).filter((m) => m.index !== o.index), { index: o.index, repeat, steps, ...(d.text !== undefined && { text: d.text }) }];
    },
  } }),
  order: { diff: 40, read: 90, write: 20 },
  diff(plan, d) {
    if (!plan.macros) return;
    const c = d.c;
    d.writes.macros = [];
    for (const m of plan.macros) {
      const old = c.macros?.[m.index];
      const same = old && old.repeat === m.repeat && old.steps.length === m.steps.length
        && old.steps.every((s, i) => s.usage === m.steps[i].usage && s.down === m.steps[i].down && s.delayMs === m.steps[i].delayMs);
      if (same) continue;
      d.writes.macros.push(m);
      d.add('macros', `Macro ${m.index}: ${m.text !== undefined ? `types ${JSON.stringify(m.text)}` : `${m.steps.length} steps`}${m.repeat > 1 ? `, ${m.repeat} times` : ''}`
        + (d.cur && c.macros && old === null ? ' (this macro can\'t be read back, so it is always written)' : ''));
    }
  },
  read: async (k, plan, cur) => { if (plan.macros) { cur.macros = {}; for (const m of plan.macros) cur.macros[m.index] = await k.getMacro(m.index); } },
  section: 'macros',
  write: async (k, w, x) => {
    if (!w.macros?.length) return false;
    for (const m of w.macros) { x.onStep(`macro ${m.index}`); await k.setMacro(m.index, m.steps, m.repeat); }
    return true;
  },
}] };
