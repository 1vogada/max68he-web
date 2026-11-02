#!/usr/bin/env node
// MCP server (stdio) exposing the keyboard API as tools.
// stdout carries the protocol: never console.log here.
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const { createConnection } = require('./connection');

// Runs a tool body; a device error drops the connection (a stale handle reopens and the
// body runs once more when nothing was sent, see connection.js).
function toolRunner(conn) {
  return (fn) => async (args) => {
    try {
      const data = await conn.run(async () => fn(await conn.get(), args ?? {}));
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    } catch (e) {
      return { content: [{ type: 'text', text: `error: ${e.message}` }], isError: true };
    }
  };
}

async function resolveSlot(k, key) {
  if (typeof key === 'number') return key;
  if (/^\d+$/.test(key)) return Number(key);
  const hit = (await k.listKeys()).find((x) => x.name.toLowerCase() === key.toLowerCase());
  if (!hit) throw new Error(`no key named ${key}; call list_keys`);
  return hit.slot;
}

const WRITE_NOTE = 'Writes to keyboard flash; the server paces flash writes (up to ~12 s per call).';
const OPEN_FW = 'Needs the open X68MAX firmware; refused on stock firmware.';

// The tools on a fresh McpServer. conn: the keyboard connection to use; the web server passes
// its own (the Assistant page, src/assistant.js), `npm run mcp` gets one that closes the keyboard
// after IDLE_MS without a call (the web UI can open it then; flash pacing holds, see connection.js).
// host: { profiles: the profile store, profilesChanged(): its app watcher re-reads the rules (web server only),
//   selectKeyboard(key) / selectedKeyboard(): which keyboard the tools open (select_keyboard, list_keyboards) }.
const IDLE_MS = 5000;
function createMcpServer({ conn = createConnection({ idleMs: IDLE_MS }), host = {} } = {}) {
  const tool = toolRunner(conn);
  const server = new McpServer({ name: 'max68he', version: '0.1.0' });

  require('./mcp-kbcode').registerKbcodeTools({ server, z, conn });   // run_kb_code, get_kb_code_docs

  // feature folders (src/features/) and plugins (plugins/<name>/): their tools, through the registry
  require('./features').registerMcp(server, { z, tool, OPEN_FW, WRITE_NOTE, conn, resolveSlot, host });
  return server;
}

// select_keyboard (npm run mcp): the model opened next; undefined = models.pick (MAX68HE_KEYBOARD, else the first plugged in)
let picked;
const conn = createConnection({ idleMs: IDLE_MS, key: () => picked });
const server = createMcpServer({ conn, host: {
  selectKeyboard: async (key) => { picked = key; await conn.drop(); },
  selectedKeyboard: () => picked ?? null,
} });

// Loaded by a test it only builds the tools: no stdio, no keyboard.
if (require.main === module) {
  process.on('SIGINT', async () => { await conn.drop(); process.exit(0); });
  server.connect(new StdioServerTransport()).catch((e) => {
    process.stderr.write(`max68he mcp failed: ${e.message}\n`);
    process.exit(1);
  });
}

module.exports = { server, createMcpServer, IDLE_MS };
