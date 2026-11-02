// PagedTable: one paged table of the schema (src/schema/*.json 'tables') as code. From the table's
// request templates it builds every page's packet, reads a record page by page (checks the refusal
// byte, takes the used length), writes it page by page, and diffs records. A feature supplies only the
// record codec: { decode(bytes, len, def) -> value, encode(value, def) -> bytes | { bytes, len } }.
// Templates: numbers are bytes; '$name' takes params[name] ('$page' the page, '$len' the used length).
// CRC: no table has one on the wire today (def.crc null); one that adds it gets it here, once.
const { checksum, FORBIDDEN, wireToMm } = require('../protocol/core');
const { readInt } = require('./settings-block');

const userError = (msg) => Object.assign(new Error(msg), { status: 400 });

class PagedTable {
  constructor(def, codec = {}) {
    this.def = def;
    this.id = def.id;
    this.codec = codec;
  }

  get pages() { return this.def.pages ?? 1; }
  get pageBytes() { return this.def.page ?? 56; }

  // refuses an index outside def.index (the hand-written message where there was one)
  checkIndex(i) {
    const x = this.def.index;
    if (x && !(Number.isInteger(i) && i >= x.min && i <= x.max)) throw new Error(x.error ?? `${x.name} is ${x.min}..${x.max}`);
    return i;
  }

  // one request from a template: header up to byte 6, checksum at 7, data from def.writeData ?? def.data
  packet(template, params = {}, data = []) {
    const buf = new Array(64).fill(0);
    template.forEach((b, i) => {
      const v = typeof b === 'string' ? this.param(b.slice(1), params) : b;
      if (typeof b === 'string' && v === undefined) throw new Error(`table ${this.id}: no value for ${b}`);
      buf[i] = v & 0xff;
    });
    if (this.def.frame !== 'host' && FORBIDDEN.has(buf[0])) throw new Error(`opcode 0x${buf[0].toString(16)} is refused`);
    buf[7] = checksum(buf, 7);
    data.forEach((b, i) => { buf[(this.def.writeData ?? this.def.data ?? 8) + i] = b & 0xff; });
    return buf;
  }

  // a template parameter's byte: a named value ($os: 'mac') is its index in def.params[name].values
  param(name, params) {
    const p = this.def.params?.[name], v = params[name];
    if (!p?.values) return v;
    const i = p.values.indexOf(v);
    if (i < 0) throw new Error(p.error ?? `${name} is ${p.values.join(', ')}`);
    return i;
  }

  // one record written in place (def.writeOne, the value at def.writeData)
  writeOnePacket(params, value) {
    const bytes = this.codec.encodeOne ? this.codec.encodeOne(value, this.def) : value;
    const buf = this.packet(this.def.writeOne, params);
    bytes.forEach((b, i) => { buf[(this.def.writeData ?? 8) + i] = b & 0xff; });
    return buf;
  }

  readPackets(params) {
    return Array.from({ length: this.pages }, (_, page) => this.packet(this.def.read, { ...params, page }));
  }

  // value -> the write pages (every page is sent, like the hand-written builders did)
  writePackets(params, value) {
    const enc = this.codec.encode ? this.codec.encode(value, this.def) : value;
    const bytes = Array.isArray(enc) ? enc : enc.bytes;
    const len = Array.isArray(enc) ? bytes.length : enc.len;
    const per = this.def.writePage ?? this.pageBytes;
    // $len: the record's used length, or with lenPerPage the bytes in that page (lastPage in the last one)
    // writePages 'used': only the pages the bytes fill (at least one); else every page
    const pages = this.def.writePages === 'used' ? Math.max(1, Math.ceil(bytes.length / per)) : this.pages;
    const pageLen = (page) => (page === pages - 1 && this.def.lastPage !== undefined ? this.def.lastPage : per);
    return Array.from({ length: pages }, (_, page) => this.packet(this.def.write,
      { ...params, page, len: this.def.lenPerPage ? pageLen(page) : len, last: page === pages - 1 ? 1 : 0 },
      bytes.slice(page * per, page * per + pageLen(page))));
  }

  // on a transport: read / write one record (index etc. in params)
  async read(t, params = {}) {
    const bytes = [];
    let len;
    for (const pkt of this.readPackets(params)) {
      const r = await t[this.def.transport ?? 'query'](pkt);
      if (this.def.badAt !== undefined && r[this.def.badAt] === this.def.bad) throw new Error(this.def.badError ?? `${this.id}: refused`);
      if (this.def.lenAt !== undefined) len = r[this.def.lenAt];
      const from = this.def.data ?? 8;
      bytes.push(...r.slice(from, from + this.pageBytes));
    }
    return this.codec.decode ? this.codec.decode(bytes, len, this.def) : bytes;
  }

  // flash: the pages go as one paced batch (hid.js Transport.flash); else one request each
  async write(t, params, value) {
    const pkts = this.writePackets(params, value);
    const via = this.def.writeTransport ?? (this.def.transport === 'flash' ? 'flash' : 'query');
    if (via === 'flash') return t.flash(pkts);
    for (const pkt of pkts) await t[via](pkt);
  }

  // perPage tables (several small records per request, '$start' = the first): every record's value, from
  // the table's one field (u8 / u16 / u32 / enum; scale 'unitMm' with unit). count: when the schema says
  // 'caps:…' / 'info:…'. each(reply): sees every reply (totals in the header).
  async readRecords(t, params = {}, { count = this.def.count, unit, each } = {}) {
    const f = this.def.fields[0], per = this.def.perPage, at = this.def.data ?? 8;
    const out = [];
    for (let start = 0; start < count; start += per) {
      const r = await t[this.def.transport ?? 'query'](this.packet(this.def.read, { ...params, start }));
      each?.(r);
      for (let i = 0; i < per && start + i < count; i++) {
        const raw = readInt(r, at + i * this.def.record, f.type === 'enum' ? 'u8' : f.type);
        out[start + i] = f.type === 'enum' ? f.values[raw] ?? null : f.scale === 'unitMm' ? wireToMm(raw, unit) : raw;
      }
    }
    return out;
  }

  // records that differ between two decoded tables (arrays of records): their indexes
  diff(a, b) {
    const out = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) out.push(i);
    return out;
  }
}

// common record codecs
const codecs = {
  // fixed-size records (def.record bytes each, def.count of them): [[b0, b1, …], …]
  records: {
    decode: (bytes, len, def) => Array.from({ length: def.count }, (_, s) => bytes.slice(s * def.record, s * def.record + def.record)),
    encode: (values, def) => {
      if (!Array.isArray(values) || values.length !== def.count) throw new Error(`need ${def.count} values`);
      return values.flat();
    },
  },
  // a UTF-8 string of at most def.record bytes; Enter and Tab are the only control characters allowed
  utf8: {
    decode: (bytes, len, def) => Buffer.from(bytes.slice(0, Math.min(len ?? bytes.length, def.record))).toString('utf8'),
    encode: (text, def) => {
      const s = String(text ?? '');
      const bad = [...s].find((ch) => /[\x00-\x08\x0b-\x1f\x7f]/.test(ch));
      if (bad !== undefined) throw new Error('control characters can\'t be typed (only Enter and Tab)');
      const bytes = [...Buffer.from(s, 'utf8')];
      if (bytes.length > def.record) {
        throw new Error(`too long: ${bytes.length} of ${def.record} bytes (plain characters take 1, special ones 2 to 4)`);
      }
      return { bytes, len: bytes.length };
    },
  },
};

module.exports = { PagedTable, codecs, userError };
