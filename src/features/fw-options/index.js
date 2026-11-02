// Open-firmware options (0xFE 0 / 1, caps 'optionsLayers'): Caps Lock indicator, snap tap resolution,
// status guide, idle timeout, layer indicator, Fn hold, Unicode input, performance mode, text typing,
// compatibility mode, release debounce, dimming, the hold bar and per-mode flash; plus the full factory
// reset (0xFE 17). Built on the schema block 'fwOptions' (protocol.js): the read-modify-write with the
// board's CAPS features is SettingsBlock.merge. REST POST /api/fw-options, /api/fw-reset; MCP
// get_firmware_options / set_firmware_options (frozen shapes), factory_reset; generated: /api/settings/fwOptions.
const { defineFeature } = require('../../base/feature');
const P = require('./protocol');

const { block } = P;

const methods = {
  // { capsIndicator, capsColor: [r,g,b], snapMode: last|neutral|first|deeper, statusGuide, idleMinutes (0 = never),
  //   layerIndicator, fnHold, unicode, perf, textTyping: keep|block|stop, compatMode, releaseDebounceMs 0..10,
  //   dimMinutes (0 = never), dimPercent 0..100, holdBar, holdBarColor, holdBarEscColor (left out by firmware
  //   before it), modeFlash: [{ mode: 1..3, enter, enterColor, leave, leaveColor }] (left out by firmware before
  //   it; a write lists only the modes and fields that change) }
  async getFirmwareOptions() {
    this._requireCustom();
    return block.read(this.t);
  },

  // Fields the board lacks go as their off value; asking for anything else there is refused (schema 'needs').
  async setFirmwareOptions(changes) {
    this._requireCustom();
    const cur = await this.getFirmwareOptions();
    const next = block.merge(cur, changes, (await this.getCaps()).features);
    const out = await block.write(this.t, next, { via: 'query' });
    if (changes?.holdBar || changes?.modeFlash) await this._ensureLibs?.();   // the bar turned on: its library goes on (VM 5)
    return out;
  },

  // Full factory reset (0xFE 17 = the firmware's 0x01 reset): every profile, keymap, layer, lighting,
  // actuation, advanced key, macro, text key, gamepad setting and firmware option back to defaults;
  // per-key calibration is kept. Only on open firmware that reports 'resetFe'.
  async factoryReset() {
    this._requireCustom();
    if (!(await this.getCaps()).features.includes('resetFe')) {
      throw Object.assign(new Error('Reset all keyboard settings needs a newer open firmware'), { status: 400 });
    }
    const r = await this.t.query(P.fwFactoryResetPacket());
    if (r[0] !== 0xfe || r[1] !== 17 || r[2] !== 1) throw new Error('the keyboard did not confirm the reset');
    return { reset: true };
  },
};

module.exports = defineFeature({
  id: 'fw-options',
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
  needs: ['optionsLayers', 'textTyping', 'compatMode', 'releaseDebounce', 'idleDim', 'holdBar', 'modeFlash', 'resetFe'],
  protocol: P,
  methods,
  settings: [{ block, get: (k) => k.getFirmwareOptions(), set: (k, c) => k.setFirmwareOptions(c), mcp: false, cli: false }],
  routes: {
  'POST /api/fw-options': async (body, { keyboard, httpError, intIn }) => {
    const k = await keyboard();
    if (!k.info.custom) throw httpError(400, 'needs the open firmware');
    const c = {};
    for (const key of ['capsIndicator', 'statusGuide', 'layerIndicator', 'fnHold', 'perf']) if (body[key] !== undefined) c[key] = Boolean(body[key]);
    if (body.snapMode !== undefined) c.snapMode = String(body.snapMode);
    for (const [key, list] of [['unicode', P.UNICODE_MODES], ['textTyping', P.TEXT_TYPING_MODES]]) if (body[key] !== undefined) {
      if (!list.includes(body[key])) throw httpError(400, `${key} is ${list.join(', ')}`);
      c[key] = body[key];
    }
    if (body.idleMinutes !== undefined) c.idleMinutes = intIn(body.idleMinutes, 0, 255, 'idleMinutes');
    if (body.compatMode !== undefined) c.compatMode = Boolean(body.compatMode);
    if (body.releaseDebounceMs !== undefined) c.releaseDebounceMs = intIn(body.releaseDebounceMs, 0, P.RELEASE_DEBOUNCE_MAX, 'releaseDebounceMs');
    if (body.dimMinutes !== undefined) c.dimMinutes = intIn(body.dimMinutes, 0, 255, 'dimMinutes');
    if (body.dimPercent !== undefined) c.dimPercent = intIn(body.dimPercent, 0, 100, 'dimPercent');
    if (body.holdBar !== undefined) c.holdBar = Boolean(body.holdBar);
    for (const key of ['capsColor', 'holdBarColor', 'holdBarEscColor']) if (body[key] !== undefined) {
      if (!/^#?[0-9a-f]{6}$/i.test(String(body[key]))) throw httpError(400, `${key} is rrggbb`);
      const v = parseInt(String(body[key]).replace('#', ''), 16);
      c[key] = [v >> 16, (v >> 8) & 0xff, v & 0xff];
    }
    // modeFlash: [{ mode: 1..3, enter?, enterColor?: 'rrggbb' | [r,g,b], leave?, leaveColor? }] (only the modes that change;
    // setFirmwareOptions checks the rest: caps 'modeFlash', 44 option bytes, no black)
    if (body.modeFlash !== undefined) {
      if (!Array.isArray(body.modeFlash)) throw httpError(400, 'modeFlash is a list of { mode, enter?, enterColor?, leave?, leaveColor? }');
      c.modeFlash = body.modeFlash.map((e) => {
        if (!e || typeof e !== 'object') throw httpError(400, 'modeFlash entries are { mode, enter?, enterColor?, leave?, leaveColor? }');
        const out = { ...e };
        for (const key of ['enterColor', 'leaveColor']) if (typeof e[key] === 'string') {
          if (!/^#?[0-9a-f]{6}$/i.test(e[key])) throw httpError(400, `modeFlash ${key} is rrggbb`);
          const v = parseInt(e[key].replace('#', ''), 16);
          out[key] = [v >> 16, (v >> 8) & 0xff, v & 0xff];
        }
        return out;
      });
    }
    try {
      return { fwOptions: await k.setFirmwareOptions(c) };
    } catch (e) {
      throw httpError(400, e.message);
    }
  },
  'POST /api/fw-reset': async (body, { keyboard, httpError, state }) => {
    if (body.confirm !== 'reset all') throw httpError(400, 'confirm with { confirm: "reset all" }');
    const k = await keyboard();
    if (!k.info.custom) throw httpError(400, 'needs the open firmware');
    await k.factoryReset();
    await new Promise((r) => setTimeout(r, 300));   // the board reseeds its keymaps in the next loop passes
    return { reset: true, state: await state() };
  },
  },
  mcp: ({ server, z, tool, OPEN_FW }) => {
    server.registerTool('get_firmware_options', {
      description: 'Open-firmware options: Caps Lock indicator and colour, snap tap resolution, status guide, idle lighting timeout and dimming, layer indicator, '
        + 'Fn layer hold, performance mode, unicode and textTyping (text keys), compatibility mode, release debounce, hold bar, and on newer '
        + 'firmware modeFlash (key action modes 1..3: enter / leave flash on or off and their colours; modes 4..32: get_modes). ' + OPEN_FW,
    }, tool((k) => k.getFirmwareOptions()));

    // the Features page's list (src/fw-builder.js manifest): read-only, no keyboard; building and flashing stay on that page
    server.registerTool('get_firmware_features', {
      description: 'The switchable open-firmware features a custom build can have (Features page): id, name, what it does, default, '
        + 'what it needs and its flash / RAM cost (bytes). A feature missing from get_capabilities needs a build with it, made and flashed by the '
        + 'user on the Features / Updates pages (no tool builds or flashes). Never touches the keyboard.',
    }, async () => {
      const f = require('../../fw-builder').features();
      const out = f.available ? { available: true, features: f.features.map(({ id, name, description, default: on, requires, cost }) => ({ id, name, description, default: on, requires, cost })) }
        : { available: false, reason: f.reason };
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
    });

    server.registerTool('set_firmware_options', {
      description: 'Change open-firmware options; unspecified ones keep their value. snapMode decides which of two snap-tap partners wins '
        + 'when both are down: last pressed, neither (neutral), first pressed, or deeper pressed ("Rappy Snappy"). ' + OPEN_FW,
      inputSchema: {
        snapMode: z.enum(P.SNAP_MODES).optional(),
        capsIndicator: z.boolean().optional(),
        capsColor: z.array(z.number().int().min(0).max(255)).length(3).optional(),
        statusGuide: z.boolean().optional(),
        idleMinutes: z.number().int().min(0).max(255).optional().describe('0 = never'),
        layerIndicator: z.boolean().optional(),
        fnHold: z.boolean().optional().describe('Fn+Home/Del/PgUp/PgDn picks Fn layer 1-4: true = only while held, false = it stays'),
        perf: z.boolean().optional().describe('performance mode: no lighting drawn (LEDs off), more time for the keys'),
        unicode: z.enum(P.UNICODE_MODES).optional()
          .describe('how text keys type non-US characters: windows (Alt+numpad+ hex, needs EnableHexNumpad), linux (Ctrl+Shift+U), mac (Unicode Hex Input)'),
        textTyping: z.enum(P.TEXT_TYPING_MODES).optional()
          .describe('other keys while a text key is typing: keep (they work, default), block (ignored until it is done; Esc stops the text), stop (any press stops the text, then works)'),
        compatMode: z.boolean().optional()
          .describe('compatibility mode: report only a 6-key boot keyboard, no NKRO (for BIOS, consoles, KVMs); a 7th key is left out'),
        releaseDebounceMs: z.number().int().min(0).max(P.RELEASE_DEBOUNCE_MAX).optional()
          .describe('release debounce: a released key stays down this many ms so a bouncing release is not sent; presses are not delayed. 0 = off'),
        dimMinutes: z.number().int().min(0).max(255).optional()
          .describe('dim the lighting after this many idle minutes (0 = never), before idleMinutes turns it off'),
        dimPercent: z.number().int().min(0).max(100).optional().describe('brightness while dimmed, % (default 30)'),
        holdBar: z.boolean().optional()
          .describe('hold progress bar (caps holdBar): while a key action HOLD rule builds up, Home/Del/PgUp/PgDn/Right fill over its hold time and flash 3 times when it fires; default on'),
        holdBarEscColor: z.array(z.number().int().min(0).max(255)).length(3).optional()
          .describe('hold progress bar colour [r, g, b] while an Esc hold drives it (Fn+Esc 2 s leave-all-modes, a key action HOLD rule on Esc); default [255, 0, 0] red ([0, 0, 0] also means red)'),
        holdBarColor: z.array(z.number().int().min(0).max(255)).length(3).optional()
          .describe('hold progress bar colour [r, g, b] (default [0, 255, 0] green; [0, 0, 0] also means green)'),
        modeFlash: z.array(z.object({
          mode: z.number().int().min(1).max(3).describe('key action mode 1..3'),
          enter: z.boolean().optional().describe('flash 3 times when the mode turns on (default true)'),
          enterColor: z.array(z.number().int().min(0).max(255)).length(3).optional().describe('[r, g, b] of the enter flash (default [0, 255, 0] green)'),
          leave: z.boolean().optional().describe('flash once when the mode turns off (default true)'),
          leaveColor: z.array(z.number().int().min(0).max(255)).length(3).optional().describe('[r, g, b] of the leave flash (default [64, 64, 64] dim white)'),
        }).strict()).max(3).optional()
          .describe('mode flash (caps modeFlash): the hold bar column (Home/Del/PgUp/PgDn/Right) flashes 3 times when a key action mode turns on, '
            + 'once when it turns off. Per mode; list only the modes and fields to change, the rest keep their value. Modes 4..32: set_mode_flash. '
            + 'Black [0, 0, 0] is refused (the keyboard reads 0, 0, 0 as the default colour). Firmware without modeFlash refuses it.'),
      },
    }, tool(async (k, changes) => k.setFirmwareOptions(changes)));

    // Settings > Reset in the web UI (POST /api/fw-reset); the confirm literal keeps it from running by accident
    server.registerTool('factory_reset', {
      description: 'Reset EVERY keyboard setting to factory defaults: all 4 profiles, keymaps, layers, Fn layers, lighting, actuation and '
        + 'rapid trigger, advanced keys, macros, text keys, gamepad settings and firmware options (per-key calibration is kept). It cannot '
        + 'be undone: offer export_profile first. Only when the user explicitly asks for a full reset; confirm must be exactly "reset all". '
        + 'Needs firmware caps "resetFe". ' + OPEN_FW,
      inputSchema: { confirm: z.literal('reset all').describe('exactly "reset all"') },
    }, tool(async (k) => {
      const r = await k.factoryReset();
      await new Promise((ok) => setTimeout(ok, 300));   // the board reseeds its keymaps in the next loop passes
      return r;
    }));
  },
});
