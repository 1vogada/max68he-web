// Firmware > Options: what the open firmware does on its own (indicators, idle lighting, keys, how
// text keys type, the hold bar and mode flashes). The grouped controls are drawn here; any other
// labelled field of the schema's 'fwOptions' block (GET /api/schema) shows under "More" by itself,
// so a new firmware option needs no HTML. Text typing and mode flash are shared controls
// (text-typing-option.js, mode-flash-option.js) that the Typing and Modes tabs show too.
(() => {
  const App = window.App;
  const CAP_NAMES = { compatMode: 'compatibility mode', releaseDebounce: 'release debounce', idleDim: 'dim after idle', holdBar: 'hold progress bar',
    modeFlash: 'mode flash' };
  // drawn by hand above (or by the shared controls); the rest of the block is generated
  const OWN = ['capsIndicator', 'capsColor', 'layerIndicator', 'statusGuide', 'perf', 'dimMinutes', 'dimPercent', 'idleMinutes', 'fnHold', 'snapMode',
    'releaseDebounceMs', 'compatMode', 'unicode', 'textTyping', 'holdBar', 'holdBarColor', 'holdBarEscColor'];

  App.page.define('fwopts', class extends App.SettingsPage {
    markup() {
      return `
  <form class="panel wide" id="fw-form" data-views="fwopts" autocomplete="off">
    <h2>Firmware options</h2>
    <div class="fw-groups">
      <fieldset class="fw-group">
        <legend>Indicators</legend>
        <label class="toggle"><input type="checkbox" name="capsIndicator"><span class="switch"></span> Caps Lock lights the Caps key</label>
        <label>Caps Lock colour <input type="color" name="capsColor"></label>
        <label class="toggle"><input type="checkbox" name="layerIndicator"><span class="switch"></span> Show the active layer's keys</label>
        <label class="toggle"><input type="checkbox" name="statusGuide"><span class="switch"></span> Fn status flashes</label>
      </fieldset>
      <fieldset class="fw-group">
        <legend>Lighting and power</legend>
        <div class="field">
          <label class="toggle"><input type="checkbox" name="perf"><span class="switch"></span> Performance mode (lighting off)</label>
          <p class="muted small">The keyboard stops drawing lighting effects and the LEDs stay off, so all its time goes to the keys. Game mode and calibration still light up.</p>
        </div>
        <div class="field fw-dim" data-cap="idleDim">
          <label>Dim lighting after idle <output data-for="dimMinutes"></output>
            <input type="range" name="dimMinutes" min="0" max="60" step="1"></label>
          <label>Dimmed brightness <output data-for="dimPercent"></output>
            <input type="range" name="dimPercent" min="5" max="90" step="5"></label>
          <p class="muted small">The lighting fades to this level first, then turns off at "Lighting off after idle". A dim time at or after the off time is skipped. Any key wakes it.</p>
        </div>
        <label>Lighting off after idle <output data-for="idleMinutes"></output>
          <input type="range" name="idleMinutes" min="0" max="60" step="1">
          <span class="help">0 = never.</span></label>
      </fieldset>
      <fieldset class="fw-group">
        <legend>Keys</legend>
        <div class="field">
          <label class="toggle"><input type="checkbox" name="fnHold"><span class="switch"></span> Fn layer pick only while held</label>
          <p class="muted small">Fn + Home / Del / PgUp / PgDn picks Fn layer 1 / 2 / 3 / 4. Off: the pick stays until you pick another. On: it only applies while you hold that key.</p>
        </div>
        <label>Snap Tap when both keys are down
          <select name="snapMode"><option value="last">Last pressed wins</option><option value="neutral">Neither (neutral)</option><option value="first">First pressed wins</option><option value="deeper">Deeper pressed wins (Rappy Snappy)</option></select></label>
        <div class="field" data-cap="releaseDebounce">
          <label>Release debounce <output data-for="releaseDebounceMs"></output>
            <input type="range" name="releaseDebounceMs" min="0" max="10" step="1"></label>
          <p class="muted small">After you let go, a key stays down this long, so a key that flickers on release isn't sent twice. Presses are never delayed. Off for the fastest rapid trigger.</p>
        </div>
        <div class="field" data-cap="compatMode">
          <label class="toggle"><input type="checkbox" name="compatMode"><span class="switch"></span> Compatibility mode (6-key)</label>
          <p class="muted small">The keyboard reports itself as a plain 6-key boot keyboard, without n-key rollover, for a BIOS, a console or a KVM switch that doesn't see keys otherwise. Only 6 keys at once (plus modifiers) reach the PC.</p>
        </div>
      </fieldset>
      <fieldset class="fw-group">
        <legend>Text keys</legend>
        <label class="unicode-field">Special characters in text keys are typed for
          <select name="unicode"><option value="windows">Windows</option><option value="linux">Linux</option><option value="mac">macOS</option></select>
          <span class="help">How the keyboard enters characters a US keyboard doesn't have (é, °, ( ͡° ͜ʖ ͡°), emoji…). Windows needs a one-time setting, see the Text keys page.</span></label>
        <div id="fw-text-typing"></div>
      </fieldset>
      <fieldset class="fw-group">
        <legend>Hold bar and mode flash</legend>
        <div class="field" data-cap="holdBar">
          <label class="toggle"><input type="checkbox" name="holdBar"><span class="switch"></span> Hold progress bar</label>
          <label>Hold bar colour <input type="color" name="holdBarColor"></label>
          <label>Hold bar colour for Esc holds <input type="color" name="holdBarEscColor"></label>
          <p class="muted small">While you hold a key for a key action "hold" rule, Home, Del, PgUp, PgDn and Right fill up over the hold time, then flash 3 times when it fires. Shown over any lighting, also with the lighting off. Esc holds (Fn + Esc to leave all modes, hold rules on Esc) use the Esc colour.</p>
        </div>
        <div class="field" data-cap="modeFlash" id="fw-mode-flash"></div>
      </fieldset>
      <fieldset class="fw-group" data-gen-wrap hidden>
        <legend>More</legend>
        <div data-gen></div>
      </fieldset>
    </div>
    <p class="muted small" data-fw-missing hidden></p>
  </form>`;
    }

    bind() {
      const fw = this.$('#fw-form');
      App.textTyping.mount(this.$('#fw-text-typing'));
      App.modeFlash.mount(this.$('#fw-mode-flash'));
      this.listen(fw, 'input', (e) => { if (['idleMinutes', 'dimMinutes', 'dimPercent', 'releaseDebounceMs'].includes(e.target.name)) this.idleText(); });
      this.tracker = this.form(fw, { fill: (st) => this.fill(st.fwOptions), save: () => this.save() });
      // other pages call it after they change an option (Key wizard's hold bar, Quick settings…)
      App.fillFirmware = (o) => { this.fill(o); this.tracker.clear(); };
      this.schema('fwOptions', this.$('[data-gen]'), { skip: OWN }).then((g) => {
        if (!g?.controls.length) return;
        this.more = g;
        this.$('[data-gen-wrap]').hidden = false;
        this.fill(App.st.fwOptions);
      });
      this.fill(App.st.fwOptions);   // gated until the state arrives
    }

    fill(o) {
      const f = this.$('#fw-form');
      this.gate(f, o ? null : App.ui.firmwareReason('These options'));
      App.textTyping?.fill(o);
      App.modeFlash?.fill(o);   // (again below: the data-cap pass shows the Settings one by the caps alone)
      if (!o) return;
      const has = App.st.features ?? [];
      const e = f.elements;
      e.capsIndicator.checked = o.capsIndicator;
      e.layerIndicator.checked = o.layerIndicator;
      e.statusGuide.checked = o.statusGuide;
      e.fnHold.checked = Boolean(o.fnHold);
      e.fnHold.closest('.field').hidden = !has.includes('fnLayers');
      e.unicode.value = o.unicode ?? 'windows';
      e.perf.checked = Boolean(o.perf);
      e.perf.closest('.field').hidden = !has.includes('perfMode');
      e.unicode.closest('label').hidden = !has.includes('textKeys');
      e.snapMode.value = o.snapMode;
      e.idleMinutes.value = o.idleMinutes;
      // options shown only when the flashed firmware reports them (CAPS bits)
      const missing = [];
      App.$$('[data-cap]', f).forEach((el) => {
        el.hidden = !has.includes(el.dataset.cap);
        if (el.hidden) missing.push(CAP_NAMES[el.dataset.cap]);
      });
      const note = App.$('[data-fw-missing]', f);
      note.hidden = !missing.length;
      note.textContent = missing.length ? `Not in the flashed firmware: ${missing.join(', ')}. Flash a newer open firmware for them.` : '';
      e.compatMode.checked = Boolean(o.compatMode);
      e.releaseDebounceMs.value = o.releaseDebounceMs ?? 0;
      e.dimMinutes.value = o.dimMinutes ?? 0;
      e.dimPercent.value = o.dimPercent ?? 30;
      this.idleText();
      e.capsColor.value = App.ui.hex(o.capsColor);
      e.holdBar.checked = o.holdBar !== false;
      e.holdBarColor.value = App.ui.hex(o.holdBarColor ?? [0, 255, 0]);
      e.holdBarEscColor.value = App.ui.hex(o.holdBarEscColor ?? [255, 0, 0]);
      e.holdBarEscColor.closest('label').hidden = !o.holdBarEscColor;
      this.more?.fill(o, has);
      App.modeFlash?.fill(o);   // after the data-cap pass: also hidden when the firmware has no option bytes 24..43
    }

    async save() {
      const e = this.$('#fw-form').elements;
      const has = (feature) => (App.st.features ?? []).includes(feature);
      const r = await App.api('POST', '/api/fw-options', {
        ...this.more?.read(),
        capsIndicator: e.capsIndicator.checked, layerIndicator: e.layerIndicator.checked, statusGuide: e.statusGuide.checked, fnHold: e.fnHold.checked,
        unicode: e.unicode.value, perf: e.perf.checked, snapMode: e.snapMode.value, idleMinutes: Number(e.idleMinutes.value), capsColor: e.capsColor.value.slice(1),
        ...(App.textTyping.supported() ? { textTyping: e.textTyping.value } : {}),
        ...(has('compatMode') ? { compatMode: e.compatMode.checked } : {}),
        ...(has('releaseDebounce') ? { releaseDebounceMs: Number(e.releaseDebounceMs.value) } : {}),
        ...(has('idleDim') ? { dimMinutes: Number(e.dimMinutes.value), dimPercent: Number(e.dimPercent.value) } : {}),
        ...(has('holdBar') ? { holdBar: e.holdBar.checked, holdBarColor: e.holdBarColor.value.slice(1),
          ...(App.st.fwOptions?.holdBarEscColor ? { holdBarEscColor: e.holdBarEscColor.value.slice(1) } : {}) } : {}),
        ...(App.modeFlash.supported() ? { modeFlash: App.modeFlash.read(this.$('#fw-mode-flash')) } : {}),
      });
      App.st.fwOptions = r.fwOptions;
      this.fill(r.fwOptions);
    }

    idleText() {
      const f = this.$('#fw-form');
      const e = f.elements, out = (name, text) => { App.$(`output[data-for=${name}]`, f).textContent = text; };
      const v = Number(e.idleMinutes.value), dim = Number(e.dimMinutes.value), ms = Number(e.releaseDebounceMs.value);
      out('idleMinutes', v ? `after ${v} min` : 'never');
      out('dimMinutes', !dim ? 'never' : v && dim >= v ? `after ${dim} min (skipped: off comes first)` : `after ${dim} min`);
      out('dimPercent', `${e.dimPercent.value} %`);
      e.dimPercent.closest('label').hidden = !dim;
      out('releaseDebounceMs', ms ? `${ms} ms` : 'off');
    }
  });
})();
