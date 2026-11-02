// On-keyboard scripts, part 3: the bytecode format and a reference VM that behaves exactly like
// the firmware's (x68max-firmware common/script.c): the same verifier, opcodes, builtins, events,
// budgets and faults. The compiler (kbscript.js) uses the constants and the verifier; the tests and
// the end-to-end fixture (scripts/script-fixture.js -> the firmware's test_script) run programs
// on it. Pure and environment-neutral. Format and semantics: docs/SCRIPT-VM.md.

const CURVE = require('./vm/curve');
const NATIVE = require('./vm/natives');

const OP = { HALT: 0, PUSH8: 1, PUSH16: 2, PUSH32: 3, LD: 4, ST: 5, LDX: 6, STX: 7, DUP: 8, DROP: 9,
  ADD: 10, SUB: 11, MUL: 12, DIV: 13, MOD: 14, NEG: 15, AND: 16, OR: 17, XOR: 18, SHL: 19, SHR: 20, USHR: 21,
  BNOT: 22, NOT: 23, EQ: 24, NE: 25, LT: 26, LE: 27, GT: 28, GE: 29, JMP: 30, JZ: 31, JNZ: 32, CALL: 33,
  // VM 4, the dense forms (src/vm/squeeze.js picks them): constant k, var += i8, short relative jumps,
  // compare-and-jump (pop y, x; jump unless x op y), and one-byte push / load / store / call
  PUSHK: 34, ADDV: 35, JMPS: 36, JZS: 37, JNZS: 38, JFEQ: 39, JFNE: 40, JFLT: 41, JFLE: 42, JFGT: 43, JFGE: 44, COUNT: 45,
  PUSHS: 0x40, PUSHS_BIAS: 0x50, LDS: 0x80, STS: 0xa0, CALLS: 0xc0 };
// VM 4 data sections: handler entries [EV.DATA, kind, len u16, 0, 0], the bytes after the handler table
const DATA = { RULES: 0, CONSTS: 1, MODES: 2, LAYERS: 3, SEQ: 4, SEQ_ONCE: 5, COUNT: 6 };   // VM 5: SEQ the program's own play sequence
// (kept, playSequence() plays it), SEQ_ONCE a one-off from the host (unsaved); 5 B a step
// builtins in firmware order: [name, arguments]
const FNS = [['depth', 1], ['pressed', 1], ['held', 1], ['now', 0], ['modes', 0], ['random', 1], ['min', 2], ['max', 2],
  ['abs', 1], ['hsv', 3], ['tap', 1], ['press', 1], ['release', 1], ['releaseAll', 0], ['mouseMove', 2],
  ['mouseButton', 2], ['wheel', 1], ['padButton', 2], ['padAxis', 2], ['mode', 2], ['led', 2], ['ledAll', 1],
  ['timer', 2], ['stopTimer', 1], ['mute', 2], ['playSequence', 0], ['evkey', 0],
  // VM 2 (firmware SC_VM_VERSION 2)
  ['typeText', 1], ['media', 1], ['flash', 2], ['setting', 1], ['sys', 1],
  // VM 5: the hold bar and the mode flash as a program (src/vm/stdlib/holdbar.js)
  ['barHold', 0], ['modeChanges', 1], ['modeFlashColor', 2], ['takeFlash', 0], ['ledTop', 3],
  // VM 5: the shared curve (src/vm/curve.js)
  ['curve', 2],
  // VM 5: text keys and macros as programs (src/vm/stdlib/text.js, macros.js)
  ['keyValue', 1], ['textByte', 2], ['macroByte', 2], ['textRequest', 0],
  // VM 5: the libraries' fixed work, native (firmware script_lib.h, twin src/vm/natives.js)
  ['typeStep', 1], ['macroStep', 2], ['barDraw', 3],
  // VM 6: the shared integer maths (firmware curve.h curve_math, twin src/vm/curve.js math())
  ['sin', 1], ['cos', 1], ['pow', 2], ['sqrt', 1], ['exp2', 1], ['log2', 1], ['atan2', 2]];
const VM1_FNS = 27;                       // builtins a VM 1 keyboard has
const VM5_FNS = 32;                       // the first VM 5 builtin
const VM6_FNS = 45;                       // the first VM 6 builtin (sin)
const TEXT_TIMER = 7;                     // VM 5: the text library's timer; a text request wakes it at once
// The built-in ABI (docs/SCRIPT-VM.md "Built-in ABI"): a builtin keeps its number and arguments for
// ever, new ones are appended with the VM version that brings them. tests/script-abi.test.js freezes it.
const VM_VERSION = 6;                     // the newest VM this driver knows (3: program store, ABI byte, BEGIN length;
                                          // 4: data sections, rule tables, mode colours / layers, dense opcodes;
                                          // 5: builtins 32..36, the hold bar / mode flash program; 37 curve(k, x);
                                          //    38..41 keyValue textByte macroByte textRequest; the play sequence sections DATA.SEQ / SEQ_ONCE + 0xED 8;
                                          // 6: builtins 45..51 sin cos pow sqrt exp2 log2 atan2)
const fnSince = (i) => (i < VM1_FNS ? 1 : i < VM5_FNS ? 2 : i < VM6_FNS ? 5 : 6);
// the VM version a program needs: 4 with data sections or a VM 4 opcode, 2 when it calls a VM 2 builtin
// (mode 4..32 is checked by the compiler)
function vmNeeds(code) {
  const c = Array.from(code);
  if (c.length < 4) return 1;
  let need = 1;
  for (let h = 0; h < c[2]; h++) if (c[4 + 6 * h] === EV.DATA) need = Math.max(need, c[5 + 6 * h] >= DATA.SEQ ? 5 : 4);
  for (let i = bodyOf(c); i < c.length; i += opSize(c[i])) {
    if (opSince(c[i]) === 4) need = Math.max(need, 4);
    const fn = c[i] === OP.CALL ? c[i + 1] : c[i] >= OP.CALLS && c[i] < 0xe0 ? c[i] - OP.CALLS : -1;
    if (fn >= VM1_FNS) need = Math.max(need, fnSince(fn));
  }
  return need;
}
// where the code starts: after the handler table and the data sections
function bodyOf(c) { let at = 4 + 6 * c[2]; for (let h = 0; h < c[2]; h++) if (c[4 + 6 * h] === EV.DATA) at += c[6 + 6 * h] | (c[7 + 6 * h] << 8); return at; }
const FN = Object.fromEntries(FNS.map(([n], i) => [n, i]));
const EV = { LOAD: 0, PRESS: 1, RELEASE: 2, DOWN: 3, UP: 4, HOLD: 5, EVERY: 6, TIMER: 7, DATA: 8, COUNT: 9 };
const ST = { EMPTY: 0, LOADING: 1, RUN: 2, FAULT: 3, STOPPED: 4 };
const FAULT = { NONE: 0, VERIFY: 1, OP: 2, STACK: 3, DIV0: 4, INDEX: 5, STEPS: 6, ARG: 7, STORE: 8 };
const VERIFY = { OK: 0, HEADER: 1, HANDLER: 2, OPCODE: 3, OPERAND: 4, JUMP: 5, DEPTH: 6, OVERFLOW: 7, UNDERFLOW: 8, FALLOFF: 9, SIZE: 10,
  ABI: 11, CRC: 12, DATA: 13 };
// CODE_MAX: the program bytes VM 3 verifies (SC_PROG_MAX; a VM 1 / 2 keyboard holds 2032, its STATUS says so)
const LIMITS = { CODE_MAX: 7936, VARS: 128, STACK: 32, HANDLERS: 32, TIMERS: 8, QUEUE: 16, PASS_STEPS: 200,
  RUN_STEPS: 20000, OUT_KEYS: 8, TAP_MS: 15, MEDIA_MS: 30, GAP_CMM: 10, MAX_PERIOD_MS: 60000, MAX_TIMER_MS: 600000, ANY_KEY: 0xff, FORMAT: 1, TOP: 8 };
const FAULT_TEXT = [null, 'refused when loaded', 'bad instruction', 'stack', 'divided by 0', 'array index out of range',
  `a handler ran more than ${LIMITS.RUN_STEPS} steps (an endless loop?)`, 'bad argument to a keyboard function',
  'the keyboard could not store it (flash)'];
const VERIFY_TEXT = [null, 'bad header', 'bad handler entry', 'unknown instruction', 'bad operand', 'bad jump',
  'stack depth differs between paths', 'stack too deep', 'stack underflow', 'code runs off the end', 'too big',
  'needs a newer firmware (VM version)', 'damaged on the way (CRC mismatch)', 'bad data section (rule table, constants, mode colours or layers)'];
// a program for a keyboard with VM `vm`: VM 3 reads byte [3] as the VM version the program needs (it
// refuses a newer one); older VMs want 0 there
function withAbi(code, vm) {
  const c = Array.from(code);
  if (c.length >= 4) c[3] = vm >= 3 ? Math.max(1, vmNeeds(c)) : 0;
  return c;
}
// the 2755 board (MAX68HE): scan site of a stock slot, travel counts <-> centi-mm (board_config.h)
const BOARD = { cols: 15, rows: 8, stockRows: 6, span: 1150, travelCmm: 350, leds: 68 };

const opKnown = (op) => op < OP.COUNT || (op >= OP.PUSHS && op < 0xe0);
// the VM version an opcode came with (0 = unknown): frozen by tests/script-abi.test.js
const opSince = (op) => (!opKnown(op) ? 0 : op < OP.PUSHK ? 1 : 4);
const opSize = (op) => (op >= OP.PUSHS ? 1 : [OP.PUSH8, OP.LD, OP.ST, OP.CALL, OP.PUSHK, OP.JMPS, OP.JZS, OP.JNZS].includes(op) ? 2
  : [OP.PUSH16, OP.LDX, OP.STX, OP.JMP, OP.JZ, OP.JNZ, OP.ADDV, OP.JFEQ, OP.JFNE, OP.JFLT, OP.JFLE, OP.JFGT, OP.JFGE].includes(op) ? 3
    : op === OP.PUSH32 ? 5 : 1);
const isJf = (op) => op >= OP.JFEQ && op <= OP.JFGE;
// a jump's absolute target, or -1
function jumpTo(c, i) {
  const op = c[i];
  if (op === OP.JMP || op === OP.JZ || op === OP.JNZ || isJf(op)) return c[i + 1] | (c[i + 2] << 8);
  if (op >= OP.JMPS && op <= OP.JNZS) return i + 2 + ((c[i + 1] << 24) >> 24);
  return -1;
}
function opEffect(c, i) {
  const op = c[i];
  if (op >= OP.PUSHS) return op < OP.STS ? [0, 1] : op < OP.CALLS ? [1, 0] : [FNS[op - OP.CALLS][1], 1];
  if (op === OP.PUSHK) return [0, 1];
  if (op === OP.ADDV || op === OP.JMPS) return [0, 0];
  if (op === OP.JZS || op === OP.JNZS) return [1, 0];
  if (isJf(op)) return [2, 0];
  if (op === OP.HALT || op === OP.JMP) return [0, 0];
  if ([OP.PUSH8, OP.PUSH16, OP.PUSH32, OP.LD].includes(op)) return [0, 1];
  if ([OP.ST, OP.DROP, OP.JZ, OP.JNZ].includes(op)) return [1, 0];
  if ([OP.LDX, OP.NEG, OP.BNOT, OP.NOT].includes(op)) return [1, 1];
  if (op === OP.STX) return [2, 0];
  if (op === OP.DUP) return [1, 2];
  if (op === OP.CALL) return [FNS[c[i + 1]][1], 1];
  return [2, 1];
}
const u16 = (c, i) => c[i] | (c[i + 1] << 8);

function handlerOk(c, h, body, len, loads, slots) {
  const ev = c[h], key = c[h + 1], p = u16(c, h + 2), entry = u16(c, h + 4);
  if (ev === EV.DATA) return true;
  if (entry < body || entry >= len) return false;
  switch (ev) {
  case EV.LOAD: return !key && !p && !(loads.n++);
  case EV.PRESS: case EV.RELEASE: return (key < slots || key === LIMITS.ANY_KEY) && !p;
  case EV.DOWN: case EV.UP: return key < slots && p >= LIMITS.GAP_CMM && p <= 400;
  case EV.HOLD: return key < slots && p >= 1 && p <= LIMITS.MAX_PERIOD_MS;
  case EV.EVERY: return !key && p >= 1 && p <= LIMITS.MAX_PERIOD_MS;
  case EV.TIMER: return key < LIMITS.TIMERS && !p;
  default: return false;
  }
}

// script.c sc_verify: -> { code: VERIFY.*, off }
function verify(c, board = BOARD) {
  const len = c.length, slots = board.cols * board.stockRows;
  let off = 0;
  const r = (code) => ({ code, off });
  if (!len) return r(VERIFY.OK);
  if (len > LIMITS.CODE_MAX) return r(VERIFY.SIZE);
  if (len < 4 || c[0] !== LIMITS.FORMAT || !c[1] || c[1] > LIMITS.VARS || c[2] > LIMITS.HANDLERS) return r(VERIFY.HEADER);
  if (c[3] > VM_VERSION) { off = 3; return r(VERIFY.ABI); }
  const nvars = c[1], nh = c[2];
  const sec = sections(c, board);
  if (sec.code !== VERIFY.OK) { off = sec.off; return r(sec.code); }
  const body = sec.body, nconst = sec.len[DATA.CONSTS] / 4;
  const UNSEEN = -1, MID = -3, dep = new Array(len).fill(MID);
  for (let i = body; i < len;) {
    const op = c[i];
    off = i;
    if (!opKnown(op)) return r(VERIFY.OPCODE);
    const n = opSize(op);
    if (i + n > len) return r(VERIFY.OPERAND);
    dep[i] = UNSEEN;
    if ((op === OP.LD || op === OP.ST || op === OP.ADDV) && c[i + 1] >= nvars) return r(VERIFY.OPERAND);
    if (op >= OP.LDS && op < OP.CALLS && (op & 31) >= nvars) return r(VERIFY.OPERAND);
    if (op >= OP.CALLS && op - OP.CALLS >= FNS.length) return r(VERIFY.OPERAND);
    if (op === OP.PUSHK && c[i + 1] >= nconst) return r(VERIFY.OPERAND);
    if ((op === OP.LDX || op === OP.STX) && (!c[i + 2] || c[i + 1] + c[i + 2] > nvars)) return r(VERIFY.OPERAND);
    if (op === OP.CALL && c[i + 1] >= FNS.length) return r(VERIFY.OPERAND);
    const jt = jumpTo(c, i);
    if (jt !== -1 && (jt < body || jt >= len)) return r(VERIFY.JUMP);
    i += n;
  }
  const loads = { n: 0 };
  for (let h = 0; h < nh; h++) {
    off = 4 + 6 * h;
    if (!handlerOk(c, off, body, len, loads, slots)) return r(VERIFY.HANDLER);
    if (c[off] === EV.DATA) continue;
    const entry = u16(c, off + 4);
    if (dep[entry] === MID) return r(VERIFY.HANDLER);
    dep[entry] = 0;
  }
  let d = -1;
  for (let i = body; i < len;) {
    const op = c[i];
    off = i;
    if (dep[i] >= 0) { if (d >= 0 && d !== dep[i]) return r(VERIFY.DEPTH); d = dep[i]; } else { if (d < 0) d = 0; dep[i] = d; }
    const [pop, push] = opEffect(c, i);
    if (d < pop) return r(VERIFY.UNDERFLOW);
    d = d - pop + push;
    if (d > LIMITS.STACK) return r(VERIFY.OVERFLOW);
    if (jumpTo(c, i) >= 0) {
      const t = jumpTo(c, i);
      if (dep[t] === MID) return r(VERIFY.JUMP);
      if (t <= i) { if (dep[t] !== d) return r(VERIFY.DEPTH); } else if (dep[t] >= 0) { if (dep[t] !== d) return r(VERIFY.DEPTH); } else dep[t] = d;
    }
    if (op === OP.JMP || op === OP.JMPS || op === OP.HALT) d = -1;
    i += opSize(op);
  }
  off = len;
  return r(d >= 0 ? VERIFY.FALLOFF : VERIFY.OK);
}

// script.c sc_sections: the data sections -> { code, off, body, doff: [], len: [] }
function sections(c, board = BOARD) {
  const nh = c[2], doff = new Array(DATA.COUNT).fill(0), dlen = new Array(DATA.COUNT).fill(0);
  let at = 4 + 6 * nh;
  const bad = (code, off) => ({ code, off, body: at, doff, len: dlen });
  if (at >= c.length) return bad(VERIFY.HEADER, 0);
  for (let h = 0; h < nh; h++) {
    const e = 4 + 6 * h;
    if (c[e] !== EV.DATA) continue;
    const kind = c[e + 1], n = u16(c, e + 2);
    if (kind >= DATA.COUNT || dlen[kind] || !n || c[e + 4] || c[e + 5] || at + n >= c.length) return bad(VERIFY.DATA, e);
    doff[kind] = at; dlen[kind] = n;
    const d = Array.from(c.slice(at, at + n));
    if (kind === DATA.RULES) {
      if (board.rules === false) return bad(VERIFY.DATA, at);
      const chk = require('./vm/rule-table').check(d, board);
      if (!chk.ok) return bad(VERIFY.DATA, at + chk.at);
    } else if (kind === DATA.SEQ || kind === DATA.SEQ_ONCE) {   // VM 5: whole 5-byte steps (the firmware checks each step and the glides)
      if (board.seq === false || n % 5) return bad(VERIFY.DATA, at);
    } else if (kind === DATA.CONSTS) { if (n % 4 || n / 4 > 255) return bad(VERIFY.DATA, at); } else if (kind === DATA.MODES) {
      if (n % 8) return bad(VERIFY.DATA, at);
      for (let i = 0; i < n; i += 8) if (d[i] < 1 || d[i] > 32 || d[i + 1] > 3) return bad(VERIFY.DATA, at);
    } else {
      if (n % 3) return bad(VERIFY.DATA, at);
      for (let i = 0; i < n; i += 3) if (d[i] < 1 || d[i] > 32 || d[i + 1] >= board.cols * board.stockRows) return bad(VERIFY.DATA, at);
    }
    at += n;
  }
  return { code: VERIFY.OK, off: 0, body: at, doff, len: dlen };
}

// CRC-32 (IEEE, as zlib and the firmware's sc_crc32)
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return (c ^ 0xffffffff) >>> 0;
}

// the colour math of the firmware's hsv() (integers)
function hsv(h, s, v) {
  h %= 360; if (h < 0) h += 360;
  s = Math.max(0, Math.min(255, s)); v = Math.max(0, Math.min(255, v));
  if (!s) return (v << 16) | (v << 8) | v;
  const region = Math.trunc(h / 60), f = Math.trunc(((h % 60) * 255) / 60);
  const p = Math.trunc((v * (255 - s)) / 255), q = Math.trunc((v * (255 - Math.trunc((s * f) / 255))) / 255);
  const t = Math.trunc((v * (255 - Math.trunc((s * (255 - f)) / 255))) / 255);
  const [r, g, b] = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][region];
  return (r << 16) | (g << 8) | b;
}

const i32 = (x) => x | 0;
const { Walker } = require('./vm/rules-walker');

// A running program, fed like the firmware's main loop: process(inputs, now) once per pass, where
// inputs = { travel: counts per site, down: Set of sites pressed }. Mirrors script_t / script_process.
class Machine {
  constructor(code, { board = BOARD, ledOfSite = (site) => (site < board.leds ? site : -1) } = {}) {
    this.board = board; this.ledOfSite = ledOfSite;
    this.code = Uint8Array.from(code);
    this.var = new Int32Array(LIMITS.VARS);
    this.state = ST.EMPTY; this.fault = 0; this.faultPc = 0; this.faultH = 0;
    this.down = new Set(); this.tDown = new Map(); this.mute = new Set();
    this.ov = new Map();                 // led -> 0xRRGGBB
    this.keys = new Map();               // usage -> until (0 = held)
    this.mdx = 0; this.mdy = 0; this.mwh = 0; this.mbtn = 0;
    this.gp = { buttons: 0, dpad: 0, half: new Array(8).fill(0), trig: [0, 0] }; this.gpAny = 0;
    this.rq = { on: 0, off: 0, tog: 0, seq: 0, text: -1, flash: 0, flashRgb: 0 };
    // VM 5: the hold bar's input (as the firmware's script_bar_feed sets it), the top layer (led -> [rgb, level])
    this.bar = { hold: 0, fired: 0, on: 0, off: 0 };
    this.modeRec = null;   // (n, leave) -> -1 | -2 | rgb: the engine's mode records
    this.top = new Map();
    this.lib = NATIVE.fresh();          // builtins 42..44's state (src/vm/natives.js)
    this.media = 0; this.mediaUntil = 0;
    this.ctx = { opts: [], profile: 0, hostLeds: 0, typing: 0 };   // script_ctx
    // script_data (VM 5): texts [n] = byte array (UTF-8), macros [n] = 256 bytes, keyValue(slot) -> packed stock value
    this.data = { texts: [], macros: [], keyValue: () => 0 };
    this.runs = 0; this.dropped = 0;
  }
  siteOf(slot) {
    const b = this.board;
    if (slot < 0 || slot >= b.cols * b.stockRows) return -1;
    return Math.floor(slot / b.stockRows) * b.rows + (slot % b.stockRows);
  }
  cmmToCounts(cmm) { return Math.floor((cmm * this.board.span) / this.board.travelCmm); }
  countsToCmm(c) { return c > 0 ? Math.floor((c * this.board.travelCmm) / this.board.span) : 0; }
  hnd(i) { const o = 4 + 6 * i, c = this.code; return { ev: c[o], key: c[o + 1], p: u16(c, o + 2), entry: u16(c, o + 4) }; }

  // script_poll's COMMIT path: verify, then start (or refuse)
  start(now) {
    const v = verify(this.code, this.board);
    if (v.code !== VERIFY.OK) { this.state = ST.FAULT; this.fault = FAULT.VERIFY; this.faultPc = v.off; this.faultH = v.code; return false; }
    this.releaseOutputs();
    this.var.fill(0);
    this.running = false; this.q = []; this.fault = 0;
    this.rng = 2463534242;
    this.resync = true;
    if (!this.code.length) { this.state = ST.EMPTY; return true; }
    this.nh = this.code[2];
    this.sec = sections(this.code, this.board);
    const ro = this.sec.doff[DATA.RULES], rl = this.sec.len[DATA.RULES];
    this.walker = rl ? new Walker(this, Array.from(this.code.slice(ro, ro + rl))) : null;
    this.hst = new Array(this.nh).fill(0); this.hthr = []; this.hdue = [];
    this.timers = new Array(LIMITS.TIMERS).fill(null);
    for (let i = 0; i < this.nh; i++) {
      const h = this.hnd(i);
      if (h.ev === EV.DOWN || h.ev === EV.UP) this.hthr[i] = this.cmmToCounts(h.p);
      if (h.ev === EV.EVERY) this.hdue[i] = now + h.p;
    }
    this.state = ST.RUN;
    for (let i = 0; i < this.nh; i++) if (this.hnd(i).ev === EV.LOAD) this.q = [[i, 0]];
    return true;
  }
  releaseOutputs() {
    this.keys.clear(); this.mdx = this.mdy = this.mwh = 0; this.mbtn = 0;
    this.gp = { buttons: 0, dpad: 0, half: new Array(8).fill(0), trig: [0, 0] }; this.gpAny = 0;
    this.ov.clear(); this.mute.clear(); this.timers = new Array(LIMITS.TIMERS).fill(null); this.rq.seq = 0;
    this.rq.text = -1; this.rq.flash = 0; this.media = 0; this.top.clear(); this.lib = NATIVE.fresh();
    if (this.walker) this.walker.release();
  }
  stop(state) { this.releaseOutputs(); this.running = false; this.q = []; this.state = state; }
  faultWith(code) { this.fault = code; this.faultPc = this.pc; this.faultH = this.curH; this.stop(ST.FAULT); }

  enqueue(h, key) {
    if (this.q.length >= LIMITS.QUEUE) { this.dropped++; return; }
    this.q.push([h, key]);
    if (this.hnd(h).ev === EV.EVERY) this.hst[h] |= 2;
  }
  events(travel, down, now) {
    const was = this.down, gap = this.cmmToCounts(LIMITS.GAP_CMM), slots = this.board.cols * this.board.stockRows;
    for (let h = 0; h < this.nh; h++) {
      const { ev, key, p } = this.hnd(h);
      const site = ev >= EV.PRESS && ev <= EV.HOLD && key !== LIMITS.ANY_KEY ? this.siteOf(key) : -1;
      if (ev === EV.PRESS || ev === EV.RELEASE) {
        const want = ev === EV.PRESS;
        const edge = (si) => si >= 0 && down.has(si) !== was.has(si) && down.has(si) === want;
        if (key !== LIMITS.ANY_KEY) { if (edge(site)) this.enqueue(h, key); } else for (let s = 0; s < slots; s++) if (edge(this.siteOf(s))) this.enqueue(h, s);
      } else if (ev === EV.DOWN || ev === EV.UP) {
        if (site < 0) continue;
        const t = travel[site] ?? 0;
        if (!(this.hst[h] & 1) && t >= this.hthr[h]) { this.hst[h] |= 1; if (ev === EV.DOWN) this.enqueue(h, key); } else if ((this.hst[h] & 1) && t < this.hthr[h] - gap) { this.hst[h] &= ~1; if (ev === EV.UP) this.enqueue(h, key); }
      } else if (ev === EV.HOLD) {
        if (site < 0) continue;
        if (!down.has(site)) this.hst[h] &= ~1;
        else if (!(this.hst[h] & 1) && now - this.tDown.get(site) >= p) { this.hst[h] |= 1; this.enqueue(h, key); }
      } else if (ev === EV.EVERY) {
        if (now - this.hdue[h] < 0) continue;
        this.hdue[h] += p;
        if (now - this.hdue[h] >= 0) this.hdue[h] = now + p;
        if (!(this.hst[h] & 2)) this.enqueue(h, 0);
      } else if (ev === EV.TIMER) {
        if (this.timers[key] !== null && now - this.timers[key] >= 0) { this.timers[key] = null; this.enqueue(h, key); }
      }
    }
  }
  // one main-loop pass: travel = counts per site (array), down = Set of pressed sites
  process({ travel, down }, now, { blocked = false, modes = 0, ctx = null } = {}) {
    if (this.state !== ST.RUN) return;
    this.travel = travel; this.now = now; this.modes = modes | 0;
    if (ctx) this.ctx = { ...this.ctx, ...ctx };
    for (const s of down) if (this.resync || !this.down.has(s)) this.tDown.set(s, now);
    if (this.resync) { this.down = new Set(down); this.resync = false; }
    if (this.walker) this.walker.pass(travel, down, now, blocked);
    if (blocked) { this.keys.clear(); this.mbtn = 0; this.media = 0; this.mdx = this.mdy = this.mwh = 0; this.gp = { buttons: 0, dpad: 0, half: new Array(8).fill(0), trig: [0, 0] }; this.down = new Set(down); return; }
    this.events(travel, down, now);
    this.down = new Set(down);
    const budget = { n: LIMITS.PASS_STEPS };
    while (budget.n && this.state === ST.RUN) {
      if (!this.running) {
        this.textWake();
        if (!this.q.length) break;
        const [h, key] = this.q.shift();
        this.curH = h; this.curKey = key; this.hst[h] &= ~2;
        this.pc = this.hnd(h).entry; this.stk = []; this.steps = 0; this.running = true; this.runs++;
      }
      const f = this.run(budget);
      if (f) { this.faultWith(f); break; }
    }
  }
  // VM 5 (script.c text_wake): a pending text request runs the TIMER 7 handler now, unless it is queued
  textWake() {
    if (this.rq.text < 0) return;
    for (let h = 0; h < this.nh; h++) {
      const { ev, key } = this.hnd(h);
      if (ev !== EV.TIMER || key !== TEXT_TIMER) continue;
      if (this.q.some(([qh]) => qh === h)) return;
      this.timers[TEXT_TIMER] = null;
      this.enqueue(h, TEXT_TIMER);
      return;
    }
  }
  keyOut(u, until) {
    if (u < 0x04 || u > 0xe7) return false;
    if (this.keys.has(u)) { if (!until) this.keys.set(u, 0); else if (this.keys.get(u)) this.keys.set(u, until); return true; }
    if (this.keys.size < LIMITS.OUT_KEYS) this.keys.set(u, until);
    return true;
  }
  call(fn, a) {
    const slotSite = (slot) => (slot < 0 || slot >= this.board.cols * this.board.stockRows ? null : this.siteOf(slot));
    let site;
    switch (FNS[fn][0]) {
    case 'depth': case 'pressed': case 'held': {
      site = slotSite(a[0]);
      if (site === null) return [FAULT.ARG];
      const name = FNS[fn][0];
      if (name === 'depth') return [0, this.countsToCmm(this.travel[site] ?? 0)];
      if (!this.down.has(site)) return [0, 0];
      return [0, name === 'pressed' ? 1 : i32(this.now - this.tDown.get(site))];
    }
    case 'now': return [0, i32(this.now)];
    case 'modes': return [0, this.modes];
    case 'random': {
      let x = this.rng;
      x = (x ^ (x << 13)) >>> 0; x = (x ^ (x >>> 17)) >>> 0; x = (x ^ (x << 5)) >>> 0;
      this.rng = x;
      return [0, a[0] > 0 ? x % a[0] : 0];
    }
    case 'min': return [0, Math.min(a[0], a[1])];
    case 'max': return [0, Math.max(a[0], a[1])];
    case 'abs': return [0, i32(a[0] < 0 ? -a[0] : a[0])];
    case 'hsv': return [0, hsv(a[0], a[1], a[2])];
    case 'tap': case 'press':
      return this.keyOut(a[0], FNS[fn][0] === 'tap' ? ((this.now + LIMITS.TAP_MS) | 1) >>> 0 : 0) ? [0, 0] : [FAULT.ARG];
    case 'release':
      if (a[0] < 0x04 || a[0] > 0xe7) return [FAULT.ARG];
      this.keys.delete(a[0]);
      return [0, 0];
    case 'releaseAll': this.keys.clear(); this.mbtn = 0; return [0, 0];
    case 'mouseMove': { const sat = (x) => Math.max(-1000000, Math.min(1000000, x)); this.mdx = sat(this.mdx + a[0]); this.mdy = sat(this.mdy + a[1]); return [0, 0]; }
    case 'mouseButton':
      if (a[0] < 1 || a[0] > 7) return [FAULT.ARG];
      this.mbtn = a[1] ? this.mbtn | a[0] : this.mbtn & ~a[0];
      return [0, 0];
    case 'wheel': this.mwh = Math.max(-1000000, Math.min(1000000, this.mwh + a[0])); return [0, 0];
    case 'padButton':
      if (a[0] < 11 || a[0] > 24) return [FAULT.ARG];
      if (a[0] <= 20) this.gp.buttons = a[1] ? this.gp.buttons | (1 << (a[0] - 11)) : this.gp.buttons & ~(1 << (a[0] - 11));
      else this.gp.dpad = a[1] ? this.gp.dpad | (1 << (a[0] - 21)) : this.gp.dpad & ~(1 << (a[0] - 21));
      this.gpAny = 1;
      return [0, 0];
    case 'padAxis': {
      if (a[0] < 1 || a[0] > 10 || a[1] < 0 || a[1] > 100) return [FAULT.ARG];
      const lv = Math.trunc((a[1] * 32767) / 100);
      if (a[0] <= 8) this.gp.half[a[0] - 1] = lv; else this.gp.trig[a[0] - 9] = lv;
      this.gpAny = 1;
      return [0, 0];
    }
    case 'mode': {
      if (a[0] < 1 || a[0] > 32 || a[1] < 0 || a[1] > 2) return [FAULT.ARG];
      const m = (1 << (a[0] - 1)) >>> 0;
      if (a[1] === 0) { this.rq.off |= m; this.rq.on &= ~m; } else if (a[1] === 1) { this.rq.on |= m; this.rq.off &= ~m; } else this.rq.tog ^= m;
      return [0, 0];
    }
    case 'led': {
      site = slotSite(a[0]);
      if (site === null) return [FAULT.ARG];
      const led = site >= 0 ? this.ledOfSite(site) : -1;
      if (led >= 0 && led < this.board.leds) { if (a[1] >= 0) this.ov.set(led, a[1] & 0xffffff); else this.ov.delete(led); }
      return [0, 0];
    }
    case 'ledAll':
      if (a[0] < 0) this.ov.clear(); else for (let i = 0; i < this.board.leds; i++) this.ov.set(i, a[0] & 0xffffff);
      return [0, 0];
    case 'timer':
      if (a[0] < 0 || a[0] >= LIMITS.TIMERS || a[1] < 1 || a[1] > LIMITS.MAX_TIMER_MS) return [FAULT.ARG];
      this.timers[a[0]] = this.now + a[1];
      return [0, 0];
    case 'stopTimer':
      if (a[0] < 0 || a[0] >= LIMITS.TIMERS) return [FAULT.ARG];
      this.timers[a[0]] = null;
      return [0, 0];
    case 'mute':
      site = slotSite(a[0]);
      if (site === null) return [FAULT.ARG];
      if (a[1]) this.mute.add(site); else this.mute.delete(site);
      return [0, 0];
    case 'playSequence': this.rq.seq = 1; return [0, 0];
    case 'evkey': return [0, this.curKey];
    case 'typeText': if (a[0] < 0 || a[0] > 63) return [FAULT.ARG]; this.rq.text = a[0]; return [0, 0];
    case 'media': if (a[0] < 0 || a[0] > 0x3ff) return [FAULT.ARG]; this.media = a[0]; this.mediaUntil = this.now + LIMITS.MEDIA_MS; return [0, 0];
    case 'flash':
      if (a[0] < 1 || a[0] > 15) return [FAULT.ARG];
      this.rq.flash = a[0]; this.rq.flashRgb = (a[1] & 0xffffff) || 0x00ff00;
      return [0, 0];
    case 'setting': { const o = this.ctx.opts ?? []; return [0, a[0] >= 0 && a[0] < Math.min(o.length, 255) ? o[a[0]] & 0xff : -1]; }
    case 'sys': return [0, a[0] === 0 ? this.ctx.profile : a[0] === 1 ? this.ctx.hostLeds : a[0] === 2 ? +(Boolean(this.ctx.typing) || this.timers[TEXT_TIMER] !== null) : -1];
    case 'barHold': { const r = this.bar.hold | ((this.bar.fired & 3) << 12); this.bar.fired = 0; return [0, r]; }
    case 'modeChanges': { const k = a[0] ? 'off' : 'on'; const r = this.bar[k] | 0; this.bar[k] = 0; return [0, r]; }
    case 'modeFlashColor': {
      if (a[0] < 1 || a[0] > 32) return [FAULT.ARG];
      let r = this.modeRec ? this.modeRec(a[0], a[1] ? 1 : 0) : -1;
      const o = this.sec ? this.sec.doff[DATA.MODES] : 0, n = this.sec ? this.sec.len[DATA.MODES] : 0, c = this.code;
      for (let i = o; i + 8 <= o + n; i += 8) {
        if (c[i] !== a[0]) continue;
        const k = i + (a[1] ? 5 : 2);
        r = c[i + 1] & (a[1] ? 2 : 1) ? -2 : (c[k] << 16) | (c[k + 1] << 8) | c[k + 2];
        break;
      }
      return [0, r];
    }
    case 'takeFlash': { const r = this.rq.flash ? i32((this.rq.flash << 24) | this.rq.flashRgb) : 0; this.rq.flash = 0; return [0, r]; }
    case 'ledTop': {
      if (a[2] < 0 || a[2] > 511) return [FAULT.ARG];
      site = slotSite(a[0]);
      if (site === null) return [FAULT.ARG];
      const led = site >= 0 ? this.ledOfSite(site) : -1;
      if (led < 0 || led >= this.board.leds) return [0, 0];
      if (!a[2]) { this.top.delete(led); return [0, 1]; }
      if (!this.top.has(led) && this.top.size >= LIMITS.TOP) return [0, 0];
      this.top.set(led, [a[1] & 0xffffff, a[2]]);
      return [0, 1];
    }
    case 'curve': {   // the curve's bytes from pool word k to the pool's end (curve.c via src/vm/curve.js)
      const n = this.sec?.len[DATA.CONSTS] ?? 0, k = a[0];
      if (k < 0 || k >= Math.floor(n / 4)) return [FAULT.ARG];
      const d = CURVE.decode(this.code, this.sec.doff[DATA.CONSTS] + 4 * k, n - 4 * k);
      return d ? [0, CURVE.evalDecoded(d.curve, a[1])] : [FAULT.ARG];
    }
    case 'keyValue':
      if (slotSite(a[0]) === null) return [FAULT.ARG];
      return [0, i32(this.data.keyValue(a[0]) ?? 0)];
    case 'textByte': {
      const t = a[0] >= 0 && a[0] < 64 ? this.data.texts[a[0]] : null;
      const len = t ? Math.min(t.length, 119) : 0;
      return [0, t && a[1] >= 0 && a[1] < len ? t[a[1]] & 0xff : -1];
    }
    case 'macroByte': {
      const m = a[0] >= 0 && a[0] < 16 ? this.data.macros[a[0]] : null;
      return [0, a[1] >= 0 && a[1] < 256 ? (m ? (m[a[1]] ?? 0) & 0xff : 0) : -1];
    }
    case 'textRequest': { const r = this.rq.text + 1; this.rq.text = -1; return [0, r]; }
    case 'typeStep': case 'macroStep': case 'barDraw': return NATIVE.callNative(this, FNS[fn][0], a, { FN, FAULT });
    case 'sin': case 'cos': case 'pow': case 'sqrt': case 'exp2': case 'log2': case 'atan2': return [0, CURVE.math(fn - VM6_FNS, a[0], a[1])];
    default: return [FAULT.OP];
    }
  }
  run(budget) {
    const c = this.code, st = this.stk;
    while (budget.n) {
      if (this.pc >= c.length) return FAULT.OP;
      if (++this.steps > LIMITS.RUN_STEPS) return FAULT.STEPS;
      budget.n--;
      const at = this.pc, op = c[at];
      const [pop, push] = opEffect(c, at);
      if (st.length < pop || st.length - pop + push > LIMITS.STACK) return FAULT.STACK;
      this.pc += opSize(op);
      const x = pop >= 2 ? st[st.length - 2] : st[st.length - 1], y = st[st.length - 1];
      if (op >= OP.PUSHS) {                // the one-byte forms (VM 4)
        if (op < OP.LDS) st.push(op - OP.PUSHS_BIAS);
        else if (op < OP.STS) st.push(this.var[op & 31]);
        else if (op < OP.CALLS) this.var[op & 31] = st.pop();
        else {
          const args = st.slice(st.length - pop);
          this.pc = at;
          const [f, res] = this.call(op - OP.CALLS, args);
          if (f) return f;
          this.pc = at + 1;
          st.length -= pop;
          st.push(i32(res));
        }
        continue;
      }
      switch (op) {
      case OP.PUSHK: { const k = this.sec.doff[DATA.CONSTS] + 4 * c[at + 1]; st.push(i32(u16(c, k) | (u16(c, k + 2) << 16))); break; }
      case OP.ADDV: this.var[c[at + 1]] = i32(this.var[c[at + 1]] + ((c[at + 2] << 24) >> 24)); break;
      case OP.JMPS: this.pc = jumpTo(c, at); break;
      case OP.JZS: st.pop(); if (!y) this.pc = jumpTo(c, at); break;
      case OP.JNZS: st.pop(); if (y) this.pc = jumpTo(c, at); break;
      case OP.JFEQ: case OP.JFNE: case OP.JFLT: case OP.JFLE: case OP.JFGT: case OP.JFGE: {
        const t = [x === y, x !== y, x < y, x <= y, x > y, x >= y][op - OP.JFEQ];
        st.length -= 2;
        if (!t) this.pc = jumpTo(c, at);
        break;
      }
      case OP.HALT: this.running = false; this.pc = at; return 0;
      case OP.PUSH8: st.push((c[at + 1] << 24) >> 24); break;
      case OP.PUSH16: st.push((u16(c, at + 1) << 16) >> 16); break;
      case OP.PUSH32: st.push(i32(u16(c, at + 1) | (u16(c, at + 3) << 16))); break;
      case OP.LD: st.push(this.var[c[at + 1]]); break;
      case OP.ST: this.var[c[at + 1]] = st.pop(); break;
      case OP.LDX: if (y < 0 || y >= c[at + 2]) { this.pc = at; return FAULT.INDEX; } st[st.length - 1] = this.var[c[at + 1] + y]; break;
      case OP.STX: if (x < 0 || x >= c[at + 2]) { this.pc = at; return FAULT.INDEX; } this.var[c[at + 1] + x] = y; st.length -= 2; break;
      case OP.DUP: st.push(y); break;
      case OP.DROP: st.pop(); break;
      case OP.NEG: st[st.length - 1] = i32(-y); break;
      case OP.BNOT: st[st.length - 1] = ~y; break;
      case OP.NOT: st[st.length - 1] = y ? 0 : 1; break;
      case OP.JMP: this.pc = u16(c, at + 1); break;
      case OP.JZ: st.pop(); if (!y) this.pc = u16(c, at + 1); break;
      case OP.JNZ: st.pop(); if (y) this.pc = u16(c, at + 1); break;
      case OP.CALL: {
        const args = st.slice(st.length - pop);
        this.pc = at;
        const [f, res] = this.call(c[at + 1], args);
        if (f) return f;
        this.pc = at + 2;
        st.length -= pop;
        st.push(i32(res));
        break;
      }
      default: {
        let v;
        switch (op) {
        case OP.ADD: v = i32(x + y); break;
        case OP.SUB: v = i32(x - y); break;
        case OP.MUL: v = Math.imul(x, y); break;
        case OP.DIV: case OP.MOD:
          if (!y) { this.pc = at; return FAULT.DIV0; }
          if (y === -1) v = op === OP.DIV ? i32(-x) : 0; else v = op === OP.DIV ? i32(Math.trunc(x / y)) : x % y;
          break;
        case OP.AND: v = x & y; break;
        case OP.OR: v = x | y; break;
        case OP.XOR: v = x ^ y; break;
        case OP.SHL: v = x << (y & 31); break;
        case OP.SHR: v = x >> (y & 31); break;
        case OP.USHR: v = i32(x >>> (y & 31)); break;
        case OP.EQ: v = +(x === y); break;
        case OP.NE: v = +(x !== y); break;
        case OP.LT: v = +(x < y); break;
        case OP.LE: v = +(x <= y); break;
        case OP.GT: v = +(x > y); break;
        case OP.GE: v = +(x >= y); break;
        default: this.pc = at; return FAULT.OP;
        }
        st.length -= 2;
        st.push(v);
      }
      }
    }
    return 0;
  }
  // script_keys: usages held now (taps expire)
  heldKeys(now) {
    for (const [u, until] of this.keys) if (until && now - until >= 0) this.keys.delete(u);
    return [...this.keys.keys()];
  }
  keyActive(u, now) { const until = this.keys.get(u); return until !== undefined && (!until || now - until < 0); }
  // what the rule table drives this pass (VM 4): keys (usages + modifier bits), mouse buttons, muted sites
  ruleKeys() { return this.walker ? { keys: [...this.walker.keys], mods: this.walker.mods } : { keys: [], mods: 0 }; }
  ruleKeyActive(u) { const k = this.ruleKeys(); return u >= 0xe0 && u <= 0xe7 ? ((k.mods >> (u - 0xe0)) & 1) === 1 : k.keys.includes(u); }
  buttons() { return this.mbtn | (this.walker ? this.walker.btn : 0); }
  isMuted(site) { return this.mute.has(site) || Boolean(this.walker?.rmute.has(site)); }
  // script_rules_modes: the main loop applied the mode requests (changed ch); true = the rules asked
  rulesModes(ch, down = this.down) { return this.walker ? this.walker.modes(ch >>> 0, down) : false; }
  // script_layers: the program's mode layers over a map (site -> code)
  layers(modes, map) {
    const n = this.sec?.len[DATA.LAYERS] ?? 0, o = this.sec?.doff[DATA.LAYERS] ?? 0, c = this.code;
    for (let i = 0; i < n; i += 3) if ((modes >>> (c[o + i] - 1)) & 1) { const s = this.siteOf(c[o + i + 1]); if (s >= 0) map[s] = c[o + i + 2]; }
    return map;
  }
}

module.exports = { VM1_FNS, VM5_FNS, VM6_FNS, TEXT_TIMER, VM_VERSION, fnSince, opSince, opKnown, withAbi, vmNeeds, bodyOf, sections, jumpTo, OP, DATA, FNS, FN, EV, ST, FAULT, VERIFY, LIMITS,
  FAULT_TEXT, VERIFY_TEXT, BOARD, opSize, opEffect, verify, crc32, hsv, Machine };
