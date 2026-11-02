// Macros (stock 0x8B read / 0x0B write): the 'macros' table of src/schema/stock.json with the macro body
// as its record codec. Pure (no I/O); src/protocol re-exports it.
const { PagedTable } = require('../../base/paged-table');
const schema = require('../../schema');

// The firmware bounds-checks none of these IDs; out-of-range values write
// past its buffers (monsgeek-akko-linux docs/bugs/oob_hazards.txt). A macro
// id >= 16 overflows the stack in the flash-save path.
const MACRO_MAX = schema.table('macros').index.max;
// Macro body: repeat count u16, then per step [usage, down<<7 | delay] when
// delay is 1..127 ms, else [usage, down<<7, delay lo, delay hi]. 256 bytes max.
// steps: [{ usage, down, delayMs }]
function encodeMacro(steps, repeat = 1) {
  if (!Number.isInteger(repeat) || repeat < 0 || repeat > 0xffff) throw new Error('repeat is 0..65535');
  const out = [repeat & 0xff, repeat >> 8];
  for (const { usage, down, delayMs } of steps) {
    if (!Number.isInteger(usage) || usage < 1 || usage > 0xff) throw new Error(`bad usage ${usage}`);
    const d = Math.max(1, Math.min(0xffff, Math.round(delayMs ?? 10)));
    if (d <= 127) out.push(usage, (down ? 0x80 : 0) | d);
    else out.push(usage, down ? 0x80 : 0, d & 0xff, d >> 8);
  }
  if (out.length > 256) throw new Error('macro too long (256 bytes max)');
  return out;
}

function decodeMacro(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xff) return { repeat: 0, steps: [] }; // erased flash
  const repeat = bytes[0] | (bytes[1] << 8);
  const steps = [];
  for (let i = 2; i + 1 < bytes.length && bytes[i] && bytes[i] !== 0xff; ) {
    const usage = bytes[i];
    const down = (bytes[i + 1] & 0x80) !== 0;
    let delayMs = bytes[i + 1] & 0x7f;
    i += 2;
    if (delayMs === 0) { delayMs = bytes[i] | (bytes[i + 1] << 8); i += 2; }
    steps.push({ usage, down, delayMs });
  }
  return { repeat, steps };
}

// the table: read 4 raw pages and decode; write the encoded body in as many pages as it fills
const table = new PagedTable(schema.table('macros'), { decode: (bytes) => decodeMacro(bytes) });
const checkMacroIndex = (index) => { table.checkIndex(index); };
const macroPages = (index, body) => table.writePackets({ index: table.checkIndex(index) }, body);

module.exports = {
  MACRO_MAX, encodeMacro, decodeMacro, checkMacroIndex, macroPages,
};
Object.defineProperty(module.exports, 'table', { value: table });   // for the feature, not re-exported
