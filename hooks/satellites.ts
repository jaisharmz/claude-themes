// What people have put up there, over the mod's place now: the crewed
// stations, Hubble, the brightest satellites, a sample of Starlink (a launch's
// "train" among them while it is new), the GPS and Galileo constellations,
// and the geostationary ones on their belt. The Satellites chart (catalog
// `sky-satellites`, feed kind `satellites`) is the round sky chart with them as
// its subject; the Constellations and Planets charts draw them faintly over
// their own picture when `sky.satellites` says so (src/SETTINGS.md).
//
// The orbits are CelesTrak's GP element sets (src/sky/NOTICE.md), one request
// per group through the runtime's getter, at most once every two hours for the
// same group and in practice once every six to twenty-four, kept as small
// samples in `.themes-satellites.json` in the settings folder so every session
// shares one budget. hooks/sgp4.ts moves each one to the moment; this module
// turns that into where to look from the place, whether the Sun lights it, the
// next pass and a layer hooks/sky.ts draws on its dome.

import type { FeedContext, Get } from "./feeds"
import type { NowInput, NowItem, NowSection } from "./now"
import { gstime, julianDate, propagateAt, sgp4init } from "./sgp4"
import type { Satrec } from "./sgp4"
import { DOME, fixed, horizontal, listRow, pointOf, renderSky, siderealTime, sunPosition } from "./sky"
import type { Box, Point, SkyData, SkyLayer, SkyLayerContext, SkyLayerView, SkyLook } from "./sky"
import { skySettingsOf } from "./settings"
import type { SatelliteMode } from "./settings"

export const SATELLITES_ID = "sky-satellites"
export const SATELLITES_KIND = "satellites"
// A load (from the cache, almost always) and a new drawing every three
// minutes; each drawing runs four, so the next arrives before it ends.
export const SATELLITES_EVERY_MS = 3 * 60_000
export const DRAWING_MS = 4 * 60_000
// The runtime's slot for the other sky charts, which the overlay spans.
export const SKY_SLOT_MS = 10 * 60_000
// CelesTrak asks that the same data be fetched at most once every two hours;
// a request that got no usable answer (offline, or CelesTrak down) may go
// again sooner. Its own wait is shorter than the backoff below, which alone
// says when; it still keeps another session off a request in flight.
export const MIN_GAP_MS = 2 * 60 * 60_000
const OFFLINE_RETRY_MS = 10 * 60_000
const HOUR = 60 * 60_000
const CELESTRAK = "https://celestrak.org/NORAD/elements/gp.php"
export const CACHE_FILE = ".themes-satellites.json"

const RAD = Math.PI / 180
// WGS-84, for the place on the ground
const EARTH_A = 6378.137
const EARTH_F = 1 / 298.257223563
const EARTH_E2 = EARTH_F * (2 - EARTH_F)
const GEO_RADIUS_KM = 42164.17

export type Kind = "station" | "hubble" | "bright" | "starlink" | "gps" | "galileo" | "geo"
export const KINDS: readonly Kind[] = ["station", "hubble", "bright", "starlink", "gps", "galileo", "geo"]
export const KIND_NAMES: Readonly<Record<Kind, string>> = { station: "Stations", hubble: "Hubble", bright: "Bright", starlink: "Starlink sample", gps: "GPS", galileo: "Galileo", geo: "GEO sample" }

export type Element = {
  id: number
  name: string
  kind: Kind
  // the international designator, "2026-210A": the launch's year and number
  launch: string
  epochMs: number
  meanMotion: number
  eccentricity: number
  inclination: number
  raan: number
  argPerigee: number
  meanAnomaly: number
  bstar: number
}

export type SatelliteData = {
  ok: boolean
  // when this load was made, the moment its drawing starts
  at: number
  elements: readonly Element[]
  // the Earth's elements from the star data, for the Sun
  earth: readonly number[]
  // when each group's elements were fetched
  fetched: Readonly<Record<string, number>>
  requests: number
  problems: readonly string[]
  // while CelesTrak's answers have stopped every request (PAUSE_MS)
  pausedUntil?: number
  // changes only when new elements arrive
  version: string
}

// ---------- the groups and their budget ----------

type Group = { id: string; query: string; every: number; isNotable: boolean }
// Each group at its own pace, never sooner than CelesTrak's two hours: the
// stations' elements change most (a reboost moves the ISS), GPS's once a day.
export const GROUPS: readonly Group[] = [
  { id: "stations", query: "GROUP=stations", every: 6 * HOUR, isNotable: true },
  { id: "hubble", query: "CATNR=20580", every: 24 * HOUR, isNotable: true },
  { id: "visual", query: "GROUP=visual", every: 12 * HOUR, isNotable: true },
  { id: "starlink", query: "GROUP=starlink", every: 24 * HOUR, isNotable: false },
  { id: "gps-ops", query: "GROUP=gps-ops", every: 24 * HOUR, isNotable: false },
  { id: "galileo", query: "GROUP=galileo", every: 24 * HOUR, isNotable: false },
  { id: "geo", query: "GROUP=geo", every: 24 * HOUR, isNotable: false },
]
// CSV, which CelesTrak's usage policy asks for over JSON (a third the size).
export const groupUrl = (group: Group): string => `${CELESTRAK}?${group.query}&FORMAT=CSV`
const groupsFor = (mode: SatelliteMode): readonly Group[] => (mode === "off" ? [] : mode === "notable" ? GROUPS.filter(group => group.isNotable) : GROUPS)

// A 403 or a 429 is CelesTrak saying to slow down, and it asks automated
// software to stop and tell a person: no group is asked again for a day, and
// the reason shows in the chart's card and in /themes status. Any other
// refusal (a 404 for a query it no longer takes) stops for the day as well.
export const PAUSE_MS = 24 * HOUR
// A 5xx is CelesTrak busy or down for a while, and no answer at all is the
// network: neither says to stop, so every request waits a backoff instead,
// from a quarter hour (CelesTrak's own wait after a 500 or 503) doubling to
// an hour, and the elements already held stay on show. Until Dec 15 a 503
// stopped everything for a day, so one on a first run left the chart empty.
export const RETRY_MS = 15 * 60_000
export const RETRY_MOST_MS = HOUR
export const retryAfter = (failures: number): number => Math.min(RETRY_MOST_MS, RETRY_MS * 2 ** Math.max(0, failures - 1))
// The status a failed request carries, if CelesTrak answered at all, and
// whether the failure is a passing one that only waits a backoff.
export function failureOf(message: string): { status?: number; isPassing: boolean } {
  const found = /\b(\d{3}) from /.exec(message)?.[1]
  const status = found === undefined ? undefined : Number(found)
  return { ...(status === undefined ? {} : { status }), isPassing: status === undefined || (status >= 500 && status <= 599) }
}

type Row = [number, string, Kind, string, number, number, number, number, number, number, number, number]
type Held = { fetchedAt?: number; triedAt?: number; isOffline?: boolean; failure?: string; rows: Row[] }
// The backoff after passing failures in a row: until when, how many, and why.
type Backoff = { until: number; failures: number; reason: string }
type Cache = { v: 1; groups: Record<string, Held>; pausedUntil?: number; pause?: string; backoff?: Backoff }

const rowOf = (e: Element): Row => [e.id, e.name, e.kind, e.launch, e.epochMs, e.meanMotion, e.eccentricity, e.inclination, e.raan, e.argPerigee, e.meanAnomaly, e.bstar]
const elementOf = (row: Row): Element => ({ id: row[0], name: row[1], kind: row[2], launch: row[3], epochMs: row[4], meanMotion: row[5], eccentricity: row[6], inclination: row[7], raan: row[8], argPerigee: row[9], meanAnomaly: row[10], bstar: row[11] })
const isRow = (value: unknown): value is Row => Array.isArray(value) && value.length === 12 && typeof value[0] === "number" && typeof value[1] === "string" && KINDS.includes(value[2] as Kind) && value.slice(4).every(each => typeof each === "number" && Number.isFinite(each))
const finite = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined)

export function cacheOf(text: string | undefined): Cache {
  const cache: Cache = { v: 1, groups: {} }
  if (text === undefined) return cache
  try {
    const raw = JSON.parse(text) as { pausedUntil?: unknown; pause?: unknown; backoff?: { until?: unknown; failures?: unknown; reason?: unknown }; groups?: Record<string, { fetchedAt?: unknown; triedAt?: unknown; isOffline?: unknown; failure?: unknown; rows?: unknown }> }
    const pausedUntil = finite(raw.pausedUntil)
    if (pausedUntil !== undefined) cache.pausedUntil = pausedUntil
    if (typeof raw.pause === "string") cache.pause = raw.pause
    const until = finite(raw.backoff?.until)
    const failures = finite(raw.backoff?.failures)
    if (until !== undefined && failures !== undefined) cache.backoff = { until, failures: Math.max(1, Math.floor(failures)), reason: typeof raw.backoff?.reason === "string" ? raw.backoff.reason : "CelesTrak did not answer" }
    for (const group of GROUPS) {
      const held = raw.groups?.[group.id]
      if (held === undefined || held === null || typeof held !== "object") continue
      const fetchedAt = finite(held.fetchedAt)
      const triedAt = finite(held.triedAt)
      cache.groups[group.id] = {
        ...(fetchedAt === undefined ? {} : { fetchedAt }),
        ...(triedAt === undefined ? {} : { triedAt }),
        ...(held.isOffline === true ? { isOffline: true } : {}),
        ...(typeof held.failure === "string" ? { failure: held.failure } : {}),
        rows: Array.isArray(held.rows) ? held.rows.filter(isRow) : [],
      }
    }
  } catch {
    // a broken file reads as none, and is written again at the next fetch
  }
  return cache
}

// Whether a group may be asked for now: its elements are older than its own
// pace, and no request for it went out within CelesTrak's two hours (ten
// minutes after one that brought no data).
export function isDue(held: Held | undefined, group: Group, now: number): boolean {
  if (held?.fetchedAt !== undefined && now - held.fetchedAt < Math.max(group.every, MIN_GAP_MS)) return false
  if (held?.triedAt !== undefined && now - held.triedAt < (held.isOffline === true ? OFFLINE_RETRY_MS : MIN_GAP_MS)) return false
  return true
}

// ---------- reading CelesTrak's answer ----------

type Omm = Record<string, unknown>
const numberOf = (value: unknown): number | undefined => {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value
  return typeof number === "number" && Number.isFinite(number) ? number : undefined
}
// CelesTrak's epochs are UTC with no zone and up to six decimals of seconds.
function epochOf(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined
  const found = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d(?:\.\d+)?)/.exec(value)
  if (found === null) return undefined
  const [, year, month, day, hour, minute, second] = found.map(Number) as [number, number, number, number, number, number, number]
  return Date.UTC(year, month - 1, day, hour, minute) + second * 1000
}

// A CSV answer's rows as records by its header's names (OMM's keywords),
// a field in double quotes allowed to hold commas.
function csvRecords(text: string): Omm[] {
  const lines = text.split(/\r?\n/).filter(line => line.trim() !== "")
  const fields = (line: string): string[] => {
    const out: string[] = []
    let field = ""
    let isQuoted = false
    for (let at = 0; at < line.length; at++) {
      const char = line[at] ?? ""
      if (isQuoted) {
        if (char === '"' && line[at + 1] === '"') {
          field += '"'
          at++
        } else if (char === '"') isQuoted = false
        else field += char
      } else if (char === '"') isQuoted = true
      else if (char === ",") {
        out.push(field)
        field = ""
      } else field += char
    }
    out.push(field)
    return out
  }
  const header = fields(lines[0] ?? "").map(name => name.trim())
  if (!header.includes("NORAD_CAT_ID") || !header.includes("MEAN_MOTION")) throw new Error("not element sets")
  return lines.slice(1).map(line => {
    const values = fields(line)
    return Object.fromEntries(header.map((name, index) => [name, values[index]?.trim() ?? ""]))
  })
}

// The element sets in a GP answer (OMM as CSV, or as JSON), each kept by its
// own numbers; one that lacks any is left out.
export function parseGp(text: string): Omit<Element, "kind">[] {
  const trimmed = text.trim()
  const records = trimmed.startsWith("[") ? (JSON.parse(trimmed) as unknown) : csvRecords(trimmed)
  if (!Array.isArray(records)) throw new Error("not element sets")
  const out: Omit<Element, "kind">[] = []
  for (const each of records as Omm[]) {
    if (each === null || typeof each !== "object") continue
    const id = numberOf(each.NORAD_CAT_ID)
    const epochMs = epochOf(each.EPOCH)
    const meanMotion = numberOf(each.MEAN_MOTION)
    const eccentricity = numberOf(each.ECCENTRICITY)
    const inclination = numberOf(each.INCLINATION)
    const raan = numberOf(each.RA_OF_ASC_NODE)
    const argPerigee = numberOf(each.ARG_OF_PERICENTER)
    const meanAnomaly = numberOf(each.MEAN_ANOMALY)
    const bstar = numberOf(each.BSTAR) ?? 0
    if (id === undefined || epochMs === undefined || meanMotion === undefined || meanMotion <= 0 || eccentricity === undefined || eccentricity < 0 || eccentricity >= 1) continue
    if (inclination === undefined || raan === undefined || argPerigee === undefined || meanAnomaly === undefined) continue
    const name = typeof each.OBJECT_NAME === "string" ? each.OBJECT_NAME.replace(/\s+/g, " ").trim() : String(id)
    const launch = typeof each.OBJECT_ID === "string" ? each.OBJECT_ID.trim() : ""
    out.push({ id, name, launch, epochMs, meanMotion, eccentricity, inclination, raan, argPerigee, meanAnomaly, bstar })
  }
  return out
}

// A stable order by catalog number, for samples that stay the same from one
// fetch to the next.
const scrambled = (id: number) => (Math.imul(id ^ 0x5bd1e995, 0x01000193) >>> 0) ^ (id >>> 3)
const STATIONS: Readonly<Record<number, string>> = { 25544: "ISS", 48274: "Tiangong" }
export const ISS = 25544
export const HUBBLE = 20580

// CelesTrak's names are in capitals; a word of four letters or more reads
// better as a name ("ENVISAT" as "Envisat", "SL-16 R/B" as it is).
export const titled = (name: string): string => name.replace(/\b([A-Z])([A-Z]{3,})\b/g, (_, first: string, rest: string) => `${first}${rest.toLowerCase()}`).slice(0, 16)

// The few of a group the mod keeps, each with its kind and a name to show.
export function sampleOf(groupId: string, sets: readonly Omit<Element, "kind">[]): Element[] {
  const as = (kind: Kind, list: readonly Omit<Element, "kind">[], name: (each: Omit<Element, "kind">) => string = each => each.name) => list.map(each => ({ ...each, kind, name: name(each) }))
  if (groupId === "stations") return as("station", sets.filter(each => each.id in STATIONS), each => STATIONS[each.id] ?? each.name)
  if (groupId === "hubble") return as("hubble", sets.filter(each => each.id === HUBBLE), () => "Hubble")
  if (groupId === "visual") return as("bright", sets.filter(each => !(each.id in STATIONS) && each.id !== HUBBLE).slice(0, 200), each => titled(each.name))
  if (groupId === "starlink") {
    // The two newest launches whole (a train while they are new), and a
    // spread of the rest.
    const launchOf = (each: Omit<Element, "kind">) => each.launch.slice(0, 8)
    const launches = [...new Set(sets.map(launchOf).filter(each => /^\d{4}-\d{3}$/.test(each)))].sort().reverse().slice(0, 2)
    const newest = sets.filter(each => launches.includes(launchOf(each))).slice(0, 60)
    const rest = sets.filter(each => !launches.includes(launchOf(each))).sort((a, b) => scrambled(a.id) - scrambled(b.id)).slice(0, 80)
    return as("starlink", [...newest, ...rest], each => each.name.replace(/^STARLINK/, "Starlink"))
  }
  if (groupId === "gps-ops") return as("gps", sets.slice(0, 40), each => (/PRN (\d+)/.exec(each.name) === null ? each.name.slice(0, 14) : `GPS PRN ${Number(/PRN (\d+)/.exec(each.name)?.[1])}`))
  if (groupId === "galileo") return as("galileo", sets.slice(0, 40), each => {
    const found = /GALILEO[- ]?(\w+)/.exec(each.name)
    return found === null ? each.name.slice(0, 14) : `Galileo ${found[1]}`
  })
  if (groupId === "geo") {
    // only those that hold still on the belt, the ones the arc draws
    const still = sets.filter(each => Math.abs(each.meanMotion - 1.0027) < 0.01 && each.inclination < 2 && each.eccentricity < 0.01)
    return as("geo", [...still].sort((a, b) => scrambled(a.id) - scrambled(b.id)).slice(0, 60), each => titled(each.name))
  }
  return []
}

// ---------- loading ----------

// The groups as this session last read or fetched them; the file is read
// again whenever a group falls due, since another session may have fetched it.
let memory: Cache | undefined
export function resetSatellites(): void {
  memory = undefined
  satrecs.clear()
  plans.clear()
  passMemo.clear()
}

let skyText: { text: string; data: SkyData } | undefined
function skyDataOf(text: string): SkyData {
  if (skyText?.text !== text) skyText = { text, data: JSON.parse(text) as SkyData }
  return skyText.data
}

const hashOf = (text: string): string => {
  let hash = 0x811c9dc5
  for (let at = 0; at < text.length; at++) hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193)
  return (hash >>> 0).toString(36)
}

// Which groups a scene needs: the Satellites chart all of them, the other
// charts what `sky.satellites` asks for.
export const modeFor = (entryId: string, settings: Readonly<Record<string, unknown>>): SatelliteMode => (entryId === SATELLITES_ID ? "all" : skySettingsOf(settings).satellites)

// The newer of two records of the same groups, group by group.
function merged(mine: Cache, other: Cache): Cache {
  const groups = { ...mine.groups }
  for (const [id, held] of Object.entries(other.groups)) {
    const own = groups[id]
    if (own === undefined || Math.max(held.fetchedAt ?? 0, held.triedAt ?? 0) > Math.max(own.fetchedAt ?? 0, own.triedAt ?? 0)) groups[id] = held
  }
  const pausedUntil = Math.max(mine.pausedUntil ?? 0, other.pausedUntil ?? 0)
  const pause = (other.pausedUntil ?? 0) > (mine.pausedUntil ?? 0) ? other.pause : mine.pause
  // The backoff written last is the one in force.
  const backoff = (other.backoff?.until ?? 0) > (mine.backoff?.until ?? 0) ? other.backoff : mine.backoff
  return { v: 1, groups, ...(pausedUntil > 0 ? { pausedUntil } : {}), ...(pause === undefined ? {} : { pause }), ...(backoff === undefined ? {} : { backoff }) }
}

export async function loadSatellites(get: Get, context: Pick<FeedContext, "now" | "entry" | "settings" | "file" | "shared">): Promise<SatelliteData> {
  const { now, shared } = context
  const store = shared === undefined ? undefined : { read: async () => cacheOf(await shared.read(CACHE_FILE).catch(() => undefined)), write: (cache: Cache) => shared.write(CACHE_FILE, `${JSON.stringify(cache)}\n`) }
  const wanted = groupsFor(modeFor(context.entry.id, context.settings))
  let cache = memory ?? (store === undefined ? cacheOf(undefined) : await store.read())
  const dueIn = (held: Cache) => (now < Math.max(held.pausedUntil ?? 0, held.backoff?.until ?? 0) ? [] : wanted.filter(group => isDue(held.groups[group.id], group, now)))
  let due = dueIn(cache)
  // Another session may have fetched since this one last looked: the file
  // decides, and what falls due is claimed in it before anything is asked.
  let unclaimed: Cache["groups"] = {}
  if (due.length > 0 && store !== undefined) {
    cache = merged(cache, await store.read())
    due = dueIn(cache)
    unclaimed = { ...cache.groups }
    if (due.length > 0) {
      cache = { ...cache, groups: { ...cache.groups } }
      for (const group of due) cache.groups[group.id] = { ...(cache.groups[group.id] ?? { rows: [] }), triedAt: now }
      await store.write(cache).catch(() => undefined)
    }
  }
  cache = { ...cache, groups: { ...cache.groups } }
  let requests = 0
  const problems: string[] = []
  for (const group of due) {
    requests++
    const held = cache.groups[group.id]
    const kept = { ...(held?.fetchedAt === undefined ? {} : { fetchedAt: held.fetchedAt }), rows: held?.rows ?? [] }
    let text: string
    try {
      text = await get(groupUrl(group))
    } catch (error) {
      const message = String(error)
      const { status, isPassing } = failureOf(message)
      // The group keeps the elements it had; a passing failure may ask for it
      // again soon, since it brought no data.
      cache.groups[group.id] = { ...kept, triedAt: now, failure: message, ...(isPassing ? { isOffline: true } : {}) }
      problems.push(`${group.id}: ${message}`)
      const said = status === undefined ? `CelesTrak did not answer for ${group.id}` : `CelesTrak answered ${status} for ${group.id}`
      if (isPassing) {
        const failures = (cache.backoff?.failures ?? 0) + 1
        cache = { ...cache, backoff: { until: now + retryAfter(failures), failures, reason: said } }
      } else {
        const { backoff: _, ...rest } = cache
        cache = { ...rest, pausedUntil: now + PAUSE_MS, pause: said }
      }
      // Every failure ends this load; the rest wait their turn.
      break
    }
    // An answer: whatever the backoff was waiting out is over.
    if (cache.backoff !== undefined) {
      const { backoff: _, ...rest } = cache
      cache = rest
    }
    try {
      cache.groups[group.id] = { fetchedAt: now, triedAt: now, rows: sampleOf(group.id, parseGp(text)).map(rowOf) }
    } catch (error) {
      // a 200 that holds no element sets ("No GP data found") is an answer:
      // kept as fetched, so it is not asked for again before its time
      cache.groups[group.id] = { ...kept, fetchedAt: now, triedAt: now, failure: String(error) }
      problems.push(`${group.id}: ${String(error)}`)
    }
  }
  // a load that stopped early gives back the groups it claimed and never asked for
  if (requests < due.length) {
    cache = { ...cache, groups: { ...cache.groups } }
    for (const group of due.slice(requests)) {
      const before = unclaimed[group.id]
      if (before === undefined) delete cache.groups[group.id]
      else cache.groups[group.id] = before
    }
  }
  memory = cache
  if (requests > 0 && store !== undefined) await store.write(cache).catch(error => problems.push(`cache: ${String(error)}`))
  if (cache.pausedUntil !== undefined && now < cache.pausedUntil) problems.unshift(`${cache.pause ?? "CelesTrak refused a request"}; no request until ${new Date(cache.pausedUntil).toISOString()}`)
  else if (cache.backoff !== undefined && now < cache.backoff.until) problems.unshift(`${cache.backoff.reason}; trying again at ${new Date(cache.backoff.until).toISOString()}`)
  const earth = skyDataOf(await context.file("sky-data.json")).planets["ter"] ?? []
  const fetched: Record<string, number> = {}
  const elements: Element[] = []
  const seen = new Set<number>()
  // A month-old element set no longer says where a satellite is.
  for (const group of GROUPS) {
    const held = cache.groups[group.id]
    if (held === undefined) continue
    if (held.fetchedAt !== undefined) fetched[group.id] = held.fetchedAt
    for (const row of held.rows) {
      if (seen.has(row[0]) || now - row[4] > 30 * 24 * HOUR) continue
      seen.add(row[0])
      elements.push(elementOf(row))
    }
  }
  return {
    ok: elements.length > 0,
    at: now,
    elements,
    earth,
    fetched,
    requests,
    problems,
    ...(cache.pausedUntil !== undefined && now < cache.pausedUntil ? { pausedUntil: cache.pausedUntil } : {}),
    version: hashOf(JSON.stringify(fetched)),
  }
}

// ---------- where each one is ----------

type Observer = { lat: number; lon: number; x: number; y: number; z: number; sinLat: number; cosLat: number; sinLon: number; cosLon: number }
function observerOf(latDegrees: number, lonDegrees: number): Observer {
  const lat = latDegrees * RAD
  const lon = lonDegrees * RAD
  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)
  const n = EARTH_A / Math.sqrt(1 - EARTH_E2 * sinLat * sinLat)
  return { lat: latDegrees, lon: lonDegrees, x: n * cosLat * Math.cos(lon), y: n * cosLat * Math.sin(lon), z: n * (1 - EARTH_E2) * sinLat, sinLat, cosLat, sinLon: Math.sin(lon), cosLon: Math.cos(lon) }
}

// The Sun's direction, a unit vector in the equatorial frame (J2000's: TEME's
// equinox is a third of a degree on by now, which moves the edge of the
// shadow by tens of kilometres, nothing a backdrop shows).
function sunVector(earth: readonly number[], ms: number): [number, number, number] {
  const [ra, dec] = sunPosition(earth, ms)
  return [Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec)]
}

// Whether the Sun lights a point: outside the cylinder of the Earth's shadow.
export function isSunlit(r: readonly [number, number, number], sun: readonly [number, number, number]): boolean {
  const along = r[0] * sun[0] + r[1] * sun[1] + r[2] * sun[2]
  if (along >= 0) return true
  const across = Math.hypot(r[0] - along * sun[0], r[1] - along * sun[1], r[2] - along * sun[2])
  return across > EARTH_A
}

// How high the Sun is over the place, degrees.
function sunAltitudeAt(earth: readonly number[], ms: number, observer: Observer): number {
  const [ra, dec] = sunPosition(earth, ms)
  return horizontal(ra, dec, siderealTime(ms, observer.lon), observer.lat * RAD)[0] / RAD
}

export type Seen = { ms: number; alt: number; az: number; height: number; range: number; isLit: boolean }

// Where a point fixed to the Earth (km, the Earth's own frame) is in the place's sky.
function lookFrom(observer: Observer, x: number, y: number, z: number): { alt: number; az: number; range: number } {
  const dx = x - observer.x
  const dy = y - observer.y
  const dz = z - observer.z
  const south = observer.sinLat * observer.cosLon * dx + observer.sinLat * observer.sinLon * dy - observer.cosLat * dz
  const east = -observer.sinLon * dx + observer.cosLon * dy
  const up = observer.cosLat * observer.cosLon * dx + observer.cosLat * observer.sinLon * dy + observer.sinLat * dz
  const range = Math.hypot(dx, dy, dz)
  return { alt: Math.asin(up / range), az: Math.atan2(east, -south), range }
}

// A satellite seen from the place at a moment: where to look, how high it
// flies and whether the Sun lights it.
export function seenAt(satrec: Satrec, ms: number, observer: Observer, sun: readonly [number, number, number]): Seen | undefined {
  const state = propagateAt(satrec, ms)
  if (state === undefined) return undefined
  const [x, y, z] = state.r
  const theta = gstime(julianDate(ms))
  const cos = Math.cos(theta)
  const sin = Math.sin(theta)
  const { alt, az, range } = lookFrom(observer, cos * x + sin * y, -sin * x + cos * y, z)
  const radius = Math.hypot(x, y, z)
  const sinLat = z / radius
  return { ms, alt, az, range, height: radius - EARTH_A * (1 - EARTH_F * sinLat * sinLat), isLit: isSunlit(state.r, sun) }
}

// Where one satellite is in the place's sky at a moment, for the tests and
// for whatever else wants one look.
export function lookAt(element: Element, ms: number, latDegrees: number, lonDegrees: number, earth: readonly number[]): Seen | undefined {
  return seenAt(satrecOf(element), ms, observerOf(latDegrees, lonDegrees), sunVector(earth, ms))
}

// One propagator per element set, made once.
const satrecs = new Map<string, Satrec>()
function satrecOf(element: Element): Satrec {
  const key = `${element.id}|${element.epochMs}`
  let satrec = satrecs.get(key)
  if (satrec === undefined) {
    if (satrecs.size > 3000) satrecs.clear()
    satrec = sgp4init({ ...element })
    satrecs.set(key, satrec)
  }
  return satrec
}

// ---------- passes ----------

export type PassState = "visible" | "daylight" | "shadow"
export type Pass = { rise: number; set: number; maxAt: number; maxAlt: number; riseAz: number; setAz: number; state: PassState; isNow: boolean }

const MIN_PASS = 10 * RAD

// The next passes over the place that climb at least 10 degrees, from `from`
// (the one under way if it is up): the first, and the first that can be seen
// (sunlit in a dark sky), within two days. `always` when it never sets.
type Passes = { next?: Pass; visible?: Pass; always?: Seen }
// Worked out once per drawing: its card is built for every window shape.
const passMemo = new Map<string, Passes>()
export function passesOf(element: Element, from: number, latDegrees: number, lonDegrees: number, earth: readonly number[]): Passes {
  const key = `${element.id}|${element.epochMs}|${from}|${latDegrees},${lonDegrees}`
  const held = passMemo.get(key)
  if (held !== undefined) return held
  if (passMemo.size > 32) passMemo.clear()
  const found = searchPasses(element, from, latDegrees, lonDegrees, earth)
  passMemo.set(key, found)
  return found
}
function searchPasses(element: Element, from: number, latDegrees: number, lonDegrees: number, earth: readonly number[]): Passes {
  const satrec = satrecOf(element)
  const observer = observerOf(latDegrees, lonDegrees)
  const sun = sunVector(earth, from)
  const altAt = (ms: number) => seenAt(satrec, ms, observer, sun)?.alt ?? -Math.PI / 2
  const step = element.meanMotion > 6.4 ? 30_000 : 120_000
  const end = from + 48 * HOUR
  // a crossing of the horizon between two times, to a second
  const crossing = (low: number, high: number, isRising: boolean) => {
    let [a, b] = [low, high]
    while (b - a > 1000) {
      const middle = (a + b) / 2
      if (altAt(middle) > 0 === isRising) b = middle
      else a = middle
    }
    return (a + b) / 2
  }
  let t = from
  if (altAt(from) > 0) {
    // under way: back to where it rose, or say it never sets
    let back = from
    while (altAt(back - step) > 0 && from - back < 26 * HOUR) back -= step
    if (from - back >= 26 * HOUR) {
      const now = seenAt(satrec, from, observer, sun)
      return now === undefined ? {} : { always: now }
    }
    t = back - step
  }
  const found: { next?: Pass; visible?: Pass } = {}
  while (t < end && (found.next === undefined || found.visible === undefined)) {
    if (altAt(t) > 0 || altAt(t + step) <= 0) {
      t += step
      continue
    }
    const rise = crossing(t, t + step, true)
    let set = rise
    let maxAt = rise
    let maxAlt = 0
    // from a step after the rise, which itself may read a hair below the horizon
    for (let at = rise + step; at < rise + 26 * HOUR; at += step) {
      const alt = altAt(at)
      if (alt > maxAlt) {
        maxAlt = alt
        maxAt = at
      }
      if (alt <= 0) {
        set = crossing(at - step, at, false)
        break
      }
      set = at
    }
    // the highest point, to the second
    for (let fine = Math.max(rise, maxAt - step); fine <= Math.min(set, maxAt + step); fine += 2000) {
      const alt = altAt(fine)
      if (alt > maxAlt) {
        maxAlt = alt
        maxAt = fine
      }
    }
    if (maxAlt >= MIN_PASS) {
      let state: PassState = "daylight"
      const samples = Math.max(2, Math.min(240, Math.round((set - rise) / 20_000)))
      for (let index = 0; index <= samples; index++) {
        const at = rise + ((set - rise) * index) / samples
        const seen = seenAt(satrec, at, observer, sunVector(earth, at))
        if (seen === undefined || sunAltitudeAt(earth, at, observer) > -6) continue
        if (seen.isLit) {
          state = "visible"
          break
        }
        state = "shadow"
      }
      const riseSeen = seenAt(satrec, rise, observer, sun)
      const setSeen = seenAt(satrec, set, observer, sun)
      const pass: Pass = { rise, set, maxAt, maxAlt, riseAz: riseSeen?.az ?? 0, setAz: setSeen?.az ?? 0, state, isNow: rise <= from && set >= from }
      found.next ??= pass
      if (state === "visible") found.visible ??= pass
    }
    t = set + step
  }
  return found
}

// ---------- what a drawing shows ----------

export type Planned = { element: Element; marks: Seen[]; track: Seen[]; maxAlt: number; isTrain: boolean; ownsTrack: boolean }
export type Plan = { from: number; until: number; isDark: boolean; objects: Planned[]; counts: Record<Kind, number>; observer: Observer; earth: readonly number[]; follow?: number; isOverlay: boolean; mode: "notable" | "all" }

// How many of each kind a drawing keeps, so it stays light: the Satellites
// chart, then an overlay of all of them, then an overlay of the notable ones.
const CAPS: Readonly<Record<"scene" | "all" | "notable", Readonly<Record<Kind, number>>>> = {
  scene: { station: 4, hubble: 1, bright: 24, starlink: 36, gps: 14, galileo: 14, geo: 40 },
  all: { station: 4, hubble: 1, bright: 10, starlink: 14, gps: 10, galileo: 10, geo: 24 },
  notable: { station: 4, hubble: 1, bright: 10, starlink: 0, gps: 0, galileo: 0, geo: 0 },
}
const RANK: Readonly<Record<Kind, number>> = { station: 0, hubble: 1, bright: 2, starlink: 3, gps: 4, galileo: 5, geo: 6 }
const isLow = (element: Element) => element.meanMotion > 6.4

const plans = new Map<string, Plan>()

// Each satellite up at some moment of the drawing, where it is at each of the
// drawing's steps (every 30 s, or every minute over a ten-minute chart) and
// along its track a few minutes on (an hour for GPS and Galileo, which move
// slowly; none for the geostationary ones, which hold still).
export function planOf(data: SatelliteData, from: number, until: number, latDegrees: number, lonDegrees: number, options: { mode: "notable" | "all"; isOverlay: boolean; follow?: number }): Plan {
  const key = `${data.version}|${data.at}|${data.elements.length}|${from}|${until}|${latDegrees},${lonDegrees}|${options.mode}|${options.isOverlay}|${options.follow ?? ""}`
  const held = plans.get(key)
  if (held !== undefined) return held
  const observer = observerOf(latDegrees, lonDegrees)
  const sun = sunVector(data.earth, (from + until) / 2)
  const isDark = sunAltitudeAt(data.earth, from, observer) < -6
  const step = until - from > 5 * 60_000 ? 60_000 : 30_000
  const marks: number[] = []
  for (let at = from; at < until; at += step) marks.push(at)
  marks.push(until)
  const caps = CAPS[options.isOverlay ? options.mode : "scene"]
  const ahead = options.isOverlay ? 2 * 60_000 : 5 * 60_000
  const found: Planned[] = []
  for (const element of data.elements) {
    const isFollowed = element.id === options.follow
    if (!isFollowed && caps[element.kind] === 0) continue
    const satrec = satrecOf(element)
    // a quick look at the drawing's ends and middle first
    const probes = [from, (from + until) / 2, until].map(at => seenAt(satrec, at, observer, sun))
    if (probes.every(each => each === undefined || each.alt < (isLow(element) ? -25 * RAD : 0))) continue
    const seen = marks.map(at => seenAt(satrec, at, observer, sun))
    if (seen.some(each => each === undefined) || !seen.some(each => (each?.alt ?? -1) > 0)) continue
    const track: Seen[] = []
    if (element.kind !== "geo") {
      const trackStep = isLow(element) ? 30_000 : 5 * 60_000
      // the one followed shows the rest of its pass
      const trackEnd = until + (isLow(element) ? (isFollowed ? 10 * 60_000 : ahead) : 60 * 60_000)
      for (let at = from; at <= trackEnd; at += trackStep) {
        const point = seenAt(satrec, at, observer, sun)
        if (point !== undefined) track.push(point)
      }
    }
    const definite = seen as Seen[]
    found.push({ element, marks: definite, track, maxAlt: Math.max(...definite.map(each => each.alt)), isTrain: false, ownsTrack: false })
  }
  // Starlink's trains: three or more of one launch in view, still bunched
  // in their orbit (their arguments of latitude within 12 degrees of their
  // middle, about 1,400 km either way). The one trailing draws the track
  // they all fly.
  const latitudeArgument = (each: Planned) => {
    const e = each.element
    return (((e.argPerigee + e.meanAnomaly + (e.meanMotion * 360 * (from - e.epochMs)) / 86_400_000) % 360) + 360) % 360
  }
  const byLaunch = new Map<string, Planned[]>()
  for (const each of found) if (each.element.kind === "starlink") byLaunch.set(each.element.launch.slice(0, 8), [...(byLaunch.get(each.element.launch.slice(0, 8)) ?? []), each])
  for (const [, members] of byLaunch) {
    if (members.length < 3) continue
    const angles = members.map(latitudeArgument)
    const middle = Math.atan2(angles.reduce((sum, a) => sum + Math.sin(a * RAD), 0), angles.reduce((sum, a) => sum + Math.cos(a * RAD), 0)) / RAD
    const offsets = angles.map(a => ((((a - middle) % 360) + 540) % 360) - 180)
    if (offsets.some(offset => Math.abs(offset) > 12)) continue
    let trailing = 0
    members.forEach((each, index) => {
      each.isTrain = true
      if ((offsets[index] ?? 0) < (offsets[trailing] ?? 0)) trailing = index
    })
    const owner = members[trailing]
    if (owner !== undefined) owner.ownsTrack = true
  }
  // Within each kind's cap: the followed one always, then trains, then the highest.
  const objects: Planned[] = []
  for (const kind of KINDS) {
    const ofKind = found.filter(each => each.element.kind === kind).sort((a, b) => Number(b.element.id === options.follow) - Number(a.element.id === options.follow) || Number(b.isTrain) - Number(a.isTrain) || b.maxAlt - a.maxAlt)
    objects.push(...ofKind.filter((each, index) => index < caps[kind] || each.element.id === options.follow))
  }
  const counts = Object.fromEntries(KINDS.map(kind => [kind, objects.filter(each => each.element.kind === kind).length])) as Record<Kind, number>
  const plan: Plan = { from, until, isDark, objects, counts, observer, earth: data.earth, isOverlay: options.isOverlay, mode: options.mode, ...(options.follow === undefined ? {} : { follow: options.follow }) }
  if (plans.size > 24) plans.clear()
  plans.set(key, plan)
  return plan
}

// ---------- the words ----------

const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
const grouped = (value: number) => Math.round(value).toLocaleString("en-US")
export const heightText = (km: number) => `${grouped(km < 2000 ? km : Math.round(km / 10) * 10)} km`
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
function clockTime(ms: number): string {
  const at = new Date(ms)
  const hours = at.getHours()
  return `${hours % 12 === 0 ? 12 : hours % 12}:${String(at.getMinutes()).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`
}
// "Today 7:42 PM", "Tomorrow 5:10 AM", "Sun 6:12 PM", in the computer's own time.
export function whenText(ms: number, now: number): string {
  const day = new Date(ms)
  const today = new Date(now)
  const tomorrow = new Date(now + 24 * HOUR)
  const named = day.toDateString() === today.toDateString() ? "Today" : day.toDateString() === tomorrow.toDateString() ? "Tomorrow" : (WEEKDAYS[day.getDay()] ?? "")
  return `${named} ${clockTime(ms)}`
}
export const lightText = (seen: Pick<Seen, "isLit">, isDark: boolean): string => (!isDark ? "by day" : seen.isLit ? "sunlit" : "in shadow")

// What a list says about one in view: where to look and how high it flies.
export type Overhead = { id: number; name: string; kind: Kind; alt: number; az: number; height: number; isLit: boolean; isDark: boolean; isFollowed: boolean; isTrain: boolean }
export function overheadOf(plan: Plan): Overhead[] {
  return plan.objects
    .filter(each => (each.marks[0]?.alt ?? -1) > 0)
    .map(each => {
      const now = each.marks[0] as Seen
      return { id: each.element.id, name: each.element.name, kind: each.element.kind, alt: now.alt, az: now.az, height: now.height, isLit: now.isLit, isDark: plan.isDark, isFollowed: each.element.id === plan.follow, isTrain: each.isTrain }
    })
    .sort((a, b) => Number(b.isFollowed) - Number(a.isFollowed) || Math.min(RANK[a.kind], 3) - Math.min(RANK[b.kind], 3) || b.alt - a.alt)
}

// ---------- the drawing ----------

// Each kind's color at night and on paper: stations warm, Hubble pale blue,
// the bright ones white, Starlink blue, GPS green, Galileo violet, the
// geostationary ones brass.
const COLORS: Readonly<Record<Kind, readonly [string, string]>> = {
  station: ["#ffe2a0", "#bd542e"],
  hubble: ["#cfe3ff", "#2c467a"],
  bright: ["#f4f6ff", "#212942"],
  starlink: ["#9fc2ff", "#4d668f"],
  gps: ["#93e3c4", "#2f6b55"],
  galileo: ["#cdb8ff", "#5b4a8a"],
  geo: ["#f0c987", "#8c734d"],
}
const CLASS: Readonly<Record<Kind, string>> = { station: "ks", hubble: "kh", bright: "kb", starlink: "kl", gps: "kg", galileo: "ke", geo: "ko" }
// The names' sizes on the dome, in its units, and the class of each set:
// the sky (hooks/sky.ts) shows "dw" in a wide window and "dn" in a narrow
// one, where 28 units is about 12.5 px in a 1440 px window and never smaller
// than the constellations' own names there.
const NAME_SETS = [
  { size: 18, set: "dw" },
  { size: 28, set: "dn" },
] as const
const HALO: Readonly<Record<Kind, number>> = { station: 12, hubble: 9, bright: 7, starlink: 5, gps: 6, galileo: 6, geo: 5 }

// A kind's mark at a point, drawn to its scale: a station's body and two wide
// panels, Hubble's tube and arrays, a diamond, a dot, a triangle, a square.
function symbolAt(kind: Kind, x: number, y: number, scale = 1): string {
  const f = (value: number) => fixed(value * scale)
  const at = (dx: number, dy: number) => `${fixed(x + dx * scale)} ${fixed(y + dy * scale)}`
  if (kind === "station") return `<path d="M${at(-11, -4)}h${f(7)}v${f(8)}h${f(-7)}zM${at(4, -4)}h${f(7)}v${f(8)}h${f(-7)}zM${at(-4, -1.5)}h${f(8)}v${f(3)}h${f(-8)}z"/>`
  if (kind === "hubble") return `<path d="M${at(-6, -2.2)}h${f(12)}v${f(4.4)}h${f(-12)}zM${at(-2.6, -8)}h${f(1.8)}v${f(16)}h${f(-1.8)}zM${at(1, -8)}h${f(1.8)}v${f(16)}h${f(-1.8)}z"/>`
  if (kind === "bright") return `<path d="M${at(0, -4.5)}l${f(3.6)} ${f(4.5)}l${f(-3.6)} ${f(4.5)}l${f(-3.6)} ${f(-4.5)}z"/>`
  if (kind === "gps") return `<path d="M${at(0, -4)}l${f(3.7)} ${f(6.4)}h${f(-7.4)}z"/>`
  if (kind === "galileo") return `<path d="M${at(-3, -3)}h${f(6)}v${f(6)}h${f(-6)}z"/>`
  return `<circle cx="${fixed(x)}" cy="${fixed(y)}" r="${f(kind === "starlink" ? 1.9 : 2.3)}"/>`
}

// Ramer-Douglas-Peucker on a run of points: the few that draw it within `tolerance`.
function thinned(points: readonly Point[], tolerance: number): Point[] {
  if (points.length < 3) return [...points]
  const keep = new Array<boolean>(points.length).fill(false)
  keep[0] = true
  keep[points.length - 1] = true
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length > 0) {
    const [first, last] = stack.pop() as [number, number]
    const a = points[first] as Point
    const b = points[last] as Point
    let worst = 0
    let at = -1
    for (let index = first + 1; index < last; index++) {
      const p = points[index] as Point
      const length = Math.hypot(b.x - a.x, b.y - a.y)
      const distance = length === 0 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / length
      if (distance > worst) {
        worst = distance
        at = index
      }
    }
    if (worst > tolerance && at > 0) {
      keep[at] = true
      stack.push([first, at], [at, last])
    }
  }
  return points.filter((_, index) => keep[index])
}

type Options = { mode: "notable" | "all"; isOverlay: boolean; follow?: number }

// The layer a sky chart draws over its dome: the plan's satellites, each with
// its track and, for the notable ones, its name; on the Satellites chart also
// the cards in the gutters, and a dome turned toward the followed satellite
// while it is up.
export function satelliteLayer(data: SatelliteData, options: Options): (context: SkyLayerContext) => SkyLayer {
  return context => {
    const plan = planOf(data, context.from, context.until, context.lat, context.lon, options)
    const followed = plan.objects.find(each => each.element.id === options.follow)
    const middle = followed?.marks[Math.floor(followed.marks.length / 2)]
    return {
      ...(options.isOverlay || followed === undefined || middle === undefined ? {} : { center: { alt: Math.max(middle.alt, 14 * RAD), az: middle.az, name: followed.element.name } }),
      ...(options.isOverlay ? {} : { left: (width: number) => countsCard(plan, data, width), right: (width: number) => overheadCard(plan, data, width) }),
      draw: view => drawPlan(plan, view, options),
    }
  }
}

// What a drawing keeps first when it must keep fewer: the one followed, the
// stations and Hubble, the brightest, a train, GPS and Galileo, the
// geostationary ones, then the rest of the Starlink sample.
function importance(each: Planned, follow: number | undefined): number {
  if (each.element.id === follow) return 0
  const kind = each.element.kind
  return kind === "station" || kind === "hubble" ? 1 : kind === "bright" ? 2 : each.isTrain ? 3 : kind === "gps" || kind === "galileo" ? 4 : kind === "geo" ? 5 : 6
}

function drawPlan(plan: Plan, view: SkyLayerView, options: Options): { svg: string; css: (isPaper: boolean) => string; shared: string; count: number } {
  const { project } = view
  const objects = view.limit === undefined ? plan.objects : [...plan.objects].sort((a, b) => importance(a, options.follow) - importance(b, options.follow) || b.maxAlt - a.maxAlt).slice(0, view.limit)
  const duration = plan.until - plan.from
  const isMoving = view.span > 0 && duration > 0
  let keyframes = ""
  let tracks = ""
  let markers = ""
  let moving = 0
  const lighting = (seen: Seen) => (seen.alt < 0 ? 0 : !plan.isDark ? 0.72 : seen.isLit ? 1 : 0.3)
  // the tracks, by kind and light: sunlit in a dark sky solid, in the
  // Earth's shadow dotted
  const runs = new Map<string, string>()
  const addRun = (key: string, points: Point[]) => {
    const thin = thinned(points, 0.8)
    if (thin.length < 2) return
    runs.set(key, (runs.get(key) ?? "") + thin.map((p, index) => `${index === 0 ? "M" : "L"}${fixed(p.x)} ${fixed(p.y)}`).join(""))
  }
  for (const each of objects) {
    // a train's members fly one track: its lead draws it
    if (each.isTrain && !each.ownsTrack) continue
    const kind = each.element.kind
    let run: Point[] = []
    let runLit = true
    const isFollowed = each.element.id === options.follow
    const flush = () => {
      addRun(`${kind}|${runLit ? "l" : "s"}|${isFollowed ? "f" : ""}`, run)
      run = []
    }
    for (const seen of each.track) {
      const point = seen.alt > -1.5 * RAD ? project(seen.alt, seen.az) : undefined
      const lit = !plan.isDark || seen.isLit
      if (point === undefined) {
        flush()
        continue
      }
      if (lit !== runLit && run.length > 0) {
        const last = run[run.length - 1] as Point
        flush()
        run = [last]
      }
      runLit = lit
      run.push(point)
    }
    flush()
  }
  for (const [key, d] of runs) {
    const [kind, light, followed] = key.split("|") as [Kind, string, string]
    tracks += `<path class="tr ${CLASS[kind]}${light === "s" ? " sh" : ""}${followed === "f" ? " tf" : ""}" d="${d}"/>`
  }
  // the geostationary belt, where it stands in the place's sky
  if (plan.mode === "all") {
    let arc = ""
    let open = false
    let top: Point | undefined
    for (let degrees = -84; degrees <= 84; degrees += 3) {
      const lon = (plan.observer.lon + degrees) * RAD
      const { alt, az } = lookFrom(plan.observer, GEO_RADIUS_KM * Math.cos(lon), GEO_RADIUS_KM * Math.sin(lon), 0)
      const point = alt > 0 ? project(alt, az) : undefined
      if (point === undefined) {
        open = false
        continue
      }
      // its name goes over the point of it nearest the dome's middle, where no card reaches
      if (top === undefined || Math.hypot(point.x - DOME.x, point.y - DOME.y) < Math.hypot(top.x - DOME.x, top.y - DOME.y)) top = point
      arc += `${open ? "L" : "M"}${fixed(point.x)} ${fixed(point.y)}`
      open = true
    }
    if (arc !== "") {
      tracks += `<path class="arc ${CLASS.geo}" d="${arc}"/>`
      if (!plan.isOverlay && top !== undefined) {
        for (const { size, set } of NAME_SETS) {
          const half = 18 * size * 0.6 * 0.5
          const box: Box = { left: top.x - half, top: top.y - 16 - size, right: top.x + half, bottom: top.y - 10 }
          if (!view.isBlocked(box)) tracks += `<text class="sl ka ${set}" x="${fixed(top.x)}" y="${fixed(top.y - 16)}" text-anchor="middle">GEOSTATIONARY BELT</text>`
        }
      }
    }
  }
  // each satellite: its mark where it is at the drawing's start, moved
  // through each step by one keyframes rule, dimmed in the shadow and gone
  // below the horizon
  // Names come in two sets, as the dome's own words do: at their own size in
  // a wide window, and larger where the dome is small. In each, a train is
  // named once, on the highest of its members whose name stays clear, and no
  // name lies over another at any step: each placed copy keeps its box at
  // each step it shows.
  const sets = NAME_SETS.map(({ size, set }) => ({ size, set, named: new Set<number>(), namedTrains: new Set<string>(), placed: [] as (Box | undefined)[][] }))
  const bright = plan.objects.filter(each => each.element.kind === "bright").sort((a, b) => b.maxAlt - a.maxAlt).slice(0, 3).map(each => each.element.id)
  for (const each of objects) {
    const kind = each.element.kind
    const isFollowed = each.element.id === options.follow
    const points: (Point | undefined)[] = each.marks.map(seen => project(seen.alt, seen.az))
    const start = points.find(point => point !== undefined)
    if (start === undefined) continue
    let last = start
    const frames = each.marks.map((seen, index) => {
      const point = points[index] ?? last
      last = point
      return { at: (seen.ms - plan.from) / Math.max(1, duration), x: point.x - start.x, y: point.y - start.y, opacity: points[index] === undefined ? 0 : lighting(seen) }
    })
    const first = frames[0] ?? { at: 0, x: 0, y: 0, opacity: 1 }
    const scale = isFollowed ? 1.5 : kind === "station" ? 1.25 : 1
    const isLitNow = plan.isDark && each.marks.some(seen => seen.isLit && seen.alt > 0)
    const halo = isLitNow && (!plan.isOverlay || kind === "station" || kind === "hubble") ? `<circle class="h" cx="${fixed(start.x)}" cy="${fixed(start.y)}" r="${fixed(HALO[kind] * scale)}"/>` : ""
    // a name for the notable ones, pointed toward the middle, kept only if
    // no card covers it at any step
    const launch = each.element.launch.slice(0, 8)
    let label = ""
    for (const { size, set, named, namedTrains, placed } of sets) {
      const isTrainName = !plan.isOverlay && each.isTrain && !namedTrains.has(launch)
      const wantsName = isFollowed || kind === "station" || kind === "hubble" || isTrainName || (!plan.isOverlay && bright.includes(each.element.id))
      if (!wantsName || named.has(each.element.id)) continue
      const text = isTrainName && !isFollowed ? "Starlink train" : each.element.name
      const gap = HALO[kind] * scale + 4
      const width = text.length * size * 0.6
      // The name sits on the side toward the middle, so a mark crossing the
      // dome has two copies of it, each shown while its side faces inward.
      // Each copy is checked against the chat and the cards, and against the
      // names already placed, only while it shows and the mark is up (below
      // the horizon the mark is hidden, its point past the ring).
      const sideOf = (frame: (typeof frames)[number]) => start.x + frame.x > DOME.x
      const sides = [true, false].filter(isLeft => frames.some(frame => frame.opacity > 0 && sideOf(frame) === isLeft))
      // beside the mark, or a line above or below it where that is taken
      const boxesOf = (isLeft: boolean, lift: number): (Box | undefined)[] =>
        frames.map(frame => {
          if (frame.opacity <= 0 || sideOf(frame) !== isLeft) return undefined
          const x = start.x + frame.x + (isLeft ? -gap - width : gap)
          const y = start.y + frame.y + lift
          return { left: x - 2, top: y - (12 * size) / 18, right: x + width + 2, bottom: y + (10 * size) / 18 }
        })
      const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
      const isClear = (boxes: readonly (Box | undefined)[]) =>
        boxes.every((box, step) => box === undefined || (!view.isBlocked(box) && placed.every(other => other[step] === undefined || !overlaps(other[step] as Box, box))))
      const clear = sides.flatMap(isLeft => {
        const lift = [0, -size, size].find(each => isClear(boxesOf(isLeft, each)))
        return lift === undefined ? [] : [{ isLeft, lift }]
      })
      if (clear.length > 0) {
        named.add(each.element.id)
        if (isTrainName) namedTrains.add(launch)
      }
      for (const { isLeft, lift } of clear) {
        placed.push(boxesOf(isLeft, lift))
        // the still shows the copy for the drawing's first moment
        const styles: string[] = []
        if (sides.length > 1 && sideOf(frames[0] ?? first) !== isLeft) styles.push("opacity:0")
        if (sides.length > 1 && isMoving) {
          const name = `q${moving++}`
          keyframes += `@keyframes ${name}{${frames.map(frame => `${fixed(frame.at * 100)}%{opacity:${sideOf(frame) === isLeft ? 1 : 0}}`).join("")}}`
          styles.unshift(`animation-name:${name}`)
        }
        const attributes = ` class="sl ${set}${sides.length > 1 && isMoving ? " mv" : ""}"${styles.length === 0 ? "" : ` style="${styles.join(";")}"`}`
        label += `<text${attributes} x="${fixed(start.x + (isLeft ? -gap : gap))}" y="${fixed(start.y + lift + size / 3)}"${isLeft ? ' text-anchor="end"' : ""}>${escaped(text)}</text>`
      }
    }
    // keyframes only where the motion bends or the light changes
    const kept: typeof frames = []
    frames.forEach((frame, index) => {
      const before = kept[kept.length - 1]
      const after = frames[index + 1]
      if (before === undefined || after === undefined) {
        kept.push(frame)
        return
      }
      const share = (frame.at - before.at) / Math.max(1e-9, after.at - before.at)
      const off = Math.hypot(before.x + (after.x - before.x) * share - frame.x, before.y + (after.y - before.y) * share - frame.y)
      if (off > 0.6 || frame.opacity !== before.opacity || frame.opacity !== after.opacity) kept.push(frame)
    })
    const hasMotion = isMoving && kept.some(frame => Math.abs(frame.x) > 0.3 || Math.abs(frame.y) > 0.3 || frame.opacity !== first.opacity)
    let style = ""
    if (hasMotion) {
      const name = `q${moving++}`
      const fades = kept.some(frame => frame.opacity !== first.opacity)
      keyframes += `@keyframes ${name}{${kept.map(frame => `${fixed(frame.at * 100)}%{translate:${Math.round(frame.x)}px ${Math.round(frame.y)}px${fades ? `;opacity:${fixed(frame.opacity)}` : ""}}`).join("")}}`
      style = ` style="animation-name:${name}"`
    }
    const opacity = first.opacity === 1 ? "" : ` opacity="${fixed(first.opacity)}"`
    markers += `<g class="${CLASS[kind]}${isFollowed ? " kf" : ""}${style === "" ? "" : " mv"}"${opacity}${style}>${halo}${symbolAt(kind, start.x, start.y, scale)}${label}</g>`
  }
  const svg = tracks + markers === "" ? "" : `<g${plan.isOverlay ? ' class="ov"' : ""}>${tracks}${markers}</g>`
  const css = (isPaper: boolean) =>
    KINDS.map(kind => `.${CLASS[kind]}{fill:${COLORS[kind][isPaper ? 1 : 0]};stroke:${COLORS[kind][isPaper ? 1 : 0]}}`).join("") +
    `.sl{fill:${isPaper ? "#212942" : "#e8eef8"}}.ka{fill:${COLORS.geo[isPaper ? 1 : 0]}}`
  const shared =
    // every moving mark on the drawing's one clock; each names its own keyframes
    (isMoving ? `.mv{animation-duration:${fixed(view.span)}s;animation-timing-function:linear;animation-delay:-${fixed(view.elapsed)}s;animation-fill-mode:both}` : "") +
    `.tr{fill:none;stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round;opacity:.42}.tr.sh{stroke-dasharray:2 6;opacity:.3}.tr.tf{stroke-width:2.6;opacity:.7}` +
    `.arc{fill:none;stroke-width:2.6;stroke-linecap:round;stroke-dasharray:0 9;opacity:.5}.h{opacity:.2;stroke:none}` +
    `.sl{font-size:${NAME_SETS[0].size}px;letter-spacing:.05em;stroke:none}.sl.dn{font-size:${NAME_SETS[1].size}px}.ka{opacity:.6}.kf path,.kf circle{stroke-width:.6}.gq{font-size:14px;letter-spacing:.04em;opacity:.72}` +
    `.ov{opacity:${options.mode === "all" ? 0.55 : 0.65}}.ov .sl{fill-opacity:.8}` +
    keyframes
  return { svg, css, shared, count: objects.length }
}

// ---------- the cards ----------

// The left gutter, under the compass: how many of each kind are in view.
function countsCard(plan: Plan, data: SatelliteData, width: number): { svg: string; height: number } {
  let svg = `<text class="gh" x="0" y="12">IN VIEW</text>`
  let row = 12
  for (const kind of KINDS) {
    const line = listRow(`<g class="${CLASS[kind]}">${symbolAt(kind, 5, row + 22, kind === "station" ? 0.62 : 0.9)}</g>`, KIND_NAMES[kind], String(plan.counts[kind]), row + 27, width)
    svg += line.svg
    row = line.row
  }
  const newest = Math.max(0, ...Object.values(data.fetched))
  const age = newest === 0 ? undefined : Math.max(0, data.at - newest)
  const words =
    data.pausedUntil !== undefined && data.pausedUntil > data.at
      ? "CelesTrak paused"
      : age === undefined
        ? "waiting for CelesTrak"
        : `CelesTrak, ${age < HOUR ? `${Math.max(1, Math.round(age / 60_000))} min` : `${Math.round(age / HOUR)} h`} old`
  // on a narrow card the source and the age take a line each
  const lines = width < 170 && words.startsWith("CelesTrak, ") ? ["CelesTrak", words.slice(11)] : [words]
  for (const line of lines) {
    row += line === lines[0] ? 26 : 19
    svg += `<text class="gq" x="0" y="${row}">${line}</text>`
  }
  return { svg, height: row + 6 }
}

// The right gutter: what is overhead now, then the next pass of the ISS (or
// of the satellite followed).
function overheadCard(plan: Plan, data: SatelliteData, width: number): { svg: string; height: number } {
  let svg = `<text class="gh" x="0" y="12">OVERHEAD NOW</text>`
  let row = 12
  const list = overheadOf(plan).slice(0, 6)
  for (const each of list) {
    const line = listRow(`<g class="${CLASS[each.kind]}">${symbolAt(each.kind, 5, row + 22, each.kind === "station" ? 0.62 : 0.9)}</g>`, escaped(each.name), `${pointOf(each.az)} ${Math.round(each.alt / RAD)}°`, row + 27, width)
    svg += line.svg
    row = line.row + 19
    const light = lightText(each, each.isDark)
    svg += `<text class="gq" x="16" y="${row}">${heightText(each.height)}${width >= 170 ? ` · ${light}` : ""}</text>`
  }
  if (list.length === 0) {
    row += 27
    svg += `<text class="gb" x="0" y="${row}" opacity=".7">${data.ok ? "None up now" : "Waiting for CelesTrak"}</text>`
  }
  // the pass
  const target = data.elements.find(each => each.id === plan.follow) ?? data.elements.find(each => each.id === ISS)
  if (target !== undefined) {
    const { next, visible, always } = passesOf(target, plan.from, plan.observer.lat, plan.observer.lon, plan.earth)
    const isIss = target.id === ISS
    row += 40
    svg += `<text class="gh" x="0" y="${row}">${next?.isNow === true ? (isIss ? "ISS PASS NOW" : "PASS NOW") : isIss ? "NEXT ISS PASS" : "NEXT PASS"}</text>`
    const line = (text: string, cls = "gb") => {
      row += cls === "gb" ? 24 : 21
      svg += `<text class="${cls}" x="0" y="${row}">${text}</text>`
    }
    if (!isIss) line(escaped(target.name))
    if (always !== undefined) line(`always up, ${pointOf(always.az)} ${Math.round(always.alt / RAD)}°`)
    else if (next === undefined) line("none in two days", "gq")
    else {
      line(next.isNow ? `until ${clockTime(next.set)}` : whenText(next.rise, plan.from))
      const height = `up to ${Math.round(next.maxAlt / RAD)}°`
      const across = `${pointOf(next.riseAz)} → ${pointOf(next.setAz)}`
      // a narrow card says the height and the way across on a line each
      if (width < 170) {
        line(height)
        line(across)
      } else line(`${height}, ${across}`)
      line(next.state === "visible" ? "visible" : next.state === "daylight" ? "in daylight" : "in Earth's shadow", "gq")
      if (next.state !== "visible" && visible !== undefined) {
        if (width < 170) {
          line("next seen", "gq")
          line(whenText(visible.rise, plan.from), "gq")
        } else line(`seen: ${whenText(visible.rise, plan.from)}`, "gq")
      }
    }
  }
  return { svg, height: row + 8 }
}

// ---------- the scene and the overlay ----------

// The Satellites chart: the dome with its brighter stars, everything this
// load holds, from the load's moment for four minutes.
export async function renderSatellites(data: SatelliteData, context: Pick<FeedContext, "now" | "look" | "place" | "settings" | "file">): Promise<string> {
  const sky = skyDataOf(await context.file("sky-data.json"))
  const follow = skySettingsOf(context.settings).follow
  const look: SkyLook = context.look
  return renderSky(sky, data.at, context.place.lat, context.place.lon, "satellites", {
    until: data.at + DRAWING_MS,
    now: context.now,
    look,
    layer: satelliteLayer(data, { mode: "all", isOverlay: false, ...(follow === undefined ? {} : { follow }) }),
  })
}

// What names a Satellites drawing: the load, the look, the place and the one followed.
export const satellitesKey = (data: SatelliteData, look: string, place: { lat: number; lon: number }, settings: Readonly<Record<string, unknown>>): string =>
  `${data.at}|${data.version}|${look}|${place.lat},${place.lon}|${skySettingsOf(settings).follow ?? ""}`

// ---------- on screen now ----------

// "Overhead now" in .themes-now.json (hooks/now.ts, src/SETTINGS.md): the
// satellites the drawing on show draws, worked out for that drawing's span
// (the load's four minutes, or the chart's ten-minute slot), so the list
// changes when the drawing does. Choosing one follows it on the Satellites
// chart; while one is followed, the first item stops following it.
export function satelliteSections(entry: { id: string }, input: Pick<NowInput, "now" | "raw" | "place" | "feed">): { sections: NowSection[]; waiting?: string } {
  const isScene = entry.id === SATELLITES_ID
  const sky = skySettingsOf(input.raw.sky)
  const mode = isScene ? "all" : sky.satellites
  if (mode === "off") return { sections: [] }
  const data = input.feed(SATELLITES_KIND) as SatelliteData | undefined
  if (data === undefined || !data.ok) return { sections: [], waiting: data === undefined ? "CelesTrak has not answered yet" : `CelesTrak did not answer: ${data.problems[0] ?? "no elements"}` }
  const from = isScene ? data.at : Math.floor(input.now / SKY_SLOT_MS) * SKY_SLOT_MS
  const plan = planOf(data, from, from + (isScene ? DRAWING_MS : SKY_SLOT_MS), input.place.lat, input.place.lon, { mode, isOverlay: !isScene, ...(sky.follow === undefined ? {} : { follow: sky.follow }) })
  const up = new Map(overheadOf(plan).map(each => [each.id, each] as const))
  const items: NowItem[] = []
  const followed = plan.objects.find(each => each.element.id === sky.follow)
  if (sky.follow !== undefined) items.push({ id: "overhead:unfollow", label: "Stop following", note: followed?.element.name ?? data.elements.find(each => each.id === sky.follow)?.name ?? `satellite ${sky.follow}`, applies: SATELLITES_ID, writes: { sky: { follow: null } } })
  const ordered = [...plan.objects].sort((a, b) => Number(up.has(b.element.id)) - Number(up.has(a.element.id)) || Number(b.element.id === sky.follow) - Number(a.element.id === sky.follow) || Math.min(RANK[a.element.kind], 3) - Math.min(RANK[b.element.kind], 3) || b.maxAlt - a.maxAlt)
  for (const each of ordered) {
    const { id, name, kind } = each.element
    const now = up.get(id)
    const rising = each.marks.find(seen => seen.alt > 0)
    const note = now !== undefined ? `${pointOf(now.az)} ${Math.round(now.alt / RAD)}° · ${heightText(now.height)} · ${lightText(now, now.isDark)}` : `rising in the ${pointOf(rising?.az ?? 0)}`
    items.push({
      id: `overhead:${id}`,
      label: name,
      note,
      ...(id === sky.follow ? { isShown: true as const } : {}),
      applies: SATELLITES_ID,
      writes: id === sky.follow ? {} : { sky: { follow: id } },
      find: `${name} ${KIND_NAMES[kind]} ${each.isTrain ? "train " : ""}${id}`.toLowerCase(),
    })
  }
  return { sections: [{ id: "overhead", title: "Overhead now", items, ...(plan.objects.length === 0 ? { why: "nothing is up in this drawing" } : {}) }] }
}

// The layer the Constellations and Planets charts draw when `sky.satellites`
// is on and elements have come; none otherwise.
export function skyOverlay(data: unknown, mode: SatelliteMode, follow?: number): ((context: SkyLayerContext) => SkyLayer) | undefined {
  const held = data as SatelliteData | undefined
  if (mode === "off" || held === undefined || !Array.isArray(held.elements) || held.elements.length === 0) return undefined
  return satelliteLayer(held, { mode, isOverlay: true, ...(follow === undefined ? {} : { follow }) })
}
