// Macros (stock 0x0B / 0x8B, 16 of them): a list of key presses with delays, assigned to a key as
// MacroN. REST: POST /api/macro/get, /api/macro/set; MCP: get_macro, set_macro (text or steps), set_macro_text
// (text only, the older name); CLI: macro, set-macro.
const P = require('./protocol');
const { textToSteps, describeSteps, parseKey } = require('../../keys');

const methods = {
  // Firmware 5.04 reads macros at twice the stride it stores them (verified:
  // GET 1 returns macro 2), so macro n is read with index n/2 and odd macros
  // cannot be read back at all. Playback is unaffected. Returns null for odd.
  // The open firmware keeps that stride and serves odd macro n at GET 8 + (n-1)/2.
  async getMacro(index) {
    P.checkMacroIndex(index);
    if (index % 2 && !this.info.custom) return null;
    return P.table.read(this.t, { getIndex: index % 2 ? 8 + (index - 1) / 2 : index / 2 });
  },

  // steps: [{ usage, down, delayMs }]. Assign it with setKey(slot, [9, mode, index, 0]).
  // Returns the macro read back, or null for odd indexes (see getMacro).
  async setMacro(index, steps, repeat = 1) {
    P.checkMacroIndex(index);
    await P.table.write(this.t, { index }, P.encodeMacro(steps, repeat));
    return this.getMacro(index);
  },
};

const routes = {
  'POST /api/macro/get': async (body, { keyboard, intIn }) => {
    const m = await (await keyboard()).getMacro(intIn(body.index, 0, 15, 'index'));
    return m ? { ...m, text: describeSteps(m.steps) } : { unreadable: true };
  },
  'POST /api/macro/set': async (body, { keyboard, httpError, intIn }) => {
    const index = intIn(body.index, 0, 15, 'index');
    if (typeof body.text !== 'string' || !body.text.length || body.text.length > 60) throw httpError(400, 'text is 1..60 characters');
    let steps;
    try { steps = textToSteps(body.text, intIn(body.delayMs ?? 15, 1, 1000, 'delayMs')); } catch (e) { throw httpError(400, e.message); }
    const m = await (await keyboard()).setMacro(index, steps, intIn(body.repeat ?? 1, 1, 100, 'repeat'));
    return m ? { ...m, text: describeSteps(m.steps) } : { stored: true, unreadable: true };
  },
};

const mcp = ({ z, WRITE_NOTE }) => [{
  name: 'get_macro',
  description: 'Read macro 0-15. Firmware 5.04 cannot read back odd-numbered macros (they still play).',
  input: { index: z.number().int().min(0).max(15) },
  run: async (k, { index }) => {
    const m = await k.getMacro(index);
    return m ? { ...m, readable: describeSteps(m.steps) } : { index, note: 'odd macros cannot be read back on this firmware' };
  },
}, {
  name: 'set_macro_text',
  description: 'Store macro 0-15 that types the given text (US layout). Assign it to a key with remap_key value "Macro<n>". '
    + WRITE_NOTE,
  input: {
    index: z.number().int().min(0).max(15),
    text: z.string().min(1).max(60),
    repeat: z.number().int().min(1).max(100).optional(),
    delayMs: z.number().int().min(1).max(1000).optional(),
  },
  run: async (k, { index, text, repeat = 1, delayMs = 15 }) => {
    const m = await k.setMacro(index, textToSteps(text, delayMs), repeat);
    return { index, stored: true, steps: m ? m.steps.length : 'not readable (odd index)' };
  },
}, {
  name: 'set_macro',
  description: 'Store macro 0-15 (stock and open firmware): text it types (US layout, 1-60 plain characters), or steps '
    + '[{ key, down, delayMs? }] (one plain key per step, a modifier is held by its own down / up steps; at most 256 bytes). '
    + 'Assign it to a key with remap_key value "Macro<n>" (repeat), "Macro<n>:toggle" or "Macro<n>:hold". For long or '
    + 'non-US text use a text key (set_text_key) instead. ' + WRITE_NOTE,
  input: {
    index: z.number().int().min(0).max(15),
    text: z.string().min(1).max(60).optional(),
    steps: z.array(z.object({ key: z.string(), down: z.boolean(), delayMs: z.number().int().min(1).max(65535).optional().describe('ms after this step') })).min(1).optional()
      .describe('e.g. [{ key: "LShift", down: true }, { key: "A", down: true }, { key: "A", down: false }, { key: "LShift", down: false }]'),
    repeat: z.number().int().min(1).max(100).optional().describe('times it plays per press (default 1)'),
    delayMs: z.number().int().min(1).max(1000).optional().describe('ms between steps (default 15)'),
  },
  run: async (k, { index, text, steps, repeat = 1, delayMs = 15 }) => {
    if ((text === undefined) === (steps === undefined)) throw new Error('give text or steps');
    const list = text !== undefined ? textToSteps(text, delayMs) : steps.map((s, i) => {
      const v = parseKey(s.key);
      if (v[0] !== 0 || v[1] !== 0 || v[3] !== 0 || !v[2]) throw new Error(`step ${i + 1}: ${s.key} is not a plain key`);
      return { usage: v[2], down: s.down, delayMs: s.delayMs ?? delayMs };
    });
    const m = await k.setMacro(index, list, repeat);
    return { index, stored: true, steps: m ? describeSteps(m.steps) : 'not readable (odd index on stock firmware)' };
  },
}];

const cli = [{
  name: 'macro',
  help: '  macro <0-31>                 show a macro',
  run: async (kb, rest, f, { out, num }) => {
    const m = await kb.getMacro(num(rest[0], 'index'));
    if (!m) return console.log('odd macros cannot be read back on this firmware (playback works)');
    return out(m, (d) => console.log(`repeat ${d.repeat}: ${describeSteps(d.steps) || '(empty)'}`));
  },
}, {
  name: 'set-macro',
  help: '  set-macro <0-31> --text "hello" [--repeat n] [--delay ms]',
  run: async (kb, rest, f, { num }) => {
    if (typeof f.text !== 'string') throw new Error('set-macro needs --text');
    const steps = textToSteps(f.text, f.delay ? num(f.delay, 'delay') : 15);
    const m = await kb.setMacro(num(rest[0], 'index'), steps, f.repeat ? num(f.repeat, 'repeat') : 1);
    return console.log(`macro ${rest[0]}: ${m ? `${m.steps.length} steps stored` : 'stored (odd macros cannot be read back)'}. Assign: remap <key> Macro${rest[0]}`);
  },
}];

module.exports = { id: 'macros', protocol: P, methods, routes, mcp, cli,
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
};
