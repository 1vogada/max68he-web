// On-keyboard scripts (open firmware 0xED, CAPS word 4 'script'): the keyboard runs code. Programs come
// from kbcode's kb.onKeyboard (src/kbscript*.js) or from key action rules (src/vm/ka-to-vm.js); the
// setup that produced them is stored next to them (src/kbscript-store.js). Packets: protocol.js
// (schema src/schema/script.json); Keyboard methods: methods.js. docs/SCRIPT-VM.md.
// REST: GET /api/script/status, POST /api/script/stop | start, GET /api/script/source,
//   POST /api/script/key-actions { table, apply? } (the rules on the VM: compiled, and uploaded with apply).
//   POST /api/script/mode-layer { mode, keys, replace? } (a mode's layer: only the keys it changes).
// MCP: script_status, stop_script, start_script, read_script_source, key_actions_on_vm, set_mode_layer.
// CLI: script-status, script-source.
const P = require('./protocol');
const methods = require('./methods');
const { rulesToVm, rulesToProgram } = require('../../vm/ka-to-vm');
const RT = require('../../vm/rule-table');
const TR = require('../../vm/rule-tree');
const { squeeze } = require('../../vm/squeeze');
const V = require('../../kbscript-vm');
const SU = require('./setup');

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
function keyFns(k) {
  const { keyTable } = require('../../kbcode-core');
  const T = keyTable(k.info?.model ?? 'max68he');
  return { keySlot: (n) => (Number.isInteger(n) ? n : T.byName.get(String(n).trim().toLowerCase())?.slot), keyName: (s) => T.bySlot.get(s)?.name ?? s };
}

// The rules on the VM (off unless asked for: the native engine stays the default), in the densest form
// the keyboard runs: form 'dense' = a rule table the firmware walks natively (VM 4 builds with the rule
// walker), 'bytecode' = compiled handlers (squeezed on VM 4); the modes' colours / layers go in as
// sections on VM 4. Without a keyboard status: both sizes.
methods.compileKeyActionsForVm = function compileKeyActionsForVm(table, { form = 'dense' } = {}) {
  const { keySlot } = keyFns(this);
  if (form === 'dense') return rulesToProgram(table, { keySlot });
  const r = rulesToVm(table, { keySlot });
  if (!r.ok || form !== 'squeezed') return r;
  const m = RT.encode({ modes: table.modes, maps: [] }, { keySlot });
  return { ...r, bytes: squeeze(r.bytes, { modes: m.modes, layers: m.layers }).bytes };
};
methods.runKeyActionsOnVm = async function runKeyActionsOnVm(table, { save = true } = {}) {
  if (await this._kaProg?.()) {           // the maps live in the program: they replace its maps, the script stays
    const r = this.compileKeyActionsForVm(table, { form: 'dense' });
    if (!r.ok) throw bad(`the rules do not compile for the VM: ${r.errors.join('; ')}`);
    await this._progReplace(table);
    return { ...(await this.scriptStatus()), form: 'dense', size: r.bytes.length, unsupported: r.unsupported };
  }
  const st0 = await this.scriptStatus();
  const vm = st0.vm || 1;
  const layered = (table.modes ?? []).some((m) => m.layer || m.flash);
  if (layered && vm < 4) throw bad('mode layers and colours in a program need script VM 4 (update the firmware)');
  const form = st0.rulesWalker ? 'dense' : vm >= 4 ? 'squeezed' : 'bytecode';
  const r = this.compileKeyActionsForVm(table, { form });
  if (!r.ok) throw bad(`the rules do not compile for the VM: ${r.errors.join('; ')}`);
  // the stored setup: the compact tree next to a dense program (names only), else the rules JSON
  const source = form === 'dense' ? { text: TR.toTree(table), kind: 'tree' } : { text: JSON.stringify(table), kind: 'rules' };
  const st = await this.uploadScript(r.bytes, { save, source });
  return { ...st, form, size: r.bytes.length, unsupported: r.unsupported };
};
// the one stored setup as the editors need it (setup.js): the kbcode text, the maps, one script for both
methods.readSetup = function readSetup() { return SU.setupOf(this); };
// the rules program on the keyboard as its key action table (rebuilt from program + tree), or null
methods.readKeyActionsOnVm = async function readKeyActionsOnVm() {
  if (await this._kaProg?.()) return this._progTable();
  const src = await this.readScriptSource();
  if (!src) return null;
  if (src.kind === 'rules') return JSON.parse(src.text);
  if (src.kind !== 'tree') return null;
  return TR.fromProgram(await this.readScript(), src.bytes, { keyName: keyFns(this).keyName });
};
// a mode's layer (any mode 1..32): keys = { key: 'Key' | null } (null / 'none' = the key does nothing),
// only the keys the mode changes; keys null clears the layer. It goes into the keyboard's rules program
// (a kbcode script there is replaced only with replace: true).
methods.setModeLayer = async function setModeLayer(mode, keys, { replace = false } = {}) {
  let table = await this.readKeyActionsOnVm().catch(() => null);
  if (!table) {
    const st = await this.scriptStatus();
    if (st.length && !replace) throw bad('the keyboard runs another script; pass replace: true to put a rules program with the mode layer in its place');
    table = { modes: [], maps: [] };
  }
  const modes = (table.modes ?? []).map((m) => ({ ...m }));
  const id = Number.isInteger(mode) ? mode : modes.find((m) => m.name?.toLowerCase() === String(mode).toLowerCase())?.id
    ?? (await this.getModes?.().catch(() => null))?.find?.((m) => m.name?.toLowerCase() === String(mode).toLowerCase())?.id;
  if (!Number.isInteger(id) || id < 1 || id > 32) throw bad(`no mode ${mode} (a name or 1..32)`);
  let m = modes.find((x) => x.id === id);
  if (!m) { m = { id, ...(!Number.isInteger(mode) && { name: String(mode) }) }; modes.push(m); }
  if (keys === null) delete m.layer; else m.layer = { ...(m.layer ?? {}), ...keys };
  if (m.layer && !Object.keys(m.layer).length) delete m.layer;
  return this.runKeyActionsOnVm({ ...table, modes });
};

// compile only: the sizes of both forms
function compileReport(k, table) {
  const d = k.compileKeyActionsForVm(table, { form: 'dense' }), b = k.compileKeyActionsForVm(table, { form: 'bytecode' });
  const s = b.ok ? k.compileKeyActionsForVm(table, { form: 'squeezed' }) : null;
  return { ok: d.ok, size: d.bytes?.length ?? null, sizes: { dense: d.bytes?.length ?? null, bytecode: b.bytes?.length ?? null, squeezed: s?.bytes?.length ?? null },
    rules: d.info?.rules ?? null, keys: d.info?.keys ?? null, errors: d.errors, unsupported: d.unsupported };
}

const routes = {
  'GET /api/script/source': async (body, { keyboard }) => SU.sourceReply(await keyboard()),   // = MCP read_script_source
  'POST /api/script/key-actions': async (body, { keyboard, httpError }) => {
    const { table, apply = false } = body ?? {};
    if (!table || !Array.isArray(table.maps)) throw httpError(400, 'table is { modes?, maps: [...] } (the key action JSON)');
    const k = await keyboard();
    if (!apply) return compileReport(k, table);
    return k.runKeyActionsOnVm(table);
  },
  'POST /api/script/mode-layer': async (body, { keyboard, httpError }) => {
    const { mode, keys, replace = false } = body ?? {};
    if (mode === undefined || (keys !== null && (typeof keys !== 'object' || Array.isArray(keys)))) throw httpError(400, 'body is { mode: name | 1..32, keys: { key: "Key" | null } | null, replace? }');
    return (await keyboard()).setModeLayer(mode, keys, { replace });
  },
};

const ops = [{
  name: 'script_status',
  description: ({ OPEN_FW }) => `The on-keyboard script: state (empty / running / fault / stopped), fault text, program and stored setup sizes, VM version. ${OPEN_FW}`,
  run: (k) => k.scriptStatus(),
  rest: 'GET /api/script/status',
  cli: { name: 'script-status', help: '  script-status                the on-keyboard script: state, fault, sizes' },
}, {
  name: 'stop_script',
  description: ({ OPEN_FW }) => `Stop the on-keyboard script (everything it holds is let go; it stays stored). ${OPEN_FW}`,
  run: (k) => k.stopScript(),
  rest: 'POST /api/script/stop',
}, {
  name: 'start_script',
  description: ({ OPEN_FW }) => `Start the stored on-keyboard script again (after a stop or a run-time fault). ${OPEN_FW}`,
  run: (k) => k.startScript(),
  rest: 'POST /api/script/start',
}, {
  name: 'read_script_source',
  description: ({ OPEN_FW }) => `The setup stored on the keyboard next to its script ({ kind: kbcode | rules | blocks, text } or null; a rules program with its compact tree comes back as { kind: tree, table, kbcode }), and with key action maps in the program also { table, kbcode: the stored text plus the maps, inSync }, so any editor can open it from the keyboard. ${OPEN_FW}`,
  run: (k) => SU.sourceReply(k),
  cli: { name: 'script-source', help: '  script-source                print the setup stored on the keyboard with its script' },
}];

const mcp = ({ z, OPEN_FW }) => [{
  name: 'key_actions_on_vm',
  description: 'Run key action rules (the key action JSON: { modes?, maps }) on the on-keyboard script VM instead of the native engine (experimental, off by default; '
    + 'replaces the keyboard\'s script). The densest form the keyboard runs is picked: script VM 4 keeps them as a rule table (~4-8 bytes a rule) walked natively, '
    + 'else compiled handlers. modes[] may carry flash: { flash, leaveFlash } (true / false / colour) and layer: { key: "Key" | null } (only the keys the mode changes, any mode 1..32). '
    + 'apply: false only compiles (sizes in bytes of each form, unsupported rules). ' + OPEN_FW,
  input: { table: z.record(z.string(), z.any()).describe('{ modes?, maps: [{ key, rules }] } as for set_key_actions'), apply: z.boolean().optional().describe('upload it (default false: compile only)') },
  run: async (k, { table, apply = false }) => (apply ? k.runKeyActionsOnVm(table) : compileReport(k, table)),
}, {
  name: 'set_mode_layer',
  description: 'Give a mode (any mode 1..32, by name or number) its own layer: only the keys it changes, e.g. { H: "Left", J: "Down" } (null or "none" = the key does nothing in that mode), '
    + 'about 3 bytes a key, applied while the mode is on (the keys you leave out keep typing as usual). keys: null removes the layer. It is stored in the keyboard\'s rules program '
    + '(script VM 4); a kbcode script there is only replaced with replace: true. The 3 classic user layers (set_layer / remap_key) keep working. ' + OPEN_FW,
  input: { mode: z.union([z.string(), z.number().int().min(1).max(32)]).describe('mode name or number 1..32'),
    keys: z.record(z.string(), z.string().nullable()).nullable().describe('{ key: "Key" | null }: what each key does while the mode is on; null removes the layer'),
    replace: z.boolean().optional().describe('replace a kbcode script on the keyboard (default false)') },
  run: (k, { mode, keys, replace = false }) => k.setModeLayer(mode, keys, { replace }),
  rest: 'POST /api/script/mode-layer',
}];

module.exports = { id: 'script', needs: ['script'], protocol: P, methods, routes, ops, mcp,
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
};
