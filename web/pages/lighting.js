// RGB settings > Effects: the lighting effect, its colour, brightness and speed. The keys preview it
// (effect-preview.js: the board hooks of this view); the keyboard shows it after Save. Effect names
// and descriptions: effect-info.js; preset buttons: effect-presets.js; recent colours: recent-colours.js.
(() => {
  const App = window.App;
  const PRESETS = ['Red', 'Orange', 'Yellow', 'Green', 'Cyan', 'Blue', 'Magenta'];
  const BRIGHTNESS = ['lowest', 'low', 'medium', 'high', 'highest'];
  const SPEED = ['slowest', 'slow', 'medium', 'fast', 'fastest'];
  // a lighting state as the request that sets it (undo / redo)
  const asBody = (l) => ({ mode: l.mode, brightness: l.brightness, speed: l.speed, option: l.option,
    ...(l.rainbow ? { rainbow: true } : l.presetColour !== null && l.presetColour !== undefined ? { presetColour: l.presetColour }
      : { color: App.ui.hex([l.r, l.g, l.b]).slice(1) }) });

  App.page.define('lighting', class extends App.Page {
    markup() {
      return `
  <form class="panel" id="light-form" data-views="lighting">
    <h2>Lighting effect</h2>
    <div class="effect-presets" id="light-presets">
      <span class="muted small">Presets</span>
      <div class="preset-row"></div>
    </div>
    <div class="grid2">
      <label>Effect <select name="mode"></select></label>
      <label id="option-row">Direction <select name="option"></select></label>
      <label>Brightness <output data-for="brightness"></output>
        <input type="range" name="brightness" min="0" max="4" step="1"></label>
      <label>Speed <output data-for="speed"></output>
        <input type="range" name="speed" min="0" max="4" step="1"></label>
    </div>
    <p id="effect-info" class="muted effect-info"></p>
    <div class="colours">
      <label class="row"><input type="radio" name="colourKind" value="custom"> Colour
        <input type="color" name="color"></label>
      <label class="row"><input type="radio" name="colourKind" value="rainbow"> Rainbow</label>
      <label class="row"><input type="radio" name="colourKind" value="preset"> Preset
        <select name="presetColour"></select></label>
    </div>
  </form>`;
    }

    bind() {
      const f = this.f = this.$('#light-form');
      const builtIn = Object.assign(document.createElement('optgroup'), { label: 'Built-in effects' });
      App.effectModes.forEach(([n, label]) => builtIn.append(new Option(label, n)));
      f.elements.mode.append(builtIn);
      PRESETS.forEach((label, i) => f.elements.presetColour.add(new Option(label, i)));
      f.elements.mode.addEventListener('change', () => this.optionRow(0));
      f.addEventListener('input', (e) => {
        if (['brightness', 'speed'].includes(e.target.name)) this.outputs();
        if (e.target.name === 'color') f.elements.colourKind.value = 'custom';
        if (e.target.name === 'presetColour') f.elements.colourKind.value = 'preset';
      });
      App.recentColours.mount(this.$('.colours'), f.elements.color, 'light');
      this.tracker = this.track(f, {
        note: 'The keys above preview it; the keyboard shows it after Save.',
        save: () => this.save(),
        discard: () => this.fill(this.st.lighting),
      });
      this.presets();
      App.effectPreview.bind();
    }

    // the keys preview the effect while the page is open (effect-preview.js)
    show() { App.effectPreview.sync(); }
    hide() { App.effectPreview.sync(); }
    selection() { App.effectPreview.sync(); }
    paint(slot, el) { return App.effectPreview.paint(slot, el); }

    // the open firmware's own effects arrive with the state
    state(st) {
      const modeSel = this.f.elements.mode;
      App.$$('optgroup[data-open]', modeSel).forEach((o) => o.remove());
      if (Object.keys(st.openModes ?? {}).length) {
        const g = Object.assign(document.createElement('optgroup'), { label: 'Open firmware effects' });
        g.dataset.open = 1;
        Object.entries(st.openModes).forEach(([n, label]) => g.append(new Option(`${label}${App.isAnalogEffect(Number(n)) ? ' (reacts to press depth)' : ''}`, Number(n))));
        modeSel.append(g);
      }
      if (st.lighting) this.fill(st.lighting);
      this.tracker.clear();
      this.presets();
    }

    fill(l) {
      const e = this.f.elements;
      this.keepMode(l.mode);
      e.mode.value = l.mode;
      this.optionRow(l.option);
      e.brightness.value = l.brightness;
      e.speed.value = l.speed;
      this.outputs();
      e.color.value = App.ui.hex([l.r, l.g, l.b]);
      e.presetColour.value = l.presetColour ?? 0;
      e.colourKind.value = l.rainbow ? 'rainbow' : l.presetColour !== null ? 'preset' : 'custom';
    }
    // the keyboard can be on an effect this list does not offer (the Paint picture, the live
    // screen colour, one a program set): show it as "Current" so the list is never blank, and
    // Save leaves it alone instead of sending an empty effect
    keepMode(mode) {
      const sel = this.f.elements.mode;
      App.$$('optgroup[data-current]', sel).forEach((o) => o.remove());
      if (mode === undefined || mode === null || [...sel.options].some((o) => Number(o.value) === mode)) return;
      const name = { 0: 'None set', 13: 'Painted picture (Lighting › Paint)', 21: 'Live screen colour' }[mode] ?? this.st?.openModes?.[mode] ?? `Effect ${mode}`;
      const g = Object.assign(document.createElement('optgroup'), { label: 'Current' });
      g.dataset.current = 1;
      g.append(new Option(`${name} (keep)`, mode));
      sel.prepend(g);
    }
    outputs() {
      const e = this.f.elements;
      App.$('output[data-for=brightness]', this.f).textContent = BRIGHTNESS[e.brightness.value];
      App.$('output[data-for=speed]', this.f).textContent = SPEED[e.speed.value];
    }
    optionRow(value) {
      const e = this.f.elements, mode = Number(e.mode.value);
      this.$('#effect-info').textContent = App.effectInfo(mode, this.st.info?.custom);
      const opts = [App.effectModes.find((m) => m[0] === mode)?.[2]].filter(Array.isArray)[0] ?? null;
      this.$('#option-row').hidden = !opts;
      e.option.innerHTML = '';
      (opts || []).forEach((label, i) => e.option.add(new Option(label, i)));
      if (opts) e.option.value = Math.min(value ?? 0, opts.length - 1);
    }
    // preset buttons: only effects this firmware offers; a click fills the form
    presets() {
      const e = this.f.elements;
      const colour = () => { const [r, g, b] = App.ui.rgb(e.color.value); return { r, g, b }; };
      App.effectPresets.render(this.$('#light-presets'), [...e.mode.options].map((o) => o.value), colour, (l) => { this.fill(l); this.tracker.mark(); });
    }

    async save() {
      const e = this.f.elements;
      const keep = !e.mode.value || e.mode.selectedOptions[0]?.parentElement?.dataset.current;
      const body = { ...(keep ? {} : { mode: Number(e.mode.value) }), brightness: Number(e.brightness.value), speed: Number(e.speed.value),
        option: this.$('#option-row').hidden ? 0 : Number(e.option.value) };
      const kind = e.colourKind.value;
      if (kind === 'rainbow') body.rainbow = true;
      else if (kind === 'preset') body.presetColour = Number(e.presetColour.value);
      else body.color = e.color.value.slice(1);
      const before = this.st.lighting;
      await this.write(body);
      if (body.color) App.recentColours.push('light', `#${body.color}`);
      if (before) App.history?.push({ label: 'lighting', undo: () => this.write(asBody(before)), redo: () => this.write(body) });
    }
    async write(body) {
      this.st.lighting = (await App.api('POST', '/api/lighting', body)).lighting;
      this.fill(this.st.lighting);
      this.tracker.clear();
    }
  });
})();
