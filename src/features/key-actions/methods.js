// Key action maps (open firmware 0xEE, caps 'keyActions'): per key, what happens at which depth /
// after how long held. Engine 2 (feature 'keyModes', INFO [12] >= 2) adds the condition table,
// modes (= user layers 1..3) with names, and mouse keys. The JSON form and validation are in
// spec.js / modes.js. The driver owns the condition table: a write computes the entries
// its maps need, reuses identical ones, allocates free ones, writes them BEFORE the records and
// clears the ones no record uses AFTER. The keyboard saves the table on its own.
// Engine 6 (caps 'kaPool'): the sizes come from INFO (as many records, conditions as the keyboard's free
// RAM / flash hold), a key's rules go into as many records (parts) as they need, each record's conditions
// lie in one bank of 15 entries, 32 modes (4..32 flags only) with their own flash settings.
// Mixed into Keyboard.prototype by keyboard.js.
const P = require('../../protocol');
const { parseSpec, toRecords, splitParts, mergeParts, fromRecord, usesModes, usesFlash, walkerOnly } = require('./spec');
const M = require('./modes');

const err = (msg) => Object.assign(new Error(msg), { status: 400 });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NEEDS_V2 = 'Conditions (if), modes and mouse keys need a newer open firmware (key action engine 2)';
const NEEDS_V3 = 'Mouse keys with shareSpeed need a newer open firmware (key action engine 3)';
const NEEDS_V4 = 'Mouse keys with speedBy pressure or both need a newer open firmware (key action engine 4)';
const NEEDS_V5 = 'Conditions with notHeld need a newer open firmware (key action engine 5)';
const NEEDS_FLASH = 'A flash (do: { flash }) needs a newer open firmware (feature "modeFlash")';
const NEEDS_V6 = 'Modes 4..32 and more than 6 rule slots per key need a newer open firmware (key action engine 6)';
const NEEDS_V7 = 'Typing a text from a rule (do: { text }) needs a newer open firmware (key action engine 7)';
const TABLE_ERRORS = { 3: 'bad value', 4: 'bad index', 5: 'in use (a key map uses it)' };
const prefixed = (e, where) => (where && e.status === 400 ? Object.assign(e, { message: `${where}: ${e.message}` }) : e);
const refsOf = (record) => P.decodeKaRecord(record).rules.map((x) => x.cond).filter(Boolean);

// a mode name: string, at most 16 bytes UTF-8, no NUL ('' = unnamed)
function checkModeName(name, where = 'name') {
  if (typeof name !== 'string') throw err(`${where} is a string ('' clears it)`);
  try { P.encodeModeName(name.trim()); } catch (e) { throw err(`${where}: ${e.message}`); }
  return name.trim();
}
const checkModeId = (id, where = 'id', max = P.KA.MAX_MODES) => {
  if (!Number.isInteger(id) || id < 1 || id > max) throw err(`${where} is a mode number 1..${max}`);
  return id;
};
const modeCount = (info) => (info.engine >= 6 ? info.modes : P.KA.MODES);
const condCount = (info) => (info.engine >= 6 ? info.conditions : P.KA.CONDS);
function dupName(list) {
  const named = list.filter((m) => m.name).map((m) => m.name.toLowerCase());
  return named.find((n, i) => named.indexOf(n) !== i);
}

// a keyboard whose maps live in the program (caps 'kaProgram'): every public method below asks
// _kaProg() first and goes to features/key-actions/program.js
const prog = require('./program');

module.exports = {
  ...prog,

  async _requireKeyActions() {
    this._requireCustom();
    if (!(await this.getCaps()).features.includes('keyActions')) {
      throw Object.assign(new Error('Key action maps need a newer open firmware'), { status: 400 });
    }
  },

  // 'W', '12', 12 or { key | slot } -> { slot, name }
  async _kaKey(ref) {
    const r = typeof ref === 'object' && ref !== null ? ref : /^\d+$/.test(String(ref)) ? { slot: Number(ref) } : { key: ref };
    let slot = r.slot;
    if (slot === undefined) {
      try { [slot] = await this.resolveSlots([r.key]); } catch (e) { throw Object.assign(e, { status: 400 }); }
    }
    if (!Number.isInteger(slot) || slot < 0 || slot >= P.SLOTS) throw Object.assign(new Error(`slot is 0..${P.SLOTS - 1}`), { status: 400 });
    const name = (await this.listKeys()).find((k) => k.slot === slot)?.name ?? null;
    return { slot, name };
  },

  async _kaQuery(pkt) {
    const r = await this.t.query(pkt);
    if (r[0] !== P.KA.OP) throw new Error('the keyboard did not answer the key action command');
    if (r[2] > 1) {
      const why = r[2] === 3 ? (r[3] === 0xff ? 'bad key options' : `bad rule ${r[3] + 1}`) : P.KA_ERRORS[r[2]] ?? `error ${r[2]}`;
      throw Object.assign(new Error(`keyboard refused the key map: ${why}`), { status: 400 });
    }
    return r;
  },

  // condition / mode name commands: their own error words
  async _kaTableQuery(pkt, what) {
    const r = await this.t.query(pkt);
    if (r[0] !== P.KA.OP) throw new Error('the keyboard did not answer the key action command');
    if (r[2]) throw Object.assign(new Error(`keyboard refused the ${what}: ${TABLE_ERRORS[r[2]] ?? `error ${r[2]}`}`), { status: 400 });
    return r;
  },

  // { entries (records: keys that can have a map; engine 6: records, a key takes one per 6 rules),
  //   maxRules, used, recordBytes, engine (1 .. 6), conditions, modes, activeModes (bit n-1 = mode n);
  //   engine 6: pool { bytes, used }, imageBytes, bank, maxParts }
  async keyActionsInfo() {
    await this._requireKeyActions();
    return this._kaInfo();
  },
  async _kaInfo() {
    if (await this._kaProg()) return this._progInfo();
    return P.parseKaInfo(await this._kaQuery(P.kaInfoPacket()));
  },

  async _requireModes() {
    await this._requireKeyActions();
    const info = await this._kaInfo();
    if (info.engine < 2) throw err('Modes need a newer open firmware (key action engine 2)');
    return info;
  },

  // [{ id, name, active }] for modes 1..3 (engine 6: 1..32, and flash: the mode's own flash settings when
  // it has them) (name '' = unnamed)
  async getModes() {
    if (await this._kaProg()) return this._progModes(await this._progRead());
    const info = await this._requireModes();
    return this._kaModes(info);
  },
  async _kaModes(info) {
    const inf = info ?? await this._kaInfo();
    const out = [];
    for (let id = 1; id <= modeCount(inf); id++) {
      const m = P.parseKaMode(await this._kaTableQuery(P.kaModeGetPacket(id), 'mode'));
      const on = inf.engine >= 6 ? (inf.activeModes >>> (id - 1)) & 1 : m.active & (1 << (id - 1));
      out.push({ id, name: m.name, active: Boolean(on), ...(m.flash && { flash: m.flash }) });
    }
    return out;
  },

  // name '' clears; 1..16 bytes UTF-8; two modes can not share a name. Returns getModes().
  async setModeName(id, name) {
    checkModeId(id);
    const clean = checkModeName(name);
    if (await this._kaProg()) return this._progSetModeName(id, clean);
    const info = await this._requireModes();
    checkModeId(id, 'id', modeCount(info));
    const modes = await this._kaModes(info);
    if (dupName(modes.map((m) => (m.id === id ? { ...m, name: clean } : m)))) throw err(`another mode is already called "${clean}"`);
    await this._kaTableQuery(P.kaModeSetPacket(id, clean), 'mode name');
    return this._kaModes(info);
  },

  // engine 6: a mode's own flash settings { enter?, enterColor?, leave?, leaveColor? } (missing fields stay;
  // without settings yet: flash on, the default colours). Returns getModes().
  async setModeFlash(id, flash) {
    checkModeId(id);
    if (!isObj(flash)) throw err('flash is { enter?, enterColor?, leave?, leaveColor? }');
    if (await this._kaProg()) return this._progSetModeFlash(id, flash);
    const info = await this._requireModes();
    if (info.engine < 6) throw err('Per-mode flash settings in the mode need key action engine 6 (modes 1..3: firmware options modeFlash)');
    checkModeId(id, 'id', modeCount(info));
    const m = (await this._kaModes(info))[id - 1];
    const cur = m.flash ?? { enter: true, enterColor: [0, 0, 0], leave: true, leaveColor: [0, 0, 0] };
    const next = { ...cur };
    for (const [k, v] of Object.entries(flash)) {
      if (k === 'enter' || k === 'leave') { if (typeof v !== 'boolean') throw err(`flash.${k} is true or false`); next[k] = v; }
      else if (k === 'enterColor' || k === 'leaveColor') {
        if (!Array.isArray(v) || v.length !== 3 || !v.every((c) => Number.isInteger(c) && c >= 0 && c <= 255)) throw err(`flash.${k} is [r, g, b] 0..255`);
        next[k] = [...v];
      } else throw err(`flash: unknown field "${k}"`);
    }
    await this._kaTableQuery(P.kaModeSetPacket(id, m.name, next), 'mode flash');
    return this._kaModes(info);
  },

  // the condition entries (entry n at [n - 1]): 15, engine 6: as many as the keyboard has
  async _kaConds(info) {
    const n = condCount(info ?? await this._kaInfo());
    const out = [];
    for (let i = 1; i <= n; i++) out.push(P.parseKaCond(await this._kaTableQuery(P.kaCondGetPacket(i), 'condition')).entry);
    return out;
  },

  // raw writes for backups (backup.js checked the values)
  async _kaSetCond(idx, entry) { await this._kaTableQuery(P.kaCondSetPacket(idx, entry), 'condition'); },
  async _kaSetModeName(id, name, flash) { await this._kaTableQuery(P.kaModeSetPacket(id, name, flash), 'mode name'); },

  // fromRecord's context: conditions, mode names and key names
  // strings -> Map(string -> { slot, write }): reuse a text key that holds exactly that string, else take a
  // free (empty) one from slot 63 down. Reading all 64 texts takes a few seconds; only done when needed.
  async _kaTextSlots(strings) {
    return M.pickTextSlots(await this.getTexts(), strings);
  },

  _kaCtx(conds, modes, keys) {
    const names = new Map(keys.map((k) => [k.slot, k.name]));
    return { conds, modeName: (id) => modes?.find((m) => m.id === id)?.name ?? '', keyName: (slot) => names.get(slot) };
  },

  // key: that key's map, or null when it has none; no key: every key that has one. `if` comes back
  // with key and mode names.
  async getKeyActions(key) {
    await this._requireKeyActions();
    if (await this._kaProg()) return this._progGetKeyActions(key);
    const info = await this._kaInfo();
    const keys = await this.listKeys();
    const ctx = info.engine >= 2 ? this._kaCtx(await this._kaConds(info), await this._kaModes(info), keys) : this._kaCtx(null, null, keys);
    if (key !== undefined) {
      const { slot, name } = await this._kaKey(key);
      const parts = await this._kaParts(slot, info);
      return parts.length ? fromRecord(mergeParts(parts), name, ctx) : null;
    }
    const recs = await this._kaRecords(info);
    const slots = [...new Set(recs.map((r) => r.slot))];
    return slots.map((slot) => fromRecord(mergeParts(recs.filter((r) => r.slot === slot).map((r) => r.record)), ctx.keyName(slot), ctx));
  },

  // every map as the raw 56-byte record: [{ slot, record }] (backups, backup.js); engine 6: one
  // entry per record, so a key with more parts is there more than once (record [6] = its part)
  async keyActionRecords() {
    await this._requireKeyActions();
    if (await this._kaProg()) return [];            // no records: the maps are the program's rule table
    return this._kaRecords();
  },

  // the whole table, raw: { engine, records, conditions?, modeNames? } (engine 2 adds the last two; engine 6
  // also modeFlash: per mode its own flash settings or null)
  async keyActionTable() {
    await this._requireKeyActions();
    if (await this._kaProg()) return { engine: P.KA.TEXT_ENGINE, records: [], program: await this._progTable() };
    const info = await this._kaInfo();
    const { engine } = info;
    const records = await this._kaRecords(info);
    if (engine < 2) return { engine, records };
    const modes = await this._kaModes(info);
    return { engine, records, conditions: await this._kaConds(info), modeNames: modes.map((m) => m.name),
      ...(engine >= 6 && { modeFlash: modes.map((m) => m.flash ?? null) }) };
  },

  // a key's records, part 0 first (engine 6 reads parts until one is missing)
  async _kaParts(slot, info) {
    const out = [];
    const max = (info ?? await this._kaInfo()).engine >= 6 ? P.KA.MAX_PARTS : 1;
    for (let part = 0; part < max; part++) {
      const r = await this._kaQuery(P.kaGetPacket(slot, part));
      if (r[2] !== 0) break;
      out.push(r.slice(8, 64));
    }
    return out;
  },

  async _kaRecords(info) {
    const inf = info ?? await this._kaInfo();
    const slots = [];
    for (let start = 0; start < P.SLOTS;) {
      const r = await this._kaQuery(P.kaListPacket(start));
      const got = r.slice(8, 8 + Math.min(r[3], 56));
      slots.push(...got);
      if (!got.length || slots.length >= r[4]) break;
      start = got[got.length - 1] + 1;
    }
    const out = [];
    for (const slot of slots) for (const record of await this._kaParts(slot, inf)) out.push({ slot, record });
    return out;
  },

  // writes one raw record as it is (an all-0 record past the slot byte removes the map);
  // the caller checked caps and the record (backup.js)
  async _kaSetRecord(slot, record) {
    await this._kaQuery(P.kaSetPacket(slot, record));
  },

  // spec: see spec.js; checked before anything is sent. Returns the map as stored.
  async setKeyActions(spec) {
    return (await this._kaBatchAny({ maps: [spec] }, false)).maps[0];
  },

  async removeKeyActions(key) {
    const r = await this._kaBatchAny({ maps: [], remove: [key] }, false);
    return { ...r.removed[0], removed: true };
  },

  async _kaBatchAny(body, named, opts = {}) {
    // a mistake in a map's shape never reaches the keyboard (not even CAPS): checked first, as _kaBatch does
    if (Array.isArray(body?.maps)) body.maps.forEach((spec, i) => { try { parseSpec(spec, { ...M.LOOSE, parts: true }); } catch (e) { throw prefixed(e, named ? `maps[${i}]` : ''); } });
    if (this.info?.custom && await this._kaProg()) { await this._requireKeyActions(); return this._progBatch(body, named, opts); }
    return this._kaLibs(await this._kaBatch(body, named));
  },

  // { maps: [spec], remove?: [key | slot], modes?: [{ id, name }] }: everything is checked first
  // (shapes, keys, mode names, firmware engine, table and condition space), then written: mode names,
  // conditions, records, removals, then the conditions no record uses are cleared.
  // -> { maps: [stored map], removed: [{ key, slot }], modes? (engine 2) }
  // opts.setupText (maps in the program): the kbcode text the stored setup keeps (kbcode apply)
  async setKeyActionsBatch(body, opts = {}) {
    return this._kaBatchAny(body, true, opts);
  },

  // the engine's maps changed (a text / hold / mode / flash rule): the program gets the library it needs
  // (VM 5); on a kaProgram keyboard the maps' own upload adds it (uploadScript)
  async _kaLibs(out) {
    await this._ensureLibs?.();
    return out;
  },

  async _kaBatch(body, named) {
    if (!isObj(body)) throw err('the batch is { maps: [...], remove?: [key...], modes?: [{ id, name }] }');
    const bad = Object.keys(body).filter((k) => !['maps', 'remove', 'modes'].includes(k));
    if (bad.length) throw err(`unknown field${bad.length > 1 ? 's' : ''} ${bad.map((b) => `"${b}"`).join(', ')}`);
    const { maps = [], remove = [], modes } = body;
    if (!Array.isArray(maps)) throw err('maps is a list of key maps');
    if (!Array.isArray(remove)) throw err('remove is a list of keys (names or slots)');
    const at = (i) => (named ? `maps[${i}]` : '');
    // shapes first (nothing sent); the rule slot limit (6 per key before engine 6) is checked below
    const loose = maps.map((spec, i) => { try { return parseSpec(spec, { ...M.LOOSE, parts: true }); } catch (e) { throw prefixed(e, at(i)); } });
    const names0 = modes === undefined ? null : this._kaModeList(modes);
    await this._requireKeyActions();
    const info = await this._kaInfo();
    const v2 = info.engine >= 2, v6 = info.engine >= 6;
    const names = names0 && this._kaModeList(modes, v2 ? modeCount(info) : P.KA.MODES);
    if (!v2 && (names || loose.some(usesModes))) throw err(NEEDS_V2);
    if (info.engine < 5 && loose.some(M.usesNotHeld)) throw err(NEEDS_V5);
    if (info.engine < 4 && loose.some(M.speedByPressure)) throw err(NEEDS_V4);
    if (info.engine < 3 && loose.some(M.sharesSpeed)) throw err(NEEDS_V3);
    // FLASH rules (output 11): caps 'modeFlash', not an engine version (the engine stays 5)
    if (loose.some(usesFlash) && !(await this.getCaps()).features.includes('modeFlash')) throw err(NEEDS_FLASH);
    if (info.engine < P.KA.TEXT_ENGINE && loose.some(M.usesText)) throw err(NEEDS_V7);
    // do: { text: 'string' }: the text key slot that already holds it, else a free one from the top
    // (63 down, away from the ones people fill by hand); written below, once every map has parsed
    const strings = [...new Set(maps.flatMap((s) => (Array.isArray(s?.rules) ? s.rules : [])).map((r) => r?.do?.text).filter((t) => typeof t === 'string'))];
    const textSlots = strings.length ? await this._kaTextSlots(strings) : new Map();

    const keys = await this.listKeys();
    const slotOf = (ref, where) => {
      if (Number.isInteger(ref)) return ref;
      const s = String(ref).trim();
      if (/^\d+$/.test(s) && Number(s) < P.SLOTS) return Number(s);
      const hit = keys.find((k) => k.name.toLowerCase() === s.toLowerCase());
      if (!hit) throw err(`${where ? `${where}: ` : ''}no key named ${s}`);
      return hit.slot;
    };
    const keyName = (slot) => keys.find((k) => k.slot === slot)?.name ?? null;
    const slots = maps.map((spec, i) => slotOf(spec.slot ?? spec.key, at(i)));
    const gone = remove.map((ref, i) => slotOf(isObj(ref) ? ref.slot ?? ref.key : ref, named ? `remove[${i}]` : ''));
    const all = [...slots, ...gone];
    const twice = all.find((s, i) => all.indexOf(s) !== i);
    if (twice !== undefined) throw err(`${keyName(twice) ?? `slot ${twice}`} is in the batch twice`);

    const curModes = v2 ? await this._kaModes(info) : null;
    const finalModes = curModes && curModes.map((m) => ({ ...m, name: names?.find((x) => x.id === m.id)?.name ?? m.name }));
    if (finalModes && dupName(finalModes)) throw err(`two modes would be called "${dupName(finalModes)}"`);
    const modeOf = (ref, where) => {
      if (Number.isInteger(ref)) return ref;
      const hit = finalModes?.find((m) => m.name && m.name.toLowerCase() === ref.toLowerCase());
      if (!hit) throw err(`${where}: no mode named "${ref}" (name the mode first)`);
      return hit.id;
    };
    const wires = maps.map((spec, i) => {
      try { return parseSpec(spec, { slotOf: (k, w) => slotOf(M.LOOSE.slotOf(k), w), modeOf, self: slots[i], parts: v6, textSlot: (t) => textSlots.get(t)?.slot }); } catch (e) { throw prefixed(e, at(i)); }
    });
    if (!v6 && wires.some(M.usesHighModes)) throw err(NEEDS_V6);
    if (wires.some((w) => w.rules.some(walkerOnly))) throw err('a mode start / end trigger, a depth test or a glide curve runs only on firmware that keeps the maps in its program (the rule walker, e.g. the X68MAX build)');
    const highest = Math.max(0, ...wires.flatMap((w) => w.rules.flatMap((x) => [...(x.need?.on ?? []), ...(x.need?.off ?? []),
      ...(x.output === M.OUT.MODE && x.trigger !== P.KA.ARG ? [x.a] : [])])));
    if (v2 && highest > modeCount(info)) throw err(`mode ${highest}: the keyboard has modes 1..${modeCount(info)}`);

    const current = await this._kaRecords(info);
    const touched = new Set(all);
    // records after the write: the untouched keys' plus each new map's parts (engine 6: one per 6 rule slots)
    const after = current.filter((r) => !touched.has(r.slot)).length + wires.reduce((n, w) => n + splitParts(w.rules).length, 0);
    if (after > info.entries) {
      throw err(v6 ? `the key action table is full: the keyboard holds ${info.entries} records (6 rule slots each), this would make ${after}`
        : `the key action table is full: ${info.entries} keys can have a map, this would make ${after}`);
    }

    // conditions: reuse identical entries, allocate free ones; nothing written yet. A record's conditions
    // lie in one bank of 15 entries (engine 6; before it the table is the one bank).
    const conds = v2 ? await this._kaConds(info) : null;
    const table = conds && conds.map((e) => [...e]);
    const keep = new Set(current.filter((r) => !touched.has(r.slot)).flatMap((r) => refsOf(r.record)));
    const used = new Set(), changed = new Set();
    const BANK = P.KA.BANK, banks = table ? Math.max(1, Math.ceil(table.length / BANK)) : 0;
    const find = (entry, lo, hi) => { for (let i = lo; i < hi; i++) if (!M.isFree(table[i]) && M.sameEntry(table[i], entry)) return i; return -1; };
    const open = (lo, hi) => { const o = []; for (let k = lo; k < hi; k++) if (!keep.has(k + 1) && !used.has(k + 1)) o.push(k); return o; };
    const bankFor = (entries) => {
      const uniq = entries.filter((e, i) => entries.findIndex((x) => M.sameEntry(x, e)) === i);
      let best = null;
      for (let b = 0; b < banks && best?.missing !== 0; b++) {
        const lo = b * BANK, hi = Math.min(lo + BANK, table.length);
        const missing = uniq.filter((e) => find(e, lo, hi) < 0).length;
        if (missing <= open(lo, hi).length && (!best || missing < best.missing)) best = { b, missing };
      }
      if (!best) throw err(`the condition table is full (${table.length} entries): these maps need more different conditions than fit`);
      const lo = best.b * BANK, hi = Math.min(lo + BANK, table.length);
      return { bank: best.b, condIndex: (entry) => {
        let i = find(entry, lo, hi);
        if (i < 0) {
          const o = open(lo, hi);
          i = o.find((k) => M.isFree(table[k])) ?? o[0] ?? -1;
          if (i < 0) throw err(`the condition table is full (${table.length} entries): these maps need more different conditions than fit`);
          table[i] = entry;
          changed.add(i + 1);
        }
        used.add(i + 1);
        return i + 1;
      } };
    };
    const records = wires.map((w, i) => (w.rules.length ? toRecords(w, slots[i], v2 ? bankFor : undefined) : [P.encodeKaRecord({ slot: slots[i] })]));
    const clear = v2 ? [...table.keys()].map((k) => k + 1).filter((n) => !M.isFree(table[n - 1]) && !keep.has(n) && !used.has(n)) : [];

    // writes (every check above has passed): the texts first, before the rules that type them
    for (const [text, { slot, write }] of textSlots) if (write) await this.setText(slot, text);
    for (const m of finalModes ?? []) {
      if (m.name !== curModes[m.id - 1].name) await this._kaSetModeName(m.id, m.name);
    }
    for (const n of changed) if (table[n - 1].join() !== conds[n - 1].join()) await this._kaSetCond(n, table[n - 1]);
    const stored = [];
    for (let i = 0; i < maps.length; i++) {
      const got = [];
      for (const rec of records[i]) got.push((await this._kaQuery(P.kaSetPacket(slots[i], rec))).slice(8, 64));
      const had = current.filter((r) => r.slot === slots[i]).map((r) => r.record[6] ?? 0);
      for (const part of had) {                        // engine 6: parts the key no longer has
        if (records[i][0][1] && part >= records[i].length) await this._kaQuery(P.kaSetPacket(slots[i], P.encodeKaRecord({ slot: slots[i], part })));
      }
      stored.push(got);
    }
    for (const slot of gone) await this._kaQuery(P.kaSetPacket(slot, P.encodeKaRecord({ slot })));
    for (const n of clear) { await this._kaSetCond(n, P.KA_COND_FREE); table[n - 1] = [...P.KA_COND_FREE]; }

    const ctx = this._kaCtx(table, finalModes, keys);
    return {
      maps: stored.map((recs, i) => (recs[0][1] ? fromRecord(mergeParts(recs), keyName(slots[i]) ?? undefined, ctx)
        : { ...(keyName(slots[i]) && { key: keyName(slots[i]) }), slot: slots[i], removed: true })),
      removed: gone.map((slot) => ({ key: keyName(slot), slot })),
      ...(finalModes && { modes: finalModes.map(({ id, name }) => ({ id, name })) }),
    };
  },

  // modes: [{ id, name }] -> checked list (ids 1..max)
  _kaModeList(modes, max = P.KA.MAX_MODES) {
    if (!Array.isArray(modes)) throw err('modes is a list of { id, name }');
    const out = modes.map((m, i) => {
      if (!isObj(m) || Object.keys(m).some((k) => !['id', 'name', 'active', 'flash'].includes(k))) throw err(`modes[${i}] is { id, name }`);
      return { id: checkModeId(m.id, `modes[${i}].id`, max), name: checkModeName(m.name, `modes[${i}].name`) };
    });
    if (out.some((m, i) => out.findIndex((x) => x.id === m.id) !== i)) throw err('modes names a mode twice');
    return out;
  },
};
