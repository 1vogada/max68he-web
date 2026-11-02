// Press counters (0xFE 4 read / 5 reset): presses per slot since power-up: the 'pressCounts' table and the
// 'pressReset' command of src/schema/firmware.json (pure, no I/O).
const { PagedTable } = require('../../base/paged-table');
const { command } = require('../../base/command');
const schema = require('../../schema');

const table = new PagedTable(schema.table('pressCounts'));
const pressCountPacket = (start) => table.packet(table.def.read, { start });
const pressResetPacket = () => command('pressReset').packet();

module.exports = {
  pressCountPacket, pressResetPacket,
};
Object.defineProperty(module.exports, 'table', { value: table });   // for the feature, not re-exported
