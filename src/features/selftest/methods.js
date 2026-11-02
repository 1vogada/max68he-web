// TEMPORARY self-test tool on the open firmware (0xFE 18, caps 'selfTest'): simulate key depth, read back
// what the keyboard sent. Mixed into Keyboard.prototype. It never writes a setting: depths are RAM only
// and clear themselves 10 s after the last request.
const P = require('./protocol');

const err = (msg) => Object.assign(new Error(msg), { status: 400 });

module.exports = {
  async _selfTestQuery(pkt) {
    if (!this._selfTestOk) {               // checked once per connection
      this._requireCustom();
      const { features } = await this.getCaps();
      if (!features.includes('selfTest')) throw err('The self-test needs the open firmware built with the test tool (feature "selfTest", branch combined)');
      this._selfTestOk = true;
    }
    const r = await this.t.query(pkt);
    if (!P.selfTestMarked(r)) throw err('the keyboard did not answer the self-test request (no marker)');
    if (r[6]) throw err('the keyboard refused the self-test request');
    return r;
  },
  // keys: [{ slot, mm | null }]; ms: how long (0 = until cleared, or 10 s without a request)
  async selfTestSet(keys, ms = 0) {
    for (let i = 0; i < keys.length; i += P.SELFTEST.SET_MAX) await this._selfTestQuery(P.selfTestSetPacket(keys.slice(i, i + P.SELFTEST.SET_MAX), ms));
  },
  async selfTestClear() { await this._selfTestQuery(P.selfTestPacket(P.SELFTEST.CLEAR)); },
  async selfTestReset() { await this._selfTestQuery(P.selfTestPacket(P.SELFTEST.RESET)); },
  async selfTestRead() { return P.parseSelfTestRead(await this._selfTestQuery(P.selfTestPacket(P.SELFTEST.READ))); },
  async selfTestKeys(seen = false) { return P.parseSelfTestKeys(await this._selfTestQuery(P.selfTestPacket(seen ? P.SELFTEST.SEEN : P.SELFTEST.KEYS))); },
  async selfTestLed(slot) { return P.parseSelfTestLed(await this._selfTestQuery(P.selfTestLedPacket(slot))); },
};
