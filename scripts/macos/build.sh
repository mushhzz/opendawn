#!/bin/bash
# Build a local, ad hoc signed macOS desktop app without launching it or installing any services.
set -euo pipefail
umask 077
if [[ "$(uname -s)" != Darwin ]]; then
  echo 'The macOS launcher requires macOS and the Xcode Command Line Tools.' >&2
  exit 1
fi

root="$(cd "$(dirname "$0")/../.." && pwd -P)"
cd "$root"
output="$root/.local/mac-build"
if [[ -L "$root/.local" || -L "$output" ]]; then
  echo 'The launcher must be built inside this checkout.' >&2
  exit 1
fi
mkdir -p "$output"
stage="$(mktemp -d "$output/.build.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
app="$stage/OpenDawn.app"
dest="$output/OpenDawn.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$stage/tmp"
export TMPDIR="$stage/tmp"
cp scripts/macos/Info.plist "$app/Contents/Info.plist"
plutil -lint "$app/Contents/Info.plist" >/dev/null

node scripts/macos/resources.mjs "$stage" "$(command -v node)" "$(command -v ollama || true)" \
  "$(command -v codex || true)" "$(command -v claude || true)"
iconutil -c icns -o "$app/Contents/Resources/OpenDawn.icns" "$stage/OpenDawn.iconset"
xcrun swiftc -parse-as-library -warnings-as-errors -O -target "$(uname -m)-apple-macosx13.0" \
  -module-cache-path "$output/cache" -framework AppKit -framework WebKit -framework UniformTypeIdentifiers -framework UserNotifications \
  -framework EventKit scripts/macos/ApplePolicy.swift scripts/macos/AppleChannel.swift scripts/macos/AppleSession.swift \
  scripts/macos/EventKitReader.swift scripts/macos/NativeAppleSources.swift \
  scripts/macos/NotificationPolicy.swift scripts/macos/NativeNotifications.swift \
  scripts/macos/FinderFiles.swift scripts/macos/NativeFiles.swift \
  -framework ApplicationServices scripts/macos/TextSelectionPolicy.swift scripts/macos/TextEditAccess.swift \
  scripts/macos/TextSelectionPanel.swift scripts/macos/NativeTextTools.swift \
  -framework ServiceManagement scripts/macos/MacPreferencePolicy.swift scripts/macos/NativeMacPreferences.swift \
  scripts/macos/Runtime.swift scripts/macos/WorkspacePolicy.swift scripts/macos/WorkspaceWindow.swift scripts/macos/App.swift \
  -o "$app/Contents/MacOS/OpenDawn"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --strict "$app"

if [[ -e "$dest" || -L "$dest" ]]; then
  if [[ -L "$dest" || "$(plutil -extract CFBundleIdentifier raw "$dest/Contents/Info.plist" 2>/dev/null || true)" != local.opendawn.launcher ]]; then
    echo 'An unrelated or linked file occupies the launcher output path.' >&2
    exit 1
  fi
  mv "$dest" "$stage/previous.app"
fi
if ! mv "$app" "$dest"; then
  if [[ -d "$stage/previous.app" ]]; then mv "$stage/previous.app" "$dest"; fi
  exit 1
fi

printf 'Created %s\n' "$dest"
shortcut="$root/OpenDawn.app"
if [[ ! -e "$shortcut" && ! -L "$shortcut" ]]; then
  ln -s ".local/mac-build/OpenDawn.app" "$shortcut"
  printf 'Added Finder shortcut %s\n' "$shortcut"
fi
if [[ ! -f dist/client/index.html ]]; then
  echo 'The launcher is built. Run npm run build before opening it.' >&2
fi
