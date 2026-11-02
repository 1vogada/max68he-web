// Features of the open (fun60-derived) firmware. Every method refuses unless
// identify() saw that firmware, so nothing here ever reaches stock firmware.
// The Keyboard methods of src/features/host/ (the registry mixes them in).
const P = require('../../protocol');
const { openInputNodes } = require('../../hid');
const { PagedTable } = require('../../base/paged-table');
const { SettingsBlock } = require('../../base/settings-block');
const schema = require('../../schema');

const snapshot = new PagedTable(schema.table('snapshot'));   // every key's depth, 28 per request
// the request; P.parseCaps reads the reply (the memory group's codec is for decode() / the schema forms)
const capsBlock = new SettingsBlock(schema.block('caps'), { memory: { decode: (b, r) => P.parseCaps(r).memory ?? null } });

module.exports = {
  _requireCustom() {
    if (!this.info?.custom) throw Object.assign(new Error('needs the open firmware (stock firmware detected)'), { status: 400 });
  },

  // ---- per-key software control (host_api.h) ------------------------------

  async getCaps() {
    this._requireCustom();
    return P.parseCaps(await this.t.query(capsBlock.getPacket()));
  },

  // flash / RAM use of the running firmware (P.parseMemory), or null if it does not report it
  async memoryUsage() {
    return (await this.getCaps()).memory ?? null;
  },

  // Software takes over these keys: they stop typing and report events instead.
  async claimKeys(slots) {
    this._requireCustom();
    const claim = new Array(P.SLOTS).fill(0);
    slots.forEach((s) => { if (Number.isInteger(s) && s >= 0 && s < P.SLOTS) claim[s] = 1; });
    for (const pkt of P.claimPackets(claim)) await this.t.query(pkt);
  },

  async releaseKeys() {
    this._requireCustom();
    await this.t.query(P.releaseAllPacket());
  },

  // Calls onEvent({ slot, down }) for claimed keys. Uses the same input
  // collection as the travel stream. Returns a stop function.
  watchKeyEvents(onEvent) {
    this._requireCustom();
    const nodes = openInputNodes();
    for (const node of nodes) {
      node.on('data', (data) => { const e = P.parseKeyEvent(Array.from(data)); if (e) onEvent(e); });
      node.on('error', () => {});
    }
    return () => nodes.forEach((n) => { try { n.close(); } catch { /* closed */ } });
  },

  // Hold keys down from software; repeat within 2 s to keep them held.
  async injectKeys(modifiers = 0, usages = []) {
    this._requireCustom();
    await this.t.send(P.injectPacket(modifiers, usages));
  },

  // Every key's depth in mm right now (no stream needed).
  async snapshotDepth() {
    this._requireCustom();
    const caps = await this.getCaps();
    return snapshot.readRecords(this.t, {}, { count: caps.keys, unit: this.info.unitMm });
  },
};
