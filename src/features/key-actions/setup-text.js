// The kbcode text stored with the program (kbscript-store kind kbcodeTree) kept in step with the maps in the
// program (CAPS 'kaProgram'): a map write from the Wizard, Blocks, set_key_actions or a backup changes the rule
// table; a stored script that has rules of its own (kb.key().when()..., kb.mode()) would then say something
// else than the keyboard runs. sync() rewrites the rules part: the script's top-level rule statements are taken
// out and the maps go in at the end as kbcode (rule-tree.js toKbcode), and that is kept only when it checks out:
// the new text compiles (without the keyboard), makes exactly the maps, and the rest of the script (its
// kb.onKeyboard program, settings) is unchanged. Otherwise the text stays as it was and the caller says so
// (the Code tab warns that the stored rules differ). Without rules of its own the text needs nothing: readers
// add the maps (features/script/setup.js).
const TR = require('../../vm/rule-tree');

const HEADER = "// key action rules (rebuilt from the keyboard's program)";
const CONT = /[.,+\-*/=&|?:([{<>!%^~]$/;

// text -> [{ lead (blank lines + comments before it), code }], split at top-level ; and line ends that end a statement
function statements(text) {
  const s = String(text), out = [];
  let i = 0, start = 0, depth = 0;
  const push = (end) => { const chunk = s.slice(start, end); if (chunk.trim()) out.push(chunk); start = end; };
  const nextCode = (j) => {   // the next char that is not space / a comment
    for (;;) {
      while (j < s.length && /\s/.test(s[j])) j++;
      if (s.startsWith('//', j)) { while (j < s.length && s[j] !== '\n') j++; continue; }
      if (s.startsWith('/*', j)) { const e = s.indexOf('*/', j + 2); j = e < 0 ? s.length : e + 2; continue; }
      return s[j];
    }
  };
  let last = '';
  while (i < s.length) {
    const c = s[i];
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      i++;
      while (i < s.length && s[i] !== c) { if (s[i] === '\\') i++; i++; }
      i++; last = c; continue;
    }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth = Math.max(0, depth - 1);
    if (depth === 0 && c === ';') { i++; push(i); last = ''; continue; }
    if (depth === 0 && c === '\n' && last && !CONT.test(last) && nextCode(i) !== '.') { push(i + 1); last = ''; i++; continue; }
    if (!/\s/.test(c)) last = c;
    i++;
  }
  push(s.length);
  return out;
}

// split a chunk into its leading comments / blank lines and the statement
function leadOf(chunk) {
  let j = 0;
  for (;;) {
    while (j < chunk.length && /\s/.test(chunk[j])) j++;
    if (chunk.startsWith('//', j)) { while (j < chunk.length && chunk[j] !== '\n') j++; continue; }
    if (chunk.startsWith('/*', j)) { const e = chunk.indexOf('*/', j + 2); j = e < 0 ? chunk.length : e + 2; continue; }
    break;
  }
  return { lead: chunk.slice(0, j), code: chunk.slice(j) };
}

// a statement that only makes key action rules / names a mode (nothing else on the chain)
const RULE_LINK = /^\.\s*(?:when|if|how|mode|do|actionMap)\s*\(/;
function isRule(code) {
  const c = code.trim().replace(/;$/, '');
  if (/^kb\s*\.\s*mode\s*\(/.test(c)) return !/\)\s*\./.test(c.replace(/\([^()]*\)/g, '()'));   // kb.mode(...) alone
  if (!/^kb\s*\.\s*key\s*\(/.test(c)) return false;
  // the chain after kb.key(...): only rule links
  let i = c.indexOf('('), depth = 0, links = 0;
  for (; i < c.length; i++) { if (c[i] === '(') depth++; else if (c[i] === ')' && --depth === 0) break; }
  let rest = c.slice(i + 1).trim();
  while (rest) {
    const m = RULE_LINK.exec(rest);
    if (!m) return false;
    let j = m[0].length - 1;
    depth = 0;
    for (; j < rest.length; j++) {
      const ch = rest[j];
      if (ch === '"' || ch === "'" || ch === '`') { j++; while (j < rest.length && rest[j] !== ch) { if (rest[j] === '\\') j++; j++; } continue; }
      if ('([{'.includes(ch)) depth++; else if (')]}'.includes(ch) && --depth === 0) break;
    }
    rest = rest.slice(j + 1).trim();
    links++;
  }
  return links > 0;
}

// the script without its rule statements (and without an older rebuilt-rules header)
function withoutRules(text) {
  const kept = [];
  for (const chunk of statements(text)) {
    const { lead, code } = leadOf(chunk);
    if (!isRule(code)) { kept.push(chunk); continue; }
    const l = lead.split('\n').filter((x) => x.trim() !== HEADER).join('\n');
    if (l.trim()) kept.push(l);
  }
  return kept.join('').replace(/\n{3,}/g, '\n\n').replace(/^\s+/, '');
}

// what a plan holds besides its rules (to check a rewrite changed nothing else)
const rest = (plan) => {
  const { keyActions, modeFlash, script, ...p } = plan ?? {};
  return JSON.stringify({ ...p, script: script && { ...script, source: undefined, sourceBytes: undefined } });
};
const named = (modes) => (modes ?? []).filter((m) => m.name).map((m) => `${m.id}:${m.name.toLowerCase()}`).sort().join(',');

// (text, table { modes, maps }, { check: (code, boardModes) -> { ok, plan }, keyName }) ->
//   { text, state: 'kept' (no rules of its own / they match) | 'rewritten' | 'drift' (could not be rewritten) }
async function sync(text, table, { check, keyName = (s) => s, boardModes = [] }) {
  if (typeof text !== 'string') return { text, state: 'kept' };
  const maps = (table.maps ?? []).map((m) => ({ ...m, key: m.key ?? keyName(m.slot) }));
  const want = { modes: table.modes ?? [], maps };
  const before = await check(text, boardModes).catch(() => null);
  if (!before?.ok) return { text, state: 'drift' };
  const own = before.plan?.keyActions;
  if (!own?.maps?.length && !own?.modes?.length) return { text, state: 'kept' };
  const sameMaps = (plan) => {
    const norm = (t) => JSON.stringify(TR.normal({ maps: [...(t.maps ?? [])].sort((x, y) => String(x.key).localeCompare(String(y.key))) }));
    try { return norm(plan?.keyActions ?? {}) === norm(want); } catch { return false; }
  };
  const sameModes = (plan) => named(plan?.keyActions?.modes) === named(want.modes);
  const modesHeld = (own.modes ?? []).every((m) => want.modes.some((w) => w.id === m.id && (w.name ?? '').toLowerCase() === m.name.toLowerCase()));
  if (sameMaps(before.plan) && modesHeld) return { text, state: 'kept' };
  const base = withoutRules(text);
  const rules = maps.length || named(want.modes) ? TR.toKbcode(want) : '';
  const next = `${base.replace(/\s*$/, '')}${base.trim() ? '\n\n' : ''}${rules}`;
  const after = await check(next, []).catch(() => null);
  if (!after?.ok || !sameMaps(after.plan) || !sameModes(after.plan) || rest(after.plan) !== rest(before.plan)) return { text, state: 'drift' };
  return { text: next, state: 'rewritten' };
}

module.exports = { sync, statements, isRule, withoutRules, HEADER };
