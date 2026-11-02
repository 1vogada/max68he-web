// Bytecode squeezing (script VM 4): a compiled program (any VM) -> the same behaviour in the dense
// encoding. The compiler (kbscript.js) stays simple; this pass picks the densest forms:
// - one-byte operands: PUSHS (-16..47), LDS / STS (variables 0..31), CALLS (builtins 0..31)
// - superinstructions for the common pairs: var += k (LD v; PUSH k; ADD|SUB; ST v -> ADDV v, k),
//   compare-and-branch (EQ..GE; JZ t -> JFxx t)
// - a constant pool: 32-bit (and frequent 16-bit) literals used more than once -> PUSHK k
// - identical handlers of different keys merged, the key as a parameter (its own slot -> evkey())
// - a peephole cleanup: unreachable code dropped, jumps threaded through JMPs, short relative jumps
//   where they reach (JMPS / JZS / JNZS), relaxed until stable
// extra: data sections to put in front (rule table, mode colours / layers). Pure.
const V = require('../kbscript-vm');

const { OP, EV, DATA } = V;
const u16 = (c, i) => c[i] | (c[i + 1] << 8);
const CMP = { [OP.EQ]: OP.JFEQ, [OP.NE]: OP.JFNE, [OP.LT]: OP.JFLT, [OP.LE]: OP.JFLE, [OP.GT]: OP.JFGT, [OP.GE]: OP.JFGE };
const KEYED = [EV.PRESS, EV.RELEASE, EV.DOWN, EV.UP, EV.HOLD];

// program -> { nvars, handlers: [{ ev, key, p, entry (instruction index) }], ins: [{ op, a, b, t }] }
function decode(code) {
  const c = Array.from(code), nh = c[2], body = V.bodyOf(c);
  const at = new Map(), ins = [];
  for (let i = body; i < c.length; i += V.opSize(c[i])) {
    at.set(i, ins.length);
    const op = c[i];
    const x = { op };
    if ([OP.PUSH8].includes(op)) x.v = (c[i + 1] << 24) >> 24;
    else if (op === OP.PUSH16) x.v = (u16(c, i + 1) << 16) >> 16;
    else if (op === OP.PUSH32) x.v = (u16(c, i + 1) | (u16(c, i + 3) << 16)) | 0;
    else if ([OP.LD, OP.ST, OP.CALL].includes(op)) x.a = c[i + 1];
    else if (op === OP.LDX || op === OP.STX) { x.a = c[i + 1]; x.b = c[i + 2]; }
    const t = V.jumpTo(c, i);
    if (t >= 0) x.t = t;
    if (op >= 0x22) throw new Error('squeeze: the program is already in the dense form');
    ins.push(x);
  }
  for (const x of ins) if (x.t !== undefined) x.t = at.get(x.t);
  const handlers = [];
  let consts = null;   // a constant pool the compiler wrote (curves, VM 5): kept in front, its indices as they are
  for (let h = 0, dat = 4 + 6 * nh; h < nh; h++) {
    const e = 4 + 6 * h;
    if (c[e] === EV.DATA) {
      const n = u16(c, e + 2);
      if (c[e + 1] !== DATA.CONSTS) throw new Error('squeeze: only a constant pool may come with the program');
      consts = c.slice(dat, dat + n); dat += n;
      continue;
    }
    handlers.push({ ev: c[e], key: c[e + 1], p: u16(c, e + 2), entry: at.get(u16(c, e + 4)) });
  }
  return { nvars: c[1], handlers, ins, consts };
}

const ends = (op) => op === OP.HALT || op === OP.JMP;

// instructions reachable from the handler entries
function reachable(ins, handlers) {
  const seen = new Set(), todo = handlers.map((h) => h.entry);
  while (todo.length) {
    let i = todo.pop();
    while (i < ins.length && !seen.has(i)) {
      seen.add(i);
      const x = ins[i];
      if (x.t !== undefined) todo.push(x.t);
      if (ends(x.op)) break;
      i++;
    }
  }
  return seen;
}

// rewrite the instruction list (indices change: keep the targets as object references meanwhile)
function peephole(prog) {
  const { ins, handlers } = prog;
  const targets = new Set(ins.filter((x) => x.t !== undefined).map((x) => x.t));
  handlers.forEach((h) => targets.add(h.entry));
  // as objects: jumps point at instruction objects, handlers too
  for (const x of ins) if (x.t !== undefined) x.to = ins[x.t];
  for (const h of handlers) h.at = ins[h.entry];
  const live = reachable(ins, handlers);
  let list = ins.filter((x, i) => live.has(i));
  const isTarget = (x) => list.some((y) => y.to === x) || handlers.some((h) => h.at === x);
  // thread jumps through JMPs
  for (const x of list) { let n = 0; while (x.to && x.to.op === OP.JMP && x.to !== x && n++ < 8) x.to = x.to.to; }
  const retarget = (gone, to) => { for (const q of list) if (gone.includes(q.to)) q.to = to; for (const h of handlers) if (gone.includes(h.at)) h.at = to; };
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const x = list[i], y = list[i + 1], z = list[i + 2], w = list[i + 3];
    const free = (k) => list.slice(i + 1, i + k).every((q) => !isTarget(q));
    // LD v; PUSH k; ADD / SUB; ST v -> ADDV v, k
    if (x.op === OP.LD && y && [OP.PUSH8, OP.PUSH16].includes(y.op) && z && (z.op === OP.ADD || z.op === OP.SUB) && w && w.op === OP.ST && w.a === x.a && free(4)) {
      const k = z.op === OP.ADD ? y.v : -y.v;
      if (k >= -128 && k <= 127) { out.push(Object.assign(x, { op: OP.ADDV, b: k & 0xff })); retarget([y, z, w], x); i += 3; continue; }
    }
    // compare; JZ t -> JFxx t
    if (CMP[x.op] !== undefined && y && y.op === OP.JZ && free(2)) { out.push(Object.assign(x, { op: CMP[x.op], to: y.to })); retarget([y], x); i += 1; continue; }
    // jump to the next instruction: nothing (a JZ / JNZ still pops: DROP)
    if (x.op === OP.JMP && x.to === y) { retarget([x], y); continue; }
    out.push(x);
  }
  list = out;
  return { ...prog, list };
}

// identical keyed handlers with different keys: one body, the key read with evkey()
function mergeHandlers(prog) {
  const { list, handlers } = prog;
  const index = new Map(list.map((x, i) => [x, i]));
  const bodyOf = (h) => {
    const s = index.get(h.at);
    let e = s;
    while (e < list.length && list[e].op !== OP.HALT) {
      const x = list[e];
      if (x.to && (index.get(x.to) < s)) return null;      // a jump out of the straight body: leave it
      e++;
    }
    if (e >= list.length) return null;
    const b = list.slice(s, e + 1);
    if (b.some((x) => x.to && !b.includes(x.to))) return null;
    return b;
  };
  const sig = (b, key) => b.map((x) => `${x.op}:${x.to ? b.indexOf(x.to) : ''}:${x.a ?? ''}:${x.b ?? ''}:${'v' in x ? (x.v === key ? 'K' : x.v) : ''}`).join('|');
  const groups = new Map();
  for (const h of handlers) {
    if (!KEYED.includes(h.ev)) continue;
    const b = bodyOf(h);
    if (!b) continue;
    const s = `${h.ev}/${h.p}/${sig(b, h.key)}`;
    (groups.get(s) ?? groups.set(s, []).get(s)).push({ h, b });
  }
  let merged = 0;
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const keys = new Set(g.map((x) => x.h.key));
    if (keys.size < 2) continue;
    const [first] = g;
    // the key's own slot -> evkey() (CALL 26, one instruction like the push)
    first.b.forEach((x) => { if ('v' in x && x.v === first.h.key) { delete x.v; x.op = OP.CALL; x.a = V.FN.evkey; } });
    for (const x of g.slice(1)) { x.h.at = first.h.at; merged++; }
  }
  // drop the bodies nobody enters any more
  const live = new Set();
  const todo = handlers.map((h) => h.at);
  while (todo.length) {
    let i = index.get(todo.pop());
    while (i < list.length && !live.has(list[i])) { const x = list[i]; live.add(x); if (x.to) todo.push(x.to); if (ends(x.op)) break; i++; }
  }
  return { ...prog, list: list.filter((x) => live.has(x)), merged };
}

// encoded size of an instruction (short = a relative jump that reaches)
function sizeOf(x) {
  if (x.op === OP.PUSH8 || x.op === OP.PUSH16 || x.op === OP.PUSH32) return x.k !== undefined ? 2 : x.v >= -16 && x.v <= 47 ? 1 : x.v >= -128 && x.v <= 127 ? 2 : x.v >= -32768 && x.v <= 32767 ? 3 : 5;
  if (x.op === OP.LD || x.op === OP.ST) return x.a < 32 ? 1 : 2;
  if (x.op === OP.CALL) return x.a < 32 ? 1 : 2;
  if ([OP.JMP, OP.JZ, OP.JNZ].includes(x.op)) return x.short ? 2 : 3;
  return V.opSize(x.op);
}

function emit(x, at, pos) {
  switch (x.op) {
  case OP.PUSH8: case OP.PUSH16: case OP.PUSH32: {
    if (x.k !== undefined) return [OP.PUSHK, x.k];
    const v = x.v;
    if (v >= -16 && v <= 47) return [OP.PUSHS_BIAS + v];
    if (v >= -128 && v <= 127) return [OP.PUSH8, v & 0xff];
    if (v >= -32768 && v <= 32767) return [OP.PUSH16, v & 0xff, (v >> 8) & 0xff];
    return [OP.PUSH32, v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  }
  case OP.LD: return x.a < 32 ? [OP.LDS + x.a] : [OP.LD, x.a];
  case OP.ST: return x.a < 32 ? [OP.STS + x.a] : [OP.ST, x.a];
  case OP.CALL: return x.a < 32 ? [OP.CALLS + x.a] : [OP.CALL, x.a];
  case OP.LDX: case OP.STX: return [x.op, x.a, x.b];
  case OP.ADDV: return [OP.ADDV, x.a, x.b];
  default: {
    if (x.to) {
      const t = pos.get(x.to);
      if (x.short) return [{ [OP.JMP]: OP.JMPS, [OP.JZ]: OP.JZS, [OP.JNZ]: OP.JNZS }[x.op], (t - (at + 2)) & 0xff];
      return [x.op, t & 0xff, t >> 8];
    }
    return [x.op];
  }
  }
}

// program (from compileScript) -> { bytes, merged, consts }; extra = { rules, modes, layers } sections
function squeeze(code, extra = {}) {
  let prog = peephole(decode(code));
  prog = mergeHandlers(prog);
  const { list, handlers } = prog;
  // the constant pool: literals that would take 3 / 5 bytes, used often enough to pay for the pool
  const count = new Map();
  for (const x of list) if ('v' in x && (x.v < -128 || x.v > 127)) count.set(x.v, (count.get(x.v) ?? 0) + 1);
  const pool = [];
  for (const [v, n] of count) { const full = v >= -32768 && v <= 32767 ? 3 : 5; if (n * (full - 2) > 4 && !extra.noPool) pool.push(v); }
  const pre = prog.consts ?? [], k0 = pre.length / 4;
  pool.splice(255 - k0);
  const poolBytes = pool.length ? 4 * pool.length + (pre.length ? 0 : 6) : 0;
  if (pool.length) for (const x of list) if ('v' in x && pool.includes(x.v)) x.k = k0 + pool.indexOf(x.v);
  // sections and the header
  const sections = [[DATA.RULES, extra.rules], [DATA.CONSTS, pre.length || pool.length ? [...pre, ...pool.flatMap((v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff])] : null],
    [DATA.MODES, extra.modes], [DATA.LAYERS, extra.layers]].filter(([, b]) => b && b.length);
  const nh = sections.length + handlers.length;
  const body = 4 + 6 * nh + sections.reduce((n, [, b]) => n + b.length, 0);
  // relax the jumps: start short, widen what doesn't reach, until stable
  for (const x of list) if (x.to && [OP.JMP, OP.JZ, OP.JNZ].includes(x.op)) x.short = true;
  let pos;
  for (let round = 0; round < 20; round++) {
    pos = new Map();
    let at = body;
    for (const x of list) { pos.set(x, at); at += sizeOf(x); }
    let changed = false;
    for (const x of list) {
      if (!x.short) continue;
      const d = pos.get(x.to) - (pos.get(x) + 2);
      if (d < -128 || d > 127) { x.short = false; changed = true; }
    }
    if (!changed) break;
  }
  const out = [1, prog.nvars, nh, 4];
  for (const [kind, b] of sections) out.push(EV.DATA, kind, b.length & 0xff, b.length >> 8, 0, 0);
  for (const h of handlers) { const e = pos.get(h.at); out.push(h.ev, h.key, h.p & 0xff, h.p >> 8, e & 0xff, e >> 8); }
  for (const [, b] of sections) out.push(...b);
  for (const x of list) out.push(...emit(x, pos.get(x), pos));
  return { bytes: out, merged: prog.merged, consts: pool.length, poolBytes };
}

// the bytes a keyboard with VM `vm` gets for a compiled program: squeezed on VM 4 (unless it already is
// dense), byte [3] = the VM it needs (withAbi). The upload and kbcode's "same program?" check both use it.
function forKeyboard(bytes, vm) {
  const c = Array.from(bytes);
  const plain = c.length > 4 && Array.from({ length: c[2] }, (_, h) => 4 + 6 * h).every((e) => c[e] !== EV.DATA || c[e + 1] === DATA.CONSTS) &&
    (() => { for (let i = V.bodyOf(c); i < c.length; i += V.opSize(c[i])) if (V.opSince(c[i]) !== 1) return false; return true; })();
  return V.withAbi(vm >= 4 && plain ? squeeze(c).bytes : c, vm);
}

module.exports = { squeeze, decode, forKeyboard };
