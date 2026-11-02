// The keyboard self-test (TEMPORARY, with the firmware's test tool): presses keys by simulated depth and
// checks what the keyboard did, with nobody at the keyboard. It reads the user's own setup first and tests
// what exists there; it never writes a setting (depths are RAM only on the keyboard, modes it enters are
// left as they were found, and a final step compares every saved setting it read before and after).
// Used by POST /api/selftest/run, the MCP tool run_self_test and the Firmware page's Self-test panel.
const V = require('../../kbscript-vm');

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MOD_FIRST = 0xe0;
const isMod = (u) => u >= MOD_FIRST && u <= MOD_FIRST + 7;
// keys whose press does nothing on its own on a computer (a modifier, never Win / Alt): safest to press
const SAFE = ['RCtrl', 'LCtrl', 'RShift', 'LShift'];

// opts.sleep: the wait (tests pass a virtual clock)
async function runSelfTest(k, { onStep = () => {}, sleep = realSleep } = {}) {
  const t0 = Date.now();
  const results = [];
  const add = (id, name, status, detail, extra = {}) => { results.push({ id, name, status, detail, ...extra }); onStep(results.slice()); };
  const { features } = await k.getCaps();
  if (!features.includes('selfTest')) {
    add('tool', 'Test tool on the keyboard', 'fail', 'this firmware has no self-test tool (feature "selfTest"): flash the combined build');
    return { ok: false, results, ms: Date.now() - t0 };
  }

  // the user's setup, read first (and compared at the end)
  const keys = await k.listKeys();
  const switches = await k.getSwitches();
  const maps = features.includes('keyActions') ? await k.getKeyActions() : [];
  const modes = features.includes('keyActions') ? await k.getModes().catch(() => null) : null;
  const script0 = features.includes('script') ? await k.scriptStatus() : null;
  const source = script0 ? await k.readScriptSource().catch(() => null) : null;
  const slotOf = Object.fromEntries(keys.map((x) => [x.name, x.slot]));
  const usageOf = Object.fromEntries(keys.map((x) => [x.slot, x.value?.[2] ?? 0]));
  const sw = (slot) => switches.find((s) => s.slot === slot) ?? { actuation: 1, release: 0.15 };
  const mapOf = (slot) => maps.find((m) => m.slot === slot);
  const deep = (slot) => Math.min(3.4, sw(slot).actuation + 0.5);
  const press = (list, ms = 0) => k.selfTestSet(list.map(([slot, mm]) => ({ slot, mm })), ms);
  const real = (slots) => k.selfTestSet(slots.map((slot) => ({ slot, mm: null })));
  const settle = () => sleep(80);          // a few scan passes + the 1 kHz report
  const modeBit = async (id) => Boolean(((await k.selfTestRead()).modes >>> (id - 1)) & 1);
  // hold for ms, keeping the tool alive (it lets go 10 s after the last request)
  const hold = async (ms) => { for (let left = ms; left > 0; left -= 1000) { await sleep(Math.min(1000, left)); await k.selfTestRead(); } };

  await k.selfTestClear();
  await k.selfTestReset();
  try {
    // 1. actuation / release on a key that is harmless to press and has no key action map
    const aName = SAFE.find((n) => slotOf[n] !== undefined && isMod(usageOf[slotOf[n]]) && !mapOf(slotOf[n]));
    if (!aName) add('actuation', 'Actuation and release', 'skip', 'no modifier key without a key action map to press safely');
    else {
      const slot = slotOf[aName], u = usageOf[slot], bit = 1 << (u - MOD_FIRST), { actuation: act, release: rel } = sw(slot);
      const steps = [];
      const isDown = async () => Boolean((await k.selfTestKeys()).mods & bit);
      await press([[slot, Math.max(0.1, act - 0.2)]]); await settle();
      steps.push(['below the actuation point', !(await isDown())]);
      await press([[slot, Math.min(3.4, act + 0.3)]]); await settle();
      steps.push(['past the actuation point: sent', await isDown()]);
      await press([[slot, rel + (act - rel) / 2]]); await settle();
      steps.push(['between release and actuation: still held', await isDown()]);
      await press([[slot, Math.max(0, rel - 0.1)]]); await settle();
      steps.push(['below the release point: let go', !(await isDown())]);
      await real([slot]);
      const bad = steps.filter(([, ok]) => !ok).map(([s]) => s);
      add('actuation', `Actuation and release (${aName}: ${act} mm / ${rel} mm)`, bad.length ? 'fail' : 'pass',
        bad.length ? `wrong: ${bad.join('; ')}` : steps.map(([s]) => s).join('; '));
    }

    // 2. rapid trigger, on a key that has it
    const rt = switches.find((s) => s.rapidTrigger && keys.some((x) => x.slot === s.slot) && !mapOf(s.slot));
    if (!rt) add('rapid', 'Rapid trigger', 'skip', 'no key has rapid trigger on (nothing to test without changing a setting)');
    else {
      const slot = rt.slot, u = usageOf[slot], name = keys.find((x) => x.slot === slot).name;
      const isDown = async () => {
        const r = await k.selfTestKeys();
        return isMod(u) ? Boolean(r.mods & (1 << (u - MOD_FIRST))) : r.usages.includes(u);
      };
      const top = Math.min(3.0, rt.actuation + 1.0), steps = [];
      await press([[slot, top]]); await settle();
      steps.push(['pressed past the actuation point', await isDown()]);
      await press([[slot, top - rt.rtRelease - 0.1]]); await settle();
      steps.push([`up after rising ${rt.rtRelease} mm (still deep)`, !(await isDown())]);
      await press([[slot, top - rt.rtRelease - 0.1 + rt.rtPress + 0.1]]); await settle();
      steps.push([`down again after ${rt.rtPress} mm`, await isDown()]);
      await real([slot]); await settle();
      const bad = steps.filter(([, ok]) => !ok).map(([s]) => s);
      add('rapid', `Rapid trigger (${name})`, bad.length ? 'fail' : 'pass', bad.length ? `wrong: ${bad.join('; ')}` : steps.map(([s]) => s).join('; '));
    }

    // 3. key action maps: a mode entered by its combo, mouse movement in it, left again (as found)
    const modeName = (id) => modes?.find((m) => m.id === id)?.name || `mode ${id}`;
    const modeId = (ref) => (typeof ref === 'number' ? ref : modes?.find((m) => m.name === ref)?.id);
    const rulesOf = (m) => (m.rules ?? []).map((r) => ({ ...r, slot: m.slot, key: m.key }));
    const all = maps.flatMap(rulesOf);
    const heldSlots = (r) => (r.if?.held ?? []).map((n) => slotOf[n]);
    const enters = all.filter((r) => r.do?.mode !== undefined && r.do.action === 'enter' && ['press', 'hold'].includes(r.when) && !r.if?.mode
      && heldSlots(r).every((s) => s !== undefined));
    let mouseDone = false;
    for (const e of enters) {
      const id = modeId(e.do.mode); if (!id) continue;
      const leave = all.find((r) => r.when === 'press' && r.do?.action === 'leave' && modeId(r.do.mode) === id && modeId(r.if?.mode) === id
        && !(r.if?.held ?? []).length);
      const moves = all.filter((r) => r.do?.mouseKeys && modeId(r.if?.mode) === id && !(r.if?.held ?? []).length);
      if (!leave || !moves.length) continue;
      mouseDone = true;
      const name = modeName(id), steps = [];
      const wasOn = await modeBit(id);
      const doLeave = async () => {
        await press([[leave.slot, deep(leave.slot)]]); await settle();
        await real([leave.slot]); await settle();
        steps.push([`${leave.key} leaves ${name}`, !(await modeBit(id))]);
      };
      if (wasOn) await doLeave();
      const combo = [...heldSlots(e), e.slot];
      await press(heldSlots(e).map((s) => [s, deep(s)])); await settle();   // the held keys first, as a hand does
      await press([[e.slot, deep(e.slot)]]);
      await hold((e.when === 'hold' ? e.ms : 0) + 500);
      await real(combo); await settle();
      steps.push([`${[...(e.if?.held ?? []), e.key].join(' + ')}${e.when === 'hold' ? ` held ${e.ms / 1000} s` : ''} enters ${name}`, await modeBit(id)]);
      // move with each direction found (right, then left: the pointer ends where it was)
      for (const dir of ['right', 'left', 'down', 'up']) {
        const m = moves.find((r) => r.do.mouseKeys === dir);
        if (!m) continue;
        await k.selfTestReset();
        await press([[m.slot, 2.0]]); await sleep(400);
        await real([m.slot]); await settle();
        const { mouse } = await k.selfTestRead();
        const v = dir === 'right' ? mouse.x : dir === 'left' ? -mouse.x : dir === 'down' ? mouse.y : -mouse.y;
        steps.push([`${m.key} at 2.0 mm moves the mouse ${dir} (${v} px)`, v > 0]);
        if (dir === 'left' || dir === 'up') break;
      }
      if (!wasOn) await doLeave();
      else steps.push([`${name} is on again, as it was`, await modeBit(id)]);
      const bad = steps.filter(([, ok]) => !ok).map(([s]) => s);
      add(`mode-${id}`, `Key action map: ${name} mode`, bad.length ? 'fail' : 'pass', bad.length ? `wrong: ${bad.join('; ')}` : steps.map(([s]) => s).join('; '));
      break;
    }
    if (!mouseDone) add('mode', 'Key action map: a mode with mouse keys', 'skip', 'no mode with an enter combo, a leave key and mouse keys in the maps');
    // a mode toggled by its combo (on, then off again)
    const toggle = all.find((r) => r.when === 'press' && r.do?.action === 'toggle' && modeId(r.do.mode) && heldSlots(r).length
      && heldSlots(r).every((s) => s !== undefined));
    if (toggle) {
      const id = modeId(toggle.do.mode), name = modeName(id), combo = [...heldSlots(toggle), toggle.slot], steps = [];
      const was = await modeBit(id);
      for (let i = 0; i < 2; i++) {
        await press(heldSlots(toggle).map((s) => [s, deep(s)])); await settle();
        await press([[toggle.slot, deep(toggle.slot)]]); await settle();
        await real(combo); await settle();
        const want = i ? was : !was;
        steps.push([`${[...toggle.if.held, toggle.key].join(' + ')} turns ${name} ${i ? 'back ' : ''}${want ? 'on' : 'off'}`, (await modeBit(id)) === want]);
      }
      const bad = steps.filter(([, ok]) => !ok).map(([s]) => s);
      add(`toggle-${id}`, `Key action map: ${name} toggle`, bad.length ? 'fail' : 'pass', bad.length ? `wrong: ${bad.join('; ')}` : steps.map(([s]) => s).join('; '));
    }

    // 4. the on-keyboard script: its LED colour follows the depth (keys pressed less than their actuation point)
    if (!script0) add('script', 'On-keyboard script', 'skip', 'this firmware has no script VM');
    else if (script0.state !== 'running') add('script', 'On-keyboard script', 'skip', `the script is ${script0.state}, not running`);
    else {
      const slot = slotOf[aName ?? 'RCtrl'] ?? keys[0].slot, act = sw(slot).actuation, steps = [];
      const depthColour = /hsv\(\s*240\s*-\s*d\s*\*\s*240\s*\/\s*350/.test(source?.text ?? '');
      const near = (mm, colour) => {          // the firmware's depth() reads the counts back: a centi-mm or two less
        const c = Math.round(mm * 100);
        for (let d = c - 3; d <= c + 1; d++) if (V.hsv(240 - Math.trunc(d * 240 / 350), 255, 255) === colour) return true;
        return false;
      };
      const seen = [];
      for (const mm of [0.5, Math.max(0.6, act - 0.15)]) {
        await press([[slot, mm]]); await sleep(150);
        const led = await k.selfTestLed(slot);
        seen.push(led.script);
        steps.push([`${mm.toFixed(2)} mm: colour #${(led.script ?? 0).toString(16).padStart(6, '0')}${depthColour ? ' (as the depth-colour script computes)' : ''}`,
          led.script !== null && (!depthColour || near(mm, led.script))]);
      }
      steps.push(['the colour changes with the depth', seen[0] !== null && seen[1] !== null && seen[0] !== seen[1]]);
      await press([[slot, 0.05]]); await sleep(150);
      const off = await k.selfTestLed(slot);
      steps.push(['back up: the script lets the effect show again', off.script === null]);
      await real([slot]);
      const st = await k.scriptStatus();
      steps.push(['the script is still running, no fault', st.state === 'running' && !st.fault]);
      const bad = steps.filter(([, ok]) => !ok).map(([s]) => s);
      add('script', `On-keyboard script (LED overlay on ${keys.find((x) => x.slot === slot)?.name})`, bad.length ? 'fail' : 'pass',
        bad.length ? `wrong: ${bad.join('; ')}` : steps.map(([s]) => s).join('; '));
    }

    // 5. fault safety: needs a faulting program, i.e. replacing the user's script: not done
    add('fault', 'Script fault safety', 'skip', 'needs a different script on the keyboard; the user\'s script is left as it is (the firmware host tests cover it)');
  } catch (e) {
    add('error', 'Self-test', 'fail', `stopped: ${e.message}`);
  } finally {
    await k.selfTestClear().catch(() => {});
  }

  // 6. nothing saved changed
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const diffs = [];
  if (!same(await k.listKeys(), keys)) diffs.push('key map');
  if (!same(await k.getSwitches(), switches)) diffs.push('switches');
  if (features.includes('keyActions') && !same(await k.getKeyActions(), maps)) diffs.push('key action maps');
  if (script0) {
    const s1 = await k.scriptStatus();
    if (s1.crc !== script0.crc || s1.length !== script0.length || s1.srcLength !== script0.srcLength) diffs.push('script');
  }
  add('unchanged', 'Settings unchanged', diffs.length ? 'fail' : 'pass', diffs.length ? `changed: ${diffs.join(', ')}` : 'key map, switches, key action maps and the script read the same as before');
  const ok = results.every((r) => r.status !== 'fail');
  return { ok, results, ms: Date.now() - t0, passed: results.filter((r) => r.status === 'pass').length,
    failed: results.filter((r) => r.status === 'fail').length, skipped: results.filter((r) => r.status === 'skip').length };
}

module.exports = { runSelfTest };
