// kbcode part: kb.options({ antiMistouch?, rtStability?, wasdSwap? }) -> plan.options. Engine: src/kbcode-core.js.
const core = require('../../kbcode-core');

module.exports = { calls: [{
  name: 'options',
  sections: ['options'],
  api: function (H) {
    return { kb: { options(o) { H.rec('options', { value: H.opts(o) }); return H.kb; } } };
  },
  plan: (x) => ({ ops: {
    options(o, at) {
      const v = o.value;
      if (!core.isObj(v)) { x.err(at, 'kb.options({ antiMistouch?, rtStability?, wasdSwap? })'); return; }
      const out = { ...x.plan.options };
      for (const [k, val] of Object.entries(v)) {
        if (k === 'antiMistouch' || k === 'wasdSwap') { if (typeof val !== 'boolean') x.err(at, `${k} is true or false`); else out[k] = val; } else if (k === 'rtStability') {
          if (![0, 25, 50, 75, 100, 125].includes(val)) x.err(at, `rtStability is 0..125 in steps of 25, not ${core.show(val)}`); else out.rtStability = val;
        } else if (k === 'os') {
          if (val !== 'win') x.err(at, 'the driver has no way to set the OS mode (every options write sends "win"); for a Mac Fn layer use remap(value, { layer: "fn", os: "mac" })');
        } else x.err(at, `unknown option "${k}" (antiMistouch, rtStability, wasdSwap)`);
      }
      if (Object.keys(out).length) x.plan.options = out;
    },
  } }),
  order: { diff: 80, read: 50, write: 70 },
  diff(plan, d) {
    if (!plan.options) return;
    const o = d.fields('options', 'Options', plan.options, d.c.options);
    if (o) d.writes.options = o;
  },
  read: async (k, plan, cur) => { if (plan.options) cur.options = await k.getOptions(); },
  section: 'options',
  write: async (k, w, x) => {
    if (!w.options) return false;
    x.onStep('options');
    await k.setOptions(w.options);
    return true;
  },
}] };
