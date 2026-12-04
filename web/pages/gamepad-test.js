// Gamepad tester: what the PC sees from every connected controller (the browser's Gamepad API, so
// both the HID gamepad and the XInput / Xbox mode show up), next to the keyboard's own gamepad
// settings (mode, bindings). Registered in pages/index.js (the nav); this file loads the first time
// the page opens. Base classes: web/ui/page.js.
(() => {
  const App = window.App;
  const NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'LS', 'RS', 'Up', 'Down', 'Left', 'Right', 'Guide'];
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const fx = (v) => (v >= 0 ? '+' : '') + v.toFixed(2);

  App.page.define('gamepad-test', class extends App.Page {
    markup() {
      return `
  <section class="panel" id="gpt-cm" data-views="gamepad-test"></section>
  <section class="panel" data-views="gamepad-test">
    <h2>Keyboard gamepad</h2>
    <p class="muted small" id="gpt-mode">Reading the keyboard…</p>
    <div class="row gap"><button type="button" id="gpt-refresh">Read again</button></div>
  </section>
  <section class="panel" data-views="gamepad-test">
    <h2>What the PC sees</h2>
    <p class="muted small">Every controller the browser can read, live. A controller appears after its first input:
      press a bound key (or a button) with this page in front. HID mode shows as a normal controller,
      Xbox mode as an "Xbox 360 Controller" with the standard layout.</p>
    <div id="gpt-pads"><p class="muted">No controller yet: press a bound key.</p></div>
  </section>`;
    }

    bind() {
      this.$('#gpt-refresh').addEventListener('click', () => this.readBoard());
      // Controller mode at one click (ui/controller-mode.js); its reads and writes refresh the summary below
      App.ui.controllerMode(this.$('#gpt-cm'));
      App.controllerMode.onChange((b) => this.describe(b));
      this.onConnect = () => this.draw(true);
      window.addEventListener('gamepadconnected', this.onConnect);
      window.addEventListener('gamepaddisconnected', this.onConnect);
    }

    readBoard() { return App.controllerMode.refresh(); }

    // the keyboard's gamepad in one line (null: none, or it could not be read)
    describe(b) {
      const el = this.$('#gpt-mode');
      if (!b) { el.textContent = 'No on-board gamepad read: it needs the open firmware and a connected keyboard.'; return; }
      const mode = { hid: 'normal controller (HID)', xinput: 'Xbox controller (XInput)', off: 'no controller' };
      const keys = new Map((App.st?.keys ?? []).map((k) => [k.slot, k.name]));
      const binds = b.bindings.map((x) => `${esc(keys.get(x.slot) ?? `slot ${x.slot}`)} → ${esc(x.target)}`).join(', ') || 'none';
      el.innerHTML = `Gamepad <b>${b.enabled ? 'on' : 'off'}</b> · shows up as <b>${esc(mode[b.activeOutput] ?? b.activeOutput)}</b>`
        + `${b.xinputFellBack ? ' (Xbox mode fell back to HID)' : ''} · curve ${esc(b.curve)}, dead zone ${b.deadzoneMm} mm,`
        + ` full at ${b.fullMm} mm · bindings: ${binds}. Fn + Ctrl + X switches the mode.`;
    }

    draw(rebuild) {
      const pads = [...(navigator.getGamepads?.() ?? [])].filter(Boolean);
      const host = this.$('#gpt-pads');
      if (!pads.length) { if (rebuild || this.count) host.innerHTML = '<p class="muted">No controller yet: press a bound key.</p>'; this.count = 0; return; }
      if (rebuild || pads.length !== this.count) {
        this.count = pads.length;
        host.innerHTML = pads.map((p) => `
      <div class="gpt-pad" data-i="${p.index}">
        <p><b>${esc(p.id)}</b> <span class="muted small">#${p.index} · mapping: ${esc(p.mapping || 'none (raw)')}
          · <span class="gpt-rate">0</span> updates/s</span></p>
        <div class="gpt-sticks">${[0, 1].map((s) => (p.axes.length > s * 2 + 1 ? `
          <div class="gpt-stick"><div class="gpt-dot"></div><span class="small muted">${s ? 'Right' : 'Left'} stick
            <span class="gpt-xy"></span></span></div>` : '')).join('')}</div>
        <div class="gpt-axes">${p.axes.map((_, i) => `<label class="small">Axis ${i}<meter min="-1" max="1" value="0"></meter><span class="gpt-v">0</span></label>`).join('')}</div>
        <div class="gpt-btns">${p.buttons.map((_, i) => `<span class="gpt-btn small" title="button ${i}">${p.mapping === 'standard' ? NAMES[i] ?? i : `B${i}`}<i></i></span>`).join('')}</div>
      </div>`).join('');
        this.stamps = {};
      }
      const now = performance.now();
      for (const p of pads) {
        const el = host.querySelector(`.gpt-pad[data-i="${p.index}"]`);
        if (!el) continue;
        const s = this.stamps[p.index] ??= { last: p.timestamp, n: 0, t0: now };
        if (p.timestamp !== s.last) { s.n++; s.last = p.timestamp; }
        if (now - s.t0 >= 1000) { el.querySelector('.gpt-rate').textContent = Math.round(s.n * 1000 / (now - s.t0)); s.n = 0; s.t0 = now; }
        el.querySelectorAll('.gpt-stick').forEach((st, k) => {
          const x = p.axes[k * 2] ?? 0, y = p.axes[k * 2 + 1] ?? 0;
          st.querySelector('.gpt-dot').style.transform = `translate(${x * 40}px, ${y * 40}px)`;
          st.querySelector('.gpt-xy').textContent = `x ${fx(x)} y ${fx(y)}`;
        });
        el.querySelectorAll('.gpt-axes label').forEach((l, i) => {
          l.querySelector('meter').value = p.axes[i];
          l.querySelector('.gpt-v').textContent = fx(p.axes[i]);
        });
        el.querySelectorAll('.gpt-btn').forEach((b, i) => {
          const v = p.buttons[i]?.value ?? 0;
          b.classList.toggle('on', Boolean(p.buttons[i]?.pressed));
          b.querySelector('i').style.width = `${Math.round(v * 100)}%`;
        });
      }
    }

    show() {
      this.readBoard();
      const loop = () => { this.draw(false); this.raf = requestAnimationFrame(loop); };
      this.raf = requestAnimationFrame(loop);
    }

    hide() { cancelAnimationFrame(this.raf); this.raf = null; }
  });
})();
