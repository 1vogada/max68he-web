// Text keys as a program on firmware with the native typer (CAPS 'textStep': builtin 42 typeStep does the
// UTF-8, the US layout, options [9]'s Unicode method and each key's down / up; firmware script_lib.h, twin
// src/vm/natives.js). The behaviour stays here, as in text.js (the whole program, for firmware without the
// builtin): which key types which text, typeText / a rule's TEXT output, the 8 ms timer 7 that steps it, and
// the while-typing gate (options [11]: 0 keep, 1 block + Esc stops, 2 stop + the held-back taps replayed).
// Same answers: tests/text-vm.test.js, the firmware's test_textvm.c (tests/fixtures/text_vm.h).
'use strict';

const SOURCE = `kb.onKeyboard(() => {
  let __ru = 0;
  const __kd = new Array(3);
  const __hb = new Array(3);
  const __rp = new Array(3);
  function __stop() {
    typeStep(1);
    stopTimer(7);
    if (setting(11) == 2) {
      for (let w = 0; w < 3; w++) {
        let b = __hb[w];
        __hb[w] = 0;
        let s = w * 32;
        while (b) {
          if (b & 1) {
            mute(s, 0);
            if (!((__kd[w] >> (s & 31)) & 1)) {
              const v = keyValue(s);
              const u = (v >> 16) & 255;
              if ((v & 0xFF00FFFF) == 0 && u >= 4 && u <= 0xE7) { __rp[w] |= 1 << (s & 31); __ru = 2; }
            }
          }
          b = b >>> 1;
          s++;
        }
      }
      if (__ru) timer(7, 1);
    }
  }
  on('press', 'any', (k) => {
    const w = k >> 5;
    const bit = 1 << (k & 31);
    __kd[w] |= bit;
    const v = keyValue(k);
    if ((v & 0xFF00FFFF) == 11 && ((v >> 16) & 255) < 64) { typeText(((v >> 16) & 255) + 1); return; }
    if (!typeStep(2)) return;
    const g = setting(11);
    if (g == 1) { __hb[w] |= bit; mute(k, 1); }
    if ((g == 1 && v == 0x290000 || g == 2) && !typeStep(3)) __stop();
    if (g == 2 && typeStep(2)) { __hb[w] |= bit; mute(k, 1); }
  });
  on('release', 'any', (k) => {
    const w = k >> 5;
    const bit = 1 << (k & 31);
    __kd[w] &= ~bit;
    if ((__hb[w] & bit) && setting(11) == 1) { __hb[w] &= ~bit; mute(k, 0); }
  });
  on('timer', 7, () => {
    if (__ru) {
      const pr = __ru == 2;
      for (let w = 0; w < 3; w++) {
        let b = __rp[w];
        if (!pr) __rp[w] = 0;
        let s = w * 32;
        while (b) { if (b & 1) { const u = (keyValue(s) >> 16) & 255; if (pr) press(u); else release(u); } b = b >>> 1; s++; }
      }
      __ru = pr ? 1 : 0;
    }
    const r = textRequest();
    if (r) {
      if (!typeStep(r + 3)) { __stop(); return; }
      if (setting(11) == 1) {
        for (let w = 0; w < 3; w++) {
          let b = __kd[w];
          __hb[w] |= b;
          let s = w * 32;
          while (b) { if (b & 1) mute(s, 1); b = b >>> 1; s++; }
        }
      }
    }
    const st = typeStep(0);
    if (st < 0) { __stop(); return; }
    if (st || __ru) timer(7, 8);
  });
})
`;

module.exports = { id: 'text', SOURCE, TEXT_TIMER: 7 };
