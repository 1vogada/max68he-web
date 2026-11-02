// kbcode part: per-key switch settings (mm): key.actuation() / release() / deadZone() / rapidTrigger() /
// switches() -> plan.switches, compared in the keyboard's units, one bulk write per group of keys getting
// the same new values. Engine: src/kbcode-core.js.
const { SWITCH_LIMITS } = require('../../limits');
const core = require('../../kbcode-core');

const LABEL = { actuation: 'actuation', release: 'release', rtPress: 'rapidTrigger press', rtRelease: 'rapidTrigger release', deadZone: 'deadZone' };
const SWITCH_FIELDS = ['actuation', 'release', 'rtPress', 'rtRelease', 'deadZone', 'rapidTrigger', 'continuousRt'];

module.exports = { calls: [{
  name: 'switches',
  sections: ['switches'],
  api: function (H) {
    return {
      key: (each, list, g) => ({
        actuation(mm) { return each('switch', { fields: { actuation: H.clone(mm) } }); },
        release(mm) { return each('switch', { fields: { release: H.clone(mm) } }); },
        deadZone(mm) { return each('switch', { fields: { deadZone: H.clone(mm) } }); },
        rapidTrigger(v = true) {
          const x = H.clone(v);
          if (typeof x === 'boolean') return each('switch', { fields: { rapidTrigger: x } });
          if (!x || typeof x !== 'object' || H.isArray(x)) { H.problem('rapidTrigger takes true, false or { press, release, continuous }'); return g; }
          const { press, release, continuous, ...rest } = x;
          const fields = { rapidTrigger: true, ...(press !== undefined && { rtPress: press }), ...(release !== undefined && { rtRelease: release }),
            ...(continuous !== undefined && { continuousRt: continuous }) };
          for (const k of H.keysOf(rest)) fields[k] = rest[k];    // unknown names: the host names them
          return each('switch', { fields, rt: true });
        },
        switches(s) { return each('switch', { fields: H.clone(s) ?? {} }); },
      }),
    };
  },
  keyOps: ['switch'],
  plan(x) {
    const switches = new Map();        // slot -> fields
    return {
      ops: {
        switch(o, at) {
          const f = core.isObj(o.fields) ? o.fields : {};
          const clean = {};
          for (const [k, v] of Object.entries(f)) {
            if (!SWITCH_FIELDS.includes(k)) {
              x.err(at, o.rt ? `rapidTrigger takes { press, release, continuous }, not "${k}"` : `unknown switch setting "${k}" (${SWITCH_FIELDS.join(', ')})`);
              continue;
            }
            if (k === 'rapidTrigger' || k === 'continuousRt') {
              if (typeof v !== 'boolean') { x.err(at, `${k === 'continuousRt' ? 'continuous' : k} is true or false, not ${core.show(v)}`); continue; }
              if (k === 'continuousRt' && v && !x.needOpen(at, 'continuous rapid trigger')) continue;
              clean[k] = v;
              continue;
            }
            const [lo, hi] = SWITCH_LIMITS[k];
            if (typeof v !== 'number' || core.badValue(v)) { x.err(at, `${LABEL[k]} is a number of mm, not ${core.show(v)}`); continue; }
            if (v > hi) { x.err(at, `${LABEL[k]} ${v} mm is above ${hi}`); continue; }
            if (v < lo) { x.err(at, `${LABEL[k]} ${v} mm is below ${lo}`); continue; }
            clean[k] = Math.round(v * 1000) / 1000;
          }
          for (const s of o.slots) switches.set(s, { ...switches.get(s), ...clean });
        },
      },
      finish() {
        if (switches.size) x.plan.switches = [...switches].filter(([, f]) => Object.keys(f).length).map(([slot, f]) => ({ key: x.keyName(slot), slot, ...f }));
      },
    };
  },
  order: { plan: 10, diff: 20, read: 10, write: 40 },
  diff(plan, d) {
    if (!plan.switches) return;
    const { c, cur } = d;
    const unit = c.unitMm ?? d.state?.unitMm ?? 0.001;
    const groups = new Map();
    for (const s of plan.switches) {
      const old = c.switches?.[s.slot];
      const settings = {};
      for (const f of SWITCH_FIELDS) {
        if (s[f] === undefined) continue;
        const same = old && (typeof s[f] === 'boolean' ? old[f] === s[f] : Math.round(old[f] / unit) === Math.round(s[f] / unit));
        if (!same) settings[f] = s[f];
      }
      if (!Object.keys(settings).length) continue;
      const k = JSON.stringify(settings);
      if (!groups.has(k)) groups.set(k, { slots: [], settings, olds: [] });
      groups.get(k).slots.push(s.slot);
      groups.get(k).olds.push(old);
    }
    d.writes.switches = [...groups.values()].map(({ slots, settings }) => ({ slots, settings }));
    const { ON, fmtMm } = core;
    for (const g of groups.values()) {
      const parts = Object.entries(g.settings).map(([f, v]) => {
        const olds = g.olds.map((o) => o?.[f]);
        const prev = cur && olds.every((o) => o !== undefined && o === olds[0]) ? olds[0] : undefined;
        const val = typeof v === 'boolean' ? ON(v) : fmtMm(v);
        const name = f === 'rapidTrigger' ? 'rapid trigger' : f === 'continuousRt' ? 'continuous rapid trigger' : LABEL[f];
        return `${name} ${val}${prev !== undefined ? ` (was ${typeof prev === 'boolean' ? ON(prev) : fmtMm(prev)})` : cur ? ' (was mixed)' : ''}`;
      });
      d.add('switches', `${core.listNames(g.slots.map(d.keyName))}: ${parts.join(', ')}`);
    }
  },
  read: async (k, plan, cur, r) => { if (plan.switches && r.perProfile) cur.switches = await k.getSwitches(); },
  section: 'switches',
  write: async (k, w, x) => {
    if (!w.switches?.length) return false;
    for (const g of w.switches) { x.onStep(`switch settings of ${g.slots.length} key${g.slots.length > 1 ? 's' : ''}`); await k.setAllSwitches(g.settings, g.slots); }
    return true;
  },
}], SWITCH_FIELDS };
