// Play sequence on script VM 5 (caps 'seqProgram', firmware script_seq.c): the steps go into the program's
// sequence section next to the script and the key maps (kept byte for byte), unsaved; 0xED 8 plays / stops /
// reports; the same steps again upload nothing; a key map write drops the sequence (it is never kept).
const test = require('node:test');
const assert = require('node:assert');
const V = require('../src/kbscript-vm');
const PP = require('../src/vm/program-parts');
const P = require('../src/features/sequences/protocol');
const { Keyboard } = require('../src/keyboard');
const { parseSequence } = require('../src/features/sequences/sequence');

// a VM 5 keyboard: CAPS script + kaProgram + seqProgram + sequenceGlide (no 'sequence': 0xEF is gone)
function fakeVm5() {
  const fw = { state: 0, code: [], loaded: 0, len: 0, src: 0, fmt: 0, crc: 0, begin: false, commit: false, saves: [], uploads: 0,
    seq: { playing: 0, flags: 0, step: 0, ended: 0 }, sent: [] };
  const status = (r) => {
    r[8] = fw.state; r[13] = 5; r[14] = 10208 & 0xff; r[15] = 10208 >> 8; r[16] = fw.len & 0xff; r[17] = fw.len >> 8;
    [r[18], r[19], r[20], r[21]] = [fw.crc & 0xff, (fw.crc >>> 8) & 0xff, (fw.crc >>> 16) & 0xff, fw.crc >>> 24];
    r[22] = 128; r[23] = 32; r[35] = fw.src & 0xff; r[36] = fw.src >> 8; r[37] = fw.fmt; r[38] = 7936 & 0xff; r[39] = 7936 >> 8; r[40] = 7;
  };
  const steps = (own) => { const s = PP.sequenceOf(fw.code.slice(0, fw.len), { own }) ?? (own ? null : PP.sequenceOf(fw.code.slice(0, fw.len), { own: true })); return s ? s.length / 5 : 0; };
  const t = {
    async query(p) {
      fw.sent.push(p);
      const r = [...p];
      if (p[0] === 0xf8) {
        r.fill(0, 1); r[1] = 4; r[8] = 0; r[9] = 0x80 | 0x40;   // word 2: keyActions, sequenceGlide (no 'sequence')
        const c3 = 0x8000 | 0x4000 | 0x10 | 0x20 | 0x40 | 0x100;
        r[10] = c3 & 0xff; r[11] = c3 >> 8; r[36] = 0x21 | 0x80; r[37] = 0x80;   // word 4: script, kaProgram, seqProgram (bit 7)
        return r;
      }
      if (p[0] !== 0xed) { r[2] = 0xff; return r; }
      r.fill(0, 2);
      const n = p[2], off = p[3] | (p[4] << 8), src = p[5] | (p[6] << 8);
      switch (p[1]) {
      case 0:
        if (fw.begin) { fw.begin = false; fw.state = 1; fw.loaded = 0; status(r); break; }
        if (fw.commit) {
          fw.commit = false;
          const v = V.verify(fw.code.slice(0, fw.len));
          if (v.code) { fw.state = 3; fw.len = 0; } else fw.state = fw.len ? 2 : 0;
          fw.seq.playing = 0;
        }
        status(r);
        break;
      case 1: fw.begin = true; fw.uploads++; fw.warm = p[2]; break;
      case 2: fw.code.splice(off, n, ...p.slice(8, 8 + n)); fw.loaded = off + n; break;
      case 3: {
        const crc = (p[8] | (p[9] << 8) | (p[10] << 16) | (p[11] << 24)) >>> 0;
        if (off + src !== fw.loaded) r[2] = 2;
        else { fw.len = off; fw.crc = crc; fw.commit = true; fw.src = src; fw.fmt = src ? p[12] : 0; fw.code.length = off + src; fw.saves.push(n & 1); }
        break;
      }
      case 6: r.splice(8, n, ...fw.code.slice(off, off + n)); break;
      case 8: {
        if (p[2] === 1) { if (fw.state !== 2 || !steps(p[3] & 2)) r[2] = 5; else Object.assign(fw.seq, { playing: 1, flags: p[3], step: 0, ended: 0, own: p[3] & 2 }); }
        if (p[2] === 2) Object.assign(fw.seq, { playing: 0, ended: fw.seq.playing ? 2 : fw.seq.ended });
        r[8] = fw.seq.playing; r[9] = fw.seq.flags; r[12] = steps(fw.seq.own) & 0xff; r[13] = steps(fw.seq.own) >> 8; r[14] = 1587 & 0xff; r[15] = 1587 >> 8; r[16] = fw.seq.ended;
        break;
      }
      default: r[2] = 0xff;
      }
      return r;
    },
    async send(p) { fw.sent.push(p); },
    close() {},
  };
  const kb = new Keyboard(t);
  kb.info = { boardId: 2755, firmware: 'test', custom: true, unitMm: 0.005, model: 'max68he' };
  kb.listKeys = async () => [];
  return { kb, fw, program: () => fw.code.slice(0, fw.len) };
}

// a script program with LOAD (sets var 0) + a key action rule table from the program parts
const SCRIPT = [1, 1, 1, 0, V.EV.LOAD, 0, 0, 0, 10, 0, V.OP.PUSH8, 7, V.OP.ST, 0, V.OP.HALT];

test('VM 5: the steps go into the program next to the script (kept byte for byte), unsaved, then 0xED 8 plays', async () => {
  const { kb, fw, program } = fakeVm5();
  await kb.uploadScript(SCRIPT, { source: { text: 'kb.onKeyboard(() => {})', kind: 'kbcode' } });
  const before = program();
  const st = await kb.playSequence('W down; 120ms; W up; move 300 0 over 500ms', { stopOnKey: true });
  assert.strictEqual(st.playing, true);
  assert.strictEqual(st.stopOnKey, true);
  assert.ok(!fw.sent.some((p) => p[0] === 0xef), 'no 0xEF');
  const prog = program();
  const steps = parseSequence('W down; 120ms; W up; move 300 0 over 500ms');
  assert.deepStrictEqual(PP.sequenceOf(prog), P.seqBytes(steps), 'the section = the old APPEND bytes');
  assert.strictEqual(V.verify(prog).code, V.VERIFY.OK);
  assert.strictEqual(prog[3], 5, 'the program says it needs VM 5');
  assert.deepStrictEqual(PP.codeOnly(PP.withSequence(prog, null)), PP.codeOnly(before), 'the script code is unchanged');
  assert.deepStrictEqual(fw.saves, [1, 0], 'the sequence upload is not kept');
  assert.strictEqual(fw.warm, 1, 'a warm BEGIN: the walker keeps its state (modes, held keys)');
  assert.strictEqual((await kb.readScriptSource()).text, 'kb.onKeyboard(() => {})', 'the stored setup came along');

  const n = fw.uploads;
  await kb.playSequence('W down; 120ms; W up; move 300 0 over 500ms');
  assert.strictEqual(fw.uploads, n, 'the same steps again: no upload');
  await kb.playSequence('A tap');
  assert.strictEqual(fw.uploads, n + 1, 'other steps: one upload');

  const stop = await kb.stopSequence();
  assert.strictEqual(stop.playing, false);
  assert.strictEqual(stop.ended, 'stopped');
  assert.strictEqual((await kb.sequenceStatus()).steps, parseSequence('A tap').length);
});

test('VM 5: a long sequence fits; a key map write drops the sequence', async () => {
  const { kb, program } = fakeVm5();
  const many = Array.from({ length: 256 }, (_, i) => `${i % 2 ? 'A up' : 'A down'}; 1ms`).join('; ');
  await kb.playSequence(many);
  assert.strictEqual(PP.sequenceOf(program()).length / 5, parseSequence(many).length);
  const dropped = PP.withSections(program(), {});
  assert.strictEqual(PP.sequenceOf(dropped), null, 'withSections (a map write) drops the one-off');
  assert.strictEqual(V.verify(dropped).code, V.VERIFY.OK);
});

test('VM 5: the keyboard refuses play without a running program; old VMs answer 255', () => {
  const r = new Array(64).fill(0); r[0] = 0xed; r[2] = 5;
  assert.match(P.parseSeqVmStatus(r).error, /nothing to play/);
  r[2] = 0xff;
  assert.match(P.parseSeqVmStatus(r).error, /older than 5/);
  assert.deepStrictEqual(P.seqVmPacket(P.SEQ_VM.PLAY, true).slice(0, 4), [0xed, 8, 1, 1]);
  assert.deepStrictEqual(P.seqVmPacket(P.SEQ_VM.STOP).slice(0, 3), [0xed, 8, 2]);
  assert.deepStrictEqual(P.seqVmPacket(P.SEQ_VM.STATUS).slice(0, 3), [0xed, 8, 0]);
});

// a script whose LOAD handler calls playSequence()
const PLAYS = [1, 1, 1, 0, V.EV.LOAD, 0, 0, 0, 10, 0, V.OP.CALL, V.FN.playSequence, V.OP.DROP, V.OP.HALT];

test('VM 5: save keeps the sequence with the program (playSequence() plays it with no PC); script and map writes keep it', async () => {
  const { kb, fw, program } = fakeVm5();
  await kb.uploadScript(PLAYS);
  const st = await kb.playSequence('W tap; 50ms; A tap', { save: true });
  assert.strictEqual(st.saved, true);
  assert.deepStrictEqual(PP.sequenceOf(program(), { own: true }), P.seqBytes(parseSequence('W tap; 50ms; A tap')), 'the own section of the program');
  assert.strictEqual(PP.sequenceOf(program()), null, 'no one-off');
  assert.strictEqual(fw.saves.at(-1), 1, 'kept: it survives a replug');
  assert.ok(!fw.seq.playing, 'save does not play it');
  assert.ok(PP.callsPlaySequence(program()));
  // a one-off next to it stays unsaved and leaves the own one alone
  await kb.playSequence('B tap');
  assert.strictEqual(fw.saves.at(-1), 0);
  assert.ok(PP.sequenceOf(program(), { own: true }) && PP.sequenceOf(program()));
  // a map write drops the one-off, keeps the own one
  const w = PP.withSections(program(), {});
  assert.ok(PP.sequenceOf(w, { own: true }) && !PP.sequenceOf(w));
  // the script uploaded again (still calls playSequence()): its sequence comes along
  await kb.uploadScript(PLAYS);
  assert.deepStrictEqual(PP.sequenceOf(program(), { own: true }), P.seqBytes(parseSequence('W tap; 50ms; A tap')));
  // a script that does not call it: dropped
  await kb.uploadScript(SCRIPT);
  assert.strictEqual(PP.sequenceOf(program(), { own: true }), null);
  assert.deepStrictEqual(P.seqVmPacket(P.SEQ_VM.PLAY, true, true).slice(0, 4), [0xed, 8, 1, 3]);
});
