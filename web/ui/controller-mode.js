// Controller mode: the keyboard's own gamepad (open firmware, caps 'gamepad') at one click: Off /
// Gamepad (HID) / Xbox (XInput), applied at once, plus "Bound keys stop typing" and how many keys are
// bound. Shown on Quick settings, at the top of Gamepad & mouse and on the Gamepad tester; every copy
// shows the same keyboard state. It writes only { enabled, output } / { keysStopTyping }
// (POST /api/gamepad/board/set): the keyboard's curve and bindings stay as they are.
//
//   App.ui.controllerMode(container, { heading: 'h2' | 'h3', link: true })  draws one into container
//   App.controllerMode.refresh()     reads the keyboard again (pages call it on show); resolves the board
//   App.controllerMode.fill(board)   a board read or written elsewhere (the Gamepad page's own Save)
//   App.controllerMode.onChange(fn)  fn(board) after every read / write (null: no on-board gamepad)
(() => {
  const App = window.App;
  const views = [];          // { host, opts }
  const listeners = new Set();
  let board;                 // undefined = not read yet, null = no on-board gamepad / unreadable
  let reading = null;
  let note = '';             // a passing line (reconnecting)
  let uid = 0;

  const has = (f) => (App.st?.features ?? []).includes(f);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const CHOICES = [['off', 'Off'], ['hid', 'Gamepad (HID)'], ['xinput', 'Xbox (XInput)']];
  const SAID = { off: 'off', hid: 'game controller (HID), on', xinput: 'Xbox controller, on' };
  const KIND = { hid: 'a game controller (HID)', xinput: 'an Xbox controller', off: 'a keyboard without controller' };
  const current = (b) => (!b?.enabled || b.output === 'off' ? 'off' : b.output === 'xinput' ? 'xinput' : 'hid');
  // the key's label on the board (what is printed on it), else what it sends
  const keyName = (slot) => App.keyEls?.get(slot)?.dataset.name ?? App.st?.keys?.find((k) => k.slot === slot)?.name ?? `slot ${slot}`;
  function keyList(b) {
    const names = b.bindings.map((x) => keyName(x.slot));
    return names.length > 6 ? `${names.slice(0, 6).join(' ')} and ${names.length - 6} more` : names.join(' ');
  }

  function mount(host, opts = {}) {
    const o = { heading: 'h2', link: true, ...opts };
    const name = `cm-${++uid}`;
    host.classList.add('cm');
    host.dataset.nodirty = '1';    // applied at once: never part of a surrounding save bar
    host.innerHTML = `<${o.heading}>Controller mode <span class="chip cm-chip"></span></${o.heading}>
      <div class="seg-tabs cm-choice" role="radiogroup" aria-label="Controller mode">${CHOICES.map(([v, label]) =>
        `<label data-v="${v}"><input type="radio" name="${name}" value="${v}"><span>${label}</span></label>`).join('')}</div>
      <p class="muted small cm-status"></p>
      <label class="toggle cm-stop"><input type="checkbox" name="cmStop"><span class="switch"></span> Bound keys stop typing</label>
      <p class="muted small cm-keys"></p>
      <p class="muted small cm-binds"></p>`;
    host.addEventListener('change', (e) => {
      if (e.target.type === 'radio') choose(host, e.target.value);
      else if (e.target.name === 'cmStop') stopTyping(host, e.target.checked);
    });
    views.push({ host, opts: o });
    draw();
    if (board === undefined) refresh();
    return host;
  }

  function drawOne({ host, opts }) {
    const $ = (s) => host.querySelector(s);
    const ok = Boolean(board) && has('gamepad');
    const xinput = has('xinput');
    const cur = current(board);
    host.querySelectorAll('.cm-choice input').forEach((r) => { r.checked = ok && r.value === cur; });
    $('.cm-choice [data-v="xinput"]').hidden = !xinput && cur !== 'xinput';
    $('.cm-choice [data-v="hid"] span').textContent = xinput ? 'Gamepad (HID)' : 'On (game controller)';
    $('.cm-chip').textContent = ok ? (cur === 'off' ? 'off' : 'on') : '';
    $('.cm-chip').classList.toggle('on', ok && cur !== 'off');
    const status = $('.cm-status');
    const stop = $('.cm-stop');
    const keys = $('.cm-keys');
    const binds = $('.cm-binds');
    if (board === undefined) { status.textContent = 'Reading the keyboard…'; stop.hidden = keys.hidden = binds.hidden = true; }
    if (!ok) {
      App.ui.gate(host, board === undefined ? null : App.ui.firmwareReason('Controller mode (the keyboard as a gamepad)'));
      if (board !== undefined) { status.textContent = ''; stop.hidden = keys.hidden = binds.hidden = true; }
      return;
    }
    App.ui.gate(host, null);
    const n = board.bindings.length;
    let text = cur === 'off'
      ? (board.enabled && board.output === 'off'
        ? 'The gamepad is on but set to show up as no controller: pick Gamepad or Xbox.'
        : 'Keys type as usual. Pick Gamepad or Xbox to make the bound keys a controller.')
      : cur === 'xinput'
        ? 'The bound keys drive an Xbox controller: every Windows game sees it (Windows\' own driver).'
        : 'The bound keys drive a game controller: works on Windows, Linux, Mac, Android and in Steam.';
    if (board.xinputFellBack) text += ' The computer did not take the Xbox controller up, so it is a game controller (HID) until you plug the keyboard in again.';
    else if (board.enabled && board.activeOutput && board.activeOutput !== board.output) text += ` Switching: the keyboard is still ${KIND[board.activeOutput] ?? board.activeOutput} for a moment.`;
    status.textContent = note || text;
    stop.hidden = false;
    stop.querySelector('input').checked = Boolean(board.keysStopTyping);
    keys.hidden = cur === 'off' || !n;
    keys.textContent = board.keysStopTyping ? `${keyList(board)} only drive the controller while it is on (they type again when it is off).`
      : `Keys ${keyList(board)} also type while the controller is on.`;
    binds.hidden = false;
    binds.innerHTML = (n ? `${n} key${n === 1 ? '' : 's'} bound to the controller`
      : 'No keys are bound to the controller yet')
      + (opts.link ? ` · <button type="button" class="link" data-goto="analog">${n ? 'Change on' : 'Bind keys on'} Gamepad &amp; mouse</button>` : '');
  }

  function draw() { views.forEach(drawOne); }

  function fill(b) {
    board = b ?? null;
    draw();
    listeners.forEach((fn) => { try { fn(board); } catch (e) { console.error(e); } });
  }

  function refresh() {
    if (!reading) {
      reading = App.api('POST', '/api/gamepad/board/get', {})
        .then((r) => r.board, () => null)
        .then((b) => { reading = null; fill(b); return b; });
    }
    return reading;
  }

  async function write(host, body, said) {
    let r;
    await App.busy(host, 'Switching controller mode…', async () => {
      r = await App.api('POST', '/api/gamepad/board/set', body);
    });
    if (!r) { draw(); return; }   // failed: busy showed why; put the choice back
    let msg = said(r.board);
    if (r.board?.reconnects) {
      msg += `. The keyboard reconnects as ${KIND[r.board.output] ?? r.board.output} in about 2 seconds`;
      note = `Reconnecting as ${KIND[r.board.output] ?? r.board.output}…`;
      setTimeout(() => { note = ''; refresh(); }, 2500);
    }
    App.toast(msg, false, false);
    App.log?.('done', msg, { enabled: r.board?.enabled, output: r.board?.output, keysStopTyping: r.board?.keysStopTyping });
    fill(r.board);
  }

  function choose(host, v) {
    const body = v === 'off' ? { enabled: false }
      : { enabled: true, ...((has('xinput') || v === 'xinput') && { output: v }) };
    return write(host, body, (b) => `Controller mode: ${SAID[current(b)]}`);
  }

  function stopTyping(host, on) {
    return write(host, { keysStopTyping: on }, (b) => (b.keysStopTyping
      ? 'Bound keys stop typing: they only drive the controller while it is on'
      : 'Bound keys type again (and drive the controller while it is on)'));
  }

  App.controllerMode = { mount, refresh, fill, onChange: (fn) => listeners.add(fn), get board() { return board; } };
  App.ui.controllerMode = mount;
  // a new firmware / keyboard: redraw (features decide the gate and the Xbox choice)
  window.addEventListener('statechange', () => { if (views.some((v) => v.host.isConnected)) draw(); });
})();
