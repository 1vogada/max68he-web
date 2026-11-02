// Request validation for the web API: turns JSON bodies into library arguments
// and refuses bad input with httpError(400) before anything reaches the keyboard.
const P = require('../protocol');
const { parseKey } = require('../keys');

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

const intIn = (v, lo, hi, name) => {
  if (!Number.isInteger(v) || v < lo || v > hi) throw httpError(400, `${name} must be ${lo}..${hi}`);
  return v;
};

// A key name or raw:xxxxxxxx, checked like any key write (macro / text index in range).
function keyValue(text) {
  try {
    const v = parseKey(String(text ?? ''));
    P.checkValue(v);
    return v;
  } catch (e) {
    throw httpError(400, e.message);
  }
}

module.exports = { httpError, intIn, keyValue };
