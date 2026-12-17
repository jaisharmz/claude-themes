// Live scenes fed from the network, one entry each. A scene whose catalog
// entry says `live: "<kind>"` is drawn by the feed of that kind: the runtime
// loads it while the scene is on show (and only then), again when the feed's
// `every` says, or at once when the settings it reads or the place change, and
// draws it again only when the drawing changes. A new kind is one import and
// one entry in FEEDS, its module a loader that takes the runtime's `get` and a
// pure renderer, as hooks/kalshi.ts is. For example:
//
//   import { loadWeather, refreshDelay, renderWeather, windowOf } from "./weather"
//   const weather = feed<Weather>({
//     kind: "weather",              // the catalog's live value
//     settings: "weather",          // its object in .themes-settings.json, if any
//     usesPlace: true,              // loads again when the place moves
//     every: (data, now) => refreshDelay(data, now),
//     load: (get, { place, now }) => loadWeather(get, place, now),
//     render: (data, { look, base }) => renderWeather(data, look, base),
//     window: data => windowOf(data),
//   })
//   export const FEEDS: readonly Feed[] = [kalshi, weather]

import { ENTRIES, FIELDS, VARIANTS } from "./catalog"
import type { Entry } from "./catalog"
import { alsoEvents, browseKalshi, loadAlso, loadKalshi, queueOf, renderKalshi, turnEvents, turnSlot } from "./kalshi"
import type { KalshiBrowse, KalshiData, KalshiFieldTemplate, KalshiFormat, KalshiTurnSlot } from "./kalshi"
import { DSN_EVERY_MS, loadDsn, renderDsn } from "./dsn"
import type { DsnData } from "./dsn"
import { LICHESS_REFRESH_MS, LICHESS_TV_CHANNELS, lichessKey, loadLichess, renderLichess } from "./lichess"
import type { LichessChannel, LichessData } from "./lichess"
import { sportOf, swapTeams } from "./teams"
import { loadWeather, pickVariant, refreshDelay } from "./weather"
import type { Weather, WeatherBase } from "./weather"
import type { Team } from "./teams"
import { AIR_FEEDS } from "./air-feeds"
import { HOLIDAY_FEEDS } from "./holiday-feed"
import { NET_EVERY_MS, loadNet, renderNet } from "./net"
import type { NetData, NetGet } from "./net"
import { SATELLITES_EVERY_MS, loadSatellites, renderSatellites, satellitesKey } from "./satellites"
import type { SatelliteData } from "./satellites"
import { EARTH_FEEDS } from "./earth-feeds"
import { FINDMY_FEED } from "./findmy-feed"

export type Get = (url: string) => Promise<string>
export type FeedLook = "system" | "light" | "dark"
// The mod's own files in the settings folder, by name (".themes-net.json"),
// read and written whole.
export type SharedFiles = { read: (name: string) => Promise<string | undefined>; write: (name: string, text: string) => Promise<void> }

// What a feed is handed each time it loads or draws.
export type FeedContext = {
  now: number
  // the look in the settings: "system" means follow the computer, so a
  // drawing for it should answer prefers-color-scheme
  look: FeedLook
  // where the operator is (`.themes-location`, HOME_PLACE in hooks/runtime.ts until set)
  place: { lat: number; lon: number }
  // the feed's own object in .themes-settings.json (its `settings` key), {} when absent
  settings: Readonly<Record<string, unknown>>
  // the scene being drawn, and its own prebuilt SVG when it has a file, for a
  // feed that draws into the operator's own scenes
  entry: Entry
  base?: string
  // a file in scenes/, read once and kept
  file: (name: string) => Promise<string>
  // a real team's colors from ESPN's list for the sport, by abbreviation or
  // name; undefined until the list is cached (it is then fetched, and the
  // scene drawn again)
  team: (sport: string, code: string | undefined, name: string | undefined) => Team | undefined
  // at a load, what the last load got for the same settings, if anything
  previous?: unknown
  // the settings folder's own files, for a feed that keeps something across
  // sessions (the Network scene's history and test budget, hooks/net.ts)
  shared?: SharedFiles
}

export type Feed<Data = unknown> = {
  // the catalog's `live` value it draws
  kind: string
  // the key of its object in .themes-settings.json; a change there loads again at once
  settings?: string
  // loads again at once when the place changes
  usesPlace?: boolean
  // how long until the next load, in ms, from what this load got
  every: number | ((data: Data, now: number) => number)
  // false keeps the last good drawing and tries again in two minutes
  isOk?: (data: Data) => boolean
  load: (get: Get, context: FeedContext) => Promise<Data>
  // one whole SVG; called again when the data, the look or the teams change
  render: (data: Data, context: FeedContext) => string | Promise<string>
  // optional: what the drawing shows, for a drawing that depends on the moment
  // it is drawn (a game replayed from where it stands). The scene's name then
  // carries a hash of this instead of the drawing, and the drawing is made
  // when the app draws it, with `now` then.
  key?: (data: Data, context: FeedContext) => string
  // optional: the window the scene asks for now; absent or undefined, the
  // look's (a two-way scene) or the scene's own
  window?: (data: Data, context: FeedContext) => "light" | "dark" | undefined
}

// One feed's entry, typed for its own data.
export const feed = <Data>(entry: Feed<Data>): Feed => entry as unknown as Feed

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined)
const FORMATS: readonly KalshiFormat[] = ["chart", "board", "ticker", "field"]
const formatOf = (settings: Readonly<Record<string, unknown>>): KalshiFormat => FORMATS.find(each => each === settings.format) ?? "chart"

type Turn = { category?: string; query?: string; games?: true }
const turnOf = (value: unknown): Turn | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const category = text(raw.category)
  const query = text(raw.query)
  return { ...(category === undefined ? {} : { category }), ...(query === undefined ? {} : { query }), ...(raw.games === true ? { games: true as const } : {}) }
}
// Markets in turn when the settings ask for a turn, and when they choose no
// market at all: then every category's, a different market every few minutes.
export const turnFor = (settings: Readonly<Record<string, unknown>>): Turn | undefined =>
  turnOf(settings.turn) ?? (text(settings.event) === undefined && text(settings.market) === undefined ? {} : undefined)
// The format drawn: a field needs a game, so a turn through other markets
// draws them as charts.
export function formatFor(settings: Readonly<Record<string, unknown>>): KalshiFormat {
  const format = formatOf(settings)
  const turn = turnFor(settings)
  return format === "field" && turn !== undefined && !(turn.games === true && turn.query === undefined) ? "chart" : format
}

// Each turn's order and what its browse found, looked up every half hour,
// so the order holds while it runs. The list beside a chosen market reads
// the turn through every category. Every search typed is a turn of its own,
// so only the most recently used are kept, or a long session's searches
// would pile up for as long as it runs.
type Held = { events: string[]; found: KalshiBrowse; at: number }
export const TURNS_HELD = 32
const turns = new Map<string, Held>()
async function turnOrder(get: Get, turn: Turn, now: number): Promise<Held> {
  const key = JSON.stringify(turn)
  let held = turns.get(key)
  if (held === undefined || held.events.length === 0 || now - held.at > 30 * 60_000) {
    const found = await browseKalshi(get, { limit: 40, now, ...turn })
    held = { events: turnEvents(found, turn), found, at: now }
  }
  // Used now: to the back of the line, and the oldest past the cap go.
  turns.delete(key)
  turns.set(key, held)
  for (const oldest of turns.keys()) {
    if (turns.size <= TURNS_HELD) break
    turns.delete(oldest)
  }
  return held
}
// How many turns are held, for a test.
export const heldTurns = (): number => turns.size
// The most other markets a drawing lists; each gutter shows as many as fit.
const ALSO_MOST = 6

// A load's data with the other markets to list, priced now, and where the
// turn stands when it goes through more than one, with the whole turn in
// order (no request: the browse's prices, the list's where it has them).
async function withAlso(get: Get, data: KalshiData, held: Held, events: readonly string[], slot?: KalshiTurnSlot): Promise<KalshiData> {
  const also = await loadAlso(get, held.found, events)
  const priced = new Map(also.also.map(row => [row.event, row] as const))
  const queue = slot === undefined ? undefined : queueOf(held.found, held.events).map(row => priced.get(row.event) ?? row)
  return { ...data, ...(slot === undefined ? {} : { turn: slot }), also: also.also, ...(queue === undefined ? {} : { queue }), requests: data.requests + also.requests }
}

const kalshi = feed<KalshiData>({
  kind: "kalshi",
  settings: "kalshi",
  // in a turn, again just after the next market takes over
  every: (data, now) => (data.turn === undefined ? 60_000 : Math.min(60_000, Math.max(1_000, data.turn.endMs - now + 1_500))),
  isOk: data => data.ok,
  load: async (get, { settings, now, previous }) => {
    const event = text(settings.event)
    const market = text(settings.market)
    const turn = turnFor(settings)
    const format = formatFor(settings)
    if (turn !== undefined) {
      const held = await turnOrder(get, turn, now)
      const slot = turnSlot(now, held.events.length)
      const at = held.events[slot.index]
      if (at === undefined) return { ok: false, fetchedAt: now, title: "Kalshi", outcomes: [], requests: held.found.requests, problems: held.found.problems.length > 0 ? held.found.problems : ["no open markets found"] }
      const data = await loadKalshi(get, { format, event: at }, now)
      // The countdown is timed from this market's first drawing, so the
      // drawing stays the same until the market or a price changes.
      const before = (previous as KalshiData | undefined)?.turn
      const since = before?.since !== undefined && before.startMs === slot.startMs && before.index === slot.index && before.count === slot.count ? before.since : now
      return withAlso(get, data, held, alsoEvents(held.events, at, ALSO_MOST, slot), held.events.length > 1 ? { ...slot, since } : undefined)
    }
    const data = await loadKalshi(get, { format, ...(event === undefined ? {} : { event }), ...(market === undefined ? {} : { market }) }, now)
    // Beside a chosen market, the most active of every category.
    const held = await turnOrder(get, {}, now)
    return withAlso(get, data, held, alsoEvents(held.events, data.event, ALSO_MOST))
  },
  // The field is the sport scene's own, wearing the game's real teams.
  render: async (data, context) => {
    const format = formatFor(context.settings)
    const game = data.game
    const sport = game?.sport === undefined ? undefined : sportOf(game.sport)
    const field = format === "field" && sport !== undefined ? FIELDS[sport] : undefined
    let template: KalshiFieldTemplate | undefined
    if (field !== undefined && sport !== undefined && game !== undefined) {
      const scene = ENTRIES.find(entry => entry.id === sport)
      const own = scene?.teams
      const box = (field as { scoreboard?: KalshiFieldTemplate["scoreboard"] }).scoreboard ?? scene?.scoreboard
      const raw = await context.file(field.file)
      const svg = own === undefined ? raw : swapTeams(raw, own, context.team(sport, game.home.code, game.home.name), context.team(sport, game.away.code, game.away.name))
      template = { svg, geometry: field.geometry, ...(box === undefined ? {} : { scoreboard: box }) }
    }
    return renderKalshi(data, format, context.look, template)
  },
})

// NASA's Deep Space Network: which dish talks to which spacecraft now. A
// failed load keeps the last good drawing; the first one draws the still.
// The settings' `dsn.follow` (a spacecraft's code) is marked on the ladder.
const dsn = feed<DsnData>({
  kind: "dsn",
  settings: "dsn",
  every: DSN_EVERY_MS,
  isOk: data => data.ok,
  load: (get, { now, previous }) => loadDsn(get, { now, ...((previous as DsnData | undefined)?.config === undefined ? {} : { config: (previous as DsnData).config }) }),
  render: (data, { look, now, settings }) => renderDsn(data, look, now, typeof settings.follow === "string" ? settings.follow : undefined),
})

// The top game on Lichess TV, replayed about one load behind at the pace it
// was played; each load carries on from the last, so `previous` is required,
// and the drawing puts the replay at the moment the app draws it. The
// settings' `lichess.channel` picks the TV channel; absent, the top-rated one.
export const lichessChannelOf = (settings: Readonly<Record<string, unknown>>): LichessChannel => LICHESS_TV_CHANNELS.find(each => each === settings.channel) ?? "best"
const lichess = feed<LichessData>({
  kind: "lichess",
  settings: "lichess",
  every: LICHESS_REFRESH_MS,
  load: (get, { now, previous, settings }) => loadLichess(get, { now, channel: lichessChannelOf(settings), ...(previous === undefined ? {} : { previous: previous as LichessData }) }),
  key: (data, { look }) => lichessKey(data, look),
  render: (data, { look, now }) => renderLichess(data, look, now),
})

// Snow pines in the weather outside: each live entry draws its own prebuilt
// variant for the weather now (the plain Snow pines scene when the weather is
// unknown or stale). One reading serves all three.
const BASES: readonly WeatherBase[] = ["classic", "christmas", "cabin"]
const weather = feed<Weather>({
  kind: "weather",
  usesPlace: true,
  every: (data, now) => refreshDelay(data, now),
  isOk: data => data.ok,
  load: (get, { place, now }) => loadWeather(get, place, now),
  render: async (data, { entry, now, file }) => {
    const base = BASES.find(each => entry.id === `weather-${each}`) ?? "classic"
    const id = pickVariant(data, base, now)
    const name = VARIANTS[id]?.file ?? ENTRIES.find(each => each.id === id)?.file
    if (name === undefined || name === "") throw new Error(`no scene for the weather: ${id}`)
    return file(name)
  },
})

// The person's own line (hooks/net.ts): the timing of every fetch above, and
// a light speed test while the scene is on show. The runtime's getter takes a
// POST body too, which the upload under "full" uses.
const net = feed<NetData>({
  kind: "net",
  settings: "net",
  every: NET_EVERY_MS,
  isOk: data => data.ok,
  load: (get, context) => loadNet(get as NetGet, context),
  render: (data, { look, now }) => renderNet(data, look, now),
})

// Satellites over the place now (hooks/satellites.ts): CelesTrak's elements,
// each group fetched at most every two hours and kept in .themes-satellites.json,
// moved by SGP4 to each drawing's moment. It serves the Satellites chart, and
// the Constellations and Planets charts while `sky.satellites` is on (the
// runtime's needOf). A new drawing each load, from where they are then.
const satellites = feed<SatelliteData>({
  kind: "satellites",
  settings: "sky",
  every: SATELLITES_EVERY_MS,
  isOk: data => data.ok,
  load: (get, context) => loadSatellites(get, context),
  key: (data, { look, place, settings }) => satellitesKey(data, look, place, settings),
  render: (data, context) => renderSatellites(data, context),
})

// Air traffic: four views of live flights, one feed each (hooks/air-feeds.ts).
// Find My (hooks/findmy-feed.ts) reads only the Themes Mac app's file in the settings folder; nothing is fetched.
export const FEEDS: readonly Feed[] = [kalshi, dsn, lichess, weather, ...AIR_FEEDS, net, satellites, ...EARTH_FEEDS, ...HOLIDAY_FEEDS, FINDMY_FEED]
