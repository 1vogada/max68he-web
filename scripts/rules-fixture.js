// Writes tests/fixtures/rules_vm.h: key action maps as dense programs (script VM 4, src/vm/rule-table.js)
// next to the 0xEE packets the driver writes for the same maps (the native engine's records), a scenario
// (key depths over time) and what the driver's reference walker (src/vm/rules-walker.js) says every 10 ms:
// keys, mouse buttons, pointer movement, modes, claimed keys. The firmware's test_rules replays each case
// twice: the walker (script_rules.c) must agree with these checks, and with the native engine
// (keyact.c + kamode.c) fed the packets, pass by pass. Cases: the mouse and tilde fixtures and the
// user's 11 maps (tests/fixtures/ka-user-maps.json, read from the keyboard), and those maps in one program
// with the kb-depth-colors script (a keyboard whose maps live in the program: src/vm/program-parts.js). Copy the file to
// x68max-firmware firmware/common/test/fixtures/rules_vm.h. Run: node scripts/rules-fixture.js
const fs = require('fs');
const path = require('path');
const V = require('../src/kbscript-vm');
const { rulesToProgram, rulesToVm } = require('../src/vm/ka-to-vm');
const { keyTable } = require('../src/kbcode-core');
const { fakeKeyboard } = require('../tests/fixtures/ka-fake');
const { MAX68HE_KEYS } = require('../tests/fixtures/max68he-keys');
const PP = require('../src/vm/program-parts');

const FILE = path.join(__dirname, '..', 'tests', 'fixtures', 'rules_vm.h');
const T = keyTable('max68he');
const slot = (n) => T.byName.get(n.toLowerCase()).slot;
const KIND = { KEYS: 0, BTN: 1, DX: 2, DY: 3, MODES: 4, MUTED: 5, GP: 6 };
const RAW_CMM = 30;   // the harness's "held" (conditions): from 0.30 mm, both sides

// scenario steps: [ms, key, mm] (0 = up)
const press = (t, k, ms, mm = 2.5) => [[t, k, mm], [t + ms, k, 0]];
const chord = (t, keys, k, ms) => [...keys.map((x) => [t, x, 2.5]), [t + 30, k, 2.5], [t + 30 + ms, k, 0], ...keys.map((x) => [t + 60 + ms, x, 0])];
const CASES = [
  { name: 'mouse', file: 'ka-mouse-mode', end: 7600, steps: [
    ...chord(100, ['Fn', 'LCtrl'], 'M', 3100), ...press(3400, 'RShift', 80), ...press(3600, 'PgDn', 50),
    ...press(3800, 'Up', 1500), ...press(5320, 'Left', 400, 1.2), ...press(5500, 'Down', 300), ...press(6000, 'Right', 200, 0.5),
    ...press(6600, 'Esc', 60), ...press(7000, 'Up', 200)] },
  { name: 'tilde', file: 'ka-tilde-mode', end: 6000, steps: [
    ...press(100, 'Esc', 50), ...chord(300, ['Fn', 'LCtrl'], 'B', 50), ...press(600, 'Esc', 100), ...press(900, 'Esc', 3200),
    ...chord(4300, ['Fn', 'LCtrl'], 'B', 50), [4600, 'Fn', 2.5], ...press(4650, 'Esc', 200), [4900, 'Fn', 0], ...press(5100, 'Esc', 2900 > 5900 ? 0 : 500)] },
  { name: 'user', file: 'ka-user-maps', end: 9000, steps: [
    [100, 'Fn', 2.5], ...press(150, 'Q', 60), [300, 'Fn', 0],
    ...chord(400, ['Fn', 'LCtrl'], 'M', 3100), ...press(3700, 'RShift', 80), ...press(3850, 'PgUp', 40), ...press(3950, 'PgDn', 40),
    ...press(4100, 'Right', 500, 0.6), ...press(4700, 'Right', 500, 3.0), ...press(5300, 'Up', 300, 1.6), ...press(5650, 'Down', 300, 2.2), ...press(6000, 'Left', 300, 0.1),
    ...press(6400, 'Esc', 50),
    ...chord(6600, ['Fn', 'LCtrl'], 'B', 50), ...press(6900, 'Esc', 80), ...press(7100, 'Esc', 3100 > 1800 ? 1800 : 0), [7100, 'Fn', 2.5], [7300, 'Fn', 0],
    ...press(8000, 'Esc', 100)] },
];
// glide and axis-from-depth outputs (walker STATUS [40] bit2) and the Fn + Esc hatch leaving both modes
CASES.push({ name: 'glide axis hatch', file: 'ka-glide-axis', end: 7600, noBytecode: true, steps: [
  ...chord(100, ['Fn', 'LCtrl'], 'M', 50), ...press(400, 'G', 100),
  ...[800, 840, 880, 920, 960].flatMap((t) => press(t, 'G', 20)),
  ...chord(1500, ['Fn', 'LCtrl'], 'N', 50),
  [1800, 'H', 0.4], [1850, 'H', 1.0], [1900, 'H', 2.0], [1950, 'H', 3.5], [2000, 'H', 0],
  ...press(2100, 'K', 300), [2150, 'H', 1.5], [2300, 'H', 0],
  ...press(2600, 'J', 200, 1.0), [3000, 'J', 1.5], [3200, 'J', 2.5], [3400, 'J', 0],
  [4000, 'Fn', 2.5], [4050, 'Esc', 2.5], [4100, 'H', 2.0], [6500, 'Fn', 0], [6500, 'Esc', 0], [6800, 'H', 0],
  ...press(7000, 'G', 100), ...press(7200, 'N', 50)] });
// the same maps next to the depth-colour script (its LED handler runs every 30 ms; the rule checks are the same)
CASES.splice(3, 0, { ...CASES[2], name: 'user + script', script: 'kb-depth-colors' });

async function scriptCode(name) {
  const C = require('../src/kbcode-core'), K = require('../src/kbcode');
  const { EXAMPLES } = require('../src/kbcode-examples');
  const STATE = { model: 'max68he', open: true, features: ['script', 'keyActions'], engine: 4, entries: 16,
    modes: [{ id: 1, name: '' }, { id: 2, name: '' }, { id: 3, name: '' }], profile: 0, unitMm: 0.005 };
  const r = await C.compile(EXAMPLES.find((e) => e.name === name).code, { state: STATE, run: K.runScript });
  if (!r.ok) throw new Error(`${name}: ${r.errors.map((e) => e.message).join('; ')}`);
  return r.plan.script.bytes;
}

async function enginePackets(spec) {
  const f = fakeKeyboard({ engine: 7, entries: 32, keys: MAX68HE_KEYS });
  await f.kb.setKeyActionsBatch(spec);
  return f.sent.filter((p) => p[0] === 0xee && [2, 5, 7].includes(p[1]));
}

function fnv(list) { let h = 0x811c9dc5; for (const b of list) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; } return h | 0; }

async function build() {
  const cases = [];
  for (const c of CASES) {
    const spec = require(`../tests/fixtures/${c.file}.json`);
    const r = rulesToProgram(spec, { keySlot: (n) => T.byName.get(String(n).toLowerCase())?.slot });
    if (!r.ok) throw new Error(`${c.name}: ${r.errors.join('; ')}`);
    if (c.script) r.bytes = V.withAbi(PP.withSections(await scriptCode(c.script), PP.keySections(r.bytes)), 4);
    const packets = await enginePackets(spec);
    const bc = rulesToVm(spec, { keySlot: (n) => T.byName.get(String(n).toLowerCase())?.slot });   // the plain bytecode form, for the bench
    if (!bc.ok && !c.noBytecode) throw new Error(`${c.name} (bytecode): ${bc.errors.join('; ')}`);
    const m = new V.Machine(r.bytes);
    if (!m.start(0)) throw new Error(`${c.name}: refused`);
    m.ctx.base = { [m.siteOf(slot('Fn'))]: 'fn', [m.siteOf(slot('Esc'))]: 0x29 }; m.ctx.fnCode = 'fn';   // the hatch keys (C: keymap_default)
    const travel = new Array(m.board.cols * m.board.rows).fill(0), down = new Set();
    const mapped = (spec.maps ?? []).map((x) => m.siteOf(slot(x.key)));
    const inputs = c.steps.map(([t, k, mm]) => [t, slot(k), Math.round(mm * 100)]).sort((a, b) => a[0] - b[0]);
    let modes = 0, dx = 0, dy = 0;
    const checks = [];
    for (let ms = 0; ms <= c.end; ms++) {
      for (const [t, s, cmm] of inputs) if (t === ms) { const site = m.siteOf(s); travel[site] = m.cmmToCounts(cmm); if (cmm >= RAW_CMM) down.add(site); else down.delete(site); }
      m.process({ travel, down }, ms, { modes });
      const next = (((modes | m.rq.on) & ~m.rq.off) ^ m.rq.tog) >>> 0;
      m.rq.on = m.rq.off = m.rq.tog = 0;
      if (next !== modes) m.rulesModes((next ^ modes) >>> 0, down);
      modes = next;
      dx += m.mdx; dy += m.mdy; m.mdx = m.mdy = 0;
      if (ms % 10) continue;
      const k = m.ruleKeys();
      const add = (kind, v) => checks.push([ms, kind, v | 0]);
      add(KIND.KEYS, fnv([k.mods, ...k.keys.slice().sort((a, b) => a - b)]));
      add(KIND.BTN, m.buttons()); add(KIND.DX, dx); add(KIND.DY, dy); add(KIND.MODES, modes);
      add(KIND.MUTED, mapped.reduce((b, site, i) => b | (m.isMuted(site) ? 1 << i : 0), 0));
      if (c.noBytecode) { const g = m.walker.gp; add(KIND.GP, [...g.half, ...g.trig].reduce((h, v) => (Math.imul(h, 31) + v) | 0, 7)); }
    }
    cases.push({ name: c.name, code: r.bytes, bytecode: bc.ok ? bc.bytes : [], packets, end: c.end, inputs, mapped: (spec.maps ?? []).map((x) => slot(x.key)), checks });
  }
  return cases;
}

const hex = (b) => `0x${b.toString(16).padStart(2, '0').toUpperCase()}`;
function header(cases) {
  const L = ['/* Generated by max68he scripts/rules-fixture.js: do not edit. Key action maps as dense programs',
    ' * (script VM 4 rule tables) and as the native engine\'s 0xEE packets, a scenario and what the driver\'s',
    ' * reference walker says every 10 ms. kind: 0 keys (FNV-1a of mods then the sorted usages), 1 mouse',
    ' * buttons, 2 / 3 pointer x / y moved so far, 4 modes (bit n-1 = mode n), 5 mapped keys claimed (bit i =',
    ' * mapped[i]), 6 gamepad axes (h = 7, then h * 31 + each of half[0..7], trig[0..1]). Inputs: [ms, slot, depth cmm];',
    ' * a key is held (conditions) from 0.30 mm. A case without bytecode (bc_len 0) has outputs bytecode lacks. */',
    '#ifndef RULES_VM_H', '#define RULES_VM_H', '#include <stdint.h>',
    'typedef struct { uint16_t ms; uint8_t slot; int16_t cmm; } rules_vm_input_t;',
    'typedef struct { uint16_t ms; uint8_t kind; int32_t value; } rules_vm_check_t;',
    'typedef struct { const char *name; const uint8_t *code; uint16_t len; const uint8_t *bytecode; uint16_t bc_len; const uint8_t (*packets)[64]; uint16_t n_packets;',
    '                 uint16_t end_ms; const rules_vm_input_t *inputs; uint16_t n_inputs; const uint8_t *mapped; uint8_t n_mapped;',
    '                 const rules_vm_check_t *checks; uint16_t n_checks; } rules_vm_case_t;'];
  cases.forEach((c, k) => {
    L.push('', `/* ${c.name}: program ${c.code.length} bytes, ${c.packets.length} engine packets */`);
    L.push(`static const uint8_t rvm_code_${k}[] = {`);
    for (let i = 0; i < c.code.length; i += 16) L.push(`  ${c.code.slice(i, i + 16).map(hex).join(', ')},`);
    L.push('};', `static const uint8_t rvm_bc_${k}[] = {   /* the same maps as plain bytecode (src/vm/ka-to-vm.js rulesToVm): ${c.bytecode.length} bytes */`);
    for (let i = 0; i < c.bytecode.length; i += 16) L.push(`  ${c.bytecode.slice(i, i + 16).map(hex).join(', ')},`);
    L.push('};', `static const uint8_t rvm_pk_${k}[][64] = {`);
    for (const p of c.packets) L.push(`  { ${p.map(hex).join(', ')} },`);
    L.push('};', `static const rules_vm_input_t rvm_in_${k}[] = {`);
    for (const [t, s, cmm] of c.inputs) L.push(`  { ${t}, ${s}, ${cmm} },`);
    L.push('};', `static const uint8_t rvm_map_${k}[] = { ${c.mapped.join(', ')} };`, `static const rules_vm_check_t rvm_chk_${k}[] = {`);
    for (let i = 0; i < c.checks.length; i += 6) L.push(`  ${c.checks.slice(i, i + 6).map(([t, kind, v]) => `{ ${t}, ${kind}, ${v} }`).join(', ')},`);
    L.push('};');
  });
  L.push('', 'static const rules_vm_case_t rules_vm_cases[] = {');
  cases.forEach((c, k) => L.push(`  { "${c.name}", rvm_code_${k}, ${c.code.length}, rvm_bc_${k}, ${c.bytecode.length}, rvm_pk_${k}, ${c.packets.length}, ${c.end}, rvm_in_${k}, ${c.inputs.length}, rvm_map_${k}, ${c.mapped.length}, rvm_chk_${k}, ${c.checks.length} },`));
  L.push('};', `#define RULES_VM_CASES ${cases.length}u`, '', '#endif /* RULES_VM_H */');
  return `${L.join('\n')}\n`;
}

if (require.main === module) {
  build().then((cases) => {
    fs.writeFileSync(FILE, header(cases));
    console.log(`${cases.length} cases, ${cases.reduce((n, c) => n + c.checks.length, 0)} checks -> ${FILE}`);
  }).catch((e) => { console.error(e.stack); process.exit(1); });
}

module.exports = { build, header, FILE, CASES };
