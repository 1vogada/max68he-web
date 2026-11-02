// Text keys (0xFE 13 get / 14 set, open firmware 'textKeys'): the 'texts' table of
// src/schema/firmware.json: string index 0..63, up to 119 bytes of UTF-8, typed by the keyboard itself
// (US layout) when a key [11, 0, index, 0] is pressed. Pure (no I/O); src/protocol re-exports it.
const { PagedTable, codecs } = require('../../base/paged-table');
const schema = require('../../schema');

const table = new PagedTable(schema.table('texts'), codecs.utf8);

const TEXT_COUNT = table.def.count;
const TEXT_MAX_LEN = table.def.record;
const TEXT_PAGES = table.pages;
const textGetPacket = (index, page) => table.packet(table.def.read, { index, page });
const textPackets = (index, text) => table.writePackets({ index: table.checkIndex(index) }, text);

module.exports = {
  TEXT_COUNT, TEXT_MAX_LEN, TEXT_PAGES, textGetPacket, textPackets,
};
Object.defineProperty(module.exports, 'table', { value: table });   // for the feature, not re-exported
