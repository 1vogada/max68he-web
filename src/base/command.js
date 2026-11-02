// Command: one fixed request of the schema ('commands': a template of bytes, maybe data after it) as code.
// Frames: host / bit7 = header up to byte 6, checksum at 7, data from 8; bit8 = header up to byte 7,
// checksum at 8, data from 9. Input reports (frame 'input') are parsed, never sent: packet() refuses them.
const { checksum, FORBIDDEN } = require('../protocol/core');

class Command {
  constructor(def) {
    this.def = def;
    this.id = def.id;
  }

  // params fill the '$name' bytes; data (bytes) goes after the checksum
  packet(params = {}, data = []) {
    const { def } = this;
    if (def.frame === 'input') throw new Error(`${def.id} is an input report`);
    const buf = new Array(64).fill(0);
    def.bytes.forEach((b, i) => {
      const v = typeof b === 'string' ? params[b.slice(1)] : b;
      if (v === undefined) throw new Error(`command ${def.id}: no value for ${b}`);
      buf[i] = v & 0xff;
    });
    if (def.frame !== 'host' && FORBIDDEN.has(buf[0])) throw new Error(`opcode 0x${buf[0].toString(16)} is refused`);
    const cs = def.frame === 'bit8' ? 8 : 7;
    buf[cs] = checksum(buf, cs);
    data.forEach((b, i) => { buf[cs + 1 + i] = b & 0xff; });
    return buf;
  }
}

// a schema command by id, built once
const cache = {};
const command = (id) => (cache[id] ??= new Command(require('../schema').command(id)));

module.exports = { Command, command };
