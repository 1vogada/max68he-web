# kbcode: configure the keyboard with code

kbcode is JavaScript that describes the keyboard. A script calls a global `kb` object; loops, ifs,
functions and variables work as usual. Nothing is sent while the script runs: running it gives a
**plan**, then

- **check** runs the script, checks every value against the same limits as the driver, compares the
  plan with the keyboard and lists every change in plain words (nothing is written; without a
  keyboard it lists what would be written and says nothing was compared);
- **apply** refuses if anything is wrong, else writes only what differs, through the driver's own
  methods (with their flash pacing).

Anything a script does not mention stays as it is. The whole API, typed and commented, is in
[`kb.d.ts`](kb.d.ts) (an AI can write correct scripts from that file alone).

```js
for (const k of kb.keys.typing) k.actuation(1.2).rapidTrigger({ press: 0.15, release: 0.15 });
kb.lighting.effect('static').color('#ff4400');
kb.mode('Mouse');
kb.key('Up').when('press').if({ mode: 'Mouse' }).do(kb.mouse.move('up', { start: 100, max: 1200, rampMs: 1000, shareSpeed: true }));
```

## Running a script

| Where | Check (dry run) | Apply |
|---|---|---|
| CLI | `node src/cli.js kbcode my.js` (`json kbcode my.js` for JSON) | `node src/cli.js kbcode my.js --apply` |
| REST (web UI server) | `POST /api/kbcode/check { code }` | `POST /api/kbcode/apply { code }` |
| MCP | `run_kb_code { code }` | `run_kb_code { code, apply: true }` |

- `POST /api/kbcode/check` -> `{ ok, plan, summary: [text], changes: n, errors: [{ line, col, message }], logs, notes, compared }`.
  With no keyboard (not plugged in, or another program holds it) it still checks; `compared` is false and
  `summary` ends with a note saying so.
- `POST /api/kbcode/apply` -> `{ ok, applied: [text], errors, logs }`. Any error: nothing is written.
  A device failure part way stops with `stopped: ...`; `applied` lists what was written before it.
- `GET /api/kbcode/docs` -> `{ dts, markdown, examples: [{ name, code }] }` (MCP: `get_kb_code_docs`).

Errors carry the script's line and column: `line 12: actuation 3.6 mm is above 3.4`. All problems are
reported at once. `console.log(...)` output comes back in `logs` with its line.

## The sandbox

A script runs in a worker thread (its own V8 isolate, at most 128 MB) inside a fresh `node:vm` context:
no `require`, `process`, timers, `fetch`, `import`, shared memory or WebAssembly; the `kb` API is frozen
and built inside the sandbox, so nothing from the host process is reachable through it. A script gets
1 second; an endless loop (also one in promises) is stopped and reported, and the worker is killed if it
does not answer. Only a JSON string comes back out of the sandbox, and it is checked again outside.

## Guide

### Keys

`kb.key('W')`, `kb.key(14)` (a slot) and the groups `kb.keys.all`, `typing` (letters, digits, punctuation
and arrows, like the web UI's Typing pick), `letters`, `digits`, `wasd`, `arrows`, `modifiers`, `mods`,
`nav`, `rows[0..4]`, `named('Q', 'E')`, `except('Space')`. Every key setter works on a group and returns
it, so calls chain; groups iterate (`for (const k of kb.keys.wasd)`) and have `forEach`, `map`, `filter`,
`some`, `every`, `at`, `except`, `and`. `kb.layout` is the key names per row.

Keys are physical: `kb.key('Caps')` is the Caps Lock key even after it was remapped (the MAX68HE's slots
are its matrix positions). Names are case-insensitive, with aliases (`Ctrl`, `Shift`, `Alt`, `Win` = the
left one, `Escape`, `Backspace`, `PageUp`, ...). The 68-key MAX68HE has no `` ` `` key (Esc sits there; Fn + Esc
types `` ` ``), no F1..F12, End or Ins: `` kb.key('`') `` is an error that says which key types it and how to remap
one (`` kb.key('Esc').remap('`') ``). As a value to type, `` '`' `` works everywhere.

### Switches (per profile)

`actuation(mm)` and `release(mm)` 0.1..3.4, `deadZone(mm)` 0..3.4, `rapidTrigger(true | false |
{ press, release, continuous })` with sensitivities 0.01..4 mm (`continuous` needs the open firmware), or
`switches({ ... })` with the driver's field names. Keys getting the same new values are written in one
bulk flash write each.

`switchType('wooting-lekker-l60-v2')` says which switch is in the keys (open firmware, feature
`switchTypes`; one setting for every profile): `'stock'`, `'stock-vendor-curve'`, `'gateron-jade-pro'`,
`'gateron-ks20-orange'`, `'wooting-lekker-l60-v2'`, or your own `{ fullMm, spanPct, shape, exponent }`.
The keyboard then turns that switch's magnet reading into its real travel, so `actuation(3.8)` on a
4.0 mm switch is 3.8 mm deep. At most three switch types besides stock at once; calibrate after fitting
new switches. `kb.keys.wasd.switchType('gateron-ks20-orange').actuation(1.2)`.

### What keys type

`remap(value, layer)` with a key value like the rest of the driver: `'A'`, `'Ctrl+C'`, `'VolumeUp'`,
`'MouseLeft'`, `'Macro2:toggle'`, `'Text3'`, `'MO1'`, `'Disabled'`, `'raw:00002a00'`. Layers: `'base'`
(default), `'fn'` (= `key.fn(value)`), `'fn2'`..`'fn4'` (`key.fn(value, 2)`), `'l1'`..`'l3'` or a mode name
(user layers: modes 1..3 each have one; modes 4..32 have none), and `{ layer: 'fn', os: 'mac' }` for another
OS's Fn layer.

Two ways to change a key inside a mode, which do different things:

| Script | What it writes | Check says |
|---|---|---|
| `kb.key('H').remap('Left', nav)` | the mode's **user layer** (a keymap entry; modes 1..3 only; a key value only) | `H on mode Nav's layer: Left` |
| `nav.remap('H', 'Left')` | a key action **rule** (`when('press').if({ mode: nav })`; any mode, any action) | `Key map H: In mode Nav, press: Left (until released)` |

Use the rule form unless you want the layer itself (the Remap page shows layers; rules take rule slots).

### Lighting and per-key colours

`kb.lighting.effect(name, opts)`, `.color(c)`, `.rainbow()`, `.speed(0..4)`, `.brightness(0..4)`,
`.direction(d)` (Wave, Flow, Spring, Neon, Loop), `.option(n)`. Effects by name: the stock ones and, on the
open firmware, its own (Droplet, Heatmap, Fire, Aurora, the pressure effects ...); one this firmware lacks
is an error. Colours: `'#ff4400'`, `'#f40'`, `'rgb(255, 68, 0)'`, `'hsl(16, 100%, 50%)'`, CSS names,
`[r, g, b]`, `kb.rgb()`, `kb.hsl()`.

Lighting layers (open firmware): `kb.lighting.layers([...])` stacks up to three more effects over the
effect, drawn on the keyboard, the first one is layer 2. Each one: `effect` (any effect the firmware draws,
e.g. `'Reactive'`, `'Ripple'`, `'Starlight'`, `'Per-key colour'`), `blend` (`'over'` covers what is under,
`'add'` adds light, `'multiply'` tints, `'max'` the brighter one), `opacity` 0..100, `keys` (`'all'`, key
names or `kb.keys` groups), `speed`, `brightness`, `color`, `rainbow`, `direction`, `on`. Layers you don't
list are switched off; `kb.lighting.layers([], { enabled: false })` keeps nothing on top.

```js
kb.lighting.effect('wave');
kb.lighting.layers([
  { effect: 'Reactive', blend: 'add', color: 'white' },                 // presses flash white over the wave
  { effect: 'Per-key colour', keys: kb.keys.wasd },                      // your per-key colours on WASD
]);
```

`key.color(c)` paints a stored picture (`kb.lighting.picture(n, { fill, show })`, picture 0 by default,
other keys get `fill`, black by default). The picture is shown as the lighting unless the script picks
another effect (then it is stored only, and a note says so). The keyboard can't read pictures back, so
a script with colours writes its picture on every apply.

### Advanced keys

`modTap(hold, tap, holdMs)`, `toggle(key?, { repeat })`, `snapTap(other)`, `dks({ keys, levels, gapMm })`
(multi-level, open firmware) or `dks({ firstPointMm, secondPointMm, bindings })` (stock 2-point), and
`plain()`. A key has one kind; switching kinds clears the old one first. modTap, toggle and DKS set the
key's base mapping themselves, so a base-layer remap on the same key is an error.

### Rules the keyboard runs (key action maps)

```js
kb.key('E').when('hold', 300).if({ held: ['Fn'] }).mode('press').do(kb.gamepad.button('B'));
```

- `when`: `'press'`, `'release'`, `'down'`/`'past'` + mm, `'up'`/`'above'` + mm, `'hold'` + ms, `'tap'` + ms.
- `if`: `{ held: [keys], notHeld: [keys], mode: 'Mouse' | [..], notMode: ... }`; several `.if()` calls add up.
  `notHeld` (keys that must be up, e.g. `.if({ mode: 'Tilde', notHeld: 'Fn' })`) needs key action engine 5;
  held + notHeld name at most 3 keys.
- `how` / `mode` (how the output acts, the driver's rule `mode`): `press`, `while`, `tap`, `toggle`, `release`.
  `.how('while')` and `.mode('while')` are the same; `.how` is the clearer name, since this is not a *mode*
  (`kb.mode('Mouse')`, an on / off state): "only in mode Mouse" is `.if({ mode: 'Mouse' })`.
- `do`: `kb.send('Ctrl+C')`, `kb.mouse.button('L')`, `kb.mouse.move('up', opts)`, `kb.mouse.scroll('down')`,
  `kb.mouse.jump(dx, dy)`, `kb.mouse.glide(dx, dy, ms)`, `kb.mouse.wheel(n)`, `kb.gamepad.button('A')`,
  `kb.gamepad.axis('LY-', 40)`, `kb.gamepad.axisDepth('RT', 0.5, 3)`, `mode.enter()` / `.leave()` /
  `.toggle()`, `kb.leaveAllModes()`, `kb.flash(color, times)`, `kb.type('text')`, or the driver's JSON (`{ key: 'Esc' }`).
- `kb.type('See you tomorrow!')` (key action engine 7): the keyboard types the text (at most 119 bytes UTF-8).
  Apply puts it in a text key: the one that already holds exactly that text, else a free one from 63 down;
  check says which (`type "See you tomorrow!" (into text key 63, free now)`, or `(Apply puts it in a free text
  key)` with no keyboard). `kb.type(3)` types text key 3. JSON: `{ text: '...' }`. On older firmware: `kb.text(0,
  '...')` and `remap('Text0')`.
- `kb.flash('magenta', 5)` (feature 'modeFlash'): the hold bar column (Home, Del, PgUp, PgDn, Right) flashes
  `times` times (1..15, default 3) in the colour (any colour form, default green). It fires once, with any
  trigger and `if`; it takes no `.mode()` (on the keyboard the rule's mode byte is the count). Black is an
  error: the keyboard reads 0, 0, 0 as "the default green". JSON: `{ flash: [255, 0, 255] | '#ff00ff' | true, times: 5 }`.
- Mouse move / scroll options: `start`, `max`, `rampMs`, `curve`, `power`; `shareSpeed` + `keepMs` (engine 3);
  `speedBy: 'time'` (default, the speed builds over `rampMs`), `'pressure'` (the speed follows how deep the key
  is: start speed at `pressFrom`, max at `pressTo` mm and deeper, nothing moves while shallower than `pressFrom`;
  0 <= from < to <= 4, 0.1 mm steps, default 0.5 -> 3.2) or `'both'` (the depth sets the top speed, the ramp
  builds up to it); pressure / both need engine 4:
  `kb.mouse.move('up', { speedBy: 'pressure', pressFrom: 0.5, pressTo: 3.2 })`.
- Modes: `const m = kb.mode('Mouse')` declares a mode name (it reuses the keyboard's mode of that name,
  else a free one): modes 1..3 before key action engine 6, 1..N from engine 6 (N as the keyboard reports, up
  to 32). `m.remap('H', 'Left')` = "in this mode, H acts as Left" (a rule; see "What keys type" for the layer form).
- Mode flash (feature 'modeFlash'): `kb.mode('Tilde', { flash, leaveFlash })` (or `kb.mode('Tilde', 2, { ... })`)
  sets how the keyboard shows the mode turning on / off: the hold bar column flashes 3 times when it turns
  on (`flash`, default green) and once when it turns off (`leaveFlash`, default dim white #404040; not red,
  the Esc hold bar already flashes red). Each is `true` (on, default colour), `false` (off) or a colour (on,
  that colour); both are on by default, and a `kb.mode` without options leaves them as they are. Black is an
  error (0, 0, 0 means the default on the keyboard). A firmware option per mode 1..3, saved on the keyboard.
- `key.actionMap({ press, gap, alsoType })` sets the map's own options.
- `kb.resetKeyActions()` removes the keyboard's other maps (otherwise they are kept).

These compile 1:1 to the driver's key action maps (`src/key-actions.js`, the same JSON the Key wizard and
the Blocks view write), with the same limits. Script loops and ifs run once, to generate rules; what the keyboard can't
test is an error that says why (no "or": make two rules; no depth as a condition: use `when('down', mm)`).

**Limits.** With a keyboard connected they come from its key action INFO; with none, check uses the documented
maximum and adds a note where a script needs more than the older limits (it can't know which keyboard you will
apply to; firmware features are not checked either):

| Limit | Before key action engine 6 | Engine 6+ | No keyboard |
|---|---|---|---|
| Modes | 3 | as the keyboard reports, up to 32 | 32 (note past 3) |
| Rule slots per key (mouse move / scroll take 2, 3 with speedBy pressure / both) | 6 | 6 per record, more records per key | no limit (note past 6) |
| Keys with maps / records | 16 | as reported | 16 |
| Different conditions | 15 | as reported | 255 (note past 15) |

### The rest

`kb.type(text)` (an action, see the rules above), `kb.profile(n)` (made active first; check then lists the per-profile parts as planned and compares them on
apply), `kb.macro(i, 'text' | { text | steps, repeat, delayMs })`, `kb.text(i, 'text')`, `kb.options({ antiMistouch,
rtStability, wasdSwap })` (the OS mode has no setter in the driver: `os` other than 'win' is an error),
`kb.pollingRate(hz)`, `kb.firmwareOptions({ ... })`, `kb.textTyping('block')`, `kb.holdBar({ on, color, escColor })`,
`kb.onboard({ settingsMode, numLockIndicator, modesColor, ... })`,
`kb.mode(name, { flash, leaveFlash })`, `kb.gamepad.settings({ ... })`,
`key.bindGamepad('ly-')` / `kb.gamepad.bind(key, target)`, `kb.sequence(text)` (played after the writes, on apply
only), and `kb.firmware.has('feature')` to branch on what the keyboard has.

## Curves (kb.curve)

One shape for every place where a number becomes another: key depth to speed, brightness, colour or a
stick, time to a ramp. `kb.curve(shape, p?)` with `.from(a, b)` (the input range), `.range(a, b)` (the
output range) and `.invert()`; each returns a new curve.

| Shape | | Stored |
|---|---|---|
| `'linear'`, `'smooth'` (smoothstep), `'sqrt'` | | 1 B |
| `'easeIn'`, `'easeOut'`, `'easeInOut'` | p = power 0.1..25.5, default 2 | 1 B (+1 with p) |
| `'power'` | p required: `kb.curve('power', 2.2)` | 2 B |
| `'steps'` | p = levels 2..255 (0 .. 1) | 2 B |
| `{ points: [[0, 0], [0.5, 0.2], [1, 1]] }` | 2..16 points, x / y 0..1 | 2 B + 2 B a point |

Ranges add 1..5 B a number. Where it is taken:

```js
// mouse keys by pressure: 100 -> 1500 px/s from 0.5 to 3 mm, along t^2.2
kb.key('W').when('press').do(kb.mouse.move('up', { curve: kb.curve('power', 2.2).from(0.5, 3).range(100, 1500), speedBy: 'pressure' }));
kb.gamepad.settings({ curve: kb.curve({ points: [[0, 0], [0.3, 0.1], [0.7, 0.8], [1, 1]] }).from(0.2, 3.2) });
kb.key('E').when('down', 1).do(kb.gamepad.axisDepth('LT', kb.curve('linear').from(0.5, 3.5)));
// on the keyboard (script VM 5): every shape, the curve stored in the program's constant pool
kb.onKeyboard(({ on, led, depth, curve }) => {
  on('down', 'Q', 10, (k) => { led(k, curve('glow', depth(k)) << 16); });   // deeper = redder
}, { curves: { glow: kb.curve('easeIn').from(0, 350).range(0, 255) } });
```

- Every place runs the shared curve on the keyboard (curve.c); what its stored option can't hold is refused
  with the reason. Mouse keys: every shape but points (linear, ease*, smooth, sqrt, power, steps, `.invert()`);
  `.range` = start / max, `.from` = pressFrom / pressTo mm (speedBy pressure / both) or `(0, rampMs)`. A sequence
  move `{ event: 'move', ..., curve }`: every shape, points as 4. Gamepad settings: linear, smooth, sqrt
  (= aggressive), 4 points (= custom); `.from` = dead zone / full mm. Axis from depth: linear `.from(mm, mm)`
  (its shape is the gamepad settings' curve). sqrt / steps / invert / a power outside 0.3..8 need the
  curve-rewire firmware (older firmware refuses the upload).
- Inside `kb.onKeyboard`: `curve('name', x)` or a plain shape with constant ranges,
  `curve('easeIn', depth(k), 0, 350, 0, 255)`. Integer in, integer out (Q15 inside, bit-exact with the PC).
- Preview: MCP `preview_curve`, `POST /api/curve/preview { curve: "kb.curve('sqrt').range(0, 100)", samples }`
  (read only) -> the samples, the 0..1 shape and the stored bytes.

## Examples

These are in `src/kbcode-examples.js` too (served by the docs route; the tests compile each one).

### Fast typing keys, snap tap on A / D, a lit WASD (gaming)

```js
// every typing key: shallow actuation and rapid trigger
for (const k of kb.keys.typing) k.actuation(1.2).rapidTrigger({ press: 0.15, release: 0.15 });
// strafing: pressing A lets go of D and the other way round
kb.key('A').snapTap('D');
// WASD cyan, everything else dim blue, shown as the lighting
kb.lighting.picture(0, { fill: '#000020' }).brightness(4);
kb.keys.wasd.forEach((k) => k.color('cyan'));
```

### A colour per row (per-key picture), computed in a loop (rainbow-rows)

```js
kb.keys.rows.forEach((row, i) => {
  row.color(kb.hsl(i * 60, 100, 50));
});
kb.lighting.effect('picture').brightness(3);
```

### Mouse mode (the tests/fixtures/ka-mouse-mode.json example as code) (mouse-mode)

```js
// Fn + Ctrl + M held 3 s turns mouse mode on. In it the arrows move the pointer
// (sharing their speed), Right Shift / PgDn click, Esc leaves.
const mouse = kb.mode('Mouse');
kb.key('M').when('hold', 3000).if({ held: ['Fn', 'LCtrl'] }).do(mouse.enter());
kb.key('RShift').when('press').if({ mode: mouse }).do(kb.mouse.button('L'));
kb.key('PgDn').when('press').if({ mode: mouse }).do(kb.mouse.button('R'));
for (const dir of ['Up', 'Down', 'Left', 'Right']) {
  kb.key(dir).when('press').mode('while').if({ mode: mouse })
    .do(kb.mouse.move(dir.toLowerCase(), { shareSpeed: true, keepMs: 150 }));
}
kb.key('Esc').when('press').if({ mode: mouse }).do(mouse.leave());
```

### Analog walk / run and tap / hold on the on-board engine (walk-run)

```js
// W: a light press walks (left stick 40 % up), past 2.5 mm runs (100 %)
kb.key('W').when('press').do(kb.gamepad.axis('LY-', 40));
kb.key('W').when('down', 2.5).do(kb.gamepad.axis('LY-', 100));
// E: a quick tap is A, holding it 300 ms is B
kb.key('E').when('tap', 300).do(kb.gamepad.button('A'));
kb.key('E').when('hold', 300).do(kb.gamepad.button('B'));
// C: a deep press toggles crouch (Left Ctrl stays down until the next deep press)
kb.key('C').when('down', 2.5).mode('toggle').do(kb.send('LCtrl'));
```

### A Nav mode: Fn + N toggles it, H J K L act as arrows inside it; Caps as mod-tap (nav-layer)

```js
const nav = kb.mode('Nav');
kb.key('N').when('press').if({ held: ['Fn'] }).do(nav.toggle());   // N alone still types N
const arrows = { H: 'Left', J: 'Down', K: 'Up', L: 'Right' };
for (const [key, arrow] of Object.entries(arrows)) nav.remap(key, arrow);
// Caps on its own: a tap is Esc, holding it is Left Ctrl
kb.key('Caps').modTap('LCtrl', 'Esc', 200);
```

### A Tilde mode the keyboard shows: the hold bar column flashes when it turns on / off; kb.flash (mode-flash)

```js
// Fn + Ctrl + B toggles a Tilde mode; in it Esc types `.
// The hold bar column (Home .. Right) flashes 3 times cyan when the mode turns on,
// once in the default dim white when it turns off (needs feature 'modeFlash').
const tilde = kb.mode('Tilde', { flash: 'cyan', leaveFlash: true });
kb.key('B').when('press').if({ held: ['Fn', 'LCtrl'] }).do(tilde.toggle());
tilde.remap('Esc', '`');
// Fn + P: 5 magenta flashes, to see that the keyboard's rules run
kb.key('P').when('press').if({ held: ['Fn'] }).do(kb.flash('magenta', 5));
```

### Text keys, a macro and the Fn layer (texts-macros)

```js
kb.text(0, 'Best regards,\nIvo');
kb.key('E').fn('Text0');             // Fn + E types the text
kb.macro(1, { text: 'git status', delayMs: 10 });
kb.key('G').fn('Macro1');            // Fn + G plays macro 1
kb.key('Home').fn('End');            // Fn + Home = End
kb.key('PgUp').fn('VolumeUp');
kb.key('PgDn').fn('VolumeDown');
```

### Options, firmware options and lighting (settings)

```js
kb.pollingRate(8000);
kb.options({ antiMistouch: false, rtStability: 0 });
kb.firmwareOptions({ capsIndicator: true, capsColor: 'orange', idleMinutes: 10 });
kb.textTyping('block');
kb.lighting.effect('wave', { direction: 'left', speed: 3 }).color('rgb(255, 0, 128)').brightness(4);
```

`kb.holdBar({ on: true, color: 'cyan' })` sets the hold progress bar (feature 'holdBar'): while a key action
HOLD rule builds up, Home, Del, PgUp, PgDn and Right fill over its hold time and flash 3 times when it fires.
Default on, green. `escColor` is its colour while an Esc hold drives it (Fn+Esc 2 s leave-all-modes, a
HOLD rule on Esc), default red. A firmware option, saved on the keyboard.

`kb.onboard({ numLockIndicator: true, modesColor: 'teal', timeoutS: 60 })` changes the on-board settings and
indicator block (feature 'indicators', the schema block "onboard"): `settingsMode` (Fn+Enter opens the
on-board settings mode, feature 'onboardSettings'), `timeoutS` 10..120, `learnPercent` 30..95, `chatterMs`
5..60 (key tester, feature 'keyTester'), the indicators `modesIndicator`, `profileIndicator`,
`numLockIndicator`, `faultIndicator` with their `...Color`, and the settings mode's `selectColor`,
`barColor`, `okColor`, `errorColor`. Each value is checked by the block's own field rules; only the fields
that differ are written. The call is generated: every settings block the schema marks `"generate": true` gets
`kb.<blockId>({ ... })` the same way, and a feature folder can add its own (`kbcode.calls` in
`src/features/<id>/index.js`; the registry's `kbcodeCalls()`).

`kb.gamepadMode({ output: 'xinput' })` sets the USB gamepad mode (feature 'xinput', the gamepad folder's own
call): `'hid'` is the DirectInput gamepad that works on every device (the default), `'xinput'` an Xbox 360
controller that every Windows PC game sees with Windows' own driver (not Linux, Android or consoles),
`'off'` no gamepad on USB at all. Stored on the keyboard; a change reconnects the keyboard (about 2 s).
Fn+Ctrl+X on the keyboard cycles the gamepad off -> on (hid) -> on (xinput) -> off and saves it; the arrows
show it (blue hid, green xinput, a short red flash for off). Older firmware only switches hid / xinput.

`kb.mode('Tilde', { flash: 'cyan', leaveFlash: false })` sets the same column's mode flash (feature
'modeFlash'): 3 flashes when the mode turns on, 1 when it turns off, per mode; it shows with the hold bar
switched off too. The plan carries it as `fwOptions.modeFlash: [{ mode, enter?, enterColor?, leave?,
leaveColor? }]` (only what the script sets); check lists and apply writes only the fields that differ, and
the driver keeps every other option byte as the keyboard has it (read, change, write). Firmware older than
it (24 option bytes) or built without it: an error, nothing is written.

The mouse-mode example is `tests/fixtures/ka-mouse-mode.json` as code: it compiles to exactly that
file's `{ modes, maps }`, and applying it writes the same records, conditions and mode names (a test checks
both).

## Code that runs on the keyboard (kb.onKeyboard)

Everything above runs once, on the PC, to describe the keyboard. `kb.onKeyboard(fn)` is different: `fn` runs
**on the keyboard**, while you type, with no PC program: loops, ifs, variables, timers and live key depth. Its
source is compiled to the open firmware's script VM (feature "script"), so it is a restricted JavaScript:

- integers only (int32): depths are mm*100 (`depth('Space') > 200` = deeper than 2 mm), `/` divides
  whole numbers (7 / 2 = 3); a float is an error ("use mm*100 integers");
- `let` / `const`, arrays of integers, `if`, `while`, `for`, `for-of`, functions declared at the top
  (no recursion), `?:`, `&&`, `||`; no objects, strings (except names), closures, async or `switch`;
- the code can't see the script's other variables, and `kb` is not there: it calls the keyboard functions
  (`KeyboardApi` in `kb.d.ts`): `depth`, `pressed`, `held`, `now`, `modeOn`, `tap`, `press`, `release`,
  `mouseMove`, `mouseButton`, `wheel`, `padButton`, `padAxis`, `setMode`, `led`, `ledAll`, `hsv`, `rgb`,
  `timer`, `mute`, `playSequence`, ...;
- top-level code runs once when the script starts; `on('press' | 'release' | 'down' | 'up' | 'hold' |
  'timer', key, [mm*100 | ms], fn)` and `every(ms, fn)` register handlers.

Safety: the keyboard checks the program before it runs it, gives a script a fixed amount of memory and
at most 200 instructions per scan pass, and stops a handler that runs more than 20,000 (an endless
loop). Any fault stops the script, lets go of its keys and clears its LEDs; typing is never affected.
`check` shows the program's size against the 2032 bytes the keyboard holds and compares it with the
keyboard's; `apply` uploads it (it stays after a replug, but a firmware update erases it).
`kb.onKeyboard(null)` removes it. Design, bytecode and protocol: [SCRIPT-VM.md](SCRIPT-VM.md).

**Maths** (script VM 6 firmware): `sin`, `cos`, `pow`, `sqrt`, `exp2`, `log2`, `atan2`, integers in and out,
the same numbers as the PC works out. An angle is in 65536ths of a turn (16384 = 90 degrees, it wraps);
`sin` / `cos` / `pow` give x 32768 (32768 = 1.0); `exp2` takes and `log2` gives x 65536.

| Call | Gives | Example |
|---|---|---|
| `sin(a)`, `cos(a)` | -32768..32768 | `sin(16384)` = 32768 |
| `pow(t, p)` | t^(p / 100), t 0..32768 | `pow(16384, 200)` = 8192 (0.5^2) |
| `sqrt(v)` (or `Math.sqrt`) | floor of the root, 0 below 0 | `sqrt(1000000)` = 1000 |
| `exp2(x)` | 2^(x / 65536) rounded | `exp2(10 * 65536)` = 1024 |
| `log2(v)` | log2(v) x 65536, v >= 1 | `log2(1024)` = 655360 |
| `atan2(y, x)` | the angle of (x, y), 0..65535 | `atan2(1, 0)` = 16384 |

A breathing LED: `every(20, () => led('Esc', hsv(200, 255, min(255, (sin(now() * 16) + 32768) >> 8))))` (one breath
every 4 s). With constant arguments the result is worked out on the PC, so that also runs on older firmware;
otherwise `apply` asks for a firmware with VM 6. `Math.sin` and the like are floats and refused.

### WASD pulse red while Space is deeper than 2 mm, faster the deeper (kb-pulse)

```js
kb.onKeyboard(({ every, depth, led, ledOff, hsv }) => {
  const wasd = [key('W'), key('A'), key('S'), key('D')];
  let phase = 0;
  every(20, () => {
    const d = depth('Space');                  // mm*100: 200 = 2 mm
    if (d <= 200) {
      for (const k of wasd) ledOff(k);         // the lighting effect shows again
      phase = 0;
      return;
    }
    phase = (phase + (d - 180) / 4) % 512;     // deeper = bigger steps = faster
    const v = phase < 256 ? phase : 511 - phase;
    for (const k of wasd) led(k, hsv(0, 255, v));
  });
});
```

### 10 presses of Q within 1 s flash the board (kb-count)

```js
kb.onKeyboard(({ on, now, ledAll, ledClear, timer }) => {
  const times = new Array(10);                 // when the last 10 presses were
  let i = 0;
  on('press', 'Q', () => {
    const t = now();
    const tenAgo = times[i];                   // the press 10 presses ago (0: none yet)
    times[i] = t;
    i = (i + 1) % 10;
    if (tenAgo && t - tenAgo <= 1000) {
      ledAll('white');
      timer(0, 150);                           // on('timer', 0) clears it again
    }
  });
  on('timer', 0, () => ledClear());
});
```

### J and K tapped within 200 ms toggle the Nav mode (kb-chord)

```js
const nav = kb.mode('Nav');
for (const [k, arrow] of Object.entries({ H: 'Left', J: 'Down', K: 'Up', L: 'Right' })) nav.remap(k, arrow);
kb.onKeyboard(({ on, every, now, setMode, modeOn, led, ledOff }) => {
  let lastJ = -1000, lastK = -1000;
  function flip() {
    setMode('Nav', 'toggle');
    lastJ = -1000;
    lastK = -1000;
  }
  on('press', 'J', () => { lastJ = now(); if (lastJ - lastK <= 200) flip(); });
  on('press', 'K', () => { lastK = now(); if (lastK - lastJ <= 200) flip(); });
  every(50, () => { if (modeOn('Nav')) led('N', 'cyan'); else ledOff('N'); });
});
```

### Every key's colour follows its depth, blue at the top, red at the bottom (kb-depth-colors)

```js
kb.onKeyboard(({ every, depth, led, ledOff, hsv }) => {
  every(30, () => {
    for (let k = 0; k < 90; k++) {             // every slot of the MAX68HE (no key / LED: nothing)
      const d = depth(k);                      // 0..350 (3.5 mm)
      if (d > 10) led(k, hsv(240 - d * 240 / 350, 255, 255));
      else ledOff(k);
    }
  });
});
```

### Hold Caps Lock, I J K L move the mouse by pressure, U / O click (kb-caps-mouse)

```js
kb.onKeyboard(({ every, pressed, depth, mute, mouseMove, mouseButton }) => {
  const keys = [key('I'), key('J'), key('K'), key('L'), key('U'), key('O')];
  let active = 0;
  mute('Caps');                                // Caps Lock never types, the script reads it
  function speed(k) { return depth(k) / 40; }  // pixels per 10 ms, up to ~8 at full depth
  every(10, () => {
    const caps = pressed('Caps');
    if (caps !== active) {                     // I J K L U O type again when Caps is up
      active = caps;
      for (const k of keys) mute(k, caps);
    }
    mouseButton('left', caps && pressed('U'));
    mouseButton('right', caps && pressed('O'));
    if (caps) mouseMove(speed(key('L')) - speed(key('J')), speed(key('K')) - speed(key('I')));
  });
});
```
## The plan

`check` returns the plan, plain JSON with the driver's vocabulary, only the parts the script names:

```js
{ format: 'kbcode-plan', version: 1, model: 'max68he',
  profile, switches: [{ key, slot, actuation, rapidTrigger, rtPress, ... }],
  remap: [{ layer, os?, slot, key, value, bytes }], macros: [{ index, repeat, steps, text? }], texts: [{ index, text }],
  advanced: [{ slot, key, kind: 'modtap' | 'toggle' | 'snap' | 'dks' | 'plain', ... }],
  lighting: { mode, speed, brightness, option, r, g, b, rainbow, presetColour }, picture: { index, colors: { slot: '#rrggbb' }, fill, show },
  options, pollingRateHz, fwOptions (modeFlash: [{ mode, enter?, enterColor?, leave?, leaveColor? }]), gamepad: { settings, bindings: [{ key, slot, target }] },
  keyActions: { modes: [{ id, name }], maps: [{ key, press?, gap?, alsoType?, rules }], replace? },
  sequence: { text, stopOnKey, steps, ms },
  script: { bytes, size, max, vars, maxVars, crc, handlers, globals } | { clear: true } }
```

Apply maps each part onto the existing driver calls: `setProfile`, `setKey` / `setFnLayerKey` /
`setLayerKey`, `setMacro`, `setText`, `setAllSwitches`, `clearAdvanced` / `setModTap` / `setToggle` /
`setSnap` / `setDks` / `setDksLevels`, `setPicture`, `setLighting`, `showPicture`, `setOptions`,
`setReportRate`, `setFirmwareOptions`, `setBoardGamepad`, `setKeyActionsBatch`, `playSequence`.

## How it is built

- `src/kbcode-api.js`: the `kb` object, run inside the sandbox from its source text; records operations
  with their line numbers.
- `src/kbcode-core.js`: pure (no Node-only APIs): layouts, colours, effects, plan building and validation
  (with `limits.js`, `keys.js`, `protocol.js`, `key-actions.js`, `key-modes.js`, `sequence.js`), and the diff.
  The browser-only web version can reuse it once it has a sandbox runner of its own (a worker); today the
  kbcode routes there answer that no sandbox is available.
- `src/kbcode-sandbox.js`: the worker that runs a script (`node:vm` inside a worker thread).
- `src/kbscript-parse.js`, `src/kbscript.js`, `src/kbscript-vm.js`: kb.onKeyboard's parser, compiler and the
  reference VM (the firmware's twin); `src/custom-script.js`: upload (0xED). Tests: `tests/kbscript.test.js`.
- `src/kbcode.js`: starts that worker (`runScript`), reads the keyboard, check and apply.
- `src/web/kbcode-routes.js`, `src/mcp-kbcode.js`, `src/cli.js` (`kbcode`): the three front ends.
- `docs/kb.d.ts`: the API declaration. Tests: `tests/kbcode.test.js`.

## Known limits

- Per-key pictures can't be read back, so they are always rewritten; odd macros on the stock firmware too.
- The OS mode (win / mac) has no setter in the driver.
- Each check or apply starts a worker for the script (some tens of ms).
- The web version (browser only) has no sandbox runner yet, so its kbcode routes answer with that error.
