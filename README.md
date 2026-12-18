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

All of them, by type, are at the end of this page: [every scene](#every-scene).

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

## Every scene

Each one moving, its two sides together. A machine's other programs follow it.

### Christmas

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/friends.gif" alt="Friends" width="100%"><br><sub>Friends</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/pixel-friends.gif" alt="Friends: Friends" width="100%"><br><sub>Friends: Friends</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/ascii-friends.gif" alt="Friends: Friends" width="100%"><br><sub>Friends: Friends</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/cabin.gif" alt="Cabin" width="100%"><br><sub>Cabin</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/pixel-cabin.gif" alt="Cabin: Cabin" width="100%"><br><sub>Cabin: Cabin</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/ascii-cabin.gif" alt="Cabin: Cabin" width="100%"><br><sub>Cabin: Cabin</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/bus.gif" alt="Night bus" width="100%"><br><sub>Night bus</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/pixel-bus.gif" alt="Night bus: Night bus" width="100%"><br><sub>Night bus: Night bus</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/ascii-bus.gif" alt="Night bus: Night bus" width="100%"><br><sub>Night bus: Night bus</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/christmas.gif" alt="Sleigh" width="100%"><br><sub>Sleigh</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/pixel-christmas.gif" alt="Sleigh: Sleigh" width="100%"><br><sub>Sleigh: Sleigh</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/ascii-christmas.gif" alt="Sleigh: Sleigh" width="100%"><br><sub>Sleigh: Sleigh</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/classic.gif" alt="Classic" width="100%"><br><sub>Classic</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/pixel-classic.gif" alt="Classic: Classic" width="100%"><br><sub>Classic: Classic</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/ascii-classic.gif" alt="Classic: Classic" width="100%"><br><sub>Classic: Classic</sub></td>
</tr>
</table>

### New Year's Eve

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/newyear-toast.gif" alt="Midnight toast" width="100%"><br><sub>Midnight toast</sub></td>
</tr>
</table>

Drawn live while on show: Countdown.

### Lunar New Year

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/lunar-lanterns.gif" alt="Lanterns" width="100%"><br><sub>Lanterns</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/lunar-dragon.gif" alt="Dragon dance" width="100%"><br><sub>Dragon dance</sub></td>
</tr>
</table>

### Halloween

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/halloween-house.gif" alt="Haunted house" width="100%"><br><sub>Haunted house</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/halloween-patch.gif" alt="Pumpkin patch" width="100%"><br><sub>Pumpkin patch</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/halloween-street.gif" alt="Trick-or-treat" width="100%"><br><sub>Trick-or-treat</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/halloween-friends.gif" alt="Friends" width="100%"><br><sub>Friends</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/pixel-halloween-house.gif" alt="Haunted house" width="100%"><br><sub>Haunted house</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/pixel-halloween-patch.gif" alt="Pumpkin patch" width="100%"><br><sub>Pumpkin patch</sub></td>
</tr>
</table>

### Diwali

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/diwali-diyas.gif" alt="Diyas and rangoli" width="100%"><br><sub>Diyas and rangoli</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/diwali-rangoli.gif" alt="Rangoli" width="100%"><br><sub>Rangoli</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/diwali-lanterns.gif" alt="Lanterns" width="100%"><br><sub>Lanterns</sub></td>
</tr>
</table>

### Thanksgiving

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/thanksgiving-table.gif" alt="Harvest table" width="100%"><br><sub>Harvest table</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/thanksgiving-leaves.gif" alt="Falling leaves" width="100%"><br><sub>Falling leaves</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/thanksgiving-parade.gif" alt="Parade balloon" width="100%"><br><sub>Parade balloon</sub></td>
</tr>
</table>

### Hanukkah

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/hanukkah-dreidels.gif" alt="Dreidels" width="100%"><br><sub>Dreidels</sub></td>
</tr>
</table>

Drawn live while on show: Menorah.

### Automata

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/life-evolving.gif" alt="Evolving" width="100%"><br><sub>Evolving</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/life-night.gif" alt="Life" width="100%"><br><sub>Life</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/life-swarm.gif" alt="Swarm" width="100%"><br><sub>Swarm</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/life-traffic.gif" alt="Traffic" width="100%"><br><sub>Traffic</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/life-garden.gif" alt="Garden" width="100%"><br><sub>Garden</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/life-drift.gif" alt="Drift" width="100%"><br><sub>Drift</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/life-still.gif" alt="Still" width="100%"><br><sub>Still</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/wireworld.gif" alt="Wireworld" width="100%"><br><sub>Wireworld</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/wireworld-quiet.gif" alt="Slow wires" width="100%"><br><sub>Slow wires</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/rule-30.gif" alt="Rule 30" width="100%"><br><sub>Rule 30</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/life-shooters.gif" alt="Shooters" width="100%"><br><sub>Shooters</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/life-adder.gif" alt="2-bit adder" width="100%"><br><sub>2-bit adder</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/wireworld-counter.gif" alt="Counter" width="100%"><br><sub>Counter</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/brians-brain.gif" alt="Brian's Brain" width="100%"><br><sub>Brian's Brain</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/langtons-ant.gif" alt="Langton's ant" width="100%"><br><sub>Langton's ant</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/rule-110.gif" alt="Rule 110" width="100%"><br><sub>Rule 110</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/gray-scott.gif" alt="Gray-Scott" width="100%"><br><sub>Gray-Scott</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/life-circuits.gif" alt="Life: 2-bit ALU" width="100%"><br><sub>Life: 2-bit ALU</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/life-circuits-full.gif" alt="Life: 2-bit ALU: Life: full adder" width="100%"><br><sub>Life: 2-bit ALU: Life: full adder</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/life-circuits-dec2.gif" alt="Life: 2-bit ALU: Life: 2-to-4 decoder" width="100%"><br><sub>Life: 2-bit ALU: Life: 2-to-4 decoder</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/life-circuits-mux4.gif" alt="Life: 2-bit ALU: Life: 4-to-1 mux" width="100%"><br><sub>Life: 2-bit ALU: Life: 4-to-1 mux</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/life-circuits-sub2.gif" alt="Life: 2-bit ALU: Life: 2-bit subtractor" width="100%"><br><sub>Life: 2-bit ALU: Life: 2-bit subtractor</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/life-circuits-cmp2.gif" alt="Life: 2-bit ALU: Life: 2-bit comparator" width="100%"><br><sub>Life: 2-bit ALU: Life: 2-bit comparator</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/wireworld-computer.gif" alt="Wireworld: computer" width="100%"><br><sub>Wireworld: computer</sub></td>
</tr>
</table>

### Circuits

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/circuits-gates.gif" alt="Gates" width="100%"><br><sub>Gates</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/circuits-multiplier.gif" alt="Multiplier" width="100%"><br><sub>Multiplier</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/circuits-cpu.gif" alt="Processor" width="100%"><br><sub>Processor</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/circuits-ripple.gif" alt="Ripple adder" width="100%"><br><sub>Ripple adder</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/circuits-lookahead.gif" alt="Lookahead adder" width="100%"><br><sub>Lookahead adder</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/circuits-select.gif" alt="Carry select" width="100%"><br><sub>Carry select</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/circuits-prefix.gif" alt="Prefix adders" width="100%"><br><sub>Prefix adders</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/circuits-carry-save.gif" alt="Carry save" width="100%"><br><sub>Carry save</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/circuits-array.gif" alt="Array multiplier" width="100%"><br><sub>Array multiplier</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/circuits-wallace.gif" alt="Wallace and Dadda" width="100%"><br><sub>Wallace and Dadda</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/circuits-booth.gif" alt="Booth multiplier" width="100%"><br><sub>Booth multiplier</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/circuits-race.gif" alt="Adder race" width="100%"><br><sub>Adder race</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/machine-cmos-inverter.gif" alt="CMOS inverter" width="100%"><br><sub>CMOS inverter</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/machine-pipeline.gif" alt="Pipeline" width="100%"><br><sub>Pipeline</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/machine-pipeline-gcd.gif" alt="Pipeline: GCD" width="100%"><br><sub>Pipeline: GCD</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/machine-pipeline-fibonacci.gif" alt="Pipeline: Fibonacci" width="100%"><br><sub>Pipeline: Fibonacci</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/machine-pipeline-primes.gif" alt="Pipeline: Primes" width="100%"><br><sub>Pipeline: Primes</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/machine-pipeline-factorial.gif" alt="Pipeline: Factorial" width="100%"><br><sub>Pipeline: Factorial</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/machine-pipeline-sort.gif" alt="Pipeline: Sort" width="100%"><br><sub>Pipeline: Sort</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/machine-cache-controller.gif" alt="Cache controller" width="100%"><br><sub>Cache controller</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/machine-mesi.gif" alt="MESI" width="100%"><br><sub>MESI</sub></td>
</tr>
</table>

### Systems

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/systems-race-condition.gif" alt="Race condition" width="100%"><br><sub>Race condition</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/systems-ring-buffer.gif" alt="Ring buffer" width="100%"><br><sub>Ring buffer</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/systems-cache-replacement.gif" alt="Cache replacement" width="100%"><br><sub>Cache replacement</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/systems-priority-queue.gif" alt="Priority queue" width="100%"><br><sub>Priority queue</sub></td>
</tr>
</table>

### Algorithms

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/algorithms-sorting-race.gif" alt="Sorting race" width="100%"><br><sub>Sorting race</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/algorithms-fibonacci.gif" alt="Fibonacci" width="100%"><br><sub>Fibonacci</sub></td>
</tr>
</table>

### Turing complete

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-machine.gif" alt="Turing machine" width="100%"><br><sub>Turing machine</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-machine-fibonacci.gif" alt="Turing machine: Fibonacci" width="100%"><br><sub>Turing machine: Fibonacci</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-machine-primes.gif" alt="Turing machine: Primes" width="100%"><br><sub>Turing machine: Primes</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-machine-factorial.gif" alt="Turing machine: Factorial" width="100%"><br><sub>Turing machine: Factorial</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-machine-sort.gif" alt="Turing machine: Sort" width="100%"><br><sub>Turing machine: Sort</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-brainfuck.gif" alt="Brainfuck" width="100%"><br><sub>Brainfuck</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-brainfuck-gcd.gif" alt="Brainfuck: GCD" width="100%"><br><sub>Brainfuck: GCD</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-brainfuck-fibonacci.gif" alt="Brainfuck: Fibonacci" width="100%"><br><sub>Brainfuck: Fibonacci</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-brainfuck-primes.gif" alt="Brainfuck: Primes" width="100%"><br><sub>Brainfuck: Primes</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-brainfuck-factorial.gif" alt="Brainfuck: Factorial" width="100%"><br><sub>Brainfuck: Factorial</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-brainfuck-sort.gif" alt="Brainfuck: Sort" width="100%"><br><sub>Brainfuck: Sort</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-subleq.gif" alt="Subleq" width="100%"><br><sub>Subleq</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-subleq-gcd.gif" alt="Subleq: GCD" width="100%"><br><sub>Subleq: GCD</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-subleq-fibonacci.gif" alt="Subleq: Fibonacci" width="100%"><br><sub>Subleq: Fibonacci</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-subleq-primes.gif" alt="Subleq: Primes" width="100%"><br><sub>Subleq: Primes</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-subleq-factorial.gif" alt="Subleq: Factorial" width="100%"><br><sub>Subleq: Factorial</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-subleq-sort.gif" alt="Subleq: Sort" width="100%"><br><sub>Subleq: Sort</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-scheme.gif" alt="Scheme" width="100%"><br><sub>Scheme</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-scheme-gcd.gif" alt="Scheme: GCD" width="100%"><br><sub>Scheme: GCD</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-scheme-fibonacci.gif" alt="Scheme: Fibonacci" width="100%"><br><sub>Scheme: Fibonacci</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-scheme-primes.gif" alt="Scheme: Primes" width="100%"><br><sub>Scheme: Primes</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-scheme-sort.gif" alt="Scheme: Sort" width="100%"><br><sub>Scheme: Sort</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-lambda.gif" alt="Lambda calculus" width="100%"><br><sub>Lambda calculus</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-lambda-gcd.gif" alt="Lambda calculus: GCD" width="100%"><br><sub>Lambda calculus: GCD</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-lambda-fibonacci.gif" alt="Lambda calculus: Fibonacci" width="100%"><br><sub>Lambda calculus: Fibonacci</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-lambda-primes.gif" alt="Lambda calculus: Primes" width="100%"><br><sub>Lambda calculus: Primes</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-lambda-factorial.gif" alt="Lambda calculus: Factorial" width="100%"><br><sub>Lambda calculus: Factorial</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-lambda-sort.gif" alt="Lambda calculus: Sort" width="100%"><br><sub>Lambda calculus: Sort</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-dominoes.gif" alt="Dominoes" width="100%"><br><sub>Dominoes</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-billiard-balls.gif" alt="Billiard balls" width="100%"><br><sub>Billiard balls</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-loops.gif" alt="Self-replicating loops" width="100%"><br><sub>Self-replicating loops</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/turing-mtg.gif" alt="Magic: The Gathering machine" width="100%"><br><sub>Magic: The Gathering machine</sub></td>
</tr>
</table>

### Machine learning

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/learning-inference.gif" alt="Model inference" width="100%"><br><sub>Model inference</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/learning-lander.gif" alt="Lunar lander" width="100%"><br><sub>Lunar lander</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/learning-cartpole.gif" alt="Learns to balance" width="100%"><br><sub>Learns to balance</sub></td>
</tr>
</table>

### Diffusion

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/diffusion-average.gif" alt="Flow matching" width="100%"><br><sub>Flow matching</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/diffusion-field.gif" alt="Velocity field" width="100%"><br><sub>Velocity field</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/diffusion-reverse.gif" alt="Reverse SDE and ODE" width="100%"><br><sub>Reverse SDE and ODE</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/diffusion-steps.gif" alt="Few steps" width="100%"><br><sub>Few steps</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/diffusion-guidance.gif" alt="Classifier-free guidance" width="100%"><br><sub>Classifier-free guidance</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/diffusion-bridge.gif" alt="Schrödinger bridge" width="100%"><br><sub>Schrödinger bridge</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/diffusion-reflow.gif" alt="Rectified flow" width="100%"><br><sub>Rectified flow</sub></td>
</tr>
</table>

### Tile worlds

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/wfc-town.gif" alt="Towns" width="100%"><br><sub>Towns</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/wfc-circuit.gif" alt="Circuit boards" width="100%"><br><sub>Circuit boards</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/wfc-dungeon.gif" alt="Dungeons" width="100%"><br><sub>Dungeons</sub></td>
</tr>
</table>

### Arcade

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/rally.gif" alt="Rally" width="100%"><br><sub>Rally</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/snake.gif" alt="Snake" width="100%"><br><sub>Snake</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/bricks.gif" alt="Bricks" width="100%"><br><sub>Bricks</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/volley.gif" alt="Volley" width="100%"><br><sub>Volley</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/arcade-rocks.gif" alt="Space Rocks" width="100%"><br><sub>Space Rocks</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/arcade-alien-waves.gif" alt="Alien Waves" width="100%"><br><sub>Alien Waves</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/arcade-ball-drop.gif" alt="Jackpot ball drop" width="100%"><br><sub>Jackpot ball drop</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/arcade-claw.gif" alt="Claw machine" width="100%"><br><sub>Claw machine</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/arcade-corridors.gif" alt="Corridors" width="100%"><br><sub>Corridors</sub></td>
</tr>
</table>

### Runners

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/runners-stack.gif" alt="Slab tower" width="100%"><br><sub>Slab tower</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/runners-collect.gif" alt="Rail runner" width="100%"><br><sub>Rail runner</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/runners-dodge.gif" alt="Coin dodger" width="100%"><br><sub>Coin dodger</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/runners-ruin-runner.gif" alt="Ruin runner" width="100%"><br><sub>Ruin runner</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/runners-side-swipe.gif" alt="Side swipe" width="100%"><br><sub>Side swipe</sub></td>
</tr>
</table>

### Heroes

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/heroes-web-swing.gif" alt="Web swing" width="100%"><br><sub>Web swing</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/heroes-night-glide.gif" alt="Night glide" width="100%"><br><sub>Night glide</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/heroes-flight.gif" alt="Flight" width="100%"><br><sub>Flight</sub></td>
</tr>
</table>

### Platformer

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/platformer-pixel.gif" alt="Pixel platformer" width="100%"><br><sub>Pixel platformer</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/platformer-flat.gif" alt="Flat platformer" width="100%"><br><sub>Flat platformer</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/platformer-ledge.gif" alt="Ledge" width="100%"><br><sub>Ledge</sub></td>
</tr>
</table>

### Puzzles

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/puzzles-wells.gif" alt="Falling blocks" width="100%"><br><sub>Falling blocks</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/puzzles-mines.gif" alt="Minesweeper" width="100%"><br><sub>Minesweeper</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/liquids-rack.gif" alt="Liquid sort" width="100%"><br><sub>Liquid sort</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/puzzles-rule-words.gif" alt="Rule words" width="100%"><br><sub>Rule words</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/puzzles-doubles.gif" alt="Doubles" width="100%"><br><sub>Doubles</sub></td>
</tr>
</table>

### Shops

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/shops-pizza.gif" alt="Pizza counter" width="100%"><br><sub>Pizza counter</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/shops-icecream.gif" alt="Ice cream parlor" width="100%"><br><sub>Ice cream parlor</sub></td>
</tr>
</table>

### Dungeon

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/dungeon-crawl.gif" alt="Dungeon crawl" width="100%"><br><sub>Dungeon crawl</sub></td>
</tr>
</table>

### Worlds

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/worlds-creature-trail.gif" alt="Creature trail" width="100%"><br><sub>Creature trail</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/worlds-village.gif" alt="Village" width="100%"><br><sub>Village</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/worlds-idle-mine.gif" alt="Idle mine" width="100%"><br><sub>Idle mine</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/worlds-street-walk.gif" alt="Street walk" width="100%"><br><sub>Street walk</sub></td>
</tr>
</table>

### Satisfying

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/satisfying-parkour.gif" alt="Parkour" width="100%"><br><sub>Parkour</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/satisfying-cutting.gif" alt="Sand cutting" width="100%"><br><sub>Sand cutting</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/satisfying-marbles.gif" alt="Marble run" width="100%"><br><sub>Marble run</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/satisfying-rings.gif" alt="Ring escape" width="100%"><br><sub>Ring escape</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/satisfying-lathe.gif" alt="Wood turning" width="100%"><br><sub>Wood turning</sub></td>
</tr>
</table>

### Sports

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/football.gif" alt="Football" width="100%"><br><sub>Football</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/football-classic.gif" alt="Super Bowl LI" width="100%"><br><sub>Super Bowl LI</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/soccer.gif" alt="Soccer" width="100%"><br><sub>Soccer</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/soccer-classic.gif" alt="World Cup final" width="100%"><br><sub>World Cup final</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/basketball.gif" alt="Basketball" width="100%"><br><sub>Basketball</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/basketball-classic.gif" alt="Finals Game 7" width="100%"><br><sub>Finals Game 7</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/baseball.gif" alt="Baseball" width="100%"><br><sub>Baseball</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/baseball-classic.gif" alt="World Series Game 7" width="100%"><br><sub>World Series Game 7</sub></td>
</tr>
</table>

### Fight night

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/fights-boxing.gif" alt="Boxing" width="100%"><br><sub>Boxing</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/fights-mma.gif" alt="MMA" width="100%"><br><sub>MMA</sub></td>
</tr>
</table>

### Fractals

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/fractals-mandelbrot.gif" alt="Mandelbrot" width="100%"><br><sub>Mandelbrot</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/fractals-dragon.gif" alt="Dragon" width="100%"><br><sub>Dragon</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/fractals-tree.gif" alt="Tree" width="100%"><br><sub>Tree</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/fractals-hilbert.gif" alt="Hilbert" width="100%"><br><sub>Hilbert</sub></td>
</tr>
</table>

### Curves

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/curves-epicycles.gif" alt="Epicycles" width="100%"><br><sub>Epicycles</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/curves-spirograph.gif" alt="Spirograph" width="100%"><br><sub>Spirograph</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/curves-harmonograph.gif" alt="Harmonograph" width="100%"><br><sub>Harmonograph</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/curves-butterfly.gif" alt="Butterfly" width="100%"><br><sub>Butterfly</sub></td>
</tr>
</table>

### Fields

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/fields-charges.gif" alt="Charges" width="100%"><br><sub>Charges</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/fields-slopes.gif" alt="Slope fields" width="100%"><br><sub>Slope fields</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/fields-phase.gif" alt="Phase portraits" width="100%"><br><sub>Phase portraits</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/fields-flow.gif" alt="Potential flow" width="100%"><br><sub>Potential flow</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/fields-gravity.gif" alt="Gravity" width="100%"><br><sub>Gravity</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/fields-waves.gif" alt="Interference" width="100%"><br><sub>Interference</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/fields-attractors.gif" alt="Attractors" width="100%"><br><sub>Attractors</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/fields-domain.gif" alt="Domain coloring" width="100%"><br><sub>Domain coloring</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/fields-vortex-street.gif" alt="Vortex street" width="100%"><br><sub>Vortex street</sub></td>
</tr>
</table>

### Geometry

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/geometry-persistence.gif" alt="Persistent homology" width="100%"><br><sub>Persistent homology</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/geometry-delaunay.gif" alt="Delaunay triangulation" width="100%"><br><sub>Delaunay triangulation</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/geometry-circumcircle-incircle.gif" alt="Circumcircle and incircle" width="100%"><br><sub>Circumcircle and incircle</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/geometry-euler-line.gif" alt="Euler line" width="100%"><br><sub>Euler line</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/geometry-nine-point-circle.gif" alt="Nine-point circle" width="100%"><br><sub>Nine-point circle</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/geometry-feuerbach.gif" alt="Feuerbach's theorem" width="100%"><br><sub>Feuerbach's theorem</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/geometry-compass-construction.gif" alt="Compass and straightedge" width="100%"><br><sub>Compass and straightedge</sub></td>
</tr>
</table>

### Math

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/covers-shelf.gif" alt="Textbook covers" width="100%"><br><sub>Textbook covers</sub></td>
</tr>
</table>

### Illusions

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/illusions-lilac-chaser.gif" alt="Lilac chaser" width="100%"><br><sub>Lilac chaser</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/illusions-stepping-feet.gif" alt="Stepping feet" width="100%"><br><sub>Stepping feet</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/illusions-breathing-square.gif" alt="Breathing square" width="100%"><br><sub>Breathing square</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/illusions-peripheral-drift.gif" alt="Peripheral drift" width="100%"><br><sub>Peripheral drift</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/illusions-air-bending.gif" alt="Air bending" width="100%"><br><sub>Air bending</sub></td>
</tr>
</table>

### Outer billiards

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/billiards-pentagon.gif" alt="Pentagon" width="100%"><br><sub>Pentagon</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/billiards-kite.gif" alt="Penrose kite" width="100%"><br><sub>Penrose kite</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/billiards-hyperbolic.gif" alt="Hyperbolic" width="100%"><br><sub>Hyperbolic</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/billiards-polygons.gif" alt="Polygons" width="100%"><br><sub>Polygons</sub></td>
</tr>
</table>

### Sand

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/sand-hourglass.gif" alt="Hourglasses" width="100%"><br><sub>Hourglasses</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/sand-elements.gif" alt="Elements" width="100%"><br><sub>Elements</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/sand-painting.gif" alt="Sand painting" width="100%"><br><sub>Sand painting</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/sand-lab.gif" alt="Element lab" width="100%"><br><sub>Element lab</sub></td>
</tr>
</table>

### Tinkering

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/tinker-frost.gif" alt="Frost on the glass" width="100%"><br><sub>Frost on the glass</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/tinker-marbles.gif" alt="Marble counter" width="100%"><br><sub>Marble counter</sub></td>
</tr>
</table>

### Flight

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/flight-cockpit.gif" alt="Cockpit" width="100%"><br><sub>Cockpit</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/flight-chase.gif" alt="Chase plane" width="100%"><br><sub>Chase plane</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/flight-night.gif" alt="Night arrivals" width="100%"><br><sub>Night arrivals</sub></td>
</tr>
</table>

### Night shift

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/night-shift-office.gif" alt="Office" width="100%"><br><sub>Office</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/night-shift-cameras.gif" alt="Cameras" width="100%"><br><sub>Cameras</sub></td>
</tr>
</table>

### Board games

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/board-chess-classics.gif" alt="Chess classics" width="100%"><br><sub>Chess classics</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/board-chess-engines.gif" alt="Chess engines" width="100%"><br><sub>Chess engines</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/board-checkers.gif" alt="Checkers" width="100%"><br><sub>Checkers</sub></td>
</tr>
</table>

Drawn live while on show: Lichess TV.

### Grandmasters

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/grandmasters.gif" alt="Grandmasters" width="100%"><br><sub>Grandmasters</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/gm-noir-magnus-fabi.gif" alt="Grandmasters: Noir: Carlsen v Caruana" width="100%"><br><sub>Grandmasters: Noir: Carlsen v Caruana</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/gm-explainer-magnus-fabi.gif" alt="Grandmasters: Explainer: Carlsen v Caruana" width="100%"><br><sub>Grandmasters: Explainer: Carlsen v Caruana</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/gm-painted-magnus-fabi.gif" alt="Grandmasters: Painted: Carlsen v Caruana" width="100%"><br><sub>Grandmasters: Painted: Carlsen v Caruana</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/gm-cabin-magnus-fabi.gif" alt="Grandmasters: Cabin: Carlsen v Caruana" width="100%"><br><sub>Grandmasters: Cabin: Carlsen v Caruana</sub></td>
</tr>
</table>

### Table games

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/cue-pool.gif" alt="Pool" width="100%"><br><sub>Pool</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/cue-carrom.gif" alt="Carrom" width="100%"><br><sub>Carrom</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/table-beer-pong.gif" alt="Beer pong" width="100%"><br><sub>Beer pong</sub></td>
</tr>
</table>

### Game Night

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/game-night-poker.gif" alt="Hold'em" width="100%"><br><sub>Hold'em</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/game-night-blackjack.gif" alt="Blackjack" width="100%"><br><sub>Blackjack</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/game-night-teen-patti.gif" alt="Teen Patti" width="100%"><br><sub>Teen Patti</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/game-night-solitaire.gif" alt="Solitaire" width="100%"><br><sub>Solitaire</sub></td>
</tr>
</table>

### Space

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/red-light.gif" alt="Red light" width="100%"><br><sub>Red light</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/wheel-station.gif" alt="Station" width="100%"><br><sub>Station</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/event-horizon.gif" alt="Black hole" width="100%"><br><sub>Black hole</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/ringed-planet.gif" alt="Ringed planet" width="100%"><br><sub>Ringed planet</sub></td>
</tr>
</table>

Drawn live while on show: Deep Space Network.

### Screensavers

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/dvd.gif" alt="DVD" width="100%"><br><sub>DVD</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/saver-pipes.gif" alt="Pipes" width="100%"><br><sub>Pipes</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/saver-polygons.gif" alt="Polygons" width="100%"><br><sub>Polygons</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/saver-starfield.gif" alt="Starfield" width="100%"><br><sub>Starfield</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/saver-maze.gif" alt="Maze" width="100%"><br><sub>Maze</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/saver-rotating-3d.gif" alt="Rotating 3D" width="100%"><br><sub>Rotating 3D</sub></td>
</tr>
</table>

### Sky

Drawn live while on show: Constellations, Planets, South, Daylight, Satellites.

### Kalshi

Drawn live while on show: Markets.

### Network

Drawn live while on show: Internet speed.

### Air traffic

Drawn live while on show: Flight path, Follow on the map, Cockpit, Tower, Spotter, Area.

### Live Earth

Drawn live while on show: GitHub, Earthquakes, Wikipedia edits, Ships, Trains, Rocket launches.

### Find My

Drawn live while on show: Around you.

### Anthropic

<table>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/honu-lagoon.gif" alt="Honu lagoon" width="100%"><br><sub>Honu lagoon</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/koi-mosaic.gif" alt="Koi mosaic" width="100%"><br><sub>Koi mosaic</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/halftone-dawn.gif" alt="Halftone dawn" width="100%"><br><sub>Halftone dawn</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/halftone-dusk.gif" alt="Halftone dusk" width="100%"><br><sub>Halftone dusk</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/plotter-tide.gif" alt="Plotter tide" width="100%"><br><sub>Plotter tide</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/dither-dunes.gif" alt="Dither dunes" width="100%"><br><sub>Dither dunes</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/paper-garden.gif" alt="Paper garden" width="100%"><br><sub>Paper garden</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/paper-garden-kraft.gif" alt="Paper garden (kraft)" width="100%"><br><sub>Paper garden (kraft)</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/night-reef.gif" alt="Night reef" width="100%"><br><sub>Night reef</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/snow-pines.gif" alt="Snow pines" width="100%"><br><sub>Snow pines</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/braille-stars.gif" alt="Braille stars" width="100%"><br><sub>Braille stars</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/teletext-clouds.gif" alt="Block clouds" width="100%"><br><sub>Block clouds</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/vector-range.gif" alt="Vector range" width="100%"><br><sub>Vector range</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/departure-board.gif" alt="Departure board" width="100%"><br><sub>Departure board</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/blueprint.gif" alt="Blueprint" width="100%"><br><sub>Blueprint</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/deep-water.gif" alt="Deep water" width="100%"><br><sub>Deep water</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/aurora.gif" alt="Aurora" width="100%"><br><sub>Aurora</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/ember.gif" alt="Ember" width="100%"><br><sub>Ember</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/duck-pond.gif" alt="Duck pond" width="100%"><br><sub>Duck pond</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/falling-sand.gif" alt="Falling sand" width="100%"><br><sub>Falling sand</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/field-lines.gif" alt="Field lines" width="100%"><br><sub>Field lines</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/garden-beetles.gif" alt="Garden beetles" width="100%"><br><sub>Garden beetles</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/koi-pond.gif" alt="Koi pond" width="100%"><br><sub>Koi pond</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/ripple-tank.gif" alt="Ripple tank" width="100%"><br><sub>Ripple tank</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/sea-sparkle.gif" alt="Sea sparkle" width="100%"><br><sub>Sea sparkle</sub></td>
</tr>
<tr>
<td width="20%" valign="top"><img src="docs/gallery/all/semicolony.gif" alt="Semicolony" width="100%"><br><sub>Semicolony</sub></td>
<td width="20%" valign="top"><img src="docs/gallery/all/star-chart.gif" alt="Star chart" width="100%"><br><sub>Star chart</sub></td>
</tr>
</table>
