#!/usr/bin/env node
// Local web UI: JSON API over the Keyboard library plus static files from /web.
// Binds to 127.0.0.1 only. Usage: node src/web/server.js [port]
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createConnection, isDeviceError } = require('../connection');
const { slotName, FUNCTIONS, USAGE } = require('../keys');
const { AnalogEngine, PRESET_WASD, TARGETS, CURVES, CURVE_PRESETS } = require('../analog');
const P = require('../protocol');
const features = require('../features');
const flasher = require('../flasher');
const uiPrefs = require('../ui-prefs');
const { profileRoutes } = require('./profile-routes');
const models = require('../models');
const { httpError, intIn } = require('./validate');

const PORT = Number(process.argv[2] || process.env.PORT || 6868);
const STATIC = path.join(__dirname, '..', '..', 'web');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const MAX_BODY = 64 * 1024;

let flashing = false;              // nothing talks to the keyboard while it is being flashed
let scanRatePrev = null;          // last /api/scan-rate sample
// The keyboard model this server works on (models.js): the first one opened, then
// whichever POST /api/keyboard picks. It stays put while that keyboard is unplugged.
let selected = process.env.MAX68HE_KEYBOARD || null;
const conn = createConnection({
  blocked: () => flashing && httpError(503, 'the keyboard is being flashed; wait for it to finish'),
  key: () => selected ?? undefined,
});
const keyboard = () => conn.get().then((k) => { selected ??= k.model?.key ?? null; return k; });
// Closes the keyboard after the requests queued on it (see connection.js).
function drop() {
  travelStop = null;
  return conn.drop();
}

// ---- travel stream fan-out (Server-Sent Events) ---------------------------
// One board stream feeds two kinds of subscriber: raw travel (Analog view)
// and the analog engine's gamepad state (Analog page). It runs while either has one.

const travelClients = new Set();
const analogClients = new Set();
let travelStop = null;
let typingLearn = null;             // learn as you type (typing-learn-routes.js): reads the same stream
let analogTimer = null;

// Before a flash: ends the streams and closes the keyboard, so the flasher has it alone.
async function release() {
  for (const c of [...travelClients, ...analogClients]) c.end();
  if (travelStop) await travelStop().catch(() => {});
  if (conn.opening) await conn.opening.catch(() => {});   // an open already in flight would hold the keyboard
  await drop();
  await new Promise((r) => setTimeout(r, 300));
}

// The web version's flash (web-build/web-flash.js): fn runs with the keyboard released and
// every request refused until it is done, as during POST /api/firmware/flash.
async function whileFlashing(fn) {
  if (flashing || flasher.job.running) throw httpError(409, 'a flash is already running');
  flashing = true;
  try {
    await release();
    return await fn();
  } finally { flashing = false; }
}

const ANALOG_FILE = path.join(__dirname, '..', '..', 'config', 'analog.json');

// The analog page's bindings + response as an on-board gamepad config. The board
// has no 'invert' option, so inverted bindings are left off it.
function boardGamepadFromEngine(flags) {
  const { curve, deadzoneMm, fullMm, buttonMm, points, antiDeadzone, square, snappy, diagonalDeg } = engine.settings;
  return { enabled: flags.enabled, keysStopTyping: flags.keysStopTyping, curve, deadzoneMm, fullMm, buttonMm,
    points, antiDeadzone, square, snappy, diagonalDeg, mouseSpeed: flags.mouseSpeed,
    bindings: engine.bindings.filter((b) => !b.invert).map(({ slot, target }) => ({ slot, target })) };
}
const engine = new AnalogEngine(PRESET_WASD);
try {
  const saved = JSON.parse(fs.readFileSync(ANALOG_FILE, 'utf8'));
  engine.configure(saved.bindings, saved.settings);
} catch { /* no saved config yet, or unreadable: keep the preset */ }

function saveAnalog() {
  fs.mkdirSync(path.dirname(ANALOG_FILE), { recursive: true });
  fs.writeFileSync(ANALOG_FILE, JSON.stringify({ bindings: engine.bindings, settings: engine.settings }, null, 1));
}

async function ensureTravel() {
  if (travelStop) return;
  const k = await keyboard();
  travelStop = await k.startTravel((t) => {
    engine.update(t.slot, t.mm);
    typingLearn?.update(t.slot, t.mm);
    const line = `data: ${JSON.stringify(t)}

`;
    for (const c of travelClients) c.write(line);
  });
}

async function maybeStopTravel() {
  if (travelClients.size || analogClients.size || typingLearn?.on || !travelStop) return;
  const stop = travelStop;
  travelStop = null;
  await stop().catch((e) => { if (isDeviceError(e)) return drop(); });
}

async function addTravelClient(res) {
  travelClients.add(res);
  await ensureTravel();
}

async function removeTravelClient(res) {
  travelClients.delete(res);
  await maybeStopTravel();
}

async function addAnalogClient(res) {
  analogClients.add(res);
  await ensureTravel();
  if (!analogTimer) {
    let last = '';
    analogTimer = setInterval(() => {
      const line = JSON.stringify(engine.state());
      if (line === last) return; // a held key sends nothing; skip unchanged frames
      last = line;
      for (const c of analogClients) c.write(`data: ${line}

`);
    }, 16);
  }
}

async function removeAnalogClient(res) {
  analogClients.delete(res);
  if (!analogClients.size && analogTimer) { clearInterval(analogTimer); analogTimer = null; }
  await maybeStopTravel();
}

// ---- routes ---------------------------------------------------------------

async function state() {
  const k = await keyboard();
  const caps = k.info.custom ? await k.getCaps() : null;
  const feats = caps ? [...caps.features] : [];
  // 'keyModes': key action engine 2 (conditions, modes, mouse keys), from the 0xEE INFO reply
  if (feats.includes('keyActions') && (await k.keyActionsInfo()).engine >= 2) feats.push('keyModes');
  const hasOL = feats.includes('optionsLayers');
  return {
    info: k.info,
    profile: await k.getProfile(),
    lighting: await k.getLighting(),
    keys: await k.listKeys(),
    switches: await k.getSwitches(),
    fn: (await k.getFnKeymap()).map((v, slot) => ({ slot, name: slotName(v) })).filter((x) => x.name),
    pollingRateHz: await k.getReportRate(),
    options: await k.getOptions(),
    functions: Object.keys(FUNCTIONS),
    keyNames: [...new Set(Object.values(USAGE))],   // plain keys, for the key picker
    // open firmware: user layers 1..3 (named entries only) and its options
    features: feats,
    hostApi: caps ? caps.api : 0,
    memory: caps?.memory ? { ...caps.memory, ...(feats.includes('kaPool') && { kaPool: (await k.keyActionsInfo()).pool }) } : null,   // flash / RAM use (caps 'memReport'), null = not reported; kaPool: the key action pool (engine 6)
    layers: hasOL ? await Promise.all([1, 2, 3].map(async (n) => (await k.getLayer(n))
      .map((v, slot) => ({ slot, name: slotName(v) })).filter((x) => x.name))) : null,
    fwOptions: hasOL ? await k.getFirmwareOptions() : null,
    // open firmware: Fn layers 2..4 (named entries only)
    fnLayers: feats.includes('fnLayers') ? await Promise.all([2, 3, 4].map(async (n) => (await k.getFnLayer(n))
      .map((v, slot) => ({ slot, name: slotName(v) })).filter((x) => x.name))) : null,
    openModes: k.info.custom ? P.openModesFor(caps) : {},
  };
}

const ROUTES = {
  // cheap check that the keyboard still answers (the page's connection status)
  'POST /api/ping': async () => { await (await keyboard()).getProfile(); return { ok: true }; },

  // which supported keyboards are plugged in, and the one this server works on
  'GET /api/keyboards': async () => {
    let list = [];
    try { list = models.plugged(); } catch { /* HID enumeration failed: report none */ }
    return { selected: conn.current?.model?.key ?? selected, keyboards: list.map(({ key, name }) => ({ key, name })) };
  },
  // switch to another keyboard: streams end, the open one closes, the next request opens the new one
  'POST /api/keyboard': async (body) => {
    const m = models.byKey(String(body.key ?? ''));
    if (!m) throw httpError(400, 'unknown keyboard');
    if (flashing) throw httpError(503, 'the keyboard is being flashed; wait for it to finish');
    if (m.key !== (conn.current?.model?.key ?? selected)) {
      for (const c of [...travelClients, ...analogClients]) c.end();
      if (travelStop) await travelStop().catch(() => {});
      if (conn.opening) await conn.opening.catch(() => {});
      await drop();
      selected = m.key;
      scanRatePrev = null;
    }
    return state();
  },

  // live rates for the header: one read, rates over the time since the previous call
  'POST /api/scan-rate': async () => {
    const k = await keyboard();
    if (!k.info.custom) throw httpError(400, 'needs the open firmware');
    const s = P.parseScanStats(await k.t.query(P.scanStatsPacket()));
    const now = process.hrtime.bigint(), prev = scanRatePrev;
    scanRatePrev = { now, frames: s.frames, passes: s.passes };
    const sec = prev ? Number(now - prev.now) / 1e9 : 0;
    if (!prev || sec < 0.2 || sec > 30) return { scansPerSec: null, passesPerSec: null, passAvgUs: s.passAvgUs, background: s.background };
    return { scansPerSec: Math.round(((s.frames - prev.frames) >>> 0) / sec), passesPerSec: Math.round(((s.passes - prev.passes) >>> 0) / sec),
      passAvgUs: s.passAvgUs, background: s.background };
  },

  // one-click firmware flashing (src/flasher.js): only the listed images
  'GET /api/firmware/images': async () => ({ flasher: flasher.flasherPresent(), images: flasher.listImages(), job: flasher.job }),
  'GET /api/firmware/flash': async () => flasher.job,
  'POST /api/firmware/flash': async (body) => {
    if (flasher.job.running) throw httpError(409, 'a flash is already running');
    // the images and ry-flash are for the MAX68HE (board 2755) only
    if ((conn.current?.model?.key ?? selected ?? models.DEFAULT.key) !== models.DEFAULT.key) {
      throw httpError(400, `firmware flashing is only for the ${models.DEFAULT.name}; switch to it first`);
    }
    const id = String(body.id ?? '');
    if (!flasher.listImages().some((x) => x.id === id)) throw httpError(400, 'unknown firmware image');
    if (!flasher.flasherPresent()) throw httpError(400, `ry-flash not found at ${flasher.config().flasher}`);
    // set before flash() starts and cleared only when it has finished, retry waits included,
    // so no other request reopens the keyboard mid-flash (the key action maps go on a handle of its own)
    flashing = true;
    flasher.flash(id, release, undefined, { open: () => require('../keyboard').Keyboard.open({ key: models.DEFAULT.key }) })
      .catch(() => {}).finally(() => { flashing = false; });
    return { started: true };
  },
  'POST /api/analog/get': async () => ({
    bindings: engine.bindings, settings: engine.settings, targets: TARGETS, curves: Object.keys(CURVES), presets: CURVE_PRESETS,
  }),
  'POST /api/analog/set': async (body) => {
    try {
      engine.configure(body.bindings ?? engine.bindings, body.settings ?? engine.settings);
    } catch (e) {
      throw httpError(400, e.message);
    }
    saveAnalog();
    // keep the on-board gamepad in step while it is switched on
    const k = await keyboard();
    let board = null;
    if (k.info.custom) {
      board = await k.getBoardGamepad();
      if (board.enabled) board = await k.setBoardGamepad(boardGamepadFromEngine(board));
    }
    return { bindings: engine.bindings, settings: engine.settings, board };
  },
  // On-board gamepad (open firmware): the analog page's mapping, run by the keyboard.
  'POST /api/gamepad/board/get': async () => {
    const k = await keyboard();
    return { board: k.info.custom ? await k.getBoardGamepad() : null };
  },
  // Only the fields sent change (controller mode on / off, USB mode, keys stop typing, mouse speed): the
  // keyboard's own curve, response and bindings stay as they are. { mapping: 'analog' } (the Gamepad page's
  // "On the keyboard" Save) also writes the Analog page's mapping and response (config/analog.json) to it.
  'POST /api/gamepad/board/set': async (body) => {
    const k = await keyboard();
    if (!k.info.custom) throw httpError(400, 'needs the open firmware');
    const want = { ...(body.enabled !== undefined && { enabled: Boolean(body.enabled) }),
      ...(body.keysStopTyping !== undefined && { keysStopTyping: Boolean(body.keysStopTyping) }),
      ...(body.mouseSpeed !== undefined && { mouseSpeed: intIn(body.mouseSpeed, 20, 5100, 'mouseSpeed') }),
      ...(body.output !== undefined && { output: String(body.output) }) };
    if (body.mapping !== undefined && body.mapping !== 'analog') throw httpError(400, 'mapping is "analog" (the Gamepad page\'s mapping) or left out');
    if (!body.mapping && !Object.keys(want).length) {
      throw httpError(400, 'nothing to change: send enabled, keysStopTyping, output or mouseSpeed');
    }
    try {
      if (body.mapping === 'analog') {
        const cur = await k.getBoardGamepad();
        return { board: await k.setBoardGamepad({ ...boardGamepadFromEngine({ ...cur, ...want }),
          ...(want.output !== undefined && { output: want.output }) }) };
      }
      return { board: await k.setBoardGamepad(want) };
    } catch (e) {
      throw httpError(e.status ?? 400, e.message);
    }
  },
  'GET /api/state': () => state(),
};

// optional features (plugins/<name>/): their API routes and web files
const PLUGINS = features.pluginFeatures();
Object.assign(ROUTES, uiPrefs.routes());      // GET / POST /api/ui-prefs (config/ui.json)
// My profiles: names, saved library, swap, app-linked switching (profile-routes.js)
const myProfiles = profileRoutes({ keyboard, conn, drop, isDeviceError, isFlashing: () => flashing, state, httpError });
Object.assign(ROUTES, myProfiles.routes);
Object.assign(ROUTES, require('./key-blocks-routes').keyBlocksRoutes({ httpError, keyboard }));   // /api/key-blocks: the Blocks workspace (with the program on the keyboard; config/key-blocks.json as cache)
Object.assign(ROUTES, require('./kbcode-routes').kbcodeRoutes({ keyboard, httpError }));   // /api/kbcode/check|apply|docs (docs/KBCODE.md)
typingLearn = require('./typing-learn-routes').typingLearnRoutes({ keyboard, httpError, ensureTravel, maybeStopTravel,
  isFlashing: () => flashing });
Object.assign(ROUTES, typingLearn.routes);   // /api/learn/typing: learn as you type (minitype, Switches > Learn)
Object.assign(ROUTES, require('./fw-builder-routes').fwBuilderRoutes());   // /api/firmware/features|size|build (src/fw-builder.js)
Object.assign(ROUTES, require('./assistant-routes').assistantRoutes({ conn, mcpHost: { profilesChanged: () => myProfiles.sync(),
  selectKeyboard: (key) => ROUTES['POST /api/keyboard']({ key }), selectedKeyboard: () => conn.current?.model?.key ?? selected ?? null } }));   // /api/assistant: the Assistant page, Settings > AI assistant
// feature folders (src/features/) and plugins: their routes, through the registry
for (const [key, h] of Object.entries(features.routes({ keyboard, httpError, intIn, state, conn }))) {
  if (ROUTES[key]) throw new Error(`route ${key} is defined twice`);
  ROUTES[key] = h;
}
ROUTES['GET /api/plugins'] = async () => PLUGINS.map((p) => ({ name: p.name ?? p.id, scripts: p.scripts, styles: p.styles }));

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(httpError(413, 'body too large')); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(httpError(400, 'invalid JSON')); }
    });
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
}

function serveStatic(req, res) {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const plug = /^\/plugins\/([\w-]+)\/(.+)$/.exec(rel);
  const p = plug && PLUGINS.find((x) => x.id === plug[1]);
  const base = p ? p.webDir : STATIC;
  const file = path.normalize(path.join(base, p ? plug[2] : rel === '/' ? 'index.html' : rel));
  if (plug && !p) return sendJson(res, 404, { error: 'not found' });
  if (!file.startsWith(base + path.sep)) return sendJson(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) return sendJson(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

async function handle(req, res) {
  // Host check blocks DNS-rebinding pages from reaching the API.
  const port = server.address()?.port ?? PORT;
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) {
    return sendJson(res, 421, { error: 'unexpected host' });
  }
  const route = `${req.method} ${new URL(req.url, 'http://x').pathname}`;
  // Same-origin only: refuse requests a foreign page's script could send.
  if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
    return sendJson(res, 403, { error: 'cross-origin request refused' });
  }
  if (route === 'GET /api/analog') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify(engine.state())}

`);
    req.on('close', () => removeAnalogClient(res));
    return addAnalogClient(res).catch((e) => { res.write(`event: error
data: ${JSON.stringify(e.message)}

`); res.end(); });
  }
  if (route === 'GET /api/travel') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(': ok\n\n');
    req.on('close', () => removeTravelClient(res));
    return addTravelClient(res).catch((e) => { res.write(`event: error\ndata: ${JSON.stringify(e.message)}\n\n`); res.end(); });
  }
  const handler = ROUTES[route];
  if (!handler) return req.method === 'GET' ? serveStatic(req, res) : sendJson(res, 404, { error: 'not found' });
  try {
    // a GET's query string (?key=W) arrives as its body; callRoute reopens a stale handle (connection.js)
    const body = req.method === 'GET' ? Object.fromEntries(new URL(req.url, 'http://x').searchParams) : await readBody(req);
    sendJson(res, 200, await callRoute(route, body));
  } catch (e) {
    sendJson(res, e.status || 500, { error: e.message });
  }
}

// One API call: also how the browser build (web-build/main.js) answers the page's fetch.
// A device error drops the keyboard (bad input keeps it); a stale handle reopens and the
// handler runs once more when nothing was sent (connection.js).
async function callRoute(route, body = {}) {
  const handler = ROUTES[route];
  if (!handler) throw httpError(404, 'not found');
  return conn.run(() => handler(body), (e) => (isDeviceError(e) ? drop() : undefined));
}

// Anything the handler throws ends as an answer, never as an unhandled rejection:
// a malformed URL (GET /%) is the client's fault, the rest is logged.
const server = http.createServer((req, res) => handle(req, res).catch((e) => {
  const bad = e instanceof URIError || e?.code === 'ERR_INVALID_URL';
  if (!bad) console.error('request failed:', e);
  if (res.headersSent) return res.end();
  sendJson(res, bad ? 400 : 500, { error: bad ? 'malformed URL' : e.message });
}));

if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => console.log(`max68he web UI: http://127.0.0.1:${PORT}`));
  typingLearn.start();   // learn as you type: its stream and apply timers
  myProfiles.sync();                            // app-linked profiles, when switched on
  // A stray error is logged instead of ending the server; during a flash it also goes
  // into the flash log so the page shows it.
  for (const ev of ['unhandledRejection', 'uncaughtException']) {
    process.on(ev, (e) => {
      console.error(`${ev}:`, e);
      if (flasher.job.running) flasher.job.log.push(`Web server error during the flash: ${e?.message ?? e}`);
    });
  }
  process.on('SIGINT', async () => {
    for (const c of [...travelClients, ...analogClients]) c.end();
    if (analogTimer) clearInterval(analogTimer);
    if (travelStop) await travelStop().catch(() => {});
    await drop();
    process.exit(0);
  });
}

// streams: the browser build's EventSource stand-in subscribes like a response object would
const streams = { addTravelClient, removeTravelClient, addAnalogClient, removeAnalogClient, analogState: () => engine.state() };

module.exports = { server, ROUTES, callRoute, streams, whileFlashing };
