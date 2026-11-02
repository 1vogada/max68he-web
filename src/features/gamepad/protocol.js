// On-board gamepad (open firmware 0xFD, gamepad.h): settings (the 'gamepad' block of
// src/schema/firmware.json) and key bindings. Pure (no I/O); src/protocol re-exports it.
const { SLOTS, checkSlot } = require('../../protocol/core');
const { PagedTable } = require('../../base/paged-table');
const { SettingsBlock } = require('../../base/settings-block');
const schema = require('../../schema');

// Targets in firmware order: index + 1 is the wire value, 0 = none. Same names
// as analog.js. Distances on the wire are centi-mm (u16 LE).
const GAMEPAD_TARGETS = ['lx-', 'lx+', 'ly-', 'ly+', 'rx-', 'rx+', 'ry-', 'ry+', 'lt', 'rt',
  'a', 'b', 'x', 'y', 'lb', 'rb', 'back', 'start', 'ls', 'rs', 'up', 'down', 'left', 'right',
  // analog mouse (open firmware with the mouse collection)
  'mouse-left', 'mouse-right', 'mouse-up', 'mouse-down', 'mouse1', 'mouse2', 'mouse3', 'wheel-up', 'wheel-down'];
// 'custom' and the payload from [11] on need caps 'gamepadPlus' (older firmware refuses curve 4
// and ignores the rest): [11] flags (bit0 square, bit1 snappy), [12] anti-deadzone %, [13] diagonal
// angle (0 = off, 10..80), [14..21] curve points x0 y0 .. x3 y3 (all 0 = keep), [22] output type.
const GAMEPAD_CURVES = schema.block('gamepad').fields.find((f) => f.name === 'curve').values;
// [22] the USB gamepad mode (caps 'xinput', firmware xinput.h): hid (DirectInput), xinput (Xbox 360
// controller, Windows), off; GET [23] the mode in use, bit 7 = XInput fell back to HID
const GAMEPAD_OUTPUTS = schema.block('gamepad').fields.find((f) => f.name === 'output').values;
const GP_LINEAR_POINTS = [[0, 0], [85, 85], [170, 170], [255, 255]];
const cmm = (mm) => Math.max(0, Math.min(400, Math.round(mm * 100)));

const gamepadGetPacket = () => block.getPacket();

// the 'gamepad' block of src/schema/firmware.json; the codec keeps the cross-field checks and messages
const block = new SettingsBlock(schema.block('gamepad'), {
  gamepad: {
    validate({ curve, deadzoneMm, fullMm, buttonMm, antiDeadzone = 0, diagonalDeg = 0 }) {
      if (GAMEPAD_CURVES.indexOf(curve) < 0) throw new Error(`curve is ${GAMEPAD_CURVES.join(', ')}`);
      const [d, f, b] = [cmm(deadzoneMm), cmm(fullMm), cmm(buttonMm)];
      if (!(d < f) || b < 1) throw new Error('0 <= dead zone < full press <= 4 mm, button point > 0');
      if (!(antiDeadzone >= 0 && antiDeadzone <= 100) || !(diagonalDeg === 0 || (diagonalDeg >= 10 && diagonalDeg <= 80))) {
        throw new Error('anti-deadzone 0..100 %, diagonal angle 0 or 10..80 degrees');
      }
    },
  },
  // custom curve: 4 [x, y] points; older firmware (no gamepadPlus) answers zeros: plain linear
  curvePoints: {
    decode: (raw) => (raw.some(Boolean) ? [0, 2, 4, 6].map((i) => [raw[i], raw[i + 1]]) : GP_LINEAR_POINTS.map((p) => [...p])),
    encode: (points = GP_LINEAR_POINTS) => points.flat().map((v) => Math.max(0, Math.min(255, Math.round(v)))),
  },
});
const gamepadSetPacket = (o) => block.encode(o);
const bindTable = new PagedTable(schema.table('gamepadBindings'));   // one target per slot, 56 per request
const parseGamepad = (r) => block.decode(r);

// bindings [{ slot, target }] -> 128 wire targets, 56 per packet
function gamepadBindPackets(bindings) {
  const t = new Array(SLOTS).fill(0);
  for (const { slot, target } of bindings) {
    const i = GAMEPAD_TARGETS.indexOf(target);
    if (i < 0) throw new Error(`unknown target ${target}`);
    checkSlot(slot);
    t[slot] = i + 1;
  }
  const out = [];
  for (let start = 0; start < SLOTS; start += 56) {
    const chunk = t.slice(start, start + 56);
    out.push(bindTable.packet(bindTable.def.write, { start, n: chunk.length }, chunk));
  }
  return out;
}

const gamepadGetBindPacket = (start) => bindTable.packet(bindTable.def.read, { start });

module.exports = {
  SLOTS,   // the feature's getBoardGamepad reads the bindings page by page up to it
  GAMEPAD_TARGETS, GAMEPAD_CURVES, GAMEPAD_OUTPUTS, gamepadGetPacket, gamepadSetPacket, parseGamepad, gamepadBindPackets, gamepadGetBindPacket,
};
Object.defineProperty(module.exports, 'block', { value: block });   // for the feature, not re-exported
