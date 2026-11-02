// Key action maps (0xEE, caps 'keyActions') as a whole table: read, check, write back and
// compare. Used by the flasher (a firmware update erases the table's flash sector) and by
// profile export / import. The firmware keeps ONE table for all profiles.
// Entry: { slot, key, record: [56 bytes], map }. record is the source of truth; map (the
// spec.js JSON with its summary) is only there to read. Key action engine 2 adds the
// condition table (15 raw 4-byte entries) and the 3 mode names: a table is { maps, conditions?,
// modeNames? }; restore order is names, conditions, records, then unused conditions are cleared.
// Engine 6: as many conditions as the keyboard has (4- or 12-byte entries), 32 mode names plus modeFlash
// (per mode its own flash settings or null), and a key with more records (parts) is in maps once per part
// (record [6] = the part).
// A keyboard whose maps live in the program (caps 'kaProgram') has no records: its table is
// { maps: [], program: { modes, maps } (the key action JSON), modeNames }; writing one there (or a records
// table, e.g. the flasher's backup from an engine firmware) rebuilds the program's maps, and a program
// table goes onto an engine keyboard through the normal batch write (programTable / writeProgram).
const P = require('../../protocol');
const { parseSpec, toRecord, fromRecord, mergeParts } = require('./spec');
const M = require('./modes');

const isBytes = (a, len) => Array.isArray(a) && a.length === len && a.every((v) => Number.isInteger(v) && v >= 0 && v <= 255);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const label = (m) => (m.key ? `${m.key} (slot ${m.slot})` : `slot ${m.slot}`);

// false on stock firmware and open firmware without key action maps
async function hasKeyActions(kb) {
  if (!kb?.info?.custom) return false;
  return (await kb.getCaps()).features.includes('keyActions');
}

// the whole table: { maps, conditions?, modeNames? } (engine 2 adds the last two)
async function readTable(kb) {
  const t = await kb.keyActionTable();
  if (t.program) {
    const modeNames = Array.from({ length: P.KA.MAX_MODES }, (_, i) => t.program.modes.find((m) => m.id === i + 1)?.name ?? '');
    return { maps: [], program: t.program, modeNames };
  }
  const keys = await kb.listKeys();
  const names = new Map(keys.map((k) => [k.slot, k.name]));
  const modes = t.modeNames?.map((name, i) => ({ id: i + 1, name }));
  const ctx = kb._kaCtx(t.conditions ?? null, modes ?? null, keys);
  const maps = t.records.map(({ slot, record }) => {
    const key = names.get(slot) ?? null;
    return { slot, key, record, map: fromRecord(record, key ?? undefined, ctx) };
  });
  return { maps, ...(t.conditions && { conditions: t.conditions, modeNames: t.modeNames }), ...(t.modeFlash && { modeFlash: t.modeFlash }) };
}

// every map on the keyboard (caps checked by the caller or by keyActionRecords)
async function readMaps(kb) {
  return (await readTable(kb)).maps;
}

const refsOf = (record) => P.decodeKaRecord(record).rules.map((x) => x.cond).filter(Boolean);
const partOf = (m) => m.record?.[6] ?? 0;
const idOf = (m) => `${m.slot}:${partOf(m)}`;
// true when the table needs key action engine 6 (parts, more than 15 conditions, modes 4..32)
function needsEngine6(table) {
  return (table.maps ?? []).some((m) => partOf(m) || refsOf(m.record).some((n) => n > P.KA.CONDS)) ||
    (table.conditions ?? []).slice(P.KA.CONDS).some((e) => !M.isFree(e)) || (table.conditions ?? []).some((e) => e.length > 4) ||
    (table.modeNames ?? []).slice(P.KA.MODES).some(Boolean) || (table.modeFlash ?? []).some(Boolean);
}
// true when the table needs key action engine 2 (conditions, modes, mouse keys)
function needsEngine2(table) {
  return (table.modeNames ?? []).some(Boolean) || (table.maps ?? []).some((m) => P.decodeKaRecord(m.record).rules
    .some((x) => x.cond || x.trigger === P.KA.ARG || x.output === M.OUT.MODE || x.output === M.OUT.MOUSE_KEYS));
}

const isColor = (c) => isBytes(c, 3);
// conditions: 15 entries the firmware takes (engine 6: 15..255); modeNames: 3 names of at most 16 bytes
// (engine 6: 32); modeFlash (engine 6): per mode null or { enter, enterColor, leave, leaveColor }
function checkExtras(t, bad) {
  if (t.conditions !== undefined) {
    if (!Array.isArray(t.conditions) || t.conditions.length < P.KA.CONDS || t.conditions.length > P.KA.MAX_CONDS) {
      bad(`key action conditions: ${P.KA.CONDS}..${P.KA.MAX_CONDS} entries`);
    }
    t.conditions.forEach((e, i) => { const why = M.entryProblem(e); if (why) bad(`key action condition ${i + 1}: ${why}`); });
  }
  if (t.modeFlash !== undefined) {
    if (!Array.isArray(t.modeFlash) || t.modeFlash.length !== t.modeNames?.length) bad('mode flash: one entry per mode name');
    t.modeFlash.forEach((f, i) => {
      if (f !== null && (!f || typeof f.enter !== 'boolean' || typeof f.leave !== 'boolean' || !isColor(f.enterColor) || !isColor(f.leaveColor))) {
        bad(`mode flash ${i + 1}: null or { enter, enterColor, leave, leaveColor }`);
      }
    });
  }
  if (t.modeNames !== undefined) {
    if (!Array.isArray(t.modeNames) || (t.modeNames.length !== P.KA.MODES && t.modeNames.length !== P.KA.MAX_MODES)) {
      bad(`mode names: ${P.KA.MODES} or ${P.KA.MAX_MODES} names`);
    }
    t.modeNames.forEach((n, i) => {
      if (typeof n !== 'string') bad(`mode name ${i + 1}: not a string`);
      try { P.encodeModeName(n); } catch (e) { bad(`mode name ${i + 1}: ${e.message}`); }
    });
    const named = t.modeNames.filter(Boolean).map((n) => n.toLowerCase());
    if (new Set(named).size !== named.length) bad('mode names: two modes share a name');
  }
}

// Throws (through bad) unless every entry is a map the normal set path would write: the
// record decodes, passes parseSpec and encodes back to the same bytes.
function checkMaps(maps, bad, conditions) {
  if (!Array.isArray(maps)) bad('key action maps: maps is a list');
  const ctx = { conds: conditions };
  const raw = { slotOf: (k) => k, modeOf: (m) => m };
  // the entry in the record's bank (a condition can be in more banks)
  const condIn = (bank) => (entry) => {
    const lo = bank * P.KA.BANK;
    const i = conditions.findIndex((e, k) => k >= lo && k < lo + P.KA.BANK && e.join() === entry.join());
    return 1 + (i >= 0 ? i : conditions.findIndex((e) => e.join() === entry.join()));
  };
  const seen = new Set();
  maps.forEach((m, i) => {
    const where = `key action map ${i}`;
    if (!m || typeof m !== 'object' || Array.isArray(m)) bad(`${where}: not an object`);
    if (!Number.isInteger(m.slot) || m.slot < 0 || m.slot >= P.SLOTS) bad(`${where}: slot is 0..${P.SLOTS - 1}`);
    if (!isBytes(m.record, P.KA.RECORD)) bad(`${where}: record is ${P.KA.RECORD} bytes`);
    if (seen.has(idOf(m))) bad(`${where}: slot ${m.slot}${partOf(m) ? ` part ${partOf(m)}` : ''} twice`);
    seen.add(idOf(m));
    if (m.record[0] !== m.slot) bad(`${where}: the record is for slot ${m.record[0]}, not ${m.slot}`);
    if (!m.record[1]) bad(`${where}: no rules`);
    const missing = refsOf(m.record).find((n) => !conditions || n > conditions.length || M.isFree(conditions[n - 1]));
    if (missing !== undefined) bad(`${where}: a rule uses condition entry ${missing}, which is not in the file`);
    let again;
    const part = partOf(m), bank = m.record[7] ?? 0;
    try {
      again = toRecord(parseSpec(fromRecord(m.record, undefined, ctx), { ...raw, self: m.slot, parts: true }), m.slot, condIn(bank), { part, bank });
    } catch (e) { bad(`${where}: ${e.message}`); }
    if (again.join() !== m.record.join()) bad(`${where}: the record is not one this driver writes`);
  });
}

// Writes maps as raw records. replace: maps not in the list are removed first (frees table
// entries) and records already on the keyboard are skipped. keepGoing: a refused key goes to
// failed instead of stopping. onStep(text) reports progress.
async function writeMaps(kb, maps, { replace = false, keepGoing = false, onStep = () => {} } = {}) {
  const out = { written: [], removed: [], failed: [] };
  const cur = replace ? new Map((await kb.keyActionRecords()).map((r) => [idOf(r), r])) : new Map();
  const want = new Set(maps.map(idOf)), wantSlot = new Set(maps.map((m) => m.slot));
  const one = async (m, record, list) => {
    try {
      await kb._kaSetRecord(m.slot, record);
      list.push(m.slot);
    } catch (e) {
      if (!keepGoing) throw Object.assign(e, { keyMaps: out });   // what was already written
      out.failed.push({ slot: m.slot, key: m.key ?? null, error: e.message });
    }
  };
  for (const [id, r] of cur) {
    if (want.has(id)) continue;
    const part = partOf(r);
    if (!wantSlot.has(r.slot) && part) continue;        // part 0's removal takes every part
    onStep(`removing the key map of slot ${r.slot}${part ? ` (part ${part})` : ''}`);
    await one({ slot: r.slot }, P.encodeKaRecord({ slot: r.slot, part }), out.removed);
  }
  for (const m of maps) {
    if (cur.get(idOf(m))?.record.join() === m.record.join()) continue;
    onStep(`key map of ${label(m)}`);
    await one(m, m.record, out.written);
  }
  return out;
}

const hex = (c) => (Array.isArray(c) && c.some(Boolean) ? `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}` : true);
// a records table ({ maps: [{ slot, key, record }], conditions?, modeNames?, modeFlash? }) as the key action
// JSON { modes, maps } (one map per key, its parts merged)
async function programTable(kb, table) {
  if (table.program) return table.program;
  const keys = await kb.listKeys();
  const names = new Map(keys.map((k) => [k.slot, k.name]));
  const ctx = { conds: table.conditions ?? null, modeName: (id) => table.modeNames?.[id - 1] ?? '', keyName: (s) => names.get(s) };
  const slots = [...new Set((table.maps ?? []).map((m) => m.slot))].sort((a, b) => a - b);
  const maps = slots.map((slot) => {
    const parts = table.maps.filter((m) => m.slot === slot).sort((a, b) => partOf(a) - partOf(b)).map((m) => m.record);
    const { summary, ...m } = fromRecord(mergeParts(parts), names.get(slot) ?? undefined, ctx);
    return m;
  });
  const modes = [];
  (table.modeNames ?? []).forEach((name, i) => {
    const f = table.modeFlash?.[i];
    if (!name && !f) return;
    modes.push({ id: i + 1, ...(name && { name }), ...(f && { flash: { flash: f.enter ? hex(f.enterColor) : false, leaveFlash: f.leave ? hex(f.leaveColor) : false } }) });
  });
  return { modes, maps };
}

const norm = (maps) => JSON.stringify([...maps].map(({ summary, ...m }) => m).sort((a, b) => a.slot - b.slot));

// a { modes, maps } table onto a keyboard: kaProgram -> the program's maps; an engine -> one batch (maps
// not in it removed, mode names), then each mode's flash. -> { written: [slot], removed: [slot], failed, conditions, modeNames }
async function writeProgram(kb, json) {
  if (await kb._kaProg()) {
    const before = (await kb._progTable()).maps.map((m) => m.slot);
    await kb._progReplace(json);
    const now = new Set(json.maps.map((m) => m.slot));
    return { written: json.maps.map((m) => m.slot), removed: before.filter((s) => !now.has(s)), failed: [], conditions: 0, modeNames: json.modes.filter((m) => m.name).length };
  }
  const cur = await kb.getKeyActions();
  const want = new Set(json.maps.map((m) => m.slot));
  const remove = cur.map((m) => m.slot).filter((s) => !want.has(s));
  const named = json.modes.filter((m) => m.name).map(({ id, name }) => ({ id, name }));
  await kb.setKeyActionsBatch({ maps: json.maps, remove, ...(named.length && { modes: named }) });
  for (const m of json.modes.filter((x) => x.flash)) {
    const f = m.flash, rgb = (v) => (typeof v === 'string' ? [1, 3, 5].map((o) => parseInt(v.slice(o, o + 2), 16)) : [0, 0, 0]);
    await kb.setModeFlash(m.id, { enter: f.flash !== false, enterColor: rgb(f.flash), leave: f.leaveFlash !== false, leaveColor: rgb(f.leaveFlash) });
  }
  return { written: json.maps.map((m) => m.slot), removed: remove, failed: [], conditions: 0, modeNames: named.length };
}

// Writes a whole table: mode names, conditions (the used ones), records (writeMaps), then clears
// conditions no record on the board uses (and, when the table lists conditions, that it has unused).
// -> writeMaps' result plus { conditions, modeNames } (entries / names written). Engine 1: maps only.
async function writeTable(kb, table, opts = {}) {
  const { onStep = () => {} } = opts;
  if (table.program || await kb._kaProg()) {
    onStep('key action maps (the keyboard\'s program)');
    return writeProgram(kb, await programTable(kb, table));
  }
  const info = await kb._kaInfo();
  const v2 = info.engine >= 2;
  let names = 0, conds = 0;
  const cur = v2 ? await kb._kaConds(info) : null;
  if (v2 && table.modeNames) {
    const now = await kb._kaModes(info);
    for (let id = 1; id <= Math.min(now.length, table.modeNames.length); id++) {
      const flash = table.modeFlash?.[id - 1] ?? null;
      const sameFlash = JSON.stringify(flash) === JSON.stringify(now[id - 1].flash ?? null);
      if (now[id - 1].name === table.modeNames[id - 1] && (sameFlash || !flash)) continue;
      onStep(`name of mode ${id}`);
      await kb._kaSetModeName(id, table.modeNames[id - 1], info.engine >= 6 && flash ? flash : undefined);
      names++;
    }
  }
  if (v2 && table.conditions) {
    for (let n = 1; n <= Math.min(cur.length, table.conditions.length); n++) {
      const e = table.conditions[n - 1];
      if (M.isFree(e) || e.join() === cur[n - 1].join()) continue;
      onStep(`condition ${n}`);
      await kb._kaSetCond(n, e);
      cur[n - 1] = e;
      conds++;
    }
  }
  const out = await writeMaps(kb, table.maps, opts);
  if (v2) {
    const used = new Set((await kb.keyActionRecords()).flatMap((r) => refsOf(r.record)));
    for (let n = 1; n <= cur.length; n++) {
      if (M.isFree(cur[n - 1]) || used.has(n) || (table.conditions && !M.isFree(table.conditions[n - 1]))) continue;
      await kb._kaSetCond(n, P.KA_COND_FREE);
      conds++;
    }
  }
  return { ...out, conditions: conds, modeNames: names };
}

// conditions / names that differ from the board's: [{ slot: null, key, why }]
function compareExtras(table, back) {
  const out = [];
  if (table.conditions && back.conditions) {
    table.conditions.forEach((e, i) => {
      if (!M.isFree(e) && e.join() !== back.conditions[i]?.join()) out.push({ slot: null, key: `condition ${i + 1}`, why: back.conditions[i] ? 'reads back different' : 'the keyboard has fewer conditions' });
    });
  }
  if (table.modeNames && back.modeNames) {
    table.modeNames.forEach((n, i) => { if (n !== (back.modeNames[i] ?? '')) out.push({ slot: null, key: `mode ${i + 1} name`, why: 'reads back different' }); });
  }
  return out;
}

// maps that are not on the keyboard byte for byte: [{ slot, key, why }]
function compareMaps(maps, back) {
  const got = new Map(back.map((r) => [idOf(r), r.record]));
  return maps.flatMap((m) => {
    const r = got.get(idOf(m));
    if (!r) return [{ slot: m.slot, key: m.key ?? null, why: 'missing after the write' }];
    return r.join() === m.record.join() ? [] : [{ slot: m.slot, key: m.key ?? null, why: 'reads back different' }];
  });
}

// The flasher's restore: write every kept map (with its conditions and mode names), read the
// table back and compare. kept: the maps list or { maps, conditions?, modeNames? }.
// { restored, problems: [{ slot, key, why }] }; a refused key does not stop the others.
async function restoreMaps(kb, kept) {
  const table = Array.isArray(kept) ? { maps: kept } : kept;
  const { maps } = table;
  if (table.program || await kb._kaProg()) {
    const json = await programTable(kb, table);
    try { await writeProgram(kb, json); } catch (e) {
      return { restored: 0, problems: [{ slot: null, key: 'key maps', why: e.message }] };
    }
    const back = await kb.getKeyActions();
    const problems = json.maps.flatMap((m) => {
      const b = back.find((x) => x.slot === m.slot);
      if (!b) return [{ slot: m.slot, key: m.key ?? null, why: 'missing after the write' }];
      return norm([b]) === norm([m]) ? [] : [{ slot: m.slot, key: m.key ?? null, why: 'reads back different' }];
    });
    const modes = await kb.getModes();
    for (const m of json.modes) if (m.name && modes[m.id - 1]?.name !== m.name) problems.push({ slot: null, key: `mode ${m.id} name`, why: 'reads back different' });
    return { restored: json.maps.length - problems.filter((p) => p.slot !== null).length, problems, maps: json.maps.length };
  }
  const engine = (await kb._kaInfo()).engine;
  if (needsEngine2(table) && engine < 2) {
    return { restored: 0, problems: [{ slot: null, key: 'key maps', why: 'the maps use conditions, modes or mouse keys, which the new firmware does not have' }] };
  }
  if (needsEngine6(table) && engine < 6) {
    return { restored: 0, problems: [{ slot: null, key: 'key maps', why: 'the maps use more records per key, more conditions or modes 4..32, which the new firmware does not have (key action engine 6)' }] };
  }
  const { failed } = await writeTable(kb, table, { keepGoing: true });
  const back = await kb.keyActionTable();
  const bad = new Set(failed.map((f) => f.slot));
  const problems = [...failed.map((f) => ({ slot: f.slot, key: f.key, why: f.error })),
    ...compareMaps(maps, back.records).filter((p) => !bad.has(p.slot))];
  const extras = compareExtras(table, back);
  return { restored: maps.length - problems.length, problems: [...problems, ...extras] };
}

module.exports = { programTable, writeProgram, hasKeyActions, readTable, readMaps, checkMaps, checkExtras, needsEngine2, needsEngine6, writeTable, writeMaps, compareMaps,
  compareExtras, restoreMaps, plural, label };
