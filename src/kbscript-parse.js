// On-keyboard scripts, part 1: a small hand-written tokenizer and parser for the subset of
// JavaScript that runs on the keyboard (docs/SCRIPT-VM.md): let / const / var, functions (inlined),
// if / else, while, do-while, for, for-of, break / continue / return, integer arithmetic,
// comparisons, logic, ternaries, assignments, ++ / --, array literals and indexing, calls.
// Anything else is an error with its line and column, worded for the keyboard ("floats: use
// mm*100 integers"). Pure and environment-neutral (kbscript.js compiles the tree).

class ScriptError extends Error {
  constructor(message, at) { super(message); this.at = at ?? { line: 0, col: 0 }; }
}

const PUNCT = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=',
  '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
  '<<', '>>', '**', '{', '}', '(', ')', '[', ']', ';', ',', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^', '!', '~',
  '?', ':', '=', '.', '@', '#'];
const KEYWORDS = new Set(['let', 'const', 'var', 'if', 'else', 'while', 'do', 'for', 'of', 'in', 'break', 'continue',
  'return', 'function', 'true', 'false', 'null', 'undefined', 'new', 'switch', 'case', 'default', 'try', 'catch',
  'finally', 'throw', 'class', 'this', 'typeof', 'instanceof', 'delete', 'void', 'yield', 'await', 'async',
  'import', 'export', 'with', 'super', 'debugger']);
// keyword -> why it can't run on the keyboard
const NOT_HERE = {
  switch: 'switch isn\'t supported on the keyboard: use if / else if',
  try: 'try / catch isn\'t supported on the keyboard (a fault stops the script instead)',
  throw: 'throw isn\'t supported on the keyboard',
  class: 'classes aren\'t supported on the keyboard',
  this: '`this` isn\'t supported on the keyboard',
  typeof: 'typeof isn\'t supported on the keyboard: every value is an integer',
  instanceof: 'instanceof isn\'t supported on the keyboard',
  delete: 'delete isn\'t supported on the keyboard',
  void: 'void isn\'t supported on the keyboard',
  yield: 'generators aren\'t supported on the keyboard',
  await: 'await isn\'t supported on the keyboard: use timer(id, ms) and on(\'timer\', id, ...)',
  async: 'async functions aren\'t supported on the keyboard: use timer(id, ms) and on(\'timer\', id, ...)',
  import: 'import isn\'t supported on the keyboard',
  export: 'export isn\'t supported on the keyboard',
  with: 'with isn\'t supported on the keyboard',
  super: 'super isn\'t supported on the keyboard',
  debugger: 'debugger isn\'t supported on the keyboard',
  null: 'null isn\'t a keyboard value: use 0 or -1',
  undefined: 'undefined isn\'t a keyboard value: use 0 or -1',
  in: '`in` isn\'t supported on the keyboard',
};
const FLOAT_MSG = 'floats aren\'t supported on the keyboard: use integers, like mm*100 (2.5 mm = 250)';

// src -> tokens [{ t: 'num' | 'str' | 'id' | 'kw' | 'p' | 'eof', v, at, nl }]; base = where src starts
// in the script ({ line, col } of its first character)
function tokenize(src, base = { line: 1, col: 1 }) {
  const out = [];
  let i = 0, line = base.line, col = base.col, nl = false;
  const at = () => ({ line, col });
  const adv = (n) => { for (let k = 0; k < n; k++) { if (src[i] === '\n') { line++; col = 1; } else col++; i++; } };
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { nl = true; adv(1); continue; }
    if (/\s/.test(c)) { adv(1); continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') adv(1); continue; }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new ScriptError('a /* comment */ is not closed', at());
      if (src.slice(i, end).includes('\n')) nl = true;
      adv(end + 2 - i);
      continue;
    }
    const start = at();
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|[0-9][0-9_]*(\.[0-9_]*)?([eE][+-]?[0-9]+)?|\.[0-9_]+([eE][+-]?[0-9]+)?)n?/.exec(src.slice(i));
      const text = m[0];
      if (/^[0-9.]/.test(text) && !/^0[xXbBoO]/.test(text) && /[.eE]/.test(text)) throw new ScriptError(FLOAT_MSG, start);
      if (text.endsWith('n')) throw new ScriptError('BigInt isn\'t supported on the keyboard', start);
      const v = Number(text.replace(/_/g, ''));
      if (!Number.isFinite(v) || v > 0xffffffff) throw new ScriptError(`${text} doesn't fit in 32 bits`, start);
      out.push({ t: 'num', v, at: start, nl });
      adv(text.length);
      nl = false;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1, s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\n') throw new ScriptError('a string is not closed', start);
        if (src[j] === '\\') { const e = src[j + 1]; s += { n: '\n', t: '\t', 0: '\0' }[e] ?? e; j += 2; } else s += src[j++];
      }
      if (j >= src.length) throw new ScriptError('a string is not closed', start);
      out.push({ t: 'str', v: s, at: start, nl });
      adv(j + 1 - i);
      nl = false;
      continue;
    }
    if (c === '`') throw new ScriptError('template strings aren\'t supported on the keyboard', start);
    if (/[A-Za-z_$]/.test(c)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i));
      out.push({ t: KEYWORDS.has(m[0]) ? 'kw' : 'id', v: m[0], at: start, nl });
      adv(m[0].length);
      nl = false;
      continue;
    }
    const p = PUNCT.find((x) => src.startsWith(x, i));
    if (!p) throw new ScriptError(`unexpected character ${JSON.stringify(c)}`, start);
    out.push({ t: 'p', v: p, at: start, nl });
    adv(p.length);
    nl = false;
  }
  out.push({ t: 'eof', v: '', at: at(), nl });
  return out;
}

const BIN_PREC = { '||': 1, '??': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6, '===': 6, '!==': 6,
  '<': 7, '>': 7, '<=': 7, '>=': 7, '<<': 8, '>>': 8, '>>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10, '**': 11 };
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '>>>=', '**=', '&&=', '||=', '??=']);

function parser(tokens) {
  let p = 0;
  const peek = (k = 0) => tokens[Math.min(p + k, tokens.length - 1)];
  const next = () => tokens[p++];
  const is = (v, t = 'p') => peek().t === t && peek().v === v;
  const isKw = (v) => is(v, 'kw');
  const fail = (msg, tok = peek()) => { throw new ScriptError(msg, tok.at); };
  const desc = (tok) => (tok.t === 'eof' ? 'the end' : tok.t === 'str' ? 'a string' : `"${tok.v}"`);
  const expect = (v, what) => {
    if (!is(v)) fail(`expected ${what ?? `"${v}"`}, found ${desc(peek())}`);
    return next();
  };
  const ident = (what = 'a name') => {
    const tok = peek();
    if (tok.t !== 'id') {
      if (tok.t === 'kw' && NOT_HERE[tok.v]) fail(NOT_HERE[tok.v]);
      fail(`expected ${what}, found ${desc(tok)}`);
    }
    return next();
  };
  const semi = () => {
    if (is(';')) { next(); return; }
    if (is('}') || peek().t === 'eof' || peek().nl) return;   // automatic semicolon
    fail(`expected ";", found ${desc(peek())}`);
  };

  // ---- statements ----
  function block() {
    const at = expect('{').at;
    const body = [];
    while (!is('}')) { if (peek().t === 'eof') fail('a { block } is not closed'); body.push(statement()); }
    next();
    return { type: 'Block', body, at };
  }
  function varDecl(noSemi) {
    const kw = next();
    const decls = [];
    do {
      if (is('{') || is('[')) fail('destructuring isn\'t supported on the keyboard: declare each variable');
      const id = ident('a variable name');
      let init = null;
      if (is('=')) { next(); init = assign(); }
      decls.push({ name: id.v, init, at: id.at });
    } while (is(',') && next());
    if (!noSemi) semi();
    return { type: 'Var', kind: kw.v, decls, at: kw.at };
  }
  function statement() {
    const tok = peek();
    if (tok.t === 'p' && tok.v === '{') return block();
    if (tok.t === 'p' && tok.v === ';') { next(); return { type: 'Empty', at: tok.at }; }
    if (tok.t === 'kw') {
      switch (tok.v) {
      case 'let': case 'const': case 'var': return varDecl(false);
      case 'if': {
        next(); expect('('); const test = expr(); expect(')');
        const cons = statement();
        let alt = null;
        if (isKw('else')) { next(); alt = statement(); }
        return { type: 'If', test, cons, alt, at: tok.at };
      }
      case 'while': { next(); expect('('); const test = expr(); expect(')'); return { type: 'While', test, body: statement(), at: tok.at }; }
      case 'do': {
        next(); const body = statement();
        if (!isKw('while')) fail('expected "while" after a do { } body');
        next(); expect('('); const test = expr(); expect(')'); if (is(';')) next();
        return { type: 'DoWhile', test, body, at: tok.at };
      }
      case 'for': {
        next(); expect('(');
        if ((isKw('let') || isKw('const') || isKw('var')) && peek(1).t === 'id' && peek(2).t === 'kw' && peek(2).v === 'of') {
          const kind = next().v, id = next(); next();
          const iter = assign(); expect(')');
          return { type: 'ForOf', kind, name: id.v, iter, body: statement(), at: tok.at };
        }
        if ((isKw('let') || isKw('const') || isKw('var')) && peek(2).t === 'kw' && peek(2).v === 'in') fail('for-in isn\'t supported on the keyboard: use for (let i = 0; i < n; i++) or for-of over an array');
        let init = null;
        if (!is(';')) init = (isKw('let') || isKw('const') || isKw('var')) ? varDecl(true) : { type: 'Expr', expr: expr(), at: peek().at };
        expect(';');
        const test = is(';') ? null : expr(); expect(';');
        const update = is(')') ? null : expr(); expect(')');
        return { type: 'For', init, test, update, body: statement(), at: tok.at };
      }
      case 'break': case 'continue':
        next();
        if (peek().t === 'id' && !peek().nl) fail('labels aren\'t supported on the keyboard');
        semi();
        return { type: tok.v === 'break' ? 'Break' : 'Continue', at: tok.at };
      case 'return': {
        next();
        const arg = is(';') || is('}') || peek().nl || peek().t === 'eof' ? null : expr();
        semi();
        return { type: 'Return', arg, at: tok.at };
      }
      case 'function': {
        next();
        if (is('*')) fail('generators aren\'t supported on the keyboard');
        const id = ident('a function name');
        return { type: 'Function', name: id.v, ...fnRest(), at: tok.at };
      }
      default:
        if (NOT_HERE[tok.v] && tok.v !== 'null' && tok.v !== 'undefined') fail(NOT_HERE[tok.v]);
      }
    }
    if (tok.t === 'id' && peek(1).t === 'p' && peek(1).v === ':') fail('labels aren\'t supported on the keyboard');
    const e = expr();
    semi();
    return { type: 'Expr', expr: e, at: tok.at };
  }
  // (params) { body } after "function name"
  function fnRest() {
    expect('(');
    const params = [];
    while (!is(')')) {
      if (is('{') || is('[')) fail('destructured parameters are only for the kb.onKeyboard function itself');
      if (is('...')) fail('rest parameters aren\'t supported on the keyboard');
      const id = ident('a parameter name');
      if (is('=')) fail('default parameters aren\'t supported on the keyboard');
      params.push(id.v);
      if (!is(')')) expect(',');
    }
    next();
    if (!is('{')) fail('expected a { body }');
    return { params, body: block() };
  }

  // ---- expressions ----
  function expr() {
    const e = assign();
    if (is(',')) fail('the comma operator isn\'t supported on the keyboard');
    return e;
  }
  function isArrowAhead() {
    // ( a, b ) =>   or   ident =>
    if (peek().t === 'id' && peek(1).t === 'p' && peek(1).v === '=>') return true;
    if (!is('(')) return false;
    let depth = 0, k = 0;
    for (;; k++) {
      const t = peek(k);
      if (t.t === 'eof') return false;
      if (t.t === 'p' && (t.v === '(' || t.v === '[' || t.v === '{')) depth++;
      if (t.t === 'p' && (t.v === ')' || t.v === ']' || t.v === '}')) { depth--; if (!depth) break; }
    }
    return peek(k + 1).t === 'p' && peek(k + 1).v === '=>';
  }
  function arrow() {
    const at = peek().at;
    const params = [];
    let pattern = null;
    if (peek().t === 'id') params.push(next().v);
    else {
      next();
      while (!is(')')) {
        if (is('{')) { pattern = objectPattern(); }
        else if (is('[')) fail('array destructuring isn\'t supported on the keyboard');
        else if (is('...')) fail('rest parameters aren\'t supported on the keyboard');
        else { params.push(ident('a parameter name').v); if (is('=')) fail('default parameters aren\'t supported on the keyboard'); }
        if (!is(')')) expect(',');
      }
      next();
    }
    expect('=>');
    if (is('{')) return { type: 'Arrow', params, pattern, body: block(), at };
    return { type: 'Arrow', params, pattern, body: null, expr: assign(), at };
  }
  // { a, b: c } in the kb.onKeyboard parameter -> [{ name, alias }]
  function objectPattern() {
    const at = expect('{').at;
    const names = [];
    while (!is('}')) {
      const id = peek().t === 'id' || peek().t === 'kw' ? next() : fail('expected a name');
      let alias = id.v;
      if (is(':')) { next(); alias = ident('a name').v; }
      if (is('=')) fail('default values aren\'t supported here');
      names.push({ name: id.v, alias, at: id.at });
      if (!is('}')) expect(',');
    }
    next();
    return { names, at };
  }
  function assign() {
    if (isArrowAhead()) return arrow();
    if (isKw('function')) {
      const tok = next();
      if (peek().t === 'id') next();
      return { type: 'Arrow', ...fnRest(), pattern: null, at: tok.at };
    }
    if (isKw('async')) fail(NOT_HERE.async);
    const left = conditional();
    if (peek().t === 'p' && ASSIGN.has(peek().v)) {
      const op = next();
      if (op.v === '**=') fail('** isn\'t supported on the keyboard: multiply in a loop', op);
      if (op.v === '&&=' || op.v === '||=' || op.v === '??=') fail(`${op.v} isn't supported on the keyboard: use if`, op);
      if (left.type !== 'Ident' && left.type !== 'Index') fail('you can only assign to a variable or an array element', op);
      return { type: 'Assign', op: op.v, target: left, value: assign(), at: op.at };
    }
    return left;
  }
  function conditional() {
    const test = binary(1);
    if (!is('?')) return test;
    const at = next().at;
    const cons = assign(); expect(':');
    return { type: 'Cond', test, cons, alt: assign(), at };
  }
  function binary(min) {
    let left = unary();
    for (;;) {
      const tok = peek();
      const prec = tok.t === 'p' ? BIN_PREC[tok.v] : (tok.t === 'kw' && (tok.v === 'in' || tok.v === 'instanceof') ? 7 : undefined);
      if (prec === undefined || prec < min) return left;
      if (tok.t === 'kw') fail(NOT_HERE[tok.v]);
      if (tok.v === '**') fail('** isn\'t supported on the keyboard: multiply in a loop');
      if (tok.v === '??') fail('?? isn\'t supported on the keyboard: every value is an integer, use || or a ternary');
      next();
      const right = binary(prec + 1);
      left = { type: tok.v === '&&' || tok.v === '||' ? 'Logic' : 'Bin', op: tok.v, left, right, at: tok.at };
    }
  }
  function unary() {
    const tok = peek();
    if (tok.t === 'p' && ['-', '+', '!', '~'].includes(tok.v)) { next(); return { type: 'Unary', op: tok.v, arg: unary(), at: tok.at }; }
    if (tok.t === 'p' && (tok.v === '++' || tok.v === '--')) {
      next();
      const arg = unary();
      if (arg.type !== 'Ident' && arg.type !== 'Index') fail(`${tok.v} needs a variable or an array element`, tok);
      return { type: 'Update', op: tok.v, prefix: true, target: arg, at: tok.at };
    }
    if (tok.t === 'kw' && NOT_HERE[tok.v] && ['typeof', 'delete', 'void', 'await'].includes(tok.v)) fail(NOT_HERE[tok.v]);
    const e = postfix();
    if (is('++') || is('--')) {
      if (peek().nl) return e;
      const op = next();
      if (e.type !== 'Ident' && e.type !== 'Index') fail(`${op.v} needs a variable or an array element`, op);
      return { type: 'Update', op: op.v, prefix: false, target: e, at: op.at };
    }
    return e;
  }
  function postfix() {
    let e = primary();
    for (;;) {
      if (is('(')) {
        const at = e.at;                 // a call is where its callee starts
        next();
        const args = [];
        while (!is(')')) {
          if (is('...')) fail('spread arguments aren\'t supported on the keyboard');
          args.push(assign());
          if (!is(')')) expect(',');
        }
        next();
        e = { type: 'Call', callee: e, args, at };
      } else if (is('[')) {
        const at = next().at;
        const index = expr(); expect(']');
        e = { type: 'Index', obj: e, index, at };
      } else if (is('.')) {
        const at = next().at;
        const id = peek().t === 'id' || peek().t === 'kw' ? next() : fail('expected a name after "."');
        e = { type: 'Member', obj: e, name: id.v, at };
      } else if (is('?.')) fail('?. isn\'t supported on the keyboard');
      else return e;
    }
  }
  function primary() {
    const tok = peek();
    if (tok.t === 'num') { next(); return { type: 'Num', v: tok.v, at: tok.at }; }
    if (tok.t === 'str') { next(); return { type: 'Str', v: tok.v, at: tok.at }; }
    if (tok.t === 'id') { next(); return { type: 'Ident', name: tok.v, at: tok.at }; }
    if (tok.t === 'kw') {
      if (tok.v === 'true' || tok.v === 'false') { next(); return { type: 'Num', v: tok.v === 'true' ? 1 : 0, at: tok.at }; }
      if (tok.v === 'new') {
        next();
        const id = ident('a constructor');
        if (id.v !== 'Array') fail(`new ${id.v}(...) isn't supported on the keyboard (only new Array(n))`, id);
        expect('(');
        const args = [];
        while (!is(')')) { args.push(assign()); if (!is(')')) expect(','); }
        next();
        return { type: 'NewArray', args, at: tok.at };
      }
      if (NOT_HERE[tok.v]) fail(NOT_HERE[tok.v]);
      fail(`unexpected "${tok.v}"`);
    }
    if (tok.t === 'p' && tok.v === '(') { next(); const e = expr(); expect(')'); return e; }
    if (tok.t === 'p' && tok.v === '[') {
      next();
      const items = [];
      while (!is(']')) {
        if (is(',')) fail('holes in arrays aren\'t supported on the keyboard');
        if (is('...')) fail('spread isn\'t supported on the keyboard');
        items.push(assign());
        if (!is(']')) expect(',');
      }
      next();
      return { type: 'ArrayLit', items, at: tok.at };
    }
    if (tok.t === 'p' && tok.v === '{') fail('objects aren\'t supported on the keyboard: use variables or arrays of integers');
    fail(`unexpected ${desc(tok)}`);
  }

  return { statement, assign, peek, next, is, fail, expect, desc };
}

// the kb.onKeyboard function's source -> { params, pattern, body: [statements], at }
function parseOnKeyboard(src, base) {
  const P = parser(tokenize(src, base));
  const tok = P.peek();
  if (tok.t === 'kw' && tok.v === 'async') P.fail(NOT_HERE.async);
  const fn = P.assign();
  if (fn.type !== 'Arrow') P.fail('kb.onKeyboard takes a function: kb.onKeyboard(({ on, led }) => { ... })', tok);
  if (!fn.body) P.fail('the kb.onKeyboard function needs a { } body', fn);
  if (P.peek().t !== 'eof') P.fail(`unexpected ${P.desc(P.peek())} after the function`);
  if (fn.params.length + (fn.pattern ? 1 : 0) > 1) P.fail('the kb.onKeyboard function takes one parameter (the keyboard API)', fn);
  return { param: fn.params[0] ?? null, pattern: fn.pattern, body: fn.body.body, at: fn.at };
}

module.exports = { tokenize, parseOnKeyboard, ScriptError, FLOAT_MSG };
