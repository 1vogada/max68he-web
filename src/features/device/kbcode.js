// kbcode parts of the board itself: kb.profile(n) (plan.profile; the engine switches to it before the
// per-profile reads, src/kbcode.js) and kb.pollingRate(hz) (plan.pollingRateHz). Engine: src/kbcode-core.js.
const P = require('../../protocol');
const core = require('../../kbcode-core');

const profile = {
  name: 'profile',
  sections: ['profile'],
  api: function (H) {
    return { kb: { profile(n) { H.rec('profile', { value: H.clone(n) }); return H.kb; } } };
  },
  plan: (x) => ({ ops: {
    profile(o, at) {
      if (![0, 1, 2, 3].includes(o.value)) x.err(at, `profile is 0..3, not ${core.show(o.value)}`);
      else x.plan.profile = o.value;
    },
  } }),
  order: { diff: 10 },
  diff(plan, d) {
    if (plan.profile === undefined || plan.profile === d.c.profile) return;
    d.writes.profile = plan.profile;
    d.add('profile', `Active profile: ${plan.profile}${d.c.profile !== undefined ? ` (was ${d.c.profile})` : ''}`);
  },
};

const pollingRate = {
  name: 'pollingRate',
  sections: ['pollingRateHz'],
  api: function (H) {
    return { kb: { pollingRate(hz) { H.rec('polling', { value: H.clone(hz) }); return H.kb; } } };
  },
  plan: (x) => ({ ops: {
    polling(o, at) {
      if (!P.REPORT_RATES.includes(o.value)) x.err(at, `polling rate is one of ${P.REPORT_RATES.join(', ')} Hz, not ${core.show(o.value)}`);
      else x.plan.pollingRateHz = o.value;
    },
  } }),
  order: { diff: 90, read: 60, write: 80 },
  diff(plan, d) {
    if (plan.pollingRateHz === undefined || plan.pollingRateHz === d.c.pollingRateHz) return;
    d.writes.pollingRateHz = plan.pollingRateHz;
    d.add('options', `Polling rate: ${plan.pollingRateHz} Hz${d.c.pollingRateHz ? ` (was ${d.c.pollingRateHz})` : ''}`);
  },
  read: async (k, plan, cur) => { if (plan.pollingRateHz !== undefined) cur.pollingRateHz = await k.getReportRate(); },
  section: 'options',
  write: async (k, w, x) => {
    if (!w.pollingRateHz) return false;
    x.onStep('polling rate');
    await k.setReportRate(w.pollingRateHz);
    return true;
  },
};

module.exports = { calls: [profile, pollingRate] };
