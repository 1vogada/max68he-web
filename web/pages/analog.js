// Gamepad page (like Wootility's: Setup & remap, Configuration, Gamepad tester). Keys bound to
// sticks / triggers / buttons; the mapping and response live on the PC (config/analog.json) and,
// with the open firmware, also run on the keyboard as a real gamepad ("On the keyboard").
(() => {
  const App = window.App;
  const MARKUP = `
  <section class="panel wide" id="gp-mode" data-views="analog"></section>
  <p class="muted small gp-wizard-link" data-views="analog">Set up keys with depth / hold rules → <button type="button" class="link" data-goto="wizard">Key wizard</button></p>
  <section class="panel wide" id="gp-palette" data-views="analog" data-gp="setup">
    <h2>Controller mapping <span class="chip" id="gp-count">0 keys</span></h2>
    <p class="muted small">Pick a button, then click keys on the board to give it to them (or drag it onto a key).
      Click a key that already has it, or right-click any key, to take it off. Saved at once.</p>
    <div class="gp-palette" id="gp-chips"></div>
    <div class="row-buttons">
      <button type="button" id="analog-wasd">WASD → left stick</button>
      <button type="button" id="analog-clear">Clear all</button>
    </div>
  </section>
  <section class="panel" id="analog-pad" data-views="analog" data-gp="tester">
    <h2>Preview <span class="chip">from key depth</span></h2>
    <svg viewBox="-120 -70 240 140" class="pad" role="img" aria-label="Virtual gamepad">
      <rect x="-110" y="-62" width="70" height="8" rx="4" class="track"/><rect id="pad-lt" x="-110" y="-62" width="0" height="8" rx="4" class="lvl"/>
      <rect x="40" y="-62" width="70" height="8" rx="4" class="track"/><rect id="pad-rt" x="40" y="-62" width="0" height="8" rx="4" class="lvl"/>
      <text x="-75" y="-40" class="cap">LT</text><text x="75" y="-40" class="cap">RT</text>
      <rect x="-58" y="-38" width="22" height="9" rx="4" class="btn" data-btn="lb"/><rect x="36" y="-38" width="22" height="9" rx="4" class="btn" data-btn="rb"/>
      <g transform="translate(-70,-4)"><circle r="30" class="track"/><circle id="pad-ls" r="11" class="stick" data-btn="ls"/></g>
      <g transform="translate(25,30)"><circle r="30" class="track"/><circle id="pad-rs" r="11" class="stick" data-btn="rs"/></g>
      <g transform="translate(-25,34)">
        <rect x="-6" y="-22" width="12" height="14" rx="2" class="btn" data-btn="up"/><rect x="-6" y="8" width="12" height="14" rx="2" class="btn" data-btn="down"/>
        <rect x="-22" y="-6" width="14" height="12" rx="2" class="btn" data-btn="left"/><rect x="8" y="-6" width="14" height="12" rx="2" class="btn" data-btn="right"/>
      </g>
      <g transform="translate(78,-6)">
        <circle cy="-16" r="8" class="btn" data-btn="y"/><circle cy="16" r="8" class="btn" data-btn="a"/>
        <circle cx="-16" r="8" class="btn" data-btn="x"/><circle cx="16" r="8" class="btn" data-btn="b"/>
      </g>
      <rect x="-16" y="-20" width="12" height="7" rx="3" class="btn" data-btn="back"/><rect x="4" y="-20" width="12" height="7" rx="3" class="btn" data-btn="start"/>
    </svg>
    <p class="muted small" id="pad-readout"></p>
    <p class="muted small">Worked out on the PC from your real presses, with the settings on Configuration.</p>
  </section>
  <section class="panel" id="gp-tester" data-views="analog" data-gp="tester">
    <h2>What the PC sees <span class="chip" id="gpt-name">no controller</span></h2>
    <div id="gpt-body"></div>
    <p class="muted small" id="gpt-note">Browsers show a controller only after one of its buttons was pressed: press a gamepad key once.</p>
  </section>
  <form class="panel" id="analog-board" data-views="analog" data-gp="setup" autocomplete="off">
    <h2>On the keyboard</h2>
    <label class="toggle"><input type="checkbox" name="enabled"><span class="switch"></span> On-board gamepad on (runs this page's mapping on the keyboard)</label>
    <label class="toggle"><input type="checkbox" name="keysStopTyping"><span class="switch"></span> Bound keys stop typing</label>
    <label hidden>Mouse speed at full press <output data-for="mouseSpeed"></output>
      <input type="range" name="mouseSpeed" min="100" max="4000" step="100"></label>
    <label>Shows up as <select name="output">
        <option value="hid">Game controller (HID / DirectInput): works everywhere</option>
        <option value="xinput">Xbox controller (XInput): every Windows game</option>
        <option value="off">No controller (gamepad off on USB)</option>
      </select>
      <span class="help" id="analog-mode-help">Xbox mode uses Windows' own driver; on Linux, Android, Mac and consoles keep the game controller.
        Changing it reconnects the keyboard (about 2 s). Fn+Ctrl+X on the keyboard steps through off, game controller and Xbox controller (arrows: dark, blue, green).</span></label>
    <p class="muted small" id="analog-board-note">The keyboard shows up as a game controller (HID / DirectInput, works with Steam Input) or an Xbox controller (below) and needs nothing running on the PC. Mouse targets (M ←, Click L, Wheel…) move the real pointer from the keyboard. Inverted bindings stay PC-only.</p>
  </form>
  <form class="panel" id="analog-bind" data-views="analog" data-gp="setup">
    <h2><span id="analog-key">Click a key on the board</span></h2>
    <label>Acts as <select name="target"></select></label>
    <label class="row"><input type="checkbox" name="invert"> Invert (full when released, PC preview only)</label>
  </form>
  <form class="panel wide" id="analog-settings" data-views="analog" data-gp="config">
    <div class="gp-config">
      <div>
        <h2>Analog curve</h2>
        <div class="seg-tabs" id="curve-presets" role="group" aria-label="Curve presets"></div>
        <canvas id="curve-canvas" width="420" height="220" aria-label="Response curve: key depth to output. Drag the points to change it."></canvas>
        <p class="muted small">Left to right: key depth, 0 to 4 mm (the shaded part is the dead zone). Bottom to top: how far the stick
          or trigger moves. Drag a point to shape your own curve.</p>
        <label>Curve <select name="curve"></select></label>
        <label>Dead zone <output data-for="deadzoneMm"></output>
          <input type="range" name="deadzoneMm" min="0" max="1.5" step="0.05"></label>
        <label>Full press at <output data-for="fullMm"></output>
          <input type="range" name="fullMm" min="0.5" max="3.8" step="0.05"></label>
        <label>Buttons press at <output data-for="buttonMm"></output>
          <input type="range" name="buttonMm" min="0.2" max="3.5" step="0.05"></label>
      </div>
      <div>
        <h2>Gamepad response</h2>
        <label>Anti-deadzone <output data-for="antiDeadzone"></output>
          <input type="range" name="antiDeadzone" min="0" max="50" step="1">
          <span class="help">A pressed key starts the stick here, so the game's own dead zone doesn't swallow small presses.</span></label>
        <div class="field">
          <label class="toggle"><input type="checkbox" name="square"><span class="switch"></span> Square joystick output</label>
          <p class="muted small">A full diagonal gives full sideways and full forward at once, instead of staying on the circle a real stick
            draws. Good for games that move slower on diagonals.</p>
        </div>
        <div class="field">
          <label class="toggle"><input type="checkbox" name="snappy"><span class="switch"></span> Snappy joystick</label>
          <p class="muted small">Two opposite keys (A and D): the one pressed deeper wins outright, instead of the two cancelling out.</p>
        </div>
        <div class="field">
          <label class="toggle"><input type="checkbox" name="angleOn"><span class="switch"></span> Angle adjustment</label>
          <label>Diagonal angle <output data-for="diagonalDeg"></output>
            <input type="range" name="diagonalDeg" min="10" max="80" step="1">
            <span class="help">Where two equally pressed keys (W and D) point, from sideways (10°) to forward (80°). 45° is a plain diagonal.</span></label>
        </div>
        <p class="muted small" id="gp-plus-note" hidden></p>
      </div>
    </div>
  </form>`;
  const HEAD = `
    <div class="seg-tabs view-tabs" id="gp-tabs" data-views="analog" role="group" aria-label="Gamepad">
      <button type="button" data-gp-tab="setup" class="on">Setup &amp; remap</button><button type="button" data-gp-tab="config">Configuration</button><button type="button" data-gp-tab="tester">Gamepad tester</button></div>`;

  const LABEL = {
    'lx-': 'L ←', 'lx+': 'L →', 'ly-': 'L ↑', 'ly+': 'L ↓', 'rx-': 'R ←', 'rx+': 'R →', 'ry-': 'R ↑', 'ry+': 'R ↓',
    lt: 'LT', rt: 'RT', a: 'A', b: 'B', x: 'X', y: 'Y', lb: 'LB', rb: 'RB', back: 'Back', start: 'Start',
    ls: 'LS', rs: 'RS', up: 'D↑', down: 'D↓', left: 'D←', right: 'D→',
    'mouse-left': 'M ←', 'mouse-right': 'M →', 'mouse-up': 'M ↑', 'mouse-down': 'M ↓',
    mouse1: 'Click L', mouse2: 'Click R', mouse3: 'Click M', 'wheel-up': 'Wheel ↑', 'wheel-down': 'Wheel ↓',
  };
  const GROUPS = [
    ['Left stick', ['ly-', 'lx-', 'ly+', 'lx+']], ['Right stick', ['ry-', 'rx-', 'ry+', 'rx+']],
    ['Buttons', ['a', 'b', 'x', 'y']], ['Triggers', ['lt', 'rt', 'lb', 'rb']], ['D-pad', ['up', 'left', 'down', 'right']],
    ['Menu, sticks', ['back', 'start', 'ls', 'rs']],
    ['Mouse', ['mouse-up', 'mouse-left', 'mouse-down', 'mouse-right', 'mouse1', 'mouse2', 'mouse3', 'wheel-up', 'wheel-down']],
  ];
  App.gpChips = { LABEL, GROUPS };                // the palette's names, for the Key wizard's picker
  const PRESET_NAMES = { linear: 'Linear', aggro: 'Aggro', slow: 'Slow', smooth: 'Smooth' };
  let cfg = null;
  let gamepadSrc = null;
  let travelSrc = null;
  let armed = null;                             // palette target waiting for keys
  let draft = null;                             // response settings as edited (curve editor, sliders)
  const depth = new Map();

  const bindingOf = (slot) => cfg?.bindings.find((b) => b.slot === slot);
  const slotOf = (el) => { for (const [s, e] of App.keyEls) if (e === el) return s; return undefined; };
  const tab = () => document.body.dataset.gp;

  // the Key wizard page (pages/wizard.js) shares the depth stream: onDepth(slot, mm) while it is open
  let depthTo = null;

  function paint(slot, el) {
    const b = bindingOf(slot);
    App.$('.val', el).textContent = b ? LABEL[b.target] : '';
    el.classList.toggle('sel', App.st.selected.has(slot));
    el.style.background = b ? 'var(--cap-marked)' : 'var(--cap)';
    App.$('.fill', el).style.height = `${Math.min((depth.get(slot) ?? 0) / 3.6, 1) * 100}%`;
    return true;
  }

  let bindTracker, setTracker, boardTracker, lastBoard = null;

  // with a palette button armed, a click gives that key the target (or takes it off again)
  function keyDown(slot) {
    if (armed && cfg) {
      const b = bindingOf(slot);
      assign(slot, b?.target === armed ? null : armed);
      return true;
    }
    if ([...App.st.selected][0] === slot) return true;
    if (bindTracker.dirty && !App.ui.confirmLeave(() => { App.st.selected = new Set([slot]); App.onSelectionChange(); })) return true;
    App.st.selected = new Set([slot]);
    App.onSelectionChange();
    return true;
  }

  function assign(slot, target) {
    const rest = cfg.bindings.filter((b) => b.slot !== slot);
    const name = App.keyEls.get(slot)?.dataset.name ?? `slot ${slot}`;
    App.busy(App.$('#gp-palette'), 'Saving…', async () => {
      await save(target ? [...rest, { slot, target }] : rest, cfg.settings);
      App.toast(target ? `${name} → ${LABEL[target]}` : `${name}: no gamepad input`);
    });
  }

  function selection() {
    const { st, $ } = App;
    const slot = [...st.selected][0];
    const f = $('#analog-bind');
    $('#analog-key').textContent = slot === undefined ? 'Click a key on the board' : App.keyEls.get(slot)?.dataset.name;
    bindTracker.setReady(slot !== undefined && Boolean(cfg), 'Click a key on the board first.');
    if (bindTracker.dirty) return;
    const b = slot === undefined ? null : bindingOf(slot);
    f.elements.target.value = b?.target ?? '';
    f.elements.invert.checked = Boolean(b?.invert);
  }

  function fillBoard(board) {
    const f = App.$('#analog-board');
    lastBoard = board;
    const ok = Boolean(board);
    for (const name of ['enabled', 'keysStopTyping']) f.elements[name].checked = ok && Boolean(board[name]);
    const hasMouse = ok && board.targetCount > 25;
    f.elements.mouseSpeed.closest('label').hidden = !hasMouse;
    if (hasMouse) {
      f.elements.mouseSpeed.value = board.mouseSpeed;
      App.$('output[data-for=mouseSpeed]', f).textContent = `${board.mouseSpeed} px/s`;
    }
    const xinput = ok && (App.st.features ?? []).includes('xinput');
    f.elements.output.value = ok && board.output ? board.output : 'hid';
    for (const o of f.elements.output.options) o.disabled = o.value !== 'hid' && !xinput;
    const help = App.$('#analog-mode-help');
    help.dataset.base ??= help.textContent;
    help.textContent = !ok || xinput ? help.dataset.base : 'The Xbox and off modes need a newer open firmware.';
    if (xinput && board.xinputFellBack) help.textContent = 'The computer did not take the Xbox controller up, so the keyboard is a game controller (HID) until you plug it in again.';
    else if (xinput && board.activeOutput && board.activeOutput !== board.output) help.textContent = `Switching: the keyboard is still a ${board.activeOutput === 'xinput' ? 'Xbox controller' : board.activeOutput === 'off' ? 'keyboard without controller' : 'game controller'} for a moment.`;
    App.ui.gate(f, ok ? null : App.ui.firmwareReason('A gamepad that runs on the keyboard'));
    boardTracker?.clear();
    drawPalette();
    const plusNote = App.$('#gp-plus-note');
    plusNote.hidden = !ok || (App.st.features ?? []).includes('gamepadPlus');
    plusNote.textContent = 'The preview already uses these. For the gamepad on the keyboard, the custom curve, anti-deadzone, square, snappy and angle settings need the newer open firmware.';
  }

  // writes bindings + response settings (kept on the PC, and on the keyboard when it runs them)
  async function write(bindings, settings) {
    cfg = { ...cfg, ...(await App.api('POST', '/api/analog/set', { bindings, settings })) };
    if (cfg.board !== undefined) App.controllerMode.fill(cfg.board);   // -> fillBoard (and the Controller mode switch)
    fillSettings();
    setTracker.clear();
    App.paintKeys();
    drawPalette();
  }
  async function save(bindings, settings) {
    const before = { bindings: cfg.bindings, settings: cfg.settings };
    await write(bindings, settings);
    App.history?.push({ label: 'gamepad mapping', undo: () => write(before.bindings, before.settings), redo: () => write(bindings, settings) });
  }

  // ---- Setup & remap: the button palette ------------------------------------------

  function drawPalette() {
    const box = App.$('#gp-chips');
    if (!box) return;
    const mouse = (lastBoard?.targetCount ?? 0) > 25;
    box.innerHTML = GROUPS.filter(([g]) => g !== 'Mouse' || mouse).map(([g, ts]) => `<div class="gp-group"><span>${g}</span>${ts.map((t) =>
      `<button type="button" class="gp-chip${armed === t ? ' armed' : ''}" data-t="${t}" draggable="true" aria-pressed="${armed === t}"
        title="${t}: click, then click keys">${LABEL[t]}</button>`).join('')}</div>`).join('');
    App.$('#gp-count').textContent = `${cfg?.bindings.length ?? 0} key${cfg?.bindings.length === 1 ? '' : 's'}`;
  }

  function bindPalette() {
    const { $ } = App;
    $('#gp-chips').onclick = (e) => {
      const c = e.target.closest('.gp-chip');
      if (!c) return;
      armed = armed === c.dataset.t ? null : c.dataset.t;
      drawPalette();
      if (armed) App.toast(`Click keys to make them ${LABEL[armed]}; click the button again to stop`);
    };
    $('#gp-chips').addEventListener('dragstart', (e) => {
      const c = e.target.closest('.gp-chip');
      if (c) e.dataTransfer.setData('text/x-gp-target', c.dataset.t);
    });
    const kb = $('#keyboard');
    const keyAt = (e) => e.target.closest?.('.key');
    kb.addEventListener('dragover', (e) => {
      if (App.st.view !== 'analog' || !e.dataTransfer.types.includes('text/x-gp-target')) return;
      e.preventDefault();
      App.$$('.key.gp-drop').forEach((k) => k.classList.remove('gp-drop'));
      keyAt(e)?.classList.add('gp-drop');
    });
    kb.addEventListener('dragleave', (e) => keyAt(e)?.classList.remove('gp-drop'));
    kb.addEventListener('drop', (e) => {
      const t = e.dataTransfer.getData('text/x-gp-target');
      const el = keyAt(e);
      App.$$('.key.gp-drop').forEach((k) => k.classList.remove('gp-drop'));
      if (App.st.view !== 'analog' || !t || !el || !cfg) return;
      e.preventDefault();
      const slot = slotOf(el);
      if (slot !== undefined) assign(slot, t);
    });
    kb.addEventListener('contextmenu', (e) => {         // right-click takes a key's gamepad input off
      const el = keyAt(e);
      if (App.st.view !== 'analog' || !el || !cfg) return;
      e.preventDefault();
      const slot = slotOf(el);
      if (slot !== undefined && bindingOf(slot)) assign(slot, null);
    });
  }

  // ---- Configuration: curve and response ---------------------------------------------

  function readForm() {
    const f = App.$('#analog-settings');
    const n = (k) => Number(f.elements[k].value);
    return { ...draft, deadzoneMm: n('deadzoneMm'), fullMm: n('fullMm'), buttonMm: n('buttonMm'), curve: f.elements.curve.value,
      antiDeadzone: n('antiDeadzone'), square: f.elements.square.checked, snappy: f.elements.snappy.checked,
      diagonalDeg: f.elements.angleOn.checked ? n('diagonalDeg') : 0 };
  }

  function outputs() {
    const f = App.$('#analog-settings');
    for (const k of ['deadzoneMm', 'fullMm', 'buttonMm']) App.$(`output[data-for=${k}]`, f).textContent = `${Number(f.elements[k].value).toFixed(2)} mm`;
    App.$('output[data-for=antiDeadzone]', f).textContent = `${f.elements.antiDeadzone.value} %`;
    App.$('output[data-for=diagonalDeg]', f).textContent = `${f.elements.diagonalDeg.value}°`;
    f.elements.diagonalDeg.disabled = !f.elements.angleOn.checked;
  }

  function fillSettings() {
    const f = App.$('#analog-settings');
    const s = cfg.settings;
    draft = { ...s, points: s.points.map((p) => [...p]) };
    for (const k of ['deadzoneMm', 'fullMm', 'buttonMm', 'antiDeadzone']) f.elements[k].value = s[k];
    f.elements.curve.value = s.curve;
    f.elements.square.checked = s.square;
    f.elements.snappy.checked = s.snappy;
    f.elements.angleOn.checked = s.diagonalDeg > 0;
    f.elements.diagonalDeg.value = s.diagonalDeg || 45;
    outputs();
    redraw();
  }

  function redraw() {
    if (!cfg) return;
    draft = readForm();
    App.gpCurve.draw(App.$('#curve-canvas'), draft);
    App.$$('#curve-presets [data-preset]').forEach((b) => {
      const p = cfg.presets?.[b.dataset.preset];
      b.classList.toggle('on', draft.curve === 'custom' && JSON.stringify(p) === JSON.stringify(draft.points));
    });
  }

  function bindSettings() {
    const { $ } = App;
    const set = $('#analog-settings');
    set.addEventListener('input', () => { outputs(); redraw(); });
    set.addEventListener('change', () => { outputs(); redraw(); });
    setTracker = App.ui.track(set, {
      async save() { await save(cfg.bindings, readForm()); },
      discard() { fillSettings(); },
    });
    // dragging a point makes the curve a custom one
    App.gpCurve.attach($('#curve-canvas'), () => draft, (points) => {
      draft.points = points;
      set.elements.curve.value = 'custom';
      setTracker.mark();
      redraw();
    });
  }

  function fillPresets() {
    const box = App.$('#curve-presets');
    box.innerHTML = Object.entries(PRESET_NAMES).filter(([k]) => cfg.presets?.[k])
      .map(([k, name]) => `<button type="button" data-preset="${k}">${name}</button>`).join('');
    box.onclick = (e) => {
      const b = e.target.closest('[data-preset]');
      if (!b) return;
      draft.points = cfg.presets[b.dataset.preset].map((p) => [...p]);
      App.$('#analog-settings').elements.curve.value = 'custom';
      setTracker.mark();
      redraw();
    };
  }

  // ---- Gamepad tester: preview from depth + what the PC sees ------------------------------

  function drawPad(s) {
    const { $ } = App;
    const stick = (id, x, y) => {
      $(`#${id}`).setAttribute('cx', 0 + x * 22);
      $(`#${id}`).setAttribute('cy', 0 + y * 22);
    };
    stick('pad-ls', s.lx, s.ly);
    stick('pad-rs', s.rx, s.ry);
    $('#pad-lt').setAttribute('width', 70 * s.lt);
    $('#pad-rt').setAttribute('width', 70 * s.rt);
    App.$$('[data-btn]').forEach((el) => el.classList.toggle('lit', Boolean(s.buttons[el.dataset.btn])));
    $('#pad-readout').textContent = `L ${s.lx.toFixed(2)}, ${s.ly.toFixed(2)}   R ${s.rx.toFixed(2)}, ${s.ry.toFixed(2)}   LT ${s.lt.toFixed(2)}   RT ${s.rt.toFixed(2)}`;
  }

  function startStreams() {
    if (gamepadSrc) return;
    gamepadSrc = new EventSource('/api/analog');
    gamepadSrc.onmessage = (e) => drawPad(JSON.parse(e.data));
    travelSrc = new EventSource('/api/travel');
    travelSrc.onmessage = (e) => {
      const { slot, mm } = JSON.parse(e.data);
      if (mm > 0) depth.set(slot, mm); else depth.delete(slot);
      const el = App.keyEls.get(slot);
      if (el && App.st.view === 'analog') App.$('.fill', el).style.height = `${Math.min(mm / 3.6, 1) * 100}%`;
      depthTo?.(slot, mm);
    };
  }

  function stopStreams() {
    gamepadSrc?.close();
    travelSrc?.close();
    gamepadSrc = travelSrc = null;
    depth.clear();
  }

  function showTab(t) {
    document.body.dataset.gp = t;
    App.$$('#gp-tabs [data-gp-tab]').forEach((b) => b.classList.toggle('on', b.dataset.gpTab === t));
    if (t !== 'setup' && armed) { armed = null; drawPalette(); }
    if (t === 'tester' && App.st.view === 'analog') App.gpTester.start(); else App.gpTester.stop();
    if (t === 'config') redraw();
    if (App.st.view === 'analog') App.paintKeys();
  }

  function init() {
    const { $, api } = App;
    document.body.dataset.gp = 'setup';
    $('#gp-tabs').onclick = (e) => { const b = e.target.closest('[data-gp-tab]'); if (b) showTab(b.dataset.gpTab); };
    const bind = $('#analog-bind');
    bind.elements.target.add(new Option('— nothing —', ''));
    Object.entries(LABEL).forEach(([t, l]) => bind.elements.target.add(new Option(`${l} (${t})`, t)));
    bindTracker = App.ui.track(bind, {
      async save() {
        const slot = [...App.st.selected][0];
        const rest = cfg.bindings.filter((b) => b.slot !== slot);
        const target = bind.elements.target.value;
        await save(target ? [...rest, { slot, target, invert: bind.elements.invert.checked }] : rest, cfg.settings);
      },
      discard() { bindTracker.dirty = false; selection(); },
    });
    bindSettings();
    bindPalette();
    $('#analog-wasd').onclick = () => App.busy($('#gp-palette'), 'Binding WASD to the left stick…', async () => {
      await save([
        ...cfg.bindings.filter((b) => ![14, 9, 15, 21].includes(b.slot)),
        { slot: 14, target: 'ly-' }, { slot: 15, target: 'ly+' }, { slot: 9, target: 'lx-' }, { slot: 21, target: 'lx+' },
      ], cfg.settings);
      App.toast('W A S D now move the left stick');
    });
    $('#analog-clear').onclick = async () => {
      if (!cfg?.bindings.length) return App.toast('No keys are bound');
      if (!await App.ui.ask(`Remove all ${cfg.bindings.length} gamepad bindings?`, { ok: 'Remove', danger: true })) return;
      App.busy($('#gp-palette'), 'Removing all bindings…', async () => { await save([], cfg.settings); App.toast('All gamepad bindings removed'); });
    };
    const board = $('#analog-board');
    board.addEventListener('input', (e) => {
      if (e.target.name === 'mouseSpeed') $('output[data-for=mouseSpeed]', board).textContent = `${e.target.value} px/s`;
    });
    boardTracker = App.ui.track(board, {
      async save() {
        const r = await api('POST', '/api/gamepad/board/set', {
          enabled: board.elements.enabled.checked, keysStopTyping: board.elements.keysStopTyping.checked,
          ...(!board.elements.mouseSpeed.closest('label').hidden && { mouseSpeed: Number(board.elements.mouseSpeed.value) }),
          ...((App.st.features ?? []).includes('xinput') && { output: board.elements.output.value }),
          // switched on: this page's mapping and response go to the keyboard with it
          ...(board.elements.enabled.checked && { mapping: 'analog' }),
        });
        App.controllerMode.fill(r.board);
        if (r.board?.reconnects) {
          const name = { hid: 'a game controller', xinput: 'an Xbox controller', off: 'a keyboard without controller' }[r.board.output];
          App.toast(`Saved. The keyboard reconnects as ${name} in about 2 seconds.`);
          App.log?.('done', `Gamepad mode: ${r.board.output} (the keyboard reconnects)`);
        }
      },
      discard() { fillBoard(lastBoard); },
    });
    // the Controller mode switch at the top (ui/controller-mode.js) reads the keyboard; this panel follows it
    App.ui.controllerMode($('#gp-mode'), { link: false });
    App.controllerMode.onChange(fillBoard);
    App.controllerMode.refresh();
    api('POST', '/api/analog/get').then((c) => {
      cfg = c;
      c.curves.forEach((k) => $('#analog-settings').elements.curve.add(new Option(k === 'custom' ? 'custom (drag the points)' : k, k)));
      fillPresets();
      fillSettings();
      drawPalette();
      if (App.st.view === 'analog') App.paintKeys();
      selection();
    }).catch((e) => App.ui.showError(bind, `Could not read the gamepad mapping: ${e.message}`));
    window.addEventListener('themechange', () => cfg && redraw());
  }

  // the live streams (and the tester) run only while the Gamepad page or the Key wizard is open
  App.gamepad = {
    depth: (slot) => depth.get(slot) ?? 0,
    // the Key wizard opened (onDepth: its handler) or was left (null)
    stream(onDepth) {
      depthTo = onDepth;
      if (onDepth) { startStreams(); App.gpTester.stop(); armed = null; } else stopStreams();
    },
  };

  App.page.define('analog', class extends App.KeyPage {
    markup() { return MARKUP; }
    head() { return HEAD; }
    bind() { init(); }
    show() { startStreams(); showTab(tab()); if (App.controllerMode.board !== undefined) App.controllerMode.refresh(); App.switchVizPanels.show(); }
    hide() { stopStreams(); App.gpTester.stop(); armed = null; App.switchVizPanels.hide(); }
    paint(slot, el) { return paint(slot, el); }
    keyDown(slot) { return keyDown(slot); }
    selection() { selection(); }
  });
})();
