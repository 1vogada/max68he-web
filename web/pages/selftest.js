// Firmware > Self-test (TEMPORARY, with the firmware's test tool, feature 'selfTest'): presses keys by
// simulated depth and checks what the keyboard does, with nobody at the keyboard. It reads the setup
// first and tests what exists; it never changes a setting. POST /api/selftest/run, progress at
// GET /api/selftest (src/features/selftest/).
(() => {
  const App = window.App;
  const MARKUP = `
  <section class="panel" id="selftest-panel" data-views="selftest">
    <h2>Self-test <span class="muted small">(temporary test tool)</span></h2>
    <p class="muted small">Presses keys on the keyboard by simulated depth and checks what it sends: actuation and release, rapid trigger,
      your key action modes (the combo that enters a mode, mouse keys in it, the key that leaves it), and the on-keyboard script's colours.
      It reads your setup first and tests what is there; nothing is saved or changed, and the keyboard lets go of every simulated key by
      itself 10 s after the test stops talking to it. The presses reach the computer (a Ctrl key, a little mouse movement), so keep nothing
      important focused. About 15 seconds.</p>
    <div class="row-buttons"><button type="button" id="selftest-go" class="primary">Run the self-test</button>
      <span class="muted small" id="selftest-sum"></span></div>
    <ul class="selftest-list" id="selftest-list"></ul>
  </section>`;
  const ICON = { pass: '✔', fail: '✖', skip: '–' };
  const STYLE = `.selftest-list { list-style: none; padding: 0; margin: 12px 0 0; display: grid; gap: 8px; }
    .selftest-list li { display: grid; grid-template-columns: 22px 1fr; gap: 2px 8px; }
    .selftest-list .st-icon { font-weight: 700; }
    .selftest-list .pass .st-icon { color: var(--ok, #2e9d5b); } .selftest-list .fail .st-icon { color: var(--bad, #d64545); }
    .selftest-list .skip .st-icon { color: var(--muted); }
    .selftest-list .st-detail { grid-column: 2; color: var(--muted); font-size: 12px; }`;

  function render(page, j) {
    const list = page.$('#selftest-list');
    list.innerHTML = '';
    for (const r of j.results ?? []) {
      const li = document.createElement('li');
      li.className = r.status;
      const icon = document.createElement('span'); icon.className = 'st-icon'; icon.textContent = ICON[r.status] ?? '?';
      const name = document.createElement('span'); name.textContent = `${r.name}: ${r.status}`;
      const det = document.createElement('span'); det.className = 'st-detail'; det.textContent = r.detail ?? '';
      li.append(icon, name, det);
      list.append(li);
    }
    page.$('#selftest-sum').textContent = j.running ? 'Running…'
      : j.results?.length ? `${j.ok ? 'All passed' : 'Something failed'}: ${j.passed ?? 0} passed, ${j.failed ?? 0} failed, ${j.skipped ?? 0} skipped`
        + `${j.ms ? ` in ${(j.ms / 1000).toFixed(1)} s` : ''}${j.startedAt ? ` (${new Date(j.startedAt).toLocaleTimeString()})` : ''}` : '';
  }

  App.page.define('selftest', class extends App.Page {
    markup() { return MARKUP; }
    bind() {
      if (!document.getElementById('selftest-style')) {
        const s = document.createElement('style'); s.id = 'selftest-style'; s.textContent = STYLE; document.head.append(s);
      }
      this.$('#selftest-go').onclick = () => this.run();
    }
    state(st) {
      const has = (st?.features ?? []).includes('selfTest');
      this.gate(this.$('#selftest-panel'), has ? null : 'The self-test needs the open firmware built with the test tool (the "combined" test build).');
    }
    async show() {
      try { render(this, await App.api('GET', '/api/selftest')); } catch { /* not on this server */ }
    }
    async run() {
      if (!await App.ui.ask('Run the self-test now?\n\nIt presses keys by simulated depth for about 15 seconds (a Ctrl key, your mode combos, '
        + 'a little mouse movement) and checks what the keyboard does. No setting is changed.', { ok: 'Run' })) return;
      const go = this.$('#selftest-go');
      go.disabled = true;
      render(this, { running: true, results: [] });
      const poll = setInterval(async () => {
        try { const j = await App.api('GET', '/api/selftest'); if (j.running) render(this, j); } catch { /* the run answers below */ }
      }, 700);
      try {
        const j = await App.api('POST', '/api/selftest/run', {});
        render(this, j);
        App.toast(j.ok ? 'Self-test passed' : 'Self-test: something failed');
      } catch (e) {
        App.ui.showError(this.$('#selftest-panel'), e.message);
        render(this, { running: false, results: [] });
      } finally {
        clearInterval(poll);
        go.disabled = false;
      }
    }
  });
})();
