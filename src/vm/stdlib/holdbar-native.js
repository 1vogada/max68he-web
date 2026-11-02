// The hold bar and the mode flash as a program on firmware with the native bar drawing (CAPS 'barDraw':
// builtin 44 barDraw puts the five bar keys, Home Del PgUp PgDn Right, on the top layer; firmware
// script_lib.h, twin src/vm/natives.js). Everything else as in holdbar.js (the whole program, for firmware
// without it): the fill over the hold time, the 3 fire flashes, the mode flash's choice and colours, the
// options, the timing. Tests: firmware test_holdbar.c / test_modeflash.c, tests/stdlib.test.js.
'use strict';

const SOURCE = `kb.onKeyboard(({ every, now, setting, barHold, modeChanges, modeFlashColor, takeFlash, barDraw }) => {
  let t0, flashing, fesc, rt0, rqn, rqplay, rqrgb, shown, last, lastc, wake, ct;
  function opt(i) { return (setting(i) << 16) | (setting(i + 1) << 8) | setting(i + 2); }
  function lit(t, from) { wake = from + (t - from) / 80 * 80 + 80; return (((t - from) / 80) & 1) ? 256 : 511; }
  every(1, () => {
    let h = barHold();
    let f = takeFlash();
    const mon = modeChanges(0), moff = modeChanges(1);
    if (!(h | f | mon | moff | flashing | rqn | shown)) return;
    const t = now();
    if (!(h | f | mon | moff) && t - wake < 0) return;
    if (!f) for (let leave = 0; leave < 2 && !f; leave++) {
      let m = leave ? moff : mon, n = 1;
      while (m && !f) {
        if (m & 1) {
          let c = modeFlashColor(n, leave);
          if (c == -1) { c = 0; if (n <= 3) c = (setting(24) >> (leave ? n + 3 : n - 1)) & 1 ? -2 : opt(25 + 6 * (n - 1) + 3 * leave); }
          if (c != -2) f = ((leave ? 1 : 3) << 24) | (c || (leave ? 0x404040 : 0x00ff00));
        }
        m = m >>> 1; n++;
      }
    }
    if (setting(16) & 1) h = 0;
    if (h & 0x1000) { flashing = 1; t0 = t; fesc = (h >> 13) & 1; rqplay = 0; }
    if (f) { rqn = f >>> 24; rqrgb = f & 0xffffff; rqplay = 0; }
    let esc = flashing ? fesc : (h >> 11) & 1;
    let mode = 0, lv = 0;
    if (flashing) {
      if (t - t0 < 480) { mode = 2; lv = lit(t, t0); } else { flashing = 0; esc = (h >> 11) & 1; }
    }
    if (!mode && rqn) {
      if (!rqplay) { rqplay = 1; rt0 = t; }
      if (t - rt0 < 160 * rqn) { mode = 3; lv = lit(t, rt0); } else { rqn = 0; rqplay = 0; }
    }
    if (!mode) { wake = t; if (h & 0x7ff) { mode = 1; lv = (h & 0x7ff) * 1275 / 1000; } }
    const n1 = (mode << 13) | (esc << 12) | lv;
    let c = lastc;
    if ((n1 >> 12) != (last >> 12) || mode == 3 || t - ct >= 32) {
      ct = t;
      c = !mode ? 0 : mode == 3 ? rqrgb : esc ? opt(20) || 0xff0000 : opt(17) || 0x00ff00;
    }
    if (n1 == last && c == lastc) return;
    last = n1; lastc = c; shown = mode;
    barDraw(key('Home') | (key('Del') << 8) | (key('PgUp') << 16) | (key('PgDn') << 24), key('Right') | (mode << 8) | (lv << 12), c);
  });
});
`;

module.exports = { id: 'holdbar', SOURCE };
