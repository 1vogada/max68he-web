// Remap (every board): the keymap and its advanced-key sub-layers, the Fn layer per host OS, and on the
// open firmware the user layers 1..3 and Fn layers 2..4. Built on the schema tables 'keymap', 'fnKeymap',
// 'layers', 'fnLayers' (protocol.js). Frozen front ends: POST /api/remap, /api/remap/batch; MCP list_keys,
// get_fn_layer, get_layer, remap_key; CLI keys, fn-keys, remap, functions. Generated: /api/tables/layers | fnLayers.
const { defineFeature } = require('../../base/feature');
const P = require('./protocol');
const { KEY_GAP_MS } = require('../../hid');
const { checkProfile } = require('../../protocol/core');
const { parseKey, slotName, FUNCTIONS } = require('../../keys');

const { keymap, fnKeymap, layers, fnLayers } = P.tables;

const methods = {
  // 128 slots of [kind, a, b, c] for the active-profile layer (sublayer 0) or an advanced-key sub-layer.
  async getKeymap(profile, sublayer = 0) {
    return keymap.read(this.t, { profile: profile ?? await this.getProfile(), sublayer });
  },

  // Fn layer for one host OS layer: 128 slots of 4 bytes. All zero = the key falls through to the base layer.
  async getFnKeymap(profile, os = 'win') {
    const p = profile ?? await this.getProfile();
    checkProfile(p);
    return fnKeymap.read(this.t, { profile: p, os });
  },

  // Remaps one key. value: 4 bytes (see keys.parseKey). layer 'base' or 'fn'.
  // Returns the slot's value read back from the board.
  // sublayer (base only): 0 is the keymap; 1..3 hold advanced-key bindings.
  async setKey(slot, value, { layer = 'base', profile, os = 'win', sublayer = 0 } = {}) {
    const p = profile ?? await this.getProfile();
    if (layer === 'base') {
      await this.t.writeSetting(P.keymapSetOne(p, slot, value, sublayer), KEY_GAP_MS);
    if (value?.[0] === 9 || value?.[0] === 11) await this._ensureLibs?.();   // a macro / text key: its library goes on (VM 5)
      return (await this.getKeymap(p, sublayer))[slot];
    }
    if (layer === 'fn') {
      await this.t.writeSetting(P.fnSetOne(p, slot, value, os), KEY_GAP_MS);
    if (value?.[0] === 9 || value?.[0] === 11) await this._ensureLibs?.();   // a macro / text key: its library goes on (VM 5)
      return (await this.getFnKeymap(p, os))[slot];
    }
    throw new Error("layer is 'base' or 'fn'");
  },

  // Slots that hold a key, with their names: [{ slot, name, value }]
  async listKeys(profile) {
    const map = await this.getKeymap(profile);
    return map.map((value, slot) => ({ slot, name: slotName(value), value })).filter((k) => k.name);
  },

  // Key names or slot numbers -> slots. Throws on an unknown name.
  async resolveSlots(keys) {
    const known = await this.listKeys();
    return keys.map((key) => {
      if (Number.isInteger(key)) return key;
      if (/^\d+$/.test(key)) return Number(key);
      const hit = known.find((k) => k.name.toLowerCase() === String(key).trim().toLowerCase());
      if (!hit) throw new Error(`no key named ${key}`);
      return hit.slot;
    });
  },

  // Slots of every key except the given ones.
  async slotsExcept(keys) {
    const skip = new Set(await this.resolveSlots(keys));
    return (await this.listKeys()).map((k) => k.slot).filter((s) => !skip.has(s));
  },

  // ---- open firmware: user layers 1..3, Fn layers 2..4 (128 stock values; all zero = falls through)
  async getLayer(layer) {
    this._requireCustom();
    return layers.read(this.t, { layer });
  },

  async setLayerKey(layer, slot, value) {
    return this._setLayerKey(layers, layer, slot, value);
  },

  async getFnLayer(layer) {
    this._requireCustom();
    return fnLayers.read(this.t, { layer });
  },

  async setFnLayerKey(layer, slot, value) {
    return this._setLayerKey(fnLayers, layer, slot, value);
  },

  // read, change one slot, write every page, read back
  async _setLayerKey(table, layer, slot, value) {
    this._requireCustom();
    P.checkValue(value);
    const cur = await table.read(this.t, { layer });
    cur[slot] = value;
    await table.write(this.t, { layer: table.checkIndex(layer) }, cur);
    if (value?.[0] === 9 || value?.[0] === 11) await this._ensureLibs?.();   // a macro / text key: its library goes on (VM 5)
    return (await table.read(this.t, { layer }))[slot];
  },
};

// layer as POST /api/remap takes it: base, fn, fn2..fn4 (Fn layers), l1..l3 (user layers)
function layerOf(layer) {
  if (layer === undefined || layer === 'base' || layer === 'fn') return { kind: layer ?? 'base' };
  const fn = /^fn([234])$/.exec(layer);
  if (fn) return { kind: 'fnN', n: Number(fn[1]) };
  const user = /^l([123])$/.exec(layer);
  if (user) return { kind: 'user', n: Number(user[1]) };
  return null;
}

const MAX_KEYS = 128;

// POST /api/remap (one key) and /api/remap/batch (many keys on one layer: remap presets, and undoing them
// in one step). Every slot and value of a batch is checked before the first write, so a bad entry changes
// nothing; the writes then go one by one, paced by the transport like single remaps.
function remapRoutes({ keyboard, state, httpError, intIn, keyValue = require('../../web/validate').keyValue }) {
  async function canWrite(k, L) {
    if (L.kind === 'fnN' && !(await k.getCaps()).features.includes('fnLayers')) throw httpError(400, 'Fn layers 2-4 need a newer open firmware');
    if (L.kind === 'user' && !k.info.custom) throw httpError(400, 'layers need the open firmware');
  }
  async function writeKey(k, L, slot, v) {
    if (L.kind === 'fnN') return k.setFnLayerKey(L.n, slot, v);
    if (L.kind === 'user') return k.setLayerKey(L.n, slot, v);
    return k.setKey(slot, v, { layer: L.kind });
  }

  return {
    'POST /api/remap': async (body) => {
      const k = await keyboard();
      const slot = intIn(body.slot, 0, 127, 'slot');
      const L = layerOf(body.layer);
      const known = L && L.kind !== 'base' && L.kind !== 'fn';
      const at = known ? L : { kind: body.layer === 'fn' ? 'fn' : 'base' };   // anything else is the base layer
      await canWrite(k, at);
      const got = await writeKey(k, at, slot, keyValue(body.value));
      return { slot, layer: known ? body.layer : at.kind, name: slotName(got), state: await state() };
    },
    'POST /api/remap/batch': async (body) => {
      const L = layerOf(body.layer);
      if (!L) throw httpError(400, 'layer is base, fn, fn2..fn4 or l1..l3');
      if (!Array.isArray(body.keys) || !body.keys.length || body.keys.length > MAX_KEYS) throw httpError(400, `keys is a list of 1..${MAX_KEYS}`);
      const seen = new Set();
      const keys = body.keys.map((e, i) => {
        const slot = intIn(e?.slot, 0, 127, `keys[${i}].slot`);
        if (seen.has(slot)) throw httpError(400, `slot ${slot} is in the list twice`);
        seen.add(slot);
        let v;
        try { v = keyValue(e.value); } catch (err) { throw httpError(400, `keys[${i}]: ${err.message}`); }
        return { slot, v };
      });
      const k = await keyboard();
      await canWrite(k, L);
      const written = [];
      for (const { slot, v } of keys) written.push({ slot, name: slotName(await writeKey(k, L, slot, v)) });
      return { layer: body.layer ?? 'base', written, state: await state() };
    },
  };
}

// MCP layers: base / fn (stock), fn2..fn4 (open firmware 'fnLayers'), l1..l3 (open firmware user layers = key action modes 1..3)
const LAYERS = ['base', 'fn', 'fn2', 'fn3', 'fn4', 'l1', 'l2', 'l3'];
const OPEN_FW_LAYERS = 'Layers fn2..fn4 and l1..l3 need the open X68MAX firmware (refused on stock firmware).';
async function checkLayer(k, layer, OPEN_FW) {
  if (/^fn\d/.test(layer) && !(k.info.custom && (await k.getCaps()).features.includes('fnLayers'))) throw new Error(`Fn layers 2-4 need the open firmware with fnLayers. ${OPEN_FW}`);
  if (/^l\d/.test(layer) && !k.info.custom) throw new Error(`user layers need the open firmware. ${OPEN_FW}`);
}
const readLayer = (k, layer) => (layer === 'base' ? k.getKeymap() : layer === 'fn' ? k.getFnKeymap()
  : layer[0] === 'l' ? k.getLayer(Number(layer[1])) : k.getFnLayer(Number(layer[2])));
const writeLayer = (k, layer, slot, v) => (layer === 'base' || layer === 'fn' ? k.setKey(slot, v, { layer })
  : layer[0] === 'l' ? k.setLayerKey(Number(layer[1]), slot, v) : k.setFnLayerKey(Number(layer[2]), slot, v));

// Fn-layer rows that do something: { slot, key, fn }
async function fnRows(k, unnamed) {
  const names = Object.fromEntries((await k.listKeys()).map((x) => [x.slot, x.name]));
  return (await k.getFnKeymap()).map((v, slot) => ({ slot, key: names[slot] ?? unnamed(slot), fn: slotName(v) })).filter((x) => x.fn);
}

module.exports = defineFeature({
  id: 'keymap',
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
  protocol: P,
  methods,
  tables: [{ table: layers, mcp: false, cli: false }, { table: fnLayers, mcp: false, cli: false }],
  routes: Object.fromEntries(['POST /api/remap', 'POST /api/remap/batch'].map((r) => [r, (body, ctx) => remapRoutes(ctx)[r](body)])),
  mcp: ({ z, resolveSlot, OPEN_FW }) => [{
    name: 'list_keys',
    description: 'Keymap slots that hold a key in the active profile, with key names. Slots identify keys in other tools.',
    run: (k) => k.listKeys(),
  }, {
    name: 'get_fn_layer',
    description: 'Fn-layer mappings: what each key does while Fn is held (keys not listed fall through to their base function).',
    run: (k) => fnRows(k, () => null),
  }, {
    name: 'get_layer',
    description: 'What every key does on one layer (keys not listed are empty: on fn/fn2..fn4/l1..l3 they fall through to the layer below). '
      + 'Layers: base, fn (Fn held), fn2..fn4 (open firmware fnLayers; Fn+Home/Del/PgUp/PgDn picks one), l1..l3 (open firmware user '
      + `layers; on while key action mode 1..3 is on). ${OPEN_FW_LAYERS}`,
    input: { layer: z.enum(LAYERS) },
    run: async (k, { layer }) => {
      await checkLayer(k, layer, OPEN_FW);
      const names = Object.fromEntries((await k.listKeys()).map((x) => [x.slot, x.name]));
      return (await readLayer(k, layer)).map((v, slot) => ({ slot, key: names[slot] ?? null, does: slotName(v) })).filter((x) => x.does);
    },
  }, {
    name: 'remap_key',
    description: 'Remap keys on a layer (see get_layer for the layers). value examples: "A", "Esc", "Ctrl+C", '
      + '"Ctrl+Shift+Esc", "Macro2" or "Macro2:toggle"/"Macro2:hold", "Text3" (types text key 3, open firmware), "Disabled", '
      + `"raw:00002a00", or a named function: ${Object.keys(FUNCTIONS).join(', ')}. One key (key + value) or many (keys). Saved to the keyboard. `
      + OPEN_FW_LAYERS,
    input: {
      key: z.union([z.string(), z.number().int()]).optional().describe('key to change: name from list_keys or slot number'),
      value: z.string().optional().describe('what the key should do'),
      keys: z.array(z.object({ key: z.union([z.string(), z.number().int()]), value: z.string() })).max(128).optional().describe('several keys on the same layer'),
      layer: z.enum(LAYERS).optional().describe('default base'),
    },
    run: async (k, { key, value, keys, layer = 'base' }) => {
      const list = [...(keys ?? []), ...(key !== undefined ? [{ key, value }] : [])];
      if (!list.length || list.some((x) => x.value === undefined)) throw new Error('give key and value, or keys');
      await checkLayer(k, layer, OPEN_FW);
      const todo = [];
      for (const x of list) todo.push({ slot: await resolveSlot(k, x.key), v: parseKey(x.value) });   // all checked before the first write
      const out = [];
      for (const { slot, v } of todo) {
        const got = await writeLayer(k, layer, slot, v);
        out.push({ slot, layer, now: slotName(got) ?? (layer === 'base' ? 'disabled' : 'falls through') });
      }
      return out.length === 1 ? out[0] : out;
    },
  }],
  cli: [{
    name: 'keys',
    help: '  keys                         slots that hold a key, with names',
    run: async (kb, rest, f, { out }) => out(await kb.listKeys(), (ks) => ks.forEach((k) => console.log(`${String(k.slot).padStart(4)}  ${k.name}`))),
  }, {
    name: 'fn-keys',
    help: '  fn-keys                      Fn-layer mappings',
    run: async (kb, rest, f, { out }) => out(await fnRows(kb, (slot) => `slot${slot}`), (rows) => rows.forEach((r) => console.log(`Fn+${r.key.padEnd(8)} -> ${r.fn}`))),
  }, {
    name: 'remap',
    help: '  remap <key|slot> <value> [--fn] [--os win|mac]\n'
      + '                               value: A, Ctrl+C, VolumeUp, Macro2:toggle, Disabled, raw:xxxxxxxx',
    run: async (kb, rest, f, { resolveSlot }) => {
      if (rest.length < 2) throw new Error('remap needs a key and a value');
      const slot = await resolveSlot(rest[0]);
      const got = await kb.setKey(slot, parseKey(rest[1]), { layer: f.fn ? 'fn' : 'base', os: f.os || 'win' });
      return console.log(`${f.fn ? 'Fn+' : ''}${rest[0]} -> ${slotName(got) ?? (f.fn ? 'falls through' : 'disabled')}`);
    },
  }, {
    name: 'functions',
    help: '  functions                    named values remap accepts besides keys',
    keyboard: false,
    run: () => console.log(Object.keys(FUNCTIONS).join('\n')),
  }],
});
module.exports.remapRoutes = remapRoutes;
module.exports.layerOf = layerOf;
