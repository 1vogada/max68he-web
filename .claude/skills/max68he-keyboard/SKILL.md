---
name: max68he-keyboard
description: Drive the Attack Shark X68MAX / MAX68HE keyboard through the max68he MCP server (src/mcp.js) and kbcode scripts — switches, lighting, remaps, key action maps, modes, hold bar, mode flash, mouse mode. Use whenever a task reads or changes the keyboard through the max68he tools, or writes a kbcode script.
---

# Driving the keyboard through the max68he MCP

The MCP server (`npm run mcp`, src/mcp.js) talks to the keyboard over USB HID. Every write goes to the
keyboard's flash and is paced (a call can take up to ~12 s). Tools marked "open firmware" are refused on
stock firmware: call `get_capabilities` first and use only what it lists.

## Rules

1. **Look before you write.** Read the current state (`get_key_actions`, `get_switches`, `get_firmware_options`, ...)
   before changing anything.
2. **Add to existing key maps, never replace them.** `set_key_actions` replaces the named key's whole map, and a
   kbcode script keeps the keyboard's other maps unless it calls `kb.resetKeyActions()` (never call it unless
   the user asks).
3. **A key's rules are rewritten together.** When you add a rule to a key that already has rules, restate all
   of its other rules in the same call (e.g. Esc's `In mode Mouse: leave mode Mouse` rule when you add a Tilde
   rule to Esc), or they are lost.
4. **Check before apply.** Run `run_kb_code` with `apply: false` (the default) first and show the user the
   summary of changes; apply only after that, with `apply: true`.
5. **Never flash firmware** or do anything that needs a flash without the user's explicit OK. No MCP tool
   flashes; don't look for a way around that.
6. Name the backtick key `` '`' ``, not `"Grave"`, as a value to type. The 68-key MAX68HE has no backtick key of
   its own (Esc sits there; Fn + Esc types it), so `` kb.key('`') `` is an error: to make a key type it, remap that key
   (`` kb.key('Esc').remap('`') ``). Same for F1..F12, End and Ins (X82HE Pro keys).
7. **Fn + Esc held 2 s leaves every mode**, whatever the maps say: tell the user when they seem stuck in a mode.
8. **`factory_reset` wipes every setting** (all profiles, keymaps, lighting, switches...; calibration stays). Call it only when
   the user asked for a full reset in so many words, and offer `export_profile` first. `run_self_test` presses keys and moves
   the mouse by itself: ask first and tell the user to keep nothing important focused.

## The tools by job

- **Which keyboard:** `list_keyboards` (plugged in, which one the tools use), `select_keyboard` (max68he or x82he; the X82HE
  Pro is stock firmware only).
- **Facts:** `get_info`, `get_capabilities`, `list_keys` (key names and slots), `get_options`, `get_firmware_options`,
  `get_firmware_features` (what a custom build can add; no tool builds or flashes), `get_scan_stats`, `get_key_depths`
  (live travel), `get_key_stats` / `reset_key_stats` (press counts).
- **Switches:** `get_switches`, `set_switch`, `set_all_switches` (actuation, release, rapid trigger, dead zone, in mm), `calibrate_keys`,
  `get_calibration` (progress and per-key spans, read only), `get_switch_types` / `set_switch_types` (which switch is in
  which key: stock, Gateron Jade Pro / KS-20 Orange, Wooting Lekker L60 V2 or a custom full travel / curve, so mm stay
  real millimetres on other switches; at most 3 non-stock types; open firmware feature "switchTypes"; calibrate after).
- **Lighting:** `get_lighting`, `set_lighting`, `set_board_effect`, `set_key_colors`, `set_key_overlay`,
  `get_lighting_layers` / `set_lighting_layers` (open firmware: up to three effects stacked over the lighting effect,
  each on its keys with a blend over / add / multiply / max and an opacity %; e.g. Reactive added over a wave).
- **What keys type:** `get_layer` (base, fn, fn2..fn4, l1..l3), `remap_key` (any layer, one key or many), `get_fn_layer`,
  `get_macro`, `set_macro` (text or steps; `set_macro_text` is the older text-only name), `get_text_keys`, `set_text_key`,
  `set_text_typing`.
- **Advanced keys** (mod-tap, toggle, snap tap, DKS): `get_advanced_keys`, `set_advanced_key`.
- **Key action maps and modes** (rules the keyboard runs itself): `get_key_actions`, `set_key_actions`, `get_modes`, `set_mode_name`,
  `set_mode_flash` (modes 1..32; 4..32 need key action engine 6).
- **Rules as a program (script VM 4, experimental):** `key_actions_on_vm` (the same JSON; compile only = the size of each
  form, apply = upload the densest form the keyboard runs; `modes[].layer` / `modes[].flash` go in too), `set_mode_layer`
  (a layer for any mode 1..32: only the keys it changes, `{ H: 'Left' }`, null = does nothing; replaces a kbcode script only
  with `replace: true`), `read_script_source` (a rules program comes back as its table + kbcode; a kbcode text next to maps in the program also carries `table` and `kbcode` = text + maps).
- **kbcode:** `get_kb_code_docs` (the full API as TypeScript), `run_kb_code` (check, or apply).
  `simulate_kb_code` runs a script on the PC (no keyboard needed, nothing written): its program and key action rules get a
  scenario of key presses (`press Q`, `hold Esc 3000`, `tap Q`, `wait 500`, keys joined with +) and it says what each would output.
  `preview_curve` (read only) shows a curve, `kb.curve('power', 2.2).from(0, 400).range(0, 1500)` or `{ shape, ... }`: its
  samples along the input range and its stored size. kbcode takes `kb.curve(...)` for mouse keys, gamepad settings, axisDepth, a
  sequence move and `kb.onKeyboard(fn, { curves })` (`curve('name', x)` on the keyboard, open firmware VM 5).
  Integer maths in `kb.onKeyboard` (open firmware VM 6): `sin(a)` / `cos(a)` (a in 65536ths of a turn) -> x 32768,
  `pow(t, p)` (t x 32768, p hundredths), `sqrt(v)`, `exp2(x)` (x 65536ths) / `log2(v)` (-> x 65536), `atan2(y, x)` -> 0..65535; constant
  arguments are worked out on the PC (KBCODE.md "Maths").
- **Settings and profiles:** `set_profile`, `set_options`, `set_firmware_options`, `set_polling_rate`, `set_scan_timing`,
  `export_profile`, `import_profile`; My profiles on this PC: `list_saved_profiles`, `save_profile_to_library`,
  `load_saved_profile`, `swap_profiles`, `set_profile_label`, `delete_saved_profile`, `set_profile_rules` (app-linked switching).
  `factory_reset` (confirm `"reset all"`, see rule 8).
- **Gamepad:** `get_board_gamepad`, `set_board_gamepad` (partial: only the fields given change, the curve and bindings stay. **Controller mode on / off** = `{ enabled: true }` / `{ enabled: false }`, the kind with it: `{ enabled: true, output: "xinput" }` Xbox, `output: "hid"` game controller; `keysStopTyping` = bound keys stop typing while it is on; "controller mode is not working": check `enabled` and that keys are bound; `output`: hid = game controller that works everywhere, xinput = Xbox controller for Windows games, off; a change reconnects the keyboard; Fn+Ctrl+X on the keyboard cycles the gamepad off -> on (hid) -> on (xinput) -> off (arrows blue / green, a red flash for off; firmware from 2026-11-05, older firmware only switches hid / xinput); kbcode `kb.gamepadMode({ output })`).
- **On-board settings and indicators** (open firmware, feature `indicators`): `get_onboard`, `set_onboard`: the
  Fn+Enter settings mode on / off and its timeout, learn %, key tester chatter window, and the indicator lights
  (active modes on the number keys, profile flash, Num Lock on N, fault on Esc) with every colour. The mode itself
  is used on the keyboard (Fn+Enter, tap keys, Enter, type 1 2 = 1.2 mm, Enter); what it saves shows in `get_switches`.
- **Programs on the keyboard** (open firmware with the script VM, caps `script`): `script_status` (state, fault text, sizes),
  `stop_script`, `start_script`, `read_script_source` (the kbcode / rules / blocks setup stored with it). A program is made by
  `run_kb_code` with `kb.onKeyboard(...)`; `key_actions_on_vm` runs key action rules on the VM instead of the native engine
  (experimental, replaces the program; `apply: false` only compiles).
- **Self-test** (firmware built with the temporary test tool, caps `selfTest`): `run_self_test` (see rule 8).
- **Host-driven (live, not saved):** `claim_keys`, `inject_keys`, `play_sequence`, `stop_sequence`,
  `get_sequence_status` (with text: checks a sequence without the keyboard).
- **Games plugin:** `get_games`, `set_game_mode`, `play_game`.
- **Wooting Analog SDK plugin:** `get_analog_sdk_plugin` (read only, no keyboard: is the native SDK plugin installed, depth -> 0..1, the key -> HID usage table it reports; `plugins/analog-sdk/README.md`).
- **Feature gallery:** `list_features` (every feature: firmware parts with flash / RAM cost and whether the keyboard has
  them, programs, app plugins, built-in features with their tools), `set_feature_enabled` (an app plugin on / off: takes
  effect when the app restarts; a firmware part: only marks it for the next build, the user builds and flashes in the web UI;
  kind `program`, id `main`: runs or stops the program on the keyboard at once).

## kbcode recipes

kbcode is the safest way to make several changes: one script, one check, one apply. Rules are
`kb.key(k).when(trigger).if(cond).mode(m).do(action)`; limits are 6 rule slots per key (mouse move takes 2,
3 with `speedBy` pressure / both), 16 keys, 15 conditions and 3 modes.

**Mode toggled by a chord, with a remap inside it:**
```js
const tilde = kb.mode('Tilde', { flash: 'cyan', leaveFlash: true });   // mode flash: 3x on enter, 1x on leave
kb.key('B').when('press').if({ held: ['Fn', 'LCtrl'] }).do(tilde.toggle());
tilde.remap('Esc', '`');
```

**Mouse mode:**
```js
const mouse = kb.mode('Mouse');
kb.key('M').when('hold', 3000).if({ held: ['Fn', 'LCtrl'] }).do(mouse.enter());
kb.key('RShift').when('press').if({ mode: mouse }).do(kb.mouse.button('L'));
kb.key('PgDn').when('press').if({ mode: mouse }).do(kb.mouse.button('R'));
for (const dir of ['Up', 'Down', 'Left', 'Right'])
  kb.key(dir).when('press').mode('while').if({ mode: mouse }).do(kb.mouse.move(dir.toLowerCase(), { shareSpeed: true, keepMs: 150 }));
kb.key('Esc').when('press').if({ mode: mouse }).do(mouse.leave());
```
Speed by key depth: `kb.mouse.move('up', { speedBy: 'pressure', pressFrom: 0.5, pressTo: 3.2 })`.

**Hold bar** (Home, Del, PgUp, PgDn, Right fill while a HOLD rule builds up and flash 3x when it fires):
`kb.holdBar({ on: true, color: 'cyan', escColor: 'red' })`. `escColor` is used for Esc holds (Fn + Esc 2 s,
HOLD rules on Esc); the defaults are green and red.

**Flash the column as a rule action:** `kb.key('P').when('press').if({ held: ['Fn'] }).do(kb.flash('magenta', 5))`.
Black is an error for any flash colour (0, 0, 0 means "default" on the keyboard).

**Other conditions:** `if({ notHeld: ['Fn'] })` (needs key action engine 5), `if({ notMode: 'Mouse' })`.
Triggers: `press`, `release`, `down`/`up` + mm, `hold` + ms, `tap` + ms. Output modes: `press`, `while`,
`tap`, `toggle`, `release`.

**Switches and lighting:**
```js
for (const k of kb.keys.typing) k.actuation(1.2).rapidTrigger({ press: 0.15, release: 0.15 });
kb.lighting.effect('static').color('#ff4400');
```

For anything not shown here, call `get_kb_code_docs` and follow it; don't guess API names.
