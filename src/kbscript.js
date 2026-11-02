// On-keyboard scripts, part 2: the compiler. The body of kb.onKeyboard(fn) (parsed by
// kbscript-parse.js) -> the bytecode program the firmware's VM runs (format in kbscript-vm.js and
// docs/SCRIPT-VM.md). Integers only (int32), variables in fixed slots, functions inlined, handlers
// registered with on(...) / every(...) at the top level; everything else at the top level runs once
// when the script starts (the LOAD handler). Errors carry the script's line and column.
// Pure and environment-neutral: what names keys, usages, colours and modes comes in through opts.
const { parseOnKeyboard, ScriptError } = require('./kbscript-parse');
const V = require('./kbscript-vm');
const CURVE = require('./vm/curve');

const { OP, FN, EV, LIMITS } = V;
const i32 = (x) => x | 0;
const BIN = { '+': OP.ADD, '-': OP.SUB, '*': OP.MUL, '/': OP.DIV, '%': OP.MOD, '&': OP.AND, '|': OP.OR, '^': OP.XOR,
  '<<': OP.SHL, '>>': OP.SHR, '>>>': OP.USHR, '==': OP.EQ, '===': OP.EQ, '!=': OP.NE, '!==': OP.NE,
  '<': OP.LT, '<=': OP.LE, '>': OP.GT, '>=': OP.GE };
// int32 arithmetic exactly as the VM does it (constant folding must not differ from run time)
function fold(op, x, y, at) {
  switch (op) {
  case '+': return i32(x + y); case '-': return i32(x - y); case '*': return Math.imul(x, y);
  case '/': case '%':
    if (!y) throw new ScriptError('division by 0', at);
    if (y === -1) return op === '/' ? i32(-x) : 0;
    return op === '/' ? i32(Math.trunc(x / y)) : x % y;
  case '&': return x & y; case '|': return x | y; case '^': return x ^ y;
  case '<<': return x << (y & 31); case '>>': return x >> (y & 31); case '>>>': return i32(x >>> (y & 31));
  case '==': case '===': return +(x === y); case '!=': case '!==': return +(x !== y);
  case '<': return +(x < y); case '<=': return +(x <= y); case '>': return +(x > y); case '>=': return +(x >= y);
  default: throw new ScriptError(`unknown operator ${op}`, at);
  }
}

// the keyboard API names a script can call (also through Math.* for min / max / abs / trunc)
const API = new Set(['on', 'every', 'depth', 'pressed', 'held', 'now', 'modes', 'modeOn', 'random', 'min', 'max', 'abs',
  'hsv', 'rgb', 'key', 'usage', 'tap', 'press', 'release', 'releaseAll', 'mouseMove', 'mouseButton', 'wheel',
  'padButton', 'padAxis', 'setMode', 'led', 'ledOff', 'ledAll', 'ledClear', 'timer', 'stopTimer', 'mute', 'playSequence',
  // VM 2
  'typeText', 'media', 'flash', 'setting', 'profile', 'hostLeds', 'typing',
  // VM 5 (the hold bar / mode flash program, src/vm/stdlib)
  'barHold', 'modeChanges', 'modeFlashColor', 'takeFlash', 'ledTop',
  // VM 5: the shared curve
  'curve',
  // VM 5 (the text / macro libraries, src/vm/stdlib)
  'keyValue', 'textByte', 'macroByte', 'textRequest',
  // VM 5: the libraries' fixed work, native (CAPS textStep / macroStep / barDraw; src/vm/natives.js)
  'typeStep', 'macroStep', 'barDraw',
  // VM 6: the shared integer maths (angles in 65536ths of a turn, Q15 / Q16 fractions; src/vm/curve.js math)
  'sin', 'cos', 'pow', 'sqrt', 'exp2', 'log2', 'atan2']);
// media(name): consumer usages (HID usage page 0x0C)
const MEDIA = { volumeup: 0xe9, volumedown: 0xea, mute: 0xe2, playpause: 0xcd, next: 0xb5, prev: 0xb6, previous: 0xb6,
  stop: 0xb7, brightnessup: 0x6f, brightnessdown: 0x70, calculator: 0x192, mail: 0x18a, browser: 0x196 };
const EVENTS = { press: EV.PRESS, release: EV.RELEASE, down: EV.DOWN, up: EV.UP, hold: EV.HOLD, timer: EV.TIMER };
const MOUSE_BUTTONS = { left: 1, l: 1, right: 2, r: 2, middle: 4, m: 4 };
const PAD = ['lx-', 'lx+', 'ly-', 'ly+', 'rx-', 'rx+', 'ry-', 'ry+', 'lt', 'rt', 'a', 'b', 'x', 'y', 'lb', 'rb', 'back', 'start',
  'ls', 'rs', 'up', 'down', 'left', 'right'];   // wire value = index + 1 (protocol.GAMEPAD_TARGETS)

// one handler's code (or LOAD's): bytes, jumps to relocate, its local variable slots. Code after a
// JMP / HALT that no jump reaches is not emitted (the firmware's verifier would assume depth 0 there).
class Gen {
  constructor(localBase) { this.b = []; this.jumps = []; this.top = localBase; this.max = localBase; this.dead = false; }
  e(...x) {
    if (this.dead) return;
    for (const v of x) this.b.push(v & 0xff);
    if (x[0] === OP.HALT || (x[0] === OP.JMP && x.length === 1)) this.dead = true;
  }
  push(v) {
    v = i32(v);
    if (v >= -128 && v <= 127) this.e(OP.PUSH8, v);
    else if (v >= -32768 && v <= 32767) this.e(OP.PUSH16, v, v >> 8);
    else this.e(OP.PUSH32, v, v >> 8, v >> 16, v >> 24);
  }
  label() { return { at: null, refs: [] }; }
  jump(op, l) {
    if (this.dead) return;
    this.b.push(op, 0, 0);
    const pos = this.b.length - 2;
    this.jumps.push(pos);
    if (l.at !== null) this.patch(pos, l.at); else l.refs.push(pos);
    if (op === OP.JMP) this.dead = true;
  }
  patch(pos, t) { this.b[pos] = t & 0xff; this.b[pos + 1] = (t >> 8) & 0xff; }
  place(l) {
    l.at = this.b.length;
    for (const r of l.refs) this.patch(r, l.at);
    if (l.refs.length) this.dead = false;    // a jump lands here
  }
  alloc(n, at) {
    const s = this.top;
    this.top += n;
    if (this.top > this.max) this.max = this.top;
    if (this.top > LIMITS.VARS) throw new ScriptError(`more than ${LIMITS.VARS} variables (array elements count one each)`, at);
    return s;
  }
}

// opts: { base: { line, col } where src starts in the script, keySlot(name) -> slot | undefined,
// usages(name) -> [usage] | null, color(value) -> 0xRRGGBB | null, modes: [{ id, name }] }
// -> { ok, bytes, errors: [{ line, col, message }], info: { size, vars, handlers, globals } }
function compileScript(src, opts = {}) {
  const errors = [];
  const err = (e) => {
    if (e instanceof ScriptError) errors.push({ line: e.at.line, col: e.at.col, message: e.message });
    else throw e;
  };
  let fn;
  try { fn = parseOnKeyboard(src, opts.base ?? { line: 1, col: 1 }); } catch (e) { err(e); return { ok: false, bytes: null, errors, info: null }; }
  const c = new Compiler(fn, opts, err);
  const out = c.run();
  if (errors.length) return { ok: false, bytes: null, errors, info: null };
  return { ok: true, bytes: out.bytes, errors, info: out.info };
}

class Compiler {
  constructor(fn, opts, err) {
    this.fn = fn; this.opts = opts;
    this.err = (e) => { this.failed = true; err(e); };
    this.globals = new Map();     // name -> sym
    this.handlers = [];           // { ev, key, p, gen, at, desc }
    this.nGlobals = opts.varBase ?? 0;
    this.inlining = [];
    this.apiAlias = new Map();    // local name -> API name (destructured parameter)
    if (fn.pattern) {
      for (const { name, alias, at } of fn.pattern.names) {
        if (!API.has(name)) err(new ScriptError(`"${name}" isn't part of the keyboard API (see kb.d.ts KeyboardApi)`, at));
        this.apiAlias.set(alias, name);
      }
    }
    this.apiObj = fn.param;       // kb.onKeyboard((k) => { k.led(...) })
  }
  fail(msg, at) { throw new ScriptError(msg, at); }

  // ---- symbols ----
  lookup(scope, name) {
    for (let s = scope; s; s = s.parent) if (s.vars.has(name)) return s.vars.get(name);
    if (this.globals.has(name)) return this.globals.get(name);
    return null;
  }
  apiName(node, scope) {           // a callee that names a keyboard function, else null
    if (node.type === 'Ident' && !this.lookup(scope, node.name)) {
      if (this.apiAlias.has(node.name)) return this.apiAlias.get(node.name);
      if (API.has(node.name)) return node.name;      // destructured or not (the parameter is for editors)
    }
    if (node.type === 'Member' && node.obj.type === 'Ident' && !this.lookup(scope, node.obj.name)) {
      if (this.apiObj && node.obj.name === this.apiObj) {
        if (!API.has(node.name)) this.fail(`"${node.name}" isn't part of the keyboard API`, node.at);
        return node.name;
      }
      if (node.obj.name === 'Math') {
        if (['min', 'max', 'abs'].includes(node.name)) return node.name;
        if (node.name === 'trunc') return 'trunc';
        if (['floor', 'round', 'ceil'].includes(node.name)) return 'trunc';
        if (node.name === 'sqrt') return 'sqrt';      // floor(sqrt(x)): the same for the integers the keyboard has
        if (['sin', 'cos', 'pow', 'exp2', 'log2', 'atan2'].includes(node.name)) {
          this.fail(`Math.${node.name} works in floats: on the keyboard use ${node.name}(...) in integers (angles in 65536ths of a turn, results x 32768 / x 65536; see KBCODE.md "Maths")`, node.at);
        }
        this.fail(`Math.${node.name} isn't supported on the keyboard (integers only: Math.min, max, abs, trunc, sqrt; sin cos pow exp2 log2 atan2 as integers)`, node.at);
      }
    }
    return null;
  }

  // a compile-time constant or undefined
  constant(node, scope) {
    switch (node.type) {
    case 'Num': return i32(node.v);
    case 'Ident': { const s = this.lookup(scope, node.name); return s && s.k === 'const' ? s.value : undefined; }
    case 'Unary': {
      const v = this.constant(node.arg, scope);
      if (v === undefined) return undefined;
      return node.op === '-' ? i32(-v) : node.op === '+' ? v : node.op === '!' ? +!v : ~v;
    }
    case 'Bin': {
      const x = this.constant(node.left, scope), y = this.constant(node.right, scope);
      return x === undefined || y === undefined ? undefined : fold(node.op, x, y, node.at);
    }
    case 'Logic': {
      const x = this.constant(node.left, scope);
      if (x === undefined) return undefined;
      if (node.op === '&&' ? !x : x) return x;
      return this.constant(node.right, scope);
    }
    case 'Cond': {
      const t = this.constant(node.test, scope);
      if (t === undefined) return undefined;
      return this.constant(t ? node.cons : node.alt, scope);
    }
    case 'Member': {
      if (node.name === 'length' && node.obj.type === 'Ident') {
        const s = this.lookup(scope, node.obj.name);
        if (s && s.k === 'array') return s.n;
      }
      return undefined;
    }
    case 'Call': {
      const api = this.apiName(node.callee, scope);
      if (api === 'key' || api === 'usage') return this.keyArg(node.args[0], scope, api === 'key' ? 'key' : 'usage1', node.at, true);
      if (api === 'rgb') {
        const v = node.args.map((a) => this.constant(a, scope));
        if (v.length === 3 && v.every((x) => x !== undefined)) return ((v[0] & 255) << 16) | ((v[1] & 255) << 8) | (v[2] & 255);
      }
      if (['min', 'max', 'abs', 'trunc'].includes(api)) {
        const v = node.args.map((a) => this.constant(a, scope));
        if (v.every((x) => x !== undefined)) {
          if (api === 'min' && v.length === 2) return Math.min(v[0], v[1]);
          if (api === 'max' && v.length === 2) return Math.max(v[0], v[1]);
          if (api === 'abs' && v.length === 1) return i32(Math.abs(v[0]));
          if (api === 'trunc' && v.length === 1) return v[0];
        }
      }
      if (CURVE.MATH.includes(api)) {      // the maths fold at compile time (bit-exact with the keyboard's)
        const v = node.args.map((a) => this.constant(a, scope));
        if (v.length === V.FNS[V.FN[api]][1] && v.every((x) => x !== undefined)) return CURVE.math(api, v[0], v[1]);
      }
      return undefined;
    }
    default: return undefined;
    }
  }
  needConst(node, scope, what) {
    const v = this.constant(node, scope);
    if (v === undefined) this.fail(`${what} must be a constant number here`, node.at);
    return v;
  }

  // ---- argument kinds (names -> numbers at compile time) ----
  // key: a physical key's slot; usage1: one HID usage; color; button; pad; axis; mode
  keyArg(node, scope, kind, at, constOnly = false) {
    if (!node) this.fail(`missing ${kind === 'key' ? 'a key' : 'an argument'}`, at);
    if (node.type === 'Str') {
      const s = node.v;
      switch (kind) {
      case 'key': {
        const slot = this.opts.keySlot?.(s);
        if (slot === undefined || slot === null) this.fail(`no key named ${JSON.stringify(s)} on this keyboard`, node.at);
        return slot;
      }
      case 'usage1': {
        const u = this.opts.usages?.(s);
        if (!u || u.length !== 1) this.fail(u ? `usage(${JSON.stringify(s)}) is a combination: use tap / press with the name` : `${JSON.stringify(s)} isn't a key name`, node.at);
        return u[0];
      }
      case 'color': {
        const v = this.opts.color?.(s);
        if (v === null || v === undefined) this.fail(`${JSON.stringify(s)} isn't a colour ('#ff4400', 'red', 'rgb(255, 68, 0)')`, node.at);
        return v;
      }
      case 'button': {
        const v = MOUSE_BUTTONS[s.toLowerCase()];
        if (!v) this.fail(`mouse button is 'left', 'right' or 'middle' (or bits 1..7), not ${JSON.stringify(s)}`, node.at);
        return v;
      }
      case 'pad': case 'axis': {
        const i = PAD.indexOf(s.toLowerCase());
        if (kind === 'pad' && (i < 10)) this.fail(`gamepad button is one of ${PAD.slice(10).join(', ')}, not ${JSON.stringify(s)}`, node.at);
        if (kind === 'axis' && (i < 0 || i >= 10)) this.fail(`gamepad axis is one of ${PAD.slice(0, 10).join(', ')}, not ${JSON.stringify(s)}`, node.at);
        return i + 1;
      }
      case 'mode': {
        const m = (this.opts.modes ?? []).find((x) => x.name && x.name.toLowerCase() === s.toLowerCase());
        if (!m) this.fail(`no mode named ${JSON.stringify(s)} (declare it with kb.mode(${JSON.stringify(s)}), or use 1..3)`, node.at);
        return m.id;
      }
      default: break;
      }
    }
    const v = this.constant(node, scope);
    if (constOnly && v === undefined) this.fail(`${kind === 'key' ? 'key' : 'usage'}(...) takes a key name like 'W'`, node.at);
    return v;      // a number, or undefined: computed at run time
  }

  // ---- program ----
  run() {
    const body = this.fn.body;
    // pass 1: top-level declarations (globals, functions) so handlers and LOAD see them all
    const rootScope = { vars: new Map(), parent: null, top: true };
    this.root = rootScope;
    for (const st of body) {
      try {
        if (st.type === 'Function') this.declareFn(st.name, st.params, st.body.body, st.at);
        if (st.type === 'Var') for (const d of st.decls) this.declareGlobal(st.kind, d);
      } catch (e) { this.err(e); }
    }
    // pass 2: LOAD code and handlers
    const load = new Gen(this.nGlobals);
    this.load = load;
    for (const st of body) {
      try { this.stmt(st, load, rootScope, { top: true }); } catch (e) { this.err(e); }
    }
    load.e(OP.HALT);
    const hasLoad = load.b.length > 1;
    // layout: header, handler table, LOAD, handlers
    const entries = [];
    if (hasLoad) entries.push({ ev: EV.LOAD, key: 0, p: 0, gen: load });
    for (const h of this.handlers) for (const key of h.keys) entries.push({ ev: h.ev, key, p: h.p, gen: h.gen, desc: h.desc });
    if (entries.length > LIMITS.HANDLERS) this.err(new ScriptError(`${entries.length} handlers (one per key named); the keyboard runs at most ${LIMITS.HANDLERS}`, this.fn.at));
    const gens = [...(hasLoad ? [load] : []), ...this.handlers.map((h) => h.gen)];
    // curves used (curve(...)) go first in a constant pool section (VM 5): each starts on a word
    const pool = this.curvePool ?? [], nData = pool.length ? 1 : 0;
    if (entries.length + nData > LIMITS.HANDLERS && entries.length <= LIMITS.HANDLERS) this.err(new ScriptError(`${entries.length} handlers and the curves' section; the keyboard runs at most ${LIMITS.HANDLERS}`, this.fn.at));
    const headLen = 4 + 6 * (entries.length + nData) + pool.length;
    let off = headLen;
    for (const g of gens) { g.base = off; off += g.b.length; }
    const size = off;
    const vars = Math.max(1, ...gens.map((g) => g.max), this.nGlobals);
    if (vars > LIMITS.VARS && !this.failed) this.err(new ScriptError(`${vars} variables; the keyboard has ${LIMITS.VARS}`, this.fn.at));
    if (size > LIMITS.CODE_MAX) this.err(new ScriptError(`the program is ${size} bytes; the keyboard holds ${LIMITS.CODE_MAX}`, this.fn.at));
    const bytes = [LIMITS.FORMAT, Math.min(vars, 255), (entries.length + nData) & 0xff, 0];
    if (nData) bytes.push(EV.DATA, V.DATA.CONSTS, pool.length & 0xff, pool.length >> 8, 0, 0);
    for (const e of entries) bytes.push(e.ev, e.key, e.p & 0xff, e.p >> 8, e.gen.base & 0xff, e.gen.base >> 8);
    bytes.push(...pool);
    for (const g of gens) {
      const b = g.b.slice();
      for (const pos of g.jumps) { const t = (b[pos] | (b[pos + 1] << 8)) + g.base; b[pos] = t & 0xff; b[pos + 1] = t >> 8; }
      bytes.push(...b);
    }
    const v = V.verify(bytes);
    if (!this.failed && v.code !== V.VERIFY.OK && size <= LIMITS.CODE_MAX && vars <= LIMITS.VARS && entries.length <= LIMITS.HANDLERS) {
      this.err(new ScriptError(v.code === V.VERIFY.OVERFLOW ? 'an expression is nested too deeply for the keyboard\'s stack (32)'
        : `internal compiler error: the program fails the keyboard's check (${V.VERIFY_TEXT[v.code]} at ${v.off})`, this.fn.at));
    }
    const globals = {};
    for (const [name, s] of this.globals) if (s.k === 'var' || s.k === 'array') globals[name] = s.k === 'array' ? { slot: s.slot, length: s.n } : { slot: s.slot };
    return { bytes, info: { vm: Math.max(this.needsVm2 ? 2 : 1, V.vmNeeds(bytes)), size, curves: this.curveList ?? [], vars, handlers: entries.map(({ ev, key, p, desc }) => ({ ev, key, p, desc: desc ?? 'on load' })), globals } };
  }

  declareFn(name, params, body, at) {
    if (this.globals.has(name)) this.fail(`"${name}" is declared twice`, at);
    if (API.has(name)) this.fail(`"${name}" is a keyboard function; pick another name`, at);
    this.globals.set(name, { k: 'fn', name, params, body, at });
  }
  arrayLen(init, scope) {
    if (init?.type === 'ArrayLit') return init.items.length;
    if (init?.type === 'NewArray' || (init?.type === 'Call' && init.callee.type === 'Ident' && init.callee.name === 'Array' && !this.lookup(scope, 'Array'))) {
      if (init.args.length !== 1) this.fail('new Array(n) takes the length', init.at);
      const n = this.needConst(init.args[0], scope, 'the array length');
      return n;
    }
    return undefined;
  }
  declareGlobal(kind, d) {
    if (this.globals.has(d.name)) this.fail(`"${d.name}" is declared twice`, d.at);
    if (API.has(d.name)) this.fail(`"${d.name}" is a keyboard function; pick another name`, d.at);
    if (d.init?.type === 'Arrow' && kind === 'const') {
      const a = d.init;
      if (a.pattern) this.fail('destructured parameters are only for the kb.onKeyboard function', a.at);
      this.declareFn(d.name, a.params, a.body ? a.body.body : [{ type: 'Return', arg: a.expr, at: a.at }], d.at);
      return;
    }
    const n = this.arrayLen(d.init, this.root);
    if (n !== undefined) {
      if (n < 1 || n > 64) this.fail(`an array has 1..64 elements, not ${n}`, d.at);
      this.globals.set(d.name, { k: 'array', slot: this.nGlobals, n, isConst: kind === 'const', at: d.at });
      this.nGlobals += n;
    } else {
      const v = kind === 'const' && d.init ? this.constant(d.init, this.root) : undefined;
      if (v !== undefined) this.globals.set(d.name, { k: 'const', value: v });
      else { this.globals.set(d.name, { k: 'var', slot: this.nGlobals++, isConst: kind === 'const', at: d.at }); }
    }
    if (this.nGlobals > LIMITS.VARS) this.fail(`more than ${LIMITS.VARS} variables`, d.at);
  }

  // ---- statements ----
  // ctx: { top, loop: { brk, cont } | null, ret: { label } | null (inlined function), handler }
  stmt(st, g, scope, ctx) {
    switch (st.type) {
    case 'Empty': return;
    case 'Function':
      if (!ctx.top) this.fail('functions are declared at the top of kb.onKeyboard (closures aren\'t supported on the keyboard)', st.at);
      return;
    case 'Var': return this.varStmt(st, g, scope, ctx);
    case 'Block': {
      const inner = { vars: new Map(), parent: scope };
      const top = g.top;
      for (const s of st.body) this.stmt(s, g, inner, { ...ctx, top: false });
      g.top = top;
      return;
    }
    case 'If': {
      const c = this.constant(st.test, scope);
      if (c !== undefined) { const s = c ? st.cons : st.alt; if (s) this.sub(s, g, scope, ctx); return; }
      const els = g.label(), end = g.label();
      this.ex(st.test, g, scope);
      g.jump(OP.JZ, els);
      this.sub(st.cons, g, scope, ctx);
      if (st.alt) { g.jump(OP.JMP, end); g.place(els); this.sub(st.alt, g, scope, ctx); g.place(end); } else g.place(els);
      return;
    }
    case 'While': {
      const top = g.label(), end = g.label();
      g.place(top);
      this.ex(st.test, g, scope);
      g.jump(OP.JZ, end);
      this.sub(st.body, g, scope, { ...ctx, loop: { brk: end, cont: top } });
      g.jump(OP.JMP, top);
      g.place(end);
      return;
    }
    case 'DoWhile': {
      const top = g.label(), cont = g.label(), end = g.label();
      g.place(top);
      this.sub(st.body, g, scope, { ...ctx, loop: { brk: end, cont } });
      g.place(cont);
      this.ex(st.test, g, scope);
      g.jump(OP.JNZ, top);
      g.place(end);
      return;
    }
    case 'For': {
      const inner = { vars: new Map(), parent: scope };
      const save = g.top;
      if (st.init) this.stmt(st.init, g, inner, { ...ctx, top: false });
      const top = g.label(), cont = g.label(), end = g.label();
      g.place(top);
      if (st.test) { this.ex(st.test, g, inner); g.jump(OP.JZ, end); }
      this.sub(st.body, g, inner, { ...ctx, loop: { brk: end, cont } });
      g.place(cont);
      if (st.update) this.effect(st.update, g, inner);
      g.jump(OP.JMP, top);
      g.place(end);
      g.top = save;
      return;
    }
    case 'ForOf': return this.forOf(st, g, scope, ctx);
    case 'Break': case 'Continue':
      if (!ctx.loop) this.fail(`${st.type.toLowerCase()} outside a loop`, st.at);
      g.jump(OP.JMP, st.type === 'Break' ? ctx.loop.brk : ctx.loop.cont);
      return;
    case 'Return':
      if (ctx.ret) { if (st.arg) this.ex(st.arg, g, scope); else g.push(0); g.jump(OP.JMP, ctx.ret.label); return; }
      if (st.arg) this.fail(ctx.handler ? 'a handler returns nothing (use return;)' : 'the top level returns nothing', st.at);
      g.e(OP.HALT);
      return;
    case 'Expr': return this.exprStmt(st.expr, g, scope, ctx);
    default: this.fail(`${st.type} isn't supported on the keyboard`, st.at);
    }
  }
  sub(st, g, scope, ctx) {     // a body: its own block scope even without braces
    const inner = { vars: new Map(), parent: scope };
    const top = g.top;
    this.stmt(st, g, inner, { ...ctx, top: false });
    g.top = top;
  }
  varStmt(st, g, scope, ctx) {
    for (const d of st.decls) {
      if (ctx.top && scope === this.root) {   // a global (declared in pass 1): only its first value
        const s = this.globals.get(d.name);
        if (!s || s.k === 'fn' || s.k === 'const') continue;
        if (s.k === 'array') { this.arrayInit(s, d.init, g, scope); continue; }
        if (d.init && this.constant(d.init, scope) !== 0) { this.ex(d.init, g, scope); g.e(OP.ST, s.slot); }   // globals start at 0
        continue;
      }
      if (scope.vars.has(d.name)) this.fail(`"${d.name}" is declared twice`, d.at);
      if (API.has(d.name)) this.fail(`"${d.name}" is a keyboard function; pick another name`, d.at);
      if (d.init?.type === 'Arrow') this.fail('closures aren\'t supported on the keyboard: declare functions at the top of kb.onKeyboard', d.init.at);
      if (st.kind === 'const' && !d.init) this.fail(`const ${d.name} needs a value`, d.at);
      const n = this.arrayLen(d.init, scope);
      if (n !== undefined) {
        if (n < 1 || n > 64) this.fail(`an array has 1..64 elements, not ${n}`, d.at);
        const s = { k: 'array', slot: g.alloc(n, d.at), n, isConst: st.kind === 'const' };
        this.arrayInit(s, d.init, g, scope, true);
        scope.vars.set(d.name, s);
        continue;
      }
      const v = st.kind === 'const' ? this.constant(d.init, scope) : undefined;
      if (v !== undefined) { scope.vars.set(d.name, { k: 'const', value: v }); continue; }
      if (d.init) this.ex(d.init, g, scope); else g.push(0);      // locals reuse slots: always set
      const s = { k: 'var', slot: g.alloc(1, d.at), isConst: st.kind === 'const' };
      g.e(OP.ST, s.slot);
      scope.vars.set(d.name, s);
    }
  }
  arrayInit(s, init, g, scope, zero = false) {
    for (let i = 0; i < s.n; i++) {
      const item = init.type === 'ArrayLit' ? init.items[i] : null;
      if (!item && !zero) continue;
      if (item?.type === 'ArrayLit') this.fail('arrays of arrays aren\'t supported on the keyboard', item.at);
      g.push(i);
      if (item) this.ex(item, g, scope); else g.push(0);
      g.e(OP.STX, s.slot, s.n);
    }
  }
  forOf(st, g, scope, ctx) {
    const inner = { vars: new Map(), parent: scope };
    const save = g.top;
    let arr;
    if (st.iter.type === 'Ident') {
      arr = this.lookup(scope, st.iter.name);
      if (!arr || arr.k !== 'array') this.fail(`for-of goes over an array; "${st.iter.name}" isn't one`, st.iter.at);
    } else if (st.iter.type === 'ArrayLit') {
      if (!st.iter.items.length) return;
      arr = { k: 'array', slot: g.alloc(st.iter.items.length, st.at), n: st.iter.items.length };
      this.arrayInit(arr, st.iter, g, scope);
    } else this.fail('for-of goes over an array variable or an [array] literal', st.iter.at);
    const i = g.alloc(1, st.at), x = g.alloc(1, st.at);
    inner.vars.set(st.name, { k: 'var', slot: x, isConst: st.kind === 'const' });
    g.push(0); g.e(OP.ST, i);
    const top = g.label(), cont = g.label(), end = g.label();
    g.place(top);
    g.e(OP.LD, i); g.push(arr.n); g.e(OP.LT);
    g.jump(OP.JZ, end);
    g.e(OP.LD, i, OP.LDX, arr.slot, arr.n, OP.ST, x);
    this.sub(st.body, g, inner, { ...ctx, loop: { brk: end, cont } });
    g.place(cont);
    g.e(OP.LD, i); g.push(1); g.e(OP.ADD, OP.ST, i);
    g.jump(OP.JMP, top);
    g.place(end);
    g.top = save;
  }
  // an expression whose value is not needed
  exprStmt(e, g, scope, ctx) {
    if (e.type === 'Call') {
      const api = this.apiName(e.callee, scope);
      if (api === 'on' || api === 'every') {
        if (!ctx.top) this.fail(`${api}(...) registers a handler: only at the top level of kb.onKeyboard`, e.at);
        return this.register(api, e, scope);
      }
    }
    this.effect(e, g, scope);
  }
  effect(e, g, scope) {
    if (e.type === 'Assign') return this.assign(e, g, scope, false);
    if (e.type === 'Update') return this.update(e, g, scope, false);
    const c = this.constant(e, scope);
    if (c !== undefined) return;
    this.ex(e, g, scope);
    g.e(OP.DROP);
  }

  // ---- handlers ----
  register(api, call, scope) {
    const a = call.args;
    let ev, keys = [0], p = 0, fnNode, desc;
    if (api === 'every') {
      if (a.length !== 2) this.fail('every(ms, () => { ... })', call.at);
      ev = EV.EVERY;
      p = this.needConst(a[0], scope, 'every\'s period (ms)');
      if (p < 1 || p > LIMITS.MAX_PERIOD_MS) this.fail(`every: 1..${LIMITS.MAX_PERIOD_MS} ms, not ${p}`, a[0].at);
      fnNode = a[1];
      desc = `every ${p} ms`;
    } else {
      if (!a.length || a[0].type !== 'Str' || !(a[0].v in EVENTS)) {
        this.fail(`on(event, ...): event is ${Object.keys(EVENTS).map((x) => `'${x}'`).join(', ')} (and every(ms, fn))`, (a[0] ?? call).at);
      }
      const name = a[0].v;
      ev = EVENTS[name];
      if (ev === EV.TIMER) {
        if (a.length !== 3) this.fail('on(\'timer\', id, () => { ... })', call.at);
        const id = this.needConst(a[1], scope, 'the timer id');
        if (id < 0 || id >= LIMITS.TIMERS) this.fail(`timer id is 0..${LIMITS.TIMERS - 1}, not ${id}`, a[1].at);
        keys = [id];
        fnNode = a[2];
        desc = `timer ${id}`;
      } else {
        const withP = ev === EV.DOWN || ev === EV.UP || ev === EV.HOLD;
        if (a.length !== (withP ? 4 : 3)) {
          this.fail(withP ? `on('${name}', key, ${ev === EV.HOLD ? 'ms' : 'depth (mm*100)'}, () => { ... })` : `on('${name}', key, () => { ... })`, call.at);
        }
        keys = this.handlerKeys(a[1], scope, ev === EV.PRESS || ev === EV.RELEASE);
        if (withP) {
          p = this.needConst(a[2], scope, ev === EV.HOLD ? 'the hold time (ms)' : 'the depth (mm*100)');
          if (ev === EV.HOLD && (p < 1 || p > LIMITS.MAX_PERIOD_MS)) this.fail(`hold: 1..${LIMITS.MAX_PERIOD_MS} ms, not ${p}`, a[2].at);
          if (ev !== EV.HOLD && (p < LIMITS.GAP_CMM || p > 400)) {
            this.fail(`depth is mm*100, ${LIMITS.GAP_CMM}..400 (0.1..4 mm), not ${p}${p > 0 && p <= 4 ? ` (did you mean ${p * 100}?)` : ''}`, a[2].at);
          }
        }
        fnNode = a[withP ? 3 : 2];
        desc = `${name}${withP ? ` ${p}` : ''}`;
      }
    }
    let params, body;
    if (fnNode.type === 'Arrow') {
      if (fnNode.pattern) this.fail('destructured parameters are only for the kb.onKeyboard function', fnNode.at);
      params = fnNode.params;
      body = fnNode.body ? fnNode.body.body : [{ type: 'Expr', expr: fnNode.expr, at: fnNode.at }];
    } else if (fnNode.type === 'Ident' && this.lookup(scope, fnNode.name)?.k === 'fn') {
      const f = this.lookup(scope, fnNode.name);
      params = f.params; body = f.body;
    } else this.fail('the handler is a function: () => { ... }', fnNode.at);
    if (params.length > 1) this.fail('a handler takes at most one parameter (the key that fired it)', fnNode.at);
    const g = new Gen(this.nGlobals);
    const hs = { vars: new Map(), parent: this.root };
    if (params[0]) hs.vars.set(params[0], { k: 'evkey' });
    for (const s of body) {
      try { this.stmt(s, g, hs, { top: false, handler: true, loop: null, ret: null }); } catch (e) { this.err(e); }
    }
    g.e(OP.HALT);
    this.handlers.push({ ev, keys, p, gen: g, desc });
  }
  handlerKeys(node, scope, anyOk) {
    if (node.type === 'Str' && (node.v === '*' || node.v.toLowerCase() === 'any')) {
      if (!anyOk) this.fail('only press / release handlers can be for any key', node.at);
      return [LIMITS.ANY_KEY];
    }
    const items = node.type === 'ArrayLit' ? node.items : [node];
    if (!items.length) this.fail('no keys', node.at);
    return items.map((it) => {
      const v = this.keyArg(it, scope, 'key', it.at);
      if (v === undefined) this.fail('the key of a handler is a name like \'Space\' (or a list of names)', it.at);
      return v;
    });
  }

  // ---- expressions (leave one value) ----
  ex(e, g, scope) {
    const c = this.constant(e, scope);
    if (c !== undefined) { g.push(c); return; }
    switch (e.type) {
    case 'Str': this.fail('strings only name keys, colours, events or modes, as an argument of a keyboard function (use key(\'W\') for a key\'s slot)', e.at); break;
    case 'Ident': {
      const s = this.lookup(scope, e.name);
      if (!s) {
        if (this.apiAlias.has(e.name) || API.has(e.name)) this.fail(`${e.name} is a keyboard function: call it, ${e.name}(...)`, e.at);
        if (['NaN', 'Infinity'].includes(e.name)) this.fail(`${e.name} isn't an integer`, e.at);
        this.fail(`"${e.name}" is not defined on the keyboard (code in kb.onKeyboard can't see the script's other variables: declare it inside)`, e.at);
      }
      if (s.k === 'var') { g.e(OP.LD, s.slot); return; }
      if (s.k === 'evkey') { g.e(OP.CALL, FN.evkey); return; }
      if (s.k === 'array') this.fail(`"${e.name}" is an array: use ${e.name}[i]`, e.at);
      if (s.k === 'fn') this.fail(`"${e.name}" is a function: call it (functions aren't values on the keyboard)`, e.at);
      this.fail(`can't use "${e.name}" here`, e.at);
      break;
    }
    case 'Member':
      if (e.name === 'length') this.fail('.length works on array variables', e.at);
      if (e.obj.type === 'Ident' && e.obj.name === 'Math') this.fail(`Math.${e.name} isn't an integer: integers only on the keyboard`, e.at);
      this.fail(`.${e.name}: objects aren't supported on the keyboard`, e.at);
      break;
    case 'Index': {
      const s = e.obj.type === 'Ident' ? this.lookup(scope, e.obj.name) : null;
      if (!s || s.k !== 'array') this.fail('[ ] works on array variables', e.at);
      this.ex(e.index, g, scope);
      g.e(OP.LDX, s.slot, s.n);
      return;
    }
    case 'Unary':
      this.ex(e.arg, g, scope);
      if (e.op === '-') g.e(OP.NEG); else if (e.op === '!') g.e(OP.NOT); else if (e.op === '~') g.e(OP.BNOT);
      return;
    case 'Bin':
      this.ex(e.left, g, scope); this.ex(e.right, g, scope);
      g.e(BIN[e.op]);
      return;
    case 'Logic': {
      const end = g.label();
      this.ex(e.left, g, scope);
      g.e(OP.DUP);
      g.jump(e.op === '&&' ? OP.JZ : OP.JNZ, end);
      g.e(OP.DROP);
      this.ex(e.right, g, scope);
      g.place(end);
      return;
    }
    case 'Cond': {
      const els = g.label(), end = g.label();
      this.ex(e.test, g, scope); g.jump(OP.JZ, els);
      this.ex(e.cons, g, scope); g.jump(OP.JMP, end);
      g.place(els); this.ex(e.alt, g, scope); g.place(end);
      return;
    }
    case 'Assign': return this.assign(e, g, scope, true);
    case 'Update': return this.update(e, g, scope, true);
    case 'Call': return this.call(e, g, scope);
    case 'ArrayLit': case 'NewArray': this.fail('arrays are declared with let / const: let a = [0, 0, 0]', e.at); break;
    case 'Arrow': this.fail('closures aren\'t supported on the keyboard: functions are handlers of on(...) / every(...) or declared at the top', e.at); break;
    default: this.fail(`${e.type} isn't supported on the keyboard`, e.at);
    }
  }
  target(t, scope) {
    if (t.type === 'Ident') {
      const s = this.lookup(scope, t.name);
      if (!s) this.fail(`"${t.name}" is not defined on the keyboard`, t.at);
      if (s.k === 'const' || s.isConst) this.fail(`"${t.name}" is a const`, t.at);
      if (s.k !== 'var') this.fail(`can't assign to "${t.name}"`, t.at);
      return s;
    }
    const s = t.obj.type === 'Ident' ? this.lookup(scope, t.obj.name) : null;
    if (!s || s.k !== 'array') this.fail('[ ] works on array variables', t.at);
    // a const array's elements change like in JS (const only fixes the name)
    return s;
  }
  assign(e, g, scope, keep) {
    const s = this.target(e.target, scope);
    const op = e.op === '=' ? null : e.op.slice(0, -1);
    if (e.target.type === 'Ident') {
      if (op) g.e(OP.LD, s.slot);
      this.ex(e.value, g, scope);
      if (op) g.e(BIN[op]);
      if (keep) g.e(OP.DUP);
      g.e(OP.ST, s.slot);
      return;
    }
    if (keep) this.fail('an array element assignment is a statement on the keyboard, not a value', e.at);
    this.ex(e.target.index, g, scope);
    if (op) { g.e(OP.DUP, OP.LDX, s.slot, s.n); }
    this.ex(e.value, g, scope);
    if (op) g.e(BIN[op]);
    g.e(OP.STX, s.slot, s.n);
  }
  update(e, g, scope, keep) {
    const s = this.target(e.target, scope);
    const d = e.op === '++' ? OP.ADD : OP.SUB;
    if (e.target.type === 'Ident') {
      g.e(OP.LD, s.slot);
      if (keep && !e.prefix) g.e(OP.DUP);
      g.push(1); g.e(d);
      if (keep && e.prefix) g.e(OP.DUP);
      g.e(OP.ST, s.slot);
      return;
    }
    if (keep) this.fail(`${e.op} on an array element is a statement on the keyboard, not a value`, e.at);
    this.ex(e.target.index, g, scope);
    g.e(OP.DUP, OP.LDX, s.slot, s.n);
    g.push(1); g.e(d, OP.STX, s.slot, s.n);
  }

  // ---- calls ----
  call(e, g, scope) {
    const api = this.apiName(e.callee, scope);
    const a = e.args;
    const n = (k, what) => { if (a.length !== k) this.fail(`${api}(${what}) takes ${k} argument${k === 1 ? '' : 's'}`, e.at); };
    const arg = (node, kind) => {    // push one argument: a name resolved now, or an expression
      const v = kind ? this.keyArg(node, scope, kind, e.at) : undefined;
      if (v !== undefined) g.push(v); else this.ex(node, g, scope);
    };
    const fn = (id) => g.e(OP.CALL, id);
    if (!api) {
      if (e.callee.type === 'Ident') {
        const s = this.lookup(scope, e.callee.name);
        if (s?.k === 'fn') return this.inline(s, e, g, scope);
        if (!s) this.fail(`"${e.callee.name}" is not defined on the keyboard (code in kb.onKeyboard can't call the script's other functions or kb: declare it inside)`, e.callee.at);
        this.fail(`"${e.callee.name}" isn't a function`, e.callee.at);
      }
      if (e.callee.type === 'Member' && e.callee.obj.type === 'Ident' && e.callee.obj.name === 'kb') {
        this.fail('kb.* runs on the PC: inside kb.onKeyboard use the keyboard functions (led, tap, depth, ...)', e.callee.at);
      }
      if (e.callee.type === 'Member' && e.callee.obj.type === 'Ident' && e.callee.obj.name === 'console') {
        this.fail('console.log doesn\'t reach the PC from the keyboard: keep values in variables (check shows them)', e.callee.at);
      }
      this.fail('only keyboard functions and functions declared in kb.onKeyboard can be called', e.at);
    }
    switch (api) {
    case 'on': case 'every': this.fail(`${api}(...) registers a handler: only at the top level of kb.onKeyboard`, e.at); break;
    case 'key': case 'usage': case 'rgb': case 'trunc':
      if (api === 'trunc') { n(1, 'x'); this.ex(a[0], g, scope); return; }
      if (api === 'rgb') {
        n(3, 'r, g, b');
        a.forEach((x, i) => { this.ex(x, g, scope); g.push(255); g.e(OP.AND); if (i < 2) { g.push(i ? 8 : 16); g.e(OP.SHL); } });
        g.e(OP.OR, OP.OR);
        return;
      }
      this.fail(`${api}(...) takes a key name like 'W'`, e.at); break;
    case 'depth': case 'pressed': case 'held': n(1, 'key'); arg(a[0], 'key'); fn(FN[api]); return;
    case 'now': case 'modes': n(0, ''); fn(FN[api]); return;
    case 'modeOn': {
      n(1, 'mode');
      const m = this.keyArg(a[0], scope, 'mode', e.at);
      fn(FN.modes);
      if (m !== undefined) { if (m < 1 || m > 32) this.fail(`mode is 1..32, not ${m}`, a[0].at); g.push(m - 1); } else { this.ex(a[0], g, scope); g.push(1); g.e(OP.SUB); }
      g.e(OP.SHR); g.push(1); g.e(OP.AND);
      return;
    }
    case 'random': case 'abs': n(1, 'n'); arg(a[0]); fn(FN[api]); return;
    case 'min': case 'max': n(2, 'a, b'); arg(a[0]); arg(a[1]); fn(FN[api]); return;
    case 'hsv': n(3, 'h, s, v'); a.forEach((x) => arg(x)); fn(FN.hsv); return;
    case 'tap': case 'press': case 'release': {
      n(1, 'key');
      if (a[0].type === 'Str') {
        const us = this.opts.usages?.(a[0].v);
        if (!us || !us.length) this.fail(`${JSON.stringify(a[0].v)} isn't a key name ('A', 'Enter', 'LShift', 'Ctrl+C')`, a[0].at);
        us.forEach((u, i) => { g.push(u); fn(FN[api]); if (i < us.length - 1) g.e(OP.DROP); });
        return;
      }
      arg(a[0]); fn(FN[api]);
      return;
    }
    case 'releaseAll': case 'playSequence': n(0, ''); fn(FN[api]); return;
    case 'mouseMove': n(2, 'dx, dy'); arg(a[0]); arg(a[1]); fn(FN.mouseMove); return;
    case 'mouseButton': n(2, 'button, down'); arg(a[0], 'button'); arg(a[1]); fn(FN.mouseButton); return;
    case 'wheel': n(1, 'notches'); arg(a[0]); fn(FN.wheel); return;
    case 'padButton': n(2, 'button, on'); arg(a[0], 'pad'); arg(a[1]); fn(FN.padButton); return;
    case 'padAxis': n(2, 'axis, percent'); arg(a[0], 'axis'); arg(a[1]); fn(FN.padAxis); return;
    case 'setMode': {
      if (a.length !== 1 && a.length !== 2) this.fail('setMode(mode, on = true | false | \'toggle\')', e.at);
      const m = this.keyArg(a[0], scope, 'mode', e.at);
      if (m !== undefined && (m < 1 || m > 32)) this.fail(`mode is 1..32, not ${m}`, a[0].at);
      if (m === undefined || m > 3) this.needsVm2 = true;     // modes 4..32: VM 2
      arg(a[0], 'mode');
      const how = a[1];
      if (!how) g.push(1);
      else if (how.type === 'Str') {
        const v = { toggle: 2, on: 1, enter: 1, off: 0, leave: 0 }[how.v.toLowerCase()];
        if (v === undefined) this.fail('setMode: true / false / \'toggle\'', how.at);
        g.push(v);
      } else { this.ex(how, g, scope); g.e(OP.NOT, OP.NOT); }
      fn(FN.mode);
      return;
    }
    case 'led': n(2, 'key, colour'); arg(a[0], 'key'); arg(a[1], 'color'); fn(FN.led); return;
    case 'ledOff': n(1, 'key'); arg(a[0], 'key'); g.push(-1); fn(FN.led); return;
    case 'ledAll': n(1, 'colour'); arg(a[0], 'color'); fn(FN.ledAll); return;
    case 'ledClear': n(0, ''); g.push(-1); fn(FN.ledAll); return;
    case 'timer': {
      n(2, 'id, ms');
      const id = this.constant(a[0], scope);
      if (id !== undefined && (id < 0 || id >= LIMITS.TIMERS)) this.fail(`timer id is 0..${LIMITS.TIMERS - 1}, not ${id}`, a[0].at);
      const ms = this.constant(a[1], scope);
      if (ms !== undefined && (ms < 1 || ms > LIMITS.MAX_TIMER_MS)) this.fail(`timer: 1..${LIMITS.MAX_TIMER_MS} ms, not ${ms}`, a[1].at);
      arg(a[0]); arg(a[1]); fn(FN.timer);
      return;
    }
    case 'stopTimer': n(1, 'id'); arg(a[0]); fn(FN.stopTimer); return;
    case 'mute':
      if (a.length !== 1 && a.length !== 2) this.fail('mute(key, on = true)', e.at);
      arg(a[0], 'key');
      if (a[1]) { this.ex(a[1], g, scope); g.e(OP.NOT, OP.NOT); } else g.push(1);
      fn(FN.mute);
      return;
    case 'typeText': {
      n(1, 'text');
      const t = this.constant(a[0], scope);
      if (t !== undefined && (t < 1 || t > 64)) this.fail(`typeText takes the text number 1..64, not ${t}`, a[0].at);
      if (t !== undefined) g.push(t - 1); else { this.ex(a[0], g, scope); g.push(1); g.e(OP.SUB); }
      fn(FN.typeText);
      return;
    }
    case 'media': {
      n(1, 'usage');
      if (a[0].type === 'Str') {
        const u = MEDIA[a[0].v.toLowerCase().replace(/[^a-z]/g, '')];
        if (!u) this.fail(`media key is one of ${Object.keys(MEDIA).join(', ')} (or a consumer usage number), not ${JSON.stringify(a[0].v)}`, a[0].at);
        g.push(u);
      } else arg(a[0]);
      fn(FN.media);
      return;
    }
    case 'flash': {
      if (a.length !== 1 && a.length !== 2) this.fail('flash(times, colour = green)', e.at);
      arg(a[0]); if (a[1]) arg(a[1], 'color'); else g.push(0);
      fn(FN.flash);
      return;
    }
    case 'setting': n(1, 'index'); arg(a[0]); fn(FN.setting); return;
    case 'barHold': case 'takeFlash': n(0, ''); fn(FN[api]); return;
    case 'modeChanges': n(1, 'leave'); arg(a[0]); fn(FN.modeChanges); return;
    case 'modeFlashColor': n(2, 'mode, leave'); arg(a[0]); arg(a[1]); fn(FN.modeFlashColor); return;
    case 'ledTop': n(3, 'key, colour, level'); arg(a[0], 'key'); arg(a[1], 'color'); arg(a[2]); fn(FN.ledTop); return;
    case 'curve': {   // VM 5: curve('name', x) (kb.onKeyboard(fn, { curves })) or curve('shape', x, from, to[, outFrom, outTo])
      const use = "curve('name', x) with kb.onKeyboard(fn, { curves: { name: kb.curve(...) } }), or curve('easeIn', x, from, to, outFrom, outTo)";
      if (a.length < 2 || a.length > 6 || a.length === 3 || a.length === 5 || a[0].type !== 'Str') this.fail(use, e.at);
      const named = this.opts.curves?.[a[0].v];
      let spec;
      if (named) {
        if (a.length > 2) this.fail(`curve '${a[0].v}' has its ranges already (kb.curve(...).from(..).range(..))`, a[2].at);
        spec = named;
      } else {
        if (!['linear', 'easeIn', 'easeOut', 'easeInOut', 'smooth', 'sqrt'].includes(a[0].v)) {
          this.fail(`no curve named '${a[0].v}': pass it as kb.onKeyboard(fn, { curves: { ${JSON.stringify(a[0].v).slice(1, -1)}: kb.curve(...) } }), or use a shape (linear, easeIn, easeOut, easeInOut, smooth, sqrt)`, a[0].at);
        }
        const k = a.slice(2).map((x, i) => this.needConst(x, scope, ['from', 'to', 'outFrom', 'outTo'][i]));
        spec = { shape: a[0].v, ...(k.length ? { in: [k[0], k[1]] } : {}), ...(k.length > 2 ? { out: [k[2], k[3]] } : {}) };
      }
      let bytesC;
      try { bytesC = Array.from(CURVE.encode(spec)); } catch (x) { this.fail(x.message, a[0].at); }
      this.curvePool ??= []; this.curveList ??= [];
      const key = bytesC.join(',');
      let found = this.curveList.find((c) => c.key === key);
      if (!found) {
        found = { key, name: a[0].v, k: this.curvePool.length / 4, bytes: bytesC.length };
        if (found.k > 255) this.fail('too many curves for the constant pool (255 words)', a[0].at);
        this.curvePool.push(...bytesC);
        while (this.curvePool.length % 4) this.curvePool.push(0);
        this.curveList.push(found);
      }
      g.push(found.k); arg(a[1]); fn(FN.curve);
      return;
    }
    case 'keyValue': n(1, 'key'); arg(a[0], 'key'); fn(FN.keyValue); return;
    case 'textByte': case 'macroByte': n(2, 'n, i'); arg(a[0]); arg(a[1]); fn(FN[api]); return;
    case 'textRequest': n(0, ''); fn(FN.textRequest); return;
    case 'typeStep': n(1, 'op'); arg(a[0]); fn(FN.typeStep); return;
    case 'macroStep': n(2, 'n, p'); arg(a[0]); arg(a[1]); fn(FN.macroStep); return;
    case 'barDraw': n(3, 'keys, look, colour'); arg(a[0]); arg(a[1]); arg(a[2]); fn(FN.barDraw); return;
    case 'sin': case 'cos': case 'sqrt': case 'exp2': case 'log2': case 'pow': case 'atan2': {   // VM 6
      const two = api === 'pow' || api === 'atan2';
      n(two ? 2 : 1, { sin: 'angle', cos: 'angle', sqrt: 'v', exp2: 'x', log2: 'v', pow: 't, p', atan2: 'y, x' }[api]);
      const k = this.constant(e, scope);
      if (k !== undefined) { g.push(k); return; }
      arg(a[0]); if (two) arg(a[1]); fn(FN[api]);
      return;
    }
    case 'profile': case 'hostLeds': case 'typing':
      n(0, ''); g.push({ profile: 0, hostLeds: 1, typing: 2 }[api]); fn(FN.sys);
      return;
    default: this.fail(`${api} isn't callable here`, e.at);
    }
  }
  inline(f, e, g, scope) {
    if (this.inlining.includes(f.name)) this.fail(`recursion isn't supported on the keyboard (${[...this.inlining, f.name].join(' -> ')})`, e.callee.at);
    if (this.inlining.length >= 16) this.fail('functions nested more than 16 deep', e.at);
    if (e.args.length > f.params.length) this.fail(`${f.name} takes ${f.params.length} argument${f.params.length === 1 ? '' : 's'}`, e.at);
    const save = g.top;
    for (const x of e.args) this.ex(x, g, scope);      // arguments first, then into the parameters
    const fs = { vars: new Map(), parent: null };      // functions see globals and their own names only
    const slots = f.params.map((p) => { const s = g.alloc(1, e.at); fs.vars.set(p, { k: 'var', slot: s }); return s; });
    for (let i = f.params.length - 1; i >= 0; i--) { if (i < e.args.length) g.e(OP.ST, slots[i]); else { g.push(0); g.e(OP.ST, slots[i]); } }
    const ret = { label: g.label() };
    this.inlining.push(f.name);
    try {
      for (const s of f.body) this.stmt(s, g, fs, { top: false, handler: false, loop: null, ret });
    } finally { this.inlining.pop(); }
    g.push(0);
    g.place(ret.label);
    g.top = save;
  }
}

module.exports = { compileScript, API: [...API].sort(), EVENTS: Object.keys(EVENTS) };
