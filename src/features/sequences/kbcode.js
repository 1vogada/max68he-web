// kbcode part: kb.sequence(text, { stopOnKey?, save? }) -> plan.sequence, played after everything else is
// written (kept with the on-keyboard program when it calls playSequence()). Engine: src/kbcode-core.js.
const P = require('../../protocol');
const PP = require('../../vm/program-parts');
const { parseSequence, sequenceMs, hasGlide } = require('../../sequence');
const core = require('../../kbcode-core');

module.exports = { calls: [{
  name: 'sequence',
  sections: ['sequence'],
  api: function (H) {
    return { kb: { sequence(text, o) { H.rec('sequence', { text: H.clone(text), opts: H.opts(o) }); return H.kb; } } };
  },
  plan: (x) => ({ ops: {
    sequence(o, at) {
      if (typeof o.text !== 'string' && !Array.isArray(o.text)) { x.err(at, 'kb.sequence takes the sequence text, like "W down; 120ms; Space tap; release"'); return; }
      let steps;
      try { steps = parseSequence(o.text); } catch (e) { x.err(at, e.message.startsWith('sequence') ? e.message : `sequence: ${e.message}`); return; }
      if (steps.length > P.SEQ.CAPACITY) { x.err(at, `${steps.length} sequence steps, the keyboard holds ${P.SEQ.CAPACITY}`); return; }
      if (!x.needFeature(at, x.has('seqProgram') ? 'seqProgram' : 'sequence', 'Play sequence')) return;   // VM 5: in the program
      if (hasGlide(steps) && !x.needFeature(at, 'sequenceGlide', 'Mouse glides in a sequence')) return;
      const op = core.isObj(o.opts) ? o.opts : {};
      for (const k of Object.keys(op)) if (k !== 'stopOnKey' && k !== 'save') x.err(at, `sequence options: stopOnKey, save, not "${k}"`);
      if (op.stopOnKey !== undefined && typeof op.stopOnKey !== 'boolean') x.err(at, 'stopOnKey is true or false');
      if (op.save !== undefined && typeof op.save !== 'boolean') x.err(at, 'save is true or false');
      if (op.save && !x.needFeature(at, 'seqProgram', 'Keeping a sequence with the on-keyboard program')) return;
      x.plan.sequence = { text: o.text, stopOnKey: Boolean(op.stopOnKey), save: Boolean(op.save), steps: steps.length, ms: sequenceMs(steps) };
    },
  } }),
  order: { diff: 160, write: 150 },
  diff(plan, d) {
    if (!plan.sequence) return;
    d.writes.sequence = plan.sequence;
    d.add('sequence', `Plays a sequence after writing: ${plan.sequence.steps} steps, ${(plan.sequence.ms / 1000).toFixed(2)} s${plan.sequence.stopOnKey ? ', a key press stops it' : ''}`);
  },
  section: 'sequence',
  write: async (k, w, x) => {
    if (!w.sequence) return false;
    x.onStep('sequence');
    // the script on the keyboard calls playSequence(): the sequence is its own, kept with it (standalone)
    const save = w.sequence.save || Boolean(w.script?.bytes && PP.callsPlaySequence(w.script.bytes) && (await k.getCaps()).features.includes('seqProgram'));
    await k.playSequence(w.sequence.text, { stopOnKey: w.sequence.stopOnKey, save });
    return true;
  },
}] };
