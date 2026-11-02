// The one setup stored on the keyboard, as every editor reads it (Code, MCP read_script_source, GET /api/script/source,
// GET /api/ide/setup): the stored kbcode text, the key action maps in the program (CAPS 'kaProgram') or a rules
// program's tree, and one kbcode script that reproduces both. A map write keeps a stored text's own rules in step
// (features/key-actions/setup-text.js); a text without rules of its own gets the maps added here.
const TR = require('../../vm/rule-tree');

// the key action table the keyboard has now ({ modes: named ones, maps })
async function keyboardTable(k) {
  const f = (await k.getCaps().catch(() => ({ features: [] }))).features ?? [];
  if (f.includes('kaProgram')) return (await k.readKeyActionsOnVm()) ?? { modes: [], maps: [] };
  if (!f.includes('keyActions')) return { modes: [], maps: [] };
  const maps = await k.getKeyActions();
  const modes = ((await k.getModes?.().catch(() => [])) ?? []).filter((m) => m.name).map((m) => ({ id: m.id, name: m.name }));
  return { modes, maps };
}

const sameMaps = (a, b) => {
  const norm = (t) => JSON.stringify(TR.normal({ maps: [...(t.maps ?? [])].sort((x, y) => String(x.key).localeCompare(String(y.key))) }));
  try { return norm(a) === norm(b); } catch { return false; }
};

// -> { status, source: { kind, chars } | null, text, table, mapsCode, code, inSync, composed, drift }
async function setupOf(k) {
  const status = await k.scriptStatus();
  const src = status.srcLength ? await k.readScriptSource().catch(() => null) : null;
  const table = await keyboardTable(k);
  const mapsCode = table.maps.length || table.modes.length ? TR.toKbcode(table) : '';
  const text = src?.kind === 'kbcode' ? src.text : null;
  let code = text ?? mapsCode, inSync = true, composed = false, drift = false;
  if (text !== null) {
    const c = await require('../../kbcode').check(text, { keyboard: null, boardModes: table.modes });
    const own = c.plan?.keyActions?.maps ?? [];
    if (!own.length && table.maps.length) { code = `${text.replace(/\s*$/, '\n\n')}${mapsCode}`; composed = true; } else if (own.length && !sameMaps({ maps: own }, table)) { drift = true; inSync = false; }
  }
  return { status: { state: status.state, length: status.length, max: status.progMax, vm: status.vm, srcLength: status.srcLength },
    source: src ? { kind: src.kind, chars: src.text?.length ?? null } : null, text, table, mapsCode, code, inSync, composed, drift };
}

// GET /api/script/source and MCP read_script_source: { source } as stored ({ kind, text }); a rules program's tree
// comes back as { kind: 'tree', bytes, table, kbcode }; a kbcode text next to maps in the program also carries
// { table, kbcode (the text + the maps when it has no rules of its own), inSync }
async function sourceReply(k) {
  const source = await k.readScriptSource();
  if (source?.kind === 'tree') {
    const table = await k.readKeyActionsOnVm();
    return { source: { kind: 'tree', bytes: source.bytes.length, table, kbcode: TR.toKbcode(table) } };
  }
  if (source?.kind !== 'kbcode' || !(await k.getCaps()).features.includes('kaProgram')) return { source };
  const s = await setupOf(k);
  if (!s.table.maps.length && !s.table.modes.length) return { source };
  return { source: { ...source, table: s.table, kbcode: s.code, inSync: s.inSync } };
}

module.exports = { keyboardTable, sameMaps, setupOf, sourceReply };
