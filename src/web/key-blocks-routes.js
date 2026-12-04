// The Key wizard's Blocks workspace (Blockly JSON), so the blocks re-open exactly as built:
// GET /api/key-blocks -> { workspace, from: 'keyboard' | 'file' } (null: none saved), PUT /api/key-blocks
// { workspace } (null forgets it) -> { workspace, stored, form?, bytes?, note? }.
// A keyboard whose maps live in the program (CAPS 'kaProgram') keeps it with the program, compactly (the setup's
// tree, features/key-actions/blocks-layout.js), so any PC opens the same blocks; config/key-blocks.json
// (git-ignored; the web version's fs stand-in keeps it in browser storage) stays as the cache and the fallback
// for older keyboards and setups stored before (old files keep loading). The keyboard's rules stay the truth:
// the page rebuilds blocks from them when nothing is saved and says so when the two drifted apart.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', '..', 'config', 'key-blocks.json');
const MAX_BYTES = 60000;       // under the server's 64 KB body limit

function keyBlocksRoutes({ httpError, keyboard = null, file = FILE }) {
  const read = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).workspace ?? null; } catch { return null; }
  };
  // the open keyboard when it keeps the layout with its program, else null (none, busy, older firmware)
  const onBoard = async () => {
    if (!keyboard) return null;
    try {
      const k = await keyboard();
      return k?.info?.custom && typeof k.getBlocksLayout === 'function' && await k._kaProg?.() ? k : null;
    } catch { return null; }
  };
  return {
    'GET /api/key-blocks': async () => {
      const k = await onBoard();
      const got = k ? await k.getBlocksLayout().catch(() => null) : null;
      if (got?.stored) return { workspace: got.workspace, from: 'keyboard' };
      return { workspace: read(), from: 'file' };
    },
    'PUT /api/key-blocks': async (body) => {
      const ws = body?.workspace;
      if (ws !== null && (typeof ws !== 'object' || Array.isArray(ws))) throw httpError(400, 'workspace is a Blockly workspace (JSON object) or null');
      const text = JSON.stringify({ workspace: ws, savedAt: new Date().toISOString() });
      const size = new TextEncoder().encode(text).length;   // bytes, not characters (a non-ASCII character takes 2 to 4)
      if (size > MAX_BYTES) throw httpError(400, `the blocks are too big to keep (${size} B, at most ${MAX_BYTES})`);
      const k = await onBoard();
      let kept = { stored: false };
      if (k) {
        try { kept = await k.setBlocksLayout(ws); } catch (e) { kept = { stored: false, note: `not kept on the keyboard: ${e.message}` }; }
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return { workspace: ws, ...kept };
    },
  };
}

module.exports = { keyBlocksRoutes };
