// PerKeyColumns: the per-key columns of the schema (src/schema/stock.json 'perKey' + 'perKeyTransport',
// the magnetic-switch settings: one value per slot) as code. It builds the read pages and the bulk /
// single-slot writes, converts mm <-> wire counts with the board's unit and the column's clamp, decodes
// the mode column's bits, and reads / diffs whole per-slot rows.
const { checkSlot, SLOTS } = require('../protocol/core');
const { Command } = require('./command');

const wireToMm = (wire, unit) => Math.round(wire * unit * 1000) / 1000;

class PerKeyColumns {
  // columns: schema perKey entries; transport: schema perKeyTransport
  constructor(columns, transport = {}) {
    this.columns = columns;
    this.transport = transport;
    this.byId = Object.fromEntries(columns.map((c) => [c.id, c]));
    this.byColumn = Object.fromEntries(columns.map((c) => [c.column, c]));
    this.wide = new Set(columns.filter((c) => c.type === 'u16').map((c) => c.column));   // u16 columns; the rest are u8
    // the requests: the transport's templates ('$column', '$page', '$slot', '$last')
    const req = (bytes) => new Command({ id: 'perKey', frame: transport.frame ?? 'bit7', bytes });
    this.req = { read: req(transport.read), write: req(transport.write), writeOne: req(transport.writeOne) };
  }

  col(idOrColumn) {
    const c = typeof idOrColumn === 'number' ? this.byColumn[idOrColumn] : this.byId[idOrColumn];
    if (!c) throw new Error(`no per-key column ${idOrColumn}`);
    return c;
  }

  // mm -> wire counts: clamped into the column's min..max (the firmware clamps anyway), then to u16
  toWire(idOrColumn, mm, unit) {
    if (!Number.isFinite(mm)) throw new Error(`not a number: ${mm}`);
    const c = this.byColumn[idOrColumn] ?? this.byId[idOrColumn];
    let v = mm;
    if (c && c.min !== undefined) v = Math.min(Math.max(mm, c.min), c.max);
    return Math.min(Math.max(Math.round(v / unit), 0), 0xffff);
  }

  fromWire(wire, unit) { return wireToMm(wire, unit); }

  // read pages for a column (raw 64-byte pages: 4 for u16 columns, 2 for u8)
  readPackets(idOrColumn) {
    const column = typeof idOrColumn === 'number' ? idOrColumn : this.col(idOrColumn).column;
    return Array.from({ length: this.wide.has(column) ? 4 : 2 }, (_, page) => this.req.read.packet({ column, page }));
  }

  async read(t, idOrColumn) {
    const column = typeof idOrColumn === 'number' ? idOrColumn : this.col(idOrColumn).column;
    const wide = this.wide.has(column);
    const bytes = [];
    for (const pkt of this.readPackets(column)) bytes.push(...await t.queryPage(pkt));
    return Array.from({ length: SLOTS }, (_, s) => (wide ? bytes[s * 2] | (bytes[s * 2 + 1] << 8) : bytes[s]));
  }

  // one slot's value, in place; last = the final packet of the batch
  setOne(column, slot, value, last) {
    checkSlot(slot);
    return this.req.writeOne.packet({ column, slot, last: last ? 1 : 0 }, this.wide.has(column) ? [value & 0xff, (value >> 8) & 0xff] : [value & 0xff]);
  }

  // a whole column in bulk pages: 28 u16 or 56 u8 per page, last on the final page
  setAll(column, values, last) {
    if (values.length !== SLOTS) throw new Error(`need ${SLOTS} values`);
    const bytes = [];
    for (const v of values) {
      bytes.push(v & 0xff);
      if (this.wide.has(column)) bytes.push((v >> 8) & 0xff);
    }
    const pages = [];
    for (let off = 0, page = 0; off < bytes.length; off += 56, page++) {
      const final = off + 56 >= bytes.length;
      pages.push(this.req.write.packet({ column, page, last: last && final ? 1 : 0 }, bytes.slice(off, off + 56)));
    }
    return pages;
  }

  // the columns that are in the per-slot JSON, in schema order
  jsonColumns() { return this.columns.filter((c) => c.json !== false); }

  // every slot's row: { slot, <mm columns>, <mode bits> }; mode bits with one bit are booleans
  async readRows(t, unit) {
    const raw = {};
    for (const c of this.jsonColumns()) raw[c.id] = await this.read(t, c.column);
    return Array.from({ length: SLOTS }, (_, slot) => {
      const row = { slot };
      for (const c of this.jsonColumns()) {
        const v = raw[c.id][slot];
        if (c.bits) {
          for (const [name, mask] of Object.entries(c.bits)) row[name] = (mask & (mask - 1)) ? v & mask : (v & mask) !== 0;
        } else row[c.id] = c.scale === 'unitMm' ? wireToMm(v, unit) : v;
      }
      return row;
    });
  }

  // slots whose rows differ
  diff(a, b) {
    const out = [];
    for (let s = 0; s < Math.max(a.length, b.length); s++) if (JSON.stringify(a[s]) !== JSON.stringify(b[s])) out.push(s);
    return out;
  }

  // descriptions for kbcode / UI forms
  describe() {
    return this.jsonColumns().map(({ id, column, type, unit, min, max, bits, help }) => ({ id, column, type, unit, min, max, bits, help }));
  }
}

module.exports = { PerKeyColumns, wireToMm };
