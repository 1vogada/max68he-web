// Key wizard > Code: the Simulate panel. Runs the script in the editor (or the program the keyboard holds) on
// the PC with the driver's reference VM and rule walker (POST /api/ide/simulate, src/features/ide/) through a
// scenario of key presses, and lists what each step would make the keyboard do: keys sent and let go, mouse,
// gamepad, LEDs, modes, texts, and which pressed keys the program claims (they don't type). Nothing is sent
// to the keyboard. While the panel is open and "Board clicks add steps" is on, a click on a board key adds
// a step for it (web/kb-code.js asks wantsKey()).
(() => {
  const App = window.App;
  const $ = (s, el) => App.$(s, el);
  const esc = App.ui.esc;
  const KEY = 'max68he.kbSim';
  const START = '# one step a line: press Q [mm] · release Q · tap Q [ms] · hold Esc 3000 · depth Space 1.2 · wait 500\n# join keys with +: press Fn+LCtrl+M\ntap Q\n';
  let op = 'tap', missing = false;

  const MARKUP = `
      <details class="kc-sim" id="kc-sim" data-nodirty>
        <summary><b>Simulate</b> <span class="muted small">run it on this PC: what each key press would do (nothing is sent to the keyboard)</span></summary>
        <div class="kc-sim-tools">
          <label class="small">Run <select id="ks-from" aria-label="What to simulate"><option value="code">the script in the editor</option><option value="keyboard">the program on the keyboard</option></select></label>
          <label class="toggle small"><input type="checkbox" id="ks-board" checked><span class="switch"></span> Board clicks add steps</label>
          <span class="seg-tabs ks-op" id="ks-op" role="group" aria-label="Step a board click adds">
            <button type="button" data-op="tap" class="on">tap</button><button type="button" data-op="hold">hold 1 s</button><button type="button" data-op="press">press</button><button type="button" data-op="release">release</button></span>
        </div>
        <textarea id="ks-scenario" class="ks-scenario" rows="6" spellcheck="false" aria-label="Scenario: the key presses to simulate"></textarea>
        <div class="kc-actions"><button type="button" id="ks-run" class="primary">Run the simulation</button><button type="button" id="ks-reset">Start over</button>
          <span class="muted small" id="ks-note"></span></div>
        <div class="ks-out" id="ks-out" aria-live="polite"></div>
      </details>`;

  const readScenario = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  const keepScenario = (t) => { try { localStorage.setItem(KEY, t); } catch { /* storage off: the text stays on screen */ } };

  function draw(r) {
    const out = $('#ks-out');
    if (!r.ok) {
      out.innerHTML = `<div class="kw-errors kc-errors"><b>${r.compiled === false ? 'The script does not compile' : 'Cannot run this'}</b><ul>${(r.errors ?? []).map((e) => `<li>${e.line
        ? `${r.compiled === false ? `<button type="button" class="link" data-line="${Number(e.line)}" data-col="${Number(e.col) || 1}">Line ${Number(e.line)}</button>` : `Step line ${Number(e.line)}`} ` : ''}${esc(e.message)}</li>`).join('')}</ul></div>`;
      return;
    }
    const head = r.empty ? 'There is no program: nothing on the keyboard reacts (every key types as usual).'
      : `Program ${r.program.bytes} B, ${r.program.handlers} handler${r.program.handlers === 1 ? '' : 's'}${r.program.rules ? ', key action rules as a rule table' : ''}; ${r.ms} ms simulated.`;
    const rows = r.steps.map((s) => {
      const ev = s.events.map((e) => `<li><span class="muted">${e.t} ms</span> ${esc(e.text)}</li>`);
      const m = s.mouse;
      if (m.dx || m.dy) ev.push(`<li>pointer moves ${m.dx > 0 ? '+' : ''}${m.dx}, ${m.dy > 0 ? '+' : ''}${m.dy} px</li>`);
      if (m.wheel) ev.push(`<li>wheel ${m.wheel > 0 ? '+' : ''}${m.wheel}</li>`);
      if (s.claimed?.length) ev.push(`<li>${esc(s.claimed.join(', '))}: taken by the program (does not type)</li>`);
      if (s.types?.length) ev.push(`<li class="muted">${esc(s.types.join(', '))}: types as usual</li>`);
      return `<li class="ks-step"><b>${esc(s.input)}</b> <span class="muted small">at ${s.at} ms</span>${ev.length ? `<ul>${ev.join('')}</ul>` : ' <span class="muted small">nothing happens</span>'}</li>`;
    });
    const fault = r.fault ? `<p class="kb-warn">The program stopped: ${esc(r.fault.text ?? `fault ${r.fault.fault}`)} (byte ${r.fault.pc}). On the keyboard it would stop the same way; the keys keep typing.</p>` : '';
    const uns = r.unsupported?.length ? `<p class="kb-note">Not simulated (no rule-table form): ${esc(r.unsupported.join('; '))}.</p>` : '';
    out.innerHTML = `<p class="muted small">${esc(head)}</p>${fault}${uns}<ol class="ks-steps">${rows.join('')}</ol>`;
  }

  async function run() {
    const from = $('#ks-from').value, scenario = $('#ks-scenario').value;
    keepScenario(scenario);
    await App.busy($('#kc-sim'), 'Simulating…', async () => {
      const cm = App.kbCode.cm;
      if (from === 'code' && !cm) await App.kbCode.boot();
      const body = from === 'keyboard' ? { from, scenario } : { code: App.kbCode.cm.getValue(), scenario, modes: App.kbCode.modes };
      const t0 = performance.now();
      const res = await fetch('/api/ide/simulate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const r = await res.json().catch(() => null);
      if (res.status === 404 && (!r || r.error === 'not found')) { missing = true; throw new Error('The simulator is not available in this server yet (restart it to load the new routes).'); }
      if (!res.ok) throw new Error(r?.error || res.statusText);
      const n = r.steps?.reduce((x, s) => x + s.events.length, 0) ?? 0;
      App.log?.info('sim', `Code: simulated ${from === 'keyboard' ? 'the keyboard\'s program' : 'the script'}, ${r.steps?.length ?? 0} steps, ${n} outputs${r.ok ? '' : `, ${r.errors.length} error(s)`} (${Math.round(performance.now() - t0)} ms)`);
      draw(r);
      $('#ks-note').textContent = r.ok ? `${r.steps.length} step${r.steps.length === 1 ? '' : 's'} run` : '';
    });
  }

  App.kbSim = {
    markup: () => MARKUP,
    bind() {
      const ta = $('#ks-scenario');
      ta.value = readScenario() ?? START;
      $('#ks-run').addEventListener('click', () => run().catch(() => {}));
      $('#ks-reset').addEventListener('click', () => { ta.value = START; keepScenario(START); $('#ks-out').innerHTML = ''; $('#ks-note').textContent = ''; });
      ta.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); run().catch(() => {}); } });
      ta.addEventListener('change', () => keepScenario(ta.value));
      $('#ks-op').addEventListener('click', (e) => {
        const b = e.target.closest('[data-op]');
        if (!b) return;
        op = b.dataset.op;
        App.$$('#ks-op [data-op]').forEach((x) => x.classList.toggle('on', x === b));
      });
      $('#ks-out').addEventListener('click', (e) => { const b = e.target.closest('[data-line]'); if (b) App.kbCode.jump(Number(b.dataset.line), Number(b.dataset.col)); });
    },
    // a board click goes to the scenario while the panel is open and adding is on
    wantsKey: () => Boolean($('#kc-sim')?.open && $('#ks-board')?.checked) && !missing,
    addKey(name) {
      const ta = $('#ks-scenario');
      const line = App.kbIde.scenarioLine(op, name);
      ta.value = `${ta.value.replace(/\s*$/, '')}\n${line}\n`;
      ta.scrollTop = ta.scrollHeight;
      keepScenario(ta.value);
      $('#ks-note').textContent = `Added: ${line}`;
    },
  };
})();
