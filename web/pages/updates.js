// Firmware > Update page: one-click firmware update (ry-flash on the PC; the web version adds its
// own WebHID flasher panel after this one, web-build/web-flash.js).
(() => {
  const App = window.App;
  let fwu = null;                              // the panel (mounted with the page)
  const MARKUP = `
  <section class="panel" id="flash-panel" data-views="updates">
    <h2>Firmware update</h2>
    <p class="muted small">Flashes the keyboard in one click (the same as running ry-flash --image … --arm by hand). Keep the cable in until it says done.
      If anything goes wrong, the keyboard's updater is never touched: flashing again always recovers it.</p>
    <label>Firmware <select id="flash-image"></select></label>
    <p class="muted small" id="flash-note"></p>
    <div class="row-buttons"><button type="button" id="flash-go" class="primary">Flash now</button></div>
    <pre class="flash-log" id="flash-log" hidden></pre>
  </section>`;

  let flashTimer = 0, images = [];

  async function loadImages() {
    const { $ } = App;
    const r = await App.api('GET', '/api/firmware/images');
    images = r.images;
    const sel = $('#flash-image');
    sel.innerHTML = '';
    for (const im of images) sel.add(new Option(`${im.name} · ${new Date(im.built).toLocaleString()}`, im.id));
    $('#flash-go').disabled = !r.flasher || !images.length || r.job.running;
    $('#flash-note').textContent = !r.flasher ? 'ry-flash was not found (build it in x68max-firmware/flasher, or set config/flash.json).'
      : !images.length ? 'No firmware images found next to this driver (x68max-firmware).' : images[0].note;
    // a disabled Flash says why (title), not only the note under it
    $('#flash-go').title = !r.flasher ? 'ry-flash was not found' : !images.length ? 'No firmware image to flash' : r.job.running ? 'A flash is running' : '';
    if (r.job.running) pollFlash();
  }

  function pollFlash() {
    const { $ } = App;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(async () => {
      let j;
      try { j = await App.api('GET', '/api/firmware/flash'); } catch { return pollFlash(); }
      $('#flash-log').hidden = false;
      $('#flash-log').textContent = j.log.join('\n');
      if (j.running) return pollFlash();
      $('#flash-go').disabled = false;
      $('#flash-log').textContent += `\n\n${j.ok ? 'Result: flashed.'
        : j.outcome === 'write-failed' ? 'Result: failed during the update. Don\'t unplug the keyboard; flash it again.'
          : j.inUpdater ? 'Result: stopped before writing. The keyboard is in updater mode; click Flash again to finish.'
            : 'Result: failed before writing. The keyboard was not changed; safe to try again.'}`;
      const km = j.keyMaps;   // key action maps kept over the update (flash-keymaps.js)
      if (km?.kept) $('#flash-log').textContent += `\nKey maps: ${km.error ?? `${km.restored} of ${km.kept} restored.`}`;
      App.log(j.ok ? 'flash' : 'error', `Update firmware: ${j.ok ? 'flashed' : `failed (${j.outcome ?? 'see the log'})`}${km?.kept ? `, key maps ${km.restored ?? 0} of ${km.kept} restored` : ''}`,
        j.ok ? undefined : { error: j.error, outcome: j.outcome, inUpdater: j.inUpdater }, j.ok ? 'info' : 'error');
      if (j.ok) {
        App.toast('Firmware flashed');
        setTimeout(async () => { try { App.applyState(await App.api('GET', '/api/state')); } catch { /* reconnects on its own */ } }, 2500);
      } else App.ui.showError(fwu, j.error ?? 'Flashing failed (see the log)');
    }, 700);
  }

  function init() {
    const { $ } = App;
    $('#flash-image').onchange = () => { $('#flash-note').textContent = images.find((x) => x.id === $('#flash-image').value)?.note ?? ''; };
    $('#flash-go').onclick = async () => {
      const im = images.find((x) => x.id === $('#flash-image').value);
      if (!im) return;
      const settings = im.keepsSettings ? 'Settings saved by the open firmware are kept.'
        : 'Settings may be reset: export a profile first, then set actuation and calibrate again afterwards.';
      if (!await App.ui.ask(`Flash "${im.name}"?\n\n${settings}\n\nThe keyboard restarts into its updater, gets written and restarts again. `
        + 'Keep the cable in until it says done.', { ok: 'Flash', danger: true })) return;
      $('#flash-go').disabled = true;
      $('#flash-log').hidden = false;
      $('#flash-log').textContent = 'Starting…';
      App.api('POST', '/api/firmware/flash', { id: im.id }).then(pollFlash).catch((e) => { $('#flash-go').disabled = false; App.ui.showError(fwu, e.message); });
    };
  }

  App.loadFirmwareImages = loadImages;   // the firmware builder (fw-builder.js) lists its new image

  App.page.define('updates', class extends App.Page {
    markup() { return MARKUP; }
    bind() { fwu = this.$('#flash-panel'); init(); }
    show() { loadImages().catch((e) => { this.$('#flash-note').textContent = e.message; }); }
  });
})();
