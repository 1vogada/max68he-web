// Switch types (open firmware, CAPS 'switchTypes', firmware switches.c): which switch sits in which key,
// so actuation / rapid trigger distances mean real millimetres on every switch. The keyboard holds a
// 2-bit type per key (0 = the stock switch) and up to three switch models; the models come from the
// preset library (presets.js) or are given by hand. Front ends: GET|POST /api/switch-types, MCP
// get_switch_types / set_switch_types, CLI switch-types / set-switch-type, kbcode
// kb.keys.<group>.switchType('…') (kbcode.js). Block: src/schema/switches.json "switchTypes".
const { defineFeature } = require('../../base/feature');
const P = require('./protocol');
const PR = require('./presets');

const bad = (m) => Object.assign(new Error(m), { status: 400 });
const NO_FW = 'switch types need a newer open firmware (feature "switchTypes")';

// a preset id, 'stock', or a model object -> { stock: true } | { model, preset }
function resolveChoice(v) {
  if (v === 'stock' || v === 0) return { stock: true, preset: PR.byId.stock };
  if (typeof v === 'string') {
    const p = PR.byId[v];
    if (!p) throw bad(`unknown switch "${v}" (${PR.PRESETS.map((x) => x.id).join(', ')}, or { fullMm, spanPct, shape, exponent })`);
    return { model: PR.model(p), preset: p };
  }
  if (v && typeof v === 'object') {
    const m = { fullMm: v.fullMm, spanPct: v.spanPct ?? 100, shape: v.shape ?? 'linear', exponent: v.exponent ?? 2 };
    P.checkModel(m, 0);
    return { model: m, preset: PR.presetOf(m) };
  }
  throw bad('a switch is a preset id, "stock", or { fullMm, spanPct, shape, exponent }');
}

// the current stored map + models and wanted per-slot choices -> the new map + models (or a refusal).
// Models already on the keyboard keep their type number; at most three besides the stock switch.
function plan(cur, wanted) {
  const want = cur.keys.map((t) => (t ? cur.types[t - 1] : null));       // slot -> model | null (stock)
  for (const [slot, c] of wanted) want[slot] = c.stock ? null : c.model;
  const models = cur.types.map((m) => (m && want.some((w) => w && PR.sameModel(w, m)) ? m : null));
  const keys = want.map((w) => {
    if (!w) return 0;
    let i = models.findIndex((m) => m && PR.sameModel(m, w));
    if (i < 0) {
      i = models.findIndex((m) => m === null);
      if (i < 0) {
        const names = [...new Set(want.filter(Boolean).map((m) => PR.presetOf(m)?.name ?? `custom ${m.fullMm} mm`))];
        throw bad(`at most 3 switch types besides the stock switch at once (asked for ${names.length}: ${names.join(', ')})`);
      }
      models[i] = w;
    }
    return i + 1;
  });
  return { keys, types: models };
}

function describeTypes(types) {
  return types.map((m, i) => (m ? { type: i + 1, preset: PR.presetOf(m)?.id ?? null, name: PR.presetOf(m)?.name ?? 'custom', ...m } : null)).filter(Boolean);
}

const methods = {
  async _requireSwitchTypes() {
    this._requireCustom();
    if (!(await this.getCaps()).features.includes('switchTypes')) throw bad(NO_FW);
  },
  // the stored block: { keys: 128 types (0 = stock), types: [model | null] x 3 }
  async readSwitchTypes() {
    await this._requireSwitchTypes();
    const r = await this.t.query(P.getPacket());
    if (!P.isReply(r)) throw bad(NO_FW);
    return P.decode(r);
  },
  // per key with a name: its switch; the types in use; the preset library
  async getSwitchTypes() {
    const raw = await this.readSwitchTypes();
    const names = await this.listKeys();
    const keys = names.map(({ slot, name }) => {
      const t = raw.keys[slot], m = t ? raw.types[t - 1] : null;
      return { key: name, slot, type: m ? t : 0, switch: m ? (PR.presetOf(m)?.id ?? 'custom') : 'stock' };
    });
    return { keys, types: describeTypes(raw.types), presets: PR.PRESETS };
  },
  // assign: { keyName | slot: presetId | 'stock' | model }; defaults: also set each key's actuation and
  // rapid trigger to the preset's suggestion. One write of the block (+ the switch settings when asked).
  async setSwitchTypes(assign, { defaults = false } = {}) {
    if (!assign || typeof assign !== 'object' || Array.isArray(assign) || !Object.keys(assign).length) throw bad('nothing to change: { key: switch }');
    const cur = await this.readSwitchTypes();
    const entries = Object.entries(assign);
    const slots = await this.resolveSlots(entries.map(([k]) => k));
    const wanted = entries.map(([, v], i) => [slots[i], resolveChoice(v)]);
    for (const [s] of wanted) if (!Number.isInteger(s) || s < 0 || s >= P.SLOTS) throw bad(`slot ${s} is not 0..127`);
    const next = plan(cur, wanted);
    const r = await this.t.query(P.setPacket(next));
    if (!P.isReply(r)) throw bad(NO_FW);
    if (defaults) {
      const groups = new Map();
      for (const [s, c] of wanted) {
        const d = c.preset?.defaults;
        if (!d) continue;
        const k = JSON.stringify(d);
        if (!groups.has(k)) groups.set(k, { d, slots: [] });
        groups.get(k).slots.push(s);
      }
      for (const { d, slots: ss } of groups.values()) await this.setAllSwitches(d, ss);
    }
    return this.getSwitchTypes();
  },
};

// REST / MCP body: { keys: { key: switch }, defaults? } or { key | keys: [..], switch }
function bodyAssign(body) {
  if (body.keys && typeof body.keys === 'object' && !Array.isArray(body.keys)) return body.keys;
  const list = Array.isArray(body.keys) ? body.keys : body.key !== undefined ? [body.key] : null;
  if (!list || body.switch === undefined) throw bad('give keys: { key: switch } or key / keys + switch');
  return Object.fromEntries(list.map((k) => [k, body.switch]));
}

const PRESET_LINE = PR.PRESETS.map((p) => `${p.id} (${p.fullMm} mm${p.shape !== 'linear' ? `, ${p.shape}` : ''})`).join(', ');

module.exports = defineFeature({
  id: 'switch-types',
  needs: ['switchTypes'],
  switchTypesProtocol: P,   // its packets stay out of src/protocol (as calibration's)
  methods,
  kbcode: { calls: require('./kbcode').calls },
  routes: {
    'GET /api/switch-types': async (body, { keyboard }) => (await keyboard()).getSwitchTypes(),
    'POST /api/switch-types': async (body, { keyboard }) => (await keyboard()).setSwitchTypes(bodyAssign(body ?? {}), { defaults: Boolean(body?.defaults) }),
  },
  mcp: ({ z, OPEN_FW, WRITE_NOTE }) => {
    const model = z.object({
      fullMm: z.number().min(1).max(6).describe('full travel in mm (1..6)'),
      spanPct: z.number().min(40).max(250).optional().describe('magnet strength: the reading at the bottom as % of the stock switch (40..250, default 100; used until the key is calibrated)'),
      shape: z.enum(PR.SHAPES).optional().describe('travel curve, reading -> travel (default linear)'),
      exponent: z.number().min(0.1).max(25.5).optional().describe('curve exponent for easeIn / easeOut / easeInOut / power (default 2)'),
    });
    return [{
      name: 'get_switch_types',
      description: 'Which switch is in each key (switch types) and the preset library: per key its switch (a preset id, "custom" or "stock"), '
        + 'the up to 3 non-stock switch models stored on the keyboard (full travel mm, magnet strength %, travel curve), and every preset '
        + 'with its published travel, sources and which values are estimates. Read only. ' + OPEN_FW,
      input: {},
      run: (k) => k.getSwitchTypes(),
    }, {
      name: 'set_switch_types',
      description: 'Tell the keyboard which switch is in which key, so actuation / rapid trigger mm are real millimetres for that switch '
        + `(e.g. 4.0 mm Lekker switches read 4.0 mm at the bottom instead of 3.5). Presets: ${PRESET_LINE}; "stock" = the original switch. `
        + 'At most 3 switch types besides stock at once. Calibrate the keys after fitting other switches. ' + WRITE_NOTE + ' ' + OPEN_FW,
      input: {
        keys: z.record(z.string(), z.union([z.string(), model])).describe('key name or slot number -> preset id, "stock", or a custom model'),
        defaults: z.boolean().optional().describe('also set those keys\' actuation and rapid trigger to the preset\'s suggestion (default false)'),
      },
      run: (k, { keys, defaults }) => k.setSwitchTypes(keys, { defaults }),
    }];
  },
  cli: [{
    name: 'switch-types',
    help: '  switch-types                 which switch is in each key (switch types) and the presets',
    run: async (kb, rest, f, { out }) => out(await kb.getSwitchTypes(), (v) => {
      for (const t of v.types) console.log(`type ${t.type}: ${t.name} ${t.fullMm} mm, magnet ${t.spanPct} %, ${t.shape}`);
      const other = v.keys.filter((x) => x.type);
      console.log(other.length ? other.map((x) => `${x.key}=${x.switch}`).join(' ') : 'every key: stock switch');
    }),
  }, {
    name: 'set-switch-type',
    help: '  set-switch-type <switch> <key>... [--defaults]   e.g. wooting-lekker-l60-v2 W A S D',
    run: async (kb, rest, f) => {
      const [sw, ...ks] = rest;
      if (!sw || !ks.length) throw new Error('usage: set-switch-type <switch> <key>...');
      await kb.setSwitchTypes(Object.fromEntries(ks.map((k) => [k, sw])), { defaults: Boolean(f.defaults) });
      console.log(`${ks.join(' ')}: ${sw}`);
    },
  }],
  _plan: plan,
  _resolveChoice: resolveChoice,
});
