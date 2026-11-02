// The flasher's on-keyboard script backup: a firmware update erases the VM 1 / 2 script sector (0x08025000,
// in the zone the RY bootloader erases; VM 3 keeps programs in a store the update leaves alone, and the
// restore then finds it there and uploads nothing), so the program and the setup stored next to it
// (kbscript-store.js) are read before the flash, kept in memory and in
// config/backups/script-<time>.json, and uploaded again once the keyboard is back. Never stops a
// flash (the script is the user's code: the backup file keeps it). open() gives a keyboard or null.
const fs = require('fs');
const path = require('path');
const V = require('./kbscript-vm');
const PP = require('./vm/program-parts');
const SL = require('./vm/stdlib');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const close = (kb) => { try { kb?.close(); } catch { /* already gone */ } };
const hasScript = async (kb) => { try { return (await kb.getCaps()).features.includes('script'); } catch { return false; } };

// kb: the keyboard the flasher opened for the key map backup (not closed here).
// -> null (nothing to keep) or { bytes, source, running, file }
async function keepScript(kb, { backupDir, say }) {
  if (!kb) return null;
  try {
    if (!(await hasScript(kb))) return null;
    const st = await kb.scriptStatus();
    if (!st.length) return null;
    const bytes = await kb.readScript();
    let source = null;
    try { source = await (kb.readScriptSetup ?? kb.readScriptSource).call(kb); } catch (e) { say(`Script: the stored setup text could not be read (${e.message}); keeping the program only.`); }
    const at = new Date().toISOString();
    const file = path.join(backupDir, `script-${at.replace(/[:.]/g, '-')}.json`);
    try {
      fs.mkdirSync(backupDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ format: 'max68he-script', version: 1, savedAt: at, vm: st.vm, state: st.state,
        bytes, source }, null, 1));
    } catch (e) { say(`Script: could not write ${file} (${e.message}); it is kept in memory only.`); }
    say(`Kept the on-keyboard script (${bytes.length} bytes${source ? `, its ${source.kind} setup` : ''}) in memory and in ${file}.`);
    return { bytes, source, running: st.state === 'running', file };
  } catch (e) {
    say(`Script: could not read it before flashing (${e.message}); apply it again after the flash.`);
    return null;
  }
}

// Uploads the kept script after a good flash; never throws. -> { restored, error }
async function restoreScript(open, kept, { say, tries = 8, waitMs = 1500 }) {
  const out = { restored: false, error: null, file: kept.file };
  const problem = (msg) => { out.error = msg; say(`Script: ${msg}. The backup is in ${kept.file}.`); return out; };
  let kb = null;
  for (let i = 0; i < tries && !kb; i++) {
    if (i) await sleep(waitMs);
    try { kb = await open(); } catch { /* re-enumerating */ }
  }
  if (!kb) return problem('the keyboard could not be opened after the flash, so the script was not restored');
  try {
    if (!(await hasScript(kb))) return problem('the new firmware has no on-keyboard scripts');
    const now = await kb.scriptStatus();
    // key action maps in the program (a kaProgram firmware) going onto one with the native engine: the
    // script alone goes back (the maps are restored into the engine by the key map backup)
    let bytes = kept.bytes, source = kept.source;
    if (PP.hasKeyActions(bytes) && !(await kb._kaProg?.())) {
      bytes = PP.codeOnly(bytes);
      source = source?.kind === 'kbcode' ? { kind: 'kbcode', text: source.text } : null;
      if (!bytes.length) {
        if (now.length) await kb.clearScript();
        out.restored = true;
        say('The program held only key action maps; they go back into the key action engine.');
        return out;
      }
    }
    // the form this firmware gets (VM 5: with the standard libraries something on the keyboard uses, as
    // uploadScript adds them; older: without them)
    const features = (await kb.getCaps()).features;
    const need = (now.vm || 1) >= 5 ? await kb.libNeeds(bytes) : null;
    const want = SL.withLibs(bytes, { features, model: kb.info?.model ?? 'max68he', vm: now.vm || 1, need });
    if (now.length === want.length && now.crc === V.crc32(V.withAbi(want, now.vm || 1))) {
      out.restored = true; out.kept = true;   // VM 3: the program store kept it over the update
      say(`The on-keyboard script is still there (the firmware's program store kept it over the update; ${now.state}).`);
      return out;
    }
    const st = await kb.uploadScript(bytes, { save: true, source });
    if (!kept.running) await kb.stopScript();
    out.restored = true;
    say(`Restored the on-keyboard script (${st.state}${st.sourceStored ? ', with its setup' : ''}).${st.sourceNote ? ` ${st.sourceNote}.` : ''}`);
    return out;
  } catch (e) {
    return problem(`restoring failed (${e.message})`);
  } finally {
    close(kb);
  }
}

module.exports = { keepScript, restoreScript };
