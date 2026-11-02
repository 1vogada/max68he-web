#!/usr/bin/env bash
# Builds the Wooting Analog SDK plugin (native/) and runs its tests.
#   bash plugins/analog-sdk/build.sh            test + release build -> plugins/analog-sdk/dist/
#   bash plugins/analog-sdk/build.sh --abi2     for the SDK's develop branch (0.10, plugin ABI 2)
# Rust: the firmware checkout's local toolchain (x68max-firmware/tools/env.sh: rustup + cargo, MinGW
# linker) or any cargo on PATH. Needs crates hidapi, windows-sys, libc (cached by the firmware's
# ry-flash build; --offline is tried first, then the network).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FW="${X68MAX_FIRMWARE:-$HERE/../../../x68max-firmware}"   # the firmware checkout next to this one
if ! command -v cargo >/dev/null 2>&1 && [ -f "$FW/tools/env.sh" ]; then
  # shellcheck disable=SC1091
  source "$FW/tools/env.sh"
fi
command -v cargo >/dev/null 2>&1 || { echo "no cargo: install Rust (rustup) or set X68MAX_FIRMWARE to a checkout with tools/" >&2; exit 1; }
FEAT=()
[ "${1:-}" = "--abi2" ] && FEAT=(--features abi2)
cd "$HERE/native"
cargo fetch --offline 2>/dev/null || cargo fetch
cargo build --offline --release "${FEAT[@]}"
MAX68HE_ANALOG_DLL="$PWD/target/release/max68he_analog_plugin.dll" cargo test --offline "${FEAT[@]}"
# dist/ (the ABI 2 build gets an -abi2 suffix: install one of the two, never both)
SUFFIX=""
[ ${#FEAT[@]} -gt 0 ] && SUFFIX="-abi2"
mkdir -p "$HERE/dist"
for f in target/release/max68he_analog_plugin.dll target/release/libmax68he_analog_plugin.so target/release/libmax68he_analog_plugin.dylib; do
  [ -f "$f" ] || continue
  base="$(basename "$f")"
  out="$HERE/dist/${base%.*}$SUFFIX.${base##*.}"
  cp "$f" "$out" && echo "built $out"
done
