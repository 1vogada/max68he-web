# Wooting Analog SDK plugin for the MAX68HE

Games and apps that support the [Wooting Analog SDK](https://github.com/WootingKb/wooting-analog-sdk) read
analog keys through it: how far each key is pressed, 0 to 1. This plugin adds the Attack Shark MAX68HE
(X68MAX, board 2755) to the SDK, so those games read this keyboard the way they read a Wooting.

It works with the open firmware and with the stock firmware (both send the travel stream it reads).

## Install (Windows)

1. Install the Wooting Analog SDK from Wooting's own release page (the SDK installer, not Wootility).
   Games that bundle the SDK wrapper still need it installed once.
2. Build the plugin (or take `max68he_analog_plugin.dll` from someone who did):

   ```sh
   bash plugins/analog-sdk/build.sh      # in Git Bash; uses x68max-firmware/tools (set X68MAX_FIRMWARE
                                        # if that checkout is not next to this one) or any cargo on PATH
   ```

   It runs the tests and writes `plugins/analog-sdk/dist/max68he_analog_plugin.dll`.
3. Copy it into the SDK's plugin folder (needs administrator rights, it is under Program Files):

   ```
   C:\Program Files\WootingAnalogPlugins\max68he\max68he_analog_plugin.dll
   ```

   Make the `max68he` folder if it isn't there. The SDK loads every `.dll` in that folder and its
   sub-folders when a game starts, so put in **one** build only.
4. Start the game. Press a key slowly: the game should see it go from 0 to full.

The app's MCP tool `get_analog_sdk_plugin` (or the feature gallery's "Wooting Analog SDK" entry) says
whether the DLL is in place.

Remove it: delete the `max68he` folder. Nothing else was installed and nothing on the keyboard changed.

### Which build

| SDK version | Build |
|---|---|
| 0.8.x, 0.9.x (the released SDK) | `max68he_analog_plugin.dll` (plugin ABI 1) |
| the SDK's develop branch (0.10, not released yet) | `bash build.sh --abi2` → `max68he_analog_plugin-abi2.dll` |

The SDK refuses a plugin whose ABI number doesn't match and logs it, so a wrong build does nothing.

## What it reports

- One device: vendor 0x3151, product 0x502D, "Attack Shark" / "MAX68HE (X68MAX)", type keyboard.
- Every key but Fn, by its **HID usage** (the key printed on it; the SDK converts to scan codes or
  virtual keys itself when a game asks for those). Remapping a key in the app does not change what the SDK
  reports for it, like on a Wooting. The table is `protocol.js` `USAGE_2755`.
- Value = depth / 3.5 mm: 0 below 0.075 mm (the keyboard's own stream threshold), 1 at full travel or
  deeper. To reach 1 earlier, set `MAX68HE_ANALOG_FULL_MM=3.0` (0.5 to 4) in the game's environment.

## Sharing the keyboard with the app

The app (web UI, MCP server, CLI) and this plugin both talk to the keyboard. Two kinds of traffic:

- **Reading the travel stream** (input reports on the keyboard's vendor input collections). Windows lets
  any number of programs open those at once (shared read/write handles, `FILE_SHARE_READ |
  FILE_SHARE_WRITE`), and every open handle gets its own copy of each report. The plugin reads them all
  the time without the lock; it never takes the keyboard away from anyone.
- **Commands** (feature reports on the settings collection: identify, depth snapshot, stream on / off).
  Two programs must never interleave these, which is what the app's lock is for (`src/lock.js`, the file
  `%TEMP%\max68he-keyboard.lock`). The plugin uses the same lock: every 3 s it checks it; if it is free
  it takes it for a few milliseconds, switches the stream on (and the first time asks which firmware is
  running and, on the open firmware, reads every key's depth once), then gives it back. If someone holds
  it, the plugin sends nothing at all and only reads.

What that means in practice:

| Running at the same time | What the game gets |
|---|---|
| Nothing (only the game) | Live depth, the plugin keeps the stream on |
| MCP server (`npm run mcp`) | Live depth; the MCP server lets go of the keyboard after 5 s idle, the plugin then keeps the stream on |
| The web UI (`npm run web`) | It holds the keyboard while it runs. The game gets depth only while a page streams it (key tester, Synth); close the app and the plugin takes over within 3 s |
| A flash | From the web UI: the app holds the lock, the plugin sends nothing. `ry-flash` on its own does not use the lock: close games before flashing with it |

If the web UI happens to start in the few milliseconds the plugin holds the lock, it says "the keyboard is
in use by the Wooting analog plugin in game.exe": start it again. When the game closes, the plugin
switches the stream off if it switched it on and nobody else has the keyboard. The stream is a RAM flag:
it is never saved, and a replug clears it.

When values may be stale (after someone else held the keyboard), the plugin re-reads every key's depth on
the open firmware; on the stock firmware, which can't be asked, it sets every key to 0 until it moves.

## Troubleshooting

- `MAX68HE_ANALOG_LOG=C:\temp\max68he-analog.log` in the game's environment: a few lines about what the
  plugin found and did (keyboard found, firmware, who holds the lock).
- A game started as administrator gets the administrator's `%TEMP%`, so it doesn't see the app's lock.
  Don't run the app while such a game runs, or set `MAX68HE_LOCK_FILE` to the same file for both.

## How it is built

- `native/` (Rust): the SDK's **C plugin ABI** (`includes/plugin.h` in Wooting's repo: the exported
  `ANALOG_SDK_PLUGIN_ABI_VERSION`, `name`, `initialise`, `is_initialised`, `unload`, `read_analog`,
  `read_full_buffer`, `device_info`). The structs are written from that public header; no Wooting code is
  copied and no Wooting crate is a dependency. The SDK's other plugin kind (`_plugin_create`, a Rust trait
  object) only works when plugin and SDK were built with the same compiler and crate versions, so it isn't
  used. Dependencies: `hidapi` (its pure-Rust Windows backend), `windows-sys`, `libc` (Linux / macOS).
- `protocol.js`: the same logic in JS, the answer key. `node plugins/analog-sdk/protocol.js --write`
  regenerates `native/src/usage.rs`, `test/vectors.txt` and `test/packets.txt`; `npm test`
  (`tests/analog-sdk.test.js`) checks them against the driver (factory keymap, `src/keys.js`, the schema's
  identify / travelStream / snapshot packets); `cargo test` checks the Rust against them, and loads the
  built DLL the way the SDK does.
- `index.js`: the app side only (gallery entry, MCP `get_analog_sdk_plugin`); the app never loads the DLL.
- Linux / macOS: the same code builds a `.so` / `.dylib` (plugin folder `/usr/local/share/WootingAnalogPlugins`);
  not built or tried here.
