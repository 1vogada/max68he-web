// Advanced keys (every board): snap tap, mod-tap, toggle, DKS (and multi-level DKS on the open firmware).
// Built on the per-key columns (kind in the mode column) and the schema tables 'dksActions' / 'dksLevels'
// (protocol.js); the Keyboard methods are methods.js. Frozen front ends: POST /api/advanced/list | dks | set;
// MCP get_advanced_keys, set_advanced_key; CLI advanced, snap, modtap, toggle, plain.
const { defineFeature } = require('../../base/feature');
const P = require('./protocol');
const { parseKey } = require('../../keys');
const { MAX_ACTUATION_MM } = require('../../limits');
const { keyValue } = require('../../web/validate');

// POST /api/advanced/set body -> the write
async function restSet(k, body, { httpError, intIn }) {
  const slot = intIn(body.slot, 0, 127, 'slot');
  switch (body.type) {
    case 'clear': return k.clearAdvanced(slot);
    case 'snap': return k.setSnap(slot, intIn(body.partner, 0, 127, 'partner'));
    case 'modtap': return k.setModTap(slot, keyValue(body.hold), keyValue(body.tap), intIn(body.holdMs ?? 200, 10, 2550, 'holdMs'));
    case 'toggle': return k.setToggle(slot, keyValue(body.key), Boolean(body.repeat));
    case 'dks': {
      if (Array.isArray(body.levels)) {   // multi-level DKS (open firmware 'dksLevels')
        const levels = body.levels.map((l) => ({ depthMm: Number(l?.depthMm), actions: Array.isArray(l?.actions) ? l.actions : [] }));
        const gapMm = body.gapMm === undefined ? 0.1 : Number(body.gapMm);
        return k.setDksLevels(slot, { keys: Array.isArray(body.keys) ? body.keys.map(String) : [], levels, gapMm });
      }
      if (!Array.isArray(body.bindings) || !body.bindings.length || body.bindings.length > 4) throw httpError(400, '1..4 bindings');
      const bindings = body.bindings.map((b) => {
        if (!Array.isArray(b.cells) || b.cells.length !== 4 || b.cells.some((c) => ![0, 1, 2, 3].includes(c))) throw httpError(400, 'cells are four values 0..3');
        return { key: keyValue(b.key), cells: b.cells };
      });
      const first = Number(body.firstPointMm);
      const second = Number(body.secondPointMm);
      if (!(first >= 0.1 && second <= MAX_ACTUATION_MM && first < second)) throw httpError(400, `points: 0.1 <= first < second <= ${MAX_ACTUATION_MM} mm`);
      return k.setDks(slot, { firstPointMm: first, secondPointMm: second, bindings });
    }
    default: throw httpError(400, 'type is clear, snap, modtap, toggle or dks');
  }
}

module.exports = defineFeature({
  id: 'advanced',
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
  protocol: P,
  methods: require('./methods'),
  routes: {
    'POST /api/advanced/list': async (body, { keyboard }) => ({ keys: await (await keyboard()).getAdvancedKeys() }),
    'POST /api/advanced/dks': async (body, { keyboard, intIn }) => (await keyboard()).getDks(intIn(body.slot, 0, 127, 'slot')),
    'POST /api/advanced/set': async (body, ctx) => {
      const k = await ctx.keyboard();
      await restSet(k, body, ctx);
      return { keys: await k.getAdvancedKeys(), state: await ctx.state() };
    },
  },
  mcp: ({ z, WRITE_NOTE, resolveSlot }) => {
    const keyArg = z.union([z.string(), z.number().int()]);
    const cell = z.number().int().min(0).max(3);
    const action = z.enum(P.DKS_ACTIONS).default('none');
    return [{
      name: 'get_advanced_keys',
      description: 'Keys using snap tap, mod-tap, toggle or dynamic keystroke (DKS), with their settings.',
      run: (k) => k.getAdvancedKeys(),
    }, {
      name: 'set_advanced_key',
      description: 'Make a key a snap tap / mod-tap / toggle / DKS key, or "clear" it back to plain. '
        + 'snap: needs partner (pressing one releases the other). modtap: hold, tap, holdMs. toggle: key, repeat. '
        + 'dks: firstPointMm < secondPointMm and 1-4 bindings {key, cells:[press past first, press past second, '
        + 'release past second, release past first]} with 0 none, 1 tap, 2 press until next event, 3 hold until full release. '
        + 'Multi-level DKS (open firmware with DKS levels, preferred there): dksKeys (up to 4 key names) and levels '
        + '(1-8, each deeper than the last, depthMm 0.05-5) with per bound key {down, up} actions: none, tap, press '
        + '(until the next event), hold (until fully up), release; gapMm (default 0.1) is how far above a level it counts as left. '
        + WRITE_NOTE,
      input: {
        key: keyArg,
        type: z.enum(['clear', 'snap', 'modtap', 'toggle', 'dks']),
        partner: keyArg.optional(),
        hold: z.string().optional(),
        tap: z.string().optional(),
        holdMs: z.number().int().min(10).max(2550).optional(),
        toggleKey: z.string().optional(),
        repeat: z.boolean().optional(),
        firstPointMm: z.number().min(0.1).max(MAX_ACTUATION_MM - 0.1).optional(),
        secondPointMm: z.number().min(0.2).max(MAX_ACTUATION_MM).optional().describe('the key actuation point'),
        bindings: z.array(z.object({ key: z.string(), cells: z.array(cell).length(4) })).min(1).max(4).optional(),
        dksKeys: z.array(z.string()).min(1).max(4).optional(),
        levels: z.array(z.object({
          depthMm: z.number().min(P.DKS_MIN_MM).max(P.DKS_MAX_MM),
          actions: z.array(z.object({ down: action, up: action })).max(4),
        })).min(1).max(P.DKS_MAX_LEVELS).optional(),
        gapMm: z.number().min(0).max(1).optional(),
      },
      run: async (k, a) => {
        const slot = await resolveSlot(k, a.key);
        const need = (v, name) => { if (v === undefined) throw new Error(`${a.type} needs ${name}`); return v; };
        if (a.type === 'clear') await k.clearAdvanced(slot);
        else if (a.type === 'snap') await k.setSnap(slot, await resolveSlot(k, need(a.partner, 'partner')));
        else if (a.type === 'modtap') await k.setModTap(slot, parseKey(need(a.hold, 'hold')), parseKey(need(a.tap, 'tap')), a.holdMs ?? 200);
        else if (a.type === 'toggle') await k.setToggle(slot, parseKey(need(a.toggleKey, 'toggleKey')), Boolean(a.repeat));
        else if (a.levels) {
          await k.setDksLevels(slot, { keys: need(a.dksKeys, 'dksKeys'), levels: a.levels, gapMm: a.gapMm ?? 0.1 });
        } else {
          await k.setDks(slot, {
            firstPointMm: need(a.firstPointMm, 'firstPointMm'),
            secondPointMm: need(a.secondPointMm, 'secondPointMm'),
            bindings: need(a.bindings, 'bindings').map((b) => ({ key: parseKey(b.key), cells: b.cells })),
          });
        }
        return (await k.getAdvancedKeys()).find((x) => x.slot === slot) ?? { slot, kind: 'normal' };
      },
    }];
  },
  cli: [{
    name: 'advanced',
    help: '  advanced                     keys using snap tap, mod-tap, toggle or DKS',
    run: async (kb, rest, f, { out }) => out(await kb.getAdvancedKeys(), (ks) => (ks.length ? ks.forEach((k) => console.log(JSON.stringify(k))) : console.log('none'))),
  }, {
    name: 'snap',
    help: '  snap <key> <key>             snap tap (SOCD) between two keys',
    run: async (kb, rest, f, { resolveSlot }) => {
      await kb.setSnap(await resolveSlot(rest[0]), await resolveSlot(rest[1]));
      return console.log(`snap tap: ${rest[0]} + ${rest[1]}`);
    },
  }, {
    name: 'modtap',
    help: '  modtap <key> <hold> <tap> [--ms 200]',
    run: async (kb, rest, f, { num, resolveSlot }) => {
      await kb.setModTap(await resolveSlot(rest[0]), parseKey(rest[1]), parseKey(rest[2]), f.ms ? num(f.ms, 'ms') : 200);
      return console.log(`${rest[0]}: hold ${rest[1]}, tap ${rest[2]}`);
    },
  }, {
    name: 'toggle',
    help: '  toggle <key> [--repeat]',
    run: async (kb, rest, f, { resolveSlot }) => {
      await kb.setToggle(await resolveSlot(rest[0]), parseKey(rest[0]), Boolean(f.repeat));
      return console.log(`${rest[0]} toggles`);
    },
  }, {
    name: 'plain',
    help: '  plain <key>                  remove snap/mod-tap/toggle/DKS from a key',
    run: async (kb, rest, f, { resolveSlot }) => {
      await kb.clearAdvanced(await resolveSlot(rest[0]));
      return console.log(`${rest[0]} is a plain key`);
    },
  }],
});
