// Live Earth: earthquakes. Every quake of the last day worldwide from the
// USGS summary feed (public domain, updated every minute), each a dot sized by
// its magnitude and colored by its age, the strong ones pulsing, the newest
// (or the one chosen) called out. Quakes that arrived since the last load
// pulse in during the next one, in the order they happened.
//
// The feed is asked once every five minutes, at most 20 times an hour.

import type { Get } from "./feeds"
import { EARTH_IDS, agoWords, shortAgo, ask, budget, clamp, failureWords, isObject, mayAsk, num, resetBudget, seeded, str, usedOf, waitOf } from "./earth"
import type { Context, EarthBase, EarthWorld, LatLon } from "./earth"
import { fixed, renderGlobe, statusLine } from "./earth-draw"
import type { GlobeMark, Row } from "./earth-draw"
import type { NowItem, NowSection } from "./now"

export const QUAKES_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson"
export const QUAKES_EVERY_MS = 5 * 60_000
export const QUAKES_DRAWN = 350

export type Quake = LatLon & { id: string; mag: number; place: string; at: number; depth: number; tsunami: boolean; alert: string; felt: number }
export type QuakesData = EarthBase & {
  quakes: Quake[]
  // the ones new since the last load, each with when it arrives on screen
  arriving: Readonly<Record<string, number>>
  generated: number
}

export function parseQuakes(text: string): { quakes: Quake[]; generated: number } {
  const raw = JSON.parse(text) as unknown
  if (!isObject(raw) || !Array.isArray(raw.features)) throw new Error("the USGS feed had no features")
  const generated = isObject(raw.metadata) ? (num(raw.metadata.generated) ?? 0) : 0
  const quakes: Quake[] = []
  for (const feature of raw.features) {
    if (!isObject(feature) || !isObject(feature.properties) || !isObject(feature.geometry) || !Array.isArray(feature.geometry.coordinates)) continue
    const props = feature.properties
    const [lon, lat, depth] = feature.geometry.coordinates as unknown[]
    const mag = num(props.mag)
    const at = num(props.time)
    const id = str(feature.id)
    if (num(lat) === undefined || num(lon) === undefined || mag === undefined || at === undefined || id === "") continue
    quakes.push({ id, lat: lat as number, lon: lon as number, depth: num(depth) ?? 0, mag, at, place: str(props.place) || str(props.title) || "somewhere unnamed", tsunami: props.tsunami === 1, alert: str(props.alert), felt: num(props.felt) ?? 0 })
  }
  quakes.sort((a, b) => a.at - b.at)
  return { quakes, generated }
}

const USGS = budget("USGS", 20, 3600_000)
export const quakesBudget = USGS
export const resetQuakes = (): void => resetBudget(USGS)

export async function loadQuakes(get: Get, context: Context): Promise<QuakesData> {
  const { now } = context
  const previous = context.previous as QuakesData | undefined
  const before = usedOf(USGS, now)
  const kept = (why: string): QuakesData =>
    previous !== undefined && previous.status !== "simulated" && now - previous.fetchedAt < 6 * 3600_000
      ? { ...previous, status: "stale", note: why, arriving: {}, nextMs: Math.max(QUAKES_EVERY_MS, waitOf(USGS, now)), requests: 0 }
      : { ...simulatedQuakes(now), note: why, nextMs: Math.max(QUAKES_EVERY_MS, waitOf(USGS, now)) }
  if (!mayAsk(USGS, now)) return kept(failureWords("USGS", new Error("budget is spent")))
  try {
    const { quakes, generated } = parseQuakes(await ask(get, USGS, QUAKES_URL, now, { pauseMs: 30 * 60_000 }))
    // what came since the last load arrives during the next one, in order
    const known = new Set(previous?.status === "live" || previous?.status === "stale" ? previous.quakes.map(quake => quake.id) : [])
    const fresh = previous === undefined || previous.status === "simulated" ? [] : quakes.filter(quake => !known.has(quake.id))
    const arriving = Object.fromEntries(fresh.map((quake, index) => [quake.id, now + ((index + 0.5) / fresh.length) * QUAKES_EVERY_MS]))
    return { status: "live", note: "", fetchedAt: now, nextMs: QUAKES_EVERY_MS, requests: usedOf(USGS, now) - before, quakes, arriving, generated }
  } catch (error) {
    return kept(failureWords("USGS", error))
  }
}

// ---------- the simulation ----------

// Where the world shakes most: the Pacific's rim, the Alpine belt, the
// ridges. Simulated quakes fall near one of these, about ten an hour, their
// sizes as many small as the Gutenberg-Richter law has, from the clock.
const BELTS: readonly [string, number, number][] = [
  ["Alaska Peninsula", 56.5, -156], ["Southern Alaska", 61.5, -150], ["Northern California", 38.8, -122.8], ["Southern California", 34.0, -117.0], ["Nevada", 38.5, -118.0],
  ["Hawaii", 19.4, -155.3], ["Puerto Rico", 18.0, -66.8], ["Oaxaca, Mexico", 16.0, -97.5], ["Central Peru", -12.0, -76.5], ["Northern Chile", -21.0, -69.5],
  ["Central Chile", -33.5, -71.8], ["Iceland", 64.0, -21.5], ["Western Turkey", 38.5, 28.5], ["Greece", 38.0, 22.5], ["Central Italy", 42.7, 13.2],
  ["Iran", 30.0, 57.0], ["Nepal", 28.2, 84.7], ["Sumatra", -1.0, 99.5], ["Java", -8.0, 110.5], ["Banda Sea", -6.5, 129.5],
  ["Philippines", 12.5, 125.5], ["Taiwan", 23.8, 121.6], ["Honshu, Japan", 38.0, 142.0], ["Kuril Islands", 46.5, 152.5], ["Kamchatka", 53.0, 160.0],
  ["Tonga", -20.0, -174.5], ["Fiji", -17.5, -178.5], ["Vanuatu", -16.5, 167.8], ["New Zealand", -41.0, 174.5], ["Mid-Atlantic Ridge", 0.5, -25.0],
]
export const SIM_QUAKE_MS = 6 * 60_000
export function simulatedQuake(slot: number): Quake {
  const random = seeded(`quake-${slot}`)
  const [name, lat, lon] = BELTS[Math.floor(random() * BELTS.length)] ?? BELTS[0] ?? ["", 0, 0]
  const mag = Math.round((1.2 - Math.log10(1 - random() * 0.999) * 0.9) * 10) / 10
  return { id: `sim${slot}`, lat: lat + (random() - 0.5) * 2, lon: lon + (random() - 0.5) * 2, depth: Math.round(5 + random() * 60), mag, at: slot * SIM_QUAKE_MS + random() * SIM_QUAKE_MS, place: name, tsunami: false, alert: "", felt: 0 }
}
export function simulatedQuakes(now: number): QuakesData {
  const last = Math.floor(now / SIM_QUAKE_MS)
  const quakes: Quake[] = []
  const arriving: Record<string, number> = {}
  for (let slot = last - 240; slot <= last + 2; slot++) {
    const quake = simulatedQuake(slot)
    if (quake.at > now + QUAKES_EVERY_MS) continue
    quakes.push(quake)
    if (quake.at > now) arriving[quake.id] = quake.at
  }
  return { status: "simulated", note: "", fetchedAt: now, nextMs: QUAKES_EVERY_MS, requests: 0, quakes, arriving, generated: now }
}

// ---------- the drawing ----------

const magWords = (mag: number) => `M ${fixed(mag, 1)}`
// USGS's "199 km NW of Tobelo, Indonesia" as its two parts.
export function placeParts(place: string): { near: string; where: string } {
  const found = /^(\d+ km [NSEW]{1,3}) of (.+)$/.exec(place)
  return found === null ? { near: "", where: place } : { near: found[1] ?? "", where: found[2] ?? place }
}
export const quakeOf = (value: unknown): string | undefined => {
  const words = str(value)
  return /^[\w-]{3,40}$/.test(words) ? words : undefined
}
// The one called out: the one chosen, else the newest of M 2.5 or more, else the newest.
export function calledOut(data: QuakesData, settings: Readonly<Record<string, unknown>>, now: number): Quake | undefined {
  const chosen = quakeOf(settings.quake)
  const settled = data.quakes.filter(quake => (data.arriving[quake.id] ?? 0) <= now)
  return data.quakes.find(quake => quake.id === chosen) ?? [...settled].reverse().find(quake => quake.mag >= 2.5) ?? settled[settled.length - 1]
}

export function quakesGlobe(data: QuakesData, world: EarthWorld, context: Pick<Context, "now" | "look" | "settings"> & { lights?: readonly LatLon[] }): string {
  const { now } = context
  const span = Math.min(12 * 60_000, Math.max(60_000, data.fetchedAt + data.nextMs + 60_000 - now))
  const shown = calledOut(data, context.settings, now)
  const day = data.quakes.filter(quake => now - quake.at <= 86_400_000)
  // a swarm can put 800 quakes in a day: at most 350 drawn, every one of
  // M 2.5 or more first, then the newest small ones, so the drawing stays
  // inside the app's size limit
  const drawn = day.length <= QUAKES_DRAWN ? day : [...day].sort((a, b) => Number(b.mag >= 2.5 || b.id === shown?.id) - Number(a.mag >= 2.5 || a.id === shown?.id) || b.at - a.at).slice(0, QUAKES_DRAWN)
  const marks: GlobeMark[] = drawn.map(quake => {
    const age = now - quake.at
    const size = clamp(0.8 + (quake.mag - 1) * 0.78, 0.8, 6.5)
    return {
      at: quake,
      time: data.arriving[quake.id] ?? quake.at,
      size,
      ring: size * 3.4,
      color: age < 3600_000 ? 5 : age < 6 * 3600_000 ? 7 : 2,
      opacity: clamp(1 - age / 86_400_000, 0.35, 1),
      ...(quake.mag >= 4.5 ? { repeat: true } : {}),
      ...(quake.id === shown?.id ? { isHeld: true } : {}),
    }
  })
  const strong = day.filter(quake => quake.mag >= 4.5).length
  const ageColor = (quake: Quake) => (now - quake.at < 3600_000 ? 5 : now - quake.at < 6 * 3600_000 ? 7 : 2)
  // a row leads with where ("Tobelo, Indonesia"), its size, distance and age under it
  const row = (quake: Quake): Row => {
    const { near, where } = placeParts(quake.place)
    return { text: where, note: [magWords(quake.mag), shortAgo(now - quake.at), near].filter(word => word !== "").join(" · "), color: ageColor(quake), ...(quake.id === shown?.id ? { isStrong: true } : {}) }
  }
  const biggest: Row[] = [...day].sort((a, b) => b.mag - a.mag).slice(0, 12).map(row)
  const latest: Row[] = [...day].filter(quake => (data.arriving[quake.id] ?? 0) <= now + 30_000).reverse().slice(0, 14).map(row)
  const isSimulated = data.status === "simulated"
  return renderGlobe(
    {
      title: "EARTHQUAKES",
      status: data.status,
      statusText: statusLine(data.status, data.fetchedAt, now),
      notes: isSimulated
        ? [data.note === "" ? "no live data" : data.note, "made-up quakes stand in on", "the world's real fault belts"]
        : ["USGS, every quake of the day", `${day.length} quakes, ${strong} of M 4.5+`, data.status === "stale" ? data.note : "red: in the last hour"],
      callout:
        shown === undefined
          ? { title: "NEWEST", lines: ["No quake in the feed"] }
          : {
              title: quakeOf(context.settings.quake) === shown.id ? "CHOSEN" : "NEWEST",
              lines: [`${magWords(shown.mag)}${shown.tsunami ? " · tsunami" : ""}`, shown.place, `${agoWords(now - shown.at)} · ${Math.round(shown.depth)} km deep${isSimulated ? " · simulated" : ""}`],
              color: 5,
            },
      marks,
      arcs: [],
      left: { title: "Biggest today", rows: biggest, empty: "No quakes in the last day." },
      right: { title: "Latest", rows: latest, empty: "No quakes yet." },
      ...(context.lights === undefined ? {} : { lights: context.lights }),
      start: now,
      span,
    },
    world,
    context.look,
  )
}

// ---------- On screen now ----------

export function quakesSections(data: QuakesData | undefined, raw: Readonly<Record<string, unknown>>, now: number): { sections: NowSection[]; waiting?: string } {
  if (data === undefined) return { sections: [], waiting: "USGS has not answered yet" }
  if (data.status === "simulated") return { sections: [{ id: "quakes", title: "Earthquakes, last day", items: [], why: "simulated quakes stand in, so there is nothing real to choose" }] }
  const chosen = quakeOf(raw.quake)
  const shown = calledOut(data, raw, now)
  const applies = EARTH_IDS.quakes
  const day = data.quakes.filter(quake => now - quake.at <= 86_400_000)
  const picks = [...[...day].sort((a, b) => b.mag - a.mag).slice(0, 10), ...[...day].reverse().slice(0, 10)]
  const listed = new Set<string>()
  const items: NowItem[] = [{ id: "quakes:newest", label: "The newest, by itself", note: "follows each new quake", ...(chosen === undefined ? { isShown: true as const } : {}), applies, writes: chosen === undefined ? {} : { earth: { quake: null } } }]
  for (const quake of picks) {
    if (listed.has(quake.id)) continue
    listed.add(quake.id)
    items.push({
      id: `quakes:${quake.id}`,
      label: `${magWords(quake.mag)} ${quake.place}`,
      note: `${agoWords(now - quake.at)} · ${Math.round(quake.depth)} km deep`,
      ...(chosen === quake.id ? { isShown: true as const } : {}),
      applies,
      writes: chosen === quake.id ? {} : { earth: { quake: quake.id } },
      find: `${quake.place} m${fixed(quake.mag, 1)} ${quake.id}`.toLowerCase(),
    })
  }
  return { sections: [{ id: "quakes", title: "Earthquakes, last day", note: shown === undefined ? undefined : `called out: ${magWords(shown.mag)} ${shown.place}`, items } as NowSection] }
}
