// Live Earth: ships. The northern Baltic as Finland's AIS network hears it,
// from Fintraffic's Digitraffic marine API (open data, CC BY 4.0, no key):
// a chart that slides beneath one ship held in the right gutter, every other
// vessel around it moving by dead reckoning from its last report, each
// labelled by name and type, with trails from the scene's own earlier loads.
// The ship followed is the one chosen (`earth.ship`, an MMSI), else the
// busiest ferry under way near Helsinki, picked again when it stops.
//
// Digitraffic allows 60 requests a minute per address without its user
// header (the mod cannot send one). The scene asks once a minute for the
// positions round the ship (twice when a chosen ship is asked by its MMSI),
// and every six hours for the vessels' names and types, at most 150 an hour.
// Coverage is the Finnish network's: the Gulf of Finland, the Archipelago
// Sea, the Gulf of Bothnia and the waters off them.

import type { Get } from "./feeds"
import { EARTH_IDS, agoWords, ask, budget, deadReckon, failureWords, isObject, kmBetween, localKm, mayAsk, num, resetBudget, seeded, str, usedOf, waitOf } from "./earth"
import type { Context, EarthBase, EarthWorld, LatLon } from "./earth"
import { fixed, renderFollow, statusLine } from "./earth-draw"
import type { MapPoint, Mover, Row } from "./earth-draw"
import type { NowItem, NowSection } from "./now"

export const MERI = "https://meri.digitraffic.fi/api/ais/v1"
export const SHIP_REACH_KM = 130
export const shipsUrl = (center: LatLon, from: number): string => `${MERI}/locations?latitude=${center.lat.toFixed(3)}&longitude=${center.lon.toFixed(3)}&radius=${SHIP_REACH_KM}&from=${Math.round(from)}`
export const shipUrl = (mmsi: number, from: number): string => `${MERI}/locations?mmsi=${mmsi}&from=${Math.round(from)}`
export const VESSELS_URL = `${MERI}/vessels`
export const SHIPS_EVERY_MS = 60_000
const HEARD_MS = 20 * 60_000
// Between Helsinki and Tallinn, the Gulf of Finland's busiest crossing.
export const HOME_WATERS: LatLon = { lat: 59.95, lon: 24.85 }

export type Vessel = LatLon & { mmsi: number; sog: number; cog: number; heading?: number; navStat: number; at: number }
export type VesselInfo = { name: string; type: number; destination: string; length: number }
export type ShipsData = EarthBase & {
  followed?: number
  isChosen: boolean
  vessels: Vessel[]
  info: Readonly<Record<string, VesselInfo>>
  trails: Readonly<Record<string, readonly [number, number, number][]>>
}

export function parseLocations(text: string): Vessel[] {
  const raw = JSON.parse(text) as unknown
  if (!isObject(raw) || !Array.isArray(raw.features)) throw new Error("Digitraffic's locations had no features")
  const out: Vessel[] = []
  for (const feature of raw.features) {
    if (!isObject(feature) || !isObject(feature.properties) || !isObject(feature.geometry) || !Array.isArray(feature.geometry.coordinates)) continue
    const props = feature.properties
    const [lon, lat] = feature.geometry.coordinates as unknown[]
    const mmsi = num(props.mmsi) ?? num(feature.mmsi)
    const at = num(props.timestampExternal)
    if (num(lat) === undefined || num(lon) === undefined || mmsi === undefined || at === undefined) continue
    const sog = num(props.sog) ?? 0
    const cog = num(props.cog) ?? 0
    const heading = num(props.heading)
    out.push({ mmsi, lat: lat as number, lon: lon as number, sog: sog >= 102.3 ? 0 : sog, cog: cog >= 360 ? 0 : cog, ...(heading === undefined || heading >= 360 ? {} : { heading }), navStat: num(props.navStat) ?? 15, at })
  }
  return out
}
export function parseVessels(text: string): Map<number, VesselInfo> {
  const raw = JSON.parse(text) as unknown
  if (!Array.isArray(raw)) throw new Error("Digitraffic's vessels were not a list")
  const out = new Map<number, VesselInfo>()
  for (const each of raw) {
    if (!isObject(each)) continue
    const mmsi = num(each.mmsi)
    if (mmsi === undefined) continue
    out.set(mmsi, { name: str(each.name).replace(/\s+/g, " "), type: num(each.shipType) ?? 0, destination: str(each.destination).replace(/\s+/g, " "), length: (num(each.referencePointA) ?? 0) + (num(each.referencePointB) ?? 0) })
  }
  return out
}

// The kinds of vessel by AIS ship type, each with its color on the chart.
export function kindOf(type: number): { words: string; color: number } {
  if (type >= 60 && type <= 69) return { words: "passenger", color: 0 }
  if (type >= 70 && type <= 79) return { words: "cargo", color: 3 }
  if (type >= 80 && type <= 89) return { words: "tanker", color: 5 }
  if (type >= 40 && type <= 49) return { words: "high-speed craft", color: 1 }
  if (type === 30) return { words: "fishing", color: 6 }
  if (type === 36 || type === 37) return { words: type === 36 ? "sailing" : "pleasure craft", color: 1 }
  if (type === 31 || type === 32 || type === 52) return { words: "tug", color: 2 }
  if (type === 50) return { words: "pilot", color: 2 }
  if (type === 51) return { words: "search and rescue", color: 2 }
  if (type === 55) return { words: "law enforcement", color: 2 }
  if (type === 33) return { words: "dredger", color: 2 }
  if (type === 35) return { words: "military", color: 4 }
  return { words: "vessel", color: 4 }
}
export const NAV_WORDS: Readonly<Record<number, string>> = { 0: "under way", 1: "at anchor", 2: "not under command", 3: "restricted", 4: "constrained by draught", 5: "moored", 6: "aground", 7: "fishing", 8: "under sail" }
const isStill = (vessel: Vessel) => vessel.sog < 0.5 || vessel.navStat === 1 || vessel.navStat === 5

// ---------- what the scene keeps between loads ----------

const DIGITRAFFIC = budget("Digitraffic", 150, 3600_000)
const info = new Map<number, VesselInfo>()
let infoAt = 0
let infoTried = 0
const trails = new Map<number, [number, number, number][]>()
let auto: { mmsi: number; lat: number; lon: number; at: number } | undefined
export const shipsBudget = DIGITRAFFIC
export function resetShips(): void {
  resetBudget(DIGITRAFFIC)
  info.clear()
  infoAt = 0
  infoTried = 0
  trails.clear()
  auto = undefined
}
function noteTrails(vessels: readonly Vessel[], now: number): void {
  for (const vessel of vessels) {
    const trail = trails.get(vessel.mmsi) ?? []
    const last = trail[trail.length - 1]
    if (last === undefined || last[2] !== vessel.at) trail.push([vessel.lat, vessel.lon, vessel.at])
    while (trail.length > 0 && now - (trail[0]?.[2] ?? now) > 40 * 60_000) trail.shift()
    trails.set(vessel.mmsi, trail)
  }
  if (trails.size > 2500) for (const key of [...trails.keys()].slice(0, 800)) trails.delete(key)
}
export const shipOf = (value: unknown): number | undefined => {
  const words = str(value) || (typeof value === "number" ? String(value) : "")
  return /^\d{9}$/.test(words) ? Number(words) : undefined
}

// The most interesting ship under way: a passenger ship first, then the
// longest and fastest, nearest the busy crossing counting a little.
export function interestOf(vessel: Vessel, details: VesselInfo | undefined, center: LatLon): number {
  if (isStill(vessel)) return -1
  const kind = details === undefined ? 0 : details.type >= 60 && details.type <= 69 ? 3 : details.type >= 70 && details.type <= 89 ? 1.5 : 0.5
  const named = details !== undefined && details.name !== "" ? 1 : 0
  return kind + named + Math.min(2, vessel.sog / 10) + Math.min(1.5, (details?.length ?? 0) / 150) - kmBetween(vessel, center) / 100
}

export async function loadShips(get: Get, context: Context): Promise<ShipsData> {
  const { now } = context
  const chosen = shipOf(context.settings.ship)
  const previous = context.previous as ShipsData | undefined
  const before = usedOf(DIGITRAFFIC, now)
  const from = now - HEARD_MS
  const done = (rest: Pick<ShipsData, "status" | "note" | "vessels"> & { followed?: number }, isFailed = false): ShipsData => {
    const shown: Record<string, VesselInfo> = {}
    for (const vessel of rest.vessels) {
      const details = info.get(vessel.mmsi)
      if (details !== undefined) shown[vessel.mmsi] = details
    }
    const kept: Record<string, readonly [number, number, number][]> = {}
    for (const vessel of rest.vessels) kept[vessel.mmsi] = trails.get(vessel.mmsi) ?? []
    return { ...rest, isChosen: chosen !== undefined, fetchedAt: now, nextMs: Math.max(isFailed ? 3 * 60_000 : SHIPS_EVERY_MS, waitOf(DIGITRAFFIC, now)), requests: usedOf(DIGITRAFFIC, now) - before, info: shown, trails: kept }
  }
  const kept = (why: string): ShipsData =>
    previous !== undefined && previous.status !== "simulated" && now - previous.fetchedAt < 10 * 60_000
      ? { ...previous, status: "stale", note: why, nextMs: Math.max(3 * 60_000, waitOf(DIGITRAFFIC, now)), requests: usedOf(DIGITRAFFIC, now) - before }
      : { ...simulatedShips(now), note: why, nextMs: Math.max(3 * 60_000, waitOf(DIGITRAFFIC, now)) }
  try {
    // the names and types: every six hours, or sooner (at most every
    // twenty minutes) when the ships near the followed one are unnamed
    if ((infoAt === 0 || now - infoAt > 6 * 3600_000) && now - infoTried > 20 * 60_000 && mayAsk(DIGITRAFFIC, now, 2)) {
      infoTried = now
      try {
        for (const [mmsi, details] of parseVessels(await ask(get, DIGITRAFFIC, VESSELS_URL, now, { pauseMs: 10 * 60_000 }))) info.set(mmsi, details)
        infoAt = now
      } catch {
        // the names wait; the ships still move
      }
    }
    let center = HOME_WATERS
    if (chosen !== undefined) {
      const found = parseLocations(await ask(get, DIGITRAFFIC, shipUrl(chosen, now - 6 * 3600_000), now, { pauseMs: 10 * 60_000 }))[0]
      if (found === undefined) return done({ status: "live", note: `ship ${chosen} has not been heard for six hours`, vessels: [] })
      center = found
    } else if (auto !== undefined && now - auto.at < HEARD_MS) center = auto
    const vessels = parseLocations(await ask(get, DIGITRAFFIC, shipsUrl(center, from), now, { pauseMs: 10 * 60_000 }))
    noteTrails(vessels, now)
    if (vessels.length === 0) return done({ status: "live", note: "no ships heard here in the last 20 minutes", vessels })
    let followed = chosen
    if (followed === undefined) {
      const held = auto === undefined ? undefined : vessels.find(vessel => vessel.mmsi === auto?.mmsi && !isStill(vessel))
      const pick = held ?? [...vessels].sort((a, b) => interestOf(b, info.get(b.mmsi), HOME_WATERS) - interestOf(a, info.get(a.mmsi), HOME_WATERS))[0]
      followed = pick?.mmsi
      if (pick !== undefined) auto = { mmsi: pick.mmsi, lat: pick.lat, lon: pick.lon, at: now }
    }
    return done({ status: "live", note: "", vessels, ...(followed === undefined ? {} : { followed }) })
  } catch (error) {
    return kept(failureWords("Digitraffic", error))
  }
}

// ---------- the simulation ----------

// Ferries on the Helsinki and Tallinn crossing and ships along the Gulf's
// deep-water lane, where the clock puts them, all marked as simulated.
const HELSINKI: LatLon = { lat: 60.155, lon: 24.96 }
const TALLINN: LatLon = { lat: 59.445, lon: 24.77 }
const LANE_WEST: LatLon = { lat: 59.75, lon: 22.6 }
const LANE_EAST: LatLon = { lat: 60.05, lon: 27.4 }
const SIM_SHIPS: readonly { name: string; type: number; a: LatLon; b: LatLon; knots: number; offset: number }[] = [
  { name: "SIMULATED FERRY 1", type: 60, a: HELSINKI, b: TALLINN, knots: 24, offset: 0 },
  { name: "SIMULATED FERRY 2", type: 60, a: TALLINN, b: HELSINKI, knots: 22, offset: 0.45 },
  { name: "SIMULATED FERRY 3", type: 60, a: HELSINKI, b: TALLINN, knots: 20, offset: 0.7 },
  { name: "SIMULATED CARGO 1", type: 70, a: LANE_WEST, b: LANE_EAST, knots: 13, offset: 0.2 },
  { name: "SIMULATED CARGO 2", type: 70, a: LANE_EAST, b: LANE_WEST, knots: 12, offset: 0.6 },
  { name: "SIMULATED TANKER", type: 80, a: LANE_EAST, b: LANE_WEST, knots: 11, offset: 0.1 },
  { name: "SIMULATED TUG", type: 52, a: HELSINKI, b: { lat: 60.08, lon: 25.1 }, knots: 7, offset: 0.3 },
]
export function simulatedShips(now: number): ShipsData {
  const vessels: Vessel[] = []
  const details: Record<string, VesselInfo> = {}
  SIM_SHIPS.forEach((ship, index) => {
    const km = kmBetween(ship.a, ship.b)
    const legMs = (km / (ship.knots * 1.852)) * 3600_000
    // there and back, with half an hour in port at each end
    const cycle = 2 * legMs + 3600_000
    const at = (((now / cycle + ship.offset) % 1) + 1) % 1 * cycle
    const [ax, ay] = localKm(ship.a, ship.b)
    const course = (Math.atan2(ax, ay) * 180) / Math.PI
    let position: LatLon = ship.a
    let sog = 0
    let cog = course
    if (at < legMs) {
      position = deadReckon(ship.a, course, ship.knots, at / 1000)
      sog = ship.knots
    } else if (at < legMs + 1800_000) position = ship.b
    else if (at < 2 * legMs + 1800_000) {
      cog = (course + 180) % 360
      position = deadReckon(ship.b, cog, ship.knots, (at - legMs - 1800_000) / 1000)
      sog = ship.knots
    }
    const mmsi = 999000001 + index
    vessels.push({ mmsi, ...position, sog, cog, navStat: sog > 0 ? 0 : 5, at: now })
    details[mmsi] = { name: ship.name, type: ship.type, destination: "", length: ship.type === 60 ? 200 : 140 }
  })
  const moving = vessels.find(vessel => vessel.sog > 0 && details[vessel.mmsi]?.type === 60) ?? vessels[0]
  return { status: "simulated", note: "", fetchedAt: now, nextMs: SHIPS_EVERY_MS, requests: 0, ...(moving === undefined ? {} : { followed: moving.mmsi }), isChosen: false, vessels, info: details, trails: {} }
}

// ---------- the drawing ----------

const KM_PER_PX = 0.3
export const fixOf = (vessel: Vessel, ms: number): LatLon => (isStill(vessel) ? vessel : deadReckon(vessel, vessel.cog, vessel.sog, Math.max(0, ms - vessel.at) / 1000))
const nameOf = (data: ShipsData, vessel: Vessel) => data.info[vessel.mmsi]?.name || `MMSI ${vessel.mmsi}`

export function shipsMap(data: ShipsData, world: EarthWorld, context: Pick<Context, "now" | "look">): string {
  const { now } = context
  const span = Math.min(8 * 60_000, Math.max(30_000, data.fetchedAt + data.nextMs + 60_000 - now))
  const followed = data.vessels.find(vessel => vessel.mmsi === data.followed)
  const center = followed === undefined ? HOME_WATERS : fixOf(followed, now)
  const end = followed === undefined ? HOME_WATERS : fixOf(followed, now + span)
  const near = data.vessels
    .filter(vessel => now - vessel.at <= HEARD_MS)
    .map(vessel => ({ vessel, km: kmBetween(center, vessel) }))
    .sort((a, b) => a.km - b.km)
    .slice(0, 90)
  // label the ones close enough to sit in the right gutter beside the followed one
  let labelled = 0
  const movers: Mover[] = near.map(({ vessel }) => {
    const details = data.info[vessel.mmsi]
    const kind = kindOf(details?.type ?? 0)
    const from = fixOf(vessel, now)
    const to = fixOf(vessel, now + span)
    const [x, y] = localKm(center, from).map(km => km / KM_PER_PX) as [number, number]
    const isLabelled = vessel.mmsi !== data.followed && labelled < 6 && Math.abs(x) < 110 && -y > -380 && -y < 200 && details !== undefined && details.name !== ""
    if (isLabelled) labelled++
    const trail = (data.trails[vessel.mmsi] ?? []).filter(([, , at]) => at < now).map(([lat, lon]) => ({ lat, lon }))
    // a moving ship with no trail yet shows its last two minutes as a wake
    const wake = trail.length > 1 || isStill(vessel) ? trail : [deadReckon(from, vessel.cog, -vessel.sog, 120)]
    return {
      id: String(vessel.mmsi),
      from,
      to,
      course: vessel.heading ?? vessel.cog,
      color: kind.color,
      size: Math.min(11, 6 + (details?.length ?? 60) / 50) * (vessel.mmsi === data.followed ? 1.4 : 1),
      ...(isLabelled ? { label: [details?.name ?? "", `${kind.words} · ${isStill(vessel) ? NAV_WORDS[vessel.navStat] ?? "still" : `${fixed(vessel.sog, 0)} kn`}`] as const } : {}),
      trail: wake,
      shape: "ship" as const,
      ...(vessel.mmsi === data.followed ? { isFollowed: true } : {}),
    }
  })
  const rows: Row[] = near
    .filter(({ vessel }) => vessel.mmsi !== data.followed && (data.info[vessel.mmsi]?.name ?? "") !== "")
    .sort((a, b) => Number(isStill(a.vessel)) - Number(isStill(b.vessel)) || a.km - b.km)
    .slice(0, 16)
    .map(({ vessel, km }) => {
      const details = data.info[vessel.mmsi]
      const kind = kindOf(details?.type ?? 0)
      return { text: details?.name ?? "", note: `${kind.words} · ${isStill(vessel) ? NAV_WORDS[vessel.navStat] ?? "still" : `${fixed(vessel.sog, 0)} kn`} · ${Math.round(km)} km`, color: kind.color }
    })
  const details = followed === undefined ? undefined : data.info[followed.mmsi]
  const kind = kindOf(details?.type ?? 0)
  const isSimulated = data.status === "simulated"
  const card =
    followed === undefined
      ? { title: "NO SHIP", lines: [data.note === "" ? "none under way here now" : data.note], color: 4 }
      : {
          title: nameOf(data, followed),
          lines: [
            `${kind.words}${details !== undefined && details.length > 0 ? ` · ${details.length} m` : ""}`,
            isStill(followed) ? NAV_WORDS[followed.navStat] ?? "still" : `${fixed(followed.sog, 1)} kn · course ${String(Math.round(followed.cog)).padStart(3, "0")}°`,
            details !== undefined && details.destination !== "" ? `bound for ${details.destination}` : "destination not sent",
            isSimulated ? "simulated" : `heard ${agoWords(now - followed.at)} · MMSI ${followed.mmsi}`,
          ],
          color: kind.color,
        }
  const ports: MapPoint[] = [
    { at: HELSINKI, words: "Helsinki", isMajor: true },
    { at: TALLINN, words: "Tallinn", isMajor: true },
    { at: { lat: 60.45, lon: 22.25 }, words: "Turku", isMajor: true },
    { at: { lat: 59.1, lon: 18.1 }, words: "Stockholm", isMajor: true },
    { at: { lat: 60.1, lon: 19.94 }, words: "Mariehamn", isMajor: true },
    { at: { lat: 60.47, lon: 26.94 }, words: "Kotka", isMajor: true },
    { at: { lat: 59.93, lon: 30.3 }, words: "St Petersburg", isMajor: true },
    { at: { lat: 61.13, lon: 21.5 }, words: "Rauma", isMajor: true },
    { at: { lat: 63.1, lon: 21.6 }, words: "Vaasa", isMajor: true },
    { at: { lat: 65.0, lon: 25.47 }, words: "Oulu", isMajor: true },
  ]
  const moving = near.filter(({ vessel }) => !isStill(vessel)).length
  return renderFollow(
    {
      title: "SHIPS · BALTIC",
      status: data.status,
      statusText: statusLine(data.status, data.fetchedAt, now),
      notes: isSimulated
        ? [data.note === "" ? "no live data" : data.note, "made-up ships on real lanes", "stand in until it answers"]
        : ["Fintraffic AIS, CC BY 4.0", `${near.length} near, ${moving} under way`, data.status === "stale" ? data.note : data.isChosen ? "following the ship chosen" : "following the busiest ferry"],
      card,
      movers,
      points: ports,
      routes: [],
      left: { title: "Ships nearby", rows, empty: isSimulated ? "Simulated ships carry no names." : "No named ships near." },
      legend: [
        { text: "passenger", color: 0 },
        { text: "cargo", color: 3 },
        { text: "tanker", color: 5 },
        { text: "tug, pilot, rescue", color: 2 },
        { text: "other", color: 4 },
      ],
      center,
      end,
      kmPerPx: KM_PER_PX,
      span,
    },
    world,
    context.look,
  )
}

// ---------- On screen now ----------

export function shipsSections(data: ShipsData | undefined, raw: Readonly<Record<string, unknown>>, now: number): { sections: NowSection[]; waiting?: string } {
  if (data === undefined) return { sections: [], waiting: "Digitraffic has not answered yet" }
  const chosen = shipOf(raw.ship)
  const applies = EARTH_IDS.ships
  const followed = data.vessels.find(vessel => vessel.mmsi === data.followed)
  const sections: NowSection[] = [
    {
      id: "ship",
      title: "Following",
      items: [
        { id: "ship:auto", label: "The busiest ferry, by itself", note: "picked again when it stops", ...(chosen === undefined ? { isShown: true as const } : {}), applies, writes: chosen === undefined ? {} : { earth: { ship: null } } },
        ...(followed === undefined || data.status === "simulated"
          ? []
          : [{ id: `ship:${followed.mmsi}`, label: nameOf(data, followed), note: `${kindOf(data.info[followed.mmsi]?.type ?? 0).words} · ${fixed(followed.sog, 0)} kn`, ...(chosen === followed.mmsi ? { isShown: true as const } : {}), applies, writes: chosen === followed.mmsi ? {} : { earth: { ship: String(followed.mmsi) } } }]),
      ],
    },
  ]
  if (data.status === "simulated") return { sections: [...sections, { id: "ships", title: "Ships on screen", items: [], why: "simulated ships stand in, so there is nothing real to follow" }] }
  const center = followed ?? HOME_WATERS
  const items: NowItem[] = data.vessels
    .filter(vessel => (data.info[vessel.mmsi]?.name ?? "") !== "" && vessel.mmsi !== data.followed && now - vessel.at <= HEARD_MS)
    .map(vessel => ({ vessel, km: kmBetween(center, vessel) }))
    .sort((a, b) => Number(isStill(a.vessel)) - Number(isStill(b.vessel)) || a.km - b.km)
    .slice(0, 24)
    .map(({ vessel, km }) => {
      const details = data.info[vessel.mmsi]
      const kind = kindOf(details?.type ?? 0)
      return {
        id: `ships:${vessel.mmsi}`,
        label: details?.name ?? String(vessel.mmsi),
        note: [kind.words, isStill(vessel) ? NAV_WORDS[vessel.navStat] ?? "still" : `${fixed(vessel.sog, 0)} kn`, details?.destination ?? "", `${Math.round(km)} km`].filter(word => word !== "").join(" · "),
        applies,
        writes: { earth: { ship: String(vessel.mmsi) } },
        find: `${details?.name ?? ""} ${kind.words} ${details?.destination ?? ""} ${vessel.mmsi}`.toLowerCase().replace(/\s+/g, " ").trim(),
      }
    })
  sections.push({ id: "ships", title: "Ships on screen", items, ...(items.length === 0 ? { why: "no named ship is near" } : {}) })
  return { sections }
}
