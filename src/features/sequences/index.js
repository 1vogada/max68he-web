// Play sequence: the keyboard plays a timed list of key / mouse input on its own clock. Older open firmware:
// 0xEF with a RAM buffer (caps 'sequence'). Script VM 5 (caps 'seqProgram', board 2755 since 2026-10-29): the
// steps are a section of the on-keyboard program (same 5 bytes a step), uploaded unsaved next to the script and
// the key maps (kept byte for byte), then played with 0xED 8; playing the same steps again uploads nothing.
// Text form and timeline: sequence.js; packets: protocol.js.
// REST: POST /api/sequence/play { text | steps, stopOnKey }, POST /api/sequence/stop,
// GET /api/sequence/status, POST /api/sequence/preview { text } -> { lengthMs, moves } (for the plot).
// MCP: play_sequence, stop_sequence.
const P = require('./protocol');
const PP = require('../../vm/program-parts');
const { parseSequence, sequenceMs, hasGlide, timeline } = require('./sequence');

const MAX_TEXT = 20000;
const MAX_STEPS = 2000;
const userError = (msg) => Object.assign(new Error(msg), { status: 400 });

const methods = {
  // steps: text / JSON for sequence.js, or parsed [{ delay, type, a, b }]. Clears, uploads in
  // chunks, plays; returns the status. The keyboard lets go of everything at the end.
  async _requireSequence() {
    this._requireCustom();
    const { features } = await this.getCaps();
    if (!features.includes('sequence') && !features.includes('seqProgram')) throw userError('Play sequence needs a newer open firmware');
    return features;
  },

  // VM 5: [ED, 8, op] -> the status (throws on a refusal)
  async _seqVmQuery(op, stopOnKey, own) {
    const r = await this.t.query(P.seqVmPacket(op, stopOnKey, own));
    if (r[0] !== 0xed) throw new Error('the keyboard did not answer the sequence command');
    const st = P.parseSeqVmStatus(r);
    if (st.error) throw userError(`keyboard refused the sequence: ${st.error}`);
    return st;
  },

  // VM 5: the steps into the running program (the script's code, key maps and stored setup stay), unless they
  // are there already. A one-off: section SEQ_ONCE, an unsaved upload (the kept program comes back at the next
  // replug). own: the program's own sequence (SEQ, what playSequence() in the script plays), kept with the program
  // so it works with no PC. Warm: the rule walker keeps its state, so active modes and held keys stay.
  async _seqVmLoad(list, { own = false } = {}) {
    const bytes = P.seqBytes(list);
    const st = await this.scriptStatus();
    const now = st.length ? await this.readScript() : [];
    const have = PP.sequenceOf(now, { own });
    if (st.state === 'running' && (!own || st.saved) && have && have.length === bytes.length && have.every((b, i) => b === bytes[i])) return;
    const prog = PP.withSequence(now, bytes, { own });
    if (prog.length > st.progMax) throw userError(`${list.length} steps do not fit next to the program (${prog.length} of ${st.progMax} bytes)`);
    let source = null;
    if (st.srcLength) {
      const s = await this.readScriptSetup().catch(() => null);
      if (s?.kind === 'tree') source = { text: s.bytes, kind: 'tree' };
      else if (s) source = { text: s.text, kind: s.kind, ...(s.tree && { tree: s.tree }) };
    }
    await this.uploadScript(prog, { save: own, source, keepKeyActions: false, warm: true });
  },

  async _seqQuery(pkt) {
    const st = P.parseSeqStatus(await this.t.query(pkt));
    if (st.error) throw userError(`keyboard refused the sequence: ${st.error}`);
    return st;
  },

  // save (script VM 5): keep the steps with the program as its own sequence (what playSequence() in the
  // on-keyboard script plays, with no PC) instead of playing them now
  async playSequence(steps, { stopOnKey = false, save = false } = {}) {
    const list = Array.isArray(steps) && steps.every((s) => Number.isInteger(s?.type)) ? steps : parseSequence(steps);
    const features = await this._requireSequence();
    if (hasGlide(list) && !features.includes('sequenceGlide')) {
      throw userError('Mouse glides ("move dx dy over 500ms") need a newer open firmware; a plain "move dx dy" works');
    }
    if (save && !features.includes('seqProgram')) throw userError('Keeping a sequence with the on-keyboard program needs script VM 5 firmware (feature "seqProgram")');
    if (save) {
      await this._seqVmLoad(list, { own: true });
      return { ...(await this.sequenceStatus()), saved: true, lengthMs: sequenceMs(list) };
    }
    if (!features.includes('sequence')) {          // VM 5: in the program
      await this._seqVmLoad(list);
      await this._seqVmQuery(P.SEQ_VM.PLAY, stopOnKey);
      return { ...(await this.sequenceStatus()), lengthMs: sequenceMs(list) };
    }
    const st = await this._seqQuery(P.seqPacket(P.SEQ.CLEAR));
    if (list.length > st.capacity) throw userError(`${list.length} steps, the keyboard holds ${st.capacity}`);
    for (const pkt of P.seqAppendPackets(list)) await this._seqQuery(pkt);
    await this._seqQuery(P.seqPlayPacket(stopOnKey));
    return { ...(await this.sequenceStatus()), lengthMs: sequenceMs(list) };
  },

  async stopSequence() {
    const features = await this._requireSequence();
    if (!features.includes('sequence')) return this._seqVmQuery(P.SEQ_VM.STOP);
    return this._seqQuery(P.seqPacket(P.SEQ.STOP));
  },

  // { playing, stopOnKey, step, steps, capacity, ended: done|stopped|key pressed|blocked|cleared|null }
  async sequenceStatus() {
    const features = await this._requireSequence();
    if (!features.includes('sequence')) return this._seqVmQuery(P.SEQ_VM.STATUS);
    return this._seqQuery(P.seqPacket(P.SEQ.STATUS));
  },
};

// Parsing and the caps check are in the methods; here only the request shape is checked.
const routes = {
  'POST /api/sequence/play': async (body, { keyboard, httpError }) => {
    const { text, steps, stopOnKey, save } = body ?? {};
    if ((text === undefined) === (steps === undefined)) throw httpError(400, 'give text or steps');
    if (text !== undefined && (typeof text !== 'string' || text.length > MAX_TEXT)) throw httpError(400, `text is a string of up to ${MAX_TEXT} characters`);
    if (steps !== undefined && (!Array.isArray(steps) || steps.length > MAX_STEPS)) throw httpError(400, `steps is a list of up to ${MAX_STEPS}`);
    if (stopOnKey !== undefined && typeof stopOnKey !== 'boolean') throw httpError(400, 'stopOnKey is true or false');
    if (save !== undefined && typeof save !== 'boolean') throw httpError(400, 'save is true or false');
    const k = await keyboard();
    try {
      return await k.playSequence(text ?? steps, { stopOnKey: !!stopOnKey, save: !!save });
    } catch (e) {
      if (e.status || e.device) throw e;             // keyboard trouble keeps its own status
      throw httpError(400, e.message);               // a mistake in the sequence is the request's
    }
  },
  // where the pointer goes (for the editor's preview); parses only, never touches the keyboard.
  // A mistake in the text is a normal answer { error } (the editor shows it while typing).
  'POST /api/sequence/preview': async (body, { httpError }) => {
    const { text } = body ?? {};
    if (typeof text !== 'string' || text.length > MAX_TEXT) throw httpError(400, `text is a string of up to ${MAX_TEXT} characters`);
    try {
      const { lengthMs, moves } = timeline(parseSequence(text));
      return { lengthMs, moves };
    } catch (e) { return { error: e.message }; }
  },
  'GET /api/sequence/status': async (body, { keyboard }) => (await keyboard()).sequenceStatus(),
};

const SEQ_NOTE = 'In online games with anti-cheat, automated input can break their rules.';

const mcp = ({ z, OPEN_FW, tool }) => [{
  // with text: parse only (no keyboard needed), as the Sequence page's preview
  name: 'get_sequence_status',
  description: 'Without text: whether a sequence is playing on the keyboard and how far it is (open firmware feature "sequence"). '
    + 'With text: check a play_sequence text without playing it (never touches the keyboard): its steps, length in ms and pointer moves, or the error. '
    + OPEN_FW,
  input: { text: z.string().max(MAX_TEXT).optional().describe('a sequence in the play_sequence text form, to check') },
  raw: true,
  run: async (args) => {
    if (args?.text === undefined) return tool((k) => k.sequenceStatus())(args);
    const reply = (data, isError) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], ...(isError && { isError: true }) });
    try {
      const steps = parseSequence(args.text);
      return reply({ ok: true, steps: steps.length, ...timeline(steps) });
    } catch (e) { return reply({ ok: false, error: e.message }, true); }
  },
}, {
  name: 'play_sequence',
  description: 'The keyboard plays a timed sequence of key (and mouse) input on its own clock, so the PC sees real input with exact timing. '
    + 'Text: statements split by ";" or new lines: "W down; 120ms; Space tap; 30ms; release", "Ctrl+C tap", "Space tap 50ms", "click L", '
    + '"mouse down R", "move 10 -5", "wheel 2", "1.5s". Or JSON steps [{ delay, event: down|up|tap|release|click|mouseDown|mouseUp|move|wheel|wait, key, button, dx, dy, notches }]. '
    + 'Mouse glides (firmware caps "sequenceGlide") move the pointer gradually instead of in one jump: "move 300 0 over 500ms" (linear), '
    + '"move 0 -200 over 1s ease out" (ease in|out|inout [P 0.3..8, default 2]), "move 100 100 over 400ms sine", "... expo [K -20..20, not 0, default 5]", '
    + '"... smooth", "move 200 0 over 800ms curve points 0,0 64,200 192,230 255,255" (4 x,y points 0..255, x not going down). '
    + 'A glide runs in the background (the next step follows at once; up to 4 at a time) and the sequence ends after it. '
    + 'JSON: { event: "move", dx, dy, over: ms, curve: linear|easeIn|easeOut|easeInOut|sine|expo|smooth|points, power, points: [[x,y] x4] }. '
    + `Up to 512 steps (script VM 5 firmware, caps "seqProgram": the steps go into the on-keyboard program, which restarts when a new sequence is loaded); everything is let go at the end. ${SEQ_NOTE} ${OPEN_FW}`,
  input: {
    text: z.string().optional().describe('the sequence in the text form'),
    steps: z.array(z.record(z.string(), z.any())).optional().describe('the sequence as JSON steps (instead of text)'),
    stopOnKey: z.boolean().optional().describe('stop as soon as a key is pressed on the keyboard'),
    save: z.boolean().optional().describe('script VM 5 firmware (feature "seqProgram"): instead of playing it now, keep the sequence with the on-keyboard program, so playSequence() in the script plays it with no PC (survives a replug)'),
  },
  run: (k, { text, steps, stopOnKey = false, save = false }) => {
    if ((text === undefined) === (steps === undefined)) throw new Error('give text or steps');
    return k.playSequence(text ?? steps, { stopOnKey, save });
  },
}];

// the same action on REST and MCP
const ops = [{
  name: 'stop_sequence',
  description: ({ OPEN_FW }) => `Stop a playing sequence (everything it holds is let go) and return the status. ${OPEN_FW}`,
  run: (k) => k.stopSequence(),
  rest: 'POST /api/sequence/stop',
}];

module.exports = { id: 'sequences', needs: ['sequence', 'sequenceGlide', 'seqProgram'], protocol: P, methods, routes, mcp, ops,
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
};
