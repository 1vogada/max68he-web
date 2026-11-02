// The hold bar and the mode flash as a program (script VM 5; before: firmware holdbar.c). Same behaviour:
// - hold bar: while a key action HOLD rule builds up (key held, condition true), Home, Del, PgUp, PgDn,
//   Right fill top to bottom over its hold time (20 % a key, the partly lit key fading in over the
//   lighting); when it fires they flash 3 times (80 ms on / 80 ms off, over black), then clear; letting
//   go clears at once. An Esc hold (the Fn + Esc hatch, a rule on Esc) draws in the Esc colour.
// - mode flash: a mode turning on flashes them 3 times in its enter colour, turning off once in its
//   leave colour (the lowest mode that changed; per mode off / colour from the program's mode colours,
//   the engine's mode records, or the options for modes 1..3; defaults green / dim white); a FLASH rule
//   or flash() asks for n flashes in its colour. A requested flash waits while the bar's own fire flash
//   plays and starts over after it; a newer request replaces it at once. It shows over the bar.
// - options (setting): [16] bit0 = bar off (then no bar and no fire flash; requested flashes still
//   show), [17..19] bar colour (0,0,0 = green), [20..22] Esc colour (0,0,0 = red), [24] mode flash off
//   bits (bit n-1 = no enter, bit n+3 = no leave, modes 1..3), [25 + 6(n-1)] enter / [28 + 6(n-1)]
//   leave colour (0,0,0 = the default).
// The firmware feeds the events (script_bar.h: barHold, modeChanges, takeFlash, modeFlashColor) and
// draws the top layer (ledTop) after the idle fade. Tests: firmware test_holdbar.c / test_modeflash.c run
// this program (fixtures/stdlib_bar.h, scripts/stdlib-fixture.js); tests/stdlib.test.js.
const SOURCE = `kb.onKeyboard(({ every, now, setting, barHold, modeChanges, modeFlashColor, takeFlash, ledTop, min, max }) => {
  let t0, flashing, fesc;            // the bar's own fire flash, since t0 (fesc: in the Esc colour)
  let rt0, rqn, rqplay, rqrgb;       // a requested flash: times (0 = none), playing since rt0, colour
  let shown, last, lastc, lastfill, wake;
  let gmode, glv, gfill, gesc, dirty;   // what the first handler decided, for the drawing ones
  let dk0, dk1, dc, ct;              // ct: when the colour was last read from the options                  // the keys still to draw (the third handler: keys 3, 4) and their colour
  function keys(a, b) {              // draw keys a..b: the bar fills top down (20 % a key), a flash lights all five
    for (let k = a; k <= b; k++) {
      let v = glv;
      if (gmode == 1) { v = gfill - k * 255; v = v < 0 ? 0 : v > 255 ? 255 : v; }
      ledTop(bar(k), dc, gmode ? v : 0);
    }
  }      // what the top layer shows (redrawn only when it changes); a flash
                                     // phase sleeps until wake unless something happens
  function opt(i) { return (setting(i) << 16) | (setting(i + 1) << 8) | setting(i + 2); }
  function or(c, d) { return c ? c : d; }
  function ask(n, c) { rqn = n; rqrgb = c; rqplay = 0; }
  function lit(t, from) { wake = from + (t - from) / 80 * 80 + 80; return (((t - from) / 80) & 1) ? 256 : 511; }   // flashing: on 80 ms, off 80 ms, over black
  function bar(k) { return k == 0 ? key('Home') : k == 1 ? key('Del') : k == 2 ? key('PgUp') : k == 3 ? key('PgDn') : key('Right'); }
  every(1, () => {
    let h = barHold();
    const f = takeFlash(), mon = modeChanges(0), moff = modeChanges(1);
    if (!(h | f | mon | moff | flashing | rqn | shown)) return;
    const t = now();
    if (!(h | f | mon | moff) && t - wake < 0) return;
    if (setting(16) & 1) h = 0;     // bar off: no bar, no fire flash
    if (h & 0x1000) { flashing = 1; t0 = t; fesc = (h >> 13) & 1; rqplay = 0; }
    if (f) ask(f >>> 24, f & 0xffffff);
    else if (mon | moff) {          // the lowest mode turned on with its enter flash on, else the lowest off;
      for (let leave = 0; leave < 2; leave++) {
        let m = leave ? moff : mon, n = 1;
        while (m && !(m & 0xff)) { m = m >>> 8; n = n + 8; }   // skip empty bytes
        while (m) {
          if (m & 1) {
            let c = modeFlashColor(n, leave);
            if (c == -1) {           // no setting of its own: the options (modes 1..3), else the default
              c = 0;
              if (n <= 3) c = (setting(24) >> (leave ? n + 3 : n - 1)) & 1 ? -2 : opt(25 + 6 * (n - 1) + 3 * leave);
            }
            if (c != -2) { ask(leave ? 1 : 3, or(c, leave ? 0x404040 : 0x00ff00)); m = 1; leave = 2; }
          }
          m = m >>> 1; n++;
        }
      }
    }
    let esc = flashing ? fesc : (h >> 11) & 1;
    let mode = 0, lv = 0, fill = 0;  // mode 1 bar, 2 fire flash, 3 requested flash
    if (flashing) {
      if (t - t0 < 480) { mode = 2; lv = lit(t, t0); } else { flashing = 0; esc = (h >> 11) & 1; }
    }
    if (!mode && rqn) {
      if (!rqplay) { rqplay = 1; rt0 = t; }
      if (t - rt0 < 160 * rqn) { mode = 3; lv = lit(t, rt0); } else { rqn = 0; rqplay = 0; }
    }
    if (mode != 2 && mode != 3) wake = t;
    if (!mode && (h & 0x7ff)) { mode = 1; fill = (h & 0x7ff) * 1275 / 1000; }
    gmode = mode; glv = lv; gfill = fill; gesc = esc; dirty = 1;
  });
  every(1, () => {                   // the drawing: its own run (each run stays short), right after the first
    if (!dirty) return;
    dirty = 0;
    const mode = gmode, lv = glv, fill = gfill, esc = gesc;
    const now1 = (mode << 13) | (esc << 12) | (mode == 1 ? fill : lv);
    let c = lastc;                   // the colour: read again when what is drawn changes kind, else every 32 ms
    const t = now();
    if ((now1 >> 12) != (last >> 12) || mode == 3 || t - ct >= 32) {
      ct = t;
      c = !mode ? 0 : mode == 3 ? rqrgb : esc ? or(opt(20), 0xff0000) : or(opt(17), 0x00ff00);
    }
    if (now1 == last && c == lastc) return;
    let k0 = 0, k1 = 4;               // a growing / shrinking bar in the same colour: only the keys that change
    if (mode == 1 && shown == 1 && c == lastc && (now1 >> 12) == (last >> 12)) { k0 = min(fill, lastfill) / 255; k1 = min(4, max(fill, lastfill) / 255); }
    last = now1; lastc = c; shown = mode; lastfill = fill; dc = c;
    keys(k0, min(k1, 2));
    dk0 = max(k0, 3); dk1 = k1;
  });
  every(1, () => {                   // keys 3, 4 in a run of their own
    if (dk0 > dk1) return;
    keys(dk0, dk1);
    dk0 = 5;
  });
});
`;

module.exports = { id: 'holdbar', SOURCE };
