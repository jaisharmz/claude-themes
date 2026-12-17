# Themes for Claude

Animated backdrops for the Claude desktop app: about 250 scenes behind the chat, from the sky overhead and live air
traffic to chess, sports, holidays, and games you can play. One choice switches every open chat at once.

| | |
| --- | --- |
| ![The sky chart, with the constellations overhead](docs/gallery/sky.png)<br>Sky: the constellations over your place | ![Planes landing and taking off at JFK, seen from a hill, with a map of the field](docs/gallery/air-traffic-spotter.png)<br>Air traffic: the spotter at JFK, live |
| ![Two globes with the day's earthquakes, and lists of the biggest and the latest](docs/gallery/live-earth-quakes.png)<br>Live Earth: the day's earthquakes | ![A basketball court beside a card with the live score and each team's chance](docs/gallery/kalshi-game.png)<br>Kalshi: a game's score and odds, live |
| ![A football field with a scoreboard reading DAL and PHI](docs/gallery/football.png)<br>Football: a simulated game, or a real team's followed live | ![Two chess players in a dark room by a rainy window, with the moves listed](docs/gallery/grandmasters.png)<br>Grandmasters: Carlsen and Nakamura |
| ![A poker table with your hand, a pair of nines](docs/gallery/game-night.png)<br>Game Night: Hold'em | ![Snowy pines with lights, presents, and a full moon](docs/gallery/christmas.png)<br>Christmas |
| ![A haunted house on a hill under a full moon, with bats and pumpkins](docs/gallery/halloween.png)<br>Halloween: the haunted house | ![A doorway with marigolds and a rangoli, and fireworks over lit diyas](docs/gallery/diwali.png)<br>Diwali: diyas and rangoli |
| ![Two Game of Life patterns, an R-pentomino and a Diehard, with their generations](docs/gallery/game-of-life.png)<br>Automata: the Game of Life | ![A small processor's registers, program, and output, lit bit by bit](docs/gallery/circuits.png)<br>Circuits: a processor running its program |
| ![Two maps of towns, rivers, and bridges, one still growing tile by tile](docs/gallery/tile-worlds.png)<br>Tile worlds: towns grown tile by tile | ![Two views of the Mandelbrot set](docs/gallery/mandelbrot.png)<br>Fractals: the Mandelbrot set |

Every scene keeps the middle of the window clear, where the chat sits.

## Install

In the Claude desktop app, click + next to the prompt, then Plugins, Add marketplace with `jaisharmz/claude-themes`, then Add
plugin.

In a terminal:

```
claude plugin install themes --marketplace jaisharmz/claude-themes
```

The scenes come prebuilt: there is nothing to build or set up.

## The Themes app

An optional Mac menu-bar app: the scene on show, Next and Off in one click, and a window with moving previews of every
scene.

```
curl -fsSL https://raw.githubusercontent.com/jaisharmz/claude-themes/main/install.sh | sh
```

Or download `Themes.zip` from [Releases](https://github.com/jaisharmz/claude-themes/releases). Since it isn't notarized, the first
open goes through System Settings › Privacy & Security › Open Anyway. Its source is in `app/`.

## Using it

- `/themes` opens the picker: the kind of scene, the type, then the scene. Number keys pick, and Esc or Backspace steps
  back.
- `/themes <name>` switches straight to a scene, `/themes list` lists every scene and setting, and `/themes off` turns
  the backdrop off.
- `/themes random` picks one for you, and `/themes shuffle 30` changes the scene every 30 minutes.
- `/themes here <latitude> <longitude>` sets your place for the sky, the weather, and the air traffic (west and south
  are negative). Until then they are drawn for New York.
- `/play` plays the game in the backdrop yourself: Snake, Bricks, the card tables, chess, the sports, and more.
- In the desktop app, right-click a chat for Pick a theme and Next theme.

Your choices live in `~/.config/claude-themes/` (or `$CLAUDE_THEMES_DIR`), not in the plugin's folder, which an update
replaces. Any tool may write them, and every open chat follows within a second. `claude plugin update themes` updates
the mod, and `claude plugin uninstall themes` removes it and leaves your choices behind.

## What needs what

- The backdrops need a recent Claude desktop app (tested with its Claude Code 2.1.345). The commands work in a terminal
  too.
- Most scenes are drawn ahead of time and fetch nothing. The live ones ask free public services from your own machine,
  only while they are on show, with no account or key: ESPN, Kalshi, Lichess, NASA's Deep Space Network, Open-Meteo,
  GitHub, USGS, Wikipedia, Digitraffic, The Space Devs, adsb.lol, adsbdb, CelesTrak, and Cloudflare's speed test. The
  weather and the air traffic send the place you set, rounded to two decimals; the others send only what the scene
  shows, such as a team, a market, or a language.
- The Find My scene needs the Themes app and Accessibility for it (System Settings › Privacy & Security ›
  Accessibility). It shows the people who share their location with you, hides them while the screen is shared or
  recorded, and keeps what it reads on your Mac.

## Credits and licenses

The mod's own code and scenes are under the MIT License (`LICENSE`). The rest keep their own terms, set out in
`NOTICE.md`: Anthropic's theme examples (Apache 2.0), the star data from d3-celestial (BSD 3-Clause), the master games
from the Lichess database (CC0), the Grandmasters' games from pgnmentor.com, the airports, maps, and terrain from
OurAirports, Natural Earth, and NOAA ETOPO 2022 (public domain), the airport layouts from OpenStreetMap (© OpenStreetMap
contributors, ODbL, `scenes/air-osm/LICENSE.md`), and the word list from Alan Beale's 12dicts (public domain). Live
data stays its services' own: the planes from adsb.lol are ODbL, and the weather from Open-Meteo is CC BY 4.0, each
credited where it shows. Leagues, teams, players, and services are named only to say what is shown; none of them made
or endorses this mod.
