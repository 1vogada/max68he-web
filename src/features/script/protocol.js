// On-keyboard scripts (open firmware 0xED, script.h, caps 'script'): the 'scriptStatus' block,
// 'scriptProgram' table and script commands of src/schema/script.json. Pure (no I/O); src/protocol
// re-exports them.
const { PagedTable } = require('../../base/paged-table');
const { SettingsBlock } = require('../../base/settings-block');
const { command } = require('../../base/command');
const schema = require('../../schema');

const table = new PagedTable(schema.table('scriptProgram'));
const status = new SettingsBlock(schema.block('scriptStatus'));

// [ED, sub, ...] (host frame); replies: [2] result, STATUS fields from [8] (schema scriptStatus)
const SCRIPT = { OP: 0xed, STATUS: 0, BEGIN: 1, WRITE: 2, COMMIT: 3, STOP: 4, START: 5, READ: 6, VARS: 7, CHUNK: 56 };
const SCRIPT_ERRORS = [null, 'busy (still stopping the script)', 'out of order', 'out of range', 'CRC mismatch', 'nothing to start'];
const SCRIPT_STATES = ['empty', 'loading', 'running', 'fault', 'stopped'];

// STATUS / BEGIN / STOP / START, READ [n, off] and VARS [n, start]
function scriptPacket(sub, header = []) {
  switch (sub) {
  case SCRIPT.STATUS: return status.getPacket();
  case SCRIPT.BEGIN: return header[1] ? command('scriptBeginWarm').packet({ totalLo: header[0] & 0xff, totalHi: header[0] >> 8 })
    : header.length ? command('scriptBeginSized').packet({ totalLo: header[0] & 0xff, totalHi: header[0] >> 8 })
    : command('scriptBegin').packet();     // VM 3: the bytes to come, so the store reserves just that
  case SCRIPT.STOP: return command('scriptStop').packet();
  case SCRIPT.START: return command('scriptStart').packet();
  case SCRIPT.READ: return table.packet(table.def.read, { n: header[0], offLo: header[1], offHi: header[2] });
  case SCRIPT.VARS: return command('scriptVars').packet({ n: header[0], start: header[1] });
  default: throw new Error(`script sub-command ${sub}: use its own builder`);
  }
}
// bytes (program, then the stored setup) -> WRITE packets in order from 0
function scriptWritePackets(bytes) {
  const out = [];
  for (let off = 0; off < bytes.length; off += SCRIPT.CHUNK) {
    const chunk = bytes.slice(off, off + SCRIPT.CHUNK);
    out.push(table.packet(table.def.write, { n: chunk.length, offLo: off & 0xff, offHi: off >> 8 }, chunk));
  }
  return out;
}
// src / fmt (VM 2): that many bytes of stored setup (kbscript-store.js) were written after the program
const scriptCommitPacket = (len, crc, save = true, src = 0, fmt = 0) =>
  command('scriptCommit').packet({ save: save ? 1 : 0, lenLo: len & 0xff, lenHi: len >> 8, srcLo: src & 0xff, srcHi: src >> 8 },
    [crc & 0xff, (crc >>> 8) & 0xff, (crc >>> 16) & 0xff, crc >>> 24, src ? fmt : 0]);
function parseScriptStatus(r) {
  const u16 = (i) => r[i] | (r[i + 1] << 8), u32 = (i) => (r[i] | (r[i + 1] << 8) | (r[i + 2] << 16) | (r[i + 3] << 24)) >>> 0;
  return { error: SCRIPT_ERRORS[r[2]] ?? (r[2] ? `error ${r[2]}` : null), state: SCRIPT_STATES[r[8]] ?? `state ${r[8]}`, fault: r[9],
    faultPc: u16(10), faultHandler: r[12], vm: r[13], codeMax: u16(14), length: u16(16), crc: u32(18), vars: r[22], stack: r[23],
    passSteps: u16(24), handlers: r[26], timers: r[27], saved: Boolean(r[28] & 1), dropped: u16(29), runs: u32(31),
    srcLength: r[13] >= 2 ? u16(35) : 0, srcFormat: r[13] >= 2 ? r[37] : 0,
    // VM 3: codeMax is the store's room for program + setup, progMax the program the verifier takes
    progMax: r[13] >= 3 ? u16(38) : u16(14),
    // VM 4: [40] bit0 = the rule walker runs rule tables (builds without the native engine), bit1 = mode layers,
    // bit2 = the walker's glide / axis-from-depth outputs (rule-table.js encodes them) and the Fn + Esc hatch,
    // bit4 = its extras: the mode start / end trigger (rules { when: 'modeStart' | 'modeEnd', of }), depth tests in
    // conditions (if { deeper | notDeeper }) and glide curves
    rulesWalker: r[13] >= 4 && Boolean(r[40] & 1), modeLayers: r[13] >= 4 && Boolean(r[40] & 2),
    ruleOutputs: r[13] >= 4 && Boolean(r[40] & 4), walkerExtras: r[13] >= 4 && Boolean(r[40] & 16) };
}

module.exports = { SCRIPT, SCRIPT_ERRORS, scriptPacket, scriptWritePackets, scriptCommitPacket, parseScriptStatus };
