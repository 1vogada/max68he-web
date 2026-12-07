// Sidebar search: "Find a setting…" finds any page or tab by its name, hint or an old name
// (App.page.registry.search, web/page-core.js) and opens it. Ctrl+K (or / outside a text field) focuses it;
// arrows pick, Enter opens, Esc closes.
(() => {
  const App = window.App;
  const input = document.getElementById('nav-find');
  const list = document.getElementById('nav-results');
  if (!input || !list) return;
  let hits = [];
  let at = 0;

  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  function draw() {
    hits = App.page.registry.search(input.value, 8);
    at = Math.min(at, Math.max(0, hits.length - 1));
    list.replaceChildren(...(hits.length ? hits.map((h, i) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: i === at ? 'on' : '' });
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(i === at));
      b.dataset.go = h.id;
      const p = Object.assign(document.createElement('strong'), { textContent: h.path });
      const why = App.st.info && App.pageReason(h.id);
      if (why) p.append(Object.assign(document.createElement('span'), { className: 'chip', textContent: 'open fw' }));
      const s = Object.assign(document.createElement('span'), { className: 'muted small', textContent: h.hint.split(/(?<=\.)\s/)[0] });
      b.append(p, s);
      return b;
    }) : [Object.assign(document.createElement('p'), { className: 'muted small', textContent: 'Nothing found. Try another word (e.g. rapid, macro, flash, rgb).' })]));
    list.hidden = !input.value.trim();
    input.setAttribute('aria-expanded', String(!list.hidden));
  }
  function open(id) {
    if (!id) return;
    input.value = '';
    close();
    input.blur();
    App.goto(id);
  }

  input.addEventListener('input', () => { at = 0; draw(); });
  input.addEventListener('focus', () => { if (input.value.trim()) draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!hits.length) return;
      at = (at + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length;
      draw();
    } else if (e.key === 'Enter') { e.preventDefault(); open(hits[at]?.id); }
    else if (e.key === 'Escape') { input.value = ''; close(); input.blur(); }
  });
  list.addEventListener('mousedown', (e) => e.preventDefault());   // keep focus until the click lands
  list.addEventListener('click', (e) => open(e.target.closest('[data-go]')?.dataset.go));
  input.addEventListener('blur', () => setTimeout(close, 120));

  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
    if ((e.key === 'k' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) || (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey)) {
      if (e.target.closest?.('.CodeMirror, .blocklyWidgetDiv, .blocklyHtmlInput')) return;   // the Code / Blocks editors keep their keys
      e.preventDefault();
      input.focus();
      input.select();
    }
  });
})();
