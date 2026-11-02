// Profile, polling rate and sleep timers (stock 0x84 / 0x04, 0x83 / 0x03, 0x91): the 'profile',
// 'reportRate' and 'sleep' blocks of src/schema/stock.json. Pure (no I/O); src/protocol re-exports it.
const { SettingsBlock } = require('../../base/settings-block');
const schema = require('../../schema');

const profile = new SettingsBlock(schema.block('profile'));
const reportRate = new SettingsBlock(schema.block('reportRate'));
const sleep = new SettingsBlock(schema.block('sleep'));

const REPORT_RATES = reportRate.fields[0].values;   // index = wire code
const reportRatePacket = (hz) => reportRate.encode({ pollingRateHz: hz });

module.exports = { REPORT_RATES, reportRatePacket };
Object.defineProperty(module.exports, 'blocks', { value: { profile, reportRate, sleep } });   // for the feature, not re-exported
