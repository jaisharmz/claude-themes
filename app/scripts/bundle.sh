#!/bin/sh
# Build Themes.app, a menu-bar app (LSUIElement: no Dock icon until the browse window opens), from the Swift package with the Command Line Tools alone (no Xcode).
#   sh scripts/bundle.sh             -> build/Themes.app for this Mac (release, ad-hoc signed)
#   sh scripts/bundle.sh --install   -> also copy it to ~/Applications
#   sh scripts/bundle.sh --universal -> build/universal/Themes.app, one binary for Apple silicon and Intel Macs
#                                       (scripts/release.sh zips it)
set -e
cd "$(dirname "$0")/.."
MODE=${1:-}
if [ "$MODE" = "--universal" ]; then
  # One build per architecture, each in its own folder, joined into one binary that runs on both.
  APP=build/universal/Themes.app
  mkdir -p build/universal
  BIN=build/universal/Themes
  rm -f "$BIN"
  for ARCH in arm64 x86_64; do
    swift build -c release --product Themes --triple "$ARCH-apple-macosx15.0" --scratch-path ".build/universal-$ARCH"
  done
  lipo -create -output "$BIN" \
    "$(swift build -c release --triple arm64-apple-macosx15.0 --scratch-path .build/universal-arm64 --show-bin-path)/Themes" \
    "$(swift build -c release --triple x86_64-apple-macosx15.0 --scratch-path .build/universal-x86_64 --show-bin-path)/Themes"
else
  APP=build/Themes.app
  swift build -c release --product Themes
  BIN="$(swift build -c release --show-bin-path)/Themes"
fi
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/Themes"
# The icon is drawn by the app itself (AppIconView), so it can't drift from the mark inside the app. It is drawn
# again only when Icon.swift changes: a fresh render differs by a few bytes, the signature covers the icon, and the
# ship check's installed copy would then never match a rebuild.
if [ ! -s build/AppIcon.icns ] || [ Sources/Themes/Icon.swift -nt build/AppIcon.icns ]; then
  rm -rf build/AppIcon.iconset
  "$APP/Contents/MacOS/Themes" --icon build/AppIcon.iconset
  iconutil -c icns -o build/AppIcon.icns build/AppIcon.iconset
fi
cp build/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
VERSION=$(cat VERSION 2>/dev/null || echo 0.1.0)
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Themes</string>
  <key>CFBundleDisplayName</key><string>Themes</string>
  <key>CFBundleIdentifier</key><string>local.themes.mac</string>
  <key>CFBundleExecutable</key><string>Themes</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>15.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.utilities</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSUIElement</key><true/>
  <key>NSLocationUsageDescription</key><string>When you choose Current location, Themes draws the sky, the weather and the live maps for where you are, rounded to about 5 km.</string>
  <key>NSLocationWhenInUseUsageDescription</key><string>When you choose Current location, Themes draws the sky, the weather and the live maps for where you are, rounded to about 5 km.</string>
</dict></plist>
PLIST
# Ad-hoc signature, not notarized: it runs on the Mac that built it. A copy downloaded in a browser needs Open Anyway
# (System Settings, Privacy & Security) on its first launch; install.sh downloads with curl, which marks nothing.
codesign --force --sign - "$APP"
echo "built $APP ($(lipo -archs "$APP/Contents/MacOS/Themes"))"
if [ "$MODE" = "--install" ]; then
  mkdir -p "$HOME/Applications"
  rm -rf "$HOME/Applications/Themes.app"
  cp -R "$APP" "$HOME/Applications/Themes.app"
  echo "installed $HOME/Applications/Themes.app"
fi
