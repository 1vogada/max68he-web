// kbcode part: kb.keys.<group>.switchType('wooting-lekker-l60-v2' | 'stock' | { fullMm, spanPct, shape, exponent })
// -> plan.switchTypes [{ key, slot, switch }], compared with the keyboard's switch types, one write of the
// switch types block (index.js setSwitchTypes). Open firmware feature "switchTypes". Engine: src/kbcode-core.js.
const core = require('../../kbcode-core');
const PR = require('./presets');

const label = (v) => (typeof v === 'string' ? v : `custom ${v.fullMm} mm${v.shape && v.shape !== 'linear' ? ` ${v.shape}` : ''}`);
// what the keyboard reports for a key (getSwitchTypes keys[].switch, or the model of a custom one)
const sameSwitch = (want, have, types) => {
  if (typeof want === 'string') return want === have;
  const t = types.find((x) => x.preset === null && PR.sameModel(x, { spanPct: 100, shape: 'linear', exponent: 2, ...want }));
  return have === 'custom' && Boolean(t);
};

module.exports = { calls: [{
  name: 'switchTypes',
  sections: ['switchTypes'],
  api: function (H) {
    return { key: (each) => ({ switchType(v) { return each('switchType', { value: H.clone(v) }); } }) };
  },
  keyOps: ['switchType'],
  plan(x) {
    const want = new Map();            // slot -> preset id | model
    return {
      ops: {
        switchType(o, at) {
          const v = o.value;
          if (!x.needFeature(at, 'switchTypes', 'switchType')) return;
          if (typeof v === 'string') {
            if (!PR.byId[v]) { x.err(at, `switchType: unknown switch "${v}" (${PR.PRESETS.map((p) => p.id).join(', ')}, or { fullMm, spanPct, shape, exponent })`); return; }
          } else if (core.isObj(v)) {
            const { fullMm, spanPct = 100, shape = 'linear', exponent = 2, ...rest } = v;
            const extra = Object.keys(rest);
            if (extra.length) { x.err(at, `switchType takes { fullMm, spanPct, shape, exponent }, not "${extra[0]}"`); return; }
            const lim = (k, n) => { const [lo, hi] = PR.LIMITS[k]; return typeof n === 'number' && !core.badValue(n) && n >= lo && n <= hi; };
            if (!lim('fullMm', fullMm)) { x.err(at, `switchType: fullMm is the full travel, ${PR.LIMITS.fullMm.join('..')} mm, not ${core.show(fullMm)}`); return; }
            if (!lim('spanPct', spanPct)) { x.err(at, `switchType: spanPct is ${PR.LIMITS.spanPct.join('..')} %, not ${core.show(spanPct)}`); return; }
            if (!PR.SHAPES.includes(shape)) { x.err(at, `switchType: shape is ${PR.SHAPES.join(', ')}`); return; }
            if (!lim('exponent', exponent)) { x.err(at, `switchType: exponent is ${PR.LIMITS.exponent.join('..')}, not ${core.show(exponent)}`); return; }
          } else { x.err(at, `switchType takes a switch name (${PR.PRESETS.map((p) => p.id).join(', ')}) or { fullMm, ... }, not ${core.show(v)}`); return; }
          for (const s of o.slots) want.set(s, v);
        },
      },
      finish() {
        if (!want.size) return;
        x.plan.switchTypes = [...want].map(([slot, v]) => ({ key: x.keyName(slot), slot, switch: v }));
        const kinds = new Set([...want.values()].filter((v) => v !== 'stock').map((v) => JSON.stringify(v)));
        if (kinds.size > 3) x.err(null, `switchType: at most 3 switch types besides the stock switch (this script uses ${kinds.size})`);
      },
    };
  },
  order: { plan: 15, diff: 25, read: 15, write: 45 },
  diff(plan, d) {
    if (!plan.switchTypes) return;
    const have = d.c.switchTypes;
    const bySlot = new Map((have?.keys ?? []).map((k) => [k.slot, k.switch]));
    const groups = new Map();
    for (const s of plan.switchTypes) {
      const old = bySlot.get(s.slot);
      if (have && old !== undefined && sameSwitch(s.switch, old, have.types)) continue;
      const k = JSON.stringify(s.switch);
      if (!groups.has(k)) groups.set(k, { value: s.switch, slots: [], olds: [] });
      groups.get(k).slots.push(s.slot); groups.get(k).olds.push(old);
    }
    if (!groups.size) return;
    d.writes.switchTypes = Object.fromEntries([...groups.values()].flatMap((g) => g.slots.map((s) => [String(s), g.value])));
    for (const g of groups.values()) {
      const prev = have && g.olds.every((o) => o !== undefined && o === g.olds[0]) ? ` (was ${g.olds[0]})` : have ? ' (was mixed)' : '';
      d.add('switchTypes', `${core.listNames(g.slots.map(d.keyName))}: switch ${label(g.value)}${prev}`);
    }
  },
  read: async (k, plan, cur) => { if (plan.switchTypes) cur.switchTypes = await k.getSwitchTypes(); },
  section: 'switchTypes',
  write: async (k, w, x) => {
    if (!w.switchTypes) return false;
    x.onStep('switch types');
    await k.setSwitchTypes(w.switchTypes);
    return true;
  },
}] };
