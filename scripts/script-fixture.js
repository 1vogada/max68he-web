// Writes tests/fixtures/script_vm.h: on-keyboard scripts compiled by the driver (kbcode ->
// kbscript.js), each with a scenario (key depths over time) and what the driver's reference VM
// (kbscript-vm.js) says the script has done at chosen moments: variables, LEDs, keys, mode
// requests, mouse, mute, run counts, faults. The firmware's test_script replays every program
// on the real VM (common/script.c) with the same inputs and must agree on every check: proof
// that compiler, reference VM and firmware match. Copy the file to x68max-firmware
// firmware/common/test/fixtures/script_vm.h. tests/kbscript.test.js checks it is current.
// Run: node scripts/script-fixture.js
const fs = require('fs');
const path = require('path');
const C = require('../src/kbcode-core');
const K = require('../src/kbcode');
const V = require('../src/kbscript-vm');
const { EXAMPLES } = require('../src/kbcode-examples');
const { squeeze } = require('../src/vm/squeeze');

const FILE = path.join(__dirname, '..', 'tests', 'fixtures', 'script_vm.h');
const STATE = { model: 'max68he', open: true, features: ['script', 'keyActions'], engine: 4, entries: 16,
  modes: [{ id: 1, name: '' }, { id: 2, name: '' }, { id: 3, name: '' }], profile: 0, unitMm: 0.005 };
const T = C.keyTable('max68he');
const slot = (name) => T.byName.get(name.toLowerCase()).slot;
const ex = (name) => EXAMPLES.find((e) => e.name === name).code;
// check kinds (firmware test_script.c test_fixture)
const KIND = { VAR: 0, LED: 1, KEY: 2, STATE: 3, MODES: 4, MDX: 5, MDY: 6, MBTN: 7, MUTED: 8, RUNS: 9, DROPPED: 10 };

// tap(name, at, ms, depth): a press of a key (down at `at`, up ms later)
const tapAt = (name, at, ms = 40, cmm = 200) => [[at, name, cmm], [at + ms, name, 0]];
const range = (a, b, step) => { const out = []; for (let t = a; t <= b; t += step) out.push(t); return out; };

// name, code, inputs [[ms, key, cmm]], end ms, checkpoints, what to look at
const CASES = [
  { name: 'kb-pulse', code: ex('kb-pulse'), end: 900, at: range(0, 900, 50),
    inputs: [[100, 'Space', 250], [400, 'Space', 350], [700, 'Space', 100]], leds: ['W', 'A', 'S', 'D', 'Space'] },
  { name: 'kb-count', code: ex('kb-count'), end: 1600, at: [...range(0, 1600, 40)],
    inputs: [...range(100, 640, 60).flatMap((t) => tapAt('Q', t, 30)), ...range(900, 1500, 200).flatMap((t) => tapAt('Q', t))], leds: ['Q', 'Esc', 'Space'] },
  { name: 'kb-chord', code: ex('kb-chord'), end: 1000, at: range(0, 1000, 50),
    inputs: [...tapAt('J', 100), ...tapAt('K', 180), ...tapAt('K', 500), ...tapAt('J', 800)], leds: ['N'] },
  { name: 'kb-depth-colors', code: ex('kb-depth-colors'), end: 400, at: range(0, 400, 30),
    inputs: [[50, 'A', 100], [80, 'S', 250], [120, 'D', 350], [200, 'A', 0], [260, 'Esc', 50], [300, 'S', 0]], leds: ['A', 'S', 'D', 'Esc', 'Q'] },
  { name: 'kb-caps-mouse', code: ex('kb-caps-mouse'), end: 600, at: range(0, 600, 25),
    inputs: [[50, 'Caps', 200], [100, 'L', 300], [150, 'I', 120], [200, 'U', 200], [260, 'U', 0], [300, 'L', 0], [320, 'I', 0], [400, 'Caps', 0], [450, 'J', 300], [500, 'J', 0]],
    mouse: true, muted: ['Caps', 'I', 'J', 'U', 'Q'] },
  { name: 'events', end: 1200, at: range(0, 1200, 20), leds: ['W'], keys: ['A', 'B', 'LShift'],
    inputs: [[100, 'W', 100], [150, 'W', 260], [200, 'W', 150], [240, 'W', 270], [700, 'W', 0], [800, 'E', 200], [830, 'E', 0], [900, 'R', 100], [1000, 'R', 0]],
    code: `kb.onKeyboard(({ on, every, held, depth, tap, press, release, led, timer, stopTimer }) => {
  let presses = 0, releases = 0, downs = 0, ups = 0, holds = 0, ticks = 0, any = 0, lastKey = -1, heldMs = 0, timers = 0;
  on('press', 'W', () => { presses++; press('LShift'); });
  on('release', 'W', () => { releases++; release('LShift'); });
  on('down', 'W', 250, () => { downs++; tap('A'); led('W', 'red'); });
  on('up', 'W', 250, () => { ups++; led('W', -1); });
  on('hold', 'W', 300, () => { holds++; heldMs = held('W'); timer(2, 120); });
  on('timer', 2, () => { timers++; tap('B'); timer(3, 50); });
  on('timer', 3, () => { timers += 10; stopTimer(3); });
  on('press', '*', (k) => { any++; lastKey = k; });
  every(7, () => { ticks++; });
});
` },
  { name: 'ops', end: 60, at: [0, 30, 60],
    code: `kb.onKeyboard(({ random, hsv, min, max, abs, rgb }) => {
  let a = 7, b = -3, s = 0, f = 0, g = 0, h = 0, r1 = 0, r2 = 0, c1 = 0, c2 = 0, t = 0, u = 0;
  const arr = [5, 4, 3, 2, 1];
  function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }
  function fact(n) { let p = 1; for (let i = 2; i <= n; i++) p *= i; return p; }
  for (const x of arr) s += x * x;
  let i = 0;
  while (true) { i++; if (i % 2) continue; if (i > 9) break; arr[i % 5] += i; }
  do { a--; } while (a > 3);
  f = fact(6) / b + (b % 2) - (-7 / 2) + (1 << 20 >> 18) + (-16 >>> 28) + (b ^ 5) + (~b & 255) + (b | 64);
  g = clamp(250, 0, 100) + clamp(-5, 0, 100) * 2 + min(b, 4) * 1000 + max(b, 4) + abs(b);
  h = a > 2 && b < 0 ? 11 : 22;
  h += (0 || 5) + (3 && 4) + !h + (a === 3) + (a !== 3);
  r1 = random(100); r2 = random(7);
  c1 = hsv(200, 180, 90); c2 = rgb(300, 20, a);
  t = 2147483647 + 1; u = -2147483648 / -1;
});
` },
  { name: 'budget', end: 300, at: [...range(0, 300, 5)], keys: ['C'],
    inputs: [...tapAt('X', 20), ...tapAt('Y', 40)],
    code: `kb.onKeyboard(({ on, press, every }) => {
  let n = 0, done = 0, ticks = 0, spin = 0;
  on('press', 'X', () => {                      // ~5000 steps: runs over many passes
    for (let i = 0; i < 1000; i++) n += 2;
    done = 1;
    press('C');
  });
  every(3, () => { ticks++; });                 // queued behind the long handler, never twice
  on('press', 'Y', () => { while (true) spin++; });   // never ends: stops at 20000 steps
});
` },
  { name: 'fault', end: 120, at: [0, 20, 40, 60, 120], leds: ['F'],
    inputs: [[50, 'F', 200], [80, 'F', 0], [100, 'F', 200]],
    code: `kb.onKeyboard(({ on, ledAll }) => {
  let z = 0, after = 0;
  ledAll('blue');
  on('press', 'F', () => { after = 1 / z; after = 5; });
});
` },
];

async function build() {
  const cases = [];
  // every case as compiled and (VM 4) squeezed into the dense form; the budget case counts instructions, so only as compiled
  for (const c of CASES.flatMap((x) => (x.name === 'budget' ? [x] : [x, { ...x, name: `${x.name} (dense)`, dense: true }]))) {
    const r = await C.compile(c.code, { state: STATE, run: K.runScript });
    if (!r.ok) throw new Error(`${c.name}: ${r.errors.map((e) => `${e.line}: ${e.message}`).join('; ')}`);
    const code = c.dense ? squeeze(r.plan.script.bytes).bytes : r.plan.script.bytes;
    const m = new V.Machine(code);
    const travel = new Array(m.board.cols * m.board.rows).fill(0), down = new Set();
    const inputs = c.inputs ?? [];
    const set = (name, cmm) => {
      const site = m.siteOf(slot(name));
      travel[site] = m.cmmToCounts(cmm);
      if (cmm >= 30) down.add(site); else down.delete(site);
    };
    // as the firmware test: COMMIT -> start at 0 and one pass at 0, then a pass every ms from 0
    m.start(0);
    m.process({ travel, down }, 0);
    const globals = Object.entries(r.plan.script.globals);
    const checks = [];
    for (let ms = 0; ms <= c.end; ms++) {
      for (const [t, name, cmm] of inputs) if (t === ms) set(name, cmm);
      m.process({ travel, down }, ms);
      if (!c.at.includes(ms)) continue;
      const add = (kind, index, value) => checks.push([ms, kind, index, value]);
      for (const [, g] of globals) for (let i = 0; i < (g.length ?? 1); i++) add(KIND.VAR, g.slot + i, m.var[g.slot + i]);
      for (const n of c.leds ?? []) { const site = m.siteOf(slot(n)); add(KIND.LED, slot(n), m.ov.has(site) ? m.ov.get(site) : -1); }
      for (const n of c.keys ?? []) add(KIND.KEY, usageOf(n), m.keyActive(usageOf(n), ms) ? 1 : 0);
      for (const n of c.muted ?? []) add(KIND.MUTED, slot(n), m.mute.has(m.siteOf(slot(n))) ? 1 : 0);
      if (c.mouse) { add(KIND.MDX, 0, m.mdx); add(KIND.MDY, 0, m.mdy); add(KIND.MBTN, 0, m.mbtn); }
      add(KIND.STATE, 0, m.state * 256 + m.fault);
      add(KIND.MODES, 0, m.rq.on | (m.rq.off << 3) | (m.rq.tog << 6));
      add(KIND.RUNS, 0, m.runs);
      add(KIND.DROPPED, 0, m.dropped);
    }
    cases.push({ name: c.name, code, end: c.end, inputs: inputs.map(([t, n, cmm]) => [t, slot(n), cmm]), checks });
  }
  return cases;
}

const { keyToMods } = require('../src/keys');
function usageOf(name) { const { mods, usage } = keyToMods(name); return usage || 0xe0 + Math.log2(mods); }

function header(cases) {
  const L = [];
  L.push('/* Generated by max68he scripts/script-fixture.js: do not edit. On-keyboard scripts compiled by the');
  L.push(' * driver, a scenario for each (key depths in centi-mm over time) and what the driver\'s reference VM');
  L.push(' * (src/kbscript-vm.js) says at each check. kind: 0 variable [index], 1 LED of slot [index] (0xRRGGBB, -1 =');
  L.push(' * off), 2 key usage [index] held, 3 state * 256 + fault, 4 mode requests (on | off << 3 | tog << 6), 5 / 6');
  L.push(' * mouse dx / dy not sent, 7 mouse buttons, 8 slot [index] muted, 9 handler runs, 10 events dropped. */');
  L.push('#ifndef SCRIPT_VM_H');
  L.push('#define SCRIPT_VM_H');
  L.push('#include <stdint.h>');
  L.push('typedef struct { uint16_t ms; uint8_t slot; int16_t cmm; } script_vm_input_t;');
  L.push('typedef struct { uint16_t ms; uint8_t kind; int16_t index; int32_t value; } script_vm_check_t;');
  L.push('typedef struct { const char *name; const uint8_t *code; uint16_t len; uint16_t end_ms;');
  L.push('                 const script_vm_input_t *inputs; uint16_t n_inputs; const script_vm_check_t *checks; uint16_t n_checks; } script_vm_case_t;');
  cases.forEach((c, k) => {
    L.push('');
    L.push(`/* ${c.name}: ${c.code.length} bytes */`);
    L.push(`static const uint8_t svm_code_${k}[] = {`);
    for (let i = 0; i < c.code.length; i += 16) L.push(`  ${c.code.slice(i, i + 16).map((b) => `0x${b.toString(16).padStart(2, '0').toUpperCase()}`).join(', ')},`);
    L.push('};');
    L.push(`static const script_vm_input_t svm_in_${k}[] = {`);
    if (!c.inputs.length) L.push('  { 0, 0, 0 },');
    for (const [t, s, cmm] of c.inputs) L.push(`  { ${t}, ${s}, ${cmm} },`);
    L.push('};');
    L.push(`static const script_vm_check_t svm_chk_${k}[] = {`);
    for (let i = 0; i < c.checks.length; i += 4) L.push(`  ${c.checks.slice(i, i + 4).map(([t, kind, idx, v]) => `{ ${t}, ${kind}, ${idx}, ${v} }`).join(', ')},`);
    L.push('};');
  });
  L.push('');
  L.push('static const script_vm_case_t script_vm_cases[] = {');
  cases.forEach((c, k) => L.push(`  { "${c.name}", svm_code_${k}, ${c.code.length}, ${c.end}, svm_in_${k}, ${c.inputs.length}, svm_chk_${k}, ${c.checks.length} },`));
  L.push('};');
  L.push(`#define SCRIPT_VM_CASES ${cases.length}u`);
  L.push('');
  L.push('#endif /* SCRIPT_VM_H */');
  return `${L.join('\n')}\n`;
}

if (require.main === module) {
  build().then((cases) => {
    fs.writeFileSync(FILE, header(cases));
    console.log(`${cases.length} programs, ${cases.reduce((n, c) => n + c.checks.length, 0)} checks -> ${FILE}`);
  }).catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { build, header, FILE, CASES };
