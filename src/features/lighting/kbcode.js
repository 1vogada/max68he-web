// kbcode part: kb.lighting (effect, colour, speed, brightness, direction, option, rainbow, picture, layers) and
// key.color(c) (the stored per-key picture) -> plan.lighting / plan.picture. Engine: src/kbcode-core.js.
const P = require('../../protocol');
const core = require('../../kbcode-core');

// stock modes 1..19 (13 = the stored picture, see kb.lighting.picture); [mode, name, option names]
const STOCK_EFFECTS = [[1, 'Static'], [2, 'Breathing'], [3, 'Spectrum'], [4, 'Wave', ['Right', 'Left', 'Down', 'Up']], [5, 'Ripple'],
  [6, 'Star dots'], [7, 'Flow', ['Zigzag', 'Spiral']], [8, 'Key shadow'], [9, 'Layers'], [10, 'Sine'], [11, 'Spring', ['Outward', 'Inward']],
  [12, 'Neon', ['Right', 'Left']], [13, 'Picture'], [14, 'Radiant'], [15, 'Loop', ['CCW', 'CW']], [16, 'Colour grid'], [17, 'Snowfall'],
  [18, 'Meteor'], [19, 'Silent snow']];
const norm = (s) => String(s).toLowerCase().replace(/color/g, 'colour').replace(/[^a-z0-9]/g, '');
const EFFECTS = [...STOCK_EFFECTS.map(([mode, name, options]) => ({ mode, name, options })),
  ...Object.entries(P.OPEN_LIGHT_MODES).map(([m, name]) => ({ mode: Number(m), name, open: true }))];
const EFFECT_BY_NAME = new Map(EFFECTS.map((e) => [norm(e.name), e]));
const effectName = (mode) => EFFECTS.find((e) => e.mode === mode)?.name ?? `mode ${mode}`;

// kb.lightingLayers({ enabled?, layers }) = kb.lighting.layers(list, { enabled }): the lighting layers (open firmware
// 'ledLayers', src/features/lighting/layers.js), a settings call: one normal form for plan and keyboard
const LL = require('./layers');
const lightingLayersCall = {
  name: 'lightingLayers', label: 'Lighting layers', needs: 'ledLayers', open: true,
  check: (v) => LL.checkKb(v, core.parseColor),   // colours as anywhere in kbcode
  read: async (k) => LL.kbForm(await k.getLightingLayers({ keyNames: false })),
  write: (k, changes) => k.setLightingLayers(LL.kbWrite(changes), { replace: changes.layers !== undefined }),
};

module.exports = { calls: [{
  name: 'lighting',
  sections: ['lighting', 'picture'],
  api: function (H) {
    const lighting = {};
    const light = (field, value) => { H.rec('lighting', { field, value: H.clone(value) }); return lighting; };
    Object.assign(lighting, {
      effect(name, o) {
        light('effect', name);
        const x = H.opts(o);
        for (const k of H.keysOf(x)) light(k, x[k]);
        return lighting;
      },
      color: (c) => light('color', c),
      speed: (n) => light('speed', n),
      brightness: (n) => light('brightness', n),
      direction: (d) => light('direction', d),
      option: (n) => light('option', n),
      rainbow: (on = true) => light('rainbow', on),
      picture: (n, o) => { H.rec('picture', { index: H.clone(n), opts: H.opts(o) }); return lighting; },
      // layers 2.. over the effect, in order: the call kb.lightingLayers below (keys resolved here, as slots)
      layers(list, o) {
        const one = (l) => {
          const v = H.clone(l);
          if (v && typeof v === 'object' && !H.isArray(v) && l.keys !== undefined && l.keys !== 'all') v.keys = H.slotsOf(H.keyList([l.keys]));
          return v;
        };
        H.rec('setting', { name: 'lightingLayers', value: { ...H.opts(o), layers: H.isArray(list) ? list.map(one) : H.clone(list) } });
        return lighting;
      },
    });
    H.freeze(lighting);
    return {
      kb: { lighting },
      // per-key colour (the stored picture)
      key: (each) => ({ color(c) { return each('color', { color: H.clone(c) }); } }),
    };
  },
  keyOps: ['color'],
  plan(x) {
    const { show, parseColor, toHex } = core;
    let picture = null, lighting = null, effectAt = null;
    const pic = (at) => (picture ??= { index: 0, colors: {}, fill: '#000000', show: true, at });
    return {
      ops: {
        color(o, at) {
          let rgb;
          try { rgb = parseColor(o.color); } catch (e) { x.err(at, e.message); return; }
          pic(at);
          for (const s of o.slots) picture.colors[s] = toHex(rgb);
        },
        picture(o, at) {
          if (!Number.isInteger(o.index) || o.index < 0 || o.index > 4) { x.err(at, `picture is 0..4, not ${show(o.index)}`); return; }
          pic(at);
          picture.index = o.index;
          const op = core.isObj(o.opts) ? o.opts : {};
          for (const k of Object.keys(op)) if (!['fill', 'show'].includes(k)) x.err(at, `picture options are fill and show, not "${k}"`);
          if (op.fill !== undefined) { try { picture.fill = toHex(parseColor(op.fill)); } catch (e) { x.err(at, e.message); } }
          if (op.show !== undefined) {
            if (typeof op.show !== 'boolean') x.err(at, 'show is true or false');
            else { picture.show = op.show; picture.showSet = true; }
          }
        },
        lighting(o, at) {
          lighting ??= {};
          const v = o.value;
          switch (o.field) {
            case 'effect': {
              effectAt = at;
              const e = typeof v === 'number' ? EFFECTS.find((f) => f.mode === v) : EFFECT_BY_NAME.get(norm(v));
              if (!e) {
                x.err(at, `unknown effect ${show(v)} (${EFFECTS.filter((f) => !f.open).map((f) => f.name).join(', ')}; open firmware: ${EFFECTS.filter((f) => f.open).map((f) => f.name).join(', ')})`);
                break;
              }
              if (e.open) {
                if (!x.needOpen(at, `the ${e.name} effect`)) break;
                if (x.known && x.state.openModes && !x.state.openModes.includes(e.mode)) { x.err(at, `the ${e.name} effect needs a newer open firmware`); break; }
              }
              lighting.mode = e.mode;
              if (e.mode === 13) { pic(at); picture.show = true; }
              break;
            }
            case 'color': {
              try { const [r, g, b] = parseColor(v); Object.assign(lighting, { r, g, b, rainbow: false, presetColour: null }); } catch (e) { x.err(at, e.message); }
              break;
            }
            case 'rainbow':
              if (typeof v !== 'boolean') x.err(at, 'rainbow is true or false');
              else Object.assign(lighting, { rainbow: v, presetColour: null });
              break;
            case 'speed': case 'brightness':
              if (!Number.isInteger(v) || v < 0 || v > 4) x.err(at, `${o.field} is a whole number 0..4 (4 = ${o.field === 'speed' ? 'fastest' : 'brightest'}), not ${show(v)}`);
              else lighting[o.field] = v;
              break;
            case 'option':
              if (!Number.isInteger(v) || v < 0 || v > 15) x.err(at, `option is 0..15, not ${show(v)}`);
              else lighting.option = v;
              break;
            case 'direction':
              lighting.direction = { value: v, at };
              break;
            default: x.err(at, `unknown lighting setting "${o.field}" (color, speed, brightness, direction, option, rainbow)`);
          }
        },
      },
      finish() {
        const { plan } = x;
        if (lighting) {
          if (lighting.direction) {
            const { value, at } = lighting.direction;
            delete lighting.direction;
            const e = EFFECTS.find((f) => f.mode === lighting.mode);
            const i = e?.options?.findIndex((n) => n.toLowerCase() === String(value).toLowerCase()) ?? -1;
            if (lighting.mode === undefined) x.err(at, 'pick the effect first: kb.lighting.effect("wave", { direction: "left" })');
            else if (!e?.options) x.err(at, `the ${effectName(lighting.mode)} effect has no direction`);
            else if (i < 0) x.err(at, `${e.name} direction is ${e.options.join(', ')}, not ${show(value)}`);
            else lighting.option = i;
          }
          if (Object.keys(lighting).length) plan.lighting = lighting;
        }
        if (picture) {
          const { at, showSet, ...p } = picture;
          if (plan.lighting?.mode !== undefined && plan.lighting.mode !== 13 && p.show) {
            p.show = false;
            x.notes.push(`Per-key colours go into picture ${p.index}, but the effect is ${effectName(plan.lighting.mode)}, so the picture is stored and not shown.`);
          }
          if (plan.lighting?.mode === 13) plan.lighting.option = p.index;
          plan.picture = p;
        }
        if (plan.lighting) {
          try { P.ledPacket({ mode: 1, speed: 2, brightness: 4, ...plan.lighting }); } catch (e) { x.err(effectAt, `lighting: ${e.message}`); }
        }
      },
    };
  },
  order: { plan: 30, diff: 70, read: 30, write: 60 },
  diff(plan, d) {
    if (!plan.lighting && !plan.picture) return;
    const { toHex, listNames } = core;
    const { was, add } = d;
    const L = plan.lighting ?? {};
    const old = d.c.lighting;
    const out = {};
    for (const [k, v] of Object.entries(L)) {
      const o = old?.[k];
      const same = old && (['r', 'g', 'b'].includes(k) ? Math.min(v, 250) === o : v === o);
      if (!same) out[k] = v;
    }
    if (old && ('r' in out || 'g' in out || 'b' in out)) Object.assign(out, { r: L.r, g: L.g, b: L.b });
    if (Object.keys(out).length) {
      d.writes.lighting = out;
      const parts = [];
      if ('mode' in out) parts.push(`effect ${effectName(out.mode)}${old ? was(effectName(old.mode)) : ''}`);
      if ('r' in out) parts.push(`colour ${toHex([L.r, L.g, L.b])}${old ? was(old.rainbow ? 'rainbow' : toHex([old.r, old.g, old.b])) : ''}`);
      if (out.rainbow) parts.push('rainbow colours');
      if ('speed' in out) parts.push(`speed ${out.speed}${old ? was(old.speed) : ''}`);
      if ('brightness' in out) parts.push(`brightness ${out.brightness}${old ? was(old.brightness) : ''}`);
      if ('option' in out && out.mode !== 13) {
        const e = EFFECTS.find((f) => f.mode === (L.mode ?? old?.mode));
        parts.push(e?.options ? `direction ${e.options[out.option] ?? out.option}` : `option ${out.option}`);
      }
      if (parts.length) add('lighting', `Lighting: ${parts.join(', ')}`);
    }
    if (plan.picture) {
      const p = plan.picture;
      d.writes.picture = p;
      const byColour = new Map();
      for (const [slot, hex] of Object.entries(p.colors)) { if (!byColour.has(hex)) byColour.set(hex, []); byColour.get(hex).push(d.keyName(Number(slot))); }
      const what = [...byColour].map(([hex, names]) => `${listNames(names, 6)} ${hex}`).join('; ');
      const showIt = p.show && !(old && old.mode === 13 && old.option === p.index) && L.mode !== 13;
      if (showIt) d.writes.showPicture = { index: p.index };
      add('lighting', `Per-key colours (picture ${p.index}): ${what || 'none'}, every other key ${p.fill}${p.show ? (showIt ? '; shown as the lighting' : '; shown') : '; stored, not shown'}`
        + ' (a picture can\'t be read back from the keyboard, so it is always written)');
    }
  },
  read: async (k, plan, cur, r) => { if ((plan.lighting || plan.picture) && r.perProfile) cur.lighting = await k.getLighting(); },
  section: 'lighting',
  write: async (k, w, x) => {
    if (w.picture) {
      x.onStep(`picture ${w.picture.index}`);
      const hex = (h) => { const v = parseInt(h.slice(1), 16); return [v >> 16, (v >> 8) & 0xff, v & 0xff]; };
      const rgb = [];
      for (const { slot } of core.keyTable(k.info.model).keys) rgb[slot] = hex(w.picture.fill);
      for (const [slot, h] of Object.entries(w.picture.colors)) rgb[Number(slot)] = hex(h);
      await k.setPicture(w.picture.index, rgb);
    }
    if (w.lighting) { x.onStep('lighting'); await k.setLighting(w.lighting); }
    if (w.showPicture) await k.showPicture(w.showPicture.index);
    return Boolean(w.picture || w.lighting);
  },
}, lightingLayersCall], EFFECTS };
