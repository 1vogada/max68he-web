// Keyboard options (every board): WASD / arrow swap, accidental-touch protection, rapid-trigger
// stability. Built on the schema block 'options'; the frozen front ends are small adapters over it:
// REST POST /api/options/get|set (booleans coerced, as before), MCP get_options / set_options,
// CLI options [--wasd on|off] [--protect on|off] [--rt-stability 0-125]. Generated: /api/settings/options.
const { defineFeature } = require('../../base/feature');
const P = require('./protocol');

const { block } = P;

const FIELDS = ['wasdSwap', 'antiMistouch', 'rtStability'];   // what a write may change (fnIndex goes back as read)
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));

const methods = {
  async getOptions() {
    return block.read(this.t);
  },
  async setOptions(changes) {
    await block.write(this.t, { ...(await this.getOptions()), ...changes });
    return this.getOptions();
  },
};

module.exports = defineFeature({
  id: 'options',
  kbcode: { calls: require('./kbcode').calls },   // its kb.* calls (the kbcode engine: src/kbcode-core.js)
  protocol: P,
  methods,
  settings: [{ block, get: (k) => k.getOptions(), set: (k, c) => k.setOptions(c), mcp: false, cli: false }],
  routes: {
    'POST /api/options/get': async (body, { keyboard }) => (await keyboard()).getOptions(),
    'POST /api/options/set': async (body, { keyboard, httpError }) => {
      const asked = pick(body, FIELDS);
      for (const k of ['antiMistouch', 'wasdSwap']) if (k in asked) asked[k] = Boolean(asked[k]);
      const c = block.check(asked, httpError);
      if (!Object.keys(c).length) throw httpError(400, 'nothing to change');
      return (await keyboard()).setOptions(c);
    },
  },
  mcp: ({ z }) => {
    const shape = block.zod(z);
    return [{
      name: 'get_options',
      description: 'Keyboard options: WASD/arrow swap, accidental-touch protection, rapid-trigger stability.',
      run: (k) => k.getOptions(),
    }, {
      name: 'set_options',
      description: 'Change keyboard options; unspecified ones keep their value.',
      input: pick(shape, FIELDS),
      run: async (k, changes) => k.setOptions(changes),
    }];
  },
  cli: [{
    name: 'options',
    help: '  options [--wasd on|off] [--protect on|off] [--rt-stability 0-125]',
    run: async (kb, rest, f) => {
      const changes = block.parseFlags(f, { wasdSwap: 'wasd', antiMistouch: 'protect', fnIndex: '-' });
      return console.log(Object.keys(changes).length ? await kb.setOptions(changes) : await kb.getOptions());
    },
  }],
});
