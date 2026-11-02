// kbcode part: what a key types per layer: key.remap(value, layer?) / key.fn(value, n?) -> plan.remap
// (base, Fn incl. its Mac copy, Fn layers 2..4, user layers 1..3 = modes 1..3). x.share.remaps keeps the
// script's entries (advanced keys check a base remap against theirs). Engine: src/kbcode-core.js.
const P = require('../../protocol');
const { parseKey, slotName } = require('../../keys');
const core = require('../../kbcode-core');

module.exports = { calls: [{
  name: 'remap',
  sections: ['remap'],
  api: function (H) {
    return {
      key: (each) => ({
        remap(value, layer) { return each('remap', { value: H.clone(value), layer: H.clone(layer) }); },
        fn(value, n = 1) { return each('remap', { value: H.clone(value), layer: n === 1 ? 'fn' : `fn${H.clone(n)}` }); },
      }),
    };
  },
  keyOps: ['remap'],
  plan(x) {
    const remaps = new Map();          // `${layer}:${os}:${slot}` -> entry
    x.share.remaps = remaps;
    const { show } = core;
    // 'base' | 'fn' | 'fn1'..'fn4' | 'l1'..'l3' | 'layer1'..'layer3' | a mode name | { layer, os } -> { id, os? }
    function parseLayer(v, at) {
      let os;
      if (core.isObj(v)) {
        const bad = Object.keys(v).filter((k) => !['layer', 'os'].includes(k));
        if (bad.length) { x.err(at, `remap options are layer and os, not "${bad[0]}"`); return null; }
        os = v.os;
        v = v.layer;
      }
      const s = v === undefined ? 'base' : typeof v === 'number' ? `l${v}` : String(v).trim();
      const low = s.toLowerCase();
      let id = null;
      if (low === 'base') id = 'base';
      else if (low === 'fn' || low === 'fn1') id = 'fn';
      else if (/^fn[234]$/.test(low)) id = low;
      else if (/^(l|layer)[123]$/.test(low)) id = `l${low.slice(-1)}`;
      else if (x.modeByName(s)) {
        const m = x.modeByName(s);
        if (m.id > P.KA.MODES) {
          x.err(at, `mode "${m.name}" is mode ${m.id}; only modes 1..${P.KA.MODES} have a layer of their own. For "in this mode the key acts as ..." use a rule: kb.mode(${show(m.name)}).remap(key, value)`);
          return null;
        }
        id = `l${m.id}`;
      }
      if (!id) { x.err(at, `layer is base, fn, fn2, fn3, fn4, l1, l2, l3 or a mode name, not ${show(v)}`); return null; }
      if (os !== undefined) {
        if (id !== 'fn') { x.err(at, 'os only goes with the fn layer'); return null; }
        if (!(os in P.OS_LAYER)) { x.err(at, `os is ${Object.keys(P.OS_LAYER).join(', ')}`); return null; }
      }
      if (/^fn[234]$/.test(id) && !x.needFeature(at, 'fnLayers', `Fn layer ${id.slice(2)}`)) return null;
      if (/^l[123]$/.test(id) && !x.needOpen(at, `user layer ${id.slice(1)}`)) return null;
      return { id, ...(os && os !== 'win' && { os }) };
    }
    return {
      ops: {
        remap(o, at) {
          const layer = parseLayer(o.layer, at);
          if (!layer) return;
          if (typeof o.value !== 'string') { x.err(at, `remap takes a key value like "A", "Ctrl+C", "VolumeUp", "Macro2:toggle", "Text3" or "Disabled", not ${show(o.value)}`); return; }
          let bytes;
          try { bytes = parseKey(o.value); P.checkValue(bytes); } catch (e) {
            x.err(at, /unknown key/.test(e.message) ? `unknown key value ${show(o.value)} (names like "A", "Ctrl+C", "VolumeUp", "MouseLeft", "Macro2:toggle", "Text3", "Fn", "Disabled")` : `${o.value}: ${e.message}`);
            return;
          }
          if (bytes[0] === 11 && !x.needFeature(at, 'textKeys', 'A text key')) return;
          if (bytes[0] === 10 && bytes[1] === 0xe0 && !x.needOpen(at, `${o.value}`)) return;
          for (const s of o.slots) remaps.set(`${layer.id}:${layer.os ?? ''}:${s}`, { layer: layer.id, ...(layer.os && { os: layer.os }), slot: s, key: x.keyName(s), value: o.value, bytes, at });
        },
      },
      finish() {
        if (remaps.size) x.plan.remap = [...remaps.values()].map(({ at, ...r }) => r);
      },
    };
  },
  order: { plan: 20, diff: 30, read: 20, write: 10 },
  diff(plan, d) {
    if (!plan.remap) return;
    d.writes.remap = [];
    const LAYER = { base: 'the base layer', fn: 'the Fn layer', fn2: 'Fn layer 2', fn3: 'Fn layer 3', fn4: 'Fn layer 4' };
    // a user layer is a mode's: "on mode Nav's layer" (the script's or the keyboard's mode name), else "on mode 2's layer"
    const layerText = (id) => {
      if (LAYER[id]) return LAYER[id];
      const n = Number(id.slice(1));
      const name = plan.keyActions?.modes?.find((m) => m.id === n)?.name || d.state?.modes?.find((m) => m.id === n)?.name;
      return `mode ${name || n}'s layer`;
    };
    for (const r of plan.remap) {
      const id = r.os ? `${r.layer}:${r.os}` : r.layer;
      const old = d.c.keymaps?.[id]?.[r.slot];
      if (old && old.join() === r.bytes.join()) continue;
      d.writes.remap.push(r);
      d.add('remap', `${r.key} on ${layerText(r.layer)}${r.os ? ` (${r.os})` : ''}: ${slotName(r.bytes) ?? 'nothing (falls through)'}${old ? d.was(slotName(old) ?? 'nothing') : ''}`);
    }
  },
  read: async (k, plan, cur, r) => {
    if (!plan.remap) return;
    cur.keymaps = {};
    for (const id of new Set(plan.remap.map((x) => (x.os ? `${x.layer}:${x.os}` : x.layer)))) {
      const [layer, os = 'win'] = id.split(':');
      if (layer === 'base') { if (r.perProfile) cur.keymaps.base = await k.getKeymap(); } else if (layer === 'fn') {
        if (r.perProfile) cur.keymaps[id] = await k.getFnKeymap(undefined, os);
      } else if (layer.startsWith('fn')) cur.keymaps[id] = await k.getFnLayer(Number(layer.slice(2)));
      else cur.keymaps[id] = await k.getLayer(Number(layer.slice(1)));
    }
  },
  section: 'remap',
  write: async (k, w, x) => {
    if (!w.remap?.length) return false;
    for (const r of w.remap) {
      x.onStep(`key ${r.key} on ${r.layer}`);
      if (r.layer === 'base') await k.setKey(r.slot, r.bytes, { layer: 'base' });
      else if (r.layer === 'fn') await k.setKey(r.slot, r.bytes, { layer: 'fn', os: r.os ?? 'win' });
      else if (r.layer.startsWith('fn')) await k.setFnLayerKey(Number(r.layer.slice(2)), r.slot, r.bytes);
      else await k.setLayerKey(Number(r.layer.slice(1)), r.slot, r.bytes);
    }
    return true;
  },
}] };
