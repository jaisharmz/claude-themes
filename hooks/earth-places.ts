// Free-text places ("San Francisco, CA", "Berlin, Germany", "HCMC, Vietnam",
// "Tokyo") read as a point on the globe, on this machine alone: against
// Natural Earth's populated places and countries as src/air/places.mjs cut
// them into scenes/air-places.json, with the US states and a few common
// shortenings written out here. No geocoding service is asked. A place that
// names no city, state or country ("Earth", "localhost", "remote") is not
// placed. Read only while the GitHub scene is shown.

import { RAD, hashOf } from "./earth"
import type { LatLon } from "./earth"

export const PLACES_FILE = "air-places.json"

export type Placed = LatLon & {
  // the words the scene shows for it: a city or a country, never the text it came from
  name: string
  precision: "city" | "state" | "country"
  country: string
}

type CityRow = [string, string, string, number, number, number]
type CountryRow = [string, string, string, string, number, number, ...unknown[]]
type City = { name: string; country: string; lat: number; lon: number; population: number }
type Country = { code: string; name: string; lat: number; lon: number }
export type Gazetteer = { cities: Map<string, City[]>; countries: Map<string, Country>; byCode: Map<string, Country> }

// Lower case, accents taken off, punctuation to spaces.
export function plain(words: string): string {
  return words
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N},/|;()·•-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
}

// The US states and DC, by name and by postal code, at about their middle.
const STATES: readonly [string, string, number, number][] = [
  ["AL", "alabama", 32.8, -86.8], ["AK", "alaska", 64.2, -149.5], ["AZ", "arizona", 34.2, -111.7], ["AR", "arkansas", 34.9, -92.4], ["CA", "california", 37.2, -119.5],
  ["CO", "colorado", 39.0, -105.5], ["CT", "connecticut", 41.6, -72.7], ["DE", "delaware", 39.0, -75.5], ["DC", "district of columbia", 38.9, -77.0], ["FL", "florida", 28.6, -82.4],
  ["GA", "georgia", 32.7, -83.4], ["HI", "hawaii", 20.8, -156.3], ["ID", "idaho", 44.4, -114.6], ["IL", "illinois", 40.0, -89.2], ["IN", "indiana", 39.9, -86.3],
  ["IA", "iowa", 42.1, -93.5], ["KS", "kansas", 38.5, -98.4], ["KY", "kentucky", 37.5, -85.3], ["LA", "louisiana", 31.1, -92.0], ["ME", "maine", 45.4, -69.2],
  ["MD", "maryland", 39.0, -76.8], ["MA", "massachusetts", 42.3, -71.8], ["MI", "michigan", 44.3, -85.4], ["MN", "minnesota", 46.3, -94.3], ["MS", "mississippi", 32.7, -89.7],
  ["MO", "missouri", 38.4, -92.5], ["MT", "montana", 47.0, -109.6], ["NE", "nebraska", 41.5, -99.8], ["NV", "nevada", 39.3, -116.6], ["NH", "new hampshire", 43.7, -71.6],
  ["NJ", "new jersey", 40.2, -74.7], ["NM", "new mexico", 34.4, -106.1], ["NY", "new york state", 42.9, -75.5], ["NC", "north carolina", 35.6, -79.4], ["ND", "north dakota", 47.5, -100.5],
  ["OH", "ohio", 40.3, -82.8], ["OK", "oklahoma", 35.6, -97.5], ["OR", "oregon", 43.9, -120.6], ["PA", "pennsylvania", 40.9, -77.8], ["RI", "rhode island", 41.7, -71.5],
  ["SC", "south carolina", 33.9, -80.9], ["SD", "south dakota", 44.4, -100.2], ["TN", "tennessee", 35.9, -86.4], ["TX", "texas", 31.5, -99.3], ["UT", "utah", 39.3, -111.7],
  ["VT", "vermont", 44.1, -72.7], ["VA", "virginia", 37.5, -78.9], ["WA", "washington state", 47.4, -120.5], ["WV", "west virginia", 38.6, -80.6], ["WI", "wisconsin", 44.6, -89.9], ["WY", "wyoming", 43.0, -107.5],
]
// Shortenings people write for a city, each to the city's own name.
const CITY_ALIASES: Readonly<Record<string, string>> = {
  sf: "san francisco", "bay area": "san francisco", "sf bay area": "san francisco", "san francisco bay area": "san francisco", "silicon valley": "san jose",
  nyc: "new york", "new york city": "new york", brooklyn: "new york", manhattan: "new york", queens: "new york",
  la: "los angeles", hcmc: "ho chi minh city", saigon: "ho chi minh city", "ho chi minh": "ho chi minh city", bangalore: "bengaluru", bombay: "mumbai", madras: "chennai", calcutta: "kolkata",
  "new delhi": "delhi", gurgaon: "delhi", gurugram: "delhi", noida: "delhi", peking: "beijing", canton: "guangzhou", "hong kong sar": "hong kong", "st petersburg": "st. petersburg", "saint petersburg": "st. petersburg",
  kiev: "kyiv", "washington dc": "washington, d.c.", "washington d c": "washington, d.c.", dc: "washington, d.c.", "tel aviv-yafo": "tel aviv-yafo", munchen: "munich", "frankfurt am main": "frankfurt",
}
// Words that name no place.
const NOWHERE = /^(earth|world|worldwide|global|internet|the internet|online|remote|anywhere|everywhere|localhost|127 0 0 1|home|planet earth|mars|moon|space|cyberspace|metaverse|github|n a|na|none|null|undefined|unknown|\?+)$/

export function gazetteerOf(text: string): Gazetteer {
  const raw = JSON.parse(text) as { cities: CityRow[]; countries: CountryRow[] }
  const cities = new Map<string, City[]>()
  const add = (key: string, city: City) => {
    const list = cities.get(key) ?? []
    list.push(city)
    cities.set(key, list)
  }
  for (const [name, ascii, country, lat, lon, population] of raw.cities) {
    const city = { name: ascii || name, country, lat, lon, population }
    add(plain(name), city)
    if (ascii !== "" && plain(ascii) !== plain(name)) add(plain(ascii), city)
  }
  for (const list of cities.values()) list.sort((a, b) => b.population - a.population)
  const countries = new Map<string, Country>()
  const byCode = new Map<string, Country>()
  for (const [code, code3, name, aliases, lat, lon] of raw.countries) {
    const country = { code, name, lat, lon }
    byCode.set(code, country)
    for (const key of [name, code3, ...aliases.split("|")]) if (plain(key).length > 1) countries.set(plain(key), country)
  }
  return { cities, countries, byCode }
}
let held: { text: string; gazetteer: Gazetteer } | undefined
export function loadedGazetteer(text: string): Gazetteer {
  if (held?.text !== text) held = { text, gazetteer: gazetteerOf(text) }
  return held.gazetteer
}

// A small, steady offset (under half a degree) so many accounts in one city
// spread into a cluster rather than stacking into one dot.
function jitter(point: LatLon, seed: string): LatLon {
  const hash = hashOf(seed)
  const angle = ((hash & 0xffff) / 0xffff) * Math.PI * 2
  const reach = (((hash >>> 16) & 0xffff) / 0xffff) * 0.45
  return { lat: point.lat + Math.sin(angle) * reach, lon: point.lon + (Math.cos(angle) * reach) / Math.max(0.3, Math.cos(point.lat * RAD)) }
}

// A place's words as a point, or undefined when they name none.
export function placeOf(gazetteer: Gazetteer, words: string, seed = words): Placed | undefined {
  const whole = plain(words)
  if (whole === "" || NOWHERE.test(whole)) return undefined
  const parts = whole
    .split(/[,/|;()·•]+| - /)
    .map(part => part.trim())
    .filter(part => part !== "")
  // What each part could mean as a qualifier: a US state (by name, or by its
  // code beside a city), a country, or both for a code such as "CA".
  const stateOf = (part: string) => STATES.find(([code, name]) => name === part || name.replace(/ state$/, "") === part || (parts.length > 1 && code.toLowerCase() === part))
  const countryOf = (part: string) => gazetteer.countries.get(part.replace(/^the /, ""))
  // the city: the first part that is one, in a country the rest allows
  for (const [index, part] of parts.entries()) {
    const found = gazetteer.cities.get(CITY_ALIASES[part] ?? part)
    if (found === undefined) continue
    const allowed = new Set<string>()
    for (const other of parts.slice(index + 1)) {
      if (stateOf(other) !== undefined) allowed.add("US")
      const named = countryOf(other)
      if (named !== undefined) allowed.add(named.code)
    }
    const city = found.find(each => allowed.size === 0 || allowed.has(each.country))
    if (city === undefined) continue
    const point = jitter(city, seed)
    return { ...point, name: city.name, precision: "city", country: city.country }
  }
  // no city: a state, else a country, the last named first
  const reversed = [...parts].reverse()
  const state = reversed.map(stateOf).find(each => each !== undefined)
  const country = reversed.map(part => (part.length === 2 && stateOf(part) !== undefined ? undefined : countryOf(part))).find(each => each !== undefined)
  if (state !== undefined) {
    const [code, name, lat, lon] = state
    const point = jitter({ lat, lon }, seed)
    return { ...point, name: code === "DC" ? "Washington, D.C." : name.replace(/ state$/, "").replace(/\b\w/g, letter => letter.toUpperCase()), precision: "state", country: "US" }
  }
  if (country !== undefined) {
    const point = jitter(country, seed)
    return { ...point, name: country.name, precision: "country", country: country.code }
  }
  return undefined
}
