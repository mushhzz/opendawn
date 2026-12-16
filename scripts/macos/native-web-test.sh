#!/bin/bash
# Optional system WebKit smoke. Never starts the desktop app or creates a window.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/../.." && pwd -P)"
cd "$root"

if [[ "$(uname -s)" != Darwin || "$(id -u)" == 0 ]]; then
  echo 'This optional test requires macOS and a non-root graphical login.' >&2
  exit 1
fi
if [[ "$(/bin/launchctl managername 2>/dev/null || true)" != Aqua ]]; then
  echo 'No graphical login is available for a detached WKWebView.' >&2
  exit 1
fi
# Check the installed tools before invoking xcrun, which can otherwise prompt for installation.
if ! /usr/bin/xcode-select -p >/dev/null 2>&1; then
  echo 'The Xcode Command Line Tools must already be installed.' >&2
  exit 1
fi
if [[ ! -f dist/client/index.html || ! -d dist/client/assets || ! -f node_modules/express/package.json ]]; then
  echo 'Build the production client with npm run build before this test.' >&2
  exit 1
fi
compiler="$(/usr/bin/xcrun --sdk macosx --find swiftc)"
sdk="$(/usr/bin/xcrun --sdk macosx --show-sdk-path)"
node="$(command -v node)"
stage="$(mktemp -d /private/tmp/opendawn-native-web.XXXXXXXX)"
trap 'rm -rf -- "$stage"' EXIT
mkdir -m 700 "$stage/home" "$stage/tmp" "$stage/rules" "$stage/fixture"
env -i HOME="$stage/home" CFFIXED_USER_HOME="$stage/home" USER=opendawn-native-test \
  TMPDIR="$stage/tmp/" LANG=en_US.UTF-8 PATH="/usr/bin:/bin:/usr/sbin:/sbin" \
  OPENDAWN_NAME='Native Fixture' OPENDAWN_LOCAL_ONLY=1 OPENDAWN_DATA_DIR="$stage/fixture/state" \
  OPENDAWN_VOICE_DIR="$stage/fixture/voice" \
  "$node" scripts/macos/web-fixture.mjs "$stage" "$compiler" "$sdk"
