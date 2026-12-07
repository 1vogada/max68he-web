// Quick settings (grouped like Wootility): overview cards that open the page behind them, and
// performance mode at one click. Redrawn from the state each time it is shown or changes.
(() => {
  const App = (window.App = window.App || {});

  const esc = App.ui.esc;
  const mm = App.ui.mm;

  // switch settings of the keys on the board (the keyboard also reports slots without a key)
  const switches = () => [...(App.keyEls?.keys() ?? [])].map((slot) => App.st.switches?.[slot]).filter(Boolean);

  // the most common value of one switch field, and on how many keys
  function common(field) {
    const vals = switches().map((s) => s[field]).filter((v) => v !== undefined);
    const count = new Map();
    vals.forEach((v) => count.set(v, (count.get(v) ?? 0) + 1));
    const [v, n] = [...count].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
    return { v, n, total: vals.length };
  }

  function card(go, title, big, text, extra = '') {
    return `<div class="quick-card"><h3>${title}${go ? `<button type="button" data-open="${go}">Open</button>` : ''}</h3>
      <span class="big">${big}</span><span class="muted small">${text}</span>${extra}</div>`;
  }


  App.page.define('quick', class extends App.Page {
    markup() {
      return '<section class="panel wide" id="quick-panel" data-views="quick"></section>'
        + '<section class="panel wide" id="home-map" data-views="quick"></section>';
    }
    bind() {
      const open = (e) => { const b = e.target.closest('[data-open]'); if (b) App.goto(b.dataset.open); };
      this.$('#quick-panel').onclick = open;
      this.$('#home-map').onclick = open;
    }
    state() { if (this.shown) { this.draw(); this.drawMap(); } }
    show() { this.draw(); this.drawMap(); App.controllerMode.refresh(); }

    // Everything on the keyboard, one tile per nav entry with its tabs: the app's map (from the page registry,
    // so plugins and new pages show up by themselves)
    drawMap() {
      const reg = App.page.registry;
      const first = (h) => (typeof h === 'string' ? h.split(/(?<=\.)\s/)[0] : '');
      const tile = (e) => {
        const tabs = reg.tabs(e.id);
        const why = App.st.info && App.pageReason(e.id);
        return `<div class="map-tile"><button type="button" class="map-head" data-open="${esc(e.id)}"><span class="ico" aria-hidden="true">${esc(e.icon)}</span>
          <strong>${esc(e.label)}</strong>${why ? '<span class="chip">open fw</span>' : ''}</button>
          <p class="muted small">${esc(e.blurb ?? first(e.hint))}</p>
          ${tabs.length ? `<div class="map-tabs">${tabs.map((id) => {
            const t = reg.get(id);
            const fw = App.st.info && App.pageReason(id);
            return `<button type="button" data-open="${esc(id)}"${fw ? ` class="needs-fw" title="${esc(fw)}"` : ''}>${esc(t.tab)}</button>`;
          }).join('')}</div>` : ''}</div>`;
      };
      this.$('#home-map').innerHTML = `<h2>Everything on this keyboard <span class="muted small">find any setting with Ctrl K</span></h2>
        ${reg.nav().filter((g) => g.group).map((g) => `<h3 class="map-group">${esc(g.group)}</h3>
          <div class="map-grid">${g.pages.map(tile).join('')}</div>`).join('')}`;
    }

    draw() {
      const { st } = App;
      const box = this.$('#quick-panel');
      if (!st.info) { box.innerHTML = '<h2>Quick settings</h2><p class="muted">Connect the keyboard to see its settings.</p>'; return; }
      const act = common('actuation');
      const rtOn = switches().filter((s) => s.rapidTrigger).length;
      const perfOk = Boolean(st.fwOptions) && (st.features ?? []).includes('perfMode');
      const light = App.effectName(st.lighting?.mode);   // effect-info.js
      box.innerHTML = `<h2>Quick settings <span class="chip">Profile ${st.profile + 1}</span></h2>
        <div class="quick-grid">
          ${card('actuation', 'Actuation point', act.v === null ? '–' : mm(act.v),
            act.n === act.total ? `on all ${act.total} keys` : `on ${act.n} of ${act.total} keys; the others differ`)}
          ${card('rt', 'Rapid trigger', rtOn ? 'On' : 'Off', rtOn ? `on ${rtOn} of ${act.total} keys` : 'on no key')}
          ${card('', 'Performance mode', perfOk ? (st.fwOptions.perf ? 'On' : 'Off') : '–',
            perfOk ? 'Lighting off, so all of the keyboard\'s time goes to the keys (like Wootility\'s Tachyon mode).'
              : App.ui.firmwareReason('Performance mode'),
            perfOk ? `<label class="toggle"><input type="checkbox" id="quick-perf"${st.fwOptions.perf ? ' checked' : ''}><span class="switch"></span> Performance mode</label>` : '')}
          ${card('lighting', 'Lighting', esc(light), `brightness ${(st.lighting?.brightness ?? 0) + 1} of 5`)}
          ${card('settings', 'Polling rate', `${st.pollingRateHz ?? '–'} Hz`, 'how often the keyboard reports to the PC')}
          ${card('profiles', 'Profile', esc(App.profileMeta?.onboard?.[st.profile]?.name ?? `${st.profile + 1} of 4`), `profile ${st.profile + 1} of 4: switch, save or load profiles`)}
        </div>`;
      // Controller mode (ui/controller-mode.js): one card made once, moved into each redraw so it keeps its state
      if (!this.cm) this.cm = App.ui.controllerMode(Object.assign(document.createElement('div'), { className: 'quick-card' }), { heading: 'h3' });
      box.querySelector('.quick-grid').prepend(this.cm);
      const perf = this.$('#quick-perf');
      if (perf) {
        perf.onchange = () => App.busy(box, 'Saving…', async () => {
          try {
            const r = await App.api('POST', '/api/fw-options', { perf: perf.checked });
            App.st.fwOptions = r.fwOptions;
            App.fillFirmware?.(r.fwOptions);
            App.toast(`Performance mode ${r.fwOptions.perf ? 'on' : 'off'}`);
          } finally { this.draw(); }
        });
      }
    }
  });
})();
