// Weather-true windows: the operator's own Snow pines scenes showing the real
// weather where they are, right now. Every look is prebuilt, one scene per kind
// of weather (src/themes/weather-pines.ts); this file only reads the weather
// and says which of those scenes to show.
//
// The runtime hands in its own fetch as `get`, so this file imports nothing and
// has no network of its own. loadWeather makes one request to Open-Meteo, which
// needs no key or account; the only thing sent is the place, rounded to two
// decimals (about a kilometre). pickVariant and the rest are pure.

export const OPEN_METEO = "https://api.open-meteo.com/v1/forecast"

// Open-Meteo works out its current conditions every fifteen minutes, so asking
// more often only returns the same answer. A failed load asks again sooner.
export const WEATHER_EVERY_MS = 15 * 60_000
export const WEATHER_RETRY_MS = 2 * 60_000
// A reading older than this no longer says what it is like now, so the scene
// goes back to the plain Snow pines one rather than show stale weather.
export const WEATHER_STALE_MS = 3 * 60 * 60_000

export type WeatherGet = (url: string) => Promise<string>
export type WeatherPlace = { lat: number; lon: number }

// The Snow pines scenes drawn in every weather, by their Snow pines ids.
export type WeatherBase = "classic" | "christmas" | "cabin"
export const WEATHER_BASES: readonly WeatherBase[] = ["classic", "christmas", "cabin"]

// The kinds of weather a scene can show. The window looks south, as the
// "Sky: South" scene does, so a west wind blows from right to left ("wind")
// and an east wind, such as the Bay Area's offshore Diablo wind, from left to
// right ("wind-east").
export type WeatherCondition = "clear-day" | "clear-night" | "clouds" | "rain" | "snow" | "fog" | "wind" | "wind-east" | "thunder"
export const WEATHER_CONDITIONS: readonly WeatherCondition[] = ["clear-day", "clear-night", "clouds", "rain", "snow", "fog", "wind", "wind-east", "thunder"]

// What Open-Meteo said, in its own units: percent, millimetres (snowfall in
// centimetres), km/h, degrees the wind comes from, metres.
export type Weather = {
  ok: boolean
  fetchedAt: number
  // the time the model's current values are for, in ms
  observedAt?: number
  // the WMO weather code
  code?: number
  isDay?: boolean
  cloudCover?: number
  precipitation?: number
  rain?: number
  showers?: number
  snowfall?: number
  windSpeed?: number
  windGusts?: number
  windFrom?: number
  visibility?: number
  requests: number
  problems: readonly string[]
}

// Only what the picker reads.
const CURRENT = [
  "weather_code",
  "is_day",
  "cloud_cover",
  "precipitation",
  "rain",
  "showers",
  "snowfall",
  "wind_speed_10m",
  "wind_direction_10m",
  "wind_gusts_10m",
  "visibility",
] as const

// Wind strong enough to show: about the National Weather Service's "windy"
// (sustained near 20 mph, or gusts past 30 mph).
const WINDY_KMH = 30
const GUSTY_KMH = 50
// Fog: the codes for it, or low cloud down to the ground, which is how the
// models often report the Bay's fog.
const FOGGY_METRES = 1000

type Obj = Record<string, unknown>
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value)
const numberOf = (value: unknown): number | undefined => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN
  return Number.isFinite(n) ? n : undefined
}

export const isPlace = (place: WeatherPlace): boolean =>
  Number.isFinite(place.lat) && Number.isFinite(place.lon) && Math.abs(place.lat) <= 90 && Math.abs(place.lon) <= 180

// Two decimals is finer than the weather models' grid, and no finer than the
// runtime already keeps the place to.
const coordinate = (value: number): string => (Math.round(value * 100) / 100).toFixed(2)

export function weatherUrl(place: WeatherPlace): string {
  return `${OPEN_METEO}?latitude=${coordinate(place.lat)}&longitude=${coordinate(place.lon)}&current=${CURRENT.join(",")}&timeformat=unixtime`
}

// The runtime's key for what a weather scene needs: a new place asks at once.
export const weatherKey = (place: WeatherPlace): string => `weather|${coordinate(place.lat)}|${coordinate(place.lon)}`

function failed(now: number, requests: number, problem: string): Weather {
  return { ok: false, fetchedAt: now, requests, problems: [problem] }
}

// One request: the current weather at the place.
export async function loadWeather(get: WeatherGet, place: WeatherPlace, now: number = Date.now()): Promise<Weather> {
  if (!isPlace(place)) return failed(now, 0, `not a place: ${place.lat} ${place.lon}`)
  let text: string
  try {
    text = await get(weatherUrl(place))
  } catch (error) {
    return failed(now, 1, `forecast: ${String(error).slice(0, 120)}`)
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return failed(now, 1, "forecast: the answer is not JSON")
  }
  if (!isObj(value)) return failed(now, 1, "forecast: an unexpected answer")
  if (value.error === true || typeof value.reason === "string") return failed(now, 1, `forecast: ${String(value.reason ?? "error")}`)
  const current = isObj(value.current) ? value.current : {}
  const code = numberOf(current.weather_code)
  if (code === undefined) return failed(now, 1, "forecast: no current weather code")
  const weather: Weather = { ok: true, fetchedAt: now, code, requests: 1, problems: [] }
  const time = numberOf(current.time)
  if (time !== undefined) weather.observedAt = time * 1000
  const isDay = numberOf(current.is_day)
  if (isDay !== undefined) weather.isDay = isDay === 1
  const read: [keyof Weather, string][] = [
    ["cloudCover", "cloud_cover"],
    ["precipitation", "precipitation"],
    ["rain", "rain"],
    ["showers", "showers"],
    ["snowfall", "snowfall"],
    ["windSpeed", "wind_speed_10m"],
    ["windGusts", "wind_gusts_10m"],
    ["windFrom", "wind_direction_10m"],
    ["visibility", "visibility"],
  ]
  for (const [key, field] of read) {
    const reading = numberOf(current[field])
    if (reading !== undefined) (weather as Record<string, unknown>)[key] = reading
  }
  return weather
}

// The weather to draw, most striking first: a storm, then snow, rain, fog,
// wind, cloud, and otherwise a clear day or night. Undefined when the reading
// failed.
export function conditionOf(weather: Weather): WeatherCondition | undefined {
  if (!weather.ok || weather.code === undefined) return undefined
  const code = weather.code
  if (code >= 95 && code <= 99) return "thunder"
  if ((code >= 71 && code <= 77) || code === 85 || code === 86 || (weather.snowfall ?? 0) >= 0.1) return "snow"
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || (weather.rain ?? 0) + (weather.showers ?? 0) >= 0.1) return "rain"
  if (code === 45 || code === 48 || (code >= 2 && code <= 3 && (weather.visibility ?? Infinity) < FOGGY_METRES)) return "fog"
  if ((weather.windSpeed ?? 0) >= WINDY_KMH || (weather.windGusts ?? 0) >= GUSTY_KMH) return blowsRight(weather.windFrom) ? "wind-east" : "wind"
  if (code === 3 || (weather.cloudCover ?? 0) >= 75) return "clouds"
  return weather.isDay === false ? "clear-night" : "clear-day"
}

// Looking south, a wind from anywhere in the east half blows left to right; a
// wind from due north or south has no sideways part and blows the usual way.
function blowsRight(from: number | undefined): boolean {
  return from !== undefined && Math.sin((from * Math.PI) / 180) > 1e-9
}

export const variantId = (base: WeatherBase, condition: WeatherCondition): string => `weather-${base}-${condition}`

export const isStale = (weather: Weather, now: number): boolean => now - (weather.observedAt ?? weather.fetchedAt) > WEATHER_STALE_MS

// The scene to show: the base scene in the weather now, or, when the weather is
// not known or is hours old, the plain Snow pines scene (its own id, such as
// "classic").
export function pickVariant(weather: Weather | undefined, base: WeatherBase, now?: number): string {
  if (weather === undefined || (now !== undefined && isStale(weather, now))) return base
  const condition = conditionOf(weather)
  return condition === undefined ? base : variantId(base, condition)
}

// The window that matches the real sky, for a runtime that wants the weather
// scene to follow day and night the way "Sky: Daylight" does. Every variant
// is drawn for both windows, so following the person's own look also works.
export function windowOf(weather: Weather | undefined): "light" | "dark" | undefined {
  if (weather?.ok !== true || weather.isDay === undefined) return undefined
  return weather.isDay ? "light" : "dark"
}

// When to ask again: a minute after Open-Meteo's next fifteen-minute update,
// which is when a new answer can exist, and never more than fifteen minutes
// away; two minutes after a failure.
export function refreshDelay(weather: Weather | undefined, now: number): number {
  if (weather?.ok !== true) return WEATHER_RETRY_MS
  if (weather.observedAt === undefined) return WEATHER_EVERY_MS
  const next = weather.observedAt + WEATHER_EVERY_MS + 60_000
  return Math.min(WEATHER_EVERY_MS, Math.max(60_000, next - now))
}
