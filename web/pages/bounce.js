// Switches > Bounce guard (open firmware, features "bounceGuard" / "bounceGuard2"): a key that bounces when it
// springs back up types once. For the window after a key comes back up near the top it only types once you
// press it past the guard depth; a bounce never gets that deep, a real press does. Releases are never delayed.
// Two groups, each with its own window, depth and keys (e.g. the big keys, whose bounce goes higher, in a deeper
// group 2); a key in group 2 uses group 2. Pick the group, then its sliders and Guard / Unguard work on it.
// Keys show "G1" / "G2". Backend: GET / POST /api/settings/bounceGuard and /bounceGuard2 (generated blocks).
(() => {
  const App = window.App;
  const GROUPS = [{ id: 1, route: '/api/settings/bounceGuard', feature: 'bounceGuard' },
    { id: 2, route: '/api/settings/bounceGuard2', feature: 'bounceGuard2' }];

  App.page.define('bounce', class extends App.KeyPage {
    markup() {
      return `
  <section class="panel wide" id="bg-panel" data-views="bounce">
    <h2>Bounce guard <span class="chip" id="bg-chip">off</span></h2>
    <p class="muted small">When a key springs back up it can bounce and type twice. For a short window after a key
      comes back up, it only types once you press it past the guard depth: a bounce never gets that deep, a real
      press does and types at once. Releases are never delayed, so rapid trigger stays instant. Two groups: give
      the big keys (space, shifts, enter, backspace), whose bounce goes higher, a deeper group 2.</p>
    <div class="row-buttons" role="group" aria-label="Group">
      <button type="button" data-group="1" class="primary">Group 1</button>
      <button type="button" data-group="2">Group 2</button>
    </div>
    <div class="grid2">
      <label>Guard window <output id="bg-win-out"></output>
        <input type="range" id="bg-win" min="0" max="100" step="5" value="0">
        <span class="help">0 = this group off. 20-50 ms catches spring bounce.</span></label>
      <label>Guard depth <output id="bg-depth-out"></output>
        <input type="range" id="bg-depth" min="20" max="250" step="5" value="80">
        <span class="help">Inside the window a press only types past this depth (from the top).</span></label>
    </div>
    <div class="row-buttons">
      <button type="button" class="primary" id="bg-save">Save this group</button>
      <button type="button" id="bg-guard">Put the selected keys in this group</button>
      <button type="button" id="bg-unguard">Take them out</button>
    </div>
    <p class="small" id="bg-note"></p>
  </section>`;
    }
    head() {
      return `
    <div class="picks" data-views="bounce" role="group" aria-label="Quick select">
      <span class="muted small">Select</span>
      <button data-pick="all">All</button>
      <button data-pick="typing">Typing</button>
      <button data-pick="wasd">WASD</button>
      <button data-pick="mods">Mods</button>
      <button data-pick="none">Clear</button>
    </div>`;
    }

    bind() {
      this.cfg = { 1: null, 2: null };
      this.group = 1;
      this.$$('[data-pick]').forEach((b) => { b.onclick = () => this.pick(b.dataset.pick); });
      this.$$('[data-group]').forEach((b) => { b.onclick = () => { this.group = Number(b.dataset.group); this.draw(); }; });
      const win = this.$('#bg-win'), depth = this.$('#bg-depth');
      win.oninput = () => { this.$('#bg-win-out').textContent = Number(win.value) ? `${win.value} ms` : 'off'; };
      depth.oninput = () => { this.$('#bg-depth-out').textContent = App.ui.mm(depth.value / 100); };
      this.$('#bg-save').onclick = () => this.save({ windowMs: Number(win.value), depthCmm: Number(depth.value) }, `Group ${this.group} saved to the keyboard`);
      this.$('#bg-guard').onclick = () => this.setKeys(true);
      this.$('#bg-unguard').onclick = () => this.setKeys(false);
    }

    has(f) { return (this.st.features ?? []).includes(f); }

    reason() {
      const r = App.pageReason('bounce');
      if (r) return r;
      return this.has('bounceGuard') ? null : App.ui.firmwareReason('Bounce guard');
    }

    async show() {
      const reason = this.reason();
      this.gate(this.$('#bg-panel'), reason);
      this.selection();
      if (!reason) await this.load();
    }
    state() { if (App.st.view === 'bounce') this.selection(); }

    async load() {
      try {
        for (const g of GROUPS) this.cfg[g.id] = this.has(g.feature) ? await App.api('GET', g.route) : null;
        App.ui.showError(this.$('#bg-panel'), null);
      } catch (e) { App.ui.showError(this.$('#bg-panel'), `Could not read the bounce guard: ${e.message}`); }
      this.draw();
    }

    draw() {
      if (!this.cfg[2] && this.group === 2) this.group = 1;
      this.$$('[data-group]').forEach((b) => {
        const id = Number(b.dataset.group);
        b.classList.toggle('primary', id === this.group);
        b.disabled = !this.cfg[id];
        b.title = this.cfg[id] ? '' : 'Flash the latest build for group 2';
      });
      const cfg = this.cfg[this.group];
      if (cfg) {
        this.$('#bg-win').value = cfg.windowMs; this.$('#bg-win').oninput();
        this.$('#bg-depth').value = cfg.depthCmm; this.$('#bg-depth').oninput();
      }
      const on = GROUPS.filter((g) => this.cfg[g.id]?.windowMs).map((g) => `${g.id}: ${this.cfg[g.id].windowMs} ms / ${App.ui.mm(this.cfg[g.id].depthCmm / 100)}`);
      this.$('#bg-chip').textContent = on.length ? on.join(' · ') : 'off';
      const n = [...App.keyEls.keys()].filter((s) => this.inGroup(this.group, s)).length;
      this.$('#bg-note').textContent = `Group ${this.group}: ${n} key${n === 1 ? '' : 's'}. A key in group 2 (window on) uses group 2.`;
      this.selection();
      this.repaint();
    }

    inGroup(id, slot) { const k = this.cfg[id]?.keys; return Boolean(k && ((k[slot >> 3] ?? 0) >> (slot & 7)) & 1); }

    keyValue(slot) {
      const g = this.inGroup(2, slot) && this.cfg[2]?.windowMs ? 2 : this.inGroup(1, slot) ? 1 : 0;
      return g ? { text: `G${g}`, title: `bounce guard group ${g}` } : null;
    }

    selection() {
      const n = this.selected.length, ok = Boolean(this.cfg?.[this.group]);
      for (const id of ['#bg-guard', '#bg-unguard']) { this.$(id).disabled = !n || !ok; this.$(id).title = n ? '' : 'Select keys on the board first'; }
    }

    pick(kind) {
      this.select(kind === 'none' ? [] : [...App.keyEls].filter(([, el]) => kind === 'all' || window.GROUPS[kind](el.dataset.name)).map(([slot]) => slot));
    }

    async setKeys(on) {
      const keys = [...(this.cfg[this.group]?.keys ?? new Array(16).fill(0))];
      for (const s of this.selected) keys[s >> 3] = on ? keys[s >> 3] | (1 << (s & 7)) : keys[s >> 3] & ~(1 << (s & 7));
      const n = this.selected.length;
      await this.save({ keys }, `${n} key${n === 1 ? '' : 's'} ${on ? 'put in' : 'taken out of'} group ${this.group}, saved to the keyboard`);
    }

    async save(body, msg) {
      const g = GROUPS[this.group - 1];
      const done = await App.busy(this.$('#bg-panel'), 'Saving…', async () => { this.cfg[g.id] = await App.api('POST', g.route, body); this.draw(); });
      if (done) App.toast(msg);
    }
  });
})();
