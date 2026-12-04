// Learn as you type (pure, no I/O): watches each key's travel while the user types normally and works out an
// actuation per key from their real presses. src/web/typing-learn-routes.js feeds it the board's travel stream
// and writes what it learnt; minitype and the Learn page switch it on and off (POST /api/learn/typing).
//
// A press runs from past START_MM down to its deepest point and back above END_MM; presses shallower than
// MIN_PEAK_MM are brushes (a neighbour touched on the way) and don't count. Each key keeps its last KEEP
// presses. With minPresses of them, its actuation is percent % of a light press (the 10th percentile, so one
// odd graze doesn't drag it down), never under floorMm, rounded to 0.01 mm. Presses that bottom out (within
// BOTTOM_BAND_MM of the key's own bottom) say nothing about how light a press can be, so they don't count: a key
// pressed to the bottom every time learns nothing from depth, only from its mistakes (docs/learn-mistakes.md).
// Each press in the log keeps its curve (path, rebounds) so src/typing-mistakes.js can read it.
const START_MM = 0.3;
const END_MM = 0.15;
const MIN_PEAK_MM = 0.5;
const KEEP = 30;
const MAX_MM = 3.4;
const LOW_SHARE = 0.1;
const BOTTOM_BAND_MM = 0.3;      // a peak this close to the key's bottom bottomed out
const BOTTOM_MIN_MM = 2.5;       // a "bottom" shallower than this isn't one (consistently light presses)
const BOTTOM_MIN_PRESSES = 5;
const TURN_MM = 0.03;            // a change of direction smaller than this is noise
const PATH_MAX = 48;             // readings kept per press (thinned)

const LOG_MS = 3 * 60 * 1000;    // every press past START_MM (brushes too) with its time, for src/typing-mistakes.js

const DEFAULTS = { percent: 70, floorMm: 0.6, minPresses: 15, stepMm: 0.05 };

class TypingLearner {
  constructor(opts = {}) {
    this.opts = { ...DEFAULTS };
    this.configure(opts);
    // slot -> { down, peak, t0, samples: [mm], log: [{ t0, t1, peak, tPeak, path: [[t, mm]], rebounds: [{ t, rise, fall }] }] }
    this.keys = new Map();
  }

  // percent 30..95, floorMm 0.1..2 (others as given)
  configure({ percent, floorMm, minPresses, stepMm } = {}) {
    if (percent !== undefined) this.opts.percent = Math.min(95, Math.max(30, Math.round(Number(percent))));
    if (floorMm !== undefined) this.opts.floorMm = Math.min(2, Math.max(0.1, Number(floorMm)));
    if (minPresses !== undefined) this.opts.minPresses = Math.max(1, Math.round(Number(minPresses)));
    if (stepMm !== undefined) this.opts.stepMm = Math.max(0.01, Number(stepMm));
  }

  _key(slot) {
    let k = this.keys.get(slot);
    if (!k) this.keys.set(slot, (k = { down: false, peak: 0, t0: 0, samples: [], log: [] }));
    return k;
  }

  // one travel reading (the stream sends 0 mm on release); now = ms
  update(slot, mm, now = Date.now()) {
    const k = this._key(slot);
    if (!k.down) {
      if (mm > START_MM) Object.assign(k, { down: true, peak: mm, t0: now, tPeak: now, path: [[now, mm]], rebounds: [], dir: 1, ext: mm, turn: mm });
      return;
    }
    if (mm > k.peak) { k.peak = mm; k.tPeak = now; }
    k.path.push([now, mm]);
    if (k.path.length > PATH_MAX * 2) k.path = k.path.filter((p, i) => i % 2 === 0 || i === k.path.length - 1);
    // rebounds: going down (dir 1) ext is the deepest so far; going up (dir -1) the shallowest
    if (k.dir === 1) {
      if (mm > k.ext) k.ext = mm;
      else if (mm < k.ext - TURN_MM) { k.turn = k.ext; k.dir = -1; k.ext = mm; }
    } else if (mm < k.ext) k.ext = mm;
    else if (mm > k.ext + TURN_MM && mm >= END_MM) {
      const last = k.rebounds[k.rebounds.length - 1];
      if (last && last.fall === null) last.fall = r2(k.turn - last.top);
      k.rebounds.push({ t: now, rise: r2(k.turn - k.ext), top: k.ext, fall: null });
      k.dir = 1; k.ext = mm;
    }
    if (k.dir === 1 && k.rebounds.length) {
      const last = k.rebounds[k.rebounds.length - 1];
      if (last.fall === null || k.ext - last.top > last.fall) last.fall = r2(k.ext - last.top);
    }
    if (mm >= END_MM) return;
    k.down = false;
    const peak = r2(k.peak);
    const press = { t0: k.t0, t1: now, peak, tPeak: k.tPeak, path: thin(k.path),
      rebounds: k.rebounds.map(({ t, rise, fall }) => ({ t, rise, fall: fall ?? 0 })) };
    const bottom = this.bottom(slot);
    press.bottomed = bottom !== null && peak >= bottom - BOTTOM_BAND_MM;
    k.log.push(press);
    while (k.log.length && k.log[0].t1 < now - LOG_MS) k.log.shift();
    if (k.peak < MIN_PEAK_MM) return;
    k.samples.push(peak);
    if (k.samples.length > KEEP) k.samples.shift();
  }

  // the key's bottom (mm): the 90th percentile of its last presses, null until it has some deep ones
  bottom(slot) {
    const s = this.keys.get(slot)?.samples;
    if (!s || s.length < BOTTOM_MIN_PRESSES) return null;
    const b = [...s].sort((a, c) => a - c)[Math.floor(0.9 * (s.length - 1))];
    return b >= BOTTOM_MIN_MM ? b : null;
  }

  // the share of its kept presses that bottomed out (0..1), null with none
  bottomedShare(slot) {
    const s = this.keys.get(slot)?.samples, b = this.bottom(slot);
    if (!s?.length) return null;
    return b === null ? 0 : Math.round((s.filter((x) => x >= b - BOTTOM_BAND_MM).length / s.length) * 100) / 100;
  }

  presses(slot) { return this.keys.get(slot)?.samples.length ?? 0; }

  // the presses of `slot` that overlap from..to (ms), brushes too
  pressesNear(slot, from, to) { return (this.keys.get(slot)?.log ?? []).filter((p) => p.t1 >= from && p.t0 <= to); }

  lightest(slot) {
    const s = this.keys.get(slot)?.samples;
    return s?.length ? Math.min(...s) : null;
  }

  // the actuation it would set (mm), null until minPresses presses that didn't bottom out
  learnt(slot) {
    const all = this.keys.get(slot)?.samples;
    if (!all) return null;
    const b = this.bottom(slot);
    const s = b === null ? all : all.filter((x) => x < b - BOTTOM_BAND_MM);
    if (s.length < this.opts.minPresses) return null;
    const sorted = [...s].sort((a, c) => a - c);
    const low = sorted[Math.floor(LOW_SHARE * (sorted.length - 1))];
    const v = Math.round(low * this.opts.percent) / 100;
    return Math.min(MAX_MM, Math.max(this.opts.floorMm, v));
  }

  // { slot: mm } for the keys whose learnt value is stepMm or more from their actuation now ({ slot: mm })
  changes(current) {
    const out = {};
    for (const slot of this.keys.keys()) {
      const v = this.learnt(slot), now = current[slot];
      if (v !== null && now !== undefined && Math.abs(v - now) >= this.opts.stepMm - 1e-9) out[slot] = v;
    }
    return out;
  }

  reset() { this.keys.clear(); }

  toJSON() {
    return { opts: this.opts, samples: Object.fromEntries([...this.keys].filter(([, k]) => k.samples.length).map(([s, k]) => [s, k.samples])) };
  }

  static fromJSON(j) {
    const l = new TypingLearner(j?.opts ?? {});
    for (const [slot, samples] of Object.entries(j?.samples ?? {})) {
      if (Array.isArray(samples)) l._key(Number(slot)).samples = samples.filter(Number.isFinite).slice(-KEEP);
    }
    return l;
  }
}

const r2 = (x) => Math.round(x * 100) / 100;

// at most PATH_MAX readings, evenly picked, the first and the deepest kept
function thin(path) {
  if (path.length <= PATH_MAX) return path;
  const deep = path.reduce((m, p) => (p[1] > m[1] ? p : m));
  const step = (path.length - 1) / (PATH_MAX - 2);
  const out = [];
  for (let i = 0; i < PATH_MAX - 1; i++) out.push(path[Math.round(i * step)]);
  if (!out.includes(deep)) out.push(deep);
  return out.sort((a, b) => a[0] - b[0]);
}

// when a press first went past mm (ms), by its path; null if it never did
function crossed(press, mm) {
  const p = press?.path;
  if (!p?.length) return press && press.peak >= mm ? press.t0 : null;
  for (let i = 0; i < p.length; i++) {
    if (p[i][1] >= mm) {
      if (i === 0) return p[0][0];
      const [ta, a] = p[i - 1], [tb, b] = p[i];
      return Math.round(ta + ((mm - a) / (b - a)) * (tb - ta));
    }
  }
  return null;
}

module.exports = { crossed, BOTTOM_BAND_MM, TypingLearner, DEFAULTS, START_MM, END_MM, MIN_PEAK_MM, KEEP };
