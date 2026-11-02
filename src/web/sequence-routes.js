// Play sequence routes: they live in src/features/sequences/ now (the server gets them through the
// registry). sequenceRoutes({ keyboard, httpError }) still hands them out bound, as before.
const { routes } = require('../features');

const sequenceRoutes = (ctx) => routes(ctx, [require('../features/sequences')]);

module.exports = { sequenceRoutes };
