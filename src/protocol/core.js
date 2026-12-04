// ROYUAN gen2 protocol core: packet framing and checksums, opcodes (OP), FORBIDDEN, the open-firmware
// host API frame (HOST, hostPacket) and CAPS parsing. Pure (no I/O); feature packets build on it.
// Reference: github.com/dniminenn/sharkfin docs/PROTOCOL.md

const REPORT_LEN = 64;

const OP = {
  IDENTIFY: 0x8f,
  GET_REPORT_RATE: 0x83,
  SET_PROFILE: 0x04,
  GET_PROFILE: 0x84,
  SET_LED: 0x07,
  GET_LED: 0x87,
  GET_DEBOUNCE: 0x86,
  GET_SLEEP: 0x91,
  SET_OPTIONS: 0x09,
  GET_OPTIONS: 0x89,
  GET_AUTO_OS: 0x97,
  SET_REPORT_RATE: 0x03,
  SET_KEYMAP: 0x0a,
  GET_KEYMAP: 0x8a,
  SET_MACRO: 0x0b,
  GET_MACRO: 0x8b,
  SET_USERPIC: 0x0c,
  SET_FN: 0x10,
  GET_FN: 0x90,
  SET_HALL: 0x65,
  TRAVEL_STREAM: 0x1b, // RAM flag only, not saved
  SET_AUDIO_VIZ: 0x0d, // streamed, not saved (mode 20/22)
  SET_SCREEN_COLOR: 0x0e, // streamed, not saved (mode 21)
  GET_HALL: 0xe5,
};

// Refused by packet(): flash erase (0xAC, 0x2C), bootloader (0x7F, 0x30),
// factory reset (0x01), sensor calibration (0x1C, 0x1E: can save zeroed tables),
// ISP prepare (0xC5, arms the bootloader entry; see dot-agi/ry5088-flasher).
const FORBIDDEN = new Set([0xac, 0x2c, 0x7f, 0x30, 0x01, 0x1c, 0x1e, 0xc5]);

const SLOTS = 128;

// One travel count in mm, by firmware revision (e.g. 0x504).
function unitMm(revision) {
  if (revision >= 0x500) return 0.005;
  if (revision < 0x300) return 0.1;
  return 0.01;
}

function checksum(buf, end) {
  let sum = 0;
  for (let i = 0; i < end; i++) sum += buf[i];
  return 0xff - (sum & 0xff);
}

// mode: 'bit7' checksum at byte 7, 'bit8' at byte 8, 'none'.
function packet(opcode, payload = [], mode = 'bit7') {
  const chunk = chunkIndex(opcode, payload);
  if (chunk > MAX_CHUNK) throw new Error(`chunk index ${chunk} exceeds ${MAX_CHUNK}`);
  if (FORBIDDEN.has(opcode)) throw new Error(`opcode 0x${opcode.toString(16)} is refused`);
  if (payload.length > 6 && mode === 'bit7') throw new Error('bit7 payload is at most 6 bytes');
  const buf = new Array(REPORT_LEN).fill(0);
  buf[0] = opcode;
  payload.forEach((b, i) => { buf[1 + i] = b & 0xff; });
  if (mode === 'bit7') buf[7] = checksum(buf, 7);
  else if (mode === 'bit8') buf[8] = checksum(buf, 8);
  return buf;
}

const wireToMm = (wire, unit) => Math.round(wire * unit * 1000) / 1000;

const MAX_CHUNK = 9;
const checkProfile = (profile) => { if (![0, 1, 2, 3].includes(profile)) throw new Error(`profile must be 0..3, got ${profile}`); };
const checkLayer = (layer) => { if (![0, 1, 2, 3].includes(layer)) throw new Error(`layer must be 0..3, got ${layer}`); };

// Page index of a chunked write, or -1 for single-slot and other packets.
function chunkIndex(opcode, p) {
  if (opcode === 0x0b) return p[1] ?? 0;                      // macro [id, page]
  if (opcode === 0x0c) return p[2] ?? 0;                      // picture [pic, FF, page]
  if (opcode === 0x0a && p[1] === 0xff) return p[2] ?? 0;     // keymap bulk
  if (opcode === 0x10 && p[2] === 0xff) return p[3] ?? 0;     // Fn bulk
  if (opcode === 0x65 && p[1] === 1) return p[2] ?? 0;        // hall bulk
  return -1;
}

function checkSlot(slot) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOTS) throw new Error(`slot out of range: ${slot}`);
}

// Per-key software control (open firmware, host_api.h). Built without packet()'s
// opcode checks because these opcodes only exist on the open firmware.
const HOST = { CAPS: 0xf8, CLAIM: 0xf9, INJECT: 0xfa, OVERLAY: 0xfb, SNAPSHOT: 0xfc, GAMEPAD: 0xfd, EVENT_KEY: 0xa1 };
const HOST_CAPS = ['travelStream', 'liveFrames', 'droplet', 'claim', 'inject', 'overlay', 'snapshot', 'keymapApplied', 'fnApplied',
  'advancedKeys', 'macros', 'nkro', 'continuousRt', 'gamepad', 'optionsLayers', 'fxEffects'];

function hostPacket(op, header = [], data = []) {
  const buf = new Array(REPORT_LEN).fill(0);
  buf[0] = op;
  header.forEach((b, i) => { buf[1 + i] = b & 0xff; });
  buf[7] = checksum(buf, 7);
  data.forEach((b, i) => { buf[8 + i] = b & 0xff; });
  return buf;
}

// second word (CAPS [8..9]): optional parts of the build
const HOST_CAPS2 = ['games', 'dksLevels', 'fnLayers', 'textKeys', 'calibration', 'perfMode', 'sectionTime', 'textTyping',
  'gamepadPlus', 'compatMode', 'releaseDebounce', 'idleDim', 'resetFe', 'sequence', 'sequenceGlide', 'keyActions'];

// third word (CAPS [10..11], firmware feature builder): bit 15 = the word is there (older firmware
// leaves it 0, so nothing in it can be read as "left out")
// bits 2..13 are the switchable firmware features (features.json caps); bit 14 says they follow
// the build (without it, older firmware, they are not reported)
const HOST_CAPS3 = ['pressureFx', 'memReport', 'dks', 'advKeys', 'kaModes', 'mouseKeys', 'mouseKeysPressure',
  'analogMouse', 'holdBar', 'modeFlash', 'kaPool', 'scanTiming', 'pressCounters', 'userLayers', 'buildBits'];
const CAPS3_BUILD = 0x4000;
// bit 9 'modeFlash' (firmware MODEFLASH: options [24..43], key action FLASH output 11) counts with bit 15
// alone: the firmware that has it always reports its build bits
const CAPS3_MODE_FLASH = 9;
// caps 'memReport': CAPS reply [12..35] = six u32 LE, how much of the keyboard the running image
// uses (firmware host_api.h host_mem_t). stackPeak 0 = not measured.
const MEM_FIELDS = ['flashUsed', 'flashSize', 'ramStatic', 'ramReserved', 'ramSize', 'stackPeak'];
function parseMemory(r) {
  const u32 = (o) => ((r[o] ?? 0) | ((r[o + 1] ?? 0) << 8) | ((r[o + 2] ?? 0) << 16) | ((r[o + 3] ?? 0) << 24)) >>> 0;
  return Object.fromEntries(MEM_FIELDS.map((f, i) => [f, u32(12 + i * 4)]));
}
const CAPS3_VALID = 0x8000;
// fourth word (CAPS [36..37], after the memory report): bit 15 = the word is there. 0 script (the script VM),
// 1 selfTest (TEMPORARY test tool, 0xFE 18, firmware SELFTEST=1), 2 indicators (the indicator layer + the
// "onboard" settings block 0xFE 19/20), 3 onboardSettings (the Fn+Enter settings mode), 4 keyTester,
// 5 kaProgram (the key action maps live in the program: no native engine, 0xEE refuses with error 6;
// keyActions / kaModes / mouseKeys / mouseKeysPressure then mean the program's rule walker has them),
// 6 barProgram (the hold bar / mode flash are a program, script VM 5: the driver adds the standard library's
// bar to every program it uploads, src/vm/stdlib), 7 seqProgram (play sequence in the program, script VM 5), 8 textProgram / 9 macroProgram (text keys + typeText /
// macro keys run in the program: the stdlib's text / macro libraries; textKeys / textTyping / macros stay)
const HOST_CAPS4 = ['script', 'selfTest', 'indicators', 'onboardSettings', 'keyTester', 'kaProgram', 'barProgram', 'seqProgram', 'textProgram', 'macroProgram',
  'textStep', 'macroStep', 'barDraw',   // 10..12: builtins 42..44, the libraries' native fixed work (src/vm/natives.js)
  'xinput',   // 13: USB gamepad mode hid / xinput / off (0xFD [22], features/gamepad)
  'switchTypes'];   // 14: switch types per key (0xFE 21/22, features/switch-types); word 4 is full
const CAPS4_VALID = 0x8000;
// fifth word (CAPS [38..39], bit 15 = the word is there; older firmware leaves the request's zeros):
// 0 ledLayers (lighting layers 2..4, 0xFE 23..26, src/features/lighting/layers.js), 1 onboardLearn (learn from
// software, 0xFE 27, src/features/onboard-learn), 2 bounceGuard (the bounce guard block 0xFE 28/29, generated), 3 bounceGuard2 (its group 2, 0xFE 30/31)
const HOST_CAPS5 = ['ledLayers', 'onboardLearn', 'bounceGuard', 'bounceGuard2'];
const CAPS5_VALID = 0x8000;

function parseCaps(r) {
  const bits = r[6] | (r[7] << 8), bits2 = (r[8] ?? 0) | ((r[9] ?? 0) << 8), bits3 = (r[10] ?? 0) | ((r[11] ?? 0) << 8);
  const bits4 = (r[36] ?? 0) | ((r[37] ?? 0) << 8), bits5 = (r[38] ?? 0) | ((r[39] ?? 0) << 8);
  const caps3 = Boolean(bits3 & CAPS3_VALID);
  return { api: r[1], keys: r[2], leds: r[3], cols: r[4], rows: r[5], ...(caps3 ? { caps3 } : {}),
    features: [...HOST_CAPS.filter((_, i) => bits & (1 << i)), ...HOST_CAPS2.filter((_, i) => bits2 & (1 << i)),
      ...(caps3 ? HOST_CAPS3.filter((f, i) => f && bits3 & (1 << i) && (i < 2 || i === CAPS3_MODE_FLASH || bits3 & CAPS3_BUILD)) : []),
      ...(bits4 & CAPS4_VALID ? HOST_CAPS4.filter((f, i) => f && bits4 & (1 << i)) : []),
      ...(bits5 & CAPS5_VALID ? HOST_CAPS5.filter((f, i) => f && bits5 & (1 << i)) : [])],
    ...(caps3 && (bits3 & 2) ? { memory: parseMemory(r) } : {}) };
}

// engine 1 = the first key action engine (INFO [12] 0 / absent): no conditions, modes or mouse keys;
// little-endian u16 / u32 at r[i]
const u16 = (r, i) => r[i] | (r[i + 1] << 8);
const u32 = (r, i) => (r[i] | (r[i + 1] << 8) | (r[i + 2] << 16) | (r[i + 3] << 24)) >>> 0;
// Travel stream input report: [5, 0x1B, lo, hi, slot], report ID optional.
function parseTravel(data) {
  const d = data[0] === 5 ? data.slice(1) : data;
  if (d.length < 4 || d[0] !== OP.TRAVEL_STREAM) return null;
  return { slot: d[3], counts: d[1] | (d[2] << 8) };
}

module.exports = {
  REPORT_LEN, OP, FORBIDDEN, SLOTS, unitMm, checksum, packet, wireToMm, checkProfile, checkLayer, checkSlot, HOST, HOST_CAPS, hostPacket, parseMemory, parseCaps, u16, u32, parseTravel,
};
