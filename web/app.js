// MAX68HE web UI. Talks to src/web/server.js.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];


const st = { keys: [], switches: [], lighting: null, profile: 0, selected: new Set(), view: 'actuation',
  fn: new Map(), pollingRateHz: null, functions: [], features: [] };
const keyEls = new Map(); // slot -> element
const FULL_TRAVEL_MM = 3.6;
// Pages are objects (web/ui/page.js, App.page.define); their board hooks are in App.views[view]: paint, keyDown, keyDrag, selection.
const view = () => window.App?.views?.[st.view];

// ---- api and connection ----------------------------------------------------------

let connected = null;

// Every request is logged (web/log.js): writes as "[apply] <page>: <what> -> ok (ms)", reads at debug
// level, failures with the reason. opts.page names the action when the open page is not the one doing it.
async function api(method, url, body, opts = {}) {
  let res;
  const t0 = performance.now();
  const done = (ok, error, status) => App.log?.request({ method, url, body, ok, error, status, ms: Math.round(performance.now() - t0),
    page: opts.page ?? (pages.has(st.view) ? pages.title(st.view) : ''), nameOf: (s) => st.keys.find((k) => k.slot === s)?.name });
  try {
    res = await fetch(url, {
      method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
  } catch {
    setConnected(false, 'The web UI server is not running.');
    done(false, 'the web UI server is not running');
    throw new Error('Lost contact with the web UI server');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status >= 500 && url !== '/api/ping') checkConnection();
  if (!res.ok) {
    const why = data.error || res.statusText || `HTTP ${res.status}`;
    done(false, why, res.status);
    throw Object.assign(new Error(why), { status: res.status });
  }
  done(true);
  return data;
}

let pingTimer = null;
async function checkConnection() {
  try {
    await api('POST', '/api/ping');
    if (connected === false) {
      setConnected(true);
      applyState(await api('GET', '/api/state'));
      toast('Keyboard connected again');
    }
  } catch (e) {
    setConnected(false, e.message);
  }
}

function setConnected(ok, why = '') {
  connected = ok;
  const s = $('#status');
  s.classList.toggle('down', !ok);
  $('#status-text').textContent = ok ? `USB · ${st.pollingRateHz ?? '?'} Hz`
    : /web UI server/.test(why) ? 'Web UI server stopped' : 'Keyboard not connected';
  s.title = ok ? '' : why;
  $('#reconnect').hidden = ok;
  clearInterval(pingTimer);
  if (!ok) pingTimer = setInterval(checkConnection, 3000);   // reconnects on its own once it is back
}

// every toast is also a console line: what just happened, or why it failed
function toast(msg, err = false, log = true) {
  if (log) App.log?.(err ? 'error' : 'done', msg, undefined, err ? 'warn' : 'info');
  const t = $('#toast');
  t.textContent = msg;
  t.className = `show${err ? ' err' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.className = ''; }, err ? 5000 : 2500);
}

// Runs fn with el dimmed. A failure stays visible in el's panel until the next success.
// Returns true when fn finished (callers that go on afterwards check it).
async function busy(el, label, fn) {
  el.classList.add('busy');
  el.setAttribute('aria-busy', 'true');
  if (label) { toast(label, false, false); App.log.debug('busy', label); }
  try {
    await fn();
    App.ui.showError(el, null);
    return true;
  } catch (e) {
    toast(e.message, true);
    App.ui.showError(el, e.message);
    return false;
  } finally { el.classList.remove('busy'); el.removeAttribute('aria-busy'); }
}

const fwText = () => (st.info ? `${st.info.firmware.slice(0, -2)}.${st.info.firmware.slice(-2)}` : '');

// ---- keyboard drawing ------------------------------------------------------

function slotForName(name) {
  const k = st.keys.find((x) => x.name === name);
  return k ? k.slot : null;
}

// Key unit that makes the 16-unit-wide board fill its card (34..68 px).
function fitUnit() {
  const css = getComputedStyle(document.documentElement);
  const gap = parseFloat(css.getPropertyValue('--gap')) || 5;
  const avail = $('.board-wrap').clientWidth - 28 - 15 * gap;
  const u = Math.max(34, Math.min(68, Math.floor(avail / 16)));
  document.documentElement.style.setProperty('--u', `${u}px`);
  return { u, gap };
}

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (st.keys.length) drawKeyboard(); }, 120);
});

function drawKeyboard() {
  const kbEl = $('#keyboard');
  kbEl.textContent = '';
  keyEls.clear();
  const { u: unit, gap } = fitUnit();
  for (const row of window.LAYOUT) {
    const r = document.createElement('div');
    r.className = 'krow';
    for (const [spec, w = 1] of row) {
      const name = typeof spec === 'string' ? spec : spec.name ?? null;
      const slot = typeof spec === 'string' ? slotForName(spec) : spec.slot;
      const el = document.createElement('div');
      el.className = 'key';
      el.style.width = `${w * unit + (w - 1) * gap}px`;
      el.innerHTML = '<div class="fill"></div><div class="mark"></div><div class="bar"></div><span class="label"></span><span class="val"></span>';
      $('.label', el).textContent = name ? (window.LABELS[name] ?? name) : spec.label;
      if (slot === null || slot === undefined) el.classList.add('empty');
      else {
        el.dataset.slot = slot;
        el.dataset.name = name ?? spec.label;
        keyEls.set(slot, el);
      }
      r.append(el);
    }
    kbEl.append(r);
  }
  bindSelection(kbEl);
  paintKeys();
}

function paintKeys() {
  for (const [slot, el] of keyEls) {
    const s = st.switches[slot];
    if (!s) continue;
    el.classList.toggle('sel', st.selected.has(slot));
    el.classList.remove('partner');
    const val = $('.val', el);
    val.title = ''; $('.bar', el).style.width = '0';
    if (view()?.paint?.(slot, el)) continue; // the page drew this key (pages/switches.js…)
    el.style.color = '';
    val.textContent = '';
    el.style.background = 'var(--cap)';
    $('.mark', el).style.top = `${(s.actuation / FULL_TRAVEL_MM) * 100}%`;   // the actuation line (Analog view)
  }
  $('#keyboard').classList.toggle('view-travel', st.view === 'travel');
}

// Click toggles; dragging paints the state of the first key across others.
function bindSelection(kbEl) {
  let painting = null;
  kbEl.onpointerdown = (e) => {
    const el = e.target.closest('.key[data-slot]');
    if (!el) return;
    const slot = Number(el.dataset.slot);
    if (view()?.keyDown?.(slot, e)) { painting = 'module'; return; }
    if (!view()?.multiSelect && App.page.get(st.view)?.selects !== 'many') return;
    painting = !st.selected.has(slot);
    setSelected(slot, painting);
  };
  kbEl.onpointerover = (e) => {
    if (painting === null) return;
    const el = e.target.closest('.key[data-slot]');
    if (!el) return;
    if (painting === 'module') { view()?.keyDrag?.(Number(el.dataset.slot)); return; }
    setSelected(Number(el.dataset.slot), painting);
  };
  window.onpointerup = () => { painting = null; };
}

function setSelected(slot, on) {
  if (on) st.selected.add(slot); else st.selected.delete(slot);
  onSelectionChange();
}

function onSelectionChange() {
  paintKeys();
  view()?.selection?.();
}

// ---- header -----------------------------------------------------------------

function drawProfiles() {
  const box = $('#profiles');
  box.innerHTML = '<span class="muted">Profile</span>';
  for (let p = 0; p < 4; p++) {
    const b = document.createElement('button');
    const meta = App.profileMeta?.onboard?.[p];   // names and colours from My profiles (my-profiles.js)
    b.textContent = meta?.name ?? `Profile ${p + 1}`;
    if (meta?.color) b.style.setProperty('--profile-color', meta.color);
    b.className = p === st.profile ? 'on' : '';
    b.setAttribute('aria-pressed', p === st.profile);
    b.onclick = () => {
      if (p === st.profile || !App.ui.confirmLeave(() => b.onclick())) return;
      busy(box, `Switching to profile ${p + 1}…`, async () => {
        applyState(await api('POST', '/api/profile', { profile: p }));
        toast(`Profile ${p + 1}: every page now shows its settings`);
      });
    };
    box.append(b);
  }
}

function applyState(s) {
  Object.assign(st, { keys: s.keys, switches: s.switches, lighting: s.lighting, profile: s.profile,
    fn: new Map(s.fn.map((x) => [x.slot, x.name])), pollingRateHz: s.pollingRateHz, functions: s.functions, keyNames: s.keyNames ?? [],
    info: s.info, options: s.options, memory: s.memory ?? null,
    layers: (s.layers ?? [[], [], []]).map((l) => new Map(l.map((x) => [x.slot, x.name]))), fwOptions: s.fwOptions,
    openModes: s.openModes ?? {}, features: s.features ?? [], hostApi: s.hostApi ?? 0,
    fnLayers: (s.fnLayers ?? [[], [], []]).map((l) => new Map(l.map((x) => [x.slot, x.name]))) });
  // open-firmware pages stay clickable; the page itself says what it needs
  drawNav();
  drawTabs();
  window.LAYOUT = window.LAYOUTS[s.info.model] ?? window.LAYOUTS.max68he;
  $('#model-name').textContent = s.info.modelName ?? 'MAX68HE';
  $('#board').textContent = `${s.info.model === 'x82he' ? '' : 'X68MAX · '}fw ${fwText()}${s.info.custom ? ' (open)' : ''}`;
  window.MemBar?.render($('#mem-bar'), s.memory, s.info.custom);
  setConnected(true);
  drawProfiles();
  drawKeyboard();
  onSelectionChange();
  showPage();
  for (const p of mountedPages()) { try { p.state(st); } catch (e) { console.error(e); } }
  window.dispatchEvent(new Event('statechange'));   // every loaded page fills itself from the state
}

// ---- pages --------------------------------------------------------------------
// Pages register with App.page({ id, group, label, … }) (web/pages/index.js, plugins); the nav, the
// tab row, the title and the hint come from the registrations. A page's files load the first
// time it opens (script tags, in order); its panels show on it through data-views="<id>".

const pages = window.PageCore.createRegistry();

function page(p) {
  if (p.schema && !p.files) p = { ...p, files: ['ui/schema-form.js'] };   // App.SchemaPage draws it
  const e = pages.add(p);
  pageRules();
  if (started) drawNav();
  return e;
}

// panels listed in data-views show only on those pages; some pages hide the board
function pageRules() {
  let css = $('#page-rules');
  if (!css) document.head.append(css = Object.assign(document.createElement('style'), { id: 'page-rules' }));
  css.textContent = pages.all().map(({ id, board }) => `body[data-view="${id}"] [data-views]:not([data-views~="${id}"]) { display: none !important; }`
    + (board ? '' : `\nbody[data-view="${id}"] .board-wrap { display: none; } body[data-view="${id}"] .hint { margin-bottom: 0; }`)).join('\n');
}

function drawNav() {
  const nav = $('nav');
  nav.textContent = '';
  const on = pages.top(st.view);
  for (const g of pages.nav()) {
    if (g.group) nav.append(Object.assign(document.createElement('p'), { className: 'nav-group', textContent: g.group }));
    for (const e of g.pages) {
      const b = Object.assign(document.createElement('button'), { type: 'button' });
      b.innerHTML = '<span class="ico" aria-hidden="true"></span>';
      b.firstChild.textContent = e.icon;
      b.append(e.label);
      b.dataset.view = e.id;
      if (e.blurb) b.title = e.blurb;
      b.classList.toggle('on', e.id === on);
      b.classList.toggle('needs-fw', Boolean(st.info && pageReason(e.id)));
      b.setAttribute('aria-current', e.id === on ? 'page' : 'false');
      b.onclick = () => goto(e.id);
      nav.append(b);
    }
  }
}

// the tab row of a page with tabs (RGB settings, Advanced keys, Firmware…)
function drawTabs() {
  const box = $('#page-tabs');
  const top = pages.get(pages.top(st.view));
  const ids = top?.tabRow === false ? [] : pages.tabs(st.view);
  box.hidden = !ids.length;
  box.setAttribute('aria-label', top?.label ?? '');
  box.replaceChildren(...ids.map((id) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: pages.get(id).tab });
    b.dataset.goto = id;
    const why = st.info && pageReason(id);   // a tab that needs the open firmware this keyboard lacks: dimmed, says why
    b.classList.toggle('needs-fw', Boolean(why));
    if (why) b.title = why;
    return b;
  }));
  $$('[data-goto]').forEach((x) => x.classList.toggle('on', x.dataset.goto === st.view));
}

// Pages that need the open firmware (openFw, api = minimum host API).
function pageReason(id) {
  const e = pages.get(id);
  if (!e?.openFw) return null;
  const ok = (st.features ?? []).includes('optionsLayers') && (st.hostApi ?? 0) >= Number(e.api ?? 1);
  return ok ? null : App.ui.firmwareReason(e.label);
}

function showPage() {
  const e = pages.get(st.view);
  $('#hint').textContent = (typeof e?.hint === 'function' ? e.hint() : e?.hint) ?? '';
  const title = pages.title(st.view);
  $('#page-title').textContent = title;
  const model = st.info?.modelName ?? 'MAX68HE';
  document.title = `${title} · ${model}`;
}

// A page module puts its markup on the page with App.page.mount(id, html): panels go in the page's
// slot in .panels (where: 'head' = the title row), slots in nav order, so panels keep their order
// whichever page loads first.
function mount(id, html, where = 'panels') {
  const host = where === 'head' ? $('.stage-head') : $('.panels');
  const order = pages.all().map((e) => e.id);
  let slot = $(`:scope > .page-slot[data-slot="${id}"]`, host);
  if (!slot) {
    slot = Object.assign(document.createElement('div'), { className: 'page-slot' });
    slot.dataset.slot = id;
    const next = [...host.children].find((c) => c.classList.contains('page-slot') && order.indexOf(c.dataset.slot) > order.indexOf(id));
    host.insertBefore(slot, next ?? null);
  }
  slot.insertAdjacentHTML('beforeend', html);
  return slot;
}

// ---- page objects (ui/page.js) ----
const pageObjs = new Map();       // view id -> its Page

// App.page.define('id' | ['view', …], class extends App.Page {…}): the page object draws those views;
// its board hooks go to App.views; it mounts at once (its module loads on the first visit).
function define(views, Cls) {
  views = [].concat(views);
  const p = new Cls(views);
  const hooks = {};
  for (const k of ['paint', 'keyDown', 'keyDrag', 'selection']) if (typeof p[k] === 'function') hooks[k] = (...args) => p[k](...args);
  if (p.multiSelect) hooks.multiSelect = true;
  for (const v of views) {
    pageObjs.set(v, p);
    if (Object.keys(hooks).length) { App.views = App.views ?? {}; App.views[v] = hooks; }
  }
  try { p.mount(); } catch (e) { console.error(`page ${views[0]}:`, e); toast(`${views[0]}: ${e.message}`, true); }
  return p;
}
const mountedPages = () => [...new Set(pageObjs.values())].filter((p) => p.mounted);

// ---- lazy loading ----
const doneFiles = new Set();      // loaded
const pageLoads = new Map();      // page id -> Promise (its files loaded, its page defined)
let loadQueue = Promise.resolve(); // one page loads at a time (files they share load once)

// one <script> / <link> per file, ever (pages and editors share this: Blockly, CodeMirror…)
const fileLoads = new Map();
function loadFile(src) {
  if (!fileLoads.has(src)) fileLoads.set(src, new Promise((resolve, reject) => {
    const el = src.endsWith('.css')
      ? Object.assign(document.createElement('link'), { rel: 'stylesheet', href: src })
      : Object.assign(document.createElement('script'), { src, async: false });
    el.onload = resolve;
    el.onerror = () => { fileLoads.delete(src); reject(new Error(`Could not load ${src}${src.startsWith('vendor/') ? ' (run npm install: it copies Blockly and CodeMirror into web/vendor)' : ''}`)); };
    (src.endsWith('.css') ? document.head : document.body).append(el);
  }));
  return fileLoads.get(src);
}
// files in order (a library, then what uses it)
async function loadFiles(list) { for (const f of list) await loadFile(f); }

// a page's files (and the pages it needs), once; its module defines the page, which mounts and gets the state
async function loadPage(id) {
  const pid = pages.resolve(id);
  if (!pid) return;
  if (!pageLoads.has(pid)) {
    pageLoads.set(pid, loadQueue = loadQueue.then(async () => {
      const todo = pages.plan(pid).files.filter((f) => !doneFiles.has(f));
      for (const f of todo) { await loadFile(f); doneFiles.add(f); }
      const e = pages.get(pid);
      if (e.schema && !pageObjs.has(pid)) define(pid, App.SchemaPage);   // a page that is only a schema block
    }).catch((e) => { pageLoads.delete(pid); toast(e.message, true); }));
  }
  return pageLoads.get(pid);
}

function goto(id) {
  const to = pages.resolve(id);
  if (!to) { App.log.warn('ui', `no page "${id}"`); return false; }
  if (to === st.view) return true;
  if (!App.ui.confirmLeave(to, () => goto(to))) return false;
  App.ui.closePicker();
  const was = pageObjs.get(st.view);
  if (was && was !== pageObjs.get(to) && was.shown) was._hide();
  st.view = to;
  document.body.dataset.view = to;
  App.log.debug('page', to === id ? to : `${id} -> ${to}`);
  try { history.replaceState(null, '', `#${to}`); } catch { /* file:// or sandboxed */ }
  drawNav();
  drawTabs();
  showPage();
  const sel = pages.get(to).selects;
  if (!sel) st.selected.clear();                                      // this page doesn't select keys
  else if (sel !== 'many' && !view()?.multiSelect && st.selected.size > 1) st.selected.clear();
  const shown = () => {
    if (st.view !== to) return;
    pageObjs.get(to)?._show(to);
    onSelectionChange();
    window.dispatchEvent(new CustomEvent('pagechange', { detail: to }));
  };
  if (pages.plan(to).files.every((f) => doneFiles.has(f))) shown();   // loaded already: at once, as before
  else loadPage(to).then(shown);
  return true;
}


let started = false;

async function init() {
  started = true;
  const first = pages.resolve(decodeURIComponent(location.hash.slice(1))) ?? 'actuation';   // #rt opens Rapid trigger
  st.view = first;
  document.body.dataset.view = first;
  // tab rows and links to other pages, also in panels that load later
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-goto]'); if (b) goto(b.dataset.goto); });
  // a link or a typed #id opens that page (old ids too)
  window.addEventListener('hashchange', () => { const id = decodeURIComponent(location.hash.slice(1)); if (id) goto(id); });
  $('#reconnect').onclick = () => busy($('#status'), 'Looking for the keyboard…', async () => {
    applyState(await api('GET', '/api/state'));
    toast('Keyboard connected');
  });
  drawNav();
  drawTabs();
  showPage();
  const opened = loadPage(first);
  try {
    applyState(await api('GET', '/api/state'));
  } catch (e) {
    $('#board').textContent = 'not connected';
    $('#mem-bar').hidden = true;
    setConnected(false, e.message);
    toast(e.message, true);
  }
  opened.then(() => {
    if (st.view !== first) return;
    pageObjs.get(first)?._show(first);
    onSelectionChange();
    window.dispatchEvent(new CustomEvent('pagechange', { detail: first }));
  });
  loadKeyboards();
  window.addEventListener('focus', loadKeyboards);   // one plugged in meanwhile
  loadPlugins();
}


// ---- keyboard switcher (shown when more than one supported keyboard is plugged in) ----

async function loadKeyboards() {
  let r;
  try { r = await api('GET', '/api/keyboards'); } catch { return; }
  const sel = $('#kb-pick');
  sel.replaceChildren(...r.keyboards.map((k) => new Option(k.name, k.key)));
  sel.value = r.selected ?? '';
  sel.hidden = r.keyboards.length < 2;
  sel.onchange = async () => {
    const want = sel.value;
    if (!App.ui.confirmLeave(() => { sel.value = want; sel.onchange(); })) { sel.value = r.selected ?? ''; return; }
    try {
      await api('POST', '/api/keyboard', { key: sel.value });
      location.reload();   // every page reloads its data from the other keyboard
    } catch (e) {
      sel.value = r.selected ?? '';
      toast(e.message, true);
    }
  };
}

// ---- plugins (optional features shipped in plugins/<name>/, see src/plugins.js) ----

// The plugin call from before App.page; kept for plugins and the web version. Their panels carry
// data-views="<id>" and are already loaded.
function addView({ id, label, icon = '•', after, title = label, hint = '', board = true }) {
  page({ id, label, icon, after, title, hint, board });
  return $(`nav button[data-view="${id}"]`);
}

async function loadPlugins() {
  let list = [];
  try { list = await api('GET', '/api/plugins'); } catch { return; }
  for (const p of list) {
    for (const href of p.styles ?? []) document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href }));
    for (const src of p.scripts ?? []) document.body.append(Object.assign(document.createElement('script'), { src }));
  }
}

// Shared with the feature modules (keymap.js, paint.js, macros.js…).
window.App = Object.assign(window.App || {}, {
  st, keyEls, api, toast, busy, paintKeys, refreshStatus: () => { if (connected) setConnected(true); }, applyState, onSelectionChange, $, $$, addView, goto, pageReason, fwText, drawProfiles, showPage,
  page: Object.assign(page, { get: pages.get, resolve: pages.resolve, tabs: pages.tabs, load: loadPage, mount, define, loadFiles, object: (id) => pageObjs.get(pages.resolve(id)), registry: pages }),
});

// pages/index.js registers the pages after this file; everything starts once the page is parsed
document.addEventListener('DOMContentLoaded', init);
