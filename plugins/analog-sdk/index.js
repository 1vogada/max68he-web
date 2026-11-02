// Wooting Analog SDK plugin: games and apps that read analog keys through the Wooting Analog SDK
// get the MAX68HE's per-key depth. The plugin itself is native (native/, Rust, the SDK's C plugin
// ABI) and runs inside the game, not in this app: it reads the keyboard's travel stream and takes the
// app's keyboard lock only for the moment it switches the stream on. See README.md.
// This folder's index.js only reports on it (the gallery entry, MCP get_analog_sdk_plugin).
const proto = require('./protocol');

const DLL = 'max68he_analog_plugin.dll';
const FOLDER = 'max68he';

// Where the SDK looks (C:\Program Files\WootingAnalogPlugins and its sub-folders) and what is there.
// Node only: the web version has no file system and says so.
function installStatus({ fs = require('fs'), path = require('path'), env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32' || typeof fs.existsSync !== 'function') {
    return { checked: false, reason: 'the install check runs in the app on Windows (npm run web / npm run mcp)' };
  }
  const programFiles = env.ProgramFiles || 'C:\\Program Files';
  const plugins = path.join(programFiles, 'WootingAnalogPlugins');
  const target = path.join(plugins, FOLDER, DLL);
  const found = [];
  try {
    for (const e of fs.readdirSync(plugins, { withFileTypes: true })) {
      const files = e.isDirectory() ? fs.readdirSync(path.join(plugins, e.name)).map((f) => path.join(plugins, e.name, f)) : [path.join(plugins, e.name)];
      found.push(...files.filter((f) => /max68he_analog_plugin.*\.dll$/i.test(f)));
    }
  } catch { /* no plugin folder yet */ }
  const sdk = ['WootingAnalogSDK', 'wooting-analog-sdk'].map((d) => path.join(programFiles, d, 'wooting_analog_sdk.dll')).find((f) => fs.existsSync(f)) ?? null;
  return {
    checked: true,
    installed: found.length > 0,
    found,
    twice: found.length > 1,   // both builds (or two copies): the SDK would load both
    installTo: target,
    pluginFolder: plugins,
    sdk,
  };
}

function info() {
  return {
    what: 'A Wooting Analog SDK plugin: SDK games / apps read this keyboard\'s per-key depth (0..1 per HID key code).',
    install: installStatus(),
    mapping: { thresholdMm: proto.THRESHOLD_UM / 1000, fullMm: proto.FULL_UM / 1000,
      note: 'analog = depth / full travel (0 below the threshold, 1 at full travel or deeper); MAX68HE_ANALOG_FULL_MM in the game\'s environment changes full travel (0.5..4)' },
    lock: 'Reads the travel stream on the shared input collections; switches the stream on only while nobody holds the app\'s keyboard lock. With the web UI running it only reads (games get depth while an app page streams it).',
    keys: proto.USAGE_2755.map(([slot, usage, key]) => ({ slot, key, usage })),
  };
}

module.exports = {
  name: 'Wooting Analog SDK',
  description: 'Games and apps that support the Wooting Analog SDK read this keyboard\'s per-key analog depth: a native SDK plugin (plugins/analog-sdk, install it once into the SDK\'s plugin folder). Runs on the PC, inside the game; works with stock and open firmware.',
  info,
  installStatus,

  mcp: ({ server }) => {
    server.registerTool('get_analog_sdk_plugin', {
      description: 'The Wooting Analog SDK plugin (lets SDK games read the keyboard\'s per-key analog depth): whether it is installed in the SDK plugin folder, '
        + 'how depth maps to 0..1, how it shares the keyboard with this app, and the key -> HID usage table it reports. Read only; does not open the keyboard.',
    }, async () => ({ content: [{ type: 'text', text: JSON.stringify(info(), null, 2) }] }));
  },
};
