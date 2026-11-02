// A fake KEYACT=0 keyboard (maps in the program, CAPS 'kaProgram') for the driver tests (ka-program, one-program).
const V = require('../../src/kbscript-vm');
const { Keyboard } = require('../../src/keyboard');
const { keyTable } = require('../../src/kbcode-core');

const KEYS = keyTable('max68he').keys.map((k) => ({ slot: k.slot, name: k.name }));

// a KEYACT=0 keyboard: CAPS keyActions + kaModes / mouseKeys / pressure + kaProgram, 0xEE refused (error 6,
// INFO with the active modes), 0xED a VM 4 program store with the rule walker (verifies what it stores)
// ruleOutputs: STATUS [40] bit2 (the walker has glide / axis-from-depth outputs, fw-port)
function fakeProgramKeyboard({ active = 0, modeFlash = true, texts = Array(64).fill(''), vm = 4, ruleOutputs = false } = {}) {
  const fw = { state: 0, code: [], loaded: 0, len: 0, src: 0, fmt: 0, crc: 0, begin: false, commit: false, sent: [], texts };
  const status = (r) => {
    r[8] = fw.state; r[9] = fw.fault ?? 0; r[13] = vm; r[14] = 10208 & 0xff; r[15] = 10208 >> 8; r[16] = fw.len & 0xff; r[17] = fw.len >> 8;
    [r[18], r[19], r[20], r[21]] = [fw.crc & 0xff, (fw.crc >>> 8) & 0xff, (fw.crc >>> 16) & 0xff, fw.crc >>> 24];
    r[22] = 128; r[23] = 32; r[28] = 1; r[35] = fw.src & 0xff; r[36] = fw.src >> 8; r[37] = fw.fmt; r[38] = 7936 & 0xff; r[39] = 7936 >> 8; r[40] = vm >= 4 ? 3 | (ruleOutputs ? 4 : 0) : 0;
  };
  const t = {
    async query(p) {
      fw.sent.push(p);
      const r = [...p];
      if (p[0] === 0xf8) {
        r.fill(0, 1); r[1] = 4; r[8] = 0; r[9] = 0x80;
        const c3 = 0x8000 | 0x4000 | 0x10 | 0x20 | 0x40 | 0x100 | (modeFlash ? 0x200 : 0);
        r[10] = c3 & 0xff; r[11] = c3 >> 8; r[36] = 0x21; r[37] = 0x80;
        return r;
      }
      if (p[0] === 0xee) {
        const sub = p[1];
        r.fill(0, 2); r[2] = 6;
        if (sub === 0) { r[12] = 7; r[14] = 32; r[15] = active & 0xff; [r[16], r[17], r[18], r[19]] = [active & 0xff, (active >>> 8) & 0xff, (active >>> 16) & 0xff, active >>> 24]; }
        return r;
      }
      if (p[0] !== 0xed) return r;
      r.fill(0, 2);
      const n = p[2], off = p[3] | (p[4] << 8), src = p[5] | (p[6] << 8);
      switch (p[1]) {
      case 0:
        if (fw.begin) { fw.begin = false; fw.state = 1; fw.loaded = 0; status(r); break; }
        if (fw.commit) {
          fw.commit = false;
          const v = V.verify(fw.code.slice(0, fw.len));
          if (v.code) { fw.state = 3; fw.fault = 1; fw.len = 0; fw.verify = v; } else fw.state = fw.len ? 2 : 0;
        }
        status(r);
        break;
      case 1: fw.begin = true; break;
      case 2: fw.code.splice(off, n, ...p.slice(8, 8 + n)); fw.loaded = off + n; break;
      case 3: {
        const crc = (p[8] | (p[9] << 8) | (p[10] << 16) | (p[11] << 24)) >>> 0;
        if (off + src !== fw.loaded) r[2] = 2;
        else if (V.crc32(fw.code.slice(0, off)) !== crc) r[2] = 4;
        else { fw.len = off; fw.crc = crc; fw.commit = true; fw.src = src; fw.fmt = src ? p[12] : 0; fw.code.length = off + src; }
        break;
      }
      case 6: r.splice(8, n, ...fw.code.slice(off, off + n)); break;
      default: r[2] = 0xff;
      }
      return r;
    },
    async send(p) { fw.sent.push(p); },
    close() {},
  };
  const kb = new Keyboard(t);
  kb.info = { boardId: 2755, firmware: 'test', custom: true, unitMm: 0.005, model: 'max68he' };
  kb.listKeys = async () => KEYS;
  kb.getTexts = async () => [...fw.texts];
  kb.setText = async (i, s) => { fw.texts[i] = s; };
  kb.getText = async (i) => fw.texts[i];
  return { kb, fw, program: () => fw.code.slice(0, fw.len) };
}

module.exports = { fakeProgramKeyboard, KEYS };
