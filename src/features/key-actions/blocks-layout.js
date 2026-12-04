// The Blocks workspace (web/key-blocks.js, Blockly JSON) stored with the program on the keyboard, compactly, in
// the setup's tree (src/vm/rule-tree.js part 1). The blocks themselves can be rebuilt from the program's maps
// (web/key-blocks-compile.js decompile); what the keyboard has to keep is only what that rebuild can't know:
//   form 0  none: the blocks are rebuilt from the maps (and tidied); a PC's config/key-blocks.json is not used
//   form 1  positions: the workspace is made of the rebuild's pieces (a "when" block with its stack, or one
//           remap block; remaps may be stacked any way), in another order, at other places:
//           [1, n stacks, n x (k pieces, k x piece index, x, y)] as varints (x, y zigzag, whole pixels)
//   form 2  workspace: the Blockly JSON without block ids (Blockly makes new ones), UTF-8; the setup blob is
//           LZSS-packed as a whole (src/kbscript-store.js)
// Pure: the driver encodes / decodes against the maps it reads from the program (fromRecord shape, key names).
const C = require('../../../web/key-blocks-compile');
const K = require('../../../web/key-blocks-core');

const FORM = { none: 0, positions: 1, workspace: 2 };
const MAX_WS = 60000;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const utf8 = (s) => Array.from(new TextEncoder().encode(s));
const unutf8 = (b) => new TextDecoder().decode(Uint8Array.from(b));
function varint(n, out) { let v = n >>> 0; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b); } while (v); }
function readVarint(b, at) {
  let v = 0, s = 0, i = at.i;
  for (;;) { if (i >= b.length || s > 28) throw new Error('blocks layout: truncated'); const x = b[i++]; v |= (x & 0x7f) << s; s += 7; if (!(x & 0x80)) break; }
  at.i = i;
  return v >>> 0;
}
const zz = (n) => ((n << 1) ^ (n >> 31)) >>> 0;
const unzz = (n) => (n >>> 1) ^ -(n & 1);

// a block without ids and places, keys sorted, checkbox values as booleans (Blockly saves false, the rebuild
// 'FALSE'): equal when the blocks are the same
function canon(b) {
  if (Array.isArray(b)) return b.map(canon);
  if (b === 'TRUE' || b === 'FALSE') return b === 'TRUE';
  if (!isObj(b)) return b;
  const out = {};
  for (const k of Object.keys(b).sort()) if (k !== 'id' && k !== 'x' && k !== 'y') out[k] = canon(b[k]);
  return out;
}
const noIds = (b) => {
  if (Array.isArray(b)) return b.map(noIds);
  if (!isObj(b)) return b;
  const out = {};
  for (const [k, v] of Object.entries(b)) if (k !== 'id') out[k] = noIds(v);
  return out;
};

// the maps the Blocks view can show (the page leaves out the rest), and modes as it has them (1..3, blank names)
const blockModes = (modes) => [1, 2, 3].map((id) => ({ id, name: '', active: false, ...(modes ?? []).find((m) => m.id === id) }));
function blockMaps(maps, modes) {
  const md = blockModes(modes);
  return (maps ?? []).filter((m) => { try { K.fromMaps([m], md); return true; } catch { return false; } });
}
const rebuild = (maps, modes) => C.decompile(blockMaps(maps, modes), blockModes(modes));
const tops = (ws) => (Array.isArray(ws?.blocks?.blocks) ? ws.blocks.blocks : []);

// a top block -> its pieces: a stack of remap blocks is one piece per remap, anything else is one piece
function piecesOf(top) {
  if (top?.type !== 'kb_remap') return [top];
  const out = [];
  for (let b = top; b; b = b.next?.block) { const { next, ...one } = b; out.push(one); }
  return out;
}
const piecesOfWs = (ws) => tops(ws).flatMap(piecesOf);
const stack = (pieces) => pieces.reduceRight((next, p) => ({ ...JSON.parse(JSON.stringify(p)), ...(next && { next: { block: next } }) }), null);

// workspace (Blockly JSON | null) -> bytes. null = form 0
function encode(ws, { maps = [], modes = [] } = {}) {
  if (ws == null) return [FORM.none];
  if (!isObj(ws)) throw new Error('the Blocks workspace is a Blockly workspace (JSON object) or null');
  const plain = Object.keys(ws).every((k) => k === 'blocks') && Object.keys(ws.blocks ?? {}).every((k) => k === 'blocks' || k === 'languageVersion');
  const built = piecesOfWs(rebuild(maps, modes)).map((b) => JSON.stringify(canon(b)));
  if (plain && piecesOfWs(ws).length === built.length) {
    const used = new Set(), out = [FORM.positions];
    varint(tops(ws).length, out);
    let ok = true;
    for (const t of tops(ws)) {
      const ps = piecesOf(t);
      varint(ps.length, out);
      for (const p of ps) {
        const c = JSON.stringify(canon(p)), i = built.findIndex((x, j) => !used.has(j) && x === c);
        if (i < 0) { ok = false; break; }
        used.add(i);
        varint(i, out);
      }
      if (!ok) break;
      varint(zz(Math.round(Number(t.x) || 0)), out); varint(zz(Math.round(Number(t.y) || 0)), out);
    }
    if (ok) return out;
  }
  const bytes = utf8(JSON.stringify(noIds(ws)));   // the limit is in bytes: a non-ASCII character takes 2 to 4
  if (bytes.length > MAX_WS) throw new Error(`the blocks are too big to keep (${bytes.length} B, at most ${MAX_WS})`);
  return [FORM.workspace, ...bytes];
}

// bytes -> { form, workspace (Blockly JSON | null) }; a positions layout that no longer fits the maps -> null workspace
function decode(bytes, { maps = [], modes = [] } = {}) {
  const b = Array.from(bytes ?? []);
  if (!b.length || b[0] === FORM.none) return { form: 'none', workspace: null };
  if (b[0] === FORM.workspace) return { form: 'workspace', workspace: JSON.parse(unutf8(b.slice(1))) };
  if (b[0] !== FORM.positions) throw new Error(`blocks layout form ${b[0]} is newer than this driver`);
  const ws = rebuild(maps, modes), built = piecesOfWs(ws), used = new Set(), out = [];
  const none = { form: 'positions', workspace: null };
  const at = { i: 1 }, n = readVarint(b, at);
  for (let s = 0; s < n; s++) {
    const k = readVarint(b, at), ps = [];
    for (let j = 0; j < k; j++) { const i = readVarint(b, at); if (!built[i] || used.has(i)) return none; used.add(i); ps.push(built[i]); }
    const x = unzz(readVarint(b, at)), y = unzz(readVarint(b, at));
    if (ps.length) out.push({ ...stack(ps), x, y });
  }
  if (used.size !== built.length) return none;
  ws.blocks.blocks = out;
  return { form: 'positions', workspace: ws };
}

// the rules the workspace makes, as the page compares them (key-blocks.js checkDrift); throws when it doesn't compile
const rulesOf = (ws, modes) => JSON.stringify(C.compile(ws, { modes: blockModes(modes), maxKeys: 32 }).batch().maps);
const rulesOfMaps = (maps, modes) => JSON.stringify(K.toBatch(K.fromMaps(blockMaps(maps, modes), blockModes(modes)).blocks, { modes: blockModes(modes) }).maps);

// After a map write that did not come from Blocks: the layout stays when it still shows the maps, else form 0
// (Blocks then rebuilds them from the keyboard). -> bytes
function carry(bytes, { before, after, modes, modesBefore = modes }) {
  const b = Array.from(bytes ?? []);
  if (!b.length || b[0] === FORM.none) return b;
  try {
    if (b[0] === FORM.positions) {
      const same = JSON.stringify(canon(piecesOfWs(rebuild(before, modesBefore)))) === JSON.stringify(canon(piecesOfWs(rebuild(after, modes))));
      return same ? b : [FORM.none];
    }
    const { workspace } = decode(b, { maps: after, modes });
    return workspace && rulesOf(workspace, modes) === rulesOfMaps(after, modes) ? b : [FORM.none];
  } catch { return [FORM.none]; }
}

module.exports = { FORM, encode, decode, carry, rebuild, canon };
