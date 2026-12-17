# Themes for Claude

Animated backdrops for the Claude desktop app: about 250 scenes behind the chat, from Turing machines and flow
matching to chess, sports, holidays, live air traffic, and games you can play. One choice switches every open chat at once.

<p align="center"><img src="docs/gallery/hero-christmas.gif" alt="Friends in the snow under lit pines on both sides of the window, the middle left clear for the chat" width="800"></p>

Every scene keeps the middle of the window clear for the chat. Each picture below puts a scene's two sides together:

<table>
<tr>
<td width="25%"><img src="docs/gallery/turing-machine.gif" alt="A Turing machine's tape, head and rule table working out a GCD in unary" width="100%"><br><sub>Turing machine: GCD</sub></td>
<td width="25%"><img src="docs/gallery/brainfuck-gcd.gif" alt="A Brainfuck program's source, compiled code and tape computing gcd(48, 18)" width="100%"><br><sub>Brainfuck: GCD</sub></td>
<td width="25%"><img src="docs/gallery/pipeline-primes.gif" alt="A five-stage RISC-V pipeline running a sieve of the primes below 30" width="100%"><br><sub>Pipeline: primes</sub></td>
<td width="25%"><img src="docs/gallery/life-alu.gif" alt="A 2-bit ALU built from glider guns in Conway's Game of Life" width="100%"><br><sub>Life: a 2-bit ALU</sub></td>
</tr>
<tr>
<td width="25%"><img src="docs/gallery/wireworld-computer.gif" alt="A Wireworld machine of 7,264 cells working out gcd(48, 18)" width="100%"><br><sub>Wireworld: a GCD machine</sub></td>
<td width="25%"><img src="docs/gallery/flow-field.gif" alt="Noise flowing onto five clusters along the flow matching velocity field" width="100%"><br><sub>Flow matching</sub></td>
<td width="25%"><img src="docs/gallery/schrodinger-bridge.gif" alt="Noise draws joined to data draws by Brownian bridges, with the coupling matrix" width="100%"><br><sub>Schrödinger bridge</sub></td>
<td width="25%"><img src="docs/gallery/model-inference.gif" alt="A tiny transformer generating text one token at a time, with its attention" width="100%"><br><sub>Model inference</sub></td>
</tr>
<tr>
<td width="25%"><img src="docs/gallery/euler-line.gif" alt="A moving triangle whose circumcenter, centroid, nine-point center and orthocenter stay on one line" width="100%"><br><sub>Euler line</sub></td>
<td width="25%"><img src="docs/gallery/feuerbach.gif" alt="A nine-point circle touching the incircle and the three excircles" width="100%"><br><sub>Feuerbach's theorem</sub></td>
<td width="25%"><img src="docs/gallery/textbook-covers.gif" alt="Math textbook covers whose figures draw themselves" width="100%"><br><sub>Textbook covers</sub></td>
<td width="25%"><img src="docs/gallery/doubles.gif" alt="A sliding number-tile game played by a lookahead search" width="100%"><br><sub>Doubles</sub></td>
</tr>
<tr>
<td width="25%"><img src="docs/gallery/grandmasters.gif" alt="Two chess players in a dark room, the moves listed beside them" width="100%"><br><sub>Grandmasters</sub></td>
<td width="25%"><img src="docs/gallery/super-bowl-li.gif" alt="A replay of Super Bowl LI with the scoreboard" width="100%"><br><sub>Super Bowl LI, replayed</sub></td>
<td width="25%"><img src="docs/gallery/christmas.gif" alt="Friends in the snow under lit pines" width="100%"><br><sub>Christmas</sub></td>
<td width="25%"><img src="docs/gallery/web-swing.gif" alt="A hero swinging between city towers" width="100%"><br><sub>Web swing</sub></td>
</tr>
</table>

Some scenes are drawn live from public data while they are on show:

| | |
| --- | --- |
| ![The sky chart, with the constellations overhead](docs/gallery/sky.png)<br>Sky: the constellations over your place | ![Planes landing and taking off at JFK, seen from a hill, with a map of the field](docs/gallery/air-traffic-spotter.png)<br>Air traffic: the spotter at JFK, live |
| ![Two globes with the day's earthquakes, and lists of the biggest and the latest](docs/gallery/live-earth-quakes.png)<br>Live Earth: the day's earthquakes | ![A basketball court beside a card with the live score and each team's chance](docs/gallery/kalshi-game.png)<br>Kalshi: a game's score and odds, live |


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
