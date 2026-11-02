# On-keyboard scripts: the script VM

kbcode's `kb.onKeyboard(fn)` runs code **on the keyboard**, while you type: loops, ifs, variables,
timers and live key depth, with no PC program. The function is not called on the PC: its source is
parsed and compiled (here, in `src/kbscript*.js`) to a small bytecode that the open firmware's VM
(`x68max-firmware/firmware/common/script.c`, feature `SCRIPT`, CAPS word 4 bit 0 `script` (CAPS reply [36..37])) verifies and
runs. Status: built and host-tested in both repos, **not tried on hardware yet**.

```js
kb.onKeyboard(({ on, every, depth, led, ledOff, hsv }) => {
  let count = 0;                                     // a keyboard variable (int32)
  on('press', 'Q', () => { count++; });             // a handler: runs on the keyboard
  every(20, () => {                                  // every 20 ms
    const d = depth('Space');                        // mm*100, live
    if (d > 200) led('W', hsv(d - 200, 255, 255)); else ledOff('W');
  });
});
```

## Design goals

- **A script can never break typing.** Fixed RAM, no allocation, every memory access checked, a
  bounded number of instructions per main-loop pass, a program verified before it ever runs. Any
  run-time fault stops the script, lets go of everything it held and clears its LEDs; the keys keep
  working. Safe mode (boot loop guard) never loads it.
- **Deterministic.** Integer maths only, a fixed event order, a seeded random, the same results on the
  PC's reference VM (`src/kbscript-vm.js`) and the firmware (an end-to-end fixture proves it, below).
- **Small.** Firmware: flash +7.1 KB, RAM +3.9 KB (both builds with every default feature).

## Limits

| | | firmware name |
|---|---|---|
| program | 2032 bytes (one 2 KB flash sector less a 16-byte header) | `SC_CODE_MAX` |
| variables | 128 int32 (globals, locals, array elements) | `SC_VARS` |
| stack | 32 values | `SC_STACK` |
| handlers | 32 entries (a handler for 4 keys = 4 entries sharing one body) | `SC_HANDLERS` |
| timers | 8 one-shot | `SC_TIMERS` |
| events waiting | 16 (more are dropped and counted) | `SC_QUEUE` |
| instructions per main-loop pass | 200 (a handler that needs more resumes on the next pass) | `SC_PASS_STEPS` |
| instructions per handler run | 20000 (more = fault "steps": an endless loop) | `SC_RUN_STEPS` |
| keys held / tapped by the script | 8 | `SC_OUT_KEYS` |

The main loop runs thousands of passes a second (the key scan runs in the background); 200
instructions are some tens of microseconds at 216 MHz, so a busy script adds that much to a pass at most. RAM: `sizeof(script_t)` = the 2 KB program + 512 B
variables + 128 B stack + LED overlay 204 B + per-key press times 480 B + small state, ~3.9 KB.

## Event model

A handler table in the program maps events to code. Events of a pass are queued in handler order (any-key
handlers by ascending slot) and run one at a time, first in first out; a handler runs to its end (over
several passes if it is long) before the next starts, so handlers never interleave.

| Event | key | param | fires |
|---|---|---|---|
| `LOAD` | | | once when the script starts (upload, boot, START) = the top-level code |
| `PRESS` / `RELEASE` | slot or 0xFF any | | the key goes down / up (its own actuation point and rapid trigger: before key action maps, DKS or layers take it) |
| `DOWN` | slot | depth cmm 10..400 | the depth passes param going down; re-arms below param - 0.10 mm |
| `UP` | slot | depth cmm | the depth comes back below param - 0.10 mm after having passed it |
| `HOLD` | slot | ms 1..60000 | still pressed param ms after the press (once per press) |
| `EVERY` | | ms 1..60000 | every param ms (late: no burst; never queued twice) |
| `TIMER` | id 0..7 | | the one-shot timer started by `timer(id, ms)` runs out |

While the keyboard is blocked (game mode, calibration, USB not configured) nothing fires and the
script's keys, mouse and gamepad are let go; it continues afterwards.

## Bytecode

Program: `[format 1, variables used, handlers n, 0]`, n x `[event, key, param u16 LE, entry u16 LE]`,
then code. Little endian; values int32 (wrapping).

| Op | Operands | Stack | |
|---|---|---|---|
| 0x00 HALT | | | end of the handler |
| 0x01 / 0x02 / 0x03 PUSH8 / 16 / 32 | i8 / i16 / i32 | +1 | |
| 0x04 LD / 0x05 ST | var u8 | +1 / -1 | |
| 0x06 LDX / 0x07 STX | var u8, n u8 | i -> v / i v -> | array var[0..n-1]; i outside = fault index |
| 0x08 DUP / 0x09 DROP | | | |
| 0x0A..0x0E ADD SUB MUL DIV MOD | | 2 -> 1 | DIV / MOD truncate (like C and JS `%`); x / 0 = fault; INT_MIN / -1 = INT_MIN |
| 0x0F NEG | | 1 -> 1 | |
| 0x10..0x15 AND OR XOR SHL SHR USHR | | 2 -> 1 | shift count & 31; USHR = `>>>` as int32 |
| 0x16 BNOT / 0x17 NOT | | 1 -> 1 | `~` / `!` |
| 0x18..0x1D EQ NE LT LE GT GE | | 2 -> 1 | 1 / 0 |
| 0x1E JMP / 0x1F JZ / 0x20 JNZ | offset u16 | / -1 | absolute offset in the program |
| 0x21 CALL | builtin u8 | args -> 1 | first argument deepest; actions return 0 |

Builtins (CALL id): 0 depth(slot) cmm, 1 pressed(slot), 2 held(slot) ms, 3 now(), 4 modes() mask,
5 random(n), 6 min, 7 max, 8 abs, 9 hsv(h, s, v) -> 0xRRGGBB, 10 tap(usage) 15 ms, 11 press(usage),
12 release(usage), 13 releaseAll(), 14 mouseMove(dx, dy), 15 mouseButton(bits, down), 16 wheel(n),
17 padButton(GP_A..GP_RIGHT, on), 18 padAxis(GP_LX_NEG..GP_RT, 0..100), 19 mode(1..3, 0 leave / 1
enter / 2 toggle), 20 led(slot, colour; < 0 off), 21 ledAll(colour), 22 timer(id, ms 1..600000),
23 stopTimer(id), 24 mute(slot, on), 25 playSequence(), 26 evkey() (the slot that fired the handler).
VM 2 (STATUS `[13]` = 2; the driver refuses a program that needs it on a VM 1 keyboard, `vmNeeds()`):
27 typeText(0..63) (the text player, as a text key: the host-Unicode option and text typing block /
stop apply), 28 media(consumer usage 1..0x3FF) tapped 30 ms (0 = up), 29 flash(times 1..15, colour; 0
= green) the hold bar column (MODEFLASH builds; else nothing), 30 setting(i) options byte i (fw_opts_t)
or -1, 31 sys(i): 0 profile, 1 host LEDs (Num / Caps / Scroll bits), 2 a text is typing; mode() /
modes() cover modes 1..32 (4..32 are the key action engine's flag modes; mode changes release the
rules naming them, as the engine's own MODE outputs do). kbcode names: `typeText`, `media`, `flash`,
`setting`, `profile`, `hostLeds`, `typing` (kb.d.ts). Firmware cost of VM 2: +448 B flash, +32 B RAM.
A bad argument (slot outside 0..89, usage outside 0x04..0xE7, timer id, mode, ...) = fault "argument".

**Verifier** (`sc_verify`, run on every COMMIT and at boot; `verify()` in kbscript-vm.js is the same):
header and handler table (events, keys, params, entries on instructions, at most one LOAD), every
opcode known, operands in range (variables < the program's count, arrays inside it, builtin ids),
every jump on an instruction start inside the code, one stack depth per instruction on every path
(0 at each handler entry) within 0..32, nothing falls off the end. A refused program never runs:
STATUS says `fault 1 (verify)` with the reason and byte offset.

**Outputs.** Keys go into the usage set with the physical keys (like key action maps); mouse into its
own reports (ID 7), buttons merged with the other mouse sources; gamepad buttons OR-ed / axes the
larger with the key action engine's; mode requests change the toggled user layers (key action
rules naming them are released); `mute` takes a key out of typing (the script still sees it). The
LED overlay is drawn over the lighting effect (under the PC's host overlay 0xFB) and cleared when
the script stops or faults.

## VM 3: the program store and the built-in ABI (firmware `combined`, flashed 2026-10-29)

Features live as **programs**: flashing firmware is only needed for new capability (a new built-in,
a hot-path change), never for a feature. So VM 3 (x68max-firmware branch `combined`, `fstore.c`,
`script.c`):

- **The program store is outside the zone the updater erases.** The RY bootloader erases
  `0x08005000..0x08027FFF` on every update; the store is at **`0x08038000..0x0803EFFF` (14 sectors,
  28 KB)**, above everything the stock firmware and its calibration use (stock references flash up
  to `0x080377FF`, and `0x0803F000`, which the store stays below). Programs survive a firmware update
  by themselves (proven on the keyboard: a second flash found the script still there). The flasher's
  backup / restore stays as the fallback (`src/flash-script.js` uploads nothing when the store kept
  it). `persist.h PROG_STORE_ADDR / PROG_STORE_SECTORS`, in preflight's reserved list.
- **Log-structured, wear-levelled, power-cut safe** (`fstore.h`). Every upload is a new record (32-byte
  header: magic, sequence number, blob index, flags, length, data CRC-32, 8 bytes of meta, header
  CRC) written at the head, the sector after the newest record, so uploads rotate through all 14
  sectors. Data is programmed first, the header last: a power cut leaves no valid header and the
  previous record is still the newest valid one. The newest *kept* record of a blob is protected (a
  new record never overlaps it); a record uploaded without "save" runs until the next reboot only.
  Sectors are erased only as the data reaches them (a small program erases one sector).
  Host tests: 1,000 small uploads = exactly one erase each, spread 72 / 71 per sector; 300 uploads of
  2..5 sectors stay within 1.3x the average; a power cut at each of the first 40 flash writes of an
  upload always leaves the old or the new program, never junk; damaged records fall back to the
  one before.
- **Wear:** 20 uploads a day of a small program (one sector each) = 20 erases a day over 14 sectors,
  about **1.4 erases per sector per day, ~520 a year**. The AT32F405's flash is rated for 100,000
  erase cycles (Artery's datasheet figure for its embedded flash; even at 10,000 it is decades):
  ~190 years. Programs of the full 5 sectors: ~7 erases per sector per day, still ~40 years.
- **Size:** one program + its stored setup up to **10,208 B** (5 sectors less the header; a record
  never wraps and there is always a 5-sector run free beside the kept one); the program itself up to
  **7,936 B** (`SC_PROG_MAX`: the verifier's per-byte depth table lives in the shared scratch for the
  moment it runs, so it costs no RAM of its own). VM 2 had 2,032 B for both. The program runs in place
  from flash (no RAM copy: `script_t` went from 3,768 to 2,240 B).
- **Upload:** unchanged wire for older drivers. VM 3 adds: BEGIN `[3..4]` = the bytes to come (the store
  reserves just that, so small uploads rotate sector by sector; without it the store reserves the
  most a record may take), WRITE chunks wait in an 8-deep ring for the main loop (the USB interrupt
  never writes flash; a full ring answers busy), the CRC is checked by the main loop (STATUS: fault 1,
  reason 12 `SC_V_CRC`), a store failure is fault 8. STATUS `[14..15]` = the store's room for program +
  setup (10,208), `[38..39]` = the program limit (7,936).
- **ABI:** program byte `[3]` = the VM version the program needs (0 = 1). VM 3 refuses a newer one with
  verify reason 11 (`SC_V_ABI`, at byte 3), never runs it. VM 1 / 2 refuse any non-zero `[3]` (bad
  header), so the driver writes it only for a VM 3 keyboard (`withAbi`). **Built-in numbers and
  arguments never change; new built-ins are appended** with the VM version that brings them. The
  table below is frozen by `tests/script-abi.test.js` (driver) and `test_abi` in the firmware's
  `test_script.c`: either fails if a number, an argument count or a version changes.

| # | Built-in | Args | VM | | # | Built-in | Args | VM |
|---|---|---|---|---|---|---|---|---|
| 0 | depth | 1 | 1 | | 16 | wheel | 1 | 1 |
| 1 | pressed | 1 | 1 | | 17 | padButton | 2 | 1 |
| 2 | held | 1 | 1 | | 18 | padAxis | 2 | 1 |
| 3 | now | 0 | 1 | | 19 | mode | 2 | 1 |
| 4 | modes | 0 | 1 | | 20 | led | 2 | 1 |
| 5 | random | 1 | 1 | | 21 | ledAll | 1 | 1 |
| 6 | min | 2 | 1 | | 22 | timer | 2 | 1 |
| 7 | max | 2 | 1 | | 23 | stopTimer | 1 | 1 |
| 8 | abs | 1 | 1 | | 24 | mute | 2 | 1 |
| 9 | hsv | 3 | 1 | | 25 | playSequence | 0 | 1 |
| 10 | tap | 1 | 1 | | 26 | evkey | 0 | 1 |
| 11 | press | 1 | 1 | | 27 | typeText | 1 | 2 |
| 12 | release | 1 | 1 | | 28 | media | 1 | 2 |
| 13 | releaseAll | 0 | 1 | | 29 | flash | 2 | 2 |
| 14 | mouseMove | 2 | 1 | | 30 | setting | 1 | 2 |
| 15 | mouseButton | 2 | 1 | | 31 | sys | 1 | 2 |

VM 5, text keys and macros (CAPS word 4 bit 8 `textProgram`, bit 9 `macroProgram`; section "VM 5: text keys
and macros in the program"): 38 `keyValue` (1), 39 `textByte` (2), 40 `macroByte` (2), 41 `textRequest` (0);
37 is `curve` (branch curve).

VM 5, the libraries' fixed work native (CAPS word 4 bits 10 `textStep`, 11 `macroStep`, 12 `barDraw`; section "VM 5:
the standard library, smaller"): 42 `typeStep` (1), 43 `macroStep` (2), 44 `barDraw` (3).

VM 5 (the hold bar / mode flash as a program, firmware `script_bar.h`, CAPS word 4 bit 6 `barProgram`):
32 `barHold` (0 args), 33 `modeChanges` (1), 34 `modeFlashColor` (2), 35 `takeFlash` (0), 36 `ledTop` (3: slot,
colour, level 0 off / 1..255 over the lighting / 256 + l over black, drawn after the idle fade). The program
itself is the standard library's bar (`src/vm/stdlib/holdbar.js`): the driver appends it after every program
it uploads to such a keyboard (handlers and code after the user's, its variables after theirs, a
`PUSH32 0x5B1Bxxxx; DROP` marker so `stripLibs` takes any version of it off again) and leaves it out for older
firmware. ~1,000 B, three EVERY 1 ms handlers, at most ~270 instructions a run.

VM 5, the shared curve (firmware `curve.c`, driver `src/vm/curve.js`, bit-exact): 37 `curve` (2: k, x) -> x through
the curve whose bytes start at constant-pool word k (`curve.h` stored form, 1..54 B, word aligned); k outside the
pool or bytes that are no curve = fault argument. The compiler puts each curve used (`curve('name', x)` from
`kb.onKeyboard(fn, { curves })`, or `curve('easeIn', x, from, to, outFrom, outTo)`) once in a constant pool section
at the front; `squeeze` keeps it and adds its literals after it. Firmware cost +1,136 B flash, 0 RAM.

VM 6, the shared maths (firmware curve.h `curve_math`, driver `src/vm/curve.js` `math()`, bit-exact: 4,631 vectors in
`curve_vectors.h`, replayed by the firmware's test_curve): 45 `sin` (1), 46 `cos` (1), 47 `pow` (2), 48 `sqrt` (1), 49 `exp2` (1),
50 `log2` (1), 51 `atan2` (2). An angle is in 65536ths of a turn (any int32, wraps); Q15 = x 32768; Q16 = x 65536.
sin / cos (angle) -> Q15 -32768..32768 (within 1); pow(t Q15 0..32768, p hundredths 0..10000, both clamped) -> Q15;
sqrt(v) -> floor, 0 for v < 0; exp2(x Q16) -> 2^(x / 65536) rounded, 0 below 0.5, INT32_MAX above 2^31; log2(v) -> Q16
(within 6) for v >= 1, INT32_MIN below; atan2(y, x) -> 0..65535 (0 = +x, 16384 = +y, 0 for (0, 0); within 1, a degree 4
fit). No faults. The compiler folds calls with constant arguments (no VM 6 needed then); a program that calls one states
ABI 6, so a VM 5 keyboard refuses it (`SC_V_ABI`) and the driver asks for a firmware update first. Firmware cost +472 B
flash, 0 RAM (2755, LTO).

## Storage and host API (0xED)

(VM 1 / 2 below; VM 3 changes the storage as described above, the sub-commands stay.)

The program is stored in flash sector `0x08025000` (2 KB, the last of the app slot, below the key action image `0x08025800..0x08027FFF`;
in `scripts/preflight.js`'s reserved list). Like the maps it is in the zone the bootloader erases on
every firmware update; the flasher keeps it (`src/flash-script.js`: read before, `config/backups/script-*.json`,
uploaded again after, stopped again if it was stopped). Image: `[magic "MGS1", version 1, len u16,
CRC-32 u32 of the program, src u16, fmt u8, 0]` + program + stored setup (VM 1 images have src 0).

**The keyboard stores its setup** (VM 2). Next to the program the sector keeps an opaque blob the
firmware never interprets (`src/kbscript-store.js`): `[CRC-32 of the text][payload]`, format byte =
kind (1 kbcode: the whole script, 2 key action rules JSON from Wizard / Blocks, 3 Blocks workspace) |
codec << 4 (0 raw UTF-8, 1 LZSS, 4 KB window, pure JS so the browser build has it). kbcode `apply`
stores the whole script with its program; `Keyboard.readScriptSource()` gives `{ kind, text }` back
on any machine. Budget: program + blob <= 2032 B in the one sector (a typical kbcode script of 1-2 KB
packs to 35-50 %); when it does not fit the program still goes and apply says "not stored". A
bigger store needs the program region to grow (see the measurement section: the key action image's
10 KB is the region that frees up when its engine moves onto the VM).

`[ED, sub, ...]` with the Bit7 checksum, like 0xEE / 0xEF; reply `[2]` = 0 ok / 1 busy / 2 out of order /
3 out of range / 4 CRC / 5 nothing to start / 0xFF unknown sub-command.

| Sub | Request | Reply / effect |
|---|---|---|
| 0 STATUS | | `[8]` state (0 empty, 1 loading, 2 running, 3 fault, 4 stopped), `[9]` fault (1 verify, 2 op, 3 stack, 4 div0, 5 index, 6 steps, 7 argument), `[10..11]` fault pc / verify offset, `[12]` handler / verify reason, `[13]` VM version (2), `[35..36]` stored setup bytes, `[37]` its format (VM 2), `[14..15]` 2032, `[16..17]` program bytes, `[18..21]` CRC-32, `[22]` 128, `[23]` 32, `[24..25]` 200, `[26]` 32, `[27]` 8, `[28]` bit0 = saved in flash, `[29..30]` events dropped, `[31..34]` handler runs |
| 1 BEGIN | | stops the script; the main loop then reports state 1 (loading) |
| 2 WRITE | `[2]` n 1..56, `[3..4]` offset (= bytes so far) + n bytes at `[8]` | 1 until loading, 2 out of order, 3 past 2032 |
| 3 COMMIT | `[2]` flags (bit0 save to flash), `[3..4]` program length, `[5..6]` stored setup length (VM 2), CRC-32 of the program at `[8..11]`, setup format at `[12]` (`[7]` is the checksum); the WRITEs carry the program then the setup | the main loop verifies and starts it (running) or refuses it (fault 1); length 0 = no program (bit0: the sector is erased) |
| 4 STOP | | state stopped, everything released |
| 5 START | | runs the program again from LOAD (after STOP or a run-time fault) |
| 6 READ | `[2]` n <= 56, `[3..4]` offset | bytes of the program, then the stored setup from `[length]`, at `[8]` |
| 7 VARS | `[2]` n <= 14, `[3]` first | int32 LE at `[8]` |

The USB interrupt only writes the program while the main loop holds the script stopped (state
loading); start, stop, verify and the flash write happen in the main loop. Driver:
`Keyboard.uploadScript(bytes, { save })` (BEGIN, wait for loading, WRITEs, COMMIT, wait, throws with
the verifier's reason), `scriptStatus()`, `stopScript()`, `startScript()`, `readScript()`,
`scriptVars()`, `clearScript()` (`src/custom-script.js`).

## The JavaScript subset (compiler)

`src/kbscript-parse.js` is a hand-written tokenizer + recursive-descent parser (no dependency);
`src/kbscript.js` compiles. Both are environment-neutral (no Node APIs).

- **Values:** int32. Integer literals (decimal, hex, binary, octal), `true` / `false` (1 / 0). Floats are
  an error ("use mm*100 integers"). `/` is integer division (7 / 2 = 3, -7 / 2 = -3).
- **Variables:** `let` / `const` / `var`. Top-level ones are globals (zero at start; their initial values
  are set by the LOAD code); `const` with a constant value takes no variable. Locals live in slots after
  the globals, reused once their block ends (handlers never interleave).
- **Arrays:** `[1, 2, 3]`, `new Array(n)` (n <= 64), `a[i]` (checked at run time), `a.length` (constant),
  `for (const x of a)` (also over an `[array]` literal).
- **Statements:** if / else, while, do-while, for, for-of, break, continue, return, blocks.
- **Operators:** `+ - * / % & | ^ ~ << >> >>> ! && || ?: == === != !== < <= > >=`, assignments and compound
  assignments, `++` / `--` (on array elements only as statements). Constants fold with the VM's own
  int32 rules.
- **Functions:** declared at the top (`function f(a) { }` or `const f = (a) => ...`), inlined at each call
  (no recursion, 16 deep at most), `return` with a value.
- **Handlers:** `on(event, key(s), [param], fn)` / `every(ms, fn)` at the top level only; fn may take the
  key's slot. Top-level code that is not a declaration or a handler runs once at start (LOAD).
- **Names, resolved when compiling:** keys (`'Space'`, `key('W')` -> slot), keys to type (`'A'`,
  `'Ctrl+C'` -> each usage), colours (`'red'`, `'#ff4400'`), modes (`kb.mode('Nav')` names), mouse
  buttons, gamepad buttons / axes.
- **Errors** (with the script's line and column): floats, strings elsewhere, objects, closures (a
  function expression that is not a handler), recursion, async / await, try, switch, classes,
  templates, `**`, labels, destructuring (except the API parameter), `kb.*` / `console.*` inside,
  unknown names ("not defined on the keyboard: code in kb.onKeyboard can't see the script's other
  variables"), API names reused as variables, too many variables / handlers, a program over 2032 bytes.
  Dead code after `return` / `break` is not emitted.

## kbcode: check / apply

`kb.onKeyboard(fn)` records fn's source text; `kbcode-core.js` finds it in the script (for line numbers),
compiles it and puts `plan.script = { bytes, size, max, vars, handlers, crc, globals }` in the plan, with
a note "On-keyboard script: 412 of 2032 bytes, 9 of 128 variables, 3 handlers (...)". `check` compares
length + CRC + state with the keyboard's STATUS: the same running and saved program = nothing to do;
else "On-keyboard script: ... (new / replaces the keyboard's: ... / the same program, fault: ...: uploaded
again)". `apply` uploads it (saved). `kb.onKeyboard(null)` removes it. CLI / REST / MCP (`run_kb_code`)
go through check / apply, so they have it too; the Code tab lists the `kb-*` examples.

## Tests

- Driver `tests/kbscript.test.js`: integer semantics, statements, arrays, inlining, exact bytes of a small
  handler, ~30 refused constructs with line / column, the limits, the JS verifier, the reference VM
  (events, budget, faults), the 0xED upload over a fake firmware (paging, CRC, refusal, clear), kbcode
  check / apply / second apply writes nothing, the examples, the fixture is current.
- Firmware `firmware/common/test/test_script.c` (in `make test`): every opcode and builtin, every verifier
  refusal, the per-pass and per-run budgets, resuming handlers, faults (div0, index, argument, steps) stop
  the script and release its keys and LEDs, blocked, events, outputs and the overlay, the host command
  (paging errors, CRC, verify fault, save, load at boot, damaged flash, safe mode, STOP / START, READ,
  VARS, clear).
- **End to end:** `node scripts/script-fixture.js` compiles 9 kbcode scripts (the 5 `kb-*` examples, an
  event / timer / key script, an operator script, a budget script with an endless loop, a fault script),
  runs each through a scenario of key depths on the reference VM and writes `tests/fixtures/script_vm.h`
  with the bytes, the scenario and 3,500 checks (variables, LEDs, keys, mode requests, mouse, mute, runs,
  state / fault). The firmware test replays it on the real VM (`script.c`) with the same inputs and must
  agree on every check. Copy the file to `x68max-firmware/firmware/common/test/fixtures/` after a change.

## Key action rules on the VM (`src/vm/ka-to-vm.js`)

The key action JSON (Wizard, Blocks, `kb.key().when()`, `set_key_actions`) compiles to a kbcode
program, then to bytecode: one front end, one runtime. Claims are `mute`: a mapped key starts muted,
its press handler unmutes it when no rule's condition is true (it types) or keeps it (claimed);
triggers press / release / hold / tap (press time kept per key) / down / up; modes press / release /
tap / toggle (a latch variable) / while; outputs key, mouse button, move, wheel, gamepad button /
axis, mode enter / leave / toggle, leaveAllModes, flash, text, mouse keys (one `every(10)` handler,
linear ramp start -> max over rampMs, shared run with keepMs). Not compiled (listed, the key stays
on the native engine): glide, axis from depth. Differences: "press" is the key's own actuation
point (records' press depth / gap unused); mouse keys ramp linearly (the engine's curves and speed
by pressure: not yet); a tap-mode mouse / gamepad output is held until the key comes up; after a
mode change a held key is not made wait-up. Tests: `tests/ka-to-vm.test.js` (both real fixtures,
behaviour on the reference VM). Driver: `Keyboard.compileKeyActionsForVm(table)`,
`runKeyActionsOnVm(table)` (uploads it with the rules JSON as the stored setup, kind `rules`);
REST `POST /api/script/key-actions { table, apply }`, MCP `key_actions_on_vm`. Off unless asked:
the native engine stays the default.

## VM 4: the dense program format (branch `rules-native`, both repos; not on hardware)

A program is three parts: **rule tables** (data, walked natively), **bytecode** only for real logic
(squeezed), and the stored source as a **compact tree**. The driver picks the densest form; the writer
never has to.

- **Data sections.** A handler entry `[8 DATA, kind, len u16, 0, 0]` puts `len` bytes right after the
  handler table (in entry order; the code starts after the last). Kinds: 0 rule table, 1 constant pool
  (int32s for PUSHK), 2 mode colours (8 B per mode that changes them: `[mode, flags bit0 no enter /
  bit1 no leave flash, enter RGB, leave RGB]`), 3 mode layers (3 B per key: `[mode 1..32, slot, key code]`,
  applied over the resolved keymap while the mode is on, later entries win; any mode, not only 1..3;
  the 3 classic user layers are untouched). Each verified (reason 13 `DATA`).
- **Rule table** (`src/vm/rule-table.js`, firmware `script_rules.c`): `nmk`, the shared mouse keys
  parameter sets (7 / 9 B: flags, keep, ramp, curve, power, [from, to]), then per key `slot, h (rules - 1,
  also types, custom press / gap)`, and per rule `b0 (trigger, mode, condition?, value?)`, `[value varint]`,
  `[c (keys, mode tests), keys (slot | 0x80 = not held), tests (mode - 1 | 0x20 = off)]`, `out (kind |
  argument << 4)`, payload. A mode test is one byte inside the rule: no condition table, mode state is one
  bit each (a u32). The engine 7 numbers throughout, so the walker behaves as the native engine:
  **proven pass by pass** (keys, buttons, pointer pixels, modes) on the mouse / tilde fixtures and the
  user's 11 maps (`test_vm4.c` + `tests/fixtures/rules_vm.h` from `scripts/rules-fixture.js`, 22,603
  passes), and equal to the driver's reference walker (`src/vm/rules-walker.js`, curves in single
  precision) on 13,578 checks. Only mapped keys have state (36 B each, 32 keys); a key at rest with nothing
  on is skipped. Glide (out 7 `[dx/4, dy/4, time/10]`) and axis from depth (out 4 `[axis, from, to]`) were
  appended 2026-10-29 (fw-port, STATUS [40] bit2 `ruleOutputs`; older walkers refuse them), with the Fn + Esc
  hatch (2 s leaves every mode, red hold bar); proven against the engine by the "glide axis hatch" case.
- **Opcodes appended** (VM 4; numbers frozen in `tests/script-abi.test.js` and `test_vm4.c`): `0x22 PUSHK k`,
  `0x23 ADDV var, i8` (var += k), `0x24..0x26 JMPS / JZS / JNZS rel8`, `0x27..0x2C JFEQ..JFGE t16` (compare
  and branch: jump unless x op y), one-byte `0x40..0x7F PUSHS` (-16..47), `0x80..0x9F LDS`, `0xA0..0xBF STS`
  (variables 0..31), `0xC0..0xDF CALLS` (builtins 0..31). Older programs run unchanged; `vmNeeds()` gives 4.
- **Squeeze** (`src/vm/squeeze.js`, automatic for a VM 4 keyboard): one-byte forms, var += k, compare and
  branch, a constant pool for literals used often enough, identical keyed handlers merged (the key's own
  slot becomes `evkey()`), dead code dropped, jumps threaded and relaxed to the short forms. Every
  end-to-end scenario ends in the same state (a long handler may finish in fewer passes: fewer
  instructions); the firmware replays the dense forms of 8 fixture programs.
- **Compact tree** (`src/vm/rule-tree.js`, stored setup kind 4 `tree`): only what the program lacks,
  the mode names (the keyboard never needs them). Program + tree rebuild the table, kbcode text and the
  Blocks workspace; round trips both ways in `tests/rule-tree.test.js`.
- **The walker needs the room of the native engine.** Next to the engine (default build, KEYACT=1) it
  does not fit (+5.4 KB on 97.5 %), so it is built where the engine is left out (`SC_RULES` =
  `KEYACT=0`: 123,788 B, 93.4 %), REFACTOR stage 3. STATUS `[40]`: bit0 the walker runs rule tables,
  bit1 mode layers. A keyboard without the walker gets the rules as squeezed bytecode plus the mode
  sections (`runKeyActionsOnVm` picks); the default build (129,312 B) has everything else of VM 4.
- Driver / MCP: `runKeyActionsOnVm` (MCP `key_actions_on_vm`, sizes of each form when compiling only),
  `readKeyActionsOnVm`, `setModeLayer` (MCP `set_mode_layer`, REST `POST /api/script/mode-layer`),
  `read_script_source` rebuilds a tree's table and kbcode.

| | before | VM 4 |
|---|---|---|
| the user's 11 maps (14 rules) | records 616 B · plain bytecode 1,669 B | **136 B** program (rule table 125 B) + 20 B stored tree · squeezed bytecode 1,169 B |
| mouse-mode example (8 rules) | bytecode 1,180 B | **84 B** (squeezed bytecode 817 B) |
| tilde example (5 rules) | bytecode 406 B | **49 B** (squeezed 287 B) |
| kb-depth-colors (real logic) | 84 B | **61 B** squeezed |
| stored setup of the 11 maps | rules JSON 664 B packed | tree 20 B |
| a mode (Mouse, Tilde) | 24 B mode record (of a fixed 768 B table, 32 modes) + a 4-12 B condition entry per condition naming it (Mouse 1, Tilde 2) + a full 128-slot layer per layer mode (modes 1..3 only) | a bit of state; 1 B per rule that tests it (Mouse 8, Tilde 3); the name in the tree (7 B); colours 8 B only if changed (0 for both); a layer 3 B per changed key, any mode |
| time per pass, user's maps (scenario / idle) | native engine 545 / 531 ns · bytecode 124 / 122 ns | **walker 125 / 103 ns** |
| time per pass, mouse (scenario / idle) | engine 501 / 478 · bytecode 128 / 112 | **115 / 94** |
| time per pass, tilde (scenario / idle) | engine 476 / 482 · bytecode 76 / 76 | **87 / 80** |

Times: `make PROFILE=2755 bench-rules` (host, -O2, 20 runs of each case's scenario + 5 s idle; the ratio
carries over, the ns are the PC's; the script figures include the VM's own per-pass event scan).

### Maps in the program (KEYACT=0, CAPS 'kaProgram', flashed 2026-10-29)

Board 2755's default build has no native engine: 0xEE refuses every sub-command with error 6 (INFO adds
the active modes at [16..19]), CAPS word 4 bit 5 says so. The driver (`src/features/key-actions/program.js`)
then turns every key action write (REST, MCP, Blocks, Wizard, kbcode) into the program's key action
sections and uploads them with the script's handlers unchanged (`src/vm/program-parts.js`: sections
swapped, absolute jumps / handler entries moved), and reads decode the program into the engine's JSON.
Mode names: the tree, stored next to the script's kbcode text as setup kind 5 (`[tree length u16][tree]
[kbcode]`). A script upload keeps the maps; glide / axis from depth go into the rule table when STATUS has
`ruleOutputs` (refused on older walkers).
The user's setup on the keyboard: 215 B (depth-colour script 84 B + 11 maps + names).

**One setup, every editor (2026-10-29, `one-program`).** Every map write (Wizard, Blocks, `set_key_actions`,
backups) keeps the stored setup in step: a stored kbcode text with rules of its own gets them rewritten to the
new maps (`features/key-actions/setup-text.js`: its top-level `kb.key().when()...` / `kb.mode()` statements out,
the maps in at the end as kbcode; kept only when the new text compiles to exactly the maps and the rest of the
script is unchanged, else left as it was and the reply says `setupNote`); a text without rules is left alone and
readers add the maps (`features/script/setup.js`, also `GET /api/script/source` = MCP `read_script_source`).
kbcode apply stores its own text. The **Blocks layout** is a part of the tree after the mode names (`[tag 1,
length u16, bytes]`; older drivers read the modes and skip it), `features/key-actions/blocks-layout.js`: form 0
none (rebuild from the maps), form 1 positions (the workspace is the rebuild's pieces, reordered / moved:
indexes + x, y varints; the user's real workspace 47 B, +50 B in the stored setup), form 2 the Blockly JSON
without ids (LZSS with the rest; the same workspace for other maps 2,424 B raw, +711 B). A map write keeps a
layout only while it still shows the maps, else form 0. `config/key-blocks.json` stays as the cache and the
fallback for older keyboards / setups without a layout part.

## Measurement: key action engine vs the VM (2026-10-29)

Same fixtures (`tests/fixtures/ka-mouse-mode.json`, `ka-tilde-mode.json`), same scenario of 1 ms
passes (idle, enter the mode, use it, leave it). Firmware `make PROFILE=2755 bench-ka-vm`
(`common/test/bench_ka_vm.c`, host -O2: the ratio carries over, the absolute ns are the PC's);
instructions from the reference VM; sizes from `make size-report` builds.

| | native engine | VM |
|---|---|---|
| flash, code | 12,364 B (KEYACT + MODES + MOUSEKEYS + MK_PRESSURE + HOLDBAR + MODEFLASH) | 7,508 B (VM 2, shared by every program) |
| flash, data | 448 B records + conditions (mouse), 10 KB image region | program 1,180 B (mouse, 19 handlers, 29 vars) / 406 B (tilde, 6 handlers) |
| RAM | 304 B static + pool in use 2,548 B (mouse; table + engine) | 3,904 B static (`script_t`, any program) |
| cost per pass, tilde (scenario / idle) | 789 / 760 ns | 301 / 297 ns |
| cost per pass, mouse (scenario / idle) | 678 / 642 ns | 364 / 347 ns |
| instructions per event | n/a (C) | press / release 18-57, hold 3 s chord 5,674 over 316 runs, mouse keys 115 per 10 ms tick, idle 18 per 10 ms (mouse) / 0 (tilde); max 129 per run (budget 200 per pass) |
| mouse keys, Up held 2 s | 1,666 px (easeIn) | 1,844 px (linear) |

The VM is cheaper per pass because handlers run only on edges / ticks, while the engine walks every
mapped key each pass. Recommendation: the VM wins on flash (the engine's 12.4 KB can go once the
VM covers it; the VM's 7.5 KB is already paid), on time, and loses ~3.6 KB RAM only while both
exist. Move key action maps onto the VM, in this order: (1) glide and axis-from-depth builtins
(glide.c stays for sequences), speed by pressure / curves in the compiler, per-record press depth
via `on('down', key, depth)`; (2) the program store grows into the engine's flash (below);
(3) a `KEYACT=0` profile build in which the driver translates every 0xEE write to a VM program
(old firmware keeps 0xEE; chosen by CAPS 'script' + VM version + the build bits); (4) hardware
check of both fixtures; then delete the native engine behind its make flag.

## Stage 3: behaviour onto the VM, native code out

Firmware cost per feature today (default build 127,008 B flash / 80,552 B static RAM; each row is
that feature left out by its make flag) and the decision:

| feature | native flash / RAM | VM form | decision |
|---|---|---|---|
| key action maps, modes, mouse keys | 12,364 B / 304 B + pool | 0.4-1.2 KB program per profile (measured above) | migrate (flagged path exists; steps above) |
| hold bar + mode flash | 2,272 B / 48 B | `held()` + `led()` + `flash()`, ~150 B | migrate with key actions (it reads the engine's pending holds) |
| play sequence | 2,404 B / 2,560 B | timers + tap / mouseMove, ~5 B per step (same as the table) | migrate: frees 2.5 KB RAM; driver translates 0xEF |
| macros | 716 B / 272 B | timers + press / release, `macroByte` | **migrated** (VM 5, vm-b): the standard library's `macros`, macro.c deleted |
| text typing (host Unicode) | 1,784 B / 128 B | `keyValue` + `textByte` + timers | **migrated** (VM 5, vm-b): the standard library's `text` (all three Unicode methods, the while-typing option), text.c deleted |
| games | 13,552 B / 1,004 B | needs frame builtins (fill / blit) | measure next: the largest block |
| pressure effects (PFX) | 19,876 B / 2,216 B | per-pixel loops stay native builtins, the logic as code | measure next |
| FX / droplet | 5,432 / 1,020 B | per-pixel | keep native (hot path) |
| DKS / advanced keys | 1,320 B / 3,840 B, 804 B | hot path (actuation) | keep native |

The store: the VM sector (2 KB) is the limit (the mouse program is 58 % of it). With `KEYACT=0`
the key action image's 0x08025800..0x08027FFF (10 KB) and the pool (21.9 KB RAM) are free: the
store becomes 12 KB (0x08025000..0x08027FFF) with programs in slots and the stored setup beside
them; the program runs from flash in place (XIP) so RAM holds only the variables and one 2 KB
staging page for uploads; the verifier's per-byte depth array moves from the stack to the pool.
The flasher already keeps the script and its setup (`src/flash-script.js`).

## VM 5: play sequence in the program (branch vm-c)

Data section kind 4 (`SC_D_SEQ`): n x 5 B steps `[delay u16, type, a, b]` (the old 0xEF format, glides
included), checked by the verifier, played by the firmware's `script_seq.c` on its own millisecond clock.
`0xED 8 [op, flags]`: 0 status, 1 play (bit0 stop on key), 2 stop; reply = the 0xEF status bytes. CAPS4
`seqProgram`. The driver adds the section to the running program (unsaved) and plays it; seq.c and its
2.5 KB RAM buffer are gone. Tests: firmware test_seq.c / test_seq_glide.c via `test/seq_vm_shim.h`,
driver tests/sequence-vm.test.js.
## VM 5: text keys and macros in the program (branch `vm-b`, both repos; not on hardware)

The firmware's text player and gate and its macro player (`text.c`, `macro.c`, the main.c glue) are gone;
the same behaviour is kbcode in the standard library (`src/vm/stdlib/text.js`, `macros.js`), which the
driver adds to every program it uploads to a keyboard with CAPS `textProgram` / `macroProgram` (as the bar,
`withLibs`; both run alone too, so an empty program or one with only the maps still types texts).

- **Built-ins** (VM 5): 38 `keyValue(slot)` the stock value of the map the key resolves to now (Fn layer
  while Fn is held, the active user layers, else the base map), `v0 | v1 << 8 | v2 << 16 | v3 << 24`;
  39 `textByte(n, i)` byte i of saved text n (-1 at its end); 40 `macroByte(n, i)` (-1 outside);
  41 `textRequest()` the pending `typeText` / rule TEXT request n + 1 (0 none), taken. A request wakes the
  program's TIMER 7 handler in the same pass (`text_wake`); `sys(2)` (`typing`) = timer 7 running.
- **Firmware**: a macro key `[9, mode, n, 0]` decodes to no output (`KM_TEXT_CODE`, as a text key); tables,
  their 0xFE commands and options [9] (Unicode by host OS) / [11] (while a text types) unchanged; `TEXT` /
  `MACROS` give the CAPS and built-ins and require `SCRIPT`. Older firmware keeps its native players and
  gets no library. Board 2755: flash 125,772 -> 123,028 B (-2,744), RAM 68,968 -> 67,824 B (-1,144) on x68max-2755 3b86f57.
- **Size**: text + macros 3,723 B (no constant pool, as every stdlib part); reserved timers 6 (macros),
  7 (text). The while-typing gate is always in (TEXT_TYPING=0 firmware still keeps the option stored).
- **Behaviour = the old native code**, the old firmware tests `test_text.c` / `test_macro.c` as the answer
  key: `tests/text-vm.test.js` (reference VM, the program withLibs builds) and the firmware's
  `test_textvm.c`, which replays `tests/fixtures/text_vm.h` (`node scripts/text-fixture.js`: 14 scenarios,
  1,344 passes, 4 main-loop passes per ms) on the real VM and agrees on every pass. Differences: the block
  option mutes keys (no DKS / analog cut-off as `text_gate` had); keys held before the program started are
  not seen as down; macros and texts share the program's 8 output keys; a stopped / faulted program types
  no texts.

## VM 5: the standard library, smaller (branch `libshrink`, both repos; not on hardware)

- **Only what is used** (`src/vm/stdlib/needs.js`, `withLibs({ need })`): text when a text key (any map: base,
  Fn, user layers), `typeText()` in the program or a TEXT rule; macros when a macro key; the bar when the
  program calls `flash()` / has a FLASH rule, or the bar / a mode flash is on and a HOLD rule, a MODE rule or
  `setMode()` exists. Unreadable = needed. `uploadScript` reads it (`libNeeds`), the flasher's restore and
  kbcode's "same program" agree (kbcode tries each set of libraries the keyboard program may carry). A write
  that adds a text / macro key (`setKey`, layers), engine rules, `setFirmwareOptions` (bar / flash on) or a
  profile switch calls `_ensureLibs()`: the running program is re-uploaded warm with the missing library.
- **Native fixed work** (firmware `script_lib.h`, twin `src/vm/natives.js`): 42 `typeStep(op)` the text typer
  (0 step, 1 stop, 2 typing?, 3 mid character -> finish, 4 + n start text n), 43 `macroStep(n, p)` one macro
  step (-> next p | delay << 16, -1 end, p = -1 lets go), 44 `barDraw(keys, look, rgb)` the bar's five keys.
  The programs `text-native.js`, `macros-native.js`, `holdbar-native.js` go to firmware with those CAPS; the
  whole programs (`text.js`, `macros.js`, `holdbar.js`) stay for firmware without them (`variant()`).
- **Sizes**: text 2,281 -> 832 B, macros 1,161 -> 282 B, hold bar 994 -> 602 B; firmware +1,448 B flash, +48 B RAM.
- **Same behaviour**: the text / macro scenarios give the same 1,344 passes with either form (the fixture is
  made with the native one and replayed on the firmware); tests/text-vm.test.js runs every answer key on both;
  the firmware's hold bar / mode flash tests run both bar programs; tests/stdlib-needs.test.js.

## Not done yet

- Hardware: VM 1 proven 2026-10-29 (b591c78: kb-depth-colors, typing normal, settings survived). VM 2
  (builtins 27..31, stored setup) not flashed yet.
- No user functions with recursion, no strings / floats, no `switch`, no debugging output (read variables
  with `scriptVars()` instead; the Code tab does not show them yet).
- A browser-only (web version) runner, a script simulator in the UI, a STATUS view (fault text) in the UI.
- Mouse clicks with a delay need a timer (no `click()`); no per-key colour read-back of the effect under
  the overlay.
