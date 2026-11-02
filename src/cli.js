#!/usr/bin/env node
// Command-line front end for the library. Every command is one API call.
const { Keyboard } = require('./keyboard');
// commands from the feature folders (src/features/) and the schema
const COMMANDS = require('./features').cliCommands();
// the order of the help lines; commands not listed (schema-generated ones) come after them
const ORDER = ['info', 'keys', 'switches', 'set-switch', 'lighting', 'set-lighting', 'profile', 'polling', 'fn-keys', 'remap',
  'functions', 'macro', 'set-macro', 'picture', 'show-picture', 'advanced', 'snap', 'modtap', 'toggle', 'plain', 'options',
  'scan', 'export', 'import', 'key-actions', 'modes'];
const KBCODE_HELP = `  kbcode <file.js> [--apply]   run a kbcode script (docs/KBCODE.md): check it and list every change
                               against the keyboard (works without one); --apply writes them`;
const lines = [...ORDER.map((n) => COMMANDS[n]?.help), KBCODE_HELP,
  ...Object.values(COMMANDS).filter((c) => !ORDER.includes(c.name) && c.help).map((c) => c.help)].filter(Boolean);

const HELP = `usage: max68he <command> [args]

  Works on the MAX68HE, or the X82HE Pro when only that one is plugged in;
  set MAX68HE_KEYBOARD=x82he (or max68he) to pick one.

${lines.join('\n')}
  json <command>               same output as JSON (info, keys, switches, lighting)`;

function parseFlags(args) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('--')) continue;
    const key = args[i].slice(2);
    const next = args[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

const num = (v, name) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${name} needs a number`);
  return n;
};

// 'Q', 'esc' or a slot number -> slot
async function resolveSlot(kb, target) {
  if (/^\d+$/.test(target)) return Number(target);
  const keys = await kb.listKeys();
  const hit = keys.find((k) => k.name.toLowerCase() === target.toLowerCase());
  if (!hit) throw new Error(`no key named ${target}; see 'keys'`);
  return hit.slot;
}

async function run(argv) {
  let [cmd, ...rest] = argv;
  const asJson = cmd === 'json';
  if (asJson) [cmd, ...rest] = rest;
  if (!cmd || cmd === 'help' || cmd === '--help') return console.log(HELP);

  if (cmd === 'kbcode') return kbcodeCommand(rest, asJson);
  const out = (data, pretty) => (asJson ? console.log(JSON.stringify(data, null, 2)) : pretty(data));
  const command = COMMANDS[cmd];
  if (!command) throw new Error(`unknown command ${cmd}\n\n${HELP}`);
  if (command.keyboard === false) return command.run(null, rest, parseFlags(rest), { out, num, asJson });
  const kb = await Keyboard.open();
  try {
    return await command.run(kb, rest, parseFlags(rest), { out, num, asJson, resolveSlot: (t) => resolveSlot(kb, t) });
  } finally {
    kb.close();
  }
}

// kbcode <file> [--apply]: a dry run needs no keyboard (it then says nothing was compared)
async function kbcodeCommand(rest, asJson) {
  const file = rest.find((a) => !a.startsWith('--'));
  if (!file) throw new Error('kbcode needs a script file: kbcode <file.js> [--apply]');
  const code = require('fs').readFileSync(file, 'utf8');
  const apply = rest.includes('--apply');
  const kbcode = require('./kbcode');
  let kb = null, why;
  try { kb = await Keyboard.open(); } catch (e) { if (apply) throw e; why = e.message; }
  try {
    const r = apply ? await kbcode.apply(kb, code, { onStep: (s) => !asJson && console.log(`  writing ${s}`) })
      : await kbcode.check(code, { keyboard: kb, noKeyboard: why });
    if (asJson) console.log(JSON.stringify(r, null, 2));
    else {
      for (const l of r.logs ?? []) console.log(`log (line ${l.line}): ${l.text}`);
      for (const e of kbcode.errorLines(r.errors)) console.log(`${file}: ${e}`);
      for (const line of (apply ? r.applied : r.summary) ?? []) console.log(`- ${line}`);
      if (r.ok && !apply) console.log(r.compared ? `${r.changes} change${r.changes === 1 ? '' : 's'}; run with --apply to write them` : 'not compared with a keyboard');
    }
    if (!r.ok) process.exitCode = 1;
  } finally {
    kb?.close();
  }
}

run(process.argv.slice(2)).catch((e) => { console.error(`error: ${e.message}`); process.exit(1); });
