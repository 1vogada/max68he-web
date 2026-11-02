// The open firmware's host API basics: CAPS (what the build offers, memory use), software-claimed keys and
// their events, injected key presses, a depth snapshot. Methods in methods.js (each refuses on stock
// firmware). Frozen front ends: MCP get_capabilities, claim_keys, inject_keys, get_key_depths.
const { defineFeature } = require('../../base/feature');
const { parseKey } = require('../../keys');

module.exports = defineFeature({
  id: 'host',
  methods: require('./methods'),
  mcp: ({ z, OPEN_FW }) => [{
    name: 'get_capabilities',
    description: 'What the keyboard firmware supports: stock or open firmware, and for the open firmware the per-key API version, key/LED counts and features. ' + OPEN_FW,
    run: async (k) => (k.info.custom ? { firmware: 'open', ...(await k.getCaps()) } : { firmware: 'stock' }),
  }, {
    name: 'claim_keys',
    description: 'Software takes over keys: they stop typing and report press/release events instead (empty list releases all). ' + OPEN_FW,
    input: { keys: z.array(z.union([z.string(), z.number().int()])).describe('key names or slots; [] releases every claimed key') },
    run: async (k, { keys }) => {
      if (!keys.length) { await k.releaseKeys(); return { claimed: [] }; }
      const slots = await k.resolveSlots(keys);
      await k.claimKeys(slots);
      return { claimed: slots };
    },
  }, {
    name: 'inject_keys',
    description: 'Press keys from software (they stay down ~2 s unless refreshed; empty releases). Modifiers bits: 1 LCtrl, 2 LShift, 4 LAlt, 8 LWin. ' + OPEN_FW,
    input: { keys: z.array(z.string()).max(6), modifiers: z.number().int().min(0).max(255).optional() },
    run: async (k, { keys, modifiers = 0 }) => {
      const usages = keys.map((n) => { const v = parseKey(n); if (v[0] !== 0 || v[1] !== 0) throw new Error(`${n} is not a plain key`); return v[2]; });
      await k.injectKeys(modifiers, usages);
      return { pressed: keys, modifiers };
    },
  }, {
    name: 'get_key_depths',
    description: 'Current press depth (mm) of every key, from one snapshot. ' + OPEN_FW,
    run: async (k) => {
      const depth = await k.snapshotDepth();
      const names = Object.fromEntries((await k.listKeys()).map((x) => [x.slot, x.name]));
      return depth.map((mm, slot) => ({ slot, key: names[slot] ?? null, mm })).filter((d) => d.mm > 0 || d.key);
    },
  }],
});
