// kbcode: the `kb` object a script sees. sandboxApi runs INSIDE the sandbox realm (its source is
// passed as text, so it uses nothing from outside: no requires, no closures), builds `kb` from
// plain data (META: layout, groups, firmware) and the features' parts, and only records what the
// script asks for as plain operations with their line numbers. The host reads them back as one JSON
// string (__kbcode.result()) and checks everything there (kbcode-core.js). Nothing here touches a device.
// Environment-neutral: the same text runs in node:vm (kbcode.js) or a browser worker (kbcode-sandbox-web.js).
//
// The engine here has only what every call shares: where a call came from, recording, cloning script
// values, key lookup, key groups (length, names, iteration, except / and), kb.key / kb.keys / kb.model /
// kb.layout / kb.firmware, the colour helpers, the generated settings calls (META.calls) and console.
// Everything else (kb.lighting, key.actuation, kb.mode, ...) comes from a feature folder's kbcode part
// (src/features/<id>/kbcode.js, `api`): a closure-free function (H) => ({ kb?: { ... }, key?(each, list, g) })
// whose source is sent here with this one (apiSource()). H is the helper kit below.

function sandboxApi(META, PARTS) {
  'use strict';
  const G = globalThis;
  const ErrorC = Error, freeze = Object.freeze, keysOf = Object.keys, isArray = Array.isArray, stringify = JSON.stringify;
  const fnSource = Function.prototype.toString;      // taken before the script runs
  const ops = [];
  const pending = [];                 // builders still waiting for their last call: { at, done, message }
  const REFS = new WeakMap();         // a part's value object -> (depth) => its plain form (modes, curves)
  const HANDLES = new WeakMap();      // key group -> [{ slot, name }]
  const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const FRAME = new RegExp(`(?:^|[\\s(])${esc(META.file)}:(\\d+):(\\d+)`);

  // where the script called us: the first stack frame in the script's own file
  function where(stack) {
    let s = stack;
    if (s === undefined) {
      const limit = ErrorC.stackTraceLimit;
      ErrorC.stackTraceLimit = 50;
      s = new ErrorC().stack;
      ErrorC.stackTraceLimit = limit;
    }
    const lines = String(s ?? '').split('\n');
    for (const l of lines) {
      const m = FRAME.exec(l);
      if (m) return { line: Number(m[1]), col: Number(m[2]) };
    }
    return { line: 0, col: 0 };
  }
  const rec = (op, data) => { ops.push({ op, ...data, at: where() }); };
  const problem = (message) => rec('error', { message });

  // script values -> plain JSON (a part's objects -> their plain form, keys -> their name), so the host
  // never sees the script's objects
  function clone(v, depth = 0) {
    if (depth > 24) return { $bad: 'nested too deep' };
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : { $bad: String(v) };
    if (v === undefined) return undefined;
    if (REFS.has(v)) return REFS.get(v)(depth);
    if (HANDLES.has(v)) { const h = HANDLES.get(v); return h.length === 1 ? h[0].name : h.map((k) => k.name); }
    if (isArray(v)) return v.map((x) => clone(x, depth + 1) ?? null);
    if (typeof v === 'object') {
      const o = {};
      for (const k of keysOf(v)) { const x = clone(v[k], depth + 1); if (x !== undefined) o[k] = x; }
      return o;
    }
    return { $bad: typeof v };
  }
  const opts = (o) => { const x = clone(o); return x && typeof x === 'object' && !isArray(x) ? x : x === undefined ? {} : { $bad: 'options object' }; };

  // ---- keys -----------------------------------------------------------------------------
  const KEYS = META.keys;                                   // [{ slot, name }] in layout order
  const BY_NAME = new Map();
  for (const k of KEYS) BY_NAME.set(k.name.toLowerCase(), k);
  for (const [alias, name] of META.aliases) if (!BY_NAME.has(alias)) BY_NAME.set(alias, BY_NAME.get(name.toLowerCase()));
  const BY_SLOT = new Map(KEYS.map((k) => [k.slot, k]));

  function lookup(ref) {
    if (HANDLES.has(ref)) return HANDLES.get(ref);
    if (typeof ref === 'number') {
      if (BY_SLOT.has(ref)) return [BY_SLOT.get(ref)];
      problem(`no key in slot ${ref} on the ${META.modelName}`);
      return [];
    }
    if (typeof ref === 'string' && BY_NAME.has(ref.trim().toLowerCase())) return [BY_NAME.get(ref.trim().toLowerCase())];
    const hint = typeof ref === 'string' ? META.missing?.[ref.trim().toLowerCase()] : undefined;
    problem(hint ? `no key named ${stringify(ref)}: ${hint}` : `no key named ${stringify(ref)} on the ${META.modelName} (see kb.layout)`);
    return [];
  }
  const keyList = (refs) => {
    const out = [];
    for (const r of refs.flat()) for (const k of lookup(r)) if (!out.includes(k)) out.push(k);
    return out;
  };
  const slotsOf = (list) => list.map((k) => k.slot);

  // the helper kit a part's api gets
  const H = {
    rec, problem, clone, opts, where, lookup, keyList, slotsOf, freeze, keysOf, isArray, stringify, fnSource,
    // a value object of the part's (a mode, a curve): clone() turns it into toPlain(depth)
    ref: (obj, toPlain) => { REFS.set(obj, toPlain); return obj; },
    isRef: (v) => REFS.has(v),
    isGroup: (v) => HANDLES.has(v),
    // a builder waiting for its last call (the script gets `message` at `at` if it never comes)
    open: (message) => { const s = { at: where(), done: false, message }; pending.push(s); return s; },
    // a builder whose last call is optional after all (the newest open one)
    drop: () => { pending.pop(); },
    group: (list) => group(list),
    kb: null,                       // the finished kb (for `return H.kb` in chained calls)
  };
  const parts = PARTS.map((p) => p(H) ?? {});

  function group(list) {
    const slots = slotsOf(list);
    const each = (op, data) => { if (slots.length) rec(op, { slots, ...data }); return g; };
    const g = {
      get length() { return list.length; },
      get names() { return list.map((k) => k.name); },
      get slots() { return [...slots]; },
      get name() { return list.length === 1 ? list[0].name : undefined; },
      get slot() { return list.length === 1 ? list[0].slot : undefined; },
      [Symbol.iterator]() { return list.map((k) => group([k]))[Symbol.iterator](); },
      forEach(fn) { list.forEach((k, i) => fn(group([k]), i)); },
      map(fn) { return list.map((k, i) => fn(group([k]), i)); },
      filter(fn) { return group(list.filter((k, i) => fn(group([k]), i))); },
      some(fn) { return list.some((k, i) => fn(group([k]), i)); },
      every(fn) { return list.every((k, i) => fn(group([k]), i)); },
      at(i) { const k = list.at(i); return k ? group([k]) : undefined; },
      has(ref) { return lookup(ref).every((k) => list.includes(k)); },
      except(...refs) { const out = keyList(refs); return group(list.filter((k) => !out.includes(k))); },
      and(...refs) { return group([...list, ...keyList(refs).filter((k) => !list.includes(k))]); },
      toString() { return list.map((k) => k.name).join(', '); },
      toJSON() { return list.map((k) => k.name); },
    };
    // the parts' per-key setters (actuation, remap, color, modTap, when, ...)
    for (const p of parts) {
      if (typeof p.key !== 'function') continue;
      const more = p.key(each, list, g);
      for (const name of keysOf(more)) { if (!(name in g)) g[name] = more[name]; }
    }
    freeze(g);
    HANDLES.set(g, list);
    return g;
  }

  const rows = freeze(META.rows.map((r) => group(r.map((s) => BY_SLOT.get(s)))));
  const named = (slots) => group(slots.map((s) => BY_SLOT.get(s)).filter(Boolean));
  const keysApi = {
    all: group(KEYS),
    rows,
    row: (n) => rows[n] ?? (problem(`row is 0..${rows.length - 1}`), group([])),
    named: (...refs) => group(keyList(refs)),
    except: (...refs) => group(KEYS.filter((k) => !keyList(refs).includes(k))),
  };
  for (const [name, slots] of Object.entries(META.groups)) keysApi[name] = named(slots);

  // ---- colours (helpers; strings like '#ff4400', 'rgb(…)', 'hsl(…)' and CSS names work too) ----
  const hex2 = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  function rgb(r, g, b) {
    if (![r, g, b].every((v) => typeof v === 'number' && v >= 0 && v <= 255)) { problem('rgb takes three numbers 0..255'); return '#000000'; }
    return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  }
  function hsl(h, s, l) {
    if (![h, s, l].every((v) => typeof v === 'number' && Number.isFinite(v)) || s < 0 || s > 100 || l < 0 || l > 100) {
      problem('hsl takes hue 0..360, saturation 0..100 and lightness 0..100'); return '#000000';
    }
    const S = s / 100, L = l / 100, k = (n) => (n + h / 30) % 12, a = S * Math.min(L, 1 - L);
    const f = (n) => L - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return rgb(f(0) * 255, f(8) * 255, f(4) * 255);
  }

  // ---- kb -----------------------------------------------------------------------------------
  const fw = META.firmware;
  const api = {
    model: META.model,
    layout: freeze(META.rows.map((r) => freeze(r.map((s) => BY_SLOT.get(s).name)))),
    firmware: freeze({ known: fw.known, open: fw.open, engine: fw.engine, features: freeze([...fw.features]),
      has: (f) => !fw.known || fw.features.includes(f) }),
    key: (ref) => group(lookup(ref)),
    keys: freeze(keysApi),
    rgb,
    hsl,
  };
  // the features' parts: kb.lighting, kb.mode, kb.macro, ... (a name the API already has is never replaced)
  for (const p of parts) {
    if (!p.kb) continue;
    for (const name of keysOf(p.kb)) if (!(name in api)) api[name] = p.kb[name];
  }
  // the features' settings calls (the registry, kbcode-core.js metaFor): kb.<name>({ field: value, ... }),
  // e.g. kb.onboard() from the schema block "onboard"
  for (const name of META.calls ?? []) {
    if (typeof name === 'string' && !(name in api)) api[name] = (o) => { rec('setting', { name, value: opts(o) }); return kb; };
  }
  const kb = freeze(api);
  H.kb = kb;
  freeze(H);

  const show = (v) => { try { return typeof v === 'string' ? v : stringify(clone(v)) ?? String(v); } catch { return String(v); } };
  const consoleApi = freeze({
    log: (...a) => { rec('log', { text: a.map(show).join(' ') }); },
    warn: (...a) => { rec('log', { text: a.map(show).join(' ') }); },
    error: (...a) => { rec('log', { text: a.map(show).join(' ') }); },
  });

  // no blocking waits, no wasm, no shared memory in a script
  for (const name of ['Atomics', 'SharedArrayBuffer', 'WebAssembly']) { try { delete G[name]; } catch { /* not there */ } }
  const define = (name, value) => Object.defineProperty(G, name, { value, enumerable: false, writable: false, configurable: false });
  define('kb', kb);
  define('console', consoleApi);
  define('__kbcode', freeze({
    // what the script asked for, as one JSON string
    result() {
      const open = pending.filter((s) => !s.done).map((s) => ({ op: 'error', message: s.message, at: s.at }));
      return stringify({ ops: [...ops, ...open] });
    },
    // an uncaught throw -> { message, line, col } as JSON (runs in here, so a hostile getter stays in the sandbox)
    describe(e) {
      let message = 'the script stopped', stack = '';
      try { message = e instanceof Error ? `${e.name}: ${e.message}` : `the script threw ${show(e)}`; } catch { /* keep */ }
      try { stack = e instanceof Error ? String(e.stack) : ''; } catch { /* none */ }
      return stringify({ message: String(message).slice(0, 500), ...where(stack) });
    },
  }));
}

// the names the engine itself gives kb and a key group (everything else is a feature's)
const CORE_KB = ['model', 'layout', 'firmware', 'key', 'keys', 'rgb', 'hsl'];
const CORE_KEY = ['length', 'names', 'slots', 'name', 'slot', 'forEach', 'map', 'filter', 'some', 'every', 'at', 'has', 'except', 'and',
  'toString', 'toJSON'];

// the sandbox's source with the parts' api functions: (META) => kb, as text
function apiSource(partApis = []) {
  return `function (META) { return (${sandboxApi.toString()})(META, [${partApis.map((f) => `(${f.toString()})`).join(',\n')}]); }`;
}

module.exports = { sandboxApi, apiSource, CORE_KB, CORE_KEY };
