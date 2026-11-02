// kbcode part: the open firmware's options block: kb.firmwareOptions({ ... }), kb.textTyping(m) and
// kb.holdBar({ on, color, escColor }) -> plan.fwOptions (kb.mode(name, { flash }) of modes 1..3 adds its
// modeFlash entries there too: features/key-actions/kbcode.js). Engine: src/kbcode-core.js.
const P = require('../../protocol');
const core = require('../../kbcode-core');

module.exports = { calls: [{
  name: 'firmwareOptions',
  sections: ['fwOptions'],
  api: function (H) {
    return {
      kb: {
        firmwareOptions(o) { H.rec('fwOptions', { value: H.opts(o) }); return H.kb; },
        textTyping(m) { H.rec('fwOptions', { value: { textTyping: H.clone(m) } }); return H.kb; },
        holdBar(o) { H.rec('holdBar', { value: H.opts(o) }); return H.kb; },
      },
    };
  },
  plan(x) {
    const { show, parseColor } = core;
    return { ops: {
      fwOptions(o, at) {
        const v = o.value;
        if (!core.isObj(v)) { x.err(at, 'kb.firmwareOptions({ ... }) takes an object'); return; }
        if (!x.needOpen(at, 'Firmware options')) return;
        const out = { ...x.plan.fwOptions };
        const gate = { textTyping: 'textTyping', compatMode: 'compatMode', releaseDebounceMs: 'releaseDebounce', dimMinutes: 'idleDim', dimPercent: 'idleDim' };
        const LISTS = { snapMode: P.SNAP_MODES, unicode: P.UNICODE_MODES, textTyping: P.TEXT_TYPING_MODES };
        const INTS = { idleMinutes: 255, releaseDebounceMs: P.RELEASE_DEBOUNCE_MAX, dimMinutes: 255, dimPercent: 100 };
        for (const [k, val] of Object.entries(v)) {
          if (['capsIndicator', 'statusGuide', 'layerIndicator', 'fnHold', 'perf', 'compatMode'].includes(k)) {
            if (typeof val !== 'boolean') { x.err(at, `${k} is true or false`); continue; }
          } else if (LISTS[k]) {
            if (!LISTS[k].includes(val)) { x.err(at, `${k} is ${LISTS[k].join(', ')}, not ${show(val)}`); continue; }
          } else if (INTS[k] !== undefined) {
            if (!Number.isInteger(val) || val < 0 || val > INTS[k]) { x.err(at, `${k} is 0..${INTS[k]}, not ${show(val)}`); continue; }
          } else if (k === 'capsColor') {
            try { out.capsColor = parseColor(val); } catch (e) { x.err(at, `capsColor: ${e.message}`); }
            continue;
          } else { x.err(at, `unknown firmware option "${k}" (capsIndicator, capsColor, snapMode, statusGuide, idleMinutes, layerIndicator, fnHold, unicode, perf, textTyping, compatMode, releaseDebounceMs, dimMinutes, dimPercent)`); continue; }
          if (gate[k] && x.known && !x.has(gate[k]) && val !== ({ textTyping: 'keep', compatMode: false })[k] && val !== 0) {
            x.err(at, `${k} needs a newer open firmware (feature "${gate[k]}")`);
            continue;
          }
          out[k] = val;
        }
        if (Object.keys(out).length) x.plan.fwOptions = out;
      },
      // kb.holdBar({ on, color, escColor }) -> firmware options holdBar / holdBarColor / holdBarEscColor (caps 'holdBar')
      holdBar(o, at) {
        const v = o.value;
        if (v.$bad || !Object.keys(v).length) { x.err(at, 'kb.holdBar({ on?, color?, escColor? })'); return; }
        if (!x.needOpen(at, 'Hold progress bar')) return;
        if (x.known && !x.has('holdBar')) { x.err(at, 'Hold progress bar needs a newer open firmware (feature "holdBar")'); return; }
        const out = { ...x.plan.fwOptions };
        for (const [k, val] of Object.entries(v)) {
          if (k === 'on') { if (typeof val !== 'boolean') x.err(at, 'on is true or false'); else out.holdBar = val; } else if (k === 'color') {
            try { out.holdBarColor = parseColor(val); } catch (e) { x.err(at, `color: ${e.message}`); }
          } else if (k === 'escColor') {
            try { out.holdBarEscColor = parseColor(val); } catch (e) { x.err(at, `escColor: ${e.message}`); }
          } else x.err(at, `unknown hold bar option "${k}" (on, color, escColor)`);
        }
        x.plan.fwOptions = out;
      },
    } };
  },
  order: { diff: 100, read: 70, write: 90 },
  diff(plan, d) {
    if (!plan.fwOptions) return;
    const { toHex, ON } = core;
    const { modeFlash, ...rest } = plan.fwOptions;
    const o = Object.keys(rest).length ? d.fields('options', 'Firmware options', rest, d.c.fwOptions, (v, k) => ((k === 'capsColor' || k === 'holdBarColor' || k === 'holdBarEscColor') && Array.isArray(v) ? toHex(v) : JSON.stringify(v))) : null;
    // planned per-mode flash fields vs the keyboard's -> only the changed fields per mode (null: none)
    const modeFlashDiff = (planned, old) => {
      const out = [];
      const name = (id) => plan.keyActions?.modes?.find((m) => m.id === id)?.name;
      const txt = (k, v) => (k === 'enter' || k === 'leave' ? `${k} flash ${ON(v)}` : `${k === 'enterColor' ? 'enter' : 'leave'} colour ${toHex(v)}`);
      for (const e of planned) {
        const prev = old?.find((f) => f.mode === e.mode);
        const changed = Object.entries(e).filter(([k, v]) => k !== 'mode' && JSON.stringify(prev?.[k]) !== JSON.stringify(v));
        if (!changed.length) continue;
        out.push({ mode: e.mode, ...Object.fromEntries(changed) });
        d.add('options', `Mode ${e.mode}${name(e.mode) ? ` (${name(e.mode)})` : ''} flash: ${changed.map(([k, v]) => `${txt(k, v)}${prev ? d.was(k === 'enter' || k === 'leave' ? ON(prev[k]) : toHex(prev[k])) : ''}`).join(', ')}`);
      }
      return out.length ? out : null;
    };
    const mf = modeFlash ? modeFlashDiff(modeFlash, d.c.fwOptions?.modeFlash) : null;
    if (o || mf) d.writes.fwOptions = { ...o, ...(mf && { modeFlash: mf }) };
  },
  read: async (k, plan, cur) => { if (plan.fwOptions) cur.fwOptions = await k.getFirmwareOptions(); },
  section: 'options',
  write: async (k, w, x) => {
    if (!w.fwOptions) return false;
    x.onStep('firmware options');
    await k.setFirmwareOptions(w.fwOptions);
    return true;
  },
}] };
