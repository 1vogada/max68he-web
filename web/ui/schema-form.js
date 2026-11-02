// Schema forms: settings controls generated from a settings block of the keyboard schema (format v1,
// docs/REFACTOR.md; GET /api/schema, src/schema/*.json). A field becomes a control by its type:
// (fields with json: false and reserved bytes are skipped)
//   bool -> switch; u8 / u16 / i8 / i16 / u32 -> slider with min / max (number box without them);
//   enum -> select; rgb -> colour; bits -> one switch per bit name; bytes -> nothing (not editable)
// label / help / unit / needs (a CAPS feature: hidden without it) come from the field; a label is
// made from the name when the schema has none. The REST JSON uses the field (or bit) names; colours
// go as 'rrggbb'. Pure parts (controls, html, convert) run in Node for the tests.
(function (root) {
  const INT = { u8: [0, 255], u16: [0, 65535], i8: [-128, 127], i16: [-32768, 32767], u32: [0, 4294967295] };
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // 'holdBarEscColor' -> 'Hold bar esc color'
  const human = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).replace(/ ([A-Z])(?=[a-z])/g, (m, c) => ` ${c.toLowerCase()}`);

  // the controls of a block: [{ name, kind, label, help, unit, min, max, step, options, needs, field }]
  function controls(block, { skip = [] } = {}) {
    const out = [];
    for (const f of block?.fields ?? []) {
      if (f.json === false || /^reserved/.test(f.name)) continue;          // not in the REST JSON
      const base = { field: f.name, label: f.label ?? human(f.name), help: f.help ?? '', needs: f.needs ?? null };
      if (f.type === 'bits') {
        for (const [bit] of Object.entries(f.bits ?? {})) if (!skip.includes(bit)) out.push({ ...base, name: bit, kind: 'toggle', label: human(bit) });
        continue;
      }
      if (skip.includes(f.name) || f.type === 'bytes') continue;
      if (f.type === 'bool') out.push({ ...base, name: f.name, kind: 'toggle' });
      else if (f.type === 'rgb') out.push({ ...base, name: f.name, kind: 'color' });
      else if (f.type === 'enum') {
        const options = (f.values ?? []).map((v, i) => (Array.isArray(v) ? { value: String(v[0]), label: String(v[1]) } : { value: String(v), label: `${human(String(v))}${f.unit && typeof v === 'number' ? ` ${f.unit}` : ''}`, index: i }));
        out.push({ ...base, name: f.name, kind: 'select', options, numeric: (f.values ?? []).every((v) => typeof (Array.isArray(v) ? v[0] : v) === 'number') });
      } else if (INT[f.type]) {
        const ranged = f.min !== undefined && f.max !== undefined;
        const min = f.min ?? INT[f.type][0], max = f.max ?? INT[f.type][1];
        const step = f.step ?? (Number.isInteger(min) && Number.isInteger(max) ? 1 : 0.01);
        out.push({ ...base, name: f.name, kind: ranged ? 'range' : 'number', min, max, step, unit: f.unit ?? '' });
      }
    }
    return out;
  }

  // one control as HTML (names are the REST names; data-schema marks generated controls)
  function html(c) {
    const help = c.help ? `<span class="help">${esc(c.help)}</span>` : '';
    const attrs = `name="${esc(c.name)}" data-schema="${esc(c.field)}"`;
    const needs = c.needs ? ` data-needs="${esc(c.needs)}"` : '';
    if (c.kind === 'toggle') return `<div class="field"${needs}><label class="toggle"><input type="checkbox" ${attrs}><span class="switch"></span> ${esc(c.label)}</label>${help ? `<p class="muted small">${esc(c.help)}</p>` : ''}</div>`;
    if (c.kind === 'color') return `<label${needs}>${esc(c.label)} <input type="color" ${attrs}>${help}</label>`;
    if (c.kind === 'select') return `<label${needs}>${esc(c.label)} <select ${attrs}>${c.options.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}</select>${help}</label>`;
    if (c.kind === 'range') return `<label${needs}>${esc(c.label)} <output data-for="${esc(c.name)}"></output><input type="range" ${attrs} min="${c.min}" max="${c.max}" step="${c.step}">${help}</label>`;
    return `<label${needs}>${esc(c.label)}${c.unit ? ` (${esc(c.unit)})` : ''} <input type="number" ${attrs} min="${c.min}" max="${c.max}" step="${c.step}">${help}</label>`;
  }

  // value in the state / REST JSON <-> the control's value
  function toInput(c, v) {
    if (c.kind === 'toggle') return Boolean(v);
    if (c.kind === 'color') return Array.isArray(v) ? `#${v.map((x) => Number(x).toString(16).padStart(2, '0')).join('')}` : `#${String(v ?? '000000').replace('#', '')}`;
    if (c.kind === 'select') return String(v ?? c.options[0]?.value ?? '');
    return String(v ?? c.min ?? 0);
  }
  function fromInput(c, v) {
    if (c.kind === 'toggle') return Boolean(v);
    if (c.kind === 'color') return String(v).replace('#', '');
    if (c.kind === 'select') return c.numeric ? Number(v) : v;
    return Number(v);
  }
  const outputText = (c, v) => `${v}${c.unit ? ` ${c.unit}` : ''}`;

  // a whole settings panel for a block: title, its labelled fields, a place for the gate note. The page
  // gets a save bar from App.ui.track; nothing in it is hand-written.
  function panel(block, { view, title } = {}) {
    const list = controls({ ...block, fields: (block.fields ?? []).filter((f) => f.label) });
    return `<form class="panel wide" data-views="${esc(view ?? block.id)}" data-schema-block="${esc(block.id)}" autocomplete="off">
      <h2>${esc(title ?? block.label ?? human(block.id))}</h2>${block.help ? `<p class="muted small">${esc(block.help)}</p>` : ''}
      <div data-gen>${list.map(html).join('')}</div></form>`;
  }

  const api = { controls, html, panel, toInput, fromInput, outputText, human };

  // ---- in the page ----
  if (typeof window !== 'undefined' && !(typeof module !== 'undefined' && module.exports)) {
    const App = (window.App = window.App || {});
    let schema = null;
    // GET /api/schema once; null when the driver has no schema route (older driver): pages keep their own panels
    api.load = () => (schema ??= fetch('/api/schema').then((r) => (r.ok ? r.json() : null)).catch(() => null));
    api.use = (s) => { schema = Promise.resolve(s); };   // a schema from elsewhere (tests, a fixture)
    // the block with that id from any schema file ({ blocks } or [{ blocks }…] or { files: … })
    api.block = async (id) => {
      const s = await api.load();
      const files = !s ? [] : Array.isArray(s) ? s : s.blocks ? [s] : Object.values(s.files ?? s);
      for (const f of files) for (const b of f?.blocks ?? []) if (b.id === id) return b;
      return null;
    };
    // put generated controls into box (opts: skip, render); returns { controls, fill(values, features), read() }
    api.mount = (box, block, opts = {}) => {
      const list = controls(block, opts);
      if (opts.render !== false) box.insertAdjacentHTML('beforeend', list.map(html).join(''));   // false: panel() drew them
      const el = (c) => box.querySelector(`[data-schema][name="${CSS.escape(c.name)}"]`);
      const out = (c) => box.querySelector(`output[data-for="${CSS.escape(c.name)}"]`);
      box.addEventListener('input', (e) => { const c = list.find((x) => x.name === e.target.name); if (c && out(c)) out(c).textContent = outputText(c, e.target.value); });
      return {
        controls: list,
        fill(values, features = []) {
          for (const c of list) {
            const e = el(c);
            if (!e) continue;
            const wrap = e.closest('[data-needs]');
            if (wrap) wrap.hidden = !features.includes(wrap.dataset.needs);
            const v = toInput(c, values?.[c.name]);
            if (c.kind === 'toggle') e.checked = v; else e.value = v;
            if (out(c)) out(c).textContent = outputText(c, e.value);
          }
        },
        // the values of the shown controls, as REST JSON
        read() {
          const r = {};
          for (const c of list) {
            const e = el(c);
            if (!e || e.closest('[hidden]')) continue;
            r[c.name] = fromInput(c, c.kind === 'toggle' ? e.checked : e.value);
          }
          return r;
        },
      };
    };
    App.schemaForm = api;
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SchemaForm = api;
})(typeof window !== 'undefined' ? window : globalThis);
