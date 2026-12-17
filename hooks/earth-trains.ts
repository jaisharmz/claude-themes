// Live Earth: trains. Every train running in Finland where its GPS puts it,
// from Fintraffic's Digitraffic rail API (open data, CC BY 4.0, no key): a
// chart that slides beneath one train held in the right gutter, its route
// through its stations drawn ahead of it, every other train moving where its
// last two reports point. The train followed is the one chosen
// (`earth.train`, its number), else the fastest long-distance train.
//
// The scene asks for every train's position once a minute, for up to four
// new trains' timetables a load (each kept for its day), and for the
// stations once a day: at most 200 requests an hour, well inside
// Digitraffic's 60 a minute.

import type { Get } from "./feeds"
import { EARTH_IDS, RAD, agoWords, ask, budget, deadReckon, failureWords, isObject, kmBetween, localKm, mayAsk, num, resetBudget, str, usedOf, waitOf } from "./earth"
import type { Context, EarthBase, EarthWorld, LatLon } from "./earth"
import { renderFollow, statusLine } from "./earth-draw"
import type { MapPoint, Mover, Row } from "./earth-draw"
import type { NowItem, NowSection } from "./now"

export const RATA = "https://rata.digitraffic.fi/api/v1"
export const TRAINS_URL = `${RATA}/train-locations/latest`
export const trainUrl = (number: number): string => `${RATA}/trains/latest/${number}`
export const STATIONS_URL = `${RATA}/metadata/stations`
export const TRAINS_EVERY_MS = 60_000
export const HELSINKI_CENTRAL: LatLon = { lat: 60.1719, lon: 24.9414 }

export type TrainFix = LatLon & { number: number; date: string; speed: number; at: number }
export type Stop = { code: string; at: number; isDone: boolean; isStop: boolean; late: number }
export type TrainInfo = { number: number; type: string; category: string; line: string; operator: string; stops: Stop[] }
export type Station = LatLon & { code: string; name: string; isPassenger: boolean }
export type TrainsData = EarthBase & {
  followed?: number
  isChosen: boolean
  trains: TrainFix[]
  info: Readonly<Record<string, TrainInfo>>
  // each shown train's last reports, oldest first
  trails: Readonly<Record<string, readonly [number, number, number][]>>
  stations: readonly Station[]
}

export function parseTrains(text: string): TrainFix[] {
  const raw = JSON.parse(text) as unknown
  if (!Array.isArray(raw)) throw new Error("Digitraffic's trains were not a list")
  const out: TrainFix[] = []
  for (const each of raw) {
    if (!isObject(each) || !isObject(each.location) || !Array.isArray(each.location.coordinates)) continue
    const [lon, lat] = each.location.coordinates as unknown[]
    const number = num(each.trainNumber)
    const at = Date.parse(str(each.timestamp))
    if (num(lat) === undefined || num(lon) === undefined || number === undefined || !Number.isFinite(at)) continue
    out.push({ number, date: str(each.departureDate), lat: lat as number, lon: lon as number, speed: num(each.speed) ?? 0, at })
  }
  return out
}
export function parseTrain(text: string): TrainInfo | undefined {
  const raw = JSON.parse(text) as unknown
  const train = Array.isArray(raw) ? raw[0] : undefined
  if (!isObject(train)) return undefined
  const number = num(train.trainNumber)
  if (number === undefined) return undefined
  const stops: Stop[] = []
  for (const row of Array.isArray(train.timeTableRows) ? train.timeTableRows : []) {
    if (!isObject(row)) continue
    const code = str(row.stationShortCode)
    const at = Date.parse(str(row.actualTime) || str(row.liveEstimateTime) || str(row.scheduledTime))
    if (code === "" || !Number.isFinite(at)) continue
    const last = stops[stops.length - 1]
    const stop = { code, at, isDone: str(row.actualTime) !== "", isStop: row.commercialStop === true, late: num(row.differenceInMinutes) ?? 0 }
    // a station's arrival and departure are one stop
    if (last?.code === code) stops[stops.length - 1] = { ...stop, isStop: last.isStop || stop.isStop, isDone: stop.isDone }
    else stops.push(stop)
  }
  return { number, type: str(train.trainType), category: str(train.trainCategory), line: str(train.commuterLineID), operator: str(train.operatorShortCode), stops }
}
export function parseStations(text: string): Station[] {
  const raw = JSON.parse(text) as unknown
  if (!Array.isArray(raw)) throw new Error("Digitraffic's stations were not a list")
  const out: Station[] = []
  for (const each of raw) {
    if (!isObject(each)) continue
    const lat = num(each.latitude)
    const lon = num(each.longitude)
    if (lat === undefined || lon === undefined || str(each.countryCode) !== "FI") continue
    out.push({ code: str(each.stationShortCode), name: str(each.stationName).replace(/ asema$/, ""), lat, lon, isPassenger: each.passengerTraffic === true })
  }
  return out
}

// The words for a train: "IC 27", "Pendolino 45", "commuter I", "cargo 3021".
export function trainWords(number: number, details: TrainInfo | undefined): string {
  if (details === undefined) return `train ${number}`
  if (details.line !== "") return `commuter ${details.line}`
  const names: Readonly<Record<string, string>> = { S: "Pendolino", IC: "IC", PYO: "night train", P: "express", H: "regional", HDM: "regional", MUS: "museum train", T: "cargo", PAI: "cargo", MV: "loco", V: "service" }
  return `${names[details.type] ?? details.type} ${number}`
}
export const colorOfTrain = (details: TrainInfo | undefined): number => (details === undefined ? 4 : details.category === "Long-distance" ? 0 : details.category === "Commuter" ? 3 : details.category === "Cargo" ? 7 : 4)

// ---------- what the scene keeps between loads ----------

const RAIL = budget("Digitraffic rail", 200, 3600_000)
const info = new Map<number, { details: TrainInfo; date: string; at: number }>()
const trails = new Map<number, [number, number, number][]>()
let stations: { list: Station[]; at: number } = { list: [], at: 0 }
let auto: number | undefined
export const trainsBudget = RAIL
export function resetTrains(): void {
  resetBudget(RAIL)
  info.clear()
  trails.clear()
  stations = { list: [], at: 0 }
  auto = undefined
}
export const trainOf = (value: unknown): number | undefined => {
  const words = str(value) || (typeof value === "number" ? String(value) : "")
  return /^\d{1,6}$/.test(words) ? Number(words) : undefined
}

export async function loadTrains(get: Get, context: Context): Promise<TrainsData> {
  const { now } = context
  const chosen = trainOf(context.settings.train)
  const previous = context.previous as TrainsData | undefined
  const before = usedOf(RAIL, now)
  const kept = (why: string): TrainsData =>
    previous !== undefined && previous.status !== "simulated" && now - previous.fetchedAt < 10 * 60_000
      ? { ...previous, status: "stale", note: why, nextMs: Math.max(3 * 60_000, waitOf(RAIL, now)), requests: usedOf(RAIL, now) - before }
      : { ...simulatedTrains(now), note: why, nextMs: Math.max(3 * 60_000, waitOf(RAIL, now)) }
  try {
    if (stations.list.length === 0 || now - stations.at > 86_400_000) {
      if (mayAsk(RAIL, now, 2))
        try {
          stations = { list: parseStations(await ask(get, RAIL, STATIONS_URL, now, { pauseMs: 10 * 60_000 })), at: now }
        } catch {
          // the stations wait; the trains still move
        }
    }
    const trains = parseTrains(await ask(get, RAIL, TRAINS_URL, now, { pauseMs: 10 * 60_000 }))
    for (const train of trains) {
      const trail = trails.get(train.number) ?? []
      const last = trail[trail.length - 1]
      if (last === undefined || last[2] !== train.at) trail.push([train.lat, train.lon, train.at])
      while (trail.length > 0 && now - (trail[0]?.[2] ?? now) > 30 * 60_000) trail.shift()
      trails.set(train.number, trail)
    }
    // the timetables: the followed train's first, then the moving ones nearest it
    const isKnown = (train: TrainFix) => info.get(train.number)?.date === train.date
    let followed = chosen
    if (followed === undefined) {
      const held = trains.find(train => train.number === auto && train.speed > 5)
      const ranked = [...trains].sort((a, b) => Number(info.get(b.number)?.details.category === "Long-distance") - Number(info.get(a.number)?.details.category === "Long-distance") || b.speed - a.speed)
      followed = (held ?? ranked[0])?.number
      auto = followed
    }
    const lead = trains.find(train => train.number === followed)
    const order = [...trains].filter(train => !isKnown(train)).sort((a, b) => Number(b.number === followed) - Number(a.number === followed) || Number(b.speed > 5) - Number(a.speed > 5) || (lead === undefined ? 0 : kmBetween(lead, a) - kmBetween(lead, b)))
    let lookups = 0
    for (const train of order) {
      if (lookups >= 4 || !mayAsk(RAIL, now, 2)) break
      lookups++
      try {
        const details = parseTrain(await ask(get, RAIL, trainUrl(train.number), now, { pauseMs: 10 * 60_000 }))
        if (details !== undefined) info.set(train.number, { details, date: train.date, at: now })
      } catch {
        break
      }
    }
    // once the timetables say which trains are long-distance, the default
    // pick moves to the fastest of them
    if (chosen === undefined) {
      const best = [...trains].filter(train => info.get(train.number)?.details.category === "Long-distance" && train.speed > 30).sort((a, b) => b.speed - a.speed)[0]
      const current = trains.find(train => train.number === followed)
      if (best !== undefined && (current === undefined || info.get(current.number)?.details.category !== "Long-distance" || current.speed < 5)) followed = auto = best.number
    }
    const shown: Record<string, TrainInfo> = {}
    const kept: Record<string, readonly [number, number, number][]> = {}
    for (const train of trains) {
      const details = info.get(train.number)
      if (details !== undefined) shown[train.number] = details.details
      kept[train.number] = trails.get(train.number) ?? []
    }
    return {
      status: "live",
      note: chosen !== undefined && lead === undefined ? `train ${chosen} is not running now` : "",
      fetchedAt: now,
      nextMs: Math.max(TRAINS_EVERY_MS, waitOf(RAIL, now)),
      requests: usedOf(RAIL, now) - before,
      ...(followed === undefined || !trains.some(train => train.number === followed) ? {} : { followed }),
      isChosen: chosen !== undefined,
      trains,
      info: shown,
      trails: kept,
      stations: stations.list,
    }
  } catch (error) {
    return kept(failureWords("Digitraffic", error))
  }
}

// ---------- where a train will be ----------

const bearing = (a: LatLon, b: LatLon): number => {
  const [east, north] = localKm(a, b)
  return ((Math.atan2(east, north) / RAD) + 360) % 360
}
// Where a train will be `ms` from its last report: along its timetable's
// stations toward the next one when it has one, else on the line through its
// last two reports, at the speed it reported.
export function trainAt(train: TrainFix, details: TrainInfo | undefined, trail: readonly [number, number, number][], byCode: ReadonlyMap<string, Station>, ms: number): { at: LatLon; course: number } {
  const seconds = Math.max(0, (ms - train.at) / 1000)
  const knots = train.speed / 1.852
  const next = details?.stops.find(stop => !stop.isDone)
  const station = next === undefined ? undefined : byCode.get(next.code)
  if (station !== undefined && train.speed > 2) {
    const course = bearing(train, station)
    const km = kmBetween(train, station)
    const travelled = (train.speed * seconds) / 3600
    return { at: travelled >= km ? station : deadReckon(train, course, knots, seconds), course }
  }
  const before = trail.length > 1 ? trail[trail.length - 2] : undefined
  if (before !== undefined && train.speed > 2) {
    const course = bearing({ lat: before[0], lon: before[1] }, train)
    return { at: deadReckon(train, course, knots, Math.min(seconds, 180)), course }
  }
  return { at: train, course: 0 }
}

// ---------- the simulation ----------

const SIM_LINES: readonly { name: string; type: string; category: string; stops: readonly [string, number, number][]; kmh: number; every: number }[] = [
  { name: "IC", type: "IC", category: "Long-distance", stops: [["HKI", 60.172, 24.941], ["PSL", 60.199, 24.934], ["TKL", 60.293, 25.038], ["KE", 60.473, 25.111], ["RI", 60.738, 24.776], ["HL", 60.996, 24.468], ["TPE", 61.498, 23.774]], kmh: 140, every: 60 },
  { name: "S", type: "S", category: "Long-distance", stops: [["HKI", 60.172, 24.941], ["PSL", 60.199, 24.934], ["KKN", 60.25, 24.66], ["LPV", 60.09, 23.98], ["SLO", 60.38, 23.12], ["TKU", 60.453, 22.253]], kmh: 150, every: 60 },
  { name: "IC", type: "IC", category: "Long-distance", stops: [["HKI", 60.172, 24.941], ["TKL", 60.293, 25.038], ["KV", 60.866, 26.705], ["LPR", 61.048, 28.193]], kmh: 140, every: 120 },
]
export function simulatedTrains(now: number): TrainsData {
  const trains: TrainFix[] = []
  const details: Record<string, TrainInfo> = {}
  const list: Station[] = []
  SIM_LINES.forEach((line, lineIndex) => {
    for (const [code, lat, lon] of line.stops) if (!list.some(station => station.code === code)) list.push({ code, name: code, lat, lon, isPassenger: true })
    const legs = line.stops.slice(1).map((stop, at) => kmBetween({ lat: line.stops[at]?.[1] ?? 0, lon: line.stops[at]?.[2] ?? 0 }, { lat: stop[1], lon: stop[2] }))
    const total = legs.reduce((sum, km) => sum + km, 0)
    const runMs = (total / line.kmh) * 3600_000
    // a train leaves each end every `every` minutes
    for (const direction of [1, -1]) {
      for (let departed = Math.floor((now - runMs) / (line.every * 60_000)) + 1; departed * line.every * 60_000 <= now; departed++) {
        const elapsed = now - departed * line.every * 60_000
        let km = (elapsed / 3600_000) * line.kmh
        const stops = direction === 1 ? line.stops : [...line.stops].reverse()
        const lengths = direction === 1 ? legs : [...legs].reverse()
        let at: LatLon = { lat: stops[0]?.[1] ?? 0, lon: stops[0]?.[2] ?? 0 }
        let done = 0
        for (const [index, length] of lengths.entries()) {
          const a = stops[index]
          const b = stops[index + 1]
          if (a === undefined || b === undefined) continue
          if (km <= length) {
            const share = km / length
            at = { lat: a[1] + (b[1] - a[1]) * share, lon: a[2] + (b[2] - a[2]) * share }
            break
          }
          km -= length
          done = index + 1
          at = { lat: b[1], lon: b[2] }
        }
        const number = 9000 + lineIndex * 200 + (direction === 1 ? 0 : 100) + (departed % 50)
        trains.push({ number, date: "", ...at, speed: line.kmh, at: now })
        details[number] = { number, type: line.type, category: line.category, line: "", operator: "sim", stops: stops.map(([code], index) => ({ code, at: now, isDone: index <= done, isStop: true, late: 0 })) }
      }
    }
  })
  const followed = trains[0]?.number
  return { status: "simulated", note: "", fetchedAt: now, nextMs: TRAINS_EVERY_MS, requests: 0, ...(followed === undefined ? {} : { followed }), isChosen: false, trains, info: details, trails: {}, stations: list }
}

// ---------- the drawing ----------

const KM_PER_PX = 0.3
// The big stations, named on the map.
const MAJOR = new Set(["HKI", "PSL", "TKL", "KE", "RI", "HL", "TPE", "TKU", "LH", "KV", "LPR", "JY", "PM", "KUO", "JNS", "SK", "SEI", "OL", "KEM", "ROI", "KAJ", "IMR", "PRI", "VS", "KOK", "HPL", "SLO", "KKN", "MI", "OV", "ILM"])
const routeWords = (details: TrainInfo | undefined, byCode: ReadonlyMap<string, Station>): string => {
  const first = details?.stops[0]
  const last = details?.stops[details.stops.length - 1]
  if (first === undefined || last === undefined) return ""
  return `${byCode.get(first.code)?.name ?? first.code} → ${byCode.get(last.code)?.name ?? last.code}`
}
const lateWords = (details: TrainInfo | undefined): string => {
  const done = details?.stops.filter(stop => stop.isDone) ?? []
  const late = done[done.length - 1]?.late
  return late === undefined ? "" : late > 0 ? `${late} min late` : late < 0 ? `${-late} min early` : "on time"
}

export function trainsMap(data: TrainsData, world: EarthWorld, context: Pick<Context, "now" | "look">): string {
  const { now } = context
  const span = Math.min(6 * 60_000, Math.max(30_000, data.fetchedAt + data.nextMs + 60_000 - now))
  const byCode = new Map(data.stations.map(station => [station.code, station] as const))
  const followed = data.trains.find(train => train.number === data.followed)
  const followedInfo = followed === undefined ? undefined : data.info[followed.number]
  const lead = followed === undefined ? undefined : trainAt(followed, followedInfo, data.trails[followed.number] ?? [], byCode, now)
  const center = lead?.at ?? HELSINKI_CENTRAL
  const end = followed === undefined ? center : trainAt(followed, followedInfo, data.trails[followed.number] ?? [], byCode, now + span).at
  const near = data.trains.map(train => ({ train, km: kmBetween(center, train) })).sort((a, b) => a.km - b.km).slice(0, 80)
  let labelled = 0
  const movers: Mover[] = near.map(({ train }) => {
    const details = data.info[train.number]
    const trail = data.trails[train.number] ?? []
    const from = trainAt(train, details, trail, byCode, now)
    const to = trainAt(train, details, trail, byCode, now + span)
    const [x, y] = localKm(center, from.at).map(km => km / KM_PER_PX) as [number, number]
    const isLabelled = train.number !== data.followed && labelled < 5 && Math.abs(x) < 110 && -y > -380 && -y < 200
    if (isLabelled) labelled++
    return {
      id: String(train.number),
      from: from.at,
      to: to.at,
      course: from.course,
      color: colorOfTrain(details),
      size: train.number === data.followed ? 17 : 12,
      ...(isLabelled ? { label: [trainWords(train.number, details), `${Math.round(train.speed)} km/h`] as const } : {}),
      trail: trail.filter(([, , at]) => at < now).map(([lat, lon]) => ({ lat, lon })),
      shape: "train" as const,
      ...(train.number === data.followed ? { isFollowed: true } : {}),
    }
  })
  // the followed train's route: behind it solid, ahead of it dashed
  const routes: { points: LatLon[]; isAhead?: boolean; isMain?: boolean }[] = []
  if (followedInfo !== undefined && lead !== undefined) {
    const passed = followedInfo.stops.filter(stop => stop.isDone).map(stop => byCode.get(stop.code)).filter((each): each is Station => each !== undefined)
    const ahead = followedInfo.stops.filter(stop => !stop.isDone).map(stop => byCode.get(stop.code)).filter((each): each is Station => each !== undefined)
    if (passed.length > 0) routes.push({ points: [...passed, lead.at], isMain: true })
    if (ahead.length > 0) routes.push({ points: [lead.at, ...ahead], isAhead: true, isMain: true })
  }
  const points: MapPoint[] = data.stations.filter(station => station.isPassenger).map(station => ({ at: station, words: station.name, isMajor: MAJOR.has(station.code) }))
  const rows: Row[] = near
    .filter(({ train }) => train.number !== data.followed)
    .slice(0, 16)
    .map(({ train, km }) => {
      const details = data.info[train.number]
      const route = routeWords(details, byCode)
      return { text: `${trainWords(train.number, details)}${route === "" ? "" : ` ${route}`}`, note: [`${Math.round(train.speed)} km/h`, lateWords(details), `${Math.round(km)} km`].filter(word => word !== "").join(" · "), color: colorOfTrain(details) }
    })
  const next = followedInfo?.stops.find(stop => !stop.isDone && stop.isStop)
  const isSimulated = data.status === "simulated"
  const card =
    followed === undefined
      ? { title: "NO TRAIN", lines: [data.note === "" ? "none running now" : data.note], color: 4 }
      : {
          title: trainWords(followed.number, followedInfo).toUpperCase(),
          lines: [
            routeWords(followedInfo, byCode) || "route not known yet",
            `${Math.round(followed.speed)} km/h${next === undefined ? "" : ` · next ${byCode.get(next.code)?.name ?? next.code}`}`,
            lateWords(followedInfo) || followedInfo?.category.toLowerCase() || "",
            isSimulated ? "simulated" : `GPS ${agoWords(now - followed.at)}`,
          ].filter(line => line !== ""),
          color: colorOfTrain(followedInfo),
        }
  const moving = data.trains.filter(train => train.speed > 5).length
  return renderFollow(
    {
      title: "TRAINS · FINLAND",
      status: data.status,
      statusText: statusLine(data.status, data.fetchedAt, now),
      notes: isSimulated
        ? [data.note === "" ? "no live data" : data.note, "made-up trains on real lines", "stand in until it answers"]
        : ["Fintraffic rail GPS, CC BY 4.0", `${data.trains.length} running, ${moving} moving`, data.note !== "" ? data.note : data.isChosen ? "following the train chosen" : "following the fastest train"],
      card,
      movers,
      points,
      routes,
      left: { title: "Trains nearby", rows, empty: "No other trains near." },
      legend: [
        { text: "long-distance", color: 0 },
        { text: "commuter", color: 3 },
        { text: "cargo", color: 7 },
        { text: "other, or not read yet", color: 4 },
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

export function trainsSections(data: TrainsData | undefined, raw: Readonly<Record<string, unknown>>): { sections: NowSection[]; waiting?: string } {
  if (data === undefined) return { sections: [], waiting: "Digitraffic has not answered yet" }
  const chosen = trainOf(raw.train)
  const applies = EARTH_IDS.trains
  const byCode = new Map(data.stations.map(station => [station.code, station] as const))
  const sections: NowSection[] = [
    {
      id: "train",
      title: "Following",
      items: [{ id: "train:auto", label: "The fastest long-distance train, by itself", note: "picked again when it stops", ...(chosen === undefined ? { isShown: true as const } : {}), applies, writes: chosen === undefined ? {} : { earth: { train: null } } }],
    },
  ]
  if (data.status === "simulated") return { sections: [...sections, { id: "trains", title: "Trains on screen", items: [], why: "simulated trains stand in, so there is nothing real to follow" }] }
  const items: NowItem[] = [...data.trains]
    .sort((a, b) => Number(b.number === data.followed) - Number(a.number === data.followed) || colorOfTrain(data.info[a.number]) - colorOfTrain(data.info[b.number]) || b.speed - a.speed)
    .slice(0, 30)
    .map(train => {
      const details = data.info[train.number]
      const route = routeWords(details, byCode)
      return {
        id: `trains:${train.number}`,
        label: `${trainWords(train.number, details)}${route === "" ? "" : ` ${route}`}`,
        note: [`${Math.round(train.speed)} km/h`, lateWords(details)].filter(word => word !== "").join(" · "),
        ...(train.number === data.followed && chosen === train.number ? { isShown: true as const } : {}),
        applies,
        writes: chosen === train.number ? {} : { earth: { train: String(train.number) } },
        find: `${trainWords(train.number, details)} ${route} ${train.number}`.toLowerCase(),
      }
    })
  sections.push({ id: "trains", title: "Trains on screen", items, ...(items.length === 0 ? { why: "no trains are running now" } : {}) })
  return { sections }
}
