// Text keys (open firmware 0xFE 13 / 14, caps 'textKeys'): 64 strings the keyboard types by itself
// when a key set to TextN is pressed. REST: POST /api/texts, POST /api/text/set; MCP: get_text_keys,
// set_text_key, set_text_typing (the firmware option textTyping, caps 'textTyping'). Key action rules that type a text (engine 7) use the same slots (key-actions).
const P = require('./protocol');

const methods = {
  async getText(index) {
    this._requireCustom();
    return P.table.read(this.t, { index });
  },

  async getTexts() {
    const out = [];
    for (let i = 0; i < P.TEXT_COUNT; i++) out.push(await this.getText(i));
    return out;
  },

  // The keyboard keeps it (saved on its own shortly after).
  async setText(index, text) {
    this._requireCustom();
    await P.table.write(this.t, { index: P.table.checkIndex(index) }, text);
    return this.getText(index);
  },
};

const routes = {
  'POST /api/texts': async (body, { keyboard, httpError }) => {
    const k = await keyboard();
    if (!k.info.custom || !(await k.getCaps()).features.includes('textKeys')) throw httpError(400, 'text keys need a newer open firmware');
    return { texts: await k.getTexts(), max: P.TEXT_MAX_LEN };
  },
  'POST /api/text/set': async (body, { keyboard, httpError, intIn }) => {
    const k = await keyboard();
    const index = intIn(body.index, 0, P.TEXT_COUNT - 1, 'index');
    try {
      return { index, text: await k.setText(index, String(body.text ?? '')) };
    } catch (e) {
      throw e.status ? e : httpError(400, e.message);
    }
  },
};

// refuses stock firmware and an open firmware without the CAPS feature; returns the caps
async function needFeature(k, feature, what, OPEN_FW) {
  if (!k.info.custom) throw new Error(`${what}: ${OPEN_FW}`);
  const caps = await k.getCaps();
  if (!caps.features.includes(feature)) throw new Error(`${what} needs a newer open firmware (feature "${feature}")`);
  return caps;
}

const mcp = ({ z, WRITE_NOTE, OPEN_FW }) => [{
  name: 'get_text_keys',
  description: 'Text keys: the 64 strings (0-63) the keyboard types by itself, plus the text typing mode (textTyping: what other '
    + 'keys do while a text is typing) and unicode (how non-US characters are typed). A key remapped to TextN (remap_key, '
    + `on any layer: base, fn, fn2..fn4, l1..l3) types string N when pressed. Open firmware feature "textKeys". ${OPEN_FW}`,
  run: async (k) => {
    const caps = await needFeature(k, 'textKeys', 'Text keys', OPEN_FW);
    const o = await k.getFirmwareOptions();
    return { texts: (await k.getTexts()).map((text, index) => ({ index, text })).filter((x) => x.text), maxBytes: P.TEXT_MAX_LEN,
      textTyping: caps.features.includes('textTyping') ? o.textTyping : 'keep (this firmware has no text typing mode)', unicode: o.unicode };
  },
}, {
  name: 'set_text_key',
  description: 'Set string N (0-63, up to 119 bytes of UTF-8; "" empties it) that the keyboard types when a TextN key is pressed. Plain characters are typed '
    + 'with the US layout; others (accents, symbols, emoji, lenny faces) through the system Unicode input set by set_firmware_options unicode '
    + '(windows needs HKCU Input Method EnableHexNumpad=1). Then put it on a key: remap_key value "TextN"; a key action rule types one '
    + `with do: { text } (key action engine 7). ${WRITE_NOTE} ${OPEN_FW}`,
  input: { index: z.number().int().min(0).max(63), text: z.string().max(119) },
  run: async (k, { index, text }) => {
    await needFeature(k, 'textKeys', 'Text keys', OPEN_FW);
    return { index, text: await k.setText(index, text) };
  },
}, {
  name: 'set_text_typing',
  description: 'Text typing mode: what the other keys do while a text key is typing its string. keep: they keep working (default); '
    + 'block: ignored until the text is done (Esc stops the text); stop: any key press stops the text, then works as usual. '
    + `Same as set_firmware_options textTyping. Open firmware feature "textTyping". ${OPEN_FW}`,
  input: { mode: z.enum(require('../../protocol').TEXT_TYPING_MODES) },
  run: async (k, { mode }) => {
    await needFeature(k, 'textTyping', 'The text typing mode', OPEN_FW);
    return { textTyping: (await k.setFirmwareOptions({ textTyping: mode })).textTyping };
  },
}];

module.exports = { id: 'texts', needs: ['textKeys'], protocol: P, methods, routes, mcp,
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
};
