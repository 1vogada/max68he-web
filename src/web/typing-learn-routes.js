// POST /api/learn/typing: learn as you type (src/typing-learn.js). While it is on, the board's travel stream
// runs (server.js ensureTravel) and every reading goes to the learner; every APPLY_MS the keys whose learnt
// actuation moved by stepMm or more get it, in one bulk flash write, without asking. On / off, the settings
// and every key's recent presses live in config/typing-learn.json, so learning carries on after a restart.
// minitype (its "keyboard learn" setting) and Switches > Learn switch it.
// Mistakes: minitype sends each test's keystrokes (action 'events'); src/typing-mistakes.js matches every mistake
// to what the keys did then and nudges the keys whose mistakes repeat (missed: types earlier; brushed neighbour:
// types later). Two kinds become suggestions (patterns.suggestions) the user answers (action 'accept' with its key;
// 'dismiss' drops it): a key that doubles (accept: it joins the bounce guard) and a key a neighbouring finger keeps
// pressing by mistake while those presses stay clearly shallower than its real ones (accept: its actuation goes
// between the two and never lower after that). A key's actuation = its learnt value (or
// the actuation it had when the first nudge came) + its nudges. Each mistake is read from the key's travel curve
// around it, not its depth alone (docs/learn-mistakes.md): a bounce or a lost repeated letter can also suggest the
// key's rapid-trigger release (accept 'doubles' with fix 'rt', or accept 'repeats'). 'undo' with a key puts back
// what the mistakes changed on it (nudges, accepted depth, rtRelease, bounce guard); without a key the last nudge.
//   body { action: 'status' | 'on' | 'off' | 'reset' | 'events' | 'accept' | 'dismiss' | 'undo', percent?: 30..95, floorMm?: 0.1..2,
//          key?: a suggestion's key name (accept / dismiss; undo), group?: 1 | 2 (accept: the bounce guard group, default 1),
//          fix?: 'rt' (accept a 'doubles' suggestion that has rtReleaseMm: its rtRelease instead of the bounce guard),
//          events?: [{ t: epoch ms, expected: char | null, typed: char ('' = backspace) }] (at most 2000) }
//   -> { on, percent, floorMm, minPresses, tunedKeys, learningKeys, lastApply, lastError,
//        keys: [{ key, slot, presses, actuationMm, learntMm }], patterns: { keys, pairs, fastErrorShare, adjusted, suggestions } }
const fs = require('fs');
const path = require('path');
const { TypingLearner } = require('../typing-learn');
const { MistakeTracker } = require('../typing-mistakes');

const FILE = path.join(__dirname, '..', '..', 'config', 'typing-learn.json');
const APPLY_MS = 60 * 1000;
const STREAM_CHECK_MS = 5 * 1000;
const ACTIONS = ['status', 'on', 'off', 'reset', 'events', 'accept', 'dismiss', 'undo'];
const MAX_EVENTS = 2000;
const GUARD = { windowMs: 40, depthCmm: 100 };   // an accepted key's guard group, when that group is off

function typingLearnRoutes({ keyboard, httpError, ensureTravel, maybeStopTravel = async () => {}, isFlashing, file = FILE }) {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  const learner = TypingLearner.fromJSON(saved.learner);
  let on = Boolean(saved.on);
  let lastApply = saved.lastApply ?? null;
  let lastError = null;
  let applying = false;
  const tuned = new Set(saved.tuned ?? []);   // slots it wrote at least once
  const mistakes = MistakeTracker.fromJSON(saved.mistakes);
  const anchors = new Map(Object.entries(saved.anchors ?? {}).map(([s, v]) => [Number(s), v]));   // slot -> mm before its first nudge
  const rtBefore = new Map(Object.entries(saved.rtBefore ?? {}).map(([s, v]) => [Number(s), v]));   // slot -> rtRelease before an accept
  const guarded = new Map(Object.entries(saved.guarded ?? {}).map(([s, v]) => [Number(s), v]));     // slot -> bounce guard group it was put in

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ on, lastApply, tuned: [...tuned], learner: learner.toJSON(), mistakes: mistakes.toJSON(),
        anchors: Object.fromEntries(anchors), rtBefore: Object.fromEntries(rtBefore), guarded: Object.fromEntries(guarded) }, null, 1));
    } catch { /* config folder read only: learning still runs this session */ }
  }

  async function stream() {
    if (!on || isFlashing()) return;
    try { await ensureTravel(); lastError = null; } catch (e) { lastError = e.message; }
  }

  async function apply() {
    if (!on || applying || isFlashing()) return;
    applying = true;
    try {
      const k = await keyboard();
      const keys = await k.listKeys(), sw = await k.getSwitches();
      const changes = {};
      for (const x of keys) {
        const v = target(x.slot, sw[x.slot].actuation);
        if (v !== null && Math.abs(v - sw[x.slot].actuation) >= learner.opts.stepMm - 1e-9) changes[x.slot] = v;
      }
      if (Object.keys(changes).length) {
        await written(k, changes);
        lastApply = new Date().toISOString();
      }
      lastError = null;
    } catch (e) {
      lastError = e.message;
    } finally {
      applying = false;
      save();
    }
  }

  // actuations written: tuned, and a key whose nudges are all gone again is back at its anchor (dropped)
  async function written(k, changes) {
    await k.setActuations(changes);
    for (const s of Object.keys(changes).map(Number)) {
      tuned.add(s);
      if (!(mistakes.offsets.get(s) ?? 0)) anchors.delete(s);
    }
  }

  // what a key's actuation should be: learnt (or its actuation before the first nudge) + the mistake nudges
  function target(slot, current) {
    const off = mistakes.offsets.get(slot) ?? 0;
    let base = learner.learnt(slot);
    if (base === null) {
      if (!off) return anchors.has(slot) ? anchors.get(slot) : null;   // nudges undone: back where it was
      if (!anchors.has(slot)) anchors.set(slot, current);
      base = anchors.get(slot);
    }
    const v = Math.round((base + off) * 100) / 100;
    return Math.min(3.4, Math.max(learner.opts.floorMm, mistakes.mins.get(slot) ?? 0, v));   // never under an accepted wrong-finger depth
  }

  // the user accepted a doubling key: it joins bounce guard group 1 or 2 (open firmware 'bounceGuard' / 'bounceGuard2');
  // a group that is off gets GUARD; the group's window and depth stay as they are otherwise
  async function answer(body, accepted) {
    const name = String(body.key ?? '');
    const s = mistakes.patterns().suggestions.find((x) => x.key.toLowerCase() === name.toLowerCase());
    if (!s) throw httpError(404, `no suggestion for ${name || 'that key'}`);
    if (!accepted) { mistakes.answer(s.slot, false); return; }
    if (s.why === 'repeats' || (s.why === 'doubles' && body.fix === 'rt')) {   // its rapid-trigger release
      if (!Number.isFinite(s.rtReleaseMm)) throw httpError(400, `no rapid-trigger change suggested for ${s.key}`);
      const k = await keyboard();
      const sw = await k.getSwitches();
      if (!rtBefore.has(s.slot)) rtBefore.set(s.slot, sw[s.slot].rtRelease);
      await k.setSwitch(s.slot, { rtRelease: s.rtReleaseMm });
      mistakes.answer(s.slot, true);
      return;
    }
    if (body.fix !== undefined && body.fix !== 'guard') throw httpError(400, "fix is 'rt' or 'guard'");
    if (s.why === 'slips') {                 // its actuation goes to the suggested depth and stays at least there
      const k = await keyboard();
      await k.setActuations({ [s.slot]: s.actuationMm });
      mistakes.mins.set(s.slot, s.actuationMm);
      mistakes.answer(s.slot, true);
      return;
    }
    const group = Number(body.group ?? 1);
    if (group !== 1 && group !== 2) throw httpError(400, 'group is 1 or 2');
    const k = await keyboard();
    const feature = group === 2 ? 'bounceGuard2' : 'bounceGuard';
    if (!(await k.getCaps()).features.includes(feature)) throw httpError(400, `this firmware has no bounce guard${group === 2 ? ' group 2' : ''}`);
    const get = group === 2 ? 'getBounceGuard2' : 'getBounceGuard', set = group === 2 ? 'setBounceGuard2' : 'setBounceGuard';
    const g = await k[get]();
    const bits = [...g.keys];
    const was = (bits[s.slot >> 3] >> (s.slot & 7)) & 1;
    bits[s.slot >> 3] |= 1 << (s.slot & 7);
    await k[set]({ keys: bits, ...(g.windowMs ? {} : GUARD) });
    if (!was) guarded.set(s.slot, group);
    mistakes.answer(s.slot, true);
  }

  // undo: with a key, everything the mistakes changed on it; without, the last automatic nudge. Written at once
  async function undo(body) {
    const k = await keyboard();
    if (body.key === undefined) {
      const n = mistakes.undoLast();
      if (!n) throw httpError(404, 'nothing to undo');
      return putBack(k, n.slot);
    }
    const x = (await k.listKeys()).find((y) => y.name.toLowerCase() === String(body.key).toLowerCase());
    if (!x) throw httpError(404, `no key ${body.key}`);
    const had = mistakes.undoKey(x.slot, x.name);
    if (!had && !rtBefore.has(x.slot) && !guarded.has(x.slot) && !anchors.has(x.slot)) throw httpError(404, `nothing to undo on ${x.name}`);
    if (rtBefore.has(x.slot)) { await k.setSwitch(x.slot, { rtRelease: rtBefore.get(x.slot) }); rtBefore.delete(x.slot); }
    if (guarded.has(x.slot)) {
      const g2 = guarded.get(x.slot) === 2;
      const g = await k[g2 ? 'getBounceGuard2' : 'getBounceGuard']();
      const bits = [...g.keys];
      bits[x.slot >> 3] &= ~(1 << (x.slot & 7));
      await k[g2 ? 'setBounceGuard2' : 'setBounceGuard']({ keys: bits });
      guarded.delete(x.slot);
    }
    return putBack(k, x.slot);
  }

  // a key's actuation to what it should be now (after an undo)
  async function putBack(k, slot) {
    const sw = await k.getSwitches();
    const v = target(slot, sw[slot].actuation);
    if (v !== null && Math.abs(v - sw[slot].actuation) >= 0.005) await written(k, { [slot]: v });
    else if (!(mistakes.offsets.get(slot) ?? 0)) anchors.delete(slot);
  }

  async function events(list) {
    if (!Array.isArray(list) || list.length > MAX_EVENTS) throw httpError(400, `events: a list of at most ${MAX_EVENTS}`);
    const ok = list.filter((e) => e && Number.isFinite(Number(e.t)) && typeof e.typed === 'string')
      .map((e) => ({ t: Number(e.t), typed: e.typed, expected: typeof e.expected === 'string' ? e.expected : null }));
    const k = await keyboard();
    const keys = await k.listKeys(), sw = await k.getSwitches();
    const slots = new Map(keys.map((x) => [x.name, x.slot]));
    mistakes.addEvents(ok, { slotOf: (name) => slots.get(name), presses: (s, a, b) => learner.pressesNear(s, a, b),
      actuation: (s) => sw[s].actuation, switch: (s) => sw[s] });
  }

  // the timers run only in a server that listens (server.js), never when a test merely loads it
  let started = false;
  function start() {
    if (started) return;
    started = true;
    setInterval(stream, STREAM_CHECK_MS).unref();
    setInterval(apply, APPLY_MS).unref();
    if (on) setTimeout(stream, 1000).unref();
  }

  async function status() {
    const out = { on, ...learner.opts, tunedKeys: tuned.size, learningKeys: 0, lastApply, lastError, keys: [], patterns: mistakes.patterns() };
    try {
      const k = await keyboard();
      const keys = await k.listKeys(), sw = await k.getSwitches();
      out.keys = keys.map((x) => ({ key: x.name, slot: x.slot, presses: learner.presses(x.slot),
        actuationMm: sw[x.slot].actuation, learntMm: learner.learnt(x.slot), bottomedShare: learner.bottomedShare(x.slot) }));
      out.learningKeys = out.keys.filter((x) => x.presses > 0).length;
    } catch (e) {
      out.lastError = e.message;
    }
    return out;
  }

  return {
    // every travel reading of the board (server.js)
    update(slot, mm, now) { if (on) learner.update(slot, mm, now); },
    get on() { return on; },
    apply,   // one apply round now (tests; the timer runs it every APPLY_MS)
    start,
    routes: {
      'POST /api/learn/typing': async (body) => {
        const action = String(body.action ?? 'status');
        if (!ACTIONS.includes(action)) throw httpError(400, `action is ${ACTIONS.join(', ')}`);
        const num = (name, lo, hi) => {
          if (body[name] === undefined) return undefined;
          const v = Number(body[name]);
          if (!Number.isFinite(v) || v < lo || v > hi) throw httpError(400, `${name} must be ${lo}..${hi}`);
          return v;
        };
        learner.configure({ percent: num('percent', 30, 95), floorMm: num('floorMm', 0.1, 2) });
        if (action === 'on') on = true;
        if (action === 'off') on = false;
        if (action === 'reset') { learner.reset(); mistakes.reset(); anchors.clear(); tuned.clear(); rtBefore.clear(); guarded.clear(); lastApply = null; }
        if (action === 'events') { if (!on) throw httpError(409, 'learn as you type is off'); await events(body.events); }
        if (action === 'accept' || action === 'dismiss') { await answer(body, action === 'accept'); save(); }
        if (action === 'undo') { await undo(body); save(); }
        if (action !== 'status' || body.percent !== undefined || body.floorMm !== undefined) save();
        if (action === 'on') { start(); await stream(); }
        if (action === 'off') await maybeStopTravel().catch(() => {});
        return status();
      },
    },
  };
}

module.exports = { typingLearnRoutes };
