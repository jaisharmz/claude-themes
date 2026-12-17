// What the scene on show displays right now that a person may pick: the
// Kalshi market and every market it lists, the planes an Air traffic view
// names, Lichess TV's channels, the games a sports scoreboard shows, a
// Grandmasters pair's games. The runtime writes it, as the pickers read it,
// to `.themes-now.json` in the settings folder (src/SETTINGS.md, "On screen
// now"), and /themes, pick's Themes shelf and the Themes app list it.
//
// Everything here is pure: the runtime hands in a snapshot of what it holds
// (nowOf's input), so nothing is fetched and the tests build the file from
// fixtures. Choosing an item is the same in every menu: write chooseNow(item)
// into the settings, then show item.applies.

import { ENTRIES, FORMS } from "./catalog"
import type { Entry } from "./catalog"
import { AIR_IDS, HEARD_MS, KM_PER_NM, airSettingsOf, approachOf, cachedRoute, distanceKm, predict, towerOf } from "./air"
import type { AirData, AirView, AirWorld, Airport, Plane, Route } from "./air"
import { towerTraffic } from "./air-draw"
import { areaSections } from "./air-area"
import { spotterAirport } from "./air-spotter"
import { osmFieldOf } from "./air-osm"
import { satelliteSections } from "./satellites"
import { earthSections, isEarthKind } from "./earth-feeds"
import { findmySections, isFindMy } from "./findmy"
import type { FindMyData } from "./findmy"
import { heldPlaces } from "./findmy-feed"
import { formatFor, turnFor } from "./feeds"
import { rankOutcomes } from "./kalshi"
import type { KalshiAlso, KalshiData } from "./kalshi"
import type { LichessChannel, LichessData } from "./lichess"
import { chessSections, isChessPick } from "./boards"
import { lightText, rateText } from "./dsn"
import type { DsnData } from "./dsn"
import type { Board } from "./live"
import type { GmNow } from "./grandmasters"
import type { Patch, Settings } from "./settings"
import { LEAGUES, RANDOM, SPORT_NAMES, isReplay, leagueOf, sportOf } from "./teams"
import type { League, Sport, Team } from "./teams"

// ---------- the file ----------

// The settings Enter writes, shaped as tests/fixtures/menu-parity.ts's
// `writes`: a key whose value is an object merges into the settings' object
// of that name one level down, a null inside it removing that key; any other
// value replaces the key, and null removes it. {} writes nothing: the item is
// what is in force already, and Enter only shows its scene.
export type NowWrites = Readonly<Record<string, unknown>>

export type NowItem = {
  // unique in the file and the same while the thing stays in the same list:
  // "<section>:<what>", as "queue:KXPRESNOMD-28" or "near:DAL668"
  id: string
  label: string
  // a few words: a price, a route and height, a rating, a game's score
  note: string
  // ● the one on show now
  isShown?: true
  // the scene Enter shows (the person's rule: Enter on an option also applies
  // the type's scene), usually the one on show
  applies: string
  writes: NowWrites
  // the items of one game share it (a sports game's two teams)
  group?: string
  // a Kalshi market that is a game's, which the field format can draw
  isGame?: true
  // the words a menu's search matches it by, lower case: a flight's
  // callsign, airline and airports
  find?: string
}

export type NowSection = {
  id: string
  title: string
  // a line under the title: where a turn stands, the game a section is about
  note?: string
  // a Kalshi turn: when the next market takes over, an ISO time
  nextAt?: string
  items: NowItem[]
  // why there are no items, or which ones were left out and why
  why?: string
}

export type NowFile = {
  v: 1
  // when it was written; the rest changes only when what is on screen does
  at: string
  // the choice on show (.themes-choice), or null for off
  scene: string | null
  label: string | null
  sections: NowSection[]
  // the scene lists things but its data has not come yet
  waiting?: string
}

// What the runtime holds, handed in so this file reads nothing itself.
export type NowInput = {
  now: number
  choice: string | undefined
  settings: Settings
  // the settings file as read, for the feeds' own objects (air, lichess, kalshi)
  raw: Readonly<Record<string, unknown>>
  place: { lat: number; lon: number }
  // each feed's last data, by kind: what its drawing on screen was made from
  feed: (kind: string) => unknown
  // the followed game, while a sports scene follows one: its league, the
  // board on show, the next game, and every game on the day's scoreboard
  follow?: { sport: Sport; team: string; league: League; board?: Board; next?: Board; isNone?: boolean; today?: readonly Board[] }
  // a league's teams as cached, never fetched
  teams: (league: League) => readonly Team[] | undefined
  // the airports and coasts, once an Air traffic scene has read them
  world?: AirWorld
  // every plane the Air traffic polls heard lately (hooks/air.ts heardPlanes)
  planes?: readonly Plane[]
  // a Grandmasters pair's games, once its scene has read them (hooks/grandmasters.ts gmNow)
  grandmasters?: GmNow
}

const iso = (ms: number): string => new Date(ms).toISOString()
const pct = (price: number): string => `${Math.round(price * 100)}%`
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const own = (raw: Readonly<Record<string, unknown>>, key: string): Readonly<Record<string, unknown>> => (isObject(raw[key]) ? (raw[key] as Record<string, unknown>) : {})

export function nowOf(input: NowInput): NowFile {
  const entry = ENTRIES.find(each => each.id === input.choice) ?? FORMS.find(each => each.id === input.choice)
  const base = { v: 1 as const, at: iso(input.now), scene: input.choice ?? null, label: entry === undefined ? null : `${entry.theme}: ${entry.name}` }
  if (entry === undefined) return { ...base, sections: [] }
  const found = sectionsOf(entry, input)
  return { ...base, sections: found.sections, ...(found.waiting === undefined ? {} : { waiting: found.waiting }) }
}

type Found = { sections: NowSection[]; waiting?: string }

function sectionsOf(entry: Entry, input: NowInput): Found {
  if (entry.live === "kalshi") return kalshiSections(entry, input)
  if (entry.live === "lichess") return lichessSections(entry, input)
  // the area view lists its own (hooks/air-area.ts): the area, the planes it draws, its airports
  if (entry.live === AIR_IDS.area) return areaSections(input)
  // the Live Earth scenes list their own (hooks/earth-feeds.ts)
  if (isEarthKind(entry.live)) return earthSections(entry.live, input)
  // Find My lists the people, devices and items it draws (hooks/findmy.ts); Enter centres the map on one
  if (isFindMy(entry.live)) return findmySections(input.feed(entry.live ?? "") as FindMyData | undefined, input.raw, { now: input.now, place: input.place, places: heldPlaces() })
  const view = (Object.keys(AIR_IDS) as AirView[]).find(each => AIR_IDS[each] === entry.live)
  if (view !== undefined) return airSections(entry, view, input)
  const sport = sportOf(entry.id)
  if (sport !== undefined && entry.teams !== undefined && !isReplay(entry.id)) return sportsSections(entry, sport, input)
  if (entry.id.startsWith("gm-")) return grandmastersSections(entry, input)
  // the satellites a sky chart draws, "Overhead now" (hooks/satellites.ts)
  if (entry.live === "satellites" || entry.live === "constellations" || entry.live === "planets") return satelliteSections(entry, input)
  // a chess board scene's games, each one to start on (hooks/boards.ts)
  if (isChessPick(entry)) return chessSections(entry, input.raw)
  // the spacecraft the Deep Space Network's dishes talk to now
  if (entry.live === "dsn") return dsnSections(entry, input)
  return { sections: [] }
}

// The settings patch an item's Enter writes, the same in every menu; the
// menu then shows item.applies. pick and the Themes app apply item.writes
// by the same rule from the file itself.
export function chooseNow(item: Pick<NowItem, "writes">): Patch {
  const patch: Record<string, unknown> = {}
  const feeds: Record<string, Record<string, unknown> | undefined> = {}
  for (const [key, value] of Object.entries(item.writes)) {
    const merged = isObject(value) ? Object.fromEntries(Object.entries(value).map(([inner, each]) => [inner, each === null ? undefined : each])) : undefined
    if (MERGED.has(key)) patch[key] = merged ?? undefined
    else if (PLAIN.has(key)) patch[key] = value === null ? undefined : value
    else feeds[key] = merged
  }
  return { ...patch, ...(Object.keys(feeds).length === 0 ? {} : { feeds }) } as Patch
}
// The settings' own keys (hooks/settings.ts Patch): those merged one level
// down, and those replaced whole; any other key is a feed's own object.
const MERGED: ReadonlySet<string> = new Set(["teams", "live", "kalshi", "shuffle", "sports", "play"])
const PLAIN: ReadonlySet<string> = new Set(["look", "show", "type", "busy", "callouts", "strip"])

// ---------- Kalshi ----------

// Choosing a market pins it (`kalshi.event`), which stops a turn on it; an
// outcome of the chart's also picks its line (`kalshi.market`). A pinned
// market that is no game, saved to show as a field, draws as the chart it was.
function kalshiSections(entry: Entry, input: NowInput): Found {
  const data = input.feed("kalshi") as KalshiData | undefined
  if (data === undefined || (!data.ok && data.outcomes.length === 0)) return { sections: [], waiting: data === undefined ? "Kalshi has not answered yet" : `Kalshi did not load: ${data.problems[0] ?? "no market"}` }
  const raw = own(input.raw, "kalshi")
  const saved = input.settings.kalshi
  const isPinned = turnFor(raw) === undefined
  const drawn = formatFor(raw)
  // What is pinned and on show already writes nothing.
  const pin = (event: string, isGame: boolean, market?: string, isInForce = false): NowWrites => {
    if (isInForce) return {}
    return { kalshi: { event, market: market ?? null, turn: null, ...(saved.format === "field" && !isGame ? { format: "chart" } : {}) } }
  }
  const applies = entry.id
  const sections: NowSection[] = []
  const lead = rankOutcomes(data.outcomes)[0]
  const isGame = data.game !== undefined
  if (data.event !== undefined) {
    const where = data.turn === undefined ? (isPinned ? "pinned" : "") : `${data.turn.index + 1} of ${data.turn.count}, in turn`
    const what = data.game !== undefined ? gameWords(data) : lead === undefined ? "" : data.outcomes.length > 1 ? `${lead.label} ${pct(lead.price)}` : pct(lead.price)
    sections.push({
      id: "shown",
      title: "On show",
      items: [{ id: `shown:${data.event}`, label: data.game?.title ?? data.title, note: [what, where].filter(each => each !== "").join(" · "), isShown: true, applies, writes: pin(data.event, isGame, undefined, isPinned), ...(isGame ? { isGame: true as const } : {}) }],
    })
  }
  // The chart's lines: choosing one makes it the line the chart leads with.
  if (drawn === "chart" && data.event !== undefined && data.outcomes.length > 1) {
    const event = data.event
    const tickers = data.history?.map(line => line.ticker) ?? rankOutcomes(data.outcomes).slice(0, 4).map(outcome => outcome.ticker)
    const items = tickers.flatMap((ticker): NowItem[] => {
      const outcome = data.outcomes.find(each => each.ticker === ticker)
      if (outcome === undefined) return []
      return [{ id: `outcome:${ticker}`, label: outcome.label, note: pct(outcome.price), ...(ticker === data.main ? { isShown: true as const } : {}), applies, writes: pin(event, isGame, ticker, isPinned && ticker === data.main), ...(isGame ? { isGame: true as const } : {}) }]
    })
    if (items.length > 1) sections.push({ id: "outcome", title: "Lines on the chart", items })
  }
  const row = (section: string, also: KalshiAlso, isShown = false): NowItem => ({
    id: `${section}:${also.event}`,
    label: also.question,
    note: also.price === undefined ? (also.note ?? "") : also.lead === undefined ? pct(also.price) : `${also.lead} ${pct(also.price)}`,
    ...(isShown ? { isShown: true as const } : {}),
    applies,
    writes: pin(also.event, also.isGame === true),
    ...(also.isGame === true ? { isGame: true as const } : {}),
  })
  if ((data.also?.length ?? 0) > 0) sections.push({ id: "also", title: "Also trading", items: (data.also ?? []).map(each => row("also", each)) })
  if (data.turn !== undefined && data.queue !== undefined && data.queue.length > 0) {
    const turn = data.turn
    sections.push({
      id: "queue",
      title: "In turn",
      note: `${turn.index + 1} of ${turn.count}`,
      nextAt: iso(turn.endMs),
      items: data.queue.map((each, index) => row("queue", each, index === turn.index)),
    })
  }
  // On the field: each team's real game in the sport's own scene, where the
  // league's list is cached and names the team.
  const game = data.game
  const sport = game?.sport === undefined ? undefined : sportOf(game.sport)
  if (drawn === "field" && game !== undefined && sport !== undefined && ENTRIES.some(each => each.id === sport)) {
    const items = [game.away, game.home].flatMap((side): NowItem[] => {
      const team = teamFor(input, sport, side.code, side.name)
      if (team === undefined) return []
      return [{ id: `team:${team.abbr}`, label: `Follow ${team.abbr}`, note: `${team.name}'s real game in ${SPORT_NAMES[sport]}`, applies: sport, writes: { live: { [sport]: team.abbr } } }]
    })
    sections.push({ id: "team", title: "On the field", items, ...(items.length < 2 ? { why: `a team ESPN's ${SPORT_NAMES[sport]} list does not name, or the list is not loaded yet, is left out` } : {}) })
  }
  return { sections }
}

function gameWords(data: KalshiData): string {
  const game = data.game
  if (game === undefined) return ""
  const { state } = game
  if (state.phase === "scheduled") return "not started"
  const score = state.home === undefined || state.away === undefined ? "" : `${game.away.code ?? game.away.name} ${state.away}–${state.home} ${game.home.code ?? game.home.name}`
  return [score, state.phase === "final" ? "FINAL" : [state.period, state.clock].filter(Boolean).join(" ")].filter(each => each !== "").join(" · ")
}

// A real team by code or name in the sport's cached leagues, as the runtime's
// matchTeam finds one, without fetching.
function teamFor(input: NowInput, sport: Sport, code: string | undefined, name: string | undefined): Team | undefined {
  const wanted = name?.toLowerCase() ?? ""
  for (const league of LEAGUES[sport]) {
    const teams = input.teams(league)
    const found =
      teams?.find(team => code !== undefined && team.abbr.toLowerCase() === code.toLowerCase()) ??
      teams?.find(team => {
        const full = team.name.toLowerCase()
        return wanted !== "" && (full === wanted || (wanted.length >= 4 && (full.includes(wanted) || wanted.includes(full))))
      })
    if (found !== undefined) return found
  }
  return undefined
}

// ---------- Air traffic ----------

// Every Air traffic view's Plane column lists: the flight followed (the path,
// the map and the cockpit), then the flights at or near the chosen airport
// (air.tower, the spotter's airport, or the busiest field near the place),
// each with what it is doing, then every other plane heard nearby, nearest the
// place first, from the polls the views made anyway (hooks/air.ts
// heardPlanes). Choosing one writes `air.plane` and keeps the view on show:
// the path, map and cockpit follow it, the tower and the spotter make the most
// of it. The path's airports open the tower over either end.
function airSections(entry: Entry, view: AirView, input: NowInput): Found {
  const data = input.feed(entry.live ?? "") as AirData | undefined
  if (data === undefined) return { sections: [], waiting: "adsb.lol has not answered yet" }
  const raw = own(input.raw, "air")
  const settings = airSettingsOf(raw)
  const follow = (callsign: string): NowWrites => (settings.plane === callsign ? {} : { air: { plane: callsign } })
  const simulated = "a simulated flight stands in, so there is nothing real to follow"
  const sections: NowSection[] = []
  let followed: string | undefined
  if (view !== "tower" && view !== "spotter") {
    const plane = data.status === "simulated" ? undefined : data.plane
    const callsign = plane?.callsign ?? ""
    const route = data.route
    followed = callsign === "" ? undefined : callsign
    sections.push({
      id: "plane",
      title: "Now following",
      items:
        plane === undefined || callsign === ""
          ? []
          : [{ id: `plane:${callsign}`, label: callsign, note: [route === undefined ? "" : `${portOf(route.origin)} → ${portOf(route.destination)}`, heightOf(plane, plane.altitude), data.status === "estimated" ? "estimated" : ""].filter(each => each !== "").join(" · "), isShown: true, applies: entry.id, writes: follow(callsign), find: findOf(callsign, route) }],
      ...(plane === undefined ? { why: simulated } : callsign === "" ? { why: "the plane sends no callsign, so it cannot be chosen by one" } : {}),
    })
  }
  // the chosen airport's flights: the tower and the spotter have its traffic; the others what was heard
  const atField = new Set<string>()
  if (input.world !== undefined) {
    const airport = view === "spotter" ? spotterAirport(data, input.world, { place: input.place, settings: raw }) : view === "tower" ? towerTraffic(data, input.world, { now: input.now, place: input.place, settings: raw, look: "system" }).airport : towerOf(input.world, settings, input.place)
    if (airport !== undefined) {
      const isOwn = view === "tower" || view === "spotter"
      const field = fieldSection(airport, isOwn ? data.traffic : (input.planes ?? []), isOwn ? data.routes : {}, input.now, follow, entry.id, followed)
      if (isOwn && data.status === "simulated") field.why = simulated
      else if (!isOwn && field.items.length === 0) field.why = `no plane heard near ${portOf(airport)} yet; the tower and the spotter ask round it`
      for (const item of field.items) atField.add(item.label)
      sections.push(field)
    }
  }
  sections.push(nearSection(input, follow, entry.id, followed, atField))
  const route = view === "path" && data.status !== "simulated" ? data.route : undefined
  if (route !== undefined && input.world !== undefined) {
    const world = input.world
    const ends = [route.origin, route.destination].filter((port, index, all) => world.byCode.has(port.code) && all.findIndex(each => each.code === port.code) === index)
    if (ends.length > 0) {
      sections.push({
        id: "airport",
        title: "Airports",
        items: ends.map(port => ({ id: `airport:${port.code}`, label: `Tower at ${portOf(port)}`, note: port.city || port.name, applies: AIR_IDS.tower, writes: settings.tower === port.code ? {} : { air: { tower: port.code } } })),
      })
    }
  }
  return { sections }
}

// How many flights the airport's own list holds.
export const FIELD_MOST = 40

// What a plane at or near an airport is doing, in a few words: landing on a
// runway in so many minutes, arriving or departing at its height, rolling,
// taxiing, at a gate (from OpenStreetMap's gates, where the spotter has read
// them) or parked; and how it ranks, landing soonest first, the gates last.
export function fieldDoing(plane: Plane, airport: Airport, now: number): { words: string; rank: number; km: number } {
  const fix = predict(plane, now, airport)
  const km = distanceKm(airport, fix)
  const final = fix.isGround ? undefined : approachOf({ ...plane, ...fix }, airport)
  if (final !== undefined) {
    const minutes = Math.max(1, Math.round((final.along / Math.max(120, fix.speed)) * 60))
    return { words: `landing ${final.end.ident} in ${minutes} min`, rank: minutes / 100, km }
  }
  if (!fix.isGround) {
    const height = heightOf(plane, fix.altitude)
    if (plane.rate < -300) return { words: `arriving · ${height}`, rank: 1 + km / 1000, km }
    if (plane.rate > 300) return { words: `departing · ${height}`, rank: 2 + km / 1000, km }
    return { words: `${height} · ${Math.round(km / KM_PER_NM)} nm`, rank: 3 + km / 1000, km }
  }
  if (fix.speed >= 50) return { words: fix.phase === "takeoff" ? "taking off" : "landing", rank: 2.5, km }
  if (fix.speed >= 3) return { words: "taxiing", rank: 4 + km / 1000, km }
  const gate = osmFieldOf(airport.code)?.gates.find(each => each.ref !== "" && distanceKm(each.at, fix) < 0.06)
  return { words: gate === undefined ? "parked" : `at gate ${gate.ref}`, rank: 5 + km / 1000, km }
}

function fieldSection(airport: Airport, planes: readonly Plane[], routes: Readonly<Record<string, Route>>, now: number, follow: (callsign: string) => NowWrites, applies: string, followed: string | undefined): NowSection {
  const rows = planes
    .filter(plane => /^[A-Z0-9]{2,8}$/.test(plane.callsign) && plane.callsign !== followed)
    .map(plane => ({ plane, doing: fieldDoing(plane, airport, now), route: routes[plane.callsign] ?? cachedRoute(plane.callsign, now)?.route }))
    .filter(row => row.doing.km <= (row.plane.isGround ? 6 : 20 * KM_PER_NM))
    .sort((a, b) => a.doing.rank - b.doing.rank)
  const seen = new Set<string>()
  return {
    id: "field",
    title: `At ${portOf(airport)}`,
    items: rows
      .filter(row => !seen.has(row.plane.callsign) && seen.add(row.plane.callsign) !== undefined)
      .slice(0, FIELD_MOST)
      .map(row => ({
        id: `field:${row.plane.callsign}`,
        label: row.plane.callsign,
        note: [row.plane.type, row.route === undefined ? "" : `${portOf(row.route.origin)} → ${portOf(row.route.destination)}`, row.doing.words].filter(each => each !== "").join(" · "),
        applies,
        writes: follow(row.plane.callsign),
        find: findOf(row.plane.callsign, row.route),
      })),
  }
}

// Every other plane heard with a callsign, where it should be now, nearest
// the place first, with its route where adsbdb's answer is held, its height,
// how far it is, and when it was heard if that was a while ago.
function nearSection(input: NowInput, follow: (callsign: string) => NowWrites, applies: string, followed: string | undefined, atField: ReadonlySet<string>): NowSection {
  const now = input.now
  const planes = (input.planes ?? []).filter(plane => plane.callsign !== followed)
  const named = planes.filter(plane => /^[A-Z0-9]{2,8}$/.test(plane.callsign) && !atField.has(plane.callsign))
  const rows = named
    .map(plane => {
      const fix = predict(plane, now)
      const route = cachedRoute(plane.callsign, now)?.route
      return { plane, fix, km: distanceKm(input.place, fix), route }
    })
    .sort((a, b) => a.km - b.km)
  const left = planes.filter(plane => !/^[A-Z0-9]{2,8}$/.test(plane.callsign)).length
  return {
    id: "near",
    title: "Nearby",
    items: rows.map(row => ({
      id: `near:${row.plane.callsign}`,
      label: row.plane.callsign,
      note: [
        row.route === undefined ? "" : `${portOf(row.route.origin)} → ${portOf(row.route.destination)}`,
        heightOf(row.plane, row.fix.altitude),
        `${Math.round(row.km / KM_PER_NM)} nm`,
        now - row.plane.at > 3 * 60_000 ? `heard ${Math.round((now - row.plane.at) / 60_000)} min ago` : "",
      ]
        .filter(each => each !== "")
        .join(" · "),
      applies,
      writes: follow(row.plane.callsign),
      find: findOf(row.plane.callsign, row.route),
    })),
    ...(planes.length === 0 ? { why: `no other plane heard in the last ${HEARD_MS / 60_000} minutes` } : left > 0 ? { why: `${left} with no callsign left out` } : {}),
  }
}

// A route abroad: its two airports in different countries, by adsbdb's
// country codes, else by the ICAO region (K for the United States, C Canada,
// Y Australia, Z China, U Russia, otherwise the first two letters).
const regionOf = (code: string): string => (/^[KCYZU]/.test(code) ? code.slice(0, 1) : code.slice(0, 2))
function isAbroad(route: Route): boolean {
  const { origin, destination } = route
  if (origin.country !== undefined && destination.country !== undefined) return origin.country !== destination.country
  return regionOf(origin.code) !== regionOf(destination.code)
}

// The words a menu's search matches a flight by: its callsign and its
// airline's code (the callsign's letters), the airline's name, and both
// airports' codes and cities.
function findOf(callsign: string, route: Route | undefined): string {
  const airline = /^[A-Z]{3}(?=\d)/.exec(callsign)?.[0] ?? ""
  const ends = route === undefined ? [] : [route.origin, route.destination].flatMap(port => [port.code, port.iata, port.city])
  return [callsign, airline, route?.airline ?? "", ...ends].filter(each => each !== "").join(" ").toLowerCase()
}

const portOf = (port: { iata: string; code: string }): string => port.iata || port.code
const grouped = (value: number): string => Math.round(value).toLocaleString("en-US")
const heightOf = (plane: Plane, altitude: number): string => (plane.isGround ? "ground" : altitude >= 18000 ? `FL${String(Math.round(altitude / 100)).padStart(3, "0")}` : `${grouped(Math.round(altitude / 100) * 100)} ft`)

// ---------- Lichess TV ----------

// Each TV channel's featured game, from the channel list the feed reads once
// a minute; choosing one writes `lichess.channel` (absent for the top-rated).
// The top-rated channel is the menus' All row: the best game of any channel.
export const CHANNEL_NAMES: Readonly<Record<LichessChannel, string>> = { best: "All channels", bullet: "Bullet", blitz: "Blitz", rapid: "Rapid", classical: "Classical", ultraBullet: "UltraBullet", bot: "Bot", computer: "Computer" }

function lichessSections(entry: Entry, input: NowInput): Found {
  const data = input.feed("lichess") as LichessData | undefined
  if (data?.channels === undefined) return { sections: [], waiting: "Lichess's channel list has not been read yet" }
  const saved = own(input.raw, "lichess").channel
  const chosen = typeof saved === "string" && saved in CHANNEL_NAMES ? saved : "best"
  const items = data.channels.map(tv => ({
    id: `channel:${tv.channel}`,
    label: CHANNEL_NAMES[tv.channel],
    note: [tv.player.title, tv.player.name, tv.player.rating === undefined ? undefined : String(tv.player.rating)].filter(each => each !== undefined).join(" "),
    ...(tv.channel === data.channel ? { isShown: true as const } : {}),
    applies: entry.id,
    writes: tv.channel === chosen ? {} : { lichess: { channel: tv.channel === "best" ? null : tv.channel } },
  }))
  return { sections: [{ id: "channel", title: "Channels", items }] }
}

// ---------- the Deep Space Network ----------

// Every spacecraft a dish talks to now, once, farthest first, each with its
// complex, its data rate and its light time; choosing one writes `dsn.follow`
// (its code), which the drawing marks, and the one followed is ●.
function dsnSections(entry: Entry, input: NowInput): Found {
  const data = input.feed("dsn") as DsnData | undefined
  if (data === undefined) return { sections: [], waiting: "the Deep Space Network has not answered yet" }
  const saved = own(input.raw, "dsn").follow
  const follow = typeof saved === "string" ? saved.toLowerCase() : undefined
  const crafts = new Map<string, { name: string; site: string; light?: number; rate?: number; isDown: boolean }>()
  for (const site of data.sites) {
    for (const dish of site.dishes) {
      for (const link of dish.links) {
        const code = link.code.toLowerCase()
        const known = crafts.get(code)
        const light = link.lightSeconds ?? known?.light
        const rate = Math.max(link.rate ?? 0, known?.rate ?? 0)
        const place = known === undefined || known.site.split(", ").includes(site.place) ? site.place : `${known.site}, ${site.place}`
        crafts.set(code, { name: link.name, site: known === undefined ? site.place : place, ...(light === undefined ? {} : { light }), ...(rate > 0 ? { rate } : {}), isDown: link.down || known?.isDown === true })
      }
    }
  }
  const items = [...crafts]
    .sort((a, b) => (b[1].light ?? 0) - (a[1].light ?? 0))
    .map(([code, craft]) => ({
      id: `craft:${code}`,
      label: craft.name,
      note: [craft.site, craft.isDown ? (craft.rate === undefined ? "carrier" : rateText(craft.rate)) : "uplink", craft.light === undefined ? undefined : `${lightText(craft.light)} away`].filter(each => each !== undefined && each !== "").join(" · "),
      ...(code === follow ? { isShown: true as const } : {}),
      applies: entry.id,
      writes: code === follow ? {} : { dsn: { follow: code } },
    }))
  return { sections: [{ id: "craft", title: "In contact", note: `${items.length} spacecraft`, items, ...(items.length === 0 ? { why: data.ok ? "no dish is talking to a spacecraft now" : "the feed did not load" } : {}) }] }
}

// ---------- sports ----------

// Each game the scoreboard and its ticker show, as its two teams: choosing
// one follows that team's real game (`live.<sport>`), the followed one ●.
// Without a followed team, the simulated game's two teams, where they are
// real ones.
function sportsSections(entry: Entry, sport: Sport, input: NowInput): Found {
  const live = input.settings.live[sport]
  const pick = input.settings.teams[sport]
  const applies = entry.id
  if (entry.scoreboard === undefined) return { sections: [] }
  const followItem = (section: string, abbr: string, note: string, group?: string): NowItem => ({
    id: `${section}:${group === undefined ? "" : `${group}:`}${abbr}`,
    label: `Follow ${abbr}`,
    note,
    ...(live?.toLowerCase() === abbr.toLowerCase() ? { isShown: true as const } : {}),
    applies,
    writes: live?.toLowerCase() === abbr.toLowerCase() ? {} : { live: { [sport]: abbr } },
    ...(group === undefined ? {} : { group }),
  })
  if (live === undefined || input.follow === undefined || input.follow.sport !== sport) {
    const sides = [pick?.home, pick?.away].filter((abbr, index, all): abbr is string => abbr !== undefined && abbr.toLowerCase() !== RANDOM && all.indexOf(abbr) === index)
    return { sections: [{ id: "field", title: "On the field", note: "the simulated game", items: sides.map(abbr => followItem("field", abbr, "its real game: live now, else its latest final")), ...(sides.length === 0 ? { why: "neither side is a real team" } : {}) }] }
  }
  const { league, board, next, today } = input.follow
  // A team outside the chosen sides would be looked for in the sport's own
  // league; one from another league (a soccer cup tie) cannot be followed.
  const sideOf = (abbr: string): "home" | "away" | undefined => (pick?.home?.toLowerCase() === abbr.toLowerCase() ? "home" : pick?.away?.toLowerCase() === abbr.toLowerCase() ? "away" : undefined)
  const followable = (abbr: string): boolean => abbr.toLowerCase() === live.toLowerCase() || leagueOf(sport, pick, sideOf(abbr)).id === league.id
  let left = 0
  const gameItems = (section: string, game: Board): NowItem[] =>
    [game.away.abbr, game.home.abbr].flatMap(abbr => {
      if (followable(abbr)) return [followItem(section, abbr, gameLine(game), game.id)]
      left++
      return []
    })
  const sections: NowSection[] = []
  if (board !== undefined) sections.push({ id: "board", title: board.state === "pre" ? "Next game" : board.state === "in" ? "In play" : "Last game", note: gameLine(board), items: gameItems("board", board) })
  if (next !== undefined && next.id !== board?.id) sections.push({ id: "next", title: "Next game", note: gameLine(next), items: gameItems("next", next) })
  const others = (today ?? []).filter(game => game.id !== board?.id && game.id !== next?.id)
  if (others.length > 0) {
    const items = others.flatMap(game => gameItems("today", game))
    sections.push({ id: "today", title: `Today in the ${league.name}`, items, ...(left > 0 ? { why: `${left} team${left === 1 ? "" : "s"} from outside the chosen sides' league left out` } : {}) })
  }
  if (sections.length === 0) sections.push({ id: "board", title: "Following", items: [followItem("board", live, input.follow.isNone === true ? "no recent game" : "waiting for ESPN")] })
  return { sections }
}

// A game in a line: "LAR @ SF · SUN 1:25 PM" before it, else the score.
const gameLine = (board: Board): string =>
  board.state === "pre" ? `${board.away.abbr} @ ${board.home.abbr} · ${board.detail}` : `${board.away.abbr} ${board.away.score} @ ${board.home.abbr} ${board.home.score} · ${board.detail}`

// ---------- Grandmasters ----------

// A pair's games, every one between them, newest first, then the engine's
// (hooks/grandmasters.ts gmNow). Enter replays one: it writes
// `grandmasters.<pair>` and shows the scene of this style that plays it, the
// pair's own for a real game and its engine one for an engine game. The first
// item goes back to every game in turn. The game on show is ●, and each item's
// `find` holds its year, event, round, opening, speed and players, so a
// menu's search narrows the list.
function grandmastersSections(entry: Entry, input: NowInput): Found {
  const gm = input.grandmasters
  if (gm === undefined) return { sections: [], waiting: "the pair's games have not been read yet" }
  const choose = (id: string | undefined): NowWrites => (id === gm.chosen ? {} : { grandmasters: { [gm.pair]: id ?? null } })
  const where = gm.chosen === undefined && gm.turn !== undefined ? `game ${gm.turn.index + 1} of ${gm.turn.count} now` : "the famous ones first, then the newest"
  const items: NowItem[] = [{ id: "game:turn", label: "Every game in turn", note: where, applies: entry.id, writes: choose(undefined), find: "every game in turn all" }]
  for (const game of gm.games) {
    const applies = gm.scenes[game.kind]
    if (applies === undefined) continue
    items.push({ id: `game:${game.id}`, label: game.label, note: game.note, ...(game.id === gm.shown ? { isShown: true as const } : {}), applies, writes: choose(game.id), find: game.find })
  }
  return { sections: [{ id: "game", title: gm.title, note: `${gm.games.length} games`, items }] }
}
