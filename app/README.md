# Themes

Themes is a Mac menu-bar app for the Claude theme mod. It names the scene on show, moves to the next scene or turns
themes off in one click, and opens a browse window with moving previews of every scene.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/jaisharmz/claude-themes/main/install.sh | sh
```

It puts Themes in `~/Applications` and opens it. With the `claude` command on your PATH it installs the theme mod
too. Without it, click + next to the prompt in the Claude desktop app, then Plugins. Add the marketplace
`jaisharmz/claude-themes`, then add the plugin `themes`.

Or download `Themes.zip` from [Releases](https://github.com/jaisharmz/claude-themes/releases), unzip it, and move
Themes.app to Applications. The app is not notarized, so the first open needs System Settings › Privacy & Security ›
Open Anyway.

Or build it from source with the Command Line Tools (`xcode-select --install`): `sh scripts/bundle.sh`, then open
`build/Themes.app`.

Themes needs macOS 15 or later, on Apple silicon or Intel.

## Find My

The Find My scene shows the people who share their location with you. To draw it, Themes reads the Find My window, so
it needs Accessibility. Switch on Themes in System Settings › Privacy & Security › Accessibility. It asks only once
that scene is on show, and what it reads stays on your Mac.

## Working on it

```sh
sh scripts/bundle.sh --install   # build for this Mac and copy to ~/Applications
sh scripts/release.sh            # one app for Apple silicon and Intel, zipped to build/Themes.zip
sh scripts/test.sh               # tests, with the mod's menu parity cases exported again first
sh scripts/try.sh                # the built app driven in the background on scratch copies, its writes checked
sh scripts/perf.sh               # the grid scrolled in the background, frame times logged, and a swipe over a playing card
.build/release/Themes --snapshot build/snapshots   # every screen to PNG, made-up data, no window
.build/release/Themes --where    # where the app finds the mod
```

- The app uses the first mod it finds. It looks in `$CLAUDE_MODS_DIR/themes`, then in a folder Claude Code loads a
  copy of the mod from (`CLAUDE_CODE_PLUGIN_DIRS`, folders joined by ":", in the app's environment or the `env` of
  `settings.json`), then at the `themes` plugin Claude Code installed from any marketplace. That last one is the
  newest install in `plugins/installed_plugins.json` whose folder is still there. Both files are in
  `$CLAUDE_CONFIG_DIR`, else `~/.claude`. No other folder is read, so a copy in `~/Documents` is used only when a
  setting names it, and nobody else sees macOS's Documents prompt. The app looks again every three seconds, so it
  follows an install, an update, or a removal. With no mod, the menu and the window give the install command. The
  scripts look the same way, after the folder above `app/` in the public repository (`scripts/mod.sh`).
- `CLAUDE_THEMES_DIR` moves the settings folder (default `~/.config/claude-themes`), and `THEMES_ROOT` the stills
  cache (default `~/Library/Application Support/Themes`). Tests point all three at scratch.
- `Sources/ThemesKit` is the data layer, with no UI: where the mod is, the catalog, the settings file, and the menu's
  columns, a port of the mod's `/themes` columns (its hooks/picker.tsx), so the app and the mod's other menus are one
  menu: Show (with Look, Shuffle, Holidays, and Place), Type, a type's Style (Christmas, Halloween), Busy and Scene, and
  each type's own columns (a sport's Sport and Game, and behind Home and Away the team chain, Conference and Division
  or Country and League, then the team; Kalshi's Market with its search, Markets and Format; Grandmasters' Style,
  Players and Game with a search, each an option of its one scene; a Christmas pines scene's Style after it; Sky's
  View, Satellites and Follow; Live Earth's View and its six columns; Air
  traffic's View, Plane, Tower and Area; Find My's settings, View and Everyone; Network's tests; Lichess TV's Channel;
  Chess classics' and Chess engines' Game; the Deep Space Network's Spacecraft). What the scene on show displays
  (`.themes-now.json`) ends the column that chooses such a thing, as in the other menus. Inside a type the look drops
  nothing: a scene, style, busy level, pair, view or game it hides is listed dimmed, and applying one sets the look to
  All.
- The window: Show (with Random, Off, Look, Holidays, Place and Shuffle) and Type in the sidebar; the columns that
  narrow a type's scenes (Style, Players, Sport, Busy) as chips above the grid, each from its All, with the scene or
  View column's "All, in turn" and Random beside them; the grid, with the scenes the look hides dimmed after the rest; and in the detail every column after the card's place, drawn from
  the menu's own columns, so a column the menu gains shows there with no new view. A click is Enter, as in the other
  menus: a card shows its scene at once (one on show is left as it is, so a game is not started over), a row is
  written and shown at once, and a row that opens a column (Home ›, a conference, a search) opens it below.
- Scenes with options (the mod's hooks/forms.ts): Grandmasters and each Christmas pines scene are one card whose
  options (Style, Players, and a pair's Game) are its own columns, written at once (`grandmasters.style`,
  `styles.<scene>`; the default removes the key, "turn" is All, in turn). Their other drawings are the catalog's
  `forms`, listed nowhere: a form's id saved before the merge is still the choice, its scene marked on show with its
  values, and a card previews the drawing its values name now, as the runtime picks it.
- The teams come from the file the mod's runtime caches them in (`.themes-teams.json`); the app never asks ESPN, so a
  league no menu has loaded yet says to open /themes or pick. Kalshi is the one service the app asks itself, and only
  for words typed in the Market column's search: the same two requests the mod's browse makes (the site's search,
  the events list if that fails, and today's games), off the main thread, once the typing rests.
- `Sources/Themes` is the app: the menu-bar extra, the browse window, and one shared WebKit view for the moving
  preview, which plays in the detail pane, or on a card once the pointer and the grid have rested. It takes no input,
  and every wheel event over the grid is handed to the grid before the window delivers it, stopping a card's preview
  at once, so a scroll over a playing card always moves the grid.
- A card shows the scene's poster: the two side gutters it draws its subject in (11% to 25% and 79% to 92% of the
  window's width, 9% to 86% of its height), side by side with a hairline between, since every scene keeps the middle
  clear for the chat. The poster is the mod's own (`scenes/posters`, named as `scenes/thumbs` is, both drawn by its
  `src/thumbs.mjs` with headless Chrome; the geometry is its `src/poster.mjs` and ThemesKit's `Poster`), else one this
  app drew earlier, else the mod's thumbnail with its two gutters cut out (a mod older than its posters), else one
  WebKit draws now with the animations paused at six seconds (a scene newer than the pictures, or the sports strip at
  another width). The detail shows the whole window, the mod's thumbnail first, under a faint chat column. Each
  picture is decoded off the main thread and kept in memory while the window is open, so scrolling never waits on a
  file. A hovered card's moving preview plays in the poster's layout: the scene's SVG twice, each copy clipped to its
  gutter.
- It reads the mod's `catalog.json` and `hooks/catalog.ts` (each scene's file) and writes `.themes-choice` and
  `.themes-settings.json` the way the mod's menus do: read, set one key, write a temporary file and rename it, every
  other key kept. Every open Claude chat follows within a second, and the app follows the other menus the same way.
- `Tests/ThemesKitTests/Parity` holds the mod's parity cases (the menus' columns, Enter on an option, and g) as JSON
  beside the catalog they were counted from and the mod's slices of the airports and places. Every count in the cases
  comes from the catalog, so `scripts/parity-json.mjs` exports the cases and the catalog together whenever either
  moves, keeping only the scenes the mod may share. Without the mod's `tests/fixtures/menu-parity.ts`, `test.sh` says
  so and tests the cases already there.
- Place (`.themes-location`, the sidebar's Settings): the current location, or a city typed and matched against the
  mod's offline places (`scenes/air-places.json`). While the file says `here` (chosen here or in another menu), the
  app asks Core Location every 15 minutes and writes the place rounded to a twentieth of a degree, about 5 km. It
  asks nothing otherwise, so macOS's location prompt only follows that choice, and allowing it is the person's.
  `THEMES_LOCATION=0` turns this off in tests.
- `THEMES_TEST=1` turns on a hook for tests: a distributed notification names a menu item or a window act, and
  `Probe.swift`'s signposts, frame-time log and scroll driver. With it, `THEMES_APPEARANCE=dark` (or `light`) sets the
  app's own appearance, so the window can be looked at both ways without changing the Mac's. Off in normal use.
- Find My (`Sources/Themes/FindMyReader.swift`, parsing in `ThemesKit/FindMy.swift`): while the mod's "Find My: around
  you" scene is on show (it writes `.themes-findmy-wanted.json`), the app reads the Find My window through the
  accessibility tree every three minutes and writes `.themes-findmy.json` (mode 600) to the settings folder, which
  keeps the last good reading through any later state (Find My closed, no access, or the screen locked). It never
  opens, types into or brings forward Find My, presses no tab unless the scene asks for devices and items
  (`findmy.things: "on"`; then Devices and Items every 15 minutes, never while Find My is in front), scrolls the
  People list back to where it was, reads no cache or keychain, and logs nothing it reads. Sharing is judged by the
  Window Server's StatusIndicator windows together with its cursor window (ThemesKit's CaptureGate). The browse
  window's detail for Find My has its People, While sharing and Things settings, a View row from the views the scene
  last listed, and the people it shows, each centring the map. A rebuild is signed anew, so Accessibility may need
  switching on again. `THEMES_FINDMY_PROMPT=0` keeps macOS's prompt away in tests, `THEMES_FINDMY_EVERY` (seconds)
  reads more often, and under `THEMES_TEST` the notification `local.themes.mac.findmy` with "read" or "dump" reads now
  or writes `findmy-probe.json` to the cache.
- The build is ad-hoc signed, not notarized. `scripts/install.sh` is the one-line installer (the public repository
  keeps it at its root), and `scripts/public.sh <dir>` exports this app's committed source into `<dir>/app` and the
  installer into `<dir>`.
