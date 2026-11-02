// The keyboard schema (docs/REFACTOR.md "One schema, every layer"): what the keyboard stores and how it
// is sent, one JSON file per area, format v1 (format.json). The canonical copy is the firmware's
// (x68max-firmware/firmware/schema/); this is the driver's committed copy. Requires are literal so the
// web version's bundler takes the files along.
const AREAS = [
  require('./stock.json'),
  require('./firmware.json'),
  require('./key-actions.json'),
  require('./sequences.json'),
  require('./script.json'),
  require('./selftest.json'),
  require('./switches.json'),
];
const FORMAT = require('./format.json');

const byId = (kind) => {
  const out = {};
  for (const a of AREAS) for (const x of a[kind] ?? []) {
    if (out[x.id]) throw new Error(`schema: ${kind} ${x.id} is defined twice`);
    out[x.id] = { ...x, area: a.area };
  }
  return out;
};
const BLOCKS = byId('blocks'), TABLES = byId('tables'), PER_KEY = byId('perKey'), COMMANDS = byId('commands');

const need = (map, kind) => (id) => {
  if (!map[id]) throw new Error(`schema: no ${kind} ${id}`);
  return map[id];
};

// everything in one object (GET /api/schema)
function merged() {
  return {
    schema: FORMAT.schema,
    areas: AREAS.map((a) => ({ area: a.area, about: a.about })),
    blocks: Object.values(BLOCKS), tables: Object.values(TABLES), perKey: Object.values(PER_KEY), commands: Object.values(COMMANDS),
    perKeyTransport: AREAS.find((a) => a.perKeyTransport)?.perKeyTransport ?? null,
  };
}

module.exports = {
  AREAS, FORMAT, BLOCKS, TABLES, PER_KEY, COMMANDS, merged,
  block: need(BLOCKS, 'block'), table: need(TABLES, 'table'), perKey: need(PER_KEY, 'per-key column'), command: need(COMMANDS, 'command'),
};
