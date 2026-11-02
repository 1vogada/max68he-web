// Switch presets: per Hall-effect switch its travel model (full travel, magnet strength, travel curve)
// and suggested actuation / rapid trigger. Data only: the keyboard holds up to three non-stock models
// at a time (schema block "switchTypes", firmware switches.c), filled from this list, so a new switch
// is a new entry here, no firmware. Sources are cited per entry; `estimates` names every value that is
// a guess (not from a published spec), and the UI / MCP say so.
//
// fullMm      total travel (mm), the published figure where there is one
// spanPct     magnet strength: the sensor reading at the bottom as % of the stock switch's (applies to a
//             key until it is calibrated; calibration measures the real one)
// shape       travel curve, reading (0 rest .. 1 bottom) -> travel: curve.js / curve.c shapes
//             linear | easeIn | easeOut | easeInOut | smooth | sqrt | power; exponent for easeX / power
// defaults    suggested actuation and rapid trigger (mm) when a key gets this switch ("also set")
const PRESETS = [
  {
    id: 'stock', name: 'Stock MAX68HE switch', maker: 'Attack Shark (stock)',
    fullMm: 3.5, spanPct: 100, shape: 'linear', exponent: 2,
    defaults: { actuation: 0.5, rtPress: 0.06, rtRelease: 0.15 },
    estimates: ['fullMm'],
    sources: ['firmware/profiles/2755.toml: full_travel_cmm 350 (estimate; the stock app caps actuation at 3.4 mm, real travel not published)'],
    note: 'The travel the open firmware has always computed; type 0 on the keyboard, needs no slot.',
  },
  {
    id: 'stock-vendor-curve', name: 'Stock switch, vendor curve (experimental)', maker: 'Attack Shark (stock)',
    fullMm: 3.5, spanPct: 100, shape: 'sqrt', exponent: 2,
    defaults: { actuation: 0.5, rtPress: 0.06, rtRelease: 0.15 },
    estimates: ['fullMm', 'shape'],
    sources: ['X68MAX.md "Stock image: what\'s in it": the stock firmware keeps five 2,048-entry reading-to-travel tables; '
      + 'their shape is close to a square root (half the reading = 0.74 of the travel, sqrt gives 0.71)'],
    note: 'Same switch, but the reading bends into travel the way the vendor firmware\'s tables do. Try it if mid-travel '
      + 'actuation points feel too deep; compare with the Analog view.',
  },
  {
    id: 'gateron-jade-pro', name: 'Gateron Magnetic Jade Pro (KS-20)', maker: 'Gateron',
    fullMm: 3.5, spanPct: 100, shape: 'linear', exponent: 2,
    defaults: { actuation: 1.0, rtPress: 0.15, rtRelease: 0.15 },
    estimates: ['spanPct', 'shape', 'defaults'],
    sources: ['Gateron spec: total travel 3.5 +-0.1 mm, magnetic flux 120 +-8 Gs at rest, 700 +-80 Gs at the bottom '
      + '(gateron.com "Gateron magnetic switches series"; hator.com Jade Pro set)'],
    note: 'Same travel as the stock switch; the magnet differs, so calibrate after fitting them.',
  },
  {
    id: 'gateron-ks20-orange', name: 'Gateron KS-20 Dual-Rail Magnetic Orange', maker: 'Gateron',
    fullMm: 4.1, spanPct: 100, shape: 'linear', exponent: 2,
    defaults: { actuation: 1.2, rtPress: 0.15, rtRelease: 0.15 },
    estimates: ['spanPct', 'shape', 'defaults'],
    sources: ['total travel 4.1 +-0.2 mm, 30 gf actuation / 50 gf bottom-out (keeb-finder.com, lumekeebs.com Jade vs KS-20 Orange)'],
    note: 'Longer than the stock switch: with this type 4.1 mm deep reads 4.1 mm instead of 3.5.',
  },
  {
    id: 'wooting-lekker-l60-v2', name: 'Wooting Lekker L60 V2', maker: 'Wooting',
    fullMm: 4.0, spanPct: 100, shape: 'linear', exponent: 2,
    defaults: { actuation: 1.5, rtPress: 0.15, rtRelease: 0.15 },
    estimates: ['spanPct', 'shape', 'defaults'],
    sources: ['total travel 4.0 mm, 40 gf actuation / 60 gf bottom-out, actuation 0.1..4.0 mm '
      + '(rtings.com Wooting 60HE v2 test, techpowerup.com Wooting Two HE review, deskthority.net wiki "Wooting Lekker")'],
    note: 'Wooting\'s own boards read these with their own sensor curve; here the reading is taken as linear until measured.',
  },
];

const SHAPES = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'smooth', 'sqrt', 'power'];
const LIMITS = { fullMm: [1, 6], spanPct: [40, 250], exponent: [0.1, 25.5] };

const byId = Object.fromEntries(PRESETS.map((p) => [p.id, p]));
const model = (p) => ({ fullMm: p.fullMm, spanPct: p.spanPct, shape: p.shape, exponent: p.exponent });
// the stored form of a model, for comparing (the keyboard keeps 0.01 mm, whole %, exponent tenths)
const wire = (m) => [Math.round(m.fullMm * 100), Math.round(m.spanPct), SHAPES.indexOf(m.shape),
  ['easeIn', 'easeOut', 'easeInOut', 'power'].includes(m.shape) ? Math.round(m.exponent * 10) : 20];
const sameModel = (a, b) => JSON.stringify(wire(a)) === JSON.stringify(wire(b));
// the preset a model stored in a type slot is (the first that matches, never 'stock': type 0 is the stock
// switch, so a slot holding the same numbers is a switch with the same travel, e.g. the Jade Pro), or null
const presetOf = (m) => PRESETS.find((p) => p.id !== 'stock' && sameModel(p, m)) ?? null;

module.exports = { PRESETS, SHAPES, LIMITS, byId, model, wire, sameModel, presetOf };
