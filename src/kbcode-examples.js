// kbcode examples: served by GET /api/kbcode/docs, listed in docs/KBCODE.md, and every one is
// compiled by the tests (tests/kbcode.test.js), so they stay correct.
const EXAMPLES = [
  {
    name: 'gaming',
    title: 'Fast typing keys, snap tap on A / D, a lit WASD',
    code: `// every typing key: shallow actuation and rapid trigger
for (const k of kb.keys.typing) k.actuation(1.2).rapidTrigger({ press: 0.15, release: 0.15 });
// strafing: pressing A lets go of D and the other way round
kb.key('A').snapTap('D');
// WASD cyan, everything else dim blue, shown as the lighting
kb.lighting.picture(0, { fill: '#000020' }).brightness(4);
kb.keys.wasd.forEach((k) => k.color('cyan'));
`,
  },
  {
    name: 'rainbow-rows',
    title: 'A colour per row (per-key picture), computed in a loop',
    code: `kb.keys.rows.forEach((row, i) => {
  row.color(kb.hsl(i * 60, 100, 50));
});
kb.lighting.effect('picture').brightness(3);
`,
  },
  {
    name: 'mouse-mode',
    title: 'Mouse mode (the tests/fixtures/ka-mouse-mode.json example as code)',
    code: `// Fn + Ctrl + M held 3 s turns mouse mode on. In it the arrows move the pointer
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
`,
  },
  {
    name: 'walk-run',
    title: 'Analog walk / run and tap / hold on the on-board engine',
    code: `// W: a light press walks (left stick 40 % up), past 2.5 mm runs (100 %)
kb.key('W').when('press').do(kb.gamepad.axis('LY-', 40));
kb.key('W').when('down', 2.5).do(kb.gamepad.axis('LY-', 100));
// E: a quick tap is A, holding it 300 ms is B
kb.key('E').when('tap', 300).do(kb.gamepad.button('A'));
kb.key('E').when('hold', 300).do(kb.gamepad.button('B'));
// C: a deep press toggles crouch (Left Ctrl stays down until the next deep press)
kb.key('C').when('down', 2.5).mode('toggle').do(kb.send('LCtrl'));
`,
  },
  {
    name: 'nav-layer',
    title: 'A Nav mode: Fn + N toggles it, H J K L act as arrows inside it; Caps as mod-tap',
    code: `const nav = kb.mode('Nav');
kb.key('N').when('press').if({ held: ['Fn'] }).do(nav.toggle());   // N alone still types N
const arrows = { H: 'Left', J: 'Down', K: 'Up', L: 'Right' };
for (const [key, arrow] of Object.entries(arrows)) nav.remap(key, arrow);
// Caps on its own: a tap is Esc, holding it is Left Ctrl
kb.key('Caps').modTap('LCtrl', 'Esc', 200);
`,
  },
  {
    name: 'mode-flash',
    title: 'A Tilde mode the keyboard shows: the hold bar column flashes when it turns on / off; kb.flash',
    code: `// Fn + Ctrl + B toggles a Tilde mode; in it Esc types \`.
// The hold bar column (Home .. Right) flashes 3 times cyan when the mode turns on,
// once in the default dim white when it turns off (needs feature 'modeFlash').
const tilde = kb.mode('Tilde', { flash: 'cyan', leaveFlash: true });
kb.key('B').when('press').if({ held: ['Fn', 'LCtrl'] }).do(tilde.toggle());
tilde.remap('Esc', '\`');
// Fn + P: 5 magenta flashes, to see that the keyboard's rules run
kb.key('P').when('press').if({ held: ['Fn'] }).do(kb.flash('magenta', 5));
`,
  },
  {
    name: 'texts-macros',
    title: 'Text keys, a macro and the Fn layer',
    code: `kb.text(0, 'Best regards,\\nIvo');
kb.key('E').fn('Text0');             // Fn + E types the text
kb.macro(1, { text: 'git status', delayMs: 10 });
kb.key('G').fn('Macro1');            // Fn + G plays macro 1
kb.key('Home').fn('End');            // Fn + Home = End
kb.key('PgUp').fn('VolumeUp');
kb.key('PgDn').fn('VolumeDown');
`,
  },
  {
    name: 'settings',
    title: 'Options, firmware options and lighting',
    code: `kb.pollingRate(8000);
kb.options({ antiMistouch: false, rtStability: 0 });
kb.firmwareOptions({ capsIndicator: true, capsColor: 'orange', idleMinutes: 10 });
kb.textTyping('block');
kb.lighting.effect('wave', { direction: 'left', speed: 3 }).color('rgb(255, 0, 128)').brightness(4);
`,
  },
  // ---- on the keyboard (kb.onKeyboard: compiled for the firmware's script VM, docs/SCRIPT-VM.md) ----
  {
    name: 'kb-pulse',
    title: 'On the keyboard: WASD pulse red while Space is deeper than 2 mm, faster the deeper',
    code: `kb.onKeyboard(({ every, depth, led, ledOff, hsv }) => {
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
`,
  },
  {
    name: 'kb-count',
    title: 'On the keyboard: 10 presses of Q within 1 s flash the board',
    code: `kb.onKeyboard(({ on, now, ledAll, ledClear, timer }) => {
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
`,
  },
  {
    name: 'kb-chord',
    title: 'On the keyboard: J and K tapped within 200 ms toggle the Nav mode',
    code: `const nav = kb.mode('Nav');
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
`,
  },
  {
    name: 'kb-depth-colors',
    title: 'On the keyboard: every key\'s colour follows its depth, blue at the top, red at the bottom',
    code: `kb.onKeyboard(({ every, depth, led, ledOff, hsv }) => {
  every(30, () => {
    for (let k = 0; k < 90; k++) {             // every slot of the MAX68HE (no key / LED: nothing)
      const d = depth(k);                      // 0..350 (3.5 mm)
      if (d > 10) led(k, hsv(240 - d * 240 / 350, 255, 255));
      else ledOff(k);
    }
  });
});
`,
  },
  {
    name: 'kb-caps-mouse',
    title: 'On the keyboard: hold Caps Lock, I J K L move the mouse by pressure, U / O click',
    code: `kb.onKeyboard(({ every, pressed, depth, mute, mouseMove, mouseButton }) => {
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
`,
  },
];

module.exports = { EXAMPLES };
