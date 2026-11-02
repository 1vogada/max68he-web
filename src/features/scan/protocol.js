// Scan statistics and timing (0xFE 6 / 7): the 'scanTiming' block of src/schema/firmware.json gives the requests
// (the tune values ride in the header); parseScanStats reads the reply. Pure (no I/O).
const { SettingsBlock } = require('../../base/settings-block');
const schema = require('../../schema');

const block = new SettingsBlock(schema.block('scanTiming'), { scanStats: {}, sections: { decode: () => ({}), encode: () => [] } });

// Scan timing (0xFE 6 read / 7 tune). ADC divider: clock = 216 MHz / (div + 2).
// Sample time codes 0..7 = 1.5, 7.5, 13.5, 28.5, 41.5, 55.5, 71.5, 239.5 ADC cycles.
const ADC_SAMPLE_CYCLES = [1.5, 7.5, 13.5, 28.5, 41.5, 55.5, 71.5, 239.5];
const scanStatsPacket = () => block.getPacket();
function scanTunePacket({ settleUs = 0, adcDiv = 0, sample = 0, background = true, resetMax = false } = {}) {
  if (settleUs && !(settleUs >= 1 && settleUs <= 200)) throw new Error('settle is 1..200 us');
  if (adcDiv < 0 || adcDiv > 15) throw new Error('ADC divider code is 0..15');
  if (sample < 0 || sample > 7) throw new Error('sample time code is 0..7');
  return block.encode({ settleUs, adcDiv, sample, background, resetMax });
}
function parseScanStats(r) {
  const u32 = (o) => (r[o] | (r[o + 1] << 8) | (r[o + 2] << 16) | (r[o + 3] << 24)) >>> 0;
  const u16 = (o) => r[o] | (r[o + 1] << 8);
  // where a pass spends its time (firmware with the 'sectionTime' feature), microseconds
  const sections = Object.fromEntries(['scan', 'hall', 'logic', 'reports', 'lightsAndSave'].map((k, n) => [k, u16(44 + 2 * n) / 10]));
  return {
    sections,
    frames: u32(8), passes: u32(12),
    passAvgUs: u32(16) / 1000, passMaxUs: u32(20) / 1000, ledRenderMaxUs: u32(24) / 1000,
    framesPerPass: u32(28) / 100,
    settleUs: r[32], adcDiv: r[33], adcMHz: 216 / (r[33] + 2), sample: r[34], sampleCycles: ADC_SAMPLE_CYCLES[r[34]],
    background: r[35] === 1, adcTimeouts: u32(36),
    // start-up check, background vs blocking frame (mean counts); null = not run; aligned is ~1, a shifted scan ~400 and is refused
    scanCheckDiff: (r[40] | (r[41] << 8)) === 0xffff ? null : r[40] | (r[41] << 8),
  };
}

module.exports = {
  scanStatsPacket, scanTunePacket, parseScanStats,
};
