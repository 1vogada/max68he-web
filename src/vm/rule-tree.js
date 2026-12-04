// The stored source of a rules program as a compact syntax tree (script VM 4, kbscript-store kind
// 'tree'): what the program itself does not hold. The rules, mode colours and mode layers are already in
// the program's sections (rule-table.js); the tree adds only the names editors need: the mode names
// (the keyboard never needs them). From program + tree the driver rebuilds the key action table, and
// from that both editors' views: the Blocks workspace (web/key-blocks-compile.js decompile) and kbcode
// text (toKbcode, which compiles back to the same rules). Pure.
//
// tree := [version 1, n, n x (mode id, name length, UTF-8 name)] then optional parts [tag, length u16, bytes]
// (older drivers read the modes and skip the rest): tag 1 = the Blocks layout (features/key-actions/blocks-layout.js).
const V = require('../kbscript-vm');
const RT = require('./rule-table');
const { fromRecord, preview } = require('../features/key-actions/spec');
const { modsToName } = require('../keys');

const utf8 = (s) => Array.from(new TextEncoder().encode(s));
const unutf8 = (b) => new TextDecoder().decode(Uint8Array.from(b));

const PART = { blocks: 1 };

// parts: { blocks: bytes } (left out: none)
function toTree(table, parts = {}) {
  const named = (table.modes ?? []).filter((m) => m.name);
  const out = [1, named.length];
  for (const m of named) { const n = utf8(m.name).slice(0, 255); out.push(m.id, n.length, ...n); }
  for (const [name, tag] of Object.entries(PART)) {
    const b = parts[name];
    if (!b?.length) continue;
    if (b.length > 0xffff) throw new Error(`stored tree: the ${name} part is too long (${b.length} B)`);
    out.push(tag, b.length & 0xff, b.length >> 8, ...b);
  }
  return out;
}

// tree -> { blocks: bytes | null } (the parts after the modes; unknown tags skipped)
function treeParts(tree) {
  const t = Array.from(tree ?? []), out = { blocks: null };
  if (!t.length || t[0] !== 1) return out;
  let q = 2;
  for (let i = 0; i < t[1]; i++) q += 2 + t[q + 1];
  while (q + 3 <= t.length) {
    const tag = t[q], n = t[q + 1] | (t[q + 2] << 8);
    if (q + 3 + n > t.length) break;
    if (tag === PART.blocks) out.blocks = t.slice(q + 3, q + 3 + n);
    q += 3 + n;
  }
  return out;
}

function readTree(tree) {
  const t = Array.from(tree ?? []);
  if (!t.length) return [];
  if (t[0] !== 1) throw new Error(`stored tree version ${t[0]} is newer than this driver`);
  const modes = [];
  let q = 2;
  for (let i = 0; i < t[1]; i++) { const id = t[q], n = t[q + 1]; modes.push({ id, name: unutf8(t.slice(q + 2, q + 2 + n)) }); q += 2 + n; }
  return modes;
}

const rgbText = (r, g, b) => `#${[r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;

// program bytes + tree -> the key action table { modes: [{ id, name, flash?, layer? }], maps }
function fromProgram(program, tree, { keyName = (s) => s } = {}) {
  const c = Array.from(program), sec = V.sections(c);
  if (sec.code !== V.VERIFY.OK) throw new Error('not a valid VM 4 program');
  const part = (k) => c.slice(sec.doff[k], sec.doff[k] + sec.len[k]);
  const modes = readTree(tree).map((m) => ({ ...m }));
  const modeOf = (id) => { let m = modes.find((x) => x.id === id); if (!m) { m = { id }; modes.push(m); } return m; };
  const col = part(V.DATA.MODES);
  for (let i = 0; i < col.length; i += 8) {
    const z = (o) => (col[i + o] | col[i + o + 1] | col[i + o + 2] ? rgbText(col[i + o], col[i + o + 1], col[i + o + 2]) : true);
    modeOf(col[i]).flash = { flash: col[i + 1] & 1 ? false : z(2), leaveFlash: col[i + 1] & 2 ? false : z(5) };
  }
  const lay = part(V.DATA.LAYERS);
  for (let i = 0; i < lay.length; i += 3) {
    const m = modeOf(lay[i]);
    (m.layer ??= {})[keyName(lay[i + 1])] = lay[i + 2] ? (lay[i + 2] >= 0xe0 ? modsToName({ mods: 1 << (lay[i + 2] - 0xe0), usage: 0 }) : modsToName({ mods: 0, usage: lay[i + 2] })) : null;
  }
  const ctx = { modeName: (id) => modes.find((m) => m.id === id)?.name ?? id, keyName };
  const maps = sec.len[V.DATA.RULES] ? RT.decode(part(V.DATA.RULES)).map((w) => {
    const { slot, summary, ...m } = fromRecord(w, keyName(w.slot), ctx);
    return m;
  }) : [];
  return { modes: modes.sort((a, b) => a.id - b.id), maps };
}

// the table as kbcode (kb.mode / kb.key().when().if().how().do()); compiles back to the same rules
function toKbcode(table) {
  const q = (v) => JSON.stringify(v);
  const L = ['// key action rules (rebuilt from the keyboard\'s program)'];
  for (const m of table.modes ?? []) if (m.name) L.push(`kb.mode(${q(m.name)}, ${m.id}${m.flash ? `, ${q(m.flash)}` : ''});`);
  for (const map of table.maps ?? []) {
    const k = `kb.key(${q(map.key ?? map.slot)})`;
    const opts = { ...(map.press !== undefined && map.press !== 0.3 && { press: map.press }), ...(map.gap !== undefined && map.gap !== 0.1 && { gap: map.gap }), ...(map.alsoType && { alsoType: true }) };
    if (Object.keys(opts).length) L.push(`${k}.actionMap(${q(opts)});`);
    for (const r of map.rules) {
      const v = r.of !== undefined ? q(r.of) : r.at ?? r.ms;
      L.push(`${k}.when(${q(r.when)}${v !== undefined ? `, ${v}` : ''})${r.if ? `.if(${q(r.if)})` : ''}${r.mode ? `.how(${q(r.mode)})` : ''}.do(${q(r.do)});`);
    }
  }
  return `${L.join('\n')}\n`;
}

// the rules as the editors store them (defaults filled, wire steps): for comparing round trips
function normal(table) {
  return (table.maps ?? []).map((m) => { const { summary, slot, ...p } = preview(m); return p; });
}

module.exports = { PART, toTree, treeParts, readTree, fromProgram, toKbcode, normal };
