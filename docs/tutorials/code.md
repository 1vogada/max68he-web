# Tutorial: configure your MAX68HE with code (kbcode)

kbcode is plain JavaScript that **describes** how your keyboard should be: switch depths, colours,
remaps, and rules the keyboard runs on its own. You write a few lines, press **Check** to see what
would change, then **Apply** to write it.

Where you can run it:

| Where | Check (safe, writes nothing) | Apply (writes) |
|---|---|---|
| Web UI | Key wizard -> **Code** tab -> **Check** (Ctrl+Enter) | **Apply to the keyboard** |
| CLI | `node src/cli.js kbcode my.js` | `node src/cli.js kbcode my.js --apply` |
| MCP (for AIs) | `run_kb_code { code }` | `run_kb_code { code, apply: true }` |

Every code block in this tutorial is checked by the test suite, so you can paste any of them into the
Code tab as they are.

## 1. The golden rule: Check first

- **Check never writes.** It runs your script, checks every value against the keyboard's limits and
  lists every change in plain words. With no keyboard plugged in it still checks, lists what *would* be
  written, and says nothing was compared.
- **Apply writes only what differs.** It refuses while there is any error. If a setting already
  matches, it is skipped; if nothing differs, nothing is written.
- **What your script doesn't mention stays as it is.** A script about WASD leaves every other key,
  the lighting and your rules alone.

In the Code tab, **Apply to the keyboard** stays greyed out until a Check of the *current* script
passes with at least one change. Edit the script and you have to Check again.

## 2. Your first script

Shallow actuation and rapid trigger on WASD:

```js
// WASD: actuate at 1 mm, rapid trigger with 0.1 mm sensitivity
kb.keys.wasd.actuation(1.0).rapidTrigger({ press: 0.1, release: 0.1 });
```

Press **Check**. The result reads like this (with no keyboard you also get a note that nothing was
compared):

```text
What would change (1)
- W, A, S, D: actuation 1.00 mm, rapidTrigger press 0.10 mm, rapidTrigger release 0.10 mm, rapid trigger on
```

With the keyboard connected each value also shows what it was, e.g. `(was 2.00 mm)`. If the
list says what you meant, press **Apply to the keyboard** and confirm. Run Check again afterwards:
it now says nothing would change. That is a quick way to confirm the write landed.

A script runs top to bottom, and **later calls win**:

```js
kb.keys.all.actuation(2.0);   // every key at 2 mm...
kb.key('W').actuation(1.0);   // ...except W, at 1 mm
```

## 3. Keys and groups

A key is named as printed on the board (case doesn't matter): `kb.key('W')`, `kb.key('Space')`,
`kb.key('LShift')`, `kb.key('Up')`. Aliases work too: `Ctrl`, `Shift`, `Alt` and `Win`
are the left ones, plus `Escape`, `Backspace`, `PageUp` and so on. A number is a **slot**, the key's
position in the switch matrix: `kb.key(14)` is W.

Names are physical: `kb.key('Caps')` is still the Caps Lock key after you remap it to something else.
The 68-key board has no backtick key of its own (Esc sits there, and Fn + Esc types `` ` ``), so
`` kb.key('`') `` is an error that tells you so. As a value to type it is `` '`' ``: to make a key type it,
remap that key, e.g. `` kb.key('Esc').remap('`') ``.

Ready-made groups:

| Group | Keys |
|---|---|
| `kb.keys.all` | every key |
| `kb.keys.typing` | letters, digits, punctuation and arrows |
| `kb.keys.letters`, `kb.keys.digits` | what they say |
| `kb.keys.wasd`, `kb.keys.arrows` | W A S D; Up Down Left Right |
| `kb.keys.modifiers` | LCtrl, LShift, LAlt, LWin, RAlt, RCtrl, RShift |
| `kb.keys.nav` | Home, Del, PgUp, PgDn |
| `kb.keys.rows[0]` .. `rows[4]` | top row (Esc 1 2 ...) to bottom row (LCtrl ...) |
| `kb.keys.named('Q', 'E')`, `kb.keys.except('Space')` | build your own |

Every setter works on a whole group and returns it, so calls chain. Groups also loop like arrays:

```js
// a group from names, minus one key, plus another
kb.keys.letters.except('W', 'A', 'S', 'D').and('Space').actuation(1.8);

// for...of gives one key at a time
for (const k of kb.keys.digits) k.actuation(1.5);

// console.log output shows up under the result, with its line number
console.log(kb.keys.wasd.names, kb.keys.wasd.slots);   // ["W","A","S","D"] [14,9,15,21]
```

Since a script is just JavaScript, compute things freely:

```js
// deeper actuation the further down the board a row is
kb.keys.rows.forEach((row, i) => row.actuation(1.0 + i * 0.4));
```

## 4. Switches

Distances are millimetres; a key travels about 3.5 mm.

| Call | Range | What it does |
|---|---|---|
| `actuation(mm)` | 0.1..3.4 | how deep the key must go to press |
| `release(mm)` | 0.1..3.4 | where it lets go (when rapid trigger is off) |
| `deadZone(mm)` | 0..3.4 | ignore the bottom of the travel |
| `rapidTrigger(true / false / { press, release, continuous })` | 0.01..4 | press / release again after this much movement |

```js
// a light, fast gaming cluster
kb.keys.wasd.actuation(0.8).rapidTrigger({ press: 0.05, release: 0.08 });

// a heavier Space with a bottom dead zone, rapid trigger off
kb.key('Space').actuation(2.0).release(1.6).deadZone(0.3).rapidTrigger(false);

// or everything in one call, with the driver's field names
kb.key('LShift').switches({ actuation: 1.5, rapidTrigger: true, rtPress: 0.2, rtRelease: 0.2 });
```

`continuous: true` (open firmware) keeps rapid trigger armed until the key is fully up.

## 5. Colours and lighting

Any colour form works anywhere a colour is asked for: `'#ff4400'`, `'#f40'`, `'rgb(255, 68, 0)'`,
`'hsl(16, 100%, 50%)'`, CSS names like `'orange'` or `'rebeccapurple'`, `[255, 68, 0]`, or the
helpers `kb.rgb(255, 68, 0)` and `kb.hsl(16, 100, 50)`.

An effect for the whole board (speed and brightness go 0..4):

```js
kb.lighting.effect('breathing').color('hsl(200, 100%, 50%)').speed(2).brightness(4);
```

```js
kb.lighting.effect('wave', { direction: 'left', speed: 3 }).rainbow();
```

Effect names ignore case and spaces. Besides the stock ones (Static, Breathing, Wave, Ripple, Neon, ...)
the open firmware adds its own (Droplet, Heatmap, Fire, Aurora, Key depth, ...). A name your firmware
doesn't have is an error that lists the ones it does.

**Per-key colours** paint a stored picture. Keys you don't colour get the picture's `fill`:

```js
kb.lighting.picture(0, { fill: '#000020' }).brightness(4);   // everything dim blue
kb.keys.wasd.color('cyan');                                  // WASD bright cyan
kb.keys.arrows.color(kb.rgb(255, 120, 0));                   // arrows orange
```

```js
// a rainbow, one hue per row
kb.keys.rows.forEach((row, i) => row.color(kb.hsl(i * 60, 100, 50)));
```

The picture becomes the lighting unless the script also picks another effect. The keyboard can't read
pictures back, so a script with colours writes its picture on every Apply (Check says so).

## 6. Remaps, the Fn layer and layers

`remap(value)` changes what a key types; `fn(value)` changes what Fn + key does:

```js
kb.key('Caps').remap('Esc');          // Caps Lock types Esc
kb.key('RAlt').remap('Ctrl+C');       // a chord, modifier first
kb.key('PgUp').fn('VolumeUp');        // Fn + PgUp
kb.key('PgDn').fn('VolumeDown');
kb.key('Home').fn('Mute');
```

Values: a key (`'A'`, `'F13'`, `'LShift'`), a chord (`'Ctrl+Shift+Esc'`), a function (`'VolumeUp'`,
`'PlayPause'`, `'MouseLeft'`, `'LockScreen'`, `'Disabled'`, ...), a macro (`'Macro2'`) or a text key
(`'Text0'`). The full list is in `kb.d.ts` under `KeyValue`.

A text key types a whole string, a macro plays keystrokes:

```js
kb.text(0, 'Best regards,\nIvo');      // text keys 0..63 (open firmware)
kb.key('E').fn('Text0');               // Fn + E types it
kb.macro(1, { text: 'git status', delayMs: 10 });
kb.key('G').fn('Macro1');              // Fn + G plays macro 1
```

**Advanced keys** (one kind per key):

```js
kb.key('Caps').modTap('LCtrl', 'Esc', 200);   // tap = Esc, hold 200 ms = Left Ctrl
kb.key('A').snapTap('D');                     // pressing A lets go of D, and back
kb.key('C').toggle('LCtrl');                  // one press holds Ctrl down, the next lets go
kb.key('V').plain();                          // back to a normal key
```

modTap, toggle and DKS set the key's base mapping themselves, so don't also `remap()` that key on the
base layer (Check tells you if you do).

**Layers.** Besides `'base'` and `'fn'`, there are user layers: modes 1..3 each have one (next section).
Remap a key on a mode's layer by naming the mode (Check says `H on mode Nav's layer: Left`):

```js
const nav = kb.mode('Nav');
kb.key('H').remap('Left', nav);
kb.key('J').remap('Down', nav);
kb.key('K').remap('Up', nav);
kb.key('L').remap('Right', nav);
```

Mind the order of the words: `kb.key('H').remap('Left', nav)` writes the *layer*, while
`nav.remap('H', 'Left')` (section 7) makes a *rule* that does the same while the mode is on. Rules work for
any mode and any action; layers only for modes 1..3 and key values. Pick one per key.

## 7. Rules that run on the keyboard

This is the fun part. A rule is **when** something happens to a key, **if** a condition holds,
**do** an action, and it runs on the keyboard itself: no app needed once it's applied.

```js
// Fn + Q held for half a second: Ctrl+Shift+Esc (the task manager)
kb.key('Q').when('hold', 500).if({ held: 'Fn' }).do(kb.send('Ctrl+Shift+Esc'));
```

Your script's loops and ifs run **once**, on Check / Apply, to *build* the rules. They are not
callbacks: you can't put JavaScript inside a rule.

**when** (the trigger):

| Trigger | Fires when |
|---|---|
| `'press'` / `'release'` | the key goes down / comes all the way back up |
| `'down', mm` (or `'past'`) | the key goes deeper than mm |
| `'up', mm` (or `'above'`) | it comes back above mm |
| `'hold', ms` | still down ms after the press |
| `'tap', ms` | let go within ms |

**if** (optional): `{ held: [...] }` keys that must be down (up to 3), `{ notHeld: [...] }` keys that must
be up, `{ mode: 'Name' }`, `{ notMode: 'Name' }`. Several `.if()` calls must all be true.

**how** (optional, how the output acts): `'press'` (on until the key is up), `'while'` (only while the
trigger holds), `'tap'` (once), `'toggle'` (flips on and off), `'release'`. Each action has a sensible
default, so you rarely need it. `.how('toggle')` and the older `.mode('toggle')` are the same thing; this is
**not** a *mode*: `kb.mode('Name')` declares a mode (below), and "only in that mode" is `.if({ mode: 'Name' })`.

```js
// analog walk / run: a light press on W is 40 % stick, past 2.5 mm is 100 %
kb.key('W').when('press').do(kb.gamepad.axis('LY-', 40));
kb.key('W').when('down', 2.5).do(kb.gamepad.axis('LY-', 100));

// tap E for A, hold it for B
kb.key('E').when('tap', 300).do(kb.gamepad.button('A'));
kb.key('E').when('hold', 300).do(kb.gamepad.button('B'));

// a deep press on C toggles crouch: Left Ctrl stays down until the next deep press
kb.key('C').when('down', 2.5).how('toggle').do(kb.send('LCtrl'));
```

### Modes

A mode is an on / off state the keyboard remembers. Declare it with `kb.mode('Name')`, switch it
with `.enter()`, `.leave()`, `.toggle()`, and test it in `.if({ mode })`. A keyboard has 3 modes before key
action engine 6 and up to 32 from engine 6 (as many as it reports; Check tells you). `m.remap(key, action)` is
the short form of the rule "in this mode, this key does that" (Check: `Key map H: In mode Nav, press: Left`):

```js
const nav = kb.mode('Nav', { flash: 'cyan' });   // the Home..Right column flashes cyan when it turns on
kb.key('N').when('press').if({ held: 'Fn' }).do(nav.toggle());
nav.remap('H', 'Left').remap('J', 'Down').remap('K', 'Up').remap('L', 'Right');
kb.key('Esc').when('press').if({ mode: nav }).do(nav.leave());
```

Stuck in a mode? **Fn + Esc held 2 seconds leaves every mode**, whatever your rules say.

### Mouse keys

```js
const mouse = kb.mode('Mouse');
kb.key('M').when('hold', 1000).if({ held: ['Fn', 'LCtrl'] }).do(mouse.enter());
for (const dir of ['Up', 'Down', 'Left', 'Right']) {
  kb.key(dir).when('press').if({ mode: mouse })
    .do(kb.mouse.move(dir.toLowerCase(), { start: 100, max: 1200, rampMs: 800, shareSpeed: true }));
}
kb.key('RShift').when('press').if({ mode: mouse }).do(kb.mouse.button('L'));
kb.key('PgDn').when('press').if({ mode: mouse }).do(kb.mouse.button('R'));
kb.key('Esc').when('press').if({ mode: mouse }).do(mouse.leave());
```

The pointer speeds up from `start` to `max` px/s over `rampMs`. **Speed by pressure** makes the depth
set the speed instead (a magnetic keyboard's party trick): nothing moves above `pressFrom`, full speed at
`pressTo` mm and deeper.

```js
const mouse = kb.mode('Mouse');
kb.key('Up').when('press').if({ mode: mouse })
  .do(kb.mouse.move('up', { speedBy: 'pressure', pressFrom: 0.5, pressTo: 3.2, max: 1500 }));
kb.key('Down').when('press').if({ mode: mouse })
  .do(kb.mouse.move('down', { speedBy: 'pressure', pressFrom: 0.5, pressTo: 3.2, max: 1500 }));
```

Other mouse actions: `kb.mouse.scroll('down')`, `kb.mouse.wheel(3)`, `kb.mouse.jump(dx, dy)` (once),
`kb.mouse.glide(dx, dy, ms)` (a smooth move, once).

### Typing a text from a rule

`kb.type('...')` makes a rule type a whole text (newer open firmware, key action engine 7; Check says so
on an older one):

```js
kb.key('S').when('hold', 600).if({ held: 'Fn' }).do(kb.type('See you tomorrow!'));
```

The keyboard keeps the text in a text key: Apply reuses the one that already holds exactly that text, else
takes a free one from 63 down. Check says which (`type "See you tomorrow!" (into text key 63, free now)`),
or that Apply picks a free one when no keyboard is connected. On older firmware, use a text key and a remap
instead (section 6).

### Other actions

`kb.send('Ctrl+C')` (or just the string `'Ctrl+C'`), `kb.gamepad.button('A')`, `kb.gamepad.axis(...)`,
`kb.leaveAllModes()`, and `kb.flash('magenta', 5)` to flash the Home..Right column (handy to see that a
rule fired):

```js
kb.key('P').when('press').if({ held: 'Fn' }).do(kb.flash('magenta', 5));
```

### Limits (Check reports them)

- **6 rule slots per key**; a mouse move or scroll takes 2, 3 with `speedBy: 'pressure'`.
- **16 keys** with rules, **15 different conditions** across all of them, **3 modes**.
- Key action engine 6+ raises these (up to **32 modes**, more rules per key) to what the keyboard reports.
  With the keyboard connected Check uses its own numbers; without one it allows the most and adds a note
  where your script needs more than the limits above.
- **No "or"** in `.if()`: make two rules. **No depth in `.if()`**: use `when('down', mm)`.
- **A key you give rules to gets exactly the rules in your script.** Its old rules are replaced (Check
  says "replaces its map"), so restate any you want to keep; the **From Blocks** button starts a script
  from what is on the keyboard. Keys your script doesn't give rules to keep theirs. `kb.resetKeyActions()`
  removes every other key's rules: leave it out unless that is really what you want.
- Some features need newer open firmware. With the keyboard connected, Check tells you; in a script you
  can branch with `kb.firmware.has('keyActions')` or `kb.firmware.engine`.

## 8. Reading errors

Errors carry the line and column, and **you get all of them at once**. In the Code tab, click
"Line N" to jump there. This script:

```text
kb.key('W').actuation(5);
kb.key('Foo').actuation(1);
```

gives:

```text
line 1: actuation 5 mm is above 3.4
line 2: no key named "Foo" on the MAX68HE (see kb.layout)
```

Common mistakes:

| You wrote | Check says | Fix |
|---|---|---|
| `kb.key('W').actuaton(1)` | `TypeError: kb.key(...).actuaton is not a function` | a typo: Ctrl+Space completes names |
| `.if({ mode: 'Game' })` with no `kb.mode('Game')` | `no mode named "Game" (declare it: kb.mode("Game"))` | declare the mode first |
| `modTap(...)` and `remap(...)` on Caps | `modTap sets the key's base mapping itself; drop its remap` | pick one |
| `kb.lighting.effect('nope')` | `unknown effect "nope" (Static, Breathing, ...)` | use a listed name |
| `.mode('toggle').do(kb.flash('red'))` | `a flash has no mode` | drop `.mode()` |
| `remap('Grave')` | `unknown key value "Grave" (names like ...)` | the backtick is `` '`' `` |
| `` kb.key('`') `` | `` the MAX68HE has no ` key (Esc sits there): Fn + Esc types ` ... `` | remap a key to it: `` kb.key('Esc').remap('`') `` |
| `.mode('Mouse')` on a rule | `.mode() is how the output acts (.how() is the same) ...` | `.if({ mode: 'Mouse' })` |
| four mouse moves on one key | `the rules take 8 of the key's 6 rule slots` | spread them over keys |

Nothing is written while any error remains, so a half-right script can't half-apply.

## 9. Putting it together: a gaming profile with a mouse mode

```js
// --- switches: fast WASD, everything else comfortable ---
kb.keys.typing.actuation(1.6);
kb.keys.wasd.actuation(0.8).rapidTrigger({ press: 0.08, release: 0.08 });
kb.key('A').snapTap('D');
kb.key('Space').actuation(1.2).rapidTrigger({ press: 0.15, release: 0.15 });

// --- lighting: WASD and arrows lit over a dim board ---
kb.lighting.picture(0, { fill: '#100018' }).brightness(4);
kb.keys.wasd.color('#00e0ff');
kb.keys.arrows.color('orange');

// --- Fn layer: media keys ---
kb.key('PgUp').fn('VolumeUp');
kb.key('PgDn').fn('VolumeDown');
kb.key('Home').fn('PlayPause');

// --- a mouse mode: Fn + Ctrl + M held 1 s; arrows move by pressure ---
const mouse = kb.mode('Mouse', { flash: 'orange', leaveFlash: true });
kb.key('M').when('hold', 1000).if({ held: ['Fn', 'LCtrl'] }).do(mouse.enter());
for (const dir of ['Up', 'Down', 'Left', 'Right']) {
  kb.key(dir).when('press').if({ mode: mouse })
    .do(kb.mouse.move(dir.toLowerCase(), { speedBy: 'pressure', pressFrom: 0.4, pressTo: 3.0, max: 1600 }));
}
kb.key('RShift').when('press').if({ mode: mouse }).do(kb.mouse.button('L'));
kb.key('RCtrl').when('press').if({ mode: mouse }).do(kb.mouse.button('R'));
kb.key('Del').when('press').if({ mode: mouse }).do(kb.mouse.wheel(3));
kb.key('Esc').when('press').if({ mode: mouse }).do(mouse.leave());
```

Check it, read the list (it is long the first time), Apply. Run Check again: only the per-key picture
is left (it is always written, see section 5).

## 10. Where to go next

- **The Code tab itself:** the **Examples…** list has ready scripts, **Docs** opens the `kb` reference
  next to the editor, Ctrl+Space completes names, Ctrl+S keeps your draft.
- [`docs/KBCODE.md`](../KBCODE.md): the full guide (DKS, gamepad, options, profiles, sequences,
  the plan format, the sandbox).
- [`docs/kb.d.ts`](../kb.d.ts): every name, typed and commented. When in doubt, it is the truth;
  an AI can write correct scripts from that file alone.
