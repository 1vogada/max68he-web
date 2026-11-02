// Lighting > Layers: up to three effects stacked over the lighting effect, drawn by the keyboard itself
// (open firmware, feature 'ledLayers'). Layer 1 is the effect on the Effects page; each layer here has its
// effect, colour, speed, brightness, a blend, an opacity and the keys it covers (pick them on the board).
// GET / POST /api/lighting/layers (src/features/lighting/layers.js). Registered in pages/index.js.
(() => {
  const App = window.App;
  const LAYERS = [2, 3, 4];
  const BLENDS = [['over', 'Over: covers what is under'], ['add', 'Add: adds its light'], ['multiply', 'Multiply: tints / darkens'],
    ['max', 'Max: the brighter of the two']];
  const DIRECTIONS = ['Right', 'Left', 'Down', 'Up'];
  const LEVEL = ['lowest', 'low', 'medium', 'high', 'highest'];
  const WAVE = 4;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const card = (n) => `
    <fieldset class="ll-layer" data-layer="${n}">
      <legend><label class="row"><input type="checkbox" name="on"> Layer ${n}</label></legend>
      <div class="grid2">
        <label>Effect <select name="effect"></select></label>
        <label>Blend <select name="blend">${BLENDS.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('')}</select></label>
        <label>Opacity <output data-for="opacity"></output>
          <input type="range" name="opacity" min="0" max="100" step="5"></label>
        <label class="ll-dir">Direction <select name="direction">${DIRECTIONS.map((d, i) => `<option value="${i}">${d}</option>`).join('')}</select></label>
        <label>Brightness <output data-for="brightness"></output>
          <input type="range" name="brightness" min="0" max="4" step="1"></label>
        <label>Speed <output data-for="speed"></output>
          <input type="range" name="speed" min="0" max="4" step="1"></label>
      </div>
      <div class="ll-colour">
        <label class="row">Colour <input type="color" name="color"></label>
        <label class="row"><input type="checkbox" name="rainbow"> Rainbow colours</label>
      </div>
      <div class="ll-keys">
        <label class="row"><input type="radio" name="keys-${n}" value="all"> Every key</label>
        <label class="row"><input type="radio" name="keys-${n}" value="some"> Only these keys:</label>
        <span class="ll-keylist muted small"></span>
        <button type="button" class="ll-take" data-nodirty>Use the keys selected on the board</button>
        <button type="button" class="ll-show" data-nodirty>Show them on the board</button>
      </div>
    </fieldset>`;

  App.page.define('lightlayers', class extends App.Page {
    markup() {
      return `
  <form class="panel" id="ll-panel" data-views="lightlayers">
    <h2>Lighting layers</h2>
    <p class="muted small">Layer 1 is your lighting effect (the Effects page). Layers 2 to 4 go over it in order, each on
      its own keys. Add is the usual blend for effects that react to presses; Over covers what is under. The keyboard
      draws the layers itself, also without this app.</p>
    <div class="ll-top">
      <label class="row"><input type="checkbox" name="enabled"> Show the layers</label>
      <button type="button" id="ll-off" data-nodirty>Switch every layer off…</button>
    </div>
    <div id="ll-layers">${LAYERS.map(card).join('')}</div>
    <p id="ll-note" class="muted small"></p>
  </form>`;
    }

    bind() {
      const f = this.f = this.$('#ll-panel');
      this.keys = {};                                   // layer -> 'all' | [slots] (as edited)
      this.tracker = this.track(f, {
        note: 'The keyboard draws the layers after Save.',
        save: () => this.save(),
        discard: () => this.fill(this.data),
      });
      this.listen(f, 'input', (e) => { if (e.target.type === 'range') this.outputs(); if (e.target.name === 'effect') this.dirRows(); });
      this.listen(f, 'change', (e) => {
        const box = e.target.closest('.ll-layer');
        if (box && e.target.type === 'radio') this.keys[box.dataset.layer] = e.target.value === 'all' ? 'all' : (this.keys[box.dataset.layer] === 'all' ? [] : this.keys[box.dataset.layer]);
        if (box) this.keyText(box);
      });
      this.listen(f, 'click', (e) => {
        const box = e.target.closest('.ll-layer');
        if (e.target.classList.contains('ll-take') && box) {
          const sel = [...(App.st.selected ?? [])].sort((a, b) => a - b);
          if (!sel.length) { App.toast('Select keys on the board first (click or drag across them).'); return; }
          this.keys[box.dataset.layer] = sel;
          box.querySelector(`input[value=some]`).checked = true;
          this.keyText(box);
          this.tracker.mark();
        }
        if (e.target.classList.contains('ll-show') && box) {
          const k = this.keys[box.dataset.layer];
          App.st.selected.clear();
          (k === 'all' ? App.st.keys.map((x) => x.slot) : k).forEach((s) => App.st.selected.add(s));
          App.paintKeys?.();
        }
      });
      this.$('#ll-off').addEventListener('click', () => this.allOff());
    }

    state(st) {
      const ok = (st.features ?? []).includes('ledLayers');
      this.gate(this.f, ok ? null : App.ui.firmwareReason('Lighting layers'));
      this.ok = ok;
      if (ok && this.shown && !this.tracker.dirty) this.load();
    }
    show() { this.shown = true; if (this.ok && !this.tracker.dirty) this.load(); }
    hide() { this.shown = false; }

    async load() {
      try {
        const { layers } = await App.api('GET', '/api/lighting/layers');
        this.fill(layers);
      } catch (e) {
        this.$('#ll-note').textContent = `Could not read the layers: ${e.message}`;
      }
    }

    fill(d) {
      if (!d) return;
      this.data = d;
      const f = this.f;
      f.elements.enabled.checked = d.enabled;
      for (const l of d.layers) {
        const box = this.box(l.layer), el = (n) => box.querySelector(`[name=${n}]`);
        const sel = el('effect');
        sel.replaceChildren(...d.effects.map((x) => new Option(`${x.name}${App.isAnalogEffect?.(x.mode) ? ' (reacts to press depth)' : ''}`, x.mode)));
        if (!d.effects.some((x) => x.mode === l.mode)) sel.add(new Option(l.effect, l.mode));
        sel.value = l.mode;
        el('on').checked = l.on;
        el('blend').value = l.blend;
        el('opacity').value = l.opacity;
        el('brightness').value = l.brightness;
        el('speed').value = l.speed;
        el('direction').value = l.direction;
        el('color').value = l.color;
        el('rainbow').checked = l.rainbow;
        const slots = l.keys === 'all' ? 'all' : l.keys.map((name) => App.st.keys.find((k) => k.name === name)?.slot).filter((s) => s !== undefined);
        this.keys[l.layer] = slots;
        box.querySelector(`input[value=${slots === 'all' ? 'all' : 'some'}]`).checked = true;
        this.keyText(box);
      }
      this.outputs();
      this.dirRows();
      this.$('#ll-note').textContent = '';
      this.tracker.clear();
    }

    box(n) { return this.$(`.ll-layer[data-layer="${n}"]`); }
    outputs() {
      this.f.querySelectorAll('output[data-for]').forEach((o) => {
        const v = Number(o.parentElement.querySelector('input').value);
        o.textContent = o.dataset.for === 'opacity' ? `${v} %` : LEVEL[v];
      });
    }
    dirRows() { LAYERS.forEach((n) => { this.box(n).querySelector('.ll-dir').hidden = Number(this.box(n).querySelector('[name=effect]').value) !== WAVE; }); }
    keyText(box) {
      const k = this.keys[box.dataset.layer];
      const some = box.querySelector('input[value=some]').checked;
      const names = Array.isArray(k) ? k.map((s) => App.st.keys.find((x) => x.slot === s)?.name ?? `slot ${s}`) : [];
      box.querySelector('.ll-keylist').textContent = !some ? '' : names.length ? names.join(', ') : 'none yet: select keys on the board, then "Use the keys selected"';
      box.classList.toggle('is-off', !box.querySelector('[name=on]').checked);
    }

    // the form -> the request (every layer, so the keyboard ends up exactly as shown)
    body() {
      const f = this.f;
      return {
        enabled: f.elements.enabled.checked,
        layers: LAYERS.map((n) => {
          const box = this.box(n), el = (x) => box.querySelector(`[name=${x}]`);
          const some = box.querySelector('input[value=some]').checked;
          return { layer: n, on: el('on').checked, effect: Number(el('effect').value), blend: el('blend').value,
            opacity: Number(el('opacity').value), brightness: Number(el('brightness').value), speed: Number(el('speed').value),
            direction: Number(el('direction').value), color: el('color').value, rainbow: el('rainbow').checked,
            keys: some ? (Array.isArray(this.keys[n]) ? this.keys[n] : []) : 'all' };
        }),
      };
    }
    summary(d) {
      const on = d.layers.filter((l) => l.on);
      if (!d.enabled) return 'layers hidden (kept)';
      return on.length ? on.map((l) => `${l.layer} ${l.effect} (${l.blend}, ${l.opacity} %, ${l.keys === 'all' ? 'every key' : `${l.keys.length} keys`})`).join('; ') : 'no layer on';
    }
    async save() {
      const body = this.body();
      const empty = body.layers.find((l) => l.on && Array.isArray(l.keys) && !l.keys.length);
      if (empty && !await App.ui.ask(`Layer ${empty.layer} covers no key, so it shows nothing. Save anyway?`, { ok: 'Save' })) throw new Error('not saved');
      const { layers } = await App.api('POST', '/api/lighting/layers', body);
      App.log('lighting', `Lighting layers: ${this.summary(layers)}`);
      this.fill(layers);
    }
    async allOff() {
      if (!this.ok) return;
      if (!await App.ui.ask('Switch every lighting layer off? Their settings stay stored; the lighting effect shows alone.', { ok: 'Switch off' })) return;
      await App.busy(this.f, 'Switching the layers off…', async () => {
        const { layers } = await App.api('POST', '/api/lighting/layers', { layers: LAYERS.map((n) => ({ layer: n, on: false })) });
        App.log('lighting', `Lighting layers: ${this.summary(layers)}`);
        this.fill(layers);
        App.toast('Lighting layers: all off');
      });
    }
  });
})();
