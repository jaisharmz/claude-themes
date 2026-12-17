# Third-party notices

The mod's own code and scenes are under the MIT License (LICENSE). The parts
below come from others and keep their own terms.

## Anthropic's theme examples: Apache License 2.0

The 38 scenes the picker credits to Anthropic (Honu lagoon, Koi pond, Paper
garden, Star chart and the rest) are built from Anthropic's theme-examples
plugin, version 0.6.0,
https://github.com/anthropics/claude-plugins-official/tree/main/plugins/theme-examples,
under the Apache License 2.0. Its full text is in `licenses/Apache-2.0.txt`.

This mod changed many of them. Subjects that the app's sidebar, side panels
or chat cards covered were moved into the margins beside the chat; some
paths were written shorter to fit the app's size limit; small motions were
added (bobbing ducks, swaying koi, twinkling stars, trembling compass
needles), each stopping when the system asks for reduced motion; and the nine
scenes that Anthropic plays under a GPU shader (Duck pond, Falling sand,
Field lines, Garden beetles, Koi pond, Ripple tank, Sea sparkle, Semicolony,
Star chart) are drawn from their still pictures instead. Their sounds and
glass settings are Anthropic's, unchanged.

## Monza's centre line: TUM racetrack-database, LGPL-3.0

The Grand Prix scene (src/themes/racing-fights.ts) draws Monza through points
subsampled from the circuit's centre line in the racetrack-database of the
Technical University of Munich's Institute of Automotive Technology,
https://github.com/TUMFTM/racetrack-database (tracks/Monza.csv), under the
GNU Lesser General Public License v3.0.

## Star data: d3-celestial, BSD 3-Clause License

`scenes/sky-data.json` is cut down from four data files of d3-celestial by
Olaf Frohn, https://github.com/ofrohn/d3-celestial: the stars to magnitude 6,
the constellation figures and names, and JPL's approximate planetary
elements (E. M. Standish).

    Copyright (c) 2015, Olaf Frohn
    All rights reserved.

    Redistribution and use in source and binary forms, with or without
    modification, are permitted provided that the following conditions are met:

    1. Redistributions of source code must retain the above copyright notice,
       this list of conditions and the following disclaimer.

    2. Redistributions in binary form must reproduce the above copyright
       notice, this list of conditions and the following disclaimer in the
       documentation and/or other materials provided with the distribution.

    3. Neither the name of the copyright holder nor the names of its
       contributors may be used to endorse or promote products derived from
       this software without specific prior written permission.

    THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
    AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
    IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
    ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
    LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
    CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
    SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
    INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
    CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
    ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
    POSSIBILITY OF SUCH DAMAGE.

## Master games: the Lichess masters database, CC0

The chess scenes replay games from the Lichess masters database, which
Lichess releases under Creative Commons CC0 1.0,
https://creativecommons.org/publicdomain/zero/1.0/.

## Grandmasters' games: pgnmentor.com

The Grandmasters scenes can replay every game between their two players.
Those games (the moves, event, site, date, round and result of each) come
from the free player files at pgnmentor.com, https://www.pgnmentor.com/files.html.
A game's score is a record of fact; the files are credited here as the
source. Only the games between each pair drawn are kept
(`scenes/grandmasters-<pair>.json`), with an evaluation of each move by this
mod's own engine; `src/chess/NOTICE.md` in the mod's source says how they
were made.

## Air traffic data: public domain, with two live services, and OpenStreetMap

`scenes/air-data.json` is cut down from Natural Earth's 1:50m land and
OurAirports' airports and runways, and `scenes/air-places.json` from Natural
Earth's 1:50m populated places and country boundaries, and
`scenes/air-elevation/` from NOAA's ETOPO 2022 60 arc-second surface
elevation (NOAA National Centers for Environmental Information, 2022,
doi:10.25921/fd45-gt74), all in the public domain (made with Natural Earth;
terrain from NOAA ETOPO 2022). The Air traffic scenes also ask three
services live and store nothing they answer: the planes' positions come from
adsb.lol under the Open Database License 1.0 (ODbL), credited "adsb.lol
(ODbL)" wherever they show; each flight's route from adsbdb by its
callsign, kept in memory for the session and never written down or shipped;
and the weather for the area view and the cockpit from Open-Meteo (CC BY
4.0), credited where it shows. Each source's terms and the request budget are in `src/air/NOTICE.md`
in the mod's source.

`scenes/air-osm/` holds the Air traffic spotter's taxiways, taxilanes,
aprons, terminals, hangars, gates, stands and holding positions at the large
airports, cut down from OpenStreetMap, © OpenStreetMap contributors
(https://www.openstreetmap.org/copyright), fetched from the Overpass API
(https://overpass-api.de) by `src/air/osm-fetch.mjs` (each file carries the
date its airport was fetched) and simplified by `src/air/prepare-osm.mjs`.
Those files are a Derivative Database of OpenStreetMap and are offered under
the Open Data Commons Open Database License (ODbL) 1.0,
https://opendatacommons.org/licenses/odbl/1-0/ ; `scenes/air-osm/LICENSE.md`
says so beside them. Every scene drawn from them credits "© OpenStreetMap
contributors". The fetched answers themselves are not shipped.

## Names, marks and live data

The sports scenes show real leagues' and teams' names, abbreviations and
colors, the classic sports scenes replay the scoring of real games, and the
chess scenes name the real players whose games they replay. They are named
only to say what is shown: no league, team, player, ESPN, Kalshi, Lichess,
NASA, Open-Meteo, adsb.lol, adsbdb, airline or Anthropic made or endorses
this mod. The live scenes read those services' public APIs, under each
service's own terms.

The word games (hooks/play/turns.ts) use about 20,000 common words drawn
from 12dicts 6.0.2 by Alan Beale (the 3of6game, 3esl and 2+2+3cmn lists),
which is in the public domain. With thanks to Alan Beale, who asks only
for acknowledgment.
