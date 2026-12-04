// Every built-in page, in nav order: one App.page(...) each (web/page-core.js says what the fields
// mean). files load the first time the page opens, in order. A page mounts when its module runs
// (App.page.define), so its module comes last, after what it uses.
// Plugins add their pages with App.page too.
//
// Nav groups, by what the user wants to do (2026-10-29 regroup; every older id still opens its page,
// tests/page-registry.test.js checks the list):
//   Start · Switches & feel · Keys & layers · Behaviour · Lighting · Gamepad & mouse · Tools & stats ·
//   Firmware & features · Settings
(() => {
  const { page } = window.App;
  const EFFECTS = ['effect-info.js'];
  const LIGHT = [...EFFECTS, 'recent-colours.js'];
  // Settings' module draws General, AI assistant, Reset, and the Calibration (Switches) and Speed (Key stats) tabs
  const SETTINGS = ['ui/schema-form.js', 'pages/settings.js'];

  page({ id: 'quick', group: 'Start', label: 'Quick settings', icon: '⚡', board: false, files: [...EFFECTS, 'ui/controller-mode.js', 'pages/quick.js'],
    hint: 'The settings you change most, at a glance. Click a card to open its page.' });
  page({ id: 'profiles', group: 'Start', label: 'My profiles', icon: '▣', board: false, files: ['pages/profiles.js'],
    hint: 'The keyboard keeps four profiles on board; the active one is what every page shows and edits. Back one up to a file or load one from a file.' });

  // Switches: Actuation point + Rapid trigger were two pages on one form (merged; 'switches' opens it)
  const SWITCHES = ['switch-viz.js', 'switch-viz-panels.js', 'pages/switches.js'];
  page({ id: 'actuation', group: 'Switches & feel', label: 'Switches', tab: 'Actuation point', title: 'Switches', icon: '⇣',
    selects: 'many', aliases: ['switches'], files: SWITCHES,
    hint: 'How far a key goes down before it types. Select keys on the board (drag across keys to select many, or use the quick picks), set the values below, then Save. A short bar on a key means it fires early.' });
  page({ id: 'rt', parent: 'actuation', label: 'Rapid trigger', selects: 'many', files: SWITCHES,
    hint: 'With rapid trigger a key fires again as soon as it moves back up a little, instead of at a fixed point: great for fast repeated presses. Select keys, switch it on, set how far a key must move, then Save. Keys show press / release sensitivity.' });
  // Switch types (open firmware): which switch is in which key, so the mm above are real on other switches
  page({ id: 'switch-types', parent: 'actuation', label: 'Switch types', selects: 'many', openFw: true, api: 2, aliases: ['switch-presets'],
    files: ['pages/switch-types.css', 'pages/switch-types.js'],
    hint: 'Fitted other Hall-effect switches (Gateron, Wooting Lekker…)? Select their keys, pick the switch, Apply: the keyboard then measures their real travel, so actuation and rapid trigger stay true millimetres. Open firmware.' });
  // Learn (open firmware): the keyboard measures how deep you press and sets the actuation from it
  page({ id: 'learn', parent: 'actuation', label: 'Learn', selects: 'many', openFw: true, aliases: ['learn-actuation'],
    files: ['pages/learn.css', 'pages/learn.js'],
    hint: 'Let your typing set the actuation. Learn as I type: the app tunes each key by itself while you type anywhere (minitype too). Or select keys (or All), Start, press them, Save: every selected key gets the share you pick of your lightest press. Open firmware.' });
  // Bounce guard (open firmware): a key springing back up types once, releases never delayed
  page({ id: 'bounce', parent: 'actuation', label: 'Bounce guard', selects: 'many', openFw: true, aliases: ['debounce', 'chatter'],
    files: ['pages/bounce.js'],
    hint: 'A key that bounces when it springs back up (the spacebar most) can type twice. Set a guard window and depth, select keys and Guard them: for that window a key only types past the guard depth. Releases are never delayed. Open firmware.' });
  // Calibration was a panel of Settings; it is about how the switches measure, so it is a Switches tab now
  page({ id: 'calibration', parent: 'actuation', label: 'Calibration', board: false, aliases: ['calib'], files: SETTINGS,
    hint: 'Measures each key\'s real travel so the same depth means the same on every key. Open firmware.' });
  page({ id: 'travel', group: 'Switches & feel', label: 'Analog view', icon: '◎', aliases: ['depth'], files: ['pages/travel.js'],
    hint: 'Press keys: the fill shows how far each key is down, live, and the white line is its actuation point. Nothing here changes settings.' });

  // Remap's tabs are its layer row (keymap.js), not the usual tab row; it edits text keys in place
  const REMAP = ['remap-presets.js', 'remap-palette.js', 'layers.js', 'pages/keymap.js'];
  page({ id: 'keymap', group: 'Keys & layers', label: 'Remap', aliases: ['remap'], icon: '⌨', selects: 'one', tabRow: false, needs: ['texts'], files: REMAP,
    hint: 'Click a key to choose what it sends. Highlighted keys send something other than their label.' });
  page({ id: 'fn', parent: 'keymap', label: 'Fn layer', selects: 'one', needs: ['texts'], files: REMAP,
    hint: 'What each key does while Fn is held. There are four Fn layers: on the keyboard Fn + Home / Del / PgUp / PgDn picks which one Fn uses. Keys left empty do what they do without Fn. Click a key to change it.' });
  page({ id: 'layers', parent: 'keymap', label: 'Layers', selects: 'one', openFw: true, needs: ['texts'], files: REMAP,
    hint: 'Three extra keymaps you reach with layer keys: put MO1-3 (held) or TG1-3 (switch on and off) on a key in Remap. Keys left empty here do what the layer below does. Click a key to change it.' });

  // the Key wizard shares the Gamepad page's live depth stream (App.gamepad, pages/analog.js)
  page({ id: 'wizard', group: 'Behaviour', label: 'Key wizard', aliases: ['blocks', 'kbcode'], icon: '✎', needs: ['analog'],
    files: ['key-wizard.css', 'kb-code.css', 'glide-core.js', 'key-actions-core.js', 'switch-viz.js', 'mode-flash-option.js',
      'ka-picker.js', 'key-wizard-steps.js', 'key-blocks.js', 'kb-ide-core.js', 'kb-code.js', 'kb-sim.js', 'pages/wizard.js'],
    hint: () => (document.body.dataset.kw === 'code'
      ? 'Describe the keyboard in a short script: keys, actuation, layers, lighting, macros, key actions. Check shows what would change; Apply writes it. Click a key on the board to put its name in the script.'
      : 'Per key, say what happens at which depth or after how long it is held: keys, gamepad and mouse. Click a key, pick a starting point and answer the questions.') });
  page({ id: 'advanced', group: 'Behaviour', label: 'Advanced keys', icon: '⧉', selects: 'one',
    files: ['dks-editor.js', 'adv-active.js', 'pages/advanced.js'],
    hint: 'Give a key extra behaviour: snap tap (two keys cancel each other), mod-tap (one key on tap, another on hold), toggle, or dynamic keystroke (different keys at different depths). Click a key to start.' });

  // Typing: Text keys, Macros and Sequences all make the keyboard type on its own (they were tabs of Advanced keys)
  page({ id: 'texts', group: 'Behaviour', label: 'Typing', tab: 'Text keys', icon: '✍', board: false, aliases: ['typing'],
    files: ['text-typing-option.js', 'pages/texts.js'],
    hint: 'Strings the keyboard types by itself when you press a text key, with no app running. Write them here, Save, then put TextN on any key (Remap, an Fn layer or a layer).' });
  page({ id: 'macros', parent: 'texts', label: 'Macros', board: false, files: ['pages/macros.js'],
    hint: 'A macro types a piece of text for you. Store it in one of 16 slots here, then put it on a key.' });
  page({ id: 'sequences', parent: 'texts', label: 'Sequences', board: false, files: ['glide-core.js', 'pages/sequences.js'],
    hint: 'A timed list of key presses and mouse moves the keyboard plays on its own clock: write it, preview the pointer path, Play.' });

  page({ id: 'lighting', group: 'Lighting', label: 'Effects', title: 'RGB effects', icon: '✦', aliases: ['effects', 'rgb'],
    files: [...LIGHT, 'effect-presets.js', 'droplet-core.js', 'fx-core.js', 'pfx-core.js', 'effect-preview.js', 'pages/lighting.js'],
    hint: 'Pick an effect and its colour. The keys above preview it as you press them; the keyboard shows it after you Save.' });
  page({ id: 'paint', group: 'Lighting', label: 'Per-key colour', icon: '▦', files: [...LIGHT, 'pages/paint.js'],
    hint: 'Paint keys in your own colours and keep up to five pictures. Click or drag across keys to paint; Save sends the picture to the keyboard and shows it.' });
  page({ id: 'lightlayers', group: 'Lighting', label: 'Layers', title: 'Lighting layers', icon: '◫', selects: 'many', openFw: true, aliases: ['rgb-layers'],
    files: [...LIGHT, 'pages/lightlayers.css', 'pages/lightlayers.js'],
    hint: 'Stack up to three more effects over your lighting effect, each on its own keys: e.g. Reactive added over a wave, your per-key colours on WASD. Select keys on the board for a layer; Save and the keyboard draws them.' });

  page({ id: 'analog', group: 'Gamepad & mouse', label: 'Gamepad & mouse', title: 'Gamepad', icon: '✚', selects: 'one', aliases: ['gamepad'],
    files: ['gp-curve.js', 'gp-tester.js', 'switch-viz.js', 'switch-viz-panels.js', 'ui/controller-mode.js', 'pages/analog.js'],
    hint: 'Turn keys into gamepad sticks, triggers and buttons: the deeper you press, the further the stick moves. Click a key to bind it; press keys to see the controller move.' });

  page({ id: 'stats', group: 'Tools & stats', label: 'Key stats', tab: 'Presses', icon: '▤', openFw: true, api: 2, files: ['pages/stats.js'],
    hint: 'How often each key was pressed since the keyboard was plugged in. Stronger colours were pressed more.' });
  page({ id: 'speed', parent: 'stats', label: 'Speed', board: false, files: SETTINGS,
    hint: 'How fast the keyboard reads its sensors and handles them. Nothing here changes settings.' });
  page({ id: 'gamepad-test', after: 'stats', group: 'Tools & stats', label: 'Gamepad tester', icon: '◎', board: false,
    aliases: ['gamepad-tester', 'joy'], files: ['pages/gamepad-test.css', 'ui/controller-mode.js', 'pages/gamepad-test.js'],
    hint: 'What the PC sees from the keyboard\'s gamepad (and any other controller), live. Press a bound key to start.' });
  page({ id: 'assistant', group: 'Tools & stats', label: 'Assistant', icon: '✧', board: false, files: ['pages/assistant.js'],
    hint: 'Ask DeepSeek to set up the keyboard. It uses the same tools as the MCP server; every change waits for your Confirm.' });

  page({ id: 'fwopts', group: 'Firmware & features', label: 'Firmware options', icon: '⟳', board: false, aliases: ['firmware'],
    files: ['ui/schema-form.js', 'text-typing-option.js', 'mode-flash-option.js', 'pages/fwopts.js'],
    hint: 'What the open firmware does on its own: indicators, idle lighting, how text keys type, the hold bar and mode flashes. Saved on the keyboard.' });
  // schema only: the form is generated from the "onboard" block (GET /api/schema), no page module
  page({ id: 'onboard', parent: 'fwopts', label: 'On-board', board: false, openFw: true,
    schema: { block: 'onboard', title: 'On-board settings and indicators' },
    hint: 'Change actuation on the keyboard itself: Fn+Enter, tap keys (Fn+A all, Fn+M modifiers, Fn+T typing area), Enter, type the distance (1 2 = 1.2 mm), Enter saves. R = rapid trigger, L = learn from your presses, Fn+K = key tester, Esc = cancel. Below: its options and the indicator colours.' });
  // Feature gallery: every feature (firmware parts, programs on the keyboard, app plugins) with an on / off switch;
  // the firmware builder ('features', was a Firmware tab) is its Custom build tab
  page({ id: 'gallery', group: 'Firmware & features', label: 'Feature gallery', tab: 'All features', icon: '❖', board: false, files: ['pages/gallery.js'],
    hint: 'Every feature in one list: what it does, what it costs, whether this keyboard has it, and a switch. App plugins and programs switch at once; firmware parts need a new build, which Build + flash makes.' });
  page({ id: 'features', parent: 'gallery', label: 'Custom build', board: false,
    files: ['fw-builder-core.js', 'features-core.js', 'fw-builder.js', 'features.js'],
    hint: 'Which parts of the open firmware a custom build has. Switch off what you don\'t use, see what it frees, then build and flash it.' });
  page({ id: 'updates', group: 'Firmware & features', label: 'Update firmware', icon: '⇪', board: false, aliases: ['update', 'flash'], files: ['pages/updates.js'],
    hint: 'Put new firmware on the keyboard, or go back to the stock firmware.' });
  // TEMPORARY: the self-test needs the firmware's test tool (feature 'selfTest', the combined test build)
  page({ id: 'selftest', parent: 'fwopts', label: 'Self-test', board: false, files: ['pages/selftest.js'],
    hint: 'Presses keys by simulated depth and checks what the keyboard does, with nobody at the keyboard. Changes no setting.' });

  // Settings: General settings + Interface (merged; 'interface' is its tab)
  // General is schema only (a SchemaPage of the stock blocks reportRate, options and sleep): no module, the
  // forms come from GET /api/schema, saved through the driver's generated POST /api/settings/<block>
  page({ id: 'settings', group: 'Settings', label: 'Settings', tab: 'General', icon: '⚙', board: false,
    schema: {
      facts: (st) => ({
        Board: st.info ? `${st.info.boardId} (${st.info.modelName ?? 'AttackShark X68MAX'})` : '?',
        Firmware: st.info ? `${window.App.fwText?.() ?? st.info.firmware} (${st.info.custom ? 'open firmware' : 'stock'})` : '?',
        'Active profile': (st.profile ?? 0) + 1,
        Keys: st.keys?.length ?? '?',
      }),
      blocks: [
        { block: 'reportRate', title: 'Polling rate', settings: true, state: (st) => (st.pollingRateHz === undefined ? null : { pollingRateHz: st.pollingRateHz }),
          after: (r) => { if (r?.pollingRateHz) window.App.st.pollingRateHz = r.pollingRateHz; } },
        { block: 'options', title: 'Keyboard options', settings: true, state: 'options' },
        { block: 'sleep', title: 'Sleep timers (read only)', settings: true, readOnly: true },
      ],
    },
    hint: 'Polling rate and keyboard options. The sleep timers are what the keyboard reports; they only matter on Bluetooth and 2.4 GHz.' });
  page({ id: 'interface', parent: 'settings', label: 'Interface', board: false, files: ['pages/interface.js'],
    hint: 'How this page looks, which extras it shows, and the console log. Nothing here changes the keyboard.' });
  page({ id: 'ai-key', parent: 'settings', label: 'AI assistant', board: false, files: SETTINGS,
    hint: 'The DeepSeek key the Assistant page uses. It stays on this PC.' });
  page({ id: 'kb-reset', parent: 'settings', label: 'Reset', board: false, aliases: ['reset'], files: SETTINGS,
    hint: 'Put the keyboard back to its factory settings.' });
})();
