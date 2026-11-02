// Lighting layers (open firmware, CAPS 'ledLayers'): up to three effects stacked over the lighting effect
// (layer 1), each with its own speed, brightness, colour, keys, blend and opacity, drawn and stored on the
// keyboard. Two schema blocks (src/schema/firmware.json): 'ledLayers' (0xFE 23 / 24: on / off, then per
// layer flags, blend, opacity, effect, speed, brightness, colour) and 'ledLayerKeys' (0xFE 25 / 26: per
// layer one bit per stock slot). Both through SettingsBlock; this file only maps them to one JSON shape:
//
//   { enabled, layers: [{ layer: 2..4, on, effect, mode, speed 0..4, brightness 0..4, color '#rrggbb',
//     rainbow, direction 0..3, blend over|add|multiply|max, opacity 0..100 (%), keys: 'all' | [names] }] }
//
// Old firmware answers 0xFE 23..26 with the options reply, so every read checks the CAPS bit (word 5) first and the
// reply's length byte [2] (28 / 48) after.
const { SettingsBlock } = require('../../base/settings-block');
const schema = require('../../schema');
const { OPEN_LIGHT_MODES, openModesFor } = require('../../protocol/open');

const cfgBlock = new SettingsBlock(schema.block('ledLayers'));
const keysBlock = new SettingsBlock(schema.block('ledLayerKeys'));
const LAYERS = [2, 3, 4];
const BLENDS = ['over', 'add', 'multiply', 'max'];
const NEEDS = 'ledLayers';
const userError = (msg) => Object.assign(new Error(msg), { status: 400 });

// the effects a layer can be: every one the firmware draws itself (not Live, which is the PC's frames)
const STOCK = [[1, 'Static'], [2, 'Breathing'], [4, 'Wave'], [16, 'Rainbow'], [13, 'Per-key colour']];
const FX_STOCK = [[3, 'Neon'], [5, 'Ripple']];                // drawn by fx.c
const ALIASES = { perkey: 13, picture: 13, perkeycolours: 13, custom: 13, rainbowwave: 4, spectrum: 16 };
const norm = (s) => String(s).toLowerCase().replace(/color/g, 'colour').replace(/[^a-z0-9]/g, '');

function effectsFor(caps) {
  const feats = caps?.features ?? [];
  const list = STOCK.map(([mode, name]) => ({ mode, name }));
  if (feats.includes('fxEffects')) list.push(...FX_STOCK.map(([mode, name]) => ({ mode, name })));
  for (const [m, name] of Object.entries(openModesFor(caps))) if (Number(m) !== 0x44) list.push({ mode: Number(m), name });
  return list.sort((a, b) => a.mode - b.mode);
}
const ALL_EFFECTS = [...STOCK, ...FX_STOCK, ...Object.entries(OPEN_LIGHT_MODES).filter(([m]) => Number(m) !== 0x44).map(([m, n]) => [Number(m), n])]
  .map(([mode, name]) => ({ mode, name }));
const effectName = (mode) => ALL_EFFECTS.find((e) => e.mode === mode)?.name ?? `mode ${mode}`;

// an effect by name (any case / spacing) or mode number, among `list` (null = every one there is)
function resolveEffect(v, list = null) {
  const pool = list ?? ALL_EFFECTS;
  let hit;
  if (Number.isInteger(v)) hit = pool.find((e) => e.mode === v);
  else if (typeof v === 'string') {
    const n = norm(v);
    hit = pool.find((e) => norm(e.name) === n) ?? pool.find((e) => e.mode === ALIASES[n]);
  }
  if (!hit) {
    const known = ALL_EFFECTS.find((e) => (Number.isInteger(v) ? e.mode === v : norm(e.name) === norm(v) || e.mode === ALIASES[norm(v)]));
    if (known && list) throw userError(`${known.name} is not in the firmware on this keyboard`);
    throw userError(`effect is one of: ${pool.map((e) => e.name).join(', ')}`);
  }
  return hit.mode;
}

const hex = (rgb) => `#${rgb.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
function rgbOf(c) {
  if (Array.isArray(c) && c.length === 3 && c.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) return c;
  if (typeof c === 'string' && /^#?[0-9a-f]{6}$/i.test(c)) { const v = parseInt(c.replace('#', ''), 16); return [v >> 16, (v >> 8) & 255, v & 255]; }
  throw userError('color is "#rrggbb" or [r, g, b]');
}

// ---- bytes <-> JSON ------------------------------------------------------------------------------
// keys: a 16-byte slot bitmap <-> 'all' (every key of the board) or the key names / slots
function slotsOf(bitmap) {
  const out = [];
  for (let s = 0; s < 128; s++) if (bitmap[s >> 3] & (1 << (s & 7))) out.push(s);
  return out;
}
function bitmapOf(slots) {
  const b = new Array(16).fill(0);
  for (const s of slots) b[s >> 3] |= 1 << (s & 7);
  return b;
}
const allBitmap = () => new Array(16).fill(0xff);

// the decoded blocks + the board's keys -> the JSON shape (keyNames: true = names, false = slots)
function toJson(cfg, keys, boardKeys, { keyNames = true } = {}) {
  const names = new Map(boardKeys.map((k) => [k.slot, k.name]));
  return {
    enabled: cfg.enabled,
    layers: LAYERS.map((n) => {
      const p = `layer${n}`, slots = slotsOf(keys[`${p}Keys`]);
      const all = boardKeys.length > 0 && boardKeys.every((k) => slots.includes(k.slot));
      return {
        layer: n, on: cfg[`${p}On`], effect: effectName(cfg[`${p}Effect`]), mode: cfg[`${p}Effect`],
        speed: cfg[`${p}Speed`], brightness: cfg[`${p}Brightness`], color: hex(cfg[`${p}Color`]), rainbow: cfg[`${p}Rainbow`],
        direction: (cfg[`${p}Vertical`] ? 2 : 0) + (cfg[`${p}Reverse`] ? 1 : 0), blend: cfg[`${p}Blend`],
        opacity: Math.round((cfg[`${p}Opacity`] * 100) / 255),
        keys: all ? 'all' : slots.filter((s) => names.has(s)).map((s) => (keyNames ? names.get(s) : s)),
      };
    }),
  };
}

// one layer's changes (already checked) into the decoded blocks
function applyLayer(cfg, keys, n, c) {
  const p = `layer${n}`;
  if (c.on !== undefined) cfg[`${p}On`] = c.on;
  if (c.mode !== undefined) cfg[`${p}Effect`] = c.mode;
  if (c.speed !== undefined) cfg[`${p}Speed`] = c.speed;
  if (c.brightness !== undefined) cfg[`${p}Brightness`] = c.brightness;
  if (c.color !== undefined) cfg[`${p}Color`] = c.color;
  if (c.rainbow !== undefined) cfg[`${p}Rainbow`] = c.rainbow;
  if (c.direction !== undefined) { cfg[`${p}Reverse`] = Boolean(c.direction & 1); cfg[`${p}Vertical`] = Boolean(c.direction & 2); }
  if (c.blend !== undefined) cfg[`${p}Blend`] = c.blend;
  if (c.opacity !== undefined) cfg[`${p}Opacity`] = Math.round((c.opacity * 255) / 100);
  if (c.slots !== undefined) keys[`${p}Keys`] = c.slots === 'all' ? allBitmap() : bitmapOf(c.slots);
}

// one layer spec -> checked changes (effect -> mode, colour -> [r, g, b]; keys stay names until the keyboard
// resolves them). `list`: the effects this board has (null = don't know yet)
const LAYER_FIELDS = ['layer', 'on', 'effect', 'speed', 'brightness', 'color', 'rainbow', 'direction', 'blend', 'opacity', 'keys'];
function checkLayer(l, i, list = null) {
  if (!l || typeof l !== 'object' || Array.isArray(l)) throw userError('a layer is an object { effect, blend, opacity, keys, ... }');
  for (const k of Object.keys(l)) if (!LAYER_FIELDS.includes(k) && k !== 'mode') throw userError(`unknown layer setting "${k}" (${LAYER_FIELDS.join(', ')})`);
  const n = l.layer ?? LAYERS[i];
  if (!LAYERS.includes(n)) throw userError('layer is 2..4 (layer 1 is the lighting effect)');
  const int = (k, lo, hi) => {
    if (l[k] === undefined) return undefined;
    if (!Number.isInteger(l[k]) || l[k] < lo || l[k] > hi) throw userError(`layer ${n}: ${k} is ${lo}..${hi}`);
    return l[k];
  };
  const c = { layer: n, speed: int('speed', 0, 4), brightness: int('brightness', 0, 4), direction: int('direction', 0, 3), opacity: int('opacity', 0, 100) };
  for (const k of ['on', 'rainbow']) {
    if (l[k] === undefined) continue;
    if (typeof l[k] !== 'boolean') throw userError(`layer ${n}: ${k} is true or false`);
    c[k] = l[k];
  }
  if (l.effect !== undefined || l.mode !== undefined) c.mode = resolveEffect(l.effect ?? l.mode, list);
  if (l.color !== undefined) c.color = rgbOf(l.color);
  if (l.blend !== undefined) {
    if (!BLENDS.includes(l.blend)) throw userError(`layer ${n}: blend is ${BLENDS.join(', ')}`);
    c.blend = l.blend;
  }
  if (l.keys !== undefined) {
    if (l.keys === 'all') c.keys = 'all';
    else if (Array.isArray(l.keys) && l.keys.length <= 128 && l.keys.every((x) => typeof x === 'string' || (Number.isInteger(x) && x >= 0 && x < 128))) c.keys = l.keys;
    else throw userError(`layer ${n}: keys is "all" or a list of key names / slots`);
  }
  for (const k of Object.keys(c)) if (c[k] === undefined) delete c[k];
  return c;
}
function checkSpec(spec, list = null) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw userError('lighting layers are { enabled?, layers?: [...] }');
  for (const k of Object.keys(spec)) if (!['enabled', 'layers'].includes(k)) throw userError(`unknown setting "${k}" (enabled, layers)`);
  if (spec.enabled !== undefined && typeof spec.enabled !== 'boolean') throw userError('enabled is true or false');
  if (spec.layers !== undefined && (!Array.isArray(spec.layers) || spec.layers.length > LAYERS.length)) throw userError('layers is a list of up to 3 layers (2..4)');
  const layers = (spec.layers ?? []).map((l, i) => checkLayer(l, i, list));
  const seen = new Set();
  for (const l of layers) { if (seen.has(l.layer)) throw userError(`layer ${l.layer} is given twice`); seen.add(l.layer); }
  if (spec.enabled === undefined && !layers.length) throw userError('nothing to change');
  return { ...(spec.enabled !== undefined && { enabled: spec.enabled }), layers };
}

// ---- on the keyboard ----------------------------------------------------------------------------
async function capsOf(k) {
  if (!k.info?.custom) throw userError('Lighting layers need the open firmware (stock firmware detected)');
  const caps = await k.getCaps();
  if (!(caps.features ?? []).includes(NEEDS)) throw userError('Lighting layers need a newer open firmware (feature "ledLayers")');
  return caps;
}
async function readBlock(k, block) {
  const r = await k.t.query(block.getPacket());
  if (r[block.def.lenAt] !== block.def.size) throw new Error(`${block.def.label}: the keyboard answered something else (length ${r[block.def.lenAt]}, not ${block.def.size}): flash the latest firmware`);
  return block.decode(r);
}
async function writeBlock(k, block, values) {
  const r = await k.t.query(block.encode(values));
  if (r[block.def.lenAt] !== block.def.size) throw new Error(`${block.def.label}: the keyboard did not take the write (old firmware?)`);
  return block.decode(r);
}

const methods = {
  // { enabled, layers: [...], effects: [{ mode, name }] } (keyNames false: keys as slots)
  async getLightingLayers({ keyNames = true } = {}) {
    const caps = await capsOf(this);
    const [cfg, keys, board] = [await readBlock(this, cfgBlock), await readBlock(this, keysBlock), await this.listKeys()];
    return { ...toJson(cfg, keys, board, { keyNames }), effects: effectsFor(caps) };
  },

  // spec: { enabled?, layers?: [{ layer?, on?, effect?, ... }] }, merged into what is stored: a listed layer is on
  // unless on: false; a layer not listed and a setting not given stay as they are. replace: the unlisted are switched off.
  async setLightingLayers(spec, { replace = false } = {}) {
    const caps = await capsOf(this);
    const c = checkSpec(spec, effectsFor(caps));
    const cfg = await readBlock(this, cfgBlock), keys = await readBlock(this, keysBlock);
    const before = [JSON.stringify(cfg), JSON.stringify(keys)];
    if (c.enabled !== undefined) cfg.enabled = c.enabled;
    if (replace) for (const n of LAYERS) if (!c.layers.some((l) => l.layer === n)) cfg[`layer${n}On`] = false;
    for (const l of c.layers) {
      const { keys: list, ...rest } = l;
      if (rest.on === undefined) rest.on = true;                 // a listed layer is shown unless on: false
      if (list !== undefined) rest.slots = list === 'all' ? 'all' : await this.resolveSlots(list);
      if (Array.isArray(rest.slots) && rest.slots.some((s) => s < 0 || s > 127)) throw userError(`layer ${l.layer}: a slot is 0..127`);
      applyLayer(cfg, keys, l.layer, rest);
    }
    if (JSON.stringify(cfg) !== before[0]) await writeBlock(this, cfgBlock, cfg);
    if (JSON.stringify(keys) !== before[1]) await writeBlock(this, keysBlock, keys);
    return this.getLightingLayers();
  },
};

// ---- kbcode: kb.lighting.layers([...]) describes layers 2.. in order (the ones not listed are off) ----------
// One normal form for the script's plan and the keyboard's state, so Check compares like with like: an off
// layer is { layer, on: false }, an on one has every setting (defaults filled in), keys 'all' or sorted slots.
const DEFAULT = { speed: 3, brightness: 4, color: '#ffffff', rainbow: false, direction: 0, blend: 'over', opacity: 100 };
function normal(l) {
  if (!l.on) return { layer: l.layer, on: false };
  const keys = l.keys === undefined || l.keys === 'all' ? 'all' : [...new Set(l.keys)].sort((a, b) => a - b);
  return { layer: l.layer, on: true, effect: l.effect, speed: l.speed ?? DEFAULT.speed, brightness: l.brightness ?? DEFAULT.brightness,
    color: l.color ?? DEFAULT.color, rainbow: l.rainbow ?? DEFAULT.rainbow, direction: l.direction ?? DEFAULT.direction,
    blend: l.blend ?? DEFAULT.blend, opacity: l.opacity ?? DEFAULT.opacity, keys };
}
function checkKb(v, parseColor = rgbOf) {
  const colours = Array.isArray(v?.layers) ? v.layers.map((l) => (l && l.color !== undefined ? { ...l, color: parseColor(l.color) } : l)) : v?.layers;
  const c = checkSpec(v?.layers === undefined ? v : { ...v, layers: colours });
  const out = {};
  if (c.enabled !== undefined) out.enabled = c.enabled;
  if (v.layers !== undefined) {
    if (c.layers.some((l) => Array.isArray(l.keys) && l.keys.some((x) => typeof x !== 'number'))) throw userError('layer keys are key names the script resolved (kb.keys...) or "all"');
    out.layers = LAYERS.map((n) => {
      const l = c.layers.find((x) => x.layer === n);
      if (!l) return { layer: n, on: false };
      return normal({ ...l, on: l.on ?? true, effect: l.mode === undefined ? 'Static' : effectName(l.mode), color: l.color && hex(l.color) });
    });
  }
  return out;
}
const kbForm = (json) => ({ enabled: json.enabled, layers: json.layers.map(normal) });
const kbWrite = (changes) => ({
  ...(changes.enabled !== undefined && { enabled: changes.enabled }),
  ...(changes.layers && { layers: changes.layers.map(({ effect, ...l }) => (l.on ? { ...l, effect } : { layer: l.layer, on: false })) }),
});

module.exports = { methods, checkKb, kbForm, kbWrite, cfgBlock, keysBlock, effectsFor, resolveEffect, checkSpec, toJson, slotsOf, bitmapOf, LAYERS, BLENDS, ALL_EFFECTS };
