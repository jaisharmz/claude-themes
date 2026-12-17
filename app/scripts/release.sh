#!/bin/sh
# The release build: one app for Apple silicon and Intel Macs (macOS 15 or later), ad-hoc signed, zipped to
# build/Themes.zip for a GitHub release. install.sh downloads that zip from the latest release.
#   sh scripts/release.sh
set -e
cd "$(dirname "$0")/.."
sh scripts/bundle.sh --universal
APP=build/universal/Themes.app
ARCHS=$(lipo -archs "$APP/Contents/MacOS/Themes")
case "$ARCHS" in
  *arm64*x86_64*|*x86_64*arm64*) ;;
  *) echo "release: the binary is $ARCHS, not arm64 and x86_64" >&2; exit 1 ;;
esac
codesign --verify --strict "$APP"
rm -f build/Themes.zip
ditto -c -k --keepParent "$APP" build/Themes.zip
echo "zipped build/Themes.zip ($ARCHS, $(du -h build/Themes.zip | cut -f1 | tr -d ' '), version $(cat VERSION))"
