// Analog view: how far each key is down, live (GET /api/travel, a stream that runs only while the
// page is shown). The white line on a key is its actuation point.
(() => {
  const App = window.App;
  const FULL_TRAVEL_MM = 3.6;

  App.page.define('travel', class extends App.KeyPage {
    // the white line: the key's actuation point (the depth itself is drawn live by the stream)
    keyValue(slot) { return { mark: (App.st.switches[slot]?.actuation ?? 0) / FULL_TRAVEL_MM }; }

    show() {
      this.hide();
      const src = this.src = new EventSource('/api/travel');
      src.onmessage = (e) => {
        const { slot, mm } = JSON.parse(e.data);
        const el = App.keyEls.get(slot);
        if (!el) return;
        App.$('.fill', el).style.height = `${Math.min(mm / FULL_TRAVEL_MM, 1) * 100}%`;
        App.$('.val', el).textContent = mm ? mm.toFixed(2) : '';
        el.classList.toggle('down', mm >= (App.st.switches[slot]?.actuation ?? Infinity));
      };
      src.addEventListener('error', (e) => { if (e.data) App.toast(`Live depth: ${JSON.parse(e.data)}`, true); });
    }

    hide() {
      this.src?.close();
      this.src = null;
      for (const el of App.keyEls.values()) { App.$('.fill', el).style.height = '0'; el.classList.remove('down'); }
    }
  });
})();
