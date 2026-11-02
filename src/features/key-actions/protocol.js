// Key action engine packets (open firmware 0xEE): the 'keyActions', 'kaConditions' and 'kaModes' tables and
// the 'kaInfo' block of src/schema/key-actions.json give every request; the record / condition / mode codecs
// are here. Pure (no I/O); src/protocol re-exports them.
const { checkSlot, u16, u32 } = require('../../protocol/core');
const { PagedTable } = require('../../base/paged-table');
const { SettingsBlock } = require('../../base/settings-block');
const schema = require('../../schema');

const T = { records: new PagedTable(schema.table('keyActions')), conds: new PagedTable(schema.table('kaConditions')),
  modes: new PagedTable(schema.table('kaModes')) };
const info = new SettingsBlock(schema.block('kaInfo'));

// ---- key action maps (open firmware 0xEE, caps 'keyActions') ------------------
// Per key: what happens at which depth / after how long held (spec.js has the JSON form).
// [EE, 0 INFO] -> [8] table entries, [9] max rules, [10] in use, [11] record bytes;
// [EE, 1 GET, slot] -> [2] 0 / 1 no map, [3] slot, [8..63] record;
// [EE, 2 SET, slot] + record -> [2] 0 ok / 2 table full / 3 bad rule ([3] rule index, 0xFF header) / 4 bad slot;
// [EE, 3 LIST, start] -> [3] slots returned, [4] total in use, [8..] slots with maps (ascending).
// Record (56): [0] slot [1] n [2] gap cmm [3] flags [4..5] press cmm LE [6..7] 0, then 6 rules of
// 8 bytes: [trigger | condition << 4, mode, tval lo, tval hi, output, a, b, c].
// Engine 2 (INFO [12] >= 2, feature 'keyModes'): [13] condition entries, [14] modes, [15] active modes;
// [EE, 4 COND_GET, idx] -> [3] idx, [8..11] entry; [EE, 5 COND_SET, idx] + entry -> 3 bad / 4 bad idx / 5 in use;
// [EE, 6 MODE_GET, n] -> [3] n, [4] active mask, [8..23] name; [EE, 7 MODE_SET, n] + name -> 3 bad / 4 bad n.
// Condition entry: [k0, k1, k2] slots held (0xFF unused), [3] modes on | modes off << 4.
// Engine 3 (INFO [12] = 3): a mouse keys ARG rule's mode byte = keep ms / 10 (0..100), c bit 0 = shared
// speed; engine 2 refuses a non-zero ARG mode / c. Engine 4 (INFO [12] = 4): ARG c bits 1..2 = speed by
// (0 time, 1 pressure, 2 both; 3 refused), and with 1 / 2 a DEPTH rule right after the ARG:
// [0x0F, 0, 0, 0, from, to, 0, 0] in 0.1 mm (0 <= from < to <= 40); engine 3 refuses those bits.
// FLASH output 11 (CAPS3 bit 9 'modeFlash', any engine): [trigger, TIMES 1..15, tval, 11, R, G, B]: the mode
// byte is the number of flashes, R, G, B 0,0,0 = green; the hold bar column flashes that often (once per fire).
// Engine 6 (caps 'kaPool', INFO [12] = 6): the table is sized from the keyboard's free RAM / flash. A key
// takes any number of records (record [6] = part, 6 rules each), a record's condition nibble c means entry
// bank * 15 + c (record [7] = bank), condition entries are 12 bytes ([k0, k1, k2, v5 byte, on u32, off u32]),
// 32 modes (1..3 = user layers, 4..32 flags), mode records carry their own flash settings ([24..31]).
// CONDS / MODES are engine 2..5's sizes; the keyboard's are in keyActionsInfo().
// TEXT output 12 (engine 7): [trigger, press | tap, tval, 12, n, 0, 0]: the keyboard types text key n (0..63)
// by itself, like that text key on the keymap (text typing mode, Unicode option and all).
const KA = { OP: 0xee, INFO: 0, GET: 1, SET: 2, LIST: 3, COND_GET: 4, COND_SET: 5, MODE_GET: 6, MODE_SET: 7,
  RECORD: 56, MAX_RULES: 6, RULE: 8, CONDS: 15, MODES: 3, NAME: 16, ARG: 15, FLASH: 11, FLASH_MAX: 15,
  MAX_CONDS: 255, MAX_MODES: 32, BANK: 15, COND_BYTES: 12, MAX_PARTS: 255, MF_SET: 0x80, TEXT: 12, TEXTS: 64, TEXT_ENGINE: 7 };
const KA_ERRORS = T.records.def.errors;
const KA_COND_FREE = [0xff, 0xff, 0xff, 0];
const kaSlot = (slot) => { checkSlot(slot); return slot; };
const kaInfoPacket = () => info.getPacket();
const kaGetPacket = (slot, part = 0) => T.records.packet(T.records.def.read, { slot: kaSlot(slot), part });
const kaListPacket = (start) => T.records.packet(T.records.def.list, { start: kaSlot(start) });
function kaSetPacket(slot, record) {
  if (record.length !== KA.RECORD) throw new Error(`a key action record is ${KA.RECORD} bytes`);
  return T.records.packet(T.records.def.write, { slot: kaSlot(slot) }, record);
}
// { slot, gap, flags, press, part?, bank?, rules: [{ trigger, mode, tval, output, a, b, c, cond? }] } (wire units)
// <-> 56 bytes. cond is the entry number (1-based); on the wire a rule names entry bank * 15 + nibble.
function encodeKaRecord({ slot, gap = 0, flags = 0, press = 0, part = 0, bank = 0, rules = [] }) {
  if (rules.length > KA.MAX_RULES) throw new Error(`at most ${KA.MAX_RULES} rules per record`);
  const r = new Array(KA.RECORD).fill(0);
  r.splice(0, 8, slot, rules.length, gap, flags, press & 0xff, (press >> 8) & 0xff, part, bank);
  rules.forEach((x, i) => {
    const nib = x.cond ? x.cond - bank * KA.BANK : 0;
    if (nib < 0 || nib > KA.BANK) throw new Error(`condition entry ${x.cond} is not in bank ${bank} (entries ${bank * KA.BANK + 1}..${bank * KA.BANK + KA.BANK})`);
    r.splice(8 + i * KA.RULE, KA.RULE, (x.trigger & 0x0f) | (nib << 4), x.mode, x.tval & 0xff, (x.tval >> 8) & 0xff,
      x.output, x.a & 0xff, (x.b ?? 0) & 0xff, (x.c ?? 0) & 0xff);
  });
  return r;
}
function decodeKaRecord(b) {
  const n = Math.min(b[1], KA.MAX_RULES), bank = b[7] ?? 0;
  return { slot: b[0], gap: b[2], flags: b[3], press: b[4] | (b[5] << 8), ...(b[6] && { part: b[6] }), ...(bank && { bank }),
    rules: Array.from({ length: n }, (_, i) => {
      const o = 8 + i * KA.RULE, nib = b[o] >> 4;
      return { trigger: b[o] & 0x0f, cond: nib ? bank * KA.BANK + nib : 0, mode: b[o + 1], tval: b[o + 2] | (b[o + 3] << 8), output: b[o + 4], a: b[o + 5], b: b[o + 6], c: b[o + 7] };
    }) };
}
// 2 / 3 as INFO [12] says (3: mouse keys can share speed)
// engine 6: entries / used / conditions as u16, activeModes u32, pool { bytes, used }, imageBytes
function parseKaInfo(r) {
  const engine = r[12] >= 2 ? r[12] : 1;
  const out = { entries: r[8], maxRules: r[9], used: r[10], recordBytes: r[11], engine,
    conditions: engine >= 2 ? r[13] : 0, modes: engine >= 2 ? r[14] : 0, activeModes: engine >= 2 ? r[15] : 0 };
  if (engine < 6) return out;
  return { ...out, entries: u16(r, 20), used: u16(r, 22), conditions: u16(r, 24), activeModes: u32(r, 16), bank: r[26] || KA.BANK,
    maxParts: r[27], pool: { bytes: u32(r, 28), used: u32(r, 32) }, imageBytes: u16(r, 36) };
}
const kaIdx = (t, i) => t.checkIndex(i);
const kaCondGetPacket = (idx) => T.conds.packet(T.conds.def.read, { idx: kaIdx(T.conds, idx) });
// entry: 4 bytes (modes 1..3 in byte 3) or 12 ([k0, k1, k2, v5 byte, on u32, off u32]); sent in its shortest
// form: 4 bytes for modes 1..3 (every engine reads them), 12 when it names modes 4..32 (engine 6)
function kaCondSetPacket(idx, entry) {
  if (!Array.isArray(entry) || (entry.length !== 4 && entry.length !== KA.COND_BYTES)) throw new Error('a condition entry is 4 or 12 bytes');
  return T.conds.packet(T.conds.def.write, { idx: kaIdx(T.conds, idx) }, compactCond(entry));
}
// 4 or 12 bytes -> 12 (masks from byte 3 when the masks are 0, byte 3 from the masks' modes 1..3)
function wideCond(e) {
  let on = e.length === KA.COND_BYTES ? u32(e, 4) : 0, off = e.length === KA.COND_BYTES ? u32(e, 8) : 0;
  if (!on && !off) { on = e[3] & 7; off = (e[3] >> 4) & 7; }
  const le = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  return [e[0], e[1], e[2], (on & 7) | ((off & 7) << 4), ...le(on), ...le(off)];
}
// 12 (or 4) bytes -> the shortest form: 4 bytes when the modes are 1..3, else 12
function compactCond(e) {
  const w = wideCond(e), on = u32(w, 4), off = u32(w, 8);
  return (on | off) >>> 3 ? w : w.slice(0, 4);
}
const kaModeGetPacket = (n) => T.modes.packet(T.modes.def.read, { n: kaIdx(T.modes, n) });
// name: string (UTF-8, at most 16 bytes; '' = unnamed); flash (engine 6, optional): { enter, enterColor, leave,
// leaveColor } -> [24..31] with bit 7 set (the mode's own flash settings); without it the settings stay
function kaModeSetPacket(n, name, flash) {
  return T.modes.packet(T.modes.def.write, { n: kaIdx(T.modes, n) }, [...encodeModeName(name), ...(flash ? modeRecFlash(flash) : [])]);
}
function modeRecFlash({ enter = true, enterColor = [0, 0, 0], leave = true, leaveColor = [0, 0, 0] }) {
  return [KA.MF_SET | (enter ? 0 : 1) | (leave ? 0 : 2), ...enterColor, 0, ...leaveColor];
}
function encodeModeName(name) {
  const b = [...new TextEncoder().encode(String(name))];
  if (b.length > KA.NAME) throw new Error(`a mode name is at most ${KA.NAME} bytes (UTF-8)`);
  if (b.includes(0)) throw new Error('a mode name has no NUL characters');
  return [...b, ...new Array(KA.NAME - b.length).fill(0)];
}
function decodeModeName(bytes) {
  const end = bytes.indexOf(0);
  return new TextDecoder().decode(Uint8Array.from(end < 0 ? bytes : bytes.slice(0, end)));
}
const parseKaCond = (r) => ({ idx: r[3], entry: compactCond(r.slice(8, 8 + KA.COND_BYTES)) });
// flash: the mode's own flash settings (engine 6, [24] bit 7), else null (options / defaults)
const parseKaMode = (r) => ({ id: r[3], active: r[4], name: decodeModeName(r.slice(8, 8 + KA.NAME)),
  flash: r[24] & KA.MF_SET ? { enter: !(r[24] & 1), enterColor: r.slice(25, 28), leave: !(r[24] & 2), leaveColor: r.slice(29, 32) } : null });

module.exports = {
  KA, KA_ERRORS, KA_COND_FREE, kaInfoPacket, kaGetPacket, kaListPacket, kaSetPacket, encodeKaRecord, decodeKaRecord, parseKaInfo, kaCondGetPacket, kaCondSetPacket, wideCond, compactCond, kaModeGetPacket, kaModeSetPacket, modeRecFlash, encodeModeName, decodeModeName, parseKaCond, parseKaMode,
};
