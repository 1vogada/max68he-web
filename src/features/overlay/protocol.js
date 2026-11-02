// Overlay (0xFB) and live frames (0xF5): the 'overlay', 'clearOverlay' and 'liveFrame' commands of
// src/schema/firmware.json. Pure (no I/O); src/protocol re-exports them.
const { command } = require('../../base/command');

const byte = (v) => Math.max(0, Math.min(255, v | 0));

// Per-key colours over the running effect; [0,0,0] = transparent. ttlMs up to 25.5 s.
function overlayPackets(rgbByLed, ttlMs = 2000) {
  const ttl = Math.max(1, Math.min(255, Math.round(ttlMs / 100)));
  const out = [];
  for (let start = 0; start < rgbByLed.length; start += 18) {
    const chunk = rgbByLed.slice(start, start + 18);
    out.push(command('overlay').packet({ start, n: chunk.length, ttl }, chunk.flatMap((c) => (c ?? [0, 0, 0]).map(byte))));
  }
  return out;
}
const clearOverlayPacket = () => command('clearOverlay').packet();

// Live frame packets (FEA_LIVE_LEDS 0xF5): [0xF5, start, n<=18] + RGB from byte 8.
function liveFramePackets(rgbByLed) {
  const out = [];
  for (let start = 0; start < rgbByLed.length; start += 18) {
    const chunk = rgbByLed.slice(start, start + 18);
    out.push(command('liveFrame').packet({ start, n: chunk.length }, chunk.flatMap((rgb) => rgb.map(byte))));
  }
  return out;
}

module.exports = {
  overlayPackets, clearOverlayPacket, liveFramePackets,
};
