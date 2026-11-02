// The board itself (every board): the active profile, the USB polling rate, the sleep timers, and get_info /
// CLI info that sum it up. Built on the schema blocks 'profile', 'reportRate', 'sleep' (protocol.js).
// Frozen front ends: POST /api/profile, /api/polling; MCP get_info, set_profile, set_polling_rate; CLI info,
// profile, polling. Generated: /api/settings/profile | reportRate | sleep.
const { defineFeature } = require('../../base/feature');
const P = require('./protocol');

const { profile, reportRate, sleep } = P.blocks;
const RATES = P.REPORT_RATES;

const methods = {
  async getProfile() {
    return (await profile.read(this.t)).profile;
  },
  async setProfile(n) {
    if (![0, 1, 2, 3].includes(n)) throw new Error('profile must be 0..3');
    await profile.write(this.t, { profile: n });
    if (this.info?.custom) await this._ensureLibs?.();   // another keymap: its text / macro keys get their library (VM 5)
  },
  // Polling rate in Hz (8000 .. 125), null when the board answers a code outside the list.
  async getReportRate() {
    return (await reportRate.read(this.t)).pollingRateHz;
  },
  async setReportRate(hz) {
    await reportRate.write(this.t, { pollingRateHz: hz });
    return this.getReportRate();
  },
  async getSleepTimers() {
    return sleep.read(this.t);
  },
};

// list_keyboards / select_keyboard run without opening a keyboard (raw MCP tools)
const keyboardsReply = async (fn) => {
  try { return { content: [{ type: 'text', text: JSON.stringify(await fn(), null, 2) }] }; } catch (e) {
    return { content: [{ type: 'text', text: `error: ${e.message}` }], isError: true };
  }
};

const info = async (k) => ({ ...k.info, profile: await k.getProfile(), lighting: await k.getLighting(),
  pollingRateHz: await k.getReportRate() });

module.exports = defineFeature({
  id: 'device',
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
  protocol: P,
  methods,
  settings: [
    { block: profile, get: async (k) => ({ profile: await k.getProfile() }),
      set: async (k, c) => { await k.setProfile(c.profile); return { profile: await k.getProfile() }; }, mcp: false, cli: false },
    { block: reportRate, get: async (k) => ({ pollingRateHz: await k.getReportRate() }),
      set: async (k, c) => ({ pollingRateHz: await k.setReportRate(c.pollingRateHz) }), mcp: false, cli: false },
    { block: sleep, get: (k) => k.getSleepTimers(), mcp: false, cli: false },
  ],
  routes: {
    'POST /api/polling': async (body, { keyboard, httpError }) => {
      if (!RATES.includes(body.hz)) throw httpError(400, 'unsupported polling rate');
      return { pollingRateHz: await (await keyboard()).setReportRate(body.hz) };
    },
    'POST /api/profile': async (body, { keyboard, httpError, state }) => {
      if (![0, 1, 2, 3].includes(body.profile)) throw httpError(400, 'profile must be 0..3');
      const k = await keyboard();
      await k.setProfile(body.profile);
      return state();
    },
  },
  mcp: ({ z, conn, host = {} }) => [{
    name: 'list_keyboards',
    description: 'The supported keyboards plugged in now (key max68he = Attack Shark MAX68HE / X68MAX, open firmware possible; x82he = '
      + 'X82HE Pro, stock firmware only) and which one the tools work on (selected; null = none opened yet: the first plugged in, '
      + 'or MAX68HE_KEYBOARD). Read only, opens nothing.',
    raw: true,
    run: async () => keyboardsReply(() => {
      const models = require('../../models');
      let list = [];
      try { list = models.plugged(); } catch { /* HID enumeration failed: report none */ }
      return { selected: conn?.current?.model?.key ?? host.selectedKeyboard?.() ?? null,
        keyboards: list.map(({ key, name, openFirmware }) => ({ key, name, openFirmware })) };
    }),
  }, {
    name: 'select_keyboard',
    description: 'Work on another plugged-in keyboard from now on (key from list_keyboards: max68he or x82he), like the keyboard picker '
      + 'in the web UI header: the open one is let go, the next tool opens the chosen one. The X82HE Pro runs stock firmware: '
      + 'open-firmware tools refuse it. Writes nothing.',
    input: { key: z.enum(['max68he', 'x82he']).describe('max68he = MAX68HE / X68MAX, x82he = X82HE Pro') },
    raw: true,
    run: async ({ key }) => keyboardsReply(async () => {
      if (!host.selectKeyboard) throw new Error('this MCP server cannot switch keyboards: pick it in the web UI header');
      await host.selectKeyboard(key);
      return { selected: key };
    }),
  }, {
    name: 'get_info',
    description: 'Which keyboard (model max68he = Attack Shark MAX68HE / X68MAX, x82he = X82HE Pro), board id, firmware '
      + '(custom true = the open X68MAX firmware; only the MAX68HE has it, the X82HE Pro always runs stock firmware and refuses '
      + 'every "open firmware" tool), active profile, lighting, polling rate and sleep timers (s).',
    run: async (k) => ({ ...(await info(k)), sleepSeconds: await k.getSleepTimers() }),
  }, {
    name: 'set_profile',
    description: 'Switch the active profile (0-3). Each profile has its own keymap and switch settings.',
    input: { profile: z.number().int().min(0).max(3) },
    run: async (k, { profile: n }) => { await k.setProfile(n); return { profile: await k.getProfile() }; },
  }, {
    name: 'set_polling_rate',
    description: 'Set the USB polling rate in Hz.',
    input: { hz: z.union(RATES.map((v) => z.literal(v))) },
    run: async (k, { hz }) => ({ pollingRateHz: await k.setReportRate(hz) }),
  }],
  cli: [{
    name: 'info',
    help: '  info                         board id, firmware, profile, lighting',
    run: async (kb, rest, f, { out }) => out({ ...(await info(kb)), sleep: await kb.getSleepTimers() }, (d) => console.log(d)),
  }, {
    name: 'profile',
    help: '  profile [0-3]                show or switch profile',
    run: async (kb, rest, f, { num }) => {
      if (rest[0] !== undefined) await kb.setProfile(num(rest[0], 'profile'));
      return console.log(`profile ${await kb.getProfile()}`);
    },
  }, {
    name: 'polling',
    help: '  polling [hz]                 show or set polling rate (8000 4000 2000 1000 500 250 125)',
    run: async (kb, rest, f, { num }) => {
      if (rest[0] !== undefined) return console.log(`polling ${await kb.setReportRate(num(rest[0], 'hz'))} Hz`);
      return console.log(`polling ${await kb.getReportRate()} Hz`);
    },
  }],
});
