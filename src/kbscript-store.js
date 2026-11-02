// The keyboard stores its own setup: next to the compiled program (0xED, VM 2) an opaque blob the
// firmware keeps in the same flash image, so any editor on any device reads the setup back from the
// keyboard (no PC files). Pure and environment-neutral (also in the browser bundle: no zlib).
//
// Blob: [CRC-32 u32 LE of the text's UTF-8][payload]; the format byte (COMMIT [7], STATUS [37]) is
// kind (low nibble) | codec << 4. Kinds: 1 kbcode (the whole script), 2 key action rules JSON
// (what Wizard / Blocks produce), 3 Blocks workspace. Codecs: 0 raw UTF-8, 1 LZSS (below).
// Budget: program + blob <= LIMITS.CODE_MAX (2032 B) in the one script sector; a blob that does not
// fit is left out (the program still goes) and the caller says so.
const { crc32 } = require('./kbscript-vm');

// tree: the compact syntax tree of a rules program (src/vm/rule-tree.js), bytes. kbcodeTree: both, for a program
// holding a kbcode script and the key action maps (CAPS 'kaProgram'): [tree length u16][tree][kbcode UTF-8]
const KIND = { kbcode: 1, rules: 2, blocks: 3, tree: 4, kbcodeTree: 5 };
const KIND_NAME = Object.fromEntries(Object.entries(KIND).map(([k, v]) => [v, k]));
const CODEC = { raw: 0, lzss: 1 };

const utf8 = (s) => Array.from(new TextEncoder().encode(String(s)));
const unutf8 = (b) => new TextDecoder().decode(Uint8Array.from(b));

// LZSS: a flag byte per 8 items (bit set = match); literal = 1 byte; match = 2 bytes
// [offset-1 low 8][(offset-1) >> 8 << 4 | (length-3)], offset 1..4096, length 3..18. Greedy, hashed.
const WIN = 4096, MIN = 3, MAX = 18;
function lzss(src) {
  const out = [], heads = new Map();
  let flagAt = -1, bit = 8;
  const item = (isMatch) => {
    if (bit === 8) { flagAt = out.length; out.push(0); bit = 0; }
    if (isMatch) out[flagAt] |= 1 << bit;
    bit++;
  };
  const key = (i) => src[i] | (src[i + 1] << 8) | (src[i + 2] << 16);
  const remember = (i) => {
    if (i + 2 >= src.length) return;
    const k = key(i), l = heads.get(k);
    if (l) { l.push(i); if (l.length > 64) l.shift(); } else heads.set(k, [i]);
  };
  for (let i = 0; i < src.length;) {
    let best = 0, off = 0;
    if (i + 2 < src.length) {
      const cands = heads.get(key(i)) ?? [];
      for (let c = cands.length - 1; c >= 0; c--) {
        const j = cands[c];
        if (i - j > WIN) break;
        let n = 0;
        while (n < MAX && i + n < src.length && src[j + n] === src[i + n]) n++;
        if (n > best) { best = n; off = i - j; if (n === MAX) break; }
      }
    }
    if (best >= MIN) {
      item(true);
      out.push((off - 1) & 0xff, (((off - 1) >> 8) << 4) | (best - MIN));
      for (let k = 0; k < best; k++) remember(i + k);
      i += best;
    } else {
      item(false);
      out.push(src[i]);
      remember(i);
      i++;
    }
  }
  return out;
}
function unlzss(b, max = 1 << 20) {
  const out = [];
  for (let i = 0; i < b.length;) {
    const flags = b[i++];
    for (let k = 0; k < 8 && i < b.length; k++) {
      if (flags & (1 << k)) {
        if (i + 1 >= b.length) throw new Error('stored setup: truncated');
        const off = (b[i] | ((b[i + 1] >> 4) << 8)) + 1, n = (b[i + 1] & 15) + MIN;
        i += 2;
        if (off > out.length) throw new Error('stored setup: bad back reference');
        for (let j = 0; j < n; j++) out.push(out[out.length - off]);
      } else out.push(b[i++]);
      if (out.length > max) throw new Error('stored setup: too long');
    }
  }
  return out;
}

// text -> { fmt, blob }: the smaller of raw / LZSS. kind 'kbcode' with tree (bytes): kind kbcodeTree.
function encodeSource(text, kind = 'kbcode', tree = null) {
  if (tree?.length && (kind === 'kbcode' || kind === KIND.kbcode)) {
    const t = Array.from(tree);
    return encodeSource([t.length & 0xff, t.length >> 8, ...t, ...utf8(text ?? '')], 'kbcodeTree');
  }
  const k = typeof kind === 'number' ? kind : KIND[kind];
  if (!k) throw new Error(`stored setup: unknown kind ${kind}`);
  const raw = Array.isArray(text) || text instanceof Uint8Array ? Array.from(text) : utf8(text), crc = crc32(raw);   // tree: bytes
  const head = [crc & 0xff, (crc >>> 8) & 0xff, (crc >>> 16) & 0xff, crc >>> 24];
  const packed = lzss(raw);
  const codec = packed.length < raw.length ? CODEC.lzss : CODEC.raw;
  return { fmt: k | (codec << 4), blob: [...head, ...(codec ? packed : raw)] };
}

// (fmt, blob) -> { kind, text }; throws on a damaged blob
function decodeSource(fmt, blob) {
  const b = Array.from(blob);
  if (b.length < 4) throw new Error('stored setup: too short');
  const crc = (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
  const codec = fmt >> 4, kind = KIND_NAME[fmt & 15] ?? `kind ${fmt & 15}`;
  const raw = codec === CODEC.lzss ? unlzss(b.slice(4)) : codec === CODEC.raw ? b.slice(4) : null;
  if (!raw) throw new Error(`stored setup: unknown codec ${codec}`);
  if (crc32(raw) !== crc) throw new Error('stored setup: CRC mismatch (damaged)');
  if (kind === 'kbcodeTree') {
    const n = raw[0] | (raw[1] << 8);
    return { kind: 'kbcode', text: unutf8(raw.slice(2 + n)), tree: raw.slice(2, 2 + n) };
  }
  return kind === 'tree' ? { kind, bytes: raw, text: null } : { kind, text: unutf8(raw) };
}

module.exports = { KIND, CODEC, encodeSource, decodeSource, lzss, unlzss };
