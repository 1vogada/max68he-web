// Per-key travel calibration (open firmware with the 'calibration' feature,
// 0xFE 15/16). While a run is on, the keyboard mutes every key and shows its
// progress on the LEDs; the user presses each key to the bottom once.
// calibrate_keys and POST /api/calibration are one definition; POST /api/calibration/spans; MCP get_calibration (read only).
// Its packets stay out of src/protocol (as before); src/calibration.js re-exports them.
// Requests: the 'calibrationStatus' block and 'calibrationSpans' table of src/schema/firmware.json.
const P = require('../../protocol/core');
const { PagedTable } = require('../../base/paged-table');
const { SettingsBlock } = require('../../base/settings-block');
const schema = require('../../schema');

const statusBlock = new SettingsBlock(schema.block('calibrationStatus'));
const spans = new PagedTable(schema.table('calibrationSpans'));
const ACTIONS = Object.fromEntries(statusBlock.def.params.action.values.map((a, i) => [a, i]));

const statusPacket = (action = 'status') => statusBlock.getPacket({ action });
const spansPacket = (start, peaks) => spans.packet(spans.def.read, { start, peaks: peaks ? 1 : 0 });

function parseStatus(r) {
  const last = r[12] > 127 ? r[12] - 256 : r[12];
  return { running: r[8] === 1, keys: r[9], doneThisRun: r[10], calibratedKeys: r[11],
    lastFinish: last < 0 ? 'flash error' : last, assumedSpan: r[13] | (r[14] << 8) };
}

const protocol = { ACTIONS, statusPacket, spansPacket, parseStatus };

const methods = {
  async _requireCalibration() {
    this._requireCustom();
    if (!(await this.getCaps()).features.includes('calibration')) {
      throw Object.assign(new Error('this firmware has no calibration (flash a newer open-firmware build)'), { status: 400 });
    }
  },

  // action: status | start | finish (keeps the measured keys, saves) | cancel | reset (all keys back to the default, saves)
  async calibration(action = 'status') {
    if (!(action in ACTIONS)) throw Object.assign(new Error(`action is ${Object.keys(ACTIONS).join(', ')}`), { status: 400 });
    await this._requireCalibration();
    const r = await this.t.query(statusPacket(action));
    if (action === 'finish' || action === 'reset') {          // the board saves on its next pass
      await new Promise((res) => setTimeout(res, 150));
      return parseStatus(await this.t.query(statusPacket()));
    }
    return parseStatus(r);
  },

  // per slot: { slot, span (stored counts, 0 = default), peak (this run) }
  async calibrationSpans() {
    await this._requireCalibration();
    const span = await spans.readRecords(this.t, { peaks: 0 }), peak = await spans.readRecords(this.t, { peaks: 1 });
    return span.map((s, slot) => ({ slot, span: s, peak: peak[slot] }));
  },
};

const ops = [{
  name: 'calibrate_keys',
  description: ({ OPEN_FW }) => 'Per-key travel calibration. start: the keyboard mutes every key and the user presses each key to the bottom once '
    + '(LEDs: red to do, yellow pressed, green done); status: progress; finish: keep and save the measured keys; cancel; '
    + 'reset: every key back to the default range (saved). ' + OPEN_FW,
  input: (z) => ({ action: z.enum(['status', 'start', 'finish', 'cancel', 'reset']) }),
  run: (k, { action }) => k.calibration(action),
  // status / start / finish / cancel / reset; the web API defaults to status
  rest: { route: 'POST /api/calibration', args: (body) => ({ action: String(body.action ?? 'status') }) },
}];

const mcp = ({ z, OPEN_FW }) => [{
  name: 'get_calibration',
  description: 'Calibration progress (as calibrate_keys status) and, with spans, each key\'s stored travel span (sensor counts; 0 = the '
    + `default range) and its peak in the running calibration (sensor counts). Read only. Open firmware feature "calibration". ${OPEN_FW}`,
  input: { spans: z.boolean().optional().describe('also the per-key spans (default false)') },
  run: async (k, { spans: withSpans = false }) => {
    const status = await k.calibration('status');
    if (!withSpans) return status;
    const names = Object.fromEntries((await k.listKeys()).map((x) => [x.slot, x.name]));
    return { ...status, keys: (await k.calibrationSpans()).filter((x) => names[x.slot]).map((x) => ({ key: names[x.slot], ...x })) };
  },
}];

const routes = {
  'POST /api/calibration/spans': async (body, { keyboard }) => ({ keys: await (await keyboard()).calibrationSpans() }),
};

module.exports = { id: 'calibration', needs: ['calibration'], calibrationProtocol: protocol, methods, routes, mcp, ops };
