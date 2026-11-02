// Macro keys as a program on firmware with the native macro step (CAPS 'macroStep': builtin 43 macroStep plays
// one stored step, presses / releases its keys, tracks what it holds; firmware script_lib.h, twin
// src/vm/natives.js). The behaviour stays here, as in macros.js (the whole program, for firmware without it):
// a key [9, mode, n, 0] plays macro n, mode 0 `repeat` times (0 = once), 1 until pressed again, 2 while held;
// one at a time, another macro key takes over; timer 6 waits each step's delay. Same answers: tests/text-vm.test.js.
'use strict';

const SOURCE = `kb.onKeyboard(() => {
  let __mi = 0, __mm = 0, __ms = 0, __mp = 0, __ml = 0;
  function __mOff() { macroStep(0, -1); __mi = 0; stopTimer(6); }
  function __mGo(r) { __mp = r & 511; timer(6, r >> 16); }
  on('press', 'any', (k) => {
    const v = keyValue(k), i = (v >> 16) & 255;
    if ((v & 255) != 9 || (v >>> 24) != 0 || ((v >> 8) & 255) > 2 || i >= 16) return;
    const again = __mi && __ms == k && __mm == 1;
    __mOff();
    if (again) return;
    const r = macroStep(i, 2);
    if (r < 0) return;
    __mi = i + 1; __mm = (v >> 8) & 255; __ms = k;
    const rep = macroByte(i, 0) | (macroByte(i, 1) << 8);
    __ml = rep == 0 || rep == 0xFFFF ? 1 : rep;
    __mGo(r);
  });
  on('release', 'any', (k) => { if (__mi && __ms == k && __mm == 2) __mOff(); });
  on('timer', 6, () => {
    if (!__mi) return;
    let r = macroStep(__mi - 1, __mp);
    if (r < 0) {
      macroStep(0, -1);
      if (__mm == 0) { __ml--; if (!__ml) { __mi = 0; return; } }
      r = macroStep(__mi - 1, 2);
      if (r < 0) r = 65538;
    }
    __mGo(r);
  });
})
`;

module.exports = { id: 'macros', SOURCE, MACRO_TIMER: 6 };
