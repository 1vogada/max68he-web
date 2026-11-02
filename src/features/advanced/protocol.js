// Advanced keys: snap tap, mod-tap, toggle and DKS on the stock per-key columns (the kind in the mode
// column, the DKS action cells in the 'dksActions' table of src/schema/stock.json), and multi-level DKS on
// the open firmware (the 'dksLevels' table of firmware.json). Pure (no I/O); src/protocol re-exports it.
const { PagedTable } = require('../../base/paged-table');
const { SLOTS, checkSlot } = require('../../protocol/core');
const schema = require('../../schema');

const dksActions = new PagedTable(schema.table('dksActions'));
const dksLevels = new PagedTable(schema.table('dksLevels'));

// ---- advanced keys --------------------------------------------------------
// Kind in bits 0..6 of the mode column; bit 7 is rapid trigger. The extra keys
// live in keymap sub-layers: DKS 0..3, mod-tap 0 hold / 1 tap, toggle 0.
const NO_PARTNER = 0xff;

// DKS action bytes, one per sub-layer: four 2-bit cells for the events
// A press past point 1, B press past point 2, C release past 2, D release past 1.
// Cell values: 0 nothing, 1 tap, 2 press (release at next event), 3 hold.
function dksActionByte(cells) {
  if (!Array.isArray(cells) || cells.length !== 4 || cells.some((c) => ![0, 1, 2, 3].includes(c))) {
    throw new Error('DKS cells are four values 0..3');
  }
  return cells[0] | (cells[1] << 2) | (cells[2] << 4) | (cells[3] << 6);
}
const dksCells = (byte) => [byte & 3, (byte >> 2) & 3, (byte >> 4) & 3, (byte >> 6) & 3];

function dksActionsPacket(slot, bytes, last) {
  checkSlot(slot);
  if (bytes.length !== 4) throw new Error('need 4 action bytes');
  return dksActions.writeOnePacket({ slot, last: last ? 1 : 0 }, bytes);
}

// ---- multi-level DKS (0xFE 9 read / 10 write, open firmware 'dksLevels') ----
// Per key: up to 4 bound keys { mods, usage } and 1..8 levels, each a depth and,
// per bound key, an action for passing it going down and for coming back up.
const DKS_ACTIONS = ['none', 'tap', 'press', 'hold', 'release'];
const DKS_MAX_LEVELS = 8;
const DKS_MIN_MM = 0.05;
const DKS_MAX_MM = 5;
const DKS_TABLE_FULL = 0xfe;
const dksReadPacket = (slot) => dksLevels.packet(dksLevels.def.read, { slot });

function dksWritePacket(slot, { keys = [], levels = [], gapMm = 0.1 }) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOTS) throw new Error('slot out of range');
  if (levels.length > DKS_MAX_LEVELS) throw new Error(`at most ${DKS_MAX_LEVELS} levels`);
  if (keys.length > 4) throw new Error('at most 4 bound keys');
  const gap = Math.round(gapMm * 100);
  if (!(gap >= 0 && gap <= 100)) throw new Error('release gap is 0..1 mm');
  const data = new Array(56).fill(0);
  keys.forEach((k, i) => { data[i * 2] = k.mods & 0xff; data[i * 2 + 1] = k.usage & 0xff; });
  let prev = 0;
  levels.forEach((l, i) => {
    const cmm = Math.round(l.depthMm * 100);
    if (!(l.depthMm >= DKS_MIN_MM && l.depthMm <= DKS_MAX_MM)) throw new Error(`level ${i + 1}: depth is ${DKS_MIN_MM}..${DKS_MAX_MM} mm`);
    if (cmm <= prev) throw new Error(`level ${i + 1} must be deeper than level ${i}`);
    prev = cmm;
    const o = 8 + i * 6;
    data[o] = cmm & 0xff; data[o + 1] = cmm >> 8;
    for (let b = 0; b < 4; b++) {
      const a = l.actions?.[b] ?? {};
      const dn = DKS_ACTIONS.indexOf(a.down ?? 'none'), up = DKS_ACTIONS.indexOf(a.up ?? 'none');
      if (dn < 0 || up < 0) throw new Error(`level ${i + 1}: action is ${DKS_ACTIONS.join(', ')}`);
      data[o + 2 + b] = dn | (up << 4);
    }
  });
  return dksLevels.packet(dksLevels.def.write, { slot, n: levels.length, gap }, data);
}

function parseDks(r) {
  if (r[3] === DKS_TABLE_FULL) throw new Error('the keyboard has no room for another DKS key');
  if (r[3] === 0xff) throw new Error('slot out of range');
  const n = Math.min(r[3], DKS_MAX_LEVELS);
  const keys = [0, 1, 2, 3].map((i) => ({ mods: r[8 + i * 2], usage: r[9 + i * 2] }));
  const levels = Array.from({ length: n }, (_, i) => {
    const o = 16 + i * 6;
    return {
      depthMm: (r[o] | (r[o + 1] << 8)) / 100,
      actions: [0, 1, 2, 3].map((b) => ({ down: DKS_ACTIONS[r[o + 2 + b] & 15] ?? 'none', up: DKS_ACTIONS[r[o + 2 + b] >> 4] ?? 'none' })),
    };
  });
  return { isDks: r[6] === 1, maxLevels: r[5], gapMm: r[4] / 100, keys, levels };
}

module.exports = {
  NO_PARTNER, dksActionByte, dksCells, dksActionsPacket, DKS_ACTIONS, DKS_MAX_LEVELS, DKS_MIN_MM, DKS_MAX_MM, dksReadPacket, dksWritePacket, parseDks,
};
