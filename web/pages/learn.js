// Switches > Learn (open firmware, feature "onboardLearn"): the keyboard measures how deep you really press
// and sets the actuation from it. Select keys on the board (or All), Start: the keyboard goes into its
// on-board learn on those keys (they light up, nothing is typed to the PC), you press them the way you type,
// Save (here or Enter on the keyboard) sets every selected key to the share below of the lightest real press.
// Backend: POST /api/onboard/learn (src/features/onboard-learn), the share is the "onboard" block's learnPercent.
// Learn as you type (the first panel): the app watches every key's depth while you type normally, anywhere
// (minitype, this page's box, any app), and keeps each key's actuation at its own share of your light presses,
// by itself. Backend: POST /api/learn/typing (src/web/typing-learn-routes.js); minitype switches it too.
(() => {
  const App = window.App;
  const POLL_MS = 250;
  const TYPE_POLL_MS = 2000;
  const SAMPLE = 'the quick brown fox jumps over the lazy dog while five wizards box jolly quickly and pack my bag with dozen liquor jugs';

  App.page.define('learn', class extends App.KeyPage {
    markup() {
      return `
  <section class="panel wide" id="tl-panel" data-views="learn">
    <h2>Learn as you type <span class="chip" id="tl-chip">off</span></h2>
    <p class="muted small">While it is on, the app watches how deep you press each key as you type normally (in minitype,
      the box below or any app) and keeps each key's actuation at its own share of your light presses, by itself, about
      once a minute. Keys still type. A key needs a few presses before it changes; it never goes under the floor.</p>
    <label class="toggle"><input type="checkbox" id="tl-on"><span class="switch"></span> Learn as I type</label>
    <div class="grid2">
      <label>Actuation = this share of a light press <output id="tl-pct-out"></output>
        <input type="range" id="tl-pct" min="30" max="95" step="5" value="70"></label>
      <label>Never under <output id="tl-floor-out"></output>
        <input type="range" id="tl-floor" min="0.2" max="2" step="0.1" value="0.6"></label>
    </div>
    <p class="small" id="tl-status"></p>
    <div id="tl-patterns" class="small" hidden></div>
    <label>Type here to give it presses
      <textarea id="tl-box" rows="3" spellcheck="false" placeholder="${SAMPLE}"></textarea></label>
    <div class="row-buttons"><button type="button" id="tl-reset">Forget what it learnt</button></div>
  </section>
  <section class="panel wide" id="lrn-panel" data-views="learn">
    <h2>Learn your actuation <span class="chip" id="lrn-count">0 keys selected</span></h2>
    <p class="muted small">Select keys on the board (or All), Start, then press them the way you normally type: light
      presses count. The keyboard types nothing while it learns. Save sets every selected key to the same actuation.</p>
    <label>Actuation = this share of your lightest press <output id="lrn-pct-out"></output>
      <input type="range" id="lrn-pct" min="30" max="95" step="5" value="70">
      <span class="help">Lower = fires earlier than your lightest press, so it never misses one. 70 % is a good start.</span></label>
    <div class="lrn-live" id="lrn-live" hidden>
      <div class="lrn-big" id="lrn-presses"></div>
      <div class="lrn-facts">
        <span>Lightest press <b id="lrn-lightest">–</b></span>
        <span>Would set <b id="lrn-proposal">–</b></span>
      </div>
      <p class="muted small">On the keyboard: Enter saves, Esc cancels. It stops by itself after the on-board timeout without a key.</p>
    </div>
    <div class="row-buttons">
      <button type="button" class="primary" id="lrn-start">Start learning</button>
      <button type="button" class="primary" id="lrn-save" hidden>Save</button>
      <button type="button" id="lrn-cancel" hidden>Cancel</button>
    </div>
    <p class="small" id="lrn-result"></p>
  </section>`;
    }
    head() {
      return `
    <div class="picks" data-views="learn" role="group" aria-label="Quick select">
      <span class="muted small">Select</span>
      <button data-pick="all">All</button>
      <button data-pick="typing">Typing</button>
      <button data-pick="wasd">WASD</button>
      <button data-pick="mods">Mods</button>
      <button data-pick="none">Clear</button>
    </div>`;
    }

    bind() {
      this.live = null;               // the last status while learning
      this.$$('[data-pick]').forEach((b) => { b.onclick = () => this.pick(b.dataset.pick); });
      const pct = this.$('#lrn-pct');
      pct.oninput = () => { this.$('#lrn-pct-out').textContent = `${pct.value} %`; };
      pct.onchange = () => this.savePct(Number(pct.value));
      this.$('#lrn-start').onclick = () => this.act('start');
      this.$('#lrn-save').onclick = () => this.act('save');
      this.$('#lrn-cancel').onclick = () => this.act('cancel');
      this.every(POLL_MS, () => { if (this.live?.phase === 'learn') this.poll(); });
      this.$('#tl-on').onchange = (e) => this.typing({ action: e.target.checked ? 'on' : 'off' });
      const tp = this.$('#tl-pct'), tf = this.$('#tl-floor');
      tp.oninput = () => { this.$('#tl-pct-out').textContent = `${tp.value} %`; };
      tf.oninput = () => { this.$('#tl-floor-out').textContent = App.ui.mm(tf.value); };
      tp.onchange = () => this.typing({ percent: Number(tp.value) });
      tf.onchange = () => this.typing({ floorMm: Number(tf.value) });
      this.$('#tl-reset').onclick = async () => {
        if (await App.ui.ask('Forget every press it has seen? Actuations already set stay as they are.', { ok: 'Forget' })) this.typing({ action: 'reset' });
      };
      this.every(TYPE_POLL_MS, () => this.typing());
    }

    // what minitype's mistakes showed (src/typing-mistakes.js): the keys, the pairs mixed up, what changed
    patterns(p) {
      const box = this.$('#tl-patterns');
      const keys = p?.keys ?? [], pairs = p?.pairs ?? [], adj = p?.adjusted ?? [];
      box.hidden = !keys.length && !pairs.length;
      if (box.hidden) return;
      const esc = (v) => App.ui.esc(String(v));
      const why = (k) => [k.misses && `${k.misses} missed (too light)`, k.ghosts && `${k.ghosts} brushed by accident`,
        k.doubles && `${k.doubles} doubled`, k.slips && `${k.slips} by the wrong finger${k.slipsSeparable === false ? ' (as deep as real presses: no setting can stop those, practice can)' : ''}`,
        k.swaps && `${k.swaps} swapped with the next key${k.lateSwaps ? ` (${k.lateSwaps} because it actuated late)` : ''}`,
        k.repeats && `${k.repeats} repeated letter lost (the finger came up a little)`, k.doubleTaps && `${k.doubleTaps} pressed twice`,
        k.typos && `${k.typos} wrong key`].filter(Boolean).join(', ');
      const what = (a) => (a.why === 'slips' ? 'a deeper actuation (wrong finger)' : a.why === 'repeats' ? 'a finer rapid-trigger release' : 'the bounce guard');
      const causes = { misses: 'missed', ghosts: 'brushed', 'late swaps': 'actuated late' };
      const change = (a) => (a.why === 'undo' ? `${esc(a.key)}: put back`
        : a.undone ? `${esc(a.key)}: ${a.changeMm > 0 ? '+' : ''}${a.changeMm} mm (undone)`
        : a.suggested ? `${esc(a.key)}: suggested ${what(a)}`
        : a.accepted ? `${esc(a.key)}: ${what(a)} (you said yes)`
        : a.dismissed ? `${esc(a.key)}: ${what(a)} dismissed`
        : `${esc(a.key)}: actuation ${a.changeMm > 0 ? '+' : ''}${a.changeMm} mm (${causes[a.why] ?? a.why} often)`);
      const changed = [...new Set(adj.filter((a) => !a.undone && a.why !== 'undo' && !a.suggested && !a.dismissed).map((a) => a.key))];
      const sug = p.suggestions ?? [];
      box.innerHTML = `<h3 class="small muted">Your typing (minitype)</h3>`
        + sug.map((x) => (x.why === 'slips'
          ? `<div class="tl-sug" data-key="${esc(x.key)}"><b>${esc(x.key)}</b> was typed ${x.count}× by the finger next to the right one.
            Those presses stop at about ${App.ui.mm(x.slipMm)}, your real ones go to ${App.ui.mm(x.normalMm)}. Set ${esc(x.key)} to ${App.ui.mm(x.actuationMm)} so they don't type?
            <button type="button" class="primary" data-ans="accept">Yes</button> <button type="button" data-ans="dismiss">No</button></div>`
          : x.why === 'repeats'
          ? `<div class="tl-sug" data-key="${esc(x.key)}"><b>${esc(x.key)}${esc(x.key)}</b> came out as one ${esc(x.key)} ${x.count}×: between the two
            your finger came up only ${App.ui.mm(x.liftMm)}, and rapid trigger releases after ${App.ui.mm(x.rtNowMm)}.
            Set ${esc(x.key)}'s rapid-trigger release to ${App.ui.mm(x.rtReleaseMm)}?
            <button type="button" class="primary" data-ans="accept">Yes</button> <button type="button" data-ans="dismiss">No</button></div>`
          : `<div class="tl-sug" data-key="${esc(x.key)}"><b>${esc(x.key)}</b> typed twice from one press ${x.count}× (a bounce${x.riseMm ? `: it came back up ${App.ui.mm(x.riseMm)} at the bottom` : ''}).
            Put it in the bounce guard? <button type="button" class="primary" data-ans="accept" data-group="1">Group 1</button>
            <button type="button" data-ans="accept" data-group="2">Group 2</button>
            ${x.rtReleaseMm ? `<button type="button" data-ans="accept" data-fix="rt">Release ${App.ui.mm(x.rtReleaseMm)} instead</button>` : ''}
            <button type="button" data-ans="dismiss">No</button></div>`)).join('')
        + `<ul class="tl-list">${keys.slice(0, 6).map((k) => `<li><b>${esc(k.key)}</b>: ${why(k)}</li>`).join('')}</ul>`
        + ((p.swaps ?? []).length ? `<p>Typed in the wrong order most: ${p.swaps.slice(0, 4).map((x) => `${esc(x.second)} before ${esc(x.first)} (${x.count}×)`).join(' · ')} (fingers running ahead, not the keyboard)</p>` : '')
        + ((p.fingers ?? []).length ? `<p>Wrong finger most: ${p.fingers.slice(0, 4).map((x) => `${esc(x.typed)} instead of ${esc(x.meant)} (${x.count}×)`).join(' · ')}</p>` : '')
        + (pairs.length ? `<p>Mixed up most: ${pairs.slice(0, 4).map((x) => `${esc(x.expected)} → ${esc(x.typed)} (${x.count}×)`).join(' · ')}</p>` : '')
        + (p.fastErrorShare != null ? `<p class="muted">${Math.round(p.fastErrorShare * 100)} % of mistakes came while typing fast.</p>` : '')
        + (adj.length ? `<p>Changed lately: ${adj.slice(0, 4).map(change).join(' · ')}</p>` : '')
        + (changed.length ? `<p class="small">Undo what your mistakes changed on: ${changed.slice(0, 8)
          .map((key) => `<button type="button" data-undo="${esc(key)}">${esc(key)}</button>`).join(' ')}</p>` : '');
      box.querySelectorAll('[data-ans]').forEach((b) => {
        b.onclick = () => this.typing({ action: b.dataset.ans, key: b.closest('.tl-sug').dataset.key,
          ...(b.dataset.group ? { group: Number(b.dataset.group) } : {}), ...(b.dataset.fix ? { fix: b.dataset.fix } : {}) });
      });
      box.querySelectorAll('[data-undo]').forEach((b) => { b.onclick = () => this.typing({ action: 'undo', key: b.dataset.undo }); });
    }

    // POST /api/learn/typing (status when body is empty)
    async typing(body = {}) {
      let s;
      try { s = await App.api('POST', '/api/learn/typing', { action: 'status', ...body }); }
      catch (e) { if (body.action || body.percent || body.floorMm) App.ui.showError(this.$('#tl-panel'), e.message); return; }
      App.ui.showError(this.$('#tl-panel'), null);
      const was = this.typed?.tunedKeys;
      this.typed = s;
      this.$('#tl-on').checked = s.on;
      this.$('#tl-chip').textContent = s.on ? 'on' : 'off';
      const tp = this.$('#tl-pct'), tf = this.$('#tl-floor');
      if (document.activeElement !== tp) { tp.value = s.percent; tp.oninput(); }
      if (document.activeElement !== tf) { tf.value = s.floorMm; tf.oninput(); }
      const ready = s.keys.filter((k) => k.learntMm != null).length;
      this.$('#tl-status').textContent = `${s.learningKeys} keys pressed so far, ${ready} with enough presses (${s.minPresses}), `
        + `${s.tunedKeys} tuned${s.lastApply ? `, last change ${new Date(s.lastApply).toLocaleTimeString()}` : ''}`
        + (s.lastError ? ` · ${s.lastError}` : '');
      this.patterns(s.patterns);
      if (was !== undefined && s.tunedKeys !== was) App.api('GET', '/api/state').then((st) => App.applyState(st), () => {});
    }

    reason() {
      const r = App.pageReason('learn');
      if (r) return r;
      return (this.st.features ?? []).includes('onboardLearn') ? null : App.ui.firmwareReason('Learn from your presses');
    }

    async show() {
      const reason = this.reason();
      this.gate(this.$('#lrn-panel'), reason);
      this.selection();
      this.typing();
      if (reason) return;
      try {
        const ob = await App.api('GET', '/api/settings/onboard');
        this.$('#lrn-pct').value = ob.learnPercent;
        this.$('#lrn-pct').oninput();
      } catch { /* keeps 70 */ }
      this.poll();
    }
    state() { if (App.st.view === 'learn') { this.selection(); this.repaint(); } }

    keyValue(slot) {
      const s = this.st.switches?.[slot];
      return s ? { text: s.actuation.toFixed(2), bar: s.actuation / 3.4 } : null;
    }

    selection() {
      const n = this.selected.length;
      this.$('#lrn-count').textContent = n === 1 ? '1 key selected' : `${n} keys selected`;
      const btn = this.$('#lrn-start');
      btn.disabled = !n;
      btn.title = n ? '' : 'Select keys on the board first';
    }

    pick(kind) {
      this.select(kind === 'none' ? [] : [...App.keyEls].filter(([, el]) => kind === 'all' || window.GROUPS[kind](el.dataset.name)).map(([slot]) => slot));
    }

    async savePct(v) {
      try { await App.api('POST', '/api/settings/onboard', { learnPercent: v }); App.toast(`Learn share ${v} %, saved to the keyboard`); }
      catch (e) { App.ui.showError(this.$('#lrn-panel'), `Could not save the share: ${e.message}`); }
    }

    async poll() {
      try { this.draw(await App.api('POST', '/api/onboard/learn', { action: 'status' })); } catch { /* the next poll tries again */ }
    }

    async act(action) {
      const body = action === 'start' ? { action, keys: this.selected } : { action };
      try {
        const s = await App.api('POST', '/api/onboard/learn', body);
        App.ui.showError(this.$('#lrn-panel'), null);
        this.draw(s, action);
      } catch (e) {
        App.ui.showError(this.$('#lrn-panel'), `Could not ${action}: ${e.message}`);
      }
    }

    draw(s, action) {
      const was = this.live?.phase;
      this.live = s;
      const on = s.phase === 'learn';
      this.$('#lrn-live').hidden = !on;
      this.$('#lrn-start').hidden = on;
      this.$('#lrn-save').hidden = !on;
      this.$('#lrn-cancel').hidden = !on;
      this.$('#lrn-save').disabled = s.presses < s.pressesNeeded;
      this.$('#lrn-save').title = s.presses < s.pressesNeeded ? `Press the keys at least ${s.pressesNeeded} times first` : '';
      const res = this.$('#lrn-result');
      if (on) {
        this.$('#lrn-presses').textContent = `${s.presses} / ${s.pressesNeeded} presses`;
        this.$('#lrn-lightest').textContent = s.lightestMm == null ? '–' : App.ui.mm(s.lightestMm);
        this.$('#lrn-proposal').textContent = s.proposalMm == null ? '–' : App.ui.mm(s.proposalMm);
        res.textContent = action === 'save' && s.lastResult === 'refused' ? `Not yet: press at least ${s.pressesNeeded} times.` : '';
        return;
      }
      if (was !== 'learn' && !action) return;
      res.textContent = s.lastResult === 'saved' ? `Saved: actuation ${s.proposalMm == null ? '' : App.ui.mm(s.proposalMm)} on the selected keys.`
        : action === 'cancel' || was === 'learn' ? 'Stopped, nothing changed.' : s.lastResult === 'refused' ? 'Refused: select keys first.' : '';
      if (s.lastResult === 'saved') {
        App.toast('Learnt actuation saved to the keyboard');
        App.api('GET', '/api/state').then((st) => App.applyState(st), () => {});
      }
    }
  });
})();
