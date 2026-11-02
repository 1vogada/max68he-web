// moved to src/features/calibration/; its packets and methods, as this module gave them before
const f = require('./features/calibration');

module.exports = { ...f.calibrationProtocol, ...f.methods };
