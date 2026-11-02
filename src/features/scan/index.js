// Key scan statistics and live timing (open firmware 0xFE 6 / 7): scans/s, passes/s, pass timing,
// and settle / ADC / sample / background settings (not saved). get_scan_stats and POST /api/scan-stats
// are one definition; MCP set_scan_timing; CLI scan. (POST /api/scan-rate, the header's live rate,
// stays in the server: it keeps the previous sample per selected keyboard.)
const P = require('./protocol');

const methods = {
  // Measures for ms milliseconds: scans/s (frames the ADC finished) and passes/s
  // (key-processing loops), plus the board's own pass timing.
  async getScanStats(ms = 1000) {
    this._requireCustom();
    const read = async () => ({ at: process.hrtime.bigint(), s: P.parseScanStats(await this.t.query(P.scanStatsPacket())) });
    const a = await read();
    await new Promise((r) => setTimeout(r, ms));
    const b = await read();
    const sec = Number(b.at - a.at) / 1e9;
    const rate = (k) => Math.round(((b.s[k] - a.s[k]) >>> 0) / sec);
    return { scansPerSec: rate('frames'), passesPerSec: rate('passes'), ...b.s };
  },

  // { settleUs, adcDiv, sample, background, resetMax }; the board applies it between scans.
  async setScanTiming(timing) {
    this._requireCustom();
    const now = P.parseScanStats(await this.t.query(P.scanStatsPacket()));
    const next = { settleUs: now.settleUs, adcDiv: now.adcDiv, sample: now.sample, background: now.background, ...timing };
    return P.parseScanStats(await this.t.query(P.scanTunePacket(next)));
  },
};

const ops = [{
  name: 'get_scan_stats',
  description: ({ OPEN_FW }) => 'Measure the key scan for ~1 s: scans/s (sensor frames), passes/s (key-processing loops), pass timing and the scan settings. ' + OPEN_FW,
  run: (k) => k.getScanStats(1000),
  rest: 'POST /api/scan-stats',
}];

const mcp = ({ z, OPEN_FW }) => [{
  name: 'set_scan_timing',
  description: 'Tune the key scan live (not saved; a replug restores the defaults). settleUs: row settle time; adcDiv: ADC clock = 216 MHz / (adcDiv + 2); '
    + 'sample: ADC sample time code 0-7 (1.5 .. 239.5 cycles); background: background scanning. Check noise with get_key_depths afterwards. ' + OPEN_FW,
  input: {
    settleUs: z.number().int().min(1).max(200).optional(),
    adcDiv: z.number().int().min(0).max(15).optional(),
    sample: z.number().int().min(0).max(7).optional(),
    background: z.boolean().optional(),
    resetMax: z.boolean().optional(),
  },
  run: async (k, t) => k.setScanTiming(t),
}];

const cli = [{
  name: 'scan',
  help: '  scan [--settle us] [--adc-div 0-15] [--sample 0-7] [--background on|off] [--reset]\n'
    + '                               scan rate and timing (open firmware); flags tune it live',
  run: async (kb, rest, f, { out, num }) => {
    const t = {};
    if (f.settle !== undefined) t.settleUs = num(f.settle, 'settle');
    if (f['adc-div'] !== undefined) t.adcDiv = num(f['adc-div'], 'adc-div');
    if (f.sample !== undefined) t.sample = num(f.sample, 'sample');
    if (f.background !== undefined) t.background = f.background === 'on';
    if (f.reset !== undefined) t.resetMax = true;
    if (Object.keys(t).length) await kb.setScanTiming(t);
    return out(await kb.getScanStats(1000), (d) => console.log(d));
  },
}];

module.exports = { id: 'scan', needs: ['scanTiming'], protocol: P, methods, mcp, ops, cli };
