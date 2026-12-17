// Live Earth: activity over the whole world, drawn as two discs of the
// globe, the side the Sun lights and the side in night, or as a map that
// follows one ship or train. This module holds what every Live Earth scene
// shares: the globe's projection, the Sun, each source's request budget, the
// clock-seeded randomness the simulated stand-ins use and the land, cut down
// from the Air traffic map data (scenes/air-data.json, Natural Earth), which
// is read only while a Live Earth scene is shown. hooks/earth-draw.ts draws;
// each scene's own module (hooks/earth-github.ts and the rest) loads its
// source and says what to draw; hooks/earth-feeds.ts wires them as feeds.
//
// Sources, terms and budgets: src/earth/NOTICE.md.

import type { FeedContext, Get } from "./feeds"
import { AIR_DATA_FILE, EARTH_KM, airWorldOf } from "./air"
import type { AirWorld, LatLon, Ring } from "./air"

export type { LatLon }
export const RAD = Math.PI / 180
export const EARTH_DATA_FILE = AIR_DATA_FILE
export { EARTH_KM }

// The catalog ids and feed kinds, one per scene.
export const EARTH_IDS = {
  github: "earth-github",
  quakes: "earth-quakes",
  wiki: "earth-wiki",
  ships: "earth-ships",
  trains: "earth-trains",
  launches: "earth-launches",
} as const
export type EarthScene = keyof typeof EARTH_IDS
export const isEarthKind = (kind: string | undefined): boolean => kind !== undefined && kind.startsWith("earth-")

// Where a scene's data stands: answered now, kept from an earlier answer, or
// a clearly marked simulation standing in for a source that is down.
export type EarthStatus = "live" | "stale" | "simulated"

// What every scene's load returns besides its own data.
export type EarthBase = {
  status: EarthStatus
  // why it is not live, in a few words ("USGS did not answer")
  note: string
  fetchedAt: number
  // until the next load, ms
  nextMs: number
  // requests this load made
  requests: number
}

export type Context = Pick<FeedContext, "now" | "look" | "place" | "settings" | "file" | "previous">

// ---------- small helpers ----------

export const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value))
export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
export const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined)
export const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "")
export const wrapLon = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180

// FNV-1a, for the simulations' seeds and the small jitter that keeps many
// events at one city from stacking into one dot.
export function hashOf(text: string): number {
  let hash = 0x811c9dc5
  for (let at = 0; at < text.length; at++) hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193) >>> 0
  return hash
}
// A number from 0 to 1 that is the same for the same words.
export const unitOf = (text: string): number => hashOf(text) / 4294967296
// A stream of numbers from 0 to 1 from a seed, the same in every session.
export function seeded(seed: string): () => number {
  let state = hashOf(seed) || 1
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return (state >>> 8) / 16777216
  }
}

// A few minutes or hours ago, in words.
export function agoWords(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000))
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours} h ${String(minutes % 60).padStart(2, "0")} min ago`.replace(" 00 min", "") : `${Math.round(hours / 24)} days ago`
}
// The same, short, for a list's row: "15 h ago", not "15 h 49 min ago".
export function shortAgo(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000))
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`
}
const pad2 = (value: number): string => String(value).padStart(2, "0")
export const utcClock = (ms: number): string => {
  const date = new Date(ms)
  return `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())} UTC`
}

// ---------- the request budget ----------

// Each source keeps its own: at most `most` requests in any `windowMs`, and a
// pause after the source says to slow down. A request the budget does not
// allow is never sent; the scene keeps what it has or simulates.
export type Budget = { readonly name: string; readonly most: number; readonly windowMs: number; asked: number[]; pausedUntil: number }
export const budget = (name: string, most: number, windowMs: number): Budget => ({ name, most, windowMs, asked: [], pausedUntil: 0 })
export function usedOf(held: Budget, now: number): number {
  while (held.asked.length > 0 && (held.asked[0] ?? 0) <= now - held.windowMs) held.asked.shift()
  return held.asked.length
}
// Whether one more request fits, keeping `reserve` for the scene's next polls.
export const mayAsk = (held: Budget, now: number, reserve = 0): boolean => now >= held.pausedUntil && usedOf(held, now) + 1 + reserve <= held.most
export function pauseFor(held: Budget, now: number, ms: number): void {
  held.pausedUntil = Math.max(held.pausedUntil, now + ms)
}
export function resetBudget(held: Budget): void {
  held.asked.length = 0
  held.pausedUntil = 0
}
// How long until the budget allows the next request.
export function waitOf(held: Budget, now: number): number {
  if (now < held.pausedUntil) return held.pausedUntil - now
  if (usedOf(held, now) < held.most) return 0
  return (held.asked[0] ?? now) + held.windowMs - now + 1000
}
// One request through the budget: refused before it is sent when the budget
// is spent, and a 429 (or a 403, GitHub's word for the same) pauses it.
export async function ask(get: Get, held: Budget, url: string, now: number, options: { pauseMs?: number; reserve?: number } = {}): Promise<string> {
  if (now < held.pausedUntil) throw new Error(`${held.name} asked to slow down`)
  if (!mayAsk(held, now, options.reserve ?? 0)) throw new Error(`${held.name}'s request budget is spent`)
  held.asked.push(now)
  try {
    return await get(url)
  } catch (error) {
    if (/\b(429|403)\b/.test(String(error))) pauseFor(held, now, options.pauseMs ?? 30 * 60_000)
    throw error
  }
}
// The words for a failure, as a scene's card says them.
export const failureWords = (source: string, error: unknown): string => {
  const text = String(error)
  if (/budget is spent/.test(text)) return `the ${source} request budget is spent for now`
  if (/slow down|\b429\b|\b403\b/.test(text)) return `${source} asked to slow down`
  // a refusal names its status, so a card that says "(406)" can be diagnosed
  const status = /\b([45]\d\d) from\b/.exec(text)?.[1]
  return status === undefined ? `${source} did not answer` : `${source} did not answer (${status})`
}

// ---------- the globe ----------

export type Vec = [number, number, number]
export const vecOf = (point: LatLon): Vec => [Math.cos(point.lat * RAD) * Math.cos(point.lon * RAD), Math.cos(point.lat * RAD) * Math.sin(point.lon * RAD), Math.sin(point.lat * RAD)]
export const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const latLonOf = (v: Vec): LatLon => ({ lat: Math.asin(clamp(v[2], -1, 1)) / RAD, lon: Math.atan2(v[1], v[0]) / RAD })

// An orthographic view of the globe from far above `center`, north up: x to
// the east and y down the screen, in units of the globe's radius, and z
// toward the viewer (a point with z below 0 is on the far side).
export type View = { center: LatLon; e: Vec; n: Vec; c: Vec }
export function viewOf(center: LatLon): View {
  const lat = center.lat * RAD
  const lon = center.lon * RAD
  const c: Vec = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)]
  const e: Vec = [-Math.sin(lon), Math.cos(lon), 0]
  const n: Vec = [-Math.sin(lat) * Math.cos(lon), -Math.sin(lat) * Math.sin(lon), Math.cos(lat)]
  return { center, e, n, c }
}
export function project(view: View, v: Vec): Vec {
  return [dot(v, view.e), -dot(v, view.n), dot(v, view.c)]
}
export const projectPoint = (view: View, point: LatLon): Vec => project(view, vecOf(point))

// Points along the great circle from a to b, `steps` + 1 of them.
export function greatCircle(a: LatLon, b: LatLon, steps: number): Vec[] {
  const p = vecOf(a)
  const q = vecOf(b)
  const angle = Math.acos(clamp(dot(p, q), -1, 1))
  const out: Vec[] = []
  for (let step = 0; step <= steps; step++) {
    const share = step / steps
    if (angle < 1e-6) {
      out.push(p)
      continue
    }
    const s = Math.sin(angle)
    const wa = Math.sin((1 - share) * angle) / s
    const wb = Math.sin(share * angle) / s
    out.push([p[0] * wa + q[0] * wb, p[1] * wa + q[1] * wb, p[2] * wa + q[2] * wb])
  }
  return out
}
export const angleBetween = (a: LatLon, b: LatLon): number => Math.acos(clamp(dot(vecOf(a), vecOf(b)), -1, 1))

// ---------- the Sun ----------

const daysOf = (ms: number): number => ms / 86400000 + 2440587.5 - 2451545
// Where the Sun is overhead at a moment (low precision, a few hundredths of a
// degree): the centre of the day side.
export function subsolar(ms: number): LatLon {
  const days = daysOf(ms)
  const anomaly = (357.529 + 0.98560028 * days) * RAD
  const mean = 280.459 + 0.98564736 * days
  const longitude = (mean + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD
  const tilt = (23.439 - 0.00000036 * days) * RAD
  const ra = Math.atan2(Math.cos(tilt) * Math.sin(longitude), Math.cos(longitude)) / RAD
  const dec = Math.asin(Math.sin(tilt) * Math.sin(longitude)) / RAD
  const sidereal = 280.46061837 + 360.98564736629 * days
  return { lat: dec, lon: wrapLon(ra - sidereal) }
}
export const antipode = (point: LatLon): LatLon => ({ lat: -point.lat, lon: wrapLon(point.lon + 180) })
// The Sun's height over a place, degrees.
export const sunHeight = (ms: number, point: LatLon): number => 90 - angleBetween(subsolar(ms), point) / RAD

// ---------- the land ----------

// The world's land cut down for the globe's discs, which draw the Earth about
// 200 px across: rings thinned to about a fifth of a degree, islands smaller
// than a few hundred km across left out. Made once per map text.
export type EarthWorld = { air: AirWorld; coarse: Ring[] }
let coarse: { air: AirWorld; world: EarthWorld } | undefined

function thinRing(points: Float64Array, tolerance: number): Float64Array {
  const count = points.length / 2
  if (count < 4) return points
  const keep = new Uint8Array(count)
  keep[0] = 1
  keep[count - 1] = 1
  const stack: [number, number][] = [[0, count - 1]]
  while (stack.length > 0) {
    const [first, last] = stack.pop() ?? [0, 0]
    const ax = points[first * 2] ?? 0
    const ay = points[first * 2 + 1] ?? 0
    const bx = points[last * 2] ?? 0
    const by = points[last * 2 + 1] ?? 0
    const dx = bx - ax
    const dy = by - ay
    const length = Math.hypot(dx, dy)
    let farthest = -1
    let most = 0
    for (let at = first + 1; at < last; at++) {
      const px = points[at * 2] ?? 0
      const py = points[at * 2 + 1] ?? 0
      const distance = length === 0 ? Math.hypot(px - ax, py - ay) : Math.abs(dy * px - dx * py + bx * ay - by * ax) / length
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
  const out: number[] = []
  for (let at = 0; at < count; at++) if (keep[at] === 1) out.push(points[at * 2] ?? 0, points[at * 2 + 1] ?? 0)
  return Float64Array.from(out)
}

export function earthWorldOf(text: string): EarthWorld {
  const air = airWorldOf(text)
  if (coarse?.air === air) return coarse.world
  const rings: Ring[] = []
  for (const ring of air.land) {
    const span = Math.max(ring.east - ring.west, ring.north - ring.south)
    if (span < 1.2) continue
    const points = thinRing(ring.points, 0.18)
    if (points.length < 8) continue
    rings.push({ points, west: ring.west, east: ring.east, south: ring.south, north: ring.north })
  }
  const world = { air, coarse: rings }
  coarse = { air, world }
  return world
}
export const loadEarthWorld = async (file: (name: string) => Promise<string>): Promise<EarthWorld> => earthWorldOf(await file(EARTH_DATA_FILE))

// ---------- a flat local map ----------

// East and north of an origin in km (good to a few hundred km), and back.
export function localKm(origin: LatLon, point: LatLon): [number, number] {
  const east = wrapLon(point.lon - origin.lon) * RAD * EARTH_KM * Math.cos(origin.lat * RAD)
  const north = (point.lat - origin.lat) * RAD * EARTH_KM
  return [east, north]
}
// Where something moving on `course` (degrees from north) at `knots` is after `seconds`.
export function deadReckon(from: LatLon, course: number, knots: number, seconds: number): LatLon {
  const km = (knots * 1.852 * seconds) / 3600
  const north = Math.cos(course * RAD) * km
  const east = Math.sin(course * RAD) * km
  return { lat: from.lat + north / (RAD * EARTH_KM), lon: wrapLon(from.lon + east / (RAD * EARTH_KM * Math.cos(from.lat * RAD))) }
}
export function kmBetween(a: LatLon, b: LatLon): number {
  return angleBetween(a, b) * EARTH_KM
}
