// Air traffic: Area, the fifth view. Every plane over one place at once, on a
// top-down map: an airport close in, with its runways, taxiways and apron,
// the arrivals, the departures and the planes on the ground; a city, with its
// airports; or a country, with its outline. Each plane points its track and
// trails the positions it was heard at, and moves on by dead reckoning
// between loads, as the other views' planes do. The words are in the two
// gutters: the place, its codes, how many planes, an airport's arrivals and
// departures, the weather; and the planes on screen, which the pickers' "On
// screen now" lists too (hooks/now.ts), so one can be picked to follow on the
// map, since a backdrop cannot be clicked.
//
// The place is `air.area` (src/SETTINGS.md): an airport's ICAO or IATA code,
// a city or a country, set with /themes area; absent, the busiest airport near
// the place, as the tower picks it. Cities and countries come from
// scenes/air-places.json (Natural Earth, cut down by src/air/places.mjs),
// read only while this view is shown or /themes area looks a place up.
//
// Requests share hooks/air.ts's budget, answers and trails: one point query a
// load, at most once a minute, slower as the day's count grows and never past
// its daily ceiling. An airport is asked round as the tower asks (25 nm, so the
// two share an answer), a city round its middle, and a country wider than one
// 250 nm circle round up to four points in turn, one a load, each part's
// planes kept until its turn comes again; the card says what that covers. The
// weather at an airport or a city is one Open-Meteo request every 15 minutes.

import type { Feed, FeedContext, Get } from "./feeds"
import type { NowItem, NowSection, NowWrites } from "./now"
import { AIR_DATA_FILE, AIR_IDS, EARTH_KM, KM_PER_NM, aircraft, airSettingsOf, airWorldOf, angleDiff, approachOf, bearingOf, cachedRoute, defaultTower, distanceKm, localKm, nextDelay, noteSeen, pointUrl, predict, requestsToday, simulatedTower, trailOf, travel } from "./air"
import type { AirStatus, AirWorld, Airport, Fix, LatLon, Plane, Ring, Route } from "./air"
import { LEFT_FULL, fixed, grouped, label, nested, stripsOf, towerSpot, utcClock, wrap } from "./air-draw"
import type { Panel } from "./air-draw"
import { OPEN_METEO } from "./weather"

export const AREA_ID = AIR_IDS.area
export const PLACES_FILE = "air-places.json"
export const AUTO_WORDS: ReadonlySet<string> = new Set(["auto", "off", "default", "clear", "none"])

const RAD = Math.PI / 180

// ---------- the places: cities and countries ----------

export type City = { name: string; ascii: string; country: string; lat: number; lon: number; population: number }
// A point adsb.lol is asked round, and the city it is named for.
export type AreaPoint = { lat: number; lon: number; radiusNm: number; label: string }
export type Country = {
  code: string
  iso3: string
  name: string
  // lower case, as typed: its names and codes
  names: readonly string[]
  // the middle of its main body and that body's half width and half height, km
  center: LatLon
  halfEastKm: number
  halfNorthKm: number
  plan: readonly AreaPoint[]
  // the share of the body's land the plan covers
  share: number
  body: readonly Ring[]
  rest: readonly Ring[]
}
export type Places = { cities: readonly City[]; countries: readonly Country[]; byCode: ReadonlyMap<string, Country> }

type CountryRow = [string, string, string, string, number, number, number, number, [number, number, number, string][], number, number[][], number[][]]
type PlacesRaw = { unit: number; cities: [string, string, string, number, number, number][]; countries: CountryRow[] }

// Rings as src/air/places.mjs writes them: whole units, the first point
// absolute and the rest as steps.
function ringsOf(lines: readonly number[][], unit: number): Ring[] {
  return lines.map(line => {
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
      const lon = x / unit
      const lat = y / unit
      points[at] = lon
      points[at + 1] = lat
      west = Math.min(west, lon)
      east = Math.max(east, lon)
      south = Math.min(south, lat)
      north = Math.max(north, lat)
    }
    return { points, west, east, south, north }
  })
}

let held: { text: string; places: Places } | undefined

// The places file, parsed once per text.
export function placesOf(text: string): Places {
  if (held?.text === text) return held.places
  const raw = JSON.parse(text) as PlacesRaw
  const cities = raw.cities.map(([name, ascii, country, lat, lon, population]) => ({ name, ascii, country, lat, lon, population }))
  const countries = raw.countries.map(([code, iso3, name, names, lat, lon, halfEastKm, halfNorthKm, plan, share, body, rest]) => ({
    code,
    iso3,
    name,
    names: names.split("|"),
    center: { lat, lon },
    halfEastKm,
    halfNorthKm,
    plan: plan.map(([pointLat, pointLon, radiusNm, pointLabel]) => ({ lat: pointLat, lon: pointLon, radiusNm, label: pointLabel })),
    share,
    body: ringsOf(body, raw.unit),
    rest: ringsOf(rest, raw.unit),
  }))
  const byCode = new Map<string, Country>()
  for (const country of countries) {
    byCode.set(country.code, country)
    if (!byCode.has(country.iso3)) byCode.set(country.iso3, country)
  }
  const places = { cities, countries, byCode }
  held = { text, places }
  return places
}

export const loadedPlaces = (): Places | undefined => held?.places

// ---------- an area ----------

export type AreaKind = "airport" | "city" | "country"
export type Area = {
  kind: AreaKind
  // how air.area names it: "KSFO", "city:San Francisco, US", "country:US"
  id: string
  // the card's big word: SFO, San Francisco, United States
  title: string
  // the lines under it: the airport's name and town, a city's country
  detail: readonly string[]
  // "SFO · KSFO", "US", "US · USA"
  codes: string
  center: LatLon
  // half the map's height and, for a country, its half width, km; an
  // airport's field reaches fieldKm from its middle (0 for the others)
  halfKm: number
  fieldKm: number
  halfEastKm: number
  plan: readonly AreaPoint[]
  share: number
  airport?: string
  country?: string
  // chosen by default: the busiest airport near the place
  isAuto: boolean
}

// Words compared as typed: lower case, single spaces, accents dropped.
export const plain = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")

export function airportArea(airport: Airport, isAuto: boolean): Area {
  const ends = airport.runways.flatMap(runway => [runway.a, runway.b])
  // the map's middle is the middle of the runways, the field in the window's middle
  let center: LatLon = { lat: airport.lat, lon: airport.lon }
  if (ends.length > 0) {
    const lats = ends.map(end => end.lat)
    const lons = ends.map(end => end.lon)
    center = { lat: (Math.min(...lats) + Math.max(...lats)) / 2, lon: (Math.min(...lons) + Math.max(...lons)) / 2 }
  }
  const radius = ends.reduce((most, end) => Math.max(most, distanceKm(center, end)), 0.8)
  const halfKm = Math.max(6, radius * 2.4)
  const short = airport.iata || airport.code
  return {
    kind: "airport",
    id: airport.code,
    title: short,
    detail: [airport.name, ...(airport.city === "" ? [] : [airport.city])],
    codes: airport.iata === "" ? airport.code : `${airport.iata} · ${airport.code}`,
    center,
    halfKm,
    halfEastKm: halfKm * 1.8,
    fieldKm: radius,
    // the tower's own query, so the two views share one answer
    plan: [{ lat: airport.lat, lon: airport.lon, radiusNm: 25, label: short }],
    share: 1,
    airport: airport.code,
    isAuto,
  }
}

export function cityArea(city: City, places: Places): Area {
  const halfKm = city.population >= 5_000_000 ? 75 : city.population >= 1_000_000 ? 60 : 45
  const country = places.byCode.get(city.country)
  return {
    kind: "city",
    id: `city:${city.name}, ${city.country}`,
    title: city.name,
    detail: [country?.name ?? city.country],
    codes: city.country,
    center: { lat: city.lat, lon: city.lon },
    halfKm,
    halfEastKm: halfKm * 1.8,
    fieldKm: 0,
    plan: [{ lat: city.lat, lon: city.lon, radiusNm: Math.min(250, Math.round((halfKm * 2.2) / KM_PER_NM)), label: city.name }],
    share: 1,
    country: city.country,
    isAuto: false,
  }
}

export function countryArea(country: Country): Area {
  return {
    kind: "country",
    id: `country:${country.code}`,
    title: country.name,
    detail: [],
    codes: country.iso3 === country.code ? country.code : `${country.code} · ${country.iso3}`,
    center: country.center,
    // no closer than a city
    halfKm: Math.max(40, country.halfNorthKm),
    halfEastKm: Math.max(70, country.halfEastKm),
    fieldKm: 0,
    plan: country.plan,
    share: country.share,
    country: country.code,
    isAuto: false,
  }
}

// A country by one of its names or codes, exactly as typed.
export function countryNamed(text: string, places: Places): Country | undefined {
  const word = plain(text)
  if (word === "") return undefined
  return places.byCode.get(word.toUpperCase()) ?? places.countries.find(country => country.names.some(name => plain(name) === word))
}

// A city by its name, the biggest of that name first; "Paris, France" or
// "Portland, US" names the country too.
export function cityNamed(text: string, places: Places): City | undefined {
  const comma = text.lastIndexOf(",")
  const name = plain(comma < 0 ? text : text.slice(0, comma))
  const country = comma < 0 ? undefined : countryNamed(text.slice(comma + 1), places)
  if (name === "" || (comma >= 0 && country === undefined)) return undefined
  return places.cities.find(city => (country === undefined || city.country === country.code) && (plain(city.name) === name || (city.ascii !== "" && plain(city.ascii) === name)))
}

// The country words people type that are also airport codes.
const COUNTRY_WORDS: ReadonlySet<string> = new Set(["usa", "uae"])

// What /themes area and air.area name, most exact first: "airport:", "city:"
// or "country:" and a name; a country's two-letter code; an airport's ICAO
// or IATA code; a country's name; a city's (with its country after a comma
// when there are two); an airport's name; then the start of a city's or a
// country's name.
export function findArea(text: string, world: AirWorld, places: Places): Area | undefined {
  const said = text.trim()
  if (said === "") return undefined
  const kind = /^(airport|city|country):\s*(.*)$/i.exec(said)
  if (kind !== null) {
    const rest = kind[2] ?? ""
    const which = (kind[1] ?? "").toLowerCase()
    if (which === "airport") {
      const airport = world.byCode.get(rest.trim().toUpperCase())
      return airport === undefined ? undefined : airportArea(airport, false)
    }
    if (which === "country") {
      const country = countryNamed(rest, places)
      return country === undefined ? undefined : countryArea(country)
    }
    const city = cityNamed(rest, places)
    return city === undefined ? undefined : cityArea(city, places)
  }
  const word = plain(said)
  if (/^[a-z]{2}$/.test(word)) {
    const country = places.byCode.get(word.toUpperCase())
    if (country !== undefined) return countryArea(country)
  }
  if (/^[a-z0-9]{3,4}$/.test(word) && !COUNTRY_WORDS.has(word)) {
    const airport = world.byCode.get(word.toUpperCase())
    if (airport !== undefined) return airportArea(airport, false)
  }
  const country = countryNamed(said, places)
  if (country !== undefined) return countryArea(country)
  const city = cityNamed(said, places)
  if (city !== undefined) return cityArea(city, places)
  if (word.length >= 4) {
    const named = (airport: Airport) => plain(airport.name).includes(word)
    const airport = world.airports.find(each => each.isLarge && named(each)) ?? world.airports.find(named)
    if (airport !== undefined) return airportArea(airport, false)
  }
  if (word.length >= 3) {
    const city = places.cities.find(each => plain(each.name).startsWith(word) || (each.ascii !== "" && plain(each.ascii).startsWith(word)))
    if (city !== undefined) return cityArea(city, places)
    const country = places.countries.find(each => each.names.some(name => plain(name).startsWith(word)))
    if (country !== undefined) return countryArea(country)
  }
  return undefined
}

// air.area as saved, or undefined for Auto.
export function areaSettingOf(settings: Readonly<Record<string, unknown>>): string | undefined {
  const value = typeof settings.area === "string" ? settings.area.trim() : ""
  return value === "" || AUTO_WORDS.has(value.toLowerCase()) ? undefined : value
}
// air.recent: the areas chosen lately, newest first.
export const RECENT_MOST = 6
export function recentOf(settings: Readonly<Record<string, unknown>>): string[] {
  const list = Array.isArray(settings.recent) ? settings.recent : []
  return list.filter((each): each is string => typeof each === "string" && each.trim() !== "").slice(0, RECENT_MOST)
}

// The area for these settings: the one saved, else the busiest airport near
// the place; `missing` is a saved name that matched nothing.
export function areaFor(settings: Readonly<Record<string, unknown>>, world: AirWorld, places: Places, place: LatLon): { area: Area; missing?: string } {
  const wanted = areaSettingOf(settings)
  const found = wanted === undefined ? undefined : findArea(wanted, world, places)
  if (found !== undefined) return { area: found }
  const airport = defaultTower(world, place)
  const area: Area =
    airport === undefined
      ? { kind: "city", id: "here", title: "Here", detail: [], codes: "", center: place, halfKm: 60, halfEastKm: 108, fieldKm: 0, plan: [{ lat: place.lat, lon: place.lon, radiusNm: 71, label: "here" }], share: 1, isAuto: true }
      : airportArea(airport, true)
  return { area, ...(wanted === undefined ? {} : { missing: wanted }) }
}

// What the card says the queries cover.
export function coverWords(area: Area, parts?: readonly AreaPart[]): string {
  const [first] = area.plan
  if (first === undefined) return ""
  if (area.kind === "airport") return `within ${first.radiusNm} nm of ${area.title}`
  const share = area.share < 0.97 ? `, about ${Math.round(area.share * 100)}% of its land` : ""
  if (area.plan.length === 1) return `within ${first.radiusNm} nm of the middle${share}`
  const names = area.plan.map((point, index) => point.label || `point ${index + 1}`)
  const heard = parts === undefined ? area.plan.length : parts.filter(part => part.at > 0).length
  return `${area.plan.length} circles of 250 nm, asked in turn: ${names.join(", ")}${share}${heard < area.plan.length ? ` (${heard} heard so far)` : ""}`
}

// ---------- the weather ----------

export type AreaWeather = { at: number; celsius?: number; code?: number; windKt?: number; windFrom?: number; visibility?: number }
export const WEATHER_MS = 15 * 60_000
export const areaWeatherUrl = (at: LatLon): string =>
  `${OPEN_METEO}?latitude=${at.lat.toFixed(2)}&longitude=${at.lon.toFixed(2)}&current=temperature_2m,weather_code,wind_speed_10m,wind_direction_10m,visibility&wind_speed_unit=kn&timeformat=unixtime`

export function parseAreaWeather(text: string, now: number): AreaWeather | undefined {
  const raw = JSON.parse(text) as { current?: unknown }
  if (typeof raw.current !== "object" || raw.current === null) return undefined
  const current = raw.current as Record<string, unknown>
  const value = (key: string): number | undefined => (typeof current[key] === "number" && Number.isFinite(current[key]) ? (current[key] as number) : undefined)
  const celsius = value("temperature_2m")
  const code = value("weather_code")
  if (celsius === undefined && code === undefined) return undefined
  const windKt = value("wind_speed_10m")
  const windFrom = value("wind_direction_10m")
  const visibility = value("visibility")
  return { at: now, ...(celsius === undefined ? {} : { celsius }), ...(code === undefined ? {} : { code }), ...(windKt === undefined ? {} : { windKt }), ...(windFrom === undefined ? {} : { windFrom }), ...(visibility === undefined ? {} : { visibility }) }
}

// The WMO weather code in a few words.
export function skyWords(code: number | undefined): string {
  if (code === undefined) return ""
  if (code === 0) return "clear"
  if (code === 1) return "mostly clear"
  if (code === 2) return "partly cloudy"
  if (code === 3) return "overcast"
  if (code === 45 || code === 48) return "fog"
  if (code >= 51 && code <= 57) return "drizzle"
  if (code >= 61 && code <= 67) return "rain"
  if (code >= 71 && code <= 77) return "snow"
  if (code >= 80 && code <= 82) return "showers"
  if (code === 85 || code === 86) return "snow showers"
  if (code >= 95) return "thunderstorm"
  return ""
}

// The weather as the card's two lines: "12°C · 54°F · overcast" and "wind 280° 14 kt · vis 10+ km".
export function weatherLines(weather: AreaWeather | undefined): string[] {
  if (weather === undefined) return []
  const first = [weather.celsius === undefined ? "" : `${Math.round(weather.celsius)}°C · ${Math.round((weather.celsius * 9) / 5 + 32)}°F`, skyWords(weather.code)].filter(each => each !== "").join(" · ")
  const wind = weather.windKt === undefined ? "" : weather.windKt < 3 ? "wind calm" : `wind ${String(Math.round((weather.windFrom ?? 0) / 10) * 10 || 360).padStart(3, "0")}° ${Math.round(weather.windKt)} kt`
  const sight = weather.visibility === undefined ? "" : weather.visibility >= 10_000 ? "vis 10+ km" : `vis ${fixed(weather.visibility / 1000, weather.visibility < 2000 ? 1 : 0)} km`
  const second = [wind, sight].filter(each => each !== "").join(" · ")
  return [first, second].filter(each => each !== "")
}

// ---------- a load ----------

export type AreaPart = { at: number; planes: readonly Plane[] }
export type AreaData = {
  fetchedAt: number
  nextMs: number
  status: AirStatus
  // why it is not live, or nothing
  note: string
  area: Area
  // what each point of the plan last brought, in the plan's order
  parts: readonly AreaPart[]
  // the point this load asked round
  asked: number
  // degrees the map is turned clockwise: an airport's runway in use points
  // up the right gutter, so its arrivals come up it from below and its
  // departures leave out of its top; a country wider than it is tall a
  // quarter round, so it runs up the gutter; 0, north up, elsewhere
  turn: number
  // that runway end, when it is known
  landing?: string
  // every plane held, the newest sighting of each
  traffic: readonly Plane[]
  weather?: AreaWeather
  // a saved area that matched nothing, shown in the card
  missing?: string
  requests: number
}

// Each area's parts, kept across loads so a country's other parts stay while
// one is asked; and the weather by place.
const stash = new Map<string, AreaPart[]>()
const turns = new Map<string, { end: string; heading: number }>()
const weathers = new Map<string, { askedAt: number; weather?: AreaWeather }>()
// Forgets them, for tests.
export function resetArea(): void {
  stash.clear()
  turns.clear()
  weathers.clear()
}

// How long a plane is kept after it was heard: six minutes, or as long as a
// country's turn round its parts takes, and three minutes more.
export const keepMs = (area: Area): number => Math.max(6, area.plan.length + 3) * 60_000
const minutesAgo = (now: number, at: number) => Math.max(1, Math.round((now - at) / 60_000))

export async function loadArea(get: Get, context: Pick<FeedContext, "place" | "now" | "settings" | "file">): Promise<AreaData> {
  const { now, place } = context
  const world = airWorldOf(await context.file(AIR_DATA_FILE))
  const places = placesOf(await context.file(PLACES_FILE))
  const { area, missing } = areaFor(context.settings, world, places, place)
  const before = requestsToday(now)
  const kept = stash.get(area.id)
  const parts: AreaPart[] = kept !== undefined && kept.length === area.plan.length ? [...kept] : area.plan.map(() => ({ at: 0, planes: [] }))
  // the point asked longest ago
  let asked = 0
  parts.forEach((part, index) => {
    if (part.at < (parts[asked]?.at ?? 0)) asked = index
  })
  let why = ""
  const point = area.plan[asked]
  if (point !== undefined) {
    try {
      const planes = await aircraft(get, pointUrl(point, point.radiusNm), now)
      noteSeen(planes)
      parts[asked] = { at: now, planes }
    } catch (error) {
      const said = String(error)
      why = /429/.test(said) ? "adsb.lol asked to slow down" : /requests are spent/.test(said) ? "the day's adsb.lol requests are spent" : "adsb.lol did not answer"
    }
  }
  stash.set(area.id, parts)
  const byHex = new Map<string, Plane>()
  for (const part of parts) {
    for (const plane of part.planes) {
      if (now - plane.at > keepMs(area)) continue
      const other = byHex.get(plane.hex)
      if (other === undefined || plane.at > other.at) byHex.set(plane.hex, plane)
    }
  }
  const traffic = [...byHex.values()]
  const newest = parts.reduce((most, part) => Math.max(most, part.at), 0)
  const status: AirStatus = why === "" ? "live" : traffic.length > 0 ? "estimated" : "simulated"
  const note = why === "" ? (traffic.length === 0 ? `no planes heard over ${area.title} now` : "") : status === "estimated" ? `${why}; traffic as heard ${minutesAgo(now, newest)} min ago` : why
  // the weather at an airport or a city, every quarter of an hour
  let weather: AreaWeather | undefined
  if (area.kind !== "country") {
    const key = `${area.center.lat.toFixed(1)},${area.center.lon.toFixed(1)}`
    let entry = weathers.get(key)
    if (entry === undefined || now - entry.askedAt >= WEATHER_MS) {
      let fresh: AreaWeather | undefined
      try {
        fresh = parseAreaWeather(await get(areaWeatherUrl(area.center)), now)
      } catch {
        // the last reading stays; asked again in a quarter of an hour
      }
      entry = { askedAt: now, ...((fresh ?? entry?.weather) === undefined ? {} : { weather: fresh ?? entry?.weather }) }
      weathers.set(key, entry)
    }
    // a reading three hours old no longer says what it is like now
    weather = entry.weather !== undefined && now - entry.weather.at < 3 * 3600_000 ? entry.weather : undefined
  }
  // an airport's map turned to its runway in use, kept while it stays in use
  const airport = area.airport === undefined ? undefined : world.byCode.get(area.airport)
  const runway = airport === undefined ? undefined : runwayInUse(airport, status === "simulated" ? simulatedArea(area, world, now) : traffic, now, weather)
  const last = turns.get(area.id)
  const inUse = runway !== undefined && last !== undefined && Math.abs(angleDiff(last.heading, runway.heading)) < 30 ? last : runway
  if (inUse !== undefined) turns.set(area.id, inUse)
  return {
    fetchedAt: now,
    nextMs: nextDelay(now, why !== ""),
    status,
    note,
    area,
    parts,
    asked,
    turn: inUse !== undefined ? Math.round(((((0 - inUse.heading) % 360) + 540) % 360) - 180) : isTurned(area) ? 90 : 0,
    ...(inUse === undefined ? {} : { landing: inUse.end }),
    traffic,
    ...(weather === undefined ? {} : { weather }),
    ...(missing === undefined ? {} : { missing }),
    requests: requestsToday(now) - before,
  }
}

// The runway end in use: the one most planes are lined up on now, else the
// one most nearly into the wind, else the longest runway's first end.
export function runwayInUse(airport: Airport, planes: readonly Plane[], now: number, weather?: AreaWeather): { end: string; heading: number } | undefined {
  const ends = airport.runways.flatMap(runway => [
    { end: runway.a.ident, heading: bearingOf(runway.a, runway.b), length: runway.length },
    { end: runway.b.ident, heading: bearingOf(runway.b, runway.a), length: runway.length },
  ])
  if (ends.length === 0) return undefined
  const counts = new Map<string, number>()
  for (const plane of planes) {
    const final = approachOf({ ...plane, ...predict(plane, now, airport) }, airport)
    if (final !== undefined) counts.set(final.end.ident, (counts.get(final.end.ident) ?? 0) + 1)
  }
  const busiest = [...counts].sort((a, b) => b[1] - a[1])[0]
  const used = busiest === undefined ? undefined : ends.find(each => each.end === busiest[0])
  if (used !== undefined) return { end: used.end, heading: used.heading }
  const wind = weather?.windKt !== undefined && weather.windKt >= 3 ? weather.windFrom : undefined
  const pick = [...ends].sort((a, b) => (wind === undefined ? b.length - a.length : Math.abs(angleDiff(a.heading, wind)) - Math.abs(angleDiff(b.heading, wind))))[0]
  return pick === undefined ? undefined : { end: pick.end, heading: pick.heading }
}

// ---------- the simulated traffic ----------

function hashOf(text: string): number {
  let hash = 0x811c9dc5
  for (let at = 0; at < text.length; at++) hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193) >>> 0
  return hash
}

// A clearly marked stand-in when there is no live data, the same at the same
// moment in every drawing: at an airport the tower's flow of arrivals and
// departures and a few planes passing high; over a city or a country, planes
// crossing it on straight tracks at cruise, each on its own clock.
export function simulatedArea(area: Area, world: AirWorld, now: number): Plane[] {
  const out: Plane[] = []
  const airport = area.airport === undefined ? undefined : world.byCode.get(area.airport)
  if (airport !== undefined) out.push(...simulatedTower(airport, now))
  const count = area.kind === "airport" ? 6 : area.kind === "city" ? 22 : 36
  const spanKm = 2.6 * Math.max(area.halfKm, area.kind === "country" ? area.halfEastKm : area.halfKm)
  for (let index = 0; index < count; index++) {
    const seed = hashOf(`${area.id}:${index}`)
    const track = seed % 360
    const across = (((seed >>> 9) % 1000) / 1000 - 0.5) * 1.6 * area.halfKm
    const speed = 380 + ((seed >>> 5) % 100)
    const periodMs = (spanKm / (speed * KM_PER_NM)) * 3600_000
    const phase = ((now + (seed % 997) * 7919) % periodMs) / periodMs
    const spot = travel(travel(area.center, track + 90, across), track, (phase - 0.5) * spanKm)
    out.push({ hex: `sim${index}`, callsign: `SIM${600 + index}`, registration: "", type: index % 4 === 0 ? "B789" : "A320", category: index % 4 === 0 ? "A5" : "A3", lat: spot.lat, lon: spot.lon, altitude: 24000 + ((seed >>> 3) % 15) * 1000, isGround: false, speed, track, heading: track, rate: 0, turn: 0, modes: [], squawk: "", at: now })
  }
  return out
}

// ---------- what is on screen ----------

// What a plane is doing, for its color and its words.
export type Flow = "arrival" | "departure" | "over" | "ground"
// `field`: the airport its dead reckoning lands it on or takes it off from
export type ShownPlane = { plane: Plane; fix: Fix; x: number; y: number; km: number; flow: Flow; words: string; field?: Airport }

// The map is the subject, so it is framed in the right gutter at any window
// size (13% of the window, GUTTER_UNITS units across, a unit a px at 1440
// wide, and FIELD_TALL units tall), cut to that frame, so nothing lies under
// the chat; the words are in the left gutter. An airport's field fills the
// frame's width, turned so its approaches and departures run up it; a city's
// circle fills its width, north up; a country fills it too, turned a quarter
// round when it is wider than it is tall, so its long side runs up the
// gutter.
export type MapBox = { left: number; right: number; top: number; bottom: number }
export const GUTTER_UNITS = 187
export const boxOf = (_area: Area): MapBox => ({ left: -110, right: 110, top: -265, bottom: 265 })
// Planes in this box are drawn first: the frame itself.
const innerOf = (_area: Area): MapBox => ({ left: -93, right: 93, top: -250, bottom: 250 })
// A country wider than it is tall is turned to run up the gutter.
export const isTurned = (area: Area): boolean => area.kind === "country" && area.halfEastKm > 1.3 * area.halfKm
// half the frame across and down, less a margin, in its units
const ACROSS = 86
const DOWN = 236
export const isInBox = (box: MapBox, x: number, y: number): boolean => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
export const scaleOf = (area: Area): number =>
  area.kind === "airport"
    ? GUTTER_UNITS / (1.5 * area.fieldKm + 0.4)
    : area.kind === "country"
      ? isTurned(area)
        ? Math.min(DOWN / area.halfEastKm, ACROSS / area.halfKm)
        : Math.min(ACROSS / area.halfEastKm, DOWN / area.halfKm)
      : ACROSS / area.halfKm
// The map's own svg in the right gutter, framed as tall as the gutter in a
// 2200 by 1000 window (FIELD_TALL units) and cut to that frame.
export const FIELD_TALL = 500
const fieldFrame = `x="-93.5" y="${-FIELD_TALL / 2}" width="187" height="${FIELD_TALL}" rx="10"`
export const mapOpen = (_area: Area): string =>
  `<svg x="79%" y="9%" width="13%" height="77%" viewBox="-93.5 ${-FIELD_TALL / 2} 187 ${FIELD_TALL}" preserveAspectRatio="xMidYMin meet" class="mv"><clipPath id="af"><rect ${fieldFrame}/></clipPath><g clip-path="url(#af)"><rect ${fieldFrame} class="se"/>`
const mapClose = (_area: Area): string => `</g><rect ${fieldFrame} class="ff"/></svg>`
const reachKmOf = (area: Area): number => {
  const box = boxOf(area)
  return Math.hypot(Math.max(-box.left, box.right), Math.max(-box.top, box.bottom)) / scaleOf(area)
}
// At most this many planes are drawn, spread over the map.
export const DRAWN_MOST = 150

const flightLevel = (feet: number) => (feet >= 18000 ? `FL${String(Math.round(feet / 100)).padStart(3, "0")}` : `${grouped(Math.round(feet / 100) * 100)} ft`)
const arrow = (rate: number) => (rate > 300 ? "↑" : rate < -300 ? "↓" : "")
export const heightWords = (plane: Plane, fix: Fix): string => (fix.isGround ? "on the ground" : `${flightLevel(fix.altitude)} ${arrow(plane.rate)}`.trim())

// Where a point is on the map: km east and north of the middle, scaled and
// turned.
export function projector(area: Area, turn: number): (point: LatLon) => [number, number] {
  const scale = scaleOf(area)
  const cos = Math.cos(turn * RAD)
  const sin = Math.sin(turn * RAD)
  return point => {
    const [east, north] = localKm(area.center, point)
    const x = east * scale
    const y = -north * scale
    return [x * cos - y * sin, x * sin + y * cos]
  }
}

// The airports the map shows, by how much of them is in reach.
export function airportsIn(area: Area, world: AirWorld): Airport[] {
  const reachKm = reachKmOf(area)
  return world.airports.filter(airport => Math.abs(airport.lat - area.center.lat) < reachKm / 100 && distanceKm(area.center, airport) < reachKm && (area.kind !== "country" || airport.isLarge))
}

// Every plane the drawing shows, where it is now, what it is doing, and the
// planes heard in all; the same list the right gutter and "On screen now"
// give. Planes are spread over the map, one to each small square first, the
// middle first, so a crowded area still shows its shape.
export function areaPlanes(data: AreaData, world: AirWorld, now: number, most = DRAWN_MOST): { planes: ShownPlane[]; total: number; arrivals: number; departures: number; ground: number } {
  const area = data.area
  const source = data.status === "simulated" ? simulatedArea(area, world, now) : data.traffic
  const project = projector(area, data.turn)
  const box = boxOf(area)
  const inner = innerOf(area)
  const airport = area.airport === undefined ? undefined : world.byCode.get(area.airport)
  const fields = area.kind === "country" ? [] : airportsIn(area, world).filter(each => each.runways.length > 0)
  const fieldOf = (plane: Plane): Airport | undefined => {
    if (airport !== undefined) return airport
    let best: { airport: Airport; km: number } | undefined
    for (const each of fields) {
      const km = distanceKm(each, plane)
      if (km < 30 && (best === undefined || km < best.km)) best = { airport: each, km }
    }
    return best?.airport
  }
  // an airport's arrivals and departures as its tower sorts them
  const arrivals = new Map<string, string>()
  const departures = new Map<string, string>()
  if (airport !== undefined) {
    const routes: Record<string, Route> = {}
    for (const plane of source) {
      const route = plane.callsign === "" ? undefined : cachedRoute(plane.callsign, now)?.route
      if (route !== undefined) routes[plane.callsign] = route
    }
    const strips = stripsOf(airport, source, routes, now)
    for (const strip of strips.arrivals) arrivals.set(strip.plane.hex, strip.words)
    for (const strip of strips.departures) departures.set(strip.plane.hex, strip.words)
  }
  const all: ShownPlane[] = []
  for (const plane of source) {
    const field = fieldOf(plane)
    const fix = predict(plane, now, field)
    const [x, y] = project(fix)
    if (!isInBox(box, x, y)) continue
    let flow: Flow = fix.isGround ? "ground" : "over"
    let words = heightWords(plane, fix)
    if (airport !== undefined) {
      const arriving = arrivals.get(plane.hex)
      const leaving = departures.get(plane.hex)
      if (arriving !== undefined) {
        flow = "arrival"
        words = arriving.toLowerCase()
      } else if (leaving !== undefined) {
        flow = "departure"
        words = leaving.toLowerCase()
      }
      if (fix.isGround && fix.speed < 3) flow = "ground"
    } else if (!fix.isGround && fix.altitude < 12000 && plane.rate < -400) flow = "arrival"
    else if (!fix.isGround && fix.altitude < 14000 && plane.rate > 400) flow = "departure"
    all.push({ plane, fix, x, y, km: distanceKm(area.center, fix), flow, words, ...(field === undefined ? {} : { field }) })
  }
  // one to a square first, the middle's squares first, then again
  const isInner = (each: ShownPlane) => isInBox(inner, each.x, each.y)
  const squares = new Map<string, ShownPlane[]>()
  for (const each of [...all].sort((a, b) => Number(isInner(b)) - Number(isInner(a)) || a.km - b.km)) {
    const key = `${Math.floor(each.x / 36)},${Math.floor(each.y / 36)}`
    const list = squares.get(key) ?? []
    list.push(each)
    squares.set(key, list)
  }
  const picked: ShownPlane[] = []
  for (let round = 0; picked.length < most; round++) {
    let isAny = false
    for (const list of squares.values()) {
      const each = list[round]
      if (each === undefined) continue
      isAny = true
      if (picked.length < most) picked.push(each)
    }
    if (!isAny) break
  }
  return {
    planes: listOrder(picked, airport !== undefined),
    total: all.length,
    arrivals: all.filter(each => each.flow === "arrival").length,
    departures: all.filter(each => each.flow === "departure").length,
    ground: all.filter(each => each.fix.isGround).length,
  }
}

// The order the lists give: at an airport its arrivals, then its departures,
// then the rest; elsewhere the nearest the middle first; the ground last.
function listOrder(planes: readonly ShownPlane[], isAirport: boolean): ShownPlane[] {
  const rank: Record<Flow, number> = isAirport ? { arrival: 0, departure: 1, over: 2, ground: 3 } : { arrival: 0, departure: 0, over: 0, ground: 1 }
  return [...planes].sort((a, b) => rank[a.flow] - rank[b.flow] || a.km - b.km)
}

// ---------- the drawing ----------

type Context = Pick<FeedContext, "look" | "now" | "place" | "settings">
type Point2 = [number, number]

export type Palette = { sea: string; land: string; coast: string; border: string; countryFill: string; countryEdge: string; cover: string; field: string; apron: string; taxiway: string; runway: string; centre: string; plane: string; outline: string; arrival: string; departure: string; over: string; ground: string; text: string; muted: string; accent: string; card: string }
// A chart at night and a paper chart by day, both the mod's own.
export const NIGHT: Palette = { sea: "#060c13", land: "#1a2a3b", coast: "#34495e", border: "#3a5066", countryFill: "#1b2c3e", countryEdge: "#6a87a3", cover: "#2e475e", field: "#1b2a35", apron: "#2a3a47", taxiway: "#3e505f", runway: "#9fabb7", centre: "#e8edf2", plane: "#f3eee2", outline: "#09111a", arrival: "#f2a541", departure: "#5cc8e6", over: "#a9b5c1", ground: "#7d8a98", text: "#e6edf3", muted: "#a2b2c2", accent: "#f2a541", card: "#0c1620" }
export const DAY: Palette = { sea: "#d2e1eb", land: "#f3efe4", coast: "#9cb1bf", border: "#aebdc9", countryFill: "#ebe2cc", countryEdge: "#7f90a0", cover: "#8ea5b7", field: "#e3dfd0", apron: "#cdc8ba", taxiway: "#b5b0a2", runway: "#56606b", centre: "#f7f5ef", plane: "#1f2a36", outline: "#f3efe4", arrival: "#c05a12", departure: "#0f7d97", over: "#5c6c7c", ground: "#8b96a1", text: "#1e293b", muted: "#4b5563", accent: "#c05a12", card: "#f8fafc" }
export function rules(c: Palette): string {
  return (
    `.se{fill:${c.sea}}.ld{fill:${c.land};stroke:${c.coast};stroke-width:1;stroke-linejoin:round}.bd{fill:none;stroke:${c.border};stroke-width:1;stroke-dasharray:5 3}` +
    `.cf{fill:${c.countryFill};stroke:${c.countryEdge};stroke-width:1.4;stroke-linejoin:round}.cv{fill:none;stroke:${c.cover};stroke-width:1;stroke-dasharray:3 6}.cn{stroke-width:1.8}` +
    `.fd{fill:${c.field}}.an{fill:${c.apron}}.tw{fill:none;stroke:${c.taxiway};stroke-linecap:round;stroke-linejoin:round}.rw{stroke:${c.runway}}.rc{fill:none;stroke:${c.centre};stroke-width:.8;stroke-dasharray:6 5;stroke-opacity:.75}` +
    `.ar{fill:none;stroke:${c.runway};stroke-width:2;stroke-linecap:round}.ak{fill:none;stroke:${c.runway};stroke-width:1.2}.ad{fill:${c.runway}}` +
    `.qa{fill:${c.arrival}}.qd{fill:${c.departure}}.qo{fill:${c.plane}}.qg{fill:${c.ground}}.qa,.qd,.qo,.qg{stroke:${c.outline};stroke-width:1.2;paint-order:stroke;stroke-linejoin:round}` +
    `.ka,.kd,.ko,.kg{fill:none;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;stroke-opacity:.8}.ka{stroke:${c.arrival}}.kd{stroke:${c.departure}}.ko{stroke:${c.over};stroke-opacity:.5}.kg{stroke:${c.ground}}.kz{stroke-dasharray:2 3}` +
    `.ff{fill:none;stroke:${c.coast};stroke-width:1.5}.tx{fill:${c.text}}.tm{fill:${c.muted}}.ac{fill:${c.accent}}.cd{fill:${c.card};fill-opacity:.9}.sa{fill:${c.arrival}}.sd{fill:${c.departure}}.so{fill:${c.plane};stroke:${c.muted};stroke-width:.8}.sg{fill:${c.ground}}.bs{stop-color:${c.sea}}`
  )
}
const styleOf = (look: Context["look"]): string => (look === "dark" ? rules(NIGHT) : look === "light" ? rules(DAY) : `${rules(DAY)}@media (prefers-color-scheme: dark){${rules(NIGHT)}}`)
const FONTS = "text{font-family:ui-sans-serif,system-ui,-apple-system,Helvetica,Arial,sans-serif}.mo{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}"
const REDUCED = "@media (prefers-reduced-motion: reduce){*{animation:none!important}}"

// A plane from above, nose up, 16 units long: the mod's own outline.
export const PLANE = "M0-8C.8-8 1.1-7 1.1-5.6V-2.4L7.4 1V2.4L1.1.9V4.6L3.4 6.4V7.5L0 6.8-3.4 7.5V6.4L-1.1 4.6V.9L-7.4 2.4V1L-1.1-2.4V-5.6C-1.1-7-.8-8 0-8Z"
const WIDE = /^(A3[3-5]\d|A38\d|B74\d|B76\d|B77\w|B78\d|IL96|A124|MD11)$/

const whole = (value: number) => fixed(value, 0)

// Ramer-Douglas-Peucker over screen points.
function simplify(points: readonly Point2[], tolerance: number): Point2[] {
  if (points.length < 3) return [...points]
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length > 0) {
    const [first, last] = stack.pop() ?? [0, 0]
    const [ax, ay] = points[first] ?? [0, 0]
    const [bx, by] = points[last] ?? [0, 0]
    const length = Math.hypot(bx - ax, by - ay)
    let farthest = -1
    let most = 0
    for (let at = first + 1; at < last; at++) {
      const [px, py] = points[at] ?? [0, 0]
      const distance = length === 0 ? Math.hypot(px - ax, py - ay) : Math.abs((by - ay) * px - (bx - ax) * py + bx * ay - by * ax) / length
      if (distance > most) {
        most = distance
        farthest = at
      }
    }
    if (farthest >= 0 && most > tolerance) {
      keep[farthest] = 1
      stack.push([first, farthest], [farthest, last])
    }
  }
  return points.filter((_, at) => keep[at] === 1)
}

// A ring cut to the drawn box (Sutherland-Hodgman on its four sides).
function clipToBox(points: readonly Point2[], box: MapBox): Point2[] {
  let out: Point2[] = [...points]
  const { left, right, top, bottom } = box
  const sides: [(point: Point2) => boolean, (a: Point2, b: Point2) => Point2][] = [
    [([x]) => x >= left, (a, b) => [left, a[1] + ((b[1] - a[1]) * (left - a[0])) / (b[0] - a[0])]],
    [([x]) => x <= right, (a, b) => [right, a[1] + ((b[1] - a[1]) * (right - a[0])) / (b[0] - a[0])]],
    [([, y]) => y >= top, (a, b) => [a[0] + ((b[0] - a[0]) * (top - a[1])) / (b[1] - a[1]), top]],
    [([, y]) => y <= bottom, (a, b) => [a[0] + ((b[0] - a[0]) * (bottom - a[1])) / (b[1] - a[1]), bottom]],
  ]
  for (const [isInside, crossing] of sides) {
    if (out.length === 0) break
    const next: Point2[] = []
    for (let at = 0; at < out.length; at++) {
      const current = out[at] ?? [0, 0]
      const previous = out[(at + out.length - 1) % out.length] ?? [0, 0]
      if (isInside(current)) {
        if (!isInside(previous)) next.push(crossing(previous, current))
        next.push(current)
      } else if (isInside(previous)) next.push(crossing(previous, current))
    }
    out = next
  }
  return out
}

// Numbers joined as path data needs them: a minus sign is its own separator.
const joined = (numbers: readonly number[]): string => numbers.reduce((out: string, value, index) => out + (index === 0 || value < 0 ? "" : " ") + String(value), "")
// Points as path data in whole px: the first absolute, the rest as steps
// between the rounded points, so the steps add up with no drift.
function pathOf(points: readonly Point2[], isClosed: boolean): string {
  if (points.length < 2) return ""
  const rounded = points.map(([x, y]): Point2 => [Math.round(x), Math.round(y)])
  const steps: number[] = []
  for (let at = 1; at < rounded.length; at++) {
    const [x, y] = rounded[at] ?? [0, 0]
    const [px, py] = rounded[at - 1] ?? [0, 0]
    if (x === px && y === py) continue
    steps.push(x - px, y - py)
  }
  const [x0, y0] = rounded[0] ?? [0, 0]
  return `M${joined([x0, y0])}l${joined(steps)}${isClosed ? "z" : ""}`
}

type Vec = [number, number, number]
const vecOf = (point: LatLon): Vec => [Math.cos(point.lat * RAD) * Math.cos(point.lon * RAD), Math.cos(point.lat * RAD) * Math.sin(point.lon * RAD), Math.sin(point.lat * RAD)]

// A ring's points held to the cap of the globe within `radius` (radians) of
// the middle: a point farther out moves in along its own great circle to the
// cap's edge, so a continent's far side folds flat there instead of joining
// its exits by chords across the map (as hooks/air-draw.ts's maps do).
function ringInCap(ring: Ring, center: Vec, radius: number): LatLon[] {
  const reach = Math.min(radius, 80 * RAD)
  const limit = Math.cos(reach)
  const out: LatLon[] = []
  for (let at = 0; at + 1 < ring.points.length; at += 2) {
    const point = { lon: ring.points[at] ?? 0, lat: ring.points[at + 1] ?? 0 }
    const p = vecOf(point)
    const along = p[0] * center[0] + p[1] * center[1] + p[2] * center[2]
    if (along >= limit) {
      out.push(point)
      continue
    }
    const side: Vec = [p[0] - along * center[0], p[1] - along * center[1], p[2] - along * center[2]]
    const length = Math.hypot(...side) || 1
    const [x, y, z] = [0, 1, 2].map(axis => limit * (center[axis] ?? 0) + Math.sin(reach) * ((side[axis] ?? 0) / length)) as Vec
    out.push({ lat: Math.asin(Math.min(1, Math.max(-1, z))) / RAD, lon: Math.atan2(y, x) / RAD })
  }
  return out
}

// Rings as one path in the map's px, each cut to the drawn box.
function ringsPath(rings: readonly Ring[], area: Area, at: (point: LatLon) => Point2, tolerance: number): string {
  const reachKm = reachKmOf(area)
  const box = boxOf(area)
  const center = vecOf(area.center)
  const latReach = reachKm / 111 + 1
  const lonReach = Math.min(180, reachKm / (111 * Math.max(0.05, Math.cos(area.center.lat * RAD))) + 1)
  let out = ""
  for (const ring of rings) {
    if (ring.north < area.center.lat - latReach || ring.south > area.center.lat + latReach) continue
    if (lonReach < 180 && Math.abs(angleDiff((ring.west + ring.east) / 2, area.center.lon)) - (ring.east - ring.west) / 2 > lonReach) continue
    const points = ringInCap(ring, center, (reachKm * 1.3) / EARTH_KM).map(at)
    const cut = clipToBox(points, box)
    if (cut.length < 3) continue
    // an island smaller than a few px is left out
    const xs = cut.map(([x]) => x)
    const ys = cut.map(([, y]) => y)
    if (Math.max(...xs) - Math.min(...xs) < 3 && Math.max(...ys) - Math.min(...ys) < 3) continue
    const thin = simplify([...cut, cut[0] ?? [0, 0]], tolerance)
    if (thin.length < 4) continue
    out += pathOf(thin.slice(0, -1), true)
  }
  return out
}

// The hull of a few points, for an airfield's outline.
function convexHull(points: readonly Point2[]): Point2[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (sorted.length < 3) return sorted
  const turn = (o: Point2, a: Point2, b: Point2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const half = (list: readonly Point2[]) => {
    const out: Point2[] = []
    for (const point of list) {
      while (out.length >= 2 && turn(out[out.length - 2] ?? point, out[out.length - 1] ?? point, point) <= 0) out.pop()
      out.push(point)
    }
    return out.slice(0, -1)
  }
  return [...half(sorted), ...half([...sorted].reverse())]
}

// The airfield from above: the field round its runways and tower, the apron
// before the tower, a parallel taxiway on the tower's side of each runway
// with its links (as hooks/air-draw.ts's tower lays them out, since
// OurAirports has no taxiways), the runways to scale with their centrelines.
// The spotter's map draws it too (hooks/air-spotter.ts), with `site` the
// gates it found: the apron round them, the taxiways on their side; or, where
// OpenStreetMap has the field (`isOsm`), only the field and its runways,
// which the spotter draws OpenStreetMap's taxiways and aprons over.
export function airfield(airport: Airport, at: (point: LatLon) => Point2, scale: number, site?: { at: LatLon; apron: readonly LatLon[]; isOsm?: boolean }): string {
  if (airport.runways.length === 0) return `<circle cx="${whole(at(airport)[0])}" cy="${whole(at(airport)[1])}" r="6" class="ak"/>`
  const { at: towerAt, heading } = towerSpot(airport)
  const tower = at(towerAt)
  const gates = site === undefined ? tower : at(site.at)
  const ends = airport.runways.flatMap(runway => [at(runway.a), at(runway.b)])
  const hull = convexHull([tower, ...ends, ...(site === undefined ? [] : site.apron.map(at))])
  const middle: Point2 = [hull.reduce((sum, [x]) => sum + x, 0) / hull.length, hull.reduce((sum, [, y]) => sum + y, 0) / hull.length]
  const field = hull.map(([x, y]): Point2 => {
    const length = Math.hypot(x - middle[0], y - middle[1]) || 1
    return [x + ((x - middle[0]) / length) * 0.6 * scale, y + ((y - middle[1]) / length) * 0.6 * scale]
  })
  // the apron: toward the field from the tower, and across, laid out on the ground
  const spot = (forward: number, across: number): Point2 => at(travel(travel(towerAt, heading, forward), heading + 90, across))
  const apron = site === undefined ? [spot(0.12, -0.5), spot(0.12, 0.5), spot(0.36, 0.5), spot(0.36, -0.5)] : site.apron.map(at)
  let taxiways = ""
  let centres = ""
  let runways = ""
  for (const runway of airport.runways) {
    const a = at(runway.a)
    const b = at(runway.b)
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    const normal: Point2 = [-(b[1] - a[1]) / length, (b[0] - a[0]) / length]
    const side = normal[0] * (gates[0] - a[0]) + normal[1] * (gates[1] - a[1]) > 0 ? 1 : -1
    const off = (share: number, km: number): Point2 => [a[0] + (b[0] - a[0]) * share + normal[0] * side * km * scale, a[1] + (b[1] - a[1]) * share + normal[1] * side * km * scale]
    const width = Math.max(3.5, (runway.width / 3280.84) * scale)
    taxiways += `M${whole(off(0.03, 0.19)[0])} ${whole(off(0.03, 0.19)[1])}L${whole(off(0.97, 0.19)[0])} ${whole(off(0.97, 0.19)[1])}`
    const links = Math.max(2, Math.round(length / scale / 0.9))
    for (let link = 0; link <= links; link++) {
      const share = 0.03 + (0.94 * link) / links
      const from = off(share, 0)
      const to = off(share, 0.19)
      taxiways += `M${whole(from[0])} ${whole(from[1])}L${whole(to[0])} ${whole(to[1])}`
    }
    runways += `<path class="rw" stroke-width="${fixed(width)}" d="M${fixed(a[0])} ${fixed(a[1])}L${fixed(b[0])} ${fixed(b[1])}"/>`
    if (width >= 4) centres += `M${fixed(a[0] + (b[0] - a[0]) * 0.04)} ${fixed(a[1] + (b[1] - a[1]) * 0.04)}L${fixed(a[0] + (b[0] - a[0]) * 0.96)} ${fixed(a[1] + (b[1] - a[1]) * 0.96)}`
  }
  if (site?.isOsm === true) return `<path class="fd" d="${pathOf(field, true)}"/>${runways}` + (centres === "" ? "" : `<path class="rc" d="${centres}"/>`)
  return (
    `<path class="fd" d="${pathOf(field, true)}"/><path class="an" d="${pathOf(apron, true)}"/>` +
    `<path class="tw" stroke-width="${fixed(Math.max(1.6, 0.023 * scale))}" d="${taxiways}"/>${runways}` +
    (centres === "" ? "" : `<path class="rc" d="${centres}"/>`) +
    `<rect x="${whole(tower[0] - 2.5)}" y="${whole(tower[1] - 2.5)}" width="5" height="5" class="ad"/>`
  )
}

// How long a drawing animates: from now until a little after the next load.
const spanOf = (data: AreaData, now: number): number => Math.min(45 * 60_000, Math.max(30_000, data.fetchedAt + data.nextMs + 90_000 - now))

// The trail a plane leaves, in px from where it is now, oldest first: where
// it was heard at earlier loads in the last few minutes, or, with none yet, a
// dotted minute of its track behind it.
// The simulated planes' last five minutes, oldest first, a jump (a stand-in
// starting its crossing again) cutting the trail there.
function simulatedHistory(area: Area, world: AirWorld, now: number): Map<string, LatLon[]> {
  const out = new Map<string, LatLon[]>()
  const nowPlanes = new Map(simulatedArea(area, world, now).map(plane => [plane.hex, plane]))
  for (let minutes = 5; minutes >= 1; minutes--) {
    for (const then of simulatedArea(area, world, now - minutes * 60_000)) {
      const plane = nowPlanes.get(then.hex)
      if (plane === undefined) continue
      const list = out.get(then.hex) ?? []
      if (distanceKm(then, plane) < (Math.max(plane.speed, 160) * KM_PER_NM * (minutes + 0.5)) / 60) list.push(then)
      else list.length = 0
      out.set(then.hex, list)
    }
  }
  return out
}

function trailOfShown(each: ShownPlane, at: (point: LatLon) => Point2, area: Area, now: number, simulated: ReadonlyMap<string, LatLon[]> | undefined): { points: Point2[]; isGuess: boolean } {
  const here = at(each.fix)
  const reach = (area.kind === "airport" ? 12 : 6) * 60_000
  const most = area.kind === "airport" ? 14 : 8
  let history: LatLon[] = simulated !== undefined ? (simulated.get(each.plane.hex) ?? []) : trailOf(each.plane.hex).filter(([, , ms]) => ms < now - 1000 && now - ms < reach).map(([lat, lon]) => ({ lat, lon }))
  history = history.slice(-most)
  if (history.length > 0) return { points: [...history.map(point => at(point)), here].map(([x, y]) => [x - here[0], y - here[1]]), isGuess: false }
  if (each.fix.isGround || each.fix.speed < 40) return { points: [], isGuess: true }
  const behind = at(travel(each.fix, each.fix.track + 180, (each.fix.speed * KM_PER_NM) / 60))
  return { points: [[behind[0] - here[0], behind[1] - here[1]], [0, 0]], isGuess: true }
}

const FLOW_CLASS: Readonly<Record<Flow, string>> = { arrival: "a", departure: "d", over: "o", ground: "g" }

// Every word sits on a card of the page's color, so it reads over the map.
const card = (panel: Panel, height: number) => `<rect x="0" y="0" width="${panel.vw}" height="${fixed(height)}" rx="10" class="cd"/>`

function statusWords(data: AreaData, now: number): { mark: string; clock: string } {
  if (data.status === "live") return { mark: "● LIVE", clock: utcClock(data.fetchedAt) }
  if (data.status === "estimated") return { mark: "◐ ESTIMATED", clock: utcClock(data.fetchedAt) }
  return { mark: "○ SIMULATED", clock: utcClock(now) }
}

// The runway ends planes are lined up to land on now.
function landingOn(airport: Airport, planes: readonly ShownPlane[]): string[] {
  const used = new Set<string>()
  for (const each of planes) {
    const final = approachOf({ ...each.plane, ...each.fix }, airport)
    if (final !== undefined) used.add(final.end.ident)
  }
  return [...used].sort()
}

// The left gutter: the place, its codes, the weather, how many planes, what
// the queries cover and where the data stands; its body and height.
function placeCard(data: AreaData, shown: ReturnType<typeof areaPlanes>, world: AirWorld, now: number, panel: Panel): { body: string; height: number } {
  const area = data.area
  const status = statusWords(data, now)
  const lines: string[] = []
  let y = 22
  lines.push(label(14, y, status.mark, { size: 12, cls: "ac", weight: 600, spacing: 1 }))
  lines.push(label(panel.vw - 14, y, status.clock, { size: 12, cls: "tm", anchor: "end" }))
  y += 6
  // the title as large as it fits
  const size = area.title.length <= 6 ? 30 : area.title.length <= 11 ? 24 : 18
  for (const words of size === 18 ? wrap(area.title, 16, 2) : [area.title]) {
    y += size + 4
    lines.push(label(14, y, words, { size, cls: "tx", weight: 700 }))
  }
  y += 4
  if (area.isAuto) {
    y += 16
    lines.push(label(14, y, "AUTO: THE BUSIEST NEAR HERE", { size: 12, cls: "tm", spacing: 0.4 }))
  }
  for (const detail of area.detail) {
    for (const words of wrap(detail, 27, 2)) {
      y += 16
      lines.push(label(14, y, words, { size: 12, cls: "tm" }))
    }
  }
  if (area.codes !== "") {
    y += 18
    lines.push(label(14, y, area.codes, { size: 13, cls: "tx", weight: 600 }))
  }
  for (const words of weatherLines(data.weather)) {
    y += 17
    lines.push(label(14, y, words.slice(0, 30), { size: 12, cls: "tx" }))
  }
  y += 8
  const airport = area.airport === undefined ? undefined : world.byCode.get(area.airport)
  const rows: [string, string][] = [
    ["PLANES", grouped(shown.total)],
    ["IN THE AIR", grouped(shown.total - shown.ground)],
    ["ON THE GROUND", grouped(shown.ground)],
  ]
  if (airport !== undefined) {
    rows.push(["ARRIVING", grouped(shown.arrivals)], ["DEPARTING", grouped(shown.departures)])
    const landing = landingOn(airport, shown.planes)
    if (landing.length > 0) rows.push(["LANDING ON", landing.join(" ").slice(0, 14)])
  } else rows.push(["LARGE AIRPORTS", grouped(world.airports.filter(each => each.isLarge && area.plan.some(point => distanceKm(point, each) <= point.radiusNm * KM_PER_NM)).length)])
  for (const [name, value] of rows) {
    y += 21
    lines.push(label(14, y, name, { size: 12, cls: "tm", spacing: 0.8 }))
    lines.push(label(panel.vw - 14, y, value, { size: 15, cls: "tx", anchor: "end", weight: 600 }))
  }
  if (shown.planes.length < shown.total) {
    y += 18
    lines.push(label(14, y, `${shown.planes.length} drawn, spread out`, { size: 12, cls: "tm" }))
  }
  y += 6
  for (const words of wrap(coverWords(area, data.status === "simulated" ? undefined : data.parts), 27, 5)) {
    y += 16
    lines.push(label(14, y, words, { size: 12, cls: "tm" }))
  }
  if (data.missing !== undefined) {
    y += 4
    for (const words of wrap(`No place "${data.missing}": the busiest airport near here instead.`, 27, 3)) {
      y += 16
      lines.push(label(14, y, words, { size: 12, cls: "ac" }))
    }
  }
  if (data.note !== "") {
    y += 4
    for (const words of wrap(data.note, 27, 3)) {
      y += 16
      lines.push(label(14, y, words, { size: 12, cls: "tm" }))
    }
  }
  y += 20
  lines.push(label(14, y, [data.status === "simulated" ? "simulated traffic" : "adsb.lol (ODbL)", data.weather === undefined ? "" : "Open-Meteo"].filter(each => each !== "").join(" · "), { size: 12, cls: "tm" }))
  const height = y + 12
  return { body: card(panel, height) + lines.join(""), height }
}

// The planes on screen, the list "On screen now" gives, and what the colors
// mean, on a card from `top` that fits as many rows as there is room for
// before `bottom`.
function screenCard(data: AreaData, shown: ReturnType<typeof areaPlanes>, panel: Panel, top: number, bottom: number): string {
  const width = panel.vw
  const isAirport = data.area.kind === "airport"
  const named = shown.planes.filter(each => each.plane.callsign !== "")
  // the header, the line after the rows, the legend and the hint take this much
  const fixedHeight = 30 + 19 + 12 + 2 * 18 + 10 + 2 * 16 + 12
  const room = Math.max(0, Math.floor((bottom - top - fixedHeight) / 19))
  const rows = named.slice(0, Math.min(22, room))
  const lines: string[] = []
  let y = top + 22
  lines.push(label(12, y, `ON SCREEN · ${grouped(shown.planes.length)}`, { size: 12, cls: "tm", spacing: 0.8 }))
  y += 8
  const short = (feet: number) => flightLevel(feet).replace(" ft", "").replace("FL", "F")
  for (const each of rows) {
    y += 19
    lines.push(`<circle cx="15" cy="${fixed(y - 4)}" r="3.5" class="s${FLOW_CLASS[each.flow]}"/>`)
    lines.push(label(24, y, each.plane.callsign.slice(0, 8), { size: 12, cls: "tx mo" }))
    if (isAirport) {
      const tag = each.flow === "arrival" ? "ARR" : each.flow === "departure" ? "DEP" : each.fix.isGround ? "GND" : ""
      lines.push(label(width - 82, y, tag, { size: 12, cls: "tm mo" }))
      // height over the field; close to it, what the plane is doing
      const above = each.fix.altitude - (each.field?.elevation ?? 0)
      lines.push(label(width - 12, y, each.fix.isGround ? "" : above < 200 ? (each.flow === "departure" ? "T/O" : "SHORT") : grouped(Math.round(above / 100) * 100), { size: 12, cls: "tm mo", anchor: "end" }))
    } else {
      lines.push(label(width - 58, y, each.fix.isGround || each.fix.altitude < 100 ? "GND" : `${short(each.fix.altitude)}${arrow(each.plane.rate)}`, { size: 12, cls: "tm mo", anchor: "end" }))
      lines.push(label(width - 12, y, `${whole(each.km / KM_PER_NM)}nm`, { size: 12, cls: "tm mo", anchor: "end" }))
    }
  }
  y += 19
  const left = named.length - rows.length
  const blank = shown.planes.length - named.length
  const after = rows.length === 0 ? (data.status === "simulated" ? "simulated: none to follow" : "no planes to list now") : [left > 0 ? `${left} more` : "", blank > 0 ? `${blank} no callsign` : ""].filter(each => each !== "").join(" · ")
  if (after !== "") lines.push(label(12, y, after, { size: 12, cls: "tm" }))
  y += 12
  const legend: [string, string, number, number][] = [
    ["a", isAirport ? "arriving" : "descending", 0, 0],
    ["d", isAirport ? "departing" : "climbing", 1, 0],
    ["o", "passing", 0, 1],
    ["g", "on ground", 1, 1],
  ]
  for (const [flow, words, column, row] of legend) {
    const x = column === 0 ? 12 : 104
    const at = y + 18 + row * 18
    lines.push(`<circle cx="${x + 3}" cy="${fixed(at - 4)}" r="3.5" class="s${flow}"/>`)
    lines.push(label(x + 12, at, words, { size: 12, cls: "tm" }))
  }
  y += 36 + 10
  for (const words of wrap("Follow one: /themes plane <callsign>", 27, 2)) {
    y += 16
    lines.push(label(12, y, words, { size: 12, cls: "tm" }))
  }
  const height = y + 12 - top
  return `<rect x="0" y="${fixed(top)}" width="${width}" height="${fixed(height)}" rx="10" class="cd"/>` + lines.join("")
}

function drawArea(data: AreaData, world: AirWorld, places: Places, context: Context, most: number): string {
  const { now, look } = context
  const area = data.area
  const scale = scaleOf(area)
  const at = projector(area, data.turn)
  const shown = areaPlanes(data, world, now, most)
  const seconds = spanOf(data, now) / 1000
  const isSimulated = data.status === "simulated"
  const chosenPlane = airSettingsOf(context.settings).plane

  // the land, the countries' borders, the chosen country filled
  // coarser far out, where a px is kilometres
  const tolerance = area.kind === "airport" ? 0.8 : area.kind === "city" ? 1 : 1.7
  const land = ringsPath(world.land, area, at, tolerance)
  let borders = ""
  let chosen = ""
  if (area.kind !== "airport") {
    for (const country of places.countries) {
      const rings = [...country.body, ...country.rest]
      const path = ringsPath(rings, area, at, tolerance + 0.3)
      if (path === "") continue
      if (area.kind === "country" && country.code === area.country) chosen += path
      else borders += path
    }
  }
  // the circles asked round, the one asked this load a little stronger
  let cover = ""
  if (area.kind !== "airport") {
    area.plan.forEach((point, index) => {
      const [x, y] = at(point)
      cover += `<circle cx="${whole(x)}" cy="${whole(y)}" r="${whole(point.radiusNm * KM_PER_NM * scale)}" class="cv${index === data.asked && area.plan.length > 1 ? " cn" : ""}"/>`
    })
  }
  // the airports: the chosen one in full, the others' runways, or a country's large ones as marks
  let fields = ""
  let runwayLines = ""
  let marks = ""
  for (const airport of airportsIn(area, world)) {
    const [x, y] = at(airport)
    if (!isInBox(boxOf(area), x, y)) continue
    if (airport.code === area.airport) {
      fields += airfield(airport, at, scale)
      continue
    }
    if (area.kind === "country") {
      marks += `M${whole(x)} ${fixed(y - 2.6)}l2.6 2.6-2.6 2.6-2.6-2.6z`
      continue
    }
    for (const runway of airport.runways) {
      const [ax, ay] = at(runway.a)
      const [bx, by] = at(runway.b)
      runwayLines += `M${fixed(ax)} ${fixed(ay)}L${fixed(bx)} ${fixed(by)}`
    }
    if (airport.isLarge && area.kind === "city") fields += `<circle cx="${whole(x)}" cy="${whole(y)}" r="9" class="ak"/>`
  }

  // the planes, each from where it is now to where dead reckoning puts it a
  // little after the next load, its trail riding with it
  const size = area.kind === "airport" ? 0.9 : area.kind === "city" ? 1 : 0.8
  const history = isSimulated ? simulatedHistory(area, world, now) : undefined
  let css = ""
  let craft = ""
  shown.planes.forEach((each, index) => {
    const airport = each.field
    const times = [0, 0.25, 0.5, 0.75, 1].map(share => now + share * seconds * 1000)
    const fixes = times.map(ms => predict(each.plane, ms, airport))
    let keys = fixes.map(fix => ({ point: at(fix), track: fix.track }))
    const first = keys[0] ?? { point: [0, 0] as Point2, track: 0 }
    const last = keys[keys.length - 1] ?? first
    // a straight move needs only its two ends
    const chord = (point: Point2) => {
      const dx = last.point[0] - first.point[0]
      const dy = last.point[1] - first.point[1]
      const length = Math.hypot(dx, dy) || 1
      return Math.abs(dy * point[0] - dx * point[1] + last.point[0] * first.point[1] - last.point[1] * first.point[0]) / length
    }
    const isTurning = keys.some(key => Math.abs(angleDiff(key.track, first.track)) > 4)
    if (!isTurning && keys.every(key => chord(key.point) < 1.5)) keys = [first, last]
    const moves = Math.hypot(last.point[0] - first.point[0], last.point[1] - first.point[1]) > 0.5
    const flow = FLOW_CLASS[each.flow]
    const scaleNow = fixed((WIDE.test(each.plane.type) || each.plane.category === "A5" ? 1.2 : 1) * (each.fix.isGround ? 0.75 : 1), 2)
    const scaled = scaleNow === "1" ? "" : ` scale(${scaleNow})`
    const step = (share: number) => (keys.length === 2 ? (share === 0 ? "from" : "to") : `${whole(share * 100)}%`)
    if (moves) css += `@keyframes m${index}{${keys.map((key, k) => `${step(k / (keys.length - 1))}{transform:translate(${fixed(key.point[0])}px,${fixed(key.point[1])}px)}`).join("")}}.m${index}{animation-name:m${index}}`
    if (isTurning && moves) css += `@keyframes r${index}{${keys.map((key, k) => `${step(k / (keys.length - 1))}{transform:rotate(${whole(first.track + data.turn + angleDiff(key.track, first.track))}deg)${scaled}}`).join("")}}.r${index}{animation-name:r${index}}`
    const trail = trailOfShown(each, at, area, now, history)
    const trailPath = trail.points.length < 2 ? "" : `<path class="k${flow}${trail.isGuess ? " kz" : ""}" d="M${trail.points.map(([x, y]) => `${fixed(x)} ${fixed(y)}`).join(" ")}"/>`
    // the flight chosen with /themes plane, ringed
    const ring = chosenPlane !== undefined && each.plane.callsign === chosenPlane ? `<circle r="14" class="kc"/>` : ""
    craft +=
      `<g${moves ? ` class="m${index}"` : ""} transform="translate(${fixed(first.point[0])} ${fixed(first.point[1])})">${trailPath}${ring}` +
      `<use href="#ac" class="q${flow}${isTurning && moves ? ` r${index}` : ""}" transform="rotate(${whole(first.track + data.turn)})${scaled}"/></g>`
  })

  // every plane moves for the same time, so its timing is said once
  const timing = (css === "" ? "" : `.mv g[class],.mv use[class*=" r"]{animation-duration:${whole(seconds)}s;animation-timing-function:linear;animation-fill-mode:forwards}`) + (chosenPlane === undefined ? "" : `.kc{fill:none;stroke:#f5b041;stroke-width:2.4}`)
  const style = FONTS + styleOf(look) + timing + css + REDUCED
  // where north is, by the field, when the map is turned
  const north = data.turn === 0 ? "" : `<g transform="translate(74 -222) rotate(${data.turn})"><path class="ac" d="M0-11 5 5 0 2-5 5Z"/></g>${label(74, -236, "N", { size: 12, cls: "tm", anchor: "middle", weight: 600 })}`
  const map =
    mapOpen(area) +
    (land === "" ? "" : `<path class="ld" d="${land}"/>`) +
    (chosen === "" ? "" : `<path class="cf" d="${chosen}"/>`) +
    (borders === "" ? "" : `<path class="bd" d="${borders}"/>`) +
    cover +
    fields +
    (runwayLines === "" ? "" : `<path class="ar" d="${runwayLines}"/>`) +
    (marks === "" ? "" : `<path class="ad" d="${marks}"/>`) +
    craft +
    north +
    mapClose(area)
  const defs =
    `<path id="ac" d="${PLANE}"${size === 1 ? "" : ` transform="scale(${size})"`}/>` +
    `<linearGradient id="ab" x1="0" y1="0" x2="1" y2="0"><stop offset="0" class="bs" stop-opacity="0"/><stop offset=".14" class="bs" stop-opacity=".45"/><stop offset=".86" class="bs" stop-opacity=".45"/><stop offset="1" class="bs" stop-opacity="0"/></linearGradient>`
  // the words: the list under the place's card, the map having the right gutter
  const place = placeCard(data, shown, world, now, LEFT_FULL)
  const gutters = nested(LEFT_FULL, place.body + screenCard(data, shown, LEFT_FULL, place.height + 10, LEFT_FULL.vh))
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${style}</style><defs>${defs}</defs>` +
    `<rect width="100%" height="100%" class="se"/>` +
    map +
    `<rect x="24%" y="0" width="56%" height="100%" fill="url(#ab)"/>` +
    gutters +
    `</svg>`
  )
}

// The length the desktop app's rewrite can grow a drawing to: its tags spelled
// out and its colors as rgb() (as src/preview.mjs counts), and its CSS, which
// the rewrite can about double, counted twice.
export function rewrittenLength(svg: string): number {
  const tags = svg.replace(/<([a-zA-Z]+)([^<>]*?)\/>/g, "<$1$2></$1>").replace(/#([0-9a-fA-F]{6})\b/g, "rgb(255, 255, 255)").length
  const css = [...svg.matchAll(/<style>([^<]*)<\/style>/g)].reduce((sum, match) => sum + (match[1]?.length ?? 0), 0)
  return tags + css
}
// Kept under this, well inside the app's 131,072.
export const DRAWING_MOST = 110_000

export function renderArea(data: AreaData, world: AirWorld, places: Places, context: Context): string {
  let svg = ""
  for (const most of [DRAWN_MOST, 110, 80, 50, 25]) {
    svg = drawArea(data, world, places, context, most)
    if (rewrittenLength(svg) < DRAWING_MOST) return svg
  }
  return svg
}

// ---------- on screen now ----------

// The pickers' list while the area is on show (src/SETTINGS.md, "On screen
// now"): the area itself; the planes it draws, in the right gutter's order,
// each followed on the map when chosen; and an airport's tower, or the
// airports a city or a country shows, each the area when chosen.
export const LISTED_MOST = 40
export function areaSections(input: { now: number; raw: Readonly<Record<string, unknown>>; feed: (kind: string) => unknown; world?: AirWorld }): { sections: NowSection[]; waiting?: string } {
  const data = input.feed(AREA_ID) as AreaData | undefined
  if (data === undefined) return { sections: [], waiting: "adsb.lol has not answered yet" }
  if (input.world === undefined) return { sections: [], waiting: "the airports have not been read yet" }
  const world = input.world
  const air = typeof input.raw.air === "object" && input.raw.air !== null && !Array.isArray(input.raw.air) ? (input.raw.air as Record<string, unknown>) : {}
  const plane = typeof air.plane === "string" ? air.plane.trim().toUpperCase() : ""
  const tower = typeof air.tower === "string" ? air.tower.trim().toUpperCase() : ""
  const area = data.area
  const shown = areaPlanes(data, world, input.now)
  const sections: NowSection[] = [
    {
      id: "area",
      title: "Area",
      items: [{ id: `area:${area.id}`, label: area.title, note: [area.detail[0] ?? area.codes, `${grouped(shown.total)} plane${shown.total === 1 ? "" : "s"}`, data.status === "live" ? "" : data.status].filter(each => each !== "").join(" · "), isShown: true, applies: AREA_ID, writes: {} }],
    },
  ]
  const named = shown.planes.filter(each => /^[A-Z0-9]{2,8}$/.test(each.plane.callsign))
  const follow = (callsign: string): NowWrites => (plane === callsign ? {} : { air: { plane: callsign } })
  const items: NowItem[] = data.status === "simulated" ? [] : named.slice(0, LISTED_MOST).map(each => {
    const route = cachedRoute(each.plane.callsign, input.now)?.route
    return {
      id: `screen:${each.plane.callsign}`,
      label: each.plane.callsign,
      note: [route === undefined ? "" : `${route.origin.iata || route.origin.code} → ${route.destination.iata || route.destination.code}`, each.words, `${Math.round(each.km / KM_PER_NM)} nm`].filter(word => word !== "").join(" · "),
      ...(plane === each.plane.callsign ? { isShown: true as const } : {}),
      // chosen, it is ringed on this map; the Plane column's Enter keeps the area on show
      applies: AREA_ID,
      writes: follow(each.plane.callsign),
      find: [each.plane.callsign, route?.airline ?? "", route?.origin.iata ?? "", route?.destination.iata ?? "", route?.origin.city ?? "", route?.destination.city ?? ""].join(" ").toLowerCase().trim(),
    }
  })
  const left = shown.planes.length - named.length
  sections.push({
    id: "screen",
    title: "On screen",
    note: `${named.length} of ${grouped(shown.total)}`,
    items,
    ...(data.status === "simulated" ? { why: "simulated traffic stands in, so there is nothing real to follow" } : items.length === 0 ? { why: "no plane with a callsign is on screen now" } : left > 0 ? { why: `${left} on screen send no callsign` } : {}),
  })
  const airport = area.airport === undefined ? undefined : world.byCode.get(area.airport)
  if (airport !== undefined) {
    sections.push({ id: "airport", title: "Tower", items: [{ id: `airport:${airport.code}`, label: `Tower at ${airport.iata || airport.code}`, note: airport.name, applies: AIR_IDS.tower, writes: tower === airport.code ? {} : { air: { tower: airport.code } } }] })
  } else {
    // the airports shown, the busiest first by the planes near them
    const near = (each: Airport) => shown.planes.filter(shownPlane => distanceKm(each, shownPlane.fix) < 40).length
    const listed = airportsIn(area, world)
      .filter(each => each.isLarge && isInBox(boxOf(area), localKm(area.center, each)[0] * scaleOf(area), -localKm(area.center, each)[1] * scaleOf(area)))
      .map(each => ({ airport: each, count: near(each) }))
      .sort((a, b) => b.count - a.count || a.airport.code.localeCompare(b.airport.code))
      .slice(0, 8)
    sections.push({ id: "airport", title: "Airports", items: listed.map(({ airport: each, count }) => ({ id: `airport:${each.code}`, label: each.iata || each.code, note: `${each.name} · ${count} plane${count === 1 ? "" : "s"} near`, applies: AREA_ID, writes: { air: { area: each.code } } })) })
  }
  return { sections }
}

// ---------- the feed ----------

// The feed of the area view (hooks/air-feeds.ts adds it to the four): its
// drawing is made when the app shows it, so the planes start from where
// they are then.
export const AREA_FEED: Feed<AreaData> = {
  kind: AREA_ID,
  settings: "air",
  usesPlace: true,
  every: (data: AreaData) => data.nextMs,
  load: (get: Get, context: FeedContext) => loadArea(get, context),
  key: (data: AreaData, { look }: FeedContext) => `area|${data.area.id}|${data.fetchedAt}|${data.status}|${look}`,
  render: async (data: AreaData, context: FeedContext) => renderArea(data, airWorldOf(await context.file(AIR_DATA_FILE)), placesOf(await context.file(PLACES_FILE)), context),
}
