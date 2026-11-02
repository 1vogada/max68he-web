// Settings > Interface: how this page looks (theme) and which extras it shows (selection box on
// every keyboard, extra layers). Nothing here changes the keyboard: UI preferences (prefs.js:
// config/ui.json, every browser on this PC) and the theme (this browser). Saved at once.
(() => {
  const App = window.App;

  App.page.define('interface', class extends App.Page {
    markup() {
      return `
  <section class="panel" id="look-panel" data-views="interface">
    <h2>Appearance</h2>
    <div class="seg-tabs" role="group" aria-label="Colour theme" id="theme-tabs">
      <button type="button" data-theme-pick="system">Like the system</button>
      <button type="button" data-theme-pick="light">Light</button>
      <button type="button" data-theme-pick="dark">Dark</button>
    </div>
    <p class="muted small">Only changes this page, in this browser.</p>
    <label class="toggle"><input type="checkbox" id="marquee-everywhere"><span class="switch"></span> Selection box on every keyboard</label>
    <p class="muted small">Drag from empty space around the board to pick keys on every page, not only Actuation and Rapid trigger. Pages that edit one key open the top-left key the box touches. Applies in every browser on this PC.</p>
    <label class="toggle"><input type="checkbox" id="extra-layers"><span class="switch"></span> Extra layers (Layer 1-3)</label>
    <p class="muted small">Three more keymaps that change keys without Fn, switched by MO1-3 (hold) or TG1-3 (toggle) keys. Adds Layer 1-3 to Remap's layer row and puts those keys in the key picker. Open firmware only.</p>
  </section>
  <section class="panel" id="log-panel" data-views="interface">
    <h2>Console log</h2>
    <p class="muted small">Everything this page sends to the keyboard is written to the browser console (F12 → Console) after it happens:
      <code>[apply] Switches: 4 keys, actuation 1.20 mm -&gt; ok (230 ms)</code>, and failures with the reason. API keys never appear there.</p>
    <label class="toggle"><input type="checkbox" id="log-debug"><span class="switch"></span> Debug lines (every read too)</label>
    <p class="muted small">Adds a <code>[read]</code> line for every request that only reads (state, lists, live status). Only this browser.</p>
    <div class="row-buttons"><button type="button" id="log-dump">Print the last 300 lines to the console</button></div>
  </section>`;
    }

    bind() {
      this.$$('[data-theme-pick]').forEach((b) => { b.onclick = () => { App.ui.setTheme(b.dataset.themePick); this.show(); App.log.info('ui', `theme: ${b.dataset.themePick}`); }; });
      const marquee = this.$('#marquee-everywhere'), layers = this.$('#extra-layers');
      marquee.onchange = () => App.prefs.set('marqueeEverywhere', marquee.checked).then(() => App.toast(`Selection box on every keyboard: ${marquee.checked ? 'on' : 'off'}`));
      layers.onchange = () => App.prefs.set('layers', layers.checked)   // layers.js follows the pref
        .then(() => App.toast(`Extra layers ${layers.checked ? 'on: Layer 1-3 are on Remap\'s layer row' : 'off'}`));
      const dbg = this.$('#log-debug');
      dbg.onchange = () => { App.log.setDebug(dbg.checked); App.toast(`Debug lines ${dbg.checked ? 'on: reads are logged too' : 'off'}`); };
      // the history keeps debug lines even while they are hidden
      this.$('#log-dump').onclick = () => { console.table(App.log.history.map(({ time, level, line }) => ({ time: new Date(time).toLocaleTimeString(), level, line }))); App.toast('Printed to the console (F12)'); };
      this.listen(window, 'prefschange', () => this.show());
      this.show();
    }

    show() {
      const t = App.ui.theme();
      this.$$('[data-theme-pick]').forEach((b) => { b.classList.toggle('on', b.dataset.themePick === t); b.setAttribute('aria-pressed', b.dataset.themePick === t); });
      this.$('#marquee-everywhere').checked = Boolean(App.prefs.get('marqueeEverywhere'));
      this.$('#extra-layers').checked = Boolean(App.prefs.get('layers'));
      this.$('#log-debug').checked = App.log.debugOn();
    }
  });
})();
