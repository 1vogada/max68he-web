// The Code tab's IDE helpers that need no browser (tests/kb-ide.test.js runs them in Node):
//   stringContext(before)  what a quoted argument at the cursor names: a key, a key to type, a mode, a colour,
//                          an effect, a trigger, a "how" or an event (from the call around it)
//   stringHints(ctx, names) the names that fit, with the prefix typed so far
//   inKeyboardFn(text)      true when the cursor is inside kb.onKeyboard(...) (its API: on, led, depth, ...)
//   scenarioLine(op, key)   a simulator step for a key clicked on the board
//   parseDts(text) / chainOf(text)  the kb API from docs/kb.d.ts for completion; md(text) the docs renderer;
//   fromKeyActions(table)   the key action maps as a starting script
// names: GET /api/ide/names ({ keys, aliases, typeKeys, colours, effects, triggers, hows, events, builtins })
// plus modes (GET /api/modes and the script's own kb.mode('…') names).
(function (root) {
  // [regex on the text before the opening quote, kind]; the first match wins
  const RULES = [
    [/kb\.mode\(\s*$/, 'mode'],
    [/\b(?:mode|notMode)\s*:\s*\[?(?:\s*['"][^'"]*['"]\s*,)*\s*$/, 'mode'],
    [/\b(?:modeOn|setMode)\(\s*$/, 'mode'],
    [/\b(?:held|notHeld)\s*:\s*\[?(?:\s*['"][^'"]*['"]\s*,)*\s*$/, 'key'],
    [/\bkb\.key\(\s*$/, 'key'],
    [/\.(?:snapTap|named|except|and|has)\(\s*(?:['"][^'"]*['"]\s*,\s*)*$/, 'key'],
    [/\bon\(\s*['"](?:press|release|down|up|hold)['"]\s*,\s*\[?(?:\s*['"][^'"]*['"]\s*,)*\s*$/, 'key'],
    [/\bon\(\s*$/, 'event'],
    [/\b(?:depth|pressed|held|led|ledOff|mute|key)\(\s*$/, 'key'],
    [/\.when\(\s*$/, 'trigger'],
    [/\.(?:how|mode)\(\s*$/, 'how'],
    [/\b(?:color|ledAll|fill|capsColor)\s*[(:]\s*$/, 'colour'],
    [/\bled\(\s*['"][^'"]*['"]\s*,\s*$/, 'colour'],
    [/\.effect\(\s*$/, 'effect'],
    [/\.(?:remap|fn|do|send)\(\s*(?:['"][^'"]*['"]\s*,\s*)*$/, 'typeKey'],
    [/\bkb\.send\(\s*$/, 'typeKey'],
    [/\b(?:tap|press|release)\(\s*$/, 'typeKey'],
    [/\bmodTap\(\s*(?:['"][^'"]*['"]\s*,\s*)?$/, 'typeKey'],
  ];

  // before: the line up to the cursor. -> { kind, prefix, start (column of the prefix), quote } | null
  function stringContext(before) {
    const m = String(before).match(/(['"])([^'"\\]*)$/);
    if (!m) return null;
    // inside a string only when the quotes before it pair up
    const head = before.slice(0, before.length - m[0].length);
    const quotes = (head.replace(/\\./g, '').match(/['"]/g) ?? []).length;
    if (quotes % 2) return null;
    for (const [re, kind] of RULES) if (re.test(head)) return { kind, prefix: m[2], start: before.length - m[2].length, quote: m[1] };
    return null;
  }

  function stringHints(ctx, names = {}) {
    if (!ctx) return [];
    const pool = {
      key: [...(names.keys ?? []), ...(names.aliases ?? []).map(([a]) => a)],
      typeKey: names.typeKeys ?? [],
      mode: names.modes ?? [],
      colour: names.colours ?? [],
      effect: names.effects ?? [],
      trigger: names.triggers ?? [],
      how: names.hows ?? [],
      event: names.events ?? [],
    }[ctx.kind] ?? [];
    const p = ctx.prefix.toLowerCase();
    const seen = new Set();
    const out = [];
    for (const n of pool) {
      const low = String(n).toLowerCase();
      if (seen.has(low) || !low.startsWith(p)) continue;
      seen.add(low);
      out.push(String(n));
    }
    return out.sort((a, b) => (a.length - b.length) || a.localeCompare(b)).slice(0, 80);
  }

  // the names a script makes itself: kb.mode('Nav') -> Nav
  function scriptModes(text) {
    return [...new Set([...String(text).matchAll(/kb\.mode\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]))];
  }

  // true when the text (up to the cursor) is inside kb.onKeyboard(...)'s function
  function inKeyboardFn(text) {
    const i = String(text).lastIndexOf('kb.onKeyboard(');
    if (i < 0) return false;
    let depth = 0, q = null;
    for (let j = i + 'kb.onKeyboard'.length; j < text.length; j++) {
      const c = text[j];
      if (q) { if (c === '\\') j++; else if (c === q) q = null; continue; }
      if (c === '"' || c === "'" || c === '`') q = c;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) return false;
    }
    return depth > 0;
  }

  // a simulator step for a clicked key
  function scenarioLine(op, key) {
    const k = String(key).replace(/\s+/g, '');
    return { tap: `tap ${k}`, hold: `hold ${k} 1000`, press: `press ${k}`, release: `release ${k}` }[op] ?? `tap ${k}`;
  }

  // ---- moved from kb-code.js: the .d.ts reader, the docs renderer, the maps as a script ----
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));


  // Cheap .d.ts reading, one declaration per line: interfaces / classes / object types / namespaces and
  // their members ({ name, sig, ret, doc }), and `declare const kb: Type` globals. ret 'this' = the same type.
  function parseDts(text) {
    const types = {}, globals = {};
    let cur = null, depth = 0, doc = '', inDoc = false;
    const count = (s, c) => s.split(c).length - 1;
    for (const raw of String(text).replace(/\r/g, '').split('\n')) {
      const t = raw.trim();
      if (inDoc || t.startsWith('/**')) {
        if (!inDoc) doc = '';
        inDoc = !t.includes('*/');
        doc += ` ${t.replace(/^\/\*\*|\*\/$|^\*/g, '').trim()}`;
        continue;
      }
      const line = t.replace(/\/\/.*$/, '');
      if (!cur) {
        const m = line.match(/^(?:export\s+)?(?:declare\s+)?(?:interface|class|namespace)\s+([\w$]+)[^{]*\{/) || line.match(/^(?:export\s+)?(?:declare\s+)?type\s+([\w$]+)\s*=\s*\{/);
        if (m) {
          cur = m[1]; types[cur] ??= [];
          if (/\bnamespace\b/.test(line)) globals[cur] = cur;
          depth = count(line, '{') - count(line, '}');
          if (depth <= 0) cur = null;
        } else {
          const g = line.match(/^(?:export\s+)?declare\s+(?:const|let|var)\s+([\w$]+)\s*:\s*([\w$.]+)/);
          if (g) globals[g[1]] = g[2];
        }
        doc = '';
        continue;
      }
      if (depth === 1) {
        const m = line.match(/^(?:(?:readonly|static|function|const|let|export)\s+)*([\w$]+)\??\s*/);
        if (m) {
          let rest = line.slice(m[0].length), sig = '';
          if (rest.startsWith('<') || rest.startsWith('(')) {
            let d = 0, i = 0;
            for (; i < rest.length; i++) { if ('(<'.includes(rest[i])) d++; else if (')>'.includes(rest[i])) { d--; if (!d && rest[i] === ')') break; } }
            sig = rest.slice(0, i + 1);
            rest = rest.slice(i + 1);
          }
          const arrow = !sig && rest.match(/^\s*:\s*(\(.*\))\s*=>\s*([\w$.]+)/);   // key: (name: string) => KeyRule
          if (arrow) sig = arrow[1];
          const ret = arrow ? arrow[2] : rest.match(/^\s*:\s*([\w$.]+)/)?.[1] ?? '';
          if ((sig || ret) && !types[cur].some((x) => x.name === m[1])) types[cur].push({ name: m[1], sig, ret: ret === 'this' ? cur : ret, doc: doc.trim() });
        }
      }
      doc = '';
      depth += count(line, '{') - count(line, '}');
      if (depth <= 0) cur = null;
    }
    return { types, globals };
  }

  // the names before the dot, outermost first: "kb.key('Up')\n  .when(" -> ['kb', 'key', 'when']
  function chainOf(text) {
    const names = [];
    let i = text.length;
    for (;;) {
      while (i && /\s/.test(text[i - 1])) i--;
      if (text[i - 1] === ')') {
        let d = 0;
        do { const c = text[--i]; if (c === ')') d++; else if (c === '(') d--; } while (i > 0 && d > 0);
        if (d) return null;
      }
      let j = i;
      while (j && /[\w$]/.test(text[j - 1])) j--;
      if (j === i) return null;
      names.unshift(text.slice(j, i));
      i = j;
      while (i && /\s/.test(text[i - 1])) i--;
      if (text[i - 1] !== '.') return names;
      i--;
    }
  }


  function md(text) {
    const inline = (s) => esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    const out = [], codes = [];
    let para = [], list = null;
    const flush = () => {
      if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`);
      if (list) out.push(`<${list.tag}>${list.items.map((x) => `<li>${inline(x)}</li>`).join('')}</${list.tag}>`);
      para = []; list = null;
    };
    const lines = String(text).replace(/\r/g, '').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (/^\s*```/.test(l)) {
        flush();
        const body = [];
        while (++i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i]);
        codes.push(body.join('\n'));
        out.push(`<div class="kc-snip"><button type="button" class="link" data-snip="${codes.length - 1}" title="Put this code at the cursor">Insert</button><pre><code>${esc(body.join('\n'))}</code></pre></div>`);
        continue;
      }
      const h = l.match(/^(#{1,6})\s+(.*)/);
      const li = l.match(/^\s*([-*]|\d+\.)\s+(.*)/);
      if (h) { flush(); const n = Math.min(h[1].length + 2, 6); out.push(`<h${n}>${inline(h[2])}</h${n}>`); } else if (li) {
        const tag = /\d/.test(li[1]) ? 'ol' : 'ul';
        if (para.length || (list && list.tag !== tag)) flush();
        (list ??= { tag, items: [] }).items.push(li[2]);
      } else if (!l.trim()) flush();
      else if (list && /^\s+/.test(l)) list.items[list.items.length - 1] += ` ${l.trim()}`;
      else { if (list) flush(); para.push(l.trim()); }
    }
    flush();
    return { html: out.join(''), codes };
  }


  // A JS literal: single-quoted strings, bare keys where they can be.
  const lit = (v) => {
    if (typeof v === 'string') return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
    if (Array.isArray(v)) return `[${v.map(lit).join(', ')}]`;
    if (v && typeof v === 'object') {
      const e = Object.entries(v).filter(([, x]) => x !== undefined);
      return e.length ? `{ ${e.map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : lit(k)}: ${lit(x)}`).join(', ')} }` : '{}';
    }
    return String(v);
  };

  // GET /api/key-actions ({ maps, modes }) -> script text. The kb names used here are a guess at the
  // kbcode API (docs/kb.d.ts): kb.mode(name); kb.key(name).actionMap({ press, gap, alsoType }); kb.type(text);
  // kb.key(name).when(trigger, mm | ms).if({ mode, notMode, held, notHeld }).mode(how).do(action). The triggers are the rule
  // JSON's own (press, release, down / up + mm, hold / tap + ms) and `do` takes the rule JSON's action as it is.
  // Mode ids become their names.
  function fromKeyActions({ maps = [], modes = [] } = {}, { defaultMode } = {}) {
    const modeName = (id) => (typeof id === 'number' ? modes.find((m) => m.id === id)?.name || `Mode ${id}` : id);
    const names = (v) => (Array.isArray(v) ? v.map(modeName) : modeName(v));
    const ARG = { down: 'at', up: 'at', tap: 'ms', hold: 'ms' };
    const out = ['// Built from the key action maps on the keyboard (what the Wizard and Blocks tabs made).'];
    const named = modes.filter((m) => m.name);
    if (named.length) out.push('', ...named.map((m) => `kb.mode(${lit(m.name)});`));
    for (const m of maps) {
      const key = lit(m.key);
      out.push('', `// ${m.key}`);
      // only what differs from the driver's defaults (press 0.3 mm, gap 0.1 mm, alsoType false)
      const opts = { press: m.press !== 0.3 ? m.press : undefined, gap: m.gap !== 0.1 ? m.gap : undefined, alsoType: m.alsoType || undefined };
      if (Object.values(opts).some((x) => x !== undefined)) out.push(`kb.key(${key}).actionMap(${lit(opts)});`);
      for (const r of m.rules ?? []) {
        const arg = ARG[r.when];
        let s = `kb.key(${key}).when(${lit(r.when)}${arg && r[arg] !== undefined ? `, ${lit(r[arg])}` : ''})`;
        if (r.if && Object.keys(r.if).length) s += `.if(${lit({ ...r.if, mode: r.if.mode === undefined ? undefined : names(r.if.mode), notMode: r.if.notMode === undefined ? undefined : names(r.if.notMode) })})`;
        if (r.mode && r.mode !== defaultMode?.(r)) s += `.mode(${lit(r.mode)})`;   // the default "how" goes unsaid
        const act = r.do && typeof r.do === 'object' ? { ...r.do, ...(r.do.mode !== undefined && { mode: names(r.do.mode) }) } : r.do;
        const typed = act && typeof act === 'object' && Object.keys(act).length === 1 && 'text' in act;   // { text } -> kb.type(...)
        s += `.do(${typed ? `kb.type(${lit(act.text)})` : lit(act)});`;
        out.push(s);
      }
    }
    if (!maps.length) out.push('', '// No key has an action map yet.');
    return `${out.join('\n')}\n`;
  }


  const api = { stringContext, stringHints, scriptModes, inKeyboardFn, scenarioLine, parseDts, chainOf, md, lit, fromKeyActions };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else (root.App = root.App || {}).kbIde = api;
})(typeof window !== 'undefined' ? window : globalThis);
