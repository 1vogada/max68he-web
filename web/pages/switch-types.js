// Switches > Switch types (open firmware, feature "switchTypes"): which switch is in which key. Select keys
// on the board (drag, or the quick picks), pick the switch (a preset or your own travel), Apply. The keys
// show a short tag of their switch; the list below says which types the keyboard holds (up to three
// besides stock). Backend: GET / POST /api/switch-types (src/features/switch-types).
(() => {
  const App = window.App;
  const TINTS = ['', '#4f9dff', '#ffa94d', '#c77dff'];          // type 1..3
  const TAG = { 'stock-vendor-curve': 'VC', 'gateron-jade-pro': 'Jade', 'gateron-ks20-orange': 'KS20', 'wooting-lekker-l60-v2': 'L60', custom: 'own' };
  const SHAPES = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'smooth', 'sqrt', 'power'];
  const esc = (s) => App.ui.esc(String(s));

  App.page.define('switch-types', class extends App.KeyPage {
    markup() {
      return `
  <section class="panel wide" id="swt-panel" data-views="switch-types">
    <h2>Switch types <span class="chip" id="swt-count">0 keys selected</span></h2>
    <p class="muted small" id="swt-note">Select keys on the board, pick the switch that is in them, then Apply.</p>
    <div class="grid2">
      <label>Switch in the selected keys
        <select id="swt-preset"></select>
        <span class="help" id="swt-about"></span></label>
      <div id="swt-custom" class="field" hidden>
        <label>Full travel <output data-for="fullMm"></output>
          <input type="range" name="fullMm" min="1" max="6" step="0.05" value="4"></label>
        <label>Magnet strength <output data-for="spanPct"></output>
          <input type="range" name="spanPct" min="40" max="250" step="5" value="100">
          <span class="help">Its reading at the bottom compared with the stock switch. Calibration measures the real one.</span></label>
        <label>Travel curve <select name="shape">${SHAPES.map((s) => `<option>${s}</option>`).join('')}</select></label>
        <label>Curve exponent <output data-for="exponent"></output>
          <input type="range" name="exponent" min="0.5" max="4" step="0.1" value="2"></label>
      </div>
    </div>
    <label class="toggle"><input type="checkbox" id="swt-defaults"><span class="switch"></span> Also set their actuation and rapid trigger to the suggestion</label>
    <div class="row-buttons"><button type="button" class="primary" id="swt-apply">Apply to the selected keys</button></div>
    <h3 class="small muted">On the keyboard now</h3>
    <ul class="swt-types" id="swt-types"></ul>
    <p class="muted small">After fitting other switches, run Calibration (the next tab) so each key's own magnet is measured.
      A switch type changes how deep a reading is in mm; it is the same for every profile.</p>
  </section>`;
    }
    head() {
      return `
    <div class="picks" data-views="switch-types" role="group" aria-label="Quick select">
      <span class="muted small">Select</span>
      <button data-pick="all">All</button>
      <button data-pick="typing">Typing</button>
      <button data-pick="wasd">WASD</button>
      <button data-pick="mods">Mods</button>
      <button data-pick="none">Clear</button>
    </div>`;
    }

    bind() {
      this.data = null;               // GET /api/switch-types
      this.$('#swt-preset').onchange = () => this.about();
      this.listen(this.$('#swt-custom'), 'input', (e) => {
        const o = e.target.name && this.$(`output[data-for=${e.target.name}]`);
        if (o) o.textContent = this.fmt(e.target.name, e.target.value);
      });
      for (const n of ['fullMm', 'spanPct', 'exponent']) this.$(`output[data-for=${n}]`).textContent = this.fmt(n, this.$(`[name=${n}]`).value);
      this.$('#swt-apply').onclick = () => this.apply();
      this.$$('[data-pick]').forEach((b) => { b.onclick = () => this.pick(b.dataset.pick); });
    }

    fmt(name, v) { return name === 'fullMm' ? App.ui.mm(v) : name === 'spanPct' ? `${v} %` : Number(v).toFixed(1); }

    reason() {
      const r = App.pageReason('switch-types');
      if (r) return r;
      return (this.st.features ?? []).includes('switchTypes') ? null : App.ui.firmwareReason('Switch types');
    }

    async show() {
      const reason = this.reason();
      this.gate(this.$('#swt-panel'), reason);
      if (!reason) await this.load();
      this.selection();
    }
    state() { if (App.st.view === 'switch-types') this.selection(); }

    async load() {
      try {
        this.data = await App.api('GET', '/api/switch-types');
        App.ui.showError(this.$('#swt-panel'), null);
      } catch (e) {
        App.ui.showError(this.$('#swt-panel'), `Could not read the switch types: ${e.message}`);
        return;
      }
      const sel = this.$('#swt-preset'), was = sel.value;
      sel.innerHTML = this.data.presets.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} · ${p.fullMm} mm</option>`).join('')
        + '<option value="custom">Your own switch…</option>';
      if (was) sel.value = was;
      this.about();
      this.render();
    }

    about() {
      const id = this.$('#swt-preset').value, p = this.data?.presets.find((x) => x.id === id);
      this.$('#swt-custom').hidden = id !== 'custom';
      this.$('#swt-defaults').closest('label').hidden = id === 'custom';   // your own switch has no suggestion
      const box = this.$('#swt-about');
      if (!p) { box.textContent = id === 'custom' ? 'Give its full travel; leave the rest as it is unless you know better.' : ''; return; }
      const est = p.estimates.length ? ` Estimated: ${p.estimates.join(', ')}.` : '';
      const d = p.defaults;
      box.innerHTML = `${esc(p.note ?? '')} Suggested actuation ${App.ui.mm(d.actuation)}, rapid trigger ${App.ui.mm(d.rtPress)} / ${App.ui.mm(d.rtRelease)}.${esc(est)}`
        + `<br><span class="muted">Source: ${esc(p.sources.join('; '))}</span>`;
    }

    render() {
      const types = this.data?.types ?? [];
      const n = (t) => (this.data?.keys ?? []).filter((k) => k.type === t).length;
      const stock = n(0);
      this.$('#swt-types').innerHTML = [`<li><span class="swt-dot"></span>Stock switch: ${stock} key${stock === 1 ? '' : 's'}</li>`,
        ...types.map((t) => `<li><span class="swt-dot" style="background:${TINTS[t.type]}"></span>${esc(t.name)}: ${App.ui.mm(t.fullMm)}, magnet ${t.spanPct} %, ${esc(t.shape)} · ${n(t.type)} key${n(t.type) === 1 ? '' : 's'}</li>`),
        types.length >= 3 ? '<li class="muted">All three slots are in use: set keys back to stock to free one.</li>' : ''].join('');
      this.repaint();
    }

    keyValue(slot) {
      const k = this.data?.keys.find((x) => x.slot === slot);
      if (!k || !k.type) return { text: '' };
      const t = this.data.types.find((x) => x.type === k.type);
      return { text: TAG[k.switch] ?? 'own', title: t?.name ?? k.switch, background: `color-mix(in srgb, ${TINTS[k.type]} 35%, var(--cap))` };
    }

    selection() {
      const n = this.selected.length;
      this.$('#swt-count').textContent = n === 1 ? '1 key selected' : `${n} keys selected`;
      const btn = this.$('#swt-apply');
      btn.disabled = !n || !this.data;
      btn.title = !this.data ? 'The keyboard has not answered yet' : n ? '' : 'Select keys on the board first';
    }

    pick(kind) {
      this.select(kind === 'none' ? [] : [...App.keyEls].filter(([, el]) => kind === 'all' || window.GROUPS[kind](el.dataset.name)).map(([slot]) => slot));
    }

    choice() {
      const id = this.$('#swt-preset').value;
      if (id !== 'custom') return { value: id, name: this.data.presets.find((p) => p.id === id)?.name ?? id };
      const v = (n) => Number(this.$(`[name=${n}]`).value);
      const shape = this.$('[name=shape]').value;
      return { value: { fullMm: v('fullMm'), spanPct: v('spanPct'), shape, exponent: v('exponent') }, name: `your own ${App.ui.mm(v('fullMm'))} switch` };
    }

    async apply() {
      const slots = this.selected, c = this.choice(), defaults = typeof c.value === 'string' && this.$('#swt-defaults').checked;
      const names = slots.map((s) => App.keyEls.get(s)?.dataset.name ?? this.data.keys.find((k) => k.slot === s)?.key ?? `slot ${s}`);
      const list = names.length > 6 ? `${names.slice(0, 6).join(', ')} and ${names.length - 6} more` : names.join(', ');
      const ok = await App.ui.ask(`Tell the keyboard that ${list} ${slots.length === 1 ? 'has' : 'have'} the ${c.name}?`
        + (defaults ? ' Their actuation and rapid trigger change to the suggestion too.' : '')
        + (c.value !== 'stock' ? ' Calibrate them afterwards.' : ''), { ok: 'Apply' });
      if (!ok) return;
      const body = { keys: slots, switch: c.value, defaults };
      const done = await App.busy(this.$('#swt-panel'), 'Writing switch types…', async () => {
        this.data = await App.api('POST', '/api/switch-types', body);
      });
      if (!done) return;
      this.render();
      App.toast(`${slots.length} key${slots.length === 1 ? '' : 's'}: ${c.name}, saved to the keyboard`);
      // the switch settings changed too: the other tabs show them from the state
      if (defaults) App.api('GET', '/api/state').then((st) => App.applyState(st), () => {});
    }
  });
})();
