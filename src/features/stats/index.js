// Press statistics (open firmware 0xFE 4 / 5, host API 2+): presses per slot since power-up, for the
// Key stats page. REST: POST /api/stats, POST /api/stats/reset; MCP get_key_stats, reset_key_stats. RAM-only on the keyboard.
const P = require('./protocol');

const methods = {
  async getPressCounts() {
    this._requireCustom();
    let total = 0;   // [3..6] of every reply
    const counts = await P.table.readRecords(this.t, {}, { each: (r) => { total = (r[3] | (r[4] << 8) | (r[5] << 16) | (r[6] << 24)) >>> 0; } });
    return { total, counts };
  },

  async resetPressCounts() {
    this._requireCustom();
    await this.t.query(P.pressResetPacket());
    return this.getPressCounts();
  },
};

const routes = {
  'POST /api/stats': async (body, { keyboard, httpError }) => {
    const k = await keyboard();
    if (!k.info.custom || (await k.getCaps()).api < 2) throw httpError(400, 'needs the open firmware (stats build)');
    return k.getPressCounts();
  },
  'POST /api/stats/reset': async (body, { keyboard }) => (await keyboard()).resetPressCounts(),
};

// press counters: the Stats page's check (CAPS api 2+)
async function needStats(k, OPEN_FW) {
  if (!k.info.custom || (await k.getCaps()).api < 2) throw new Error(`key stats need the open firmware (stats build). ${OPEN_FW}`);
}

const mcp = ({ OPEN_FW }) => [{
  name: 'get_key_stats',
  description: 'Key press counts since the keyboard powered up (or since reset_key_stats): total and per key, most pressed first. '
    + `Open firmware with press counters (kept in RAM only). ${OPEN_FW}`,
  run: async (k) => {
    await needStats(k, OPEN_FW);
    const { total, counts } = await k.getPressCounts();
    const names = Object.fromEntries((await k.listKeys()).map((x) => [x.slot, x.name]));
    return { total, keys: counts.map((n, slot) => ({ key: names[slot] ?? `slot ${slot}`, presses: n })).filter((x) => x.presses)
      .sort((a, b) => b.presses - a.presses) };
  },
}, {
  name: 'reset_key_stats',
  description: `Set every key press count back to 0. ${OPEN_FW}`,
  run: async (k) => {
    await needStats(k, OPEN_FW);
    return { total: (await k.resetPressCounts()).total };
  },
}];

module.exports = { id: 'stats', needs: ['pressCounters'], protocol: P, methods, routes, mcp };
