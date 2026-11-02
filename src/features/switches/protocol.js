// Magnetic-switch columns (stock 0x65 write / 0xE5 read): the 'perKey' columns of src/schema/stock.json
// as one PerKeyColumns. The names the rest of the driver uses (HALL sub-ops, the mode bits, mmToWire,
// hallSetOne / hallSetAll) are views of it. Pure (no I/O); src/protocol re-exports it.
const { PerKeyColumns } = require('../../base/per-key-columns');
const schema = require('../../schema');

const columns = new PerKeyColumns(Object.values(schema.PER_KEY), schema.merged().perKeyTransport);
const mode = columns.col('mode');

// sub-ops of 0x65 / 0xE5: the schema columns, plus the DKS action cells (8, 4 bytes, single slot only)
// and the DKS bulk read (10, read only, 4 bytes per key over 8 pages)
const HALL = {
  ACTUATION: columns.col('actuation').column,
  RELEASE: columns.col('release').column,
  RT_PRESS: columns.col('rtPress').column,
  RT_RELEASE: columns.col('rtRelease').column,
  DKS_START: columns.col('dksStart').column,
  MODTAP_TIME: columns.col('modTapTime').column,
  DEAD_BOTTOM: columns.col('deadZone').column,
  MODE: mode.column,
  DKS_ACTIONS: 8,
  SNAP_PARTNER: columns.col('snapPartner').column,
  DKS_ALL: 10,
};
const WIDE = columns.wide;
const MODE_RAPID_TRIGGER = mode.bits.rapidTrigger;
// open firmware only: continuous rapid trigger (stays armed until the key is fully up); stock leaves it 0
const MODE_RT_CONTINUOUS = mode.bits.continuousRt;
const KIND_MASK = mode.bits.kind;
const KIND = { ...mode.kinds };

// mm -> wire counts, clamped into the column's limits; one slot / a whole column
const mmToWire = (subop, mm, unit) => columns.toWire(subop, mm, unit);
const hallSetOne = (subop, slot, value, last) => columns.setOne(subop, slot, value, last);
const hallSetAll = (subop, values, last) => columns.setAll(subop, values, last);

module.exports = { HALL, WIDE, MODE_RAPID_TRIGGER, MODE_RT_CONTINUOUS, KIND_MASK, KIND, mmToWire, hallSetOne, hallSetAll };
Object.defineProperty(module.exports, 'columns', { value: columns });   // for the feature, not re-exported
