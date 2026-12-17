#!/bin/sh
# Run the tests. With only the Command Line Tools installed, Swift Testing lives outside the default search path.
# First the theme mod's menu parity cases are exported again from its .ts fixture (scripts/parity-json.mjs), so the
# Swift test checks the same expectations as /themes and pick. The mod is the one scripts/mod.sh finds: in the public
# repository, the folder above this app, whose tests/fixtures/menu-parity.ts the export reads. Without that fixture
# or node, the cases already in Tests/ThemesKitTests/Parity are tested as they are.
set -e
cd "$(dirname "$0")/.."
. scripts/mod.sh
FIXTURE=$MOD/tests/fixtures/menu-parity.ts
if [ -z "$MOD" ]; then
  echo "parity: no theme mod found (scripts/mod.sh), so the export is skipped and the cases in Tests/ThemesKitTests/Parity are tested"
elif [ ! -f "$FIXTURE" ]; then
  echo "parity: no mod fixture at $FIXTURE, so the export is skipped and the cases in Tests/ThemesKitTests/Parity are tested"
elif ! command -v node >/dev/null 2>&1; then
  echo "parity: no node, so the export is skipped and the cases in Tests/ThemesKitTests/Parity are tested"
else
  node scripts/parity-json.mjs Tests/ThemesKitTests/Parity "$MOD" || echo "parity: the export failed, so the last export in Tests/ThemesKitTests/Parity is tested"
fi
FRAMEWORKS=/Library/Developer/CommandLineTools/Library/Developer/Frameworks
LIBRARIES=/Library/Developer/CommandLineTools/Library/Developer/usr/lib
if [ -d "$FRAMEWORKS" ] && ! xcode-select -p | grep -q Xcode.app; then
  exec swift test -Xswiftc -F -Xswiftc "$FRAMEWORKS" -Xlinker -F -Xlinker "$FRAMEWORKS" \
    -Xlinker -rpath -Xlinker "$FRAMEWORKS" -Xlinker -rpath -Xlinker "$LIBRARIES" "$@"
fi
exec swift test "$@"
