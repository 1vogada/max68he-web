// Macros panel: store text as a macro (0-15), read even-numbered ones back.
(() => {
  const App = (window.App = window.App || {});
  const MARKUP = `
  <form class="panel" id="macro-form" data-views="macros" autocomplete="off">
    <h2>Macros</h2>
    <label>Slot <select name="index"></select></label>
    <p class="muted small" id="macro-content"></p>
    <label>Type this text <input name="text" maxlength="60" placeholder="hello world" spellcheck="false"></label>
    <div class="row-buttons">
      <label class="row">Repeat <input name="repeat" type="number" min="1" max="100" value="1"> times</label>
      <label class="row">Delay between keys <input name="delay" type="number" min="1" max="1000" value="15"> ms</label>
    </div>
    <div class="row-buttons" data-nodirty><button type="button" id="macro-assign">Put this macro on a key…</button></div>
    <p class="muted small">The keyboard types it by itself, no app needed. On a key it plays once per press;
      <code>Macro3:hold</code> repeats while held, <code>Macro3:toggle</code> starts and stops it.</p>
  </form>`;

  let tracker;
  let slot = 0;

  function show(m) {
    const f = App.$('#macro-form');
    const out = App.$('#macro-content');
    if (m.unreadable) {
      out.textContent = 'Odd-numbered macros cannot be read back from this firmware (they still play). Typing new text replaces it.';
      f.elements.text.value = '';
    } else if (m.steps.length) {
      out.textContent = `Stored: “${m.text}”, ${m.repeat === 1 ? 'once' : `${m.repeat} times`}.`;
      f.elements.text.value = m.text;
      f.elements.repeat.value = m.repeat;
    } else {
      out.textContent = 'This slot is empty.';
      f.elements.text.value = '';
      f.elements.repeat.value = 1;
    }
  }

  async function read() {
    const f = App.$('#macro-form');
    const index = Number(f.elements.index.value);
    App.$('#macro-content').textContent = 'Reading…';
    try {
      show(await App.api('POST', '/api/macro/get', { index }));
      App.ui.showError(f, null);
    } catch (e) {
      App.$('#macro-content').textContent = '';
      App.ui.showError(f, `Could not read macro ${index}: ${e.message}`);
    }
    tracker.clear();
  }

  function init() {
    const { $, api } = App;
    const f = $('#macro-form');
    for (let i = 0; i < 16; i++) f.elements.index.add(new Option(`Macro ${i}`, i));
    f.elements.index.dataset.nodirty = '1';
    f.elements.index.closest('label').dataset.nodirty = '1';
    f.elements.index.onchange = () => {
      const want = f.elements.index.value;
      if (tracker.dirty && !App.ui.confirmLeave(() => { f.elements.index.value = want; f.elements.index.onchange(); })) { f.elements.index.value = slot; return; }
      slot = Number(f.elements.index.value);
      read();
    };
    tracker = App.ui.track(f, {
      async save() {
        const body = {
          index: Number(f.elements.index.value),
          text: f.elements.text.value,
          repeat: Number(f.elements.repeat.value) || 1,
          delayMs: Number(f.elements.delay.value) || 15,
        };
        if (!body.text) throw new Error('Type the text the macro should type first');
        show(await api('POST', '/api/macro/set', body));
      },
      discard: read,
    });
    $('#macro-assign').onclick = () => {
      const n = Number(f.elements.index.value);
      if (tracker.dirty) return App.toast('Save the macro first, then put it on a key', true);
      App.pendingKey = `Macro${n}`;
      if (App.goto('keymap')) App.toast(`Click the key that should play Macro ${n}, then Save`);
    };
  }

  // Not a keyboard view; registered for its init hook only.
  App.page.define('macros', class extends App.Page {
    markup() { return MARKUP; }
    bind() { init(); }
    show() { read(); }   // the slot as the keyboard has it now
  });
})();
