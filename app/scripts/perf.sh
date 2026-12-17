#!/bin/sh
# Scroll the browse window's grid in the background and log its frame times: the built app on scratch copies of the
# theme mod and the settings folder (every scene listed), driven through the THEMES_TEST hook, which sends the grid's
# scroll view one trackpad scroll event per display frame while a pointer rests over the grid. Nothing reaches the
# screen's pointer or another app; the app is quit at the end.
#   sh scripts/perf.sh [seconds] [points a second]      (after sh scripts/bundle.sh)
#   NO_THUMBS=1 sh scripts/perf.sh                       (without the mod's scenes/thumbs: every still drawn by WebKit)
#   WHEEL_ONLY=1 sh scripts/perf.sh                      (only the swipe over a hovered card, then quit)
# First the window's first screen of pictures: how long after it opened, and where they came from. Then three passes:
# right after opening (cold), once every still is in hand (warm), and warm with no pointer over the grid.
set -e
cd "$(dirname "$0")/.."
SECONDS_EACH=${1:-8}
SPEED=${2:-600}
. scripts/mod.sh
[ -n "$MOD" ] || { echo "no theme mod found: set CLAUDE_MODS_DIR (scripts/mod.sh)" >&2; exit 1; }
S=$(mktemp -d /tmp/themes-perf.XXXXXX)
mkdir -p "$S/mods/themes/hooks" "$S/settings" "$S/root"
cp "$MOD/catalog.json" "$S/mods/themes/"
cp "$MOD/hooks/catalog.ts" "$S/mods/themes/hooks/"
cp -R "$MOD/scenes" "$S/mods/themes/"
[ "${NO_THUMBS:-0}" = 1 ] && rm -rf "$S/mods/themes/scenes/thumbs"
printf '{ "look": "all", "show": "", "type": "", "busy": 0 }\n' > "$S/settings/.themes-settings.json"
printf 'friends\n' > "$S/settings/.themes-choice"
front() { osascript -e 'tell application "System Events" to get name of first process whose frontmost is true'; }
before=$(front)
post() { osascript -l JavaScript -e "ObjC.import('Foundation'); \$.NSDistributedNotificationCenter.defaultCenter.postNotificationNameObjectUserInfoDeliverImmediately('local.themes.mac.ui', '$1', \$(), true)" >/dev/null; }
stills() { ls "$S/root/stills" 2>/dev/null | wc -l | tr -d ' '; }
summary() {
  python3 - "$S/root/perf.json" "$1" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
print(f"{sys.argv[2]:<14} {d['frames']} frames in {d['seconds']} s ({d['clock']}, {d['periodMs']} ms, {d.get('screen', '')})  p50 {d['p50Ms']}  p95 {d['p95Ms']}  p99 {d['p99Ms']}  max {d['maxMs']} ms  "
      f"dropped {d['dropped']}  >2 frames {d['over2Periods']}  >50 ms {d['over50Ms']}  scrolled {d['scrolledPt']} pt  hovered {len(d['hoveredDuringRun'])}")
for k, v in sorted(d['costs'].items(), key=lambda kv: -kv[1]['totalMs']):
    print(f"    {k:<16} n {v['n']:<5} total {v['totalMs']:>7} ms  max {v['maxMs']:>6} ms")
turns = sorted(d.get('longTurns', {}).items(), key=lambda kv: -kv[1]['totalMs'])
if turns: print(f"  main-thread turns over a frame: {sum(v['n'] for _, v in turns)}, {round(sum(v['totalMs'] for _, v in turns))} ms, by what ran in them:")
for k, v in turns[:6]:
    print(f"    {v['n']:>4} turns {v['totalMs']:>7} ms  {k}")
PY
}
pass() {
  rm -f "$S/root/perf.json"
  post "scroll:$SECONDS_EACH:$SPEED:$2"
  i=0; while [ ! -s "$S/root/perf.json" ] && [ $i -lt $((SECONDS_EACH * 4 + 40)) ]; do sleep 0.25; i=$((i + 1)); done
  [ -s "$S/root/perf.json" ] && summary "$1" || echo "$1: no perf.json"
  cp "$S/root/perf.json" "$S/perf-$1.json" 2>/dev/null || true
}

open -n -g --env CLAUDE_MODS_DIR="$S/mods" --env CLAUDE_THEMES_DIR="$S/settings" --env THEMES_ROOT="$S/root" \
  --env THEMES_OPEN=browse --env THEMES_TEST=1 build/Themes.app
sleep 4
PID=$(pgrep -nx Themes)
ps eww -p "$PID" | tr ' ' '\n' | grep -q "^THEMES_ROOT=$S/root" || { echo "the scratch folders did not arrive"; kill "$PID"; exit 1; }
post dump; sleep 0.5
python3 -c "import json; d=json.load(open('$S/root/state.json')); print('first screen:', d.get('firstScreenMs', '?'), 'ms after the window opened,', d.get('firstScreenFromAskMs', '?'), 'ms after the first card asked; pictures from', d.get('stills', '?'))" 2>/dev/null || echo "first screen: not reported"
post wheel; sleep 3
python3 -c "import json; d=json.load(open('$S/root/wheel.json')); print('scroll over a playing card:', d['movedPt'], 'pt (want about 230); card', d['hoveredCard'] or 'none', 'by', d['hoveredBy'], '; preview', d['previewWhileHovered'], '; hit', d['hitView'], ';', d['eventCheck'])" 2>/dev/null || echo "wheel: not reported"
[ "${WHEEL_ONLY:-0}" = 1 ] && { kill "$PID"; echo "reports in $S"; exit 0; }
pass cold pointer
# let every still the grid asked for be drawn, then scroll the whole grid once more so none is missing
post "scroll:$((SECONDS_EACH * 2)):1200:none"; sleep $((SECONDS_EACH * 2 + 2))
n=-1; while [ "$(stills)" != "$n" ]; do n=$(stills); sleep 3; done
echo "stills cached: $n"
pass warm pointer
pass warm-nopointer none
echo "memory: $(ps -o rss= -p "$PID" | awk '{print int($1/1024)}') MB   front app kept: $([ "$(front)" = "$before" ] && echo yes || echo NO)"
kill "$PID"
echo "reports in $S"
