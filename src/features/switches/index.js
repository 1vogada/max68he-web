// Per-key depth (every board): actuation, release, rapid trigger (+ continuous on the open firmware),
// RT sensitivities, bottom dead zone, and the advanced-key kind in the mode column. Built on the schema's
// per-key columns (protocol.js: one PerKeyColumns). Frozen front ends: POST /api/switches; MCP
// get_switches, set_switch, set_all_switches; CLI switches, set-switch.
const { defineFeature } = require('../../base/feature');
const P = require('./protocol');
const { SLOTS } = require('../../protocol/core');
const { MAX_ACTUATION_MM, SWITCH_LIMITS, STORED_LIMITS } = require('../../limits');

const { columns } = P;
const MM = ['actuation', 'release', 'rtPress', 'rtRelease', 'deadZone'];   // the mm columns a write sets
const KINDS = new Set(Object.values(P.KIND));

// First thing wrong in switch settings read back for the keys in `slots`, or null.
// `mode` is the mode column read a second time: an empty page reads as plain keys.
function switchReadProblem(sw, slots, mode) {
  for (const s of slots) {
    for (const [f, [lo, hi]] of Object.entries(STORED_LIMITS)) {
      if (!(sw[s][f] >= lo && sw[s][f] <= hi)) return `slot ${s} ${f} ${sw[s][f]} mm`;
    }
    if (!KINDS.has(sw[s].kind)) return `slot ${s} kind ${sw[s].kind}`;
    if ((mode[s] & P.KIND_MASK) !== sw[s].kind || ((mode[s] & P.MODE_RAPID_TRIGGER) !== 0) !== sw[s].rapidTrigger) {
      return `slot ${s} mode differs between two reads`;
    }
  }
  return null;
}

const methods = {
  // one raw column (counts), every slot
  async readColumn(subop) {
    return columns.read(this.t, subop);
  },

  // Per-slot switch settings in millimetres for the active profile:
  // { slot, actuation, release, rtPress, rtRelease, deadZone, rapidTrigger, continuousRt, kind }
  async getSwitches() {
    return columns.readRows(this.t, this.info.unitMm);
  },

  // Switch settings to write back: untouched slots go back as read, and a hall page
  // has no echo to check (a read during a save comes back empty). So every slot that
  // holds a key must read sane; one more read if not, else the write is refused.
  async _switchesForWrite() {
    for (let attempt = 1; ; attempt++) {
      const keys = (await this.listKeys()).map((k) => k.slot);
      const sw = await this.getSwitches();
      const bad = keys.length ? switchReadProblem(sw, keys, await this.readColumn(P.HALL.MODE)) : 'no keys in the keymap';
      if (!bad) return sw;
      if (attempt === 2) throw new Error(`switch settings read back wrong twice (${bad}); nothing written`);
    }
  },

  // Mode byte: advanced kind + rapid trigger (+ continuous RT on the open firmware only).
  _switchMode(kind, rapidTrigger, continuousRt) {
    return (kind & P.KIND_MASK) | (rapidTrigger ? P.MODE_RAPID_TRIGGER : 0)
      | (continuousRt && this.info.custom ? P.MODE_RT_CONTINUOUS : 0);
  },

  // Changes plain switch settings on one key. Keeps its advanced kind.
  // settings: { actuation, release, rapidTrigger, continuousRt, rtPress, rtRelease, deadZone } (mm)
  async setSwitch(slot, settings) {
    const cur = (await this._switchesForWrite())[slot];
    const next = { ...cur, ...settings };
    const u = this.info.unitMm;
    // untouched fields go back as the exact raw counts read, not clamped
    const wire = (id) => (settings[id] !== undefined ? columns.toWire(id, next[id], u) : Math.round(cur[id] / u));
    const cols = [[P.HALL.MODE, this._switchMode(cur.kind, next.rapidTrigger, next.continuousRt)],
      ...MM.map((id) => [columns.col(id).column, wire(id)])];
    await this.t.flash(cols.map(([sub, v], i) => columns.setOne(sub, slot, v, i === cols.length - 1)));
  },

  // Same plain settings on every slot, or only on `slots` when given.
  // One bulk flash write. Each key keeps its advanced kind.
  async setAllSwitches(settings, slots) {
    const cur = await this._switchesForWrite();
    const only = slots ? new Set(slots) : null;
    const changes = (k, id) => (!only || only.has(k.slot)) && settings[id] !== undefined;
    const pick = (k, id) => (changes(k, id) ? settings[id] : k[id]);
    const u = this.info.unitMm;
    const cols = [[P.HALL.MODE, cur.map((k) => this._switchMode(k.kind, pick(k, 'rapidTrigger'), pick(k, 'continuousRt')))],
      ...MM.map((id) => [columns.col(id).column,
        cur.map((k) => (changes(k, id) ? columns.toWire(id, settings[id], u) : Math.round(k[id] / u)))])];
    await this.t.flash(cols.flatMap(([sub, vals], i) => columns.setAll(sub, vals, i === cols.length - 1)));
  },

  // A different actuation per key ({ slot: mm }), one bulk flash write; every other slot and setting as read.
  async setActuations(bySlot) {
    const cur = await this._switchesForWrite();
    const u = this.info.unitMm;
    const vals = cur.map((k) => (bySlot[k.slot] !== undefined ? columns.toWire('actuation', bySlot[k.slot], u) : Math.round(k.actuation / u)));
    await this.t.flash(columns.setAll(columns.col('actuation').column, vals, true));
  },
};

// rows for keys that hold something: { key, ...switch settings }
async function switchRows(k, slot) {
  const [keys, sw] = [await k.listKeys(), await k.getSwitches()];
  return keys.filter((x) => slot === undefined || x.slot === slot).map((x) => ({ key: x.name, ...sw[x.slot] }));
}

// REST body -> settings (POST /api/switches)
function restSettings(body, httpError) {
  const s = {};
  for (const [f, [lo, hi]] of Object.entries(SWITCH_LIMITS)) {
    if (body[f] === undefined) continue;
    const v = Number(body[f]);
    if (!Number.isFinite(v) || v < lo || v > hi) throw httpError(400, `${f} must be ${lo}..${hi} mm`);
    s[f] = v;
  }
  if (body.rapidTrigger !== undefined) s.rapidTrigger = Boolean(body.rapidTrigger);
  if (body.continuousRt !== undefined) s.continuousRt = Boolean(body.continuousRt);
  if (!Object.keys(s).length) throw httpError(400, 'nothing to change');
  return s;
}

function slotList(slots, httpError) {
  if (slots === undefined) return undefined;
  if (!Array.isArray(slots) || !slots.length || slots.some((s) => !Number.isInteger(s) || s < 0 || s >= SLOTS)) {
    throw httpError(400, 'slots must be a non-empty array of 0..127');
  }
  return slots;
}

// CLI flags -> settings
const CLI_FLAGS = { actuation: 'actuation', release: 'release', rtPress: 'rt-press', rtRelease: 'rt-release', deadZone: 'dead' };
function cliSettings(f, num) {
  const s = {};
  for (const [id, flag] of Object.entries(CLI_FLAGS)) if (f[flag] !== undefined) s[id] = num(f[flag], flag);
  for (const [id, flag] of [['rapidTrigger', 'rt'], ['continuousRt', 'rt-continuous']]) {
    if (f[flag] === undefined) continue;
    if (!['on', 'off'].includes(f[flag])) throw new Error(`--${flag} is on or off`);
    s[id] = f[flag] === 'on';
  }
  if (!Object.keys(s).length) throw new Error('nothing to change');
  return s;
}

function printSwitches(rows) {
  console.log('slot key       actuate  release  RT   press  release  dead  kind');
  for (const r of rows) {
    const mm = (v) => v.toFixed(2).padStart(5);
    console.log(`${String(r.slot).padStart(4)} ${r.key.padEnd(9)} ${mm(r.actuation)}    ${mm(r.release)}   ${r.rapidTrigger ? 'on ' : 'off'} ${mm(r.rtPress)}  ${mm(r.rtRelease)}  ${mm(r.deadZone)}  ${r.kind}`);
  }
}

module.exports = defineFeature({
  id: 'switches',
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
  protocol: P,
  methods,
  routes: {
    'POST /api/switches': async (body, { keyboard, httpError }) => {
      const k = await keyboard();
      await k.setAllSwitches(restSettings(body, httpError), slotList(body.slots, httpError));
      return { switches: await k.getSwitches() };
    },
  },
  mcp: ({ z, WRITE_NOTE, resolveSlot }) => {
    const lim = (f) => z.number().min(SWITCH_LIMITS[f][0]).max(SWITCH_LIMITS[f][1]);   // same limits as the web API
    const key = z.union([z.string(), z.number().int()]);
    const shape = {
      actuation: lim('actuation').optional().describe(`actuation point in mm (0.1..${MAX_ACTUATION_MM})`),
      release: lim('release').optional().describe('release point in mm when rapid trigger is off'),
      rapidTrigger: z.boolean().optional(),
      continuousRt: z.boolean().optional().describe('open firmware: rapid trigger stays armed until the key is fully up'),
      rtPress: lim('rtPress').optional().describe('rapid trigger press sensitivity in mm (min 0.01)'),
      rtRelease: lim('rtRelease').optional().describe('rapid trigger release sensitivity in mm (min 0.01)'),
      deadZone: lim('deadZone').optional().describe('bottom dead zone in mm'),
    };
    return [{
      name: 'get_switches',
      description: 'Hall-effect settings in mm (actuation, release, rapid trigger, dead zone) for every key or one key.',
      input: { key: key.optional().describe('key name like "Q" or "Esc", or a slot number; omit for all') },
      run: async (k, { key: which }) => switchRows(k, which === undefined ? undefined : await resolveSlot(k, which)),
    }, {
      name: 'set_switch',
      description: `Change hall-effect settings on one key; unspecified fields keep their value. ${WRITE_NOTE}`,
      input: { key: key.describe('key name or slot'), ...shape },
      run: async (k, { key: which, ...settings }) => {
        const slot = await resolveSlot(k, which);
        if (!Object.keys(settings).length) throw new Error('nothing to change');
        await k.setSwitch(slot, settings);
        return switchRows(k, slot);
      },
    }, {
      name: 'set_all_switches',
      description: 'Apply the same hall-effect settings to many keys in one write: every key, only `keys`, '
        + `or every key except \`exceptKeys\`. Unspecified fields keep each key's value. ${WRITE_NOTE}`,
      input: {
        ...shape,
        keys: z.array(key).optional().describe('only these keys'),
        exceptKeys: z.array(key).optional().describe('every key but these'),
      },
      run: async (k, { keys, exceptKeys, ...settings }) => {
        if (!Object.keys(settings).length) throw new Error('nothing to change');
        if (keys && exceptKeys) throw new Error('give keys or exceptKeys, not both');
        const slots = keys ? await k.resolveSlots(keys) : exceptKeys ? await k.slotsExcept(exceptKeys) : undefined;
        await k.setAllSwitches(settings, slots);
        return switchRows(k);
      },
    }];
  },
  cli: [{
    name: 'switches',
    help: '  switches [key|slot]          actuation / release / rapid trigger (mm)',
    run: async (kb, rest, f, { out, resolveSlot }) => out(await switchRows(kb, rest[0] !== undefined ? await resolveSlot(rest[0]) : undefined), printSwitches),
  }, {
    name: 'set-switch',
    help: '  set-switch <key|slot|all> [--actuation mm] [--release mm] [--rt on|off]\n'
      + '             [--rt-press mm] [--rt-release mm] [--dead mm] [--rt-continuous on|off]\n'
      + '             [--except key,key,...]   (with "all": leave these keys alone)',
    run: async (kb, rest, f, { num, resolveSlot }) => {
      if (!rest[0] || rest[0].startsWith('--')) throw new Error('set-switch needs a key, slot or "all"');
      const s = cliSettings(f, num);
      if (rest[0] === 'all') {
        const except = typeof f.except === 'string' ? f.except.split(',') : [];
        await kb.setAllSwitches(s, except.length ? await kb.slotsExcept(except) : undefined);
        return printSwitches(await switchRows(kb));
      }
      const slot = await resolveSlot(rest[0]);
      await kb.setSwitch(slot, s);
      return printSwitches(await switchRows(kb, slot));
    },
  }],
});
