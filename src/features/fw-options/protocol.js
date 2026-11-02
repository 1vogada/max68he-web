// Open-firmware options (0xFE 0 read / 1 write): the 'fwOptions' block of src/schema/firmware.json, its
// constants and the mode flash codec (bytes 24..43). Pure (no I/O); src/protocol re-exports it.
const { command } = require('../../base/command');
const { SettingsBlock } = require('../../base/settings-block');
const schema = require('../../schema');

// the constants other modules use, from the schema's field table (src/schema/firmware.json fwOptions)
const DEF = schema.block('fwOptions');
const field = (name) => DEF.fields.find((f) => f.name === name);
const SNAP_MODES = field('snapMode').values;   // deeper = Rappy Snappy (needs the scan-timing firmware)
const UNICODE_MODES = field('unicode').values, TEXT_TYPING_MODES = field('textTyping').values;
const RELEASE_DEBOUNCE_MAX = field('releaseDebounceMs').max, DIM_DEFAULT_PERCENT = field('dimPercent').default;
const HOLD_BAR_DEFAULT_COLOR = field('holdBarColor').default;
const HOLD_BAR_ESC_DEFAULT_COLOR = field('holdBarEscColor').default;
// mode flash, bytes 24..43 (the codec below): [24] off bits: bit n-1 = no enter flash for mode n, bit n+3 =
// no leave flash; mode n's enter colour at 25 + 6(n-1) (0,0,0 = green), its leave colour at 28 + 6(n-1)
// (0,0,0 = dim white #404040). 0,0,0 always means the default, so black can't be a flash colour: the driver
// refuses it where a user gives a colour (mergeModeFlash, the FLASH rule) and writes a default as 0,0,0.
const FW_OPTS_LEN = DEF.size;
const MODE_FLASH = { MODES: 3, OFF: 24, COLORS: 25, ENTER_DEFAULT: [0, 255, 0], LEAVE_DEFAULT: [64, 64, 64] };
const BLACK_FLASH = 'black (0, 0, 0) can\'t flash: the keyboard reads 0, 0, 0 as the default colour';
const MODE_FLASH_NEEDS = 'Mode flash needs a newer open firmware (feature "modeFlash")';
const isRgb = (c) => Array.isArray(c) && c.length === 3 && c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255);

// option bytes 0..43 -> [{ mode: 1..3, enter, enterColor, leave, leaveColor }] (defaults filled in)
function parseModeFlash(o) {
  const bits = o[MODE_FLASH.OFF] ?? 0;
  return Array.from({ length: MODE_FLASH.MODES }, (_, i) => {
    const at = MODE_FLASH.COLORS + 6 * i, e = [0, 1, 2].map((k) => o[at + k] ?? 0), l = [3, 4, 5].map((k) => o[at + k] ?? 0);
    return { mode: i + 1, enter: !(bits & (1 << i)), enterColor: e.some(Boolean) ? e : [...MODE_FLASH.ENTER_DEFAULT],
      leave: !(bits & (1 << (i + 4))), leaveColor: l.some(Boolean) ? l : [...MODE_FLASH.LEAVE_DEFAULT] };
  });
}
// [{ mode, enter, enterColor, leave, leaveColor }] -> option bytes 24..43 (a default colour goes as 0,0,0)
function modeFlashBytes(list) {
  const out = new Array(FW_OPTS_LEN - MODE_FLASH.OFF).fill(0);
  const col = (c, def) => (!isRgb(c) || c.join() === def.join() ? [0, 0, 0] : c);
  (list ?? []).forEach((e, i) => {
    const n = e?.mode ?? i + 1;
    if (!Number.isInteger(n) || n < 1 || n > MODE_FLASH.MODES) throw new Error(`mode flash: mode is 1..${MODE_FLASH.MODES}`);
    if (e.enter === false) out[0] |= 1 << (n - 1);
    if (e.leave === false) out[0] |= 1 << (n + 3);
    out.splice(1 + 6 * (n - 1), 6, ...col(e.enterColor, MODE_FLASH.ENTER_DEFAULT), ...col(e.leaveColor, MODE_FLASH.LEAVE_DEFAULT));
  });
  return out;
}
// the current per-mode list + changes ([{ mode, enter?, enterColor?, leave?, leaveColor? }], each merged
// into its mode) -> the new list; throws on a bad change (black included)
function mergeModeFlash(cur, changes) {
  const list = parseModeFlash([...new Array(MODE_FLASH.OFF).fill(0), ...modeFlashBytes(cur)]);
  if (!Array.isArray(changes)) throw new Error('modeFlash is a list of { mode: 1..3, enter?, enterColor?, leave?, leaveColor? }');
  const seen = new Set();
  changes.forEach((c, i) => {
    const w = `modeFlash[${i}]`;
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error(`${w} is { mode: 1..3, enter?, enterColor?, leave?, leaveColor? }`);
    const bad = Object.keys(c).filter((k) => !['mode', 'enter', 'enterColor', 'leave', 'leaveColor'].includes(k));
    if (bad.length) throw new Error(`${w}: unknown field${bad.length > 1 ? 's' : ''} ${bad.map((b) => `"${b}"`).join(', ')}`);
    if (!Number.isInteger(c.mode) || c.mode < 1 || c.mode > MODE_FLASH.MODES) throw new Error(`${w}.mode is 1..${MODE_FLASH.MODES}`);
    if (seen.has(c.mode)) throw new Error(`modeFlash names mode ${c.mode} twice`);
    seen.add(c.mode);
    const e = list[c.mode - 1];
    for (const k of ['enter', 'leave']) {
      if (c[k] === undefined) continue;
      if (typeof c[k] !== 'boolean') throw new Error(`${w}.${k} is true or false`);
      e[k] = c[k];
    }
    for (const k of ['enterColor', 'leaveColor']) {
      if (c[k] === undefined) continue;
      if (!isRgb(c[k])) throw new Error(`${w}.${k} is [r, g, b], 0..255 each`);
      if (!c[k].some(Boolean)) throw new Error(`${w}.${k}: ${BLACK_FLASH}`);
      e[k] = [...c[k]];
    }
  });
  return list;
}

// the 'fwOptions' block of src/schema/firmware.json: option bytes <-> JSON (mode flash through the codec above)
const block = new SettingsBlock(DEF, {
  modeFlash: { decode: (bytes) => parseModeFlash([...new Array(MODE_FLASH.OFF).fill(0), ...bytes]), encode: modeFlashBytes, merge: mergeModeFlash },
});
const parseFwOptions = (r) => block.decode(r);
const fwOptionsPacket = (o) => block.encode(o);

// full factory reset through 0xFE 17 (CAPS2 'resetFe'): the open firmware's 0x01 reset, which packet() / hid.js refuse
const fwFactoryResetPacket = () => command('fwFactoryReset').packet();   // 'RST'

const fwOptionsGetPacket = () => block.getPacket();

module.exports = {
  SNAP_MODES, UNICODE_MODES, TEXT_TYPING_MODES, RELEASE_DEBOUNCE_MAX, DIM_DEFAULT_PERCENT, HOLD_BAR_DEFAULT_COLOR, HOLD_BAR_ESC_DEFAULT_COLOR, FW_OPTS_LEN, MODE_FLASH, MODE_FLASH_NEEDS, BLACK_FLASH, parseModeFlash, modeFlashBytes, mergeModeFlash, parseFwOptions, fwOptionsPacket, fwOptionsGetPacket, fwFactoryResetPacket,
};
Object.defineProperty(module.exports, 'block', { value: block });   // for the feature, not re-exported
