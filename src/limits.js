// Switch limits in mm, one place for the web API, the MCP server, the CLI (through protocol.mmToWire),
// kbcode and profile import: the schema's per-key columns (src/schema/stock.json 'perKey').
// Full travel is about 3.5 mm; the stock firmware caps actuation at 3.4.
const { PER_KEY } = require('./schema');

const MAX_ACTUATION_MM = PER_KEY.actuation.max;     // actuation and release point (DKS second point too)
const SWITCH_LIMITS = Object.fromEntries(['actuation', 'release', 'rtPress', 'rtRelease', 'deadZone']
  .map((id) => [id, [PER_KEY[id].min, PER_KEY[id].max]]));

// What a key's settings may read back as before a write puts them back: the firmware's
// own clamps (earlier writes went up to 4 mm). Outside them the read was wrong.
const STORED_LIMITS = { ...SWITCH_LIMITS, actuation: [0.1, 4], release: [0.1, 4] };

module.exports = { MAX_ACTUATION_MM, SWITCH_LIMITS, STORED_LIMITS };
