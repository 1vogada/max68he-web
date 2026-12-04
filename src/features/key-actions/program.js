// Key action maps that live in the program (open firmware KEYACT=0 + script VM 4, CAPS word 4 'kaProgram'):
// the keyboard has no native engine (0xEE refuses with error 6) and runs the maps as the program's rule
// table (src/vm/rule-table.js, walked natively by script_rules.c). Every key action read and write of the
// driver comes here on such a keyboard (methods.js asks _kaProg first), with the engine's JSON
// shapes: a write rebuilds the program's key action sections (rule table, mode colours, mode layers) and
// uploads it with the script's handlers kept as they are (src/vm/program-parts.js), the mode names go in
// the stored tree (src/vm/rule-tree.js) next to the script's kbcode text (kbscript-store kind kbcodeTree);
// a read decodes the program. Glide and axis-from-depth rules go in when the walker has those outputs (STATUS
// ruleOutputs, fw-port), else they are refused. Every write keeps the stored setup in step: the kbcode text's own
// rules are rewritten to the new maps (setup-text.js), the Blocks layout (blocks-layout.js, in the tree) is kept
// while it still shows the maps.
const P = require('../../protocol');
const RT = require('../../vm/rule-table');
const TR = require('../../vm/rule-tree');
const PP = require('../../vm/program-parts');

const { parseSpec, fromRecord, usesFlash, walkerOnly } = require('./spec');
const M = require('./modes');
const BL = require('./blocks-layout');
const ST = require('./setup-text');

const err = (msg) => Object.assign(new Error(msg), { status: 400 });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const MODES = 32;
const NOT_IN_TABLE = 'this keyboard runs key action maps as its on-keyboard program (firmware without the native key action engine), '
  + 'and its firmware\'s rule table has no glide or axis-from-depth output (update the firmware); use mouse keys / a gamepad axis rule, or a kbcode script';
const isGlideAxis = (x) => x.trigger !== P.KA.ARG && (x.output === RT.O.GLIDE || x.output === RT.O.AXIS_DEPTH);
const NO_EXTRAS = 'a mode start / end trigger, a depth test or a glide curve needs a newer open firmware on the keyboard: flash the latest build';
// kbcode check without the keyboard (for the stored text's own rules), with the keyboard's mode names
const checkFree = (code, boardModes) => require('../../kbcode').check(code, { keyboard: null, boardModes });
const rgbOf = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];

module.exports = {
  // true on a keyboard whose maps live in the program
  async _kaProg() {
    if (!this.info?.custom) return false;
    try { return (await this.getCaps()).features.includes('kaProgram'); } catch { return false; }
  },

  // { st, bytes, setup: { text (kbcode) | null, tree, kind, blocks (Blocks layout bytes | null) }, modes: [{ id, name, flash?, layer? }], maps (fromRecord form, by slot), active }
  async _progRead() {
    const st = await this.scriptStatus();
    const bytes = st.length ? await this.readScript() : [];
    let setup = { text: null, tree: [], kind: null };
    if (st.srcLength) {
      const s = await this.readScriptSetup().catch(() => null);
      if (s?.kind === 'tree') setup = { text: null, tree: s.bytes, kind: 'tree' };
      else if (s?.kind === 'kbcode') setup = { text: s.text, tree: s.tree ?? [], kind: 'kbcode' };
      else if (s) setup = { text: null, tree: [], kind: s.kind, other: s };
    }
    setup.blocks = TR.treeParts(setup.tree).blocks;
    const keys = await this.listKeys();
    const names = new Map(keys.map((k) => [k.slot, k.name]));
    const table = PP.hasKeyActions(bytes) ? TR.fromProgram(bytes, setup.tree, { keyName: (s) => names.get(s) ?? s }) : { modes: TR.readTree(setup.tree), maps: [] };
    const modes = table.modes;
    const ctx = { modeName: (id) => modes.find((m) => m.id === id)?.name ?? '', keyName: (s) => names.get(s) };
    const rules = PP.keySections(bytes).rules;
    const maps = rules ? RT.decode(rules).map((w) => fromRecord(w, names.get(w.slot) ?? undefined, ctx)).sort((a, b) => a.slot - b.slot) : [];
    const info = await this._progEngineInfo();
    return { st, bytes, setup, modes, maps, keys, active: info.activeModes };
  },

  // 0xEE INFO on such a keyboard: refused (error 6), with the active modes ([16..19])
  async _progEngineInfo() {
    const r = await this.t.query(P.kaInfoPacket());
    if (r[0] !== P.KA.OP) throw new Error('the keyboard did not answer the key action command');
    return { refused: r[2], activeModes: ((r[16] | (r[17] << 8) | (r[18] << 16) | (r[19] << 24)) >>> 0) || r[15] };
  },

  // the engine's INFO shape for the program: one rule table, 32 modes, no records / conditions / pool
  async _progInfo(cur) {
    const c = cur ?? await this._progRead();
    return { entries: RT.MAX_KEYS, maxRules: RT.MAX_RULES, used: c.maps.length, recordBytes: 0, engine: P.KA.TEXT_ENGINE, conditions: 0,
      modes: MODES, activeModes: c.active, bank: P.KA.BANK, maxParts: 1, pool: { bytes: c.st.progMax, used: c.st.length }, imageBytes: 0,
      inProgram: true, walkerExtras: Boolean(c.st.walkerExtras), program: { bytes: c.st.length, max: c.st.progMax, keys: c.maps.length, rules: c.maps.reduce((n, m) => n + m.rules.length, 0) } };
  },

  // [{ id, name, active, flash? }] x 32, flash in the engine's shape { enter, enterColor, leave, leaveColor }
  _progModes(cur) {
    const out = [];
    for (let id = 1; id <= MODES; id++) {
      const m = cur.modes.find((x) => x.id === id);
      const f = m?.flash;
      const col = (v) => (typeof v === 'string' ? rgbOf(v) : [0, 0, 0]);
      out.push({ id, name: m?.name ?? '', active: Boolean((cur.active >>> (id - 1)) & 1),
        ...(f && { flash: { enter: f.flash !== false, enterColor: col(f.flash), leave: f.leaveFlash !== false, leaveColor: col(f.leaveFlash) } }) });
    }
    return out;
  },

  // writes the table { modes, maps } into the program (kept: the script's code). The stored setup follows:
  // opts.text = the kbcode text to keep (kbcode apply), else the stored text with its own rules rewritten to the
  // maps; opts.blocks = the Blocks layout bytes (Blocks' save), else the stored one while it still shows the maps;
  // warm: only the setup changes (the walker keeps its state). -> the upload status + setupText (kept / rewritten / drift)
  async _progWrite(cur, table, opts = {}) {
    const keySlot = (n) => (Number.isInteger(n) ? n : cur.keys.find((k) => k.name.toLowerCase() === String(n).trim().toLowerCase())?.slot);
    const maps = [...(table.maps ?? [])].filter((m) => m.rules?.length);
    if (!cur.st.ruleOutputs) {
      const bad = maps.find((m) => { try { return parseSpec(m, { ...M.LOOSE, parts: true }).rules.some(isGlideAxis); } catch { return false; } });
      if (bad) throw err(`${bad.key ?? `slot ${bad.slot}`}: glide / axis from depth: ${NOT_IN_TABLE}`);
    }
    const enc = RT.encode({ modes: table.modes, maps }, { keySlot, textSlot: (t) => t });
    if (enc.unsupported.length) throw err(`${enc.unsupported.map((u) => u.replace(/ \(the key stays on the native engine\)$/, '')).join('; ')}: ${NOT_IN_TABLE}`);
    if (enc.errors.length) throw err(enc.errors.join('; '));
    const base = cur.setup.kind === 'kbcode' || cur.setup.kind === 'tree' || !cur.setup.kind ? cur.bytes : [];   // an old rules-JSON program: replaced
    const bytes = PP.withSections(base, { rules: enc.rules, modes: enc.modes, layers: enc.layers });
    const keyName = (s) => cur.keys.find((k) => k.slot === s)?.name ?? s;
    let text = opts.text !== undefined ? opts.text : cur.setup.text, setupText = 'kept';
    if (opts.text === undefined && text != null) {
      ({ text, state: setupText } = await ST.sync(text, { modes: table.modes, maps }, { check: checkFree, keyName, boardModes: cur.modes.filter((m) => m.name) }));
    }
    const blocks = opts.blocks !== undefined ? opts.blocks
      : cur.setup.blocks ? BL.carry(cur.setup.blocks, { before: cur.maps, after: maps, modes: table.modes, modesBefore: cur.modes }) : null;
    const upload = (b) => {
      const tree = TR.toTree(table, { blocks: b });
      const source = text != null ? { text, kind: 'kbcode', tree } : { text: tree, kind: 'tree' };
      return this.uploadScript(bytes, { save: true, source, keepKeyActions: false, warm: Boolean(opts.warm) }).then((st) => ({ st, tree }));
    };
    let { st, tree } = await upload(blocks);
    let blocksNote = null;
    if (!st.sourceStored && blocks?.length > 1) {        // the layout made it too big: the setup without it
      blocksNote = `the Blocks layout did not fit next to the program (${st.sourceNote ?? 'no room'})`;
      ({ st, tree } = await upload(null));
    }
    if (!st.sourceStored && tree.length > 2) throw err(`the maps were written, but the mode names did not fit next to the program (${st.sourceNote ?? 'no room'})`);
    return { ...st, setupText, ...(blocksNote && { blocksNote }) };
  },

  // The Blocks workspace stored with the program: { stored: false } when the setup has no layout yet (an older
  // setup: the PC's file is the fallback), else { stored: true, form, workspace (null: rebuild from the maps) }
  async getBlocksLayout() {
    const cur = await this._progRead();
    if (!cur.setup.blocks) return { stored: false, workspace: null };
    const d = BL.decode(cur.setup.blocks, { maps: cur.maps, modes: cur.modes });
    return { stored: true, form: d.form, workspace: d.workspace };
  },

  // stores the Blocks workspace (Blockly JSON, null = none: rebuild from the maps) with the program, the maps and
  // the program's code unchanged. -> { stored, form, bytes (layout), setupBytes, note? }
  async setBlocksLayout(workspace) {
    const cur = await this._progRead();
    const b = BL.encode(workspace, { maps: cur.maps, modes: cur.modes });
    const form = Object.keys(BL.FORM).find((k) => BL.FORM[k] === b[0]);
    if (cur.setup.blocks && cur.setup.blocks.join() === b.join()) return { stored: true, form, bytes: b.length, setupBytes: cur.st.srcLength, unchanged: true };
    const st = await this._progWrite(cur, { modes: cur.modes, maps: cur.maps }, { text: cur.setup.text, blocks: b, warm: true });
    return { stored: !st.blocksNote, form, bytes: b.length, setupBytes: st.srcLength, ...(st.blocksNote && { note: st.blocksNote }) };
  },

  async _progGetKeyActions(key) {
    const cur = await this._progRead();
    if (key === undefined) return cur.maps;
    const { slot } = await this._kaKey(key);
    return cur.maps.find((m) => m.slot === slot) ?? null;
  },

  async _progSetModeName(id, name) {
    const cur = await this._progRead();
    const modes = cur.modes.map((m) => ({ ...m }));
    let m = modes.find((x) => x.id === id);
    if (!m) { m = { id }; modes.push(m); }
    if (name) m.name = name; else delete m.name;
    const named = modes.filter((x) => x.name).map((x) => x.name.toLowerCase());
    if (new Set(named).size !== named.length) throw err(`another mode is already called "${name}"`);
    await this._progWrite(cur, { modes: modes.filter((x) => x.name || x.flash || x.layer), maps: cur.maps });
    return this._progModes(await this._progRead());
  },

  async _progSetModeFlash(id, flash) {
    if (!(await this.getCaps()).features.includes('modeFlash')) throw err('Mode flash needs the hold bar flash in the firmware (feature "modeFlash")');
    const cur = await this._progRead();
    const now = this._progModes(cur)[id - 1].flash ?? { enter: true, enterColor: [0, 0, 0], leave: true, leaveColor: [0, 0, 0] };
    const next = { ...now };
    for (const [k, v] of Object.entries(flash)) {
      if (k === 'enter' || k === 'leave') { if (typeof v !== 'boolean') throw err(`flash.${k} is true or false`); next[k] = v; }
      else if (k === 'enterColor' || k === 'leaveColor') {
        if (!Array.isArray(v) || v.length !== 3 || !v.every((c) => Number.isInteger(c) && c >= 0 && c <= 255)) throw err(`flash.${k} is [r, g, b] 0..255`);
        next[k] = [...v];
      } else throw err(`flash: unknown field "${k}"`);
    }
    const hex = (c) => (c.some(Boolean) ? `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}` : true);
    const modes = cur.modes.map((m) => ({ ...m }));
    let m = modes.find((x) => x.id === id);
    if (!m) { m = { id }; modes.push(m); }
    m.flash = { flash: next.enter ? hex(next.enterColor) : false, leaveFlash: next.leave ? hex(next.leaveColor) : false };
    await this._progWrite(cur, { modes, maps: cur.maps });
    return this._progModes(await this._progRead());
  },

  // the engine's batch on the program: same checks and answers as _kaBatch, one upload
  // opts.setupText: the kbcode text the stored setup keeps (kbcode apply of a script that has its own rules)
  async _progBatch(body, named, opts = {}) {
    if (!isObj(body)) throw err('the batch is { maps: [...], remove?: [key...], modes?: [{ id, name }] }');
    const extra = Object.keys(body).filter((k) => !['maps', 'remove', 'modes'].includes(k));
    if (extra.length) throw err(`unknown field${extra.length > 1 ? 's' : ''} ${extra.map((b) => `"${b}"`).join(', ')}`);
    const { maps = [], remove = [], modes } = body;
    if (!Array.isArray(maps)) throw err('maps is a list of key maps');
    if (!Array.isArray(remove)) throw err('remove is a list of keys (names or slots)');
    const at = (i) => (named ? `maps[${i}]: ` : '');
    const loose = maps.map((spec, i) => { try { return parseSpec(spec, { ...M.LOOSE, parts: true }); } catch (e) { e.message = `${at(i)}${e.message}`; throw e; } });
    const names = modes === undefined ? null : this._kaModeList(modes, MODES);
    if (loose.some(usesFlash) && !(await this.getCaps()).features.includes('modeFlash')) throw err('A flash (do: { flash }) needs a newer open firmware (feature "modeFlash")');
    const cur = await this._progRead();
    const slotOf = (ref, where) => {
      if (Number.isInteger(ref)) return ref;
      const s = String(ref).trim();
      if (/^\d+$/.test(s) && Number(s) < P.SLOTS) return Number(s);
      const hit = cur.keys.find((k) => k.name.toLowerCase() === s.toLowerCase());
      if (!hit) throw err(`${where ? `${where}: ` : ''}no key named ${s}`);
      return hit.slot;
    };
    const keyName = (slot) => cur.keys.find((k) => k.slot === slot)?.name ?? null;
    const slots = maps.map((spec, i) => slotOf(spec.slot ?? spec.key, named ? `maps[${i}]` : ''));
    const gone = remove.map((ref, i) => slotOf(isObj(ref) ? ref.slot ?? ref.key : ref, named ? `remove[${i}]` : ''));
    const all = [...slots, ...gone];
    const twice = all.find((s, i) => all.indexOf(s) !== i);
    if (twice !== undefined) throw err(`${keyName(twice) ?? `slot ${twice}`} is in the batch twice`);
    // modes: the new names over the stored ones
    const modesNext = cur.modes.map((m) => ({ ...m }));
    for (const n of names ?? []) {
      let m = modesNext.find((x) => x.id === n.id);
      if (!m) { m = { id: n.id }; modesNext.push(m); }
      if (n.name) m.name = n.name; else delete m.name;
    }
    const dup = (() => { const l = modesNext.filter((m) => m.name).map((m) => m.name.toLowerCase()); return l.find((x, i) => l.indexOf(x) !== i); })();
    if (dup) throw err(`two modes would be called "${dup}"`);
    // texts: do: { text: 'string' } -> a text key (the same text reused, else a free one from 63 down), written first
    const strings = [...new Set(maps.flatMap((s) => (Array.isArray(s?.rules) ? s.rules : [])).map((r) => r?.do?.text).filter((t) => typeof t === 'string'))];
    const textSlots = strings.length ? await this._kaTextSlots(strings) : new Map();
    const modeOf = (ref, where) => {
      if (Number.isInteger(ref)) return ref;
      const hit = modesNext.find((m) => m.name && m.name.toLowerCase() === String(ref).toLowerCase());
      if (!hit) throw err(`${where}: no mode named "${ref}" (name the mode first)`);
      return hit.id;
    };
    // each new map checked as the engine path does, then in its stored form (mode ids, text slots)
    const fresh = maps.map((spec, i) => {
      let wire;
      try { wire = parseSpec(spec, { slotOf: (k, w) => slotOf(M.LOOSE.slotOf(k), w), modeOf, self: slots[i], parts: true, textSlot: (t) => textSlots.get(t)?.slot }); } catch (e) { e.message = `${at(i)}${e.message}`; throw e; }
      const w = { ...wire, slot: slots[i], rules: wire.rules };
      if (!w.rules.length) return null;
      if (!cur.st.ruleOutputs && w.rules.some(isGlideAxis)) throw err(`${at(i)}${keyName(slots[i]) ?? `slot ${slots[i]}`}: glide / axis from depth: ${NOT_IN_TABLE}`);
      if (!cur.st.walkerExtras && w.rules.some(walkerOnly)) throw err(`${at(i)}${keyName(slots[i]) ?? `slot ${slots[i]}`}: ${NO_EXTRAS}`);
      return fromRecord(w, keyName(slots[i]) ?? undefined, { modeName: (id) => modesNext.find((m) => m.id === id)?.name ?? '', keyName: (s) => keyName(s) ?? undefined });
    });
    const touched = new Set(all);
    const nextMaps = [...cur.maps.filter((m) => !touched.has(m.slot)), ...fresh.filter(Boolean)].sort((a, b) => a.slot - b.slot);
    if (new Set(nextMaps.map((m) => m.slot)).size > RT.MAX_KEYS) throw err(`at most ${RT.MAX_KEYS} keys can have a map in the program`);
    for (const [text, { slot, write }] of textSlots) if (write) await this.setText(slot, text);
    const wr = await this._progWrite(cur, { modes: modesNext.filter((m) => m.name || m.flash || m.layer), maps: nextMaps }, { ...(opts.setupText !== undefined && { text: opts.setupText }) });
    const back = await this._progRead();
    const finalModes = this._progModes(back);
    return {
      maps: slots.map((s) => back.maps.find((m) => m.slot === s) ?? { ...(keyName(s) && { key: keyName(s) }), slot: s, removed: true }),
      removed: gone.map((slot) => ({ key: keyName(slot), slot })),
      modes: finalModes.map(({ id, name }) => ({ id, name })),
      ...(wr.setupText === 'drift' && { setupNote: 'the kbcode script stored with the program has rules of its own that could not be rewritten to these maps (the Code tab shows both)' }),
    };
  },

  // the whole table as JSON (backups): { modes (named / coloured / layered), maps }
  async _progTable() {
    const cur = await this._progRead();
    return { modes: cur.modes, maps: cur.maps.map(({ summary, ...m }) => m) };
  },

  // replace every map and the modes with table { modes, maps } (backups, profile import, the flasher's
  // migration from engine records); -> { written, removed }
  async _progReplace(table) {
    const cur = await this._progRead();
    const modes = (table.modes ?? []).filter((m) => m.name || m.flash || m.layer);
    const maps = (table.maps ?? []).filter((m) => m.rules?.length);
    await this._progWrite(cur, { modes, maps });
    const was = new Set(cur.maps.map((m) => m.slot)), now = new Set(maps.map((m) => m.slot ?? m.key));
    return { written: maps.length, removed: [...was].filter((s) => !now.has(s)).length };
  },
};
