// Switches: Actuation point and Rapid trigger tabs, one form for the keys selected on the board (drag
// across keys, or the quick picks). Edits stay while the selection changes; Save writes them to every
// selected key, undoable. The switch picture beside the sliders is switch-viz-panels.js.
(() => {
  const App = window.App;
  const FULL_TRAVEL_MM = 3.6;
  const MM = ['actuation', 'release', 'rtPress', 'rtRelease', 'deadZone'];
  const FLAGS = ['rapidTrigger', 'continuousRt'];

  App.page.define(['actuation', 'rt'], class extends App.KeyPage {
    markup() {
      return `
  <form class="panel wide" id="switch-form" data-views="actuation rt">
    <h2><span><span data-views="actuation">Actuation</span><span data-views="rt">Rapid trigger</span></span> <span class="chip" id="sel-count">0 keys selected</span></h2>
    <p class="muted small" id="switch-note"></p>
    <div class="grid2">
      <label class="toggle" data-views="rt"><input type="checkbox" name="rapidTrigger"><span class="switch"></span> Rapid trigger</label>
      <div data-views="rt" id="cont-rt" class="field">
        <label class="toggle"><input type="checkbox" name="continuousRt"><span class="switch"></span> Continuous rapid trigger</label>
        <p class="muted small">Stays armed until the key is fully up, so it keeps firing anywhere in the press.</p>
      </div>
      <label data-views="actuation">Actuation point <output data-for="actuation"></output>
        <input type="range" name="actuation" min="0.1" max="3.4" step="0.05">
        <span class="help">How far down the key types. Smaller = faster, but easier to set off by accident.</span></label>
      <label data-views="actuation">Release point <output data-for="release"></output>
        <input type="range" name="release" min="0.1" max="3.4" step="0.05">
        <span class="help">How far the key must come back up before it lets go. Keep it above the actuation point.</span></label>
      <label data-views="actuation">Bottom dead zone <output data-for="deadZone"></output>
        <input type="range" name="deadZone" min="0" max="1" step="0.05">
        <span class="help">Ignores the last bit of travel, so pressing hard at the bottom is not seen as a new move.</span></label>
      <label data-views="rt">Press sensitivity <output data-for="rtPress"></output>
        <input type="range" name="rtPress" min="0.01" max="1" step="0.01">
        <span class="help">How far the key must move down again to fire again.</span></label>
      <label data-views="rt">Release sensitivity <output data-for="rtRelease"></output>
        <input type="range" name="rtRelease" min="0.01" max="1" step="0.01">
        <span class="help">How far the key must move up to let go.</span></label>
    </div>
  </form>`;
    }
    head() {
      return `
    <div class="picks" data-views="actuation rt" role="group" aria-label="Quick select">
      <span class="muted small">Select</span>
      <button data-pick="all">All</button>
      <button data-pick="typing">Typing</button>
      <button data-pick="wasd">WASD</button>
      <button data-pick="mods">Mods</button>
      <button data-pick="none">Clear</button>
    </div>`;
    }

    bind() {
      const f = this.form = this.$('#switch-form');
      this.edited = new Set();        // fields changed since the last save
      this.listen(f, 'input', (e) => {
        const { name, value, type } = e.target;
        if (!name) return;
        this.edited.add(name);
        e.target.indeterminate = false;
        e.target.closest('label').classList.add('changed');
        e.target.closest('label').classList.remove('mixed');
        if (type === 'range') App.$(`output[data-for=${name}]`, f).textContent = App.ui.mm(value);
      });
      this.tracker = this.track(f, { save: () => this.save(), discard: () => { this.edited.clear(); this.selection(); } });
      this.$$('[data-pick]').forEach((b) => { b.onclick = () => this.pick(b.dataset.pick); });
    }

    state(st) {
      // continuous RT exists only on the open firmware
      this.gate(this.$('#cont-rt'), st.info?.custom ? null : App.ui.firmwareReason('Continuous rapid trigger'));
      this.selection();
    }

    // the switch drawing next to the sliders follows the keys live while the page is open
    show() { App.switchVizPanels.show(); }
    hide() { App.switchVizPanels.hide(); }

    // the keys show their actuation (with rapid trigger: press / release sensitivity) and a bar as deep
    keyValue(slot) {
      const s = this.st.switches[slot];
      return {
        text: this.st.view === 'rt' ? (s.rapidTrigger ? `${s.rtPress.toFixed(2)}/${s.rtRelease.toFixed(2)}` : 'off') : s.actuation.toFixed(2),
        bar: s.actuation / 3.4, barOff: this.st.view === 'rt' && !s.rapidTrigger, mark: s.actuation / FULL_TRAVEL_MM,
      };
    }

    selection() {
      const f = this.form, sw = this.st.switches;
      const n = this.st.selected.size;
      this.$('#sel-count').textContent = n === 1 ? '1 key selected' : `${n} keys selected`;
      const now = this.common([...MM, ...FLAGS], (s) => sw[s]);
      for (const name of [...MM, ...FLAGS]) {
        const el = f.elements[name], label = el.closest('label'), c = now[name];
        label.classList.toggle('changed', this.edited.has(name));
        if (this.edited.has(name)) continue;
        if (FLAGS.includes(name)) { el.checked = Boolean(c.value); el.indeterminate = c.mixed; continue; }
        if (!c.none) el.value = c.value;
        App.$(`output[data-for=${name}]`, f).textContent = c.none ? '–' : c.mixed ? 'mixed' : App.ui.mm(c.value);
        label.classList.toggle('mixed', c.mixed);
      }
      const keys = this.selected.filter((s) => sw[s]).length;
      this.tracker.setReady(keys > 0, 'Select keys on the board to change them.');
      this.$('#switch-note').textContent = keys
        ? `Changes apply to the ${keys === 1 ? 'selected key' : `${keys} selected keys`}.` : 'Select keys on the board (drag across keys to select many, or use the quick picks).';
    }

    pick(kind) {
      this.select(kind === 'none' ? [] : [...App.keyEls].filter(([, el]) => kind === 'all' || window.GROUPS[kind](el.dataset.name)).map(([slot]) => slot));
    }

    async save() {
      const f = this.form, st = this.st;
      const body = { slots: this.selected };
      for (const name of this.edited) body[name] = f.elements[name].type === 'checkbox' ? f.elements[name].checked : Number(f.elements[name].value);
      const fields = Object.keys(body).filter((k) => k !== 'slots');
      const only = (src) => Object.fromEntries(fields.map((k) => [k, src?.[k]]));
      const before = body.slots.map((s) => [s, only(st.switches[s])]);
      st.switches = (await App.api('POST', '/api/switches', body)).switches;
      this.edited.clear();
      App.onSelectionChange();
      const n = body.slots.length;
      App.history?.push({ label: `${fields.join(', ')} on ${n} key${n === 1 ? '' : 's'}`,
        undo: () => this.write(before), redo: () => this.write(body.slots.map((s) => [s, only(body)])) });
    }

    // [slot, values] pairs, keys with the same values in one request (undo / redo)
    async write(pairs) {
      const groups = new Map();
      for (const [slot, v] of pairs) {
        const k = JSON.stringify(v);
        if (!groups.has(k)) groups.set(k, { ...v, slots: [] });
        groups.get(k).slots.push(slot);
      }
      for (const body of groups.values()) this.st.switches = (await App.api('POST', '/api/switches', body)).switches;
      this.tracker.clear();
      this.edited.clear();
      App.onSelectionChange();
    }
  });
})();
