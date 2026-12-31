#!/bin/bash
# Builds the Mac app with the Command Line Tools alone.
#   ./build.sh           build/agent DM.app
#   ./build.sh install   the same, then puts it in /Applications
#   ./build.sh test      checks the notice rules
#   ./build.sh icon      draws AppIcon.icns again from icon.swift
# AGENTDM_URL=https://your-server points it at another server.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
target="$(uname -m)-apple-macos13.0"

if [ "${1:-}" = test ]; then
  swiftc -parse-as-library -target "$target" Notices.swift test.swift -o build/test
  exec build/test
fi

if [ "${1:-}" = icon ]; then
  mkdir -p build/AppIcon.iconset
  swiftc -target "$target" icon.swift -o build/icon
  build/icon build/AppIcon.iconset
  exec iconutil -c icns build/AppIcon.iconset -o AppIcon.icns
fi

url="${AGENTDM_URL:-https://agent-dm.augustocerruttisatto.workers.dev/}"
case "$url" in *[\<\>\&\"]*) echo "That address has characters it should not." >&2; exit 1 ;; esac
app="build/agent DM.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
swiftc -O -target "$target" main.swift App.swift Notices.swift -o "$app/Contents/MacOS/agentdm"
cp AppIcon.icns "$app/Contents/Resources/"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>io.github.kanchingyg.agentdm.mac</string>
  <key>CFBundleName</key><string>agent DM</string>
  <key>CFBundleExecutable</key><string>agentdm</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>To dictate messages.</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>To turn what you dictate into text.</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>AgentDMServer</key><string>$url</string>
</dict></plist>
PLIST
plutil -lint -s "$app/Contents/Info.plist"
codesign --force --sign - "$app"

if [ "${1:-}" = install ]; then
  if pgrep -f "/Applications/agent DM.app/Contents/MacOS/" >/dev/null; then echo "Quit agent DM first, then run this again." >&2; exit 1; fi
  rm -rf "/Applications/agent DM.app"
  ditto "$app" "/Applications/agent DM.app"
  echo "Installed in /Applications."
else
  echo "Built mac/$app"
fi
