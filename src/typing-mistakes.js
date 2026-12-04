// Learn from typing mistakes (pure, no I/O): minitype sends every keystroke of a test ({ t, expected, typed });
// each mistake is matched against what the keys physically did around that moment (the press log of
// src/typing-learn.js: every press's curve, its rebounds, whether it bottomed out) to say why it happened.
// Depth alone says little (a typist who bottoms out presses every key to ~3.5 mm), so a cause needs the curve,
// the timing and the target text to agree (docs/learn-mistakes.md has the table):
//   miss    the wanted key was pressed at least half way to its actuation, not past it -> its actuation - STEP_MM
//   graze   the wanted key barely touched (under half its actuation): a typo, counted
//   ghost   a brush: a neighbour (same row, or one row up / down) typed while the wanted key was pressed, and the
//           neighbour's press stayed shallow (not bottomed, BRUSH_GAP_MM+ shallower, started with or after the
//           wanted one)                                              -> the neighbour's actuation + STEP_MM
//           a wrong key pressed fully (bottomed out, or as deep) is a typo, counted
//   late    a swap ("th" wanted, "ht" typed) where the first wanted key started moving first but crossed its
//           actuation later: its actuation is late for how it's pressed -> its actuation - STEP_MM
//   swap    any other swap: the fingers ran ahead, counted once for the pair, never nudges a key
//   double  one press typed twice (a run of exactly two, within DOUBLE_MS, unwanted). Only when ONE logged press
//           covers both keystrokes (a bounce); two presses are a double tap (a typo). A bounce is a suggestion:
//           the bounce guard, or (when a rebound at the bottom would re-trigger rapid trigger) rtRelease just
//           above that rebound. Only the user's accept changes anything
//   repeat  a repeated letter lost ("ll" wanted, one l typed): one press covers both and the finger came up a
//           little, less than rtRelease -> a suggestion: rtRelease just under that lift. No lift at all: a typo
//   slip    a finger next to the right one pressed its own key (the wanted key never moved): the wrong finger.
//           When those presses are clearly shallower than the key's real ones (a hesitant wrong finger), a
//           suggestion to set its actuation between the two; if they are as deep, counted only
//   typo    anything else, and anything with no travel data around it: only counted, for the patterns
// A key changes only after the same cause REPEAT times, by STEP_MM, at most MAX_OFFSET_MM either way. Evidence
// fades: every DECAY_HITS clean presses of a key take one case off each of its counts.
const { crossed } = require('./typing-learn');

const STEP_MM = 0.1;
const MAX_OFFSET_MM = 1.0;
const REPEAT = 3;
const BEFORE_MS = 250;           // a key is read a little after it was pressed: look this far back (not past the keystroke before)
const AFTER_MS = 50;
const DOUBLE_MS = 80;            // the same key typed again this soon, unwanted: a bounce
const FAST_MS = 120;             // a mistake made less than this after the previous keystroke counts as fast
const KEEP_ADJUSTED = 20;
const SLIP_MIN = 5;              // wrong-finger presses on a key before it can suggest anything
const SLIP_KEEP = 30;
const SLIP_GAP_MM = 0.3;         // the wrong-finger and real presses must be at least this far apart
const DECAY_HITS = 100;
const GRAZE_SHARE = 0.5;         // a miss reached at least this share of the key's actuation
const BRUSH_GAP_MM = 0.3;        // a brushed neighbour stayed at least this much shallower than the wanted key
const BRUSH_LEAD_MS = 30;        // ...and started no earlier than this before it
const LATE_MS = 15;              // a late swap: the first key started at least this much earlier
const BOUNCE_RISE_MM = 0.4;      // a bounce's rebound: smaller than this, with the key still past its actuation
const MIN_LIFT_MM = 0.05;        // a lost repeat: the finger came up at least this much
const RT_MAX_MM = 0.4;           // never suggest an rtRelease above this
const RUNS = ['missRun', 'ghostRun', 'doubleRun', 'lateRun', 'repeatRun'];

// the next-finger neighbours: the same row of the US layout, one key left or right
const ROWS = ['`1234567890-=', 'QWERTYUIOP[]\\', "ASDFGHJKL;'", 'ZXCVBNM,./'];
function neighbours(a, b) {
  for (const r of ROWS) {
    const i = r.indexOf(a), j = r.indexOf(b);
    if (a.length === 1 && b.length === 1 && i >= 0 && j >= 0) return Math.abs(i - j) === 1;
  }
  return false;
}
// brushing distance: next to it in the row, or one row up / down (the rows are staggered half a key)
function near(a, b) {
  if (neighbours(a, b)) return true;
  for (let r = 0; r + 1 < ROWS.length; r++) {
    for (const [x, y] of [[a, b], [b, a]]) {
      const i = ROWS[r].indexOf(x), j = ROWS[r + 1].indexOf(y);
      if (x.length === 1 && y.length === 1 && i >= 0 && j >= 0 && (j === i || j === i - 1)) return true;
    }
  }
  return false;
}
const quantile = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(q * (s.length - 1))]; };

// the key a character is typed on (US layout), as list_keys names it
const SHIFTED = { '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`' };
function keyNameOf(ch) {
  if (typeof ch !== 'string' || ch.length !== 1) return null;
  if (ch === ' ') return 'Space';
  if (/[a-z]/i.test(ch)) return ch.toUpperCase();
  return SHIFTED[ch] ?? ch;
}

const blank = () => ({ hits: 0, misses: 0, ghosts: 0, doubles: 0, slips: 0, swaps: 0, typos: 0, lateSwaps: 0, repeats: 0, doubleTaps: 0,
  missRun: 0, ghostRun: 0, doubleRun: 0, lateRun: 0, repeatRun: 0, clean: 0, slipPeaks: [], hitPeaks: [], bounceRises: [], lifts: [] });
const r2 = (x) => Math.round(x * 100) / 100;

class MistakeTracker {
  constructor() {
    this.keys = new Map();       // key name -> counters
    this.pairs = new Map();      // 'expected\u0000typed' -> count
    this.errors = 0;
    this.fastErrors = 0;
    this.offsets = new Map();    // slot -> mm added to the key's learnt actuation
    this.fingers = new Map();    // 'meant\u0000typed' -> wrong-finger count
    this.swaps = new Map();      // 'first\u0000second' (the order wanted) -> count
    this.mins = new Map();       // slot -> mm: the lowest actuation the user accepted for it (slips)
    this.suggestions = new Map();   // slot -> { key, slot, why: 'doubles', count }: waiting for the user (accept / dismiss)
    this.adjusted = [];          // the latest changes { key, why, changeMm? } and suggestions { key, why, suggested: true }
    this.nudges = [];            // every automatic nudge still in force { slot, key, mm, why }, oldest first (undo)
  }

  _k(name) {
    let k = this.keys.get(name);
    if (!k) this.keys.set(name, (k = blank()));
    return k;
  }

  _nudge(name, slot, mm, why) {
    const now = this.offsets.get(slot) ?? 0;
    const next = Math.max(-MAX_OFFSET_MM, Math.min(MAX_OFFSET_MM, Math.round((now + mm) * 100) / 100));
    if (next === now) return;
    this.offsets.set(slot, next);
    this.nudges.push({ slot, key: name, mm: r2(next - now), why });
    if (this.nudges.length > 200) this.nudges.shift();
    this._note({ key: name, why, changeMm: r2(next - now) });
  }

  // undo: one key's mistake changes (its nudges, its accepted wrong-finger depth, its evidence) -> true if it had any
  undoKey(slot, name) {
    const had = this.offsets.has(slot) || this.mins.has(slot);
    this.offsets.delete(slot);
    this.mins.delete(slot);
    this.nudges = this.nudges.filter((n) => n.slot !== slot);
    const k = name && this.keys.get(name);
    if (k) for (const r of RUNS) k[r] = 0;
    if (had) this._note({ key: name ?? String(slot), why: 'undo', undone: true });
    return had;
  }

  // undo the last automatic nudge -> it ({ slot, key, mm, why }), or null
  undoLast() {
    const n = this.nudges.pop();
    if (!n) return null;
    const v = r2((this.offsets.get(n.slot) ?? 0) - n.mm);
    if (Math.abs(v) < 1e-9) this.offsets.delete(n.slot); else this.offsets.set(n.slot, v);
    this._note({ key: n.key, why: n.why, undone: true, changeMm: -n.mm });
    return n;
  }

  _note(a) {
    this.adjusted.push(a);
    if (this.adjusted.length > KEEP_ADJUSTED) this.adjusted.shift();
  }

  // events: [{ t, expected, typed }] in typing order. ctx: { slotOf(keyName), presses(slot, from, to) ->
  // [{ t0, t1, peak, path?, rebounds?, bottomed? }], actuation(slot) -> mm, switch?(slot) -> { rtPress, rtRelease,
  // rapidTrigger } }
  addEvents(events, ctx) {
    let prev = this.prev ?? null;   // the keystroke before, across batches
    const list = [...events].sort((a, b) => a.t - b.t);
    for (let i = 0; i < list.length; i++) {
      const e = list[i], n = list[i + 1];
      const X = keyNameOf(e.typed), E = keyNameOf(e.expected);
      const gap = prev ? e.t - prev.t : Infinity;
      // the same key again this soon, unwanted. Exactly one extra is a bounce; a longer run is the key held down
      // (autorepeat) or spammed on purpose, so a double only counts once the run ends at two
      const again = Boolean(prev && X && prev.X === X && E !== X && gap < DOUBLE_MS);
      if (prev?.pending && !again) this._double(prev.X, prev.tFirst, prev.t, ctx);
      if (e.typed === '\b') { prev = null; continue; }
      if (!X) { prev = null; continue; }
      if (again) {
        prev = { t: e.t, X, tFirst: prev.tFirst ?? prev.t, pending: !prev.pending && !prev.held, held: Boolean(prev.pending || prev.held) };
        continue;
      }
      if (E === X) {
        const k = this._k(X);
        k.hits++;
        if (++k.clean >= DECAY_HITS) { k.clean = 0; for (const r of RUNS) k[r] = Math.max(0, k[r] - 1); }
        const p = this._deepest(ctx.slotOf(X), e, prev ? prev.t : -Infinity, ctx);   // how deep a real press of X goes
        if (p) { k.hitPeaks.push(p.peak); if (k.hitPeaks.length > SLIP_KEEP) k.hitPeaks.shift(); }
      } else if (n && E && X === keyNameOf(n.expected) && keyNameOf(n.typed) === E && X !== E) {
        this.errors++;                                   // the next keystroke is the other half: a swap
        if (gap < FAST_MS) this.fastErrors++;
        this._swap(E, X, e, n, prev ? prev.t : -Infinity, ctx);
        prev = { t: n.t, X: keyNameOf(n.typed), E: keyNameOf(n.expected) };
        i++;
        continue;
      } else {
        this.errors++;
        if (gap < FAST_MS) this.fastErrors++;
        if (E) this.pairs.set(`${E}\u0000${X}`, (this.pairs.get(`${E}\u0000${X}`) ?? 0) + 1);
        if (!(prev && E && prev.E === E && prev.X === E && this._lostRepeat(E, prev.t, e, ctx))) {
          this._classify(e, E, X, ctx, prev ? prev.t : -Infinity);
        }
      }
      prev = { t: e.t, X, E };
    }
    // a batch is a test: a run of two at its end counts now (held, so the next batch can't count it again)
    if (prev?.pending) { this._double(prev.X, prev.tFirst, prev.t, ctx); prev = { ...prev, pending: false, held: true }; }
    this.prev = prev;
  }

  _rt(slot, ctx) {
    const sw = slot === undefined ? null : ctx.switch?.(slot);
    return sw && Number.isFinite(sw.rtRelease) ? sw : null;
  }

  // X typed twice (a run of exactly two, at t1 and t2). One logged press of X covering both, with only a small
  // rebound past its actuation, is a bounce; two presses (or a big lift between) are the finger, a typo.
  // No travel data: it can't tell, counted as a typo
  _double(X, t1, t2, ctx) {
    const k = this._k(X);
    const s = ctx.slotOf(X);
    const ps = s === undefined ? [] : ctx.presses(s, t1 - BEFORE_MS, t2 + AFTER_MS).filter((p) => p.peak >= 0.5);
    if (!ps.length) { k.typos++; return; }
    const act = ctx.actuation(s);
    const covering = ps.filter((p) => p.t0 <= t1 && p.t1 >= t2 - AFTER_MS);
    const one = covering.length === 1 && !ps.some((p) => p !== covering[0] && p.t0 > t1 - AFTER_MS && p.t0 <= t2) ? covering[0] : null;
    const rebounds = (one?.rebounds ?? []).filter((r) => r.t >= t1 - AFTER_MS && r.t <= t2 + AFTER_MS);
    if (!one || rebounds.some((r) => r.rise >= BOUNCE_RISE_MM || one.peak - r.rise < act)) { k.doubleTaps++; k.typos++; return; }
    k.doubles++;
    const sw = this._rt(s, ctx);
    // the rebound that re-triggered rapid trigger (rise >= rtRelease, fall >= rtPress), if that's what it was
    const rt = sw && sw.rapidTrigger !== false
      ? rebounds.filter((r) => r.rise >= sw.rtRelease - 1e-9 && r.fall >= (sw.rtPress ?? 0) - 1e-9).reduce((m, r) => Math.max(m, r.rise), 0) : 0;
    if (rt) { k.bounceRises.push(rt); if (k.bounceRises.length > SLIP_KEEP) k.bounceRises.shift(); }
    if (++k.doubleRun < REPEAT) return;
    k.doubleRun = 0;
    const extra = {};
    if (k.bounceRises.length && sw) {
      const rise = Math.max(...k.bounceRises);
      const mm = Math.min(RT_MAX_MM, Math.ceil((rise + 0.02) * 100 - 1e-6) / 100);
      if (mm > sw.rtRelease + 1e-9) Object.assign(extra, { rtReleaseMm: mm, riseMm: rise, rtNowMm: sw.rtRelease });
    }
    if (!this.suggestions.has(s)) {
      this.suggestions.set(s, { key: X, slot: s, why: 'doubles', count: k.doubles, ...extra });
      this._note({ key: X, why: 'doubles', suggested: true });
    } else if (this.suggestions.get(s).why === 'doubles') Object.assign(this.suggestions.get(s), { count: k.doubles, ...extra });
  }

  // E wanted again right after E was typed, and something else came: did one press of E cover both? true if so
  // (handled here: a lost repeat, or a typo)
  _lostRepeat(E, prevT, e, ctx) {
    const s = ctx.slotOf(E);
    if (s === undefined) return false;
    const ps = ctx.presses(s, prevT - BEFORE_MS, e.t + AFTER_MS).filter((p) => p.peak >= 0.5);
    const one = ps.find((p) => p.t0 <= prevT && p.t1 >= e.t - BEFORE_MS);
    if (!one || ps.some((p) => p !== one && p.t0 > prevT)) return false;       // a second press of E: not this
    const k = this._k(E);
    const lift = (one.rebounds ?? []).filter((r) => r.t > prevT && r.t <= e.t + AFTER_MS).reduce((m, r) => Math.max(m, r.rise), 0);
    const sw = this._rt(s, ctx);
    if (lift < MIN_LIFT_MM || !sw || lift >= sw.rtRelease - 1e-9) { k.typos++; return true; }   // never came up, or RT should have seen it
    k.repeats++;
    k.lifts.push(lift);
    if (k.lifts.length > SLIP_KEEP) k.lifts.shift();
    if (++k.repeatRun < REPEAT || this.suggestions.has(s)) return true;
    k.repeatRun = 0;
    const low = Math.min(...k.lifts);
    const mm = Math.max(MIN_LIFT_MM, Math.floor(low * 0.8 * 100 + 1e-6) / 100);
    if (mm >= sw.rtRelease - 1e-9) return true;
    this.suggestions.set(s, { key: E, slot: s, why: 'repeats', count: k.repeats, rtReleaseMm: mm, liftMm: low, rtNowMm: sw.rtRelease });
    this._note({ key: E, why: 'repeats', suggested: true });
    return true;
  }

  // wanted E then X, typed X then E. E started moving first but crossed its actuation later: E is late, its
  // actuation shallower after REPEAT. Otherwise the fingers ran ahead: counted only
  _swap(E, X, e, n, prevT, ctx) {
    const kE = this._k(E);
    kE.swaps++;
    this.swaps.set(`${E}\u0000${X}`, (this.swaps.get(`${E}\u0000${X}`) ?? 0) + 1);
    const sE = ctx.slotOf(E), sX = ctx.slotOf(X);
    if (sE === undefined || sX === undefined) return;
    const from = Math.max(e.t - BEFORE_MS, prevT + 1), to = n.t + AFTER_MS;
    const first = (s) => ctx.presses(s, from, to).filter((p) => p.peak >= 0.5).sort((a, b) => a.t0 - b.t0)[0];
    const pE = first(sE), pX = first(sX);
    if (!pE || !pX || pE.t0 + LATE_MS > pX.t0) return;
    const cE = crossed(pE, ctx.actuation(sE)), cX = crossed(pX, ctx.actuation(sX));
    if (cE === null || cX === null || cE <= cX) return;
    kE.lateSwaps++;
    if (++kE.lateRun >= REPEAT) { kE.lateRun = 0; this._nudge(E, sE, -STEP_MM, 'late swaps'); }
  }

  // the deepest press of slot around keystroke e (a press that ended by the keystroke before belongs to it)
  _deepest(slot, e, prevT, ctx) {
    if (slot === undefined) return null;
    const from = Math.max(e.t - BEFORE_MS, prevT + 1);
    return ctx.presses(slot, from, e.t + AFTER_MS).reduce((m, p) => (!m || p.peak > m.peak ? p : m), null);
  }

  _classify(e, E, X, ctx, prevT) {
    const sE = E ? ctx.slotOf(E) : undefined, sX = ctx.slotOf(X);
    const pE = this._deepest(sE, e, prevT, ctx), pX = this._deepest(sX, e, prevT, ctx);
    if (pE && pE.peak < ctx.actuation(sE)) {
      const k = this._k(E);
      if (pE.peak < GRAZE_SHARE * ctx.actuation(sE)) { k.typos++; return; }      // a graze, not a try
      k.misses++;
      if (++k.missRun >= REPEAT) { k.missRun = 0; this._nudge(E, sE, -STEP_MM, 'misses'); }
    } else if (!pE && pX && E && neighbours(E, X)) {
      const k = this._k(X);
      k.slips++;
      k.slipPeaks.push(pX.peak);
      if (k.slipPeaks.length > SLIP_KEEP) k.slipPeaks.shift();
      this.fingers.set(`${E}\u0000${X}`, (this.fingers.get(`${E}\u0000${X}`) ?? 0) + 1);
      this._slipSuggest(X, sX, k, ctx);
    } else if (pE && pX && E && near(E, X) && !pX.bottomed && pX.peak <= pE.peak - BRUSH_GAP_MM && pX.t0 >= pE.t0 - BRUSH_LEAD_MS) {
      const k = this._k(X);                              // a brush: the neighbour went down with the wanted key, shallow
      k.ghosts++;
      if (++k.ghostRun >= REPEAT) { k.ghostRun = 0; this._nudge(X, sX, STEP_MM, 'ghosts'); }
    } else {
      this._k(E ?? X).typos++;                           // a wrong key pressed for real, or no data
    }
  }

  // the wrong-finger presses on X vs its real ones (ctx.realPeaks): far enough apart -> a suggestion
  _slipSuggest(X, slot, k, ctx) {
    if (slot === undefined || k.slipPeaks.length < SLIP_MIN || this.suggestions.has(slot)) return;
    const real = k.hitPeaks;                          // its presses when it was the right key
    if (real.length < SLIP_MIN) return;
    const slipHi = quantile(k.slipPeaks, 0.8), realLo = quantile(real, 0.1);
    k.separable = realLo - slipHi >= SLIP_GAP_MM;
    if (!k.separable) return;
    const mm = Math.round(((slipHi + realLo) / 2) * 100) / 100;
    if (mm <= ctx.actuation(slot) + 0.05) return;     // its actuation already stops them
    this.suggestions.set(slot, { key: X, slot, why: 'slips', count: k.slips, actuationMm: mm, slipMm: slipHi, normalMm: realLo });
    this._note({ key: X, why: 'slips', suggested: true });
  }

  patterns() {
    const bad = (k) => k.misses + k.ghosts + k.doubles + k.slips + (k.swaps ?? 0) + (k.repeats ?? 0) + k.typos;
    const keys = [...this.keys].map(([key, k]) => ({ key, hits: k.hits, misses: k.misses, ghosts: k.ghosts, doubles: k.doubles, slips: k.slips, swaps: k.swaps ?? 0,
      lateSwaps: k.lateSwaps ?? 0, repeats: k.repeats ?? 0, doubleTaps: k.doubleTaps ?? 0, typos: k.typos, ...(k.separable !== undefined && { slipsSeparable: k.separable }) }))
      .filter((k) => bad(k)).sort((a, b) => bad(b) - bad(a));
    const fingers = [...this.fingers].map(([p, count]) => { const [meant, typed] = p.split('\u0000'); return { meant, typed, count }; })
      .sort((a, b) => b.count - a.count).slice(0, 10);
    const pairs = [...this.pairs].map(([p, count]) => { const [expected, typed] = p.split('\u0000'); return { expected, typed, count }; })
      .sort((a, b) => b.count - a.count).slice(0, 10);
    const swaps = [...this.swaps].map(([p, count]) => { const [first, second] = p.split('\u0000'); return { first, second, count }; })
      .sort((a, b) => b.count - a.count).slice(0, 10);
    return { keys, pairs, fingers, swaps, fastErrorShare: this.errors ? Math.round((this.fastErrors / this.errors) * 100) / 100 : null,
      adjusted: [...this.adjusted].reverse(), suggestions: [...this.suggestions.values()] };
  }

  // the user answered a suggestion: it leaves the list (accept: the caller acts on it); -> it, or null
  answer(slot, accepted) {
    const s = this.suggestions.get(slot);
    if (!s) return null;
    this.suggestions.delete(slot);
    this._note({ key: s.key, why: s.why, [accepted ? 'accepted' : 'dismissed']: true });
    return s;
  }

  reset() { Object.assign(this, new MistakeTracker()); }

  toJSON() {
    return { keys: Object.fromEntries(this.keys), pairs: Object.fromEntries(this.pairs), errors: this.errors, fastErrors: this.fastErrors,
      offsets: Object.fromEntries(this.offsets), fingers: Object.fromEntries(this.fingers), swaps: Object.fromEntries(this.swaps), mins: Object.fromEntries(this.mins), suggestions: [...this.suggestions.values()], adjusted: this.adjusted, nudges: this.nudges };
  }

  static fromJSON(j) {
    const m = new MistakeTracker();
    if (!j) return m;
    for (const [k, v] of Object.entries(j.keys ?? {})) m.keys.set(k, { ...blank(), ...v });
    for (const [k, v] of Object.entries(j.pairs ?? {})) m.pairs.set(k, v);
    m.errors = j.errors ?? 0;
    m.fastErrors = j.fastErrors ?? 0;
    for (const [k, v] of Object.entries(j.offsets ?? {})) m.offsets.set(Number(k), v);
    for (const [k, v] of Object.entries(j.fingers ?? {})) m.fingers.set(k, v);
    for (const [k, v] of Object.entries(j.swaps ?? {})) m.swaps.set(k, v);
    for (const [k, v] of Object.entries(j.mins ?? {})) m.mins.set(Number(k), v);
    for (const s of j.suggestions ?? []) if (Number.isInteger(s?.slot)) m.suggestions.set(s.slot, s);
    m.adjusted = Array.isArray(j.adjusted) ? j.adjusted.slice(-KEEP_ADJUSTED) : [];
    m.nudges = Array.isArray(j.nudges) ? j.nudges.filter((n) => Number.isInteger(n?.slot) && Number.isFinite(n?.mm)) : [];
    return m;
  }
}

module.exports = { MistakeTracker, keyNameOf, near, STEP_MM, REPEAT, DECAY_HITS };
