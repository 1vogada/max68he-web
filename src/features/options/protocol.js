// Keyboard options (stock 0x89 read / 0x09 write): the 'options' block of src/schema/stock.json.
// parseOptions / optionsPacket keep their names for src/protocol.
const { SettingsBlock } = require('../../base/settings-block');
const schema = require('../../schema');

const block = new SettingsBlock(schema.block('options'));

module.exports = {
  parseOptions: (r) => block.decode(r),
  optionsPacket: (o) => block.encode(o),
};
Object.defineProperty(module.exports, 'block', { value: block });   // for the feature, not re-exported
