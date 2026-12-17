import type { EngineInterface, JsonValue, Register } from "claude-code"

import { AIR_DATA_FILE, AIR_IDS, airSettingsOf, airWorldOf, areaAirportOf, airportOf, airportsNear, defaultTower, loadedWorld } from "./air"
import type { Airport } from "./air"
import { PLACES_FILE, RECENT_MOST, areaSettingOf, countryNamed, findArea, loadedPlaces, placesOf, plain, recentOf } from "./air-area"
import type { City, Places } from "./air-area"
import { ENTRIES } from "./catalog"
import type { Entry, Option } from "./catalog"
import { chessChoiceOf, isChessPick } from "./boards"
import { TURN, drawingsOf, fitsLook, formOf, formsOf, savedValues, sceneOfDrawing, sceneWithOptions, storeOf } from "./forms"
import { EARTH_IDS } from "./earth"
import { WIKIS } from "./earth-wiki"
import { FINDMY_ID, findMySettingsOf } from "./findmy"
import { gameCommand, gameHint } from "./game"
import { KALSHI_CATEGORIES, KALSHI_TURN_MS, rankOutcomes } from "./kalshi"
import type { KalshiBrowse } from "./kalshi"
import { LICHESS_TV_CHANNELS } from "./lichess"
import { NET_MODES, modeOf as netModeOf } from "./net"
import type { NetMode } from "./net"
import { CHANNEL_NAMES, chooseNow } from "./now"
import type { NowFile, NowItem } from "./now"
import {
  HOME_PLACE,
  OFF,
  browse as browseMarkets,
  busyDots,
  cachedGroups,
  cachedTeams,
  canShow,
  choose,
  entryOf,
  feedData,
  isFetching,
  teamsFailure,
  isGameData,
  isKalshi,
  listed,
  looksOf,
  nowFile,
  nowPath,
  randomOf,
  saveSettings,
  savePlace,
  sharedDir,
  state,
  storedPlace,
  teamsOf,
} from "./runtime"
import type { Place } from "./runtime"
import { backdropGame, playBackdrop } from "./play"
import { SATELLITE_MODES, STRIP_PRESETS, STRIP_TITLES, WITHINS, calloutsOf, lengthOf, nextStripPreset, skySettingsOf, stripOf, stripPresetOf, stripRange } from "./settings"
import type { Format, KalshiTurn, Length, Look, SatelliteMode, Show, TeamPick, Within } from "./settings"
import { playableOf } from "./play-table"
import { LEAGUES, RANDOM, SPORT_NAMES, isReplay, leagueGroups, leagueOf, sportOf } from "./teams"
import type { League, Sport, Team } from "./teams"

// The picker, as columns side by side, the way a column view in Finder reads
// (src/MENU-DESIGN.md): Show | Type | the type's own columns | Busy | Scene.
// Show picks the kind of scene (Events, Live, Replays, Playable, from the tags
// the build writes) and holds Look and Shuffle as rows; Type lists only the
// types of that kind; Busy, after the type, narrows only its scenes. Sports go
// Sport | Game, where Game switches between the simulated game, a saved team's
// real game and the replay, and g flips the sport on show between simulated
// and real as /themes game does; Air traffic goes View | Plane, or View |
// Tower for the tower. pick's Themes shelf shows the same columns
// (tests/fixtures/menu-parity.ts). The picker opens on the scene on show,
// focused on its last column; "/" opens Find over the whole catalog.
// Left and right move between columns, up and down change the focused one's
// choice and the columns to its right follow, Enter applies the scene, and
// each column keeps its choice when you move away and back. A press does the
// same with the pointer: it chooses, and in the last column it applies. Every
// list column ends with a Random choice.
//
// What the scene on show displays that a person may pick (hooks/now.ts,
// .themes-now.json: Kalshi's markets, the planes an Air traffic view names,
// the day's games, a Grandmasters pair's games, the satellites overhead, Live
// Earth's repositories, quakes, ships, trains and launches, Find My's people)
// joins the end of the column of that scene that chooses such a thing, ● the
// one on show; Lichess TV gets a Channel column. pick's Themes shelf and the
// Themes app list the same rows.
//
// A type whose scenes come in two or more styles (Christmas: Painted, Pixel,
// ASCII, Live weather) gets a Style column before Busy, as Grandmasters has.
// Show also holds Holidays and Place: the holiday near now in place of the
// choice, and where the live scenes are drawn for (.themes-location).
//
// Moving never changes the show: landing on a kind, a type or a busy level
// writes it to the settings at once, since they only filter the lists; the
// look, a game, teams, markets, places, the sports' settings and the scene
// are written when applied, with Enter or a press, so arrowing past a
// Follow row never follows that team.
//
// Inside a type the look drops no row: a scene, style, busy level, pair, view
// or game it hides is listed dimmed with the window it is drawn for, and
// Enter on such a scene sets the look to All (showScene). Every list starts
// with its All: All, in turn in a View column, All channels for Lichess TV,
// Everyone for Find My, Every game in turn for the chess scenes that play
// several, All in contact for the Deep Space Network, Scene's own for a team.
// An open picker reads the files again every second (watchPicker), so what
// another menu writes shows here without a key.
export const PICKER = "themes-picker"

type Item = {
  key: string
  label: string
  // how many scenes the row leaves, drawn after its label
  count?: number
  note?: string
  swatch?: string
  // the setting in force
  isCurrent?: boolean
  // what landing on it writes at once
  select?: () => unknown
  // what Enter does when this is the last column's choice, or a press on it there
  enter?: () => unknown
  // a typing row in a setting column (isSetting): a press on it opens the field, as Enter does
  opensField?: boolean
  // listed though nothing of it shows at this look: drawn dimmed, its note says why
  dim?: boolean
  // on the place of the scene the menu opens on (placeOn)
  holds?: boolean
}

// A column's text: typed to filter a list, to search, to give a place, or
// to give a plane's callsign or an airport's code; "words" narrow the rows of
// what is on screen (a pair's games, the satellites overhead), "area" names
// an airport, a city or a country, and "city" a place by its city.
type TextKind = "filter" | "search" | "place" | "find" | "callsign" | "code" | "words" | "area" | "city"
// submit: what Enter in the column's field does with the words typed.
// isSetting: a column of choices that are settings of their own though a
// column follows it (Air traffic's Airport and Area, before Plane): Enter
// there applies the row chosen there, not the last column's.
type Column = { id: string; title: string; items: Item[]; text?: TextKind; message?: string; submit?: (text: string) => unknown; isSetting?: boolean }

// Each column's choice by its id (an id names its context too, as a side's
// team column does), the focused column, whether its field has the keys, what
// was typed in each, and the last post taken in from the Client.
const cursor = new Map<string, string>()
const typed = new Map<string, string>()
let focus = 0
let inField = false
let seq = 0
let notice: string | undefined
// Find's column is open in place of the others.
let finding = false
// The scene placeOn puts the highlights on, while it runs.
let target: string | undefined
const targetId = (): string | undefined => target ?? sceneOfDrawing(state.applied)
// The kind the columns show now, for the top line and for Enter under Playable.
let showNow: Show = ""
// Teams chosen in this picker and not yet applied, by sport and side.
const pending = new Map<string, { abbr: string; league: string }>()
const pendingKey = (sport: Sport, side: "home" | "away") => `${sport}|${side}`

const LOOK_NAMES: Readonly<Record<Look, string>> = { all: "All", system: "System", light: "Light", dark: "Dark" }
// The first column's kinds: each a tag src/build.mjs writes, "" for all.
const SHOW_ORDER: readonly Show[] = ["", "event", "live", "replay", "playable"]
const SHOW_NAMES: Readonly<Record<Show, string>> = { "": "All", event: "Events", live: "Live", replay: "Replays", playable: "Playable" }
const SHOW_NOTES: Readonly<Record<Show, string>> = { "": "every scene", event: "sports and chess", live: "drawn from the world as it is now", replay: "real games, played again", playable: "games you can play yourself" }
const showKey = (show: Show): string => `show-${show === "" ? "all" : show}`
const hasShow = (entry: Entry, show: Show): boolean => show === "" || entry.tags.includes(show)
const typeColumnId = (show: Show): string => `type-${show === "" ? "all" : show}`
const SPORT_ORDER: readonly Sport[] = ["football", "soccer", "basketball", "baseball"]
// The Appearance column's order: All first, as in every column.
const LOOK_ORDER: readonly Look[] = ["all", "system", "light", "dark"]
const BUSY_NAMES = ["every scene, at any busy level", "barely moves", "calm", "lively", "busy", "always something happening"]
const FORMAT_NOTES: Readonly<Record<Format, string>> = { chart: "the price over time", board: "every outcome and its price", ticker: "prices running past", field: "the game on its field" }
const EVERY = [0, 5, 15, 30, 60, 180]
const WITHIN_NAMES: Readonly<Record<Within, string>> = { type: "This type", look: "Anything in this look", all: "Anything at all" }
const THEMES: readonly string[] = [...new Set(ENTRIES.map(entry => entry.theme))]

const byOf = (theme: string): string => {
  const by = ENTRIES.find(entry => entry.theme === theme)?.by ?? "you"
  return by === "you" ? "yours" : `by ${by}`
}

function redraw($: EngineInterface): void {
  $.ui.invalidate("ui.render")
}

// Applies a scene and closes; under Playable a game's scene opens its play
// pane too.
async function finish($: EngineInterface, choice: string): Promise<void> {
  await showScene($, choice)
  await $.ui.close({ id: PICKER })
  // the drawing on show: a scene with options plays its form's game
  if (showNow === "playable" && playableOf(state.applied ?? choice) !== undefined) await playBackdrop($)
}

const random = (label = "Random"): Pick<Item, "label" | "note"> => ({ label, note: "a one-off pick" })

// Why a type or sport with nothing at this look is dimmed: the one window
// each of its scenes is drawn for.
function onlyIn(entries: readonly Entry[]): string {
  const looks = new Set(entries.map(entry => (looksOf(entry).length === 1 ? looksOf(entry)[0] : "both")))
  return looks.has("light") && !looks.has("dark") ? "light only" : looks.has("dark") && !looks.has("light") ? "dark only" : "light or dark only"
}

// Applies a scene. One the look hides (a dimmed row) sets the look to All,
// where it is listed, as the menus' Enter does; landing on it writes no look.
async function showScene($: EngineInterface, choice: string): Promise<void> {
  const entry = entryOf(choice)
  if (entry !== undefined && !canShow(entry, state.settings.look)) await saveSettings($, { look: "all" })
  await choose($, choice)
}

// How often "All, in turn" moves on: the shuffle's own pace, else 15 minutes.
const turnEvery = (settings: { shuffle: { every: number } }): number => (settings.shuffle.every > 0 ? settings.shuffle.every : 15)

// A one-off random scene from a pool, applied; a scene with options in one
// of its drawings that show at the look (a form's id), as the shuffle picks,
// so Random reaches every one (hooks/forms.ts).
const randomScene = ($: EngineInterface, pool: readonly Entry[]) => async () => {
  const pick = randomOf(pool)
  if (pick === undefined) return
  const scene = sceneWithOptions(pick.id)
  const drawings = scene === undefined ? [] : drawingsOf(scene).filter(each => fitsLook(each.entry, state.settings.look))
  await finish($, randomOf(drawings)?.entry.id ?? pick.id)
}

// ---------- on screen now ----------

// What the scene on show displays, from .themes-now.json (the session an app
// draws writes it), else worked out here from what this session holds; read
// when the picker opens and after each key.
let nowHeld: NowFile | undefined
async function readNow($: EngineInterface): Promise<void> {
  let file: NowFile | undefined
  try {
    const parsed: unknown = JSON.parse(await $.fs.read(await nowPath($)))
    if (isObject(parsed) && parsed.scene === state.applied && Array.isArray(parsed.sections)) file = parsed as unknown as NowFile
  } catch {
    file = undefined
  }
  nowHeld = file ?? (await nowFile($).catch(() => undefined))
}

// The rows of these sections for a column of `scene`, when it is the one on
// show: last in the column, each the item's label with its section and note,
// ● the one on show. Moving onto one writes nothing; Enter writes the item's
// settings and shows its scene. One the column holds already (skip) is left
// out, and a label two sections share is listed once.
// `as`: the scene Enter shows in place of the item's own (a Plane column's view).
function nowRows($: EngineInterface, scene: string, ids: readonly string[], skip: (item: NowItem) => boolean = () => false, labelOf: (item: NowItem) => string = item => item.label, as?: string): Item[] {
  const now = nowHeld?.scene === scene && state.applied === scene ? nowHeld : undefined
  if (now === undefined) return []
  // A thing two sections name (a plane on a busy route is nearby too) is listed once, where it comes first.
  const seen = new Set<string>()
  return ids.flatMap(id =>
    now.sections
      .filter(section => section.id === id)
      .flatMap(section =>
        section.items
          .filter(item => !skip(item) && !seen.has(labelOf(item)) && seen.add(labelOf(item)) !== undefined)
          .map(item => ({ key: `now:${item.id}`, label: labelOf(item), note: [section.title, item.note].filter(each => each !== "").join(" · "), ...(item.isShown === true ? { isCurrent: true } : {}), enter: () => applyNow($, as === undefined ? item : { ...item, applies: as }) })),
      ),
  )
}
const nowItem = (key: string | undefined): NowItem | undefined =>
  key === undefined || !key.startsWith("now:") ? undefined : nowHeld?.sections.flatMap(section => section.items).find(item => `now:${item.id}` === key)
async function applyNow($: EngineInterface, item: NowItem): Promise<void> {
  await saveSettings($, chooseNow(item))
  await finish($, item.applies)
}
// What the On screen rows of a column of `scene` cannot show: its data not
// come yet, or what a section left out.
function nowMessage(scene: string, ids: readonly string[]): string | undefined {
  const now = nowHeld?.scene === scene && state.applied === scene ? nowHeld : undefined
  if (now === undefined) return undefined
  const said = [now.waiting, ...now.sections.filter(section => ids.includes(section.id)).map(section => section.why)].filter((each): each is string => each !== undefined)
  return said.length === 0 ? undefined : `On screen: ${said.join("; ")}.`
}

// ---------- Kalshi listings ----------

type Listing = { event: string; title: string; note?: string; isGame: boolean }
const browsed = new Map<string, { items?: Listing[]; error?: string }>()

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const when = (ms: number | undefined): string | undefined => {
  if (ms === undefined) return undefined
  const at = new Date(ms)
  const hours = at.getHours()
  return `${MONTHS[at.getMonth()]} ${at.getDate()} ${hours % 12 === 0 ? 12 : hours % 12}:${String(at.getMinutes()).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`
}

// What browseKalshi answers, as rows: today's games first, then the events.
export function listingsOf(found: KalshiBrowse): Listing[] {
  const games: Listing[] = found.games
    .filter(game => game.event !== undefined)
    .map(game => {
      const note = [game.league, /live|progress/.test(game.status ?? "") ? "live now" : when(game.startMs)].filter(Boolean).join(", ")
      return { event: game.event as string, title: game.title, ...(note === "" ? {} : { note }), isGame: true }
    })
  const events: Listing[] = found.categories.flatMap(category =>
    category.events.map(event => {
      const lead = rankOutcomes(event.outcomes)[0]
      const note = [lead === undefined ? undefined : `${event.outcomes.length > 1 ? `${lead.label} ` : ""}${Math.round(lead.price * 100)}%`, event.subtitle].filter(Boolean).join(", ")
      return { event: event.event, title: event.title, ...(note === "" ? {} : { note }), isGame: event.milestone !== undefined }
    }),
  )
  const seen = new Set<string>()
  return [...games, ...events].filter(item => !seen.has(item.event) && seen.add(item.event) !== undefined)
}

type How = KalshiTurn
const howKey = (how: How): string => JSON.stringify({ category: how.category, query: how.query, games: how.games })

function startBrowse($: EngineInterface, how: How): void {
  const key = howKey(how)
  if (browsed.has(key)) return
  browsed.set(key, {})
  void browseMarkets($, how)
    .then(found => browsed.set(key, { items: listingsOf(found) }))
    .catch((error: unknown) => browsed.set(key, { error: `Kalshi did not answer: ${String(error)}` }))
    .finally(() => redraw($))
}

// A column that needs a league's list asks for it; a list that failed waits
// out its backoff (runtime.ts's teamsOf) unless the person asks again.
function startTeams($: EngineInterface, league: League, isAsked = false): void {
  if (cachedTeams(league) !== undefined || isFetching(league)) return
  void teamsOf($, league, true, isAsked).finally(() => redraw($))
}

export function parsePlace(text: string): Place | undefined {
  const [lat, lon] = text.trim().split(/[\s,]+/).filter(Boolean).map(Number)
  return lat === undefined || lon === undefined || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 ? undefined : { lat, lon }
}

// ---------- the columns ----------

// The column's chosen item: the one the cursor left there, else the setting
// in force, else the first.
// A View column's "All, in turn" is an act, not a place, so it is never the
// first row's stand-in (the same in every menu).
function chosen(column: Column): Item | undefined {
  const key = cursor.get(column.id)
  return column.items.find(item => item.key === key) ?? column.items.find(item => item.isCurrent === true) ?? column.items.find(item => item.key !== "view-turn") ?? column.items[0]
}

function filtered(column: Column): Column {
  const text = column.text === "filter" ? (typed.get(column.id) ?? "").toLowerCase() : ""
  if (text === "") return column
  return { ...column, items: column.items.filter(item => item.key.endsWith("-random") || item.key.endsWith("-each") || item.key.endsWith("-own") || item.label.toLowerCase().includes(text)) }
}

// The sides' teams as this picker has them: chosen here, else in the settings.
function teamFor(sport: Sport, side: "home" | "away"): { abbr?: string; league: League } {
  const held = pending.get(pendingKey(sport, side))
  const pick = state.settings.teams[sport]
  if (held !== undefined) return { abbr: held.abbr, league: LEAGUES[sport].find(league => league.id === held.league) ?? leagueOf(sport, pick, side) }
  const abbr = pick?.[side]
  return { ...(abbr === undefined ? {} : { abbr }), league: leagueOf(sport, pick, side) }
}

// Writes both sides' teams chosen here, with their leagues.
async function commitTeams($: EngineInterface, sport: Sport): Promise<void> {
  const pick: TeamPick = {}
  for (const side of ["home", "away"] as const) {
    const held = pending.get(pendingKey(sport, side))
    if (held === undefined) continue
    pick[side] = held.abbr
    if (sport === "soccer") pick[side === "home" ? "homeLeague" : "awayLeague"] = held.league
    pending.delete(pendingKey(sport, side))
  }
  if (Object.keys(pick).length > 0) await saveSettings($, { teams: { [sport]: pick } })
}

// Applies a sport's scene with a team just chosen for a side.
const teamNow = ($: EngineInterface, sport: Sport, side: "home" | "away", abbr: string, league: League) => async () => {
  pending.set(pendingKey(sport, side), { abbr, league: league.id })
  await commitTeams($, sport)
  const scene = entryOf(sport)
  if (scene !== undefined && state.applied !== sport) await finish($, sport)
  else await $.ui.close({ id: PICKER })
}

const sideLabel = (side: "home" | "away") => (side === "home" ? "Home" : "Away")

// A sport's scene in the variant on show (football-classic to soccer-classic),
// else its plain one, as pick's shelf picks it (its board.mjs sportScene).
function sportScene(sport: Sport): string | undefined {
  const on = sportOf(state.applied ?? "")
  const variant = on === undefined ? "" : (state.applied ?? "").slice(on.length)
  return [`${sport}${variant}`, sport].find(id => entryOf(id) !== undefined) ?? ENTRIES.find(entry => sportOf(entry.id) === sport)?.id
}

// Enter on one of a sport's settings: it is written, and the sport shows
// unless one of its scenes is on show already (its replay stays the replay),
// since a setting of a scene not on show changes nothing on screen. The
// picker stays open, as it does for these settings.
async function showSport($: EngineInterface, sport: Sport): Promise<void> {
  const id = sportOf(state.applied ?? "") === sport ? undefined : sportScene(sport)
  if (id !== undefined) await showScene($, id)
  redraw($)
}
const LENGTH_NAMES: Readonly<Record<Length, string>> = { full: "Full game", highlights: "Highlights" }

// The sports: a Sport column, then one Game column right after it, which
// switches between the simulated game, a saved team's real game and the
// famous replay, and holds the sports' settings. Home and Away open the team
// chain to its right only when the person changes a team.
function sportsColumns($: EngineInterface, add: (column: Column) => Item | undefined, entries: readonly Entry[], theme: string, look: Look, show: Show): void {
  // Every sport of the type in this kind, each counted at this look; one with
  // nothing at it is dimmed and says why, and landing on it sets the look to All.
  const every = ENTRIES.filter(entry => entry.theme === theme && hasShow(entry, show))
  const sports = [...new Set(every.map(entry => sportOf(entry.id)).filter((sport): sport is Sport => sport !== undefined))]
  const dims = new Set(sports.filter(sport => look !== "all" && !entries.some(entry => sportOf(entry.id) === sport)))
  const sportItem = add({
    id: "sport",
    title: "Sport",
    items: [
      { key: "sport-all", label: "All sports", count: entries.length },
      ...sports.map(sport => ({
        key: `sport-${sport}`,
        label: SPORT_NAMES[sport],
        count: entries.filter(entry => sportOf(entry.id) === sport).length,
        isCurrent: sportOf(state.applied ?? "") === sport,
        ...(dims.has(sport) ? { dim: true, note: onlyIn(every.filter(entry => sportOf(entry.id) === sport)) } : {}),
      })),
      { key: "sport-random", ...random(), enter: randomScene($, entries) },
    ],
  })
  if (sportItem?.key === "sport-all") {
    const hidden = every.filter(entry => !entries.includes(entry))
    const row = (entry: Entry, dim: boolean): Item => ({ key: entry.id, label: entry.name, note: dim ? `${entry.blurb}, ${onlyIn([entry])}` : entry.blurb, isCurrent: state.applied === entry.id, ...(dim ? { dim } : {}), enter: () => finish($, entry.id) })
    add({
      id: "sport-all-scenes",
      title: "Scene",
      items: [...entries.map(entry => row(entry, false)), ...hidden.map(entry => row(entry, true)), { key: "scene-random", ...random(), enter: randomScene($, entries.length > 0 ? entries : hidden) }],
    })
    return
  }
  const sport = sports.find(each => sportItem?.key === `sport-${each}`)
  if (sport === undefined) return
  // A dimmed sport's games show as they would under All.
  gameColumns($, add, sport, dims.has(sport) ? "all" : look, show)
}

function gameColumns($: EngineInterface, add: (column: Column) => Item | undefined, sport: Sport, look: Look, show: Show): void {
  const scene = entryOf(sport)
  const replay = ENTRIES.find(entry => sportOf(entry.id) === sport && isReplay(entry.id))
  const live = state.settings.live[sport]
  const games: Item[] = []
  // A game the look hides is listed dimmed, with the window it is drawn for.
  const isSimDim = scene !== undefined && !canShow(scene, look)
  const simDim = isSimDim && scene !== undefined ? { dim: true as const } : {}
  const simNote = (note: string): string => (isSimDim && scene !== undefined ? `${note}, ${onlyIn([scene])}` : note)
  // Under Live only the real games: a saved team's game.
  if (scene !== undefined && show !== "live") {
    games.push({
      key: "game-sim",
      label: "Simulated",
      note: simNote("a whole game played out, again and again"),
      ...simDim,
      isCurrent: state.applied === scene.id && live === undefined,
      enter: async () => {
        await commitTeams($, sport)
        await saveSettings($, { live: { [sport]: undefined } })
        await finish($, scene.id)
      },
    })
  }
  // The Follow rows come from the saved teams, and never wait on ESPN.
  if (scene !== undefined && scene.scoreboard !== undefined && scene.teams !== undefined) {
    const seen = new Set<string>()
    for (const side of ["home", "away"] as const) {
      const abbr = teamFor(sport, side).abbr
      if (abbr === undefined || abbr === RANDOM || seen.has(abbr)) continue
      seen.add(abbr)
      games.push({
        key: `game-${side}`,
        label: `Follow ${abbr}`,
        note: simNote("its game live now, else its latest final"),
        ...simDim,
        isCurrent: state.applied === scene.id && live === abbr,
        enter: async () => {
          await commitTeams($, sport)
          await saveSettings($, { live: { [sport]: abbr } })
          await finish($, scene.id)
        },
      })
    }
  }
  if (replay !== undefined && show !== "live") {
    const dim = !canShow(replay, look)
    games.push({ key: "game-replay", label: `Replay: ${replay.name}`, note: dim ? `${replay.blurb}, ${onlyIn([replay])}` : replay.blurb, ...(dim ? { dim } : {}), isCurrent: state.applied === replay.id, enter: () => finish($, replay.id) })
  }
  const playable = games.slice()
  // Then the settings: each side's team, the length, the callouts over the
  // field and the strip's width.
  const settings: Item[] = []
  if (scene?.teams !== undefined) {
    for (const side of ["home", "away"] as const) {
      const abbr = teamFor(sport, side).abbr
      settings.push({ key: `game-team-${side}`, label: `${sideLabel(side)}: ${abbr === RANDOM ? "a new team each game" : (abbr ?? "the scene's own")}`, note: `the ${side} side's colors and name; → changes the team` })
    }
  }
  if (show !== "live" && playable.length > 0) {
    const isReplayOn = replay !== undefined && state.applied === replay.id
    const length = lengthOf(state.settings, isReplayOn)
    settings.push({
      key: "game-length",
      label: `Length: ${LENGTH_NAMES[length]}`,
      note: `Full game or Highlights, for ${isReplayOn ? "the replay" : "the simulated game"}; takes effect once the sports scenes read it`,
      enter: () => saveSettings($, { sports: { length: length === "full" ? "highlights" : "full" } }).then(() => showSport($, sport)),
    })
  }
  if (playable.length > 0 || show === "live") {
    const isOn = calloutsOf(state.settings)
    settings.push({ key: "game-callouts", label: `Callouts: ${isOn ? "on" : "off"}`, note: "TOUCHDOWN!, GOAL! and the like over the field", enter: () => saveSettings($, { callouts: !isOn }).then(() => showSport($, sport)) })
    // The strip the game plays in, right of the chat: each press steps to the
    // next width, Narrow again after Widest.
    const strip = stripOf(state.settings)
    const preset = stripPresetOf(strip)
    const following = nextStripPreset(strip)
    settings.push({
      key: "game-strip",
      label: `Strip width: ${preset === undefined ? stripRange(strip) : STRIP_TITLES[preset]}`,
      note: `${stripRange(strip)} of the window, next ${STRIP_TITLES[following]}`,
      enter: () => saveSettings($, { strip: STRIP_PRESETS[following] }).then(() => showSport($, sport)),
    })
  }
  // On screen, last: the teams of the games its scoreboard and ticker show
  // (and the day's other games) to follow, those the rows above lack.
  const sections = ["field", "board", "next", "today"]
  const onScreen = nowRows($, sport, sections, item => games.some(each => each.label === item.label))
  const said = nowMessage(sport, sections)
  const game = add({
    id: `game-${sport}`,
    title: "Game",
    items: [...games, ...settings, ...(playable.length > 1 ? [{ key: "game-random", ...random(), enter: async () => (await randomOf(playable.some(each => each.dim !== true) ? playable.filter(each => each.dim !== true) : playable)?.enter?.()) }] : []), ...onScreen],
    ...(playable.length > 0 ? (said === undefined ? {} : { message: said }) : { message: show === "live" ? "No team to follow yet: choose one under Home or Away." : "Nothing of this sport shows in this look." }),
  })
  if (game?.key === "game-team-home" || game?.key === "game-team-away") teamColumns($, add, sport, game.key === "game-team-home" ? "home" : "away")
}

// A side's team, by country and league for soccer, else by conference and
// division once ESPN's lists are in: landing on a team holds it here, and
// Enter writes both sides and shows the sport.
function teamColumns($: EngineInterface, add: (column: Column) => Item | undefined, sport: Sport, side: "home" | "away"): void {
  const now = teamFor(sport, side)
  const scope = `${sport}-${side}`
  // A random team from a set of teams, applied at once.
  const randomTeamOf = (teams: readonly Team[], league: League) => async () => {
    const team = randomOf(teams)
    if (team !== undefined) await teamNow($, sport, side, team.abbr, league)()
  }
  // The side's team taken out, so the scene's own shows, and the sport shown.
  const ownTeam = async () => {
    pending.delete(pendingKey(sport, side))
    await commitTeams($, sport)
    await saveSettings($, { teams: { [sport]: { [side]: undefined, ...(sport === "soccer" ? { [side === "home" ? "homeLeague" : "awayLeague"]: undefined } : {}) } } })
    if (state.applied !== sport && entryOf(sport) !== undefined) await finish($, sport)
    else await $.ui.close({ id: PICKER })
  }
  let league = now.league
  let teams: readonly Team[] | undefined
  if (sport === "soccer") {
    const groups = leagueGroups(sport)
    const countryItem = add({
      id: `country-${scope}`,
      title: "Country",
      items: [
        { key: "country-all", label: "All countries", note: `${LEAGUES.soccer.length} leagues` },
        ...groups.map(group => ({ key: `country-${group.name}`, label: group.name, isCurrent: group.leagues.some(each => each.id === now.league.id) })),
        { key: "country-random", ...random(), enter: async () => {
          const pickLeague = randomOf(LEAGUES.soccer)
          if (pickLeague === undefined) return
          const list = await teamsOf($, pickLeague, true)
          if (list !== undefined) await randomTeamOf(list, pickLeague)()
        } },
      ],
    })
    const group = countryItem?.key === "country-all" ? { name: "All", leagues: LEAGUES.soccer } : groups.find(each => countryItem?.key === `country-${each.name}`)
    if (group === undefined) return
    const leagueItem = add({
      id: `league-${scope}-${group.name}`,
      title: "League",
      items: [
        ...group.leagues.map(each => ({ key: `league-${each.id}`, label: each.name, isCurrent: each.id === now.league.id })),
        { key: "league-random", ...random(), enter: async () => {
          const pickLeague = randomOf(group.leagues)
          if (pickLeague === undefined) return
          const list = await teamsOf($, pickLeague, true)
          if (list !== undefined) await randomTeamOf(list, pickLeague)()
        } },
      ],
    })
    const picked = group.leagues.find(each => leagueItem?.key === `league-${each.id}`)
    if (picked === undefined) return
    league = picked
    teams = cachedTeams(league)
  } else {
    league = LEAGUES[sport][0] as League
    teams = cachedTeams(league)
    const groups = cachedGroups(league)
    if (teams !== undefined && groups !== undefined) {
      const home = teams.find(team => team.abbr === now.abbr)
      const conferenceItem = add({
        id: `conference-${scope}`,
        title: "Conference",
        items: [
          { key: "conference-all", label: `All of the ${league.name}`, note: `${teams.length} teams` },
          ...groups.map(group => ({ key: `conference-${group.short}`, label: group.short, note: group.name, isCurrent: group.divisions.some(division => division.teams.includes(home?.abbr ?? "")) })),
          { key: "conference-random", ...random(), enter: randomTeamOf(teams, league) },
        ],
      })
      const conference = groups.find(group => conferenceItem?.key === `conference-${group.short}`)
      if (conference === undefined && conferenceItem?.key !== "conference-all") return
      const inConference = conference === undefined ? teams : teams.filter(team => conference.divisions.some(division => division.teams.includes(team.abbr)))
      const divisionItem = conference === undefined ? { key: "division-all" } : add({
        id: `division-${scope}-${conference.short}`,
        title: "Division",
        items: [
          { key: "division-all", label: `All of the ${conference.short}`, note: `${inConference.length} teams` },
          ...conference.divisions.map(division => ({ key: `division-${division.name}`, label: division.name.replace(/^(American|National) League /, ""), isCurrent: division.teams.includes(home?.abbr ?? "") })),
          { key: "division-random", ...random(), enter: randomTeamOf(inConference, league) },
        ],
      })
      const division = conference?.divisions.find(each => divisionItem?.key === `division-${each.name}`)
      if (division === undefined && divisionItem?.key !== "division-all") return
      teams = division === undefined ? inConference : teams.filter(team => division.teams.includes(team.abbr))
    }
  }
  if (teams === undefined) {
    add({
      id: `team-${scope}-${league.id}`,
      title: "Team",
      items: isFetching(league) ? [] : [{ key: "team-retry", label: "Try again", enter: () => startTeams($, league, true) }],
      message: isFetching(league) ? `Loading the ${league.name} teams...` : `The ${league.name} teams did not load${teamsFailure(league) === undefined ? "" : `: ${teamsFailure(league)?.error}`}.`,
    })
    return
  }
  const list = teams
  add({
    id: `team-${scope}-${league.id}`,
    title: `${sideLabel(side)} team`,
    text: "filter",
    items: [
      // the team the scene was drawn with: no team saved for the side
      { key: "team-own", label: "Scene's own", note: "the colors and name the scene was drawn with", isCurrent: now.abbr === undefined, enter: ownTeam },
      ...list.map(team => ({
        key: `team-${team.abbr}`,
        label: `${team.abbr.padEnd(4)} ${team.name}`,
        swatch: team.color,
        isCurrent: team.abbr === now.abbr,
        select: () => pending.set(pendingKey(sport, side), { abbr: team.abbr, league: league.id }),
        enter: teamNow($, sport, side, team.abbr, league),
      })),
      { key: "team-random", ...random(), enter: randomTeamOf(list, league) },
      { key: "team-each", label: "A new team each game", isCurrent: now.abbr === RANDOM, enter: teamNow($, sport, side, RANDOM, league) },
    ],
  })
}

function kalshiColumns($: EngineInterface, add: (column: Column) => Item | undefined): void {
  const { event, market, turn } = state.settings.kalshi
  const search = typed.get("how") ?? ""
  const title = (feedData("kalshi") as { title?: string } | undefined)?.title
  const every = `a new one every ${KALSHI_TURN_MS / 60_000} minutes`
  // What the scene shows now, as hooks/feeds.ts reads the file: a turn wins
  // over a pinned market and is a search, else today's games, else one
  // category, else every category; with neither, every category in turn.
  const now = turn !== undefined
    ? (turn.query !== undefined ? "how-query" : turn.games === true ? "how-games" : turn.category !== undefined ? `how-${turn.category}` : "how-all")
    : event !== undefined || market !== undefined ? "how-pinned" : "how-all"
  // The search field heads the column, and what it finds shows to the right
  // as it is typed. Then the markets in turn: every category (the default),
  // today's games, each category, a saved search; and a pinned market last.
  const hows: Item[] = []
  // Search… opens the field; once words are typed, the markets they find show to the right
  hows.push(
    search === ""
      ? { key: "how-search", label: "Search…", note: "type words, then Enter: the markets that match, each to pick", opensField: true, enter: () => {
          focus = Math.max(0, columnsOf($).findIndex(column => column.id === "how"))
          inField = true
        } }
      : { key: "how-search", label: `Search "${search}"`, note: "the markets that match, to the right" },
  )
  hows.push({ key: "how-all", label: "All markets, in turn", note: `the most active of every category, ${every}`, isCurrent: now === "how-all" })
  hows.push({ key: "how-games", label: "Today's games, in turn", note: `the day's games on Kalshi, ${every}`, isCurrent: now === "how-games" })
  for (const category of KALSHI_CATEGORIES) hows.push({ key: `how-${category}`, label: category, note: `${category} markets, in turn`, isCurrent: now === `how-${category}` })
  if (turn?.query !== undefined) hows.push({ key: "how-query", label: `Search "${turn.query}", in turn`, note: `the markets that match, ${every}`, isCurrent: true })
  if (now === "how-pinned") hows.push({ key: "how-pinned", label: `Pinned: ${title ?? event ?? market}`, note: "one market, kept; a row above replaces it", isCurrent: true })
  hows.push({ key: "how-random", ...random(), note: "a category picked at random, in turn", enter: async () => {
    const category = randomOf(KALSHI_CATEGORIES)
    if (category === undefined) return
    await saveSettings($, { kalshi: { event: undefined, market: undefined, turn: { category } } })
    await finish($, ENTRIES.find(isKalshi)?.id ?? "kalshi")
  } })
  // On screen: in a turn its markets in order (ALSO TRADING is the next six
  // of them), else the list beside the pinned one; the chart's lines; the
  // field's teams.
  const scene = ENTRIES.find(isKalshi)?.id ?? "kalshi"
  const sections = nowHeld?.sections.some(section => section.id === "queue") === true ? ["queue", "outcome", "team"] : ["also", "outcome", "team"]
  hows.push(...nowRows($, scene, sections))
  const said = nowMessage(scene, sections)
  const how = add({ id: "how", title: "Market", text: "search", items: hows, ...(said === undefined ? {} : { message: said }) })
  if (how === undefined || how.key === "how-random" || (how.key === "how-search" && search === "")) return
  // A market on screen goes on to its Format, as a pinned one does; a team
  // to follow is applied as it is.
  const onScreen = nowItem(how.key)
  if (how.key.startsWith("now:") && (onScreen === undefined || onScreen.applies !== scene)) return
  let target: { event?: string; market?: string; isGame: boolean; turn?: KalshiTurn } | undefined
  const pinned = (onScreen?.writes.kalshi ?? {}) as { event?: unknown; market?: unknown }
  if (onScreen !== undefined) {
    if (typeof pinned.event !== "string") target = { ...(event === undefined ? {} : { event }), ...(market === undefined ? {} : { market }), isGame: onScreen.isGame === true }
    else target = { event: pinned.event, ...(typeof pinned.market === "string" ? { market: pinned.market } : {}), isGame: onScreen.isGame === true }
  } else if (how.key === "how-all") target = { turn: {}, isGame: false }
  else if (how.key === "how-games") target = { turn: { games: true }, isGame: true }
  else if (how.key === "how-query" && turn !== undefined) target = { turn, isGame: false }
  else if (how.key === "how-pinned") target = { ...(event === undefined ? {} : { event }), isGame: isGameData(feedData("kalshi")) }
  else if (how.key === "how-search") {
    const query: How = { query: search, games: true }
    const found = browsed.get(howKey(query))
    if (found?.items === undefined) {
      add({ id: `markets-${howKey(query)}`, title: "Markets", items: [], message: found?.error ?? "Looking up markets on Kalshi..." })
      return
    }
    const items = found.items.slice(0, 40)
    const chosenMarket = add({
      id: `markets-${howKey(query)}`,
      title: "Markets",
      items: [
        ...(items.length > 1 ? [{ key: "market-all", label: "All of these, in turn", note: every, isCurrent: turn !== undefined && howKey(turn) === howKey(query) }] : []),
        ...items.map((item, index) => ({ key: `market-${index}`, label: item.title, ...(item.note === undefined ? {} : { note: item.note }), isCurrent: event === item.event })),
        { key: "market-random", ...random() },
      ],
      ...(items.length === 0 ? { message: "No open markets found." } : {}),
    })
    if (chosenMarket === undefined) return
    if (chosenMarket.key === "market-all") {
      target = { turn: query, isGame: false }
    } else {
      const listing = chosenMarket.key === "market-random" ? randomOf(items) : items[Number(chosenMarket.key.slice(7))]
      if (listing === undefined) return
      target = { event: listing.event, isGame: listing.isGame }
    }
  } else {
    const category = KALSHI_CATEGORIES.find(each => how.key === `how-${each}`)
    if (category === undefined) return
    target = { turn: { category }, isGame: false }
  }
  const aim = target
  const apply = (format: Format) => async () => {
    await saveSettings($, { kalshi: { event: aim.event, market: aim.market ?? (aim.turn === undefined && aim.event === event ? market : undefined), format, turn: aim.turn } })
    await finish($, ENTRIES.find(isKalshi)?.id ?? "kalshi")
  }
  const formats: readonly Format[] = aim.isGame ? ["chart", "board", "ticker", "field"] : ["chart", "board", "ticker"]
  add({
    id: `format-${aim.event ?? (aim.turn === undefined ? "top" : `turn-${howKey(aim.turn)}`)}`,
    title: "Format",
    items: [
      ...formats.map(format => ({ key: `format-${format}`, label: format[0]?.toUpperCase() + format.slice(1), note: FORMAT_NOTES[format], isCurrent: (state.settings.kalshi.format ?? "chart") === format, enter: apply(format) })),
      { key: "format-random", ...random(), enter: async () => apply(randomOf(formats) ?? "chart")() },
    ],
  })
}

// The Grandmasters styles' notes, under their Style rows.
const STYLE_NOTES: Readonly<Record<string, string>> = { noir: "rain on blinds", painted: "rain on glass", explainer: "flat and starry", cabin: "snow and a mug" }

// A pool's scenes the look shows, else all of them (a dimmed row's own pool).
const shownOf = (pool: readonly Entry[], fits: (entry: Entry) => boolean): readonly Entry[] => (pool.some(fits) ? pool.filter(fits) : pool)
// A row whose every scene the look hides: dimmed, its note the window they are drawn for.
const dimOf = (pool: readonly Entry[], fits: (entry: Entry) => boolean, note?: string): Pick<Item, "dim" | "note"> =>
  pool.length > 0 && !pool.some(fits) ? { dim: true, note: note === undefined ? onlyIn(pool) : `${note}, ${onlyIn(pool)}` } : note === undefined ? {} : { note }

// ---------- scenes with options ----------

// The values a scene with options is on now (hooks/forms.ts): the form on
// show's, when the choice is a form (a choice saved before the merge, or a
// shuffle's), else the saved ones.
function valuesNow(scene: Entry): Record<string, string> {
  const chosen = formOf(state.chosen?.choice)
  return { ...savedValues(scene, state.raw), ...(chosen !== undefined && chosen.of === scene.id ? chosen.values : {}) }
}

// Enter on an option: it is written (its default taken out) and the scene
// shows, with the options it has now.
const writeOption = ($: EngineInterface, scene: Entry, option: Option, value: string) => async (): Promise<void> => {
  const [object, key] = storeOf(scene.id, option)
  await saveSettings($, { feeds: { [object]: { [key]: value === option.default ? undefined : value } } })
  await finish($, scene.id)
}

// A column for one option of a scene with options: All, in turn first (a new
// drawing at each slot of the shuffle's pace), then the values the look shows,
// then the ones it hides every drawing of, dimmed, then Random. A value with no drawing of
// the kind is not listed. Its rows are settings of their own (isSetting), so
// Enter writes the row chosen there and shows the scene; moving writes nothing.
function optionColumn($: EngineInterface, add: (column: Column) => Item | undefined, scene: Entry, option: Option, show: Show, look: Look): Item | undefined {
  const drawings = drawingsOf(scene).filter(each => show === "" || each.entry.tags.includes(show))
  const now = valuesNow(scene)[option.key]
  const of = (value: string): Entry[] => drawings.filter(each => each.values[option.key] === value).map(each => each.entry)
  const fits = (entry: Entry): boolean => fitsLook(entry, look)
  const values = option.values.filter(value => of(value.id).length > 0)
  const lit = values.filter(value => of(value.id).some(fits))
  const ordered = [...lit, ...values.filter(value => !lit.includes(value))]
  return add({
    id: `${scene.id}-${option.key}`,
    title: option.title,
    isSetting: true,
    items: [
      { key: `${option.key}-turn`, label: "All, in turn", note: `a new one every ${turnEvery(state.settings)} minutes`, isCurrent: now === TURN, enter: writeOption($, scene, option, TURN) },
      ...ordered.map(value => ({ key: `${option.key}-${value.id}`, label: value.name, ...dimOf(of(value.id), fits, STYLE_NOTES[value.id]), isCurrent: now === value.id, enter: writeOption($, scene, option, value.id) })),
      { key: `${option.key}-random`, ...random(), enter: async () => {
        const pick = randomOf(lit.length > 0 ? lit : values)
        if (pick !== undefined) await writeOption($, scene, option, pick.id)()
      } },
    ],
  })
}

// Grandmasters: Style, then Players, then, for one pair, its Game: all of its
// real games in turn, Engine (an engine's games in turn), then every game
// between them while that pair is on show, narrowed by the words typed. A game
// is the pair's own setting (grandmasters.<pair>), and Enter on one also
// chooses the pair, so the scene shows it.
function grandmasterColumns($: EngineInterface, add: (column: Column) => Item | undefined, scene: Entry, show: Show, look: Look): void {
  const [styleOption, playersOption] = scene.options ?? []
  if (styleOption === undefined || playersOption === undefined) return
  if (optionColumn($, add, scene, styleOption, show, look) === undefined) return
  const players = optionColumn($, add, scene, playersOption, show, look)
  const pair = playersOption.values.find(value => players?.key === `players-${value.id}`)?.id
  if (pair === undefined) return
  const forms = formsOf(scene.id).filter(form => form.values.players === pair && (show === "" || form.tags.includes(show)))
  const hasReal = forms.some(form => form.values.kind === "real")
  const hasEngine = forms.some(form => form.values.kind === "engine")
  const own = isObject(state.raw.grandmasters) ? state.raw.grandmasters[pair] : undefined
  const game = typeof own === "string" && own.trim() !== "" ? own.trim() : undefined
  const write = (value: string | undefined) => async (): Promise<void> => {
    await saveSettings($, { feeds: { grandmasters: { [pair]: value, players: pair } } })
    await finish($, scene.id)
  }
  // On screen, last, when the pair is on show: every game between them, the
  // engine's left out under Replays.
  const onShow = formOf(state.applied)
  const isPairOnShow = onShow?.of === scene.id && onShow.values.players === pair
  const id = `gm-game-${pair}`
  const words = wordsOf(typed.get(id) ?? "")
  const listed = isPairOnShow && state.applied !== undefined
    ? nowRows($, state.applied, ["game"], item => item.id === "game:turn" || (show === "replay" && item.id.startsWith("game:engine-")) || (words.length > 0 && !matchesWords(`${item.label} ${item.find ?? ""}`, words)))
    : []
  const onScreen = listed.map(row => {
    const item = nowItem(row.key)
    const chosen = item === undefined ? undefined : (item.writes.grandmasters as Record<string, unknown> | undefined)?.[pair]
    return { ...row, enter: write(typeof chosen === "string" ? chosen : item?.id.replace(/^game:/, "")) }
  })
  const said = isPairOnShow && state.applied !== undefined ? nowMessage(state.applied, ["game"]) : undefined
  add({
    id,
    title: "Game",
    isSetting: true,
    ...(isPairOnShow ? { text: "words" as const, submit: firstOf(id, onScreen) } : {}),
    ...(said === undefined ? {} : { message: said }),
    items: [
      { key: "gmgame-turn", label: "All, in turn", note: hasReal ? "their real games, the famous ones first" : "an engine's games between them", isCurrent: game === undefined, enter: write(undefined) },
      ...(hasReal && hasEngine ? [{ key: "gmgame-engine", label: "Engine", note: "an engine's games between them, in turn", isCurrent: game === "engine", enter: write("engine") }] : []),
      { key: "gmgame-random", ...random(), enter: async () => {
        const pick = randomOf(onScreen)
        await (pick?.enter ?? write(randomOf(hasReal && hasEngine ? [undefined, "engine"] : [undefined])))()
      } },
      ...onScreen,
    ],
  })
}

// ---------- Sky ----------

// The sky charts (hooks/sky.ts), the Satellites chart among them
// (hooks/satellites.ts): View, then the satellites. Constellations and Planets
// draw them over their own picture at sky.satellites (Off, Notable, All), and
// the Satellites chart follows one (sky.follow), from what it draws now
// ("Overhead now" in .themes-now.json), with "Stop following" first while it
// follows one. The words typed narrow the satellites listed.
const SKY_VIEWS: ReadonlySet<string> = new Set(["constellations", "planets", "horizon", "daylight", "satellites"])
const isSkyView = (entry: Entry): boolean => entry.live !== undefined && SKY_VIEWS.has(entry.live)
const OVERLAID: ReadonlySet<string> = new Set(["constellations", "planets"])
const SATELLITE_NAMES: Readonly<Record<SatelliteMode, string>> = { off: "Off", notable: "Notable", all: "All" }
const SATELLITE_NOTES: Readonly<Record<SatelliteMode, string>> = {
  off: "none drawn over the chart",
  notable: "the crewed stations, Hubble and the brightest",
  all: "those, a sample of Starlink, GPS and Galileo, and the geostationary belt",
}

// A View column's first row: every view of the type in turn, a shuffle
// through it as a Scene column's "All, in turn" is; it is never the column's
// default highlight (chosen).
function viewTurn($: EngineInterface, shown: readonly Entry[], theme: string): Item[] {
  const settings = state.settings
  if (shown.length < 2) return []
  return [{
    key: "view-turn",
    label: "All, in turn",
    note: `a new one every ${turnEvery(settings)} minutes`,
    isCurrent: settings.shuffle.every > 0 && settings.shuffle.within === "type" && settings.type === theme && (settings.shuffle.busy ?? 0) === 0,
    enter: async () => {
      await saveSettings($, { type: theme, shuffle: { every: turnEvery(settings), within: "type", busy: undefined } })
      await $.ui.close({ id: PICKER })
    },
  }]
}

function skyColumns($: EngineInterface, add: (column: Column) => Item | undefined, every: readonly Entry[], fits: (entry: Entry) => boolean, theme: string): void {
  const entries = every
  const view = add({
    id: "sky-view",
    title: "View",
    items: [
      ...viewTurn($, every.filter(fits), theme),
      ...every.map(entry => ({ key: `view-${entry.id}`, label: entry.name, ...dimOf([entry], fits, entry.blurb), isCurrent: state.applied === entry.id, holds: targetId() === entry.id, enter: () => finish($, entry.id) })),
      { key: "view-random", ...random(), enter: randomScene($, shownOf(every, fits)) },
    ],
  })
  const entry = entries.find(each => view?.key === `view-${each.id}`)
  if (entry === undefined) return
  const sky = skySettingsOf(state.raw.sky)
  const isFollower = entry.live === "satellites"
  if (!isFollower && !OVERLAID.has(entry.live ?? "")) return
  const id = isFollower ? "sky-follow" : `sky-satellites-${entry.id}`
  // What a sky chart on show draws: every satellite in it, narrowed by the words typed.
  const onShow = ENTRIES.find(each => each.id === state.applied && isSkyView(each))?.id ?? ""
  const words = wordsOf(typed.get(id) ?? "")
  const isListed = isFollower || sky.satellites !== "off"
  const overhead = isListed ? nowRows($, onShow, ["overhead"], item => item.label === "Stop following" || (words.length > 0 && !matchesWords(`${item.label} ${item.find ?? ""}`, words))) : []
  const followed = nowHeld?.sections.find(section => section.id === "overhead")?.items.find(item => item.id === "overhead:unfollow")?.note
  const stop: Item[] =
    sky.follow === undefined || !isListed
      ? []
      : [{ key: "follow-stop", label: "Stop following", note: followed ?? `satellite ${sky.follow}`, enter: async () => {
          await saveSettings($, { feeds: { sky: { follow: undefined } } })
          await finish($, entry.id)
        } }]
  const said = nowMessage(onShow, ["overhead"])
  const common = { text: "words" as const, ...(said === undefined ? {} : { message: said }), submit: firstOf(id, overhead) }
  if (isFollower) {
    add({
      id,
      title: "Follow",
      items: [...(sky.follow === undefined ? [{ key: "follow-none", label: "None", note: "the card times the ISS's next pass", isCurrent: true, enter: () => finish($, entry.id) }] : stop), ...overhead],
      ...common,
    })
    return
  }
  add({
    id,
    title: "Satellites",
    items: [
      ...SATELLITE_MODES.map(mode => ({
        key: `satellites-${mode}`,
        label: SATELLITE_NAMES[mode],
        note: SATELLITE_NOTES[mode],
        isCurrent: sky.satellites === mode,
        enter: async () => {
          if (mode !== sky.satellites) await saveSettings($, { feeds: { sky: { satellites: mode === "off" ? undefined : mode } } })
          await finish($, entry.id)
        },
      })),
      ...stop,
      ...overhead,
    ],
    ...common,
  })
}

// Enter in a field of words: the first row they leave is chosen, and Enter
// again applies it, as the Plane column does.
const firstOf = (id: string, rows: readonly Item[]) => async (text: string): Promise<void> => {
  const first = rows[0]
  if (first === undefined) {
    notice = `Nothing listed matches "${text.trim()}".`
    return
  }
  cursor.set(id, first.key)
  inField = false
  notice = `${rows.length} match "${text.trim()}"; Enter chooses the one highlighted.`
}

// ---------- Live Earth ----------

// The Live Earth scenes (hooks/earth-feeds.ts): View, then what the scene
// follows or calls out (earth.<key>), by itself by default, then what it
// shows now. Wikipedia's column is its twelve languages.
const EARTH_SCENES: ReadonlySet<string> = new Set(Object.values(EARTH_IDS))
const isEarthEntry = (entry: Entry): boolean => entry.live !== undefined && EARTH_SCENES.has(entry.live)
type EarthColumn = { title: string; key: string; auto: string; note: string; sections: readonly string[] }
const EARTH_COLUMNS: Readonly<Record<string, EarthColumn>> = {
  [EARTH_IDS.github]: { title: "Repository", key: "repo", auto: "All public events", note: "every repository, placed where it can be", sections: ["following", "repos"] },
  [EARTH_IDS.quakes]: { title: "Quake", key: "quake", auto: "The newest, by itself", note: "follows each new quake", sections: ["quakes"] },
  [EARTH_IDS.ships]: { title: "Ship", key: "ship", auto: "The busiest ferry, by itself", note: "picked again when it stops", sections: ["ship", "ships"] },
  [EARTH_IDS.trains]: { title: "Train", key: "train", auto: "The fastest long-distance train, by itself", note: "picked again when it stops", sections: ["train", "trains"] },
  [EARTH_IDS.launches]: { title: "Launch", key: "launch", auto: "The next launch, by itself", note: "moves on after each launch", sections: ["launch", "upcoming", "previous"] },
}

function earthColumns($: EngineInterface, add: (column: Column) => Item | undefined, every: readonly Entry[], fits: (entry: Entry) => boolean, theme: string): void {
  const entries = every
  const view = add({
    id: "earth-view",
    title: "View",
    items: [
      ...viewTurn($, every.filter(fits), theme),
      ...every.map(entry => ({ key: `earthview-${entry.id}`, label: entry.name, ...dimOf([entry], fits, entry.blurb), isCurrent: state.applied === entry.id, holds: targetId() === entry.id, enter: () => finish($, entry.id) })),
      { key: "earthview-random", ...random(), enter: randomScene($, shownOf(every, fits)) },
    ],
  })
  const entry = entries.find(each => view?.key === `earthview-${each.id}`)
  if (entry === undefined) return
  const earth = isObject(state.raw.earth) ? state.raw.earth : {}
  const showWith = (patch: Record<string, unknown>) => async () => {
    await saveSettings($, { feeds: { earth: patch } })
    await finish($, entry.id)
  }
  if (entry.live === EARTH_IDS.wiki) {
    const chosen = WIKIS.find(([code]) => code === earth.wiki)?.[0] ?? "en"
    add({
      id: "earth-wiki",
      title: "Wiki",
      items: WIKIS.map(([code, name]) => ({ key: `wiki-${code}`, label: `${name} Wikipedia`, note: `${code}.wikipedia.org`, isCurrent: code === chosen, enter: showWith({ wiki: code === "en" ? undefined : code }) })),
    })
    return
  }
  const own = EARTH_COLUMNS[entry.live ?? ""]
  if (own === undefined) return
  const saved = typeof earth[own.key] === "string" || typeof earth[own.key] === "number" ? String(earth[own.key]).trim() : ""
  // A repository is named by itself; a quake, a ship, a train or a launch only as the scene lists it.
  const kept: Item[] = own.key === "repo" && saved !== "" ? [{ key: `earth-${saved}`, label: saved, note: "this repository's events", isCurrent: true, enter: showWith({}) }] : []
  const onScreen = nowRows($, entry.id, own.sections, item => item.label === own.auto || kept.some(each => each.label === item.label))
  const said = nowMessage(entry.id, own.sections)
  add({
    id: `earth-${own.key}`,
    title: own.title,
    items: [{ key: `earth-${own.key}-auto`, label: own.auto, note: own.note, isCurrent: saved === "", enter: showWith({ [own.key]: undefined }) }, ...kept, ...onScreen],
    ...(said === undefined ? {} : { message: said }),
  })
}

// ---------- Find My ----------

// Find My (hooks/findmy.ts): its scene, Around you, and its settings in
// findmy: People shown or hidden, hidden or shown while the screen is shared,
// the person's own devices and AirTags, and the View, then the people it
// shows now, each centring the map. Enter on a setting writes it and shows
// the scene.
const FINDMY_DEFAULT_VIEWS: readonly { id: string; label: string }[] = [
  { id: "nearby", label: "Nearby" },
  { id: "around", label: "Around you" },
  { id: "everyone", label: "Everyone" },
]

function findmyColumns($: EngineInterface, add: (column: Column) => Item | undefined, entries: readonly Entry[]): void {
  const entry = entries.find(each => each.live === FINDMY_ID)
  if (entry === undefined) return
  const own = isObject(state.raw.findmy) ? state.raw.findmy : {}
  const settings = findMySettingsOf(own)
  const write = (patch: Record<string, unknown>) => async () => {
    await saveSettings($, { feeds: { findmy: patch } })
    if (state.applied !== entry.id) await choose($, entry.id)
    redraw($)
  }
  // The views the scene offers now, else the three every place has, and the one chosen.
  const listed = nowHeld?.scene === entry.id && state.applied === entry.id ? nowHeld.sections.find(section => section.id === "view")?.items : undefined
  const views = listed !== undefined && listed.length > 0 ? listed.map(item => ({ id: item.id.replace(/^view:/, ""), label: item.label, note: item.note })) : FINDMY_DEFAULT_VIEWS.map(each => ({ ...each, note: "" }))
  const viewId = settings.view ?? "nearby"
  const viewLabel = views.find(each => each.id === viewId)?.label ?? viewId
  const sections = ["around", "people", "devices", "items"]
  const said = nowMessage(entry.id, sections)
  const item = add({
    id: "findmy",
    title: "Scene",
    items: [
      { key: entry.id, label: entry.name, note: entry.blurb, isCurrent: state.applied === entry.id, holds: targetId() === entry.id, enter: () => finish($, entry.id) },
      { key: "findmy-people", label: `People: ${settings.people ? "Shown" : "Hidden"}`, note: "the people who share their location with you", enter: write({ people: settings.people ? "off" : undefined }) },
      { key: "findmy-sharing", label: `While sharing: ${settings.hideWhileSharing ? "Hide" : "Show"}`, note: "while the screen is shared or recorded", enter: write({ sharing: settings.hideWhileSharing ? "show" : undefined }) },
      { key: "findmy-things", label: `Things: ${settings.things ? "On" : "Off"}`, note: "your own devices and AirTags", enter: write({ things: settings.things ? undefined : "on" }) },
      { key: "findmy-view", label: `View: ${viewLabel}`, note: "where the map looks" },
      // the All of who the map shows: everyone, centred on no one
      { key: "findmy-everyone", label: "Everyone", note: "every person and thing on one map", isCurrent: settings.view === "everyone" && settings.focus === undefined, enter: write({ view: "everyone", focus: undefined }) },
      ...nowRows($, entry.id, sections),
    ],
    ...(said === undefined ? {} : { message: said }),
  })
  if (item?.key !== "findmy-view") return
  add({
    id: "findmy-views",
    title: "View",
    items: [
      ...views.map(each => ({
        key: `findmyview-${each.id}`,
        label: each.label,
        ...(each.note === "" ? {} : { note: each.note }),
        isCurrent: each.id === viewId,
        enter: async () => {
          if (each.id !== viewId) await saveSettings($, { feeds: { findmy: { view: each.id === "nearby" ? undefined : each.id } } })
          await finish($, entry.id)
        },
      })),
      ...(views.some(each => each.id === viewId) ? [] : [{ key: `findmyview-${viewId}`, label: viewId, note: "the view chosen", isCurrent: true, enter: () => finish($, entry.id) }]),
    ],
  })
}

// ---------- Network ----------

// The Network scene (hooks/net.ts) and how it tests the line, net.test.
const NET_NAMES: Readonly<Record<NetMode, string>> = { off: "Off", light: "Light", full: "Full" }
const NET_NOTES: Readonly<Record<NetMode, string>> = {
  off: "no request of its own: only the timings of the fetches the mod makes anyway",
  light: "a small download test at most every 10 minutes, only while the scene is on show",
  full: "as light, with an upload test too",
}

function netColumns($: EngineInterface, add: (column: Column) => Item | undefined, entries: readonly Entry[]): void {
  const entry = entries[0]
  if (entry === undefined) return
  const mode = netModeOf(isObject(state.raw.net) ? state.raw.net : {})
  const item = add({
    id: "net",
    title: "Scene",
    items: [
      { key: entry.id, label: entry.name, note: entry.blurb, isCurrent: state.applied === entry.id, holds: targetId() === entry.id, enter: () => finish($, entry.id) },
      { key: "net-tests", label: `Network tests: ${NET_NAMES[mode].toLowerCase()}`, note: "how the scene measures your line" },
    ],
  })
  if (item?.key !== "net-tests") return
  add({
    id: "net-tests",
    title: "Network tests",
    items: NET_MODES.map(each => ({
      key: `net-${each}`,
      label: NET_NAMES[each],
      note: NET_NOTES[each],
      isCurrent: mode === each,
      enter: async () => {
        if (each !== mode) await saveSettings($, { feeds: { net: { test: each } } })
        await finish($, entry.id)
      },
    })),
  })
}

// ---------- Holidays and the place ----------

// Holidays, a row of the Show column: off, or the holiday near now in place
// of the choice (src/SETTINGS.md, holidays). Enter writes it.
function holidaysColumn($: EngineInterface, add: (column: Column) => Item | undefined): void {
  const isOn = state.settings.holidays === "in-season"
  add({
    id: "holidays",
    title: "Holidays",
    items: [
      { key: "holidays-off", label: "Off", note: "the scene chosen, all year", isCurrent: !isOn, enter: () => saveSettings($, { holidays: undefined }).then(() => redraw($)) },
      { key: "holidays-in-season", label: "In season", note: "from a week before a holiday to three days after, its scene in place of the choice", isCurrent: isOn, enter: () => saveSettings($, { holidays: "in-season" }).then(() => redraw($)) },
    ],
  })
}

// .themes-location: "lat lon", then, when a menu chose it, what it is:
// "here", the current location the Themes app keeps (rounded to about 5 km),
// or a city's name ("Portland, US"). The runtime reads the two numbers.
export type PlaceFile = { place: Place; label?: string }
export function placeFileOf(text: string | undefined): PlaceFile | undefined {
  const [lat = "", lon = "", ...rest] = (text ?? "").trim().split(/\s+/)
  const place = parsePlace(`${lat} ${lon}`)
  const label = rest.join(" ").trim()
  return place === undefined ? undefined : { place, ...(label === "" ? {} : { label }) }
}
export const placeWords = (file: PlaceFile | undefined): string => (file === undefined ? "not set" : file.label === "here" ? "current location" : (file.label ?? `${file.place.lat}, ${file.place.lon}`))
let placeHeld: PlaceFile | undefined
async function readPlaceFile($: EngineInterface): Promise<void> {
  try {
    placeHeld = placeFileOf(await $.fs.read(`${await sharedDir($)}/.themes-location`))
  } catch {
    placeHeld = undefined
  }
}
// The offline places (scenes/air-places.json), read once the Place or Area column shows.
let isPlacesMissing = false
async function readPlaces($: EngineInterface): Promise<void> {
  if (loadedPlaces() !== undefined || isPlacesMissing) return
  try {
    placesOf(await $.fs.read(`${$.plugin.root}/scenes/${PLACES_FILE}`))
  } catch {
    isPlacesMissing = true
  }
}
// The cities a name typed begins, the most populous first, at most ten:
// "portland" lists Portland, US and Portland, AU; "portland, au" only the one.
export function citiesFor(text: string, places: Places): City[] {
  const comma = text.lastIndexOf(",")
  const name = plain(comma < 0 ? text : text.slice(0, comma))
  const after = comma < 0 ? "" : text.slice(comma + 1).trim()
  const country = after === "" ? undefined : countryNamed(after, places)
  if (name === "" || (after !== "" && country === undefined)) return []
  return places.cities.filter(city => (country === undefined || city.country === country.code) && (plain(city.name).startsWith(name) || (city.ascii !== "" && plain(city.ascii).startsWith(name)))).slice(0, 10)
}
async function choosePlace($: EngineInterface, place: Place, label?: string): Promise<void> {
  await savePlace($, place, label)
  placeHeld = { place, ...(label === undefined ? {} : { label }) }
  typed.delete("place-at")
  redraw($)
}

// Place, a row of the Show column: the current location, which the Themes
// app reads on this Mac, or a city typed, from the offline places (a
// latitude and longitude typed are taken as they are). Enter writes it.
function placeColumn($: EngineInterface, add: (column: Column) => Item | undefined): void {
  const held = placeHeld
  const isHere = held?.label === "here"
  const text = typed.get("place-at") ?? ""
  const places = loadedPlaces()
  const at = parsePlace(text)
  const found: Item[] =
    text.trim() === ""
      ? []
      : at !== undefined
        ? [{ key: "place-typed", label: `${at.lat}, ${at.lon}`, note: "a latitude and a longitude", enter: () => choosePlace($, at) }]
        : places === undefined
          ? []
          : citiesFor(text, places).map(city => ({
              key: `place-city-${city.name}-${city.country}-${city.lat}`,
              label: `${city.name}, ${city.country}`,
              note: places.byCode.get(city.country)?.name ?? city.country,
              enter: () => choosePlace($, { lat: city.lat, lon: city.lon }, `${city.name}, ${city.country}`),
            }))
  add({
    id: "place-at",
    title: "Place",
    text: "city",
    items: [
      { key: "place-here", label: "Current location", note: "from the Themes app on this Mac, rounded to about 5 km", isCurrent: isHere, enter: () => choosePlace($, held?.place ?? HOME_PLACE, "here") },
      ...(held === undefined || isHere ? [] : [{ key: "place-saved", label: placeWords(held), note: "the place now", isCurrent: true, enter: () => choosePlace($, held.place, held.label) }]),
      ...found,
    ],
    ...(text.trim() === ""
      ? { message: "type a city, or a latitude and a longitude" }
      : found.length === 0
        ? { message: places === undefined && at === undefined ? (isPlacesMissing ? "No places list in this build." : "Reading the places...") : `No city "${text.trim()}" among the offline places.` }
        : {}),
    submit: firstOf("place-at", found),
  })
}

// ---------- Air traffic ----------

const AIR_SCENES: readonly string[] = Object.values(AIR_IDS)
const isAirEntry = (entry: Entry): boolean => AIR_SCENES.includes(entry.id)
const airSettings = () => airSettingsOf(isObject(state.raw.air) ? state.raw.air : {})
const airportLabel = (airport: Airport): string => `${airport.iata === "" ? airport.code : airport.iata} ${airport.name}`
// The airports, from the scenes' own file, read once the Tower column shows.
let isAirMissing = false
async function readAirWorld($: EngineInterface): Promise<void> {
  if (loadedWorld() !== undefined || isAirMissing) return
  try {
    airWorldOf(await $.fs.read(`${$.plugin.root}/scenes/${AIR_DATA_FILE}`))
  } catch {
    isAirMissing = true
  }
}

// Air traffic (hooks/air.ts): View, then the airport (Airport, or the area
// view's Area), then the plane (Plane), in every view, both written to the
// settings every view shares (air.tower, air.plane), so a choice carries from
// one view to the next. Airport: Auto, which takes air.tower out as /themes
// airport auto does (the spotter's Auto is the area view's airport when that is
// one), the large airports near the place, the one saved, and a code typed.
// Plane: Auto, the flight followed, a callsign typed, then, while an Air
// traffic view is on show, the flights at or near the chosen airport and every
// other plane heard nearby (hooks/now.ts), or the planes on the area view's
// map. Moving the cursor writes nothing; Enter writes the row's setting and
// shows the view. pick's Themes shelf and the Themes app have the same columns.
function airColumns($: EngineInterface, add: (column: Column) => Item | undefined, every: readonly Entry[], fits: (entry: Entry) => boolean, theme: string): void {
  const entries = every
  const view = add({
    id: "air-view",
    title: "View",
    items: [
      ...viewTurn($, every.filter(fits), theme),
      ...every.map(entry => ({ key: `airview-${entry.id}`, label: entry.name, ...dimOf([entry], fits, entry.blurb), isCurrent: state.applied === entry.id, holds: targetId() === entry.id })),
      { key: "airview-random", ...random(), enter: randomScene($, shownOf(every, fits)) },
      // On screen, last: the flight path's two airports, each the tower over it
      ...nowRows($, AIR_IDS.path, ["airport"]),
    ],
  })
  const entry = entries.find(each => view?.key === `airview-${each.id}`)
  if (entry === undefined) return
  const showWith = (patch: Record<string, unknown>) => async () => {
    await saveSettings($, { feeds: { air: patch } })
    await finish($, entry.id)
  }
  // The typing row: Enter goes into the column's field.
  const toField = (id: string) => () => {
    focus = Math.max(0, columnsOf($).findIndex(column => column.id === id))
    inField = true
  }
  if (entry.id === AIR_IDS.area) areaColumn($, add, showWith, toField)
  else airportColumn(add, entry, showWith, toField)
  planeColumn($, add, entry, showWith, toField)
}

function airportColumn(add: (column: Column) => Item | undefined, entry: Entry, showWith: (patch: Record<string, unknown>) => () => Promise<void>, toField: (id: string) => () => void): void {
  const air = airSettings()
  const world = loadedWorld()
  const place = state.place?.place ?? HOME_PLACE
  const byArea = world === undefined || entry.id !== AIR_IDS.spotter ? undefined : areaAirportOf(world, isObject(state.raw.air) ? state.raw.air : {})
  const auto = world === undefined ? undefined : (byArea ?? defaultTower(world, place))
  const saved = world === undefined ? undefined : airportOf(world, air.tower)
  const near = world === undefined ? [] : airportsNear(world, place)
  const airportItem = (airport: Airport, note: string): Item => ({ key: `tower-${airport.code}`, label: airportLabel(airport), note, isCurrent: saved?.code === airport.code, enter: showWith({ tower: airport.code }) })
  const unlisted: Item[] =
    air.tower === undefined || near.some(each => each.airport.code === saved?.code)
      ? []
      : saved !== undefined
        ? [airportItem(saved, saved.city)]
        : [{ key: `tower-${air.tower}`, label: air.tower, note: world === undefined ? "the airport chosen" : "not among the large and medium airports, so the views look over Auto's", isCurrent: true, enter: showWith({ tower: air.tower }) }]
  add({
    id: "air-tower",
    title: "Airport",
    text: "code",
    isSetting: true,
    items: [
      { key: "tower-auto", label: auto === undefined ? "Auto" : `Auto: ${auto.iata === "" ? auto.code : auto.iata}`, note: `${byArea === undefined ? "the busiest field near here" : "the area view's airport"}${auto === undefined ? "" : `, now ${auto.name}`}`, isCurrent: air.tower === undefined, enter: showWith({ tower: undefined }) },
      ...near.map(each => airportItem(each.airport, `${Math.round(each.km)} km, ${each.airport.city}`)),
      ...unlisted,
      { key: "tower-code", label: "Code…", note: "type an airport's ICAO or IATA code (KJFK, LHR), then Enter", enter: toField("air-tower"), opensField: true },
    ],
    ...(world === undefined ? { message: isAirMissing ? "No airport list in this build." : "Reading the airports..." } : {}),
    submit: async (text: string) => {
      const airport = world === undefined ? undefined : airportOf(world, text)
      if (airport === undefined) {
        notice = `No airport "${text.trim().toUpperCase()}" among the large and medium airports. Use its ICAO code (KJFK, EGLL) or IATA code (JFK, LHR).`
        return
      }
      typed.delete("air-tower")
      await showWith({ tower: airport.code })()
    },
  })
}

// The sections of "On screen now" the Plane column lists: the area view's
// planes on its map, or any other view's flight followed, the chosen airport's
// flights and the planes heard nearby.
const planeSections = (onShow: string): string[] => (onShow === AIR_IDS.area ? ["screen"] : ["plane", "field", "near"])
function planeColumn($: EngineInterface, add: (column: Column) => Item | undefined, entry: Entry, showWith: (patch: Record<string, unknown>) => () => Promise<void>, toField: (id: string) => () => void): void {
  const air = airSettings()
  // narrowed by the words typed in the field (a callsign, an airline, an airport's code)
  const words = wordsOf(typed.get("air-plane") ?? "")
  const onShow = AIR_SCENES.find(id => id === state.applied) ?? ""
  const sections = planeSections(onShow)
  const flights = nowRows($, onShow, sections, item => item.label === air.plane || (words.length > 0 && !matchesWords(`${item.label} ${item.find ?? ""}`, words)), undefined, entry.id)
  const said = nowMessage(onShow, sections)
  const isFollowing = entry.id === AIR_IDS.path || entry.id === AIR_IDS.map || entry.id === AIR_IDS.cockpit
  add({
    id: "air-plane",
    title: "Plane",
    text: "callsign",
    items: [
      { key: "plane-auto", label: "Auto", note: isFollowing ? "the most interesting flight near here, picked again when it lands or flies away" : "the most interesting plane round the field", isCurrent: air.plane === undefined, enter: showWith({ plane: undefined }) },
      ...(air.plane === undefined ? [] : [{ key: `plane-${air.plane}`, label: air.plane, note: "the flight chosen now", isCurrent: true, enter: showWith({ plane: air.plane }) }]),
      { key: "plane-callsign", label: "Callsign…", note: "type one as the flight sends it (BAW117, UAL1, N123AB), or words to narrow the flights below, then Enter", enter: toField("air-plane") },
      ...flights,
    ],
    ...(said === undefined ? {} : { message: said }),
    submit: async (text: string) => {
      const callsign = text.toUpperCase().replace(/\s+/g, "")
      // Words that name listed flights, and not one of their callsigns:
      // the first of them is chosen, and Enter again follows it.
      const first = flights[0]
      if (first !== undefined && !flights.some(row => row.label === callsign)) {
        cursor.set("air-plane", first.key)
        inField = false
        notice = `${flights.length} flight${flights.length === 1 ? "" : "s"} match "${text.trim()}"; Enter follows the one chosen.`
        return
      }
      if (!/^[A-Z0-9]{2,8}$/.test(callsign)) {
        notice = `"${text.trim()}" is not a callsign: two to eight letters and digits, as the flight sends it (BAW117, UAL1, N123AB).`
        return
      }
      typed.delete("air-plane")
      await showWith({ plane: callsign })()
    },
  })
}

// The area view's place (air.area, hooks/air-area.ts): Auto, the busiest
// airport near here; the one saved; those chosen lately (air.recent); an
// airport, a city or a country typed, found as /themes area finds it; then
// what the map shows, its airports and the planes on it.
const areaLabel = (id: string): string => id.replace(/^(airport|city|country):\s*/i, "")
function areaColumn($: EngineInterface, add: (column: Column) => Item | undefined, showWith: (patch: Record<string, unknown>) => () => Promise<void>, toField: (id: string) => () => void): void {
  const air = isObject(state.raw.air) ? state.raw.air : {}
  const saved = areaSettingOf(air)
  const recent = recentOf(air).filter(id => id !== saved)
  const sections = ["airport"]
  const said = nowMessage(AIR_IDS.area, sections)
  add({
    id: "air-area",
    title: "Area",
    text: "area",
    isSetting: true,
    items: [
      { key: "area-auto", label: "Auto", note: "the busiest airport near here, the one the tower picks", isCurrent: saved === undefined, enter: showWith({ area: undefined }) },
      ...(saved === undefined ? [] : [{ key: `area-${saved}`, label: areaLabel(saved), note: "the place mapped now", isCurrent: true, enter: showWith({ area: saved }) }]),
      ...recent.map(id => ({ key: `area-${id}`, label: areaLabel(id), note: "chosen lately", enter: showWith({ area: id }) })),
      { key: "area-typed", label: "Airport, city or country…", note: "type one (KSFO, SFO, San Francisco, Japan, FR), then Enter", enter: toField("air-area"), opensField: true },
      ...nowRows($, AIR_IDS.area, sections),
    ],
    ...(said === undefined ? {} : { message: said }),
    submit: async (text: string) => {
      const world = loadedWorld()
      const places = loadedPlaces()
      const area = world === undefined || places === undefined ? undefined : findArea(text, world, places)
      if (area === undefined) {
        notice = world === undefined || places === undefined ? "The airports and places are not read yet." : `No airport, city or country "${text.trim()}". Try an airport's code (KSFO, SFO), a city (San Francisco, or "Portland, US" for one of two) or a country (Japan, FR).`
        return
      }
      typed.delete("air-area")
      await showWith({ area: area.id, recent: [area.id, ...recentOf(air).filter(id => id !== area.id)].slice(0, RECENT_MOST) })()
    },
  })
}

// One row for the game the backdrop plays: the picker closes and the play
// pane opens on it.
function playRow($: EngineInterface): Item[] {
  const game = backdropGame()
  if (game === undefined) return []
  return [{ key: "play-backdrop", label: `▶ Play ${game.title}`, note: "the backdrop's game, in a pane", enter: () => $.ui.close({ id: PICKER }).then(() => playBackdrop($)) }]
}

// ---------- Find ----------

// The busy band a scene is in, a word Find matches.
const bandOf = (busy: number): string => (busy <= 2 ? "calm" : busy === 3 ? "lively" : "busy")
// What Find matches a scene by: the build's words (type, name, blurb, kinds,
// game), its busy band and the looks it can show in.
export const findTextOf = (entry: Entry): string => `${entry.find} ${bandOf(entry.busy)} ${looksOf(entry).join(" ")}`
// Every word typed begins some word of the text.
export function matchesWords(text: string, words: readonly string[]): boolean {
  const own = text.toLowerCase().split(/[^\p{L}\p{N}]+/u)
  return words.every(word => own.some(each => each.startsWith(word)))
}
const wordsOf = (typed: string): string[] => typed.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

// One column over every scene at this look, and the saved teams: "/" opens it,
// Enter applies, and → goes to the row's place in the columns.
function findColumn($: EngineInterface, add: (column: Column) => Item | undefined): void {
  const words = wordsOf(typed.get("find") ?? "")
  const teams: Item[] = []
  if (words.length > 0) {
    for (const sport of SPORT_ORDER) {
      const scene = entryOf(sport)
      if (scene?.teams === undefined || !canShow(scene, state.settings.look === "system" ? "all" : state.settings.look)) continue
      for (const side of ["home", "away"] as const) {
        const abbr = state.settings.teams[sport]?.[side]
        if (abbr === undefined || abbr === RANDOM) continue
        if (scene.scoreboard !== undefined && matchesWords(`${abbr} follow live ${SPORT_NAMES[sport]}`, words) && !teams.some(each => each.key === `find-follow-${sport}-${abbr}`)) {
          teams.push({
            key: `find-follow-${sport}-${abbr}`,
            label: `Follow ${abbr}`,
            note: `${SPORT_NAMES[sport]}: its game live now, else its latest final`,
            isCurrent: state.applied === scene.id && state.settings.live[sport] === abbr,
            enter: async () => {
              await saveSettings($, { live: { [sport]: abbr } })
              await finish($, scene.id)
            },
          })
        }
        if (matchesWords(`${abbr} ${side} team ${SPORT_NAMES[sport]}`, words)) {
          teams.push({ key: `find-${side}-${sport}`, label: `${sideLabel(side)}: ${abbr}`, note: `${SPORT_NAMES[sport]}'s ${side} team; Enter or → goes to it`, enter: () => jumpTo($, `find-${side}-${sport}`) })
        }
      }
    }
  }
  const scenes = words.length === 0 ? [] : listed({ ...state.settings, busy: 0 }, "").filter(entry => matchesWords(findTextOf(entry), words))
  const items = [
    ...teams,
    ...scenes.map(entry => ({ key: entry.id, label: `${entry.theme}: ${entry.name}`, note: `${busyDots(entry.busy)} ${entry.blurb}`, isCurrent: sceneOfDrawing(state.applied) === entry.id, enter: () => finish($, entry.id) })),
  ]
  add({
    id: "find",
    title: words.length === 0 ? "Find" : `Find · ${items.length}`,
    text: "find",
    items,
    ...(words.length === 0
      ? { message: "words: a name, a type, live, replay, playable, event, calm, lively, busy, light, dark, or a team" }
      : items.length === 0
        ? { message: `Nothing at Look ${LOOK_NAMES[state.settings.look]} matches every word; ← goes back.` }
        : {}),
  })
}

// → on a Find row: its place in the columns, focused, as the menu opens on
// the scene on show.
async function jumpTo($: EngineInterface, key: string): Promise<void> {
  finding = false
  inField = false
  typed.delete("find")
  const team = /^find-(home|away)-(.+)$/.exec(key)
  const follow = /^find-follow-([a-z]+)-/.exec(key)
  if (team !== null) {
    const sport = team[2] as Sport
    placeOn($, sport)
    const columns = columnsOf($)
    const game = columns.findIndex(column => column.id === `game-${sport}`)
    if (game >= 0) {
      cursor.set(`game-${sport}`, `game-team-${team[1]}`)
      focus = game
    }
    return
  }
  placeOn($, follow !== null ? follow[1] : key)
}

// The whole row of columns for what is chosen now: Show, then Type and the
// type's own columns, then Busy and the scenes.
function columnsOf($: EngineInterface): Column[] {
  const columns: Column[] = []
  const add = (column: Column): Item | undefined => {
    const shown = filtered(column)
    columns.push(shown)
    return chosen(shown)
  }
  if (finding) {
    findColumn($, add)
    return columns
  }
  const settings = state.settings
  const look = settings.look
  const atLook = listed({ ...settings, busy: 0 }, "")
  const applied = entryOf(state.applied)
  // The scene the highlights go to: the one on show, or the one Find jumps to.
  const placed = entryOf(targetId())
  // The kind the menu opens on: the saved one when the scene on show is of
  // it, else every kind.
  const openShow: Show = placed === undefined || hasShow(placed, settings.show) ? settings.show : ""
  const shuffleEvery = settings.shuffle.every
  const showItem = add({
    id: "show",
    title: "Show",
    items: [
      ...SHOW_ORDER.map(show => ({
        key: showKey(show),
        label: SHOW_NAMES[show],
        count: atLook.filter(entry => hasShow(entry, show)).length,
        note: SHOW_NOTES[show],
        isCurrent: settings.show === show,
        holds: placed !== undefined && show === openShow,
        select: () => {
          // A new kind starts the Type column on All types, with Busy at any.
          cursor.set(typeColumnId(show), "type-all")
          return saveSettings($, { show, type: "", busy: 0 })
        },
      })),
      { key: "show-random", ...random(), enter: randomScene($, atLook.filter(entry => hasShow(entry, settings.show))) },
      { key: "show-look", label: `Look: ${LOOK_NAMES[look]}`, note: "the window: light, dark, or each scene's own" },
      { key: "show-shuffle", label: `Shuffle: ${shuffleEvery > 0 ? `every ${shuffleEvery} min` : "off"}`, note: "change the scene by itself now and then" },
      { key: "show-holidays", label: `Holidays: ${settings.holidays === "in-season" ? "in season" : "off"}`, note: "the holiday near now shows in place of the choice" },
      { key: "show-place", label: `Place: ${placeWords(placeHeld)}`, note: "where the sky, the weather and the live maps are drawn for" },
      { key: OFF, label: "Off", note: "the app's own look", isCurrent: state.applied === OFF, holds: state.applied === OFF, enter: () => finish($, OFF) },
      // Last: the backdrop's game, when it is one.
      ...playRow($),
    ],
  })
  const kind = SHOW_ORDER.find(show => showItem?.key === showKey(show))
  showNow = kind ?? settings.show
  if (showItem?.key === "show-look") {
    add({
      id: "look",
      title: "Look",
      items: LOOK_ORDER.map(each => ({
        key: `look-${each}`,
        label: LOOK_NAMES[each],
        count: ENTRIES.filter(entry => canShow(entry, each) && hasShow(entry, settings.show)).length,
        note: each === "system" ? "the scenes that follow the computer" : each === "all" ? "every scene, each in its own look" : `${each} scenes, and the two-way ones drawn ${each}`,
        isCurrent: settings.look === each,
        // the window changes the show, so it waits for Enter, as every such row does
        enter: () => saveSettings($, { look: each }).then(() => redraw($)),
      })),
    })
    return columns
  }
  if (showItem?.key === "show-shuffle") {
    shuffleColumns($, add)
    return columns
  }
  if (showItem?.key === "show-holidays") {
    holidaysColumn($, add)
    return columns
  }
  if (showItem?.key === "show-place") {
    placeColumn($, add)
    return columns
  }
  if (kind === undefined) return columns
  const show = kind
  const shown = atLook.filter(entry => hasShow(entry, show))
  // Every type with a scene of this kind, each counted at this look; one with
  // nothing at it is dimmed and says why, and landing on it sets the look to
  // All. Landing on a type sets Busy back to any.
  const themes = THEMES.filter(theme => ENTRIES.some(entry => entry.theme === theme && hasShow(entry, show)))
  const type = add({
    id: typeColumnId(show),
    title: "Type",
    items: [
      { key: "type-all", label: "All types", count: shown.length, isCurrent: settings.type === "", select: () => saveSettings($, { type: "", busy: 0 }) },
      ...themes.map(theme => {
        const count = shown.filter(entry => entry.theme === theme).length
        const dim = count === 0 && look !== "all"
        return {
          key: `type-${theme}`,
          label: theme,
          count,
          note: dim ? onlyIn(ENTRIES.filter(entry => entry.theme === theme && hasShow(entry, show))) : byOf(theme),
          isCurrent: settings.type === theme,
          holds: placed?.theme === theme,
          ...(dim ? { dim } : {}),
          select: () => saveSettings($, { type: theme, busy: 0 }),
        }
      }),
      { key: "type-random", ...random(), enter: randomScene($, shown) },
    ],
  })
  if (type === undefined || type.key === "type-random") return columns
  const theme = type.key === "type-all" ? "" : type.key.slice(5)
  // A dimmed type's scenes list as they would under All.
  const typeLook: Look = type.dim === true ? "all" : look
  // Every scene of the type and kind, at any look: inside a type the look
  // dims what it hides and drops nothing (src/MENU-DESIGN.md), and Enter on a
  // dimmed scene sets the look to All.
  const every = ENTRIES.filter(entry => (theme === "" || entry.theme === theme) && hasShow(entry, show))
  const fits = (entry: Entry): boolean => canShow(entry, typeLook)
  const entries = every.filter(fits)
  // Under Replays the sports are their four replays, listed as scenes.
  if (theme !== "" && show !== "replay" && ENTRIES.some(entry => entry.theme === theme && sportOf(entry.id) !== undefined)) {
    sportsColumns($, add, entries, theme, typeLook, show)
    return columns
  }
  if (theme !== "" && every.some(isKalshi)) {
    kalshiColumns($, add)
    return columns
  }
  if (theme !== "" && every.length > 0 && every.every(isSkyView)) {
    skyColumns($, add, every, fits, theme)
    return columns
  }
  if (theme !== "" && every.length > 0 && every.every(isAirEntry)) {
    airColumns($, add, every, fits, theme)
    return columns
  }
  const grandmasters = every.length === 1 && every[0]?.id === "grandmasters" ? every[0] : undefined
  if (theme !== "" && grandmasters !== undefined) {
    grandmasterColumns($, add, grandmasters, show, typeLook)
    return columns
  }
  if (theme !== "" && every.length > 0 && every.every(isEarthEntry)) {
    earthColumns($, add, every, fits, theme)
    return columns
  }
  if (theme !== "" && every.some(entry => entry.live === FINDMY_ID)) {
    findmyColumns($, add, every)
    return columns
  }
  if (theme !== "" && every.length > 0 && every.every(entry => entry.live === "net")) {
    netColumns($, add, every)
    return columns
  }
  // A type whose scenes come in two or more styles: Style, then Busy and the
  // scenes of the style chosen; under All styles each scene says its style.
  const styles = theme === "" ? [] : [...new Set(every.map(entry => entry.style).filter((style): style is string => style !== undefined))]
  let style = ""
  if (styles.length > 1) {
    const styleItem = add({
      id: `style-${theme}`,
      title: "Style",
      items: [
        { key: "style-all", label: "All styles", note: `${entries.length} scenes` },
        ...styles.map(each => {
          const count = entries.filter(entry => entry.style === each).length
          const dim = count === 0
          return {
            key: `style-${each}`,
            label: each,
            note: dim ? onlyIn(every.filter(entry => entry.style === each)) : `${count} ${count === 1 ? "scene" : "scenes"}`,
            isCurrent: applied?.theme === theme && applied.style === each,
            holds: placed?.theme === theme && placed.style === each,
            ...(dim ? { dim } : {}),
          }
        }),
        { key: "style-random", ...random(), enter: randomScene($, entries) },
      ],
    })
    if (styleItem === undefined || styleItem.key === "style-random") return columns
    style = styleItem.key === "style-all" ? "" : styleItem.key.slice(6)
  }
  const allStyles = styles.length > 1 && style === ""
  const everyOfStyle = style === "" ? every : every.filter(entry => entry.style === style)
  const ofStyle = everyOfStyle.filter(fits)
  // Busy's levels are every level the type has; one with nothing at the look is dimmed.
  const levels = [...new Set(everyOfStyle.map(entry => entry.busy))].sort()
  // A saved level this type has no scene at is never applied to it.
  const saved = (levels as number[]).includes(settings.busy) ? settings.busy : 0
  let busy = 0
  if (levels.length > 1) {
    const onBusy = placed !== undefined && placed.busy === saved ? saved : 0
    const busyItem = add({
      id: `busy-${theme}${style === "" ? "" : `-${style}`}`,
      title: "Busy",
      items: [
        ...[0, ...levels].map(level => {
          const count = level === 0 ? ofStyle.length : ofStyle.filter(entry => entry.busy === level).length
          const dim = level !== 0 && count === 0
          return {
            key: `busy-${level}`,
            label: level === 0 ? "Any" : busyDots(level),
            count,
            note: dim ? `${BUSY_NAMES[level] ?? ""}, ${onlyIn(everyOfStyle.filter(entry => entry.busy === level))}` : (BUSY_NAMES[level] ?? ""),
            isCurrent: saved === level,
            holds: level === onBusy,
            ...(dim ? { dim } : {}),
            select: () => saveSettings($, { busy: level }),
          }
        }),
        { key: "busy-random", ...random(), enter: randomScene($, ofStyle) },
      ],
    })
    if (busyItem === undefined || busyItem.key === "busy-random") return columns
    busy = Number(busyItem.key.slice(5))
  }
  const scenes = ofStyle.filter(entry => busy === 0 || entry.busy === busy)
  // The scenes the look hides, dimmed after the rest, the one on show among them.
  const hidden = everyOfStyle.filter(entry => !fits(entry) && (busy === 0 || entry.busy === busy))
  const onShowScene = sceneOfDrawing(state.applied)
  const sceneRow = (entry: Entry, dim: boolean): Item => ({
    key: entry.id,
    label: theme === "" ? `${entry.theme}: ${entry.name}` : allStyles && entry.style !== undefined ? `${entry.style}: ${entry.name}` : entry.name,
    note: `${busyDots(entry.busy)} ${entry.blurb}${looksOf(entry).length === 1 ? `, ${looksOf(entry)[0]} only` : ""}`,
    isCurrent: onShowScene === entry.id,
    ...(dim ? { dim } : {}),
    enter: () => finish($, entry.id),
  })
  const sceneItem = add({
    id: `scene-${theme}${style === "" ? "" : `-${style}`}-${busy}`,
    title: "Scene",
    items: [
      // a shuffle keeps to a type, not a style, so a style has no "All, in turn"
      ...(scenes.length > 1 && (styles.length < 2 || allStyles)
        ? [{
            key: "scene-turn",
            label: "All, in turn",
            note: `a new one every ${turnEvery(settings)} minutes`,
            isCurrent: settings.shuffle.every > 0 && settings.shuffle.within === "type" && settings.type === theme && (settings.shuffle.busy ?? 0) === busy,
            enter: async () => {
              await saveSettings($, { type: theme, shuffle: { every: turnEvery(settings), within: "type", busy: busy === 0 ? undefined : busy } })
              await $.ui.close({ id: PICKER })
            },
          }]
        : []),
      ...scenes.map(entry => sceneRow(entry, false)),
      ...hidden.map(entry => sceneRow(entry, true)),
      { key: "scene-random", ...random(), enter: randomScene($, scenes.length > 0 ? scenes : hidden) },
    ],
    ...(scenes.length === 0 && hidden.length === 0 ? { message: "Nothing of this kind at this busy level." } : {}),
  })
  const lichess = ENTRIES.find(entry => entry.live === "lichess")
  if (lichess !== undefined && sceneItem?.key === lichess.id) channelColumn($, add, lichess)
  const picked = entryOf(sceneItem?.key)
  const withOptions = sceneWithOptions(sceneItem?.key)
  if (withOptions !== undefined) for (const option of withOptions.options ?? []) if (optionColumn($, add, withOptions, option, show, typeLook) === undefined) break
  if (picked !== undefined && isChessPick(picked)) chessColumn($, add, picked)
  if (picked?.live === "dsn") dsnColumn($, add, picked)
  return columns
}

// A chess board scene that plays several games (hooks/boards.ts): every game
// in turn, from the first, or the game to start on, listed once the scene has
// been drawn; Enter writes chess.<scene> and shows it.
function chessColumn($: EngineInterface, add: (column: Column) => Item | undefined, entry: Entry): void {
  const isTurn = chessChoiceOf(state.raw, entry.id) === undefined
  const said = nowMessage(entry.id, ["game"])
  add({
    id: `chess-${entry.id}`,
    title: "Game",
    items: [
      { key: "chess-turn", label: "Every game in turn", note: "from the first, each once, then again", isCurrent: isTurn, enter: async () => {
        if (!isTurn) await saveSettings($, { feeds: { chess: { [entry.id]: undefined } } })
        await finish($, entry.id)
      } },
      ...nowRows($, entry.id, ["game"]),
    ],
    ...(said === undefined ? {} : { message: said }),
  })
}

// The Deep Space Network: every spacecraft in contact, or the one the drawing
// marks (dsn.follow), from what it shows now.
function dsnColumn($: EngineInterface, add: (column: Column) => Item | undefined, entry: Entry): void {
  const own = isObject(state.raw.dsn) ? state.raw.dsn : {}
  const isAll = typeof own.follow !== "string" || own.follow === ""
  const said = nowMessage(entry.id, ["craft"])
  add({
    id: "dsn-craft",
    title: "Spacecraft",
    items: [
      { key: "craft-all", label: "All in contact", note: "every spacecraft a dish talks to now", isCurrent: isAll, enter: async () => {
        if (!isAll) await saveSettings($, { feeds: { dsn: { follow: undefined } } })
        await finish($, entry.id)
      } },
      ...nowRows($, entry.id, ["craft"]),
    ],
    ...(said === undefined ? {} : { message: said }),
  })
}

// Lichess TV's channel (settings' lichess.channel), the top-rated game by
// default; each row says whose game it features now when the scene is on show.
function channelColumn($: EngineInterface, add: (column: Column) => Item | undefined, entry: Entry): void {
  const saved = isObject(state.raw.lichess) ? state.raw.lichess.channel : undefined
  const chosen = LICHESS_TV_CHANNELS.find(each => each === saved) ?? "best"
  const featured = new Map((nowHeld?.scene === entry.id ? (nowHeld.sections.find(section => section.id === "channel")?.items ?? []) : []).map(item => [item.id, item.note] as const))
  add({
    id: "lichess-channel",
    title: "Channel",
    items: LICHESS_TV_CHANNELS.map(channel => ({
      key: `channel-${channel}`,
      label: CHANNEL_NAMES[channel],
      note: featured.get(`channel:${channel}`) ?? (channel === "best" ? "the top-rated game on Lichess now, of any channel" : `Lichess TV's ${CHANNEL_NAMES[channel].toLowerCase()} game`),
      isCurrent: channel === chosen,
      enter: async () => {
        if (channel !== chosen) await saveSettings($, { feeds: { lichess: { channel: channel === "best" ? undefined : channel } } })
        await finish($, entry.id)
      },
    })),
  })
}

// Shuffle, a row of the Show column: how often, then from what.
function shuffleColumns($: EngineInterface, add: (column: Column) => Item | undefined): void {
  const settings = state.settings
  const every = add({
    id: "shuffle-every",
    title: "Every",
    items: EVERY.map(minutes => ({
      key: `every-${minutes}`,
      label: minutes === 0 ? "Off" : minutes < 60 ? `${minutes} minutes` : `${minutes / 60} ${minutes === 60 ? "hour" : "hours"}`,
      isCurrent: settings.shuffle.every === minutes,
      ...(minutes === 0 ? { enter: () => saveSettings($, { shuffle: { every: undefined } }).then(() => $.ui.close({ id: PICKER })) } : {}),
    })),
  })
  const minutes = Number(every?.key.slice(6) ?? 0)
  if (minutes === 0) return
  add({
    id: "shuffle-within",
    title: "From",
    items: WITHINS.map(within => ({
      key: `within-${within}`,
      label: WITHIN_NAMES[within],
      ...(within === "type" ? { note: settings.type === "" ? "every type" : settings.type } : within === "look" ? { note: LOOK_NAMES[settings.look] } : {}),
      isCurrent: settings.shuffle.every > 0 && settings.shuffle.within === within,
      enter: async () => {
        await saveSettings($, { shuffle: { every: minutes, within, busy: undefined } })
        await $.ui.close({ id: PICKER })
      },
    })),
  })
}

// What the columns now on screen need loaded: a league's teams, a search's
// markets (after the typing rests a moment), the place.
async function load($: EngineInterface, columns: readonly Column[]): Promise<void> {
  await readNow($)
  await readPlaceFile($)
  for (const column of columns) {
    const item = chosen(column)
    const sport = SPORT_ORDER.find(each => column.id === `game-${each}`)
    if (sport !== undefined && (item?.key === "game-team-home" || item?.key === "game-team-away")) {
      startTeams($, teamFor(sport, item.key === "game-team-away" ? "away" : "home").league)
      if (sport !== "soccer") startTeams($, LEAGUES[sport][0] as League)
    }
    if (column.id.startsWith("league-soccer-") && item !== undefined) {
      const league = LEAGUES.soccer.find(each => item.key === `league-${each.id}`)
      if (league !== undefined) startTeams($, league)
    }
    if (column.id === "how" && item?.key === "how-search") {
      const query: How = { query: typed.get("how") ?? "", games: true }
      if (!browsed.has(howKey(query))) {
        void $.clock.sleep(350).then(() => {
          if (cursor.get("how") === "how-search" || chosen(column)?.key === "how-search") startBrowse($, query)
        })
      }
    }
    if (column.id === "place-at") await readPlaces($)
    if (column.id === "air-tower") {
      await storedPlace($)
      await readAirWorld($)
    }
    if (column.id === "air-area") {
      await readAirWorld($)
      await readPlaces($)
    }
  }
}

// ---------- moving ----------

// Enter: a typed search or place first, then the last column's choice.
async function enter($: EngineInterface): Promise<void> {
  const columns = columnsOf($)
  const column = columns[focus]
  const text = column === undefined ? "" : (typed.get(column.id) ?? "")
  if (column?.text === "search" && text !== "" && (inField || chosen(column)?.key === "how-search")) {
    cursor.set(column.id, "how-search")
    startBrowse($, { query: text, games: true })
    focus = Math.min(focus + 1, columnsOf($).length - 1)
    inField = false
    return
  }
  // A callsign, an airport's code, an area or words typed in its field; what
  // it does not take stays there, with the reason.
  if (column?.submit !== undefined && text !== "" && inField) {
    await column.submit(text)
    return
  }
  const own = column?.isSetting === true ? chosen(column) : undefined
  if (own?.enter !== undefined) {
    await own.enter()
    return
  }
  const last = columns[columns.length - 1]
  const item = last === undefined ? undefined : chosen(last)
  await item?.enter?.()
}

// A press: choose it there, and in the last column apply it.
async function press($: EngineInterface, columnId: string, key: string): Promise<void> {
  let columns = columnsOf($)
  const index = columns.findIndex(column => column.id === columnId)
  const item = columns[index]?.items.find(each => each.key === key)
  if (item === undefined) return
  focus = index
  inField = false
  if (cursor.get(columnId) !== key) {
    cursor.set(columnId, key)
    await item.select?.()
  }
  columns = columnsOf($)
  if (columns[columns.length - 1]?.id === columnId || item.opensField === true) await item.enter?.()
}

// A change of a column's text: a filter starts its list over, and a search
// looks markets up once the typing rests.
function textChanged($: EngineInterface, id: string, value: string): void {
  const column = columnsOf($).find(each => each.id === id)
  if (column?.text === "filter") cursor.delete(id)
  if (column?.text === "search") {
    if (value === "") {
      if (cursor.get(id) === "how-search") cursor.delete(id)
      return
    }
    cursor.set(id, "how-search")
    void $.clock.sleep(400).then(() => {
      if (typed.get(id) === value) startBrowse($, { query: value, games: true })
    })
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

// What the Client posted: the whole of what the person is doing there.
export async function receive($: EngineInterface, data: unknown): Promise<void> {
  const posted = isObject(data) ? data : {}
  notice = undefined
  if (isObject(posted.text)) {
    for (const [id, value] of Object.entries(posted.text)) {
      if (typeof value !== "string" || (typed.get(id) ?? "") === value) continue
      if (value === "") typed.delete(id)
      else typed.set(id, value)
      textChanged($, id, value)
    }
  }
  // Each column's choice in turn, left to right: a change there changes what
  // the columns to its right are.
  if (isObject(posted.chosen)) {
    let columns = columnsOf($)
    for (let index = 0; index < columns.length; index++) {
      const column = columns[index] as Column
      const wanted = posted.chosen[column.id]
      if (typeof wanted !== "string" || wanted === chosen(column)?.key) continue
      const item = column.items.find(each => each.key === wanted)
      if (item === undefined) continue
      cursor.set(column.id, wanted)
      await item.select?.()
      columns = columnsOf($)
    }
  }
  if (typeof posted.focus === "number") focus = Math.max(0, Math.min(Math.floor(posted.focus), columnsOf($).length - 1))
  if (typeof posted.inField === "boolean") inField = posted.inField
  // "/" opens Find, typed into at once; leaving it puts the columns back.
  if (posted.find === true && !finding) {
    finding = true
    typed.delete("find")
    focus = 0
    inField = true
  } else if (posted.find === false && finding) {
    finding = false
    typed.delete("find")
    focus = 0
    inField = false
  }
  if (typeof posted.jump === "string" && finding) await jumpTo($, posted.jump)
  // g: the sport on show between its simulated game and the real one, as
  // /themes game does alone; the Game column's highlight follows the change,
  // and a flip that changes nothing says why.
  if (posted.game === true && !finding) {
    const now = () => `${state.applied}|${JSON.stringify(state.settings.live)}`
    const was = now()
    const said = await gameCommand($, [])
    if (now() === was) notice = said
    for (const sport of SPORT_ORDER) cursor.delete(`game-${sport}`)
  }
  const pressed = isObject(posted.press) ? posted.press : undefined
  if (pressed !== undefined && typeof pressed.column === "string" && typeof pressed.key === "string") await press($, pressed.column, pressed.key)
  else if (posted.enter === true) await enter($)
  if (typeof posted.seq === "number") seq = Math.max(seq, posted.seq)
  await load($, columnsOf($))
}

// The top line: every filter in force, and how many scenes they leave.
export function summaryOf(columns: readonly Column[]): { filters: string; count: string } {
  const settings = state.settings
  const busy = columns.find(column => column.id.startsWith("busy-"))
  const level = Number(busy === undefined ? 0 : (chosen(busy)?.key.slice(5) ?? 0))
  const filters = [`Look ${LOOK_NAMES[settings.look]}`, `Show ${SHOW_NAMES[showNow]}`, ...(Number.isInteger(level) && level > 0 ? [`Busy ${busyDots(level)}`] : [])]
  return { filters: filters.join(" · "), count: `${listed({ ...settings, busy: 0 }, "").filter(entry => hasShow(entry, showNow)).length} of ${ENTRIES.length}` }
}

// The columns as plain data for the Client.
export function model($: EngineInterface, isTerminal: boolean): JsonValue {
  const columns = columnsOf($)
  focus = Math.max(0, Math.min(focus, columns.length - 1))
  // What g does now (hooks/game.ts), for the hint row.
  const game = gameHint()
  return {
    seq,
    focus,
    inField,
    isTerminal,
    summary: summaryOf(columns),
    text: Object.fromEntries(typed),
    ...(notice === undefined ? {} : { notice }),
    // what g does now, for the hint row: "simulated" or "follow SF"
    ...(game === undefined ? {} : { game }),
    columns: columns.map(column => {
      const current = chosen(column)
      return {
        id: column.id,
        title: column.title,
        ...(column.text === undefined ? {} : { text: column.text }),
        ...(column.message === undefined ? {} : { message: column.message }),
        ...(current === undefined ? {} : { chosen: current.key }),
        items: column.items.map(item => ({
          key: item.key,
          label: item.label,
          ...(item.count === undefined ? {} : { count: item.count }),
          ...(item.note === undefined ? {} : { note: item.note }),
          ...(item.swatch === undefined ? {} : { swatch: item.swatch }),
          ...(item.isCurrent === true ? { current: true } : {}),
          ...(item.dim === true ? { dim: true } : {}),
        })),
      }
    }),
  }
}

// Every column's highlight on a scene's place, the one on show unless Find
// names another, and the focus on the last column that holds it.
function placeOn($: EngineInterface, id?: string): void {
  target = id
  let columns = columnsOf($)
  let last = 0
  for (let index = 0; index < columns.length; index++) {
    const column = columns[index] as Column
    const item = column.items.find(each => each.holds === true) ?? column.items.find(each => each.isCurrent === true)
    if (item === undefined) break
    cursor.set(column.id, item.key)
    if (column.text !== "place") last = index
    columns = columnsOf($)
  }
  target = undefined
  focus = last
}

// While the picker is open, what another menu, a chat's /themes or the
// runtime writes (the scene on show, the settings, what the scene shows now,
// the place) draws it again within a second, so the rows marked ● are what is
// in force and the planes, markets and scores it lists move with no key.
let watch: ReturnType<EngineInterface["clock"]["every"]> | undefined
const shownKey = (): string => `${state.applied ?? ""}|${JSON.stringify(state.raw)}|${JSON.stringify(nowHeld?.sections ?? null)}|${nowHeld?.waiting ?? ""}|${placeWords(placeHeld)}`
function watchPicker($: EngineInterface): void {
  watch?.cancel()
  let seen = shownKey()
  watch = $.clock.every(1000, () => {
    void (async () => {
      const panes = await $.ui.panes().catch(() => undefined)
      if (Array.isArray(panes) && !panes.some(pane => pane.id === PICKER)) {
        watch?.cancel()
        watch = undefined
        return
      }
      await readNow($)
      await readPlaceFile($)
      const now = shownKey()
      if (now === seen) return
      seen = now
      redraw($)
    })()
  })
}

// Opens the picker on the scene on show, focused on its last column; for the
// Kalshi market, straight at its search field.
export async function openPicker($: EngineInterface, at?: "kalshi") {
  cursor.clear()
  typed.clear()
  pending.clear()
  focus = 0
  inField = false
  finding = false
  notice = undefined
  await readNow($)
  await readPlaceFile($)
  const kalshi = ENTRIES.find(isKalshi)
  if (at === "kalshi" && kalshi !== undefined) {
    const show = hasShow(kalshi, state.settings.show) ? state.settings.show : ""
    cursor.set("show", showKey(show))
    cursor.set(typeColumnId(show), `type-${kalshi.theme}`)
    focus = Math.max(0, columnsOf($).findIndex(column => column.id === "how"))
    inField = true
  } else {
    // Every Air traffic view has an Airport column, so the airports are read first.
    if (AIR_SCENES.includes(state.applied ?? "")) {
      await storedPlace($)
      await readAirWorld($)
    }
    placeOn($)
  }
  const opened = await $.ui.open({ id: PICKER, title: "Themes", focus: true, closeOnEscape: true, rows: 24 })
  await load($, columnsOf($))
  watchPicker($)
  return opened
}

const clip = (text: string, width: number): string => (text.length <= width ? text : `${text.slice(0, Math.max(1, width - 1))}…`)

export const registerPicker = (on: Parameters<Register>[0]): void => {
  on("ui.render", { component: "Pane", requestId: PICKER }, async ($, e) => {
    const props = e.props as { bodyColumns?: number; scroll?: { bodyRows?: number } }
    // The terminal and the desktop app run the columns at the surface, keys and all.
    if (e.surface === "terminal" || e.surface === "desktop") {
      const { Box, Client } = $.ui.resolve(e)
      const width = Math.max(40, Math.floor(props.bodyColumns ?? 120))
      const height = Math.max(10, Math.floor(props.scroll?.bodyRows ?? 24))
      return (
        <Box flexDirection="column">
          <Client key="picker" module="./picker-client.ts" props={model($, e.surface === "terminal")} width={width} height={height} autoFocus />
        </Box>
      )
    }
    // Elsewhere (the phone, an editor), the columns as buttons, one under another.
    const { Box, Button, Text } = $.ui.resolve(e)
    const columns = columnsOf($)
    return (
      <Box flexDirection="column">
        {columns.map(column => {
          const current = chosen(column)
          return (
            <Box key={`column-${column.id}`} flexDirection="column">
              <Text bold>{column.title}</Text>
              {column.message === undefined ? null : <Text dimColor>{column.message}</Text>}
              {column.items.map(item => (
                <Button key={item.key} onPress={() => press($, column.id, item.key).then(() => load($, columnsOf($))).then(() => redraw($))}>
                  {item === current ? "› " : "  "}
                  {item.isCurrent === true ? "● " : ""}
                  {item.dim === true ? <Text dimColor>{clip(item.label, 60)}</Text> : clip(item.label, 60)}
                  {item.note === undefined ? "" : <Text dimColor> {clip(item.note, 60)}</Text>}
                </Button>
              ))}
            </Box>
          )
        })}
      </Box>
    )
  })

  on("ui.close", { id: PICKER }, async ($, e, next) => {
    watch?.cancel()
    watch = undefined
    return next(e)
  })

  // What the Client posts: take it in, and hand it the columns as they now stand.
  on("ui.message", { requestId: PICKER }, async ($, e, next) => {
    if (e.element !== "picker") return next(e)
    await receive($, e.data)
    return { props: model($, e.surface === "terminal") }
  })
}

// For the commands: the scene a one-off random pick lands on, from the
// settings' look, and the type when one is chosen. Busy narrows only the
// pickers' lists, so it plays no part.
export function randomFromSettings(scope: "type" | "look" | "all"): Entry | undefined {
  const settings = { ...state.settings, busy: 0 }
  const pool = scope === "all" ? ENTRIES : listed(settings, scope === "type" ? settings.type : "")
  return randomOf(pool)
}

