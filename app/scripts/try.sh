#!/bin/sh
# Drive the built app in the background on scratch copies of the theme mod and the settings folder, and check what it
# writes. It never reads or writes the real ~/.config/claude-themes, never reads ~/Documents from the app (so no folder
# prompt), never takes focus (open -g), and quits the app at the end.
#   sh scripts/try.sh            (after sh scripts/bundle.sh)
# The menu bar's items are pressed through the THEMES_TEST hook (a distributed notification naming an item), which
# runs the same code as a click; the window's acts go through the same rows its buttons use.
set -e
cd "$(dirname "$0")/.."
. scripts/mod.sh
[ -n "$MOD" ] || { echo "no theme mod found: set CLAUDE_MODS_DIR (scripts/mod.sh)" >&2; exit 1; }
S=$(mktemp -d "${TMPDIR:-/tmp}/themes-try.XXXXXX")
mkdir -p "$S/mods/themes/hooks" "$S/settings" "$S/root"
cp "$MOD/catalog.json" "$S/mods/themes/"
cp "$MOD/hooks/catalog.ts" "$S/mods/themes/hooks/"
cp -R "$MOD/scenes" "$S/mods/themes/"
cat > "$S/settings/.themes-settings.json" <<JSON
{ "look": "dark", "type": "", "busy": 0, "teams": { "football": { "home": "SF", "away": "CHI" } }, "later": { "kept": true } }
JSON
printf 'friends\n' > "$S/settings/.themes-choice"
# made-up teams, as the mod's runtime caches them
cp Tests/ThemesKitTests/Fixtures/teams.json "$S/settings/.themes-teams.json"
front() { osascript -e 'tell application "System Events" to get name of first process whose frontmost is true'; }
# the front process by its id: the person's own copy of the app has the same name, and they may switch apps meanwhile
frontpid() { osascript -e 'tell application "System Events" to get unix id of first process whose frontmost is true'; }
before=$(front)
post() { osascript -l JavaScript -e "ObjC.import('Foundation'); \$.NSDistributedNotificationCenter.defaultCenter.postNotificationNameObjectUserInfoDeliverImmediately('$1', '$2', \$(), true)" >/dev/null; sleep "${3:-0.6}"; }
ui() { post local.themes.mac.ui "$1" "$2"; }
press() { post local.themes.mac.press "$1" "$2"; }
dump() { ui dump 0.4; cat "$S/root/state.json"; }
get() { python3 -c "import json,sys; d=json.load(open('$S/root/state.json')); print(eval(sys.argv[1]))" "$1"; }
setting() { python3 -c "import json,sys; d=json.load(open('$S/settings/.themes-settings.json')); print(eval(sys.argv[1]))" "$1"; }
# counts the live catalog should give, worked out here rather than written in
count() { python3 -c "import json,sys; c=[t for t in json.load(open('$S/mods/themes/catalog.json'))['choices'] if t['id']!='off']; print(eval(sys.argv[1]))" "$1"; }
DARK_LIVE=$(count "len([t for t in c if 'dark' in t.get('looks',['light','dark']) and 'live' in t.get('tags',[])])")
DARK_ALL=$(count "len([t for t in c if 'dark' in t.get('looks',['light','dark'])])")
DARK_LIVE_SPORTS=$(count "len([t for t in c if 'dark' in t.get('looks',['light','dark']) and 'live' in t.get('tags',[]) and t.get('theme')=='Sports'])")
DARK_FRACTALS_2=$(count "len([t for t in c if 'dark' in t.get('looks',['light','dark']) and t.get('theme')=='Fractals' and t.get('busy')==2])")
# Find's words each begin a word of a scene's own (its find words, its busy band, its looks), at Dark
DARK_REPLAY_CHESS=$(count "len([t for t in c if 'dark' in t.get('looks',['light','dark']) and all(any(w.startswith(x) for w in __import__('re').split(r'[^0-9a-z]+', (t.get('find','')+' '+('calm' if t.get('busy',0)<=2 else 'lively' if t.get('busy')==3 else 'busy')+' '+' '.join(t.get('looks',['light','dark']))).lower())) for x in ['replay','chess'])])")
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: got [$2], want [$3]"; fail=1; fi; }

open -n -g --env CLAUDE_MODS_DIR="$S/mods" --env CLAUDE_THEMES_DIR="$S/settings" --env THEMES_ROOT="$S/root" \
  --env THEMES_OPEN=browse --env THEMES_TEST=1 --env THEMES_LOCATION=0 --env THEMES_FINDMY_PROMPT=0 build/Themes.app
sleep 3
PID=$(pgrep -nx Themes)
check "the scratch folders arrived" "$(ps eww -p "$PID" | tr ' ' '\n' | grep -c "^CLAUDE_THEMES_DIR=$S/settings")" 1
check "the front app kept the front" "$(front)" "$before"
check "this app is not in front" "$([ "$(frontpid)" = "$PID" ] && echo yes || echo no)" "no"

ui dump; check "the menu bar names the scene on show" "$(get 'd["bar"]')" "Friends"
# the pointer rests on a card until its preview plays, then a swipe there goes through the window's hit testing
ui wheel 0
# the pointer may try a few points before one rests on a card, so the report is waited for, up to ten seconds
for _ in $(seq 50); do [ -f "$S/root/wheel.json" ] && break; sleep 0.2; done
wheel() { python3 -c "import json,sys; d=json.load(open('$S/root/wheel.json')); print(eval(sys.argv[1]))" "$1"; }
echo "      wheel: $(cat "$S/root/wheel.json" | tr -d '\n' | tr -s ' ')"
check "a card's preview plays under the resting pointer" "$(wheel 'd["previewWhileHovered"] != "none" and d["hoveredCard"] != ""')" "True"
check "the swipe was aimed at that card" "$(wheel 'd["eventCheck"].split(", card point ")[0].replace("event at ", "") == d["eventCheck"].split(", card point ")[1]')" "True"
check "a scroll over that card moves the grid" "$(wheel 'abs(d["movedPt"]) >= 100')" "True"
ui "show:Live"; ui "type:Sports"; ui dump
check "Show Live narrows Type" "$(get 'd["types"][0], "Sports '"$DARK_LIVE_SPORTS"'" in d["types"]')" "('All types $DARK_LIVE', True)"
check "the settings got show and type" "$(setting 'd["show"], d["type"], d["busy"]')" "('live', 'Sports', 0)"
check "every other key kept" "$(setting 'd["later"]["kept"], d["teams"]["football"]["home"]')" "(True, 'SF')"
ui "select:football"; ui dump
check "a click on a card shows its scene" "$(cat "$S/settings/.themes-choice")" "football"
check "under Live, Game starts with the real games" "$(get '[c for c in d["controls"] if c.startswith("Game: ")][0][6:].split(", ")[:2]')" "['Follow SF', 'Follow CHI']"
ui "click:game:football|follow:SF"; ui dump
check "a click on Follow SF follows SF's game" "$(setting 'd["live"]["football"]'):$(cat "$S/settings/.themes-choice")" "SF:football"
check "and the menu bar says so" "$(get 'd["bar"]')" "Football · SF"
check "the menu offers the games" "$(get 'd["barItems"][2:6]')" "['Simulated', '✓ Follow SF', 'Follow CHI', 'Replay: Super Bowl LI']"
press "game:sim"; ui dump
check "one click on Simulated stops following" "$(setting 'd["live"].get("football")'):$(get 'd["bar"]')" "None:Football"
press "game:football-classic"; ui dump
check "one click on Replay applies the replay" "$(cat "$S/settings/.themes-choice")" "football-classic"
ui "click:game:football|strip"; ui "click:game:football|strip"; ui "click:game:football|callouts"
check "Strip width and Callouts are written, the replay kept on show" "$(setting 'd["strip"]["left"], d["strip"]["right"], d["callouts"]'):$(cat "$S/settings/.themes-choice")" "(64, 95, False):football-classic"
ui "click:game:football|home"; ui dump
check "Home opens the team chain" "$(get '[c.split(": ")[0] for c in d["controls"]]')" "['Game', 'Conference', 'Home team']"
ui "click:team:football:home:nfl|team:KC"
check "a click on a team writes it" "$(setting 'd["teams"]["football"]["home"]')" "KC"
ui "show:All"; ui "type:Fractals"; ui "busy:2"; ui dump
check "Busy narrows only the scene list" "$(get 'len(d["scenes"]), d["types"][0]')" "($DARK_FRACTALS_2, 'All types $DARK_ALL')"
ui "type:Dungeon"; ui dump
check "a new type sets Busy back to any" "$(setting 'd["busy"]'):$(get 'len(d["scenes"])')" "0:1"
press next; check "Next scene steps on" "$(cat "$S/settings/.themes-choice")" "dungeon-crawl"
press off; check "Off turns themes off" "$(cat "$S/settings/.themes-choice")" "off"
printf 'kalshi\n' > "$S/settings/.themes-choice"; sleep 1.4; ui dump
check "a choice written by another menu shows within a second" "$(get 'd["bar"]')" "Markets"
press "market:cat:Politics"
check "one click picks Kalshi's market" "$(setting 'd["kalshi"]["turn"]')" "{'category': 'Politics'}"
ui "query:replay chess"; ui dump
check "Find works across the catalog at the look" "$(get 'len(d["scenes"])')" "$DARK_REPLAY_CHESS"
ls "$S/settings" | grep -q '\.tmp$' && check "no temporary files left" yes no || check "no temporary files left" no no
# the app writes every time it became active, with the act before it (THEMES_TEST): none may bring it forward
check "nothing the test did brought the app forward" "$(tr '\n' ';' < "$S/root/activated.txt" 2>/dev/null)" ""
check "this app is still not in front" "$([ "$(frontpid)" = "$PID" ] && echo yes || echo no)" "no"
[ "$(front)" = "$before" ] || echo "note  the front app is now $(front), not $before: someone switched apps during the run, or another copy came forward"
echo "stills drawn: $(ls "$S/root/stills" 2>/dev/null | wc -l | tr -d ' ')   memory: $(ps -o rss= -p "$PID" | awk '{print int($1/1024)}') MB"
kill "$PID"
[ $fail = 0 ] && { echo "try passed"; rm -rf "$S"; } || { echo "try failed (scratch kept in $S)"; exit 1; }
