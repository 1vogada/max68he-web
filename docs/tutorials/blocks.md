# Blocks: teach your keyboard new tricks

The **Blocks** tab lets you snap together Scratch-style blocks to tell the MAX68HE what to do when you
press, hold, tap or push a key down to a certain depth. The keyboard runs the result **on its own**: no app,
no driver, no background program needed once it is saved. You don't need to know any programming.

Where: **Key wizard** (left menu) → the **Blocks** tab. Its neighbours are **Wizard** (the same rules as
questions), **Modes** (your modes) and **Code** (the same thing as a script).

> Blocks need the open firmware on the keyboard. If the panel says "Connect the keyboard first" or names
> a firmware it needs, plug in the keyboard (or flash the latest build) first. Blocks are still shown,
> but you can't save.

---

## 1. The basics

### The categories

The list on the left of the workspace. Click one, then drag a block out into the workspace.

| Category | Colour | What is in it |
|---|---|---|
| **Events** | yellow | The "when" blocks (hats) that start everything: *when [key] pressed*, *held for N s*, *tapped*, *pressed past N mm*, *comes back above N mm*, *released* |
| **Control** | orange | *if [condition] then*, *while in mode [mode]* |
| **Sensing** | light blue | Conditions: *[key] held*, *[key] not held*, *mode [mode] active* |
| **Operators** | green | *and*, *or*, *not* (to join conditions) |
| **Keys** | blue | *[press / release / tap / toggle] key [key]*, *type [text]* |
| **Gamepad** | purple | Gamepad buttons, sticks and triggers |
| **Mouse** | pink | Mouse buttons, jumps, glides, mouse keys, scroll wheel |
| **Modes** | dark orange | *Make a mode*, enter / leave / toggle a mode, *leave every mode*, *in mode … acts as* |
| **Lights** | red | *flash the hold bar N times* (only shown when your firmware has the mode flash) |

![The Events category open: the six "when" blocks](img/blocks-events.png)

How blocks fit:

- **Hats** (rounded top, Events) start a stack. Every action must hang under a hat, or it does nothing.
- **Stack blocks** (Keys, Gamepad, Mouse, Modes, Lights) are the actions. Stack several under one hat.
- **C-blocks** (Control) wrap actions: they only run when the condition / mode is true.
- **Hexagons** (Sensing, Operators) are conditions. They go into the hole of an *if* block.

Every key field has a drop-down. Its last entry, **⌨ click a key on the board…**, lets you just click the key
on the board picture above (Esc cancels). Clicking a key on the board while nothing is waiting jumps to the
block that uses it.

### The golden rule: nothing reaches the keyboard until you save

Dragging blocks around changes **nothing** on the keyboard. When you have unsaved changes, a bar appears
under the workspace with **Discard** and **Save all to the keyboard**. Only Save writes your blocks, your
mode names and your rules to the keyboard. **Discard** throws away everything since the last save.

- The undo arrow (↶) at the top of the page undoes a save (it writes the previous blocks back).
- **Rebuild from the keyboard** (top right of the Blocks panel) throws your blocks away and rebuilds them
  from the rules that are on the keyboard right now. Use it when something else (the Wizard tab, the Code
  tab, an AI tool) changed the keyboard. The panel tells you when that happened.
- Rules the blocks can't show exactly come back as a *rule from the keyboard: …* block (in the Keys colour). Leave it in and it is
  saved back as it is.

### Read it back in plain words

Under the workspace, **What it does** lists every behaviour as a sentence, grouped per mode
("In mode Mouse, press Esc: leave mode Mouse"). Read it before saving: if a sentence is not what you meant,
the blocks aren't either.

---

## 2. Your first behaviour

Make **F12** take a screenshot (tap Print Screen):

1. **Events** → drag **when [M] pressed** into the workspace.
2. Click **M** and pick **F12** (or pick *⌨ click a key on the board…* and click F12).
3. **Keys** → drag **[tap] key [Space]** and snap it under the hat (it clicks into place).
4. Change **Space** to **PrtSc**. Leave **tap**.
5. Check **What it does**: "Press F12: PrtSc (a quick tap)".
6. Click **Save all to the keyboard**. Press F12. Done.

The four choices on a key block:

| Choice | What happens |
|---|---|
| **press** | presses the key and keeps it down until you let go of the trigger key |
| **release** | lets go of it |
| **tap** | a quick press and release |
| **toggle** | down on the first time, up on the next |

---

## 3. Depth, holding and taps

The MAX68HE knows how deep each key is, so a hat can fire at a depth, not just "pressed".

![Triggers: pressed, pressed past a depth, held with a condition, tapped](img/blocks-triggers.png)

| Hat | Fires when | Limits |
|---|---|---|
| **when [key] pressed** | the key goes down (at its normal actuation point) | |
| **when [key] pressed past [2] mm** | it goes deeper than the depth | 0.1 to 4 mm |
| **when [key] comes back above [1] mm** | it rises back above the depth | 0.1 to 4 mm |
| **when [key] held for [3] s** | it has been held that long | 0.01 to 10 s |
| **when [key] tapped (let go within [0.2] s)** | you let go quickly | 0.01 to 10 s |
| **when [key] released** | you let go | |

Try these (they are the picture above):

- **Sprint on a deep press:** *when W pressed past 3.2 mm* → *press key LShift*. Light press walks,
  push all the way and Shift joins in until you lift.
- **Hold for a text:** *when Q held for 0.5 s* → *if [Fn held] then* → *type Hello!*.
- **Tap for a middle click:** *when Esc tapped (let go within 0.2 s)* → *tap mouse button 3 (middle)*.

**Chords (Fn + something):** put an **if** block under the hat and drop **[Fn] held** into it. Join more keys
with **and**: *if [Fn held] and [LCtrl held]*. Use **not held** for "only when Fn is up".

**The hold bar:** while you hold a key for a *held for* hat, Home, Del, PgUp, PgDn and Right fill up, then flash 3
times when it fires, so you know when to let go. Turn it on with **Hold progress bar** on the **Wizard** tab, or in
**Firmware → Options → Hold bar and mode flash** (colours are there too).

---

## 4. Modes

A **mode** is a state the keyboard is in, like "Mouse" or "Gaming". Blocks turn a mode on and off, and other
blocks only work while it is on. You can have up to 3 (the **Modes** tab shows how many).

**Make one:** **Modes** category → **Make a mode** → type a name (e.g. *Mouse*). Its blocks now appear in the
Modes category. (The **Make a mode** button on the Modes tab does the same.)

**Turn it on and off** (Modes category):

| Block | Does |
|---|---|
| **[enter] mode [Mouse]** | turns it on |
| **[leave] mode [Mouse]** | turns it off |
| **[toggle] mode [Mouse]** | on / off each time |
| **[enter while held] mode [Mouse]** | on only while the key is held (like a layer key) |
| **leave every mode** | everything off |

**Make keys act differently in a mode**, two ways:

- **in mode [Mouse] : [RShift] acts as [mouse button 1 (left)]**: the quick way. These snap together into a
  list. "Acts as" can be a mouse button, a mouse direction or scroll, a gamepad button or another key.
- **while in mode [Mouse]** (Control) around any actions, under any hat: the full way, when you want a depth,
  a hold, or your own speeds.
- Or use **if [mode Mouse active]**, and **not [mode Mouse active]** for "only outside Mouse".

**The Modes tab** lists your modes: rename one by typing in its box, **Delete** it (and its blocks),
**Key bindings** opens that mode's layer on the Remap page. **on now / off** shows live whether it is active.
Name changes are saved with **Save all to the keyboard** on the Blocks tab. Under the list, **Mode flash**
makes Home, Del, PgUp, PgDn and Right flash 3 times when a mode turns on and once when it turns off (pick the
colours). Unlike everything else here, **the mode flash is saved to the keyboard at once.**

![The Modes tab with a Mouse mode](img/blocks-modes-tab.png)

**Emergency exit:** hold **Fn + Esc for 2 s** and every mode turns off, whatever your blocks say. Modes also
turn off when you unplug, change profile, start a game or calibrate.

---

## 5. Mouse keys: speed by time, pressure or both

**Mouse** → **move mouse [up] [while held]** is the big pink block. It moves the pointer (or scrolls) for as long
as it is on, getting faster.

![A mouse keys block set to speed by both](img/blocks-mouse-keys.png)

- **move mouse [direction] [while held / until let go / on / off]**: up, down, left, right, wheel up, wheel down.
- **speed [100] to [1200] /s over [1000] ms [ease in] strength [2]**: start speed, top speed, how long the ramp
  takes, and its curve. The little picture on the right draws the curve. Pointer 10 to 2550 px/s, wheel 0.1 to
  25.5 notches/s.
- **share speed between directions**: all arrows use one speed, so turning a corner (or adding a second arrow
  for a diagonal) keeps the speed you built up. **keep speed [150] ms after letting go** keeps it for quick taps
  between directions (0 = start over at once).
- **speed by**:
  - **time**: the longer you hold, the faster (the ramp).
  - **pressure (how deep)**: the deeper you press, the faster: nothing above **from**, full speed at **to**
    (defaults 0.5 mm and 3.2 mm). The ramp, sharing and keep do nothing here, so they are greyed out.
  - **both**: the depth sets how fast it *can* go, the ramp builds up to that.

Tip: start with **pressure**, from 0.5 to 3.2 mm, and change the **to** depth until full speed feels right.

Other Mouse blocks: **[press / release / tap / toggle] mouse button [1 (left) / 2 (right) / 3 (middle)]**,
**jump mouse x [10] y [0] px** (at most 127 px each way), **glide mouse x [100] y [0] px in [300] ms [sine]**
(at most 508 px each way, 10 to 2550 ms; the keyboard always glides with *sine*), **scroll wheel [1] notches**.

---

## 6. Typing text and other outputs

**type [Hello!]** (Keys): the keyboard types the whole text by itself, capitals, symbols and accents too. Up to
119 bytes (accented letters count 2). It is kept in one of the 64 text keys (see the **Text keys** page) and
typed the way your text typing setting says. Typing the same text from two blocks uses one text key.

**Gamepad** blocks (the keyboard also acts as a gamepad):

- **[press / release / tap / toggle] gamepad [A]**: A, B, X, Y, LB, RB, Back, Start, stick clicks, D-pad.
- **push [left stick up] to [100] %**: a stick direction or a trigger, at a fixed amount.
- **push [left stick up] with the depth from [0.5] to [3.5] mm**: analog: the deeper you press, the further the
  stick goes. Great for WASD as a real analog stick.

**Lights**: **flash the hold bar [3] times in [green (default)]**: Home, Del, PgUp, PgDn and Right flash 1 to 15
times each time the block runs. Black can't flash.

---

## 7. Limits you will hit

The keyboard has small, fixed tables. The blocks check them as you build and put a **⚠ warning** on any block
that won't work, with the reason. The line under the workspace counts them, and **Save stays off until they are
fixed**. Click the ⚠ to read it.

![A warning: the keyboard can't test "or"](img/blocks-warning.png)

| Limit | Number | What it means |
|---|---|---|
| Rule slots per key | **6** | Each action under a key's hats takes 1 slot; mouse keys take **2**, **3** with speed by pressure or both |
| Held / not held keys in one condition | **3** | e.g. *Fn and LCtrl and LShift held* is the most |
| Different conditions in total | **15** | Blocks with the same condition share one: reuse your chords |
| Keys with rules | **16** | The keyboard refuses more; the message lands on that key's hat |
| Modes | **3** | |
| Text per *type* block | **119 bytes** | |

**The counters (e.g. "2/6"):** the chips under the workspace (and the numbers on the keys of the board picture)
show how many of a key's 6 rule slots its blocks use. "Up 2/6" = one mouse keys block on Up. "Up 3/6" = the same
with speed by pressure. A key goes red when it is over 6. Hover a key on the board to read what it does.

Things the keyboard can't do (yet), and what to do instead:

| Block | Instead |
|---|---|
| **or** | Make two stacks, one for each side |
| **not** around anything except *mode … active* or *… held* | Use *not held* or *not [mode … active]* |
| **[key] deeper than [1.5] mm** as a condition | Use the hat *when [key] pressed past … mm* |
| **when mode [Mouse] starts / ends** | Put the actions under a key's hat inside *while in mode* |
| A key held as a condition of its own hat | Pick another key, or use a *held for* hat |

---

## 8. Walkthrough: a Mouse mode

The goal: hold **Fn + Ctrl + M for 3 s** to turn on a Mouse mode. In it, the **arrows** move the pointer,
**RShift** is a left click, **PgDn** is a right click, **Esc** leaves. Outside the mode every key types as usual.

![The finished Mouse mode blocks](img/blocks-mouse-mode.png)

**Make the mode**

1. **Modes** category → **Make a mode** → type `Mouse` → OK.

**Turn it on: Fn + Ctrl + M held 3 s**

2. **Events** → drag **when [M] held for [3] s**. Leave M and 3.
3. **Control** → snap **if [ ] then** under it.
4. **Operators** → drop **[ ] and [ ]** into the *if*'s hole.
5. **Sensing** → drop **[Fn] held** into the left hole, and another **[Fn] held** into the right one; change that
   one to **LCtrl**.
6. **Modes** → snap **[enter] mode [Mouse]** inside the *if*.

**Turn it off: Esc**

7. **Events** → **when [Esc] pressed**. **Control** → **while in mode [Mouse]** under it.
8. **Modes** → **[leave] mode [Mouse]** inside it. (Outside the mode, Esc and M still type as usual: a key only
   changes when one of its conditions is true as you press it.)

**The keys inside the mode**

9. **Modes** → drag **in mode [Mouse] : [RShift] acts as [mouse button 1 (left)]** to an empty spot.
10. Drag five more under it (or right-click → Duplicate) and set them to:
    - **Up** acts as **mouse up**, **Down** → **mouse down**, **Left** → **mouse left**, **Right** → **mouse right**
    - **PgDn** acts as **mouse button 2 (right)**

**Check and save**

11. **What it does** should say: "Mode Mouse (layer 1): on with Fn + Left Ctrl + M (hold 3.00 s); off with
    Esc (press)", followed by one line per key. The chips: M 1/6, Esc 1/6, each arrow 2/6, Right Shift 1/6,
    PgDn 1/6.
12. **Save all to the keyboard**.
13. Try it: hold Fn + Ctrl + M (with the hold bar on you see it fill), move with the arrows, click with RShift /
    PgDn, Esc to get out. Stuck? Fn + Esc for 2 s.

**Make it yours**

- Arrows too slow or fast? Replace an *acts as mouse up* line with the full way: *when [Up] pressed* →
  *while in mode [Mouse]* → *move mouse [up] [while held]*, then set the speeds or **speed by pressure**.
  Do the same for all four arrows, with the same settings, so the speed is shared when you turn.
- Want a flash when it turns on? **Modes** tab → **Mode flash** → turn on **On** for Mouse and pick a colour.
- Scroll in the mode: add *in mode Mouse : [PgUp] acts as [scroll up]*.

---

## 9. Troubleshooting

| Problem | Fix |
|---|---|
| **Save all to the keyboard** is greyed out | A block has a ⚠ (read it), or the keyboard isn't connected, or its firmware is too old (the yellow box says which) |
| I saved but nothing happens | Check **What it does**. Is the behaviour inside a mode that is off? Is the key's hat the right kind (pressed vs held)? |
| "The keyboard refused this: …" on a hat | Usually too many keys (16) or a value out of range: remove blocks from that key or move them |
| A key no longer types normally | A key with blocks types normally unless one of its blocks' conditions is true when you press it. A hat with no *if* / *while in mode* always takes the key over: wrap its actions in a condition |
| I'm stuck in a mode | Hold **Fn + Esc for 2 s**. Unplugging also turns modes off |
| "The keyboard's rules were changed elsewhere" | The Wizard tab, Code tab or an AI tool changed them. **Rebuild from the keyboard** shows what is there; saving your blocks replaces it |
| My blocks vanished after switching tabs | Switching away with unsaved changes asks "Leave without saving them?": OK throws them away. Save first |
| A block says *rule from the keyboard: …* | That rule has no exact block. Leave it (it is saved back as it is) or delete it and rebuild it with blocks |
| A chord or held-for hat never fires | Hold the chord keys (Fn, Ctrl…) first, then the key: the conditions must already be true when the key starts going down |
| Mouse keys ignore the ramp | **speed by** is set to *pressure*: the ramp only counts with *time* or *both* |
