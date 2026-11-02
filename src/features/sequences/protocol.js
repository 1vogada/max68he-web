// Play sequences (open firmware 0xEF): the 'sequenceStatus' block, 'sequence' table and the sequence commands of
// src/schema/sequences.json. Pure (no I/O); src/protocol re-exports them.
const { PagedTable } = require('../../base/paged-table');
const { SettingsBlock } = require('../../base/settings-block');
const { command } = require('../../base/command');
const schema = require('../../schema');

const table = new PagedTable(schema.table('sequence'));
const status = new SettingsBlock(schema.block('sequenceStatus'));
const vmStatus = new SettingsBlock(schema.block('sequenceVmStatus'));

// ---- play sequence (open firmware 0xEF, seq.h, caps 'sequence') -------------
// [EF, sub, ...]; replies: [2] result, [8] playing, [9] flags, [10..11] next step,
// [12..13] steps loaded, [14..15] capacity, [16] why it last ended.
// Step = [delay ms u16 LE, type, a, b], 11 per APPEND chunk.
const SEQ = { OP: 0xef, STATUS: 0, CLEAR: 1, APPEND: 2, PLAY: 3, STOP: 4, CHUNK: 11, STEP_BYTES: 5, CAPACITY: 512, MAX_DELAY: 0xffff };
// glide = a mouse glide's header step, glideArg = its 2 or 4 argument steps (caps 'sequenceGlide')
const SEQ_EVENTS = ['wait', 'down', 'up', 'release', 'mouseDown', 'mouseUp', 'move', 'wheel', 'glide', 'glideArg'];   // type byte = index
const SEQ_ERRORS = [null, 'busy (a sequence is playing)', 'chunk out of order', 'too many steps', 'bad step', 'nothing loaded', 'unknown command'];
const SEQ_ENDS = [null, 'done', 'stopped', 'key pressed', 'blocked', 'cleared'];

// STATUS / CLEAR / STOP (APPEND and PLAY have their own builders below)
const SUBS = { [SEQ.STATUS]: () => status.getPacket(), [SEQ.CLEAR]: () => command('sequenceClear').packet(), [SEQ.STOP]: () => command('sequenceStop').packet() };
const seqPacket = (sub) => SUBS[sub]();
const seqPlayPacket = (stopOnKey = false) => command('sequencePlay').packet({ stopOnKey: stopOnKey ? 1 : 0 });

// steps: [{ delay, type, a, b }] (type = SEQ_EVENTS index) -> APPEND packets in order
function seqAppendPackets(steps) {
  const out = [];
  for (let start = 0; start < steps.length; start += SEQ.CHUNK) {
    const chunk = steps.slice(start, start + SEQ.CHUNK);
    const data = chunk.flatMap(({ delay = 0, type, a = 0, b = 0 }) => [delay & 0xff, (delay >> 8) & 0xff, type, a, b]);
    out.push(table.packet(table.def.write, { startLo: start & 0xff, startHi: start >> 8, n: chunk.length }, data));
  }
  return out;
}
// script VM 5 (caps 'seqProgram'): the steps are the program's sequence section (src/vm/program-parts.js
// withSequence: the same 5 bytes a step), played with [ED, 8, op, flags]; replies carry the 0xEF status bytes
const SEQ_VM = { STATUS: 0, PLAY: 1, STOP: 2 };
const SEQ_VM_ERRORS = { 3: 'unknown sequence command', 5: 'nothing to play (no sequence in the program, or the program is not running)', 255: 'the firmware has no sequence player (script VM older than 5)' };
// play flags: bit0 stop on a key press, bit1 the program's own sequence (kept, what playSequence() plays)
const seqVmPacket = (op, stopOnKey = false, own = false) => (op === SEQ_VM.PLAY ? command('sequenceVmPlay').packet({ flags: (stopOnKey ? 1 : 0) | (own ? 2 : 0) })
  : op === SEQ_VM.STOP ? command('sequenceVmStop').packet() : vmStatus.getPacket());
// steps: [{ delay, type, a, b }] -> the section bytes
const seqBytes = (steps) => steps.flatMap(({ delay = 0, type, a = 0, b = 0 }) => [delay & 0xff, (delay >> 8) & 0xff, type, a & 0xff, b & 0xff]);
function parseSeqVmStatus(r) {
  return { ...parseSeqStatus(r), error: SEQ_VM_ERRORS[r[2]] ?? (r[2] ? `error ${r[2]}` : null) };
}
function parseSeqStatus(r) {
  return { error: SEQ_ERRORS[r[2]] ?? (r[2] ? `error ${r[2]}` : null), playing: r[8] === 1, stopOnKey: !!(r[9] & 1),
    step: r[10] | (r[11] << 8), steps: r[12] | (r[13] << 8), capacity: r[14] | (r[15] << 8), ended: SEQ_ENDS[r[16]] ?? null };
}

module.exports = {
  SEQ, SEQ_EVENTS, seqPacket, seqPlayPacket, seqAppendPackets, parseSeqStatus,
  SEQ_VM, seqVmPacket, seqBytes, parseSeqVmStatus,
};
