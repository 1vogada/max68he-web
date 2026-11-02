// One console logger for the web UI: App.log(category, message, data, level).
//   [apply] Switches: 4 keys, actuation 1.20 mm -> ok (230 ms)      a write to the keyboard (info)
//   [read] GET /api/state -> ok (41 ms)                              a read (debug: hidden unless
//                                                                    Settings > Interface > Debug lines)
//   [apply] Lighting: mode 3 -> failed (12 ms): <reason>             errors always show, with details
// App.api logs every request through here (app.js); pages log their own actions (App.log('flash', …)).
// Secrets never reach the console: API keys, tokens and passwords are replaced by "(hidden)".
// The core (createLogger, describe, isRead, redact) has no DOM, for the Node tests.
(function (root) {
  const SECRET = /^(api_?key|apikey|token|secret|password|passphrase|authorization|auth)$/i;
  // routes whose whole body is a secret (the DeepSeek key)
  const SECRET_ROUTES = [/\/api\/assistant\/key$/];

  // a copy of data with secrets replaced (objects and arrays, any depth)
  function redact(data, url = '') {
    if (SECRET_ROUTES.some((re) => re.test(url)) && data && typeof data === 'object') {
      return Object.fromEntries(Object.keys(data).map((k) => [k, '(hidden)']));
    }
    const walk = (v, depth) => {
      if (depth > 6 || v === null || typeof v !== 'object') return v;
      if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET.test(k) ? '(hidden)' : walk(x, depth + 1)]));
    };
    return walk(data, 0);
  }

  // POSTs that only read (the keyboard answers, nothing changes)
  const READ_POSTS = [/\/(get|list|status|preview|size|ping|state)$/, /^\/api\/(texts|export|stats|scan-stats|scan-rate|kbcode\/check)$/,
    /^\/api\/assistant\/(chat|reset)$/];
  function isRead(method, url, body) {
    const m = String(method).toUpperCase();
    if (m === 'GET' || m === 'HEAD') return true;
    const path = String(url).split('?')[0];
    if (path === '/api/calibration') return body?.action === 'status';
    return m === 'POST' && READ_POSTS.some((re) => re.test(path));
  }

  const MM = /^(actuation|release|press|rtPress|rtRelease|deadzone|depth|top|bottom|from|to)$/;
  const num = (k, v) => (MM.test(k) ? `${v.toFixed(2)} mm` : String(v));
  // a short "what changed" for a request body: "4 keys, actuation 1.20 mm, rt on"
  function describe(url, body, nameOf = null) {
    body = redact(body, url);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return body == null ? '' : String(body).slice(0, 80);
    const parts = [];
    const keyName = (s) => (nameOf?.(s) ?? `slot ${s}`);
    for (const [k, v] of Object.entries(body)) {
      if (parts.length >= 6) { parts.push('…'); break; }
      if (k === 'slots' && Array.isArray(v)) parts.push(v.length === 1 ? keyName(v[0]) : `${v.length} keys`);
      else if (k === 'slot' && Number.isInteger(v)) parts.push(keyName(v));
      else if (k === 'confirm') continue;
      else if (typeof v === 'boolean') parts.push(`${k} ${v ? 'on' : 'off'}`);
      else if (typeof v === 'number') parts.push(`${k} ${num(k, v)}`);
      else if (typeof v === 'string') parts.push(`${k} ${v.length > 40 ? `"${v.slice(0, 37)}…" (${v.length} chars)` : JSON.stringify(v)}`);
      else if (Array.isArray(v)) parts.push(`${k}: ${v.length} item${v.length === 1 ? '' : 's'}`);
      else if (v && typeof v === 'object') parts.push(`${k}: ${Object.keys(v).length} field${Object.keys(v).length === 1 ? '' : 's'}`);
    }
    return parts.join(', ');
  }

  // out: a console-like object; debug(): are debug lines shown
  function createLogger({ out = console, debug = () => false, keep = 300 } = {}) {
    const history = [];
    function log(category, message, data, level = 'info') {
      const line = `[${category}] ${message}`;
      const entry = { time: Date.now(), level, category, message, line, ...(data !== undefined && { data: redact(data) }) };
      history.push(entry);
      if (history.length > keep) history.splice(0, history.length - keep);
      if (level === 'debug' && !debug()) return entry;
      const fn = { error: out.error, warn: out.warn, debug: out.debug ?? out.log, info: out.info ?? out.log }[level] ?? out.log;
      if (entry.data !== undefined) fn.call(out, line, entry.data); else fn.call(out, line);
      return entry;
    }
    log.info = (c, m, d) => log(c, m, d, 'info');
    log.debug = (c, m, d) => log(c, m, d, 'debug');
    log.warn = (c, m, d) => log(c, m, d, 'warn');
    log.error = (c, m, d) => log(c, m, d, 'error');
    log.history = history;
    // one request: "[apply] Switches: 4 keys, actuation 1.20 mm -> ok (230 ms)"; reads at debug level
    log.request = ({ method, url, body, page, ok, ms, error, status, nameOf }) => {
      const read = isRead(method, url, body);
      const what = describe(url, body, nameOf);
      const head = read ? `${String(method).toUpperCase()} ${url}` : `${page ? `${page}: ` : ''}${what || `${String(method).toUpperCase()} ${url}`}`;
      const tail = ok ? `-> ok (${ms} ms)` : `-> failed (${ms} ms): ${error}`;
      const detail = ok ? undefined : { method, url, status, body: redact(body, url) };
      return log(read ? 'read' : 'apply', `${head} ${tail}`, detail,
        ok ? (read ? 'debug' : 'info') : 'error');
    };
    return log;
  }

  const api = { createLogger, describe, isRead, redact };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ---- the page's logger ----
  const App = (root.App = root.App || {});
  const KEY = 'max68he.debugLog';
  let debugOn = false;
  try { debugOn = localStorage.getItem(KEY) === '1'; } catch { /* storage off */ }
  App.log = createLogger({ debug: () => debugOn });
  App.log.setDebug = (on) => {
    debugOn = Boolean(on);
    try { localStorage.setItem(KEY, debugOn ? '1' : '0'); } catch { /* storage off */ }
    App.log.info('ui', `debug lines ${debugOn ? 'on' : 'off'}`);
  };
  App.log.debugOn = () => debugOn;
  App.LogCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
