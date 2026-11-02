// RGB settings > Per-key colour: paint keys in your own colours, five pictures. The keyboard can't
// send pictures back, so this browser keeps them (localStorage max68he.pic.<n>); Save sends the
// picture and shows it. Click or drag across keys to paint.
(() => {
  const App = window.App;
  const KEY = (i) => `max68he.pic.${i}`;
  const load = (i) => { try { return new Map(JSON.parse(localStorage.getItem(KEY(i)) || '[]')); } catch { return new Map(); } };
  const luminance = (hex) => { const [r, g, b] = App.ui.rgb(hex); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };

  App.page.define('paint', class extends App.KeyPage {
    markup() {
      return `
  <form class="panel" id="paint-form" data-views="paint">
    <h2>Per-key colour</h2>
    <div class="row-buttons">
      <label class="row">Picture <select name="picture">
        <option value="0">1</option><option value="1">2</option><option value="2">3</option>
        <option value="3">4</option><option value="4">5</option></select></label>
      <label class="row"><input type="radio" name="tool" value="paint" checked> Paint
        <input type="color" name="brush" value="#ff8a3d"></label>
      <label class="row"><input type="radio" name="tool" value="erase"> Erase</label>
      <button type="button" id="paint-fill">Fill all</button>
      <button type="button" id="paint-clear">Clear all</button>
      <button type="button" id="paint-undo" disabled>Undo</button>
    </div>
    <p class="muted small" id="paint-active"></p>
    <p class="muted small">The keyboard can't send pictures back, so this browser remembers what you painted.</p>
  </form>`;
    }

    bind() {
      this.pictures = [0, 1, 2, 3, 4].map(load);
      this.saved = this.pictures.map((p) => new Map(p));   // what was last sent to the keyboard (or loaded)
      this.current = 0;
      this.undo = [];
      const f = this.f = this.$('#paint-form');
      for (const el of [f.elements.picture, f.elements.brush, ...f.elements.tool]) el.dataset.nodirty = '1';
      f.elements.picture.onchange = async () => {
        if (this.tracker.dirty && !await App.ui.ask(`Picture ${this.current + 1} has changes that are not on the keyboard yet. Switch anyway? (They stay in this browser.)`, { ok: 'Switch' })) {
          f.elements.picture.value = this.current; return;
        }
        this.current = Number(f.elements.picture.value);
        this.tracker.clear();
        this.changed();
      };
      // a recent swatch sets the brush and switches back from Erase to Paint
      App.recentColours.mount(this.$('.row-buttons'), f.elements.brush, 'paint', () => { f.elements.tool.value = 'paint'; });
      this.$('#paint-fill').onclick = () => { this.snapshot(); this.used(); App.keyEls.forEach((_, slot) => this.pic.set(slot, this.brush())); this.changed(); };
      this.$('#paint-clear').onclick = () => { this.snapshot(); this.pic.clear(); this.changed(); };
      this.$('#paint-undo').onclick = () => {
        const u = this.undo.pop();
        if (u) { this.current = u.pic; f.elements.picture.value = this.current; this.pictures[this.current] = u.map; this.changed(); }
        this.$('#paint-undo').disabled = !this.undo.length;
      };
      this.listen(window, 'pointerup', () => { this.stroke = false; });
      this.tracker = this.track(f, {
        saveLabel: 'Save & show on the keyboard',
        save: async () => {
          const colors = [...this.pic].filter(([slot]) => slot < 126);
          const { lighting } = await App.api('POST', '/api/picture', { picture: this.current, colors, show: true });
          App.st.lighting = lighting;
          this.saved[this.current] = new Map(this.pic);
          this.selection();
        },
        discard: () => { this.snapshot(); this.pictures[this.current] = new Map(this.saved[this.current]); this.store(); App.paintKeys(); },
      });
    }

    get pic() { return this.pictures[this.current]; }
    brush() { return this.f.elements.brush.value.slice(1); }
    store() { try { localStorage.setItem(KEY(this.current), JSON.stringify([...this.pic])); } catch { /* storage off */ } }
    used() { App.recentColours.push('paint', `#${this.brush()}`); }   // the brush colour, once per stroke / fill

    paint(slot, el) {
      const hex = this.pic.get(slot);
      App.$('.val', el).textContent = '';
      el.classList.remove('sel');
      el.style.background = hex ? `#${hex}` : 'var(--cap)';
      el.style.color = hex && luminance(hex) > 0.55 ? '#111' : '';
      return true;
    }
    keyDown(slot) { this.apply(slot); return true; }
    keyDrag(slot) { this.apply(slot); }
    selection() {
      const l = this.st.lighting;
      this.$('#paint-active').textContent = l?.mode === 13
        ? `The keyboard is showing picture ${l.option + 1} now.`
        : 'The keyboard is showing a lighting effect now; Save shows this picture instead.';
    }

    snapshot() {
      this.undo.push({ pic: this.current, map: new Map(this.pic) });
      if (this.undo.length > 30) this.undo.shift();
      this.$('#paint-undo').disabled = false;
    }
    changed() {
      this.store();
      App.paintKeys();
      const was = this.saved[this.current];
      const same = this.pic.size === was.size && [...this.pic].every(([k, v]) => was.get(k) === v);
      if (same) this.tracker.clear(); else this.tracker.mark();
    }
    apply(slot) {
      const erase = this.f.elements.tool.value === 'erase';
      if (!this.stroke) { this.snapshot(); this.stroke = true; if (!erase) this.used(); }
      if (erase) this.pic.delete(slot); else this.pic.set(slot, this.brush());
      this.changed();
    }
  });
})();
