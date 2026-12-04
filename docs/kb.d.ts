// kbcode: the `kb` API for scripts that configure the Attack Shark MAX68HE (open firmware) or the X82HE Pro.
// Guide and examples: docs/KBCODE.md.
//
// HOW A SCRIPT WORKS
// - A script is plain JavaScript (loops, ifs, functions, variables). It runs once, in a sandbox: no require,
//   no process, no timers, no fetch, at most 1 second. It DESCRIBES the keyboard by calling `kb`; nothing is
//   sent while it runs. The result is a plan; "check" compares it with the keyboard and lists every change,
//   "apply" writes only what differs. Anything the script does not mention stays as it is on the keyboard.
// - Later calls win: kb.keys.all.actuation(2); kb.key('W').actuation(1)  -> W at 1 mm, the rest at 2 mm.
// - Mistakes are collected, not thrown: every problem comes back as { line, col, message }, all at once,
//   and nothing is written while there is one. Things the connected firmware can't do are errors too.
// - console.log(...) output comes back with its line number (logs).
// - Rules made with key.when(...).do(...) are NOT JavaScript callbacks: they become key action maps that the
//   keyboard itself runs, with no PC program. Script code runs once, at check / apply time, to BUILD them:
//   use loops and ifs to generate rules, not inside them.
// - kb.onKeyboard(fn) is the exception: fn's code runs ON the keyboard, while you type (loops, ifs, variables,
//   timers, live depth). It is not called on the PC: its text is compiled for the firmware's script VM, so it
//   uses a restricted JavaScript (integers only, see KeyboardApi below and docs/SCRIPT-VM.md).
//
// UNITS: distances in millimetres (key travel is about 3.5 mm), times in milliseconds, speeds 0..4.
//
// LIMITS come from the connected keyboard (its key action INFO): modes 1..3 before key action engine 6, 1..N
// from engine 6 (N as the keyboard reports, up to 32); 6 rule slots per key before engine 6 (engine 6+ gives a
// key more records of 6 slots each); 16 keys with maps and 15 conditions before engine 6 (engine 6+ reports its
// own). With no keyboard connected the check allows the most any firmware has (32 modes ...) and adds a note
// when a script needs more than the older limits; firmware features are not checked then.

/** The keyboard. The only global besides `console` and the JavaScript built-ins. */
declare const kb: KB;

/** Physical key names (MAX68HE). Names are case-insensitive; aliases: Ctrl/Shift/Alt/Win (= the left one),
 *  Escape, Backspace, Return, CapsLock, Delete, PageUp, PageDown, ArrowUp... A key keeps its physical name
 *  after a remap. A number is a slot (the matrix position, see KeyGroup.slot). The 68-key MAX68HE has no
 *  backtick key (Esc sits there; Fn + Esc types `), no F1..F12, End or Ins: kb.key('`') is an error that says
 *  so. To TYPE one of those, remap a key to it: kb.key('Esc').remap('`'), kb.key('Home').fn('F5'). */
type KeyName =
  | 'Esc' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '0' | '-' | '=' | 'Bksp' | 'Home'
  | 'Tab' | 'Q' | 'W' | 'E' | 'R' | 'T' | 'Y' | 'U' | 'I' | 'O' | 'P' | '[' | ']' | '\\' | 'Del'
  | 'Caps' | 'A' | 'S' | 'D' | 'F' | 'G' | 'H' | 'J' | 'K' | 'L' | ';' | "'" | 'Enter' | 'PgUp'
  | 'LShift' | 'Z' | 'X' | 'C' | 'V' | 'B' | 'N' | 'M' | ',' | '.' | '/' | 'RShift' | 'Up' | 'PgDn'
  | 'LCtrl' | 'LWin' | 'LAlt' | 'Space' | 'RAlt' | 'Fn' | 'RCtrl' | 'Left' | 'Down' | 'Right'
  | (string & {}) | number;

/** What a key types (remap) or a modTap / toggle / DKS binding sends: a key ('A', 'F13', 'LShift'), a chord
 *  (modifier first: 'Ctrl+C', 'Ctrl+Shift+Esc'), a function ('VolumeUp', 'VolumeDown', 'Mute', 'PlayPause',
 *  'NextTrack', 'PrevTrack', 'MouseLeft', 'MouseRight', 'MouseMiddle', 'MouseBack', 'MouseForward', 'Calculator',
 *  'LockScreen', 'ShowDesktop', 'ProfileNext', 'LedBrightnessUp', 'Fn', 'Disabled'; open firmware: 'MO1'..'MO3'
 *  (layer while held), 'TG1'..'TG3' (layer toggle), 'FwProfile1'..'FwProfile3', 'FwLightingNext',
 *  'FwRapidTriggerToggle'), a macro ('Macro2', 'Macro2:toggle', 'Macro2:hold'; 0..15), a text key ('Text3'; 0..63),
 *  or raw bytes 'raw:00002a00'. */
type KeyValue = string;
/** a switch preset of the Switch types page (src/features/switch-types/presets.js) */
type SwitchPreset = 'stock' | 'stock-vendor-curve' | 'gateron-jade-pro' | 'gateron-ks20-orange' | 'wooting-lekker-l60-v2' | string;

/** Colours: '#ff4400', 'ff4400', '#f40', 'rgb(255, 68, 0)', 'hsl(16, 100%, 50%)', a CSS name ('cyan',
 *  'orange', 'rebeccapurple', ...; 'off' = black), [r, g, b] (0..255), or kb.rgb(...) / kb.hsl(...). */
type Color = string | [number, number, number];

/** A mode (an on / off state rules test and switch; NOT a rule's .mode(how)): 'Mouse' (its name), the ModeRef
 *  from kb.mode('Mouse'), or its number: 1..3 before key action engine 6, 1..N from engine 6 (up to 32). */
type ModeName = string | ModeRef | number;

/** kb.mode(name, { flash, leaveFlash }): true = on (default colour), false = off, a colour = on in it. */
interface ModeFlash { flash?: boolean | Color; leaveFlash?: boolean | Color }

/** Remap layers: 'base' (default), 'fn' (Fn layer 1), 'fn2'..'fn4' (open firmware 'fnLayers'), 'l1'..'l3'
 *  (user layers: modes 1..3 each have one; a mode's name or ModeRef works too, modes 4..32 have no layer).
 *  { layer: 'fn', os: 'mac' } edits the Fn layer of another OS ('win' default, 'mac', 'android', 'ios'). */
type Layer = 'base' | 'fn' | 'fn1' | 'fn2' | 'fn3' | 'fn4' | 'l1' | 'l2' | 'l3' | string | ModeRef | { layer?: string; os?: 'win' | 'mac' | 'android' | 'ios' };

interface KB {
  /** 'max68he' or 'x82he' (the connected keyboard; 'max68he' with none). */
  readonly model: string;
  /** Key names per row, top to bottom, as on the board. */
  readonly layout: readonly (readonly string[])[];
  /** What the connected firmware has. With no keyboard connected known is false and has() answers true. */
  readonly firmware: {
    readonly known: boolean;
    readonly open: boolean;
    /** key action engine: 0 none, 1 maps, 2 + conditions / modes / mouse keys, 3 + shared mouse speed,
     *  4 + mouse speed by key depth (speedBy), 5 + notHeld, 6 + up to 32 modes and more rules per key,
     *  7 + typing a text from a rule (kb.type). With no keyboard connected: 4. */
    readonly engine: number;
    readonly features: readonly string[];
    /** e.g. has('keyActions'), has('dksLevels'), has('fnLayers'), has('textKeys'), has('gamepad'), has('sequence') */
    has(feature: string): boolean;
  };

  /** One key by name or slot: kb.key('W'), kb.key('Up'), kb.key(14). */
  key(name: KeyName | KeyGroup): KeyGroup;
  readonly keys: {
    /** every key */
    readonly all: KeyGroup;
    /** letters, digits, punctuation and the arrows (the web UI's "Typing" pick) */
    readonly typing: KeyGroup;
    readonly letters: KeyGroup;
    readonly digits: KeyGroup;
    readonly wasd: KeyGroup;
    readonly arrows: KeyGroup;
    /** LCtrl, LShift, LAlt, LWin, RAlt, RCtrl, RShift */
    readonly modifiers: KeyGroup;
    /** the non-typing keys: Shift, Ctrl, Alt, Win, Fn, Caps, Tab, Esc, Enter, Space, Bksp, Del, PgUp, PgDn */
    readonly mods: KeyGroup;
    /** Home, Del, PgUp, PgDn (and End, Ins where the board has them) */
    readonly nav: KeyGroup;
    /** the rows, top (0, Esc 1 2 ...) to bottom (4, LCtrl ...) */
    readonly rows: readonly KeyGroup[];
    row(n: number): KeyGroup;
    named(...names: (KeyName | KeyGroup)[]): KeyGroup;
    /** every key except these */
    except(...names: (KeyName | KeyGroup)[]): KeyGroup;
  };

  /** Make this profile (0..3) active first; everything else then goes into it. */
  profile(n: 0 | 1 | 2 | 3): KB;

  readonly lighting: Lighting;

  /** Declare (or refer to) a mode by name: an on / off state rules test with .if({ mode }) and switch with
   *  mode.enter() / .leave() / .toggle() (not a rule's .mode(how), which is how an output acts; see Rule.how).
   *  How many: modes 1..3 before key action engine 6 (they are the open firmware's user layers 1..3), 1..N from
   *  engine 6 (N as the keyboard reports, up to 32; modes 4..N have no layer of their own). Without a number it
   *  reuses the keyboard's mode of that name, else takes a free one. Needs key action engine 2.
   *  flash options (firmware feature 'modeFlash'): how the keyboard shows the mode turning on / off. The hold
   *  bar column (Home, Del, PgUp, PgDn, Right) flashes 3 times when it turns on (flash, default green) and once
   *  when it turns off (leaveFlash, default dim white #404040). Each: true = on in the default colour, false =
   *  off, a colour = on in that colour; both on by default, left as they are when not given. Black is an error
   *  (0, 0, 0 means the default on the keyboard). A firmware option per mode, saved on the keyboard. */
  mode(name: string, id?: number, flash?: ModeFlash): ModeRef;
  mode(name: string, flash: ModeFlash): ModeRef;
  /** Action: leave every mode. */
  leaveAllModes(): Action;
  /** Action (firmware feature 'modeFlash'): the hold bar column (Home, Del, PgUp, PgDn, Right) flashes `times`
   *  times (1..15, default 3) in `color` (default green; black is an error). Fires once, with any trigger and
   *  .if(); takes no .mode(). kb.key('P').when('press').if({ held: ['Fn'] }).do(kb.flash('magenta', 5)) */
  flash(color?: Color | true, times?: number): Action;
  /** Remove every key action map on the keyboard that this script does not define (default: they are kept). */
  resetKeyActions(): KB;

  /** Action: a keyboard key or chord ('Esc', 'LShift', 'Ctrl+C'; keyboard keys and modifiers only). */
  send(key: string): Action;
  /** Action: the keyboard types this text (any characters, at most 119 bytes UTF-8; how non-US characters type:
   *  firmwareOptions({ unicode })). Apply puts it in a text key: the one that already holds exactly this text,
   *  else a free one from 63 down (check says which). A number types that text key (0..63) instead.
   *  Key action engine 7. Mode press or tap (default press); it types once.
   *  kb.key('S').when('hold', 600).if({ held: 'Fn' }).do(kb.type('See you tomorrow!'))  (JSON form: { text: '...' }) */
  type(text: string | number): Action;
  readonly mouse: MouseActions;
  readonly gamepad: GamepadApi;

  /** Macro 0..15 (assign it with remap('Macro2') or fn('Macro2:toggle')). A string = { text }.
   *  text: 1..60 characters typed on the US layout; steps: [{ key, down, delayMs? }], one plain key per step.
   *  repeat 1..100 (default 1), delayMs 1..1000 between steps (default 15). */
  macro(index: number, def: string | { text?: string; steps?: { key: string; down: boolean; delayMs?: number }[]; repeat?: number; delayMs?: number }): KB;
  /** Text key 0..63: the keyboard types it (any character; at most 119 bytes UTF-8). Assign with remap('Text0'). Open firmware 'textKeys'. */
  text(index: number, text: string): KB;
  /** Play a sequence on the keyboard's own clock after the writes (apply only; check never plays). Text form of
   *  the driver: "W down; 120ms; Space tap; 30ms; release", "click L", "move 10 -5", "move 300 0 over 500ms ease out",
   *  "wheel 2". Up to 512 steps; everything is let go at the end. Open firmware 'sequence'. */
  sequence(text: string, opts?: { stopOnKey?: boolean }): KB;

  /** antiMistouch, rtStability 0..125 in steps of 25, wasdSwap (swaps WASD and the arrows). os can't be set (see Layer). */
  options(o: { antiMistouch?: boolean; rtStability?: 0 | 25 | 50 | 75 | 100 | 125; wasdSwap?: boolean }): KB;
  /** Polling rate in Hz. */
  pollingRate(hz: 8000 | 4000 | 2000 | 1000 | 500 | 250 | 125): KB;
  /** Open firmware options. Some need a newer build (feature in brackets). */
  firmwareOptions(o: {
    capsIndicator?: boolean; capsColor?: Color;
    /** snap tap when both keys are down: last pressed wins, neutral (neither), first, deeper (the one pressed further) */
    snapMode?: 'last' | 'neutral' | 'first' | 'deeper';
    statusGuide?: boolean;
    /** lighting off after N idle minutes, 0 = never */
    idleMinutes?: number;
    layerIndicator?: boolean;
    /** Fn layers 2-4 only while Fn is held */
    fnHold?: boolean;
    /** how text keys type non-US characters */
    unicode?: 'windows' | 'linux' | 'mac';
    perf?: boolean;
    /** other keys while a text key types: keep working, block, or stop the text ('textTyping') */
    textTyping?: 'keep' | 'block' | 'stop';
    /** 6KRO boot keyboard ('compatMode') */
    compatMode?: boolean;
    /** 0..10 ms ('releaseDebounce') */
    releaseDebounceMs?: number;
    /** dim after N idle minutes (0 = never) to dimPercent 0..100 ('idleDim') */
    dimMinutes?: number; dimPercent?: number;
  }): KB;
  /** = firmwareOptions({ textTyping: m }) */
  textTyping(m: 'keep' | 'block' | 'stop'): KB;
  /** Hold progress bar (firmware feature 'holdBar'): while a key action HOLD rule builds up, Home, Del, PgUp,
   *  PgDn and Right fill over its hold time and flash 3 times when it fires. on: default true; color: any
   *  colour string or [r, g, b] (default green); escColor: the colour while an Esc hold drives it (Fn+Esc
   *  leave-all-modes, a HOLD rule on Esc), default red. A firmware option, saved on the keyboard. */
  holdBar(o: { on?: boolean; color?: string | [number, number, number]; escColor?: string | [number, number, number] }): KB;

  /** Code that runs ON the keyboard (open firmware 'script'): fn is compiled, not called. Its top-level code runs
   *  once when the script starts; on(...) / every(...) register handlers that run on key events and timers. One
   *  per script; apply uploads it (stored on the keyboard, also after a replug, until the next firmware update);
   *  check shows its size against the 2032 bytes the keyboard holds and compares it with the keyboard's.
   *  null removes the keyboard's script. The subset: let / const / var (int32), arrays of integers
   *  ([0, 0, 0], new Array(n), a[i], for-of, .length), functions declared at the top (inlined, no recursion),
   *  if / else, while, do-while, for, break, continue, return, + - * / % (integer: 7 / 2 = 3), & | ^ ~ << >> >>>,
   *  comparisons, && || !, ?:, ++ --, compound assignments. Not: floats (use mm*100: 2.5 mm = 250), strings
   *  (except as names: keys, colours, modes, events), objects, closures, async, try, switch.
   *  The code cannot see the script's other variables; a handler that loops forever is stopped (the keyboard
   *  keeps typing). */
  onKeyboard(fn: ((api: KeyboardApi) => void) | null): KB;
  /** The same, with curves the code reads by name: curve('glow', depth(k)) (open firmware, script VM 5).
   *  kb.onKeyboard(({ on, led, depth, curve }) => { ... }, { curves: { glow: kb.curve('easeIn').from(0, 350).range(0, 255) } }) */
  onKeyboard(fn: (api: KeyboardApi) => void, opts: { curves?: { [name: string]: Curve } }): KB;

  /** A curve: one number into another (key depth -> speed / brightness / colour / a stick, time -> a ramp).
   *  Shapes: 'linear', 'easeIn' | 'easeOut' | 'easeInOut' (p = power, default 2), 'smooth' (smoothstep), 'sqrt',
   *  'power' (p 0.1..25.5, required), 'steps' (p = levels 2..255: 0 .. 1), or { points: [[x, y], ...] } (2..16
   *  points, x / y 0..1, x not going back). Taken by: mouse keys ({ curve }: linear, ease*, smooth, power; .range =
   *  start / max px/s, .from = pressFrom / pressTo mm with speedBy 'pressure' | 'both', else (0, rampMs)),
   *  kb.gamepad.settings({ curve }) (linear, smooth, sqrt = aggressive, 4 points = custom; .from = dead zone / full
   *  mm), kb.gamepad.axisDepth(axis, kb.curve('linear').from(mm, mm)), a sequence move { curve } (ease*, smooth,
   *  power, 4 points) and kb.onKeyboard(fn, { curves }) (every shape, on the keyboard). Shapes a place can't do
   *  yet are refused with the reason. Stored on the keyboard: 1 B + 1 B power / steps + 2 B a point + the ranges
   *  (1..5 B a number); kb.curve('easeIn') = 1 B. Preview: MCP preview_curve, POST /api/curve/preview. */
  curve(shape: CurveShape | { shape?: CurveShape; points?: Array<[number, number]>; power?: number; steps?: number }, p?: number): Curve;

  /** The on-board settings mode and the indicator lights (firmware feature 'indicators'; the schema block
   *  "onboard", saved on the keyboard). Only the fields given change; colours: any colour string or [r, g, b].
   *  settingsMode: Fn+Enter opens the settings mode (feature 'onboardSettings'); timeoutS 10..120 s;
   *  learnPercent 30..95 (L in the mode: actuation = this % of your lightest press); chatterMs 5..60 ms
   *  (key tester, feature 'keyTester'); modesIndicator / profileIndicator / numLockIndicator / faultIndicator
   *  with modesColor / profileColor / numLockColor / faultColor; the mode's own colours selectColor,
   *  barColor, okColor, errorColor.
   *  Generated: every settings block the schema marks "generate": true gets a call like this one,
   *  kb.<blockId>({ field: value, ... }), checked by the block's own field rules (types, ranges, the CAPS
   *  feature of each field); only the fields that differ are written. The keyboard's own list comes with
   *  get_kb_code_docs. */
  onboard(o: {
    settingsMode?: boolean; timeoutS?: number; learnPercent?: number; chatterMs?: number;
    modesIndicator?: boolean; modesColor?: string | [number, number, number];
    profileIndicator?: boolean; profileColor?: string | [number, number, number];
    numLockIndicator?: boolean; numLockColor?: string | [number, number, number];
    faultIndicator?: boolean; faultColor?: string | [number, number, number];
    selectColor?: string | [number, number, number]; barColor?: string | [number, number, number];
    okColor?: string | [number, number, number]; errorColor?: string | [number, number, number];
  }): KB;

  /** The bounce guard (open firmware 'bounceGuard'; the schema block "bounceGuard", saved on the keyboard): for
   *  windowMs (0..100, 0 = off) after a key springs back up near the top it only types once pressed deeper than
   *  depthCmm (20..250, 0.01 mm), so a bounce at the top doesn't type twice; releases are never delayed. keys:
   *  the guarded keys, one bit per stock slot (16 bytes). */
  bounceGuard(o: { windowMs?: number; depthCmm?: number; keys?: number[] }): KB;

  /** The bounce guard's group 2 (open firmware 'bounceGuard2'), the same fields: its own window, depth and keys,
   *  e.g. a deeper guard for the big keys. A key in group 2 (window on) uses group 2, else group 1. */
  bounceGuard2(o: { windowMs?: number; depthCmm?: number; keys?: number[] }): KB;

  /** The USB gamepad mode (open firmware 'xinput'): output 'hid' = DirectInput gamepad, works on every device
   *  (the default); 'xinput' = an Xbox 360 controller, every Windows PC game sees it with Windows' own driver
   *  (not Linux / Android / consoles: use hid there); 'off' = no gamepad on USB. Stored on the keyboard;
   *  changing it reconnects the keyboard (~2 s). Fn+Ctrl+X on the keyboard cycles the gamepad off -> on (hid)
   *  -> on (xinput) -> off (arrows blue / green, red flash off; older firmware: switches hid / xinput).
   *  kb.gamepad.settings() leaves the mode alone. */
  gamepadMode(o: { output?: 'hid' | 'xinput' | 'off' }): KB;

  /** Lighting layers 2..4 over the effect (open firmware, feature 'ledLayers'); kb.lighting.layers(list) is the usual way.
   *  layers: layer 2 first, the unlisted are off; enabled = false keeps them but shows only the effect. */
  lightingLayers(o: { enabled?: boolean; layers?: LightingLayer[] }): KB;

  /** Colour helpers: return '#rrggbb'. rgb 0..255 each; hsl: hue 0..360, saturation and lightness 0..100. */
  rgb(r: number, g: number, b: number): string;
  hsl(h: number, s: number, l: number): string;
}

/** One key or many. Every setter applies to each key and returns the same group, so calls chain:
 *  kb.keys.wasd.actuation(1.2).rapidTrigger({ press: 0.1, release: 0.1 }).color('cyan').
 *  Iterable (for...of gives one-key groups), with forEach / map / filter / some / every / at. */
interface KeyGroup extends Iterable<KeyGroup> {
  readonly length: number;
  readonly names: string[];
  readonly slots: number[];
  /** the key's name / slot when the group is one key */
  readonly name: string | undefined;
  readonly slot: number | undefined;
  forEach(fn: (key: KeyGroup, i: number) => void): void;
  map<T>(fn: (key: KeyGroup, i: number) => T): T[];
  filter(fn: (key: KeyGroup, i: number) => boolean): KeyGroup;
  some(fn: (key: KeyGroup, i: number) => boolean): boolean;
  every(fn: (key: KeyGroup, i: number) => boolean): boolean;
  at(i: number): KeyGroup | undefined;
  has(name: KeyName): boolean;
  except(...names: (KeyName | KeyGroup)[]): KeyGroup;
  and(...names: (KeyName | KeyGroup)[]): KeyGroup;

  // ---- magnetic switch settings (per profile) ----
  /** Actuation point in mm, 0.1..3.4. */
  actuation(mm: number): KeyGroup;
  /** Release point in mm (used while rapid trigger is off), 0.1..3.4. */
  release(mm: number): KeyGroup;
  /** Bottom dead zone in mm, 0..3.4. */
  deadZone(mm: number): KeyGroup;
  /** true / false, or on with sensitivities: press / release 0.01..4 mm; continuous (open firmware): stays armed until the key is fully up. */
  rapidTrigger(on?: boolean | { press?: number; release?: number; continuous?: boolean }): KeyGroup;
  /** All at once: { actuation, release, rapidTrigger, rtPress, rtRelease, continuousRt, deadZone }. */
  switches(s: { actuation?: number; release?: number; rapidTrigger?: boolean; rtPress?: number; rtRelease?: number; continuousRt?: boolean; deadZone?: number }): KeyGroup;
  /** Which switch is in these keys (open firmware, feature "switchTypes"; for every profile): a preset
   *  ('stock', 'stock-vendor-curve', 'gateron-jade-pro', 'gateron-ks20-orange', 'wooting-lekker-l60-v2') or your
   *  own model: fullMm 1..6 (full travel), spanPct 40..250 (magnet strength vs the stock switch, default 100),
   *  shape (travel curve, default 'linear'), exponent 0.1..25.5. Actuation / rapid trigger mm then mean real
   *  millimetres on that switch. At most 3 switch types besides stock at once. */
  switchType(s: SwitchPreset | { fullMm: number; spanPct?: number; shape?: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'smooth' | 'sqrt' | 'power'; exponent?: number }): KeyGroup;

  // ---- what the key types ----
  /** Remap on a layer (default the base layer): remap('Esc'), remap('Ctrl+C', 'fn2'). With a mode as the layer,
   *  remap('Left', nav) writes that mode's user layer (modes 1..3 only): a keymap entry, like the Remap page's
   *  layers. Compare nav.remap('H', 'Left') (ModeRef.remap), which makes a key action RULE that the keyboard
   *  runs while the mode is on (any mode 1..32, any action, not just a key). Check: "H on mode Nav's layer: Left"
   *  vs "Key map H: In mode Nav, press: Left". */
  remap(value: KeyValue, layer?: Layer): KeyGroup;
  /** = remap(value, n === 1 ? 'fn' : 'fn' + n): what Fn + this key does (Fn layers 2..4: open firmware). */
  fn(value: KeyValue, n?: 1 | 2 | 3 | 4): KeyGroup;

  // ---- per-key colour ----
  /** This key's colour in the stored picture (kb.lighting.picture). Keys without one get the picture's fill. */
  color(c: Color): KeyGroup;

  // ---- advanced keys (one kind per key; they set the key's base mapping themselves, so no remap on 'base' too) ----
  /** Tap sends `tap`, holding past holdMs (10..2550, default 200) sends `hold`. */
  modTap(hold: KeyValue, tap: KeyValue, holdMs?: number): KeyGroup;
  /** A press latches `key` (default: the key's own name) down, the next press lets go; repeat re-sends it while latched. */
  toggle(key?: KeyValue | { repeat?: boolean }, opts?: { repeat?: boolean }): KeyGroup;
  /** Snap tap (SOCD) with the other key: pressing one lets go of the other. One key in this group. */
  snapTap(other: KeyName | KeyGroup): KeyGroup;
  /** Dynamic keystroke. Multi-level (open firmware 'dksLevels'): keys = up to 4 bound keys ('none' = unbound);
   *  levels 1..8, each deeper (0.05..5 mm) with per bound key what happens going down past it and coming back up
   *  ('none' | 'tap' | 'press' | 'hold' | 'release'); gapMm 0..1 (default 0.1).
   *  Or the stock 2-point form: cells [A press past point 1, B past point 2, C release past 2, D release past 1],
   *  each 0 nothing, 1 tap, 2 press, 3 hold. */
  dks(def:
    | { keys: string[]; levels: { depthMm: number; actions?: { down?: DksAction; up?: DksAction }[] }[]; gapMm?: number }
    | { firstPointMm: number; secondPointMm: number; bindings: { key: KeyValue; cells: [number, number, number, number] }[] }): KeyGroup;
  /** Back to a plain key (no snap tap, mod-tap, toggle or DKS). */
  plain(): KeyGroup;

  // ---- on-board gamepad (open firmware 'gamepad') ----
  /** Bind to a gamepad target, null to unbind: 'lx-' 'lx+' 'ly-' (left stick up) 'ly+' 'rx-' 'rx+' 'ry-' 'ry+' 'lt' 'rt'
   *  'a' 'b' 'x' 'y' 'lb' 'rb' 'back' 'start' 'ls' 'rs' 'up' 'down' 'left' 'right' 'mouse-left' 'mouse-right' 'mouse-up'
   *  'mouse-down' 'mouse1' 'mouse2' 'mouse3' 'wheel-up' 'wheel-down'. */
  bindGamepad(target: string | null): KeyGroup;

  // ---- key action maps: rules the keyboard runs itself (open firmware 'keyActions') ----
  /** Start a rule. Triggers: 'press' (passes the light press depth), 'release' (back all the way up),
   *  'down' / 'past' + mm 0.1..4 (goes deeper than that), 'up' / 'above' + mm (comes back above it),
   *  'hold' + ms 10..10000 (still down that long after the press), 'tap' + ms (let go within ms). */
  when(trigger: 'press' | 'release'): Rule;
  when(trigger: 'down' | 'past' | 'up' | 'above', mm: number): Rule;
  when(trigger: 'hold' | 'tap', ms: number): Rule;
  /** The key's map settings: press depth 0.01..4 mm (default 0.3), gap 0.01..0.5 mm (default 0.1, hysteresis),
   *  alsoType: the key still types its own key too (default false: a key with a map stops typing, except when
   *  none of its rules' if is true at the press). */
  actionMap(opts: { press?: number; gap?: number; alsoType?: boolean }): KeyGroup;
}

type DksAction = 'none' | 'tap' | 'press' | 'hold' | 'release';

/** A rule being built: key.when(...).if(...).how(...).do(action). Nothing happens until .do(). Limits the
 *  keyboard enforces (and check reports; see LIMITS at the top): 6 rule slots per key before engine 6 (a
 *  mouse.move / scroll rule takes 2), 16 keys with maps, 15 different conditions across all maps. Conditions can
 *  only test held / not held keys and modes (and/not), not "or" (make two rules) and not a depth (use when('down', mm)). */
interface Rule {
  /** Only while this holds: held = 1..3 keys that must be down (not the rule's own key); notHeld = keys that must
   *  be up (key action engine 5; held + notHeld at most 3 keys); mode = all these modes on; notMode = none of these
   *  on. Several .if() calls add up (and). */
  if(cond: { held?: KeyName | KeyName[]; notHeld?: KeyName | KeyName[]; mode?: ModeName | ModeName[]; notMode?: ModeName | ModeName[] }): Rule;
  /** How the output acts (the driver's rule "mode"; NOT a kb.mode: "only in mode X" is .if({ mode: X })).
   *  Same as .how(how), the clearer name. 'press' (on until the key is up), 'while'
   *  (only while the trigger holds), 'tap' (a short tap, or once), 'toggle' (flips on / off), 'release' (turns it off).
   *  Defaults: press / hold -> press, down -> while, up / tap / release -> tap; jump / glide / wheel happen once
   *  (tap or press); mouse.move / scroll -> while; mode enter / leave / toggle -> press ('while' + enter = only
   *  while held). kb.flash takes none (it fires once; an error with .mode()). */
  mode(how: 'press' | 'while' | 'tap' | 'toggle' | 'release'): Rule;
  /** = .mode(how): how the output acts. kb.key('C').when('down', 2.5).how('toggle').do(kb.send('LCtrl')) */
  how(how: 'press' | 'while' | 'tap' | 'toggle' | 'release'): Rule;
  /** Add the rule (one per action). Returns the rule so more .do() calls can follow. A string is kb.send(string). */
  do(...actions: (Action | string)[]): Rule;
}

type CurveShape = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'smooth' | 'sqrt' | 'power' | 'steps' | 'points';
/** kb.curve(...): each call returns a new curve. Input / output ranges are whole numbers in the place's units
 *  (mm where a place takes mm; on the keyboard: depth mm*100, ms, colour 0..255); outside the input range the
 *  output stays at its end. */
interface Curve {
  /** the input range: x = from gives the start, x = to the end (from > to runs backwards) */
  from(from: number, to: number): Curve;
  /** the output range (default 0..32768) */
  range(from: number, to: number): Curve;
  /** y -> 1 - y (deeper = dimmer) */
  invert(on?: boolean): Curve;
}

/** An output of a rule. Also accepted: the driver's JSON form, e.g. { key: 'Esc' }, { mouseKeys: 'up', max: 800 },
 *  { text: 'hi' } (= kb.type('hi')). */
interface Action { readonly [field: string]: unknown }

interface ModeRef {
  readonly name: string;
  enter(): Action;
  leave(): Action;
  toggle(): Action;
  /** In this mode, `key` acts as `action`: a key action RULE (when 'press', if: { mode }; 'while' for mouse
   *  move / scroll); a string is a key: nav.remap('H', 'Left'). Works for any mode and any action. Not the same as
   *  kb.key('H').remap('Left', nav), which writes the mode's user layer (modes 1..3; see KeyGroup.remap). */
  remap(key: KeyName, action: Action | string): ModeRef;
}

interface MouseActions {
  /** Mouse button 'L' | 'R' | 'M' (or 'L+R'); default 'L'. */
  button(b?: string): Action;
  /** Accelerating pointer while the rule is on (engine 2); options left out take the defaults in brackets (check
   *  shows them). px/s 10..2550: start (100) -> max (1200) over rampMs
   *  0..10000 (1000) along curve 'linear' | 'easeIn' (default) | 'easeOut' | 'easeInOut' | 'sine' | 'expo' | 'smooth' |
   *  'sqrt' | 'steps'; power: ease 0.1..25.5 (2), expo -20..20 not 0 (5); steps: 2..255 levels (4); invert: true. shareSpeed (engine 3): the speed built up is shared between
   *  directions and kept keepMs 0..1000 (150) after the last one is let go. speedBy (engine 4): 'time' (default: the
   *  speed builds over rampMs), 'pressure' (the speed follows how deep the key is between pressFrom and pressTo mm,
   *  0 <= from < to <= 4, 0.1 mm steps, default 0.5 -> 3.2: start speed at from, max at to and deeper, no movement
   *  while shallower than from; rampMs / shareSpeed / keepMs do nothing) or 'both' (the depth sets the top speed,
   *  the rampMs ramp builds up to it; shareSpeed shares the ramp). Takes 2 of a key's 6 rule slots, 3 with
   *  speedBy 'pressure' or 'both'. */
  move(dir: 'up' | 'down' | 'left' | 'right', opts?: MouseKeysOptions): Action;
  /** The wheel, the same way: notches/s 0.1..25.5, start 2 -> max 10. */
  scroll(dir: 'up' | 'down', opts?: MouseKeysOptions): Action;
  /** Move the pointer at once by dx, dy (-128..127 px; down is +dy). Happens once. */
  jump(dx: number, dy: number): Action;
  /** Glide dx, dy (-512..508 px, 4 px steps) over ms 10..2550 (sine curve). Happens once. */
  glide(dx: number, dy: number, ms: number): Action;
  /** Wheel notches, up is + (-128..127, not 0). Happens once. */
  wheel(n: number): Action;
}

interface MouseKeysOptions {
  start?: number; max?: number; rampMs?: number;
  curve?: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'sine' | 'expo' | 'smooth' | Curve;
  power?: number; shareSpeed?: boolean; keepMs?: number;
  /** what sets the speed (engine 4 for 'pressure' / 'both'); pressFrom / pressTo only with those */
  speedBy?: 'time' | 'pressure' | 'both'; pressFrom?: number; pressTo?: number;
}

interface GamepadApi {
  /** Action: a gamepad button 'A' 'B' 'X' 'Y' 'LB' 'RB' 'Back' 'Start' 'LS' 'RS' 'Up' 'Down' 'Left' 'Right'. */
  button(b: string): Action;
  /** Action: a stick direction or trigger at percent 1..100: axis 'LX-' 'LX+' 'LY-' (left stick up) 'LY+' 'RX-' 'RX+' 'RY-' 'RY+' 'LT' 'RT'. */
  axis(axis: string, percent: number): Action;
  /** Action: the axis follows the key's depth from `from` to `to` mm (0 <= from < to <= 4, 0.1 mm steps). Mode press, while or toggle. */
  axisDepth(axis: string, from: number, to: number): Action;
  /** The same with kb.curve('linear').from(fromMm, toMm) (the shape is the gamepad settings' curve). */
  axisDepth(axis: string, curve: Curve): Action;
  /** On-board gamepad settings (open firmware 'gamepad'): enabled, keysStopTyping, curve 'linear' | 'smooth' |
   *  'aggressive' | 'instant' | 'custom', deadzoneMm < fullMm (0..4), buttonMm, mouseSpeed 20..5100 px/s;
   *  with 'gamepadPlus': points (4 x [x, y] 0..255, curve 'custom'), antiDeadzone 0..100, square, snappy, diagonalDeg 0 | 10..80. */
  settings(s: {
    enabled?: boolean; keysStopTyping?: boolean; curve?: 'linear' | 'smooth' | 'aggressive' | 'instant' | 'custom' | Curve;
    deadzoneMm?: number; fullMm?: number; buttonMm?: number; mouseSpeed?: number;
    points?: [number, number][]; antiDeadzone?: number; square?: boolean; snappy?: boolean; diagonalDeg?: number;
  }): GamepadApi;
  /** = kb.key(key).bindGamepad(target) */
  bind(key: KeyName, target: string | null): GamepadApi;
}

interface Lighting {
  /** Effect by name (case and spaces don't matter) or mode number. Stock: Static, Breathing, Spectrum, Wave,
   *  Ripple, Star dots, Flow, Key shadow, Layers, Sine, Spring, Neon, Picture (the per-key colours), Radiant,
   *  Loop, Colour grid, Snowfall, Meteor, Silent snow. Open firmware: Random rainbow, Droplet, Reactive,
   *  Ripple (firmware), Heatmap, Key depth, Starlight, Rain, Fire, Aurora, Splash, Trampoline, Liquid dye, Frost,
   *  Lava lamp, Charge shot, Impact, Sparks, Lightning, Gravity, Squeeze, Actuation trainer, WASD gauge,
   *  Spotlight, Pressure paint. opts may set color, speed, brightness, direction, option, rainbow. */
  effect(name: string | number, opts?: { color?: Color; speed?: number; brightness?: number; direction?: string; option?: number; rainbow?: boolean }): Lighting;
  /** The effect's colour (rainbow off). */
  color(c: Color): Lighting;
  /** Rainbow colours instead of one colour. */
  rainbow(on?: boolean): Lighting;
  /** 0..4, 4 = fastest */
  speed(n: number): Lighting;
  /** 0..4, 4 = brightest */
  brightness(n: number): Lighting;
  /** Wave: Right Left Down Up; Flow: Zigzag Spiral; Spring: Outward Inward; Neon: Right Left; Loop: CCW CW. */
  direction(d: string): Lighting;
  /** The raw effect option 0..15. */
  option(n: number): Lighting;
  /** Which stored picture (0..4) key.color() paints; fill = keys without a colour (default black); show (default
   *  true) makes it the lighting unless the script picks another effect. A picture can't be read back from the
   *  keyboard, so it is written on every apply. */
  picture(n: number, opts?: { fill?: Color; show?: boolean }): Lighting;
  /** Lighting layers 2.. over the effect (open firmware, feature 'ledLayers'), in order: the first is layer 2;
   *  layers not listed are switched off (an empty list = no layers). Each is drawn on the keyboard: any effect
   *  the firmware draws itself (e.g. 'Reactive', 'Ripple', 'Starlight', 'Per-key colour', 'Wave', 'Gravity'),
   *  on its keys only, blended over what is under it. opts.enabled = false keeps them but shows only the effect.
   *  Same as kb.lightingLayers({ enabled, layers }). */
  layers(list: LightingLayer[], opts?: { enabled?: boolean }): Lighting;
}

/** One lighting layer (kb.lighting.layers). Defaults: on, speed 3, brightness 4, colour white, blend 'over',
 *  opacity 100, every key. */
interface LightingLayer {
  effect: string | number;
  on?: boolean;
  /** 0..4, 4 = fastest */
  speed?: number;
  /** 0..4, 4 = brightest */
  brightness?: number;
  color?: Color;
  rainbow?: boolean;
  /** Wave: 0 right, 1 left, 2 down, 3 up */
  direction?: number;
  /** over: covers what is under; add: adds light (reactive effects over a base); multiply: tints / darkens;
   *  max: the brighter of the two */
  blend?: 'over' | 'add' | 'multiply' | 'max';
  /** 0..100 % */
  opacity?: number;
  /** 'all' (default), or keys: names, kb.keys groups, key objects */
  keys?: 'all' | KeyName | KeyGroup | (KeyName | KeyGroup)[];
}

/** What kb.onKeyboard code can call (names work with or without destructuring them from the parameter).
 *  Values are int32. Key = a name like 'Space' (resolved when compiled) or a slot number (key('W') gives it).
 *  Depths are mm*100 (0..350), times ms. Colours: a name / '#rrggbb' (when compiled), or 0xRRGGBB from
 *  rgb() / hsv(); a negative colour = off (the lighting effect shows through again). */
interface KeyboardApi {
  /** Handlers (top level only). 'press' / 'release' (key = '*' for any key), 'down' / 'up' (the key passes
   *  depth mm*100 going down / comes back above it), 'hold' (still pressed `param` ms after the press, once),
   *  'timer' (key = timer id 0..7, started by timer()). The handler may take the key's slot: (k) => { ... }.
   *  A key may be a list: on('press', ['W', 'A'], fn). */
  on(event: 'press' | 'release', key: KeyName | KeyName[] | '*', handler: (slot: number) => void): void;
  on(event: 'down' | 'up', key: KeyName | KeyName[], depth: number, handler: (slot: number) => void): void;
  on(event: 'hold', key: KeyName | KeyName[], ms: number, handler: (slot: number) => void): void;
  on(event: 'timer', id: number, handler: () => void): void;
  /** Every ms milliseconds (1..60000); a run that is still busy is not queued twice. */
  every(ms: number, handler: () => void): void;

  /** How deep the key is now, mm*100 (0 = up, 350 = bottom). */
  depth(key: KeyName | number): number;
  /** 1 while the key is pressed (its own actuation point / rapid trigger), else 0. */
  pressed(key: KeyName | number): number;
  /** ms since the key went down, 0 when up. */
  held(key: KeyName | number): number;
  /** ms since the keyboard started. */
  now(): number;
  /** Active modes as bits: bit 0 = mode 1 (1..3 user layers, 4..32 key action modes; VM 2). */
  modes(): number;
  /** 1 if the mode (name from kb.mode(...) or 1..32) is on. */
  modeOn(mode: string | number): number;
  /** 0..n-1 */
  random(n: number): number;
  min(a: number, b: number): number;
  max(a: number, b: number): number;
  abs(a: number): number;
  /** 0xRRGGBB from hue 0..359, saturation 0..255, value 0..255. */
  hsv(h: number, s: number, v: number): number;
  /** 0xRRGGBB from 0..255 each. */
  rgb(r: number, g: number, b: number): number;
  /** A key's slot (constant). */
  key(name: KeyName): number;
  /** A key's HID usage (constant), for tap / press / release with a variable. */
  usage(name: string): number;

  /** Type a key for 15 ms: a name ('A', 'Enter', 'Ctrl+C': every part) or a HID usage number. */
  tap(key: string | number): number;
  /** Hold a key until release(key) / releaseAll() / the script stops. */
  press(key: string | number): number;
  release(key: string | number): number;
  /** Keys and mouse buttons held by the script. */
  releaseAll(): number;
  /** Move the pointer (pixels, y down +). */
  mouseMove(dx: number, dy: number): number;
  /** 'left' | 'right' | 'middle' or bits 1..7; down 1 / 0. */
  mouseButton(button: 'left' | 'right' | 'middle' | number, down: number | boolean): number;
  /** Notches, up +. */
  wheel(n: number): number;
  /** On-board gamepad button 'a' 'b' 'x' 'y' 'lb' 'rb' 'back' 'start' 'ls' 'rs' 'up' 'down' 'left' 'right'. */
  padButton(button: string, on: number | boolean): number;
  /** Gamepad axis 'lx-' 'lx+' 'ly-' 'ly+' 'rx-' 'rx+' 'ry-' 'ry+' 'lt' 'rt' at 0..100 %. */
  padAxis(axis: string, percent: number): number;
  /** Turn a mode on / off / 'toggle' (default on): 1..3 user layers, 4..32 key action modes (VM 2). */
  setMode(mode: string | number, on?: boolean | number | 'toggle'): number;
  /** The key's LED over the lighting effect (negative = off again). */
  led(key: KeyName | number, color: string | number): number;
  ledOff(key: KeyName | number): number;
  /** Every LED (negative = all off). */
  ledAll(color: string | number): number;
  ledClear(): number;
  /** One-shot timer id 0..7 after ms (1..600000): fires on('timer', id). Again = restart. */
  timer(id: number, ms: number): number;
  stopTimer(id: number): number;
  /** The key stops typing (its events and depth still reach the script); on = false types again. */
  mute(key: KeyName | number, on?: boolean | number): number;
  /** Plays the sequence uploaded last (kb.sequence / play sequence), from the start. */
  playSequence(): number;

  // VM 2 (firmware SC_VM_VERSION 2; the driver refuses these on an older keyboard)
  /** Type saved text 1..64 (Text keys) through the keyboard's text player; the host-Unicode option applies. */
  typeText(n: number): number;
  /** Tap a media key: 'VolumeUp' 'VolumeDown' 'Mute' 'PlayPause' 'Next' 'Prev' 'Stop' 'BrightnessUp'
   *  'BrightnessDown' 'Calculator' 'Mail' 'Browser', or a consumer usage 1..0x3FF; 0 = up. */
  media(key: string | number): number;
  /** Flash the hold bar column times 1..15 in a colour (default green), like the key action FLASH output. */
  flash(times: number, color?: string | number): number;
  /** Firmware options byte i (fw_opts_t, as 0xFE options), -1 past the end. */
  setting(i: number): number;
  /** The active profile 0..3. */
  profile(): number;
  /** The PC's keyboard LEDs: bit 0 Num Lock, bit 1 Caps Lock, bit 2 Scroll Lock. */
  hostLeds(): number;
  /** 1 while a text is being typed. */
  typing(): number;
  /** VM 5: the stock key value the key has now (Fn layer while Fn is held, user layers, else the base map),
   *  v0 | v1 << 8 | v2 << 16 | v3 << 24 (e.g. a text key [11, 0, n, 0], a macro key [9, mode, n, 0]). */
  keyValue(key: KeyName | number): number;
  /** VM 5: byte i of saved text n (0..63, UTF-8), -1 at / past its end. */
  textByte(n: number, i: number): number;
  /** VM 5: byte i (0..255) of saved macro n (0..15), -1 outside. */
  macroByte(n: number, i: number): number;
  /** VM 5: the pending typeText / rule text request n + 1 (0 = none), taken. The keyboard's own text
   *  program uses it (timer 7); a script rarely needs it. */
  textRequest(): number;
  /** VM 5, caps textStep: the keyboard's text typer, one step every call (the text library steps it on
   *  timer 7): op 0 the next key down / up of the text (UTF-8, the US layout or the Unicode method of
   *  options [9]) -> 1 stepped, 0 no text, -1 it ended; 1 stop (keys up); 2 -> 1 while typing; 3 -> 1 mid
   *  character (it ends after it), else 0; 4 + n starts text n (0..63) -> 1, 0 when it is empty. */
  typeStep(op: number): number;
  /** VM 5, caps macroStep: macro n's (0..15) step at byte p: its key pressed / released -> the next p |
   *  delay ms << 16, -1 at its end; p = -1 lets go of every key the macro holds. */
  macroStep(n: number, p: number): number;
  /** VM 5, caps barDraw: the hold bar's five keys on the top layer: keys = their slots (bytes 0..3, the
   *  fifth in look's byte 0), look bits 8..9 0 off / 1 a bar (bits 12.. the fill, 255 a key) / 2..3 a
   *  flash (bits 12.. its ledTop level), in colour 0xRRGGBB. */
  barDraw(keys: number, look: number, color: number): void;
  // VM 5 (open firmware with caps barProgram): what the hold bar / mode flash program reads and draws with
  // (the standard library's bar, src/vm/stdlib/holdbar.js; the driver adds it to every program).
  /** The hold bar's input: bits 0..10 permille of the pending HOLD rule closest to firing (0 = none),
   *  bit 11 an Esc hold, bit 12 a HOLD rule fired since the last call (taken), bit 13 that one was Esc. */
  barHold(): number;
  /** Modes the rules turned on (leave 0) / off (leave 1) since the last call with that argument (taken), bit n-1 = mode n. */
  modeChanges(leave: number): number;
  /** Mode n's own flash setting: -1 none (options / defaults apply), -2 that flash is off, else 0xRRGGBB (0 = default). */
  modeFlashColor(mode: number, leave: number): number;
  /** A requested flash (flash(), a FLASH rule) since the last call (taken): 0 none, else times << 24 | 0xRRGGBB. */
  takeFlash(): number;
  /** The top layer, drawn over everything after the idle fade: level 0 off, 1..255 blended over the
   *  lighting, 256 + l: l over black. Returns 1, or 0 when its 8 LEDs are taken. */
  ledTop(key: string | number, color: string | number, level: number): number;

  // VM 5: the shared curve (curve.c)
  /** x through a curve: a name from kb.onKeyboard(fn, { curves }), or a shape 'linear' | 'easeIn' | 'easeOut' |
   *  'easeInOut' | 'smooth' | 'sqrt' with constant ranges: curve('easeIn', depth(k), 0, 350, 0, 255). */
  curve(name: string, x: number, from?: number, to?: number, outFrom?: number, outTo?: number): number;

  // VM 6: integer maths (the firmware's curve.h, needs open firmware with script VM 6). An angle is in 65536ths
  // of a turn (16384 = 90 degrees; any number, it wraps); Q15 = x 32768 (32768 = 1.0); Q16 = x 65536. With
  // constant arguments they are worked out when the code is compiled (any VM).
  /** sin(angle) in Q15: -32768..32768 (within 1). sin(16384) = 32768. */
  sin(angle: number): number;
  /** cos(angle) in Q15. cos(0) = 32768. */
  cos(angle: number): number;
  /** t^(p / 100) in Q15: t 0..32768 (clamped), p in hundredths 0..10000 (clamped). pow(16384, 200) = 8192 (0.5^2). */
  pow(t: number, p: number): number;
  /** floor(sqrt(v)); 0 for v < 0 (Math.sqrt(v) means the same here). */
  sqrt(v: number): number;
  /** 2^(x / 65536) rounded: exp2(10 * 65536) = 1024; 0 below 0.5, 2147483647 above 2^31. exp2(x + 15 * 65536) is Q15. */
  exp2(x: number): number;
  /** log2(v) in Q16 for v >= 1 (log2(1024) = 655360, within 6); -2147483648 for v < 1. exp2(log2(v)) = v. */
  log2(v: number): number;
  /** The angle of (x, y): 0..65535 (0 = +x, 16384 = +y), within 1; 0 for (0, 0). */
  atan2(y: number, x: number): number;
}

declare const console: { log(...args: unknown[]): void; warn(...args: unknown[]): void; error(...args: unknown[]): void };
