// Keyboard > Code on keyboard: everything programmed into the keyboard, read back from it and shown in
// full, read only: the program's state and sizes, the whole setup as one kbcode script (the stored script
// plus the key action maps and modes in the program), the stored script text alone, and the rule table as
// JSON. Copy / download, or open it in Key wizard > Code to change it. GET /api/script/status and
// GET /api/script/source (src/features/script/). Nothing here writes to the keyboard.
(() => {
  const App = window.App;
  const esc = App.ui.esc;
  const MARKUP = `
  <section class="panel wide" id="prog-status" data-views="program">
    <h2>Program on the keyboard <span class="chip" id="prog-chip">…</span></h2>
    <p class="muted small" id="prog-facts">Reading…</p>
    <div class="row-buttons">
      <button type="button" id="prog-read">Read again</button>
      <button type="button" id="prog-edit">Open in Key wizard › Code</button>
    </div>
  </section>
  <section class="panel wide" id="prog-code" data-views="program">
    <h2>Code <span class="muted small" id="prog-what"></span></h2>
    <div class="seg-tabs" id="prog-views" role="group" aria-label="What to show">
      <button type="button" data-pv="full" class="on">Everything (script + rules)</button><button type="button" data-pv="text">Script only</button><button type="button" data-pv="json">Rules as JSON</button>
    </div>
    <div class="row-buttons prog-tools">
      <button type="button" id="prog-copy">Copy</button>
      <button type="button" id="prog-save">Download</button>
      <span class="muted small" id="prog-lines"></span>
    </div>
    <pre class="prog-pre" id="prog-pre" tabindex="0" aria-label="Code on the keyboard"></pre>
  </section>`;
  const STYLE = `
    #prog-views { margin: 4px 0 10px; }
    .prog-tools { margin-bottom: 8px; align-items: center; }
    .prog-pre { margin: 0; max-height: 70vh; overflow: auto; background: var(--surface-2); border: 1px solid var(--line); border-radius: 10px;
      padding: 12px 0; font: 12.5px/1.55 ui-monospace, SFMono-Regular, Consolas, monospace; counter-reset: ln; white-space: pre; tab-size: 2; }
    .prog-pre .ln { display: block; padding: 0 14px 0 0; }
    .prog-pre .ln::before { counter-increment: ln; content: counter(ln); display: inline-block; width: 3.2em; margin-right: 12px; padding-right: 8px;
      text-align: right; color: var(--muted); border-right: 1px solid var(--line); user-select: none; }
    .prog-pre .empty { padding: 0 14px; color: var(--muted); white-space: normal; font-family: inherit; }`;

  const size = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

  App.page.define('program', class extends App.Page {
    markup() { return MARKUP; }
    bind() {
      if (!document.getElementById('prog-style')) document.head.append(Object.assign(document.createElement('style'), { id: 'prog-style', textContent: STYLE }));
      this.pv = 'full';
      this.data = null;
      this.$('#prog-read').onclick = () => this.read();
      this.$('#prog-views').onclick = (e) => {
        const b = e.target.closest('[data-pv]');
        if (!b) return;
        this.setView(b.dataset.pv);
      };
      this.$('#prog-copy').onclick = async () => {
        try { await navigator.clipboard.writeText(this.text()); App.toast('Code copied'); } catch { App.toast('Copy failed: select the code and press Ctrl+C', true); }
      };
      this.$('#prog-save').onclick = () => {
        const json = this.pv === 'json';
        const a = Object.assign(document.createElement('a'), {
          href: URL.createObjectURL(new Blob([this.text()], { type: json ? 'application/json' : 'text/javascript' })),
          download: `keyboard-program-${new Date().toISOString().slice(0, 10)}.${json ? 'json' : 'js'}`,
        });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      };
      // the Code tab opens what the keyboard holds with its own "From the keyboard"
      this.$('#prog-edit').onclick = async () => {
        if (!App.goto('wizard')) return;
        await App.page.load('wizard');
        document.querySelector('#kw-style [data-kw="code"]')?.click();
        setTimeout(() => document.getElementById('kc-from-blocks')?.click(), 300);
      };
    }
    state(st) {
      const why = (st?.features ?? []).includes('script') ? null : App.ui.firmwareReason('Programs on the keyboard');
      this.gate(this.$('#prog-status'), why);
      this.gate(this.$('#prog-code'), why);
    }
    show() { if (!this.data) this.read(); }

    setView(v) {
      this.pv = v;
      for (const x of this.$('#prog-views').querySelectorAll('[data-pv]')) x.classList.toggle('on', x.dataset.pv === v);
      this.draw();
    }

    // the text the current view shows (what Copy and Download take)
    text() {
      const s = this.data?.source;
      if (!s) return '';
      if (this.pv === 'json') return JSON.stringify(s.table ?? null, null, 2);
      if (this.pv === 'text') return s.text ?? '';
      return s.kbcode ?? s.text ?? '';
    }

    async read() {
      await App.busy(this.$('#prog-status'), 'Reading the program from the keyboard…', async () => {
        const status = await App.api('GET', '/api/script/status');
        const src = status.srcLength ? await App.api('GET', '/api/script/source') : { source: null };
        this.data = { status, source: src.source };
        this.draw();
      });
    }

    draw() {
      const d = this.data;
      if (!d) return;
      const st = d.status, s = d.source;
      this.$('#prog-chip').textContent = !st.length ? 'none' : st.state ?? 'stopped';
      const facts = [];
      if (!st.length) facts.push('No program is stored on the keyboard.');
      else {
        facts.push(`State: ${esc(st.state ?? '?')}${st.state === 'fault' && st.faultText ? ` (${esc(st.faultText)})` : ''}`);
        facts.push(`program ${size(st.length)} of ${size(st.progMax ?? 0)}`);
        if (st.vm) facts.push(`VM ${esc(st.vm)}`);
        facts.push(st.saved ? 'saved (survives a replug)' : 'not saved: gone after a replug');
        if (st.runs) facts.push(`${Number(st.runs).toLocaleString()} runs since plug-in`);
        if (s?.inSync === false) facts.push('the stored script and the rules in the program differ; Everything shows the rules as they run');
      }
      this.$('#prog-facts').innerHTML = facts.join(' · ');
      this.$('#prog-what').textContent = !s ? '' : s.kind === 'tree' ? '(rules only, written as kbcode)'
        : s.table ? '(kbcode with its key action rules and modes)' : `(${s.kind})`;
      this.$('#prog-views [data-pv="json"]').hidden = !s?.table;
      this.$('#prog-views [data-pv="text"]').hidden = !s?.text || !s?.kbcode || s.text === s.kbcode;
      if (this.$(`#prog-views [data-pv="${this.pv}"]`).hidden) { this.setView('full'); return; }
      const t = this.text();
      const pre = this.$('#prog-pre');
      if (!t) {
        pre.innerHTML = `<p class="empty">${st.length ? 'The keyboard keeps no readable code next to its program (written by an older app, or by the rules editor alone).'
          : 'Nothing to show: no program is stored. Make one in Key wizard (Wizard, Blocks, Modes or Code).'}</p>`;
      } else pre.innerHTML = t.split('\n').map((l) => `<span class="ln">${esc(l) || ' '}</span>`).join('');
      this.$('#prog-lines').textContent = t ? `${t.split('\n').length} lines` : '';
      this.$('#prog-copy').disabled = !t;
      this.$('#prog-save').disabled = !t;
    }
  });
})();
