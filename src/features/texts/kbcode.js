// kbcode part: kb.text(index, text) (a text key's text) -> plan.texts. Engine: src/kbcode-core.js.
const P = require('../../protocol');
const core = require('../../kbcode-core');

module.exports = { calls: [{
  name: 'text',
  sections: ['texts'],
  api: function (H) {
    return { kb: { text(index, text) { H.rec('text', { index: H.clone(index), text: H.clone(text) }); return H.kb; } } };
  },
  plan: (x) => ({ ops: {
    text(o, at) {
      if (!Number.isInteger(o.index) || o.index < 0 || o.index >= P.TEXT_COUNT) { x.err(at, `text key is 0..${P.TEXT_COUNT - 1}, not ${core.show(o.index)}`); return; }
      if (typeof o.text !== 'string') { x.err(at, 'kb.text(index, "the text")'); return; }
      const n = new TextEncoder().encode(o.text).length;
      if (n > P.TEXT_MAX_LEN) { x.err(at, `text ${o.index} is ${n} bytes, at most ${P.TEXT_MAX_LEN} (plain characters take 1, special ones 2 to 4)`); return; }
      if (!x.needFeature(at, 'textKeys', 'Text keys')) return;
      x.plan.texts = [...(x.plan.texts ?? []).filter((t) => t.index !== o.index), { index: o.index, text: o.text }];
    },
  } }),
  order: { diff: 50, read: 100, write: 30 },
  diff(plan, d) {
    if (!plan.texts) return;
    d.writes.texts = [];
    for (const t of plan.texts) {
      const old = d.c.texts?.[t.index];
      if (old === t.text) continue;
      d.writes.texts.push(t);
      d.add('texts', `Text ${t.index}: ${JSON.stringify(t.text)}${old !== undefined ? d.was(JSON.stringify(old)) : ''}`);
    }
  },
  read: async (k, plan, cur) => { if (plan.texts) { cur.texts = {}; for (const t of plan.texts) cur.texts[t.index] = await k.getText(t.index); } },
  section: 'texts',
  write: async (k, w, x) => {
    if (!w.texts?.length) return false;
    for (const t of w.texts) { x.onStep(`text ${t.index}`); await k.setText(t.index, t.text); }
    return true;
  },
}] };
