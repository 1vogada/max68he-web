// Key action rules (the JSON form Wizard / Blocks / kb.key().when() produce, features/key-actions/spec.js) ->
// a kbcode program for the on-keyboard VM (kbscript.js compiles it). The behaviour core as code:
// the same rules run on the VM instead of the native engine (keyact.c). Pure.
//
// rulesToVm(table, { model, compileOpts }) -> { ok, source, bytes, info, errors, unsupported }
//   table: { modes?: [{ id, name }], maps: [{ key | slot, alsoType?, press?, gap?, rules: [...] }] }
//
// Semantics kept from the engine (X68MAX.md "Key action maps"):
// - a key is claimed at its press when one of its rules has no condition or a true one; a claimed
//   press doesn't type (mute), an unclaimed one types and fires nothing; rules fire only while their
//   condition is true; alsoType keys always type.
// - triggers press / release / hold ms / tap ms / down mm / up mm; modes press (until the key is up),
//   release (off), tap (15 ms), toggle (latch survives key-up), while (until up / above the depth).
// - outputs key, mouse button, move, wheel, gamepad button / axis, mode enter / leave / toggle,
//   leaveAllModes, flash, text, mouse keys (linear ramp start -> max over rampMs, shared run).
// Differences (measured / documented, docs/SCRIPT-VM.md): "press" is the key's own actuation point
// (the engine's per-record press depth and gap are not used); mouse keys ramp linearly (the engine's
// curves / speedBy pressure are not compiled); a tap-mode mouse / gamepad output is held until the
// key comes up. Not compiled (listed in `unsupported`, keep those keys on the native engine): glide,
// axis from depth.
const { compileScript } = require('../kbscript');
const RT = require('./rule-table');
const { keyToMods } = require('../keys');

const MOUSE = { l: 1, left: 1, r: 2, right: 2, m: 4, middle: 4 };
const PAD = ['a', 'b', 'x', 'y', 'lb', 'rb', 'back', 'start', 'ls', 'rs', 'up', 'down', 'left', 'right'];   // GP 11..24
const AXES = ['lx-', 'lx+', 'ly-', 'ly+', 'rx-', 'rx+', 'ry-', 'ry+', 'lt', 'rt'];                         // GP 1..10
const DIRS = ['up', 'down', 'left', 'right', 'wheelUp', 'wheelDown'];
const DEFAULT_MODE = { down: 'while', up: 'tap', hold: 'press', tap: 'tap', press: 'press', release: 'tap' };
const ONCE = ['move', 'wheel', 'flash', 'text', 'leaveAllModes'];
const MK = { pointer: { start: 100, max: 1200 }, wheel: { start: 2, max: 10 }, rampMs: 1000, keepMs: 150 };
const MK_TICK = 10;

function kindOf(d) {
  for (const k of ['key', 'mouse', 'move', 'wheel', 'gamepad', 'mouseKeys', 'leaveAllModes', 'flash', 'text', 'glide']) if (d && k in d) return k;
  if (d && 'axis' in d) return 'from' in d ? 'axisDepth' : 'axis';
  if (d && 'mode' in d) return 'mode';
  return null;
}

function rulesToVm(table, { keySlot, modeId = null, compileOpts = {} } = {}) {
  const errors = [], unsupported = [];
  const modes = table.modes ?? [];
  const modeOf = (m) => {
    if (Number.isInteger(m)) return m;
    const x = modes.find((y) => y.name && y.name.toLowerCase() === String(m).toLowerCase());
    return x ? x.id : modeId?.(m) ?? null;
  };
  const slotOf = (k) => (Number.isInteger(k) ? k : keySlot(String(k)));
  const L = [];                       // body lines
  const G = [];                       // globals
  const used = new Set(['on', 'now', 'mute']);
  const api = (n) => { used.add(n); return n; };
  let mkUsed = false;
  const mkParams = [];                // per direction: start, max, ramp (the last rule naming it wins)

  // condition -> expression
  const cond = (c, where) => {
    if (!c) return '1';
    const parts = [];
    const list = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
    for (const k of list(c.held)) { const s = slotOf(k); if (s == null) throw new Error(`${where}: no key ${k}`); parts.push(`${api('pressed')}(${s})`); }
    for (const k of list(c.notHeld)) { const s = slotOf(k); if (s == null) throw new Error(`${where}: no key ${k}`); parts.push(`!${api('pressed')}(${s})`); }
    for (const m of list(c.mode)) { const id = modeOf(m); if (!id) throw new Error(`${where}: no mode ${m}`); parts.push(`${api('modeOn')}(${id})`); }
    for (const m of list(c.notMode)) { const id = modeOf(m); if (!id) throw new Error(`${where}: no mode ${m}`); parts.push(`!${api('modeOn')}(${id})`); }
    return parts.length ? parts.join(' && ') : '1';
  };

  // output -> { on: [stmts], off: [stmts], once: bool }
  function output(d, where) {
    const kind = kindOf(d);
    switch (kind) {
    case 'key': {
      const { mods, usage } = keyToMods(d.key);
      const us = [...Array(8).keys()].filter((i) => (mods >> i) & 1).map((i) => 0xe0 + i);
      if (usage) us.push(usage);
      return { kind, on: us.map((u) => `${api('press')}(${u});`), off: us.map((u) => `${api('release')}(${u});`), tap: us.map((u) => `${api('tap')}(${u});`) };
    }
    case 'mouse': {
      const bits = String(d.mouse).split('+').reduce((b, p) => b | (MOUSE[p.trim().toLowerCase()] ?? 0), 0);
      return { kind, on: [`${api('mouseButton')}(${bits}, 1);`], off: [`${api('mouseButton')}(${bits}, 0);`] };
    }
    case 'move': return { kind, once: [`${api('mouseMove')}(${d.move[0] | 0}, ${d.move[1] | 0});`] };
    case 'wheel': return { kind, once: [`${api('wheel')}(${d.wheel | 0});`] };
    case 'gamepad': {
      const i = PAD.indexOf(String(d.gamepad).toLowerCase());
      if (i < 0) throw new Error(`${where}: gamepad ${d.gamepad}`);
      return { kind, on: [`${api('padButton')}(${11 + i}, 1);`], off: [`${api('padButton')}(${11 + i}, 0);`] };
    }
    case 'axis': {
      const i = AXES.indexOf(String(d.axis).toLowerCase());
      if (i < 0) throw new Error(`${where}: axis ${d.axis}`);
      return { kind, on: [`${api('padAxis')}(${1 + i}, ${d.percent | 0});`], off: [`${api('padAxis')}(${1 + i}, 0);`] };
    }
    case 'mode': {
      const id = modeOf(d.mode);
      if (!id) throw new Error(`${where}: no mode ${d.mode}`);
      const act = { enter: 1, leave: 0, toggle: "'toggle'" }[d.action ?? 'enter'];
      if (act === undefined) throw new Error(`${where}: action ${d.action}`);
      return { kind, once: [`${api('setMode')}(${id}, ${act});`], off: d.action === 'enter' ? [`${api('setMode')}(${id}, 0);`] : null };
    }
    case 'leaveAllModes': return { kind, once: Array.from({ length: 32 }, (_, i) => `${api('setMode')}(${i + 1}, 0);`) };
    case 'flash': {
      const rgb = Array.isArray(d.flash) ? ((d.flash[0] << 16) | (d.flash[1] << 8) | d.flash[2]) : typeof d.flash === 'string' ? parseInt(d.flash.replace('#', ''), 16) : 0;
      return { kind, once: [`${api('flash')}(${d.times ?? 1}, ${rgb});`] };
    }
    case 'text': return { kind, once: [`${api('typeText')}(${d.text | 0});`] };
    case 'mouseKeys': {
      const dir = DIRS.indexOf(d.mouseKeys);
      if (dir < 0) throw new Error(`${where}: mouseKeys ${d.mouseKeys}`);
      if (d.speedBy && d.speedBy !== 'time') unsupported.push(`${where}: mouse keys speed by pressure (runs by time on the VM)`);
      const def = dir >= 4 ? MK.wheel : MK.pointer;
      mkParams[dir] = { start: d.start ?? def.start, max: d.max ?? def.max, ramp: Math.max(1, d.rampMs ?? MK.rampMs), keep: d.shareSpeed ? d.keepMs ?? MK.keepMs : 0 };
      mkUsed = true;
      return { kind, on: [`mk = mk | ${1 << dir};`], off: [`mk = mk & ${~(1 << dir)};`] };
    }
    default: return null;
    }
  }

  const maps = table.maps ?? [];
  maps.forEach((m, ki) => {
    const where = `maps[${ki}] (${m.key ?? m.slot})`;
    try {
      const s = slotOf(m.key ?? m.slot);
      if (s == null) throw new Error(`${where}: no such key`);
      const rules = m.rules ?? [];
      const bad = rules.filter((r) => ['glide', 'axisDepth', null].includes(kindOf(r.do)));
      if (bad.length) { unsupported.push(`${where}: ${bad.map((r) => kindOf(r.do) ?? 'unknown output').join(', ')} (key stays on the native engine)`); return; }
      const c = `c${s}`, t = `t${s}`;
      G.push(`let ${c} = 0, ${t} = 0;`);
      if (!m.alsoType) L.push(`mute(${s});`);
      const on = { press: [], release: [], hold: new Map(), down: new Map(), up: new Map() };
      const atRelease = [];           // what ends when the key comes up (press / while outputs)
      const claim = [];
      rules.forEach((r, ri) => {
        const w = `${where}.rules[${ri}]`;
        const o = output(r.do, w);
        const k = cond(r.if, w);
        claim.push(k);
        const mode = r.mode ?? (o.once ? 'tap' : DEFAULT_MODE[r.when] ?? 'press');
        const latch = `l${s}_${ri}`;
        let fire;
        if (o.once) fire = o.once;
        else if (mode === 'tap') fire = o.tap ?? [...o.on];          // mouse / pad / mouse keys: held until key up
        else if (mode === 'release') fire = o.off ?? [];
        else if (mode === 'toggle') { G.push(`let ${latch} = 0;`); fire = [`${latch} = !${latch};`, `if (${latch}) { ${o.on.join(' ')} } else { ${o.off.join(' ')} }`]; }
        else fire = o.on;              // press / while
        if ((mode === 'press' || mode === 'while' || (mode === 'tap' && !o.tap && !o.once)) && o.off) {
          if (mode === 'while' && r.when === 'down') {
            const at = Math.round((r.at ?? 2) * 100);
            (on.up.get(at) ?? on.up.set(at, []).get(at)).push(...o.off);
          } else atRelease.push(...o.off);
        }
        if (mode === 'while' && o.kind === 'mode' && o.off) atRelease.push(...o.off);
        const stmt = `if (${c} && ${k}) { ${fire.join(' ')} }`;
        switch (r.when) {
        case 'press': on.press.push(stmt); break;
        case 'release': on.release.push(stmt); break;
        case 'hold': { const ms = r.ms ?? 300; (on.hold.get(ms) ?? on.hold.set(ms, []).get(ms)).push(stmt); break; }
        case 'tap': on.release.push(`if (now() - ${t} < ${r.ms ?? 200}) { ${stmt} }`); break;
        case 'down': { const at = Math.round((r.at ?? 2) * 100); (on.down.get(at) ?? on.down.set(at, []).get(at)).push(stmt); break; }
        case 'up': { const at = Math.round((r.at ?? 2) * 100); (on.up.get(at) ?? on.up.set(at, []).get(at)).push(stmt); break; }
        default: throw new Error(`${w}: when ${r.when}`);
        }
      });
      const claimExpr = claim.includes('1') ? '1' : claim.map((x) => `(${x})`).join(' || ');
      L.push(`on('press', ${s}, () => {`, `  ${t} = now();`, `  if (${claimExpr}) { ${c} = 1; } else { ${c} = 0;${m.alsoType ? '' : ` mute(${s}, false);`} }`,
        ...on.press.map((x) => `  ${x}`), '});');
      L.push(`on('release', ${s}, () => {`, ...on.release.map((x) => `  ${x}`),
        ...(atRelease.length ? [`  if (${c}) { ${atRelease.join(' ')} }`] : []), `  ${c} = 0;${m.alsoType ? '' : ` mute(${s});`}`, '});');
      for (const [ms, xs] of on.hold) L.push(`on('hold', ${s}, ${ms}, () => {`, ...xs.map((x) => `  ${x}`), '});');
      for (const [at, xs] of on.down) L.push(`on('down', ${s}, ${at}, () => {`, ...xs.map((x) => `  ${x}`), '});');
      for (const [at, xs] of on.up) L.push(`on('up', ${s}, ${at}, () => {`, ...xs.map((x) => `  ${x}`), '});');
    } catch (e) { errors.push(e.message); }
  });

  if (mkUsed) {
    // shared run: t0 = when the first direction went on (continued within keepMs of the last off)
    G.push('let mk = 0, mkWas = 0, mkT0 = 0, mkOff = 0, mkFx = 0, mkFy = 0, mkFw = 0;');
    const keep = Math.max(0, ...mkParams.filter(Boolean).map((p) => p.keep));
    const sp = (dir) => {
      const p = mkParams[dir] ?? { ...(dir >= 4 ? MK.wheel : MK.pointer), ramp: MK.rampMs };
      return `(${p.start} + (${p.max - p.start}) * min(now() - mkT0, ${p.ramp}) / ${p.ramp})`;
    };
    api('every'); api('min'); api('mouseMove'); api('wheel');
    L.push(`every(${MK_TICK}, () => {`,
      `  if (mk && !mkWas && now() - mkOff > ${keep}) { mkT0 = now(); mkFx = 0; mkFy = 0; mkFw = 0; }`,
      '  if (!mk && mkWas) { mkOff = now(); }',
      '  mkWas = mk;',
      '  if (mk) {',
      `    let vx = 0, vy = 0, vw = 0;`,
      ...[['vy', '-'], ['vy', '+'], ['vx', '-'], ['vx', '+'], ['vw', '+'], ['vw', '-']]
        .map(([v, sg], dir) => (mkParams[dir] ? `    if (mk & ${1 << dir}) { ${v} = ${v} ${sg} ${sp(dir)}; }` : null)).filter(Boolean),
      `    mkFx = mkFx + vx * ${MK_TICK}; mkFy = mkFy + vy * ${MK_TICK}; mkFw = mkFw + vw * ${MK_TICK};`,
      '    let dx = mkFx / 1000, dy = mkFy / 1000, dw = mkFw / 1000;',   // integer division (truncates)
      '    mkFx = mkFx - dx * 1000; mkFy = mkFy - dy * 1000; mkFw = mkFw - dw * 1000;',
      '    if (dx || dy) { mouseMove(dx, dy); }',
      '    if (dw) { wheel(dw); }',
      '  }',
      '});');
  }

  const names = [...used].sort();
  const source = `({ ${names.join(', ')} }) => {\n${G.map((x) => `  ${x}`).join('\n')}\n${L.map((x) => `  ${x}`).join('\n')}\n}`;
  if (errors.length) return { ok: false, source, bytes: null, info: null, errors, unsupported };
  const r = compileScript(source, { keySlot: (n) => slotOf(n), modes, ...compileOpts });
  return { ok: r.ok, source, bytes: r.bytes, info: r.info, errors: r.errors.map((e) => `${e.line}:${e.col} ${e.message}`), unsupported };
}

// The dense form (script VM 4): the rules as a rule table the firmware walks natively, the modes'
// colours and layers as their sections; no bytecode at all for rule-shaped maps. Glide and axis-from-depth
// rules are encoded too: only a walker with STATUS ruleOutputs ([40] bit2) takes them (older ones refuse
// the program, so the caller checks first).
// -> { ok, bytes, info: { size, rules, keys, perKey, sections }, errors, unsupported }
function rulesToProgram(table, { keySlot, textSlot } = {}) {
  const r = RT.encode(table, { keySlot, textSlot });
  if (r.errors.length) return { ok: false, bytes: null, info: null, errors: r.errors, unsupported: r.unsupported };
  const bytes = RT.assemble({ rules: r.rules, modes: r.modes, layers: r.layers });
  const sections = { rules: r.rules?.length ?? 0, modes: r.modes?.length ?? 0, layers: r.layers?.length ?? 0 };
  return { ok: true, bytes, info: { size: bytes.length, keys: r.perKey.length, rules: r.perKey.reduce((n, k) => n + k.rules, 0), perKey: r.perKey, sections },
    errors: [], unsupported: r.unsupported };
}

module.exports = { rulesToVm, rulesToProgram, kindOf };
