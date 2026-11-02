// Settings' other tabs: Reset and AI assistant (the Assistant page is pages/assistant.js), plus Switches >
// Calibration and Key stats > Speed. Settings > General is a SchemaPage (pages/index.js: blocks reportRate,
// options, sleep), no module.
(() => {
  const App = window.App;
  const feats = () => App.st.features ?? [];
  // what the reset loses, named in the confirm
  const RESET_LOSES = 'all 4 profiles: key remaps, Fn layers and user layers, lighting and per-key colours, actuation and '
    + 'rapid trigger, advanced keys (DKS, Mod-Tap, Toggle, Snap Tap), macros, text keys, gamepad and mouse bindings, '
    + 'polling rate and these firmware options';

  // one module, four views: Settings' AI assistant / Reset tabs, Switches > Calibration, Key stats > Speed
  App.page.define(['calibration', 'speed', 'kb-reset', 'ai-key'], class extends App.SettingsPage {
    markup() {
      return `
  <section class="panel" id="calib-panel" data-views="calibration">
    <h2>Key calibration <span class="chip" id="cal-chip">…</span></h2>
    <p class="muted small">Measures each key's real travel, so a setting like "actuate at 1.20 mm" means the same depth on every key.
      Start, then press <b>every key all the way down once</b> and let go: keys turn yellow while pressed, green when done.
      While it runs no key reaches the PC; holding Esc for 2 s cancels.</p>
    <p class="small" id="cal-progress"></p>
    <div class="row-buttons">
      <button type="button" id="cal-start" class="primary">Start calibration</button>
      <button type="button" id="cal-finish" class="primary" hidden>Finish and save</button>
      <button type="button" id="cal-cancel" hidden>Cancel</button>
      <button type="button" id="cal-reset">Reset to default</button>
    </div>
    <p class="muted small">Calibration matches every key to the same full travel. Hall sensors are not perfectly linear, so mid-travel
      depths are close, not lab-exact.</p>
  </section>
  <section class="panel" id="speed-panel" data-views="speed">
    <h2>Speed</h2>
    <p class="muted small">How fast the keyboard reads its sensors (scans/s) and handles them (passes/s). USB polls at 8000 Hz.
      Performance mode (Firmware → Options) switches the lighting off to give the keys more time.</p>
    <div class="row-buttons"><button type="button" id="speed-run">Measure (1 s)</button></div>
    <dl class="facts" id="speed-out"></dl>
  </section>
  <section class="panel" id="fw-reset-panel" data-views="kb-reset">
    <h2>Reset all keyboard settings</h2>
    <p class="muted small">Puts the keyboard back to its factory settings, stored on the keyboard itself. Key calibration is kept.
      Export each profile first if you may want it back.</p>
    <div class="row-buttons"><button type="button" id="fw-reset-btn" class="danger">Reset all keyboard settings…</button></div>
    <p class="muted small" id="fw-reset-note" hidden></p>
  </section>
  <section class="panel" id="ai-panel" data-views="ai-key">
    <h2>AI assistant</h2>
    <p class="muted small">A DeepSeek API key lets the Assistant page change the keyboard with the same tools as the MCP server.
      The key stays on this PC (config/secrets.json) and goes only to DeepSeek; this page never gets it back.</p>
    <form id="ai-key-form" data-nodirty autocomplete="off">
      <label class="field">DeepSeek API key
        <input type="password" name="key" autocomplete="off" spellcheck="false" maxlength="200" placeholder="sk-…"></label>
      <div class="row-buttons"><button type="submit">Save</button><button type="button" id="ai-key-clear">Clear</button></div>
      <p class="muted small" id="ai-key-status" role="status"></p>
    </form>
  </section>`;
    }

    bind() {
      const { api } = App;
      this.$('#cal-start').onclick = () => this.cal('start', 'Starting calibration…');
      this.$('#cal-finish').onclick = () => this.cal('finish', 'Saving the calibration…');
      this.$('#cal-cancel').onclick = () => this.cal('cancel', 'Cancelling…');
      this.$('#cal-reset').onclick = async () => { if (await App.ui.ask('Forget the calibration? Every key goes back to the default travel range.', { ok: 'Forget', danger: true })) this.cal('reset', 'Resetting…'); };
      this.$('#speed-run').onclick = () => App.busy(this.$('#speed-panel'), 'Measuring…', () => this.measure());
      this.$('#fw-reset-btn').onclick = () => this.reset();
      const kf = this.$('#ai-key-form');
      kf.onsubmit = async (ev) => {
        ev.preventDefault();
        try {
          this.showKey(await api('POST', '/api/assistant/key', { key: kf.elements.key.value.trim() }));
          App.toast('DeepSeek key saved');
        } catch (err) { this.$('#ai-key-status').textContent = err.message; App.toast(`DeepSeek key not saved: ${err.message}`, true); }
        kf.elements.key.value = '';
      };
      this.$('#ai-key-clear').onclick = async () => {
        try { this.showKey(await api('DELETE', '/api/assistant/key')); App.toast('DeepSeek key removed from this PC'); } catch (err) { this.$('#ai-key-status').textContent = err.message; App.toast(err.message, true); }
      };
      this.every(400, () => { if (this.calRunning) this.refreshCal(); });
    }

    // Settings > Reset: only on an open firmware that can reset itself
    state(st) {
      super.state(st);
      const btn = this.$('#fw-reset-btn'), note = this.$('#fw-reset-note');
      const custom = Boolean(st.info?.custom), ok = custom && feats().includes('resetFe');
      btn.disabled = !ok;
      note.hidden = ok;
      note.textContent = ok ? '' : custom ? 'Needs a newer open firmware.' : App.ui.firmwareReason('Resetting from here');
    }

    show(view) {
      const ok = Boolean(App.st.info?.custom) && feats().includes('calibration');
      this.gate(this.$('#calib-panel'), ok ? null : App.ui.firmwareReason('Calibration'));
      this.gate(this.$('#speed-panel'), App.st.info?.custom ? null : App.ui.firmwareReason('Speed figures'));
      if (ok && view === 'calibration') this.refreshCal();
      if (view === 'ai-key') this.aiKey();
    }

    // ---- calibration and speed ----
    showCal(s) {
      const $ = (q) => this.$(q);
      $('#cal-chip').textContent = s.running ? 'running' : s.calibratedKeys ? `${s.calibratedKeys} of ${s.keys} keys calibrated` : 'not calibrated';
      $('#cal-progress').textContent = s.running ? `Done: ${s.doneThisRun} of ${s.keys} keys. Press the rest to the bottom once.` : '';
      $('#cal-start').hidden = s.running; $('#cal-reset').hidden = s.running;
      $('#cal-finish').hidden = !s.running; $('#cal-cancel').hidden = !s.running;
      $('#cal-finish').disabled = !s.doneThisRun;
      this.calRunning = s.running;            // polled while it runs and the page is shown
    }
    async refreshCal() {
      try { this.showCal(await App.api('POST', '/api/calibration', { action: 'status' })); } catch (e) { this.calRunning = false; this.$('#cal-chip').textContent = e.message; }
    }
    cal(action, msg) {
      return App.busy(this.$('#calib-panel'), msg, async () => {
        const s = await App.api('POST', '/api/calibration', { action });
        this.showCal(s);
        if (action === 'finish') App.toast(s.lastFinish === 'flash error' ? 'Could not save the calibration' : `Calibrated ${s.lastFinish} keys`);
        if (action === 'reset') App.toast('Every key uses the default range again');
      });
    }
    async measure() {
      const r = await App.api('POST', '/api/scan-stats');
      const facts = {
        'Sensor scans': `${r.scansPerSec} /s`, 'Key passes': `${r.passesPerSec} /s`,
        'Pass time': `${r.passAvgUs.toFixed(0)} µs average, ${r.passMaxUs.toFixed(0)} µs worst`,
      };
      if (feats().includes('sectionTime')) {
        const s = r.sections;
        facts['Time per pass'] = `scan ${s.scan} · keys ${s.hall} · layers ${s.logic} · reports ${s.reports} · lights ${s.lightsAndSave} µs`;
      }
      App.ui.facts(this.$('#speed-out'), facts);
    }

    async reset() {
      if (!await App.ui.ask(`Reset all keyboard settings?\n\nThis erases, on the keyboard: ${RESET_LOSES}.\n\n`
        + 'Key calibration is kept. This cannot be undone; export your profiles first if you may want them back.', { ok: 'Reset', danger: true })) return;
      App.busy(this.$('#fw-reset-panel'), 'Resetting the keyboard…', async () => {
        const res = await App.api('POST', '/api/fw-reset', { confirm: 'reset all' });
        this.trackers.forEach((t) => t.clear());
        App.applyState(res.state);
        App.toast('Keyboard reset to factory settings');
      });
    }

    // ---- AI assistant key (saved on the PC, shown only as "set (sk-…abcd)") ----
    showKey(k) { this.$('#ai-key-status').textContent = k?.set ? `Key set (${k.masked}).` : 'No key saved.'; }
    async aiKey() {
      try { this.showKey((await App.api('GET', '/api/assistant')).key); } catch (err) { this.$('#ai-key-status').textContent = err.message; }
    }
  });
})();
