// kbcode part: kb.onKeyboard(fn, { curves }?) (null removes the keyboard's script): the function's source is
// compiled (src/kbscript.js) to a program for the keyboard's VM -> plan.script, compared with what the keyboard
// runs (scriptStatus; on a CAPS kaProgram keyboard the program's code part) and uploaded with the script's
// text as its stored setup. Kept apart from the rest of this folder so the kbcode engine
// (src/kbcode-core.js) owns this file.
const { keyToMods } = require('../../keys');
const { compileScript } = require('../../kbscript');
const SV = require('../../kbscript-vm');
const SS = require('../../kbscript-store');
const CT = require('../curve/translate');
const core = require('../../kbcode-core');

// where a function's source text starts in the script (the first copy at or after the call's line)
function sourceAt(code, src, at) {
  const text = String(code ?? '');
  let lineStart = 0;
  for (let l = 1; l < (at?.line ?? 1) && lineStart >= 0; l++) lineStart = text.indexOf('\n', lineStart) + 1 || -1;
  let i = lineStart >= 0 ? text.indexOf(src, lineStart) : -1;
  if (i < 0) i = text.indexOf(src);
  if (i < 0) return { line: at?.line ?? 1, col: at?.col ?? 1 };
  const before = text.slice(0, i);
  const line = before.split('\n').length;
  return { line, col: i - before.lastIndexOf('\n') };
}

// the keyboard runs this program already: as uploaded to its VM (squeezed on VM 4, ABI byte set). On a
// keyboard whose maps live in the program (now.kept, read below) the CRC covers the maps too, so the code
// part is compared instead: the script's squeezed form, or its VM 3 form (a script uploaded before the VM 4
// firmware keeps that form when the maps move in next to it)
function sameProgram(now, bytes) {
  const { forKeyboard } = require('../../vm/squeeze');
  const vm = now.vm ?? 1;
  // VM 5: the standard libraries (src/vm/stdlib) go with an upload as far as something uses them (uploadScript,
  // needs.js); the program on the keyboard carries some of them: the same script is any of those forms
  const SL = require('../../vm/stdlib');
  const sets = vm >= 5 && now.features ? SL.libsFor(now.features).reduce((acc, l) => [...acc, ...acc.map((n) => ({ ...n, [l.id]: true }))], [{}]) : [null];
  const link = (b, need) => (need ? SL.withLibs(b, { features: now.features, model: now.model ?? 'max68he', vm, need }) : b);
  if (now.kept) {
    const PP = require('../../vm/program-parts');
    const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
    return [forKeyboard(bytes, vm), forKeyboard(bytes, Math.min(vm, 3)), bytes].some((b) => sets.some((n) => same(PP.codeOnly(link(b, n)), now.kept.code)));
  }
  return sets.some((n) => {
    const up = link(forKeyboard(bytes, vm), n);
    return now.length === up.length && (now.crc === SV.crc32(up) || now.crc === SV.crc32(bytes));
  });
}
// the stored setup's size for this script on this keyboard (next to maps: with the mode names' tree)
const sourceSize = (now, s) => (now?.kept?.tree?.length && s.source ? SS.encodeSource(s.source, 'kbcode', now.kept.tree).blob.length : s.sourceBytes);

module.exports = { calls: [{
  name: 'onKeyboard',
  sections: ['script'],
  // handlers that run ON the keyboard: the function is not called here, its source is compiled
  // (kbscript.js) to the firmware's VM; null removes the keyboard's script
  api: function (H) {
    return {
      kb: {
        onKeyboard(fn, o) {
          if (fn === null) H.rec('script', { clear: true });
          else if (typeof fn !== 'function') H.problem('kb.onKeyboard takes a function: kb.onKeyboard(({ on, led }) => { ... })');
          else {
            let src = '';
            try { src = String(H.fnSource.call(fn)); } catch { /* not a plain function */ }
            H.rec('script', { src, ...(o !== undefined && { curves: H.clone(o?.curves ?? o) }) });
          }
          return H.kb;
        },
      },
    };
  },
  plan(x) {
    let scriptOp = null;
    // kb.onKeyboard(fn) -> the program for the keyboard's VM (kbscript.js), with the script's line numbers
    function buildScript(o) {
      const { at } = o;
      const { plan, err, T } = x;
      if (o.clear) { if (x.needFeature(at, 'script', 'An on-keyboard script')) plan.script = { clear: true }; return; }
      if (typeof o.src !== 'string' || !o.src) { err(at, 'kb.onKeyboard takes a plain function: kb.onKeyboard(({ on, led }) => { ... })'); return; }
      const r = compileScript(o.src, {
        base: sourceAt(x.code, o.src, at),
        keySlot: (name) => T.byName.get(String(name).trim().toLowerCase())?.slot,
        usages: (name) => {
          try {
            const { mods, usage } = keyToMods(name);
            const out = [...Array(8).keys()].filter((i) => (mods >> i) & 1).map((i) => 0xe0 + i);
            if (usage) out.push(usage);
            return out.length && out.every((u) => u >= 0x04 && u <= 0xe7) ? out : null;
          } catch { return null; }
        },
        color: (c) => { try { const [r8, g8, b8] = core.parseColor(c); return (r8 << 16) | (g8 << 8) | b8; } catch { return null; } },
        modes: x.allModes(),
        curves: CT.scriptCurves(o.curves, (m) => err(at, m)),
      });
      for (const e of r.errors) err(e, e.message);
      if (!r.ok || !x.needFeature(at, 'script', 'An on-keyboard script')) return;
      const handlers = r.info.handlers.map((h) => `${h.desc}${h.ev >= SV.EV.PRESS && h.ev <= SV.EV.HOLD ? ` ${h.key === SV.LIMITS.ANY_KEY ? 'any key' : x.keyName(h.key)}` : ''}`);
      const code = x.code;
      plan.script = { bytes: r.bytes, size: r.info.size, max: SV.LIMITS.CODE_MAX, vars: r.info.vars, maxVars: SV.LIMITS.VARS,
        crc: SV.crc32(r.bytes), handlers, globals: r.info.globals, vm: r.info.vm,
        // the whole script is stored next to the program when it fits (kbscript-store.js), so any editor
        // reads the setup back from the keyboard
        source: code || null, sourceBytes: code ? SS.encodeSource(code, 'kbcode').blob.length : 0 };
      x.notes.push(`On-keyboard script: ${r.info.size} of ${SV.LIMITS.CODE_MAX} bytes, ${r.info.vars} of ${SV.LIMITS.VARS} variables, ${handlers.length} handler${handlers.length === 1 ? '' : 's'} (${core.listNames(handlers, 6)}).`);
    }
    return {
      ops: {
        script(o, at) {
          if (scriptOp) x.err(at, `kb.onKeyboard once per script (the first is on line ${scriptOp.at.line})`);
          else scriptOp = o;
        },
      },
      finish() { if (scriptOp) buildScript(scriptOp); },
    };
  },
  order: { plan: 70, diff: 150, read: 120, write: 140 },
  diff(plan, d) {
    if (!plan.script) return;
    const s = plan.script, now = d.c.script;          // now: scriptStatus() of the keyboard
    const onBoard = now ? (now.length ? `${now.length} bytes, ${now.state}${now.faultText ? `: ${now.faultText}` : ''}` : 'none') : null;
    if (s.clear) {
      if (!now || now.length || now.state !== 'empty') {
        d.writes.script = { clear: true };
        d.add('script', `On-keyboard script: removed${onBoard ? d.was(onBoard) : ''}`);
      }
    } else if (!(now && sameProgram(now, s.bytes) && now.state === 'running' && now.saved &&
        (!s.sourceBytes || (now.vm ?? 1) < 2 || (now.kept ? now.length : s.size) + sourceSize(now, s) > s.max || now.srcLength === sourceSize(now, s)))) {
      d.writes.script = { bytes: s.bytes, source: s.source };
      const same = now && sameProgram(now, s.bytes);
      d.add('script', `On-keyboard script: ${s.size} of ${s.max} bytes, ${s.handlers.length} handler${s.handlers.length === 1 ? '' : 's'}${
        now ? (same ? ` (the same program, ${now.state}${now.faultText ? `: ${now.faultText}` : ''}${now.saved ? '' : ', not saved'}: uploaded again)` : (now.length ? ` (replaces the keyboard's: ${onBoard})` : ' (new)')) : ''}`);
    }
  },
  read: async (k, plan, cur, r) => {
    const { state } = r;
    if (!plan.script || !state.features.includes('script')) return;
    cur.script = await k.scriptStatus();
    cur.script.features = state.features;   // VM 5 'barProgram': the program on the keyboard carries the standard library
    cur.script.model = state.model;
    // maps in the program (CAPS 'kaProgram'): the CRC covers them too, so the diff compares the code part;
    // an upload keeps the maps and the mode names' tree (stored next to the script's text)
    if (state.features.includes('kaProgram') && cur.script.length) {
      const PP = require('../../vm/program-parts');
      const now = await k.readScript();
      if (PP.hasKeyActions(now)) {
        const setup = await k.readScriptSetup().catch(() => null);
        cur.script.kept = { code: PP.codeOnly(require('../../vm/stdlib').stripLibs(now).code), tree: setup?.kind === 'tree' ? setup.bytes : setup?.tree ?? [] };
      }
    }
  },
  section: 'script',
  write: async (k, w, x) => {
    if (!w.script) return false;
    x.onStep('on-keyboard script');
    let note = null;
    if (w.script.clear) await k.clearScript();
    else ({ sourceNote: note } = await k.uploadScript(w.script.bytes, { save: true, source: w.script.source ? { text: w.script.source, kind: 'kbcode' } : null }));
    return { notes: note ? [`On-keyboard script: ${note}`] : [] };
  },
}], sameProgram, sourceAt };
