// Per-key light from the PC (open firmware): the overlay (0xFB, colours on top of the running effect
// for a while, caps 'overlay') and Live mode frames (0xF5, the PC draws every LED, caps 'liveFrames'),
// plus the custom lighting modes (live / droplet). REST: POST /api/custom/mode, /api/custom/frame;
// MCP: set_key_overlay. The Synth plugin lights keys through setOverlay.
const P = require('./protocol');
const { CUSTOM_MODE, customModePacket } = require('../../protocol/open');

const methods = {
  // 'droplet' (rendered on the keyboard from key depth) or 'live' (PC-streamed frames).
  async setCustomMode(name, brightness = 4, rgb = [0, 0, 0]) {
    this._requireCustom();
    const mode = CUSTOM_MODE[name];
    if (mode === undefined) throw Object.assign(new Error(`mode is ${Object.keys(CUSTOM_MODE).join(' or ')}`), { status: 400 });
    await this.t.writeSetting(customModePacket(mode, brightness, rgb));
  },

  // Per-key colours over the running effect for ttlMs; [0,0,0] = leave alone.
  async setOverlay(rgbByLed, ttlMs = 2000) {
    this._requireCustom();
    for (const pkt of P.overlayPackets(rgbByLed, ttlMs)) await this.t.send(pkt);
  },

  async clearOverlay() {
    this._requireCustom();
    await this.t.send(P.clearOverlayPacket());
  },

  // One frame for Live mode: rgbByLed[i] = [r, g, b] in LED chain order.
  // Latest frame wins, as with setLiveColor.
  sendLiveFrame(rgbByLed) {
    this._requireCustom();
    this._frame = rgbByLed;
    if (this._frameBusy) return;
    this._frameBusy = true;
    (async () => {
      try {
        while (this._frame) {
          const f = this._frame;
          this._frame = null;
          for (const pkt of P.liveFramePackets(f)) await this.t.send(pkt);
        }
      } catch {
        // a dropped frame is fine; the next call sends again
      } finally {
        this._frameBusy = false;
      }
    })();
  },
};

const routes = {
  'POST /api/custom/mode': async (body, { keyboard, intIn }) => {
    const k = await keyboard();
    const rgb = /^#?[0-9a-f]{6}$/i.test(body.color ?? '') ? (() => { const v = parseInt(body.color.replace('#', ''), 16); return [v >> 16, (v >> 8) & 0xff, v & 0xff]; })() : [0, 0, 0];
    await k.setCustomMode(String(body.mode), intIn(body.brightness ?? 4, 0, 4, 'brightness'), rgb);
    return { ok: true };
  },
  'POST /api/custom/frame': async (body, { keyboard, httpError }) => {
    const k = await keyboard();
    if (!Array.isArray(body.rgb) || !body.rgb.length || body.rgb.length > 128
      || !body.rgb.every((c) => Array.isArray(c) && c.length === 3 && c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255))) {
      throw httpError(400, 'rgb is up to 128 [r, g, b] triples');
    }
    k.sendLiveFrame(body.rgb);
    return { ok: true };
  },
};

const mcp = ({ z, OPEN_FW }) => [{
  name: 'set_key_overlay',
  description: 'Light chosen keys on top of the running lighting effect for a while (e.g. notifications). ' + OPEN_FW,
  input: {
    colors: z.record(z.string(), z.string().regex(/^#?[0-9a-fA-F]{6}$/)).describe('LED index -> hex colour'),
    seconds: z.number().min(0.1).max(25).optional(),
  },
  run: async (k, { colors, seconds = 2 }) => {
    const caps = await k.getCaps();
    const rgb = Array.from({ length: caps.leds }, () => [0, 0, 0]);
    for (const [led, hex] of Object.entries(colors)) {
      const i = Number(led);
      if (!Number.isInteger(i) || i < 0 || i >= caps.leds) throw new Error(`LED index ${led} out of range 0..${caps.leds - 1}`);
      const v = parseInt(hex.replace('#', ''), 16);
      rgb[i] = [v >> 16, (v >> 8) & 0xff, v & 0xff];
    }
    await k.setOverlay(rgb, seconds * 1000);
    return { leds: Object.keys(colors).length, seconds };
  },
}];

module.exports = { id: 'overlay', needs: ['overlay', 'liveFrames'], protocol: P, methods, routes, mcp };
