// The keyboard schema (src/schema/*.json, format v1) and the SettingsBlock base: the schema is well
// formed, the blocks give the same bytes as the hand-written encoders did, and the generated front-end
// checks (zod, REST, CLI) follow the field table.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const S = require('../src/schema');
const { SettingsBlock } = require('../src/base/settings-block');
const P = require('../src/protocol');

const KNOWN_TYPES = ['bool', 'u8', 'u16', 'i8', 'i16', 'u32', 'rgb', 'enum', 'bits', 'bytes'];

test('schema: format v1, unique ids, known field types, offsets inside the report', () => {
  for (const a of S.AREAS) assert.equal(a.schema, 1, a.area);
  for (const b of Object.values(S.BLOCKS)) {
    assert.ok(['bit7', 'bit8', 'host'].includes(b.frame), `${b.id} frame`);
    assert.ok(b.get || b.set, `${b.id} reads or writes`);
    const used = new Map();
    for (const f of b.fields) {
      assert.ok(KNOWN_TYPES.includes(f.type), `${b.id}.${f.name} type ${f.type}`);
      for (const at of [f.at, f.setAt].filter((x) => x !== undefined)) assert.ok(at >= 1 && at < 64, `${b.id}.${f.name} at ${at}`);
      if (f.type === 'enum') assert.ok(Array.isArray(f.values) && f.values.length, `${b.id}.${f.name} values`);
      if (f.type === 'bits') assert.ok(Object.values(f.bits).every((x) => x >= 0 && x < 8), `${b.id}.${f.name} bits`);
      if (f.at === undefined || f.bit !== undefined || f.shift !== undefined || f.group) continue;
      const size = f.type === 'rgb' ? 3 : f.type === 'bytes' ? f.size : { u16: 2, i16: 2, u32: 4 }[f.type] ?? 1;
      for (let i = 0; i < size * (f.repeat ?? 1); i++) {
        assert.ok(!used.has(f.at + i), `${b.id}: ${f.name} overlaps ${used.get(f.at + i)} at ${f.at + i}`);
        used.set(f.at + i, f.name);
      }
    }
  }
  for (const t of Object.values(S.TABLES)) assert.ok(t.read || t.write || t.writeOne, `${t.id} reads or writes`);
  assert.ok(Object.keys(S.PER_KEY).length >= 6);
  const m = S.merged();
  assert.equal(m.schema, 1);
  assert.ok(m.blocks.length >= 10 && m.tables.length >= 15 && m.commands.length >= 10);
});

test('schema: the opcodes match the driver constants', () => {
  assert.deepEqual(S.block('options').get, [P.OP.GET_OPTIONS]);
  assert.deepEqual(S.block('options').set, [P.OP.SET_OPTIONS]);
  assert.deepEqual(S.block('lighting').get, [P.OP.GET_LED]);
  assert.deepEqual(S.block('sleep').get, [P.OP.GET_SLEEP]);
  assert.deepEqual(S.block('caps').get, [P.HOST.CAPS]);
  assert.deepEqual(S.block('gamepad').get, [P.HOST.GAMEPAD, 0]);
  assert.equal(S.table('keyActions').read[0], P.KA.OP);
  assert.equal(S.table('sequence').write[0], P.SEQ.OP);
  for (const [id, col] of [['actuation', P.HALL.ACTUATION], ['release', P.HALL.RELEASE], ['rtPress', P.HALL.RT_PRESS],
    ['rtRelease', P.HALL.RT_RELEASE], ['deadZone', P.HALL.DEAD_BOTTOM], ['mode', P.HALL.MODE]]) assert.equal(S.perKey(id).column, col, id);
  assert.deepEqual(S.table('gamepadBindings').fields[0].values.slice(1), P.GAMEPAD_TARGETS);
});

test('schema: the copy in src/schema matches the firmware checkout when it is there', (t) => {
  const dir = process.env.MAX68HE_FIRMWARE_DIR ?? path.join(__dirname, '..', '..', 'x68max-firmware');
  const fw = path.join(dir, 'firmware', 'schema');
  if (!fs.existsSync(fw)) return t.skip('no firmware/schema in the firmware checkout');
  for (const f of fs.readdirSync(fw).filter((x) => x.endsWith('.json'))) {
    const mine = path.join(__dirname, '..', 'src', 'schema', f);
    assert.ok(fs.existsSync(mine), `src/schema/${f} exists (npm run sync-schema)`);
    const lf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');   // either checkout may have CRLF (core.autocrlf)
    assert.equal(lf(mine), lf(path.join(fw, f)), `${f} matches (npm run sync-schema)`);
  }
});

const rnd = (n) => Math.floor(Math.random() * n);

test('SettingsBlock decodes and encodes like the gen2 keyboard options did (stock 0x89 / 0x09)', () => {
  const b = new SettingsBlock(S.block('options'));
  const r = new Array(64).fill(0);
  Object.assign(r, { 0: 0x89, 1: 1, 2: 7, 3: 1, 4: 3, 5: 1 });
  assert.deepEqual(b.decode(r), { os: 'mac', fnIndex: 7, antiMistouch: true, rtStability: 75, wasdSwap: true });
  r[4] = 9; r[1] = 9;
  assert.deepEqual(b.decode(r), { os: 'win', fnIndex: 7, antiMistouch: true, rtStability: 0, wasdSwap: true });
  const pkt = b.encode({ os: 'mac', fnIndex: 7, antiMistouch: true, rtStability: 50, wasdSwap: false });
  assert.deepEqual(pkt.slice(0, 8), [0x09, 0, 7, 1, 2, 0, 0, 0xff - ((0x09 + 7 + 1 + 2) & 0xff)]);
  assert.throws(() => b.encode({ fnIndex: 7, rtStability: 30 }), /rtStability is 0..125 in steps of 25/);
  assert.throws(() => b.encode({ fnIndex: 300, rtStability: 30 }), /rtStability is 0..125 in steps of 25/, 'checked first, as before');
  assert.throws(() => b.encode({ fnIndex: 300, rtStability: 25 }), /bad fnIndex/);
});

test('SettingsBlock: generated zod shape, REST check, CLI flags, defaults and summary', () => {
  const { z } = require('zod');
  const b = new SettingsBlock(S.block('options'));
  const shape = z.object(b.zod(z));
  assert.ok(shape.safeParse({ wasdSwap: true, rtStability: 125 }).success);
  assert.ok(!shape.safeParse({ rtStability: 30 }).success);
  assert.ok(!('os' in b.zod(z)), 'read-only fields are not inputs');
  assert.deepEqual(b.check({ wasdSwap: true, junk: 1 }), { wasdSwap: true });
  assert.throws(() => b.check({ rtStability: 30 }), (e) => e.status === 400 && /steps of 25/.test(e.message));
  assert.deepEqual(b.parseFlags({ 'wasd-swap': 'on', 'rt-stability': '50' }), { wasdSwap: true, rtStability: 50 });
  assert.throws(() => b.parseFlags({ 'wasd-swap': 'yes' }), /--wasd-swap is on or off/);
  const fw = new SettingsBlock(S.block('fwOptions'), { modeFlash: { encode: P.modeFlashBytes, decode: () => [] } });
  assert.equal(fw.defaults().dimPercent, 30);
  assert.deepEqual(fw.summary({ capsIndicator: true, idleMinutes: 5 }), ['Caps Lock indicator: on', 'Lighting off after idle: 5 min']);
  const fwShape = z.object(fw.zod(z));
  assert.ok(fwShape.safeParse({ releaseDebounceMs: 10, holdBarColor: [0, 255, 0] }).success);
  assert.ok(!fwShape.safeParse({ releaseDebounceMs: 11 }).success && !fwShape.safeParse({ dimPercent: 101 }).success);
});

test('SettingsBlock: firmware options read-modify-write keeps what a board lacks at its off value', () => {
  const codecs = { modeFlash: { encode: P.modeFlashBytes, decode: (bytes) => P.parseModeFlash([...new Array(24).fill(0), ...bytes]), merge: P.mergeModeFlash } };
  const b = new SettingsBlock(S.block('fwOptions'), codecs);
  const r = new Array(64).fill(0);
  r[0] = 0xfe; r[2] = 20; r[14] = 5; r[19] = 2; r[21] = 4;
  const cur = b.decode(r);
  assert.equal(cur.holdBarEscColor, undefined, '20-byte firmware: no Esc colour');
  assert.equal(cur.modeFlash, undefined);
  assert.equal(cur.textTyping, 'stop');
  const next = b.merge(cur, { idleMinutes: 9 }, ['holdBar']);
  assert.equal(next.textTyping, 'keep', 'no textTyping feature: written as keep');
  assert.equal(next.releaseDebounceMs, 0);
  assert.throws(() => b.merge(cur, { compatMode: true }, []), /Compatibility mode needs a newer open firmware/);
  assert.throws(() => b.merge(cur, { holdBarEscColor: [1, 2, 3] }, ['holdBar']), /Hold bar Esc colour needs a newer open firmware/);
  assert.throws(() => b.merge(cur, { holdBarColor: [0, 255, 0] }, []), /Hold progress bar needs a newer open firmware/);
  assert.throws(() => b.merge(cur, { modeFlash: [{ mode: 1, enter: false }] }, ['modeFlash']), /Mode flash needs a newer open firmware/);
  assert.equal(b.encode(next)[2], 0, 'byte 0 of the options after the header');
});

// tests/fixtures/schema-blocks.json: replies and writes recorded from the hand-written encoders before
// the blocks replaced them (decode: reply hex -> JSON; encode: JSON -> packet hex or { error })
const FIX = require('./fixtures/schema-blocks.json');
const hexOf = (a) => a.map((x) => x.toString(16).padStart(2, '0')).join('');
const bytesOf = (h) => h.match(/../g).map((x) => parseInt(x, 16));
function replay(name, decode, encode) {
  let n = 0;
  for (const c of FIX[name]) {
    const run = () => (c.kind === 'decode' ? decode(bytesOf(c.input)) : encode(c.input));
    let got;
    try { got = run(); } catch (e) { got = { error: e.message }; }
    if (Array.isArray(got) && Array.isArray(got[0])) got = got.map(hexOf); else if (Array.isArray(got) && got.length === 64) got = hexOf(got);
    assert.deepEqual(got, c.output, `${name} ${c.kind} #${n++}`);
  }
  return n;
}

test('fixtures: options and firmware options blocks give the recorded bytes', () => {
  assert.equal(replay('options', (r) => P.parseOptions(r), (v) => P.optionsPacket(v)), 80);
  assert.equal(replay('fwOptions', (r) => P.parseFwOptions(r), (v) => P.fwOptionsPacket(v)), 80);
});

test('fixtures: the gamepad block gives the recorded bytes', () => {
  assert.equal(replay('gamepad', (r) => P.parseGamepad(r), (v) => P.gamepadSetPacket(v)), 80);
});

test('fixtures: the texts table (PagedTable) gives the recorded pages', () => {
  assert.equal(replay('texts', null, ({ index, text }) => P.textPackets(index, text)), 40);
});

// the hand-written mm -> wire conversion the per-key columns replaced (answer key)
function oldMmToWire(subop, mm, unit) {
  const clamp = (lo, hi) => Math.min(Math.max(mm, lo), hi);
  let v = mm;
  if (subop === 0 || subop === 1) v = clamp(0.1, 3.4);
  else if (subop === 4) v = clamp(0.1, 4);
  else if (subop === 2 || subop === 3) v = clamp(0.01, 4);
  else if (subop === 6) v = clamp(0, 3.4);
  return Math.min(Math.max(Math.round(v / unit), 0), 0xffff);
}

test('PerKeyColumns: the hall column writes and the mm clamp match the recorded / hand-written ones', () => {
  const { PerKeyColumns } = require('../src/base/per-key-columns');
  const cols = new PerKeyColumns(Object.values(S.PER_KEY), S.merged().perKeyTransport);
  assert.deepEqual([...cols.wide].sort(), [0, 1, 2, 3, 4, 6]);
  assert.equal(replay('hallAll', null, ({ subop, values, last }) => cols.setAll(subop, values, last)), 10);
  assert.equal(replay('hallOne', null, ({ subop, slot, value, last }) => cols.setOne(subop, slot, value, last)), 40);
  for (let i = 0; i < 300; i++) {
    const sub = [0, 1, 2, 3, 4, 5, 6, 7, 9][rnd(9)], mm = (rnd(900) - 100) / 100, unit = [0.005, 0.01, 0.1][rnd(3)];
    assert.equal(cols.toWire(sub, mm, unit), oldMmToWire(sub, mm, unit), `column ${sub} ${mm} mm`);
  }
  assert.deepEqual(cols.readPackets('actuation').map((p) => p.slice(0, 4)), [0, 1, 2, 3].map((page) => [0xe5, 0, 1, page]));
  assert.equal(cols.readPackets('mode').length, 2);
  assert.equal(S.perKey('actuation').max, require('../src/limits').MAX_ACTUATION_MM);
});

test('fixtures: the lighting block gives the recorded bytes', () => {
  assert.equal(replay('lighting', (r) => P.parseLed(r), (v) => P.ledPacket(v)), 80);
});

test('every schema block, table and command is built on by some driver code (input reports are parsed, not built)', () => {
  const fs = require('fs'), path = require('path');
  const src = [];
  const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith('.js')) src.push(fs.readFileSync(p, 'utf8')); } };
  walk(path.join(__dirname, '..', 'src'));
  const all = src.join('\n');
  const unused = [];
  for (const [kind, map] of [['block', S.BLOCKS], ['table', S.TABLES], ['command', S.COMMANDS]]) {
    for (const [id, d] of Object.entries(map)) {
      if (d.frame === 'input' || d.generate) continue;
      if (!all.includes(`${kind}('${id}')`)) unused.push(`${kind} ${id}`);
    }
  }
  assert.deepEqual(unused, []);
});
