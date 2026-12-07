// The page registry without the DOM (app.js builds the nav and loads pages with it; Node tests).
// A page registers once: App.page({ id, group, label, icon, title, hint, board, files, ... }).
//   parent: the page is a tab of that page (one nav entry, a tab row on top); tab: its tab label
//   after: nav position (after that page); group: nav heading (default: the group of `after`)
//   blurb: one line for the Home map and search (nav entries)
//   files: scripts / stylesheets loaded the first time the page opens (lazy), in order
//   needs: other pages loaded first (their markup and code), e.g. the Key wizard needs the Gamepad page
//   aliases: old ids that open this page (App.goto('old') keeps working after a merge)
//   openFw / api: needs the open firmware (with at least that host API); selects: 'one' | 'many'
(function (root) {
  function createRegistry() {
    const pages = new Map();
    const aliases = new Map();
    const tops = [];                       // nav order (pages without a parent)

    function add(p) {
      if (!p || typeof p.id !== 'string' || !p.id) throw new Error('page: an id is needed');
      if (pages.has(p.id) || aliases.has(p.id)) throw new Error(`page "${p.id}" is registered twice`);
      if (p.parent && !pages.has(p.parent)) throw new Error(`page "${p.id}": parent "${p.parent}" is not registered`);
      const e = { icon: '•', hint: '', board: true, ...p, files: [...(p.files ?? [])], needs: [...(p.needs ?? [])] };
      e.label = e.label ?? e.id;
      e.tab = e.tab ?? e.label;
      if (e.parent) e.group = pages.get(e.parent).group;
      else {
        const ref = e.after && top(e.after);
        if (e.group === undefined || e.group === null) e.group = ref ? pages.get(ref).group : 'More';   // '' = no heading
        const at = ref ? tops.indexOf(ref) + 1 : -1;
        if (at > 0) tops.splice(at, 0, e.id); else tops.push(e.id);
      }
      pages.set(e.id, e);
      for (const a of p.aliases ?? []) alias(a, e.id);
      return e;
    }

    function alias(from, to) {
      if (pages.has(from)) throw new Error(`alias "${from}" is a page id`);
      aliases.set(from, to);
    }

    // a page id or an alias -> the page id; null when unknown
    function resolve(id) {
      for (let i = 0, cur = id; i < 8; i++) {
        if (pages.has(cur)) return cur;
        if (!aliases.has(cur)) return null;
        cur = aliases.get(cur);
      }
      return null;
    }

    const get = (id) => pages.get(resolve(id));
    // the nav entry a page belongs to
    function top(id) { const e = get(id); return e ? (e.parent ? top(e.parent) : e.id) : null; }
    // the tab row of a page: the nav entry first, then its tabs, in registration order ([] = no tabs)
    function tabs(id) {
      const t = top(id);
      if (!t) return [];
      const kids = [...pages.values()].filter((e) => e.parent === t).map((e) => e.id);
      return kids.length ? [t, ...kids] : [];
    }
    // the heading a page shows: its own title, else its nav entry's title / label
    function title(id) {
      const e = get(id);
      if (!e) return id;
      if (e.title) return e.title;
      const t = pages.get(top(id));
      return t.title ?? t.label;
    }
    // everything to load before the page can show, needs first, each page once, each file once
    function plan(id, seen = new Set()) {
      const e = get(id);
      if (!e || seen.has(e.id)) return { pages: [], files: [] };
      seen.add(e.id);
      const out = { pages: [], files: [] };
      for (const n of e.needs) {
        const sub = plan(n, seen);
        out.pages.push(...sub.pages);
        out.files.push(...sub.files);
      }
      out.pages.push(e.id);
      out.files.push(...e.files);
      out.files = [...new Set(out.files)];
      return out;
    }
    // [{ group, pages: [entry…] }] in nav order
    function nav() {
      const groups = [];
      for (const id of tops) {
        const e = pages.get(id);
        let g = groups.find((x) => x.group === e.group);
        if (!g) groups.push(g = { group: e.group, pages: [] });
        g.pages.push(e);
      }
      return groups;
    }

    // where a page sits, as the user sees it: 'Switches › Rapid trigger' (a nav entry with tabs names its first tab too)
    function path(id) {
      const e = get(id);
      if (!e) return id;
      const t = pages.get(top(id));
      return tabs(id).length ? `${t.label} › ${e.tab}` : t.label;
    }
    // Find a page or tab by what the user types (the sidebar search): every word must match its label, tab,
    // title, nav entry, aliases, blurb or hint; names score above hints. -> [{ id, path, hint }] best first
    function search(query, limit = 8) {
      const words = String(query ?? '').toLowerCase().split(/[^\p{L}\p{N}+-]+/u).filter(Boolean);
      if (!words.length) return [];
      const text = (v) => String((typeof v === 'function' ? '' : v) ?? '').toLowerCase();
      const out = [];
      for (const e of pages.values()) {
        const t = pages.get(top(e.id));
        const names = [e.label, e.tab, e.title, t.label, t.title, ...[...aliases].filter(([, to]) => to === e.id).map(([a]) => a.replace(/-/g, ' '))].map(text);
        const more = [text(e.blurb), text(t.blurb), text(e.hint)];
        let score = 0;
        for (const w of words) {
          const own = [text(e.tab), text(e.label)];
          const s = own.some((n) => n.startsWith(w)) ? 40 : own.some((n) => n.includes(w)) ? 30
            : names.some((n) => n.split(/\s+/).some((x) => x.startsWith(w))) ? 20 : names.some((n) => n.includes(w)) ? 12
              : more.some((n) => n.includes(w)) ? 3 : 0;
          if (!s) { score = 0; break; }
          score += s;
        }
        const phrase = words.join(' ');
        if (score && words.length > 1 && names.some((n) => n.includes(phrase))) score += 30;   // the whole query is a name
        if (score) out.push({ id: e.id, path: path(e.id), hint: typeof e.hint === 'function' ? '' : e.hint ?? '', score, order: out.length });
      }
      return out.sort((a, b) => b.score - a.score || a.order - b.order).slice(0, limit).map(({ id, path: p, hint }) => ({ id, path: p, hint }));
    }

    return { add, alias, resolve, get, top, tabs, title, plan, nav, path, search, has: (id) => resolve(id) !== null,
      all: () => [...pages.values()], aliases: () => new Map(aliases) };
  }

  const api = { createRegistry };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PageCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
