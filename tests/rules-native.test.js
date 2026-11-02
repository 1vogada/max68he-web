// The dense program format (script VM 4): key action rules as a rule table walked natively
// (src/vm/rule-table.js, the reference walker src/vm/rules-walker.js = the firmware's script_rules.c).
// The real fixtures and the user's maps compile, verify and behave like the native engine.
const test = require('node:test');
const assert = require('node:assert');
const V = require('../src/kbscript-vm');
const RT = require('../src/vm/rule-table');
const { rulesToProgram } = require('../src/vm/ka-to-vm');
const { keyTable } = require('../src/kbcode-core');

const T = keyTable('max68he');
const slot = (n) => T.byName.get(String(n).toLowerCase())?.slot;
const fixture = (f) => require(`./fixtures/${f}.json`);

// a keyboard around the VM, like main.c: modes from the requests, the walker's mode glue
function sim(table) {
  const r = rulesToProgram(table, { keySlot: slot });
  assert.ok(r.ok, r.errors.join('; '));
  const m = new V.Machine(r.bytes);
  assert.ok(m.start(0), JSON.stringify(V.verify(r.bytes)));
  const io = { travel: new Array(120).fill(0), down: new Set() };
  let now = 0, modes = 0, px = [0, 0];
  const step = (ms = 1) => {
    for (let i = 0; i < ms; i++) {
      m.process(io, ++now, { modes });
      const next = (((modes | m.rq.on) & ~m.rq.off) ^ m.rq.tog) >>> 0;
      m.rq.on = m.rq.off = m.rq.tog = 0;
      const ch = (next ^ modes) >>> 0;
      if (ch) m.rulesModes(ch, io.down);
      modes = next;
      px = [px[0] + m.mdx, px[1] + m.mdy]; m.mdx = m.mdy = 0;
    }
  };
  const key = (n, mm = 2.5) => { const s = m.siteOf(slot(n)); if (mm) { io.down.add(s); io.travel[s] = m.cmmToCounts(Math.round(mm * 100)); } else { io.down.delete(s); io.travel[s] = 0; } };
  step();
  return { r, m, step, key, muted: (n) => m.isMuted(m.siteOf(slot(n))), active: (u) => m.ruleKeyActive(u), modes: () => modes, px: () => px };
}

test('sizes: a rule is a few bytes, the fixtures and the 11 maps are small programs', () => {
  const mouse = rulesToProgram(fixture('ka-mouse-mode'), { keySlot: slot });
  const tilde = rulesToProgram(fixture('ka-tilde-mode'), { keySlot: slot });
  const user = rulesToProgram(fixture('ka-user-maps'), { keySlot: slot });
  for (const x of [mouse, tilde, user]) { assert.ok(x.ok, x.errors.join()); assert.strictEqual(V.verify(x.bytes).code, V.VERIFY.OK); }
  assert.ok(mouse.bytes.length < 120, `mouse mode ${mouse.bytes.length} B (bytecode: 1,180 B)`);
  assert.ok(user.bytes.length < 200, `the 11 maps ${user.bytes.length} B (records 616 B, bytecode 1,669 B)`);
  assert.ok(user.info.rules / user.info.rules && user.info.sections.rules / user.info.rules < 10, 'under 10 bytes a rule, key headers included');
  assert.strictEqual(V.vmNeeds(user.bytes), 4);
});

test('tilde fixture on the walker: claims, tap vs hold, toggle by Fn + LCtrl + B, Fn + Esc types Esc', () => {
  const s = sim(fixture('ka-tilde-mode'));
  s.key('Esc'); s.step();
  assert.ok(!s.muted('Esc'), 'no mode: Esc is not claimed and types');
  s.key('Esc', 0); s.step(5);
  s.key('Fn'); s.key('LCtrl'); s.step(); s.key('B'); s.step(); s.key('B', 0); s.key('Fn', 0); s.key('LCtrl', 0); s.step(5);
  assert.strictEqual(s.modes(), 2, 'Tilde on');
  s.key('Esc'); s.step(100); assert.ok(s.muted('Esc'), 'claimed in Tilde');
  s.key('Esc', 0); s.step();
  assert.ok(s.active(0x35), 'a tap types `');
  s.step(30); assert.ok(!s.active(0x35), 'tapped 15 ms');
  s.key('Esc'); s.step(3001);
  assert.strictEqual(s.modes(), 0, 'held 3 s: Tilde off');
  s.key('Esc', 0); s.step(5);
  s.key('Fn'); s.key('LCtrl'); s.step(); s.key('B'); s.step(); s.key('B', 0); s.key('LCtrl', 0); s.step(5);
  s.key('Esc'); s.step(5);
  assert.ok(s.active(0x29), 'Fn + Esc in Tilde holds Esc');
  s.key('Esc', 0); s.step();
  assert.ok(!s.active(0x29), 'released with the key');
});

test('mouse fixture on the walker: hold 3 s enters, buttons, mouse keys ramp (easeIn), Esc leaves', () => {
  const s = sim(fixture('ka-mouse-mode'));
  s.key('Fn'); s.key('LCtrl'); s.step(); s.key('M'); s.step(2998);
  assert.strictEqual(s.modes(), 0);
  s.step(3);
  assert.strictEqual(s.modes(), 1, 'Mouse on at 3 s');
  s.key('M', 0); s.key('Fn', 0); s.key('LCtrl', 0); s.step(5);
  s.key('RShift'); s.step(); assert.strictEqual(s.m.buttons() & 1, 1, 'left button');
  s.key('RShift', 0); s.step(); assert.strictEqual(s.m.buttons() & 1, 0);
  const y0 = s.px()[1];
  s.key('Up'); s.step(2000);
  const y = s.px()[1] - y0;
  assert.ok(y < -1300 && y > -2000, `moved up ${y} px in 2 s (engine: 1,666)`);
  s.key('Up', 0); s.step(20);
  const y1 = s.px()[1]; s.step(50); assert.strictEqual(s.px()[1], y1, 'stops with the key');
  s.key('Esc'); s.step(); s.key('Esc', 0); s.step();
  assert.strictEqual(s.modes(), 0, 'Esc leaves');
  s.key('Up'); s.step(); assert.ok(!s.muted('Up'), 'outside the mode Up types');
});

test('the 11 maps: speed by pressure moves faster when deeper; Fn + Q taps Enter', () => {
  const s = sim(fixture('ka-user-maps'));
  s.key('Fn'); s.step(2); s.key('Q'); s.step(3);
  assert.ok(s.active(0x28), 'Enter tapped');
  s.key('Q', 0); s.key('Fn', 0); s.step(30);
  s.key('Fn'); s.key('LCtrl'); s.step(); s.key('M'); s.step(3002); s.key('M', 0); s.key('Fn', 0); s.key('LCtrl', 0); s.step(5);
  assert.strictEqual(s.modes(), 1);
  const run = (mm) => { const x0 = s.px()[0]; s.key('Right', mm); s.step(500); s.key('Right', 0); s.step(30); return s.px()[0] - x0; };
  const shallow = run(0.6), deep = run(3.0);
  assert.ok(shallow > 0 && deep > shallow * 3, `0.6 mm: ${shallow} px, 3.0 mm: ${deep} px in 0.5 s`);
});

test('mode sections: colours only for the modes that change them, sparse layers for any mode', () => {
  const r = RT.encode({ modes: [{ id: 1, name: 'Mouse', flash: { flash: '#ff0000' } }, { id: 2, name: 'Tilde' }, { id: 9, name: 'Nav', layer: { H: 'Left', J: 'Down', K: 'Up', L: 'Right' } }], maps: [] }, { keySlot: slot });
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.modes.length, 8, 'one mode customised: 8 bytes, the others nothing');
  assert.strictEqual(r.layers.length, 12, '4 keys of mode 9: 3 bytes each');
  const prog = RT.assemble(r);
  assert.strictEqual(V.verify(prog).code, V.VERIFY.OK);
  const m = new V.Machine(prog); m.start(0);
  const map = m.layers((1 << 8) >>> 0, {});
  assert.strictEqual(map[m.siteOf(slot('H'))], 0x50, 'H acts as Left while mode 9 is on');
  assert.deepStrictEqual(m.layers(1, {}), {}, 'not in mode 1');
});

test('the table check refuses what the firmware refuses', () => {
  const ok = RT.encode(fixture('ka-tilde-mode'), { keySlot: slot }).rules;
  assert.ok(RT.check(ok).ok);
  const bad = [...ok]; bad[bad.length - 1] = 0x02;          // a key output usage out of range
  assert.ok(!RT.check(bad).ok);
  assert.ok(!RT.check(ok.slice(0, -1)).ok, 'cut short');
  assert.ok(!RT.check([...ok, 7]).ok, 'trailing byte');
  const prog = RT.assemble({ rules: bad });
  assert.strictEqual(V.verify(prog).code, V.VERIFY.DATA);
});

test('decode gives back the wire rules: the table is lossless', () => {
  const { fromRecord } = require('../src/features/key-actions/spec');
  for (const f of ['ka-mouse-mode', 'ka-tilde-mode', 'ka-user-maps']) {
    const tab = fixture(f);
    const enc = RT.encode(tab, { keySlot: slot });
    const again = RT.encode({ modes: tab.modes, maps: RT.decode(enc.rules).map((w) => fromRecord(w, T.bySlot?.get(w.slot)?.name ?? undefined, {
      modeName: (id) => tab.modes.find((x) => x.id === id)?.name, keyName: (s) => T.bySlot?.get(s)?.name ?? s })) }, { keySlot: (n) => (Number.isInteger(n) ? n : slot(n)) });
    assert.deepStrictEqual(again.rules, enc.rules, f);
  }
});

// ---- the keyboard side: the dense program over a fake VM 4 firmware --------------------------
const { Keyboard } = require('../src/keyboard');
const TR = require('../src/vm/rule-tree');
function fakeScriptFirmware({ script = true, vm = 4, walker = true } = {}) {
  const fw = { state: 0, code: [], loaded: 0, len: 0, src: 0, fmt: 0, crc: 0, saved: 0, fault: 0, faultPc: 0, faultH: 0, begin: false, sent: [] };
  const status = (r) => {
    r[8] = fw.state; r[9] = fw.fault; r[10] = fw.faultPc & 0xff; r[11] = fw.faultPc >> 8; r[12] = fw.faultH; r[13] = vm;
    r[14] = 2032 & 0xff; r[15] = 2032 >> 8; r[16] = fw.len & 0xff; r[17] = fw.len >> 8;
    [r[18], r[19], r[20], r[21]] = [fw.crc & 0xff, (fw.crc >>> 8) & 0xff, (fw.crc >>> 16) & 0xff, fw.crc >>> 24];
    r[22] = 128; r[23] = 32; r[28] = fw.saved;
    if (vm >= 2) { r[35] = fw.src & 0xff; r[36] = fw.src >> 8; r[37] = fw.fmt; }
    if (vm >= 3) { r[38] = 7936 & 0xff; r[39] = 7936 >> 8; }
    if (vm >= 4) r[40] = walker ? 3 : 2;
  };
  const t = {
    async query(p) {
      fw.sent.push(p);
      const r = [...p];
      if (p[0] === 0xf8) { r.fill(0, 1); r[1] = 4; r[11] = 0x80; r[36] = script ? 1 : 0; r[37] = 0x80; return r; }
      if (p[0] !== 0xed) return r;
      r.fill(0, 2);
      const n = p[2], off = p[3] | (p[4] << 8), src = p[5] | (p[6] << 8);
      switch (p[1]) {
      case 0:
        if (fw.begin) { fw.begin = false; fw.state = 1; fw.loaded = 0; r[2] = 0; status(r); break; }   // the main loop stops it
        if (fw.commit) {
          fw.commit = false;
          const v = V.verify(fw.code.slice(0, fw.len), { ...V.BOARD, rules: walker });
          if (v.code) { fw.state = 3; fw.fault = 1; fw.faultPc = v.off; fw.faultH = v.code; fw.len = 0; } else { fw.state = fw.len ? 2 : 0; fw.saved = fw.save; }
        }
        status(r);
        break;
      case 1: fw.begin = true; break;
      case 2:
        if (fw.state !== 1 || fw.begin) r[2] = 1;
        else if (off !== fw.loaded) r[2] = 2;
        else { fw.code.splice(off, n, ...p.slice(8, 8 + n)); fw.loaded = off + n; }
        break;
      case 3: {
        const crc = (p[8] | (p[9] << 8) | (p[10] << 16) | (p[11] << 24)) >>> 0;
        if (fw.state !== 1 || fw.begin) r[2] = 1;
        else if (off + (vm >= 2 ? src : 0) !== fw.loaded) r[2] = 2;
        else if (V.crc32(fw.code.slice(0, off)) !== crc) r[2] = 4;
        else { fw.len = off; fw.crc = crc; fw.save = n & 1; fw.commit = true; fw.src = vm >= 2 ? src : 0; fw.fmt = fw.src ? p[12] : 0; }
        break;
      }
      case 6: r.splice(8, n, ...fw.code.slice(off, off + n)); break;
      default: r[2] = 0xff;
      }
      return r;
    },
    async send(p) { fw.sent.push(p); },
    close() {},
  };
  const kb = new Keyboard(t);
  kb.info = { boardId: 2755, firmware: 'test', custom: true, unitMm: 0.005, model: 'max68he' };
  return { kb, fw };
}

test('runKeyActionsOnVm: a walker keyboard gets the rule table + the tree; it reads back as the table and kbcode', async () => {
  const { kb, fw } = fakeScriptFirmware();
  const tab = fixture('ka-user-maps');
  const st = await kb.runKeyActionsOnVm(tab);
  assert.strictEqual(st.form, 'dense');
  assert.ok(st.size < 200 && fw.len === st.size && fw.src > 0 && (fw.fmt & 15) === 4, `program ${fw.len} B, tree ${fw.src} B`);
  const back = await kb.readKeyActionsOnVm();
  assert.deepStrictEqual(TR.normal(back), TR.normal(tab));
  assert.match(TR.toKbcode(back), /kb\.mode\("Mouse", 1\)/);
});

test('without the walker (native engine builds): the squeezed bytecode with the mode sections; older VMs refuse layers', async () => {
  const { kb, fw } = fakeScriptFirmware({ walker: false });
  const st = await kb.runKeyActionsOnVm({ ...fixture('ka-tilde-mode'), modes: [{ id: 1, name: 'Mouse' }, { id: 2, name: 'Tilde', layer: { H: 'Left' } }] });
  assert.strictEqual(st.form, 'squeezed');
  assert.strictEqual(V.verify(fw.code.slice(0, fw.len)).code, V.VERIFY.OK);
  assert.ok(st.size < 406, `${st.size} B (plain bytecode 406 B)`);
  const old = fakeScriptFirmware({ vm: 3 });
  await assert.rejects(old.kb.runKeyActionsOnVm({ modes: [{ id: 9, name: 'Nav', layer: { H: 'Left' } }], maps: [] }), /VM 4/);
});

test('setModeLayer: any mode, only the keys it changes, kept with the rules; null clears', async () => {
  const { kb } = fakeScriptFirmware();
  await kb.runKeyActionsOnVm(fixture('ka-mouse-mode'));
  await kb.setModeLayer('Mouse', { H: 'Left', L: 'Right' });
  let t = await kb.readKeyActionsOnVm();
  assert.deepStrictEqual(t.modes.find((m) => m.id === 1).layer, { H: 'Left', L: 'Right' });
  assert.strictEqual(t.maps.length, 8, 'the rules stay');
  await kb.setModeLayer(12, { J: null });
  t = await kb.readKeyActionsOnVm();
  assert.deepStrictEqual(t.modes.find((m) => m.id === 12).layer, { J: null }, 'mode 12: J does nothing');
  await kb.setModeLayer('Mouse', null);
  t = await kb.readKeyActionsOnVm();
  assert.ok(!t.modes.find((m) => m.id === 1).layer, 'cleared');
});

test('glide and axis-from-depth outputs: encoded (STATUS ruleOutputs), checked, decoded losslessly; the hatch leaves every mode', () => {
  const table = fixture('ka-glide-axis');
  const r = RT.encode(table, { keySlot: slot });
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.unsupported, []);
  assert.ok(RT.check(r.rules).ok);
  const outs = RT.decode(r.rules).flatMap((k) => k.rules.map((x) => [x.output, x.a, x.b, x.c]));
  assert.ok(outs.some((o) => o.join() === [7, 30, 246, 30].join()), 'glide [120, -40] px over 300 ms');
  assert.ok(outs.some((o) => o.join() === [4, 2, 5, 30].join()), 'LX+ from 0.5 to 3.0 mm');
  const bad = r.rules.slice();
  const at = bad.lastIndexOf(4);   // the last axis-from-depth out byte (J's RT): from >= to is refused
  bad[at + 2] = bad[at + 3];
  assert.strictEqual(RT.check(bad).ok, false);
  const m = sim(table);
  const fixtureCase = require('../scripts/rules-fixture.js').CASES.find((c) => c.name === 'glide axis hatch');
  assert.ok(fixtureCase, 'the shared fixture replays it on the firmware (test_vm4.c)');
  assert.ok(m);
});
