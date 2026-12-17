// Air traffic, live: one real flight followed over a map of its whole route, on
// a map that pans with it, or from its cockpit, and an airport seen from its
// control tower or from a spotter's hill beside it. Five scenes, each its own
// feed kind (hooks/feeds.ts) so a switch between them loads what that view
// needs at once; this module loads and predicts, hooks/air-draw.ts draws (the
// spotter's view is hooks/air-spotter.ts).
//
// The feeds themselves are in hooks/air-feeds.ts.
//
// Positions come from adsb.lol's keyless API (ODbL, src/air/NOTICE.md), which
// allows 500 requests a day per address: a view asks once a minute at most,
// one request a time, and slower as the day's count grows. Routes come from
// adsbdb.com by callsign, each looked up once and kept. Between loads every
// plane is moved on by dead reckoning, and a drawing animates from where each
// plane is when it is drawn to where it will be at the next load. With no
// data, a failed fetch or a blocked API, every view draws a simulated flight
// and says so.
//
// The map and airports (scenes/air-data.json, from Natural Earth and
// OurAirports, cut down by src/air/prepare.mjs) are read only while an Air
// traffic scene is shown, through the runtime's file reader.

import type { FeedContext, Get } from "./feeds"

export type AirView = "path" | "map" | "cockpit" | "tower" | "spotter"
export const AIR_VIEWS: readonly AirView[] = ["path", "map", "cockpit", "tower", "spotter"]
// The catalog ids and feed kinds of the five scenes.
// `area` is the sixth, the traffic over one place (hooks/air-area.ts), which
// follows no plane and so is not one of the AirViews loadAir draws.
export const AIR_IDS: Readonly<Record<AirView, string>> & { readonly area: string } = { path: "air-path", map: "air-map", cockpit: "air-cockpit", tower: "air-tower", spotter: "air-spotter", area: "air-area" }
export const AIR_DATA_FILE = "air-data.json"

export const KM_PER_NM = 1.852
export const EARTH_KM = 6371.0088
const RAD = Math.PI / 180
const FT_PER_KM = 3280.84

// ---------- the map and the airports ----------

export type RunwayEnd = { ident: string; lat: number; lon: number }
export type Runway = { a: RunwayEnd; b: RunwayEnd; length: number; width: number }
export type Airport = { code: string; iata: string; name: string; city: string; lat: number; lon: number; elevation: number; isLarge: boolean; isScheduled: boolean; runways: Runway[] }
// A land outline as lon, lat pairs, with its bounds.
export type Ring = { points: Float64Array; west: number; east: number; south: number; north: number }
export type AirWorld = { land: Ring[]; airports: Airport[]; byCode: ReadonlyMap<string, Airport> }

type AirportRow = [string, string, string, string, number, number, number, number, number, [string, number, number, string, number, number, number, number][]]

let world: { text: string; world: AirWorld } | undefined

// The prepared data, parsed once per text.
export function airWorldOf(text: string): AirWorld {
  if (world?.text === text) return world.world
  const raw = JSON.parse(text) as { unit: number; land: number[][]; airports: AirportRow[] }
  const land: Ring[] = []
  for (const line of raw.land) {
    const points = new Float64Array(line.length)
    let x = 0
    let y = 0
    let west = 180
    let east = -180
    let south = 90
    let north = -90
    for (let at = 0; at + 1 < line.length; at += 2) {
      x += line[at] ?? 0
      y += line[at + 1] ?? 0
      const lon = x / raw.unit
      const lat = y / raw.unit
      points[at] = lon
      points[at + 1] = lat
      west = Math.min(west, lon)
      east = Math.max(east, lon)
      south = Math.min(south, lat)
      north = Math.max(north, lat)
    }
    land.push({ points, west, east, south, north })
  }
  const airports: Airport[] = raw.airports.map(([code, iata, name, city, lat, lon, elevation, size, scheduled, runways]) => ({
    code,
    iata,
    name,
    city,
    lat,
    lon,
    elevation,
    isLarge: size === 2,
    isScheduled: scheduled === 1,
    runways: runways.map(([aIdent, aLat, aLon, bIdent, bLat, bLon, length, width]) => ({ a: { ident: aIdent, lat: aLat, lon: aLon }, b: { ident: bIdent, lat: bLat, lon: bLon }, length, width })),
  }))
  const byCode = new Map<string, Airport>()
  // ICAO codes first, then IATA codes that no ICAO code took; large fields come first in the file
  for (const airport of airports) byCode.set(airport.code, airport)
  for (const airport of airports) if (airport.iata !== "" && !byCode.has(airport.iata)) byCode.set(airport.iata, airport)
  const parsed = { land, airports, byCode }
  world = { text, world: parsed }
  return parsed
}

// The data once an Air traffic scene has read it, else undefined.
export const loadedWorld = (): AirWorld | undefined => world?.world

export const airportOf = (data: AirWorld, code: string | undefined): Airport | undefined => (code === undefined ? undefined : data.byCode.get(code.trim().toUpperCase()))

// ---------- geometry on the sphere ----------

export type LatLon = { lat: number; lon: number }

export function distanceKm(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * RAD
  const dLon = (b.lon - a.lon) * RAD
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)))
}

// The initial great-circle bearing from a to b, degrees from north.
export function bearingOf(a: LatLon, b: LatLon): number {
  const y = Math.sin((b.lon - a.lon) * RAD) * Math.cos(b.lat * RAD)
  const x = Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) - Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos((b.lon - a.lon) * RAD)
  return (Math.atan2(y, x) / RAD + 360) % 360
}

// Where a great circle leaving `from` on `bearing` is after `km`.
export function travel(from: LatLon, bearing: number, km: number): LatLon {
  const angle = km / EARTH_KM
  const course = bearing * RAD
  const lat1 = from.lat * RAD
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(angle) + Math.cos(lat1) * Math.sin(angle) * Math.cos(course))
  const lon2 = from.lon * RAD + Math.atan2(Math.sin(course) * Math.sin(angle) * Math.cos(lat1), Math.cos(angle) - Math.sin(lat1) * Math.sin(lat2))
  return { lat: lat2 / RAD, lon: ((((lon2 / RAD + 540) % 360) + 360) % 360) - 180 }
}

export const angleDiff = (a: number, b: number): number => ((((a - b) % 360) + 540) % 360) - 180

// East and north of an origin in km, on a flat local map (good to a few
// hundred km).
export function localKm(origin: LatLon, point: LatLon): [number, number] {
  const east = angleDiff(point.lon, origin.lon) * RAD * EARTH_KM * Math.cos(origin.lat * RAD)
  const north = (point.lat - origin.lat) * RAD * EARTH_KM
  return [east, north]
}

// ---------- live positions: adsb.lol ----------

export const ADSB_HOST = "https://api.adsb.lol"
export const pointUrl = (at: LatLon, radiusNm: number): string => `${ADSB_HOST}/v2/point/${at.lat.toFixed(2)}/${at.lon.toFixed(2)}/${Math.round(Math.min(250, Math.max(1, radiusNm)))}`
export const callsignUrl = (callsign: string): string => `${ADSB_HOST}/v2/callsign/${encodeURIComponent(callsign)}`
export const hexUrl = (hex: string): string => `${ADSB_HOST}/v2/hex/${encodeURIComponent(hex)}`

export type Plane = {
  hex: string
  // "" when the plane sends none
  callsign: string
  registration: string
  // ICAO type designator ("B738")
  type: string
  category: string
  lat: number
  lon: number
  // barometric altitude in feet; on the ground, the field's elevation once known
  altitude: number
  isGround: boolean
  // knots over the ground, degrees true
  speed: number
  track: number
  heading?: number
  // feet per minute
  rate: number
  // degrees per second, 0 when not sent
  turn: number
  roll?: number
  // the altitude selected on the autopilot, feet
  target?: number
  modes: readonly string[]
  mach?: number
  ias?: number
  // true airspeed, knots, and the heading selected on the autopilot,
  // degrees magnetic as the flight deck sets it, when sent (the cockpit's
  // wind and its selected heading)
  tas?: number
  selectedHeading?: number
  squawk: string
  // when the position was seen, ms
  at: number
}

const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined)
const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "")

// adsb.lol's answer as planes with a position, the ones with no position left out.
export function parseAircraft(text: string, fallbackNow: number): { planes: Plane[]; now: number } {
  const raw = JSON.parse(text) as { ac?: unknown; aircraft?: unknown; now?: unknown }
  const list = Array.isArray(raw.ac) ? raw.ac : Array.isArray(raw.aircraft) ? raw.aircraft : []
  // adsb.lol's `now` is in ms; readsb's own files give seconds
  const said = num(raw.now)
  const now = said === undefined ? fallbackNow : said < 1e11 ? said * 1000 : said
  const planes: Plane[] = []
  for (const each of list as Record<string, unknown>[]) {
    const lat = num(each.lat) ?? num((each.lastPosition as Record<string, unknown> | undefined)?.lat)
    const lon = num(each.lon) ?? num((each.lastPosition as Record<string, unknown> | undefined)?.lon)
    const hex = str(each.hex).toLowerCase()
    if (lat === undefined || lon === undefined || hex === "") continue
    const isGround = each.alt_baro === "ground"
    const altitude = isGround ? 0 : (num(each.alt_baro) ?? num(each.alt_geom) ?? 0)
    const seen = num(each.seen_pos) ?? num(each.seen) ?? 0
    const heading = num(each.true_heading)
    const roll = num(each.roll)
    const target = num(each.nav_altitude_mcp) ?? num(each.nav_altitude_fms)
    const mach = num(each.mach)
    const ias = num(each.ias)
    const tas = num(each.tas)
    const selectedHeading = num(each.nav_heading)
    planes.push({
      hex,
      callsign: str(each.flight).toUpperCase(),
      registration: str(each.r),
      type: str(each.t).toUpperCase(),
      category: str(each.category),
      lat,
      lon,
      altitude,
      isGround,
      speed: num(each.gs) ?? num(each.tas) ?? 0,
      track: num(each.track) ?? heading ?? num(each.mag_heading) ?? 0,
      ...(heading === undefined ? {} : { heading }),
      rate: isGround ? 0 : (num(each.baro_rate) ?? num(each.geom_rate) ?? 0),
      turn: num(each.track_rate) ?? 0,
      ...(roll === undefined ? {} : { roll }),
      ...(target === undefined ? {} : { target }),
      modes: Array.isArray(each.nav_modes) ? (each.nav_modes as unknown[]).filter((mode): mode is string => typeof mode === "string") : [],
      ...(mach === undefined ? {} : { mach }),
      ...(ias === undefined ? {} : { ias }),
      ...(tas === undefined ? {} : { tas }),
      ...(selectedHeading === undefined ? {} : { selectedHeading }),
      squawk: str(each.squawk),
      at: now - seen * 1000,
    })
  }
  return { planes, now }
}

// ---------- routes: adsbdb ----------

export const routeUrl = (callsign: string): string => `https://api.adsbdb.com/v0/callsign/${encodeURIComponent(callsign)}`
// country: the ISO code adsbdb gives, when it does (the pickers put flights abroad first)
export type RoutePort = { code: string; iata: string; name: string; city: string; lat: number; lon: number; elevation: number; country?: string }
export type Route = { callsign: string; airline: string; origin: RoutePort; destination: RoutePort }

function portOf(raw: unknown): RoutePort | undefined {
  if (typeof raw !== "object" || raw === null) return undefined
  const each = raw as Record<string, unknown>
  const lat = num(each.latitude)
  const lon = num(each.longitude)
  const code = str(each.icao_code) || str(each.iata_code)
  if (lat === undefined || lon === undefined || code === "") return undefined
  const country = str(each.country_iso_name)
  return { code, iata: str(each.iata_code), name: str(each.name), city: str(each.municipality), lat, lon, elevation: num(each.elevation) ?? 0, ...(country === "" ? {} : { country }) }
}

// adsbdb's answer for a callsign, or undefined for "unknown callsign".
export function parseRoute(text: string): Route | undefined {
  const raw = JSON.parse(text) as { response?: unknown }
  const route = (raw.response as { flightroute?: Record<string, unknown> } | undefined)?.flightroute
  if (route === undefined || route === null) return undefined
  const origin = portOf(route.origin)
  const destination = portOf(route.destination)
  if (origin === undefined || destination === undefined) return undefined
  const airline = (route.airline as Record<string, unknown> | null | undefined)?.name
  return { callsign: str(route.callsign).toUpperCase(), airline: str(airline), origin, destination }
}

// Routes by callsign, kept for the session: a found one for a day, an
// unknown one for six hours.
const ROUTE_KEEP_MS = 24 * 3600_000
const UNKNOWN_KEEP_MS = 6 * 3600_000
const routes = new Map<string, { route?: Route; at: number }>()

export function cachedRoute(callsign: string, now: number): { route?: Route } | undefined {
  const held = routes.get(callsign)
  if (held === undefined) return undefined
  if (now - held.at > (held.route === undefined ? UNKNOWN_KEEP_MS : ROUTE_KEEP_MS)) {
    routes.delete(callsign)
    return undefined
  }
  return held
}

async function routeOf(get: Get, callsign: string, now: number): Promise<Route | undefined> {
  if (!/^[A-Z0-9]{2,8}$/.test(callsign)) return undefined
  const held = cachedRoute(callsign, now)
  if (held !== undefined) return held.route
  let route: Route | undefined
  try {
    route = parseRoute(await get(routeUrl(callsign)))
  } catch (error) {
    // a 404 is adsbdb's "unknown callsign"; anything else is asked again next load
    if (!/\b404\b/.test(String(error))) return undefined
  }
  routes.set(callsign, { ...(route === undefined ? {} : { route }), at: now })
  return route
}

// ---------- dead reckoning ----------

export type Phase = "ground" | "taxi" | "takeoff" | "climb" | "cruise" | "descent" | "final" | "landing"
export type Fix = { lat: number; lon: number; altitude: number; speed: number; track: number; isGround: boolean; phase: Phase }

const GLIDE_FT_PER_NM = 318
// A plane on final: lined up within 25 degrees of a runway, short of its
// threshold by under 12 nm, within 1.5 nm of the extended centreline and
// below 5,000 ft above the field.
export function approachOf(plane: Pick<Plane, "lat" | "lon" | "track" | "altitude" | "isGround" | "rate">, airport: Airport): { end: RunwayEnd; other: RunwayEnd; heading: number; along: number; across: number } | undefined {
  if (plane.isGround || plane.altitude - airport.elevation > 5000 || plane.rate > 300) return undefined
  let best: { end: RunwayEnd; other: RunwayEnd; heading: number; along: number; across: number } | undefined
  for (const runway of airport.runways) {
    for (const [end, other] of [
      [runway.a, runway.b],
      [runway.b, runway.a],
    ] as const) {
      const heading = bearingOf(end, other)
      if (Math.abs(angleDiff(plane.track, heading)) > 25) continue
      const [east, north] = localKm(end, plane)
      // along: distance before the threshold, positive on the approach side
      const along = -(east * Math.sin(heading * RAD) + north * Math.cos(heading * RAD)) / KM_PER_NM
      const across = (east * Math.cos(heading * RAD) - north * Math.sin(heading * RAD)) / KM_PER_NM
      if (along < -0.5 || along > 12 || Math.abs(across) > 1.5) continue
      if (best === undefined || Math.abs(across) < Math.abs(best.across)) best = { end, other, heading, along, across }
    }
  }
  return best
}

// The runway a plane on the ground is rolling down, and how far along it is (0 to 1).
function rollOf(plane: Pick<Plane, "lat" | "lon" | "track">, airport: Airport): { end: RunwayEnd; other: RunwayEnd; heading: number; share: number } | undefined {
  for (const runway of airport.runways) {
    for (const [end, other] of [
      [runway.a, runway.b],
      [runway.b, runway.a],
    ] as const) {
      const heading = bearingOf(end, other)
      if (Math.abs(angleDiff(plane.track, heading)) > 12) continue
      const [east, north] = localKm(end, plane)
      const along = east * Math.sin(heading * RAD) + north * Math.cos(heading * RAD)
      const across = east * Math.cos(heading * RAD) - north * Math.sin(heading * RAD)
      const length = distanceKm(end, other)
      if (Math.abs(across) < 0.08 && along > -0.1 && along < length + 0.1) return { end, other, heading, share: along / length }
    }
  }
  return undefined
}

// Where a plane is `at` (ms), moved on from its last position: along its
// track at its speed, turning for up to a minute at its turn rate, climbing or
// descending to the altitude selected on its autopilot and never below the
// ground. Near the airport given, a plane on final follows the runway's
// extended centreline down a 3 degree path, lands and slows; one rolling down
// a runway takes off or stops; a taxiing one stops after half a minute.
export function predict(plane: Plane, at: number, airport?: Airport): Fix {
  const seconds = (at - plane.at) / 1000
  const ground = airport?.elevation ?? 0
  const level = (altitude: number) => Math.max(ground, altitude)
  if (plane.isGround) {
    const roll = airport === undefined || plane.speed < 50 ? undefined : rollOf(plane, airport)
    if (roll !== undefined && roll.share < 0.45) {
      // a takeoff: up to 155 kt at 3 kt a second, then off at 2,500 ft a minute
      const toLift = Math.max(0, (155 - plane.speed) / 3)
      const rolled = Math.min(seconds, toLift)
      const speed = Math.min(155, plane.speed + 3 * Math.max(0, seconds))
      const groundKm = ((plane.speed + (plane.speed + 3 * rolled)) / 2) * (rolled / 3600) * KM_PER_NM
      const airborne = Math.max(0, seconds - toLift)
      const spot = travel(plane, roll.heading, groundKm + 160 * (airborne / 3600) * KM_PER_NM)
      return { ...spot, altitude: ground + 2500 * (airborne / 60), speed: airborne > 0 ? 160 : speed, track: roll.heading, isGround: airborne === 0, phase: airborne === 0 ? "takeoff" : "climb" }
    }
    if (plane.speed >= 50) {
      // a landing roll: down to taxi speed at 2.5 kt a second
      const slowing = Math.min(Math.max(0, seconds), (plane.speed - 15) / 2.5)
      const speed = plane.speed - 2.5 * slowing
      const km = ((plane.speed + speed) / 2) * (slowing / 3600) * KM_PER_NM + 15 * (Math.min(20, Math.max(0, seconds - slowing)) / 3600) * KM_PER_NM
      return { ...travel(plane, plane.track, km), altitude: ground, speed: seconds - slowing > 20 ? 0 : speed, track: plane.track, isGround: true, phase: "landing" }
    }
    const moving = Math.min(Math.max(0, seconds), 30)
    return { ...travel(plane, plane.track, plane.speed * (moving / 3600) * KM_PER_NM), altitude: ground, speed: seconds > 30 ? 0 : plane.speed, track: plane.track, isGround: true, phase: plane.speed > 2 ? "taxi" : "ground" }
  }
  const final = airport === undefined ? undefined : approachOf(plane, airport)
  if (final !== undefined && seconds > 0) {
    // On final: down the centreline, slowing to 140 kt, on a 3 degree path
    // once it meets it; past the threshold, touchdown and a roll.
    const speed = Math.max(140, Math.min(plane.speed, 180))
    const toThreshold = (final.along / speed) * 3600
    if (seconds < toThreshold) {
      const along = final.along - speed * (seconds / 3600)
      const across = final.across * Math.max(0, along / final.along)
      const point = travel(travel(final.end, final.heading + 180, along * KM_PER_NM), final.heading + 90, across * KM_PER_NM)
      return { ...point, altitude: level(Math.min(plane.altitude, ground + along * GLIDE_FT_PER_NM + 50)), speed, track: final.heading, isGround: false, phase: "final" }
    }
    const rolling = seconds - toThreshold
    const slowing = Math.min(rolling, (speed - 15) / 2.5)
    const groundSpeed = speed - 2.5 * slowing
    const km = ((speed + groundSpeed) / 2) * (slowing / 3600) * KM_PER_NM + 15 * (Math.min(20, rolling - slowing) / 3600) * KM_PER_NM
    const length = distanceKm(final.end, final.other)
    const point = travel(final.end, final.heading, Math.min(length - 0.2, 0.3 + km))
    return { ...point, altitude: ground, speed: rolling - slowing > 20 ? 0 : groundSpeed, track: final.heading, isGround: true, phase: "landing" }
  }
  // Up or down at its rate to the selected altitude, if one is set on that side.
  const minutes = seconds / 60
  let altitude = plane.altitude + plane.rate * minutes
  if (plane.target !== undefined && plane.rate > 0 && plane.target > plane.altitude) altitude = Math.min(altitude, plane.target)
  if (plane.target !== undefined && plane.rate < 0 && plane.target < plane.altitude) altitude = Math.max(altitude, plane.target)
  altitude = level(altitude)
  const phase: Phase = plane.rate > 400 ? "climb" : plane.rate < -400 ? "descent" : "cruise"
  // A turn holds for at most a minute; then straight on.
  const turning = Math.abs(plane.turn) > 0.05 && seconds > 0 ? Math.min(seconds, 60) : 0
  let point: LatLon = plane
  let track = plane.track
  const kmPerSecond = (plane.speed / 3600) * KM_PER_NM
  for (let step = 0; step < turning; step += 5) {
    const piece = Math.min(5, turning - step)
    point = travel(point, track + (plane.turn * piece) / 2, kmPerSecond * piece)
    track += plane.turn * piece
  }
  point = travel(point, track, kmPerSecond * (seconds - turning))
  return { lat: point.lat, lon: point.lon, altitude, speed: plane.speed, track: ((track % 360) + 360) % 360, isGround: false, phase }
}

// ---------- which plane, which airport ----------

const WIDEBODIES = /^(A3[3-5]\d|A38\d|B74\d|B76\d|B77\w|B78\d|IL96|A124|A225|MD11|DC10)$/
const AIRLINE = /^[A-Z]{3}\d/

// How interesting a plane is to follow by default: an airliner, a widebody,
// one climbing out on its way somewhere, near the place, seen just now.
export function interest(plane: Plane, place: LatLon, now: number): number {
  if (plane.isGround || plane.callsign === "") return -100
  let score = 0
  if (AIRLINE.test(plane.callsign)) score += 3
  if (plane.category === "A5" || WIDEBODIES.test(plane.type)) score += 3
  if (plane.altitude >= 6000 && plane.altitude <= 30000 && plane.rate > 500) score += 3
  else if (plane.altitude > 30000) score += 1
  if (plane.altitude < 3000) score -= 2
  score -= distanceKm(place, plane) / KM_PER_NM / 40
  if (now - plane.at > 30_000) score -= 5
  return score
}

// The tower's airport by default: the large field within 100 km of the place
// with the most runway, nearer ones counting more; else the nearest large one.
export function defaultTower(data: AirWorld, place: LatLon): Airport | undefined {
  let best: { airport: Airport; score: number } | undefined
  let nearest: { airport: Airport; km: number } | undefined
  for (const airport of data.airports) {
    if (!airport.isLarge) continue
    const km = distanceKm(place, airport)
    if (nearest === undefined || km < nearest.km) nearest = { airport, km }
    if (km > 100 || airport.runways.length === 0) continue
    const score = airport.runways.reduce((sum, runway) => sum + runway.length, 0) / (1 + km / 50)
    if (best === undefined || score > best.score) best = { airport, score }
  }
  return best?.airport ?? nearest?.airport
}

// The large airports the pickers offer for the tower, nearest first: those
// within 150 km of the place, at most six, else the nearest one. pick's
// Themes shelf lists the same (its board.mjs airportsNear).
export const NEAR_KM = 150
export const NEAR_MOST = 6
export function airportsNear(data: AirWorld, place: LatLon): { airport: Airport; km: number }[] {
  const large = data.airports.filter(airport => airport.isLarge).map(airport => ({ airport, km: distanceKm(place, airport) })).sort((a, b) => a.km - b.km)
  const near = large.filter(each => each.km <= NEAR_KM).slice(0, NEAR_MOST)
  return near.length > 0 ? near : large.slice(0, 1)
}

// ---------- the request budget ----------

// adsb.lol's keyless tier is 500 requests a day per address, counted over a
// fixed day. The views keep well inside it: once a minute while the day's
// count is low, slower as it grows, and half an hour after a 429.
const DAY_MS = 24 * 3600_000
const asked: number[] = []
let pausedUntil = 0
export function noteRequest(now: number): void {
  asked.push(now)
  while (asked.length > 0 && (asked[0] ?? 0) < now - DAY_MS) asked.shift()
}
export const requestsToday = (now: number): number => asked.filter(at => at >= now - DAY_MS).length
// However many views ask, the area view's included (hooks/air-area.ts), no
// request goes out past this many in a day: the next waits until the oldest
// leaves the day.
export const DAILY_MOST = 480
export function nextDelay(now: number, isFailed: boolean): number {
  if (now < pausedUntil) return pausedUntil - now
  const count = requestsToday(now)
  if (count >= DAILY_MOST) {
    const times = asked.filter(at => at >= now - DAY_MS).sort((a, b) => a - b)
    return Math.max(60_000, (times[count - DAILY_MOST] ?? now) + DAY_MS - now + 1000)
  }
  if (count >= 450) return 30 * 60_000
  if (count >= 360) return 5 * 60_000
  if (isFailed) return 2 * 60_000
  if (count >= 240) return 2 * 60_000
  return 60_000
}
// Holds a route as if adsbdb had just answered it, for tests.
export function noteRoute(route: Route, now: number): void {
  routes.set(route.callsign, { route, at: now })
}
// Forgets the budget, for tests.
export function resetAir(): void {
  asked.length = 0
  pausedUntil = 0
  routes.clear()
  recent.clear()
  followed = undefined
  seenAt.clear()
  heard.clear()
}

// The last answer to each address, reused by another view within 50 seconds.
const recent = new Map<string, { at: number; planes: Plane[] }>()
export async function aircraft(get: Get, url: string, now: number): Promise<Plane[]> {
  const held = recent.get(url)
  if (held !== undefined && now - held.at < 50_000) return held.planes
  if (now < pausedUntil) throw new Error("adsb.lol asked for a pause (429)")
  if (requestsToday(now) >= DAILY_MOST) throw new Error(`the day's ${DAILY_MOST} adsb.lol requests are spent`)
  noteRequest(now)
  let text: string
  try {
    text = await get(url)
  } catch (error) {
    if (/\b429\b/.test(String(error))) pausedUntil = now + 30 * 60_000
    throw error
  }
  const { planes } = parseAircraft(text, now)
  recent.set(url, { at: now, planes })
  noteHeard(planes, now)
  for (const [key, value] of recent) if (now - value.at > 5 * 60_000) recent.delete(key)
  return planes
}

// Every plane an answer named, the latest sighting of each by hex, kept
// HEARD_MS: the pickers' list of flights to follow (hooks/now.ts), from the
// polls the views make anyway, around the place, the followed plane or the
// tower. No request of its own.
export const HEARD_MS = 20 * 60_000
const heard = new Map<string, Plane>()
function noteHeard(planes: readonly Plane[], now: number): void {
  for (const plane of planes) {
    const held = heard.get(plane.hex)
    if (held === undefined || plane.at >= held.at) heard.set(plane.hex, plane)
  }
  for (const [hex, plane] of heard) if (now - plane.at > HEARD_MS) heard.delete(hex)
  if (heard.size > 3000) for (const hex of [...heard.keys()].slice(0, 1000)) heard.delete(hex)
}
export const heardPlanes = (now: number): Plane[] => [...heard.values()].filter(plane => now - plane.at <= HEARD_MS)

// Where each plane was at each load, for trails: by hex, newest last.
const seenAt = new Map<string, [number, number, number][]>()
export function noteSeen(planes: readonly Plane[]): void {
  for (const plane of planes) {
    const trail = seenAt.get(plane.hex) ?? []
    const last = trail[trail.length - 1]
    if (last === undefined || last[2] !== plane.at) trail.push([plane.lat, plane.lon, plane.at])
    if (trail.length > 40) trail.shift()
    seenAt.set(plane.hex, trail)
  }
  if (seenAt.size > 3000) for (const key of [...seenAt.keys()].slice(0, 1000)) seenAt.delete(key)
}
export const trailOf = (hex: string): readonly [number, number, number][] => seenAt.get(hex) ?? []

// The followed plane as last heard, shared by the views: the one chosen by
// callsign, or the one picked by default and kept while it flies near the place.
let followed: { plane: Plane; isAuto: boolean } | undefined

// ---------- a load ----------

export type AirStatus = "live" | "estimated" | "simulated"
export type AirData = {
  view: AirView
  fetchedAt: number
  // until the next load
  nextMs: number
  status: AirStatus
  // why it is not live, or nothing
  note: string
  plane?: Plane
  // the plane was chosen with /themes plane
  isChosen: boolean
  wanted?: string
  route?: Route
  // the followed plane's positions at earlier loads, oldest first: lat, lon, ms
  trail: readonly [number, number, number][]
  traffic: readonly Plane[]
  // the tower's airport
  airport?: string
  // the tower's traffic's routes, by callsign
  routes: Readonly<Record<string, Route>>
  requests: number
}

export type AirSettings = { plane?: string; tower?: string }
export function airSettingsOf(settings: Readonly<Record<string, unknown>>): AirSettings {
  const plane = typeof settings.plane === "string" ? settings.plane.trim().toUpperCase().replace(/\s+/g, "") : ""
  const tower = typeof settings.tower === "string" ? settings.tower.trim().toUpperCase() : ""
  return { ...(/^[A-Z0-9]{2,8}$/.test(plane) ? { plane } : {}), ...(/^[A-Z0-9]{3,4}$/.test(tower) ? { tower } : {}) }
}

// The tower's airport for these settings and this place.
export function towerOf(data: AirWorld, settings: AirSettings, place: LatLon): Airport | undefined {
  return airportOf(data, settings.tower) ?? defaultTower(data, place)
}

// The airport the area view maps, when air.area names one by its code
// ("KSFO", "SFO", "airport:EGLL"), as hooks/air-area.ts's findArea reads a
// code: a city or a country (or the words USA and UAE) is not one.
export function areaAirportOf(data: AirWorld, raw: Readonly<Record<string, unknown>>): Airport | undefined {
  const value = typeof raw.area === "string" ? raw.area.trim() : ""
  const prefixed = /^airport:\s*(.+)$/i.exec(value)?.[1]?.trim()
  const word = prefixed ?? value
  if (prefixed === undefined && (!/^[a-z0-9]{3,4}$/i.test(word) || /^(usa|uae)$/i.test(word))) return undefined
  return data.byCode.get(word.toUpperCase())
}

// The spotter's airport (hooks/air-spotter.ts): the tower's when one is
// chosen, else the area view's when that is an airport, else the busiest
// field near the place, as the tower picks it.
export function spotterAirportOf(data: AirWorld, raw: Readonly<Record<string, unknown>>, place: LatLon): Airport | undefined {
  return airportOf(data, airSettingsOf(raw).tower) ?? areaAirportOf(data, raw) ?? defaultTower(data, place)
}

// How far round the followed plane the cockpit asks for traffic, in nm: past
// the farthest a plane's lights show from the flight deck.
export const COCKPIT_NM = 30

// How far around the followed plane the map view shows traffic, in nm: closer
// in low down, where the runways matter.
export function rangeNm(altitude: number): number {
  return altitude < 4000 ? 20 : altitude < 12000 ? 35 : altitude < 24000 ? 50 : 70
}

const minutesAgo = (now: number, at: number) => Math.max(1, Math.round((now - at) / 60_000))

export async function loadAir(get: Get, view: AirView, context: Pick<FeedContext, "place" | "now" | "settings" | "file" | "previous">): Promise<AirData> {
  const { place, now } = context
  const previous = context.previous as AirData | undefined
  const settings = airSettingsOf(context.settings)
  const data = airWorldOf(await context.file(AIR_DATA_FILE))
  const before = requestsToday(now)
  const done = (rest: Omit<AirData, "view" | "fetchedAt" | "nextMs" | "requests">, isFailed = false): AirData => ({
    view,
    fetchedAt: now,
    nextMs: nextDelay(now, isFailed),
    requests: requestsToday(now) - before,
    ...rest,
  })

  // the tower and the spotter look over one airport, with one request
  if (view === "tower" || view === "spotter") {
    const airport = view === "spotter" ? spotterAirportOf(data, context.settings, place) : towerOf(data, settings, place)
    if (airport === undefined) return done({ status: "simulated", note: "no airport near here", isChosen: false, trail: [], traffic: [], routes: {} })
    try {
      const planes = (await aircraft(get, pointUrl(airport, 25), now)).filter(plane => plane.altitude - airport.elevation < 12000 || plane.isGround)
      noteSeen(planes)
      // Routes for the strips: up to six new callsigns a load, planes in
      // the air or moving first, the nearest first; parked ones never.
      const found: Record<string, Route> = {}
      let lookups = 0
      const order = planes.filter(plane => plane.callsign !== "" && (!plane.isGround || plane.speed > 2)).sort((a, b) => Number(a.isGround) - Number(b.isGround) || distanceKm(airport, a) - distanceKm(airport, b))
      for (const plane of order) {
        const held = cachedRoute(plane.callsign, now)
        if (held === undefined && lookups >= 6) continue
        if (held === undefined) lookups++
        const route = held === undefined ? await routeOf(get, plane.callsign, now) : held.route
        if (route !== undefined) found[plane.callsign] = route
      }
      if (planes.length === 0) return done({ status: "simulated", note: `no traffic seen at ${airport.iata || airport.code} now`, isChosen: false, trail: [], traffic: [], airport: airport.code, routes: {} })
      return done({ status: "live", note: "", isChosen: false, trail: [], traffic: planes, airport: airport.code, routes: found })
    } catch (error) {
      // the traffic last seen, moved on, for a few minutes; then a simulation
      const held = previous?.airport === airport.code && previous.status !== "simulated" && now - previous.fetchedAt < 6 * 60_000 ? previous : undefined
      const why = /429/.test(String(error)) ? "adsb.lol asked to slow down" : "adsb.lol did not answer"
      if (held !== undefined) return done({ status: "estimated", note: `${why}; traffic as seen ${minutesAgo(now, held.fetchedAt)} min ago`, isChosen: false, trail: [], traffic: held.traffic, airport: airport.code, routes: held.routes }, true)
      return done({ status: "simulated", note: why, isChosen: false, trail: [], traffic: [], airport: airport.code, routes: {} }, true)
    }
  }

  // The followed plane: the one asked for by callsign, else the one followed
  // by default while it stays in the air near the place, else the most
  // interesting one near the place now. Each view asks for as little as it
  // can: the plane alone by its hex, or the traffic around it for the map
  // and for the cockpit's windows.
  const wanted = settings.plane
  const isChosen = wanted !== undefined
  const named = wanted === undefined ? {} : { wanted }
  const last = followed !== undefined && (wanted === undefined ? followed.isAuto : followed.plane.callsign === wanted) ? followed.plane : undefined
  const keepMs = (isChosen ? 20 : 6) * 60_000
  const routeFor = (plane: Plane): Route | undefined => (previous?.plane?.hex === plane.hex ? previous.route : undefined) ?? (plane.callsign === "" ? undefined : cachedRoute(plane.callsign, now)?.route)
  const estimated = (plane: Plane, note: string, isFailed: boolean): AirData => {
    const route = routeFor(plane)
    return done({ status: "estimated", note, plane, isChosen, ...named, ...(route === undefined ? {} : { route }), trail: trailOf(plane.hex), traffic: (previous?.traffic ?? []).filter(each => now - each.at < 6 * 60_000), routes: {} }, isFailed)
  }
  try {
    let plane: Plane | undefined
    let traffic: Plane[] = []
    if (last !== undefined) {
      const guess = predict(last, now)
      if (view === "map") {
        traffic = await aircraft(get, pointUrl(guess, rangeNm(guess.altitude) + 15), now)
        plane = traffic.find(each => each.hex === last.hex)
      } else if (view === "cockpit" && now - last.at < 150_000) {
        // the cockpit asks round where the plane should be, still one
        // request, so the planes in sight come with it; heard less lately,
        // it asks by hex, which finds the plane wherever it went
        traffic = await aircraft(get, pointUrl(guess, COCKPIT_NM), now)
        plane = traffic.find(each => each.hex === last.hex)
      } else {
        plane = (await aircraft(get, hexUrl(last.hex), now))[0]
      }
    }
    if (plane === undefined && wanted !== undefined) plane = (await aircraft(get, callsignUrl(wanted), now)).sort((a, b) => Number(a.isGround) - Number(b.isGround))[0]
    if (wanted === undefined) {
      // a new pick when none is followed, the last one landed or flew 300 nm
      // away, or it has not been heard for five minutes
      const isGone = plane !== undefined && (plane.isGround || distanceKm(place, plane) > 300 * KM_PER_NM)
      const isLost = plane === undefined && (last === undefined || now - last.at >= 5 * 60_000)
      if (isGone || isLost) {
        const near = await aircraft(get, pointUrl(place, 40), now)
        noteSeen(near)
        const ranked = near.filter(each => !each.isGround && each.callsign !== "").sort((a, b) => interest(b, place, now) - interest(a, place, now))
        // among the three most interesting, a known route, a long one first
        let pick: { plane: Plane; km: number } | undefined
        for (const candidate of ranked.slice(0, 3)) {
          const route = await routeOf(get, candidate.callsign, now)
          const km = route === undefined ? 0 : distanceKm(route.origin, route.destination)
          if (pick === undefined || km > pick.km + 1500) pick = { plane: candidate, km }
        }
        plane = pick?.plane
        // the map wants all the traffic round the plane; the cockpit shows
        // only what is in sight of it, so the planes in this answer serve
        traffic = plane !== undefined && (view === "cockpit" || distanceKm(place, plane) < 20 * KM_PER_NM) ? near : []
      }
    }
    if (view === "map" && plane !== undefined && !traffic.some(each => each.hex === plane.hex)) traffic = await aircraft(get, pointUrl(plane, rangeNm(plane.altitude) + 15), now)
    noteSeen(traffic.length > 0 ? traffic : plane === undefined ? [] : [plane])
    if (plane === undefined) {
      // Not heard: where it should be, for a while; then a simulation.
      if (last !== undefined && now - last.at < keepMs) return estimated(last, `${last.callsign || last.hex} not heard for ${minutesAgo(now, last.at)} min`, false)
      followed = undefined
      return done({ status: "simulated", note: wanted === undefined ? "no flight near here now" : `${wanted} is not in the air now`, isChosen, ...named, trail: [], traffic: [], routes: {} })
    }
    followed = { plane, isAuto: wanted === undefined }
    const route = plane.callsign === "" ? undefined : await routeOf(get, plane.callsign, now)
    const around = view === "map" || view === "cockpit" ? traffic.filter(each => each.hex !== plane.hex) : []
    return done({ status: "live", note: "", plane, isChosen, ...named, ...(route === undefined ? {} : { route }), trail: trailOf(plane.hex), traffic: around, routes: {} })
  } catch (error) {
    const why = /429/.test(String(error)) ? "adsb.lol asked to slow down" : "adsb.lol did not answer"
    if (last !== undefined && now - last.at < keepMs) return estimated(last, `${why}; last heard ${minutesAgo(now, last.at)} min ago`, true)
    return done({ status: "simulated", note: why, isChosen, ...named, trail: [], traffic: [], routes: {} }, true)
  }
}

// ---------- the simulated flight ----------

// A clearly marked stand-in when there is no live data: a flight from the
// tower's airport (or the one nearest the place) to a hub about 5,500 km away, leaving every eight hours, with a little traffic around it,
// and at the tower a steady flow of arrivals and departures. Where it is
// comes from the clock, so every drawing and session agrees.
const SIM_PERIOD_MS = 8 * 3600_000
export const SIM_SPEED = 470

function hashOf(text: string): number {
  let hash = 0x811c9dc5
  for (let at = 0; at < text.length; at++) hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193) >>> 0
  return hash
}

export function simulatedRoute(data: AirWorld, place: LatLon): Route | undefined {
  const home = defaultTower(data, place)
  if (home === undefined) return undefined
  let best: { airport: Airport; miss: number } | undefined
  // a hub: a large field with scheduled flights and two runways of 9,000 ft or more
  const isHub = (airport: Airport) => airport.isLarge && airport.isScheduled && airport.runways.filter(runway => runway.length >= 9000).length >= 2
  for (const airport of data.airports) {
    if (!isHub(airport) || airport.code === home.code) continue
    const miss = Math.abs(distanceKm(home, airport) - 5500)
    if (best === undefined || miss < best.miss) best = { airport, miss }
  }
  const away = best?.airport ?? home
  const port = (airport: Airport): RoutePort => ({ code: airport.code, iata: airport.iata, name: airport.name, city: airport.city, lat: airport.lat, lon: airport.lon, elevation: airport.elevation })
  return { callsign: "SIM101", airline: "Simulated flight", origin: port(home), destination: port(away) }
}

// The simulated plane on its route at a moment: climbing for 22 minutes,
// cruising at 37,000 ft, descending for the last 25.
export function simulatedPlane(route: Route, now: number): Plane {
  const km = distanceKm(route.origin, route.destination)
  const flightMs = (km / (SIM_SPEED * KM_PER_NM)) * 3600_000 + 15 * 60_000
  const left = Math.floor(now / SIM_PERIOD_MS) * SIM_PERIOD_MS + (hashOf(route.destination.code) % 60) * 60_000
  const into = Math.min(Math.max(0, now - left), flightMs)
  const share = Math.max(0.002, Math.min(0.998, into / flightMs))
  const climb = 22 * 60_000
  const descent = 25 * 60_000
  const altitude = into < climb ? 2000 + (35000 * into) / climb : into > flightMs - descent ? 2000 + (35000 * (flightMs - into)) / descent : 37000
  const rate = into < climb ? 1600 : into > flightMs - descent ? -1400 : 0
  const bearing = bearingOf(route.origin, route.destination)
  const spot = travel(route.origin, bearing, km * share)
  const track = bearingOf(spot, route.destination)
  return { hex: "sim101", callsign: "SIM101", registration: "SIM", type: "B789", category: "A5", lat: spot.lat, lon: spot.lon, altitude, isGround: false, speed: into < climb ? 300 + (170 * into) / climb : SIM_SPEED, track, heading: track, rate, turn: 0, modes: ["autopilot", "lnav", "vnav"], squawk: "1200", at: now }
}

// A few planes crossing near the simulated one.
export function simulatedTraffic(plane: Plane, now: number): Plane[] {
  const out: Plane[] = []
  for (let index = 0; index < 7; index++) {
    const seed = hashOf(`${index}`)
    const bearing = (seed % 360) + 0.5
    const km = 20 + (seed % 90)
    const spot = travel(plane, bearing, km)
    const track = (plane.track + 40 + ((seed >> 8) % 280)) % 360
    out.push({ hex: `sim${index}`, callsign: `SIM${200 + index}`, registration: "", type: index % 3 === 0 ? "A321" : "B738", category: "A3", lat: spot.lat, lon: spot.lon, altitude: Math.max(3000, plane.altitude + ((seed >> 4) % 9) * 2000 - 8000), isGround: false, speed: 380 + ((seed >> 6) % 90), track, rate: 0, turn: 0, modes: [], squawk: "", at: now })
  }
  return out
}

// The tower's simulated traffic: a landing every two minutes on the longest
// runway, a departure every two and a half off the same one, and two planes
// taxiing out.
export function simulatedTower(airport: Airport, now: number): Plane[] {
  const runway = [...airport.runways].sort((a, b) => b.length - a.length)[0]
  if (runway === undefined) return []
  const heading = bearingOf(runway.a, runway.b)
  const out: Plane[] = []
  const arrivalEvery = 120_000
  for (let index = 0; index < 4; index++) {
    // each arrival is this far from touching down
    const toGo = ((now % arrivalEvery) / arrivalEvery) * -arrivalEvery + arrivalEvery * (index + 0.2)
    const nm = (140 * toGo) / 3600_000
    const spot = travel(runway.a, heading + 180, nm * KM_PER_NM)
    out.push({ hex: `simA${index}`, callsign: `SIM${310 + ((Math.floor(now / arrivalEvery) + index) % 60)}`, registration: "", type: index % 2 === 0 ? "A320" : "B738", category: "A3", lat: spot.lat, lon: spot.lon, altitude: airport.elevation + nm * GLIDE_FT_PER_NM, isGround: false, speed: 140, track: heading, rate: -750, turn: 0, modes: [], squawk: "", at: now })
  }
  const departureEvery = 150_000
  for (let index = 0; index < 2; index++) {
    const since = (now % departureEvery) + departureEvery * index
    const seconds = since / 1000 - 40
    const spot = seconds < 0 ? travel(runway.a, heading, 0.2) : travel(runway.a, heading, 0.2 + 160 * (seconds / 3600) * KM_PER_NM)
    out.push({ hex: `simD${index}`, callsign: `SIM${410 + ((Math.floor(now / departureEvery) - index + 600) % 60)}`, registration: "", type: index === 0 ? "B77W" : "A21N", category: index === 0 ? "A5" : "A3", lat: spot.lat, lon: spot.lon, altitude: seconds < 0 ? airport.elevation : airport.elevation + 2500 * (seconds / 60), isGround: seconds < 0, speed: seconds < 0 ? 0 : 160, track: heading, rate: seconds < 0 ? 0 : 2500, turn: 0, modes: [], squawk: "", at: now })
  }
  for (let index = 0; index < 2; index++) {
    const spot = travel(travel(runway.a, heading, 0.4 + index * 0.5), heading + 90, 0.18)
    out.push({ hex: `simT${index}`, callsign: `SIM${520 + index}`, registration: "", type: "E75L", category: "A3", lat: spot.lat, lon: spot.lon, altitude: airport.elevation, isGround: true, speed: 12, track: heading + 180, rate: 0, turn: 0, modes: [], squawk: "", at: now })
  }
  return out
}

// What a drawing shows: the live plane, the one last seen moved on, or the
// simulated one, and the traffic around it.
export function shownFlight(data: AirData, air: AirWorld, place: LatLon, now: number): { plane?: Plane; route?: Route; traffic: readonly Plane[]; trail: readonly [number, number, number][] } {
  if (data.status !== "simulated" && data.plane !== undefined) {
    const route = data.route
    return { plane: data.plane, ...(route === undefined ? {} : { route }), traffic: data.traffic, trail: data.trail }
  }
  const route = simulatedRoute(air, place)
  if (route === undefined) return { traffic: [], trail: [] }
  const plane = simulatedPlane(route, now)
  // the simulated trail: where it was each of the last 20 minutes
  const trail: [number, number, number][] = []
  for (let minutes = 20; minutes >= 1; minutes--) {
    const then = simulatedPlane(route, now - minutes * 60_000)
    trail.push([then.lat, then.lon, then.at])
  }
  return { plane, route, traffic: simulatedTraffic(plane, now), trail }
}

// Where a chosen flight is when a view cannot show it, in a few words: "UAL1
// is 40 km out, landing 28L in 12 min", "... about 9 min away", "...
// climbing away", or "UAL1 is not heard near SFO now"; from the view's own
// planes, else every plane heard lately.
export function whereIs(callsign: string, airport: Airport, now: number, planes: readonly Plane[]): string {
  const plane = planes.find(each => each.callsign === callsign) ?? heardPlanes(now).find(each => each.callsign === callsign)
  if (plane === undefined) return `${callsign} is not heard near ${airport.iata || airport.code} now`
  const fix = predict(plane, now, airport)
  const km = distanceKm(airport, fix)
  const out = `${callsign} is ${km < 10 ? km.toFixed(1) : Math.round(km)} km out`
  if (fix.isGround) return `${callsign} is on the ground, ${km < 10 ? km.toFixed(1) : Math.round(km)} km off`
  const final = approachOf({ ...plane, ...fix }, airport)
  if (final !== undefined) return `${out}, landing ${final.end.ident} in ${Math.max(1, Math.round((final.along / Math.max(120, fix.speed)) * 60))} min`
  const toward = Math.abs(angleDiff(fix.track, bearingOf(fix, airport))) < 35
  if (toward && plane.rate < -300) return `${out}, about ${Math.max(1, Math.round((km / KM_PER_NM / Math.max(120, fix.speed)) * 60))} min away`
  if (plane.rate > 300) return `${out}, climbing away`
  return out
}

// Feet to km, for the drawings.
export const kmOfFeet = (feet: number): number => feet / FT_PER_KM
