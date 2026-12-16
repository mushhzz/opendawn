#!/bin/bash
# Type-check AppKit and run only the headless Foundation runtime and policy tests.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/../.." && pwd -P)"
cd "$root"
output="$root/.local/mac-build"
[[ "$(uname -s)" == Darwin && ! -L "$root/.local" && ! -L "$output" ]] || exit 1
mkdir -p "$output"
stage="$(mktemp -d "$output/.test.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
fixture="$stage/mock stack"
production="$stage/real server"
mkdir -p "$stage/tmp" "$fixture/server" "$fixture/dist/client" "$fixture/node_modules/express" "$production/dist/client"
export TMPDIR="$stage/tmp"
cp scripts/macos/fixture.mjs "$fixture/server/main.ts"
cp scripts/macos/fixture.mjs "$fixture/model.mjs"
chmod +x "$fixture/model.mjs"
touch "$fixture/dist/client/index.html" "$fixture/node_modules/express/package.json"
# Isolated backend smoke with the actual checkout's server. No real workspace or built page is read.
ln -s "$root/server" "$production/server"
ln -s "$root/node_modules" "$production/node_modules"
touch "$production/dist/client/index.html"
for key in NSCalendarsFullAccessUsageDescription NSRemindersFullAccessUsageDescription NSCalendarsUsageDescription NSRemindersUsageDescription; do
  [[ -n "$(plutil -extract "$key" raw scripts/macos/Info.plist)" ]] || exit 1
done
[[ "$(plutil -extract CFBundleDocumentTypes.0.LSHandlerRank raw scripts/macos/Info.plist)" == None ]]
[[ "$(plutil -extract CFBundleDocumentTypes.0.CFBundleTypeRole raw scripts/macos/Info.plist)" == Viewer ]]
xcrun swiftc -parse-as-library -warnings-as-errors -target "$(uname -m)-apple-macosx13.0" \
  -module-cache-path "$output/cache" -typecheck -framework AppKit -framework WebKit -framework UniformTypeIdentifiers -framework UserNotifications \
  -framework EventKit scripts/macos/ApplePolicy.swift scripts/macos/AppleChannel.swift scripts/macos/AppleSession.swift \
  scripts/macos/EventKitReader.swift scripts/macos/NativeAppleSources.swift \
  scripts/macos/NotificationPolicy.swift scripts/macos/NativeNotifications.swift \
  scripts/macos/FinderFiles.swift scripts/macos/NativeFiles.swift \
  -framework ApplicationServices scripts/macos/TextSelectionPolicy.swift scripts/macos/TextEditAccess.swift \
  scripts/macos/TextSelectionPanel.swift scripts/macos/NativeTextTools.swift \
  -framework ServiceManagement scripts/macos/MacPreferencePolicy.swift scripts/macos/NativeMacPreferences.swift \
  scripts/macos/Runtime.swift scripts/macos/WorkspacePolicy.swift scripts/macos/WorkspaceWindow.swift scripts/macos/App.swift
xcrun swiftc -parse-as-library -warnings-as-errors -target "$(uname -m)-apple-macosx13.0" \
  -module-cache-path "$output/cache" scripts/macos/Runtime.swift scripts/macos/WorkspacePolicy.swift \
  scripts/macos/ApplePolicy.swift scripts/macos/AppleChannel.swift scripts/macos/AppleSession.swift scripts/macos/AppleTests.swift \
  scripts/macos/NotificationPolicy.swift scripts/macos/NotificationTests.swift \
  scripts/macos/FinderFiles.swift scripts/macos/FinderTests.swift \
  scripts/macos/TextSelectionPolicy.swift scripts/macos/TextSelectionTests.swift \
  scripts/macos/MacPreferencePolicy.swift scripts/macos/MacPreferenceTests.swift \
  scripts/macos/PolicyTests.swift scripts/macos/RuntimeTests.swift -o "$stage/test-runner"
if otool -L "$stage/test-runner" | grep -E '/(AppKit|EventKit|ServiceManagement)\.framework/'; then
  echo 'The headless fixture must not link AppKit, EventKit or ServiceManagement.' >&2
  exit 1
fi
env -i HOME="$stage" USER="opendawn-test" TMPDIR="$stage/tmp" LANG="en_US.UTF-8" PATH="/usr/bin:/bin:/usr/sbin:/sbin" \
  OPENDAWN_LOCAL_ONLY=1 OPENDAWN_DATA_DIR="$production/.data" OPENDAWN_TEST_PACKAGE_PATH="${OPENDAWN_TEST_PACKAGE_PATH:-}" \
  "$stage/test-runner" "$fixture" "$(command -v node)" "$production"
