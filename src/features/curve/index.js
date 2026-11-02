'use strict';
// The shared curve (src/vm/curve.js, firmware curve.c): read-only preview for the web Code tab and MCP.
// Nothing here opens the keyboard. kbcode's kb.curve(...) and its translations: ./translate.js.
const C = require('../../vm/curve');

const SHAPES = {
  linear: 't', easeIn: 't^p (p default 2)', easeOut: '1 - (1 - t)^p', easeInOut: 'ease in to the middle, then out',
  smooth: 'smoothstep t^2 (3 - 2t)', sqrt: 'sqrt(t): fast start', power: 't^p, p 0.1..25.5', steps: 'n levels 0 .. 1',
  points: 'a line through 2..16 [x, y] points (0..1)',
};
const MAX_EXPR = 2000;

// a spec, or the text of a kb.curve(...) expression (run in the kbcode sandbox, like lint)
async function specOf(curve) {
  if (typeof curve !== 'string') return curve;
  const t = curve.trim().replace(/;$/, '');
  if (!/^kb\.curve\(/.test(t) || t.length > MAX_EXPR || /[;\n]/.test(t)) throw new Error('curve text is one kb.curve(...) expression, e.g. kb.curve(\'power\', 2.2).range(0, 1500)');
  const r = await require('../../kbcode').check(`console.log(JSON.stringify(${t}))`, { keyboard: null });
  if (r.errors?.length) throw new Error(r.errors[0].message);
  const v = JSON.parse(r.logs?.[0]?.text ?? r.logs?.[0] ?? 'null');
  if (!v || v.$curve === undefined) throw new Error('that is not a kb.curve(...)');
  return v.$curve;
}

// -> { spec, bytes (hex), size, samples [[x, y]], shape [[t, y] 0..1] }
async function preview(curve, n = 64) {
  const spec = await specOf(curve);
  const bytes = C.encode(spec), c = C.decode(bytes).curve;
  const m = Math.max(2, Math.min(256, Number(n) || 64));
  return {
    ok: true, spec: C.toSpec(c), size: bytes.length,
    bytes: Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' '),
    in: [c.in0, c.in1], out: [c.out0, c.out1],
    samples: C.sample(spec, m),
    shape: Array.from({ length: m + 1 }, (_, i) => { const t = Math.round((i * C.ONE) / m); return [i / m, C.shapeQ15(c, t) / C.ONE]; }),
  };
}

const safe = (f) => async (body, { httpError }) => {
  try { return await f(body ?? {}); } catch (e) { throw httpError(400, e.message); }
};

const routes = {
  'GET /api/curve/shapes': async () => ({ shapes: SHAPES, one: C.ONE, maxPoints: C.MAX_POINTS }),
  'POST /api/curve/preview': safe((b) => preview(b.curve, b.samples)),
};

const mcp = ({ z }) => [{
  name: 'preview_curve',
  description: 'Preview a curve (kb.curve in kbcode): what it gives along its input range and its stored size on the keyboard. '
    + 'A curve turns one number into another (key depth -> speed / brightness / colour, time -> ramp). Shapes: linear, easeIn, easeOut, '
    + 'easeInOut (power p, default 2), smooth, sqrt, power (p 0.1..25.5), steps (n levels), points (2..16 [x, y] 0..1); invert; in (from) / out '
    + '(range) whole numbers. Inside kb.onKeyboard: kb.onKeyboard(fn, { curves: { glow: kb.curve(\'easeIn\').from(0, 350).range(0, 255) } }) '
    + 'and curve(\'glow\', depth(k)) (open firmware, script VM 5). Read only: nothing is sent to the keyboard.',
  input: {
    curve: z.union([z.string().max(MAX_EXPR), z.record(z.string(), z.any())]).describe("a kb.curve(...) expression, or { shape, power?, steps?, points?, invert?, in?, out? }"),
    samples: z.number().int().min(2).max(256).optional().describe('points along the input range (64)'),
  },
  raw: true,
  run: async ({ curve, samples }) => {
    try { return { content: [{ type: 'text', text: JSON.stringify(await preview(curve, samples)) }] }; } catch (e) { return { content: [{ type: 'text', text: `error: ${e.message}` }], isError: true }; }
  },
}];

module.exports = { id: 'curve', routes, mcp, preview, specOf, SHAPES,
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
};
