# OpenStreetMap data in this folder

Each file here, `<ICAO code>.json`, holds one airport's taxiways, taxilanes,
aprons, terminals, hangars, gates, stands and holding positions, cut down from
OpenStreetMap, © OpenStreetMap contributors (https://www.openstreetmap.org/copyright).
They were fetched from the Overpass API (https://overpass-api.de) on 2026-12-14 to 2026-12-16
by `src/air/osm-fetch.mjs` and simplified by `src/air/prepare-osm.mjs`.

These files are a Derivative Database of OpenStreetMap and are made available
under the Open Data Commons Open Database License (ODbL) 1.0:
https://opendatacommons.org/licenses/odbl/1-0/ . Any rights in individual
contents of the database are licensed under the Database Contents License:
https://opendatacommons.org/licenses/dbcl/1-0/ . The scenes drawn from them
say "© OpenStreetMap contributors".
