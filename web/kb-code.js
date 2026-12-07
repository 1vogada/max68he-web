// Key wizard page (view 'wizard'), tab Code (web/key-blocks.js switches the tabs): the keyboard described
// in a short JavaScript script that calls the global `kb` API (kbcode). Check: POST /api/kbcode/check shows
// what would change and the errors (gutter markers + a list); Apply: POST /api/kbcode/apply, then the page
// reloads its state. Docs, examples and the `kb` names for autocomplete come from GET /api/kbcode/docs
// (its .d.ts text). A server without those routes (404) says so and the editor still works.
// CodeMirror 5 (web/vendor/codemirror, copied by scripts/vendor-codemirror.js) loads when the tab first
// opens. The draft is kept on this PC (browser storage) with the save bar: Ctrl+S keeps it, Ctrl+Enter checks.
// While Code is open, a click on the board puts that key's name in the script.
// IDE parts (src/features/ide/, read only): quoted key / mode / colour / effect names complete from
// GET /api/ide/names, inside kb.onKeyboard its own API completes; errors show as you type (POST /api/ide/lint,
// never opens the keyboard); "From the keyboard" (and a first visit with no draft) opens the one stored setup
// (GET /api/ide/setup: the stored script + the maps in the program); the Simulate panel is web/kb-sim.js.
// Pure helpers (string context, .d.ts reader, docs renderer, maps -> script): web/kb-ide-core.js.
(() => {
  const App = (window.App = window.App || {});
  const $ = (s, el) => App.$(s, el);
  const V = 'vendor/codemirror/';
  const FILES = ['lib/codemirror.js', 'mode/javascript/javascript.js', 'addon/edit/matchbrackets.js', 'addon/edit/closebrackets.js',
    'addon/hint/show-hint.js', 'addon/hint/javascript-hint.js', 'addon/lint/lint.js'];
  const STYLES = ['lib/codemirror.css', 'addon/hint/show-hint.css', 'addon/lint/lint.css'];
  const DRAFT_KEY = 'max68he.kbCode';
  const MISSING = 'The code engine is not available in this server yet.';
  const STARTER = '// Describe the keyboard with kb. Check (Ctrl+Enter) shows what would change; Apply writes it.\n'
    + '// Docs and Examples are above; a click on a key of the board puts its name here.\n\n';

  const S = {
    visible: false, ready: null, cm: null, docs: null, docsReq: null, dts: { globals: {}, types: {} },
    check: null, errors: [], applied: null, missing: false, used: new Set(), usedTimer: null,
    names: null, namesReq: null, boardModes: [], modeList: [], lintTimer: null, lintSeq: 0, lintOff: false, setup: null,
  };
  let tracker;
  const esc = App.ui.esc;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  // ---- loading ---------------------------------------------------------------------------------


  function boot() {
    S.ready ??= (async () => {
      await App.page.loadFiles([...STYLES, ...FILES].map((f) => V + f));   // in order: CodeMirror, then its mode and addons
      const CM = window.CodeMirror;
      const draft = readDraft();
      S.cm = CM($('#kc-editor'), {
        value: draft ?? STARTER, mode: 'javascript', theme: 'kb', lineNumbers: true, indentUnit: 2, tabSize: 2, matchBrackets: true, autoCloseBrackets: true,
        gutters: ['CodeMirror-lint-markers', 'CodeMirror-linenumbers'],
        lint: { getAnnotations: annotations, lintOnChange: false },
        hintOptions: { hint: allHints, completeSingle: false },
        extraKeys: { 'Ctrl-Enter': check, 'Cmd-Enter': check, 'Ctrl-S': keep, 'Cmd-S': keep, 'Ctrl-Space': 'autocomplete' },
      });
      S.cm.on('change', (cm, ch) => {
        if (ch.origin !== 'setValue') tracker.mark();
        drawResult();
        clearTimeout(S.usedTimer);
        S.usedTimer = setTimeout(usedKeys, 300);
        lintSoon();
        drawSetup();
      });
      // after "kb." (or a chained call's dot) the kb names pop up by themselves
      S.cm.on('inputRead', (cm, ch) => {
        if (cm.state.completionActive || !/^[\w$.'"]$/.test(ch.text.join(''))) return;
        const auto = (c) => allHints(c, { js: false });
        if (auto(cm)?.list.length) cm.showHint({ hint: auto, completeSingle: false });
      });
      $('#kc-status').textContent = draft !== null ? 'Your draft from this PC.' : 'A new script: Examples and "From the keyboard" give you a start.';
      usedKeys();
      loadDocs();
      loadNames();
      lintSoon();
      // no draft: the editor opens on what the keyboard holds (the one stored setup), not on an empty script
      if (draft === null) setTimeout(() => fromKeyboard({ quiet: true }).catch(() => {}));
    })().catch((e) => { S.ready = null; $('#kc-status').textContent = e.message; App.ui.showError($('#kc-panel'), e.message); throw e; });
    return S.ready;
  }

  // the kbcode routes: a 404 means this server has no code engine yet
  // (its own fetch: a check's errors come back with a 400 and are drawn, not thrown; logged as App.api's)
  async function kbApi(method, url, body) {
    let res;
    const t0 = performance.now();
    const log = (ok, error) => App.log?.request({ method, url, body: body && { ...body, ...(body.code !== undefined && { code: `${body.code.split(/\r?\n/).length} lines` }) },
      ok, error, page: 'Code', ms: Math.round(performance.now() - t0) });
    try {
      res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    } catch { log(false, 'the web UI server is not running'); throw new Error('Lost contact with the web UI server'); }
    const data = await res.json().catch(() => null);
    if (res.status === 404 && (!data || data.error === 'not found')) { log(false, MISSING); setMissing(true); throw new Error(MISSING); }
    if (!res.ok && !data?.errors) { log(false, data?.error || res.statusText); throw new Error(data?.error || res.statusText); }
    log(!data?.errors?.length, data?.errors?.length ? `${data.errors.length} error(s): ${data.errors[0].message ?? data.errors[0]}` : undefined);
    setMissing(false);
    return data ?? {};
  }
  function setMissing(on) {
    if (S.missing === on) return;
    S.missing = on;
    const st = $('#kc-status');
    st.textContent = on ? `${st.textContent.replace(` ${MISSING}`, '')} ${MISSING}` : st.textContent.replace(` ${MISSING}`, '');
    drawResult();
  }

  function loadDocs() {
    S.docsReq ??= kbApi('GET', '/api/kbcode/docs').then((d) => {
      S.docs = d;
      S.dts = parseDts(d.dts ?? '');
      const sel = $('#kc-examples');
      sel.replaceChildren(new Option('Examples…', ''), ...(d.examples ?? []).map((x, i) => new Option(x.name, String(i))));
      sel.disabled = !(d.examples ?? []).length;
      drawDocs();
    }).catch((e) => {
      S.docsReq = null;                       // asked again when Docs or Examples is used
      const sel = $('#kc-examples');
      sel.replaceChildren(new Option(S.missing ? 'No examples yet' : 'Examples…', ''));
      $('#kc-md').innerHTML = `<p class="muted small">${esc(e.message)}</p>`;
    });
    return S.docsReq;
  }

  // ---- the draft (this PC) -----------------------------------------------------------------------

  function readDraft() { try { return localStorage.getItem(DRAFT_KEY); } catch { return null; } }
  async function saveDraft() {
    if (!S.cm) return;
    try { localStorage.setItem(DRAFT_KEY, S.cm.getValue()); } catch { throw new Error('Could not keep the draft: this browser has its storage turned off'); }
  }
  function keep() { if (tracker.dirty) tracker.save(); else App.toast('The draft is already kept on this PC'); }
  function discard() {
    if (!S.cm) return;
    S.cm.setValue(readDraft() ?? STARTER);
    S.check = null; S.errors = []; S.applied = null;
    S.cm.performLint();
    drawResult();
  }
  // replaces the whole script (an example, From Blocks): asks first when there is something of the user's
  async function replace(text, what) {
    const now = S.cm.getValue().trim();
    if (now && now !== STARTER.trim() && now !== text.trim()
      && !await App.ui.ask(`Replace the script with ${what}? (Discard on the save bar brings back the kept draft.)`, { ok: 'Replace' })) return false;
    S.cm.setValue(text);
    S.check = null; S.errors = []; S.applied = null;
    S.cm.performLint();
    tracker.mark();
    drawResult();
    S.cm.focus();
    return true;
  }

  // ---- Check and Apply ------------------------------------------------------------------------------

  // errors are 1-based { line, col, message }; the lint addon draws them in the gutter
  function annotations() {
    const CM = window.CodeMirror, n = S.cm?.lineCount() ?? 0;
    return S.errors.filter((e) => e.line >= 1 && e.line <= n).map((e) => {
      const line = e.line - 1, len = S.cm.getLine(line).length, ch = Math.min(Math.max((e.col ?? 1) - 1, 0), len);
      return { from: CM.Pos(line, ch), to: CM.Pos(line, ch < len ? ch + 1 : ch), message: e.message, severity: 'error' };
    });
  }

  async function check() {
    await boot();
    const code = S.cm.getValue();
    await App.busy($('#kc-panel'), null, async () => {
      S.applied = null;
      const r = await kbApi('POST', '/api/kbcode/check', { code });
      S.check = { ...r, code, errors: r.errors ?? [], summary: r.summary ?? [], changes: r.changes ?? (r.summary ?? []).length };
      S.errors = S.check.errors;
      S.cm.performLint();
      drawResult();
    });
  }

  const stale = () => !S.check || !S.cm || S.check.code !== S.cm.getValue();
  const canApply = () => !S.missing && !stale() && S.check.ok !== false && !S.check.errors.length && S.check.changes > 0;

  async function apply() {
    if (!canApply()) return;
    const { code, changes } = S.check;
    if (!await App.ui.ask(`Apply ${plural(changes, 'change')} to the keyboard?`, { ok: 'Apply' })) return;
    await App.busy($('#kc-panel'), 'Applying…', async () => {
      const r = await kbApi('POST', '/api/kbcode/apply', { code });
      if (r.ok === false || r.errors?.length) {
        S.errors = r.errors ?? [];
        S.check = { ...S.check, ok: false, errors: S.errors };
        S.cm.performLint();
        drawResult();
        throw new Error(r.error ?? 'The script was not applied: see the errors under the editor');
      }
      S.applied = r.applied ?? [];
      App.log.info('apply', `Code: ${S.applied.length} change(s) applied`, S.applied);
      S.check = null;
      drawResult();
      App.toast(`Applied ${plural(S.applied.length || changes, 'change')} to the keyboard`);
      try { App.applyState(await App.api('GET', '/api/state')); } catch { /* the page shows not connected */ }
    });
  }

  function jump(line, col) {
    S.cm.focus();
    S.cm.setCursor({ line: line - 1, ch: Math.max((col ?? 1) - 1, 0) });
    S.cm.scrollIntoView(null, 80);
  }

  function drawResult() {
    const box = $('#kc-result'), chip = $('#kc-count'), r = S.check;
    $('#kc-apply').disabled = !canApply();
    $('#kc-apply').title = S.missing ? MISSING : !r ? 'Check first' : stale() ? 'The script changed: Check again' : r.errors.length ? 'Fix the errors first' : !r.changes ? 'Nothing to change' : '';
    let html = '';
    if (S.applied) {
      chip.textContent = 'applied';
      html = `<h3>Applied</h3>${S.applied.length ? `<ul class="kw-summary extra">${S.applied.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="muted small">Done.</p>'}`;
    } else if (!r) chip.textContent = 'not checked';
    else {
      chip.textContent = r.errors.length ? plural(r.errors.length, 'error') : plural(r.changes, 'change');
      if (stale()) html += '<p class="kb-note">The script changed since this check: Check again before Apply.</p>';
      if (r.errors.length) {
        html += `<div class="kw-errors kc-errors"><b>${plural(r.errors.length, 'error')}</b><ul>${r.errors.map((e) => `<li>${e.line
          ? `<button type="button" class="link" data-line="${Number(e.line)}" data-col="${Number(e.col) || 1}">Line ${Number(e.line)}${e.col ? `:${Number(e.col)}` : ''}</button> ` : ''}${esc(e.message)}</li>`).join('')}</ul></div>`;
      }
      if (r.summary.length) html += `<h3>What would change (${r.changes})</h3><ul class="kw-summary extra">${r.summary.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
      else if (!r.errors.length) html += '<p class="muted small">Nothing would change: the keyboard already matches this script.</p>';
    }
    box.innerHTML = html;
  }

  // ---- autocomplete: the kb names from the .d.ts text of /api/kbcode/docs (parseDts, chainOf: kb-ide-core.js) ----
  const { parseDts, chainOf, md, lit } = App.kbIde;
  const fromKeyActions = (r) => App.kbIde.fromKeyActions(r, { defaultMode: App.keyActions?.defaultMode });

  // the names for quoted arguments: GET /api/ide/names, the keyboard's modes, the script's own kb.mode('…')
  function loadNames() {
    S.namesReq ??= (async () => {
      const r = await fetch('/api/ide/names');
      S.names = r.ok ? await r.json() : {};
      try { S.modeList = ((await App.api('GET', '/api/modes')).modes ?? []).filter((m) => m.name).map((m) => ({ id: m.id, name: m.name })); } catch { S.modeList = []; }
      S.boardModes = S.modeList.map((m) => m.name);
      lintSoon();
    })().catch(() => { S.names = {}; });
    return S.namesReq;
  }
  function stringHints(cm) {
    const CM = window.CodeMirror, cur = cm.getCursor(), line = cm.getLine(cur.line);
    const ctx = App.kbIde?.stringContext(line.slice(0, cur.ch));
    if (!ctx || !S.names) return null;
    const names = { ...S.names, modes: [...new Set([...App.kbIde.scriptModes(cm.getValue()), ...S.boardModes])] };
    if (!names.keys?.length) names.keys = [...App.keyEls.values()].map((el) => el.dataset.name).filter(Boolean);
    let end = cur.ch;
    while (end < line.length && !`'",)]`.includes(line[end])) end++;
    const close = line[end] === ctx.quote;
    const list = App.kbIde.stringHints(ctx, names).map((n) => ({ text: close ? n : `${n}${ctx.quote}`, displayText: n, title: ctx.kind }));
    return { list, from: CM.Pos(cur.line, ctx.start), to: CM.Pos(cur.line, end) };
  }
  // inside kb.onKeyboard(...): its own API (on, every, depth, led, ...) for bare words
  function keyboardFnHints(cm, word, from, to) {
    if (!word || !App.kbIde?.inKeyboardFn(cm.getRange(window.CodeMirror.Pos(0, 0), cm.getCursor()))) return null;
    const list = (S.dts.types.KeyboardApi ?? []).filter((x) => x.name.startsWith(word)).map((x) => ({
      text: x.sig.includes('(') ? `${x.name}()` : x.name,
      displayText: `${x.name}${x.sig}${x.ret ? `: ${x.ret}` : ''}`,
      title: x.doc,
      hint: (c, data, item) => { c.replaceRange(item.text, data.from, data.to); if (item.text.endsWith('()')) c.execCommand('goCharLeft'); },
    }));
    return list.length ? { list, from, to } : null;
  }

  function kbHints(cm) {
    const CM = window.CodeMirror, cur = cm.getCursor(), line = cm.getLine(cur.line);
    let start = cur.ch;
    while (start && /[\w$]/.test(line[start - 1])) start--;
    const word = line.slice(start, cur.ch), from = CM.Pos(cur.line, start), to = CM.Pos(cur.line, cur.ch);
    const { types, globals } = S.dts;
    let members;
    if (line[start - 1] === '.') {
      const names = chainOf(cm.getRange(CM.Pos(Math.max(0, cur.line - 20), 0), CM.Pos(cur.line, start - 1)));
      let type = names && globals[names[0]];
      for (const n of names?.slice(1) ?? []) type = types[type]?.find((x) => x.name === n)?.ret;
      members = types[type];
      if (!members) return null;
    } else {
      if (!word) return null;
      const own = keyboardFnHints(cm, word, from, to);
      if (own) return own;
      members = Object.keys(globals).map((name) => ({ name, sig: '', ret: globals[name] }));
    }
    const list = members.filter((x) => x.name.startsWith(word)).map((x) => ({
      text: x.sig.includes('(') ? `${x.name}()` : x.name,
      displayText: `${x.name}${x.sig}${x.ret ? `: ${x.ret}` : ''}`,
      title: x.doc,
      hint: (c, data, item) => { c.replaceRange(item.text, data.from, data.to); if (item.text.endsWith('()')) c.execCommand('goCharLeft'); },
    }));
    return { list, from, to };
  }
  // Ctrl+Space: the kb names, else plain JavaScript (keywords, the script's own variables)
  // js: false = only the kb / key / mode names (the pop-up while typing), true = plain JavaScript too (Ctrl+Space)
  function allHints(cm, { js = true } = {}) {
    const str = stringHints(cm);
    if (str) return str.list.length || !js ? str : null;
    const kb = kbHints(cm);
    if (kb?.list.length || !js) return kb;
    return window.CodeMirror.hint.javascript(cm, { globalScope: {} });
  }

  // ---- errors as you type: POST /api/ide/lint (kbcode check without the keyboard; it never opens it) ----

  function lintSoon() {
    clearTimeout(S.lintTimer);
    if (!S.lintOff) S.lintTimer = setTimeout(lintNow, 700);
  }
  async function lintNow() {
    if (!S.cm || S.lintOff) return;
    const code = S.cm.getValue(), seq = ++S.lintSeq;
    let r;
    try {
      const res = await fetch('/api/ide/lint', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, modes: S.modeList }) });
      if (res.status === 404) { S.lintOff = true; return; }        // an older server: errors come with Check only
      r = await res.json();
    } catch { return; }
    if (seq !== S.lintSeq || !S.cm || S.cm.getValue() !== code) return;
    const errs = r.errors ?? [];
    S.errors = errs;
    S.cm.performLint();
    const chip = $('#kc-lint');
    chip.hidden = false;
    chip.textContent = errs.length ? plural(errs.length, 'error') : 'no errors';
    chip.classList.toggle('bad', errs.length > 0);
    chip.title = errs.length ? errs.map((e) => `${e.line ? `line ${e.line}: ` : ''}${e.message}`).join('\n') : 'Checked as you type, without the keyboard';
  }

  // ---- Docs (the markdown renderer is kb-ide-core.js md) ---------------------------------------------

  function drawDocs() {
    if (!S.docs) return;
    const r = md(S.docs.markdown || 'No docs yet.');
    S.snips = r.codes;
    $('#kc-md').innerHTML = r.html;
  }
  function toggleDocs(on = $('#kc-docs').hidden) {
    $('#kc-docs').hidden = !on;
    $('#kc-docs-btn').setAttribute('aria-expanded', on);
    $('#kc-docs-btn').classList.toggle('on', on);
    $('#kc-panel .kc-body').classList.toggle('docs-open', on);
    if (on) loadDocs();
    S.cm?.refresh();
  }

  // ---- From Blocks: the key action maps as a starting script (fromKeyActions: kb-ide-core.js) -----------

  async function fromBlocks() {
    if (!(App.st.features ?? []).includes('keyActions')) throw new Error(App.ui.firmwareReason('Key action maps'));
    const r = await App.api('GET', '/api/key-actions');
    if (await replace(fromKeyActions(r), 'one built from the key action maps on the keyboard')) App.toast(`${plural((r.maps ?? []).length, 'key')} with action maps put in the script`);
  }

  // ---- the one stored setup (GET /api/ide/setup) ------------------------------------------------------
  // The kbcode text stored with the program plus the key action maps in the program (what the Wizard and
  // Blocks tabs show), as one script. quiet: on opening the tab with no draft (fills the editor without
  // asking; any failure keeps the starter).

  function drawSetup() {
    const box = $('#kc-setup'), s = S.setup;
    if (!box) return;
    box.hidden = !s;
    if (!s) return;
    const same = Boolean(S.cm) && S.cm.getValue().trim() === s.code.trim();
    const what = s.text !== null ? `its stored script${s.composed ? ' and the key action maps in its program' : ''}`
      : s.table.maps.length ? 'the key action maps in its program' : 'no program';
    box.innerHTML = `<b>On the keyboard:</b> ${esc(what)}${s.status.length ? ` (${s.status.length} of ${s.status.max} bytes)` : ''}. `
      + (s.drift ? '<span class="kc-warn">Its maps were changed in the Wizard or Blocks after this script was applied: applying the script puts the script\'s rules back.</span> <button type="button" class="link" data-maps>Open the maps as they are now</button> ' : '')
      + (same ? '<span class="chip ok">the editor shows it</span>' : '<span class="chip">your draft differs</span>');
  }
  async function fromKeyboard({ quiet = false } = {}) {
    await boot();
    let s;
    try {
      const res = await fetch('/api/ide/setup');
      if (res.status === 404) { if (!quiet) await fromBlocks(); return; }     // an older server: the maps only
      s = await res.json();
      if (!res.ok) throw new Error(s?.error || res.statusText);
    } catch (e) { if (!quiet) throw e; return; }
    S.setup = s;
    App.log?.info('read', `Code: the keyboard's setup (${s.source?.kind ?? 'no stored text'}, ${s.table.maps.length} key maps${s.drift ? ', maps changed since the script' : ''})`);
    if (!s.code.trim()) { drawSetup(); if (!quiet) App.toast('The keyboard has no program or stored script yet'); return; }
    if (quiet) {
      if (S.cm.getValue() === STARTER) {
        S.cm.setValue(s.code);
        S.check = null;
        drawResult();
        $('#kc-status').textContent = 'The setup stored on the keyboard (no draft kept on this PC yet).';
      }
    } else if (await replace(s.code, 'the setup stored on the keyboard')) App.toast('The keyboard\'s setup is in the editor');
    drawSetup();
  }

  // ---- board ------------------------------------------------------------------------------------------

  // the keys the script names in quotes light up on the board
  function usedKeys() {
    if (!S.cm) return;
    const text = S.cm.getValue(), next = new Set();
    for (const el of App.keyEls.values()) { const n = el.dataset.name; if (n && (text.includes(`'${n}'`) || text.includes(`"${n}"`))) next.add(n); }
    const changed = next.size !== S.used.size || [...next].some((n) => !S.used.has(n));
    S.used = next;
    if (changed && S.visible) App.paintKeys();
  }

  function shown(on) {
    S.visible = on;
    if (!on) { S.cm?.getInputField().blur(); return; }
    boot().then(() => { S.cm.refresh(); usedKeys(); drawResult(); }).catch(() => {});
  }

  App.kbCode = {
    paint(slot, el, mm) {
      const used = S.used.has(el.dataset.name);
      const val = App.$('.val', el);
      val.textContent = '';
      val.title = used ? 'Named in the script' : '';
      el.classList.remove('sel');
      el.style.background = used ? 'var(--cap-marked)' : 'var(--cap)';
      App.$('.fill', el).style.height = `${Math.min(mm / 3.6, 1) * 100}%`;
      return true;
    },
    keyDown(slot) {
      const name = App.keyEls.get(slot)?.dataset.name;
      if (name && App.kbSim?.wantsKey()) { App.kbSim.addKey(name); return true; }   // the simulator's scenario has the focus
      if (!name || !S.cm) return true;
      S.cm.replaceSelection(lit(name));
      S.cm.focus();
      return true;
    },
    shown,
    // EditorPage (pages/wizard.js): drop the editor while the tab is away (not with unsaved edits; the
    // draft kept on this PC comes back on the next visit)
    free() {
      if (!S.cm || tracker?.dirty || S.visible) return false;
      S.cm.getWrapperElement().remove();
      S.cm = null;
      S.ready = null;
      return true;
    },
    get dirty() { return Boolean(tracker?.dirty); },
    // a script from elsewhere (the Assistant page): into the editor, kept as the draft
    async open(text) {
      await boot();
      if (await replace(text, "the Assistant's script")) await tracker.save();
    },
    get cm() { return S.cm; },
    get modes() { return S.modeList; },   // the keyboard's named modes: lint / simulate run without the keyboard
    boot, jump,
    fromKeyActions, parseDts, md,   // for the lead / tests: the converter and the readers
    // the page (pages/wizard.js) wires the panel once
    bind() {
      tracker = App.ui.track($('#kc-panel'), { save: saveDraft, discard, saveLabel: 'Keep the draft on this PC', cleanText: 'Draft kept on this PC', savedText: 'Draft kept on this PC' });
      $('#kc-check').addEventListener('click', check);
      $('#kc-apply').addEventListener('click', apply);
      $('#kc-from-blocks').addEventListener('click', () => App.busy($('#kc-panel'), 'Reading the keyboard…', () => fromKeyboard()));
      $('#kc-setup').addEventListener('click', (e) => {
        if (e.target.closest('[data-maps]') && S.setup) replace(S.setup.mapsCode, 'the key action maps as they are on the keyboard').catch(() => {});
      });
      // a script file from this computer (e.g. a downloaded program): into the editor, then Check / Apply as usual
      $('#kc-open-file').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        if (file.size > 512 * 1024) { App.toast('That file is too big for a keyboard script', true); return; }
        await boot();
        const text = await file.text();
        if (await replace(text.endsWith('\n') ? text : `${text}\n`, `the file "${file.name}"`)) App.toast(`Opened ${file.name}: Check, then Apply to the keyboard`);
      });
      $('#kc-docs-btn').addEventListener('click', () => toggleDocs());
      $('#kc-docs-close').addEventListener('click', () => toggleDocs(false));
      $('#kc-examples').addEventListener('focus', () => loadDocs());
      $('#kc-examples').addEventListener('change', (e) => {
        const x = S.docs?.examples?.[Number(e.target.value)];
        e.target.value = '';
        if (x && S.cm) replace(x.code.endsWith('\n') ? x.code : `${x.code}\n`, `the example "${x.name}"`).catch(() => {});
      });
      $('#kc-result').addEventListener('click', (e) => { const b = e.target.closest('[data-line]'); if (b) jump(Number(b.dataset.line), Number(b.dataset.col)); });
      $('#kc-md').addEventListener('click', (e) => {
        const b = e.target.closest('[data-snip]');
        if (!b || !S.cm) return;
        S.cm.replaceSelection(`${S.snips[Number(b.dataset.snip)]}\n`);
        S.cm.focus();
      });
      // Ctrl+S / Ctrl+Enter work anywhere on the tab, not only inside the editor
      window.addEventListener('keydown', (e) => {
        if (!S.visible || App.st.view !== 'wizard' || !(e.ctrlKey || e.metaKey) || e.target.closest?.('.CodeMirror')) return;
        if (e.key === 's') { e.preventDefault(); keep(); } else if (e.key === 'Enter') { e.preventDefault(); check(); }
      });
      window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.visible && !$('#kc-docs').hidden && !S.cm?.state.completionActive) toggleDocs(false); });
    },
  };
})();
