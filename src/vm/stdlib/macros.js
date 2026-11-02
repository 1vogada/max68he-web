// Macros as a program (script VM 5, REFACTOR.md stage 3): the kbcode the driver links into every program
// on a keyboard with CAPS 'macroProgram' (the standard library, index.js). It replaces the firmware's native
// macro player (macro.c, deleted) and plays the same stored bodies (stock gen2 format, macroByte()):
// repeat count u16 LE, then steps [usage, down << 7 | delay 1..127 ms] or [usage, down << 7 | 0, delay
// u16 LE]; a 0 / 0xFF usage ends it. A key whose value is [9, mode, n, 0] (keyValue: any map) plays macro
// n: mode 0 `repeat` times (0 = once), 1 until pressed again, 2 while held. One macro at a time; another
// macro key takes over; one step per pass at most, the first at the press. The key types nothing itself
// (the firmware decodes [9, ...] to no output).
// Reserved by the library: timer 6, variables named __*. Tests: tests/text-vm.test.js (the old firmware
// test_macro.c as the answer key), fixture tests/fixtures/text_vm.h.
'use strict';

function macroSource() {
  return `(() => {
  let __mi = 0, __mm = 0, __ms = 0, __mp = 0, __ml = 0, __mo = 0;
  const __mk = new Array(6);
  function __mEnd(i, p) { const b = macroByte(i, p); return p + 1 >= 256 || b == 0 || b == 255; }
  function __mRel() {
    for (let j = 0; j < 6; j++) if (__mk[j]) { release(__mk[j]); __mk[j] = 0; }
    let d = __mo;
    let b = 0;
    while (d) { if (d & 1) release(0xE0 + b); d = d >>> 1; b++; }
    __mo = 0;
  }
  function __mStep() {
    const i = __mi - 1;
    let dl = 1;
    if (__mEnd(i, __mp)) {
      __mRel();
      if (__mm == 0) { __ml = __ml - 1; if (__ml == 0) { __mi = 0; stopTimer(6); return; } }
      __mp = 2;
    }
    if (!__mEnd(i, __mp)) {
      const u = macroByte(i, __mp);
      const f = macroByte(i, __mp + 1);
      let d = f & 127;
      __mp += 2;
      if (d == 0 && __mp + 1 < 256) { d = macroByte(i, __mp) | (macroByte(i, __mp + 1) << 8); __mp += 2; }
      if (u >= 0xE0 && u <= 0xE7) {
        const bit = 1 << (u - 0xE0);
        if (f & 128) { __mo |= bit; press(u); } else { __mo &= ~bit; release(u); }
      } else {
        let free = 6;
        let found = 0;
        for (let j = 0; j < 6; j++) {
          if (__mk[j] == u) { if (!(f & 128)) { release(u); __mk[j] = 0; } found = 1; break; }
          if (!__mk[j] && free == 6) free = j;
        }
        if (!found && (f & 128) && free < 6 && u >= 4 && u <= 0xE7) { __mk[free] = u; press(u); }
      }
      if (d) dl = d;
    }
    timer(6, dl);
  }
  on('press', 'any', (k) => {
    const v = keyValue(k);
    if ((v & 255) != 9 || (v >>> 24) != 0 || ((v >> 8) & 255) > 2 || ((v >> 16) & 255) >= 16) return;
    const i = (v >> 16) & 255;
    if (__mi && __ms == k && __mm == 1) { __mRel(); __mi = 0; stopTimer(6); return; }
    __mRel();
    stopTimer(6);
    __mi = 0;
    if (__mEnd(i, 2)) return;
    __mi = i + 1; __mm = (v >> 8) & 255; __ms = k; __mp = 2;
    const rep = macroByte(i, 0) | (macroByte(i, 1) << 8);
    __ml = rep == 0 || rep == 0xFFFF ? 1 : rep;
    __mStep();
  });
  on('release', 'any', (k) => {
    if (__mi && __ms == k && __mm == 2) { __mRel(); __mi = 0; stopTimer(6); }
  });
  on('timer', 6, () => { if (__mi) __mStep(); });
})`;
}

module.exports = { id: 'macros', SOURCE: `kb.onKeyboard(${macroSource()})`, macroSource, MACRO_TIMER: 6 };
