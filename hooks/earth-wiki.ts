// Live Earth: Wikipedia. Edits by people (bots left out) to articles about a
// place, where the place is: the article's own coordinates from the GeoData
// extension, asked in the same request as the edits. One request every
// three minutes to the chosen language's API (English unless the settings
// say), each one the last 500 edits; those new since the last load pulse in
// during the next one, in the order they were made, and the last half hour
// rests as dots. Edits to articles with no place are counted.
//
// Wikimedia asks API clients to send requests one at a time, to name
// themselves in their User-Agent and to back off when told; the scene sends
// one request a load, the mod's User-Agent, `maxlag`, and doubles its wait
// after any failure, up to half an hour. Article text is CC BY-SA; the scene
// shows only titles.

import type { Get } from "./feeds"
import { EARTH_IDS, agoWords, shortAgo, ask, budget, failureWords, isObject, mayAsk, num, resetBudget, seeded, str, usedOf, waitOf } from "./earth"
import type { Context, EarthBase, EarthWorld, LatLon } from "./earth"
import { grouped, renderGlobe, statusLine } from "./earth-draw"
import type { GlobeMark, Row } from "./earth-draw"
import type { NowSection } from "./now"

export const WIKIS: readonly [string, string][] = [
  ["en", "English"], ["de", "German"], ["fr", "French"], ["es", "Spanish"], ["it", "Italian"], ["ja", "Japanese"],
  ["ru", "Russian"], ["pt", "Portuguese"], ["zh", "Chinese"], ["pl", "Polish"], ["nl", "Dutch"], ["sv", "Swedish"],
]
export const wikiOf = (value: unknown): string => WIKIS.find(([code]) => code === str(value))?.[0] ?? "en"
export const wikiName = (code: string): string => WIKIS.find(([each]) => each === code)?.[1] ?? code
export const wikiUrl = (code: string): string =>
  `https://${code}.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&list=recentchanges&rcnamespace=0&rctype=edit%7Cnew&rcshow=!bot&rcprop=title%7Ctimestamp%7Cids%7Csizes&rclimit=500` +
  `&generator=recentchanges&grcnamespace=0&grctype=edit%7Cnew&grcshow=!bot&grclimit=500&prop=coordinates&coprimary=primary&colimit=max&maxlag=5`
export const WIKI_EVERY_MS = 3 * 60_000
const KEEP_MS = 30 * 60_000

export type Edit = LatLon & { id: number; title: string; at: number; change: number; isNew: boolean; shownAt: number }
export type WikiData = EarthBase & {
  wiki: string
  // geotagged edits, newest last: the last half hour
  edits: Edit[]
  // every edit this load's answer held, placed or not, and the span it covered
  total: number
  placedShare: number
  coveredMs: number
}

export function parseWiki(text: string): { edits: Omit<Edit, "shownAt">[]; total: number; coveredMs: number } {
  const raw = JSON.parse(text) as unknown
  if (!isObject(raw)) throw new Error("Wikipedia's answer was not an object")
  if (isObject(raw.error)) throw new Error(`Wikipedia: ${str(raw.error.code) || "error"}`)
  const query = isObject(raw.query) ? raw.query : {}
  const changes = Array.isArray(query.recentchanges) ? query.recentchanges : []
  const where = new Map<string, LatLon>()
  for (const page of Array.isArray(query.pages) ? query.pages : []) {
    if (!isObject(page) || !Array.isArray(page.coordinates)) continue
    const first = page.coordinates[0]
    if (!isObject(first) || (str(first.globe) !== "" && str(first.globe) !== "earth")) continue
    const lat = num(first.lat)
    const lon = num(first.lon)
    if (lat !== undefined && lon !== undefined) where.set(str(page.title), { lat, lon })
  }
  const edits: Omit<Edit, "shownAt">[] = []
  let first = Infinity
  let last = -Infinity
  for (const change of changes) {
    if (!isObject(change)) continue
    const at = Date.parse(str(change.timestamp))
    if (!Number.isFinite(at)) continue
    first = Math.min(first, at)
    last = Math.max(last, at)
    const place = where.get(str(change.title))
    const id = num(change.rcid)
    if (place === undefined || id === undefined) continue
    edits.push({ ...place, id, title: str(change.title), at, change: (num(change.newlen) ?? 0) - (num(change.oldlen) ?? 0), isNew: str(change.type) === "new" })
  }
  edits.sort((a, b) => a.at - b.at || a.id - b.id)
  return { edits, total: changes.length, coveredMs: Number.isFinite(first) ? last - first : 0 }
}

const WIKIMEDIA = budget("Wikipedia", 30, 3600_000)
let failures = 0
let held: { wiki: string; edits: Edit[] } = { wiki: "", edits: [] }
export const wikiBudget = WIKIMEDIA
export function resetWiki(): void {
  resetBudget(WIKIMEDIA)
  failures = 0
  held = { wiki: "", edits: [] }
}

export async function loadWiki(get: Get, context: Context): Promise<WikiData> {
  const { now } = context
  const wiki = wikiOf(context.settings.wiki)
  if (held.wiki !== wiki) held = { wiki, edits: [] }
  const previous = context.previous as WikiData | undefined
  const before = usedOf(WIKIMEDIA, now)
  const backoff = () => Math.max(WIKI_EVERY_MS, waitOf(WIKIMEDIA, now), Math.min(30 * 60_000, WIKI_EVERY_MS * 2 ** failures))
  const kept = (why: string): WikiData => {
    failures++
    const edits = held.edits.filter(edit => now - edit.shownAt <= KEEP_MS)
    if (edits.length > 0 && previous !== undefined && previous.status !== "simulated") return { ...previous, status: "stale", note: why, edits, nextMs: backoff(), requests: usedOf(WIKIMEDIA, now) - before, fetchedAt: previous.fetchedAt }
    return { ...simulatedWiki(now, wiki), note: why, nextMs: backoff() }
  }
  if (!mayAsk(WIKIMEDIA, now)) return kept(failureWords("Wikipedia", new Error("budget is spent")))
  try {
    const answer = parseWiki(await ask(get, WIKIMEDIA, wikiUrl(wiki), now, { pauseMs: 30 * 60_000 }))
    failures = 0
    const known = new Set(held.edits.map(edit => edit.id))
    const newestKnown = held.edits.reduce((most, edit) => Math.max(most, edit.at), 0)
    // new edits arrive over the next three minutes at their own pace; the
    // first load lays the answer's last three minutes out the same way
    const fresh = answer.edits.filter(edit => !known.has(edit.id) && (newestKnown > 0 ? edit.at > newestKnown - 60_000 : edit.at >= now - WIKI_EVERY_MS - 120_000))
    const from = fresh[0]?.at ?? now
    const to = fresh[fresh.length - 1]?.at ?? now
    const stretch = Math.max(1, to - from)
    const arriving = fresh.map(edit => ({ ...edit, shownAt: now + ((edit.at - from) / stretch) * (WIKI_EVERY_MS - 10_000) + 2000 }))
    // the first load also rests the half hour before as dots, at their own times
    const resting = newestKnown > 0 ? [] : answer.edits.filter(edit => edit.at < now - WIKI_EVERY_MS - 120_000 && now - edit.at <= KEEP_MS).map(edit => ({ ...edit, shownAt: edit.at }))
    held.edits = [...held.edits, ...resting, ...arriving].filter(edit => now - edit.shownAt <= KEEP_MS).sort((a, b) => a.shownAt - b.shownAt).slice(-320)
    return {
      status: "live",
      note: "",
      wiki,
      fetchedAt: now,
      nextMs: WIKI_EVERY_MS,
      requests: usedOf(WIKIMEDIA, now) - before,
      edits: held.edits,
      total: answer.total,
      placedShare: answer.total === 0 ? 0 : answer.edits.length / answer.total,
      coveredMs: answer.coveredMs,
    }
  } catch (error) {
    return kept(failureWords("Wikipedia", error))
  }
}

// ---------- the simulation ----------

// Made-up edits to real places' articles, about one every eight seconds.
const PLACES: readonly [string, number, number][] = [
  ["Eiffel Tower", 48.858, 2.294], ["Big Ben", 51.501, -0.125], ["Central Park", 40.783, -73.965], ["Golden Gate Bridge", 37.82, -122.478], ["Sydney Opera House", -33.857, 151.215],
  ["Mount Fuji", 35.361, 138.727], ["Taj Mahal", 27.175, 78.042], ["Machu Picchu", -13.163, -72.545], ["Table Mountain", -33.962, 18.409], ["Great Wall of China", 40.432, 116.57],
  ["Colosseum", 41.89, 12.492], ["Kremlin", 55.752, 37.617], ["Burj Khalifa", 25.197, 55.274], ["Christ the Redeemer", -22.952, -43.21], ["Niagara Falls", 43.08, -79.07],
  ["Lake Baikal", 53.5, 108.0], ["Mount Kilimanjaro", -3.067, 37.356], ["Reykjavík", 64.146, -21.94], ["Petra", 30.329, 35.444], ["Angkor Wat", 13.412, 103.867],
  ["Acropolis of Athens", 37.971, 23.726], ["Sagrada Família", 41.404, 2.174], ["Banff National Park", 51.5, -116.0], ["Uluru", -25.345, 131.036], ["Galápagos Islands", -0.666, -90.55],
]
export const SIM_EDIT_MS = 8_000
export function simulatedEdit(slot: number): Edit {
  const random = seeded(`wiki-${slot}`)
  const [title, lat, lon] = PLACES[Math.floor(random() * PLACES.length)] ?? PLACES[0] ?? ["", 0, 0]
  const at = slot * SIM_EDIT_MS
  return { id: -slot, title, lat, lon, at, shownAt: at, change: Math.round((random() - 0.4) * 800), isNew: random() < 0.04 }
}
export function simulatedWiki(now: number, wiki = "en"): WikiData {
  const last = Math.floor(now / SIM_EDIT_MS)
  const edits: Edit[] = []
  for (let slot = last - Math.floor(KEEP_MS / SIM_EDIT_MS); slot <= last + Math.ceil(WIKI_EVERY_MS / SIM_EDIT_MS); slot++) edits.push(simulatedEdit(slot))
  return { status: "simulated", note: "", wiki, fetchedAt: now, nextMs: WIKI_EVERY_MS, requests: 0, edits, total: edits.length, placedShare: 1, coveredMs: KEEP_MS }
}

// ---------- the drawing ----------

const changeWords = (edit: Edit) => (edit.isNew ? "new article" : `${edit.change >= 0 ? "+" : "−"}${grouped(edit.change)} bytes`)
const colorOf = (edit: Edit) => (edit.isNew ? 6 : edit.change >= 0 ? 0 : 7)

export function wikiGlobe(data: WikiData, world: EarthWorld, context: Pick<Context, "now" | "look"> & { lights?: readonly LatLon[] }): string {
  const { now } = context
  const span = Math.min(12 * 60_000, Math.max(60_000, data.fetchedAt + data.nextMs + 60_000 - now))
  const edits = data.edits.filter(edit => edit.shownAt <= now + span)
  const marks: GlobeMark[] = edits.map(edit => ({
    at: edit,
    time: edit.shownAt,
    size: edit.isNew ? 2.6 : Math.min(3.2, 1.3 + Math.log10(1 + Math.abs(edit.change)) * 0.55),
    ring: 10,
    color: colorOf(edit),
    opacity: Math.max(0.3, 1 - Math.max(0, now - edit.shownAt) / KEEP_MS),
  }))
  const settled = edits.filter(edit => edit.shownAt <= now + 20_000)
  const newest = settled[settled.length - 1]
  const rows = (list: readonly Edit[]): Row[] => list.map(edit => ({ text: edit.title, note: `${changeWords(edit)} · ${shortAgo(now - edit.at)}`, color: colorOf(edit) }))
  const biggest = [...settled].sort((a, b) => Math.abs(b.change) - Math.abs(a.change) || Number(b.isNew) - Number(a.isNew)).slice(0, 12)
  const isSimulated = data.status === "simulated"
  const perMinute = data.coveredMs > 0 ? Math.round((data.total / data.coveredMs) * 60_000) : 0
  return renderGlobe(
    {
      title: `WIKIPEDIA ${data.wiki.toUpperCase()}`,
      status: data.status,
      statusText: statusLine(data.status, data.fetchedAt, now),
      notes: isSimulated
        ? [data.note === "" ? "no live data" : data.note, "made-up edits to real places", "stand in until it answers"]
        : ["Edits by people, each where", `its article is: ${perMinute} a minute,`, data.status === "stale" ? data.note : `${Math.round(data.placedShare * 100)}% about a place`],
      callout: newest === undefined ? { title: "JUST EDITED", lines: ["No edit with a place yet"] } : { title: "JUST EDITED", lines: [newest.title, `${changeWords(newest)} · ${agoWords(now - newest.at)}`], color: colorOf(newest) },
      marks,
      arcs: [],
      left: { title: "Biggest changes", rows: rows(biggest), empty: "No edits with a place yet." },
      right: { title: "Latest", rows: rows([...settled].reverse().slice(0, 14)), empty: "No edits with a place yet." },
      ...(context.lights === undefined ? {} : { lights: context.lights }),
      start: now,
      span,
    },
    world,
    context.look,
  )
}

// ---------- On screen now ----------

export function wikiSections(data: WikiData | undefined, raw: Readonly<Record<string, unknown>>): { sections: NowSection[]; waiting?: string } {
  if (data === undefined) return { sections: [], waiting: "Wikipedia has not answered yet" }
  const chosen = wikiOf(raw.wiki)
  const applies = EARTH_IDS.wiki
  return {
    sections: [
      {
        id: "wiki",
        title: "Wikipedias",
        items: WIKIS.map(([code, name]) => ({
          id: `wiki:${code}`,
          label: `${name} Wikipedia`,
          note: code === data.wiki && data.status !== "simulated" ? `${grouped(data.total)} edits in the last answer` : `${code}.wikipedia.org`,
          ...(code === chosen ? { isShown: true as const } : {}),
          applies,
          writes: code === chosen ? {} : { earth: { wiki: code === "en" ? null : code } },
          find: `${name} ${code} wikipedia`.toLowerCase(),
        })),
      },
    ],
  }
}
