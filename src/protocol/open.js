// Open (fun60-derived) firmware packets that no feature folder owns yet: its lighting modes,
// claim / inject, key events. Pure (no I/O).
const { HOST } = require('./core');
const { command } = require('../base/command');

// ---- open (fun60-derived) firmware only --------------------------------------
// Never send these to stock firmware: Keyboard checks info.custom first.
const CUSTOM_MODE = { live: 0x41, droplet: 0x42 };

// Effects only the open firmware renders (fx.c, droplet.c). Same SET_LEDPARAM
// packet; Keyboard.setLighting refuses them on stock firmware.
const OPEN_LIGHT_MODES = {
  0x40: 'Random rainbow', 0x42: 'Droplet', 0x43: 'Reactive', 0x44: 'Ripple (firmware)', 0x45: 'Heatmap',
  0x46: 'Key depth', 0x47: 'Starlight', 0x48: 'Rain', 0x49: 'Fire', 0x4a: 'Aurora', 0x4b: 'Splash',
  // pressure effects (pfx.c), host API 3+
  0x4c: 'Trampoline', 0x4d: 'Liquid dye', 0x4e: 'Frost', 0x4f: 'Lava lamp', 0x50: 'Charge shot',
  0x51: 'Impact', 0x52: 'Sparks', 0x53: 'Lightning', 0x54: 'Gravity', 0x55: 'Squeeze',
  0x56: 'Actuation trainer', 0x57: 'WASD gauge', 0x58: 'Spotlight', 0x59: 'Pressure paint',
};
// which open modes a board offers: base ones always (Droplet unless a custom build left it out),
// fx.c with 'fxEffects', pfx.c with host API 3+ (and 'pressureFx' once CAPS has its third word)
function openModesFor(caps) {
  const feats = caps?.features ?? [];
  return Object.fromEntries(Object.entries(OPEN_LIGHT_MODES).filter(([k]) => {
    const m = Number(k);
    if (m === CUSTOM_MODE.droplet && caps) return feats.includes('droplet');
    if (BASE_OPEN_LIGHT_MODES.includes(m)) return true;
    if (m >= 0x4c) return (caps?.api ?? 0) >= 3 && (!caps.caps3 || feats.includes('pressureFx'));
    return feats.includes('fxEffects');
  }));
}
// the effects every open firmware has; the rest need the 'fxEffects' capability
const BASE_OPEN_LIGHT_MODES = [0x40, 0x42];   // (used by openModesFor below)


// Lighting packet for a custom-firmware-only mode (same SET_LEDPARAM layout).
function customModePacket(mode, brightness = 4, rgb = [0, 0, 0]) {
  if (!Object.values(CUSTOM_MODE).includes(mode)) throw new Error('not a custom-firmware mode');
  if (!Number.isInteger(brightness) || brightness < 0 || brightness > 4) throw new Error('brightness is 0..4');
  const [r, g, b] = rgb.map((v) => Math.max(0, Math.min(255, v | 0)));
  return command('customMode').packet({ mode, brightness, r, g, b });
}

// claim[slot] truthy = software handles that key. One packet per 56 slots.
function claimPackets(claimBySlot) {
  const out = [];
  for (let start = 0; start < claimBySlot.length; start += 56) {
    const chunk = claimBySlot.slice(start, start + 56).map((c) => (c ? 1 : 0));
    out.push(command('claim').packet({ start, n: chunk.length }, chunk));
  }
  return out;
}
const releaseAllPacket = () => command('releaseAll').packet();

// Keys the firmware presses for software: modifier bits + up to 6 HID usages.
function injectPacket(modifiers = 0, usages = []) {
  if (usages.length > 6) throw new Error('at most 6 keys at once');
  return command('inject').packet({ modifiers }, usages);
}

// Input report from the open firmware: [5?, 0xA1, slot, down].
function parseKeyEvent(data) {
  const d = data[0] === 5 ? data.slice(1) : data;
  if (d.length < 3 || d[0] !== HOST.EVENT_KEY) return null;
  return { slot: d[1], down: d[2] === 1 };
}

module.exports = {
  CUSTOM_MODE, OPEN_LIGHT_MODES, openModesFor, BASE_OPEN_LIGHT_MODES, customModePacket, claimPackets, releaseAllPacket, injectPacket, parseKeyEvent,
};
