// The Page base class: what every page does the same way, so a page only says what is its own.
//   markup() / head()  its panels and title-row controls (HTML), put on the page on first open
//   bind()             wire the markup once (after mount)
//   state(st)          fill from the keyboard's state (/api/state): after mount if it is there, and
//                      on every 'statechange'
//   show() / hide()    the page (one of its views) opened / left
//   free()             drop what is heavy while hidden (an editor, a stream); show() brings it back
//   paint / keyDown / keyDrag / selection: board hooks (App.views), only when a page defines them
// Helpers: this.$(sel), this.listen(target, type, fn), this.every(ms, fn) (only while shown),
// this.track(panel, opts) (save bar), this.gate(el, reason). Everything registered through them is
// dropped by unmount(), so a page leaves no listener or timer behind.
// Registering: App.page.define('id' | ['view', 'view2'], class extends App.Page { … }); the views'
// nav entries are in pages/index.js. Family: KeyPage (selects keys on the board), SettingsPage
// (panels of settings, schema forms: ui/schema-form.js), EditorPage (heavy, freed when hidden).
(() => {
  const App = (window.App = window.App || {});

  class Page {
    constructor(views) {
      this.views = views;               // the view ids this page draws (tabs share one page)
      this.id = views[0];
      this.mounted = false;
      this.shown = false;
      this._off = [];                   // undo functions: listeners, timers (unmount)
      this._timers = [];                // [ms, fn, handle] that run while shown
      this.trackers = [];
    }

    markup() { return ''; }
    head() { return ''; }
    bind() {}
    state() {}
    show() {}
    hide() {}
    free() {}

    // ---- lifecycle (the shell calls these) ----
    mount() {
      if (this.mounted) return;
      const html = this.markup(), head = this.head();
      this.slots = [];
      if (html) this.slots.push(App.page.mount(this.id, html));
      if (head) this.slots.push(App.page.mount(this.id, head, 'head'));
      this.mounted = true;
      this.bind();
      if (App.st.info) this.state(App.st);
    }

    unmount() {
      if (!this.mounted) return;
      if (this.shown) this._hide();
      this.free();
      this._off.splice(0).forEach((f) => f());
      this.trackers.splice(0).forEach((t) => App.ui.untrack(t));
      this.slots.forEach((s) => s.remove());
      this.mounted = false;
    }

    _show(view) {
      this.view = view;
      if (!this.shown) {
        this.shown = true;
        for (const t of this._timers) t[2] = setInterval(t[1], t[0]);
      }
      this.show(view);
    }

    _hide() {
      this.shown = false;
      for (const t of this._timers) { clearInterval(t[2]); t[2] = 0; }
      this.hide();
    }

    // ---- helpers ----
    // inside this page's markup (both slots), else the document
    $(sel) {
      for (const s of this.slots ?? []) { const el = s.querySelector(sel); if (el) return el; }
      return null;
    }
    $$(sel) { return (this.slots ?? []).flatMap((s) => [...s.querySelectorAll(sel)]); }

    listen(target, type, fn, opts) {
      target.addEventListener(type, fn, opts);
      this._off.push(() => target.removeEventListener(type, fn, opts));
      return fn;
    }

    // fn every ms while the page is shown
    every(ms, fn) {
      const t = [ms, fn, this.shown ? setInterval(fn, ms) : 0];
      this._timers.push(t);
      this._off.push(() => { clearInterval(t[2]); this._timers.splice(this._timers.indexOf(t), 1); });
    }

    track(panel, opts) {
      const t = App.ui.track(panel, opts);
      this.trackers.push(t);
      return t;
    }

    gate(el, reason) { App.ui.gate(el, reason); }
    get dirty() { return this.trackers.some((t) => t.dirty); }
    get st() { return App.st; }
  }

  // Selects keys on the board: 'one' opens a key's panel, 'many' (Actuation, Rapid trigger) edits them all.
  class KeyPage extends Page {
    get selected() { return [...App.st.selected]; }
    // the one key a single-key page shows (undefined = none)
    get key() { return App.st.selected.size === 1 ? [...App.st.selected][0] : undefined; }
    select(slots) {
      App.st.selected = new Set(slots);
      App.onSelectionChange();
    }
    repaint() { if (this.views.includes(App.st.view)) App.paintKeys(); }
    // single-key pages: keyDown(slot) { return this.chooseKey(slot); } selects only it (asks first when
    // this page has unsaved edits)
    chooseKey(slot) {
      if (App.st.selected.has(slot) && App.st.selected.size === 1) return true;
      if (this.dirty && !App.ui.confirmLeave(() => this.select([slot]))) return true;
      this.select([slot]);
      return true;
    }

    // Per-key values on the board: a page gives keyValue(slot) -> { text, bar (0..1), barOff, mark (0..1),
    // background, title } (null = a plain key) and gets paint() for free.
    keyValue() { return null; }
    paint(slot, el) {
      const v = this.keyValue(slot) ?? {};
      const val = App.$('.val', el), bar = App.$('.bar', el);
      el.style.color = '';
      el.style.background = v.background ?? 'var(--cap)';
      val.textContent = v.text ?? '';
      val.title = v.title ?? '';
      bar.style.width = `${Math.max(0, Math.min(v.bar ?? 0, 1)) * 100}%`;
      bar.classList.toggle('off', Boolean(v.barOff));
      if (v.mark !== undefined) App.$('.mark', el).style.top = `${v.mark * 100}%`;
      return true;
    }

    // a form editing the selected keys: for each field, the keys' common value, 'mixed' or none.
    // values(slot) -> { field: value }; returns { field: { value, mixed, none } }
    common(fields, values) {
      const slots = this.selected.filter((s) => values(s));
      return Object.fromEntries(fields.map((name) => {
        const vals = [...new Set(slots.map((s) => values(s)[name]))];
        return [name, { value: vals[0], mixed: vals.length > 1, none: !vals.length }];
      }));
    }
  }

  // Panels of settings the keyboard stores. form(): a tracked form with fill (from the state) and save;
  // schema(): controls generated from a schema block (ui/schema-form.js) for the block's labelled
  // fields that the page doesn't draw itself (skip), or null when the driver has no schema.
  class SettingsPage extends Page {
    form(panel, { fill, save, note }) {
      // after a save the form shows what the keyboard answered (save puts it in App.st)
      const t = this.track(panel, { note, save: async () => { await save(); fill(App.st); }, discard: () => fill(App.st) });
      this._forms = [...(this._forms ?? []), { t, fill }];
      return t;
    }
    // the state arrived: every form shows it again (edits in progress are dropped only by Discard / leaving)
    state(st) { for (const { t, fill } of this._forms ?? []) if (!t.dirty) { fill(st); t.clear(); } }
    async schema(blockId, box, { skip = [] } = {}) {
      const block = await App.schemaForm?.block(blockId);
      if (!block) return null;
      const labelled = { ...block, fields: block.fields.filter((f) => f.label) };   // unlabelled fields are internal
      return App.schemaForm.mount(box, labelled, { skip });
    }
  }

  // A page that is only schema blocks: App.page({ id, …, schema: { block, title?, route?, state? } }) makes it
  // (app.js), no module, no HTML; several blocks, one panel each: schema: { blocks: [{ block, … }], facts? }.
  // A part: block (id), title, route ('POST /api/…' to save; default the block's "rest", else
  // POST /api/settings/<id> when the driver generates it: "generate": true or settings: true), state (the
  // App.st key holding its values, or st => values; else GET /api/settings/<id>), readOnly (shown, never
  // saved: a block the keyboard only reports), after(reply) (runs after a save). facts(st) -> { label: text }
  // draws a small facts panel first. Gated on each block's needs (a CAPS feature).
  class SchemaPage extends SettingsPage {
    get opt() { return App.page.get(this.id).schema; }
    get parts() { return this.opt.blocks ?? [this.opt]; }
    markup() { return `<div class="panel wide" data-views="${this.id}"><p class="muted small">Loading…</p></div>`; }
    async bind() {
      const opt = this.opt, slot = this.slots[0];
      const blocks = await Promise.all(this.parts.map((p) => App.schemaForm.block(p.block)));
      if (!blocks.some(Boolean)) { slot.querySelector('p').textContent = `No "${this.parts.map((p) => p.block).join('", "')}" in the keyboard schema (GET /api/schema).`; return; }
      slot.innerHTML = (opt.facts ? `<section class="panel" data-views="${this.id}"><h2>${App.ui.esc(opt.factsTitle ?? 'Device')}</h2><dl class="facts" data-facts></dl></section>` : '')
        + this.parts.map((p, i) => (blocks[i] ? App.schemaForm.panel(blocks[i], { view: this.id, title: p.title }) : '')).join('');
      this.items = [];
      for (const [i, p] of this.parts.entries()) {
        const block = blocks[i];
        if (!block) continue;
        const f = slot.querySelector(`form[data-schema-block="${block.id}"]`);
        const gen = App.schemaForm.mount(f.querySelector('[data-gen]'), { ...block, fields: block.fields.filter((x) => x.label) }, { render: false });
        const api = block.generate || p.settings;
        const [method, url] = String(p.route ?? block.rest ?? (api ? `POST /api/settings/${block.id}` : '')).split(' ');
        const it = { p, block, gen, f, values: this.valuesOf(p, block, App.st) };
        if (!it.values && api) {
          try { it.values = await App.api('GET', `/api/settings/${block.id}`); if (typeof p.state !== 'function') App.st[p.state ?? block.id] = it.values; } catch { /* no keyboard / older firmware: the gate says why */ }
        }
        this.items.push(it);
        if (p.readOnly) {
          f.querySelectorAll('input, select, textarea').forEach((x) => { x.disabled = true; });
          f.dataset.nodirty = '';
          continue;
        }
        this.form(f, {
          fill: () => { gen.fill(it.values ?? {}, App.st.features ?? []); this.gateIt(it); },
          save: async () => {
            if (!url) throw new Error(`The schema gives no route to save "${block.id}"`);
            const r = await App.api(method || 'POST', url, gen.read());
            const key = typeof p.state === 'string' ? p.state : block.id;
            it.values = r?.[key] ?? r ?? it.values;
            if (typeof p.state !== 'function') App.st[key] = it.values;
            p.after?.(r);
          },
        });
      }
      for (const it of this.items) { it.gen.fill(it.values ?? {}, App.st.features ?? []); this.gateIt(it); }
      this.drawFacts(App.st);
    }
    valuesOf(p, block, st) { return (typeof p.state === 'function' ? p.state(st) : st[p.state ?? block.id]) ?? null; }
    drawFacts(st) {
      const dl = this.$('[data-facts]');
      if (!dl || !this.opt.facts) return;
      if (st.info) App.ui.facts(dl, this.opt.facts(st)); else dl.innerHTML = '<dd class="muted small">No keyboard connected.</dd>';
    }
    state(st) {
      for (const it of this.items ?? []) {
        it.values = this.valuesOf(it.p, it.block, st) ?? it.values;
        if (it.p.readOnly) it.gen.fill(it.values ?? {}, st.features ?? []);
      }
      this.drawFacts(st);
      super.state(st);
    }
    gateIt(it) {
      const need = it.block.needs;
      const ok = !need || (App.st.features ?? []).includes(need);
      this.gate(it.f, ok ? null : App.ui.firmwareReason(it.block.label ?? App.schemaForm.human(it.block.id)));
    }
  }

  // Heavy editors (Blocks / Blockly, Code / CodeMirror, later the one program they all compile to):
  // the libraries load on first use (App.page.loadFiles, each file once), an editor registers with
  // editor({ name, free() -> true when dropped, dirty, focusKey(name) }), and FREE_AFTER_MS after the
  // page was left every editor without unsaved edits is freed (its DOM and documents; the next visit
  // makes it again). focusKey: a click on the board goes to the editor in front (per-key editing).
  class EditorPage extends Page {
    static FREE_AFTER_MS = 60000;
    editor(e) { (this.editors ??= []).push(e); return e; }
    get dirty() { return super.dirty || (this.editors ?? []).some((e) => e.dirty); }
    get active() { return (this.editors ?? []).find((e) => e.shown?.()) ?? null; }
    focusKey(name) { return Boolean(this.active?.focusKey?.(name)); }
    free() { return (this.editors ?? []).map((e) => (e.dirty ? false : Boolean(e.free?.()))); }
    _show(view) { clearTimeout(this._freeTimer); super._show(view); }
    _hide() {
      super._hide();
      clearTimeout(this._freeTimer);
      this._freeTimer = setTimeout(() => { if (!this.shown) this.free(); }, this.constructor.FREE_AFTER_MS);
    }
  }

  App.Page = Page;
  App.KeyPage = KeyPage;
  App.SettingsPage = SettingsPage;
  App.SchemaPage = SchemaPage;
  App.EditorPage = EditorPage;
})();
