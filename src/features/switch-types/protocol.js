// The switch types block (src/schema/switches.json "switchTypes", 0xFE 21 read / 22 write, CAPS
// 'switchTypes'): 2 bits per stock slot (its type 0..3) and three type models. Type 0 = the stock
// switch (no model). The firmware stores what is sent and clamps when it uses it; these codecs refuse
// what it would clamp, so what the app shows is what the keyboard does.
const { SettingsBlock } = require('../../base/settings-block');
const schema = require('../../schema');
const { SHAPES, LIMITS } = require('./presets');

const DEF = schema.block('switchTypes');
const SLOTS = 128, MODELS = 3, MAP_BYTES = 32, TYPE_AT = 40, TYPE_STRIDE = 8;
const EXP_SHAPES = ['easeIn', 'easeOut', 'easeInOut', 'power'];
const bad = (m) => Object.assign(new Error(m), { status: 400 });

const switchMap = {
  // bytes [8..39] -> 128 types
  decode: (b) => Array.from({ length: SLOTS }, (_, s) => ((b[s >> 2] ?? 0) >> ((s & 3) * 2)) & 3),
  encode(types) {
    if (!Array.isArray(types) || types.length !== SLOTS) throw bad('keys: 128 types (one per slot)');
    const out = new Array(MAP_BYTES).fill(0);
    types.forEach((t, s) => {
      if (![0, 1, 2, 3].includes(t)) throw bad(`slot ${s}: type is 0..3, not ${t}`);
      out[s >> 2] |= t << ((s & 3) * 2);
    });
    return out;
  },
};

// one model's 5 stored bytes <-> { fullMm, spanPct, shape, exponent }; null = an empty slot
function decodeModel(b, o) {
  const full = (b[o] ?? 0) | ((b[o + 1] ?? 0) << 8);
  if (!full) return null;
  const shape = SHAPES[b[o + 3]] ?? 'linear';
  return { fullMm: Math.min(Math.max(full, 100), 600) / 100, spanPct: b[o + 2] ? Math.min(Math.max(b[o + 2], 40), 250) : 100,
    shape, exponent: (b[o + 4] || 20) / 10 };
}
function checkModel(m, i) {
  const at = `type ${i + 1}`;
  if (!m || typeof m !== 'object') throw bad(`${at}: { fullMm, spanPct, shape, exponent }`);
  for (const k of ['fullMm', 'spanPct', 'exponent']) {
    const [lo, hi] = LIMITS[k];
    if (m[k] !== undefined && !(typeof m[k] === 'number' && m[k] >= lo && m[k] <= hi)) throw bad(`${at}: ${k} is ${lo}..${hi}, not ${m[k]}`);
  }
  if (typeof m.fullMm !== 'number') throw bad(`${at}: fullMm (full travel, mm) is needed`);
  if (m.shape !== undefined && !SHAPES.includes(m.shape)) throw bad(`${at}: shape is ${SHAPES.join(', ')}`);
}
function encodeModel(m, out, o, i) {
  if (m === null || m === undefined) return;
  checkModel(m, i);
  const full = Math.round(m.fullMm * 100), shape = SHAPES.indexOf(m.shape ?? 'linear');
  out[o] = full & 0xff; out[o + 1] = full >> 8;
  out[o + 2] = Math.round(m.spanPct ?? 100);
  out[o + 3] = shape;
  out[o + 4] = EXP_SHAPES.includes(m.shape) ? Math.round((m.exponent ?? 2) * 10) : 0;
}

const switchModels = {
  // bytes [40..60] -> [model | null] x 3 (type 1..3)
  decode: (b) => Array.from({ length: MODELS }, (_, i) => decodeModel(b, i * TYPE_STRIDE)),
  encode(models) {
    if (!Array.isArray(models) || models.length !== MODELS) throw bad('types: three models (type 1..3, null = empty)');
    const out = new Array(TYPE_STRIDE * (MODELS - 1) + 5).fill(0);
    models.forEach((m, i) => encodeModel(m, out, i * TYPE_STRIDE, i));
    return out;
  },
};

const block = new SettingsBlock(DEF, { switchTypes: {}, switchMap, switchModels });
const getPacket = () => block.getPacket();
const setPacket = (v) => block.encode(v);
// a reply of this block: [2] = 56 (older firmware answers 0xFE 21 with the options reply, 16..44 bytes)
const isReply = (r) => r[0] === 0xFE && r[2] === DEF.size;
const decode = (r) => block.decode(r);

module.exports = { DEF, block, SLOTS, MODELS, TYPE_AT, switchMap, switchModels, getPacket, setPacket, isReply, decode, checkModel };
