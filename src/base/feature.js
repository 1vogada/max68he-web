// Feature base: a registry entry (src/features/index.js) whose plumbing comes from the schema.
//
//   defineFeature({ id, settings: [...], tables: [...], ...the usual parts (methods, routes, mcp, cli, ops) })
//
// settings: schema block ids, block definitions, SettingsBlocks, or { block, get?, set?, mcp?, cli?, codecs? }.
// For each one the feature gets, with no hand-written code:
//   Keyboard  get<Block>() / set<Block>(changes)       (unless get / set are given: then those are used)
//   REST      GET /api/settings/<id>, POST /api/settings/<id> { field: value }   (input checked from the fields)
//   MCP       get_<id> / set_<id> (zod input from the fields)                     (unless mcp: false)
//   CLI       <id> [--field value …]                                              (unless cli: false)
//   kbcode    feature.kbcode.settings[<id>]: the field descriptions; and, for a block marked "generate": true
//             (or an entry with kbcode: true | { name }), a kb.<id>({ field: value, … }) call: feature.kbcode.calls
//             (checked by the block's own field rules, compared and written through get / set; kbcode-core.js)
// tables: schema table ids / definitions / PagedTables, or { table, codec?, mcp?, cli? }. Each gets
//   Keyboard  read<Table>(index) / write<Table>(index, value)
//   REST      GET /api/tables/<id>?index=n, POST /api/tables/<id> { index, value }
//   MCP       get_<id> { index } / set_<id> { index, value }                      (unless mcp: false)
//   CLI       <id> <index> [value]                                                (unless cli: false)
//   kbcode    feature.kbcode.tables[<id>]
// A block or table that already has frozen front ends (named before the schema) passes mcp: false /
// cli: false and keeps its own; the REST pair is always there (the web version's generated forms use it).
const { SettingsBlock } = require('./settings-block');
const { PagedTable, codecs: tableCodecs } = require('./paged-table');

const snake = (id) => id.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`).replace(/-/g, '_');
const kebab = (id) => id.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const pascal = (id) => id.replace(/[-_](\w)/g, (m, c) => c.toUpperCase()).replace(/^\w/, (c) => c.toUpperCase());
const userError = (msg) => Object.assign(new Error(msg), { status: 400 });

// what a board offers a block / table: refuses when it can't have it, else its CAPS features
async function featuresFor(k, def) {
  if (def.frame !== 'host' && !def.needs) return k.info?.custom ? (await k.getCaps()).features : [];
  if (!k.info?.custom) throw userError('needs the open firmware (stock firmware detected)');
  const { features } = await k.getCaps();
  if (def.needs && !features.includes(def.needs)) throw userError(`${def.id} needs a newer open firmware (feature "${def.needs}")`);
  return features;
}

function asBlock(x, codecs) {
  if (x instanceof SettingsBlock) return x;
  const def = typeof x === 'string' ? require('../schema').block(x) : x;
  return new SettingsBlock(def, codecs);
}

function settingsEntry(entry, featureCodecs = {}) {
  const e = entry instanceof SettingsBlock || typeof entry === 'string' || entry.fields ? { block: entry } : entry;
  const block = asBlock(e.block, { ...featureCodecs, ...(e.codecs ?? {}) });
  const via = e.via ?? (block.def.frame === 'host' ? 'query' : 'writeSetting');
  const name = pascal(block.id);
  const methods = {};
  if (!e.get) {
    methods[`get${name}`] = async function get() { await featuresFor(this, block.def); return block.read(this.t); };
  }
  if (!e.set && block.def.set) {
    methods[`set${name}`] = async function set(changes) {
      const features = await featuresFor(this, block.def);
      if (!changes || !Object.keys(changes).length) throw userError('nothing to change');
      const next = block.merge(await block.read(this.t), changes, features);
      return (await block.write(this.t, next, { via })) ?? block.read(this.t);
    };
  }
  const kb = e.kbcode ?? (block.def.generate === true);
  return {
    block, mcp: e.mcp ?? true, cli: e.cli ?? true, methods, kbcode: kb ? { name: kb.name ?? block.id } : null,
    get: e.get ?? ((k) => k[`get${name}`]()),
    set: block.def.set ? e.set ?? ((k, c) => k[`set${name}`](c)) : null,
  };
}

function tableEntry(entry, featureCodecs = {}) {
  const e = entry instanceof PagedTable || typeof entry === 'string' || entry.read || entry.write ? { table: entry } : entry;
  let table = e.table;
  if (!(table instanceof PagedTable)) {
    const def = typeof table === 'string' ? require('../schema').table(table) : table;
    table = new PagedTable(def, e.codec ?? featureCodecs[def.codec] ?? tableCodecs[def.codec] ?? {});
  }
  const name = pascal(table.id);
  const params = (index) => ({ [table.def.index?.name ?? 'index']: table.checkIndex(index) });
  return {
    table, mcp: e.mcp ?? true, cli: e.cli ?? true,
    methods: {
      [`read${name}`]: async function read(index) { await featuresFor(this, table.def); return table.read(this.t, params(index)); },
      ...(table.def.write && {
        [`write${name}`]: async function write(index, value) {
          await featuresFor(this, table.def);
          await table.write(this.t, params(index), value);
          return table.def.read ? table.read(this.t, params(index)) : undefined;
        },
      }),
    },
  };
}

// a zod type for a table record value, from its codec
function valueType(z, def) {
  if (def.codec === 'utf8') return z.string().max(def.record).describe(`text, at most ${def.record} bytes of UTF-8`);
  if (def.codec === 'records') return z.array(z.array(z.number().int().min(0).max(255)).length(def.record)).length(def.count);
  return z.any();
}

function defineFeature(def) {
  const settings = (def.settings ?? []).map((s) => settingsEntry(s, def.codecs));
  const tables = (def.tables ?? []).map((t) => tableEntry(t, def.codecs));
  const methods = Object.assign({}, ...settings.map((s) => s.methods), ...tables.map((t) => t.methods), def.methods ?? {});

  const routes = { ...(def.routes ?? {}) };
  for (const s of settings) {
    routes[`GET /api/settings/${s.block.id}`] = async (body, { keyboard }) => s.get(await keyboard());
    if (s.set) routes[`POST /api/settings/${s.block.id}`] = async (body, { keyboard, httpError }) => s.set(await keyboard(), s.block.check(body, httpError));
  }
  for (const t of tables) {
    const name = pascal(t.table.id), x = t.table.def.index;
    const index = (body, httpError) => {
      const i = Number(body?.index);
      if (!Number.isInteger(i) || (x && (i < x.min || i > x.max))) throw httpError(400, x?.error ?? (x ? `index is ${x.min}..${x.max}` : 'index is a whole number'));
      return i;
    };
    if (t.table.def.read) {
      routes[`GET /api/tables/${t.table.id}`] = async (body, { keyboard, httpError }) => {
        const i = index(body, httpError);
        return { index: i, value: await (await keyboard())[`read${name}`](i) };
      };
    }
    if (t.table.def.write) {
      routes[`POST /api/tables/${t.table.id}`] = async (body, { keyboard, httpError }) => {
        const i = index(body, httpError);
        try {
          return { index: i, value: await (await keyboard())[`write${name}`](i, body.value) };
        } catch (e) { throw e.status || e.device ? e : httpError(400, e.message); }
      };
    }
  }

  const own = def.mcp;
  const mcp = (h) => {
    const list = [...(typeof own === 'function' ? own(h) ?? [] : own ?? [])];
    for (const s of settings.filter((x) => x.mcp)) {
      const about = s.block.def.help ?? s.block.def.note ?? s.block.id;
      list.push({ name: `get_${snake(s.block.id)}`, description: `Read ${s.block.id}: ${about}`, run: (k) => s.get(k) });
      if (s.set) {
        list.push({ name: `set_${snake(s.block.id)}`, description: `Change ${s.block.id}; unspecified fields keep their value. ${about}`,
          input: s.block.zod(h.z), run: (k, args) => s.set(k, args) });
      }
    }
    for (const t of tables.filter((x) => x.mcp)) {
      const name = pascal(t.table.id), d = t.table.def, x = d.index;
      const idx = x ? h.z.number().int().min(x.min).max(x.max) : h.z.number().int().min(0);
      const about = d.help ?? d.note ?? d.id;
      if (d.read) list.push({ name: `get_${snake(d.id)}`, description: `Read one record of ${d.id}: ${about}`, input: { index: idx }, run: (k, { index }) => k[`read${name}`](index) });
      if (d.write) {
        list.push({ name: `set_${snake(d.id)}`, description: `Write one record of ${d.id}: ${about}`, input: { index: idx, value: valueType(h.z, d) },
          run: (k, { index, value }) => k[`write${name}`](index, value) });
      }
    }
    return list;
  };

  const cli = [...(def.cli ?? [])];
  for (const s of settings.filter((x) => x.cli)) {
    const flags = s.block.cliFlags().map((x) => `[--${x.flag} ${x.field.type === 'bool' ? 'on|off' : x.field.type === 'rgb' ? 'rrggbb' : 'v'}]`);
    cli.push({
      name: kebab(s.block.id),
      help: `  ${kebab(s.block.id).padEnd(28)} ${s.block.def.help ?? `show or change ${s.block.id}`} ${flags.join(' ')}`.trimEnd(),
      run: async (kb, rest, f, { out }) => {
        const changes = s.block.parseFlags(f);
        if (Object.keys(changes).length && !s.set) throw new Error(`${s.block.id} is read only`);
        const data = Object.keys(changes).length ? await s.set(kb, changes) : await s.get(kb);
        return out(data, (d) => s.block.summary(d).forEach((l) => console.log(l)));
      },
    });
  }
  for (const t of tables.filter((x) => x.cli)) {
    const name = pascal(t.table.id), d = t.table.def;
    cli.push({
      name: kebab(d.id),
      help: `  ${`${kebab(d.id)} <index> [value]`.padEnd(28)} ${d.help ?? `show or write one record of ${d.id}`}`,
      run: async (kb, rest, f, { out, num }) => {
        const i = num(rest[0], 'index');
        if (rest[1] === undefined) return out(await kb[`read${name}`](i), (v) => console.log(v));
        let value = rest[1];
        if (d.codec !== 'utf8') { try { value = JSON.parse(value); } catch { throw new Error('value is JSON'); } }
        return out(await kb[`write${name}`](i, value), (v) => console.log(v));
      },
    });
  }

  // kb.<name>() calls: the feature's own (hand-written: { name, label, needs?, open?, block?, check?, read, write })
  // and one per settings block marked for kbcode
  const calls = [...(def.kbcode?.calls ?? [])];
  for (const s of settings.filter((x) => x.kbcode)) {
    const d = s.block.def;
    calls.push({ name: s.kbcode.name, block: s.block, label: d.label ?? d.id, needs: d.needs ?? null,
      open: d.frame === 'host' || Boolean(d.needs), read: s.get, write: s.set });
  }
  const kbcode = {
    ...(def.kbcode ?? {}),
    calls,
    settings: Object.fromEntries(settings.map((s) => [s.block.id, s.block.describe()])),
    tables: Object.fromEntries(tables.map((t) => [t.table.id, { index: t.table.def.index ?? null, count: t.table.def.count, record: t.table.def.record, codec: t.table.def.codec ?? null }])),
  };
  // what this feature adds to GET /api/schema (its blocks and tables, shipped or not)
  const schema = { blocks: settings.map((s) => s.block.def), tables: tables.map((t) => t.table.def) };
  const { settings: _s, tables: _t, codecs: _c, ...rest } = def;
  return { ...rest, methods, routes, mcp, cli, kbcode, schema, settingsBlocks: settings, pagedTables: tables };
}

// A whole schema area as a feature, with no hand-written code: its blocks and tables marked
// "generate": true (all of them with { all: true }). This is how a schema-only setting appears.
function fromSchema(area, { all = false, codecs } = {}) {
  const pickIt = (x) => all || x.generate === true;
  return defineFeature({
    id: `schema:${area.area}`,
    codecs,
    settings: (area.blocks ?? []).filter(pickIt),
    tables: (area.tables ?? []).filter(pickIt),
  });
}

module.exports = { defineFeature, fromSchema, featuresFor, settingsEntry, tableEntry, pascal, snake, kebab };
