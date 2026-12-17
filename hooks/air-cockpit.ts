// Air traffic: the cockpit. The view out of the followed flight's windscreen
// and its instruments, drawn from what is known about the moment rather than
// made up:
//
// - the plane's position, height, speed, track, climb and turn from adsb.lol
//   (hooks/air.ts), moved on by dead reckoning, and the planes heard in the
//   same poll at their true bearing, elevation and distance;
// - the Sun and the Moon where they are (hooks/air-draw.ts), the Earth's
//   curvature and the horizon's dip at the plane's height, haze that grows
//   with distance through the air near the ground, the sea's glint under the
//   Sun, and the ground below moving at the true ground speed;
// - the weather at the plane from Open-Meteo (CC BY 4.0): its low, middle and
//   high cloud placed at the heights the model's pressure levels put them, the
//   cloud base from the spread between temperature and dew point, the
//   visibility, rain and snow, and the temperature aloft for contrails and for
//   the true airspeed behind the wind triangle. One request at most every ten
//   minutes, or every 50 km the plane flies, through the runtime's getter;
// - the coast from Natural Earth, its populated places as town lights at night
//   and grey patches by day, and OurAirports' runways with their approach
//   lights;
// - the ground's height from NOAA's ETOPO 2022 (scenes/air-elevation, cut by
//   src/air/elevation.mjs), only the tiles near the plane read: the mountains
//   as ridgelines lit by the Sun, the towns and runways on the ground they
//   stand on, and the radio altitude.

import type { FeedContext, Get } from "./feeds"
import { AIR_DATA_FILE, EARTH_KM, KM_PER_NM, airWorldOf, angleDiff, bearingOf, distanceKm, kmOfFeet, loadAir, localKm, predict, shownFlight } from "./air"
import type { AirData, AirWorld, Airport, Fix, LatLon, Plane, Route } from "./air"
import { FONTS, LEFT_FULL, REDUCED, clamp, clipToView, duration, emptyMap, fixed, flightLevel, grouped, groundUp, insideRing, label, lightOf, minutesToGo, mix, moonAt, nested, noise, onScreen, pathOf, perimeterOf, resample, spanOf, stacked, statusWords, sunAt, typeName, utcClock, whole, wrap } from "./air-draw"
import type { Camera, Light, Panel, Piece, Point2 } from "./air-draw"
import { OPEN_METEO } from "./weather"

type Context = Pick<FeedContext, "look" | "now" | "place" | "settings">

const RAD = Math.PI / 180
const FT_PER_M = 3.28084

// ---------- the weather at the plane: Open-Meteo ----------

// Ask again once the answer held is ten minutes old or 50 km behind.
export const WEATHER_EVERY_MS = 10 * 60_000
export const WEATHER_MOVE_KM = 50
// Pressure levels for the cloud's layering, the temperature aloft, the
// humidity that keeps a contrail and the wind as forecast.
const LEVELS = [1000, 925, 850, 700, 600, 500, 400, 300, 250, 200] as const
const TEMPERATURE_LEVELS = [850, 700, 500, 400, 300, 250, 200]
const HUMIDITY_LEVELS = [400, 300, 250, 200]
const WIND_LEVELS = [850, 700, 500, 300, 250, 200]

export type WeatherLevel = { hPa: number; feet: number; cover?: number; temperature?: number; humidity?: number; windSpeed?: number; windFrom?: number }
// What Open-Meteo said for a point: covers in percent, visibility in metres,
// precipitation in mm (snowfall in cm), temperatures in °C, wind in knots.
export type AirWeather = {
  // when and where it was asked for
  at: number
  lat: number
  lon: number
  observedAt?: number
  code?: number
  cover?: number
  low: number
  mid: number
  high: number
  visibility?: number
  precipitation: number
  rain: number
  showers: number
  snowfall: number
  temperature?: number
  dewPoint?: number
  // the model's ground, metres
  elevation?: number
  // lowest first
  levels: WeatherLevel[]
}

// A pressure level's height in the standard atmosphere, feet: the scale a
// plane's barometric altitude is read on, so a layer and the plane compare.
export function levelFeet(hPa: number): number {
  if (hPa >= 226.32) return 145366.45 * (1 - (hPa / 1013.25) ** 0.190284)
  return 36089.24 + 20805.8 * Math.log(226.32 / hPa)
}
// The pressure at a pressure altitude, hPa.
export function pressureAt(feet: number): number {
  if (feet <= 36089.24) return 1013.25 * (1 - feet / 145366.45) ** (1 / 0.190284)
  return 226.32 * Math.exp(-(feet - 36089.24) / 20805.8)
}

export function cockpitWeatherUrl(at: LatLon): string {
  const current = [
    "weather_code",
    "cloud_cover",
    "cloud_cover_low",
    "cloud_cover_mid",
    "cloud_cover_high",
    "visibility",
    "precipitation",
    "rain",
    "showers",
    "snowfall",
    "temperature_2m",
    "dew_point_2m",
    ...LEVELS.map(hPa => `cloud_cover_${hPa}hPa`),
    ...TEMPERATURE_LEVELS.map(hPa => `temperature_${hPa}hPa`),
    ...HUMIDITY_LEVELS.map(hPa => `relative_humidity_${hPa}hPa`),
    ...WIND_LEVELS.flatMap(hPa => [`wind_speed_${hPa}hPa`, `wind_direction_${hPa}hPa`]),
  ]
  return `${OPEN_METEO}?latitude=${at.lat.toFixed(2)}&longitude=${at.lon.toFixed(2)}&current=${current.join(",")}&wind_speed_unit=kn&timeformat=unixtime`
}

export function parseCockpitWeather(text: string, at: LatLon, now: number): AirWeather | undefined {
  const raw = JSON.parse(text) as { current?: unknown; elevation?: unknown; error?: unknown }
  if (raw.error === true || typeof raw.current !== "object" || raw.current === null) return undefined
  const current = raw.current as Record<string, unknown>
  const value = (key: string): number | undefined => {
    const each = current[key]
    return typeof each === "number" && Number.isFinite(each) ? each : undefined
  }
  const low = value("cloud_cover_low")
  const mid = value("cloud_cover_mid")
  const high = value("cloud_cover_high")
  if (low === undefined && mid === undefined && high === undefined) return undefined
  const levels: WeatherLevel[] = LEVELS.map(hPa => {
    const level: WeatherLevel = { hPa, feet: levelFeet(hPa) }
    const cover = value(`cloud_cover_${hPa}hPa`)
    const temperature = value(`temperature_${hPa}hPa`)
    const humidity = value(`relative_humidity_${hPa}hPa`)
    const windSpeed = value(`wind_speed_${hPa}hPa`)
    const windFrom = value(`wind_direction_${hPa}hPa`)
    if (cover !== undefined) level.cover = cover
    if (temperature !== undefined) level.temperature = temperature
    if (humidity !== undefined) level.humidity = humidity
    if (windSpeed !== undefined && windFrom !== undefined) {
      level.windSpeed = windSpeed
      level.windFrom = windFrom
    }
    return level
  }).sort((a, b) => a.feet - b.feet)
  const weather: AirWeather = { at: now, lat: at.lat, lon: at.lon, low: low ?? 0, mid: mid ?? 0, high: high ?? 0, precipitation: value("precipitation") ?? 0, rain: value("rain") ?? 0, showers: value("showers") ?? 0, snowfall: value("snowfall") ?? 0, levels }
  const optional: [keyof AirWeather, number | undefined][] = [
    ["code", value("weather_code")],
    ["cover", value("cloud_cover")],
    ["visibility", value("visibility")],
    ["temperature", value("temperature_2m")],
    ["dewPoint", value("dew_point_2m")],
    ["elevation", typeof raw.elevation === "number" && Number.isFinite(raw.elevation) ? raw.elevation : undefined],
  ]
  for (const [key, reading] of optional) if (reading !== undefined) (weather as Record<string, unknown>)[key] = reading
  const time = value("time")
  if (time !== undefined) weather.observedAt = time * 1000
  return weather
}

// The answer held and the last ask, for the cadence.
let heldWeather: AirWeather | undefined
let lastAsk: { at: number; lat: number; lon: number } | undefined

// The weather where the plane is: the answer held while it is under ten
// minutes old and within 50 km, else one request. A failed ask waits out the
// same ten minutes or 50 km, and the last answer stands meanwhile if it is
// near and recent.
export async function weatherNear(get: Get, at: LatLon, now: number): Promise<AirWeather | undefined> {
  const isCurrent = (mark: { at: number; lat: number; lon: number }) => now - mark.at < WEATHER_EVERY_MS && distanceKm(mark, at) < WEATHER_MOVE_KM
  const usable = () => (heldWeather !== undefined && now - heldWeather.at < 45 * 60_000 && distanceKm(heldWeather, at) < 250 ? heldWeather : undefined)
  if (heldWeather !== undefined && isCurrent(heldWeather)) return heldWeather
  if (lastAsk !== undefined && isCurrent(lastAsk)) return usable()
  lastAsk = { at: now, lat: at.lat, lon: at.lon }
  try {
    const weather = parseCockpitWeather(await get(cockpitWeatherUrl(at)), at, now)
    if (weather !== undefined) heldWeather = weather
  } catch {
    // the last answer stands while it is near and recent
  }
  return usable()
}

// Forgets the weather held and when it was asked for, for tests. The towns
// stay: they are the places file, not state.
export function resetCockpit(): void {
  heldWeather = undefined
  lastAsk = undefined
}

// ---------- the cloud layers ----------

export type Band = "low" | "mid" | "high"
// A layer of cloud: its share of the sky and its base and top, feet on the
// barometric scale the plane's altitude is on.
export type CloudLayer = { band: Band; cover: number; base: number; top: number }
// Open-Meteo's bands: low up to 3 km, middle 3 to 8 km, high above 8 km.
const BANDS: readonly [Band, number, number][] = [
  ["low", 0, 9843],
  ["mid", 9843, 26247],
  ["high", 26247, 45000],
]

// The layers the weather has: each band with cloud, its base and top where
// the pressure levels inside it are cloudy (halfway to the clear level on
// either side), else a band's usual heights. A low layer's base is the
// lifting condensation level, about 410 ft above the ground for each degree
// between the temperature and the dew point, or the ground itself in fog.
export function cloudLayers(weather: AirWeather): CloudLayer[] {
  const ground = (weather.elevation ?? 0) * FT_PER_M
  const out: CloudLayer[] = []
  const levels = weather.levels
  for (const [band, low, high] of BANDS) {
    const cover = weather[band]
    if (cover < 5) continue
    const covered = levels.filter(level => level.feet >= low && level.feet < high && (level.cover ?? 0) >= 20)
    const lowest = covered[0]
    const highest = covered[covered.length - 1]
    let base: number
    let top: number
    if (lowest !== undefined && highest !== undefined) {
      const below = levels[levels.indexOf(lowest) - 1]
      const above = levels[levels.indexOf(highest) + 1]
      base = below === undefined ? lowest.feet - 1000 : (below.feet + lowest.feet) / 2
      top = above === undefined ? highest.feet + 1500 : (above.feet + highest.feet) / 2
    } else {
      base = band === "low" ? ground + 2500 : band === "mid" ? 13000 : 30000
      top = band === "low" ? base + 3000 : band === "mid" ? 18000 : 33000
    }
    if (band === "low") {
      if (weather.temperature !== undefined && weather.dewPoint !== undefined) base = ground + Math.max(0, weather.temperature - weather.dewPoint) * 410
      if ((weather.visibility ?? Infinity) < 1000 && cover >= 70) base = ground
      top = Math.min(top, high + 1500)
    }
    base = clamp(base, Math.max(ground, low - 1500), high)
    top = Math.max(top, base + (band === "high" ? 1500 : 1000))
    out.push({ band, cover, base: Math.round(base / 100) * 100, top: Math.round(top / 100) * 100 })
  }
  return out
}

// Where a layer is from the plane: overhead (above it), inside, or underfoot.
export type LayerView = "overhead" | "inside" | "underfoot"
export const layerView = (layer: CloudLayer, altitude: number): LayerView => (altitude < layer.base ? "overhead" : altitude > layer.top ? "underfoot" : "inside")

// Rain or snow where the plane is: falling from the highest layer below
// 26,000 ft that covers more than a third of the sky, seen while the plane is
// below its top; snow where the air at the plane is below freezing.
export function precipitationAt(weather: AirWeather, layers: readonly CloudLayer[], altitude: number): "rain" | "snow" | undefined {
  const code = weather.code ?? 0
  const isSnow = weather.snowfall > 0 || (code >= 71 && code <= 77) || code === 85 || code === 86
  const isRain = weather.rain + weather.showers > 0 || weather.precipitation > 0 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95
  if (!isSnow && !isRain) return undefined
  const source = layers.filter(layer => layer.band !== "high" && layer.cover >= 35).pop()
  const top = source?.top ?? 8000
  if (altitude > top) return undefined
  return isSnow || airTemperature(weather, altitude) < -1 ? "snow" : "rain"
}

// ---------- the air: temperature, true airspeed, wind ----------

export const isaTemperature = (feet: number): number => Math.max(-56.5, 15 - 0.0019812 * feet)

// The temperature at a height, °C: between the model's levels (and its 2 m
// reading), else the standard atmosphere, moved by how much warmer or colder
// than standard the ground is when that is known.
export function airTemperature(weather: AirWeather | undefined, feet: number): number {
  const points: [number, number][] = []
  if (weather?.temperature !== undefined) points.push([(weather.elevation ?? 0) * FT_PER_M, weather.temperature])
  for (const level of weather?.levels ?? []) if (level.temperature !== undefined) points.push([level.feet, level.temperature])
  points.sort((a, b) => a[0] - b[0])
  const [firstPoint] = points
  const lastPoint = points[points.length - 1]
  if (firstPoint === undefined || lastPoint === undefined) return isaTemperature(feet)
  if (feet <= firstPoint[0]) return firstPoint[1] + isaTemperature(feet) - isaTemperature(firstPoint[0])
  if (feet >= lastPoint[0]) return lastPoint[1] + isaTemperature(feet) - isaTemperature(lastPoint[0])
  for (let index = 1; index < points.length; index++) {
    const [highFeet, highTemperature] = points[index] ?? lastPoint
    const [lowFeet, lowTemperature] = points[index - 1] ?? firstPoint
    if (feet <= highFeet) return lowTemperature + ((highTemperature - lowTemperature) * (feet - lowFeet)) / Math.max(1, highFeet - lowFeet)
  }
  return lastPoint[1]
}

// The relative humidity near a height, percent, from the nearest level that has it.
function humidityAt(weather: AirWeather | undefined, feet: number): number | undefined {
  let best: WeatherLevel | undefined
  for (const level of weather?.levels ?? []) if (level.humidity !== undefined && (best === undefined || Math.abs(level.feet - feet) < Math.abs(best.feet - feet))) best = level
  return best !== undefined && Math.abs(best.feet - feet) < 5000 ? best.humidity : undefined
}

// The speed of sound, knots, at a temperature in °C.
export const speedOfSound = (celsius: number): number => 38.967854 * Math.sqrt(celsius + 273.15)

// The true airspeed in knots and where it came from: sent as such, from the
// Mach number and the speed of sound, or from the indicated airspeed through
// the standard atmosphere's pressure at the plane's barometric altitude.
export function trueAirspeed(plane: Pick<Plane, "tas" | "mach" | "ias" | "altitude">, celsius: number): { knots: number; from: "TAS" | "Mach" | "IAS" } | undefined {
  if (plane.tas !== undefined && plane.tas > 0) return { knots: plane.tas, from: "TAS" }
  const sound = speedOfSound(celsius)
  if (plane.mach !== undefined && plane.mach > 0) return { knots: plane.mach * sound, from: "Mach" }
  if (plane.ias !== undefined && plane.ias > 0) {
    // the impact pressure the indicated speed means at sea level, then the
    // Mach number that pressure gives at the plane's static pressure
    const impact = 1013.25 * ((1 + 0.2 * (plane.ias / 661.4786) ** 2) ** 3.5 - 1)
    const mach = Math.sqrt(5 * ((impact / pressureAt(plane.altitude) + 1) ** (2 / 7) - 1))
    return { knots: mach * sound, from: "IAS" }
  }
  return undefined
}

// The wind triangle: the ground's velocity less the air's is the wind's.
// Returns where it blows from, degrees true, and its speed in knots.
export function windOf(groundSpeed: number, track: number, airspeed: number, heading: number): { from: number; speed: number } {
  const east = groundSpeed * Math.sin(track * RAD) - airspeed * Math.sin(heading * RAD)
  const north = groundSpeed * Math.cos(track * RAD) - airspeed * Math.cos(heading * RAD)
  const speed = Math.hypot(east, north)
  return { from: speed < 0.5 ? 0 : (Math.atan2(-east, -north) / RAD + 360) % 360, speed }
}
// As a flight deck writes it: "WIND 270/35", 360 for north, CALM under a knot.
export function windWords(wind: { from: number; speed: number }): string {
  if (Math.round(wind.speed) < 1) return "WIND CALM"
  const from = Math.round(wind.from) % 360
  return `WIND ${String(from === 0 ? 360 : from).padStart(3, "0")}/${Math.round(wind.speed)}`
}

// The model's wind at a height, between the two nearest levels that have it.
export function windAloft(weather: AirWeather | undefined, feet: number): { from: number; speed: number } | undefined {
  const levels = (weather?.levels ?? []).filter(level => level.windSpeed !== undefined && level.windFrom !== undefined)
  if (levels.length === 0) return undefined
  const vector = (level: WeatherLevel): [number, number] => [-(level.windSpeed ?? 0) * Math.sin((level.windFrom ?? 0) * RAD), -(level.windSpeed ?? 0) * Math.cos((level.windFrom ?? 0) * RAD)]
  let below = levels[0]
  let above = levels[levels.length - 1]
  for (const level of levels) {
    if (level.feet <= feet) below = level
    if (level.feet >= feet && (above === undefined || level.feet < above.feet || (above.feet < feet && level.feet >= feet))) above = level
  }
  if (below === undefined || above === undefined) return undefined
  const share = above.feet === below.feet ? 0 : clamp((feet - below.feet) / (above.feet - below.feet), 0, 1)
  const [be, bn] = vector(below)
  const [ae, an] = vector(above)
  const east = be + (ae - be) * share
  const north = bn + (an - bn) * share
  return { from: (Math.atan2(-east, -north) / RAD + 360) % 360, speed: Math.hypot(east, north) }
}

// Contrails form behind a jet at cruise where the air is colder than about
// -40 °C (the Schmidt-Appleman limit at those pressures), and last where the
// air is near saturation over ice; their length in km, or undefined.
export const CONTRAIL_FEET = 26000
export function contrailOf(feet: number, celsius: number, humidity?: number): { km: number } | undefined {
  if (feet < CONTRAIL_FEET || celsius > -40) return undefined
  return { km: humidity !== undefined && humidity >= 60 ? 20 : 5 }
}

// ---------- another plane, as seen from this one ----------

// How far another plane is (km, along the line of sight), its true bearing,
// and its angle above or below level, the Earth's curve taken off.
export function sightOf(from: LatLon & { altitude: number }, to: LatLon & { altitude: number }): { km: number; bearing: number; elevation: number } {
  const across = distanceKm(from, to)
  const rise = kmOfFeet(to.altitude - from.altitude) - (across * across) / (2 * EARTH_KM)
  return { km: Math.hypot(across, rise), bearing: bearingOf(from, to), elevation: Math.atan2(rise, across) / RAD }
}
// How far another plane shows: its lights at night, the plane itself by day,
// and by day its contrail, which shows far past the plane.
export const VISUAL_KM = { day: 40, night: 75, contrail: 120 }

// ---------- towns: Natural Earth's populated places ----------

export const TOWNS_FILE = "air-places.json"
export type Town = { name: string; lat: number; lon: number; population: number }
let towns: { text: string; list: Town[] } | undefined
// The places file's cities (src/air/places.mjs), read once per text; the
// cockpit's feed hands it over when it draws.
export function noteTowns(text: string): readonly Town[] {
  if (towns?.text === text) return towns.list
  const raw = JSON.parse(text) as { cities?: unknown }
  const list: Town[] = []
  for (const row of Array.isArray(raw.cities) ? (raw.cities as unknown[]) : []) {
    if (!Array.isArray(row)) continue
    const [name, , , lat, lon, population] = row as [unknown, unknown, unknown, unknown, unknown, unknown]
    if (typeof name === "string" && typeof lat === "number" && typeof lon === "number" && typeof population === "number") list.push({ name, lat, lon, population })
  }
  towns = { text, list }
  return list
}
export const heldTowns = (): readonly Town[] => towns?.list ?? []
// A town's lit area, km from its middle to its edge, by its people. Natural
// Earth counts a city's whole urban area (New York 19 million), so the
// biggest spread 50 to 60 km, as their suburbs do.
export const townKm = (population: number): number => clamp(0.45 * Math.sqrt(population / 1000), 1, 60)

// ---------- the ground's height: NOAA's ETOPO 2022 ----------

// scenes/air-elevation/ (src/air/elevation.mjs): the land's height at 5
// arc-minutes, each cell the highest of the one-minute cells in it, in steps
// of 40 m, in tiles of 10 degrees named by their south-west corner; an index
// lists the tiles there are, so the sea's are never asked for.
export const ELEVATION_INDEX = "air-elevation/index.txt"
export const elevationFile = (name: string): string => `air-elevation/${name}.txt`
const TILE_CELLS = 120
const CELLS_PER_DEGREE = 12
const STEP_M = 40
// How far round the plane the ground's height is read, degrees: past where
// the ridgelines are drawn, and at most two tiles each way.
const TERRAIN_DEGREES = 2.8

let elevationNames: ReadonlySet<string> | undefined
const elevationTiles = new Map<string, Uint8Array>()
// tiles that could not be read, not asked for again this session
const unreadable = new Set<string>()

// A tile's text as its 120 by 120 heights in steps, north row first: each
// symbol (from #) a change of -20 to 20 steps from the cell before (0 to 40),
// a run of 2 to 26 the same as the one before (41 to 65), a run of 1 to 25 sea
// cells (66 to 90), or 91 and two base-92 digits for any other height.
export function decodeTile(text: string): Uint8Array {
  const cells = new Uint8Array(TILE_CELLS * TILE_CELLS)
  let at = 0
  let previous = 0
  for (let index = 0; index < text.length && at < cells.length; index++) {
    const symbol = text.charCodeAt(index) - 35
    if (symbol <= 40) {
      previous = clamp(previous + symbol - 20, 0, 255)
      cells[at++] = previous
    } else if (symbol <= 65) {
      for (let run = symbol - 39; run > 0 && at < cells.length; run--) cells[at++] = previous
    } else if (symbol <= 90) {
      at += symbol - 65
      previous = 0
    } else {
      previous = clamp((text.charCodeAt(index + 1) - 35) * 92 + (text.charCodeAt(index + 2) - 35), 0, 255)
      index += 2
      cells[at++] = previous
    }
  }
  return cells
}

// The tile a place is in, by its south-west corner ("N40W110").
export function elevationTileName(lat: number, lon: number): string {
  const south = clamp(Math.floor(lat / 10) * 10, -90, 80)
  const west = ((Math.floor((lon + 180) / 10) * 10 + 360) % 360) - 180
  return `${south < 0 ? "S" : "N"}${String(Math.abs(south)).padStart(2, "0")}${west < 0 ? "W" : "E"}${String(Math.abs(west)).padStart(3, "0")}`
}
// The tiles within TERRAIN_DEGREES of a place: one to four, never more.
export function tilesNear(at: LatLon): string[] {
  const reachLon = Math.min(TERRAIN_DEGREES / Math.max(0.2, Math.cos(at.lat * RAD)), 4.9)
  const names = new Set<string>()
  for (const lat of [at.lat - TERRAIN_DEGREES, at.lat + TERRAIN_DEGREES]) for (const lon of [at.lon - reachLon, at.lon + reachLon]) names.add(elevationTileName(clamp(lat, -89.99, 89.99), lon))
  return [...names]
}

// Reads the index once, then the tiles near a place not held yet, keeping a
// few; returns the tiles read. The cockpit's feed calls it as it draws.
export async function noteElevation(file: (name: string) => Promise<string>, at: LatLon): Promise<string[]> {
  if (elevationNames === undefined) {
    try {
      elevationNames = new Set((await file(ELEVATION_INDEX)).split("\n")[1]?.split(",").filter(name => name !== "") ?? [])
    } catch {
      elevationNames = new Set()
    }
  }
  const wanted = tilesNear(at).filter(name => elevationNames?.has(name) === true && !unreadable.has(name))
  const read: string[] = []
  for (const name of wanted) {
    if (elevationTiles.has(name)) continue
    try {
      elevationTiles.set(name, decodeTile(await file(elevationFile(name))))
      read.push(name)
    } catch {
      // a tile that cannot be read is flat, and not asked for again
      unreadable.add(name)
    }
  }
  for (const name of [...elevationTiles.keys()]) if (elevationTiles.size > 8 && !wanted.includes(name)) elevationTiles.delete(name)
  return read
}
// Forgets the index and the tiles read, for tests.
export function forgetElevation(): void {
  elevationNames = undefined
  elevationTiles.clear()
  unreadable.clear()
}
const hasElevation = () => elevationTiles.size > 0

// A cell's height in metres by its row (from 90 N) and column (from 180 W).
function cellAt(row: number, column: number): number {
  const r = clamp(row, 0, 180 * CELLS_PER_DEGREE - 1)
  const c = ((column % (360 * CELLS_PER_DEGREE)) + 360 * CELLS_PER_DEGREE) % (360 * CELLS_PER_DEGREE)
  const south = 90 - (Math.floor(r / TILE_CELLS) + 1) * 10
  const west = -180 + Math.floor(c / TILE_CELLS) * 10
  const tile = elevationTiles.get(elevationTileName(south + 5, west + 5))
  return tile === undefined ? 0 : (tile[(r % TILE_CELLS) * TILE_CELLS + (c % TILE_CELLS)] ?? 0) * STEP_M
}
// The height of the cell a place is in, metres: the highest ground in it.
export const cellHeightAt = (lat: number, lon: number): number => cellAt(Math.floor((90 - lat) * CELLS_PER_DEGREE), Math.floor((lon + 180) * CELLS_PER_DEGREE))
// The ground's height at a place, metres, between the four nearest cells'
// middles; 0 over the sea and where no tile near the plane is held.
export function heightAt(lat: number, lon: number): number {
  const row = (90 - lat) * CELLS_PER_DEGREE - 0.5
  const column = (lon + 180) * CELLS_PER_DEGREE - 0.5
  const r = Math.floor(row)
  const c = Math.floor(column)
  const down = row - r
  const right = column - c
  const top = cellAt(r, c) * (1 - right) + cellAt(r, c + 1) * right
  const bottom = cellAt(r + 1, c) * (1 - right) + cellAt(r + 1, c + 1) * right
  return top * (1 - down) + bottom * down
}

// What the cockpit reads from scenes/ as it draws: the towns, and the ground's
// height near the plane.
export async function readCockpitFiles(data: AirData, context: Pick<FeedContext, "file" | "now" | "place">): Promise<void> {
  await context.file(TOWNS_FILE).then(noteTowns, () => undefined)
  const air = airWorldOf(await context.file(AIR_DATA_FILE))
  const plane = shownFlight(data, air, context.place, context.now).plane
  if (plane !== undefined) await noteElevation(context.file, predict(plane, context.now))
}

// ---------- the feed's load ----------

// What the cockpit's drawing has besides the flight: the weather, and how
// fast the speed on its tape changed since the last load (knots a second).
export type CockpitData = AirData & { weather?: AirWeather; trend?: number }

export async function loadCockpit(get: Get, context: Pick<FeedContext, "place" | "now" | "settings" | "file" | "previous">): Promise<CockpitData> {
  const data = await loadAir(get, "cockpit", context)
  const { now } = context
  const air = airWorldOf(await context.file(AIR_DATA_FILE))
  const plane = shownFlight(data, air, context.place, now).plane
  if (plane === undefined) return data
  const weather = await weatherNear(get, predict(plane, now), now)
  const before = (context.previous as CockpitData | undefined)?.plane
  let trend: number | undefined
  const gap = before === undefined ? 0 : plane.at - before.at
  if (before !== undefined && before.hex === plane.hex && data.status === "live" && gap >= 20_000 && gap <= 200_000 && (before.ias === undefined) === (plane.ias === undefined)) {
    trend = clamp(((plane.ias ?? plane.speed) - (before.ias ?? before.speed)) / (gap / 1000), -4, 4)
  }
  return { ...data, ...(weather === undefined ? {} : { weather }), ...(trend === undefined ? {} : { trend }) }
}

// ---------- the drawing ----------

const KEYS = 4
const FOCAL = 800 / Math.tan(37 * RAD)
// The app drops a backdrop past 131,072 characters once it spells the markup
// out; the drawing thins its detail until it is well under that.
const BUDGET = 112_000
export const rewrittenLength = (svg: string): number =>
  svg.replace(/<([a-zA-Z]+)([^<>]*?)\/>/g, "<$1$2></$1>").replace(/#([0-9a-fA-F]{6})\b/g, (_, hex: string) => `rgb(${parseInt(hex.slice(0, 2), 16)}, ${parseInt(hex.slice(2, 4), 16)}, ${parseInt(hex.slice(4, 6), 16)})`).length

// One moment of the drawing's animation: where the plane is, and its camera.
type Key = { fix: Fix; camera: Camera; east: number; north: number }
const percent = (key: number) => whole((key / (KEYS - 1)) * 100)

// What the drawing knows about the moment, shared by its parts.
type Scene = {
  now: number
  plane: Plane
  route?: Route
  first: Fix
  keys: Key[]
  camera: Camera
  seconds: number
  pitch: number
  roll: number
  crab: number
  climb: number
  light: Light
  sunAltitude: number
  sunAzimuth: number
  night: number
  layers: CloudLayer[]
  inside?: CloudLayer
  weather?: AirWeather
  precipitation?: "rain" | "snow"
  visibilityKm: number
  temperature: number
  airspeed?: { knots: number; from: "TAS" | "Mach" | "IAS" }
  wind?: { from: number; speed: number }
  forecastWind?: { from: number; speed: number }
  horizonKm: number
  // how fast the speed on the tape changes, knots a second
  trend?: number
  // the ground's height under the plane, metres
  ground: number
  detail: number
}

// The view from the flight deck and its instruments, all in the gutters: the
// primary flight display and a small navigation display on the left; on the
// right the windscreen's frame, banking with the plane, over a card of the
// flight and what is outside. Under the chat there is only the flight deck's
// dark.
export function renderCockpit(data: AirData, air: AirWorld, context: Context): string {
  let svg = ""
  for (const detail of [1, 0.75, 0.55, 0.4]) {
    svg = drawCockpit(data, air, context, detail)
    if (rewrittenLength(svg) < BUDGET) break
  }
  return svg
}

function drawCockpit(data: AirData, air: AirWorld, context: Context, detail: number): string {
  const { now } = context
  const shown = shownFlight(data, air, context.place, now)
  const plane = shown.plane
  if (plane === undefined) return emptyMap(context.look, "No flight to show near here.")
  const weather = (data as CockpitData).weather
  const seconds = spanOf(data, now) / 1000
  const times = Array.from({ length: KEYS }, (_, index) => now + (seconds * 1000 * index) / (KEYS - 1))
  const fixes = times.map(ms => predict(plane, ms))
  const first = fixes[0] ?? predict(plane, now)
  const crab = plane.heading === undefined ? 0 : angleDiff(plane.heading, plane.track)
  const climb = first.isGround ? 0 : Math.atan2(plane.rate, Math.max(60, first.speed) * 101.27) / RAD
  const pitch = first.isGround ? 0 : clamp(climb + 2.5, -6, 15)
  const roll = clamp(plane.roll ?? Math.atan((first.speed * 0.5144 * plane.turn * RAD) / 9.81) / RAD, -35, 35)
  const keys: Key[] = fixes.map(fix => {
    const height = Math.max(0.004, kmOfFeet(fix.altitude))
    const [east, north] = localKm(first, fix)
    return { fix, east, north, camera: { heading: fix.track + crab, pitch, height, focal: FOCAL, near: Math.max(0.15, height * 1.4) } }
  })
  const camera = keys[0]?.camera ?? { heading: 0, pitch: 0, height: 1, focal: FOCAL, near: 1 }
  const [sunAltitude, sunAzimuth] = sunAt(now, first)
  const light = lightOf(sunAltitude)
  const layers = weather === undefined ? [] : cloudLayers(weather)
  const inside = layers.find(layer => layerView(layer, first.altitude) === "inside")
  const precipitation = weather === undefined ? undefined : precipitationAt(weather, layers, first.altitude)
  const temperature = airTemperature(weather, first.altitude)
  const airspeed = first.isGround ? undefined : trueAirspeed(plane, temperature)
  const wind = airspeed !== undefined && plane.heading !== undefined ? windOf(first.speed, first.track, airspeed.knots, plane.heading) : undefined
  const forecastWind = windAloft(weather, first.altitude)
  const scene: Scene = {
    now,
    plane,
    ...(shown.route === undefined ? {} : { route: shown.route }),
    first,
    keys,
    camera,
    seconds,
    pitch,
    roll,
    crab,
    climb,
    light,
    sunAltitude,
    sunAzimuth,
    night: light.lamps,
    layers,
    ...(inside === undefined ? {} : { inside }),
    ...(weather === undefined ? {} : { weather }),
    ...(precipitation === undefined ? {} : { precipitation }),
    visibilityKm: clamp((weather?.visibility ?? 40_000) / 1000, 0.2, 80),
    temperature,
    ...(airspeed === undefined ? {} : { airspeed }),
    ...(wind === undefined ? {} : { wind }),
    ...(forecastWind === undefined ? {} : { forecastWind }),
    horizonKm: Math.min(600, Math.sqrt(2 * EARTH_KM * camera.height + camera.height * camera.height)),
    ...((data as CockpitData).trend === undefined ? {} : { trend: (data as CockpitData).trend }),
    ground: heightAt(first.lat, first.lon),
    detail,
  }
  const world = outside(scene, air, shown.traffic)
  const deck = flightDeck(scene, air, shown.traffic)
  const card = outsideCard(data, scene, air, world.towns, world.isTerrain)
  // the windscreen over the card in the right gutter, one block
  const windscreen: Piece = { vw: SCREEN.vw, vh: SCREEN.vh, viewBox: `${-WINDSCREEN / 2} ${-WINDSCREEN_TALL / 2} ${WINDSCREEN} ${WINDSCREEN_TALL}`, body: world.svg }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${FONTS}${world.css}${deck.css}${REDUCED}</style><defs>${world.defs}${deck.defs}</defs><rect width="100%" height="100%" fill="#14171b"/>${stacked(SCREEN.x, SCREEN.width, [windscreen, card], 10)}${deck.svg}</svg>`
}

// ---------- out of the window ----------

type Part = { svg: string; css: string }
const none: Part = { svg: "", css: "" }

// The world in the windscreen, back to front: the sky and what is in it, the
// sea and the land to the horizon, the towns, the runways, haze over the
// distance, the cloud below, the planes in sight, the cloud above, rain or
// snow, and being inside cloud.
function outside(scene: Scene, air: AirWorld, traffic: readonly Plane[]): { svg: string; css: string; defs: string; towns: number; isTerrain: boolean } {
  const { camera, light, first, layers, inside } = scene
  const altitude = first.altitude
  const overhead = layers.filter(layer => layerView(layer, altitude) === "overhead")
  const underfoot = layers.filter(layer => layerView(layer, altitude) === "underfoot")
  // how much of the sky the cloud above hides: cirrus little, the rest fully
  const covered = overhead.reduce((most, layer) => Math.max(most, layer.band === "high" ? layer.cover * 0.3 : layer.cover), 0)
  const overcast = clamp((covered - 45) / 45, 0, 1)
  const isInsideThick = inside !== undefined && inside.cover >= 70
  const isSunHidden = isInsideThick || overhead.some(layer => layer.band !== "high" && layer.cover >= 85)
  const deckLayer = underfoot.filter(layer => layer.cover >= 50).pop()
  const isGroundHidden = isInsideThick || (deckLayer !== undefined && deckLayer.cover >= 85)

  // the sky's colours, greyed under overcast and paled by cirrus
  const highUp = clamp(altitude / 40000, 0, 1)
  let zenith = scene.sunAltitude > -2 ? mix(light.zenith, "#173a78", highUp * 0.55) : light.zenith
  let horizon = light.horizon
  let haze = light.haze
  // at twilight the sky toward the Sun glows and the sky away from it is the
  // blue-grey of the Earth's shadow under a pink band
  if (scene.sunAltitude > -8 && scene.sunAltitude < 8) {
    const away = clamp(-Math.cos(angleDiff(scene.sunAzimuth, camera.heading) * RAD), 0, 1) * clamp(1 - Math.abs(scene.sunAltitude) / 8, 0, 1)
    horizon = mix(horizon, mix(light.zenith, "#c49aa6", 0.55), away * 0.7)
    haze = mix(haze, mix(light.zenith, "#8c8fa8", 0.6), away * 0.65)
  }
  const grey = mix(light.cloud, light.shade, 0.5)
  if (overcast > 0) {
    zenith = mix(zenith, mix(grey, "#000000", 0.3), overcast)
    horizon = mix(horizon, light.cloud, overcast * 0.75)
    haze = mix(haze, mix(light.cloud, light.shade, 0.3), overcast * 0.6)
  }
  // under an overcast the cloud below is lit only by what comes through it
  const cloud = mix(light.cloud, grey, overcast * 0.55)
  const shade = mix(light.shade, grey, overcast * 0.3)
  const cirrus = overhead.find(layer => layer.band === "high")
  if (cirrus !== undefined && scene.sunAltitude > -4) zenith = mix(zenith, mix(light.cloud, light.zenith, 0.55), (cirrus.cover / 100) * 0.35)
  // the open sea from height is darker than the coast's water, and the haze
  // over it a little bluer than the sky's
  const sea = mix(light.sea, "#0e2238", 0.35 * (1 - scene.night))
  const groundHaze = mix(haze, sea, 0.28)

  const horizonY = (each: Camera) => {
    const dip = Math.acos(EARTH_KM / (EARTH_KM + each.height)) / RAD
    return each.focal * Math.tan((dip + each.pitch) * RAD)
  }
  const y0 = horizonY(camera)
  const horizons = scene.keys.map(key => horizonY(key.camera))
  const isHorizonMoving = Math.abs((horizons[KEYS - 1] ?? y0) - y0) > 0.4
  let css = `.ld{fill:${light.land};stroke:${mix(light.land, haze, 0.45)};stroke-width:1.2;stroke-linejoin:round}`
  if (isHorizonMoving) css += `@keyframes hz{${horizons.map((y, key) => `${percent(key)}%{transform:translate(0px,${fixed(y - y0)}px)}`).join("")}}.hz{animation:hz ${whole(scene.seconds)}s linear forwards}`
  const hz = isHorizonMoving ? ` class="hz"` : ""

  const sky = celestial(scene, y0, isSunHidden || overcast > 0.85, cirrus)
  const land = isGroundHidden ? { ...none, isMoving: false } : landPath(scene, air)
  css += land.css
  const seaPath = horizonPath(camera, camera.height, scene.horizonKm * 0.995)
  const rows = isGroundHidden || scene.night > 0.6 ? none : flowRows(scene, -camera.height, "gw", Math.round(16 * scene.detail), Math.round(22 * scene.detail), 3)
  const lit = isGroundHidden ? { ...none, count: 0 } : townLights(scene, air)
  const fields = isGroundHidden ? none : runways(scene, air)
  const glint = isGroundHidden || isSunHidden ? "" : seaGlint(scene, air)
  const isLit = light.lamps > 0.05
  // the mountains: above a thick deck only what rises out of it, else from
  // the ground, drawn over the haze with their own
  const isDeck = deckLayer !== undefined
  const mountains = isInsideThick ? none : ridgelines(scene, deckLayer === undefined ? 0 : kmOfFeet(deckLayer.top), deckLayer === undefined ? groundHaze : haze)
  const trim = mountains.svg === "" ? 1 : 0.8
  const hazeStops = hazeGradient(scene)
  // the cloud below, lowest first: a deck where it is thick, tops where it breaks
  let below = ""
  for (const layer of underfoot) {
    const drop = kmOfFeet(altitude - layer.top)
    if (layer.cover >= 50) below += deckOf(scene, drop, layer.cover, cloud, shade)
    const puffs = puffField(scene, layer, "tops", Math.round((layer.band === "high" ? 10 : 26) * scene.detail * trim * clamp(layer.cover / 60, 0.3, 1)), `b${layer.band[0]}`)
    below += puffs.svg
    css += puffs.css
    if (layer === deckLayer && layer.cover >= 85) {
      const lumps = flowRows(scene, -drop, "dw", Math.round(12 * scene.detail), Math.round(9 * scene.detail), 11)
      below += lumps.svg
      css += lumps.css
    }
  }
  const planes = isInsideThick ? none : trafficInSight(scene, traffic)
  // the cloud above, highest first so the nearest is drawn last
  let above = ""
  for (const layer of [...overhead].reverse()) {
    const kind = layer.band === "high" ? "cirrus" : "bases"
    const puffs = puffField(scene, layer, kind, Math.round((kind === "cirrus" ? 9 : 16) * scene.detail * trim * clamp(layer.cover / 60, 0.3, 1)), `a${layer.band[0]}`)
    above += puffs.svg
    css += puffs.css
    if (kind === "bases" && layer.cover >= 85 && layer === overhead[0]) {
      const lumps = flowRows(scene, kmOfFeet(layer.base - altitude), "cw", Math.round(10 * scene.detail), Math.round(8 * scene.detail), 17)
      above += lumps.svg
      css += lumps.css
    }
  }
  const falling = scene.precipitation === undefined ? none : streaks(scene, scene.precipitation)
  const fog = inside === undefined ? none : insideCloud(scene, inside)
  const glare = isSunHidden ? "" : sunGlare(scene)
  css += sky.css + rows.css + lit.css + fields.css + planes.css + falling.css + fog.css + mountains.css
  css +=
    `.cl{fill:${cloud};fill-opacity:.94}.cs2{fill:${shade};fill-opacity:.9}.cb{fill:${mix(shade, "#000000", 0.12)};fill-opacity:.85}.cm{fill:${mix(cloud, shade, 0.45)};fill-opacity:.8}.ci{fill:${mix(light.cloud, "#ffffff", 0.3)};fill-opacity:.32}` +
    `.gw path{stroke:${mix(haze, "#ffffff", 0.5)};stroke-opacity:.16}.dw path{stroke:${shade};stroke-opacity:.4}.cw path{stroke:${mix(shade, "#000000", 0.15)};stroke-opacity:.22}`
  // the windscreen's frame: WINDSCREEN units of the view round its middle
  const half = WINDSCREEN / 2
  const tall = WINDSCREEN_TALL / 2
  const pane = `x="${-half + 3}" y="${-tall + 3}" width="${WINDSCREEN - 6}" height="${WINDSCREEN_TALL - 6}" rx="24"`
  const view =
    `<clipPath id="ws"><rect ${pane}/></clipPath><g clip-path="url(#ws)"><g transform="rotate(${fixed(-scene.roll)})">` +
    `<rect x="-3000" y="-3000" width="6000" height="${fixed(3000 + y0 + 60)}" fill="url(#sk)"/>` +
    sky.svg +
    `<g${hz}><path d="${seaPath}" fill="url(#gd)"/></g>` +
    land.svg +
    `<g${hz}>${rows.svg}</g>` +
    (isLit ? "" : lit.svg + fields.svg) +
    glint +
    `<g${hz}><rect x="-3000" y="${fixed(y0 - 2)}" width="6000" height="${fixed(Math.max(10, 700 - y0))}" fill="url(#hg)"/><rect x="-3000" y="${fixed(y0 - 36)}" width="6000" height="72" fill="url(#hb)"/></g>` +
    // lamps are points far brighter than the ground round them, so they show
    // through haze that hides the ground; they fade by their own distance
    (isLit ? lit.svg + fields.svg : "") +
    (isDeck ? "" : mountains.svg) +
    below +
    (isDeck ? mountains.svg : "") +
    planes.svg +
    above +
    falling.svg +
    fog.svg +
    glare +
    `</g></g><rect ${pane} fill="none" stroke="#2c3138" stroke-width="7"/>`
  const defs =
    `<linearGradient id="sk" x1="0" x2="0" gradientUnits="userSpaceOnUse" y1="${fixed(y0 - 700)}" y2="${fixed(y0)}"><stop offset="0" stop-color="${zenith}"/><stop offset=".8" stop-color="${horizon}"/><stop offset="1" stop-color="${haze}"/></linearGradient>` +
    `<linearGradient id="gd" x1="0" x2="0" gradientUnits="userSpaceOnUse" y1="${fixed(y0)}" y2="${fixed(y0 + 650)}"><stop offset="0" stop-color="${mix(sea, haze, 0.15)}"/><stop offset="1" stop-color="${mix(sea, "#000000", 0.25)}"/></linearGradient>` +
    `<linearGradient id="hg" x1="0" x2="0" gradientUnits="userSpaceOnUse" y1="${fixed(y0)}" y2="700">${hazeStops.map(([offset, opacity]) => `<stop offset="${fixed(offset, 3)}" stop-color="${groundHaze}" stop-opacity="${fixed(opacity, 2)}"/>`).join("")}</linearGradient>` +
    `<linearGradient id="hb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${haze}" stop-opacity="0"/><stop offset=".5" stop-color="${haze}" stop-opacity=".55"/><stop offset="1" stop-color="${haze}" stop-opacity="0"/></linearGradient>` +
    `<radialGradient id="sg"><stop offset="0" stop-color="#fff4d6" stop-opacity=".9"/><stop offset=".12" stop-color="#ffe7b0" stop-opacity=".55"/><stop offset="1" stop-color="#ffe7b0" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="gv"><stop offset="0" stop-color="#fff6e2" stop-opacity=".6"/><stop offset=".35" stop-color="#fff1d6" stop-opacity=".18"/><stop offset="1" stop-color="#fff1d6" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="cg"><stop offset="0" stop-color="#ffb466" stop-opacity=".34"/><stop offset=".55" stop-color="#ff9a4a" stop-opacity=".12"/><stop offset="1" stop-color="#ff9a4a" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="tgg"><stop offset="0" stop-color="${mix(light.land, "#a29d94", 0.9)}" stop-opacity=".62"/><stop offset=".6" stop-color="${mix(light.land, "#a29d94", 0.8)}" stop-opacity=".36"/><stop offset="1" stop-color="${mix(light.land, "#a29d94", 0.7)}" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="gl"><stop offset="0" stop-color="#fffaf0" stop-opacity=".85"/><stop offset=".3" stop-color="#fff3d8" stop-opacity=".35"/><stop offset="1" stop-color="#fff3d8" stop-opacity="0"/></radialGradient>` +
    `<linearGradient id="ab" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${haze}" stop-opacity="0"/><stop offset=".14" stop-color="${haze}" stop-opacity=".2"/><stop offset=".86" stop-color="${haze}" stop-opacity=".2"/><stop offset="1" stop-color="${haze}" stop-opacity="0"/></linearGradient>`
  return { svg: view, css, defs, towns: lit.count, isTerrain: mountains.svg !== "" }
}

// The windscreen's frame in the right gutter, over the card: WINDSCREEN units
// of the view across, about 18 degrees either side of ahead, and as tall as
// the frame's shape in a 2200 by 1000 window.
const SCREEN: Panel = { x: 79, y: 9, width: 13, height: 34, vw: 186, vh: 221 }
const WINDSCREEN = 720
const WINDSCREEN_TALL = Math.round((WINDSCREEN * SCREEN.vh) / SCREEN.vw)

// The horizon where the Earth curves away at `reach` km, `drop` km below the
// camera, as the top edge of a fill to the bottom of the view: it bows,
// lower at the sides, as a sphere's edge does through a flat windscreen.
function horizonPath(camera: Camera, drop: number, reach: number): string {
  const points: Point2[] = []
  for (let angle = -60; angle <= 60; angle += 6) {
    const bearing = (camera.heading + angle) * RAD
    const east = Math.sin(bearing) * reach
    const north = Math.cos(bearing) * reach
    const spot = onScreen(camera, east, north, -(drop + (reach * reach) / (2 * EARTH_KM)))
    if (spot !== undefined) points.push([spot[0], spot[1]])
  }
  const [left] = points
  const right = points[points.length - 1]
  if (left === undefined || right === undefined) return "M-3000 0H3000V3000H-3000Z"
  return `M-3000 ${fixed(left[1])}L${points.map(([x, y]) => `${whole(x)} ${fixed(y)}`).join(" ")} 3000 ${fixed(right[1])}V3000H-3000Z`
}

// Haze over the ground: how much of the air between the plane and a point
// ahead hides it, by Koschmieder's law. The visibility a model or a weather
// report gives is the meteorological optical range, where contrast falls to
// 5%, so the air dims light by 3.0 / visibility a km; that air is the hazy
// kilometre or so nearest the ground, with a little clear air beyond. As
// gradient stops from the horizon (offset 0) down to the window's foot.
function hazeGradient(scene: Scene): [number, number][] {
  const { camera, horizonKm, visibilityKm } = scene
  const height = camera.height
  const layer = 1.0
  const y0 = (() => {
    const dip = Math.acos(EARTH_KM / (EARTH_KM + height)) / RAD
    return camera.focal * Math.tan((dip + camera.pitch) * RAD)
  })()
  const span = Math.max(1, 700 - y0)
  const stops: [number, number][] = []
  const distances = [1, 0.97, 0.9, 0.75, 0.6, 0.45, 0.32, 0.22, 0.15, 0.1, 0.065, 0.04, 0.025, 0.015, 0.008].map(share => share * horizonKm)
  for (const distance of distances) {
    const north = distance
    const spot = onScreen({ ...camera, heading: 0 }, 0, north, -(height + (north * north) / (2 * EARTH_KM)))
    if (spot === undefined) continue
    const slant = Math.hypot(distance, height)
    const hazy = height <= layer ? slant : (slant * layer) / height
    const opacity = 1 - Math.exp(-((3.0 * hazy) / visibilityKm + slant / 420))
    const offset = clamp((spot[1] - y0) / span, 0, 1)
    if (stops.length === 0 || offset > (stops[stops.length - 1]?.[0] ?? 0) + 0.002) stops.push([offset, clamp(opacity, 0, 0.88)])
  }
  if (stops.length === 0) return [[0, 0.8], [1, 0.2]]
  return stops
}

// The Sun with its bloom, the Moon, a halo in cirrus, and the stars.
function celestial(scene: Scene, y0: number, isHidden: boolean, cirrus: CloudLayer | undefined): Part {
  const { camera, sunAltitude, sunAzimuth, now, first } = scene
  let svg = ""
  const sky = (altitude: number, azimuth: number): [number, number] | undefined => {
    const up = Math.sin(altitude * RAD)
    const flat = Math.cos(altitude * RAD)
    const spot = onScreen({ ...camera, near: 0.01 }, flat * Math.sin(azimuth * RAD) * 1000, flat * Math.cos(azimuth * RAD) * 1000, up * 1000)
    return spot === undefined || Math.abs(spot[0]) > 1400 || spot[1] < -1000 ? undefined : [spot[0], spot[1]]
  }
  // stars at night, three brightnesses, thinner toward the haze
  if (sunAltitude < -8 && !isHidden && scene.inside === undefined) {
    const seed = Math.round(camera.heading / 10)
    const paths = ["", "", ""]
    for (let index = 0; index < Math.round(150 * scene.detail); index++) {
      const x = -1100 + noise(index, seed, 1) * 2200
      const y = y0 - 10 - Math.pow(noise(index, seed, 2), 0.8) * 700
      const bright = Math.min(2, Math.floor(noise(index, seed, 4) * 3))
      paths[bright] += `M${whole(x)} ${whole(y)}h0`
    }
    svg += paths.map((d, index) => (d === "" ? "" : `<path d="${d}" class="st" stroke-opacity="${[0.35, 0.6, 0.9][index]}" stroke-width="${[1.4, 1.9, 2.5][index]}" vector-effect="non-scaling-stroke"/>`)).join("")
  }
  if (!isHidden && sunAltitude > -1) {
    const spot = sky(sunAltitude, sunAzimuth)
    if (spot !== undefined) {
      svg += `<circle cx="${whole(spot[0])}" cy="${whole(spot[1])}" r="160" fill="url(#sg)"/><circle cx="${whole(spot[0])}" cy="${whole(spot[1])}" r="17" fill="#fff8e6"/>`
      // the 22 degree halo that thin cirrus throws round the Sun
      if (cirrus !== undefined && cirrus.cover >= 30) svg += `<circle cx="${whole(spot[0])}" cy="${whole(spot[1])}" r="${whole(FOCAL * Math.tan(22 * RAD))}" fill="none" stroke="#fff6e4" stroke-opacity="${fixed(0.08 + (cirrus.cover / 100) * 0.14, 2)}" stroke-width="16"/>`
    }
  }
  const moon = moonAt(now, first)
  if (!isHidden && moon.altitude > -1 && sunAltitude < 6) {
    const spot = sky(moon.altitude, moon.azimuth)
    if (spot !== undefined) svg += moonShape(spot[0], spot[1], 15, moon.lit, moon.isWaxing)
  }
  return { svg, css: ".st{fill:none;stroke:#e8eefc;stroke-linecap:round}" }
}

// The Moon as a disc lit on one side, the dark part faint.
function moonShape(x: number, y: number, radius: number, lit: number, isWaxing: boolean): string {
  const side = isWaxing ? 1 : -1
  const bulge = (1 - 2 * lit) * radius
  const top = `${fixed(x)} ${fixed(y - radius)}`
  const bottom = `${fixed(x)} ${fixed(y + radius)}`
  const litPath = `M${top}A${radius} ${radius} 0 0 ${side === 1 ? 1 : 0} ${bottom}A${fixed(Math.abs(bulge))} ${radius} 0 0 ${(bulge > 0) === (side === 1) ? 0 : 1} ${top}Z`
  return `<circle cx="${fixed(x)}" cy="${fixed(y)}" r="${radius}" fill="#3a4152" fill-opacity=".55"/><path d="${litPath}" fill="#f1eee4"/>`
}

// The land in view at each moment, Natural Earth's outlines on the curved
// ground, the same points throughout so the outline slides under the plane.
function landPath(scene: Scene, air: AirWorld): Part & { isMoving: boolean } {
  const { keys, first, camera } = scene
  const horizonKm = (each: Camera) => Math.min(600, Math.sqrt(2 * EARTH_KM * each.height + each.height * each.height))
  const horizonY = (each: Camera) => each.focal * Math.tan((Math.acos(EARTH_KM / (EARTH_KM + each.height)) / RAD + each.pitch) * RAD)
  const reach = horizonKm(camera) + 60
  const rings: Point2[][][] = []
  for (const ring of air.land) {
    const center = { lat: (ring.south + ring.north) / 2, lon: (ring.west + ring.east) / 2 }
    if (distanceKm(first, center) - distanceKm(center, { lat: ring.north, lon: ring.east }) > reach + 100) continue
    const base: Point2[] = []
    for (let at = 0; at + 1 < ring.points.length; at += 2) base.push(localKm(first, { lon: ring.points[at] ?? 0, lat: ring.points[at + 1] ?? 0 }))
    const frames: Point2[][] = keys.map(key => clipToView(base.map(([x, y]): Point2 => [x - key.east, y - key.north]), key.camera, horizonKm(key.camera)))
    if (frames.every(frame => frame.length < 3)) continue
    rings.push(frames)
  }
  const perimeters = rings.map(frames => Math.max(...frames.map(frame => (frame.length < 3 ? 0 : perimeterOf(frame)))))
  const total = perimeters.reduce((sum, each) => sum + each, 0) || 1
  const budget = Math.round((hasElevation() ? 300 : 380) * scene.detail)
  const paths: string[] = Array.from({ length: KEYS }, () => "")
  rings.forEach((frames, index) => {
    const count = clamp(Math.round((budget * (perimeters[index] ?? 0)) / total), 5, 220)
    const present = frames.findIndex(frame => frame.length >= 3)
    const anchor = frames[present]?.[0] ?? [0, 0]
    const sampled = frames.map(frame => (frame.length >= 3 ? resample(frame, count, anchor) : undefined))
    // a ring that leaves the view slides out under the plane; one that comes
    // into it rises from the horizon
    for (let key = 0; key < KEYS; key++) {
      const each = keys[key]?.camera ?? camera
      const points = sampled[key]
      let screen: Point2[]
      if (points !== undefined) {
        screen = points.map(([east, north]) => {
          const spot = onScreen(each, east, north, groundUp(each, east, north))
          return spot === undefined ? [0, 3000] : [spot[0], spot[1]]
        })
      } else {
        const nearest = sampled.findIndex(sample => sample !== undefined)
        const isEarlier = key < nearest
        const other = sampled[isEarlier ? nearest : ([...sampled.keys()].filter(at => sampled[at] !== undefined).pop() ?? 0)] ?? []
        screen = other.map(([east, north]) => {
          const spot = onScreen(each, east, north, groundUp(each, east, north))
          return isEarlier ? [spot?.[0] ?? 0, horizonY(each)] : [spot?.[0] ?? 0, 3000]
        })
      }
      paths[key] += pathOf(screen, true)
    }
  })
  const isMoving = paths.some(each => each !== paths[0])
  const css = isMoving && (paths[0] ?? "") !== "" ? `@keyframes lm{${paths.map((each, key) => `${percent(key)}%{d:path("${each}")}`).join("")}}.lm{animation:lm ${whole(scene.seconds)}s linear forwards}` : ""
  return { svg: (paths[0] ?? "") === "" ? "" : `<path class="ld${isMoving ? " lm" : ""}" d="${paths[0] ?? ""}"/>`, css, isMoving }
}

// Rows of marks on a surface, lying across the line of flight, that come
// toward the plane at its true ground speed and drift sideways with its crab:
// each row is born at the far edge, faint, and leaves under the window's
// foot, every row a fixed step behind the one before, so the flow never ends.
// The surface is `rise` km above the camera (below it when negative): the
// ground, a deck of cloud, or an overcast's base.
function flowRows(scene: Scene, rise: number, name: string, count: number, marks: number, seed: number): Part {
  const { camera, first, crab } = scene
  const speed = first.speed
  if (speed < 30 || count < 3 || Math.abs(rise) < 0.02) return none
  const kmPerSecond = (speed * KM_PER_NM) / 3600
  const sinPitch = Math.sin(camera.pitch * RAD)
  const cosPitch = Math.cos(camera.pitch * RAD)
  const project = (depth: number): { y: number; scale: number } | undefined => {
    const up = rise - (depth * depth) / (2 * EARTH_KM)
    const forward = depth * cosPitch + up * sinPitch
    const lifted = -depth * sinPitch + up * cosPitch
    return forward <= 0.05 ? undefined : { y: (-camera.focal * lifted) / forward, scale: camera.focal / forward }
  }
  const isAbove = rise > 0
  let near = 0.15
  for (; near < 300; near *= 1.06) {
    const spot = project(near)
    if (spot !== undefined && (isAbove ? spot.y >= -560 : spot.y <= 560)) break
  }
  const far = Math.min(Math.sqrt(2 * EARTH_KM * Math.abs(rise)) * 0.85, near * 10 + 8, 160)
  if (far <= near * 1.5) return none
  const spacing = (far - near) / count
  const along = kmPerSecond * Math.max(0.2, Math.cos(crab * RAD))
  const step = spacing / along
  const life = step * count
  const drift = kmPerSecond * Math.sin(-crab * RAD)
  // the place in its life at depth `depth`, and the row's transform there
  const at = (depth: number) => {
    const share = (far - depth) / (far - near)
    const spot = project(depth) ?? { y: 0, scale: 0 }
    const next = project(depth + 0.05) ?? spot
    const thick = Math.abs((next.y - spot.y) / 0.05) * 0.1
    const shift = (drift * life * share) / 0.1
    return { share, transform: `translate(0px,${fixed(spot.y)}px) scale(${fixed(spot.scale * 0.1, 4)},${fixed(Math.max(0.002, thick), 4)}) translate(${fixed(shift)}px,0px)`, attribute: `translate(0 ${fixed(spot.y)}) scale(${fixed(spot.scale * 0.1, 4)} ${fixed(Math.max(0.002, thick), 4)}) translate(${fixed(shift)} 0)`, opacity: clamp(share / 0.18, 0, 1) }
  }
  // depths from far to near, closer together near, where things change fastest
  let frames = ""
  const samples = 14
  for (let index = 0; index <= samples; index++) {
    const depth = far * (near / far) ** (index / samples)
    const each = at(index === samples ? near : depth)
    frames += `${fixed(each.share * 100, 2)}%{transform:${each.transform};opacity:${fixed(each.opacity, 2)}}`
  }
  let svg = ""
  let css = `@keyframes ${name}{${frames}}.${name}{animation:${name} ${fixed(life, 1)}s linear infinite}`
  for (let row = 0; row < count; row++) {
    let d = ""
    // spread over what the window sees of a row near the plane, a little
    // more toward the middle, where the far rows are
    for (let mark = 0; mark < marks; mark++) {
      const side = noise(row, mark, seed) < 0.5 ? -1 : 1
      const across = side * near * 3 * noise(row, mark, seed + 1) ** 1.3
      const length = 1.5 + noise(row, mark, seed + 2) * 3.5
      d += `M${whole((across / 0.1) - length / 2)} 0h${whole(length)}`
    }
    const each = at(far - (far - near) * (row / count))
    css += `.${name}${row}{animation-delay:-${fixed(row * step, 1)}s}`
    svg += `<g class="${name} ${name}${row}" transform="${each.attribute}" opacity="${fixed(each.opacity, 2)}"><path d="${d}" stroke-width="1.8"/></g>`
  }
  return { svg, css }
}

// A group fixed to a spot on the ground. What is in it is projected exactly
// at the first moment it shows, in screen units round the spot, and from
// there the group moves with the spot and grows as it nears (by how much
// nearer it is). Hidden where the spot is out of sight or too near for that
// to hold.
type Project = (east: number, north: number) => Point2 | undefined
function groundGroup(scene: Scene, east: number, north: number, reachKm: number, name: string, body: (project: Project) => string, fade: (distance: number) => number, lift = 0): Part | undefined {
  const places = scene.keys.map(key => {
    const camera = key.camera
    const e = east - key.east
    const n = north - key.north
    const depth = e * Math.sin(camera.heading * RAD) + n * Math.cos(camera.heading * RAD)
    if (depth < Math.max(camera.near * 1.5, reachKm * 1.2)) return undefined
    const center = onScreen(camera, e, n, groundUp(camera, e, n) + lift)
    if (center === undefined || Math.abs(center[0]) > 2400 || center[1] > 1400) return undefined
    return { key, x: center[0], y: center[1], forward: center[2], opacity: fade(Math.hypot(e, n)) }
  })
  const reference = places.find(place => place !== undefined && place.opacity > 0.01)
  if (reference === undefined) return undefined
  const { key, x, y } = reference
  const project: Project = (dx, dy) => {
    const e = east + dx - key.east
    const n = north + dy - key.north
    const spot = onScreen(key.camera, e, n, groundUp(key.camera, e, n) + lift)
    return spot === undefined ? undefined : [spot[0] - x, spot[1] - y]
  }
  const inside = body(project)
  if (inside === "") return undefined
  // a moment it is hidden keeps the nearest shown place, faded out
  const filled = places.map((place, index) => place ?? { ...(places.slice(0, index).reverse().find(other => other !== undefined) ?? reference), opacity: 0 })
  const form = (place: { x: number; y: number; forward: number }, isCss: boolean) => {
    const scale = fixed(clamp(reference.forward / place.forward, 0.2, 6), 3)
    return isCss ? `translate(${fixed(place.x)}px,${fixed(place.y)}px) scale(${scale})` : `translate(${fixed(place.x)} ${fixed(place.y)}) scale(${scale})`
  }
  const start = filled[0] ?? reference
  const isMoving = filled.some(place => form(place, true) !== form(start, true) || Math.abs(place.opacity - start.opacity) > 0.01)
  const css = isMoving ? `@keyframes ${name}{${filled.map((place, at) => `${percent(at)}%{transform:${form(place, true)};opacity:${fixed(place.opacity, 2)}}`).join("")}}.${name}{animation:${name} ${whole(scene.seconds)}s linear forwards}` : ""
  return { svg: `<g${isMoving ? ` class="${name}"` : ""} transform="${form(start, false)}" opacity="${fixed(start.opacity, 2)}">${inside}</g>`, css }
}
// A circle on the ground, `radius` km round a spot, as the outline its
// perspective makes, in screen units.
function groundRing(project: Project, cx: number, cy: number, radius: number): string {
  const points: Point2[] = []
  for (let side = 0; side < 12; side++) {
    const spot = project(cx + Math.cos((side * Math.PI) / 6) * radius, cy + Math.sin((side * Math.PI) / 6) * radius)
    if (spot !== undefined) points.push(spot)
  }
  return points.length < 3 ? "" : `M${points.map(([px, py]) => `${fixed(px)} ${fixed(py)}`).join(" ")}Z`
}

// The towns below: Natural Earth's places, sized by their people, with the
// towns OurAirports' airports serve where no place is listed; lights at
// night (a glow, and lamps thickest in the middle), faint grey patches by day.
function townLights(scene: Scene, air: AirWorld): Part & { count: number } {
  const { first, camera, light } = scene
  const reach = Math.min(scene.horizonKm + 40, 420)
  const heading = camera.heading
  type Spot = { name: string; east: number; north: number; population: number; km: number }
  const spots: Spot[] = []
  const consider = (name: string, lat: number, lon: number, population: number) => {
    if (Math.abs(lat - first.lat) > 5) return
    const km = distanceKm(first, { lat, lon })
    if (km > reach + townKm(population)) return
    const [east, north] = localKm(first, { lat, lon })
    const depth = east * Math.sin(heading * RAD) + north * Math.cos(heading * RAD)
    if (depth < -townKm(population)) return
    spots.push({ name, east, north, population, km })
  }
  for (const town of heldTowns()) consider(town.name, town.lat, town.lon, town.population)
  for (const airport of air.airports) {
    if (Math.abs(airport.lat - first.lat) > 5) continue
    const isNamed = spots.some(spot => distanceKm({ lat: airport.lat, lon: airport.lon }, travelBack(first, spot)) < townKm(spot.population) * 0.6 + 3)
    if (!isNamed) consider(airport.city || airport.name, airport.lat, airport.lon, airport.isLarge ? 60_000 : 20_000)
  }
  const most = Math.round(24 * scene.detail)
  const chosen = spots.sort((a, b) => Math.sqrt(b.population) / Math.max(8, b.km) - Math.sqrt(a.population) / Math.max(8, a.km)).slice(0, most)
  const lamps = light.lamps
  let svg = ""
  let css = ""
  let split = 0
  chosen.forEach((spot, index) => {
    const radius = townKm(spot.population)
    // a big city near the plane in parts, each moved as its own place, as
    // one would stretch wrongly where it spans much of the view: seven, or
    // nineteen for a metropolis
    const isSplit = radius > 5 && spot.km < radius * 5 && split < 3
    const isWide = isSplit && radius > 20
    if (isSplit) split++
    const ring = (count: number, out: number, turn: number): Point2[] => Array.from({ length: count }, (_, part): Point2 => [Math.cos(((part + turn) * 2 * Math.PI) / count) * radius * out, Math.sin(((part + turn) * 2 * Math.PI) / count) * radius * out])
    const centers: Point2[] = isWide ? [[0, 0], ...ring(6, 0.36, 0), ...ring(12, 0.74, 0.5)] : isSplit ? [[0, 0], ...ring(6, 0.62, 0)] : [[0, 0]]
    const partRadius = isWide ? radius * 0.26 : isSplit ? radius * 0.45 : radius
    // the lamps, thickest in the middle, each with the part nearest it
    const lampsOf: Point2[][] = centers.map(() => [])
    const isWarm: boolean[][] = centers.map(() => [])
    {
      // the same places by day are the grain of streets and roofs, fewer
      const dots = clamp(Math.round((Math.sqrt(spot.population) / (lamps > 0.05 ? 18 : 40)) * scene.detail), 4, isWide ? 420 : isSplit ? 160 : 60)
      for (let dot = 0; dot < dots; dot++) {
        const angle = noise(index, dot, 31) * 2 * Math.PI
        const out = radius * noise(index, dot, 32) ** 0.95
        const x = Math.cos(angle) * out
        const y = Math.sin(angle) * out
        let part = 0
        centers.forEach(([cx, cy], at) => {
          const [bx, by] = centers[part] ?? [0, 0]
          if (Math.hypot(x - cx, y - cy) < Math.hypot(x - bx, y - by)) part = at
        })
        lampsOf[part]?.push([x, y])
        isWarm[part]?.push(noise(index, dot, 33) < 0.7)
      }
    }
    centers.forEach(([cx, cy], part) => {
      const group = groundGroup(scene, spot.east + cx, spot.north + cy, partRadius, `tn${index}p${part}`, project => {
        const outline = groundRing(project, 0, 0, partRadius * (lamps > 0.05 ? 1.5 : 1))
        if (outline === "") return ""
        let warm = ""
        let white = ""
        ;(lampsOf[part] ?? []).forEach(([x, y], at) => {
          const spot = project(x - cx, y - cy)
          if (spot === undefined) return
          const mark = `M${fixed(spot[0])} ${fixed(spot[1])}h0`
          if (isWarm[part]?.[at] === true) warm += mark
          else white += mark
        })
        if (lamps <= 0.05) return `<path d="${outline}" fill="url(#tgg)"/>${warm + white === "" ? "" : `<path d="${warm + white}" class="tk"/>`}`
        return `<path d="${outline}" fill="url(#cg)"/>${warm === "" ? "" : `<path d="${warm}" class="lo"/>`}${white === "" ? "" : `<path d="${white}" class="lw"/>`}`
      }, distance => clamp(1.15 - distance / (reach + 20), 0, 1), heightAt(...latLonOf(first, spot.east + cx, spot.north + cy)) / 1000)
      if (group === undefined) return
      svg += group.svg
      css += group.css
    })
  })
  css += `.tk{fill:none;stroke:${mix(light.land, "#4f4c48", 0.8)};stroke-opacity:.45;stroke-width:1.6;stroke-linecap:round;vector-effect:non-scaling-stroke}.lo{fill:none;stroke:#ffbf75;stroke-width:2.4;stroke-linecap:round;vector-effect:non-scaling-stroke;stroke-opacity:${fixed(0.55 + lamps * 0.4, 2)}}.lw{fill:none;stroke:#fff2d6;stroke-width:1.9;stroke-linecap:round;vector-effect:non-scaling-stroke;stroke-opacity:${fixed(0.5 + lamps * 0.4, 2)}}`
  return { svg: lamps > 0.05 ? `<g opacity="${fixed(clamp(lamps * 1.2, 0, 1), 2)}">${svg}</g>` : svg, css, count: chosen.length }
}
// A spot east and north of the first fix, back as a place.
function travelBack(origin: LatLon, spot: { east: number; north: number }): LatLon {
  return { lat: origin.lat + spot.north / (RAD * EARTH_KM), lon: origin.lon + spot.east / (RAD * EARTH_KM * Math.cos(origin.lat * RAD)) }
}
const latLonOf = (origin: LatLon, east: number, north: number): [number, number] => {
  const place = travelBack(origin, { east, north })
  return [place.lat, place.lon]
}

// The runways within 80 km: grey strips by day; at night their edge lights,
// the green threshold bars, and the approach lights reaching 900 m out.
function runways(scene: Scene, air: AirWorld): Part {
  const { first, light } = scene
  const near: { airport: Airport; km: number }[] = []
  for (const airport of air.airports) {
    if (airport.runways.length === 0 || Math.abs(airport.lat - first.lat) > 1) continue
    const km = distanceKm(first, airport)
    if (km > 80) continue
    near.push({ airport, km })
  }
  near.sort((a, b) => a.km - b.km)
  const isNight = light.lamps > 0.3
  let svg = ""
  let css = ""
  near.slice(0, Math.round(8 * scene.detail)).forEach(({ airport }, index) => {
    const [east, north] = localKm(first, airport)
    const extent = Math.max(0.5, ...airport.runways.flatMap(runway => [runway.a, runway.b].map(end => Math.hypot(...localKm(airport, end)))))
    const part = groundGroup(scene, east, north, extent, `rn${index}`, project => {
      let strips = ""
      let edges = ""
      let bars = ""
      let approach = ""
      const at = (x: number, y: number) => {
        const spot = project(x, y)
        return spot === undefined ? undefined : `${fixed(spot[0])} ${fixed(spot[1])}`
      }
      const line = (ax: number, ay: number, bx: number, by: number) => {
        const from = at(ax, ay)
        const to = at(bx, by)
        return from === undefined || to === undefined ? "" : `M${from}L${to}`
      }
      for (const runway of airport.runways) {
        const [ax, ay] = localKm(airport, runway.a)
        const [bx, by] = localKm(airport, runway.b)
        const length = Math.hypot(bx - ax, by - ay) || 1
        const ux = (bx - ax) / length
        const uy = (by - ay) / length
        const half = Math.max(0.02, (runway.width * 0.3048) / 2000)
        strips += line(ax, ay, bx, by)
        if (isNight) {
          for (const side of [-1, 1]) edges += line(ax + uy * half * side, ay - ux * half * side, bx + uy * half * side, by - ux * half * side)
          bars += line(ax + uy * half, ay - ux * half, ax - uy * half, ay + ux * half) + line(bx + uy * half, by - ux * half, bx - uy * half, by + ux * half)
          approach += line(ax, ay, ax - ux * 0.9, ay - uy * 0.9) + line(bx, by, bx + ux * 0.9, by + uy * 0.9)
          approach += line(ax - ux * 0.3 + uy * 0.12, ay - uy * 0.3 - ux * 0.12, ax - ux * 0.3 - uy * 0.12, ay - uy * 0.3 + ux * 0.12) + line(bx + ux * 0.3 + uy * 0.12, by + uy * 0.3 - ux * 0.12, bx + ux * 0.3 - uy * 0.12, by + uy * 0.3 + ux * 0.12)
        }
      }
      if (strips === "") return ""
      if (isNight) return `<path d="${edges}" class="re"/><path d="${approach}" class="ra"/><path d="${bars}" class="rt"/>`
      // the runway's width on screen, from the projection a runway's width across
      const across = project(0.045, 0)
      const width = across === undefined ? 1.2 : clamp(Math.hypot(across[0], across[1]) * 1.1, 1.2, 6)
      return `<path d="${groundRing(project, 0, 0, extent * 1.05)}" class="af"/><path d="${strips}" class="rw" stroke-width="${fixed(width)}"/>`
    }, distance => clamp(1.2 - distance / 80, 0, 1), kmOfFeet(airport.elevation))
    if (part === undefined) return
    svg += part.svg
    css += part.css
  })
  css += `.rw{fill:none;stroke:${mix(light.asphalt, "#1c1f23", 0.35)};stroke-linecap:butt}.af{fill:${mix(light.land, "#d6d8cf", 0.45)};fill-opacity:.4}.re{fill:none;stroke:#fff3cf;stroke-width:1.5;stroke-dasharray:0 4;stroke-linecap:round;vector-effect:non-scaling-stroke}.ra{fill:none;stroke:#fffbe8;stroke-width:1.8;stroke-dasharray:0 3;stroke-linecap:round;vector-effect:non-scaling-stroke}.rt{fill:none;stroke:#5dff8a;stroke-width:1.8;stroke-linecap:round;vector-effect:non-scaling-stroke}`
  return { svg, css }
}

// The mountains, from NOAA's ETOPO 2022: bands of the ground's height lying
// across the view at fixed places on the ground, from the farthest in sight to
// the nearest above the window's foot, each a curtain from the lowest ground
// along it (or a deck's top) up to its crest. Drawn far to near, each hides
// what is behind it; each is lit by how its slopes face the Sun, white above
// the freezing level, and hazed by its distance. Ground with less than 120 m
// of relief along a band draws none, so flat land and the sea look as before.
function ridgelines(scene: Scene, base: number, haze: string): Part {
  if (!hasElevation()) return none
  const { keys, first, camera, light } = scene
  const reach = Math.min(scene.horizonKm * 0.98, 300)
  const sin = Math.sin(camera.heading * RAD)
  const cos = Math.cos(camera.heading * RAD)
  const sinPitch = Math.sin(camera.pitch * RAD)
  const cosPitch = Math.cos(camera.pitch * RAD)
  // the nearest band: where level ground meets the window's foot
  let near = 0.5
  for (; near < 60; near *= 1.08) {
    const up = -camera.height - (near * near) / (2 * EARTH_KM)
    const forward = near * cosPitch + up * sinPitch
    if (forward > 0.05 && (camera.focal * (near * sinPitch - up * cosPitch)) / forward <= 430) break
  }
  near = Math.max(near, 2)
  if (reach <= near * 1.5) return none
  const bands = clamp(Math.round(13 * scene.detail), 8, 14)
  const samples = 29
  // snow lies from somewhat above the freezing level, from the weather's
  // temperatures or the standard air's
  let freezing = 0
  for (let feet = 0; feet <= 30000; feet += 250) if (airTemperature(scene.weather, feet) > 0) freezing = kmOfFeet(feet)
  const snowline = clamp(freezing + 0.6, 1, 5.5)
  const relativeSun = (scene.sunAzimuth - camera.heading) * RAD
  const sun = [Math.sin(relativeSun) * Math.cos(scene.sunAltitude * RAD), Math.cos(relativeSun) * Math.cos(scene.sunAltitude * RAD), Math.sin(scene.sunAltitude * RAD)] as const
  const isSunlit = scene.sunAltitude > -2
  const heightKm = (east: number, north: number) => heightAt(...latLonOf(first, east, north)) / 1000
  let svg = ""
  let css = ""
  const depthOf = (band: number) => (band >= bands ? near * 0.6 : reach * (near / reach) ** (band / (bands - 1)))
  for (let band = 0; band < bands; band++) {
    const depth = depthOf(band)
    const nearer = depthOf(band + 1)
    const half = depth * 1.45
    const step = (2 * half) / (samples - 1)
    const spots: { east: number; north: number; height: number }[] = []
    for (let index = 0; index < samples; index++) {
      const across = -half + step * index
      const east = sin * depth + cos * across
      const north = cos * depth - sin * across
      spots.push({ east, north, height: heightKm(east, north) })
    }
    const sorted = spots.map(spot => spot.height).sort((a, b) => a - b)
    const floor = Math.max(base, sorted[0] ?? 0)
    const crest = sorted[samples - 1] ?? 0
    // hills, not a plain's gentle slope: a crest well above the band's middle
    if (crest - Math.max(base, sorted[Math.floor(samples / 2)] ?? 0) < 0.15) continue
    // each place's colour: the light on its slope, snow above the snowline,
    // rock higher up and grass below, hazed by the band's distance
    const slantKm = Math.hypot(depth, camera.height - crest)
    const hazeShare = clamp(1 - Math.exp(-((3.0 * hazyKm(slantKm, camera.height, crest)) / scene.visibilityKm + slantKm / 420)), 0, 0.85)
    const reachDepth = Math.max(1.5, depth * 0.04)
    const colours = spots.map((spot, index) => {
      const left = spots[Math.max(0, index - 1)] ?? spot
      const right = spots[Math.min(samples - 1, index + 1)] ?? spot
      const slopeAcross = (right.height - left.height) / (step * (index === 0 || index === samples - 1 ? 1 : 2))
      const slopeAlong = (heightKm(spot.east + sin * reachDepth, spot.north + cos * reachDepth) - heightKm(spot.east - sin * reachDepth, spot.north - cos * reachDepth)) / (2 * reachDepth)
      const facing = clamp((-slopeAcross * sun[0] - slopeAlong * sun[1] + sun[2]) / Math.hypot(slopeAcross, slopeAlong, 1), 0, 1)
      // lit as level ground is lit, brighter facing the Sun, darker away
      const lit = isSunlit ? clamp(facing / Math.max(0.25, sun[2]), 0, 1.4) : 1
      const ground = mix(light.land, mix(light.land, "#7a766e", 0.7), clamp((spot.height - 1.2) / 1.6, 0, 1))
      const top = spot.height > snowline ? mix(light.cloud, "#ffffff", 0.15) : ground
      const shaded = lit <= 1 ? mix(mix(top, "#0b0d12", 0.6), top, 0.3 + 0.7 * lit) : mix(top, "#ffffff", (lit - 1) * 0.35)
      return mix(shaded, haze, hazeShare)
    })
    // the same places at each moment, the crest left to right and the floor back
    const paths = keys.map(key => {
      const point = (east: number, north: number, height: number): Point2 => {
        const e = east - key.east
        const n = north - key.north
        const spot = onScreen(key.camera, e, n, height - key.camera.height - (e * e + n * n) / (2 * EARTH_KM))
        return spot === undefined ? [0, 3000] : [spot[0], spot[1]]
      }
      const crestLine = spots.map(spot => point(spot.east, spot.north, Math.max(spot.height, floor)))
      // the strip's near edge: as far forward as the next band where the
      // ground rises, and on the crest where it does not, so the sea and
      // the plains show between hills
      const floorLine: Point2[] = []
      for (let index = samples - 1; index >= 0; index -= 2) {
        const spot = spots[index]
        if (spot === undefined) continue
        const forward = (depth - nearer) * clamp((spot.height - floor - 0.15) / 0.4, 0, 1)
        floorLine.push(point(spot.east - sin * forward, spot.north - cos * forward, floor))
      }
      return pathOf([...crestLine, ...floorLine], true)
    })
    const name = `rg${band}`
    const isMoving = paths.some(path => path !== paths[0])
    if (isMoving) css += `@keyframes ${name}{${paths.map((path, key) => `${percent(key)}%{d:path("${path}")}`).join("")}}.${name}{animation:${name} ${whole(scene.seconds)}s linear forwards}`
    // the colours along it, at where its places are on the screen at first
    const first0 = keys[0]
    const xs = spots.map(spot => {
      const e = spot.east - (first0?.east ?? 0)
      const n = spot.north - (first0?.north ?? 0)
      return onScreen(first0?.camera ?? camera, e, n, spot.height - camera.height)?.[0]
    })
    const left = xs.find(x => x !== undefined) ?? -1000
    const right = [...xs].reverse().find(x => x !== undefined) ?? 1000
    let stops = ""
    for (let index = 0; index < samples; index += 3) {
      const x = xs[index]
      if (x === undefined || right <= left) continue
      stops += `<stop offset="${fixed(clamp((x - left) / (right - left), 0, 1), 3)}" stop-color="${colours[index] ?? haze}"/>`
    }
    svg += `<linearGradient id="${name}f" gradientUnits="userSpaceOnUse" x1="${whole(left)}" x2="${whole(right)}" y1="0" y2="0">${stops}</linearGradient><path${isMoving ? ` class="${name}"` : ""} d="${paths[0] ?? ""}" fill="url(#${name}f)"/>`
  }
  return { svg, css }
}

// How much of a sight line between two heights (km) runs through the hazy
// kilometre of air nearest the ground: all of it low down, none of it between
// a plane and a summit both above it.
export function hazyKm(slant: number, from: number, to: number, layer = 1): number {
  const low = Math.min(from, to)
  const high = Math.max(from, to)
  if (low >= layer) return 0
  if (high <= layer || high - low < 1e-6) return slant
  return (slant * (layer - low)) / (high - low)
}

// The Sun's glint on the sea: where the sea mirrors it, at its azimuth and
// as far below level as the Sun is above it; only over water.
function seaGlint(scene: Scene, air: AirWorld): string {
  const { camera, sunAltitude, sunAzimuth, first } = scene
  if (sunAltitude < 1.5 || sunAltitude > 70) return ""
  const distance = Math.min(scene.horizonKm * 0.95, camera.height / Math.tan(sunAltitude * RAD))
  const east = Math.sin(sunAzimuth * RAD) * distance
  const north = Math.cos(sunAzimuth * RAD) * distance
  const spot = onScreen(camera, east, north, groundUp(camera, east, north))
  if (spot === undefined || Math.abs(spot[0]) > 1300 || spot[1] > 700) return ""
  const point = travelBack(first, { east, north })
  const isLand = air.land.some(ring => point.lon >= ring.west && point.lon <= ring.east && point.lat >= ring.south && point.lat <= ring.north && insideRing(ring, point))
  if (isLand) return ""
  const strength = clamp(Math.sin(sunAltitude * RAD) * 1.6, 0.2, 0.75) * clamp(scene.visibilityKm / 15, 0.3, 1)
  const tall = 60 + 200 * (1 - Math.sin(sunAltitude * RAD))
  return `<ellipse cx="${whole(spot[0])}" cy="${whole(spot[1])}" rx="${whole(90 + 60 * Math.sin(sunAltitude * RAD))}" ry="${whole(tall)}" fill="url(#gl)" opacity="${fixed(strength, 2)}"/>`
}

// The Sun's glare on the windscreen when it is near the line of sight, and a
// streak through it across the glass.
function sunGlare(scene: Scene): string {
  const { camera, sunAltitude, sunAzimuth } = scene
  if (sunAltitude < -1) return ""
  const relative = angleDiff(sunAzimuth, camera.heading)
  const closeness = clamp(1 - Math.abs(relative) / 75, 0, 1) * clamp(1.15 - sunAltitude / 50, 0.2, 1)
  if (closeness <= 0.05) return ""
  const up = Math.sin(sunAltitude * RAD)
  const flat = Math.cos(sunAltitude * RAD)
  const spot = onScreen({ ...camera, near: 0.01 }, flat * Math.sin(sunAzimuth * RAD) * 1000, flat * Math.cos(sunAzimuth * RAD) * 1000, up * 1000)
  const x = clamp(spot?.[0] ?? (relative > 0 ? 1600 : -1600), -1800, 1800)
  const y = clamp(spot?.[1] ?? -200, -900, 600)
  return `<circle cx="${whole(x)}" cy="${whole(y)}" r="980" fill="url(#gv)" opacity="${fixed(closeness * 0.55, 2)}"/><ellipse cx="${whole(x)}" cy="${whole(y)}" rx="1300" ry="7" fill="#fff8ea" opacity="${fixed(closeness * 0.16, 2)}"/>`
}

// A deck of cloud under the plane: everything below its edge, which is its
// own horizon, nearer than the ground's, bright with haze at the far edge.
function deckOf(scene: Scene, drop: number, cover: number, cloud: string, shade: string): string {
  if (drop <= 0.01) return ""
  const reach = Math.min(600, Math.sqrt(2 * EARTH_KM * drop + drop * drop)) * 0.995
  const edge = horizonPath(scene.camera, drop, reach)
  const limb = Number(/^M-3000 (-?[\d.]+)/.exec(edge)?.[1] ?? 0)
  const opacity = cover >= 85 ? 1 : clamp((cover - 50) / 35, 0, 1) * 0.8
  const { light } = scene
  const id = `dk${Math.round(drop * 10)}`
  return `<linearGradient id="${id}" x1="0" x2="0" gradientUnits="userSpaceOnUse" y1="${fixed(limb)}" y2="${fixed(limb + 520)}"><stop offset="0" stop-color="${mix(cloud, light.haze, 0.5)}"/><stop offset=".12" stop-color="${cloud}"/><stop offset="1" stop-color="${mix(cloud, shade, 0.6)}"/></linearGradient><path d="${edge}" fill="url(#${id})" opacity="${fixed(opacity, 2)}"/>`
}

// Cloud on a layer at fixed places over the ground, each a few puffs that
// come toward the plane as it flies: tops seen from above, bases from below,
// or thin cirrus. As many cells hold cloud as the layer covers, in patches.
function puffField(scene: Scene, layer: CloudLayer, kind: "tops" | "bases" | "cirrus", most: number, prefix: string): Part {
  const { keys, first, camera } = scene
  if (most <= 0) return none
  const feet = kind === "tops" ? layer.top : kind === "bases" ? layer.base : (layer.base + layer.top) / 2
  const layerKm = kmOfFeet(feet)
  const cell = kind === "cirrus" ? 14 : kind === "bases" ? 8 : 7
  const reach = kind === "bases" ? 90 : kind === "cirrus" ? 130 : 160
  const lat0 = Math.round(first.lat * 2) / 2
  const degLat = cell / 111.2
  const degLon = cell / (111.2 * Math.cos(lat0 * RAD))
  const centerI = Math.floor(first.lat / degLat)
  const centerJ = Math.floor(first.lon / degLon)
  const steps = Math.ceil(reach / cell)
  const seed = kind === "tops" ? 1 : kind === "bases" ? 2 : 3
  const spots: { east: number; north: number; size: number; seed: number }[] = []
  for (let i = centerI - steps; i <= centerI + steps; i++) {
    for (let j = centerJ - steps; j <= centerJ + steps; j++) {
      const patch = noise(Math.floor(i / 5), Math.floor(j / 5), 7 + seed)
      const chance = (layer.cover / 100) * (0.5 + patch)
      if (noise(i, j, 1 + seed * 10) > chance) continue
      const lat = (i + noise(i, j, 2)) * degLat
      const lon = (j + noise(i, j, 3)) * degLon
      const [east, north] = localKm(first, { lat, lon })
      const depth = east * Math.sin(camera.heading * RAD) + north * Math.cos(camera.heading * RAD)
      if (depth < -20 || Math.hypot(east, north) > reach) continue
      const size = kind === "cirrus" ? 5 + noise(i, j, 4) * 9 : kind === "bases" ? 2 + noise(i, j, 4) * 4 : 1.6 + noise(i, j, 4) * 3.4
      spots.push({ east, north, size, seed: noise(i, j, 5) })
    }
  }
  spots.sort((a, b) => Math.hypot(a.east, a.north) - Math.hypot(b.east, b.north))
  let svg = ""
  let css = ""
  let count = 0
  for (const spot of spots) {
    if (count >= most) break
    const frames = keys.map(key => {
      const east = spot.east - key.east
      const north = spot.north - key.north
      const up = layerKm - kmOfFeet(key.fix.altitude) - (east * east + north * north) / (2 * EARTH_KM)
      const screen = onScreen({ ...key.camera, near: 0.6 }, east, north, up)
      if (screen === undefined) return undefined
      const distance = Math.hypot(east, north)
      const flat = kind === "cirrus" ? clamp(Math.abs(up) / Math.max(0.5, distance), 0.12, 0.5) : clamp(Math.abs(up) / Math.max(0.5, distance), 0.3, 1)
      // far cloud fades into the haze, more where the visibility is low
      const haze = kind === "cirrus" ? 1 : clamp(Math.exp(-distance / (scene.visibilityKm * 3.5)) + 0.12, 0, 1)
      return { x: screen[0], y: screen[1], scale: (key.camera.focal * spot.size) / screen[2] / 100, flat, fade: clamp((reach - distance) / 30, 0, 1) * haze }
    })
    if (frames.every(frame => frame === undefined || Math.abs(frame.x) > 1400 || frame.scale < 0.02)) continue
    const index = count++
    const hidden = { x: 0, y: kind === "tops" ? 2000 : -2000, scale: 0.01, flat: 1, fade: 0 }
    const shown = frames.map(frame => frame ?? hidden)
    const start = shown[0] ?? hidden
    const transform = (frame: typeof start, separator: string) => `translate(${whole(frame.x)}${separator === "," ? "px," : " "}${whole(frame.y)}${separator === "," ? "px" : ""}) scale(${fixed(frame.scale, 3)}${separator}${fixed(frame.scale * frame.flat, 3)})`
    const name = `${prefix}${index}`
    css += `@keyframes ${name}{${shown.map((frame, key) => `${percent(key)}%{transform:${transform(frame, ",")};opacity:${fixed(frame.fade, 2)}}`).join("")}}.${name}{animation:${name} ${whole(scene.seconds)}s linear forwards}`
    const wide = 60 + spot.seed * 40
    const body =
      kind === "tops"
        ? `<ellipse class="cs2" cx="0" cy="10" rx="${whole(wide)}" ry="16"/><ellipse class="cl" cx="${whole(-wide * 0.35)}" cy="0" rx="${whole(wide * 0.5)}" ry="22"/><ellipse class="cl" cx="${whole(wide * 0.3)}" cy="-6" rx="${whole(wide * 0.55)}" ry="26"/>`
        : kind === "bases"
          ? `<ellipse class="cm" cx="${whole(wide * 0.2)}" cy="-8" rx="${whole(wide * 0.7)}" ry="20"/><ellipse class="cb" cx="0" cy="0" rx="${whole(wide)}" ry="16"/>`
          : `<ellipse class="ci" cx="0" cy="0" rx="${whole(wide * 2.2)}" ry="9"/><ellipse class="ci" cx="${whole(wide * 0.8)}" cy="5" rx="${whole(wide * 1.4)}" ry="5"/>`
    svg += `<g class="${name}" transform="${transform(start, " ")}" opacity="${fixed(start.fade, 2)}">${body}</g>`
  }
  return { svg, css }
}

// The planes heard in the same poll, where they are from this one: a dark
// speck by day and its lights by night, with a contrail where the air is cold
// enough, hidden when a thick layer of cloud lies between.
function trafficInSight(scene: Scene, traffic: readonly Plane[]): Part {
  const { keys, first, now, layers, light } = scene
  const isNight = light.lamps > 0.4
  const clear = scene.visibilityKm * (first.altitude < 8000 ? 1.3 : 4)
  const trailOf = (plane: Plane) => (!isNight || scene.sunAltitude > -10 ? contrailOf(plane.altitude, airTemperature(scene.weather, plane.altitude), humidityAt(scene.weather, plane.altitude)) : undefined)
  const rangeOf = (plane: Plane) => Math.min(isNight ? VISUAL_KM.night : trailOf(plane) === undefined ? VISUAL_KM.day : VISUAL_KM.contrail, clear)
  let svg = ""
  let css = ""
  let count = 0
  const sorted = traffic.filter(plane => !plane.isGround && now - plane.at < 3 * 60_000).map(plane => ({ plane, sight: sightOf(first, predict(plane, now)) })).filter(each => each.sight.km < rangeOf(each.plane)).sort((a, b) => a.sight.km - b.sight.km)
  for (const { plane } of sorted) {
    if (count >= Math.round(12 * scene.detail)) break
    const low = Math.min(plane.altitude, first.altitude)
    const high = Math.max(plane.altitude, first.altitude)
    if (layers.some(layer => layer.cover >= 70 && layer.band !== "high" && layer.top > low && layer.base < high)) continue
    const frames = keys.map((key, index) => {
      const fix = predict(plane, scene.now + ((scene.seconds * 1000) * index) / (KEYS - 1))
      const [east, north] = localKm(first, fix)
      const e = east - key.east
      const n = north - key.north
      const distance = Math.hypot(e, n)
      const up = kmOfFeet(fix.altitude - key.fix.altitude) - (distance * distance) / (2 * EARTH_KM)
      const spot = onScreen(key.camera, e, n, up)
      return spot === undefined ? undefined : { x: spot[0], y: spot[1], km: spot[2], track: fix.track, altitude: fix.altitude, e, n, up }
    })
    const start = frames[0]
    if (start === undefined || Math.abs(start.x) > 1500 || Math.abs(start.y) > 900) continue
    const index = count++
    const name = `tr${index}`
    const shown = frames.map(frame => frame ?? start)
    css += `@keyframes ${name}{${shown.map((frame, key) => `${percent(key)}%{transform:translate(${fixed(frame.x)}px,${fixed(frame.y)}px)}`).join("")}}.${name}{animation:${name} ${whole(scene.seconds)}s linear forwards}`
    const span = clamp((FOCAL * 0.036) / start.km, 2.4, 14)
    // its contrail, back along its track, at the drawing's first moment
    let trail = ""
    const contrail = trailOf(plane)
    if (contrail !== undefined) {
      const back = [0.4, contrail.km / 2, contrail.km].map(km => {
        const e = start.e - Math.sin(start.track * RAD) * km
        const n = start.n - Math.cos(start.track * RAD) * km
        const distance = Math.hypot(e, n)
        const spot = onScreen(keys[0]?.camera ?? scene.camera, e, n, start.up - (distance * distance) / (2 * EARTH_KM) + (start.e * start.e + start.n * start.n) / (2 * EARTH_KM))
        return spot === undefined ? undefined : [spot[0] - start.x, spot[1] - start.y]
      })
      const [near, middle, far] = back
      if (near !== undefined && middle !== undefined) trail += `<path d="M${fixed(near[0] ?? 0)} ${fixed(near[1] ?? 0)}L${fixed(middle[0] ?? 0)} ${fixed(middle[1] ?? 0)}" class="ct1"/>`
      if (middle !== undefined && far !== undefined) trail += `<path d="M${fixed(middle[0] ?? 0)} ${fixed(middle[1] ?? 0)}L${fixed(far[0] ?? 0)} ${fixed(far[1] ?? 0)}" class="ct2"/>`
    }
    // which wing is nearer the left of the screen: its left (red) one when it flies away
    const bearingToIt = Math.atan2(start.e, start.n) / RAD
    const isAway = Math.abs(angleDiff(start.track, bearingToIt)) < 90
    const wing = Math.max(2.2, span)
    const body = isNight
      ? `<circle r="7" class="th"/><circle r="2.1" class="tl"/><circle cx="${fixed(isAway ? -wing - 1 : wing + 1)}" r="1.9" class="tlr"/><circle cx="${fixed(isAway ? wing + 1 : -wing - 1)}" r="1.9" class="tlg"/><circle cy="-2.2" r="2" class="tlr tb"/>`
      : `<path d="M${fixed(-span)} 0H${fixed(span)}M${fixed(-span * 0.15)} ${fixed(-span * 0.12)}H${fixed(span * 0.15)}" class="tp" stroke-width="${fixed(clamp(span * 0.22, 0.9, 2.6))}"/>`
    svg += `<g class="${name}" transform="translate(${fixed(start.x)} ${fixed(start.y)})">${trail}${body}</g>`
  }
  if (count === 0) return none
  css += `.tp{fill:none;stroke:${mix(light.shade, "#1a1d22", 0.75)};stroke-linecap:round}.tl{fill:#fffdf2}.th{fill:#fff4dc;fill-opacity:.12}.tlr{fill:#ff4d4d}.tlg{fill:#4dff88}.ct1{fill:none;stroke:#ffffff;stroke-opacity:.62;stroke-width:2;stroke-linecap:round}.ct2{fill:none;stroke:#ffffff;stroke-opacity:.28;stroke-width:3;stroke-linecap:round}@keyframes tb{0%,100%{opacity:.25}50%{opacity:1}}.tb{animation:tb 2.4s ease-in-out infinite}`
  return { svg, css }
}

// Rain or snow coming at the windscreen: streaks or flakes that leave the
// point the plane is flying toward and spread outward as they near.
function streaks(scene: Scene, kind: "rain" | "snow"): Part {
  const focus = motionFocus(scene)
  const count = Math.round((kind === "rain" ? 44 : 36) * clamp(scene.detail * 1.2, 0.5, 1))
  let svg = ""
  for (let index = 0; index < count; index++) {
    const angle = noise(index, 91) * 2 * Math.PI
    const from = 90 + noise(index, 92) * 140
    const x = Math.cos(angle)
    const y = Math.sin(angle)
    const shape = kind === "rain" ? `M${whole(x * from)} ${whole(y * from)}L${whole(x * (from + 22))} ${whole(y * (from + 22) + 6)}` : `M${whole(x * from)} ${whole(y * from)}h0`
    svg += `<path d="${shape}" class="pf p${index % 6}"/>`
  }
  const period = kind === "rain" ? 1.6 : 3
  let css = `@keyframes pf{0%{transform:scale(.3);opacity:0}30%{opacity:.7}100%{transform:scale(3.2);opacity:0}}.pf{opacity:.4;animation:pf ${period}s linear infinite}`
  for (let index = 0; index < 6; index++) css += `.p${index}{animation-delay:-${fixed((period * index) / 6, 2)}s}`
  css += kind === "rain" ? `.pf{fill:none;stroke:#dbe4ee;stroke-width:1.2;stroke-linecap:round;vector-effect:non-scaling-stroke}` : `.pf{fill:none;stroke:#ffffff;stroke-width:3.5;stroke-linecap:round;vector-effect:non-scaling-stroke}`
  return { svg: `<g transform="translate(${whole(focus[0])} ${whole(focus[1])})">${svg}</g>`, css }
}
// Where the plane is flying toward on the screen: its track, off the nose by
// the crab, and its flight path, below the nose by the angle of attack.
function motionFocus(scene: Scene): Point2 {
  return [FOCAL * Math.tan(-scene.crab * RAD), -FOCAL * Math.tan((scene.climb - scene.pitch) * RAD)]
}

// Inside a layer of cloud: grey all round, as thick as the layer is, and
// wisps streaming past from where the plane is heading.
function insideCloud(scene: Scene, layer: CloudLayer): Part {
  const { light } = scene
  const thickness = layer.cover >= 85 ? 0.93 : layer.cover >= 60 ? 0.78 : layer.cover >= 35 ? 0.55 : 0.32
  const focus = motionFocus(scene)
  let wisps = ""
  for (let index = 0; index < 14; index++) {
    const angle = noise(index, 81) * 2 * Math.PI
    const from = 70 + noise(index, 82) * 120
    wisps += `<path d="M${whole(Math.cos(angle) * from)} ${whole(Math.sin(angle) * from)}L${whole(Math.cos(angle) * (from + 140))} ${whole(Math.sin(angle) * (from + 140))}" class="wf w${index % 5}"/>`
  }
  const grey = mix(light.cloud, light.shade, 0.35)
  let css = `@keyframes wf{0%{transform:scale(.4);opacity:0}35%{opacity:.4}100%{transform:scale(2.6);opacity:0}}.wf{fill:none;stroke:${mix(light.cloud, "#ffffff", 0.35)};stroke-width:26;stroke-linecap:round;opacity:.2;animation:wf 2.6s linear infinite}`
  for (let index = 0; index < 5; index++) css += `.w${index}{animation-delay:-${fixed((2.6 * index) / 5, 2)}s}`
  return { svg: `<rect x="-3000" y="-3000" width="6000" height="6000" class="gy" fill="${grey}" opacity="${fixed(thickness, 2)}"/><g transform="translate(${whole(focus[0])} ${whole(focus[1])})">${wisps}</g>`, css }
}

// The windscreen's frame: the roof, the centre post and the side posts, and
// the glareshield over the panel, all outside the gutters' words.
// ---------- the flight deck: the primary flight display and the nav display ----------

const PFD_CSS =
  ".fx{fill:#0a0d12;fill-opacity:.95;stroke:#2b3340}.ft{fill:#262c34}.fk{fill:none;stroke:#e5e7eb;stroke-width:1.3}.fb{fill:#000;stroke:#e5e7eb;stroke-width:1.2}" +
  ".fw{fill:#f1f5f9}.fd{fill:#9aa5b4}.fg{fill:#3ddc84}.fm{fill:#e86cf2}.fc{fill:#5fd3f3}.fa{fill:#111;stroke:#ffd23f;stroke-width:1.6}.fy{fill:#ffd23f}" +
  ".fs{fill:#2f7fd1}.fe{fill:#7b5230}.fh{stroke:#fff;stroke-width:1.6}.fl{fill:none;stroke:#fff;stroke-width:1.3}.fv{fill:none;stroke:#3ddc84;stroke-width:1.6}.fp{fill:none;stroke:#3ddc84;stroke-width:1.5}" +
  ".fq{fill:none;stroke:#e86cf2;stroke-width:2}.fn{stroke:#fff;stroke-width:2;stroke-linecap:round}.fo{fill:none;stroke:#f1f5f9;stroke-width:1.3}.ff{fill:#f1f5f9}.fr{fill:none;stroke:#5fd3f3;stroke-width:1.4}.fz{fill:none;stroke:#4b5563;stroke-width:1;stroke-dasharray:3 4}"

// The flight mode annunciator's three columns from what the plane sends in
// `nav_modes`: the lateral mode, the vertical mode, and the autopilot.
export function modeColumns(modes: readonly string[], rate: number): [string, string, string] {
  if (modes.length === 0) return ["", "", ""]
  const lateral = modes.includes("approach") ? "LOC" : modes.includes("lnav") ? "LNAV" : "HDG SEL"
  const vertical = modes.includes("approach") ? "G/S" : modes.includes("vnav") ? "VNAV" : modes.includes("althold") ? "ALT HOLD" : Math.abs(rate) > 300 ? "V/S" : "ALT"
  return [lateral, vertical, modes.includes("autopilot") ? "A/P" : "FD"]
}

// The vertical speed scale's offset in px for a rate in feet a minute: 35 px
// to 1,000, 25 more to 2,000, 25 more to 6,000, as a real scale squeezes.
const vsiOffset = (rate: number) => {
  const size = Math.abs(rate)
  const out = size <= 1000 ? (size / 1000) * 35 : size <= 2000 ? 35 + ((size - 1000) / 1000) * 25 : 60 + (Math.min(4000, size - 2000) / 4000) * 25
  return Math.sign(rate) * out
}

function flightDeck(scene: Scene, air: AirWorld, traffic: readonly Plane[]): { svg: string; css: string; defs: string } {
  const pfd = primaryDisplay(scene)
  const nd = navDisplay(scene, air, traffic)
  const defs =
    `<clipPath id="ac"><rect x="42" y="62" width="96" height="198" rx="8"/></clipPath><clipPath id="sc"><rect x="2" y="52" width="36" height="218"/></clipPath><clipPath id="tc"><rect x="140" y="52" width="40" height="218"/></clipPath>` +
    `<clipPath id="dc"><rect x="137" y="150" width="43" height="22"/></clipPath><clipPath id="vc"><rect x="182" y="70" width="17" height="182"/></clipPath><clipPath id="hc"><rect x="2" y="296" width="196" height="96"/></clipPath><clipPath id="nc"><rect x="2" y="446" width="196" height="160"/></clipPath>` +
    `<linearGradient id="tf" x1="0" y1="52" x2="0" y2="270" gradientUnits="userSpaceOnUse"><stop offset=".39" stop-color="#fff"/><stop offset=".42" stop-color="#000"/><stop offset=".58" stop-color="#000"/><stop offset=".61" stop-color="#fff"/></linearGradient><mask id="tm" maskUnits="userSpaceOnUse" x="140" y="52" width="40" height="218"><rect x="140" y="52" width="40" height="218" fill="url(#tf)"/></mask>`
  return { svg: nested(LEFT_FULL, pfd.svg + nd.svg), css: PFD_CSS + pfd.css + nd.css, defs }
}

// The primary flight display, as a modern one lays it out: the mode
// annunciator across the top; the speed tape (IAS when the plane sends it,
// else ground speed) with its trend over the next 10 seconds; the attitude
// with its pitch ladder, bank scale and flight path marker; the altitude tape
// with the selected altitude and its 6 second trend; the vertical speed
// scale; and the heading arc with the track.
function primaryDisplay(scene: Scene): Part {
  const { plane, first, keys, pitch, roll, crab, climb } = scene
  const seconds = scene.seconds
  let css = ""
  let svg = `<rect x="0.5" y="0.5" width="199" height="397" rx="10" class="fx"/>`
  // the mode annunciator
  const columns = modeColumns(plane.modes, plane.rate)
  if (columns.every(column => column === "")) {
    svg += `<rect x="2" y="4" width="196" height="26" rx="3" fill="none" stroke="#2b3340"/>` + label(100, 22, "no modes sent", { cls: "mo fd", anchor: "middle" })
  } else {
    columns.forEach((mode, index) => {
      svg += `<rect x="${2 + index * 66}" y="4" width="64" height="26" rx="3" fill="none" stroke="#2b3340"/>`
      if (mode !== "") svg += label(34 + index * 66, 22, mode, { cls: index === 2 ? "mo fw" : "mo fg", anchor: "middle" })
    })
  }
  // the speed tape, 3 px a knot
  const isIas = plane.ias !== undefined && !first.isGround
  const speed = isIas ? (plane.ias ?? first.speed) : first.speed
  let ticks = ""
  let numbers = ""
  for (let value = Math.floor((speed - 40) / 10) * 10; value <= speed + 40; value += 10) {
    if (value < 0) continue
    const y = 161 - (value - speed) * 3
    ticks += `M33 ${fixed(y)}h5`
    if (value % 20 === 0 && (y + 4 <= 146 || y - 4 >= 176)) numbers += label(31, y + 4, String(value), { cls: "mo fw", anchor: "end" })
  }
  svg += label(20, 46, isIas ? "IAS" : "GS", { cls: "mo fd", anchor: "middle" })
  svg += `<rect x="2" y="52" width="36" height="218" class="ft"/><g clip-path="url(#sc)"><path d="${ticks}" class="fk"/>${numbers}</g>`
  svg += `<path d="M1 150H33L39 161L33 172H1Z" class="fb"/>` + label(31, 166, whole(speed), { size: 14, cls: "mo fw", anchor: "end", weight: 700 })
  // the altitude tape, 0.1 px a foot, moving with a climb or descent
  const altitudes = keys.map(key => key.fix.altitude)
  const altitude = first.altitude
  const last = altitudes[altitudes.length - 1] ?? altitude
  const isClimbing = Math.abs(last - altitude) > 20
  let altitudeTicks = ""
  let altitudeNumbers = ""
  for (let value = Math.floor((Math.min(...altitudes) - 1200) / 100) * 100; value <= Math.max(...altitudes) + 1200; value += 100) {
    const y = 161 - (value - altitude) * 0.1
    altitudeTicks += `M140 ${fixed(y)}h${value % 500 === 0 ? 3 : 2}`
    if (value % 500 === 0 && (isClimbing || y + 4 <= 145 || y - 4 >= 177)) altitudeNumbers += label(179.5, y + 4, String(value), { cls: "mo fw", anchor: "end" })
  }
  const at = (key: number) => percent(key)
  if (isClimbing) css += `@keyframes at{${altitudes.map((value, key) => `${at(key)}%{transform:translate(0px,${fixed((value - altitude) * 0.1)}px)}`).join("")}}.at{animation:at ${whole(seconds)}s linear forwards}`
  const moving = isClimbing ? ` class="at"` : ""
  svg += `<rect x="140" y="52" width="40" height="218" class="ft"/><g clip-path="url(#tc)"><g${moving}><path d="${altitudeTicks}" class="fk"/></g></g><g clip-path="url(#tc)"><g mask="url(#tm)"><g${moving}>${altitudeNumbers}</g></g></g>`
  // the selected altitude: its bug on the tape and its number above it
  if (plane.target !== undefined && !first.isGround) {
    const y = clamp(161 - (plane.target - altitude) * 0.1, 56, 266)
    svg += `<path d="M140 ${fixed(y - 7)}h6v4h-3v6h3v4h-6Z" class="fm"/>` + label(179.5, 46, String(Math.round(plane.target / 100) * 100), { cls: "mo fm", anchor: "end" })
  }
  // where the altitude will be in 6 seconds at this rate
  if (Math.abs(plane.rate) > 300 && !first.isGround) {
    const end = 161 - clamp(plane.rate / 100, -100, 100)
    svg += `<path d="M146 161V${fixed(end)}M143 ${fixed(end + Math.sign(plane.rate) * 4)}L146 ${fixed(end)}L149 ${fixed(end + Math.sign(plane.rate) * 4)}" class="fv"/>`
  }
  svg += `<path d="M180 150H141L135 161L141 172H180Z" class="fb"/>`
  if (isClimbing) {
    // the readout steps to the next hundred halfway through each one
    let drum = ""
    const hundred = (feet: number) => Math.round(feet / 100) * 100
    const base = hundred(altitude)
    for (let value = Math.floor(Math.min(...altitudes) / 100) * 100 - 100; value <= Math.max(...altitudes) + 100; value += 100) drum += label(178, 166 - (value - base) * 0.22, String(value), { size: 13, cls: "mo fw", anchor: "end", weight: 700 })
    const steps: [number, number][] = [[0, base]]
    for (let key = 0; key + 1 < altitudes.length; key++) {
      const from = altitudes[key] ?? altitude
      const to = altitudes[key + 1] ?? from
      for (let value = hundred(from); value !== hundred(to); value += Math.sign(hundred(to) - value) * 100) {
        const next = value + Math.sign(hundred(to) - value) * 100
        const part = clamp(((value + next) / 2 - from) / (to - from), 0, 1)
        steps.push([((key + part) / (altitudes.length - 1)) * 100, next])
      }
    }
    css += `@keyframes ad{${steps.map(([share, value]) => `${fixed(share, 2)}%{transform:translate(0px,${fixed((value - base) * 0.22)}px)}`).join("")}}.ad{animation:ad ${whole(seconds)}s step-end forwards}`
    svg += `<g clip-path="url(#dc)"><g class="ad">${drum}</g></g>`
  } else {
    svg += label(178, 166, String(Math.round(altitude / 10) * 10), { size: 13, cls: "mo fw", anchor: "end", weight: 700 })
  }
  // the attitude: 5 px a degree of pitch, turned by the bank
  let ladder = ""
  let ladderNumbers = ""
  for (let degrees = -20; degrees <= 20; degrees += 2.5) {
    if (degrees === 0) continue
    const y = 161 - degrees * 5
    const half = degrees % 10 === 0 ? 20 : degrees % 5 === 0 ? 11 : 5
    ladder += `M${90 - half} ${fixed(y)}H${90 + half}`
    if (degrees % 10 === 0) ladderNumbers += label(90 - half - 3, y + 4, String(Math.abs(degrees)), { cls: "mo fw", anchor: "end" }) + label(90 + half + 3, y + 4, String(Math.abs(degrees)), { cls: "mo fw" })
  }
  const bank = (angle: number, radius: number): string => `${fixed(90 + Math.sin(angle * RAD) * radius)} ${fixed(161 - Math.cos(angle * RAD) * radius)}`
  let scale = `M${bank(-60, 80)}A80 80 0 0 1 ${bank(60, 80)}`
  for (const angle of [-60, -45, -30, -20, -10, 10, 20, 30, 45, 60]) scale += `M${bank(angle, 80)}L${bank(angle, Math.abs(angle) % 30 === 0 ? 89 : 85)}`
  // the flight path marker: where the plane is going, below the nose by the
  // angle of attack and off it by the crab
  const pathX = clamp(90 - crab * 5, 52, 128)
  const pathY = clamp(161 - (climb - pitch) * 5, 70, 250)
  svg +=
    `<g clip-path="url(#ac)"><g transform="rotate(${fixed(-roll)} 90 161) translate(0 ${fixed(pitch * 5)})">` +
    `<rect x="-80" y="-240" width="340" height="401" class="fs"/><rect x="-80" y="161" width="340" height="400" class="fe"/><path d="M-80 161H260" class="fh"/><path d="${ladder}" class="fl"/>${ladderNumbers}</g>` +
    `<path d="${scale}" class="fl"/><path d="M90 81L85 73H95Z" class="ff"/><g transform="rotate(${fixed(-roll)} 90 161)"><path d="M90 83L85 91H95Z" class="fy"/><path d="M85 93H95L96.5 97H83.5Z" class="fy"/></g>` +
    `<path d="M56 158H78V166H74V162H56Z" class="fa"/><path d="M124 158H102V166H106V162H124Z" class="fa"/><rect x="87" y="158" width="6" height="6" class="fa"/>` +
    `<g transform="translate(${fixed(pathX)} ${fixed(pathY)})"><circle r="4" class="fp"/><path d="M-11 0H-4M4 0H11M0-4V-9" class="fp"/></g>` +
    `</g><rect x="42" y="62" width="96" height="198" rx="8" fill="none" stroke="#3a4352"/>`
  // the speed's trend over the next 10 seconds
  const speedTrend = scene.trend ?? 0
  if (Math.abs(speedTrend) * 30 >= 3) {
    const end = 161 - clamp(speedTrend * 30, -100, 100)
    svg += `<path d="M37 161V${fixed(end)}M34 ${fixed(end + Math.sign(speedTrend) * 4)}L37 ${fixed(end)}L40 ${fixed(end + Math.sign(speedTrend) * 4)}" class="fv"/>`
  }
  // the vertical speed scale and its needle, from a pivot off to the right
  let vsi = ""
  for (const mark of [-6000, -2000, -1500, -1000, -500, 500, 1000, 1500, 2000, 6000]) vsi += `M182 ${fixed(161 - vsiOffset(mark))}h${Math.abs(mark) % 1000 === 0 ? 5 : 3}`
  const rate = first.isGround ? 0 : plane.rate
  svg += `<path d="M182 70H193L199 90V232L193 252H182Z" class="ft"/><path d="${vsi}M182 161h7" class="fk"/>`
  for (const [value, y] of [[1, 126], [2, 101], [6, 76], [1, 196], [2, 221], [6, 246]] as const) svg += label(198.5, y + 4, String(value), { cls: "mo fd", anchor: "end" })
  svg += `<g clip-path="url(#vc)"><path d="M216 161L${fixed(183)} ${fixed(161 - vsiOffset(rate))}" class="fn"/></g>`
  // the radio altitude, the height above the ground under the plane, shown
  // below 2,500 ft as a flight deck shows it
  const aboveGround = first.altitude - scene.ground * FT_PER_M
  if (!first.isGround && aboveGround < 2500) svg += `<rect x="60" y="232" width="60" height="19" rx="2" class="fb"/>` + label(90, 246, `RA ${Math.max(0, Math.round(aboveGround / 10) * 10)}`, { cls: "mo fw", anchor: "middle" })
  // under the tapes: the Mach number, or the ground speed when the tape shows IAS; and the vertical speed
  const under = plane.mach !== undefined && !first.isGround ? `M.${String(Math.round(plane.mach * 1000)).padStart(3, "0")}` : isIas ? `GS ${whole(first.speed)}` : ""
  if (under !== "") svg += label(4, 288, under, { cls: "mo fw" })
  if (Math.abs(rate) >= 400) svg += label(198, 288, `${rate > 0 ? "+" : "−"}${Math.round(Math.abs(rate) / 50) * 50}`, { cls: "mo fg", anchor: "end" })
  // the heading arc: a compass rose round a centre below, 10 degrees a label
  const heading = ((plane.heading ?? first.track) + 360) % 360
  let rose = ""
  let roseNumbers = ""
  for (let value = Math.floor((heading - 60) / 5) * 5; value <= heading + 60; value += 5) {
    const angle = value - heading
    const isTen = value % 10 === 0
    rose += `M${bank2(angle, 124)}L${bank2(angle, isTen ? 115 : 119)}`
    if (isTen && Math.abs(angle) <= 42) {
      const x = 100 + Math.sin(angle * RAD) * 104
      const y = 444 - Math.cos(angle * RAD) * 104 + 4
      roseNumbers += label(x, y, String(((((value % 360) + 360) % 360) / 10)).padStart(2, "0"), { cls: "mo fw", anchor: "middle" })
    }
  }
  const turned = keys.map(key => angleDiff(key.fix.track, first.track))
  const isTurning = Math.abs(turned[turned.length - 1] ?? 0) > 0.3
  if (isTurning) css += `@keyframes ht{${turned.map((angle, key) => `${at(key)}%{transform:rotate(${fixed(-angle, 2)}deg)}`).join("")}}.ht{transform-origin:100px 444px;animation:ht ${whole(seconds)}s linear forwards}`
  // the track line, off the heading by the crab
  const track = crab === 0 ? "" : `<path d="M${bank2(-crab, 84)}L${bank2(-crab, 122)}" class="fv"/>`
  svg += `<g clip-path="url(#hc)"><circle cx="100" cy="444" r="124" class="ft"/><g${isTurning ? ` class="ht"` : ""}><path d="${rose}" class="fk"/>${roseNumbers}</g>${track}</g>`
  svg += `<path d="M100 326L96 318H104Z" class="ff"/><rect x="80" y="298" width="40" height="19" rx="2" class="fb"/>` + label(100, 313, String(Math.round(heading) % 360).padStart(3, "0"), { size: 13, cls: "mo fw", anchor: "middle", weight: 700 })
  svg += label(6, 312, plane.heading === undefined ? "TRK" : "HDG", { cls: "mo fd" }) + label(194, 312, "TRU", { cls: "mo fd", anchor: "end" })
  // the selected heading, magnetic as the crew sets it
  if (plane.selectedHeading !== undefined && !first.isGround) svg += label(6, 390, `SEL ${String(Math.round(plane.selectedHeading) % 360).padStart(3, "0")}M`, { cls: "mo fm" })
  return { svg, css }
}
// A point on the heading arc, `angle` degrees round from the top.
const bank2 = (angle: number, radius: number): string => `${fixed(100 + Math.sin(angle * RAD) * radius)} ${fixed(444 - Math.cos(angle * RAD) * radius)}`

// The navigation display, track up: the plane at the foot, range arcs, the
// route line through it to the destination, the airports near, and the
// planes round it as a traffic display shows them with their height above or
// below in hundreds of feet. Across the top, the ground speed, the true
// airspeed and the wind; the destination and how far.
function navDisplay(scene: Scene, air: AirWorld, traffic: readonly Plane[]): Part {
  const { plane, first, route, keys, now } = scene
  const top = 404
  const range = first.altitude < 10000 ? 20 : first.altitude < 25000 ? 40 : 80
  const pixels = 150 / range
  const centerX = 100
  const centerY = 592
  const toScreen = (point: LatLon): Point2 => {
    const [east, north] = localKm(first, point)
    const angle = first.track * RAD
    const right = (east * Math.cos(angle) - north * Math.sin(angle)) / KM_PER_NM
    const ahead = (east * Math.sin(angle) + north * Math.cos(angle)) / KM_PER_NM
    return [centerX + right * pixels, centerY - ahead * pixels]
  }
  let css = ""
  let svg = `<rect x="0.5" y="${top + 0.5}" width="199" height="${640 - top - 1}" rx="10" class="fx"/>`
  // the top lines
  svg += label(6, top + 16, `GS ${whole(first.speed)}${scene.airspeed === undefined ? "" : ` TAS ${whole(scene.airspeed.knots)}`}`, { cls: "mo fw" })
  const wind = scene.wind ?? scene.forecastWind
  if (wind !== undefined) {
    const words = scene.wind === undefined ? `FCST ${String(Math.round(wind.from) % 360).padStart(3, "0")}/${whole(wind.speed)}` : windWords(wind)
    svg += label(6, top + 32, words, { cls: scene.wind === undefined ? "mo fd" : "mo fw" })
    // the arrow points where the wind blows, track up
    const toward = wind.from + 180 - first.track
    svg += `<g transform="translate(${scene.wind === undefined ? 112 : 106} ${top + 27}) rotate(${fixed(toward)})"><path d="M0 7V-7M-3.5-3L0-7L3.5-3" class="fk"/></g>`
  }
  const destination = route?.destination
  if (destination !== undefined) {
    const nm = distanceKm(first, destination) / KM_PER_NM
    svg += label(194, top + 16, destination.code, { cls: "mo fm", anchor: "end" }) + label(194, top + 32, `${grouped(nm)} NM`, { cls: "mo fw", anchor: "end" })
  }
  // the content that slides down as the plane flies on
  let content = ""
  const ray = (bearing: number, length: number) => {
    const angle = (bearing - first.track) * RAD
    return `${fixed(centerX + Math.sin(angle) * length)} ${fixed(centerY - Math.cos(angle) * length)}`
  }
  if (route !== undefined) content += `<path d="M${ray(bearingOf(first, route.origin), 2400)}L${centerX} ${centerY}L${ray(bearingOf(first, route.destination), 2400)}" class="fq"/>`
  // the airports near, the destination in magenta
  const shownPorts: Point2[] = []
  const ports = air.airports.filter(airport => airport.isLarge && Math.abs(airport.lat - first.lat) < 3).map(airport => ({ airport, km: distanceKm(first, airport) })).filter(each => each.km / KM_PER_NM < range * 1.15).sort((a, b) => a.km - b.km).slice(0, 5)
  for (const { airport } of ports) {
    const [x, y] = toScreen(airport)
    const isDestination = airport.code === destination?.code
    content += `<circle cx="${fixed(x)}" cy="${fixed(y)}" r="3.5" class="${isDestination ? "fq" : "fr"}"/>`
    const name = airport.iata || airport.code
    if (shownPorts.some(([px, py]) => Math.abs(px - x) < 34 && Math.abs(py - y) < 14) || x < 8 || x > 192 - name.length * 7.2 || y < top + 46 || y > 600) continue
    shownPorts.push([x, y])
    content += label(x + 6, y + 4, name, { cls: isDestination ? "mo fm" : "mo fc" })
  }
  // slide down by the distance flown
  const slid = keys.map(key => (Math.hypot(key.east, key.north) / KM_PER_NM) * pixels)
  const isSliding = (slid[slid.length - 1] ?? 0) > 0.5
  if (isSliding) css += `@keyframes ns{${slid.map((value, key) => `${percent(key)}%{transform:translate(0px,${fixed(value)}px)}`).join("")}}.ns{animation:ns ${whole(scene.seconds)}s linear forwards}`
  // the traffic, each moving on its own
  let planes = ""
  let labelled = 0
  const taken: Point2[] = [[centerX, centerY]]
  const near = traffic.filter(each => !each.isGround && now - each.at < 3 * 60_000 && Math.abs(each.altitude - first.altitude) < 9900).map(each => ({ each, km: distanceKm(first, predict(each, now)) })).filter(({ km }) => km / KM_PER_NM < range).sort((a, b) => a.km - b.km).slice(0, 9)
  near.forEach(({ each }, index) => {
    const spots = keys.map((key, at) => {
      const fix = predict(each, now + (scene.seconds * 1000 * at) / (KEYS - 1))
      const [x, y] = toScreen(fix)
      // relative to the plane, which stays at the foot while the map slides
      return [x, y + (slid[at] ?? 0)] as Point2
    })
    const [x0, y0] = spots[0] ?? [0, 0]
    const relative = Math.round((each.altitude - first.altitude) / 100)
    const isClose = Math.hypot(x0 - centerX, y0 - centerY) / pixels < 6 && Math.abs(relative) <= 12
    const name = `nt${index}`
    // a moving plane's place relative to the content that slides
    css += `@keyframes ${name}{${spots.map(([x, y], key) => `${percent(key)}%{transform:translate(${fixed(x)}px,${fixed(y)}px)}`).join("")}}.${name}{animation:${name} ${whole(scene.seconds)}s linear forwards}`
    const words = `${relative >= 0 ? "+" : "−"}${String(Math.abs(relative)).padStart(2, "0")}${each.rate > 500 ? "↑" : each.rate < -500 ? "↓" : ""}`
    const isLabelled = labelled < 5 && x0 > 6 && x0 < 160 && y0 > top + 50 && y0 < 600 && !taken.some(([x, y]) => Math.abs(x - x0) < 34 && Math.abs(y - y0) < 13) && Math.hypot(x0 - centerX, y0 - centerY) > 10
    if (isLabelled) {
      labelled++
      taken.push([x0, y0])
    }
    planes += `<g class="${name}" transform="translate(${fixed(x0)} ${fixed(y0)})"><path d="M0-5L4 0L0 5L-4 0Z" class="${isClose ? "ff" : "fo"}"/>${isLabelled ? label(6, 4, words, { cls: "mo fw" }) : ""}</g>`
  })
  // the range arcs and the plane
  const arc = (radius: number) => `M${fixed(centerX - Math.sin(70 * RAD) * radius)} ${fixed(centerY - Math.cos(70 * RAD) * radius)}A${radius} ${radius} 0 0 1 ${fixed(centerX + Math.sin(70 * RAD) * radius)} ${fixed(centerY - Math.cos(70 * RAD) * radius)}`
  let compass = ""
  for (let value = Math.ceil((first.track - 60) / 10) * 10; value <= first.track + 60; value += 10) compass += `M${ray(value, 150)}L${ray(value, value % 30 === 0 ? 141 : 145)}`
  svg +=
    `<g clip-path="url(#nc)"><path d="${arc(150)}${compass}" class="fk"/><path d="${arc(75)}" class="fz"/>` +
    `<g${isSliding ? ` class="ns"` : ""}>${content}</g>${planes}</g>` +
    label(centerX - 75 * Math.sin(70 * RAD) - 2, centerY - 75 * Math.cos(70 * RAD) - 6, String(range / 2), { cls: "mo fd", anchor: "end" }) +
    `<path d="M100 584L95 597H105Z" class="fo"/>`
  if (plane.modes.includes("tcas")) svg += label(6, 634, "TFC", { cls: "mo fc" })
  svg += label(194, 634, `${range} NM`, { cls: "mo fd", anchor: "end" })
  return { svg, css }
}

// ---------- the right gutter: the flight, and what is outside ----------

// The right gutter under the windscreen's frame: one card, the flight and
// then what is outside, in rows; where they would run past the card's height
// (a stormy sky with many layers), the least needed rows give way first, so
// every word keeps to 12 px in a 1440 by 900 window.
const CARD: Panel = { x: 79, y: 44, width: 13, height: 42, vw: 186, vh: 375 }
type Row = { text: string; size: number; cls: string; gap: number; weight?: number; spacing?: number; drop?: number; clock?: string }
function outsideCard(data: AirData, scene: Scene, air: AirWorld, townCount: number, isTerrain: boolean): Piece {
  const { plane, first, route, now, sunAltitude, sunAzimuth, camera, weather } = scene
  const panel = CARD
  const status = statusWords(data, now)
  const rows: Row[] = []
  // the flight
  rows.push({ text: status.mark, size: 12, cls: "oa", gap: 22, weight: 600, spacing: 1, clock: utcClock(now) })
  rows.push({ text: plane.callsign || plane.hex.toUpperCase(), size: 26, cls: "ot", gap: 32, weight: 700 })
  if (route !== undefined) {
    rows.push({ text: `${route.origin.iata || route.origin.code} → ${route.destination.iata || route.destination.code}`, size: 15, cls: "ot", gap: 22, weight: 600 })
    const toGo = distanceKm(first, route.destination)
    const minutes = minutesToGo(toGo, first.speed)
    rows.push({ text: `${grouped(toGo / KM_PER_NM)} nm to go${minutes === undefined ? "" : `, ${duration(minutes)}`}`, size: 12, cls: "om", gap: 18 })
  }
  rows.push({ text: typeName(plane.type), size: 12, cls: "om", gap: 16 })
  for (const line of wrap(status.note, 24, 2)) rows.push({ text: line, size: 12, cls: "om", gap: 16 })
  // what is outside
  const isOverLand = air.land.some(ring => first.lon >= ring.west && first.lon <= ring.east && first.lat >= ring.south && first.lat <= ring.north && insideRing(ring, first))
  let nearest: { airport: Airport; km: number } | undefined
  for (const airport of air.airports) {
    if (!airport.isLarge || Math.abs(airport.lat - first.lat) > 8) continue
    const km = distanceKm(first, airport)
    if (nearest === undefined || km < nearest.km) nearest = { airport, km }
  }
  const side = (azimuth: number) => {
    const relative = angleDiff(azimuth, camera.heading)
    return Math.abs(relative) < 30 ? "ahead" : Math.abs(relative) > 150 ? "behind" : relative > 0 ? "to the right" : "to the left"
  }
  rows.push({ text: scene.inside !== undefined && scene.inside.cover >= 35 ? "in cloud" : isOverLand ? "over land" : "over water", size: 16, cls: "ot", gap: 30, weight: 600 })
  if (nearest !== undefined) {
    const words = wrap(`${grouped(nearest.km / KM_PER_NM)} nm from ${nearest.airport.iata || nearest.airport.code}${nearest.airport.city === "" ? "" : `, ${nearest.airport.city}`}`, 25, 2)
    words.forEach((line, index) => rows.push({ text: line, size: 12, cls: "om", gap: index === 0 ? 19 : 16, ...(index > 0 ? { drop: 3 } : {}) }))
  }
  // over high ground, how far above it the plane is
  if (!first.isGround && scene.ground > 100) rows.push({ text: `${grouped(Math.max(0, first.altitude - scene.ground * FT_PER_M))} ft above the ground`, size: 12, cls: "om", gap: 16, drop: 4 })
  rows.push({ text: sunAltitude > 0 ? `Sun ${whole(sunAltitude)}° up, ${side(sunAzimuth)}` : sunAltitude > -6 ? `Sun just down, ${side(sunAzimuth)}` : "night", size: 12, cls: "ot", gap: 21 })
  const moon = moonAt(now, first)
  if (moon.altitude > 0) rows.push({ text: `Moon ${whole(moon.lit * 100)}% lit, ${side(moon.azimuth)}`, size: 12, cls: "ot", gap: 17, drop: 2 })
  // the weather
  if (weather !== undefined) {
    const words = (layer: CloudLayer) => {
      const amount = layer.band === "high" ? (layer.cover >= 50 ? "cirrus, thick" : "cirrus") : layer.cover >= 85 ? "overcast" : layer.cover >= 50 ? "broken" : layer.cover >= 25 ? "scattered" : "few"
      const height = (feet: number) => (feet >= 18000 ? flightLevel(feet) : `${grouped(feet)}`)
      return `${amount} ${height(layer.base)}–${height(layer.top)}${layer.top < 18000 ? " ft" : ""}`
    }
    if (scene.layers.length === 0) rows.push({ text: "clear sky", size: 12, cls: "ot", gap: 23 })
    scene.layers.forEach((layer, index) => rows.push({ text: words(layer), size: 12, cls: "ot", gap: index === 0 ? 23 : 17, ...(index > 1 ? { drop: 5 } : {}) }))
    if (scene.precipitation !== undefined) rows.push({ text: scene.precipitation === "rain" ? "rain falling" : "snow falling", size: 12, cls: "ot", gap: 16 })
  }
  // the visibility and the air, on one row: without the weather, the standard
  // atmosphere's temperature, and it says so
  const seeing = weather?.visibility === undefined ? "" : `visibility ${weather.visibility >= 10_000 ? `${whole(weather.visibility / 1000)} km` : `${fixed(weather.visibility / 1000, 1)} km`}`
  const airWords = first.isGround ? "" : `${scene.temperature < 0 ? "−" : ""}${whole(Math.abs(scene.temperature))}°C${weather === undefined ? " (standard)" : ""}`
  const both = [seeing, airWords].filter(each => each !== "").join(", ")
  if (both !== "") rows.push({ text: both, size: 12, cls: "om", gap: 16 })
  if (!first.isGround && contrailOf(first.altitude, scene.temperature, humidityAt(weather, first.altitude)) !== undefined) rows.push({ text: "cold enough for contrails", size: 12, cls: "om", gap: 16, drop: 1 })
  // where it all comes from, as each source asks
  rows.push({ text: data.status === "simulated" ? "simulated flight" : "adsb.lol (ODbL)", size: 12, cls: "om", gap: 22 })
  if (weather !== undefined) rows.push({ text: "Weather data by", size: 12, cls: "om", gap: 16 }, { text: "Open-Meteo.com", size: 12, cls: "om", gap: 16 })
  if (townCount > 0) rows.push({ text: "towns: Natural Earth", size: 12, cls: "om", gap: 16 })
  if (isTerrain || (scene.ground > 100 && !first.isGround)) rows.push({ text: "terrain: NOAA ETOPO 2022", size: 12, cls: "om", gap: 16 })
  // the least needed rows give way while the card is too tall
  const heightOf = (list: readonly Row[]) => list.reduce((sum, row) => sum + row.gap, 0) + 10
  let kept = rows
  for (let rank = 1; rank <= 5 && heightOf(kept) > panel.vh; rank++) kept = kept.filter(row => row.drop !== rank)
  let y = 0
  const lines: string[] = []
  for (const row of kept) {
    y += row.gap
    lines.push(label(14, y, row.text, { size: row.size, cls: row.cls, ...(row.weight === undefined ? {} : { weight: row.weight }), ...(row.spacing === undefined ? {} : { spacing: row.spacing }) }))
    if (row.clock !== undefined) lines.push(label(panel.vw - 12, y, row.clock, { size: 12, anchor: "end", cls: "om" }))
  }
  return { vw: panel.vw, vh: y + 10, body: `<style>.oc{fill:#0a0d12;fill-opacity:.8}.ot{fill:#f1f5f9}.om{fill:#b6c2d1}.oa{fill:#f5b041}</style><rect x="0" y="0" width="${panel.vw}" height="${fixed(y + 10)}" rx="10" class="oc"/>${lines.join("")}` }
}
