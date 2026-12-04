// kbcode parts of the key action engine / the program's rules (kept apart from the rest of this folder so the
// kbcode engine, src/kbcode-core.js, owns this file):
//   keyActions: kb.mode(name, id?, { flash, leaveFlash }?) and its ModeRef (enter / leave / toggle / remap),
//     key.when(...).if(...).how(...).do(...), key.actionMap(), kb.resetKeyActions(), the rule actions kb.send,
//     kb.type, kb.flash, kb.leaveAllModes, kb.mouse -> plan.keyActions { modes, maps, replace? }. Modes are read
//     first (x.modeByName / x.allModes for the other parts: layers, the on-keyboard script).
//   modeFlash: modes 4..32's flash settings (engine 6, setModeFlash) -> plan.modeFlash (modes 1..3 go into
//     the firmware options' modeFlash, compared there: features/fw-options/kbcode.js).
const P = require('../../protocol');
const KA = require('./spec');
const M = require('./modes');
const core = require('../../kbcode-core');

// [{ id, name }] (any order, named ones only) -> the keyboard's list by id (index id - 1), as readState gives it; null: none
function modeList(list) {
  if (!Array.isArray(list)) return null;
  const out = Array.from({ length: P.KA.MAX_MODES }, (_, i) => ({ id: i + 1, name: '' }));
  for (const m of list) {
    if (core.isObj(m) && Number.isInteger(m.id) && m.id >= 1 && m.id <= P.KA.MAX_MODES && typeof m.name === 'string') out[m.id - 1].name = m.name.trim().slice(0, 40);
  }
  return out;
}

const keyActions = {
  name: 'keyActions',
  sections: ['keyActions'],
  api: function (H) {
    const { clone, freeze, rec, problem, opts, isArray } = H;
    // a rule under construction: key.when(...).if(...).mode(...).do(...)
    function ruleBuilder(list, base) {
      const state = H.open('.when(...) without .do(...) does nothing');
      const next = (extra) => { state.done = true; return ruleBuilder(list, { ...base, ...extra }); };
      const b = {
        if(cond) {
          const c = clone(cond);
          if (!c || typeof c !== 'object' || isArray(c)) { problem('if takes { held?, notHeld?, mode?, notMode? }'); return next({}); }
          const prev = base.if ?? {};
          const join = (a, x) => (a === undefined ? x : x === undefined ? a : [...[a].flat(), ...[x].flat()]);
          const merged = { ...prev, ...c };
          for (const f of ['held', 'notHeld', 'mode', 'notMode']) if (prev[f] !== undefined && c[f] !== undefined) merged[f] = join(prev[f], c[f]);
          for (const f of ['held', 'notHeld']) if (merged[f] !== undefined && !isArray(merged[f])) merged[f] = [merged[f]];
          return next({ if: merged });
        },
        mode(how) { return next({ mode: clone(how) }); },
        // = .mode(how): how the output acts (a clearer name; not a kb.mode)
        how(how) { return next({ mode: clone(how) }); },
        do(...actions) {
          state.done = true;
          if (!actions.length) problem('.do() needs an action, like kb.send("Esc") or kb.mouse.button("L")');
          for (const a of actions) {
            const d = typeof a === 'string' ? { key: a } : clone(a);
            rec('rule', { slots: H.slotsOf(list), rule: { ...base, do: d } });
          }
          const again = ruleBuilder(list, base);
          H.drop();          // a chained .do() is optional
          return again;
        },
      };
      return freeze(b);
    }

    // kb.mode(name), kb.mode(name, id), kb.mode(name, { flash, leaveFlash }) or kb.mode(name, id, { ... })
    function modeRef(name, id, o) {
      const n = clone(name);
      const flashOpts = id !== null && typeof id === 'object' && !isArray(id) && !H.isRef(id) ? id : o;
      const num = flashOpts === id ? undefined : id;
      rec('mode', { name: n, id: clone(num), ...(flashOpts !== undefined && { flash: opts(flashOpts) }) });
      const ref = freeze({
        name: n,
        enter: () => freeze({ mode: n, action: 'enter' }),
        leave: () => freeze({ mode: n, action: 'leave' }),
        toggle: () => freeze({ mode: n, action: 'toggle' }),
        // in this mode, `key` acts as `action` (like the Blocks "in mode … key acts as" block)
        remap(key, action) {
          const d = typeof action === 'string' ? { key: action } : clone(action);
          const mk = d && typeof d === 'object' && 'mouseKeys' in d;
          rec('rule', { slots: H.slotsOf(H.keyList([key])), rule: { when: 'press', mode: mk ? 'while' : 'press', if: { mode: n }, do: d } });
          return ref;
        },
        toString: () => String(n),
      });
      return H.ref(ref, () => n);
    }

    const DIRS = { up: 'up', down: 'down', left: 'left', right: 'right' };
    const mouse = freeze({
      button: (b = 'L') => freeze({ mouse: clone(b) }),
      move: (dir, o) => freeze({ mouseKeys: DIRS[dir] ?? clone(dir), ...opts(o) }),
      scroll: (dir, o) => freeze({ mouseKeys: dir === 'up' ? 'wheelUp' : dir === 'down' ? 'wheelDown' : clone(dir), ...opts(o) }),
      jump: (dx, dy) => freeze({ move: [clone(dx), clone(dy)] }),
      glide: (dx, dy, ms) => freeze({ glide: [clone(dx), clone(dy)], ms: clone(ms) }),
      wheel: (n) => freeze({ wheel: clone(n) }),
    });
    return {
      kb: {
        mode: modeRef,
        leaveAllModes: () => freeze({ leaveAllModes: true }),
        // action: the hold bar column flashes `times` (1..15, default 3) times in `color` (default green)
        flash: (color, times) => freeze({ flash: color === undefined ? true : clone(color), times: clone(times) }),
        resetKeyActions() { rec('resetKeyActions', {}); return H.kb; },
        send: (key) => freeze({ key: clone(key) }),
        // action: the keyboard types this text (a string; the driver puts it in a text key) or text key 0..63 (a number)
        type: (text) => freeze({ text: clone(text) }),
        mouse,
      },
      // key action maps (rules the keyboard runs on its own)
      key: (each, list) => ({
        when(trigger, value) {
          const t = clone(trigger);
          const v = clone(value);
          const base = { when: t };
          // value: at (mm) for down / up, the mode for modeStart / modeEnd, else ms
          if (v !== undefined) base[['down', 'up', 'past', 'above'].includes(t) ? 'at' : ['modeStart', 'modeEnd'].includes(t) ? 'of' : 'ms'] = v;
          return ruleBuilder(list, base);
        },
        actionMap(o) { return each('map', { opts: clone(o) ?? {} }); },
      }),
    };
  },
  keyOps: ['rule', 'map'],
  plan(x) {
    const { show, isObj, badValue, parseColor } = core;
    const { plan, state, known, err } = x;
    const modes = [];          // [{ id, name, at }]
    const ruleOps = [];        // [{ slot, rule, at }]
    const mapOpts = new Map(); // slot -> { press, gap, alsoType, at }
    let replaceMaps = false;
    const T = x.T, keyName = x.keyName;

    // kb.mode(name, { flash, leaveFlash }): true = on in the default colour (green / dim white), false = off,
    // a colour = on in it. Black is refused (0,0,0 means the default on the keyboard). -> { enter?, enterColor?,
    // leave?, leaveColor? } or null
    function parseModeFlashOpts(v, at) {
      if (!isObj(v) || v.$bad || !Object.keys(v).length) { err(at, 'kb.mode(name, { flash?, leaveFlash? }): each true, false or a colour'); return null; }
      const out = {};
      const SIDE = { flash: ['enter', 'enterColor', P.MODE_FLASH.ENTER_DEFAULT], leaveFlash: ['leave', 'leaveColor', P.MODE_FLASH.LEAVE_DEFAULT] };
      for (const [k, val] of Object.entries(v)) {
        const side = SIDE[k];
        if (!side) { err(at, `unknown mode option "${k}" (flash, leaveFlash)`); continue; }
        const [on, color, def] = side;
        if (typeof val === 'boolean') { out[on] = val; if (val) out[color] = [...def]; continue; }
        let c;
        try { c = parseColor(val); } catch (e) { err(at, `${k} is true, false or a colour: ${e.message}`); continue; }
        if (!c.some(Boolean)) { err(at, `${k}: ${P.BLACK_FLASH}; use true for the default, false for no flash`); continue; }
        out[on] = true; out[color] = c;
      }
      return Object.keys(out).length ? out : null;
    }

    // modes first (rules and layers refer to them by name)
    function prepare(list) {
      const boardModes = state?.modes ?? modeList(x.opts?.boardModes);   // no keyboard: the names compile() was given
      // modes the keyboard has: its INFO says (3 before key action engine 6, up to 32 from engine 6); without a
      // keyboard the documented maximum, 32, with a note when the script needs more than the older 3
      const modeMax = known ? (state.modeCount || boardModes?.length || P.KA.MODES) : P.KA.MAX_MODES;
      const modeLimitText = () => (!known ? 'the most any firmware has'
        : (state.engine ?? 0) < 6 ? `this keyboard's key action engine ${state.engine ?? 0}; engine 6+ firmware has up to ${P.KA.MAX_MODES}`
          : 'as many as this keyboard has');
      for (const o of list.filter((y) => y.op === 'mode')) {
        const name = typeof o.name === 'string' ? o.name.trim() : o.name;
        if (typeof name !== 'string' || !name) { err(o.at, 'kb.mode takes a name like "Mouse"'); continue; }
        try { P.encodeModeName(name); } catch (e) { err(o.at, `mode name ${show(name)}: ${e.message}`); continue; }
        if (o.id !== undefined && (!Number.isInteger(o.id) || o.id < 1 || o.id > modeMax)) { err(o.at, `mode number is 1..${modeMax}, not ${show(o.id)} (${modeLimitText()})`); continue; }
        const flash = o.flash === undefined ? null : parseModeFlashOpts(o.flash, o.at);
        const same = modes.find((m) => m.name.toLowerCase() === name.toLowerCase());
        if (same) {
          if (o.id !== undefined && same.id !== undefined && same.id !== o.id) err(o.at, `mode "${name}" is already mode ${same.id}`);
          else if (o.id !== undefined) same.id = o.id;
          if (flash) { same.flash = { ...same.flash, ...flash }; same.flashAt = o.at; }
          continue;
        }
        modes.push({ name, id: o.id, at: o.at, ...(flash && { flash, flashAt: o.at }) });
      }
      for (const m of modes) {   // ids: given, else the keyboard's mode of that name, else a free one
        if (m.id !== undefined) {
          const onBoard = boardModes?.find((b) => b.name && b.name.toLowerCase() === m.name.toLowerCase());
          if (onBoard && onBoard.id !== m.id && !modes.some((y) => y !== m && y.id === onBoard.id)) {
            err(m.at, `mode "${m.name}" is mode ${onBoard.id} on the keyboard; leave out the number, or rename mode ${onBoard.id} too`);
          }
          continue;
        }
        const onBoard = boardModes?.find((b) => b.name && b.name.toLowerCase() === m.name.toLowerCase());
        const taken = (id) => modes.some((y) => y !== m && y.id === id);
        if (onBoard && !taken(onBoard.id)) { m.id = onBoard.id; continue; }
        const free = Array.from({ length: modeMax }, (_, i) => i + 1).filter((id) => !taken(id));
        const id = boardModes ? free.find((i) => !boardModes[i - 1]?.name) : free[0];
        if (id === undefined) {
          err(m.at, boardModes && free.length
            ? `all ${modeMax} modes already have names on the keyboard (${boardModes.map((b) => b.name || '-').join(', ')}): give a number to reuse one, like kb.mode(${show(m.name)}, ${free[0]})`
            : `at most ${modeMax} modes (${modeLimitText()})`);
          continue;
        }
        m.id = id;
      }
      const highModes = modes.filter((m) => m.id > P.KA.MODES);
      if (!known && highModes.length) {
        x.notes.push(`Mode${highModes.length > 1 ? 's' : ''} ${highModes.map((m) => `${m.id} (${m.name})`).join(', ')}: a keyboard before key action engine 6 has 3 modes; `
          + 'engine 6+ firmware says how many it has (up to 32). Checked when the keyboard is connected.');
      }
      const seenIds = new Map();
      for (const m of modes.filter((y) => y.id !== undefined)) {
        if (seenIds.has(m.id)) err(m.at, `modes "${seenIds.get(m.id)}" and "${m.name}" are both mode ${m.id}`);
        seenIds.set(m.id, m.name);
      }
      x.allModes = () => {   // name lookup: the script's modes, then the keyboard's
        const out = modes.filter((m) => m.id !== undefined).map((m) => ({ id: m.id, name: m.name }));
        for (const b of boardModes ?? []) if (b.name && !out.some((y) => y.id === b.id) && !out.some((y) => y.name.toLowerCase() === b.name.toLowerCase())) out.push({ id: b.id, name: b.name });
        return out;
      };
      x.modeByName = (name) => x.allModes().find((m) => m.name.toLowerCase() === String(name).trim().toLowerCase());
      if (modes.length && known && (!x.has('keyActions') || (state.engine ?? 0) < 2)) {
        err(modes[0].at, 'modes need a newer open firmware (key action engine 2)');
      } else if (modes.length) {
        plan.keyActions = { modes: modes.filter((m) => m.id !== undefined).map((m) => ({ id: m.id, name: m.name })).sort((a, b) => a.id - b.id), maps: [] };
      }
      // kb.mode(name, { flash, leaveFlash }) -> firmware options modeFlash (caps 'modeFlash') for modes 1..3,
      // the mode's own flash settings (engine 6, setModeFlash) for modes 4..32
      const flashModes = modes.filter((m) => m.flash && m.id !== undefined);
      if (flashModes.length && x.needOpen(flashModes[0].flashAt, 'Mode flash')) {
        if (known && !x.has('modeFlash')) err(flashModes[0].flashAt, 'Mode flash needs a newer open firmware (feature "modeFlash")');
        else {
          const low = flashModes.filter((m) => m.id <= P.KA.MODES), high = flashModes.filter((m) => m.id > P.KA.MODES);
          if (low.length) plan.fwOptions = { modeFlash: low.map((m) => ({ mode: m.id, ...m.flash })).sort((a, b) => a.mode - b.mode) };
          if (high.length) plan.modeFlash = high.map((m) => ({ mode: m.id, ...m.flash })).sort((a, b) => a.mode - b.mode);
        }
      }
    }

    // a recorded rule -> the driver's rule JSON (aliases, names made canonical), or null
    function normRule(rule, at) {
      if (!isObj(rule)) { err(at, 'bad rule'); return null; }
      const r = { ...rule };
      const ALIAS = { past: 'down', above: 'up', held: 'hold', pressed: 'press', released: 'release', tapped: 'tap' };
      if (typeof r.when === 'string' && ALIAS[r.when]) r.when = ALIAS[r.when];
      if (r.when === 'down' || r.when === 'up') { if (r.ms !== undefined) { r.at = r.ms; delete r.ms; } } else if (r.at !== undefined && r.when !== 'modeStart' && r.when !== 'modeEnd') { r.ms = r.at; delete r.at; }
      if (typeof r.mode === 'string' && !['press', 'release', 'tap', 'toggle', 'while'].includes(r.mode)) {
        err(at, `.mode() is how the output acts (.how() is the same): press, release, tap, toggle or while (not ${show(r.mode)}; for "only in mode ${r.mode}" use .if({ mode: ${show(r.mode)} }))`);
        return null;
      }
      if (typeof r.do === 'string') {
        err(at, `.do() takes an action: kb.send(${show(r.do)}) for a key, or kb.mode(${show(r.do)}).enter() / .leave() / .toggle() for a mode`);
        return null;
      }
      if (badValue(r.do) || (isObj(r.do) && Object.values(r.do).some(badValue))) { err(at, `.do() takes an action object, not a ${r.do.$bad ?? 'function'}`); return null; }
      if (isObj(r.if)) {
        const c = { ...r.if };
        for (const f of ['held', 'notHeld']) {
          if (c[f] === undefined) continue;
          const list = Array.isArray(c[f]) ? c[f] : [c[f]];
          c[f] = list.map((k) => (Number.isInteger(k) ? T.bySlot.get(k)?.name ?? k : T.byName.get(String(k).trim().toLowerCase())?.name ?? k));
        }
        for (const f of ['mode', 'notMode']) {
          if (c[f] === undefined) continue;
          const fix = (m) => (typeof m === 'string' ? x.modeByName(m)?.name ?? m : m);
          c[f] = Array.isArray(c[f]) ? c[f].map(fix) : fix(c[f]);
        }
        r.if = c;
      }
      if (isObj(r.do) && typeof r.do.mode === 'string') r.do = { ...r.do, mode: x.modeByName(r.do.mode)?.name ?? r.do.mode };
      if (isObj(r.do) && 'flash' in r.do && r.do.flash !== true) {   // kb.flash('cyan', 3): any colour form -> [r, g, b]
        try { r.do = { ...r.do, flash: parseColor(r.do.flash) }; } catch (e) { err(at, `kb.flash colour: ${e.message}`); return null; }
        if (!r.do.flash.some(Boolean)) { err(at, `kb.flash: ${P.BLACK_FLASH}; leave the colour out (or true) for the default green`); return null; }
      }
      return Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined));
    }

    // rules -> key action maps (the driver's JSON form), checked rule by rule with ./spec.js
    function buildMaps() {
      const at1 = ruleOps[0]?.at ?? x.at0;
      if (known && !x.has('keyActions')) { err(at1, 'Key action maps need a newer open firmware (feature "keyActions")'); return; }
      const ka = plan.keyActions ??= { modes: [], maps: [] };
      if (replaceMaps) ka.replace = true;
      const slotOfName = (ref, where) => {
        if (Number.isInteger(ref)) { if (T.bySlot.has(ref)) return ref; throw KA.fail(where, `no key in slot ${ref}`); }
        const k = T.byName.get(String(ref).trim().toLowerCase());
        if (!k) throw KA.fail(where, `no key named ${ref}`);
        return k.slot;
      };
      const modeOf = (ref, where) => {
        if (Number.isInteger(ref)) return ref;
        const m = x.modeByName(ref);
        if (!m) throw KA.fail(where, `no mode named "${ref}" (declare it: kb.mode(${show(ref)}))`);
        return m.id;
      };
      const ctx = (self) => ({ slotOf: slotOfName, modeOf, self, parts: !known || (state.engine ?? 0) >= 6 });
      const byKey = new Map();
      for (const { slot, rule, at } of ruleOps) {
        const r = normRule(rule, at);
        if (!r) continue;
        let wire;
        try { wire = KA.parseSpec({ slot, rules: [r] }, ctx(slot)); } catch (e) {
          const hint = typeof r.do?.key === 'string' && x.modeByName(r.do.key) ? ` (for the mode use kb.mode(${show(r.do.key)}).enter(), .leave() or .toggle())` : '';
          err(at, `${keyName(slot)}: ${e.message.replace(/^rules\[\d+\]\.?/, '').replace(/^: /, '')}${hint}`);
          continue;
        }
        if (known && KA.usesModes(wire) && (state.engine ?? 0) < 2) { err(at, 'conditions (if), modes and mouse keys need a newer open firmware (key action engine 2)'); continue; }
        if (known && M.usesNotHeld(wire) && (state.engine ?? 0) < 5) { err(at, 'conditions with notHeld need a newer open firmware (key action engine 5)'); continue; }
        if (known && M.speedByPressure(wire) && (state.engine ?? 0) < 4) { err(at, 'mouse keys with speedBy pressure or both need a newer open firmware (key action engine 4)'); continue; }
        if (known && M.sharesSpeed(wire) && (state.engine ?? 0) < 3) { err(at, 'mouse keys with shareSpeed need a newer open firmware (key action engine 3)'); continue; }
        if (known && M.usesFlash(wire) && !x.has('modeFlash')) { err(at, 'kb.flash needs a newer open firmware (feature "modeFlash")'); continue; }
        if (known && M.usesText(wire) && (state.engine ?? 0) < P.KA.TEXT_ENGINE) {
          err(at, `typing a text from a rule (kb.type) needs a newer open firmware (key action engine ${P.KA.TEXT_ENGINE}); on this one use a text key: kb.text(0, "..") and remap('Text0')`);
          continue;
        }
        if (!byKey.has(slot)) byKey.set(slot, { rules: [], ats: [], wire: [] });
        const e = byKey.get(slot);
        e.rules.push(r); e.ats.push(at); e.wire.push(...wire.rules);
      }
      for (const [slot, o] of mapOpts) if (!byKey.has(slot)) err(o.at, `${keyName(slot)}: actionMap options without any .when(...).do(...) rule`);
      const entries = state?.entries ?? 16;
      const v6 = known && (state.engine ?? 0) >= 6;
      let records = 0;                 // engine 6: a key takes one record per 6 rule slots
      const conds = [];
      for (const [slot, e] of byKey) {
        const { at, ...o } = mapOpts.get(slot) ?? {};
        const spec = { key: keyName(slot), ...o, rules: e.rules };
        try { KA.parseSpec({ ...spec, key: undefined, slot }, ctx(slot)); } catch (y) {
          err(e.ats[e.ats.length - 1], `${keyName(slot)}: ${y.message.replace(/^: /, '')}`);
          continue;
        }
        for (const w of e.wire) if (w.need) { const c = M.condEntry(w.need); if (!conds.some((y) => M.sameEntry(y, c))) conds.push(c); }
        if (!known && e.wire.length > P.KA.MAX_RULES) {
          x.notes.push(`${keyName(slot)}: its rules take ${e.wire.length} rule slots; a keyboard before key action engine 6 has ${P.KA.MAX_RULES} per key `
            + '(engine 6+ gives a key more records, each 6 slots). Checked when the keyboard is connected.');
        }
        records += v6 ? KA.splitParts(e.wire).length : 1;
        if (v6 ? records > entries && records - KA.splitParts(e.wire).length <= entries : ka.maps.length === entries) {
          err(e.ats[0], v6 ? `the key action table holds ${entries} records (6 rule slots each); ${keyName(slot)} would make ${records}`
            : `the key action table holds ${entries} keys; this is key ${entries + 1} (${keyName(slot)})`);
        }
        if (!spec.key) delete spec.key;
        ka.maps.push(Object.fromEntries(Object.entries(spec).filter(([, v]) => v !== undefined)));
      }
      const condMax = v6 ? state.conditions : known ? P.KA.CONDS : P.KA.MAX_CONDS;
      if (conds.length > condMax) err(ruleOps[0].at, `these rules need ${conds.length} different conditions; the keyboard's condition table holds ${condMax}`);
      else if (!known && conds.length > P.KA.CONDS) {
        x.notes.push(`These rules need ${conds.length} different conditions; a keyboard before key action engine 6 holds ${P.KA.CONDS} `
          + '(engine 6+ says how many). Checked when the keyboard is connected.');
      }
    }

    return {
      prepare,
      ops: {
        mode() {},              // read in prepare
        rule(o, at) { for (const s of o.slots) ruleOps.push({ slot: s, rule: o.rule, at }); },
        map(o, at) {
          const op = isObj(o.opts) ? o.opts : {};
          for (const k of Object.keys(op)) if (!['press', 'gap', 'alsoType'].includes(k)) err(at, `actionMap takes press, gap and alsoType, not "${k}"`);
          for (const s of o.slots) mapOpts.set(s, { ...mapOpts.get(s), ...op, at });
        },
        resetKeyActions() { replaceMaps = true; },
      },
      finish() { if (ruleOps.length || replaceMaps || [...mapOpts.keys()].length) buildMaps(); },
    };
  },
  order: { plan: 60, diff: 140, read: 110, write: 130 },
  diff(plan, d) {
    const ka = plan.keyActions;
    if (!ka) return;
    const { c, cur, state, T, add, was, problems } = d;
    const show = core.show;
    const curMaps = c.keyActions?.maps ?? null;
    const curModes = c.keyActions?.modes ?? state?.modes ?? null;
    const modes = ka.modes.filter((m) => !curModes || (curModes.find((y) => y.id === m.id)?.name ?? '') !== m.name);
    for (const m of modes) {
      const old = curModes?.find((y) => y.id === m.id)?.name;
      add('keyActions', `Mode ${m.id}: named "${m.name}"${curModes ? was(old ? `"${old}"` : 'unnamed') : ''}`);
    }
    // rules that type a string (kb.type): the text key Apply puts it in, as the driver picks it (the key that
    // already holds that text, else a free one from 63 down; after the script's own kb.text writes)
    const strings = [...new Set(ka.maps.flatMap((m) => m.rules).map((r) => r?.do?.text).filter((t) => typeof t === 'string'))];
    let textSlots = null;
    if (strings.length && c.allTexts) {
      const texts = [...c.allTexts];
      for (const t of plan.texts ?? []) texts[t.index] = t.text;
      try { textSlots = M.pickTextSlots(texts, strings); } catch (e) { problems.push(e.message); }
    }
    const withSlots = (spec) => ({ ...spec, rules: spec.rules.map((r) => (typeof r?.do?.text === 'string' ? { ...r, do: { ...r.do, text: textSlots?.get(r.do.text)?.slot ?? 0 } } : r)) });
    const textWhere = (t) => {
      const y = textSlots?.get(t);
      return !y ? 'Apply puts it in a free text key' : y.write ? `into text key ${y.slot}, free now` : `text key ${y.slot}, which already holds it`;
    };
    const norm = (spec) => { try { const p = KA.preview({ ...spec, key: undefined, slot: 0 }); return JSON.stringify([p.press, p.gap, p.alsoType, p.rules]); } catch { return null; } };
    const curBySlot = new Map((curMaps ?? []).map((m) => [m.slot, m]));
    const maps = [];
    for (const m of ka.maps) {
      const slot = T.byName.get(m.key.toLowerCase()).slot;
      const old = curBySlot.get(slot);
      const shown = withSlots(m);
      const typesText = m.rules.some((r) => typeof r?.do?.text === 'string');   // compared only once its text key is known
      if (old && (!typesText || textSlots) && norm(old) === norm(shown)) continue;
      maps.push({ ...m, slot });
      let summary;
      try { summary = KA.preview({ ...shown, key: undefined, slot: 0 }).summary; } catch { summary = M.summary(shown); }
      // one sentence per rule (+ the alsoType one): a typed string shows as itself, with its text key
      summary = summary.map((t, i) => {
        const tx = m.rules[i]?.do?.text;
        return typeof tx === 'string' ? t.replace(/type text key \d+/, `type ${show(tx)} (${textWhere(tx)})`) : t;
      });
      // the sentences are joined with " / ": no full stops inside or at the end
      add('keyActions', `Key map ${m.key}: ${summary.map((t) => t.replace(/\.$/, '')).join(' / ')}${cur && curMaps ? (old ? ' (replaces its map)' : ' (new)') : ''}`);
    }
    const planned = new Set(ka.maps.map((m) => T.byName.get(m.key.toLowerCase()).slot));
    const remove = ka.replace && curMaps ? curMaps.filter((m) => !planned.has(m.slot)).map((m) => m.slot) : [];
    for (const s of remove) add('keyActions', `Key map ${d.keyName(s)}: removed`);
    if (ka.replace && !curMaps) add('keyActions', 'Every other key action map on the keyboard: removed');
    if (curMaps) {
      const after = new Set([...curMaps.map((m) => m.slot).filter((s) => !remove.includes(s)), ...planned]);
      const entries = c.keyActions.entries ?? state?.entries ?? 16;
      if (after.size > entries) problems.push(`the key action table holds ${entries} keys; with the keyboard's other maps this would make ${after.size} (kb.resetKeyActions() removes the ones the script doesn't define)`);
    }
    if (!modes.length && !maps.length && !remove.length && !(ka.replace && !curMaps)) return;
    // rule `if.held` names -> slots (the board's live keymap may name keys differently)
    const slotRefs = (r) => {
      if (!r.if?.held) return r;
      return { ...r, if: { ...r.if, held: r.if.held.map((k) => (typeof k === 'string' ? T.byName.get(k.toLowerCase())?.slot ?? k : k)) } };
    };
    d.writes.keyActions = {
      ...(modes.length && { modes }),
      maps: maps.map(({ key, slot, ...spec }) => ({ slot, ...spec, rules: spec.rules.map((r) => slotRefs(r)) })),
      remove,
      ...(ka.replace && !curMaps && { replace: true }),
    };
  },
  read: async (k, plan, cur, r) => {
    if (plan.keyActions) cur.keyActions = { maps: await k.getKeyActions(), modes: r.state.modes, entries: r.state.entries };
    // rules that type a string: every text key, so check can say which one apply uses (a few seconds)
    if (plan.keyActions?.maps.some((m) => m.rules.some((y) => typeof y?.do?.text === 'string')) && typeof k.getTexts === 'function') cur.allTexts = await k.getTexts();
  },
  section: 'keyActions',
  write: async (k, w, x) => {
    if (!w.keyActions) return false;
    x.onStep('key action maps');
    const { modes, maps, remove } = w.keyActions;
    // the script text, kept with maps that live in the program (CAPS kaProgram) as their stored setup
    await k.setKeyActionsBatch({ maps, remove, ...(modes && { modes }) }, x.setupText ? { setupText: x.setupText } : {});
    return true;
  },
};

// engine 6: modes 4..32 keep their flash settings in the mode (kb.mode(name, { flash }), read in keyActions' prepare)
const modeFlash = {
  name: 'modeFlash',
  sections: ['modeFlash'],
  order: { diff: 120, write: 100 },
  diff(plan, d) {
    if (!plan.modeFlash) return;
    d.writes.modeFlash = plan.modeFlash;
    for (const { mode, ...f } of plan.modeFlash) d.add('options', `Mode ${mode} flash: ${Object.entries(f).map(([k, v]) => `${k} ${Array.isArray(v) ? core.toHex(v) : v}`).join(', ')}`);
  },
  section: 'options',
  write: async (k, w, x) => {
    if (!w.modeFlash) return false;
    for (const { mode, ...f } of w.modeFlash) { x.onStep(`mode ${mode} flash`); await k.setModeFlash(mode, f); }
    return true;
  },
};

module.exports = { calls: [keyActions, modeFlash] };
