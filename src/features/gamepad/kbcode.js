// kbcode part: the on-board gamepad: kb.gamepad (rule actions button / axis / axisDepth, settings(), bind()); kb.gamepadMode({ output }) (the USB gamepad mode, a settings call)
// and key.bindGamepad(target) -> plan.gamepad { settings, bindings }. Engine: src/kbcode-core.js.
const P = require('../../protocol');
const core = require('../../kbcode-core');

// kb.gamepadMode({ output: 'hid' | 'xinput' | 'off' }): the USB gamepad mode (caps 'xinput'), on its own so
// a script can switch the mode without restating the gamepad settings
const gamepadModeCall = {
  name: 'gamepadMode', label: 'USB gamepad mode', needs: 'xinput', open: true,
  check(v) {
    for (const k of Object.keys(v)) if (k !== 'output') throw new Error(`unknown USB gamepad mode setting "${k}" (output)`);
    if (v.output !== undefined && !P.GAMEPAD_OUTPUTS.includes(v.output)) {
      throw new Error(`output is ${P.GAMEPAD_OUTPUTS.join(', ')}, not ${JSON.stringify(v.output)}`);
    }
    return v.output === undefined ? {} : { output: v.output };
  },
  read: async (k) => ({ output: (await k.getBoardGamepad()).output }),
  write: (k, w) => k.setBoardGamepad({ output: w.output }),
};

module.exports = { calls: [{
  name: 'gamepad',
  sections: ['gamepad'],
  api: function (H) {
    const gamepad = H.freeze({
      button: (b) => H.freeze({ gamepad: H.clone(b) }),
      axis: (axis, percent) => H.freeze({ axis: H.clone(axis), percent: H.clone(percent) }),
      axisDepth: (axis, from, to) => H.freeze({ axis: H.clone(axis), from: H.clone(from), to: H.clone(to) }),
      settings(s) { H.rec('gamepad', { settings: H.clone(s) ?? {} }); return gamepad; },
      bind(key, target) { const l = H.keyList([key]); if (l.length) H.rec('bind', { slots: H.slotsOf(l), target: H.clone(target) }); return gamepad; },
    });
    return {
      kb: { gamepad },
      // on-board gamepad binding (null unbinds)
      key: (each) => ({ bindGamepad(target) { return each('bind', { target: H.clone(target) }); } }),
    };
  },
  keyOps: ['bind'],
  plan(x) {
    const { show, isObj } = core;
    const bindings = new Map();        // slot -> target | null
    function parseGamepad(s, at) {
      if (!isObj(s)) { x.err(at, 'gamepad settings are an object'); return null; }
      const out = {};
      const bool = ['enabled', 'keysStopTyping', 'square', 'snappy'];
      const mm = ['deadzoneMm', 'fullMm', 'buttonMm'];
      for (const [k, v] of Object.entries(s)) {
        if (bool.includes(k)) { if (typeof v !== 'boolean') x.err(at, `${k} is true or false`); else out[k] = v; } else if (mm.includes(k)) {
          if (typeof v !== 'number' || v < 0 || v > 4) x.err(at, `${k} is 0..4 mm, not ${show(v)}`); else out[k] = v;
        } else if (k === 'curve') {
          if (!P.GAMEPAD_CURVES.includes(v)) x.err(at, `curve is ${P.GAMEPAD_CURVES.join(', ')}`); else out.curve = v;
        } else if (k === 'mouseSpeed') {
          if (!Number.isInteger(v) || v < 20 || v > 5100) x.err(at, 'mouseSpeed is 20..5100 px/s'); else out.mouseSpeed = v;
        } else if (k === 'antiDeadzone') {
          if (typeof v !== 'number' || v < 0 || v > 100) x.err(at, 'antiDeadzone is 0..100 %'); else out.antiDeadzone = v;
        } else if (k === 'diagonalDeg') {
          if (!(v === 0 || (typeof v === 'number' && v >= 10 && v <= 80))) x.err(at, 'diagonalDeg is 0 (off) or 10..80'); else out.diagonalDeg = v;
        } else if (k === 'points') {
          if (!Array.isArray(v) || v.length !== 4 || !v.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number' && n >= 0 && n <= 255))) {
            x.err(at, 'points are 4 x [x, y] within 0..255');
          } else out.points = v;
        } else x.err(at, `unknown gamepad setting "${k}" (enabled, keysStopTyping, curve, deadzoneMm, fullMm, buttonMm, mouseSpeed, antiDeadzone, square, snappy, diagonalDeg, points)`);
      }
      if (out.deadzoneMm !== undefined && out.fullMm !== undefined && !(out.deadzoneMm < out.fullMm)) x.err(at, 'deadzoneMm must be below fullMm');
      const plus = out.curve === 'custom' || out.antiDeadzone || out.square || out.snappy || out.diagonalDeg;
      if (plus && x.known && !x.has('gamepadPlus')) x.err(at, 'the custom curve, anti-deadzone, square output, snappy joystick and diagonal angle need a newer open firmware ("gamepadPlus")');
      return out;
    }
    return {
      ops: {
        bind(o, at) {
          if (!x.needFeature(at, 'gamepad', 'The on-board gamepad')) return;
          const t = o.target === null ? null : typeof o.target === 'string' ? o.target.trim().toLowerCase() : undefined;
          if (t === undefined || (t !== null && !P.GAMEPAD_TARGETS.includes(t))) { x.err(at, `gamepad target is one of ${P.GAMEPAD_TARGETS.join(', ')} (or null to unbind), not ${show(o.target)}`); return; }
          for (const s of o.slots) bindings.set(s, t);
        },
        gamepad(o, at) {
          if (!x.needFeature(at, 'gamepad', 'The on-board gamepad')) return;
          const g = parseGamepad(o.settings, at);
          if (g) x.plan.gamepad = { ...x.plan.gamepad, settings: { ...x.plan.gamepad?.settings, ...g } };
        },
      },
      finish() {
        if (bindings.size) x.plan.gamepad = { ...x.plan.gamepad, bindings: [...bindings].map(([slot, target]) => ({ key: x.keyName(slot), slot, target })) };
      },
    };
  },
  order: { plan: 50, diff: 130, read: 80, write: 120 },
  diff(plan, d) {
    if (!plan.gamepad) return;
    const c = d.c;
    const g = {};
    if (plan.gamepad.settings) { const o = d.fields('gamepad', 'Gamepad', plan.gamepad.settings, c.gamepad); if (o) Object.assign(g, o); }
    if (plan.gamepad.bindings) {
      const now = new Map((c.gamepad?.bindings ?? []).map((b) => [b.slot, b.target]));
      const next = new Map(now);
      const changed = [];
      for (const b of plan.gamepad.bindings) {
        if ((now.get(b.slot) ?? null) === b.target) continue;
        changed.push(b);
        if (b.target === null) next.delete(b.slot); else next.set(b.slot, b.target);
      }
      if (changed.length) {
        g.bindings = [...next].map(([slot, target]) => ({ slot, target }));
        for (const b of changed) d.add('gamepad', `${b.key}: gamepad ${b.target ?? 'unbound'}${d.cur ? d.was(now.get(b.slot) ?? 'unbound') : ''}`);
      }
    }
    if (Object.keys(g).length) d.writes.gamepad = g;
  },
  read: async (k, plan, cur) => { if (plan.gamepad) cur.gamepad = await k.getBoardGamepad(); },
  section: 'gamepad',
  write: async (k, w, x) => {
    if (!w.gamepad) return false;
    x.onStep('gamepad');
    await k.setBoardGamepad(w.gamepad);
    return true;
  },
}, gamepadModeCall] };
