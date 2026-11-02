// Text keys as a program (script VM 5, REFACTOR.md stage 3): the kbcode the standard library (index.js)
// adds to every program on a keyboard with CAPS 'textProgram'. It replaces the firmware's
// native text player (text.c, deleted) and behaves the same:
// - a key whose value is [11, 0, n, 0] (any map: keyValue resolves Fn layer / user layers / base) types
//   saved text n; typeText(n) in a program and a key action rule's TEXT output too (the firmware wakes
//   the TIMER 7 handler in the same pass, textRequest() hands over n + 1);
// - plain characters as on a US keyboard ('\n' Enter, '\t' Tab), others as the host's Unicode input
//   (options [9] at the start: 0 Windows Alt + numpad + hex, Num Lock switched on around it when off;
//   1 Linux Ctrl+Shift+U hex Space; 2 macOS Option + 4 hex digits, a surrogate pair above U+FFFF);
//   each key TEXT_PRESS_MS (8 ms) down and 8 ms up; bad UTF-8 = U+FFFD;
// - other keys while a text types (options [11], live): 0 keep working; 1 block (keys down at the start
//   and pressed while typing are muted until let go, Esc stops the text and is swallowed); 2 stop (a
//   press stops the text and types; mid Unicode sequence the character is finished first, the key is
//   held back meanwhile and a tap that ended then is replayed for 8 ms, from the next millisecond).
// Reserved by the library: timer 7, variables named __*. Tests: tests/text-vm.test.js (the old firmware
// test_text.c as the answer key), fixture tests/fixtures/text_vm.h (scripts/text-fixture.js).
'use strict';

// US layout symbols, 32 bytes (usage | shift << 7) in 8 words: ! .. / (33..47), : .. @ (58..64),
// [ .. ` (91..96), { .. ~ (123..126)
const SYMS = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
const SYM = { '!': [0x1e, 1], '"': [0x34, 1], '#': [0x20, 1], $: [0x21, 1], '%': [0x22, 1], '&': [0x24, 1], "'": [0x34, 0],
  '(': [0x26, 1], ')': [0x27, 1], '*': [0x25, 1], '+': [0x2e, 1], ',': [0x36, 0], '-': [0x2d, 0], '.': [0x37, 0], '/': [0x38, 0],
  ':': [0x33, 1], ';': [0x33, 0], '<': [0x36, 1], '=': [0x2e, 0], '>': [0x37, 1], '?': [0x38, 1], '@': [0x1f, 1],
  '[': [0x2f, 0], '\\': [0x31, 0], ']': [0x30, 0], '^': [0x23, 1], _: [0x2d, 1], '`': [0x35, 0],
  '{': [0x2f, 1], '|': [0x31, 1], '}': [0x30, 1], '~': [0x35, 1] };
const WORDS = [];
for (let w = 0; w < 8; w++) {
  let v = 0;
  for (let b = 0; b < 4; b++) { const [u, sh] = SYM[SYMS[w * 4 + b]]; v |= ((u | (sh << 7)) << (8 * b)); }
  WORDS.push(v | 0);
}

// the US layout: character code -> usage | shift << 8 (0 = can't type it); also used by tests
function usKey(c) {
  if (c >= 97 && c <= 122) return c - 93;
  if (c >= 65 && c <= 90) return (c - 61) | 256;
  if (c >= 49 && c <= 57) return c - 19;
  if (c === 48) return 0x27;
  if (c === 32) return 0x2c;
  if (c === 10) return 0x28;
  if (c === 9) return 0x2b;
  const i = SYMS.indexOf(String.fromCharCode(c));
  if (c > 126 || i < 0) return 0;
  const b = (WORDS[i >> 2] >> (8 * (i & 3))) & 255;
  return (b & 127) | ((b >> 7) << 8);
}

// opts.typing: the firmware has the "while a text types" option (CAPS textTyping); without it the
// gate is left out (other keys keep working)
function textSource({ typing = true } = {}) {
  const W = WORDS;
  const gate = typing ? '' : '//';
  return `(() => {
  let __tn = 0, __tp = 0, __tu = 0, __tl = 0, __cp = 0, __si = 0, __sn = 0, __dn = 0, __us = 0, __kp = 0, __md = 0, __fin = 0, __ru = 0;
  const __kd = new Array(3);
  const __hb = new Array(3);
  const __rp = new Array(3);
  function __usKey(c) {
    if (c >= 97 && c <= 122) return c - 93;
    if (c >= 65 && c <= 90) return (c - 61) | 256;
    if (c >= 49 && c <= 57) return c - 19;
    if (c == 48) return 0x27;
    if (c == 32) return 0x2C;
    if (c == 10) return 0x28;
    if (c == 9) return 0x2B;
    const i = c >= 33 && c <= 47 ? c - 33 : c >= 58 && c <= 64 ? c - 43 : c >= 91 && c <= 96 ? c - 69 : c >= 123 && c <= 126 ? c - 95 : -1;
    if (i < 0) return 0;
    const q = i >> 2;
    const w = q < 4 ? (q < 2 ? (q == 0 ? ${W[0]} : ${W[1]}) : (q == 2 ? ${W[2]} : ${W[3]})) : (q < 6 ? (q == 4 ? ${W[4]} : ${W[5]}) : (q == 6 ? ${W[6]} : ${W[7]}));
    const b = (w >> (8 * (i & 3))) & 255;
    return (b & 127) | ((b >> 7) << 8);
  }
  function __nd(v) { let k = 1; let x = v >>> 4; while (x) { k++; x = x >>> 4; } return k; }
  function __hex(d, np) { return d >= 10 ? d - 6 : np ? (d ? 0x58 + d : 0x62) : (d ? 0x1D + d : 0x27); }
  function __count(cp) {
    if (cp < 0x80) return __usKey(cp) ? 1 : 0;
    if (__tu == 1) return max(4, __nd(cp)) + 2;
    if (__tu == 2) return cp > 0xFFFF ? 8 : 4;
    return __nd(cp) + (__tl ? 1 : 3);
  }
  function __step(cp, i) {
    if (cp < 0x80) { const u = __usKey(cp); return ((u >> 8) ? 2 : 0) | ((u & 255) << 8); }
    if (__tu == 1) {
      const k = max(4, __nd(cp));
      if (i == 0) return 3 | (0x18 << 8);
      if (i > k) return 0x2C << 8;
      return __hex((cp >> (4 * (k - i))) & 15, 0) << 8;
    }
    if (__tu == 2) {
      let u = cp;
      if (cp > 0xFFFF) u = i < 4 ? (0xD800 | ((cp - 0x10000) >> 10)) : (0xDC00 | ((cp - 0x10000) & 0x3FF));
      const q = i & 3;
      return 4 | (__hex((u >> (4 * (3 - q))) & 15, 0) << 8) | ((q < 3 ? 4 : 0) << 16);
    }
    const k = __nd(cp);
    const nl = __tl ? 0 : 1;
    if (nl && (i == 0 || i == k + 2)) return 0x53 << 8;
    const j = i - nl;
    if (j == 0) return 4 | (0x57 << 8) | (4 << 16);
    return 4 | (__hex((cp >> (4 * (k - j))) & 15, 1) << 8) | ((j < k ? 4 : 0) << 16);
  }
  function __setMods(m) {
    let d = m ^ __md;
    let b = 0;
    while (d) {
      if (d & 1) { if ((m >> b) & 1) press(0xE0 + b); else release(0xE0 + b); }
      d = d >>> 1;
      b++;
    }
    __md = m;
  }
  function __stop() {
    if (__us) release(__us);
    __setMods(0);
    __us = 0; __tn = 0; __dn = 0; __sn = 0; __si = 0; __fin = 0; __kp = 0;
    stopTimer(7);
    ${gate}if (setting(11) == 2) {
    ${gate}  for (let w = 0; w < 3; w++) {
    ${gate}    let b = __hb[w];
    ${gate}    __hb[w] = 0;
    ${gate}    let s = w * 32;
    ${gate}    while (b) {
    ${gate}      if (b & 1) {
    ${gate}        mute(s, 0);
    ${gate}        if (!((__kd[w] >> (s & 31)) & 1)) {
    ${gate}          const v = keyValue(s);
    ${gate}          const u = (v >> 16) & 255;
    ${gate}          if ((v & 0xFF00FFFF) == 0 && u >= 4 && u <= 0xE7) { __rp[w] |= 1 << (s & 31); __ru = 2; }
    ${gate}        }
    ${gate}      }
    ${gate}      b = b >>> 1;
    ${gate}      s++;
    ${gate}    }
    ${gate}  }
    ${gate}  if (__ru) timer(7, 1);
    ${gate}}
  }
  on('press', 'any', (k) => {
    const w = k >> 5;
    const bit = 1 << (k & 31);
    __kd[w] |= bit;
    const v = keyValue(k);
    if ((v & 0xFF00FFFF) == 11 && ((v >> 16) & 255) < 64) { typeText(((v >> 16) & 255) + 1); return; }
    ${gate}if (!__tn) return;
    ${gate}const g = setting(11);
    ${gate}let c = 0;
    ${gate}if (g == 1) { __hb[w] |= bit; mute(k, 1); c = v == 0x290000; } else if (g == 2) c = 1;
    ${gate}if (c) { if (__sn > 1 && __si > 0 && (__si < __sn || __dn)) __fin = 1; else __stop(); }
    ${gate}if (g == 2 && __tn) { __hb[w] |= bit; mute(k, 1); }
  });
  on('release', 'any', (k) => {
    const w = k >> 5;
    const bit = 1 << (k & 31);
    __kd[w] &= ~bit;
    ${gate}if ((__hb[w] & bit) && setting(11) == 1) { __hb[w] &= ~bit; mute(k, 0); }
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
    let stop = 0;
    if (r) {
      if (__us) release(__us);
      __us = 0; __tn = 0; __dn = 0; __sn = 0; __si = 0; __fin = 0; __tp = 0; __kp = 0;
      if (textByte(r - 1, 0) >= 0) {
        __tn = r; __tu = setting(9); __tl = hostLeds() & 1;
        ${gate}if (setting(11) == 1) {
        ${gate}  for (let w = 0; w < 3; w++) {
        ${gate}    let b = __kd[w];
        ${gate}    __hb[w] |= b;
        ${gate}    let s = w * 32;
        ${gate}    while (b) { if (b & 1) mute(s, 1); b = b >>> 1; s++; }
        ${gate}  }
        ${gate}}
      } else stop = 1;
    }
    if (__tn && !__dn) {
      while (__si >= __sn && !stop) {
        const t = __tn - 1;
        const c = __fin ? -1 : textByte(t, __tp);
        if (c < 0) stop = 1;
        else {
          const n = c < 0x80 ? 0 : (c & 0xE0) == 0xC0 ? 1 : (c & 0xF0) == 0xE0 ? 2 : (c & 0xF8) == 0xF0 ? 3 : 9;
          let cp = c;
          if (n) {
            cp = 0xFFFD;
            if (n != 9) {
              let v = c & (0x3F >> n);
              let ok = 1;
              for (let k = 1; k <= n; k++) {
                const b = textByte(t, __tp + k);
                if ((b & 0xC0) != 0x80) { ok = 0; break; }
                v = (v << 6) | (b & 0x3F);
              }
              if (ok) { cp = v; __tp += n; }
            }
          }
          __tp++;
          __cp = cp;
          __sn = __count(cp);
          __si = 0;
        }
      }
    }
    if (stop) { __stop(); return; }
    if (!__tn) { if (__ru) timer(7, 8); return; }
    let m = 0;
    if (__dn) { release(__us); __us = 0; m = __kp; __dn = 0; }
    else {
      const st = __step(__cp, __si);
      __si++;
      m = st & 255; __us = (st >> 8) & 255; __kp = (st >> 16) & 255; __dn = 1;
    }
    __setMods(m);
    if (__dn) press(__us);
    timer(7, 8);
  });
})`;
}

const SOURCE = `kb.onKeyboard(${textSource()})`;

module.exports = { id: 'text', SOURCE, textSource, usKey, WORDS, TEXT_TIMER: 7, PRESS_MS: 8 };
