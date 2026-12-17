// Air traffic: Spotter. A plane spotter's hill beside an airport: the right
// gutter is the view from the hill across the field, cropped to a tall frame
// round the touchdown zone of the runway in use, and the left gutter a map of
// the field turned the way the camera looks, every plane on it with where it
// has been, between the badge and the callout; under the chat there is only
// the page. Both are computed from what is known about the moment rather
// than made up:
//
// - the vantage: a spot 2 to 4 km beyond the field's edge on its higher
//   side, from NOAA's ETOPO 2022 heights (scenes/air-elevation), standing on
//   land by Natural Earth's coast, 25 m above the ground there and looking at
//   the field's middle; where the ground is level all round, the side that
//   sees the longest runway side on, with the Sun behind;
// - the planes adsb.lol hears within 25 nm of the field, from the tower's own
//   request (hooks/air.ts), so the two views share one answer and the day's
//   budget: each at its true bearing and elevation from the vantage, moved on
//   by dead reckoning, its route from adsbdb when adsbdb knows it;
// - the skyline from the same heights, the water and the land from Natural
//   Earth, its populated places as town lights at night, the runways from
//   OurAirports lit as a field lights them, the Sun, the Moon and the light of
//   the sky (hooks/air-draw.ts);
// - the weather and the local time at the field from Open-Meteo, asked at
//   most once a quarter of an hour.
//
// OurAirports has no taxiways, terminals or gates. Where OpenStreetMap has
// them (scenes/air-osm/, hooks/air-osm.ts), both panels draw its taxiways,
// aprons, terminals and gates, credited "© OpenStreetMap contributors";
// elsewhere the taxiways are laid out as the tower lays them out, and the
// apron and terminal stand where the parked planes cluster (siteOf). Trails ride in the view's own data from
// one load to the next (the runtime hands each load the last one), so nothing
// is asked twice for them.

import type { FeedContext, Get } from "./feeds"
import { AIR_DATA_FILE, EARTH_KM, KM_PER_NM, airSettingsOf, airWorldOf, angleDiff, bearingOf, cachedRoute, distanceKm, loadAir, localKm, predict, simulatedTower, spotterAirportOf, travel, whereIs } from "./air"
import type { AirData, AirWorld, Airport, Fix, LatLon, Plane, Ring, Route } from "./air"
import { BACK_VIEW, FONTS, FRONT_VIEW, REDUCED, SIDE_VIEW, WIDE, clamp, clipToBox, clipToView, convexHull, emptyMap, escapeText, fixed, grouped, insideRing, label, lightOf, mix, moonAt, noise, onScreen, simplify, spanOf, stacked, statusWords, stripsOf, sunAt, towerSpot, utcClock, whole, wrap } from "./air-draw"
import type { Camera, Light, Panel, Piece, Point2 } from "./air-draw"
import { TOWNS_FILE, heightAt, heldTowns, noteElevation, noteTowns, townKm } from "./air-cockpit"
import { DAY, NIGHT, PLANE as TOP_VIEW, WEATHER_MS, airfield, areaWeatherUrl, parseAreaWeather, rules as mapRules, runwayInUse } from "./air-area"
import type { AreaWeather, Palette } from "./air-area"
import { noteOsm, osmFieldOf } from "./air-osm"
import type { OsmField } from "./air-osm"

type Context = Pick<FeedContext, "look" | "now" | "place" | "settings">

const RAD = Math.PI / 180
const FT = 0.3048

// ---------- the field and the vantage ----------

// The field's middle (the middle of its runway ends) and how far its ends reach from it.
export function fieldOf(airport: Airport): { center: LatLon; radiusKm: number } {
  const ends = airport.runways.flatMap(runway => [runway.a, runway.b])
  if (ends.length === 0) return { center: { lat: airport.lat, lon: airport.lon }, radiusKm: 0.8 }
  const lats = ends.map(end => end.lat)
  const lons = ends.map(end => end.lon)
  const center = { lat: (Math.min(...lats) + Math.max(...lats)) / 2, lon: (Math.min(...lons) + Math.max(...lons)) / 2 }
  return { center, radiusKm: Math.max(0.8, ...ends.map(end => distanceKm(center, end))) }
}

// Where the camera stands and how it looks. Heights in metres above the sea.
export type Vantage = {
  at: LatLon
  center: LatLon
  radiusKm: number
  // from the field's middle: the bearing to the camera, and how far past the field's edge it stands
  bearing: number
  beyondKm: number
  // the ground there as the tiles give it, the field, and the camera
  ground: number
  field: number
  altitude: number
  heading: number
  pitch: number
  focal: number
}

// The panels: each a nested svg over half the window, 1600 units across.
// The field's middle sits this far below the camera's middle, and the runway
// ends this far either side of it, inside the gutters (11% to 25% of the
// window is x -624 to -400, 79% to 92% is 464 to 672).
export const FIELD_Y = 50
export const REACH_X = 560
// How far past the field's edge the camera may stand, km; how much higher than
// the field it may be, m (the tiles keep each 5-minute cell's highest ground,
// so a spot in it is often lower), and how high above the ground, m.
const BEYOND_KM = [2, 2.5, 3, 3.5, 4]
const RELIEF_MOST = 250
const RELIEF_SCALE = 150
export const MAST_M = 25

// Natural Earth's land within about 130 km of a place, each outline cut to
// that box (a continent is thousands of points; the box keeps a few hundred),
// kept for the last few places asked.
const nearRings = new Map<string, Ring[]>()
export function landNear(air: AirWorld, center: LatLon): Ring[] {
  const key = `${center.lat.toFixed(2)},${center.lon.toFixed(2)},${air.land.length}`
  const held = nearRings.get(key)
  if (held !== undefined) return held
  const south = center.lat - 1.2
  const north = center.lat + 1.2
  const west = center.lon - 1.2 / Math.max(0.2, Math.cos(center.lat * RAD))
  const east = center.lon + 1.2 / Math.max(0.2, Math.cos(center.lat * RAD))
  const out: Ring[] = []
  for (const ring of air.land) {
    if (ring.east < west || ring.west > east || ring.north < south || ring.south > north) continue
    const points: Point2[] = []
    for (let at = 0; at + 1 < ring.points.length; at += 2) points.push([ring.points[at] ?? 0, ring.points[at + 1] ?? 0])
    const cut = clipToBox(points, west, south, east, north)
    if (cut.length < 3) continue
    const flat = new Float64Array(cut.length * 2)
    cut.forEach(([lon, lat], index) => {
      flat[index * 2] = lon
      flat[index * 2 + 1] = lat
    })
    out.push({ points: flat, west: Math.min(...cut.map(([lon]) => lon)), east: Math.max(...cut.map(([lon]) => lon)), south: Math.min(...cut.map(([, lat]) => lat)), north: Math.max(...cut.map(([, lat]) => lat)) })
  }
  if (nearRings.size > 8) nearRings.clear()
  nearRings.set(key, out)
  return out
}
const isOnLand = (rings: readonly Ring[], point: LatLon): boolean => rings.some(ring => point.lat >= ring.south && point.lat <= ring.north && point.lon >= ring.west && point.lon <= ring.east && insideRing(ring, point))

// The vantage for an airport: every spot 2 to 4 km past the field's edge,
// every 5 degrees round, on land, scored by how much higher than the field
// the ground on that side is (the mean of five spots 10 degrees apart, so a
// side rather than one cell; past 150 m each metre counts for less), then by
// seeing the longest runway at 45 degrees, where the planes landing and
// taking off cross the view on their way in and out rather than coming
// straight at the camera behind the chat, with the Sun behind it (south of
// the field in the north), and by being nearer (10 m of height a km). Kept
// per airport while the same tiles are held.
const vantages = new Map<string, Vantage>()
export function vantageOf(airport: Airport, air: AirWorld): Vantage {
  const { center, radiusKm } = fieldOf(airport)
  const key = `${airport.code}|${Math.round(heightAt(center.lat, center.lon))}|${air.land.length}`
  const held = vantages.get(key)
  if (held !== undefined) return held
  const field = airport.elevation * FT
  const longest = [...airport.runways].sort((a, b) => b.length - a.length)[0]
  const course = longest === undefined ? 0 : bearingOf(longest.a, longest.b)
  const away = center.lat >= 0 ? 180 : 0
  const rings = landNear(air, center)
  let best: { at: LatLon; bearing: number; beyond: number; ground: number; score: number } | undefined
  for (const beyond of BEYOND_KM) {
    for (let bearing = 0; bearing < 360; bearing += 5) {
      const at = travel(center, bearing, radiusKm + beyond)
      if (!isOnLand(rings, at)) continue
      const ground = heightAt(at.lat, at.lon)
      const side = [-20, -10, 0, 10, 20].reduce((sum, turn) => {
        const spot = travel(center, bearing + turn, radiusKm + beyond)
        return sum + heightAt(spot.lat, spot.lon)
      }, 0) / 5 - field
      const relief = side <= 0 ? side : RELIEF_SCALE * (1 - Math.exp(-side / RELIEF_SCALE))
      const score = relief + 15 * Math.abs(Math.sin(2 * (bearing - course) * RAD)) + 2.5 * Math.cos((bearing - away) * RAD) - 10 * beyond
      if (best === undefined || score > best.score + 1e-9) best = { at, bearing, beyond, ground, score }
    }
  }
  // no land round the field in Natural Earth's coast: the Sun's side, on the water's edge
  const chosen = best ?? { at: travel(center, away, radiusKm + 2), bearing: away, beyond: 2, ground: field, score: 0 }
  // on level ground, at least a rooftop's height over the field
  const altitude = field + Math.max(clamp(chosen.ground - field, 0, RELIEF_MOST) + MAST_M, 40)
  const heading = bearingOf(chosen.at, center)
  // wide enough that the farthest runway end off the line of sight is at
  // REACH_X, pitched so the field's middle is FIELD_Y below the middle: first
  // from the ends' bearings, then once more from where they are drawn
  const ends = airport.runways.flatMap(runway => [runway.a, runway.b])
  const half = clamp(Math.max(15, ...ends.map(end => Math.abs(angleDiff(bearingOf(chosen.at, end), heading)))), 15, 50)
  const [east, north] = localKm(chosen.at, center)
  const distance = Math.hypot(east, north)
  const drop = (altitude - field) / 1000 + (distance * distance) / (2 * EARTH_KM)
  const pitchFor = (focal: number) => Math.atan(FIELD_Y / focal) / RAD - Math.atan2(drop, distance) / RAD
  let vantage: Vantage = { at: chosen.at, center, radiusKm, bearing: chosen.bearing, beyondKm: chosen.beyond, ground: chosen.ground, field, altitude, heading, pitch: pitchFor(REACH_X / Math.tan(half * RAD)), focal: REACH_X / Math.tan(half * RAD) }
  const reach = Math.max(...ends.map(end => Math.abs(sightOf(vantage, end, field)?.[0] ?? 0)))
  if (reach > REACH_X && half < 50) {
    const focal = vantage.focal * (REACH_X / reach)
    vantage = { ...vantage, focal, pitch: pitchFor(focal) }
  }
  if (vantages.size > 40) vantages.clear()
  vantages.set(key, vantage)
  return vantage
}

// The camera: its height above the field's level, which is the flat ground it sees.
export const cameraOf = (vantage: Vantage): Camera => ({ heading: vantage.heading, pitch: vantage.pitch, height: (vantage.altitude - vantage.field) / 1000, focal: vantage.focal, near: 0.03 })

// A point at a height (m above the sea) as the camera sees it: x and y in the
// panel's units, and how far ahead it is, km; undefined behind the camera.
export function sightOf(vantage: Vantage, point: LatLon, altitude: number): [number, number, number] | undefined {
  const [east, north] = localKm(vantage.at, point)
  const up = (altitude - vantage.altitude) / 1000 - (east * east + north * north) / (2 * EARTH_KM)
  return onScreen(cameraOf(vantage), east, north, up)
}

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
export const compass = (bearing: number): string => COMPASS[Math.round((((bearing % 360) + 360) % 360) / 22.5) % 16] ?? "N"

// ---------- the weather and the time at the field ----------

// Open-Meteo's current weather at the field, with its time zone.
export type FieldWeather = AreaWeather & { offset?: number; zone?: string }
export const fieldWeatherUrl = (at: LatLon): string => `${areaWeatherUrl(at)}&timezone=auto`
export function parseFieldWeather(text: string, now: number): FieldWeather | undefined {
  const weather = parseAreaWeather(text, now)
  if (weather === undefined) return undefined
  const raw = JSON.parse(text) as { utc_offset_seconds?: unknown; timezone_abbreviation?: unknown }
  const offset = typeof raw.utc_offset_seconds === "number" && Number.isFinite(raw.utc_offset_seconds) ? raw.utc_offset_seconds : undefined
  const zone = typeof raw.timezone_abbreviation === "string" ? raw.timezone_abbreviation.trim() : ""
  return { ...weather, ...(offset === undefined ? {} : { offset }), ...(zone === "" ? {} : { zone }) }
}

// The flight category where the weather settles it: below a mile of
// visibility it is LIFR whatever the cloud; over five miles under a clear or
// mainly clear sky (no ceiling) it is VFR. Open-Meteo gives no ceiling, so
// anything else is left unsaid.
export function flightCategory(weather: AreaWeather | undefined): "VFR" | "LIFR" | undefined {
  if (weather?.visibility === undefined) return undefined
  const miles = weather.visibility / 1609.344
  if (miles < 1) return "LIFR"
  if (miles > 5 && (weather.code === 0 || weather.code === 1)) return "VFR"
  return undefined
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const pad2 = (value: number) => String(value).padStart(2, "0")
// The field's clock: Open-Meteo's offset and zone, or before it answers the
// hour the longitude gives, marked as a guess.
export function fieldClock(now: number, airport: Airport, weather?: FieldWeather): { time: string; date: string; isGuess: boolean } {
  const offset = weather?.offset ?? Math.round(airport.lon / 15) * 3600
  const local = new Date(now + offset * 1000)
  const zone = weather?.offset === undefined ? "" : (weather.zone ?? "")
  const clock = `${pad2(local.getUTCHours())}:${pad2(local.getUTCMinutes())}`
  return {
    time: weather?.offset === undefined ? `≈${clock} local` : `${clock}${zone === "" ? " local" : ` ${zone}`}`,
    date: `${DAYS[local.getUTCDay()] ?? ""}, ${MONTHS[local.getUTCMonth()] ?? ""} ${local.getUTCDate()}, ${local.getUTCFullYear()}`,
    isGuess: weather?.offset === undefined,
  }
}

// ---------- a load ----------

// Where each plane was at each load, by hex, oldest first: lat, lon, ms.
export type Trails = Readonly<Record<string, readonly (readonly [number, number, number])[]>>
export type SpotterData = AirData & { trails?: Trails; weather?: FieldWeather }

// A trail keeps half an hour, at most 40 points, for at most 160 planes; a
// plane standing still adds no point until it moves 30 m.
export const TRAIL_MS = 30 * 60_000
export const TRAIL_POINTS = 40
const TRAILS_MOST = 160
export function mergeTrails(before: Trails | undefined, planes: readonly Plane[], now: number): Record<string, [number, number, number][]> {
  const out: Record<string, [number, number, number][]> = {}
  for (const [hex, points] of Object.entries(before ?? {})) {
    const kept = points.filter(([, , ms]) => now - ms <= TRAIL_MS).map(([lat, lon, ms]): [number, number, number] => [lat, lon, ms])
    if (kept.length > 0) out[hex] = kept
  }
  for (const plane of planes) {
    if (now - plane.at > TRAIL_MS) continue
    const trail = out[plane.hex] ?? []
    const last = trail[trail.length - 1]
    if (last !== undefined && last[2] >= plane.at) continue
    if (last !== undefined && distanceKm({ lat: last[0], lon: last[1] }, plane) < 0.03) continue
    trail.push([Math.round(plane.lat * 1e5) / 1e5, Math.round(plane.lon * 1e5) / 1e5, plane.at])
    out[plane.hex] = trail.slice(-TRAIL_POINTS)
  }
  const hexes = Object.keys(out)
  if (hexes.length <= TRAILS_MOST) return out
  const newest = (hex: string) => out[hex]?.[(out[hex]?.length ?? 1) - 1]?.[2] ?? 0
  const kept: Record<string, [number, number, number][]> = {}
  for (const hex of hexes.sort((a, b) => newest(b) - newest(a)).slice(0, TRAILS_MOST)) kept[hex] = out[hex] ?? []
  return kept
}

// The weather by airport, asked at most once a quarter of an hour; a failed
// ask keeps the last reading for three hours.
const weathers = new Map<string, { askedAt: number; weather?: FieldWeather }>()
async function weatherAt(get: Get, airport: Airport, now: number, held?: FieldWeather): Promise<FieldWeather | undefined> {
  let entry = weathers.get(airport.code) ?? (held === undefined ? undefined : { askedAt: held.at, weather: held })
  if (entry === undefined || now - entry.askedAt >= WEATHER_MS) {
    let fresh: FieldWeather | undefined
    try {
      fresh = parseFieldWeather(await get(fieldWeatherUrl(airport)), now)
    } catch {
      // the last reading stays; asked again in a quarter of an hour
    }
    const weather = fresh ?? entry?.weather
    entry = { askedAt: now, ...(weather === undefined ? {} : { weather }) }
    weathers.set(airport.code, entry)
  }
  return entry.weather !== undefined && now - entry.weather.at < 3 * 3600_000 ? entry.weather : undefined
}

// The tower's load (one request round the field, shared with the tower and
// the area view), the trails carried on from the last load for the same
// field, and the weather there.
export async function loadSpotter(get: Get, context: Pick<FeedContext, "place" | "now" | "settings" | "file" | "previous">): Promise<SpotterData> {
  const data = await loadAir(get, "spotter", context)
  const previous = context.previous as SpotterData | undefined
  const isSame = previous !== undefined && previous.airport === data.airport
  const trails = mergeTrails(isSame ? previous.trails : undefined, data.status === "live" ? data.traffic : [], context.now)
  const world = airWorldOf(await context.file(AIR_DATA_FILE))
  const airport = data.airport === undefined ? undefined : world.byCode.get(data.airport)
  const weather = airport === undefined ? undefined : await weatherAt(get, airport, context.now, isSame ? previous.weather : undefined)
  return { ...data, trails, ...(weather === undefined ? {} : { weather }) }
}

// What the drawing reads from scenes/ first: the towns, and the ground's height round the field.
export async function readSpotterFiles(data: AirData, context: Pick<FeedContext, "file" | "now" | "place" | "settings">): Promise<void> {
  await context.file(TOWNS_FILE).then(noteTowns, () => undefined)
  const air = airWorldOf(await context.file(AIR_DATA_FILE))
  const airport = spotterAirport(data, air, context)
  if (airport === undefined) return
  await noteElevation(context.file, fieldOf(airport).center)
  await noteOsm(context.file, airport.code)
}

// Forgets the weather, the vantages and what was labelled, for tests.
export function resetSpotter(): void {
  weathers.clear()
  vantages.clear()
  nearRings.clear()
  labelled.clear()
}

// ---------- what is shown ----------

export function spotterAirport(data: AirData, air: AirWorld, context: Pick<FeedContext, "place" | "settings">): Airport | undefined {
  return (data.airport === undefined ? undefined : air.byCode.get(data.airport)) ?? spotterAirportOf(air, context.settings, context.place)
}

// The planes round the field: the simulated flow when there is no live data.
export function spotterTraffic(data: AirData, air: AirWorld, context: Pick<FeedContext, "now" | "place" | "settings">): { airport?: Airport; planes: readonly Plane[]; routes: Readonly<Record<string, Route>> } {
  const airport = spotterAirport(data, air, context)
  if (airport === undefined) return { planes: [], routes: {} }
  return data.status === "simulated" ? { airport, planes: simulatedTower(airport, context.now), routes: {} } : { airport, planes: data.traffic, routes: data.routes }
}

const routeOf = (plane: Plane, routes: Readonly<Record<string, Route>>, now: number): Route | undefined => (plane.callsign === "" ? undefined : (routes[plane.callsign] ?? cachedRoute(plane.callsign, now)?.route))

// The plane both panels make the most of: the one chosen with /themes plane
// when it is round the field, else the most interesting in the air near it:
// on its way in or out, low, near and big.
export function featuredPlane(planes: readonly Plane[], airport: Airport, settings: Readonly<Record<string, unknown>>, now: number): Plane | undefined {
  const chosen = airSettingsOf(settings).plane
  const named = chosen === undefined ? undefined : planes.find(plane => plane.callsign === chosen)
  if (named !== undefined) return named
  let best: { plane: Plane; score: number } | undefined
  const { center } = fieldOf(airport)
  for (const plane of planes) {
    if (plane.isGround || plane.callsign === "") continue
    const fix = predict(plane, now, airport)
    const km = distanceKm(center, fix)
    const above = fix.altitude - airport.elevation
    if (km > 25 || above > 9000) continue
    const score = (Math.abs(plane.rate) > 300 ? 4 : 0) + (plane.category === "A5" || WIDE.test(plane.type) ? 2 : 0) - km / 6 - above / 4000
    if (best === undefined || score > best.score) best = { plane, score }
  }
  return best?.plane
}

// A plane's label: the short one, callsign and type and the route when
// adsbdb knows it; the long one adds what it last sent.
export function labelLines(plane: Plane, route: Route | undefined, isLong: boolean): string[] {
  const port = (each: Route["origin"]) => each.iata || each.code
  const head = [plane.callsign || plane.hex.toUpperCase(), plane.type, route === undefined ? "" : `${port(route.origin)}–${port(route.destination)}`].filter(each => each !== "").join(" ")
  if (!isLong) return [head]
  const rate = Math.round(plane.rate)
  return [
    head,
    `Ground speed ${Math.round(plane.speed)} kt`,
    plane.isGround ? "On the ground" : `Altitude ${grouped(plane.altitude)} ft`,
    plane.isGround || Math.abs(rate) < 64 ? "Level" : `${rate > 0 ? "Climbing" : "Descending"} ${grouped(Math.abs(rate))} ft/min`,
    `Track ${String(Math.round(plane.track) % 360).padStart(3, "0")}°`,
  ]
}

// Where the field's apron and terminal are. OurAirports has neither, but a
// plane standing still on the field is at its gate: the gates are the
// largest cluster of them (each within 1.2 km of the one with the most
// others near it), the apron the box round that cluster along the way it
// lines up, the terminal a block at its middle. With fewer than two standing
// still, the tower's guess: the apron before the tower and the terminal
// behind it, as the area view lays them out.
export type Site = { at: LatLon; apron: LatLon[]; terminal: LatLon[]; parked: number; isGuess: boolean; isOsm?: boolean }
export function siteOf(airport: Airport, planes: readonly Plane[], osm?: OsmField): Site {
  const { center, radiusKm } = fieldOf(airport)
  const still = planes.filter(plane => plane.isGround && plane.speed < 3 && distanceKm(center, plane) < radiusKm + 1.5)
  const near = (plane: Plane) => still.filter(other => distanceKm(plane, other) < 0.8).length
  const seed = [...still].sort((a, b) => near(b) - near(a))[0]
  const parked = seed === undefined ? [] : still.filter(plane => distanceKm(seed, plane) < 1.2)
  // OpenStreetMap's gates (or its terminals): their middle, and the box round its aprons, terminals and gates
  if (osm !== undefined && (osm.gates.length > 0 || osm.terminals.length > 0)) {
    const marks = osm.gates.length > 0 ? osm.gates.map(gate => gate.at) : osm.terminals.flatMap(area => area.ring)
    const at = { lat: marks.reduce((sum, point) => sum + point.lat, 0) / marks.length, lon: marks.reduce((sum, point) => sum + point.lon, 0) / marks.length }
    const every = [...osm.aprons.flatMap(area => area.ring), ...osm.terminals.flatMap(area => area.ring), ...marks]
    const lats = every.map(point => point.lat)
    const lons = every.map(point => point.lon)
    const [south, north, west, east] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)]
    const areaOf = (ring: readonly LatLon[]) => Math.abs(ring.reduce((sum, point, index) => {
      const next = ring[(index + 1) % ring.length] ?? point
      return sum + (point.lon * next.lat - next.lon * point.lat)
    }, 0))
    const biggest = [...osm.terminals].sort((a, b) => areaOf(b.ring) - areaOf(a.ring))[0]
    const block = (lat: number, lon: number): LatLon => ({ lat: at.lat + lat / (RAD * EARTH_KM), lon: at.lon + lon / (RAD * EARTH_KM * Math.cos(at.lat * RAD)) })
    return {
      at,
      apron: [{ lat: south, lon: west }, { lat: south, lon: east }, { lat: north, lon: east }, { lat: north, lon: west }],
      terminal: biggest?.ring ?? [block(-0.05, -0.2), block(-0.05, 0.2), block(0.05, 0.2), block(0.05, -0.2)],
      parked: parked.length,
      isGuess: false,
      isOsm: true,
    }
  }
  if (parked.length < 2) {
    const { at, heading } = towerSpot(airport)
    const spot = (forward: number, across: number): LatLon => travel(travel(at, heading, forward), heading + 90, across)
    return { at, apron: [spot(0.12, -0.5), spot(0.12, 0.5), spot(0.36, 0.5), spot(0.36, -0.5)], terminal: [spot(0.02, -0.45), spot(0.02, 0.45), spot(0.1, 0.45), spot(0.1, -0.45)], parked: 0, isGuess: true }
  }
  const middle = { lat: parked.reduce((sum, plane) => sum + plane.lat, 0) / parked.length, lon: parked.reduce((sum, plane) => sum + plane.lon, 0) / parked.length }
  const points = parked.map(plane => localKm(middle, plane))
  // the way the gates line up: the long axis of their spread
  let xx = 0
  let yy = 0
  let xy = 0
  for (const [x, y] of points) {
    xx += x * x
    yy += y * y
    xy += x * y
  }
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy)
  const [ux, uy] = [Math.cos(angle), Math.sin(angle)]
  const [vx, vy] = [-uy, ux]
  const along = points.map(([x, y]) => x * ux + y * uy)
  const across = points.map(([x, y]) => x * vx + y * vy)
  const pad = 0.08
  const [a0, a1] = [Math.min(...along) - pad, Math.max(...along) + pad]
  const [c0, c1] = [Math.min(...across) - pad, Math.max(...across) + pad]
  const place = (a: number, c: number): LatLon => ({ lat: middle.lat + (a * uy + c * vy) / (RAD * EARTH_KM), lon: middle.lon + (a * ux + c * vx) / (RAD * EARTH_KM * Math.cos(middle.lat * RAD)) })
  const halfAlong = clamp((a1 - a0) * 0.22, 0.06, 0.45)
  const halfAcross = clamp((c1 - c0) * 0.22, 0.04, 0.12)
  return {
    at: middle,
    apron: [place(a0, c0), place(a1, c0), place(a1, c1), place(a0, c1)],
    terminal: [place(-halfAlong, -halfAcross), place(halfAlong, -halfAcross), place(halfAlong, halfAcross), place(-halfAlong, halfAcross)],
    parked: parked.length,
    isGuess: false,
  }
}

// What the last drawing of each airport labelled, for the pickers' "On screen now".
const labelled = new Map<string, { at: number; rows: { callsign: string; note: string }[] }>()
export const labelledAt = (code: string): readonly { callsign: string; note: string }[] => labelled.get(code)?.rows ?? []

// ---------- the drawing ----------

// The app drops a backdrop past 131,072 characters once it spells the
// markup out (its CSS counted twice, as hooks/air-area.ts counts it); the
// drawing thins its detail until it is well under that.
export const BUDGET = 110_000
export function rewrittenLength(svg: string): number {
  const tags = svg.replace(/<([a-zA-Z]+)([^<>]*?)\/>/g, "<$1$2></$1>").replace(/#([0-9a-fA-F]{6})\b/g, "rgb(255, 255, 255)").length
  const css = [...svg.matchAll(/<style>([^<]*)<\/style>/g)].reduce((sum, match) => sum + (match[1]?.length ?? 0), 0)
  return tags + css
}

// The panels, each a nested svg in a gutter. The right gutter holds the
// callout, the hill first, and under it the camera's frame: the view from the
// hill, drawn in its own units (1600 across the old window-wide view),
// cropped to CROP units of it at the zoom that view had in a 2200 px window
// (CROP.vw units, 286 px, across), the touchdown zone CROP_DOWN of the way
// down so the sky over it holds the labels. The left gutter is the field's
// map under the badge, as tall as the gutter in a 2200 by 1000 window. The
// callout's units are no more than its share of a 900 px tall window over
// 12 / 13.5, so its words keep to 12 px there.
const CALLOUT: Panel = { x: 79, y: 9, width: 13, height: 25, vw: 200, vh: 250 }
export const CROP: Panel = { x: 79, y: 35, width: 13, height: 51, vw: 208, vh: 371 }
const CROP_DOWN = 0.72
const BADGE: Panel = { x: 11, y: 9, width: 14, height: 8, vw: 200, vh: 62 }
export const MAP: Panel = { x: 11, y: 18, width: 14, height: 68, vw: 200, vh: 442 }
// the camera's frame in its own units
export type Crop = { left: number; top: number; width: number; height: number }
const KEYS = 5
const SIZE = 13.5

// One moment's keyframes: two when the move is straight, else five.
function frames(name: string, property: string, values: readonly string[]): string {
  const step = (index: number) => (values.length === 2 ? (index === 0 ? "from" : "to") : `${whole((index / (values.length - 1)) * 100)}%`)
  return `@keyframes ${name}{${values.map((value, index) => `${step(index)}{${property}:${value}}`).join("")}}.${name}{animation-name:${name}}`
}
const isStraight = (points: readonly Point2[]): boolean => {
  const first = points[0]
  const last = points[points.length - 1]
  if (first === undefined || last === undefined) return true
  const length = Math.hypot(last[0] - first[0], last[1] - first[1]) || 1
  return points.every(([x, y]) => Math.abs((last[1] - first[1]) * x - (last[0] - first[0]) * y + last[0] * first[1] - last[1] * first[0]) / length < 1.5)
}

type Seen = {
  plane: Plane
  fixes: Fix[]
  // where it is on the screen at each key, and its glyph's scale
  keys: { x: number; y: number; scale: number }[]
  km: number
  route?: Route
  isFeatured: boolean
  rank: number
}

type Scene = {
  airport: Airport
  air: AirWorld
  vantage: Vantage
  camera: Camera
  now: number
  seconds: number
  light: Light
  isNight: boolean
  sunAltitude: number
  weather?: FieldWeather
  planes: readonly Plane[]
  routes: Readonly<Record<string, Route>>
  featured?: Plane
  site: Site
  osm?: OsmField
  // the callsigns the camera drew, and where the chosen flight is when it drew it not
  drawn: Set<string>
  chosenNote?: string
  detail: number
  data: SpotterData
  crop: Crop
}

// The camera's frame: round the touchdown zone of the runway in use (the end
// most planes are lined up on, else the one into the wind, else the longest
// runway's), else round the field's middle.
export function cropOf(airport: Airport, vantage: Vantage, planes: readonly Plane[], now: number, weather?: FieldWeather): Crop {
  const inUse = runwayInUse(airport, planes, now, weather)
  const end = inUse === undefined ? undefined : airport.runways.flatMap(runway => [[runway.a, runway.b] as const, [runway.b, runway.a] as const]).find(([from]) => from.ident === inUse.end)
  const touchdown = end === undefined ? undefined : travel(end[0], bearingOf(end[0], end[1]), Math.min(0.45, distanceKm(end[0], end[1]) / 4))
  const sight = touchdown === undefined ? undefined : sightOf(vantage, touchdown, vantage.field)
  const [x, y] = sight === undefined || Math.abs(sight[0]) > 900 ? [0, FIELD_Y] : [sight[0], sight[1]]
  return { left: x - CROP.vw / 2, top: y - CROP.vh * CROP_DOWN, width: CROP.vw, height: CROP.vh }
}

export function renderSpotter(data: AirData, air: AirWorld, context: Context): string {
  let svg = ""
  for (const detail of [1, 0.75, 0.55, 0.4, 0.28]) {
    svg = drawSpotter(data as SpotterData, air, context, detail)
    if (rewrittenLength(svg) < BUDGET) break
  }
  return svg
}

function drawSpotter(data: SpotterData, air: AirWorld, context: Context, detail: number): string {
  const { now } = context
  const { airport, planes, routes } = spotterTraffic(data, air, context)
  if (airport === undefined) return emptyMap(context.look, "No airport near here.")
  const vantage = vantageOf(airport, air)
  const [sunAltitude] = sunAt(now, airport)
  const light = lightOf(sunAltitude)
  const featured = featuredPlane(planes, airport, context.settings, now)
  const osm = osmFieldOf(airport.code)
  const scene: Scene = {
    airport,
    air,
    vantage,
    camera: cameraOf(vantage),
    now,
    seconds: spanOf(data, now) / 1000,
    light,
    isNight: light.lamps > 0.3,
    sunAltitude,
    ...(data.weather === undefined ? {} : { weather: data.weather }),
    planes,
    routes,
    ...(featured === undefined ? {} : { featured }),
    site: siteOf(airport, planes, osm),
    ...(osm === undefined ? {} : { osm }),
    drawn: new Set<string>(),
    detail,
    data,
    crop: cropOf(airport, vantage, planes, now, data.weather),
  }
  const view = cameraPanel(scene)
  // the flight chosen with /themes plane, when the camera could not show it
  const chosen = airSettingsOf(context.settings).plane
  if (chosen !== undefined && !scene.drawn.has(chosen)) scene.chosenNote = whereIs(chosen, airport, now, planes)
  const map = mapPanel(scene)
  const words = scene.isNight ? NIGHT : DAY
  const timing = `.am{animation-duration:${whole(scene.seconds)}s;animation-timing-function:linear;animation-fill-mode:forwards}`
  const css = FONTS + mapRules(words) + view.css + map.css + timing + REDUCED
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${css}</style><defs>${view.defs}${map.defs}</defs>` +
    `<rect width="100%" height="100%" class="se"/>` +
    // the callout over the camera's frame in the right gutter, then the badge
    // over the map in the left, each one block
    stacked(CROP.x, CROP.width, [map.partner, view.piece], 10) +
    stacked(MAP.x, MAP.width, [view.partner, map.piece], 10) +
    `</svg>`
  )
}

// ---------- the camera ----------

// a panel's piece of its gutter's block, the piece that goes with it in the
// same block (the badge over the map, the callout over the camera), and its style
type Part = { piece: Piece; partner: Piece; css: string; defs: string }

function cameraPanel(scene: Scene): Part {
  const { vantage, camera, light, isNight } = scene
  const horizonKm = Math.sqrt(2 * EARTH_KM * camera.height + camera.height * camera.height)
  const sin = Math.sin(camera.heading * RAD)
  const cos = Math.cos(camera.heading * RAD)
  const horizonY = onScreen(camera, sin * horizonKm, cos * horizonKm, -camera.height - (horizonKm * horizonKm) / (2 * EARTH_KM))?.[1] ?? 0
  const ground = (point: LatLon): Point2 => localKm(vantage.at, point)
  const onGround = ([east, north]: Point2, lift = 0): [number, number, number] | undefined => onScreen(camera, east, north, -camera.height - (east * east + north * north) / (2 * EARTH_KM) + lift / 1000)
  const polygon = (corners: readonly Point2[], tolerance = 0): string => {
    const cut = clipToView(corners, camera, horizonKm)
    if (cut.length < 3) return ""
    const screen = cut.map(point => onGround(point)).filter((spot): spot is [number, number, number] => spot !== undefined).map(([x, y]): Point2 => [x, y])
    const thin = tolerance > 0 ? simplify(screen, tolerance) : screen
    return thin.length < 3 ? "" : `M${thin.map(([x, y]) => `${fixed(x)} ${fixed(y)}`).join(" ")}Z`
  }

  // the land round the camera on the water, at the field's level
  let land = ""
  for (const ring of landNear(scene.air, vantage.center)) {
    const points: Point2[] = []
    for (let at = 0; at + 1 < ring.points.length; at += 2) points.push(ground({ lon: ring.points[at] ?? 0, lat: ring.points[at + 1] ?? 0 }))
    const cut = clipToView(points, camera, horizonKm * 0.999)
    if (cut.length < 3) continue
    const screen = cut.map(point => onGround(point)).filter((spot): spot is [number, number, number] => spot !== undefined).map(([x, y]): Point2 => [x, y])
    const thin = simplify(screen, 0.6)
    if (thin.length >= 3) land += `M${thin.map(([x, y]) => `${whole(x)} ${whole(y)}`).join(" ")}Z`
  }

  const ridges = skyline(scene)
  // haze over the ground by its distance, by Koschmieder's law (as the cockpit
  // hazes it): the visibility is where contrast falls to 5%, so the air dims
  // light by 3.0 / visibility a km
  const visibility = clamp((scene.weather?.visibility ?? 40_000) / 1000, 2, 80)
  const hazeStops: string[] = []
  const nearest = 1.2
  const yAt = (depth: number) => onGround([sin * depth, cos * depth])?.[1] ?? horizonY
  const bottomY = yAt(nearest)
  for (const share of [1, 0.7, 0.5, 0.35, 0.24, 0.16, 0.1, 0.06, 0.035, 0.02]) {
    const depth = Math.max(nearest, horizonKm * share)
    const offset = clamp((yAt(depth) - horizonY) / Math.max(1, bottomY - horizonY), 0, 1)
    const opacity = clamp(1 - Math.exp(-(3 * depth) / visibility), 0, 0.8) * (isNight ? 0.5 : 0.85)
    hazeStops.push(`<stop offset="${fixed(offset, 3)}" stop-color="${light.haze}" stop-opacity="${fixed(opacity, 2)}"/>`)
  }
  const field = fieldView(scene, ground, onGround, polygon)
  const towns = isNight ? townLights(scene, ridges.crests, field.hull) : { svg: "", count: 0 }
  const sky = skyParts(scene, horizonY)
  const trees = treeline(field.nearY)
  const craft = planesInView(scene)

  const css =
    `.vw{fill:${mix(light.sea, light.haze, 0.18)}}.vl{fill:${mix(mix(light.land, light.grass, 0.4), mix("#8b8d84", light.land, light.lamps), 0.35)}}.vd{fill:${mix(light.grass, light.land, 0.3)}}.vr{fill:${mix(light.asphalt, "#000000", isNight ? 0.2 : 0)}}.vt{fill:${mix(light.asphalt, light.grass, 0.3)}}.vp{fill:${mix(light.asphalt, "#b9bec4", isNight ? 0.1 : 0.45)}}` +
    `.vu{fill:none;stroke:${mix(light.asphalt, light.grass, 0.25)};stroke-width:1.6;stroke-linejoin:round;stroke-linecap:round}.vb{fill:${mix(mix(light.asphalt, "#d9dde2", 0.55), light.land, isNight ? 0.7 : 0)}}.vm{fill:${mix("#f4f4f0", light.asphalt, light.lamps * 0.7)}}.vh{fill:${mix(light.grass, "#0b0f0c", 0.55 + light.lamps * 0.4)}}` +
    `.vs{fill:none;stroke:#e8eefc;stroke-linecap:round}` +
    `.lo,.lw,.ge,.gc,.gg,.ga,.gb,.gf{fill:none;stroke-linecap:round}.lo{stroke:#ffbf75}.lw{stroke:#fff2d6}.n1{stroke-width:2.8}.n2{stroke-width:2}.n3{stroke-width:1.4}` +
    `.ge{stroke:#fff3cf;stroke-width:2}.gc{stroke:#fffbe8;stroke-width:1.3;stroke-opacity:.7}.gg{stroke:#5dff8a;stroke-width:2.4}.ga{stroke:#ffffff;stroke-width:2.6}.gb{stroke:#5f8dff;stroke-width:1.8}.gf{stroke:#ffd9a0;stroke-width:3}` +
    `.pb{fill:${mix("#e8ecef", light.asphalt, light.lamps * 0.75)};stroke:${mix("#2a2f36", "#000000", light.lamps)};stroke-width:2.4}.pw{fill:${mix("#b8c0c8", light.asphalt, light.lamps * 0.75)}}.dt{fill:${mix("#2a2f36", "#fff6d8", light.lamps)}}` +
    `.lk{fill:none;stroke:${isNight ? "#d7e2ee" : "#1e293b"};stroke-width:1.1;stroke-opacity:.75}.lb{stroke:${isNight ? "#7f93a8" : "#94a3b8"};stroke-width:1}.vf{fill:none;stroke:${isNight ? "#34495e" : "#9cb1bf"};stroke-width:1.5}` +
    ridges.css +
    sky.css +
    craft.css
  const defs =
    `<linearGradient id="sk" x1="0" x2="0" gradientUnits="userSpaceOnUse" y1="${fixed(horizonY - 520)}" y2="${fixed(horizonY)}"><stop offset="0" stop-color="${sky.zenith}"/><stop offset=".72" stop-color="${sky.horizon}"/><stop offset="1" stop-color="${sky.haze}"/></linearGradient>` +
    `<linearGradient id="hz" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky.haze}" stop-opacity="0"/><stop offset=".5" stop-color="${sky.haze}" stop-opacity=".55"/><stop offset="1" stop-color="${sky.haze}" stop-opacity="0"/></linearGradient>` +
    `<linearGradient id="gh" x1="0" x2="0" gradientUnits="userSpaceOnUse" y1="${fixed(horizonY)}" y2="${fixed(bottomY)}">${hazeStops.join("")}</linearGradient>` +
    `<radialGradient id="ll"><stop offset="0" stop-color="#ffffff" stop-opacity="1"/><stop offset=".18" stop-color="#fff6d8" stop-opacity=".7"/><stop offset="1" stop-color="#fff6d8" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="tg"><stop offset="0" stop-color="#ffb466" stop-opacity=".55"/><stop offset=".5" stop-color="#ff9a4a" stop-opacity=".2"/><stop offset="1" stop-color="#ff9a4a" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="sg"><stop offset="0" stop-color="#fff4d6" stop-opacity=".9"/><stop offset=".12" stop-color="#ffe7b0" stop-opacity=".55"/><stop offset="1" stop-color="#ffe7b0" stop-opacity="0"/></radialGradient>`
  const { crop } = scene
  const frame = `x="${fixed(crop.left + 1)}" y="${fixed(crop.top + 1)}" width="${crop.width - 2}" height="${crop.height - 2}" rx="10"`
  const body =
    `<clipPath id="vc"><rect ${frame}/></clipPath><g clip-path="url(#vc)">` +
    `<rect x="-3000" y="-3000" width="6000" height="${fixed(3000 + horizonY + 1)}" fill="url(#sk)"/>` +
    sky.svg +
    `<rect x="-3000" y="${fixed(horizonY)}" width="6000" height="3000" class="vw"/>` +
    (land === "" ? "" : `<path class="vl" d="${land}"/>`) +
    `<rect x="-3000" y="${fixed(horizonY)}" width="6000" height="${fixed(Math.max(4, bottomY - horizonY))}" fill="url(#gh)"/>` +
    ridges.svg +
    `<rect x="-3000" y="${fixed(horizonY - 14)}" width="6000" height="28" fill="url(#hz)"/>` +
    field.svg +
    towns.svg +
    field.lights +
    trees +
    craft.svg +
    `</g><rect ${frame} class="vf"/>` +
    craft.words
  const piece: Piece = { vw: CROP.vw, vh: CROP.vh, viewBox: `${fixed(crop.left)} ${fixed(crop.top)} ${crop.width} ${crop.height}`, body, cls: "sc" }
  return { piece, partner: { vw: BADGE.vw, vh: BADGE.vh, body: badge(scene) }, css, defs }
}

// The sky's colours, the stars at night, the Sun and the Moon where they are.
function skyParts(scene: Scene, horizonY: number): { svg: string; css: string; zenith: string; horizon: string; haze: string } {
  const { camera, light, vantage, now, sunAltitude } = scene
  // an overcast or fog greys the sky
  const code = scene.weather?.code
  const grey = code === undefined ? 0 : code === 3 ? 0.55 : code === 45 || code === 48 ? 0.8 : code >= 51 ? 0.6 : code === 2 ? 0.2 : 0
  const zenith = mix(light.zenith, mix(light.cloud, light.shade, 0.5), grey * 0.6)
  const horizon = mix(light.horizon, light.cloud, grey * 0.5)
  const haze = mix(light.haze, light.cloud, grey * 0.4)
  let svg = ""
  const direction = (altitude: number, azimuth: number): Point2 | undefined => {
    const up = Math.sin(altitude * RAD)
    const flat = Math.cos(altitude * RAD)
    const spot = onScreen({ ...camera, near: 0.01 }, flat * Math.sin(azimuth * RAD) * 1000, flat * Math.cos(azimuth * RAD) * 1000, up * 1000)
    return spot === undefined || Math.abs(spot[0]) > 1000 || spot[1] < -1200 ? undefined : [spot[0], spot[1]]
  }
  if (sunAltitude < -7 && grey < 0.5) {
    const paths = ["", "", ""]
    const count = Math.round(130 * scene.detail)
    for (let index = 0; index < count; index++) {
      const x = -840 + noise(index, 7, 1) * 1680
      const y = horizonY - 10 - Math.pow(noise(index, 7, 2), 0.7) * 820
      const bright = Math.min(2, Math.floor(noise(index, 7, 4) * 3))
      paths[bright] += `M${whole(x)} ${whole(y)}h0`
    }
    svg += paths.map((d, index) => (d === "" ? "" : `<path d="${d}" class="vs" stroke-opacity="${[0.35, 0.6, 0.9][index]}" stroke-width="${[1.4, 1.9, 2.5][index]}"/>`)).join("")
  }
  const [, sunAzimuth] = sunAt(now, vantage.at)
  if (sunAltitude > -1 && grey < 0.7) {
    const spot = direction(sunAltitude, sunAzimuth)
    if (spot !== undefined) svg += `<circle cx="${whole(spot[0])}" cy="${whole(spot[1])}" r="150" fill="url(#sg)"/><circle cx="${whole(spot[0])}" cy="${whole(spot[1])}" r="14" fill="#fff8e6"/>`
  }
  const moon = moonAt(now, vantage.at)
  if (moon.altitude > -1 && sunAltitude < 6 && grey < 0.7) {
    const spot = direction(moon.altitude, moon.azimuth)
    if (spot !== undefined) {
      const [x, y] = spot
      const radius = 12
      const side = moon.isWaxing ? 1 : 0
      const bulge = (1 - 2 * moon.lit) * radius
      const top = `${fixed(x)} ${fixed(y - radius)}`
      const bottom = `${fixed(x)} ${fixed(y + radius)}`
      svg += `<circle cx="${fixed(x)}" cy="${fixed(y)}" r="${radius}" fill="#3a4152" fill-opacity=".5"/><path d="M${top}A${radius} ${radius} 0 0 ${side} ${bottom}A${fixed(Math.abs(bulge))} ${radius} 0 0 ${bulge > 0 === (side === 1) ? 0 : 1} ${top}Z" fill="#f1eee4"/>`
    }
  }
  return { svg, css: "", zenith, horizon, haze }
}

// The skyline: bands of the ground's height across the view beyond the field,
// far to near, each a curtain from the lowest ground along it to its crest,
// hazed by its distance. Ground over the water counts as the sea's level, and
// a band with under 100 m of relief draws nothing, so flat country and the sea
// stay open to the horizon. Each band's crest comes back, for the town lights
// behind it.
type Crest = { depth: number; points: Point2[] }
function skyline(scene: Scene): { svg: string; css: string; crests: Crest[] } {
  const { vantage, camera, light } = scene
  const sin = Math.sin(camera.heading * RAD)
  const cos = Math.cos(camera.heading * RAD)
  const near = Math.max(6, Math.hypot(...localKm(vantage.at, vantage.center)) + vantage.radiusKm + 2)
  const far = 90
  if (far <= near * 1.3) return { svg: "", css: "", crests: [] }
  const bands = Math.max(5, Math.round(10 * Math.min(1, scene.detail + 0.2)))
  const samples = scene.detail >= 0.7 ? 41 : 29
  const halfAngle = Math.min(75, Math.atan(900 / camera.focal) / RAD + 4)
  const visibility = clamp((scene.weather?.visibility ?? 40_000) / 1000, 2, 80)
  const haze = light.haze
  const rings = landNear(scene.air, vantage.center)
  let svg = ""
  const crests: Crest[] = []
  for (let band = 0; band < bands; band++) {
    const depth = far * (near / far) ** (band / (bands - 1))
    const half = depth * Math.tan(halfAngle * RAD)
    const step = (2 * half) / (samples - 1)
    const spots: { east: number; north: number; height: number }[] = []
    for (let index = 0; index < samples; index++) {
      const across = -half + step * index
      const east = sin * depth + cos * across
      const north = cos * depth - sin * across
      const place = travel(travel(vantage.at, camera.heading, depth), camera.heading + 90, across)
      const height = isOnLand(rings, place) ? heightAt(place.lat, place.lon) : 0
      spots.push({ east, north, height })
    }
    const heights = spots.map(spot => spot.height).sort((a, b) => a - b)
    const floor = Math.max(0, heights[0] ?? 0)
    const crest = heights[samples - 1] ?? 0
    if (crest - Math.max(floor, heights[Math.floor(samples / 2)] ?? 0) < 100) continue
    const point = (spot: { east: number; north: number }, height: number): Point2 => {
      const up = (height - vantage.altitude) / 1000 - (spot.east * spot.east + spot.north * spot.north) / (2 * EARTH_KM)
      const screen = onScreen(camera, spot.east, spot.north, up)
      return screen === undefined ? [0, 3000] : [screen[0], screen[1]]
    }
    const top = spots.map(spot => point(spot, Math.max(spot.height, floor)))
    const bottom = [...spots].reverse().filter((_, index) => index % 2 === 0).map(spot => point(spot, floor))
    const share = clamp(1 - Math.exp(-((3 * depth) / visibility)), 0, 0.82)
    const colour = mix(mix(light.land, light.grass, 0.3), haze, share * (scene.isNight ? 0.35 : 1))
    svg += `<path d="M${[...top, ...bottom].map(([x, y]) => `${whole(x)} ${fixed(y)}`).join(" ")}Z" fill="${colour}"/>`
    crests.push({ depth, points: top })
  }
  return { svg, css: "", crests }
}

// The field in perspective, at the field's level: its grass, the runways, the
// tower's taxiways and apron, and a terminal block behind the apron; at night
// the edge, centreline, threshold and approach lights, the taxiways' blue
// edges, the apron's floodlights and the terminal's glow.
function fieldView(scene: Scene, ground: (point: LatLon) => Point2, onGround: (point: Point2, lift?: number) => [number, number, number] | undefined, polygon: (corners: readonly Point2[], tolerance?: number) => string): { svg: string; lights: string; nearY: number; hull: Point2[] } {
  const { airport, isNight, detail, site, osm } = scene
  const hasTaxiways = osm !== undefined && osm.taxiways.length > 0
  const hasAprons = osm !== undefined && osm.aprons.length > 0
  const hasTerminals = osm !== undefined && osm.terminals.length > 0
  // the parallel taxiways lie on the gates' side of each runway
  const tower = ground(site.at)
  const apronCorners = site.apron.map(ground)
  const ends = airport.runways.flatMap(runway => [ground(runway.a), ground(runway.b)])
  const hull = convexHull([tower, ...ends, ...apronCorners])
  const middle: Point2 = [hull.reduce((sum, [x]) => sum + x, 0) / Math.max(1, hull.length), hull.reduce((sum, [, y]) => sum + y, 0) / Math.max(1, hull.length)]
  const grown = hull.map(([x, y]): Point2 => {
    const length = Math.hypot(x - middle[0], y - middle[1]) || 1
    return [x + ((x - middle[0]) / length) * 0.6, y + ((y - middle[1]) / length) * 0.6]
  })
  const along = (from: Point2, to: Point2, share: number): Point2 => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share]
  const aside = (point: Point2, from: Point2, to: Point2, km: number): Point2 => {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1
    return [point[0] + (-(to[1] - from[1]) / length) * km, point[1] + ((to[0] - from[0]) / length) * km]
  }
  const quad = (from: Point2, to: Point2, width: number) => polygon([aside(from, from, to, width / 2), aside(to, from, to, width / 2), aside(to, from, to, -width / 2), aside(from, from, to, -width / 2)])
  const dots: Record<string, string> = { ge: "", gc: "", gg: "", ga: "", gb: "", gf: "" }
  const dot = (kind: keyof typeof dots, point: Point2, lift = 0) => {
    const spot = onGround(point, lift)
    if (spot === undefined || Math.abs(spot[0]) > 900 || spot[1] < -600 || spot[1] > 700) return
    dots[kind] += `M${fixed(spot[0])} ${fixed(spot[1])}h0`
  }
  const spacing = 0.06 / clamp(detail, 0.3, 1)
  let runways = ""
  let taxiways = ""
  let marks = ""
  let nearY = -Infinity
  for (const runway of airport.runways) {
    const a = ground(runway.a)
    const b = ground(runway.b)
    const width = runway.width * FT / 1000
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 0.001
    runways += quad(a, b, width)
    for (const end of [a, b]) nearY = Math.max(nearY, onGround(end)?.[1] ?? -Infinity)
    // the piano keys at each end, by day
    if (!isNight) {
      for (const [end, other] of [
        [a, b],
        [b, a],
      ] as const) {
        for (let bar = -3; bar <= 3; bar++) {
          if (bar === 0) continue
          marks += quad(aside(along(end, other, 0.008 / length), end, other, (bar * width) / 8), aside(along(end, other, 0.05 / length), end, other, (bar * width) / 8), width / 14)
        }
      }
    }
    // the parallel taxiway on the gates' side, and its links, where OpenStreetMap has no taxiways
    const side = (b[0] - a[0]) * (tower[1] - a[1]) - (b[1] - a[1]) * (tower[0] - a[0]) > 0 ? 1 : -1
    const taxiStart = aside(along(a, b, 0.03), a, b, side * 0.19)
    const taxiEnd = aside(along(a, b, 0.97), a, b, side * 0.19)
    const links = Math.max(2, Math.round(length / 0.9))
    if (!hasTaxiways) {
      taxiways += quad(taxiStart, taxiEnd, 0.023)
      for (let link = 0; link <= links; link++) {
        const share = 0.03 + (0.94 * link) / links
        taxiways += quad(aside(along(a, b, share), a, b, (side * width) / 2), aside(along(a, b, share), a, b, side * 0.19), 0.023)
      }
    }
    if (!isNight) continue
    for (let km = 0; km <= length + 1e-6; km += spacing) {
      const share = km / length
      dot("ge", aside(along(a, b, share), a, b, width / 2))
      dot("ge", aside(along(a, b, share), a, b, -width / 2))
      if (km > 0.03 && km < length - 0.03) dot("gc", along(a, b, share))
    }
    for (const [end, other] of [
      [a, b],
      [b, a],
    ] as const) {
      // the threshold's green bar
      for (let bar = -3; bar <= 3; bar++) dot("gg", aside(end, end, other, (bar * width) / 7))
      // the approach lights, out 720 m, a crossbar at 300 m
      for (let metres = 30; metres <= 720; metres += spacing >= 0.1 ? 60 : 30) dot("ga", along(end, other, -metres / 1000 / length), 1)
      for (let bar = -4; bar <= 4; bar++) dot("ga", aside(along(end, other, -0.3 / length), end, other, bar * 0.0075), 1)
    }
    if (!hasTaxiways) for (let km = 0; km <= length * 0.94 + 1e-6; km += spacing * 1.4) dot("gb", along(taxiStart, taxiEnd, km / (length * 0.94)))
  }
  // OpenStreetMap's taxiways as lines on the ground, and at night their lights along them
  let realTaxiways = ""
  if (osm !== undefined && hasTaxiways) {
    const tolerance = 0.6 / clamp(detail, 0.3, 1)
    let lit = 0
    for (const line of osm.taxiways) {
      if (line.isLane && detail < 0.75) continue
      let run: Point2[] = []
      const flush = () => {
        const thin = simplify(run, tolerance)
        if (thin.length >= 2) realTaxiways += `M${thin.map(([x, y]) => `${fixed(x)} ${fixed(y)}`).join(" ")}`
        run = []
      }
      const points = line.points.map(ground)
      for (const point of points) {
        const spot = onGround(point)
        if (spot === undefined || spot[2] < 0.1 || Math.abs(spot[0]) > 1500) flush()
        else run.push([spot[0], spot[1]])
      }
      flush()
      if (!isNight || line.isLane || lit > 700 * detail) continue
      for (let at = 1; at < points.length; at++) {
        const from = points[at - 1] ?? [0, 0]
        const to = points[at] ?? from
        const stretch = Math.hypot(to[0] - from[0], to[1] - from[1])
        for (let km = 0; km < stretch; km += spacing * 1.4) {
          dot("gb", along(from, to, km / stretch))
          lit++
        }
      }
    }
  }
  // the apron round the gates, the terminal at their middle (siteOf), or OpenStreetMap's
  const apron = osm !== undefined && hasAprons ? osm.aprons.map(area => polygon(area.ring.map(ground), 0.6 / clamp(detail, 0.3, 1))).join("") : polygon(apronCorners)
  // the terminal: a block 18 m high, its silhouette the hull of its corners
  const corners = site.terminal.map(ground)
  const block: Point2[] = []
  for (const corner of corners) {
    for (const lift of [0, 18]) {
      const spot = onGround(corner, lift)
      if (spot !== undefined) block.push([spot[0], spot[1]])
    }
  }
  let terminal = !hasTerminals && block.length >= 3 ? `<path class="vb" d="M${convexHull(block).map(([x, y]) => `${fixed(x)} ${fixed(y)}`).join(" ")}Z"/>` : ""
  // OpenStreetMap's terminals and hangars raised to their height (4.5 m a level where it is tagged), far ones first
  if (osm !== undefined && hasTerminals) {
    const buildings = [...osm.terminals.map(area => ({ area, height: area.levels === undefined ? 16 : area.levels * 4.5 + 3 })), ...(detail >= 0.55 ? osm.hangars.map(area => ({ area, height: 18 })) : [])]
    const distance = (ring: readonly LatLon[]) => Math.hypot(...ground(ring[0] ?? site.at))
    let outlines = ""
    for (const { area, height } of buildings.sort((a, b) => distance(b.area.ring) - distance(a.area.ring)).slice(0, 60)) {
      const points: Point2[] = []
      for (const corner of area.ring) {
        for (const lift of [0, height]) {
          const spot = onGround(ground(corner), lift)
          if (spot !== undefined && spot[2] > 0.1) points.push([spot[0], spot[1]])
        }
      }
      if (points.length >= 3) outlines += `M${convexHull(points).map(([x, y]) => `${fixed(x)} ${fixed(y)}`).join(" ")}Z`
    }
    if (outlines !== "") terminal = `<path class="vb" d="${outlines}"/>`
  }
  let glow = ""
  if (isNight) {
    // floodlights on poles along the apron's edges, and the glow they and the terminal throw
    apronCorners.forEach((corner, index) => {
      const next = apronCorners[(index + 1) % apronCorners.length] ?? corner
      for (const share of [0, 0.33, 0.67]) dot("gf", along(corner, next, share), 20)
    })
    const middleSpot = onGround(tower)
    const xs = apronCorners.map(corner => onGround(corner)?.[0]).filter((x): x is number => x !== undefined)
    if (middleSpot !== undefined && xs.length > 1) {
      const rx = clamp((Math.max(...xs) - Math.min(...xs)) * 0.7, 20, 600)
      glow = `<ellipse cx="${fixed(middleSpot[0])}" cy="${fixed(middleSpot[1] - 4)}" rx="${fixed(rx)}" ry="${fixed(clamp(rx * 0.28, 6, 90))}" fill="url(#tg)"/>`
    }
  }
  const svg =
    `<path class="vd" d="${polygon(grown)}"/>` +
    (apron === "" ? "" : `<path class="vp" d="${apron}"/>`) +
    (taxiways === "" ? "" : `<path class="vt" d="${taxiways}"/>`) +
    (realTaxiways === "" ? "" : `<path class="vu" d="${realTaxiways}"/>`) +
    `<path class="vr" d="${runways}"/>` +
    (marks === "" ? "" : `<path class="vm" d="${marks}"/>`) +
    terminal
  const lights = glow + Object.entries(dots).map(([kind, d]) => (d === "" ? "" : `<path class="${kind}" d="${d}"/>`)).join("")
  return { svg, lights, nearY: Number.isFinite(nearY) ? nearY : FIELD_Y + 40, hull: grown }
}

// The towns' lights at night. Lamps are thrown where the camera looks, out
// to the horizon, and each is kept by how built up its spot is: Natural
// Earth's places (and the towns OurAirports' airports serve where no place is
// listed), thickest in each one's middle and thinning to its edge, and the
// streets round the field and on the hill below the camera, which Natural
// Earth lists under the nearest city if at all. None stands on the water or
// on the field, and one behind a nearer ridge is hidden.
function townLights(scene: Scene, crests: readonly Crest[], field: readonly Point2[]): { svg: string; count: number } {
  const { vantage, camera, air } = scene
  const rings = landNear(air, vantage.center)
  type Spot = { lat: number; lon: number; radius: number; core: number }
  const spots: Spot[] = []
  for (const town of heldTowns()) {
    if (Math.abs(town.lat - vantage.at.lat) > 1.2) continue
    const radius = townKm(town.population)
    if (distanceKm(vantage.at, town) - radius < 90) spots.push({ lat: town.lat, lon: town.lon, radius, core: 0.9 })
  }
  for (const airport of air.airports) {
    if (Math.abs(airport.lat - vantage.at.lat) > 1 || airport.code === scene.airport.code) continue
    if (distanceKm(vantage.at, airport) > 80 || spots.some(spot => distanceKm(spot, airport) < spot.radius * 0.6 + 3)) continue
    spots.push({ lat: airport.lat, lon: airport.lon, radius: airport.isLarge ? 6 : 3.5, core: 0.6 })
  }
  const toField = Math.hypot(...localKm(vantage.at, vantage.center))
  spots.push({ lat: vantage.center.lat, lon: vantage.center.lon, radius: toField + 1, core: 0.35 })
  spots.push({ lat: vantage.at.lat, lon: vantage.at.lon, radius: 4, core: 0.75 })
  // how built up a place is, 0 to 1
  const builtUp = (place: LatLon): number => {
    let most = 0
    for (const spot of spots) {
      const share = distanceKm(spot, place) / spot.radius
      if (share < 1) most = Math.max(most, spot.core * (1 - share ** 1.6))
    }
    return most
  }
  const insideField = (point: Point2) => {
    let inside = false
    for (let at = 0, last = field.length - 1; at < field.length; last = at++) {
      const [x1, y1] = field[at] ?? [0, 0]
      const [x2, y2] = field[last] ?? [0, 0]
      if (y1 > point[1] !== y2 > point[1] && point[0] < ((x2 - x1) * (point[1] - y1)) / (y2 - y1) + x1) inside = !inside
    }
    return inside
  }
  const budget = Math.round(650 * scene.detail)
  const halfView = Math.atan(860 / camera.focal) / RAD
  const reach = Math.min(90, Math.sqrt(2 * EARTH_KM * camera.height) + 25)
  const near = toField + vantage.radiusKm + 2
  const warm: Record<string, string> = { n1: "", n2: "", n3: "" }
  const white: Record<string, string> = { n1: "", n2: "", n3: "" }
  let count = 0
  for (let attempt = 0; attempt < budget * 6 && count < budget; attempt++) {
    const bearing = camera.heading + (noise(attempt, 51) * 2 - 1) * halfView
    const distance = 0.35 + (reach - 0.35) * noise(attempt, 52) ** 1.25
    const place = travel(vantage.at, bearing, distance)
    if (noise(attempt, 53) > builtUp(place)) continue
    const [east, north] = localKm(vantage.at, place)
    if (insideField([east, north]) || !isOnLand(rings, place)) continue
    const height = distance > near ? Math.max(vantage.field, heightAt(place.lat, place.lon)) : vantage.field
    const up = (height + 6 - vantage.altitude) / 1000 - (distance * distance) / (2 * EARTH_KM)
    const screen = onScreen(camera, east, north, up)
    if (screen === undefined || Math.abs(screen[0]) > 860 || screen[1] < -600 || screen[1] > 800) continue
    const depth = east * Math.sin(camera.heading * RAD) + north * Math.cos(camera.heading * RAD)
    // behind a nearer ridge
    const hidden = crests.some(crest => {
      if (crest.depth >= depth) return false
      const points = crest.points
      for (let at = 1; at < points.length; at++) {
        const [ax, ay] = points[at - 1] ?? [0, 0]
        const [bx, by] = points[at] ?? [0, 0]
        if ((screen[0] - ax) * (screen[0] - bx) <= 0 && ax !== bx) return ay + ((by - ay) * (screen[0] - ax)) / (bx - ax) < screen[1]
      }
      return false
    })
    if (hidden) continue
    const size = distance < 4 ? "n1" : distance < 14 ? "n2" : "n3"
    const mark = `M${fixed(screen[0])} ${fixed(screen[1])}h0`
    if (noise(attempt, 54) < 0.7) warm[size] += mark
    else white[size] += mark
    count++
  }
  const svg = ["n1", "n2", "n3"].map(size => (warm[size] === "" ? "" : `<path class="lo ${size}" d="${warm[size]}"/>`) + (white[size] === "" ? "" : `<path class="lw ${size}" d="${white[size]}"/>`)).join("")
  return { svg, count }
}

// The spotter's own hillside in the foreground: trees and a few roofs, below
// the field's nearest runway end.
function treeline(nearY: number): string {
  const top = Math.max(nearY + 52, FIELD_Y + 78)
  let d = `M-900 3000L-900 ${whole(top + 20)}`
  for (let x = -900; x < 900; ) {
    const seed = Math.round(x)
    const width = 10 + noise(seed, 3) * 22
    const isRoof = noise(seed, 5) < 0.12
    const height = isRoof ? 5 + noise(seed, 6) * 6 : 6 + noise(seed, 4) ** 1.6 * 20
    const base = top + 8 + noise(seed, 8) * 10
    if (isRoof) d += `L${whole(x)} ${whole(base - height)}L${whole(x + width)} ${whole(base - height)}`
    else d += `Q${whole(x + width / 2)} ${whole(base - height * 2)} ${whole(x + width)} ${whole(base)}`
    x += width
  }
  d += "L900 3000Z"
  return `<path class="vh" d="${d}"/>`
}

// The planes in the camera: each where it truly is from the hill, moved on by
// dead reckoning; side on, nose on or tail on as it crosses or comes or goes,
// its lights on at night; a leader line from each labelled one to its label in
// a gutter.
function planesInView(scene: Scene): { svg: string; css: string; words: string } {
  const { vantage, airport, now, seconds, isNight, routes } = scene
  const times = Array.from({ length: KEYS }, (_, index) => now + (seconds * 1000 * index) / (KEYS - 1))
  const field = vantage.field
  const seen: Seen[] = []
  const order = [...scene.planes].map(plane => ({ plane, km: distanceKm(vantage.center, plane) })).sort((a, b) => a.km - b.km)
  const most = Math.round(44 * Math.min(1, scene.detail + 0.15))
  for (const { plane, km } of order) {
    if (seen.length >= most) break
    if (!plane.isGround && plane.altitude - airport.elevation > 20000) continue
    const fixes = times.map(ms => predict(plane, ms, airport))
    const screens = fixes.map(fix => sightOf(vantage, fix, fix.isGround ? field : Math.max(field, fix.altitude * FT)))
    const first = screens[0]
    const crop = scene.crop
    const isFramed = (screen: [number, number, number] | undefined) => screen !== undefined && screen[0] > crop.left - 60 && screen[0] < crop.left + crop.width + 60 && screen[1] > crop.top - 60 && screen[1] < crop.top + crop.height + 60
    if (first === undefined || first[2] < 0.15 || !screens.some(isFramed)) continue
    const span = plane.category === "A5" || WIDE.test(plane.type) ? 0.064 : 0.036
    const keys = screens.map((screen, index) => {
      const held = screen ?? screens.slice(0, index).reverse().find(each => each !== undefined) ?? first
      return { x: held[0], y: held[1], scale: clamp((vantage.focal * span) / held[2] / 100, fixes[index]?.isGround === true ? 0.08 : 0.16, 0.7) }
    })
    const isFeatured = scene.featured?.hex === plane.hex
    const isMoving = !plane.isGround || plane.speed > 3
    const rank = isFeatured ? 1e6 : !plane.isGround ? 1000 - km : isMoving ? 500 - km : 100 - km
    const route = routeOf(plane, routes, now)
    seen.push({ plane, fixes, keys, km, ...(route === undefined ? {} : { route }), isFeatured, rank })
    if (plane.callsign !== "") scene.drawn.add(plane.callsign)
  }

  // the labels: the featured plane and the best in the air on the other side
  // of the frame long, the rest short, as many as the frame holds, nearest
  // their planes
  type Label = { seen: Seen; lines: string[]; isLong: boolean; side: "left" | "right"; width: number; height: number; y: number; left: number }
  const { crop } = scene
  const middle = crop.left + crop.width / 2
  const column: readonly [number, number] = [crop.left + 2, crop.left + crop.width - 2]
  const labelTop = crop.top + 6
  const labelBottom = crop.top + crop.height - 6
  // a plane that sends no callsign has nothing to call it by, and one outside
  // the frame cannot be seen, so they go unlabelled
  const ranked = [...seen].filter(each => each.plane.callsign !== "" && (each.keys[0]?.x ?? 0) >= column[0] && (each.keys[0]?.x ?? 0) <= column[1]).sort((a, b) => b.rank - a.rank)
  // Each takes, in order of rank, the free place nearest its plane in the
  // frame: beside the plane, against the frame's edge on the side it is out
  // toward, else above or below it; never over a plane or another label, and
  // never where its leader would cross another's, where the planes start or
  // where they get to. So the labels stand in the order their leaders
  // arrive, and a plane with no such place goes unlabelled.
  const longs = { left: false, right: false }
  const labels: Label[] = []
  const gap = 5
  type Box = { left: number; top: number; width: number; height: number }
  type Key = { x: number; y: number; scale: number }
  // the leader line: from the label's edge nearest the plane to the plane
  const anchorOf = (box: Box, key: Key): Point2 => {
    const right = box.left + box.width
    if (key.x >= right) return [right, box.top + box.height / 2]
    if (key.x <= box.left) return [box.left, box.top + box.height / 2]
    return [clamp(key.x, box.left + 6, right - 6), key.y < box.top ? box.top : box.top + box.height]
  }
  const tipOf = (key: Key): Point2 => [key.x, key.y - 12 * key.scale]
  // whether a segment passes through a box
  const crosses = ([ax, ay]: Point2, [bx, by]: Point2, box: Box): boolean => {
    let low = 0
    let high = 1
    const dx = bx - ax
    const dy = by - ay
    for (const [p, q] of [[-dx, ax - (box.left + 1)], [dx, box.left + box.width - 1 - ax], [-dy, ay - (box.top + 1)], [dy, box.top + box.height - 1 - ay]] as const) {
      if (p === 0) {
        if (q < 0) return false
        continue
      }
      const t = q / p
      if (p < 0) low = Math.max(low, t)
      else high = Math.min(high, t)
      if (low > high) return false
    }
    return true
  }
  const ends = (each: Seen): Key[] => [each.keys[0] ?? { x: 0, y: 0, scale: 0.1 }, each.keys[each.keys.length - 1] ?? each.keys[0] ?? { x: 0, y: 0, scale: 0.1 }]
  // the label's end stays where the plane's start puts it, as the drawing keeps it
  const leaders = (box: Box, each: Seen): [Point2, Point2][] => {
    const anchor = anchorOf(box, ends(each)[0] ?? { x: 0, y: 0, scale: 0.1 })
    return ends(each).map(key => [anchor, tipOf(key)])
  }
  const covers = (box: Box, key: Key, isOwn: boolean): boolean => {
    const radius = Math.max(8, 50 * key.scale)
    return !(key.x + radius < box.left || key.x - radius > box.left + box.width || key.y + (isOwn ? 6 : 4) < box.top || key.y - radius * 0.7 > box.top + box.height)
  }
  // whether two segments cross, touching ends aside
  const turn = ([ax, ay]: Point2, [bx, by]: Point2, [cx, cy]: Point2) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
  const intersect = ([a, b]: [Point2, Point2], [c, d]: [Point2, Point2]): boolean => turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0
  // no card stands in the frame for a leader to cross
  const cards: Box[] = []
  const isFree = (box: Box, own: Seen): boolean => {
    const right = box.left + box.width
    const bottom = box.top + box.height
    const mine = leaders(box, own)
    const [still] = mine
    if (still !== undefined && cards.some(card => crosses(still[0], still[1], card))) return false
    for (const other of labels) {
      const placed: Box = { left: other.left, top: other.y, width: other.width, height: other.height }
      if (box.left < placed.left + placed.width + gap && right + gap > placed.left && box.top < placed.top + placed.height + gap && bottom + gap > placed.top) return false
      // no leader through another label, either way
      if (mine.some(([a, b]) => crosses(a, b, placed))) return false
      const theirs = leaders(placed, other.seen)
      if (theirs.some(([a, b]) => crosses(a, b, box))) return false
      // and no two leaders crossing, at the start or at the end
      if (mine.some((segment, index) => { const other = theirs[index]; return other !== undefined && intersect(segment, other) })) return false
    }
    // never over a plane, where it starts or where it gets to
    return seen.every(each => ends(each).every(key => !covers(box, key, each === own)))
  }
  for (const each of ranked) {
    const [first, last] = ends(each)
    const x = first?.x ?? 0
    const y = ((first?.y ?? 0) + (last?.y ?? 0)) / 2
    const side: "left" | "right" = x < middle ? "left" : "right"
    {
      const isLong = !longs[side] && !each.plane.isGround && (each.isFeatured || each.rank > 990)
      const lines = labelLines(each.plane, each.route, isLong)
      const height = isLong ? 18 + (lines.length - 1) * 16.5 + 6 : 22
      const widest = Math.max(...lines.map((line, index) => line.length * SIZE * (index === 0 ? 0.62 : 0.56)))
      const width = Math.min(column[1] - column[0] - 10, widest + 14)
      const [x0, x1] = column
      const inner = side === "left" ? x1 - 6 - width : x0 + 6
      const outer = side === "left" ? x0 + 4 : x1 - 4 - width
      const isTowardChat = side === "left" ? x >= x1 - 6 : x <= x0 + 6
      const isTowardEdge = side === "left" ? x <= x0 + 4 : x >= x1 - 4
      const lefts = isTowardChat ? [inner] : isTowardEdge ? [outer] : [outer, inner].filter(left => left + width + 8 < x || left - 8 > x)
      const isBeside = lefts.length > 0
      const wanted = isBeside ? y - height / 2 : y - height - 26
      let spot: Box | undefined
      for (let step = 0; step <= 2 * (labelBottom - labelTop) && spot === undefined; step += 2) {
        const top = wanted + (step % 4 === 0 ? step / 2 : -(step + 2) / 2)
        if (top < labelTop || top + height > labelBottom) continue
        for (const left of isBeside ? lefts : [inner, outer]) {
          const box = { left, top, width, height }
          if (isFree(box, each)) {
            spot = box
            break
          }
        }
      }
      if (spot === undefined) continue
      if (isLong) longs[side] = true
      labels.push({ seen: each, lines, isLong, side, width, height, y: spot.top, left: spot.left })
    }
  }

  let svg = ""
  let css = ""
  let words = ""
  seen.forEach((each, index) => {
    const { plane } = each
    const first = each.fixes[0]
    const start = each.keys[0]
    if (first === undefined || start === undefined) return
    const sight = bearingOf(vantage.at, first)
    const relative = angleDiff(first.track, sight) * RAD
    const isSide = Math.abs(Math.sin(relative)) > 0.45
    const last = each.keys[each.keys.length - 1] ?? start
    const isRight = Math.abs(last.x - start.x) > 0.5 ? last.x > start.x : Math.sin(relative) > 0
    const isComing = Math.cos(relative) < 0
    const flip = isSide && !isRight ? -1 : 1
    const keys = isStraight(each.keys.map(key => [key.x, key.y])) ? [start, last] : each.keys
    const form = (key: { x: number; y: number; scale: number }, isCss: boolean) =>
      isCss ? `translate(${fixed(key.x)}px,${fixed(key.y)}px) scale(${fixed(flip * key.scale, 3)},${fixed(key.scale, 3)})` : `translate(${fixed(key.x)} ${fixed(key.y)}) scale(${fixed(flip * key.scale, 3)} ${fixed(key.scale, 3)})`
    const moves = keys.some(key => Math.abs(key.x - start.x) > 0.3 || Math.abs(key.y - start.y) > 0.3)
    if (moves) css += frames(`p${index}`, "transform", keys.map(key => form(key, true)))
    const isLit = isNight && (!first.isGround || first.speed > 40 || plane.speed > 3)
    // far off, a plane is a speck against the sky: a dark one by day, a light one at night
    const isDistant = start.scale < 0.2 && !first.isGround
    const body = isDistant ? `<path class="dt" d="M-48-14h96v9h-96zM-40-14l-4-14h8l10 14z"/>` : isSide ? SIDE_VIEW : isComing ? FRONT_VIEW : BACK_VIEW
    const lights = isLit
      ? `<circle cx="${isSide ? 44 : 0}" cy="-6" r="${fixed(clamp(7 / start.scale, 10, 80))}" fill="url(#ll)"/><circle cx="0" cy="-16" r="${fixed(clamp(2.4 / start.scale, 3, 18))}" fill="#ff4b3a"/>`
      : ""
    svg += `<g${moves ? ` class="am p${index}"` : ""} transform="${form(start, false)}">${body}${lights}</g>`

    const tag = labels.find(item => item.seen === each)
    if (tag === undefined) return
    const left = tag.left
    const box = { left, top: tag.y, width: tag.width, height: tag.height }
    const line = (key: { x: number; y: number; scale: number }, isCss: boolean) => {
      const [ax, ay] = anchorOf(box, start)
      const [px, py] = tipOf(key)
      const d = `M${fixed(ax)} ${fixed(ay)}L${fixed(px)} ${fixed(py)}`
      return isCss ? `path("${d}")` : d
    }
    if (moves) css += frames(`q${index}`, "d", keys.map(key => line(key, true)))
    svg += `<path class="lk${moves ? ` am q${index}` : ""}" d="${line(start, false)}"/>`
    let body2 = `<rect x="0" y="0" width="${fixed(tag.width)}" height="${fixed(tag.height)}" rx="5" class="cd lb"/>`
    tag.lines.forEach((text, row) => {
      body2 += label(7, row === 0 ? 15.5 : 15.5 + row * 16.5, text, { size: SIZE, cls: row === 0 ? (each.isFeatured ? "ac" : "tx") : "tm", ...(row === 0 ? { weight: 600 } : {}) })
    })
    words += `<g transform="translate(${fixed(left)} ${fixed(tag.y)})">${body2}</g>`
  })
  labelled.set(airport.code, {
    at: now,
    rows: labels
      .filter(each => each.seen.plane.callsign !== "")
      .sort((a, b) => b.seen.rank - a.seen.rank)
      .map(each => ({ callsign: each.seen.plane.callsign, note: [each.seen.plane.type, each.seen.route === undefined ? "" : `${each.seen.route.origin.iata || each.seen.route.origin.code} → ${each.seen.route.destination.iata || each.seen.route.destination.code}`, each.seen.plane.isGround ? "on the ground" : `${grouped(Math.round(each.seen.plane.altitude / 100) * 100)} ft`].filter(part => part !== "").join(" · ") })),
  })
  return { svg, css, words }
}

// The badge in the left gutter: the field, its local time and UTC, the date
// there, and where the data stands.
function badge(scene: Scene): string {
  const { airport, now, data } = scene
  const clock = fieldClock(now, airport, scene.weather)
  const status = statusWords(data, now)
  const width = BADGE.vw
  return (
    `<g>` +
    `<rect x="0" y="0" width="${width}" height="62" rx="6" class="cd"/>` +
    label(9, 21, airport.iata || airport.code, { size: 18, cls: "tx", weight: 700 }) +
    label(width - 9, 20, status.mark, { size: SIZE, cls: "ac", anchor: "end", weight: 600 }) +
    label(9, 39, `${clock.time} · ${utcClock(now).replace(/ UTC$/, "")} UTC`, { size: SIZE, cls: "tx" }) +
    label(9, 56, clock.date, { size: SIZE, cls: "tm" }) +
    `</g>`
  )
}

// ---------- the map ----------

const FLOW: Readonly<Record<"arrival" | "departure" | "over" | "ground", string>> = { arrival: "a", departure: "d", over: "o", ground: "g" }

// The map: the field turned the way the camera looks, framed to hold every
// runway and the gates in the left gutter's panel (MAP, its middle at 0 0);
// the land and water round it, the terminal at the gates; every plane on it
// turned to its track, trailing where it was at earlier loads; the featured
// plane's whole half hour; the camera's place and what it takes in.
export type MapFrame = { scale: number; x: number; y: number }
export function mapFrame(airport: Airport, vantage: Vantage, site: Site): MapFrame {
  const sin = Math.sin(vantage.heading * RAD)
  const cos = Math.cos(vantage.heading * RAD)
  const rotated = (point: LatLon): Point2 => {
    const [east, north] = localKm(vantage.center, point)
    return [east * cos - north * sin, -(east * sin + north * cos)]
  }
  const points = [...airport.runways.flatMap(runway => [runway.a, runway.b]), ...(site.isGuess ? [] : site.apron)].map(rotated)
  if (points.length === 0) points.push([0, 0])
  const xs = points.map(([x]) => x)
  const ys = points.map(([, y]) => y)
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  // the runways' designators reach a little past their ends, so the box keeps that much in
  // across, a little room only: a designator that would cross the panel's side is left out
  const scale = Math.min((MAP.vw - 2 * SIDE_ROOM) / Math.max(0.6, right - left), (MAP.vh - 2 * DESIGNATOR_REACH) / Math.max(0.6, bottom - top))
  return { scale: clamp(scale, 4, 420), x: (left + right) / 2, y: (top + bottom) / 2 }
}

// How far past a runway's end its designator reaches, in map units: its
// offset and half its width.
const DESIGNATOR_REACH = 36
const SIDE_ROOM = 10
// the gates' refs on the map
const REF_SIZE = 12
// Where a word on the map stays inside its panel.
const HALF_WIDE = MAP.vw / 2
const HALF_TALL = MAP.vh / 2
const inPanel = (x: number, y: number, half: number) => Math.abs(x) + half <= HALF_WIDE - 3 && Math.abs(y) + 8 <= HALF_TALL - 3

function mapPanel(scene: Scene): Part {
  const { airport, vantage, now, seconds, air, detail, data } = scene
  const palette: Palette = scene.isNight ? NIGHT : DAY
  const sin = Math.sin(vantage.heading * RAD)
  const cos = Math.cos(vantage.heading * RAD)
  const fit = mapFrame(airport, vantage, scene.site)
  const scale = fit.scale
  const at = (point: LatLon): Point2 => {
    const [east, north] = localKm(vantage.center, point)
    return [(east * cos - north * sin - fit.x) * scale, (-(east * sin + north * cos) - fit.y) * scale]
  }

  // the land round the field
  let land = ""
  for (const ring of landNear(air, vantage.center)) {
    const points: Point2[] = []
    for (let index = 0; index + 1 < ring.points.length; index += 2) points.push(at({ lon: ring.points[index] ?? 0, lat: ring.points[index + 1] ?? 0 }))
    const cut = clipToBox(points, -HALF_WIDE - 10, -HALF_TALL - 10, HALF_WIDE + 10, HALF_TALL + 10)
    if (cut.length < 3) continue
    const thin = simplify(cut, 0.8)
    if (thin.length >= 3) land += `M${thin.map(([x, y]) => `${whole(x)} ${whole(y)}`).join(" ")}Z`
  }

  // the runways' designators by their ends, read along them
  let designators = ""
  for (const runway of airport.runways) {
    const a = at(runway.a)
    const b = at(runway.b)
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    const ux = (b[0] - a[0]) / length
    const uy = (b[1] - a[1]) / length
    for (const [end, ident, sign] of [
      [a, runway.a.ident, -1],
      [b, runway.b.ident, 1],
    ] as const) {
      const x = end[0] + ux * sign * 20
      const y = end[1] + uy * sign * 20
      // only where a gutter holds it whole, above the message box's height
      if (!inPanel(x, y, 16)) continue
      let angle = (Math.atan2(uy, ux) / RAD) + 90
      angle = ((angle + 540) % 360) - 180
      if (angle > 90) angle -= 180
      if (angle < -90) angle += 180
      designators += `<text x="${fixed(x)}" y="${fixed(y)}" font-size="${SIZE}" text-anchor="middle" dominant-baseline="middle" class="tm" font-weight="600" transform="rotate(${whole(angle)} ${fixed(x)} ${fixed(y)})">${ident}</text>`
    }
  }

  // OpenStreetMap's taxiways, aprons, terminals and gates, with names and refs where they fit
  const real = scene.osm === undefined ? { svg: "", labels: "" } : osmMap(scene.osm, at, scale, detail)

  // the camera: its spot and the edges of what it takes in
  const camera = at(vantage.at)
  const halfView = Math.atan(800 / vantage.focal)
  const reach = 2400
  const wedge = `M${fixed(camera[0] + Math.sin(-halfView) * reach)} ${fixed(camera[1] - Math.cos(halfView) * reach)}L${fixed(camera[0])} ${fixed(camera[1])}L${fixed(camera[0] + Math.sin(halfView) * reach)} ${fixed(camera[1] - Math.cos(halfView) * reach)}`
  const cameraMark = `<path d="${wedge}" class="kc"/><circle cx="${fixed(camera[0])}" cy="${fixed(camera[1])}" r="6" class="ad"/>`

  // the planes, their flows as the tower sorts them
  const strips = stripsOf(airport, scene.planes, scene.routes, now)
  const flows = new Map<string, "arrival" | "departure">()
  for (const strip of strips.arrivals) flows.set(strip.plane.hex, "arrival")
  for (const strip of strips.departures) flows.set(strip.plane.hex, "departure")
  const history = data.status === "simulated" ? simulatedHistory(airport, now) : undefined
  const times = Array.from({ length: KEYS }, (_, index) => now + (seconds * 1000 * index) / (KEYS - 1))
  const most = Math.round(70 * detail)
  const inBox = ([x, y]: Point2) => Math.abs(x) <= HALF_WIDE + 8 && Math.abs(y) <= HALF_TALL + 8
  const shown = [...scene.planes]
    .map(plane => ({ plane, fix: predict(plane, now, airport) }))
    .filter(each => inBox(at(each.fix)))
    .sort((a, b) => Number(b.plane.hex === scene.featured?.hex) - Number(a.plane.hex === scene.featured?.hex) || Number(a.plane.isGround) - Number(b.plane.isGround) || distanceKm(vantage.center, a.fix) - distanceKm(vantage.center, b.fix))
    .slice(0, most)
  let css = `.th{fill:${palette.border};fill-opacity:.45}.kh{fill:none;stroke:${palette.accent};stroke-width:3.2;stroke-linecap:round}.kq{fill:none;stroke:${palette.runway};stroke-width:4.5;stroke-linecap:round}.tb{fill:${palette.border};fill-opacity:.85;stroke:${palette.muted};stroke-width:1}.kc{fill:none;stroke:${palette.muted};stroke-width:1;stroke-dasharray:4 6;stroke-opacity:.6}.kf{fill:none;stroke:${scene.isNight ? "#ffd24a" : "#b7791f"};stroke-width:3;stroke-linecap:round;stroke-linejoin:round;stroke-opacity:.95}.kr{fill:none;stroke:${scene.isNight ? "#ffd24a" : "#b7791f"};stroke-width:1.6}.dv{fill:${palette.coast}}`
  let trails = ""
  let craft = ""
  // the planes' glyphs shrink with a field drawn small, so parked ones stay apart
  const shrink = clamp(scale / 100, 0.55, 1)
  shown.forEach(({ plane }, index) => {
    const fixes = times.map(ms => predict(plane, ms, airport))
    const points = fixes.map(fix => at(fix))
    const first = points[0] ?? [0, 0]
    const last = points[points.length - 1] ?? first
    const isFeatured = plane.hex === scene.featured?.hex
    const flow = flows.get(plane.hex) ?? (plane.isGround ? "ground" : "over")
    const cls = FLOW[plane.isGround && plane.speed < 3 ? "ground" : flow]
    const moves = Math.hypot(last[0] - first[0], last[1] - first[1]) > 0.5
    const isTurning = fixes.some(fix => Math.abs(angleDiff(fix.track, fixes[0]?.track ?? fix.track)) > 4)
    const keys = !isTurning && isStraight(points) ? [first, last] : points
    if (moves) css += frames(`m${index}`, "transform", keys.map(([x, y]) => `translate(${fixed(x)}px,${fixed(y)}px)`))
    const turn = (track: number) => whole(track - vantage.heading)
    const size = (plane.category === "A5" || WIDE.test(plane.type) ? 1.7 : 1.4) * (plane.isGround ? 0.85 : 1) * shrink
    if (moves && isTurning) css += frames(`r${index}`, "transform", fixes.map(fix => `rotate(${turn(fix.track)}deg) scale(${fixed(size, 2)})`))
    craft +=
      `<g${moves ? ` class="am m${index}"` : ""} transform="translate(${fixed(first[0])} ${fixed(first[1])})">` +
      (isFeatured ? `<circle r="${fixed(17 * shrink)}" class="kr"/>` : "") +
      `<path d="${TOP_VIEW}" class="q${cls}${moves && isTurning ? ` am r${index}` : ""}" transform="rotate(${turn(fixes[0]?.track ?? plane.track)}) scale(${fixed(size, 2)})"/></g>`

    // the trail: where it was at earlier loads, then where it goes, shown up to where it is
    const keep = isFeatured ? 30 * 60_000 : 6 * 60_000
    const held = history?.get(plane.hex) ?? (data.trails?.[plane.hex] ?? []).filter(([, , ms]) => ms < now - 1000 && now - ms <= keep).map(([lat, lon]) => ({ lat, lon }))
    if (held.length === 0 && !moves) return
    const behind = held.map(point => at(point))
    const path = [...behind, ...(moves ? points : [first])].map(([x, y]): Point2 => [Math.round(x), Math.round(y)])
    const lengths = [0]
    for (let step = 1; step < path.length; step++) {
      const [ax, ay] = path[step - 1] ?? [0, 0]
      const [bx, by] = path[step] ?? [0, 0]
      lengths.push((lengths[step - 1] ?? 0) + Math.hypot(bx - ax, by - ay))
    }
    const total = lengths[lengths.length - 1] ?? 0
    if (total < 2) return
    const nowAt = behind.length
    const shownAt = (key: number) => lengths[nowAt + key] ?? total
    const offsets = (moves ? (keys.length === 2 ? [0, KEYS - 1] : [0, 1, 2, 3, 4]) : [0]).map(key => fixed(total - shownAt(key), 1))
    const trailClass = isFeatured ? "kf" : `k${cls}`
    if (offsets.length > 1 && offsets[0] !== offsets[offsets.length - 1]) css += frames(`t${index}`, "stroke-dashoffset", offsets.map(offset => `${offset}px`))
    const isAnimated = offsets.length > 1 && offsets[0] !== offsets[offsets.length - 1]
    trails += `<path class="${trailClass}${isAnimated ? ` am t${index}` : ""}" d="M${path.map(([x, y]) => `${x} ${y}`).join(" ")}" stroke-dasharray="${fixed(total + 2, 1)} ${fixed(total + 4, 1)}" stroke-dashoffset="${offsets[0] ?? "0"}"/>`
  })

  const frame = `x="${-HALF_WIDE + 1}" y="${-HALF_TALL + 1}" width="${MAP.vw - 2}" height="${MAP.vh - 2}" rx="10"`
  const body =
    `<g clip-path="url(#mc)"><rect x="-3000" y="-3000" width="6000" height="6000" class="se"/>` +
    (land === "" ? "" : `<path class="ld" d="${land}"/>`) +
    airfield(airport, at, scale, { ...scene.site, isOsm: scene.osm !== undefined && scene.osm.taxiways.length > 0 }) +
    (scene.osm === undefined || scene.osm.terminals.length === 0 ? `<path class="tb" d="M${scene.site.terminal.map(point => at(point).map(value => fixed(value)).join(" ")).join(" ")}Z"/>` : "") +
    real.svg +
    designators +
    real.labels +
    cameraMark +
    trails +
    craft +
    `</g><rect ${frame} class="ff"/>`
  const defs = `<clipPath id="mc"><rect ${frame}/></clipPath>`
  const piece: Piece = { vw: MAP.vw, vh: MAP.vh, viewBox: `${-HALF_WIDE} ${-HALF_TALL} ${MAP.vw} ${MAP.vh}`, body, cls: "sm" }
  return { piece, partner: callout(scene, scale), css, defs }
}

// OpenStreetMap's field on the map: aprons, hangars and terminals, the
// taxiways (taxilanes thinner), the holding points and the gates; each
// named taxiway's name along its longest stretch where it fits, and the gates'
// refs where they do not crowd each other or the names.
function osmMap(osm: OsmField, at: (point: LatLon) => Point2, scale: number, detail: number): { svg: string; labels: string } {
  const tolerance = 0.5 / clamp(detail, 0.3, 1)
  const isNear = ([x, y]: Point2) => Math.abs(x) <= HALF_WIDE + 30 && Math.abs(y) <= HALF_TALL + 30
  const ringPath = (ring: readonly LatLon[]): string => {
    const points = ring.map(at)
    if (!points.some(isNear)) return ""
    const thin = simplify(points, tolerance)
    return thin.length >= 3 ? `M${thin.map(([x, y]) => `${whole(x)} ${whole(y)}`).join(" ")}Z` : ""
  }
  const aprons = osm.aprons.map(area => ringPath(area.ring)).join("")
  const terminals = osm.terminals.map(area => ringPath(area.ring)).join("")
  const hangars = detail >= 0.55 ? osm.hangars.map(area => ringPath(area.ring)).join("") : ""
  let taxiways = ""
  let lanes = ""
  type Stretch = { name: string; a: Point2; b: Point2; length: number }
  const stretches = new Map<string, Stretch[]>()
  for (const line of osm.taxiways) {
    if (line.isLane && detail < 0.75) continue
    const points = line.points.map(at)
    if (!points.some(isNear)) continue
    const thin = simplify(points, tolerance)
    if (thin.length < 2) continue
    const d = `M${thin.map(([x, y]) => `${whole(x)} ${whole(y)}`).join(" ")}`
    if (line.isLane) lanes += d
    else taxiways += d
    if (line.name === "" || line.isLane) continue
    for (let index = 1; index < thin.length; index++) {
      const a = thin[index - 1] ?? [0, 0]
      const b = thin[index] ?? a
      stretches.set(line.name, [...(stretches.get(line.name) ?? []), { name: line.name, a, b, length: Math.hypot(b[0] - a[0], b[1] - a[1]) }])
    }
  }
  const dots = (points: readonly LatLon[]) => points.map(at).filter(isNear).map(([x, y]) => `M${whole(x)} ${whole(y)}h0`).join("")
  const holds = dots(osm.holds)
  const gates = dots(osm.gates.map(gate => gate.at))
  // the words: the gates' refs first, as many as stand clear of each other, then
  // the names, the longest stretches first, where they still fit; the refs at
  // 12 units, the least that reads, so more of them stand clear on a small map
  const placed: [number, number, number][] = []
  const isClear = (x: number, y: number, radius: number) => placed.every(([px, py, pr]) => Math.hypot(x - px, y - py) > radius + pr)
  let labels = ""
  let refs = 0
  if (detail >= 0.55) {
    for (const gate of osm.gates) {
      if (gate.ref === "" || refs >= 80) continue
      const [gx, gy] = at(gate.at)
      const x = gx
      const y = gy - 10
      const width = gate.ref.length * REF_SIZE * 0.6
      if (!inPanel(x, y, width / 2) || !isClear(x, y, width / 2 + 3)) continue
      labels += label(x, y + 4, gate.ref, { size: REF_SIZE, cls: "tm", anchor: "middle" })
      placed.push([x, y, width / 2 + 3])
      refs++
    }
  }
  // each name once, on its longest stretches first, at the first spot along them that is clear
  const named = [...stretches.values()].map(list => [...list].sort((p, q) => q.length - p.length)).sort((p, q) => (q[0]?.length ?? 0) - (p[0]?.length ?? 0)).slice(0, Math.round(40 * detail))
  for (const list of named) {
    const name = list[0]?.name ?? ""
    const width = name.length * SIZE * 0.62
    let spot: { x: number; y: number; a: Point2; b: Point2 } | undefined
    for (const { a, b, length } of list.slice(0, 6)) {
      if (length < width + 12) break
      for (const share of [0.5, 0.3, 0.7, 0.15, 0.85]) {
        const x = a[0] + (b[0] - a[0]) * share
        const y = a[1] + (b[1] - a[1]) * share
        if (!inPanel(x, y, width / 2) || !isClear(x, y, width / 2 + 4)) continue
        spot = { x, y, a, b }
        break
      }
      if (spot !== undefined) break
    }
    if (spot === undefined) continue
    const { x, y, a, b } = spot
    let angle = Math.atan2(b[1] - a[1], b[0] - a[0]) / RAD
    if (angle > 90) angle -= 180
    if (angle < -90) angle += 180
    labels += `<text x="${fixed(x)}" y="${fixed(y)}" font-size="${SIZE}" text-anchor="middle" dominant-baseline="middle" class="tx" font-weight="600" transform="rotate(${whole(angle)} ${fixed(x)} ${fixed(y)})">${escapeText(name)}</text>`
    placed.push([x, y, width / 2 + 4])
  }
  const svg =
    (aprons === "" ? "" : `<path class="an" d="${aprons}"/>`) +
    (hangars === "" ? "" : `<path class="th" d="${hangars}"/>`) +
    (terminals === "" ? "" : `<path class="tb" d="${terminals}"/>`) +
    (taxiways === "" ? "" : `<path class="tw" stroke-width="${fixed(Math.max(1.6, 0.023 * scale))}" d="${taxiways}"/>`) +
    (lanes === "" ? "" : `<path class="tw" stroke-width="${fixed(Math.max(1, 0.012 * scale))}" d="${lanes}"/>`) +
    (holds === "" ? "" : `<path class="kh" d="${holds}"/>`) +
    (gates === "" ? "" : `<path class="kq" d="${gates}"/>`)
  return { svg, labels }
}

// The simulated planes' last five minutes, oldest first, a jump (a stand-in
// starting its approach again) cutting the trail there.
function simulatedHistory(airport: Airport, now: number): Map<string, LatLon[]> {
  const out = new Map<string, LatLon[]>()
  const current = new Map(simulatedTower(airport, now).map(plane => [plane.hex, plane]))
  for (let step = 10; step >= 1; step--) {
    for (const then of simulatedTower(airport, now - step * 30_000)) {
      const plane = current.get(then.hex)
      if (plane === undefined) continue
      const list = out.get(then.hex) ?? []
      const previous = list[list.length - 1] ?? then
      if (distanceKm(then, plane) < (Math.max(plane.speed, 160) * KM_PER_NM * (step + 1)) / 120 && distanceKm(previous, then) < 3) list.push(then)
      else list.length = 0
      out.set(then.hex, list)
    }
  }
  return out
}

// The callout in a gutter, one card: the field's name and codes, the
// weather there and the flight category when the weather settles it, the
// planes and where the data stands, where the chosen flight is when the
// camera cannot show it, the credits (OpenStreetMap's whenever its data is
// drawn), and a row with north's arrow and a scale in nautical miles.
function callout(scene: Scene, scale: number): Piece {
  const { airport, weather, data, now } = scene
  const width = CALLOUT.vw
  const most = Math.floor((width - 12) / 7.6)
  const name = wrap(airport.name, Math.floor((width - 14) / (15 * 0.58)), 2)
  const category = flightCategory(weather)
  const weatherLine = [weather?.celsius === undefined ? "" : `${Math.round(weather.celsius)}°C · ${Math.round((weather.celsius * 9) / 5 + 32)}°F`, category ?? ""].filter(each => each !== "").join(" · ")
  const status = statusWords(data, now)
  // the hill the camera stands on, then the field
  const distance = Math.hypot(...localKm(scene.vantage.center, scene.vantage.at))
  const lines: { text: string; cls: string; size: number; weight?: number }[] = [
    { text: `Hill, ${whole(scene.vantage.altitude - scene.vantage.field)} m up`, cls: "tx", size: SIZE, weight: 600 },
    { text: `${fixed(distance)} km ${compass(scene.vantage.bearing)} of ${airport.iata || airport.code}`, cls: "tm", size: SIZE },
    { text: `facing ${compass(scene.vantage.heading)}`, cls: "tm", size: SIZE },
    ...name.map(text => ({ text, cls: "tx", size: 15, weight: 700 })),
    { text: airport.iata === "" ? airport.code : `${airport.iata} · ${airport.code}`, cls: "tm", size: SIZE },
    ...(weatherLine === "" ? [] : [{ text: weatherLine, cls: "tx", size: SIZE }]),
    { text: `${status.mark} · ${scene.planes.length} planes`, cls: "ac", size: SIZE, weight: 600 },
    ...(scene.chosenNote === undefined ? [] : wrap(scene.chosenNote, most, 2).map(text => ({ text, cls: "ac", size: SIZE }))),
    { text: (status.note === "" ? (data.status === "simulated" ? "no live data" : "adsb.lol · Open-Meteo") : status.note).slice(0, most), cls: "tm", size: SIZE },
    { text: "terrain: NOAA ETOPO 2022", cls: "tm", size: SIZE },
    // OpenStreetMap's credit, as its licence asks, wherever its data is drawn
    ...(scene.osm === undefined ? [] : [{ text: "© OpenStreetMap", cls: "tm", size: SIZE }, { text: "contributors (ODbL)", cls: "tm", size: SIZE }]),
  ]
  const options = [0.1, 0.25, 0.5, 1, 2, 5, 10]
  // the longest round length that fits the row in the gutter
  const miles = [...options].reverse().find(each => each * KM_PER_NM * scale <= 100) ?? (options[0] ?? 0.1)
  const length = miles * KM_PER_NM * scale
  const height = 12 + lines.reduce((sum, line) => sum + line.size + 3.5, 0) + 24
  let body = `<rect x="0" y="0" width="${width}" height="${fixed(height)}" rx="6" class="cd"/>`
  let y = 6
  for (const line of lines) {
    y += line.size + 3.5
    body += label(9, y - 3, line.text, { size: line.size, cls: line.cls, ...(line.weight === undefined ? {} : { weight: line.weight }) })
  }
  body +=
    `<g transform="translate(17 ${fixed(y + 12)}) rotate(${whole(-scene.vantage.heading)})"><path class="ac" d="M0-10 5 5 0 2-5 5Z"/></g>` +
    `<path d="M34 ${fixed(y + 8)}V${fixed(y + 15)}H${fixed(34 + length)}V${fixed(y + 8)}" class="ak" fill="none"/>` +
    label(40 + length, y + 16, `${miles} NM`, { size: SIZE, cls: "tx" })
  return { vw: CALLOUT.vw, vh: height, body }
}

