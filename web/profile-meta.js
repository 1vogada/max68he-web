// Profile names and colours for the top bar (GET /api/profiles), and following the keyboard while
// app rules may switch profiles. Part of the shell: the My profiles page (pages/profiles.js) edits
// them and loads only when opened. App.profiles.load() reads them again and fires 'profilesload'.
(() => {
  const App = (window.App = window.App || {});
  let poll = 0;

  async function load() {
    const info = await App.api('GET', '/api/profiles');
    App.profileMeta = info;
    App.drawProfiles?.();                       // the top bar shows the names
    watchSwitches(info);
    window.dispatchEvent(new CustomEvent('profilesload', { detail: info }));
    return info;
  }

  // while the rules may switch profiles, the page follows the keyboard (unless edits are open)
  function watchSwitches(info) {
    clearInterval(poll);
    if (!info?.watching) return;
    poll = setInterval(async () => {
      if (App.ui.anyDirty?.()) return;
      try {
        const r = await App.api('GET', '/api/profiles/active');
        if (r.active !== App.st.profile) {
          App.applyState(await App.api('GET', '/api/state'));
          App.toast(`Profile ${r.active + 1} (${App.profileMeta.onboard[r.active].name})${r.lastAuto ? ` for ${r.lastAuto.app}` : ''}`);
          load().catch(() => {});
        }
      } catch { /* keyboard away: try again */ }
    }, 2000);
  }

  App.profiles = { load };
  document.addEventListener('DOMContentLoaded', () => load().catch(() => { /* not connected yet: the page loads it when opened */ }));
})();
