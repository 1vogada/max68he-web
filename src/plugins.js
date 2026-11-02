// Optional features ship as plugins: a folder plugins/<name>/ with an index.js.
// Delete the folder and the feature is gone; nothing in the core refers to it.
//
// index.js exports { name, description?, routes?, mcp? }:
//   routes({ keyboard, httpError, intIn }) -> { 'POST /api/...': async (body) => data }
//   mcp({ server, z, tool, OPEN_FW })      registers MCP tools
// Files in plugins/<name>/web/ are served at /plugins/<name>/...; its .js and
// .css files load into the web UI after the page starts.
//
// A plugin can be switched off without deleting it (Feature gallery, MCP set_feature_enabled):
// config/plugins.json { "disabled": ["games"] } (git-ignored). Only enabled plugins load; the
// switch takes effect when the server (or MCP server) starts again.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'plugins');
// what tests replace
const deps = { root: ROOT, config: path.join(__dirname, '..', 'config', 'plugins.json') };

function readConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(deps.config, 'utf8'));
    return { disabled: Array.isArray(c?.disabled) ? c.disabled.filter((x) => typeof x === 'string') : [] };
  } catch { return { disabled: [] }; }
}

// every plugin folder, enabled or not
function folders() {
  if (!fs.existsSync(deps.root)) return [];
  return fs.readdirSync(deps.root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(deps.root, d.name, 'index.js')))
    .map((d) => d.name).sort();
}

function load(id) {
  const dir = path.join(deps.root, id);
  const web = path.join(dir, 'web');
  const files = fs.existsSync(web) ? fs.readdirSync(web).sort() : [];
  return {
    ...require(path.join(dir, 'index.js')),
    id,
    webDir: web,
    scripts: files.filter((f) => f.endsWith('.js')).map((f) => `/plugins/${id}/${f}`),
    styles: files.filter((f) => f.endsWith('.css')).map((f) => `/plugins/${id}/${f}`),
  };
}

// the enabled plugins, loaded
function loadPlugins() {
  const off = new Set(readConfig().disabled);
  return folders().filter((id) => !off.has(id)).map(load);
}

// [{ id, name, description, enabled }] for every plugin folder (the gallery)
function listPlugins() {
  const off = new Set(readConfig().disabled);
  return folders().map((id) => {
    let meta = {};
    try { meta = require(path.join(deps.root, id, 'index.js')); } catch { /* a broken plugin still lists */ }
    return { id, name: String(meta.name ?? id), description: String(meta.description ?? ''), enabled: !off.has(id) };
  });
}

// switch one on or off in config/plugins.json; unknown ids throw
function setPluginEnabled(id, enabled) {
  if (!folders().includes(id)) throw Object.assign(new Error(`no plugin "${id}" (plugins: ${folders().join(', ') || 'none'})`), { status: 404 });
  const off = new Set(readConfig().disabled);
  if (enabled) off.delete(id); else off.add(id);
  fs.mkdirSync(path.dirname(deps.config), { recursive: true });
  fs.writeFileSync(deps.config, `${JSON.stringify({ disabled: [...off].sort() }, null, 2)}\n`);
  return listPlugins().find((p) => p.id === id);
}

module.exports = { loadPlugins, listPlugins, setPluginEnabled, ROOT, deps };
