// TEMPORARY self-test tool (open firmware 0xFE 18, caps 'selfTest'; firmware common/selftest.h): packets
// and replies. Pure (no I/O). Remove with the firmware tool (SELFTEST=0).
const { command } = require('../../base/command');

const ST = { READ: 0, SET: 1, CLEAR: 2, RESET: 3, KEYS: 4, SEEN: 5, LED: 6, SET_MAX: 14, REAL: 0xffff, IDLE_MS: 10000 };

const pkt = (cmd, data = []) => command('selfTest').packet({ cmd }, data);
// [{ slot, mm | null (real reading) }], ms (0 = until cleared / 10 s idle)
function setPacket(keys, ms = 0) {
  if (!keys.length || keys.length > ST.SET_MAX) throw new Error(`self-test: 1..${ST.SET_MAX} keys per request`);
  const data = [keys.length, ms & 0xff, (ms >> 8) & 0xff, 0];
  for (const { slot, mm } of keys) {
    const cmm = mm === null || mm === undefined ? ST.REAL : Math.max(0, Math.min(400, Math.round(mm * 100)));
    data.push(slot, cmm & 0xff, cmm >> 8);
  }
  return pkt(ST.SET, data);
}
const ledPacket = (slot) => pkt(ST.LED, [slot]);

// the marker every reply of this firmware carries; anything else = no self-test tool
const marked = (r) => r[3] === 0x53 && r[4] === 0x54 && r[5] === 1;
const i32 = (r, i) => r[i] | (r[i + 1] << 8) | (r[i + 2] << 16) | (r[i + 3] << 24);
const u32 = (r, i) => i32(r, i) >>> 0;

function parseRead(r) {
  return { simulating: Boolean(r[8] & 1), keysSimulated: r[9], mods: r[10], modsSeen: r[11], modes: u32(r, 12),
    mouse: { x: i32(r, 16), y: i32(r, 20), wheel: i32(r, 24), buttons: r[28], buttonsSeen: r[29] },
    keyReports: u32(r, 30), mouseReports: u32(r, 34), script: { state: r[38], fault: r[39] } };
}
// [8..39] usage bitmap, [40] modifiers -> { usages: [..], mods }
function parseKeys(r) {
  const usages = [];
  for (let u = 0; u < 256; u++) if ((r[8 + (u >> 3)] >> (u & 7)) & 1) usages.push(u);
  return { usages, mods: r[40] };
}
function parseLed(r) {
  const hex = (a) => (a[0] << 16) | (a[1] << 8) | a[2];
  return { led: r[11] === 0xff ? null : r[11], shown: hex(r.slice(8, 11)), script: r[15] ? hex(r.slice(12, 15)) : null };
}

module.exports = { SELFTEST: ST, selfTestPacket: pkt, selfTestSetPacket: setPacket, selfTestLedPacket: ledPacket, selfTestMarked: marked,
  parseSelfTestRead: parseRead, parseSelfTestKeys: parseKeys, parseSelfTestLed: parseLed };
