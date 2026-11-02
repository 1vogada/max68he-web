// Profile backup (every board): everything the board stores for the active profile as raw values
// (src/backup.js: exportProfile / importProfile), so a backup restores exactly. Frozen front ends:
// POST /api/export, /api/import; MCP export_profile, import_profile; CLI export, import.
// My profiles (names, library, swap, app-linked switching; src/profiles.js): REST in the web server's
// src/web/profile-routes.js (its app watcher), MCP here: list_saved_profiles, save_profile_to_library,
// load_saved_profile, swap_profiles, set_profile_label, delete_saved_profile, set_profile_rules.
const { defineFeature } = require('../../base/feature');

const readJson = (file) => JSON.parse(require('fs').readFileSync(file, 'utf8'));
const writeJson = (file, data) => require('fs').writeFileSync(file, JSON.stringify(data, null, 1));

// My profiles tools. host.profiles: the store (config/, or a test's); host.profilesChanged(): the web
// server's app watcher re-checks its rules (only when the tools run inside the web server).
function libraryTools({ z, host = {} }) {
  const profiles = require('../../profiles');
  const st = host.profiles ?? profiles.store();
  const changed = host.profilesChanged ?? (() => {});
  const reply = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
  // a job without the keyboard: store errors come back like tool errors
  const local = (fn) => async (args) => {
    try { return reply(await fn(args ?? {})); } catch (e) { return { content: [{ type: 'text', text: `error: ${e.message}` }], isError: true }; }
  };
  const p = z.number().int().min(0).max(3);
  const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/).describe('"#rrggbb"');
  return [{
    name: 'list_saved_profiles',
    description: 'My profiles (kept on this PC, stock and open firmware): names and colours of onboard profiles 0-3, the saved-profile '
      + 'library (id, name, colour, when, which slot it came from) and the app rules (switch to a profile while an app is in front; they '
      + 'run while the web UI runs). The active profile is in get_info. Never touches the keyboard.',
    raw: true,
    run: local(() => ({ ...st.meta(), library: st.list() })),
  }, {
    name: 'save_profile_to_library',
    description: 'Save the active onboard profile (keys, layers, advanced keys, switches, lighting, key action maps, ...) into the library '
      + 'on this PC (reads the keyboard, writes nothing to it). name (1-40 characters) / color default to the onboard profile\'s.',
    input: { name: z.string().max(40).optional(), color: colour.optional() },
    run: async (k, b) => ({ entry: await profiles.saveActive(k, st, b), library: st.list() }),
  }, {
    name: 'load_saved_profile',
    description: 'Load a saved profile (id from list_saved_profiles) into onboard profile 0-3: that slot is overwritten (its old contents '
      + 'go to config/backups first), takes the saved name and colour and becomes active. Writes to keyboard flash (can take a while).',
    input: { id: z.string(), profile: p },
    run: (k, { id, profile }) => profiles.loadSaved(k, st, id, profile),
  }, {
    name: 'swap_profiles',
    description: 'Swap the contents of two onboard profiles (0-3), names and colours too; the active slot stays active. Writes both to keyboard flash.',
    input: { a: p, b: p },
    run: (k, { a, b }) => profiles.swapSlots(k, st, a, b),
  }, {
    name: 'set_profile_label',
    description: 'Name (1-40 characters) and / or colour of onboard profile 0-3 (shown in the web UI, kept on this PC), or of a saved '
      + 'profile (id). Never touches the keyboard.',
    input: { profile: p.optional(), id: z.string().optional().describe('a saved profile instead'), name: z.string().max(40).optional(), color: colour.optional() },
    raw: true,
    run: local(({ profile, id, name, color }) => {
      if ((profile === undefined) === (id === undefined)) throw new Error('give profile or id');
      if (name === undefined && color === undefined) throw new Error('nothing to change');
      return id !== undefined ? st.update(id, { name, color }) : st.setOnboard(profile, { name, color }).onboard[profile];
    }),
  }, {
    name: 'delete_saved_profile',
    description: 'Delete a saved profile (id from list_saved_profiles) from the library on this PC (My profiles > Delete). The onboard '
      + 'profiles on the keyboard are not touched. Never touches the keyboard.',
    input: { id: z.string() },
    raw: true,
    run: local(({ id }) => { st.remove(id); return { library: st.list() }; }),
  }, {
    name: 'set_profile_rules',
    description: 'App-linked profile switching (while the web UI runs; kept on this PC): rules [{ app: process name without .exe, profile: 0-3 }] '
      + 'replace all rules when given (at most 50); autoSwitch turns it on / off; defaultProfile (0-3, or null = stay) when no rule matches.',
    input: {
      rules: z.array(z.object({ app: z.string().max(80), profile: p })).max(50).optional(),
      autoSwitch: z.boolean().optional(),
      defaultProfile: p.nullable().optional(),
    },
    raw: true,
    run: local((b) => {
      const m = st.setRules(b);
      changed();
      return m;
    }),
  }];
}

module.exports = defineFeature({
  id: 'profiles',
  methods: require('../../backup'),
  routes: {
    'POST /api/export': async (body, { keyboard }) => (await keyboard()).exportProfile(),
    'POST /api/import': async (body, { keyboard, httpError, state }) => {
      const k = await keyboard();
      try {
        const r = await k.importProfile(body);
        return { ...r, state: await state() };
      } catch (e) {
        if (e.message.startsWith('not a valid backup')) throw httpError(400, e.message);
        throw e;
      }
    },
  },
  mcp: ({ z, WRITE_NOTE, ...h }) => [{
    name: 'export_profile',
    description: 'Back up the active profile (keys, Fn layer, advanced keys, switch settings, lighting, options) to a JSON file.',
    input: { path: z.string().describe('absolute path of the .json file to write') },
    run: async (k, { path }) => {
      if (!/.json$/i.test(path)) throw new Error('path must end in .json');
      const data = await k.exportProfile();
      writeJson(path, data);
      return { written: path, profile: data.profile };
    },
  }, {
    name: 'import_profile',
    description: 'Restore a backup JSON (from export_profile or the web UI) into the active profile. Overwrites it. ' + WRITE_NOTE,
    input: { path: z.string().describe('absolute path of the .json backup') },
    run: (k, { path }) => k.importProfile(readJson(path)),
  }, ...libraryTools({ z, ...h })],
  cli: [{
    name: 'export',
    help: '  export <file.json>           back up the active profile',
    run: async (kb, rest) => {
      if (!/.json$/i.test(rest[0] || '')) throw new Error('export needs a .json file name');
      writeJson(rest[0], await kb.exportProfile());
      return console.log(`profile saved to ${rest[0]}`);
    },
  }, {
    name: 'import',
    help: '  import <file.json>           restore a backup into the active profile',
    run: async (kb, rest) => {
      const r = await kb.importProfile(readJson(rest[0]), (step) => process.stdout.write(`${step.padEnd(30)}`));
      return console.log(`\nrestored (${r.keyWrites} keys changed)`);
    },
  }],
});
