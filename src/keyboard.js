// High-level API for the Attack Shark MAX68HE (ROYUAN gen2, board 2755), and the
// X82HE Pro (board 2356) on its stock firmware, which speaks the same protocol.
// Everything a UI or script needs; no printing, no process exits.
const { Transport, findSettingsPath, openInputNodes } = require('./hid');
const P = require('./protocol');
const { command } = require('./base/command');
const lock = require('./lock');
const models = require('./models');

const BOARD_ID = models.DEFAULT.boardId;

class Keyboard {
  constructor(transport, model = models.DEFAULT) {
    this.model = model;
    this.t = transport ?? new Transport(findSettingsPath(model.pid));
    this.info = null;
  }

  // Takes the cross-process lock first (lock.js): one program at a time per keyboard.
  // key picks the model (models.pick: else MAX68HE_KEYBOARD, else the first plugged in).
  static async open({ key } = {}) {
    const model = models.pick(key);
    lock.acquire(lock.fileFor(model.key));
    try {
      const kb = new Keyboard(undefined, model);
      try {
        await kb.identify();
      } catch (e) {
        kb.close();
        throw e;
      }
      return kb;
    } catch (e) {
      lock.release();
      throw e;
    }
  }

  async identify() {
    const r = await this.t.query(command('identify').packet());
    // The id is 16 bits (stock replies c3 0a); bytes 3.. carry open-firmware diagnostics.
    const boardId = r[1] | (r[2] << 8);
    const revision = (r[8] << 8) | r[7];
    const m = this.model;
    if (boardId !== m.boardId) {
      throw new Error(`board id ${boardId} is not the ${m.name} (${m.boardId}); refusing to continue`);
    }
    // Stock firmware leaves bytes 3..6 zero; the open fun60-derived firmware puts its
    // boot stage and a running loop counter there. Only the MAX68HE has that firmware,
    // so no open-firmware packet ever goes to another board.
    const custom = m.openFirmware && r.slice(3, 7).some((b) => b !== 0);
    this.info = { boardId, revision, firmware: revision.toString(16), unitMm: P.unitMm(revision), custom,
      model: m.key, modelName: m.name };
    return this.info;
  }

  // ---- live travel -------------------------------------------------------

  // Calls onTravel({ slot, mm }) as keys move; 0 mm on release. Cable only.
  // A key held still sends nothing. Returns a stop function.
  async startTravel(onTravel) {
    if (this.travelNodes) throw new Error('travel stream already running');
    const u = this.info.unitMm;
    this.travelNodes = openInputNodes(this.model.pid);
    for (const node of this.travelNodes) {
      node.on('data', (data) => {
        const t = P.parseTravel(Array.from(data));
        if (t) onTravel({ slot: t.slot, mm: P.wireToMm(t.counts, u) });
      });
      node.on('error', () => {});
    }
    await this.t.send(command('travelStream').packet({ on: 1 }));
    return () => this.stopTravel();
  }

  async stopTravel() {
    if (!this.travelNodes) return;
    const nodes = this.travelNodes;
    this.travelNodes = null;
    try {
      await this.t.send(command('travelStream').packet({ on: 0 }));
    } finally {
      nodes.forEach((n) => { try { n.close(); } catch { /* already closed */ } });
    }
  }

  close() {
    if (this.travelNodes) {
      this.travelNodes.forEach((n) => { try { n.close(); } catch { /* already closed */ } });
      this.travelNodes = null;
      // fire and forget (WebHID answers with a promise: a rejection there is ignored too)
      try { Promise.resolve(this.t.dev.sendFeatureReport([0, ...command('travelStream').packet({ on: 0 })])).catch(() => {}); } catch { /* gone */ }
    }
    try { this.t.close(); } finally { lock.release(); }
  }
}

require('./features').mixin(Keyboard.prototype);   // feature folders (src/features/): their methods

module.exports = { Keyboard, BOARD_ID };
