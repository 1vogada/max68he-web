// Learn from software (open firmware with the 'onboardLearn' feature, 0xFE 27): the keyboard
// opens its on-board settings mode straight in LEARN on the keys named here, the user presses
// them the way they type, and save sets each key's actuation to learnPercent % (the "onboard"
// block) of the lightest real press, as L + Enter in the Fn+Enter mode do. Nothing is typed
// to the PC while it is open; the keyboard's own Enter / Esc still save / cancel.
// learn_keys and POST /api/onboard/learn are one definition.
// Requests: the 'onboardLearn' block of src/schema/firmware.json.
const { SettingsBlock } = require('../../base/settings-block');
const schema = require('../../schema');

const block = new SettingsBlock(schema.block('onboardLearn'));
const ACTIONS = block.def.params.action.values;
const NONE = 0xffff;

// action, plus for start the stock slots as one bit each at [8..23]
function packet(action, slots = []) {
  const buf = block.getPacket({ action });
  for (const s of slots) buf[8 + (s >> 3)] |= 1 << (s & 7);
  return buf;
}

function parse(r) {
  const v = block.decode(r);
  return { phase: v.phase, presses: v.presses, pressesNeeded: v.pressesNeeded, keys: v.keys,
    lightestMm: v.lightestCmm === NONE ? null : v.lightestCmm / 100,
    proposalMm: v.proposalCmm ? v.proposalCmm / 100 : null, lastResult: v.lastResult };
}

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

const methods = {
  // action: status | start (keys: names or slots, or 'all') | save | cancel; -> the status after it ran
  async learnKeys(action = 'status', keys = []) {
    if (!ACTIONS.includes(action)) throw bad(`action is ${ACTIONS.join(', ')}`);
    this._requireCustom();
    if (!(await this.getCaps()).features.includes('onboardLearn')) {
      throw bad('this firmware has no learn from software (flash a newer open-firmware build)');
    }
    let slots = [];
    if (action === 'start') {
      const list = await this.listKeys();
      if (keys === 'all' || (Array.isArray(keys) && keys.length === 1 && String(keys[0]).toLowerCase() === 'all')) keys = list.map((x) => x.slot);
      if (!Array.isArray(keys) || !keys.length) throw bad('name the keys to learn (or "all")');
      slots = keys.map((key) => {
        if (typeof key === 'number' || /^\d+$/.test(key)) return Number(key);
        const hit = list.find((x) => x.name.toLowerCase() === String(key).toLowerCase());
        if (!hit) throw bad(`no key named ${key}; call list_keys`);
        return hit.slot;
      });
      if (slots.some((s) => s < 0 || s > 127)) throw bad('slots are 0..127');
    }
    const r = await this.t.query(packet(action, slots));
    if (action === 'status') return parse(r);
    await new Promise((res) => setTimeout(res, 50));      // the board runs it on its next pass
    return parse(await this.t.query(packet('status')));
  },
};

const ops = [{
  name: 'learn_keys',
  description: ({ OPEN_FW }) => 'Learn actuation from how the user really presses. start (with keys): the keyboard opens its on-board '
    + 'settings mode in learn on those keys ("all" = every key; they light up, nothing is typed to the PC); the user presses each key the way they type, '
    + 'at least 3 presses in all (each counted key turns green). save: every learnt key gets actuation = learnPercent % '
    + '(get_onboard / set_onboard, default 70) of the lightest real press, saved; cancel: closes, nothing changed; status: progress '
    + '(phase, presses, lightestMm, proposalMm = what save would set, lastResult). The user can also press Enter on the keyboard to save '
    + 'or Esc to cancel; it closes by itself after timeoutS seconds without a key. ' + OPEN_FW,
  input: (z) => ({
    action: z.enum(['status', 'start', 'save', 'cancel']),
    keys: z.union([z.literal('all'), z.array(z.union([z.string(), z.number().int()]))]).optional()
      .describe('start: key names like "W" or slot numbers, or "all" for every key'),
  }),
  run: (k, { action, keys }) => k.learnKeys(action, keys ?? []),
  rest: { route: 'POST /api/onboard/learn', args: (body) => ({ action: String(body.action ?? 'status'), keys: body.keys === 'all' || Array.isArray(body.keys) ? body.keys : [] }) },
}];

module.exports = { id: 'onboard-learn', needs: ['onboardLearn'], learnPacket: packet, parseLearn: parse, methods, ops };
