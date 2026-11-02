// Lighting (stock 0x87 read / 0x07 write, frame bit8): the 'lighting' block of src/schema/stock.json,
// with the colour-flags nibble and the mode rules as codecs; the live packets (screen colour, music bars,
// mode 21 / 20 / 22) and the per-key pictures (0x0C). Pure (no I/O); src/protocol re-exports it.
const { OPEN_LIGHT_MODES } = require('../../protocol/open');
const { command } = require('../../base/command');
const { SettingsBlock } = require('../../base/settings-block');
const { PagedTable } = require('../../base/paged-table');
const schema = require('../../schema');

const check = (v, lo, hi, name) => {
  if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${name} must be ${lo}..${hi}`);
  return v;
};

const block = new SettingsBlock(schema.block('lighting'), {
  lighting: {
    // the checks that come before the field table's, in the order the board's rules need them
    validate({ mode, speed, option = 0, presetColour = null }) {
      if (!OPEN_LIGHT_MODES[mode]) check(mode, 1, 22, 'mode');
      if (mode === 13 && !(Number.isInteger(option) && option >= 0 && option <= 4)) throw new Error('mode 13 shows picture 0..4 (option)');
      check(speed, 0, 4, 'speed');   // host 4 = fastest = wire 0
      if (presetColour !== null && presetColour !== undefined) check(presetColour, 0, 6, 'presetColour');
    },
    // 20 / 22 music bars and 21 screen colour are fed live by the host; the vendor sends option 0 for 21
    beforeEncode: (v) => (v.mode === 21 ? { ...v, option: 0 } : v),
  },
  // byte 4 low nibble: 0..6 preset colour, 7 the packet's RGB, 8 rainbow; music modes invert it, 21 sends 0
  ledFlags: {
    decode: ([b]) => { const f = b & 0x0f; return { rainbow: f === 8, presetColour: f <= 6 ? f : null }; },
    encode: ({ mode, rainbow = false, presetColour = null }) => {
      let flags = rainbow ? 8 : 7;
      if (presetColour !== null && presetColour !== undefined) flags = presetColour;
      if (mode === 20 || mode === 22) flags = rainbow ? 0 : 4;
      if (mode === 21) flags = 0;
      return [flags];
    },
  },
});
const ledPacket = (o) => block.encode(o);
const parseLed = (r) => block.decode(r);

// Live colour for mode 21 (screen colour). One colour for the whole board.
// Streamed by the vendor at 25-50 Hz; does not touch flash.
function screenColorPacket(r, g, b) {
  const [cr, cg, cb] = [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))));
  return command('screenColor').packet({ r: cr, g: cg, b: cb });
}

// Live bars for modes 20/22 over USB: 16 band levels 0..6 at bytes 8..23.
// The board sums adjacent pairs into 8 columns. Colour is a fixed rainbow.
function audioVizPacket(bands) {
  if (!Array.isArray(bands) || bands.length !== 16) throw new Error('need 16 bands');
  return command('audioViz').packet({}, bands.map((v) => Math.max(0, Math.min(6, Math.round(v)))));
}

// Per-key colour pictures: the 'pictures' table, 126 slots x RGB = 378 bytes in 7 pages, picture 0..4.
// Shown by light mode 13 with option = picture. GET does not reflect writes. rgbBySlot: [r, g, b] by slot.
const pictures = new PagedTable(schema.table('pictures'), {
  encode(rgbBySlot, def) {
    const bytes = new Array(def.record).fill(0);
    rgbBySlot.forEach((rgb, slot) => {
      if (!rgb || slot * 3 >= def.record) return;
      rgb.forEach((v, c) => { bytes[slot * 3 + c] = Math.max(0, Math.min(255, Math.round(v))); });
    });
    return bytes;
  },
});
const userPicPages = (pic, rgbBySlot) => pictures.writePackets({ index: pictures.checkIndex(pic) }, rgbBySlot);

module.exports = { ledPacket, parseLed, screenColorPacket, audioVizPacket, userPicPages };
Object.defineProperty(module.exports, 'block', { value: block });   // for the feature, not re-exported
Object.defineProperty(module.exports, 'pictures', { value: pictures });
