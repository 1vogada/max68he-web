// The Code tab's simulator: a kbcode script (or a program read from the keyboard) run on the PC with the
// driver's reference VM (src/kbscript-vm.js) and rule walker (src/vm/rules-walker.js), fed a scenario of
// key presses, so the page shows which outputs each press would produce. Read only: nothing is sent to
// the keyboard. Pure apart from compiling the script (kbcode's sandbox).
//
// Scenario: one step a line ('#' starts a comment), keys joined with '+':
//   press Q [mm]          down to mm (default 2.5) and stay
//   release Q             back up
//   tap Q [ms]            press, wait ms (default 40), release
//   hold Esc 3000 [mm]    press, wait, release
//   depth Space 1.2       move to a depth (0 = up)
//   wait 500              let time pass (ms)
// Each step then lets 30 ms pass so taps and releases show.
const V = require('../../kbscript-vm');
const PP = require('../../vm/program-parts');
const { rulesToProgram } = require('../../vm/ka-to-vm');
const { keyTable } = require('../../kbcode-core');
const { USAGE } = require('../../keys');

const MAX_STEPS = 200, MAX_MS = 120000, SETTLE_MS = 30, PRESS_MM = 2.5, TAP_MS = 40;
const GP = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'Back', 'Start', 'LS', 'RS'];
const hex = (c) => `#${(c >>> 0).toString(16).padStart(6, '0').slice(-6)}`;
const usageName = (u) => USAGE[u] ?? `0x${u.toString(16)}`;

// scenario text -> { steps: [{ line, op, keys: [names], mm, ms }], errors: [{ line, message }] }
function parseScenario(text, { keySlot }) {
  const steps = [], errors = [];
  String(text ?? '').replace(/\r/g, '').split('\n').forEach((raw, i) => {
    const line = i + 1, t = raw.replace(/#.*$/, '').trim();
    if (!t) return;
    const [op0, a, b, c] = t.split(/\s+/), op = op0.toLowerCase();
    const num = (v, what, min, max) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n < min || n > max) { errors.push({ line, message: `${what} is ${min}..${max}, not ${v}` }); return null; }
      return n;
    };
    if (op === 'wait') { const ms = num(a, 'wait', 1, MAX_MS); if (ms !== null) steps.push({ line, op, keys: [], ms: Math.round(ms) }); return; }
    if (!['press', 'release', 'tap', 'hold', 'depth'].includes(op)) { errors.push({ line, message: `unknown step "${op0}" (press, release, tap, hold, depth, wait)` }); return; }
    if (!a) { errors.push({ line, message: `${op} needs a key, e.g. ${op} Q` }); return; }
    const keys = a.split('+').filter(Boolean);
    const bad = keys.filter((k) => keySlot(k) === undefined);
    if (bad.length) { errors.push({ line, message: `no key named ${bad.join(', ')}` }); return; }
    const s = { line, op, keys, mm: PRESS_MM, ms: 0 };
    if (op === 'press' && b !== undefined) s.mm = num(b, 'depth (mm)', 0.1, 3.5);
    if (op === 'depth') s.mm = num(b ?? 'x', 'depth (mm)', 0, 3.5);
    if (op === 'tap') s.ms = b === undefined ? TAP_MS : num(b, 'tap (ms)', 1, MAX_MS);
    if (op === 'hold') { s.ms = num(b ?? 'x', 'hold (ms)', 1, MAX_MS); if (c !== undefined) s.mm = num(c, 'depth (mm)', 0.1, 3.5); }
    if (s.mm === null || s.ms === null) return;
    steps.push(s);
  });
  if (steps.length > MAX_STEPS) errors.push({ line: steps[MAX_STEPS].line, message: `at most ${MAX_STEPS} steps` });
  return { steps, errors };
}

// a kbcode plan -> the one program the keyboard would run: the script's code + the key action maps as
// a rule table (the dense form of a VM 4 keyboard with the walker). -> { bytes, unsupported, errors }
function programOf(plan, { keySlot }) {
  const script = plan?.script?.bytes ? Array.from(plan.script.bytes) : [];
  const ka = plan?.keyActions;
  if (!ka || !(ka.maps ?? []).length) return { bytes: script, unsupported: [], errors: [] };
  const r = rulesToProgram({ modes: ka.modes ?? [], maps: ka.maps }, { keySlot });
  if (!r.ok) return { bytes: script, unsupported: r.unsupported ?? [], errors: r.errors ?? [] };
  return { bytes: script.length ? PP.withSections(script, PP.keySections(r.bytes)) : Array.from(r.bytes), unsupported: r.unsupported ?? [], errors: [] };
}

// what the program drives now, as a comparable snapshot
function snapshot(m, now) {
  const keys = new Set(m.heldKeys(now));
  const rk = m.ruleKeys();
  for (const u of rk.keys) keys.add(u);
  for (let i = 0; i < 8; i++) if ((rk.mods >> i) & 1) keys.add(0xe0 + i);
  const gp = { b: m.gp.buttons | (m.walker?.gp.buttons ?? 0), d: m.gp.dpad | (m.walker?.gp.dpad ?? 0) };
  const axes = m.gp.half.map((v, i) => Math.max(v, m.walker?.gp.half[i] ?? 0));
  const trig = m.gp.trig.map((v, i) => Math.max(v, m.walker?.gp.trig[i] ?? 0));   // LT, RT (axis from depth on a trigger)
  return { keys: [...keys].sort((a, b) => a - b), buttons: m.buttons(), gp, axes, trig, leds: new Map(m.ov), state: m.state };
}

const pct = (lv) => Math.round((lv * 100) / 32767);   // gamepad levels 0..32767

// the differences between two snapshots, as plain sentences
function changes(a, b, { modesBefore, modesAfter, modeName, ledName }) {
  const out = [];
  const add = b.keys.filter((u) => !a.keys.includes(u)), gone = a.keys.filter((u) => !b.keys.includes(u));
  if (add.length) out.push(`sends ${add.map(usageName).join(' + ')} (down)`);
  if (gone.length) out.push(`lets go of ${gone.map(usageName).join(' + ')}`);
  for (const [bit, n] of [[1, 'left'], [2, 'right'], [4, 'middle'], [8, 'back'], [16, 'forward']]) {
    if ((b.buttons & bit) !== (a.buttons & bit)) out.push(`mouse ${n} button ${b.buttons & bit ? 'down' : 'up'}`);
  }
  GP.forEach((n, i) => { if (((b.gp.b ^ a.gp.b) >> i) & 1) out.push(`gamepad ${n} ${(b.gp.b >> i) & 1 ? 'down' : 'up'}`); });
  ['up', 'down', 'left', 'right'].forEach((n, i) => { if (((b.gp.d ^ a.gp.d) >> i) & 1) out.push(`gamepad d-pad ${n} ${(b.gp.d >> i) & 1 ? 'down' : 'up'}`); });
  b.axes.forEach((v, i) => { if (v !== a.axes[i]) out.push(`gamepad axis ${i + 1}: ${pct(v)}%`); });
  b.trig.forEach((v, i) => { if (v !== a.trig[i]) out.push(`gamepad ${i ? 'RT' : 'LT'}: ${pct(v)}%`); });
  const ledOn = [...b.leds].filter(([l, c]) => a.leds.get(l) !== c), ledOff = [...a.leds.keys()].filter((l) => !b.leds.has(l));
  if (ledOn.length) out.push(`lights ${ledOn.slice(0, 6).map(([l, c]) => `${ledName(l)} ${hex(c)}`).join(', ')}${ledOn.length > 6 ? ` and ${ledOn.length - 6} more` : ''}`);
  if (ledOff.length) out.push(`LED off: ${ledOff.slice(0, 6).map(ledName).join(', ')}${ledOff.length > 6 ? ` and ${ledOff.length - 6} more` : ''}`);
  for (let id = 1; id <= 32; id++) {
    const was = (modesBefore >>> (id - 1)) & 1, is = (modesAfter >>> (id - 1)) & 1;
    if (was !== is) out.push(`mode ${modeName(id)} ${is ? 'on' : 'off'}`);
  }
  if (b.state !== a.state && b.state === V.ST.FAULT) out.push('the program stopped with a fault');
  return out;
}

// Runs the program through the scenario. bytes: the program; names: { keySlot, keyName, modeName }.
// -> { ok, errors, program: { bytes, handlers, rules }, steps: [{ line, input, at, events: [{ t, text }], mouse }], fault }
function run(bytes, scenarioText, { keySlot, keyName = (s) => `slot ${s}`, modeName = (id) => String(id) } = {}) {
  const sc = parseScenario(scenarioText, { keySlot });
  if (sc.errors.length) return { ok: false, errors: sc.errors, steps: [] };
  const v = V.verify(bytes);
  if (v.code !== V.VERIFY.OK) return { ok: false, errors: [{ line: 0, message: `the program would be refused: ${V.VERIFY_TEXT[v.code]} (byte ${v.off})` }], steps: [] };
  const m = new V.Machine(bytes);
  m.start(0);
  const io = { travel: new Array(V.BOARD.cols * V.BOARD.rows).fill(0), down: new Set() };
  const slotOfSite = new Map();
  for (let s = 0; s < V.BOARD.cols * V.BOARD.stockRows; s++) slotOfSite.set(m.siteOf(s), s);
  const ledName = (l) => { const s = slotOfSite.get(l); return s === undefined ? `LED ${l}` : keyName(s); };
  const pressAt = new Map();      // slot -> mm wanted
  let now = 0, modes = 0, total = 0, base = 0;
  let snap = snapshot(m, 0);
  const pass = (ev) => {
    m.process(io, ++now, { modes });
    const next = (((modes | m.rq.on) & ~m.rq.off) ^ m.rq.tog) >>> 0;
    m.rq.on = m.rq.off = m.rq.tog = 0;
    const ch = (next ^ modes) >>> 0;
    if (ch) m.rulesModes(ch, io.down);
    const before = modes;
    modes = next;
    ev.mouse.dx += m.mdx; ev.mouse.dy += m.mdy; ev.mouse.wheel += m.mwh;
    m.mdx = m.mdy = m.mwh = 0;
    const s2 = snapshot(m, now);
    const said = changes(snap, s2, { modesBefore: before, modesAfter: modes, modeName, ledName });
    if (m.rq.text >= 0) { said.push(`types text ${m.rq.text}`); m.rq.text = -1; }
    if (m.rq.flash) { said.push(`flashes the hold bar ${m.rq.flash}x ${hex(m.rq.flashRgb)}`); m.rq.flash = 0; }
    if (m.rq.seq) { said.push('plays the sequence'); m.rq.seq = 0; }
    if (m.media && m.mediaUntil === now + V.LIMITS.MEDIA_MS) said.push(`media key 0x${m.media.toString(16)}`);
    for (const text of said) ev.events.push({ t: now - base, text });
    snap = s2;
  };
  const set = (names, mm) => {
    for (const n of names) {
      const slot = keySlot(n), site = m.siteOf(slot);
      if (mm > 0) { io.down.add(site); io.travel[site] = m.cmmToCounts(Math.round(mm * 100)); pressAt.set(slot, mm); } else { io.down.delete(site); io.travel[site] = 0; pressAt.delete(slot); }
    }
  };
  // a few idle passes first: the first pass after a start takes the keys as they are (resync), like a boot
  { const warm = { events: [], mouse: { dx: 0, dy: 0, wheel: 0 } }; for (let i = 0; i < 5; i++) pass(warm); base = now; }
  const out = [];
  for (const s of sc.steps.slice(0, MAX_STEPS)) {
    const ev = { line: s.line, input: '', at: now - base, events: [], mouse: { dx: 0, dy: 0, wheel: 0 } };
    const k = s.keys.join(' + ');
    const passes = (n) => { for (let i = 0; i < n && total < MAX_MS; i++, total++) pass(ev); };
    if (s.op === 'wait') { ev.input = `wait ${s.ms} ms`; passes(s.ms); } else if (s.op === 'press' || s.op === 'depth') {
      ev.input = s.op === 'press' ? `press ${k} to ${s.mm} mm` : `${k} at ${s.mm} mm`;
      set(s.keys, s.mm); passes(1);
      ev.claimed = s.mm > 0 ? s.keys.filter((n) => m.isMuted(m.siteOf(keySlot(n)))) : [];
      passes(SETTLE_MS - 1);
    } else if (s.op === 'release') { ev.input = `release ${k}`; set(s.keys, 0); passes(SETTLE_MS); } else {
      ev.input = `${s.op} ${k} ${s.ms} ms${s.mm !== PRESS_MM ? ` at ${s.mm} mm` : ''}`;
      set(s.keys, s.mm); passes(1);
      ev.claimed = s.keys.filter((n) => m.isMuted(m.siteOf(keySlot(n))));
      passes(Math.max(0, s.ms - 1)); set(s.keys, 0); passes(SETTLE_MS);
    }
    if (ev.claimed) ev.types = s.keys.filter((n) => !ev.claimed.includes(n));
    out.push(ev);
    if (m.state === V.ST.FAULT) break;
  }
  const fault = m.state === V.ST.FAULT ? { fault: m.fault, text: V.FAULT_TEXT[m.fault], pc: m.faultPc } : null;
  const sec = V.sections(bytes);
  return { ok: true, errors: [], program: { bytes: bytes.length, handlers: bytes[2] ?? 0, rules: Boolean(sec.len?.[V.DATA.RULES]) },
    steps: out, fault, modes, ms: now - base, cut: total >= MAX_MS };
}

// names for keySlot / keyName on a model
function names(model = 'max68he') {
  const T = keyTable(model);
  return {
    keySlot: (n) => (Number.isInteger(n) ? n : T.byName.get(String(n).trim().toLowerCase())?.slot),
    keyName: (s) => T.bySlot.get(s)?.name ?? `slot ${s}`,
    table: T,
  };
}

module.exports = { parseScenario, programOf, run, names, MAX_STEPS, MAX_MS };
