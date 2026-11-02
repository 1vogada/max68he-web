// Feature gallery (src/features/gallery): every feature in one list with what it does, its flash /
// RAM cost, whether the connected keyboard has it, and an on / off switch.
//   Firmware parts: the switch marks a choice (POST /api/gallery/toggle); "Build + flash this choice"
//   hands it to the Custom build tab (features.js + fw-builder.js), where Build and Flash stay clicks
//   of their own (Flash asks first). App plugins switch at once in config/plugins.json (reload /
//   restart to see it). Programs on the keyboard: the switch runs / stops the stored program at once.
//   Built-in features: always on, with their MCP tools.
(() => {
  const App = window.App;
  const esc = App.ui.esc;
  const kb = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

  const MARKUP = `
  <section class="panel wide" id="gal-head" data-views="gallery">
    <h2>Feature gallery <span class="chip" id="gal-chip">…</span></h2>
    <p class="muted small" id="gal-kb"></p>
    <div class="row-buttons gal-tools">
      <input type="search" id="gal-filter" placeholder="Filter features…" aria-label="Filter features" data-nodirty>
      <button type="button" id="gal-reload">Read again</button>
    </div>
  </section>
  <section class="panel wide" id="gal-firmware" data-views="gallery">
    <h2>Firmware parts <span class="chip" id="gal-fw-chip">…</span></h2>
    <p class="muted small" id="gal-fw-how"></p>
    <p class="gate" id="gal-fw-reason" hidden></p>
    <div class="gal-list" id="gal-fw-list"></div>
    <div class="row-buttons">
      <button type="button" class="primary" id="gal-build">Build + flash this choice…</button>
      <button type="button" id="gal-clear">Clear the choice</button>
    </div>
    <p class="muted small" id="gal-build-note"></p>
  </section>
  <section class="panel wide" id="gal-programs" data-views="gallery">
    <h2>Programs on the keyboard <span class="chip" id="gal-pr-chip">…</span></h2>
    <p class="muted small" id="gal-pr-reason"></p>
    <div class="gal-list" id="gal-pr-list"></div>
  </section>
  <section class="panel wide" id="gal-plugins" data-views="gallery">
    <h2>App plugins</h2>
    <p class="muted small" id="gal-pl-how"></p>
    <div class="gal-list" id="gal-pl-list"></div>
  </section>
  <section class="panel wide" id="gal-builtin" data-views="gallery">
    <h2>Built into the app <span class="chip">always on</span></h2>
    <p class="muted small">The app's own features. Each can be used from the pages and by an AI through the MCP server (the chip counts its tools).</p>
    <div class="gal-list" id="gal-bi-list"></div>
  </section>`;

  // one row: name, chips, what it does, the switch
  function row(item, { chips = [], disabled = '', cost = '' } = {}) {
    const sw = `<label class="toggle${disabled ? ' disabled' : ''}" title="${esc(disabled)}"><input type="checkbox" data-kind="${item.kind}" data-id="${esc(item.id)}"`
      + `${item.enabled ? ' checked' : ''}${disabled ? ' disabled' : ''} aria-label="${esc(item.name)}"><span class="switch"></span></label>`;
    return `<div class="gal-row" data-text="${esc(`${item.name} ${item.id} ${item.description ?? ''}`.toLowerCase())}">
      <div class="gal-text"><div class="gal-name"><b>${esc(item.name)}</b>${chips.map(([text, cls = '', title = '']) => ` <span class="chip ${cls}" title="${esc(title)}">${esc(text)}</span>`).join('')}</div>
        <p class="muted small">${esc(item.description || 'No description yet.')}${cost ? ` <span class="feat-cost">${esc(cost)}</span>` : ''}</p></div>${sw}</div>`;
  }

  App.page.define('gallery', class extends App.Page {
    markup() { return MARKUP; }

    bind() {
      this.data = null;
      this.listen(this.slots[0], 'change', (e) => {
        const box = e.target.closest('input[data-kind]');
        if (box) this.toggle(box);
      });
      this.$('#gal-filter').oninput = () => this.filter();
      this.$('#gal-reload').onclick = () => App.busy(this.$('#gal-head'), 'Reading the features…', () => this.load(true));
      this.$('#gal-build').onclick = () => this.build();
      this.$('#gal-clear').onclick = () => App.busy(this.$('#gal-firmware'), 'Clearing…', async () => {
        const r = await App.api('POST', '/api/gallery/toggle', { kind: 'firmware', clear: true });
        App.toast(r.note);
        await this.load();
      });
    }

    show() { this.load().catch((e) => App.ui.showError(this.$('#gal-head'), e.message)); }
    state() { if (this.shown) this.load().catch(() => {}); }   // another keyboard / firmware: what it has changed

    async load() {
      this.data = await App.api('GET', '/api/gallery');
      this.draw();
    }

    draw() {
      const d = this.data, k = d.keyboard;
      const fw = d.firmware, pl = d.plugins, pr = d.programs, bi = d.builtIn;
      const total = fw.items.length + pr.items.length + pl.items.length + bi.items.length;
      this.$('#gal-chip').textContent = `${total} features`;
      this.$('#gal-kb').textContent = !k.connected ? 'Keyboard not connected: "on this keyboard" can\'t be checked.'
        : k.custom ? `This keyboard runs the open firmware and reports ${k.features.length} parts.` : 'This keyboard runs the stock firmware: no firmware parts can be switched.';

      // firmware parts
      this.$('#gal-fw-how').textContent = fw.how;
      this.$('#gal-fw-reason').hidden = fw.available;
      this.$('#gal-fw-reason').textContent = fw.reason ?? '';
      const marked = fw.items.filter((f) => f.marked).length;
      this.$('#gal-fw-chip').textContent = !fw.available ? 'not available' : marked ? `${marked} marked for the next build` : `${fw.items.length} parts`;
      this.$('#gal-fw-list').innerHTML = fw.items.map((f) => row(f, {
        chips: [f.onKeyboard === true ? ['on this keyboard', 'on'] : f.onKeyboard === false ? ['not on this keyboard'] : ['?', '', 'The keyboard does not say (stock firmware, not connected, or an older build)'],
          ...(f.marked ? [[`${f.enabled ? 'on' : 'off'} in the next build`, 'warn', 'Build + flash to make it real']] : []),
          ...(f.requires?.length ? [[`needs ${f.requires.join(', ')}`]] : [])],
        cost: f.cost ? `${kb(f.cost.flash)} flash · ${kb(f.cost.ram)} RAM` : '',
        disabled: fw.available ? '' : fw.reason ?? 'not available',
      })).join('') || '<p class="muted small">No firmware feature list here.</p>';
      const build = this.$('#gal-build');
      build.disabled = !fw.available;
      build.title = fw.available ? 'Opens Custom build with these switches: Build there, then Flash this build (it asks first)' : (fw.reason ?? '');
      this.$('#gal-clear').disabled = !fw.available || !fw.choice;
      this.$('#gal-clear').title = !fw.choice ? 'Nothing is marked' : '';
      this.$('#gal-build-note').textContent = fw.available ? 'Nothing is flashed from here: Build + flash opens Custom build with this choice; you build, then flash with its own button.' : '';

      // programs
      this.$('#gal-pr-chip').textContent = pr.supported ? 'supported' : 'not on this keyboard';
      this.$('#gal-pr-reason').textContent = pr.reason ?? '';
      this.$('#gal-pr-list').innerHTML = pr.items.map((p) => row({ kind: 'program', ...p }, { disabled: pr.available ? '' : pr.reason })).join('');

      // plugins
      this.$('#gal-pl-how').textContent = pl.how ?? pl.reason ?? '';
      this.$('#gal-pl-list').innerHTML = pl.items.map((p) => row(p, {
        chips: [p.loaded ? ['running', 'on'] : ['not running'], ...(p.enabled !== p.loaded ? [[p.enabled ? 'starts with the app next time' : 'gone after a restart', 'warn']] : [])],
        disabled: pl.available ? '' : pl.reason,
      })).join('') || '<p class="muted small">No plugins in plugins/.</p>';

      // built in
      this.$('#gal-bi-list').innerHTML = bi.items.map((f) => row(f, {
        chips: [[`${f.mcp.length} MCP tool${f.mcp.length === 1 ? '' : 's'}`, '', f.mcp.join(', ')]],
        disabled: 'Built in: always on',
      })).join('');
      this.filter();
    }

    filter() {
      const s = this.$('#gal-filter').value.trim().toLowerCase();
      this.$$('.gal-row').forEach((r) => { r.hidden = Boolean(s) && !r.dataset.text.includes(s); });
    }

    toggle(box) {
      const { kind, id } = box.dataset, enabled = box.checked;
      const item = [...this.data.firmware.items, ...this.data.plugins.items, ...this.data.programs.items].find((x) => x.kind === kind && x.id === id);
      App.busy(box.closest('.panel'), `${item?.name ?? id}: ${enabled ? 'on' : 'off'}…`, async () => {
        try {
          const r = await App.api('POST', '/api/gallery/toggle', { kind, id, enabled });
          App.toast(r.note);
        } finally { await this.load().catch(() => {}); }   // a refused switch flips back to what is stored
      });
    }

    async build() {
      const fw = this.data?.firmware;
      if (!fw?.available) return;
      const flags = Object.fromEntries(fw.items.map((f) => [f.id, f.enabled]));
      const off = fw.items.filter((f) => !f.enabled).map((f) => f.name);
      if (!await App.ui.ask(`Open Custom build with this choice?\n\n${off.length ? `Off: ${off.join(', ')}.` : 'Every part on.'}\n\n`
        + 'There you click Build (a few seconds to a minute), then Flash this build, which asks again before it writes the keyboard.', { ok: 'Open Custom build' })) return;
      App.log.info('gallery', `Build + flash: ${off.length ? `off ${off.join(', ')}` : 'every part on'} -> Custom build`);
      if (!App.goto('features')) return;
      await App.page.load('features');
      App.features?.choose(flags);
    }
  });
})();
