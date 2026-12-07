// Extra layers (Layer 1-3) are opt-in: Settings > Interface > Extra layers (the `layers` UI
// preference, prefs.js; pages/interface.js has the switch). Off: no Layer 1-3 on Remap's layer row
// and no MO1-3 / TG1-3 in the key picker (ui.js); keys that already hold one still show its name.
(() => {
  const App = (window.App = window.App || {});

  function show() {
    App.renderLayers?.();
    if (!App.prefs.get('layers') && App.st.view === 'layers') App.goto('keymap');   // its layers went away: go to the main layer
  }

  window.addEventListener('prefschange', show);
})();
