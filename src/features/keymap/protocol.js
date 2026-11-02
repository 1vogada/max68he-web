// Keymap, Fn layer and the open firmware's user / Fn layers: the 'keymap' and 'fnKeymap' tables of
// src/schema/stock.json (0x8A / 0x0A, 0x90 / 0x10) and 'layers' / 'fnLayers' of firmware.json (0xFE
// 3 / 2, 12 / 11), as PagedTables. Records are 4-byte key values (src/keys.js parseKey).
// Pure (no I/O); src/protocol re-exports it.
const { PagedTable, codecs } = require('../../base/paged-table');
const { checkLayer, checkProfile, checkSlot } = require('../../protocol/core');
const { MACRO_MAX } = require('../macros/protocol');
const { TEXT_COUNT } = require('../texts/protocol');
const schema = require('../../schema');

function checkValue(value) {
  if (!Array.isArray(value) || value.length !== 4 || value.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) {
    throw new Error('key value must be 4 bytes');
  }
  // macro [9, mode, index, 0] and text [11, 0, index, 0]: the firmware does not bounds-check the index
  if (value[0] === 9 && value[2] > MACRO_MAX) throw new Error(`macro index is 0..${MACRO_MAX}`);
  if (value[0] === 11 && value[2] >= TEXT_COUNT) throw new Error(`text slot is 0..${TEXT_COUNT - 1}`);
}

// a 128 x 4-byte table; a single write checks the value first
const keyValue = { ...codecs.records, encodeOne: (value) => { checkValue(value); return value; } };
const tables = {
  keymap: new PagedTable(schema.table('keymap'), keyValue),
  fnKeymap: new PagedTable(schema.table('fnKeymap'), keyValue),
  layers: new PagedTable(schema.table('layers'), codecs.records),
  fnLayers: new PagedTable(schema.table('fnLayers'), codecs.records),
};

const OS_LAYER = Object.fromEntries(tables.fnKeymap.def.params.os.values.map((os, i) => [os, i]));
const checkOs = (os) => { if (!(os in OS_LAYER)) throw new Error(tables.fnKeymap.def.params.os.error); };

// One base-layer slot (byte 5 saves to flash, byte 6 the sub-layer); one Fn-layer slot for one host OS.
function keymapSetOne(profile, slot, value, layer = 0) {
  checkProfile(profile);
  checkLayer(layer);
  checkSlot(slot);
  return tables.keymap.writeOnePacket({ profile, slot, sublayer: layer }, value);
}

function fnSetOne(profile, slot, value, os = 'win') {
  checkProfile(profile);
  checkSlot(slot);
  checkValue(value);
  checkOs(os);
  return tables.fnKeymap.writeOnePacket({ profile, slot, os }, value);
}

function fnGetPage(profile, page, os = 'win') {
  checkProfile(profile);
  checkOs(os);
  return tables.fnKeymap.packet(tables.fnKeymap.def.read, { profile, page, os });
}

// user layers 1..3 and Fn layers 2..4 (Fn layer 1 is the stock Fn map): 10 pages of 56 bytes, every page written
const LAYER_PAGES = tables.layers.pages;
const FN_LAYERS = tables.fnLayers.def.index.max;
const layerGetPacket = (layer, page) => tables.layers.packet(tables.layers.def.read, { layer, page });
const fnLayerGetPacket = (layer, page) => tables.fnLayers.packet(tables.fnLayers.def.read, { layer, page });
const layerPackets = (layer, values) => tables.layers.writePackets({ layer: tables.layers.checkIndex(layer) }, values);
const fnLayerPackets = (layer, values) => tables.fnLayers.writePackets({ layer: tables.fnLayers.checkIndex(layer) }, values);

module.exports = {
  OS_LAYER, checkValue, keymapSetOne, fnSetOne, fnGetPage, LAYER_PAGES, FN_LAYERS, layerGetPacket, layerPackets, fnLayerGetPacket, fnLayerPackets,
};
Object.defineProperty(module.exports, 'tables', { value: tables });   // for the feature, not re-exported
