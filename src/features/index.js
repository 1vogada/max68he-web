// Feature registry (docs/REFACTOR.md). A feature is one folder src/features/<id>/ whose index.js
// exports one object; plugins (plugins/<name>/index.js, src/plugins.js) have the same shape:
//
//   { id, needs?: ['capsFeature'…],      CAPS features it needs (documentation; methods check them)
//     protocol?: { builders / parsers },  its protocol.js; src/protocol/index.js re-exports it, so
//                                         require('./protocol') keeps working (a test checks the two agree)
//     methods?: { Keyboard methods },     mixed into Keyboard.prototype (a name defined twice is an error)
//     routes?: { 'POST /api/…': (body, ctx) => data } | (ctx) => ({ 'POST /api/…': (body) => data }),
//     mcp?: [{ name, description, input?, run(k, args) }] | (h) => [...]   h: { z, tool, OPEN_FW, WRITE_NOTE, conn, server, resolveSlot,
//                                         host: the web server's { profiles?, profilesChanged? } }
//     cli?: [{ name, help, run(kb, args, flags, h), keyboard?: false }],
//     ops?: [{ name, description, input?(z), run(k, args),          one definition, up to three front ends:
//              rest?: 'POST /api/…' | { route, args?(body), out?(data, body) },   the REST route
//              cli?: { name, help, args?(rest, flags, h), print?(data, h) } }],   the CLI command; MCP: name
//     kbcode?: { calls?: [settings calls and API parts, see kbcodeCalls below] } }
//                                         kb.<name>() calls for kbcode scripts (kbcodeCalls); defineFeature adds one
//                                         per schema block marked "generate": true
//
// ctx (routes) is what the web server passes: { keyboard, httpError, intIn, state, conn, … }.
// The list below is static on purpose: the web version's bundler (esbuild) only sees literal requires.
const FEATURES = [
  require('./schema'),
  require('./device'),
  require('./switches'),
  require('./keymap'),
  require('./advanced'),
  require('./host'),
  require('./lighting'),
  require('./profiles'),
  require('./options'),
  require('./fw-options'),
  require('./gamepad'),
  require('./sequences'),
  require('./texts'),
  require('./macros'),
  require('./overlay'),
  require('./stats'),
  require('./scan'),
  require('./calibration'),
  require('./onboard-learn'),  // learn actuation from presses, started from software (open firmware onboardLearn)
  require('./switch-types'),  // switch types per key (open firmware switchTypes): other Hall switches' travel
  require('./key-actions'),
  require('./script'),
  require('./selftest'),   // TEMPORARY (firmware SELFTEST=1)
  require('./ide'),            // the Code tab's IDE helpers (read only): names, lint, simulate, the stored setup
  require('./curve'),          // the shared curve (kb.curve): read-only preview, kbcode translations
  require('./gallery'),        // the feature gallery: every feature with an on / off switch (last: it lists the others)
];

// schema-only features: every schema area's blocks / tables marked "generate": true (src/base/feature.js fromSchema)
const { fromSchema } = require('../base/feature');
const schema = require('../schema');
for (const area of schema.AREAS) {
  const f = fromSchema(area);
  if (f.settingsBlocks.length || f.pagedTables.length) FEATURES.push(f);
}

const isFn = (v) => typeof v === 'function';

let plugins = null;
// plugins/<name>/ as loaded by src/plugins.js (web files, scripts, styles), once per process;
// their methods join Keyboard.prototype then (the core features' are mixed in by keyboard.js)
function pluginFeatures() {
  if (!plugins) {
    plugins = require('../plugins').loadPlugins();
    mixin(require('../keyboard').Keyboard.prototype, plugins);
  }
  return plugins;
}

// core features, then plugins (unless { plugins: false })
function all({ plugins: withPlugins = true } = {}) {
  return withPlugins ? [...FEATURES, ...pluginFeatures()] : FEATURES;
}

// Feature methods onto a prototype (Keyboard.prototype); refuses a name that is already there.
function mixin(proto, feats = FEATURES) {
  for (const f of feats) {
    for (const [name, fn] of Object.entries(f.methods ?? {})) {
      if (Object.prototype.hasOwnProperty.call(proto, name) && proto[name] !== fn) {
        throw new Error(`feature ${f.id}: method ${name} is already defined`);
      }
      proto[name] = fn;
    }
  }
  return proto;
}

// The REST routes of the features: { 'METHOD /api/path': (body) => data } bound to ctx.
function routes(ctx, feats = all()) {
  const out = {};
  const add = (f, key, handler) => {
    if (out[key]) throw new Error(`feature ${f.id ?? f.name}: route ${key} is already defined`);
    out[key] = handler;
  };
  for (const f of feats) {
    const r = isFn(f.routes) ? f.routes(ctx) : f.routes;
    for (const [key, h] of Object.entries(r ?? {})) add(f, key, isFn(f.routes) ? h : (body) => h(body, ctx));
    for (const op of f.ops ?? []) {
      if (!op.rest) continue;
      const rest = typeof op.rest === 'string' ? { route: op.rest } : op.rest;
      add(f, rest.route, async (body) => {
        const args = rest.args ? rest.args(body ?? {}, ctx) : (body ?? {});
        const data = await op.run(await ctx.keyboard(), args);
        return rest.out ? rest.out(data, body) : data;
      });
    }
  }
  return out;
}

// The MCP tools of the features, registered on server. h: { z, tool, OPEN_FW, WRITE_NOTE, conn }.
function mcpTools(h, feats = all()) {
  const list = [];
  for (const f of feats) {
    if (isFn(f.mcp)) list.push(...(f.mcp({ ...h }) ?? []));   // a plugin that registers its tools itself returns nothing
    else list.push(...(f.mcp ?? []));
    for (const op of f.ops ?? []) {
      list.push({ name: op.name, description: isFn(op.description) ? op.description(h) : op.description,
        input: op.input?.(h.z, h), run: op.run });
    }
  }
  return list;
}

function registerMcp(server, h, feats = all()) {
  const tools = mcpTools({ ...h, server }, feats);
  for (const t of tools) {
    server.registerTool(t.name, { description: t.description, ...(t.input && { inputSchema: t.input }) },
      t.raw ? t.run : h.tool(t.run));
  }
  return tools.map((t) => t.name);
}

// CLI commands by name: { help, run(kb, args, flags, h), keyboard }.
function cliCommands(feats = all({ plugins: false })) {
  const out = {};
  for (const f of feats) {
    for (const c of f.cli ?? []) out[c.name] = { keyboard: true, ...c };
    for (const op of f.ops ?? []) {
      if (!op.cli) continue;
      const c = op.cli;
      out[c.name] = {
        name: c.name, help: c.help, keyboard: true,
        run: async (kb, args, flags, h) => {
          const data = await op.run(kb, c.args ? c.args(args, flags, h) : {});
          return c.print ? c.print(data, h) : h.out(data, (d) => console.log(d));
        },
      };
    }
  }
  return out;
}

// the merged schema for GET /api/schema: src/schema plus blocks / tables features define themselves
function schemaOf(feats = all()) {
  const m = schema.merged();
  const have = { blocks: new Set(m.blocks.map((b) => b.id)), tables: new Set(m.tables.map((t) => t.id)) };
  for (const f of feats) {
    for (const kind of ['blocks', 'tables']) for (const d of f.schema?.[kind] ?? []) if (!have[kind].has(d.id)) { have[kind].add(d.id); m[kind].push(d); }
  }
  return m;
}

// A feature's kbcode.calls hold two kinds (src/kbcode-core.js is the engine for both):
//   a settings call  { name, label, needs?, open?, block? | check?(value), read(k), write(k, changes) }: kb.<name>({ ... })
//                    (defineFeature adds one per schema block marked "generate": true)
//   an API part      { name, sections, api(H) (sandbox source), keyOps?, plan(x), diff?(plan, d), read?, write?,
//                    section?, order? } (has sections, an `api` or a `plan`): its own kb members / key-group setters, recorded
//                    operations, checks, plan sections, comparison and writes (e.g. features/lighting/kbcode.js)
const isPart = (c) => Array.isArray(c.sections) || typeof c.api === 'function' || typeof c.plan === 'function';
// every call, checked: [{ feature, name, part, … }] in registry order. Plugins are left out (a script's API must
// not depend on what this PC has switched on).
function allCalls(feats) {
  const out = [];
  for (const f of feats) {
    for (const c of f.kbcode?.calls ?? []) {
      const was = out.find((x) => x.name === c.name);
      if (was?.part) throw new Error(`feature ${f.id}: kb.${c.name}() would replace a part of the kbcode API`);
      if (was) throw new Error(`feature ${f.id}: kbcode call kb.${c.name} is already defined`);
      const part = isPart(c);
      if (!part && (typeof c.read !== 'function' || typeof c.write !== 'function')) throw new Error(`feature ${f.id}: kbcode call kb.${c.name} needs read and write`);
      if (part && typeof c.api === 'function' && !/^(function\b|\(|[A-Za-z_$][\w$]*\s*=>)/.test(c.api.toString())) {
        throw new Error(`feature ${f.id}: kbcode part ${c.name}: api is a plain function (function (H) { ... }), not a method`);
      }
      out.push({ feature: f.id, ...c, part });
    }
  }
  return out;
}
// The kb.<name>({ ... }) settings calls, in registry order: [{ feature, name, … }].
function kbcodeCalls(feats = all({ plugins: false })) {
  return allCalls(feats).filter((c) => !c.part).map(({ part, ...c }) => c);
}
// The API parts, in registry order: [{ feature, name, … }].
function kbcodeParts(feats = all({ plugins: false })) {
  return allCalls(feats).filter((c) => c.part).map(({ part, ...c }) => c);
}

// a feature added at run time (a test, a plugin loaded late): methods onto Keyboard, in all() from now on;
// the server / MCP / CLI built before it don't see it (build them after)
function register(f) {
  FEATURES.push(f);
  mixin(require('../keyboard').Keyboard.prototype, [f]);
  return f;
}

module.exports = { register, schemaOf, kbcodeCalls, kbcodeParts, FEATURES, all, mixin, routes, mcpTools, registerMcp, cliCommands, pluginFeatures };
