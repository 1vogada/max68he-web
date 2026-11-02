// A keyboard around the text / macro library on the reference VM (kbscript-vm.js), wired as the firmware's
// main.c: per 1 ms pass the physical keys go in, the program's key outputs (usages, modifiers) and its
// muted keys come out. The main loop runs several passes a millisecond with the same now (SUB here, as
// the firmware does thousands a second): a handler chain longer than one pass's budget finishes in the same
// millisecond, as the native code did. Used by tests/text-vm.test.js and scripts/text-fixture.js (every pass recorded,
// replayed by the firmware's test_textvm.c on the real VM). Pure.
'use strict';
const V = require('../../kbscript-vm');
const { compileScript } = require('../../kbscript');
const { keyTable } = require('../../kbcode-core');
const SL = require('./index');
const PP = require('../program-parts');
const { forKeyboard } = require('../squeeze');

// slot -> packed stock value: key(usage) a plain key, text(n), macro(n, mode)
const key = (u) => (u & 255) << 16;
const text = (n) => 11 | ((n & 255) << 16);
const macro = (n, mode = 0) => 9 | ((mode & 255) << 8) | ((n & 255) << 16);

// the program the keyboard gets: the user's script (kbcode) with the standard library for caps, as
// uploadScript adds it (stdlib withLibs); globals: the script's and the libraries' variables by name
function compileLib(caps = ['textProgram', 'textTyping', 'macroProgram'], user = null, opts = {}) {
  const r = user ? compileScript(user, opts) : { ok: true, bytes: [], info: { globals: {} } };
  if (!r.ok) throw new Error(`script: ${JSON.stringify(r.errors)}`);
  const base = r.bytes.length ? forKeyboard(r.bytes, V.VM_VERSION) : [];
  const globals = { ...r.info.globals };
  const T = keyTable('max68he');
  let c = base;
  const have = [];
  for (const lib0 of SL.libsFor(caps)) {
    const lib = SL.variant(lib0, caps);
    const p = PP.split(c);
    const varBase = p && (p.code.length || p.handlers.length) ? Math.max(1, p.nvars) : 0;
    const s = lib.SOURCE.trim();
    const g = compileScript(s.slice('kb.onKeyboard('.length, s.lastIndexOf(')')), { keySlot: (n) => T.byName.get(String(n).trim().toLowerCase())?.slot, varBase });
    Object.assign(globals, g.info.globals);
    have.push(lib0.caps, ...(lib !== lib0 ? [lib.caps] : []));
    c = SL.withLibs(base, { features: [...caps.filter((x) => !SL.LIBS.some((l) => l.caps === x || l.native?.caps === x)), ...have], vm: 5 });
  }
  return { bytes: c, globals };
}

const SUB = 4;                       // main-loop passes per millisecond

class Sim {
  // values: { slot: packed value }, texts: [string | bytes], macros: [256-byte arrays]
  constructor({ lib = compileLib(), values = {}, texts = [], macros = [], t0 = 1000, sub = SUB } = {}) {
    this.sub = sub;
    this.lib = lib;
    this.m = new V.Machine(lib.bytes);
    this.values = values;
    this.m.data = {
      texts: texts.map((s) => (typeof s === 'string' ? [...new TextEncoder().encode(s)] : Array.from(s))),
      macros: macros.map((b) => Array.from(b)),
      keyValue: (slot) => this.values[slot] ?? 0,
    };
    this.phys = new Set();
    this.opts = new Array(16).fill(0);
    this.hostLeds = 1;
    this.t = t0;
    this.trace = [];
    if (!this.m.start(this.t)) throw new Error(`library refused: ${this.m.faultH}`);
    this.pass();                      // LOAD (no edges on the first pass)
  }
  get(name) { const g = this.lib.globals[name]; return this.m.var[g.slot]; }
  get typing() { return this.lib.globals.__tn ? this.get('__tn') !== 0 : this.m.lib.tn !== 0; }   // the native typer: its state
  get macroOn() { return this.get('__mi') !== 0; }
  setText(n, s) { this.m.data.texts[n] = typeof s === 'string' ? [...new TextEncoder().encode(s)] : Array.from(s); }
  pass() {
    const down = new Set([...this.phys].map((s) => this.m.siteOf(s)));
    for (let i = 0; i < this.sub; i++) this.m.process({ travel: new Array(120).fill(0), down }, this.t, { ctx: { opts: this.opts, hostLeds: this.hostLeds } });
    if (this.m.state !== V.ST.RUN) throw new Error(`library stopped: state ${this.m.state} fault ${this.m.fault} at ${this.m.faultPc}`);
    const held = this.m.heldKeys(this.t);
    let mods = 0;
    const usages = [];
    for (const u of held) if (u >= 0xe0 && u <= 0xe7) mods |= 1 << (u - 0xe0); else usages.push(u);
    usages.sort((a, b) => a - b);
    const muted = [...this.phys].filter((s) => this.m.mute.has(this.m.siteOf(s)));
    this.out = { mods, usages, muted: new Set(muted) };
    this.trace.push({ t: this.t, phys: [...this.phys].sort((a, b) => a - b), uni: this.opts[9], gate: this.opts[11],
      leds: this.hostLeds, mods, usages, mute: [...this.m.mute].sort((a, b) => a - b) });
    this.t++;
    return this.out;
  }
  run(ms) { for (let i = 0; i < ms; i++) this.pass(); return this.out; }
  // the physical key reaches the report (pressed, not muted)
  sent(slot) { return this.phys.has(slot) && !this.out.muted.has(slot); }
  has(u) { return this.out.usages.includes(u); }
}

module.exports = { SUB, Sim, compileLib, key, text, macro };
