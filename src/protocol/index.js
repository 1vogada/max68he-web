// The protocol, as one module: require('./protocol') gives every packet builder and parser.
// core.js: framing, checksums, OP, FORBIDDEN, HOST, CAPS; stock.js: the gen2 settings Keyboard uses;
// open.js: open-firmware packets no feature folder owns yet; the rest live in their feature folder
// (src/features/<id>/protocol.js) and are re-exported here.
// (core's small checks and readers stay internal, as they were)
const { checkProfile, checkLayer, checkSlot, u16, u32, ...core } = require('./core');

module.exports = {
  ...core,
  ...require('./open'),
  ...require('../features/device/protocol'),
  ...require('../features/switches/protocol'),
  ...require('../features/keymap/protocol'),
  ...require('../features/advanced/protocol'),
  ...require('../features/lighting/protocol'),
  ...require('../features/options/protocol'),
  ...require('../features/fw-options/protocol'),
  ...require('../features/gamepad/protocol'),
  ...require('../features/macros/protocol'),
  ...require('../features/texts/protocol'),
  ...require('../features/stats/protocol'),
  ...require('../features/scan/protocol'),
  ...require('../features/overlay/protocol'),
  ...require('../features/sequences/protocol'),
  ...require('../features/key-actions/protocol'),
  ...require('../features/script/protocol'),
  ...require('../features/selftest/protocol'),   // TEMPORARY
};
