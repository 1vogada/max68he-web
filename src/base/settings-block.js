// SettingsBlock: one settings block of the schema (fixed bytes behind one GET / SET, src/schema/*.json)
// as code. From the block's field table it encodes, decodes, merges (read-modify-write with the CAPS
// rules), validates, gives defaults and a summary, and generates the front ends' input checks: a zod
// shape (MCP), a REST body check, CLI flags and kbcode field descriptions. What a field table can't
// say is a named codec (codecs[name]): for a group of fields ({ encode, decode, merge? }) or for the
// whole block ({ validate?, afterDecode?, beforeEncode? }).
const { checksum, FORBIDDEN } = require('../protocol/core');

const userError = (msg) => Object.assign(new Error(msg), { status: 400 });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const WIDTH = { u8: 1, i8: 1, u16: 2, i16: 2, u32: 4 };
const isInt = (t) => t in WIDTH;

function readInt(r, p, type) {
  const b = (i) => r[p + i] ?? 0;
  let v = type === 'u32' ? (b(0) | (b(1) << 8) | (b(2) << 16) | (b(3) << 24)) >>> 0
    : WIDTH[type] === 2 ? b(0) | (b(1) << 8) : b(0);
  if (type === 'i8' && v > 127) v -= 256;
  if (type === 'i16' && v > 32767) v -= 65536;
  return v;
}

function writeInt(buf, p, type, v) {
  for (let i = 0; i < WIDTH[type]; i++) buf[p + i] = (v >>> (8 * i)) & 0xff;
}

// raw -> JSON number (division for fractions keeps exact decimals: 150 / 100, not 150 * 0.01)
function fromRaw(f, raw) {
  if (f.flip !== undefined) return f.flip - raw;
  if (typeof f.scale !== 'number') return raw;
  return f.scale < 1 ? raw / Math.round(1 / f.scale) : raw * f.scale;
}
function toRaw(f, v) {
  if (f.flip !== undefined) return f.flip - v;
  if (typeof f.scale !== 'number') return v;
  return Math.round(f.scale < 1 ? v * Math.round(1 / f.scale) : v / f.scale);
}

class SettingsBlock {
  // def: a block from src/schema; codecs: { name: codec } for the block's 'codec' and its groups
  constructor(def, codecs = {}) {
    this.def = def;
    this.id = def.id;
    this.codecs = codecs;
    this.fields = def.fields;
    this.groups = def.groups ?? {};
    for (const [name, g] of Object.entries(this.groups)) {
      if (!codecs[g.codec]) throw new Error(`block ${def.id}: group ${name} needs codec ${g.codec}`);
    }
  }

  get blockCodec() { return this.def.codec ? this.codecs[this.def.codec] ?? {} : {}; }

  // fields that appear in the JSON (one entry per JSON key; bits fields give one per bit, groups one)
  jsonFields() {
    const out = [];
    for (const f of this.fields) {
      if (f.json === false || f.group || f.writeOnly) continue;
      if (f.type === 'bits') for (const k of Object.keys(f.bits)) out.push({ ...f, name: k, type: 'bool', bitOf: f });
      else out.push(f);
    }
    return out;
  }

  // the request that reads the block
  getPacket(params = {}) {
    if (!this.def.get) throw new Error(`block ${this.id} is write only`);
    return this._frame(this._template(this.def.get, params), () => {});
  }

  _template(bytes, params) {
    return bytes.map((b) => {
      if (typeof b !== 'string') return b;
      const name = b.slice(1), p = this.def.params?.[name], v = params[name];
      return p?.values ? p.values.indexOf(v) : v;
    });
  }

  // a 64-byte request: header bytes, header fields, checksum, then the data fields
  _frame(head, fill) {
    const buf = new Array(64).fill(0);
    head.forEach((b, i) => { buf[i] = b & 0xff; });
    if (this.def.frame !== 'host' && FORBIDDEN.has(buf[0])) throw new Error(`opcode 0x${buf[0].toString(16)} is refused`);
    const cs = this.def.frame === 'bit8' ? 8 : 7;
    fill(buf, (p) => p < cs);
    buf[cs] = checksum(buf, cs);
    fill(buf, (p) => p > cs);
    return buf;
  }

  // reply -> JSON values
  decode(r) {
    const len = this.def.lenAt !== undefined ? r[this.def.lenAt] : 0;
    const has = (since) => !since || !len || len >= since;
    const out = {};
    for (const f of this.fields) {
      if (f.json === false || f.group || f.writeOnly || !has(f.since)) continue;
      const p = f.at;
      if (f.type === 'bits') { for (const [k, bit] of Object.entries(f.bits)) out[k] = Boolean((r[p] ?? 0) & (1 << bit)); continue; }
      out[f.name] = this._readField(f, r, p);
    }
    for (const [name, g] of Object.entries(this.groups)) {
      if (!has(g.since)) continue;
      const fs = this.fields.filter((f) => f.group === name);
      const from = Math.min(...fs.map((f) => f.at));
      const to = Math.max(...fs.map((f) => f.at + this._size(f)));
      const v = this.codecs[g.codec].decode(r.slice(from, to), r, this);
      if (typeof g.json === 'string') out[g.json] = v; else Object.assign(out, v);
    }
    return this.blockCodec.afterDecode ? this.blockCodec.afterDecode(out, r, this) : out;
  }

  _size(f) {
    if (f.type === 'rgb') return 3;
    if (f.type === 'bytes') return f.size;
    if (f.type === 'bool' || f.type === 'enum' || f.type === 'bits') return 1;
    return WIDTH[f.type] * (f.repeat ?? 1);
  }

  _readField(f, r, p) {
    switch (f.type) {
      case 'bool': {
        const v = f.bit !== undefined ? Boolean(((r[p] ?? 0) >> f.bit) & 1) : r[p] === 1;
        return f.invert ? !v : v;
      }
      case 'rgb': {
        const c = [r[p] ?? 0, r[p + 1] ?? 0, r[p + 2] ?? 0];
        return f.zero && !c.some(Boolean) ? [...f.zero] : c;
      }
      case 'enum': {
        const v = f.values[r[p]];
        if (v !== undefined) return v;
        return 'readUnknown' in f ? f.readUnknown : f.default ?? f.values[0];
      }
      case 'bytes': return r.slice(p, p + f.size);
      default: {
        if (f.repeat) {
          const vals = Array.from({ length: f.repeat }, (_, i) => fromRaw(f, readInt(r, p + i * (f.stride ?? WIDTH[f.type]), f.type)));
          return f.keys ? Object.fromEntries(f.keys.map((k, i) => [k, vals[i]])) : vals;
        }
        let raw = readInt(r, p, f.type);
        if (f.shift !== undefined || f.mask !== undefined) raw = (raw >> (f.shift ?? 0)) & (f.mask ?? 0xff);
        if (f.nullAt !== undefined && raw === f.nullAt) return null;
        if (f.zero !== undefined && raw === 0) raw = toRaw(f, f.zero);
        const v = fromRaw(f, raw);
        return f.clamp === 'read' && f.max !== undefined ? Math.min(v, f.max) : v;
      }
    }
  }

  // JSON values (complete: merge first) -> the write request
  encode(values, params = {}) {
    if (!this.def.set) throw new Error(`block ${this.id} is read only`);
    const v = this.blockCodec.beforeEncode ? this.blockCodec.beforeEncode(values, this) : values;
    this.blockCodec.validate?.(v, this);
    // fields checked first, in this order (the hand-written encoders' order of refusals)
    for (const name of this.def.checkOrder ?? []) this._writeField(this.fields.find((f) => f.name === name), new Array(64).fill(0), 0, v);
    const base = this.def.base ?? 0, min = this.def.minWrite ?? Infinity;
    const present = (f) => (f.group ? v[this._groupJson(f.group)] !== undefined : v[f.name] !== undefined);
    const writes = [];
    for (const f of this.fields) {
      if (f.group || (f.readOnly && f.writeAs === undefined) || (f.readOnly && (f.setAt ?? f.at) - base >= min)) continue;
      const p = f.setAt ?? f.at;
      if (p - base >= min && !present(f)) continue;
      writes.push([p, (buf) => this._writeField(f, buf, p, v)]);
    }
    for (const [name, g] of Object.entries(this.groups)) {
      const json = this._groupJson(name);
      const val = typeof g.json === 'string' ? v[json] : v;
      const fs = this.fields.filter((f) => f.group === name);
      const from = Math.min(...fs.map((f) => f.setAt ?? f.at));
      if (from - base >= min && val === undefined) continue;
      writes.push([from, (buf) => this.codecs[g.codec].encode(val, this).forEach((b, i) => { buf[from + i] |= b & 0xff; })]);
    }
    return this._frame(this._template(this.def.set, params), (buf, region) => {
      for (const [p, w] of writes) if (region(p)) w(buf);
    });
  }

  _groupJson(name) {
    const g = this.groups[name];
    return typeof g.json === 'string' ? g.json : name;
  }

  _error(f, fallback) { return new Error(f.error ?? fallback); }

  _writeField(f, buf, p, v) {
    if (f.readOnly) { buf[p] = f.writeAs ?? 0; return; }
    let val = v[f.name] === undefined ? clone(f.default) : v[f.name];
    switch (f.type) {
      case 'bool': {
        const on = f.invert ? val === false : Boolean(val);
        if (f.bit !== undefined) buf[p] |= (on ? 1 : 0) << f.bit; else buf[p] = on ? 1 : 0;
        return;
      }
      case 'bits':
        for (const [k, bit] of Object.entries(f.bits)) if (v[k]) buf[p] |= 1 << bit;
        return;
      case 'rgb':
        (val ?? [0, 0, 0]).slice(0, 3).forEach((x, i) => { buf[p + i] = Math.max(0, Math.min(255, x | 0)); });
        return;
      case 'enum': {
        let i = f.values.indexOf(val);
        if (i < 0) {
          if (f.onUnknown !== 'first') throw this._error(f, `${f.name} is ${f.values.join(', ')}`);
          i = 0;
        }
        buf[p] = i;
        return;
      }
      case 'bytes':
        (val ?? []).slice(0, f.size).forEach((b, i) => { buf[p + i] = b & 0xff; });
        return;
      default: {
        if (typeof val !== 'number' || Number.isNaN(val) || (typeof f.scale !== 'number' && !Number.isInteger(val))
          || (f.min !== undefined && val < f.min) || (f.max !== undefined && val > f.max)) {
          if (f.clamp !== 'write' || typeof val !== 'number' || Number.isNaN(val)) throw this._error(f, `${f.name} is ${f.min ?? 0}..${f.max ?? 255}`);
        }
        let raw = f.zeroUnless && !v[f.zeroUnless] ? 0 : toRaw(f, val);
        if (f.clamp === 'write') raw = Math.max(toRaw(f, f.min ?? 0), Math.min(toRaw(f, f.max ?? Infinity), raw));
        if (f.writeCap !== undefined) raw = Math.min(raw, f.writeCap);
        if (f.shift !== undefined || f.mask !== undefined) { buf[p] |= (raw & (f.mask ?? 0xff)) << (f.shift ?? 0); return; }
        writeInt(buf, p, f.type, raw);
      }
    }
  }

  // on a transport (hid.js Transport): read it; write it (writeSetting for stock settings, query for the
  // host API, whose reply is the block as stored)
  async read(t, params) { return this.decode(await t.query(this.getPacket(params))); }

  async write(t, values, { via = 'writeSetting', params } = {}) {
    const r = await t[via](this.encode(values, params));
    return via === 'query' ? this.decode(r) : undefined;
  }

  // read-modify-write: cur (decoded) + changes -> what to write, for a board with these CAPS features.
  // A field the board lacks ('needs') goes as its 'off' value, and asking for anything else is refused;
  // so is a field newer than the board's block ('since') or a group it lacks.
  merge(cur, changes, features = []) {
    const next = { ...cur, ...changes };
    for (const f of this.fields) {
      if (f.group || f.json === false) continue;
      const keys = f.type === 'bits' ? Object.keys(f.bits) : [f.name];
      if (f.since && keys.some((k) => changes[k] !== undefined) && keys.every((k) => cur[k] === undefined)) {
        throw userError(f.sinceError ?? `${f.name} needs a newer open firmware`);
      }
      if (!f.needs || f.off === undefined || features.includes(f.needs)) continue;
      const asked = changes[f.name];
      if (asked !== undefined && (f.needsAny || !same(asked, f.off))) throw userError(f.needsError ?? `${f.name} needs a newer open firmware`);
      next[f.name] = clone(f.off);
    }
    for (const [name, g] of Object.entries(this.groups)) {
      const json = this._groupJson(name);
      if (typeof g.json !== 'string' || changes[json] === undefined) continue;
      if ((g.needs && !features.includes(g.needs)) || cur[json] === undefined) throw userError(g.needsError ?? `${json} needs a newer open firmware`);
      const codec = this.codecs[g.codec];
      if (codec.merge) {
        try { next[json] = codec.merge(cur[json], changes[json]); } catch (e) { throw Object.assign(e, { status: 400 }); }
      }
    }
    return next;
  }

  defaults() {
    return Object.fromEntries(this.jsonFields().filter((f) => !f.readOnly && f.default !== undefined).map((f) => [f.name, clone(f.default)]));
  }

  // "Name: value unit" lines for people
  summary(values) {
    return this.jsonFields().filter((f) => values[f.name] !== undefined).map((f) => {
      const v = values[f.name];
      const text = typeof v === 'boolean' ? (v ? 'on' : 'off') : Array.isArray(v) && f.type === 'rgb'
        ? `#${v.map((x) => x.toString(16).padStart(2, '0')).join('')}` : JSON.stringify(v);
      return `${f.label ?? f.name}: ${text}${f.unit && typeof v === 'number' ? ` ${f.unit}` : ''}`;
    });
  }

  // fields a write may change (with the board's features: fields it lacks are left out)
  writable(features) {
    return this.jsonFields().filter((f) => !f.readOnly && !(features && f.needs && !features.includes(f.needs)));
  }

  // MCP: a zod shape with every writable field optional ("unspecified ones keep their value")
  zod(z) {
    const shape = {};
    for (const f of this.writable()) {
      let t;
      if (f.type === 'bool') t = z.boolean();
      else if (f.type === 'rgb') t = z.array(z.number().int().min(0).max(255)).length(3);
      else if (f.type === 'enum') t = f.values.every((x) => typeof x === 'string') ? z.enum(f.values) : z.union(f.values.filter((x) => x !== null).map((x) => z.literal(x)));
      else if (f.type === 'bytes') t = z.array(z.number().int().min(0).max(255)).max(f.size);
      else {
        t = typeof f.scale === 'number' || f.scale === 'unitMm' ? z.number() : z.number().int();
        if (f.min !== undefined) t = t.min(f.min);
        if (f.max !== undefined) t = t.max(f.max);
      }
      const about = [f.help, f.unit && `in ${f.unit}`, f.needs && `needs firmware feature ${f.needs}`].filter(Boolean).join('; ');
      shape[f.name] = (about ? t.describe(about) : t).optional();
    }
    return shape;
  }

  // REST: the body's known fields, checked (unknown keys are ignored); throws httpError(400)
  check(body, httpError = (s, m) => Object.assign(new Error(m), { status: s })) {
    const out = {};
    for (const f of this.writable()) {
      const v = body?.[f.name];
      if (v === undefined) continue;
      const bad = () => httpError(400, f.error ?? (f.type === 'enum' ? `${f.name} is ${f.values.join(', ')}`
        : f.type === 'bool' ? `${f.name} is true or false` : f.type === 'rgb' ? `${f.name} is [r, g, b]` : `${f.name} is ${f.min ?? 0}..${f.max ?? 255}`));
      if (f.type === 'bool') { if (typeof v !== 'boolean') throw bad(); }
      else if (f.type === 'enum') { if (!f.values.includes(v)) throw bad(); }
      else if (f.type === 'rgb') { if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) throw bad(); }
      else if (f.type === 'bytes') { if (!Array.isArray(v) || v.length > f.size) throw bad(); }
      else if (typeof v !== 'number' || (f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max)
        || (typeof f.scale !== 'number' && !Number.isInteger(v))) throw bad();
      out[f.name] = v;
    }
    return out;
  }

  // CLI: --kebab-name value flags -> changes ("on" / "off" for booleans, rrggbb for colours);
  // rename: { fieldName: 'flag' } for commands whose flags were named before the schema
  cliFlags(rename = {}) {
    return this.writable().map((f) => ({ flag: rename[f.name] ?? f.name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), field: f }));
  }

  parseFlags(flags, rename) {
    const out = {};
    for (const { flag, field: f } of this.cliFlags(rename)) {
      const v = flags[flag];
      if (v === undefined) continue;
      if (f.type === 'bool') {
        if (!['on', 'off'].includes(v)) throw new Error(`--${flag} is on or off`);
        out[f.name] = v === 'on';
      } else if (f.type === 'rgb') {
        if (!/^#?[0-9a-f]{6}$/i.test(String(v))) throw new Error(`--${flag} is rrggbb`);
        const n = parseInt(String(v).replace('#', ''), 16);
        out[f.name] = [n >> 16, (n >> 8) & 0xff, n & 0xff];
      } else if (f.type === 'enum' && typeof f.values.find((x) => x !== null) !== 'number') {
        out[f.name] = v;
      } else {
        const n = Number(v);
        if (!Number.isFinite(n)) throw new Error(`--${flag} needs a number`);
        out[f.name] = n;
      }
    }
    return out;
  }

  // kbcode / UI: plain field descriptions
  describe() {
    return this.jsonFields().map(({ name, type, values, min, max, unit, label, help, needs, readOnly, default: def }) => (
      { name, type, values, min, max, unit, label, help, needs, readOnly: Boolean(readOnly), default: def }));
  }
}

module.exports = { SettingsBlock, readInt, writeInt };
