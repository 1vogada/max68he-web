// Lighting (every board): effect, speed, brightness, option, colour; the five per-key pictures (mode 13) and
// the live screen colour (mode 21). Built on the schema block 'lighting' (protocol.js). Frozen front ends:
// POST /api/lighting, /api/picture; MCP get_lighting, set_lighting, set_board_effect, set_key_colors;
// CLI lighting, set-lighting, picture, show-picture. Generated: /api/settings/lighting.
// Lighting layers (layers.js, open firmware CAPS ledLayers): GET / POST /api/lighting/layers, MCP get_lighting_layers /
// set_lighting_layers, CLI lighting-layers / set-lighting-layers, kbcode kb.lighting.layers([...]) (= kb.lightingLayers, kbcode.js).
const { defineFeature } = require('../../base/feature');
const P = require('./protocol');
const { OPEN_LIGHT_MODES, openModesFor } = require('../../protocol/open');
const LL = require('./layers');

const { block } = P;
const HEX = /^#?[0-9a-f]{6}$/i;
const rgbOf = (hex) => { const v = parseInt(String(hex).replace('#', ''), 16); return [v >> 16, (v >> 8) & 0xff, v & 0xff]; };

// the colour choices every front end shares: rainbow, a preset colour or an RGB colour (the last one wins)
function colourChanges(c, { rainbow, presetColour, color }) {
  if (rainbow) Object.assign(c, { rainbow: true, presetColour: null });
  if (presetColour !== undefined) Object.assign(c, { presetColour, rainbow: false });
  if (color !== undefined) {
    const [r, g, b] = rgbOf(color);
    Object.assign(c, { r, g, b, rainbow: false, presetColour: null });
  }
  if (!Object.keys(c).length) throw Object.assign(new Error('nothing to change'), { status: 400 });
  return c;
}

const methods = {
  async getLighting() {
    return block.read(this.t);
  },

  // Merges `changes` into the current lighting and writes it.
  async setLighting(changes) {
    const next = { ...(await this.getLighting()), ...changes };
    if (OPEN_LIGHT_MODES[next.mode] && !this.info.custom) {
      throw Object.assign(new Error('that effect needs the open firmware'), { status: 400 });
    }
    await block.write(this.t, next);
    return this.getLighting();
  },

  // ---- per-key colour pictures: five stored, light mode 13 shows one. The board cannot read a
  // picture back reliably, so callers keep their own copy. rgbBySlot: [r, g, b] by slot (missing = off).
  async setPicture(pic, rgbBySlot) {
    await this.t.flash(P.userPicPages(pic, rgbBySlot));
  },

  async showPicture(pic, brightness) {
    const cur = await this.getLighting();
    return this.setLighting({ mode: 13, option: pic, brightness: brightness ?? cur.brightness });
  },

  // ---- live colour: mode 21 takes one colour for the whole board, streamed over 0x0E without
  // touching flash. Entering and leaving the mode are the only flash writes.
  async startLiveColor() {
    if (this.live) return;
    this.live = { restore: await this.getLighting(), pending: null, sending: false };
    await this.setLighting({ mode: 21 });
  },

  // Latest frame wins: calls made while a frame is on the wire replace each other, so a fast
  // producer never builds a queue.
  setLiveColor(r, g, b) {
    const live = this.live;
    if (!live) throw new Error('call startLiveColor first');
    live.pending = [r, g, b];
    if (live.sending) return;
    live.sending = true;
    (async () => {
      try {
        while (live.pending && this.live === live) {
          const [pr, pg, pb] = live.pending;
          live.pending = null;
          await this.t.send(P.screenColorPacket(pr, pg, pb));
        }
      } catch {
        // a dropped frame is fine; the next call sends again
      } finally {
        live.sending = false;
      }
    })();
  },

  // Leaves live mode and puts back the lighting from before.
  async stopLiveColor() {
    const live = this.live;
    if (!live) return;
    this.live = null;
    await this.setLighting(live.restore);
  },
};

// REST body -> changes (POST /api/lighting): modes 1..19 or a board-rendered one (setLighting refuses those on stock)
function restChanges(body, httpError) {
  const c = {};
  const int = (k, lo, hi) => {
    if (body[k] === undefined) return;
    if (!Number.isInteger(body[k]) || body[k] < lo || body[k] > hi) throw httpError(400, `${k} must be ${lo}..${hi}`);
    c[k] = body[k];
  };
  if (OPEN_LIGHT_MODES[body.mode]) c.mode = body.mode;
  else int('mode', 1, 19);
  int('speed', 0, 4); int('brightness', 0, 4); int('option', 0, 15); int('presetColour', 0, 6);
  if (c.mode === 13) throw httpError(400, 'mode 13 unsupported');
  if (body.color !== undefined && !HEX.test(body.color)) throw httpError(400, 'color is rrggbb');
  const { presetColour, ...rest } = c;
  return colourChanges(rest, { rainbow: body.rainbow, presetColour, color: body.color });
}

// REST picture colours: [[slot, "rrggbb"], ...] -> [r, g, b] by slot
function rgbList(colors, httpError, intIn) {
  if (!Array.isArray(colors) || colors.length > 128) throw httpError(400, 'colors must be [[slot, "rrggbb"], ...]');
  const rgb = [];
  for (const [slot, hex] of colors) {
    intIn(slot, 0, 125, 'slot');
    if (!HEX.test(String(hex))) throw httpError(400, 'colour is rrggbb');
    rgb[slot] = rgbOf(hex);
  }
  return rgb;
}

// CLI flags -> changes
function cliChanges(f, num) {
  const c = {};
  for (const k of ['mode', 'speed', 'brightness', 'option']) if (f[k] !== undefined) c[k] = num(f[k], k);
  if (f.color !== undefined && !/^[0-9a-f]{6}$/i.test(f.color)) throw new Error('--color is rrggbb');
  return colourChanges(c, { rainbow: f.rainbow, presetColour: f.preset === undefined ? undefined : num(f.preset, 'preset'), color: f.color });
}

module.exports = defineFeature({
  id: 'lighting',
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
  protocol: P,
  methods: { ...methods, ...LL.methods },
  settings: [{ block, get: (k) => k.getLighting(), set: (k, c) => k.setLighting(c), mcp: false, cli: false }],
  routes: {
    'POST /api/lighting': async (body, { keyboard, httpError }) => ({ lighting: await (await keyboard()).setLighting(restChanges(body, httpError)) }),
    'POST /api/picture': async (body, { keyboard, httpError, intIn }) => {
      const k = await keyboard();
      const picture = intIn(body.picture, 0, 4, 'picture');
      await k.setPicture(picture, rgbList(body.colors, httpError, intIn));
      return { lighting: body.show === false ? await k.getLighting() : await k.showPicture(picture) };
    },
    'GET /api/lighting/layers': async (body, { keyboard }) => ({ layers: await (await keyboard()).getLightingLayers() }),
    'POST /api/lighting/layers': async (body, { keyboard }) => {
      const { replace, ...spec } = body ?? {};
      return { layers: await (await keyboard()).setLightingLayers(spec, { replace: replace === true }) };
    },
  },
  mcp: ({ z, OPEN_FW, WRITE_NOTE }) => {
    const hex = z.string().regex(/^#?[0-9a-fA-F]{6}$/);
    return [{
      name: 'get_lighting',
      description: 'Current backlight mode, speed (0-4), brightness (0-4), option, colour.',
      run: (k) => k.getLighting(),
    }, {
      name: 'set_lighting',
      description: 'Change the backlight; unspecified fields keep their value. Modes: 1 static, 2 breathing, '
        + '3 spectrum, 4 wave (option 0-3: right/left/down/up), 5 ripple, 6 star dots, 7 flow, 8 key shadow, '
        + '9 layers, 10 sine, 11 spring, 12 neon, 14 radiant, 15 loop, 16 colour grid, 17 snowfall, '
        + `18 meteor, 19 silent snow. ${WRITE_NOTE}`,
      input: {
        mode: z.number().int().min(1).max(19).refine((m) => m !== 13, 'mode 13 unsupported').optional(),
        speed: z.number().int().min(0).max(4).optional(),
        brightness: z.number().int().min(0).max(4).optional(),
        option: z.number().int().min(0).max(15).optional(),
        color: hex.optional().describe('hex colour like "ff0000"'),
        rainbow: z.boolean().optional(),
        presetColour: z.number().int().min(0).max(6).optional()
          .describe('built-in colour: 0 red, 1 orange, 2 yellow, 3 green, 4 cyan, 5 blue, 6 magenta'),
      },
      run: (k, { color, rainbow, presetColour, ...rest }) => k.setLighting(colourChanges({ ...rest }, { color, rainbow, presetColour })),
    }, {
      name: 'set_board_effect',
      description: 'Pick a lighting effect rendered by the open firmware itself (no PC needed), by name. Pressure effects use how deep, '
        + 'how fast and how long keys are pressed: Trampoline, Liquid dye, Frost, Lava lamp, Charge shot, Impact, Sparks, Lightning, '
        + 'Gravity, Squeeze, Actuation trainer, WASD gauge, Spotlight, Pressure paint. color = single colour (else the effect\'s own), '
        + 'rainbow = multi-colour. Unavailable effects are refused. ' + OPEN_FW,
      input: {
        effect: z.string().describe('effect name, e.g. "Trampoline" (case-insensitive)'),
        speed: z.number().int().min(0).max(4).optional(),
        brightness: z.number().int().min(0).max(4).optional(),
        color: hex.optional(),
        rainbow: z.boolean().optional(),
      },
      run: async (k, { effect, color, rainbow, ...rest }) => {
        const modes = openModesFor(k.info.custom ? await k.getCaps() : null);
        const hit = Object.entries(modes).find(([, name]) => name.toLowerCase() === effect.toLowerCase());
        if (!hit) throw new Error(`effect is one of: ${Object.values(modes).join(', ')}`);
        const changes = { mode: Number(hit[0]), ...rest };
        if (!color && !rainbow) Object.assign(changes, { r: 0, g: 0, b: 0, rainbow: false, presetColour: null });
        return k.setLighting(colourChanges(changes, { color, rainbow }));
      },
    }, {
      name: 'set_key_colors',
      description: 'Store a per-key colour picture (slot 0-4) and show it. colors maps key names or slots to hex colours; '
        + 'keys not listed are off unless defaultColor is given. ' + WRITE_NOTE,
      input: {
        picture: z.number().int().min(0).max(4),
        colors: z.record(z.string(), hex),
        defaultColor: hex.optional(),
        show: z.boolean().optional().describe('switch lighting to this picture, default true'),
      },
      run: async (k, { picture, colors, defaultColor, show = true }) => {
        const rgb = [];
        if (defaultColor) (await k.listKeys()).forEach((x) => { rgb[x.slot] = rgbOf(defaultColor); });
        const names = Object.keys(colors);
        (await k.resolveSlots(names)).forEach((s, i) => { rgb[s] = rgbOf(colors[names[i]]); });
        await k.setPicture(picture, rgb);
        return { picture, keys: rgb.filter(Boolean).length, lighting: show ? await k.showPicture(picture) : undefined };
      },
    }, {
      name: 'get_lighting_layers',
      description: 'Lighting layers: up to three effects stacked over the lighting effect (layer 1 = what get_lighting shows), '
        + 'drawn and stored on the keyboard. Returns enabled (the stack on / off) and layers 2..4: on, effect (name) and mode, '
        + 'speed 0-4, brightness 0-4, color, rainbow, direction 0-3 (Wave: right, left, down, up), blend (over, add, multiply, max), '
        + 'opacity 0-100 %, keys ("all" or key names); plus effects, the ones a layer can be on this firmware. ' + OPEN_FW,
      run: (k) => k.getLightingLayers(),
    }, {
      name: 'set_lighting_layers',
      description: 'Stack lighting effects on the keyboard: layer 1 is the lighting effect (set_lighting / set_board_effect); layers 2..4 go '
        + 'over it in order, each any effect the firmware draws (Reactive, Ripple, Starlight, Per-key colour, Wave, Gravity...) on the keys you '
        + 'give, blended: over = covers what is under, add = adds light (good for reactive effects over a base), multiply = tints / darkens, '
        + 'max = the brighter one; opacity 0-100 %. Only the layers you list change (a listed layer is on unless on: false), and only the settings you give (replace: true switches '
        + 'the unlisted ones off). Example: a wave base + white Reactive added + Per-key colour on WASD: '
        + '[{ effect: "Reactive", blend: "add", color: "#ffffff" }, { effect: "Per-key colour", keys: ["W","A","S","D"] }]. '
        + 'A stateful layer that no longer fits the keyboard\'s memory is skipped. ' + WRITE_NOTE + ' ' + OPEN_FW,
      input: {
        enabled: z.boolean().optional().describe('the whole stack on / off (layers stay stored)'),
        replace: z.boolean().optional().describe('true: layers 2..4 not listed are switched off'),
        layers: z.array(z.object({
          layer: z.number().int().min(2).max(4).optional().describe('2..4; default: its place in the list (first = 2)'),
          on: z.boolean().optional().describe('default true: a listed layer is shown; false switches it off'),
          effect: z.union([z.string(), z.number().int()]).optional().describe('effect name (see get_lighting_layers effects) or mode number'),
          speed: z.number().int().min(0).max(4).optional(),
          brightness: z.number().int().min(0).max(4).optional(),
          color: hex.optional().describe('hex colour like "ff0000" (single-colour effects)'),
          rainbow: z.boolean().optional().describe('multi-colour instead of the colour'),
          direction: z.number().int().min(0).max(3).optional().describe('Wave: 0 right, 1 left, 2 down, 3 up'),
          blend: z.enum(['over', 'add', 'multiply', 'max']).optional(),
          opacity: z.number().int().min(0).max(100).optional().describe('percent'),
          keys: z.union([z.literal('all'), z.array(z.union([z.string(), z.number().int()]))]).optional().describe('"all" or key names / slots'),
        })).max(3).optional(),
      },
      run: (k, { replace, ...spec }) => k.setLightingLayers({
        ...spec, ...(spec.layers && { layers: spec.layers.map((l) => ({ ...l, ...(l.color && { color: l.color.startsWith('#') ? l.color : `#${l.color}` }) })) }),
      }, { replace: replace === true }),
    }];
  },
  cli: [{
    name: 'lighting',
    help: '  lighting                     current lighting',
    run: async (kb, rest, f, { out }) => out(await kb.getLighting(), (d) => console.log(d)),
  }, {
    name: 'set-lighting',
    help: '  set-lighting [--mode n] [--speed 0-4] [--brightness 0-4] [--option n]\n'
      + '               [--color rrggbb | --rainbow | --preset 0-6]',
    run: async (kb, rest, f, { num }) => console.log(await kb.setLighting(cliChanges(f, num))),
  }, {
    name: 'picture',
    help: '  picture <0-4> --color rrggbb [--keys Q,W,E]   store per-key colours (others off)',
    run: async (kb, rest, f, { num }) => {
      if (!/^[0-9a-f]{6}$/i.test(f.color || '')) throw new Error('picture needs --color rrggbb');
      const rgb = rgbOf(f.color);
      const slots = typeof f.keys === 'string' ? await kb.resolveSlots(f.keys.split(',')) : (await kb.listKeys()).map((k) => k.slot);
      const colours = [];
      slots.forEach((s) => { colours[s] = rgb; });
      await kb.setPicture(num(rest[0], 'picture'), colours);
      return console.log(`picture ${rest[0]} stored (${slots.length} keys). Show it: show-picture ${rest[0]}`);
    },
  }, {
    name: 'show-picture',
    help: '  show-picture <0-4>           switch lighting to a stored picture',
    run: async (kb, rest, f, { num }) => console.log(await kb.showPicture(num(rest[0], 'picture'))),
  }, {
    name: 'lighting-layers',
    help: '  lighting-layers              the lighting layers 2..4 over the effect (open firmware)',
    run: async (kb, rest, f, { out }) => out(await kb.getLightingLayers(), (d) => console.log(JSON.stringify(d, null, 2))),
  }, {
    name: 'set-lighting-layers',
    help: '  set-lighting-layers <json> [--replace]   e.g. \'{"layers":[{"effect":"Reactive","blend":"add","on":true}]}\'',
    run: async (kb, rest, f) => {
      let spec;
      try { spec = JSON.parse(rest.join(' ')); } catch { throw new Error('set-lighting-layers takes JSON: {"enabled":true,"layers":[...]}'); }
      return console.log(JSON.stringify(await kb.setLightingLayers(spec, { replace: Boolean(f.replace) }), null, 2));
    },
  }],
});
