// kbcode part: kb.curve(shape, p?) -> a curve value ({ $curve: spec } in the recorded ops); before any other
// part looks at the ops, each { $curve } is translated into the option of the place that takes it
// (./translate.js). Engine: src/kbcode-core.js.
const CT = require('./translate');

module.exports = { calls: [{
  name: 'curve',
  sections: [],
  api: function (H) {
    function curveOf(spec) {
      const c = H.freeze({
        from: (a, b) => curveOf({ ...spec, in: [H.clone(a), H.clone(b)] }),
        range: (a, b) => curveOf({ ...spec, out: [H.clone(a), H.clone(b)] }),
        invert: (on = true) => curveOf({ ...spec, invert: Boolean(on) }),
        toJSON: () => ({ $curve: spec }),
      });
      return H.ref(c, (depth) => ({ $curve: H.clone(spec, depth + 1) }));
    }
    return {
      kb: {
        // one number -> another: kb.curve('easeIn'), kb.curve('power', 2.2).range(0, 1500), kb.curve({ points })
        curve(shape, p) {
          const s = typeof shape === 'string' ? { shape } : H.clone(shape) ?? {};
          if (p !== undefined) s[s.shape === 'steps' ? 'steps' : 'power'] = H.clone(p);
          return curveOf(s);
        },
      },
    };
  },
  plan: (x) => ({ prepare(list) { CT.translateOps(list, x.err); } }),
  order: { plan: 0 },
}] };
