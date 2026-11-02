// GET /api/schema: the merged keyboard schema (src/schema plus what features add) and what the
// connected board offers: its CAPS features (null without a keyboard or on stock firmware: []) and,
// per block / table, whether it is available there. The web version builds settings forms from it
// (POST /api/settings/<id> writes one).
const available = (def, custom, features) => (def.frame === 'host' || def.needs ? Boolean(custom) && (!def.needs || features.includes(def.needs)) : true);

module.exports = {
  id: 'schema',
  routes: {
    'GET /api/schema': async (body, { keyboard }) => {
      const s = require('../index').schemaOf();
      let board = null;
      try {
        const k = await keyboard();
        const features = k.info.custom ? (await k.getCaps()).features : [];
        board = { model: k.info.model ?? null, custom: Boolean(k.info.custom), features };
      } catch (e) {
        if (e.status === 503) throw e;             // being flashed
        board = { error: e.message };
      }
      const can = (def) => (board?.features ? available(def, board.custom, board.features) : null);
      return {
        ...s,
        board,
        available: {
          blocks: Object.fromEntries(s.blocks.map((b) => [b.id, can(b)])),
          tables: Object.fromEntries(s.tables.map((t) => [t.id, can(t)])),
        },
      };
    },
  },
};
