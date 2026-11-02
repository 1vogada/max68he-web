// Key action maps (open firmware 0xEE, caps 'keyActions'): per key, what happens at which depth / after how
// long held; engine 2+ adds conditions, modes and mouse keys, engine 6 the RAM-sized pool, 7 text typing.
// The folder: protocol.js (packets, on the schema's PagedTables / SettingsBlock), spec.js (the JSON rule form
// <-> records, validation, summaries), modes.js (conditions, modes, mouse keys, flash), methods.js (the
// Keyboard methods; on a CAPS 'kaProgram' keyboard they go to program.js, the maps in the program),
// backup.js (the whole table for backups / the flasher), routes.js (REST), mcp.js (MCP tools).
// CLI: key-actions <file.json>, modes.
const P = require('./protocol');

const cli = [{
  name: 'key-actions',
  help: '  key-actions <file.json>      write key action maps: { maps, remove?, modes? } (e.g. tests/fixtures/ka-mouse-mode.json)',
  run: async (kb, rest) => {
    if (!rest[0]) throw new Error('key-actions needs a .json file: { maps, remove?, modes? }');
    const r = await kb.setKeyActionsBatch(JSON.parse(require('fs').readFileSync(rest[0], 'utf8')));
    for (const m of r.maps) console.log(`${m.key ?? `slot ${m.slot}`}: ${m.removed ? 'map removed' : m.summary.join(' / ')}`);
    for (const m of r.removed) console.log(`${m.key ?? `slot ${m.slot}`}: map removed`);
    return r.modes && console.log(`modes: ${r.modes.map((x) => `${x.id} ${x.name || '(unnamed)'}`).join(', ')}`);
  },
}, {
  name: 'modes',
  help: '  modes                        key action modes 1..3: names and which are active',
  run: async (kb, rest, f, { out }) => out(await kb.getModes(), (d) => d.forEach((m) => console.log(`${m.id} ${m.name || '(unnamed)'}${m.active ? ' (active)' : ''}`))),
}];

module.exports = {
  id: 'key-actions',
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
  needs: ['keyActions', 'kaModes', 'mouseKeys', 'kaPool'],
  protocol: P,
  methods: require('./methods'),
  // GET/POST/DELETE /api/key-actions, /preview, /batch, GET/POST /api/modes
  routes: (ctx) => require('./routes').keyActionRoutes(ctx),
  // get_key_actions, set_key_actions, get_modes, set_mode_name, set_mode_flash
  mcp: (h) => require('./mcp').keyActionTools(h),
  cli,
};
