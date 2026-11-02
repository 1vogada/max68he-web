// On-keyboard scripts on the open firmware (0xED, caps 'script'): upload a compiled program
// (kbscript.js), read its status, stop / start it, read it back. Mixed into Keyboard.prototype by
// keyboard.js. The firmware verifies every program before it runs one (docs/SCRIPT-VM.md).
const P = require('./protocol');
const V = require('../../kbscript-vm');
const S = require('../../kbscript-store');
const { forKeyboard } = require('../../vm/squeeze');
const SL = require('../../vm/stdlib');
const PP = require('../../vm/program-parts');
const NEEDS = require('../../vm/stdlib/needs');

const err = (msg) => Object.assign(new Error(msg), { status: 400 });
const POLLS = 50;                         // STATUS reads while the keyboard stops / verifies (each ~1 ms)

// status + readable fault
function describe(st) {
  const out = { ...st };
  if (st.state === 'fault') {
    out.faultText = st.fault === V.FAULT.VERIFY ? `refused: ${V.VERIFY_TEXT[st.faultHandler] ?? `reason ${st.faultHandler}`} (byte ${st.faultPc})`
      : `${V.FAULT_TEXT[st.fault] ?? `fault ${st.fault}`} (handler ${st.faultHandler}, byte ${st.faultPc})`;
  }
  return out;
}

module.exports = {
  async _requireScript() {
    this._requireCustom();
    const { features } = await this.getCaps();
    if (!features.includes('script')) throw err('On-keyboard scripts need a newer open firmware (feature "script")');
  },

  async _scriptQuery(pkt, what) {
    const r = await this.t.query(pkt);
    if (r[2]) throw err(`keyboard refused the script ${what}: ${P.SCRIPT_ERRORS[r[2]] ?? `error ${r[2]}`}`);
    return r;
  },

  // { state: empty | loading | running | fault | stopped, fault, faultText, length, crc, codeMax, saved, runs, dropped, ... }
  async scriptStatus() {
    await this._requireScript();
    return describe(P.parseScriptStatus(await this._scriptQuery(P.scriptPacket(P.SCRIPT.STATUS), 'status')));
  },

  async _scriptWait(done) {
    for (let i = 0; i < POLLS; i++) {
      const st = describe(P.parseScriptStatus(await this._scriptQuery(P.scriptPacket(P.SCRIPT.STATUS), 'status')));
      if (done(st)) return st;
    }
    throw err('the keyboard did not answer the script upload in time');
  },

  // bytes: the program (kbscript.js). save: also into flash (survives a replug). source: { text, kind }
  // (kbscript-store.js kinds) kept next to the program on a VM 2 keyboard when it fits, so any editor
  // reads the setup back (readScriptSource). Returns the status + sourceStored / sourceNote; throws
  // when the keyboard refuses it (its verifier says why) or the program needs a newer VM.
  // On a keyboard whose key action maps live in the program (caps 'kaProgram') a script without key action
  // sections keeps the maps already there (their sections and the mode names' tree; keepKeyActions: false
  // is the maps' own writer, features/key-actions/program.js).
  // warm (VM 5, a sequence load): the rule walker keeps its state over the restart (same rule table). A program
  // that calls playSequence() keeps the program's own sequence already on the keyboard unless it brings one.
  // The standard library goes with it only as far as something uses it (libNeeds; need: { text, macros,
  // holdbar } given by the caller instead).
  async uploadScript(bytes, { save = true, source = null, keepKeyActions = true, warm = false, need = null } = {}) {
    await this._requireScript();
    if (!Array.isArray(bytes) && !(bytes instanceof Uint8Array)) throw err('the script program is a byte array');
    const st0 = await this.scriptStatus();
    if (keepKeyActions && !PP.hasKeyActions(bytes) && st0.length && await this._kaProg?.()) {
      const now = await this.readScript();
      if (PP.hasKeyActions(now)) {
        const kept = PP.keySections(now);
        const setup = await this.readScriptSetup().catch(() => null);
        const tree = setup?.kind === 'tree' ? setup.bytes : setup?.tree ?? [];
        const plain = Array.from(bytes).length ? forKeyboard(bytes, st0.vm || 1) : [];
        bytes = PP.withSections(plain, kept);
        source = source?.kind === 'kbcode' || !source ? (source ? { ...source, tree } : (tree.length ? { text: tree, kind: 'tree' } : null)) : source;
      }
    }
    if (st0.length && (st0.vm || 1) >= 5 && !PP.sequenceOf(bytes, { own: true }) && PP.callsPlaySequence(bytes)) {
      const own = PP.sequenceOf(await this.readScript(), { own: true });
      if (own) bytes = PP.withSequence(bytes, own, { own: true });   // its sequence stays with it (kept, standalone)
    }
    let code = forKeyboard(bytes, st0.vm || 1);   // VM 3: byte [3] = the VM it needs; VM 4: squeezed (dense)
    // VM 5: the standard library (the hold bar / mode flash, text keys, macros) goes after the program, the
    // libraries something on the keyboard uses
    if ((st0.vm || 1) >= 5) {
      const { features } = await this.getCaps();
      code = SL.withLibs(code, { features, model: this.info?.model ?? 'max68he', vm: st0.vm, need: need ?? await this.libNeeds(code) });
    }
    if (code.length > st0.progMax) throw err(`the program is ${code.length} bytes; the keyboard holds ${st0.progMax}`);
    const vmNeed = V.vmNeeds(code);
    if (vmNeed > (st0.vm || 1)) throw err(`the script uses keyboard functions of VM ${vmNeed}; this firmware has VM ${st0.vm || 1} (update the firmware)`);
    let blob = [], fmt = 0, sourceNote = null;
    if (source && code.length) {
      const enc = S.encodeSource(source.text, source.kind ?? 'kbcode', source.tree);
      if ((st0.vm || 1) < 2) sourceNote = 'the setup text is not stored: the firmware is older than VM 2';
      else if (code.length + enc.blob.length > st0.codeMax) sourceNote = `the setup text is not stored: ${enc.blob.length} bytes packed, ${st0.codeMax - code.length} left next to the program`;
      else ({ blob, fmt } = enc);
    }
    const all = [...code, ...blob];
    await this._scriptQuery(st0.vm >= 3 ? P.scriptPacket(P.SCRIPT.BEGIN, [all.length, warm && st0.vm >= 5 ? 1 : 0]) : P.scriptPacket(P.SCRIPT.BEGIN), 'upload');
    await this._scriptWait((s) => s.state === 'loading');
    for (const pkt of P.scriptWritePackets(all)) await this._scriptQuery(pkt, 'upload');
    await this._scriptQuery(P.scriptCommitPacket(code.length, V.crc32(code), save, blob.length, fmt), 'upload');
    const st = await this._scriptWait((s) => s.state !== 'loading');
    if (st.state === 'fault') throw err(`the keyboard refused the script: ${st.faultText}`);
    return { ...st, sourceStored: blob.length > 0, ...(sourceNote && { sourceNote }) };
  },

  // the setup stored next to the program: { kind, text } or null (none / older firmware). Next to key action
  // maps in the program (kind kbcodeTree) the kbcode text alone: readScriptSetup adds the mode names' tree.
  async readScriptSource() {
    const s = await this.readScriptSetup();
    if (!s) return null;
    const { tree, ...out } = s;
    return out;
  },

  // readScriptSource with the tree of a kbcode + maps program: { kind: 'kbcode', text, tree }
  async readScriptSetup() {
    const st = await this.scriptStatus();
    if (!st.srcLength) return null;
    const b = await this._scriptRead(st.length, st.srcLength);
    return S.decodeSource(st.srcFormat, b);
  },

  async _scriptRead(start, len) {
    const out = [];
    for (let off = start; off < start + len; off += P.SCRIPT.CHUNK) {
      const n = Math.min(P.SCRIPT.CHUNK, start + len - off);
      const r = await this._scriptQuery(P.scriptPacket(P.SCRIPT.READ, [n, off & 0xff, off >> 8]), 'read');
      out.push(...r.slice(8, 8 + n));
    }
    return out;
  },

  // no program (also erased from flash)
  async clearScript() { return this.uploadScript([], { save: true }); },

  async stopScript() {
    await this._requireScript();
    await this._scriptQuery(P.scriptPacket(P.SCRIPT.STOP), 'stop');
    return this._scriptWait((s) => s.state !== 'running');
  },

  async startScript() {
    await this._requireScript();
    await this._scriptQuery(P.scriptPacket(P.SCRIPT.START), 'start');
    return this._scriptWait((s) => s.state === 'running' || s.state === 'fault');
  },

  // the standard libraries this program needs on this keyboard: { text, macros, holdbar } (vm/stdlib/needs.js:
  // its maps, rules, options; what can't be read counts as needed)
  async libNeeds(code = []) {
    return NEEDS.readNeeds(this, SL.stripLibs(code).code, (await this.getCaps()).features);
  },

  // After a write that can give a key a text / macro / hold or mode rule, or turn the hold bar on: the program
  // on the keyboard gets the library it now needs at once (the same program re-uploaded warm with it, its
  // setup and saved state kept), so no key goes dead. Nothing when it has them already; never throws.
  async _ensureLibs() {
    try {
      const { features } = await this.getCaps();
      if (!features.includes('script') || !SL.libsFor(features).length) return null;
      const st = await this.scriptStatus();
      if ((st.vm || 1) < 5 || st.state === 'fault' || st.state === 'stopped') return null;
      const now = st.length ? await this.readScript() : [];
      const { code, libs } = SL.stripLibs(now);
      const need = await this.libNeeds(code);
      const missing = SL.libsFor(features, need).filter((l) => !libs.includes(l.id));
      if (!missing.length) return null;
      for (const l of SL.libsFor(features)) if (libs.includes(l.id)) need[l.id] = true;   // keep what it has
      const setup = st.srcLength ? await this.readScriptSetup().catch(() => null) : null;
      const source = !setup ? null : setup.kind === 'tree' ? { text: setup.bytes, kind: 'tree' } : { text: setup.text, kind: setup.kind, tree: setup.tree };
      await this.uploadScript(code, { save: st.saved !== false, source, keepKeyActions: false, warm: true, need });
      return missing.map((l) => l.id);
    } catch (e) {
      return null;
    }
  },

  // the program on the keyboard (bytes)
  async readScript() {
    const st = await this.scriptStatus();
    return this._scriptRead(0, st.length);
  },

  // variables start..start+n-1 (int32)
  async scriptVars(start = 0, n = 14) {
    await this._requireScript();
    const out = [];
    for (let i = start; i < start + n; i += 14) {
      const k = Math.min(14, start + n - i);
      const r = await this._scriptQuery(P.scriptPacket(P.SCRIPT.VARS, [k, i]), 'variables');
      for (let j = 0; j < k; j++) out.push(r[8 + 4 * j] | (r[9 + 4 * j] << 8) | (r[10 + 4 * j] << 16) | (r[11 + 4 * j] << 24));
    }
    return out;
  },
};
