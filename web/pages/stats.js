// Key stats (open firmware): how often each key was pressed since power-up, as a heatmap on the
// board, plus totals, keys per minute and the top keys. Polled every 2 s while the page is shown.
(() => {
  const App = window.App;
  const heat = (v) => `hsl(${240 - 240 * v} 85% 50%)`;   // 0..1 -> blue .. red

  App.page.define('stats', class extends App.KeyPage {
    markup() {
      return `
  <section class="panel" id="stats-panel" data-views="stats">
    <h2>Key presses <span class="chip">since power-up</span></h2>
    <div class="stat-row"><div><span class="muted small">Total</span><b id="stats-total">–</b></div>
      <div><span class="muted small">Keys / min</span><b id="stats-kpm">–</b></div></div>
    <h3 class="small muted">Most pressed</h3>
    <ol class="top-keys" id="stats-top"></ol>
    <div class="row-buttons"><button type="button" id="stats-reset">Reset counters</button></div>
    <p class="muted small">Counted on the keyboard in RAM, so it never wears the flash; unplugging resets it.</p>
  </section>`;
    }

    bind() {
      this.data = null;          // { total, counts[128] }
      this.history = [];         // [ms, total] for keys per minute
      this.$('#stats-reset').onclick = async () => {
        if (!await App.ui.ask('Set every key counter back to 0?', { ok: 'Reset', danger: true })) return;
        try {
          this.data = await App.api('POST', '/api/stats/reset');
          this.history.length = 0;
          this.render();
          App.toast('Counters reset');
        } catch (e) { App.toast(e.message, true); }
      };
      this.every(2000, () => { if (!this.reason) this.poll(); });
    }

    show() {
      this.reason = App.pageReason('stats');
      this.gate(this.$('#stats-panel'), this.reason);
      if (!this.reason) this.poll();
    }

    keyValue(slot) {
      const n = this.data?.counts[slot] ?? 0, max = Math.max(1, ...(this.data?.counts ?? [1]));
      return { text: n ? String(n) : '', background: n ? `color-mix(in srgb, ${heat(n / max)} ${25 + 60 * (n / max)}%, var(--cap))` : 'var(--cap)' };
    }
    keyDown() { return true; }   // nothing to select here

    async poll() {
      try {
        this.data = await App.api('POST', '/api/stats');
        App.ui.showError(this.$('#stats-panel'), null);
        this.render();
      } catch (e) {
        App.ui.showError(this.$('#stats-panel'), `Could not read the counters: ${e.message} (trying again)`);
      }
    }

    render() {
      const { data, history } = this;
      if (!data) return;
      this.$('#stats-total').textContent = data.total.toLocaleString();
      const now = Date.now();
      history.push([now, data.total]);
      while (history.length && now - history[0][0] > 60000) history.shift();
      const [t0, n0] = history[0];
      const mins = (now - t0) / 60000;
      this.$('#stats-kpm').textContent = mins > 0.05 ? Math.round((data.total - n0) / mins) : '…';
      const top = data.counts.map((n, slot) => ({ slot, n })).filter((x) => x.n).sort((a, b) => b.n - a.n).slice(0, 10);
      this.$('#stats-top').innerHTML = top.length
        ? top.map((x) => `<li><span>${App.ui.esc(App.keyEls.get(x.slot)?.dataset.name ?? `slot ${x.slot}`)}</span><b>${x.n.toLocaleString()}</b></li>`).join('')
        : '<li class="muted">No presses yet: type something and watch the keys light up.</li>';
      this.repaint();
    }
  });
})();
