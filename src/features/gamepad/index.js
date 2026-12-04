// The gamepad the keyboard itself presents to games (open firmware 0xFD, caps 'gamepad'): settings on
// the schema block 'gamepad' (protocol.js), bindings slot -> target. MCP get_board_gamepad /
// set_board_gamepad; generated: /api/settings/gamepad. (POST /api/gamepad/board/get|set and the PC-side
// analog engine stay in the server: they follow the Analog page's saved mapping.)
const { defineFeature } = require('../../base/feature');
const P = require('./protocol');

const { block } = P;

const methods = {
  // Keys drive a HID gamepad computed on the keyboard: games see it without
  // this program running. { enabled, keysStopTyping, curve, deadzoneMm, fullMm,
  // buttonMm, bindings: [{ slot, target }] }; with caps 'gamepadPlus' also points (custom
  // curve), antiDeadzone, square, snappy, diagonalDeg (see analog.js, the same math).
  async getBoardGamepad() {
    this._requireCustom();
    const out = P.parseGamepad(await this.t.query(P.gamepadGetPacket()));
    out.bindings = [];
    for (let start = 0; start < P.SLOTS; start += 56) {
      const r = await this.t.query(P.gamepadGetBindPacket(start));
      for (let i = 0; i < r[3]; i++) {
        const v = r[8 + i];
        if (v > 0 && v <= P.GAMEPAD_TARGETS.length) out.bindings.push({ slot: start + i, target: P.GAMEPAD_TARGETS[v - 1] });
      }
    }
    return out;
  },

  // Writes settings and (when given) the full binding list. Bindings replace all.
  async setBoardGamepad({ bindings, ...settings }) {
    this._requireCustom();
    const cur = P.parseGamepad(await this.t.query(P.gamepadGetPacket()));
    const next = { ...cur, ...settings };
    // older open firmware refuses curve 4 and ignores [11..]: ask for these only where they exist
    const plus = next.curve === 'custom' || next.antiDeadzone || next.square || next.snappy || next.diagonalDeg;
    if (plus && !(await this.getCaps()).features.includes('gamepadPlus')) {
      throw Object.assign(new Error('The custom curve, anti-deadzone, square output, snappy joystick and diagonal angle need a newer open firmware'), { status: 400 });
    }
    // the USB gamepad mode (caps 'xinput'): older firmware refuses the whole write for anything but hid
    if (next.output === undefined || next.output === null) next.output = 'hid';
    if (!P.GAMEPAD_OUTPUTS.includes(next.output)) {
      throw Object.assign(new Error(`output is ${P.GAMEPAD_OUTPUTS.join(', ')}`), { status: 400 });
    }
    if (next.output !== 'hid' && !(await this.getCaps()).features.includes('xinput')) {
      throw Object.assign(new Error('The XInput and off gamepad modes need a newer open firmware (feature "xinput")'), { status: 400 });
    }
    const pkts = [P.gamepadSetPacket(next)];
    if (bindings) pkts.push(...P.gamepadBindPackets(bindings));
    for (const pkt of pkts) await this.t.query(pkt);
    const out = await this.getBoardGamepad();
    // a new mode re-enumerates the keyboard once the save is done (~1.5 s): say so, callers reconnect
    if (next.output !== cur.output) out.reconnects = true;
    return out;
  },
};

const mm = (z, max) => z.number().min(0).max(max);

module.exports = defineFeature({
  id: 'gamepad',
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
  needs: ['gamepad', 'gamepadPlus'],
  protocol: P,
  methods,
  settings: [{ block, get: (k) => k.getBoardGamepad(), set: (k, c) => k.setBoardGamepad(c), mcp: false, cli: false }],
  mcp: ({ server, z, tool, OPEN_FW }) => {
    const keyArg = z.union([z.string(), z.number().int()]);
    server.registerTool('get_board_gamepad', {
      description: 'On-board analog gamepad: whether it runs, response settings, key bindings and the USB gamepad mode '
        + '(output hid / xinput / off, activeOutput = the mode in use). ' + OPEN_FW,
    }, tool(async (k) => k.getBoardGamepad()));

    server.registerTool('set_board_gamepad', {
      description: 'Configure the gamepad the keyboard itself presents to games (no PC software needed). '
        + 'Partial: only the fields given change; everything else (curve, response, bindings) stays as it is on the keyboard. '
        + 'Controller mode on / off: { enabled: true } / { enabled: false } (the keys keep their bindings); with output to pick '
        + 'the kind: { enabled: true, output: "hid" } game controller, { enabled: true, output: "xinput" } Xbox controller. '
        + 'bindings replaces all bindings when given. Targets: ' + P.GAMEPAD_TARGETS.join(' ') + '. ' + OPEN_FW,
      inputSchema: {
        enabled: z.boolean().optional().describe('controller mode: true = the bound keys drive the gamepad, false = off (bindings kept)'),
        keysStopTyping: z.boolean().optional().describe('bound keys stop typing while the gamepad runs'),
        curve: z.enum(['linear', 'smooth', 'aggressive', 'instant', 'custom']).optional(),
        deadzoneMm: mm(z, 4).optional(), fullMm: mm(z, 4).optional(), buttonMm: mm(z, 4).optional(),
        points: z.array(z.tuple([z.number().int().min(0).max(255), z.number().int().min(0).max(255)])).length(4).optional()
          .describe("custom curve: 4 [x, y] points 0..255, x from the dead zone to full press, y the output, left to right"),
        antiDeadzone: z.number().int().min(0).max(100).optional().describe('% where sticks and triggers start once pressed (beats a game\'s own dead zone)'),
        square: z.boolean().optional().describe('full diagonal gives full x and y (square stick)'),
        snappy: z.boolean().optional().describe('opposite keys on one axis: the deeper one wins instead of cancelling'),
        diagonalDeg: z.number().int().min(0).max(80).optional().describe('0 = off, else 10..80: where two equal keys point'),
        mouseSpeed: z.number().int().min(20).max(5100).optional().describe('analog mouse top speed, px/s (mouse-* targets, caps analogMouse)'),
        output: z.enum(['hid', 'xinput', 'off']).optional().describe('USB gamepad mode (caps xinput): hid = DirectInput gamepad, works on every '
          + 'device (default); xinput = Xbox 360 controller, every Windows PC game sees it with Windows\' own driver (not Linux / Android / '
          + 'consoles); off = no gamepad on USB. Changing it reconnects the keyboard (~2 s, the reply says reconnects: true); '
          + 'Fn+Ctrl+X on the keyboard cycles the gamepad off -> on (hid) -> on (xinput) -> off, which also sets enabled (older firmware: switches hid / xinput). The reply\'s activeOutput is the mode in use, xinputFellBack true '
          + 'when the PC never took the XInput controller up (hid until the next replug)'),
        bindings: z.array(z.object({ key: keyArg, target: z.string() })).optional(),
      },
    }, tool(async (k, { bindings, ...given }) => {
      const settings = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined));   // partial: only what was given
      const b = bindings && await Promise.all(bindings.map(async ({ key, target }) => ({ slot: (await k.resolveSlots([key]))[0], target })));
      return k.setBoardGamepad({ ...settings, ...(b && { bindings: b }) });
    }));
  },
});
