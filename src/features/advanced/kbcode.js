// kbcode part: advanced keys: key.modTap() / toggle() / snapTap() / dks() / plain() -> plan.advanced,
// compared with getAdvancedKeys(), written clearing what was there first. Engine: src/kbcode-core.js.
const P = require('../../protocol');
const { parseKey, keyToMods } = require('../../keys');
const { SWITCH_LIMITS } = require('../../limits');
const core = require('../../kbcode-core');

function advText(a) {
  switch (a.kind) {
    case 'plain': return 'plain key (no snap tap, mod-tap, toggle or DKS)';
    case 'modtap': return `mod-tap: tap ${a.tap}, hold ${a.hold} (after ${a.holdMs} ms)`;
    case 'toggle': return `toggle ${a.key}${a.repeat ? ' (repeating)' : ''}`;
    case 'snap': return `snap tap with ${a.partnerKey}`;
    default: return a.levels ? `DKS, ${a.levels.length} level${a.levels.length > 1 ? 's' : ''} on ${a.keys.filter((k) => k !== 'none').join(', ')}`
      : `DKS ${core.fmtMm(a.firstPointMm)} / ${core.fmtMm(a.secondPointMm)} on ${a.bindings.map((b) => b.key).join(', ')}`;
  }
}

module.exports = { calls: [{
  name: 'advanced',
  sections: ['advanced'],
  api: function (H) {
    return {
      key: (each) => ({
        modTap(hold, tap, holdMs) { return each('advanced', { kind: 'modtap', hold: H.clone(hold), tap: H.clone(tap), holdMs: H.clone(holdMs) }); },
        toggle(key, opts) {
          const o = typeof key === 'object' && key !== null && !H.isGroup(key) ? key : opts;
          const k = o === key ? undefined : key;
          return each('advanced', { kind: 'toggle', key: H.clone(k), repeat: H.clone(o?.repeat) });
        },
        snapTap(other) { const o = H.lookup(other); return each('advanced', { kind: 'snap', partner: o.length === 1 ? o[0].slot : null }); },
        dks(def) { return each('advanced', { kind: 'dks', def: H.clone(def) }); },
        plain() { return each('advanced', { kind: 'plain' }); },
      }),
    };
  },
  keyOps: ['advanced'],
  plan(x) {
    const { show, isObj } = core;
    const advanced = new Map();        // slot -> entry
    const keyValue = (v, at, what) => {
      if (typeof v !== 'string' || !v.trim()) { x.err(at, `${what} is a key value like "A", "LShift" or "Ctrl+C", not ${show(v)}`); return null; }
      try { const b = parseKey(v); P.checkValue(b); return b; } catch (e) { x.err(at, `${what}: ${e.message}`); return null; }
    };
    // dks({ keys, levels: [{ depthMm, actions: [{ down, up } x4] }], gapMm }) (multi-level, open firmware 'dksLevels')
    // or dks({ firstPointMm, secondPointMm, bindings: [{ key, cells: [A, B, C, D] }] }) (stock 2-point)
    function parseDks(d, at) {
      if (!isObj(d)) { x.err(at, 'dks takes { keys, levels, gapMm? } or { firstPointMm, secondPointMm, bindings }'); return null; }
      if (d.levels !== undefined) {
        const bad = Object.keys(d).filter((k) => !['keys', 'levels', 'gapMm'].includes(k));
        if (bad.length) { x.err(at, `dks levels take keys, levels and gapMm, not "${bad[0]}"`); return null; }
        if (!x.needFeature(at, 'dksLevels', 'Multi-level DKS')) return null;
        if (!Array.isArray(d.keys) || !d.keys.length || d.keys.length > 4) { x.err(at, 'dks keys: 1..4 keys like ["W", "LShift"] ("none" = unbound)'); return null; }
        if (!Array.isArray(d.levels) || !d.levels.length) { x.err(at, `dks levels: 1..${P.DKS_MAX_LEVELS} levels`); return null; }
        try {
          const keys = d.keys.map((k) => keyToMods(String(k)));
          if (!keys.some((k) => k.mods || k.usage)) throw new Error('bind at least one key');
          const levels = d.levels.map((l) => ({ depthMm: l?.depthMm, actions: Array.isArray(l?.actions) ? l.actions : [] }));
          P.dksWritePacket(0, { keys, levels, gapMm: d.gapMm ?? 0.1 });
          return () => ({ kind: 'dks', keys: d.keys.map(String), levels, gapMm: d.gapMm ?? 0.1 });
        } catch (e) { x.err(at, `dks: ${e.message}`); return null; }
      }
      const bad = Object.keys(d).filter((k) => !['firstPointMm', 'secondPointMm', 'bindings'].includes(k));
      if (bad.length) { x.err(at, `dks takes firstPointMm, secondPointMm and bindings (or keys / levels / gapMm), not "${bad[0]}"`); return null; }
      const first = d.firstPointMm, second = d.secondPointMm, max = SWITCH_LIMITS.actuation[1];
      if (!(typeof first === 'number' && typeof second === 'number' && first >= 0.1 && second <= max && first < second)) {
        x.err(at, `dks points: 0.1 <= firstPointMm < secondPointMm <= ${max} mm`);
        return null;
      }
      if (!Array.isArray(d.bindings) || !d.bindings.length || d.bindings.length > 4) { x.err(at, 'dks bindings: 1..4 of { key, cells: [A, B, C, D] }'); return null; }
      for (const b of d.bindings) {
        if (!keyValue(b?.key, at, 'dks binding key')) return null;
        try { P.dksActionByte(b.cells); } catch (e) { x.err(at, `dks binding ${b.key}: ${e.message} (0 nothing, 1 tap, 2 press, 3 hold)`); return null; }
      }
      return () => ({ kind: 'dks', firstPointMm: first, secondPointMm: second, bindings: d.bindings.map((b) => ({ key: b.key, cells: [...b.cells] })) });
    }
    // advanced op -> (slot) => entry, or null
    function parseAdvanced(o, at) {
      switch (o.kind) {
        case 'plain': return () => ({ kind: 'plain' });
        case 'modtap': {
          const hold = keyValue(o.hold, at, 'modTap hold key'), tap = keyValue(o.tap, at, 'modTap tap key');
          const holdMs = o.holdMs ?? 200;
          if (!Number.isInteger(holdMs) || holdMs < 10 || holdMs > 2550) { x.err(at, `modTap hold time is 10..2550 ms, not ${show(holdMs)}`); return null; }
          if (!hold || !tap) return null;
          return () => ({ kind: 'modtap', hold: o.hold, tap: o.tap, holdMs });
        }
        case 'toggle': {
          if (o.repeat !== undefined && typeof o.repeat !== 'boolean') { x.err(at, 'toggle repeat is true or false'); return null; }
          if (o.key !== undefined && !keyValue(o.key, at, 'toggle key')) return null;
          return (slot) => ({ kind: 'toggle', key: o.key ?? x.keyName(slot), repeat: Boolean(o.repeat) });
        }
        case 'snap':
          if (!Number.isInteger(o.partner)) { x.err(at, 'snapTap takes the other key, like kb.key("A").snapTap("D")'); return null; }
          if (o.slots.includes(o.partner)) { x.err(at, 'snapTap needs two different keys'); return null; }
          if (o.slots.length !== 1) { x.err(at, 'snapTap pairs one key with one other key'); return null; }
          return () => ({ kind: 'snap', partner: o.partner, partnerKey: x.keyName(o.partner) });
        case 'dks': return parseDks(o.def, at);
        default: x.err(at, `unknown advanced key ${o.kind}`); return null;
      }
    }
    return {
      ops: {
        advanced(o, at) {
          const entry = parseAdvanced(o, at);
          if (entry) for (const s of o.slots) advanced.set(s, { slot: s, key: x.keyName(s), ...entry(s), at });
        },
      },
      finish() {
        if (!advanced.size) return;
        const remaps = x.share.remaps ?? new Map();
        x.plan.advanced = [];
        for (const [slot, a] of advanced) {
          const base = remaps.get(`base::${slot}`);
          if (base && ['modtap', 'toggle', 'dks'].includes(a.kind) && !a.levels) {
            x.err(a.at, `${x.keyName(slot)}: ${a.kind === 'modtap' ? 'modTap' : a.kind} sets the key's base mapping itself; drop its remap (line ${base.at.line})`);
          }
          if (a.kind === 'snap') {
            const p = advanced.get(a.partner);
            if (p && !(p.kind === 'snap' && p.partner === slot)) { x.err(a.at, `${x.keyName(slot)} snaps with ${x.keyName(a.partner)}, which is set to something else`); continue; }
            if (p && slot > a.partner) continue;   // the pair once
          }
          const { at, ...rest } = a;
          x.plan.advanced.push(rest);
        }
      },
    };
  },
  order: { plan: 40, diff: 60, read: 40, write: 50 },
  diff(plan, d) {
    if (!plan.advanced) return;
    const c = d.c;
    d.writes.advanced = [];
    const curAdv = new Map((c.advanced ?? []).map((a) => [a.slot, a]));
    const keyEq = (a, b) => { try { return parseKey(String(a)).join() === parseKey(String(b)).join(); } catch { return false; } };
    for (const a of plan.advanced) {
      const old = curAdv.get(a.slot) ?? (c.advanced ? { kind: 'normal' } : null);
      const kind = old?.kind === 'toggleRepeat' ? 'toggle' : old?.kind;
      let same = false;
      if (old) {
        if (a.kind === 'plain') same = kind === 'normal';
        else if (a.kind === 'modtap') same = kind === 'modtap' && old.holdMs === a.holdMs && keyEq(old.keys[0], a.hold) && keyEq(old.keys[1], a.tap);
        else if (a.kind === 'toggle') same = kind === 'toggle' && (old.kind === 'toggleRepeat') === a.repeat && keyEq(old.keys[0], a.key);
        else if (a.kind === 'snap') same = kind === 'snap' && old.partner === a.partner && curAdv.get(a.partner)?.partner === a.slot;
        else if (a.levels) {
          const mods = (k) => { try { const m = keyToMods(k); return `${m.mods}:${m.usage}`; } catch { return k; } };
          const pad = (l) => [...l, 'none', 'none', 'none', 'none'].slice(0, 4).map(mods).join();
          same = kind === 'dks' && Array.isArray(old.levels) && pad(old.keys) === pad(a.keys) && Math.abs(old.gapMm - a.gapMm) < 0.005
            && JSON.stringify(old.levels.map((l) => [Math.round(l.depthMm * 100), l.actions.map((x) => [x.down, x.up])]))
              === JSON.stringify(a.levels.map((l) => [Math.round(l.depthMm * 100), [0, 1, 2, 3].map((i) => [l.actions[i]?.down ?? 'none', l.actions[i]?.up ?? 'none'])]));
        } else {
          same = kind === 'dks' && old.firstPointMm === a.firstPointMm && old.secondPointMm === a.secondPointMm
            && a.bindings.every((b, i) => keyEq(old.keys[i], b.key) && old.cells[i].join() === b.cells.join());
        }
      }
      if (same) continue;
      const clearFirst = Boolean(old && kind !== 'normal' && a.kind !== 'plain' && (kind !== a.kind || a.kind === 'snap' || a.kind === 'dks'));
      // snap tap makes the partner a snap key too: whatever it was goes first
      const partner = a.kind === 'snap' && c.advanced ? curAdv.get(a.partner) : null;
      const clearPartner = Boolean(partner && partner.kind !== 'normal');
      d.writes.advanced.push({ ...a, ...(clearFirst && { clearFirst }), ...(clearPartner && { clearPartner }) });
      d.add('advanced', `${d.keyName(a.slot)}: ${advText(a)}${old ? d.was(old.kind === 'normal' ? 'a plain key' : old.kind) : ''}`);
    }
  },
  read: async (k, plan, cur, r) => { if (plan.advanced && r.perProfile) cur.advanced = await k.getAdvancedKeys(); },
  section: 'advanced',
  write: async (k, w, x) => {
    if (!w.advanced?.length) return false;
    for (const a of w.advanced) {
      x.onStep(`advanced key ${a.slot}`);
      if (a.clearFirst || a.kind === 'plain') await k.clearAdvanced(a.slot);
      if (a.clearPartner) await k.clearAdvanced(a.partner);
      if (a.kind === 'modtap') await k.setModTap(a.slot, parseKey(a.hold), parseKey(a.tap), a.holdMs);
      else if (a.kind === 'toggle') await k.setToggle(a.slot, parseKey(a.key), a.repeat);
      else if (a.kind === 'snap') await k.setSnap(a.slot, a.partner);
      else if (a.kind === 'dks' && a.levels) await k.setDksLevels(a.slot, { keys: a.keys, levels: a.levels, gapMm: a.gapMm });
      else if (a.kind === 'dks') {
        await k.setDks(a.slot, { firstPointMm: a.firstPointMm, secondPointMm: a.secondPointMm,
          bindings: a.bindings.map((b) => ({ key: parseKey(b.key), cells: b.cells })) });
      }
    }
    return true;
  },
}] };
