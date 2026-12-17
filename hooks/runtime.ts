import type { EngineInterface, JsonValue, ThemeSetArgs, ThemeStyle } from "claude-code"

import { ENTRIES, FIELDS, FORMS } from "./catalog"
import type { Entry } from "./catalog"
import { FEEDS } from "./feeds"
import type { Feed, FeedContext, SharedFiles } from "./feeds"
import { browseKalshi } from "./kalshi"
import type { KalshiBrowse, KalshiData } from "./kalshi"
import { CALLOUT_MS, boardKey, boardLine, calloutOf, carrySituation, dressBoard, gamesToday, gameToday, latestFinal, nextLine, pollDelay, removeGroup, replaceGroup, scheduleBoard, scheduleTurn, scheduleUrl, scoreboardGroup, scoreboardUrl, situationGroup, tickerPages, withCallout, withScoreboard, withTicker } from "./live"
import { FINAL_MS, endOf, finalText, withBadge } from "./live"
import type { Badge, Board } from "./live"
import { calloutsOf, isDefaultStrip, lengthOf, patched, rawOf, serialized, settingsOf, stripOf, windowOf } from "./settings"
import type { Look, Patch, Settings, Strip, Window } from "./settings"
import { heardPlanes, loadedWorld } from "./air"
import { gmName, gmNow, gmSource, isGrandmasters } from "./grandmasters"
import type { Moment } from "./grandmasters"
import { noteNet } from "./net"
import { nowOf } from "./now"
import type { NowFile } from "./now"
import { freshSeed } from "./seed"
import { readTables, setVarying, showingName, showingSource, showsAnew } from "./showings"
import type { TableStore } from "./showings"
import { chessName, chessSource, isChessPick } from "./boards"
import { drawingsOf, drawnFor, fitsLook, formOf, sceneWithOptions } from "./forms"
import { renderSky, sunAltitude } from "./sky"
import type { SkyData, SkyKind } from "./sky"
import { skyOverlay } from "./satellites"
import { skySettingsOf } from "./settings"
import { inSeason, localDay, localStart } from "../src/themes/holidays"
import { LEAGUES, RANDOM, RANDOM_TEAM_MS, TEAMS_LAST_MS, cacheOf, findTeam, groupsUrl, isReplay, leagueOf, parseGroups, parseTeams, randomTeam, seeded, sportOf, swapTeams, teamsUrl } from "./teams"
import type { Group, League, Sport, Team, TeamsCache } from "./teams"

// The switcher's state and everything it draws, kept as light as it can be:
// every drawn scene is built ahead of time (src/build.mjs) into a file in
// scenes/, read once when it is first drawn. Nothing fetches, polls or parses
// unless a scene that needs it is on show or the picker asks; a session start
// reads the choice and the settings and nothing else.
//
// The choice (`.themes-choice`) and the settings (`.themes-settings.json`,
// src/SETTINGS.md) sit in the settings folder (sharedDir below), so other
// tools switch them too. Every open session checks both once a second and applies a change at
// once. The app redraws a backdrop only when its scene's name changes, so a
// scene drawn from live data or the person's choices carries them in its name:
// a sky its ten-minute slot, place and look; a sports scene a short hash of its
// teams and its live score; a live feed's scene (hooks/feeds.ts: Kalshi, and
// whatever else plugs in) a hash of its drawing.

export const OFF = "off"
export const SKY_EVERY_MS = 10 * 60 * 1000
// Lower Manhattan until /themes here <latitude> <longitude> moves it.
export const HOME_PLACE = { lat: 40.71, lon: -74.01 }
const RETRY_MS = 2 * 60_000

export type Place = { lat: number; lon: number }
// `init` is for a POST (the Network scene's upload test); every other fetch is a GET.
export type Get = (url: string, init?: { method?: string; body?: string }) => Promise<string>

export const CHOICES: readonly string[] = [...ENTRIES.map(entry => entry.id), OFF]
// A saved choice: a listed scene, off, or a form of a scene with options
// (hooks/forms.ts), saved before the merge or by a shuffle, which draws that form.
export const isChoice = (id: string): boolean => CHOICES.includes(id) || formOf(id) !== undefined
export const DEFAULT_CHOICE = ENTRIES[0]?.id ?? OFF

// A form of a scene with options (hooks/forms.ts) is found by its id too: a
// saved choice from before the merge, a shuffle's pick, or what is drawn now.
export const entryOf = (choice: string | undefined): Entry | undefined => ENTRIES.find(entry => entry.id === choice) ?? formOf(choice)
const SKY_KINDS: ReadonlySet<string> = new Set(["constellations", "planets", "horizon", "daylight"])
export const isKalshi = (entry: Entry | undefined): boolean => entry?.live === "kalshi"
export const isSky = (entry: Entry | undefined): boolean => entry?.live !== undefined && SKY_KINDS.has(entry.live)
export const feedOf = (entry: Entry | undefined): Feed | undefined => (entry?.live === undefined ? undefined : FEEDS.find(feed => feed.kind === entry.live))

export function labelOf(choice: string): string {
  const entry = entryOf(choice)
  return entry === undefined ? "Off" : `${entry.theme}: ${entry.name}`
}

// The windows a scene can show in: its own one, the one mode its palette
// gives, or both.
export function looksOf(entry: Entry): readonly ("light" | "dark")[] {
  // a scene with forms: the windows any of them shows in
  if (entry.looks !== undefined) return entry.looks
  if (entry.scheme !== undefined) return [entry.scheme]
  const inputs = (entry.colors as { inputs?: Record<string, unknown> } | undefined)?.inputs
  const modes = inputs === undefined ? [] : (["light", "dark"] as const).filter(mode => mode in inputs)
  return modes.length === 1 ? modes : ["light", "dark"]
}

// A scene that follows the computer's window: drawn both ways, and not a scene
// with options whose drawings each keep their own (oneWay, Grandmasters).
export const isTwoWay = (entry: Entry): boolean => looksOf(entry).length === 2 && entry.oneWay !== true

// Nothing can read the computer's appearance, so "system" lists only scenes
// that follow it themselves; "light" and "dark" list the scenes made for that
// window and the two-way ones, and a oneWay scene under each its drawings have.
export const canShow = (entry: Entry, look: Look): boolean => (look === "all" ? true : look === "system" ? isTwoWay(entry) : looksOf(entry).includes(look))

// What the pickers list: the scenes the look can show, of the type and at the
// busy level chosen (0 for any).
export function listed(settings: Pick<Settings, "look" | "type" | "busy">, type = settings.type): Entry[] {
  return ENTRIES.filter(entry => canShow(entry, settings.look) && (type === "" || entry.theme === type) && (settings.busy === 0 || entry.busy === settings.busy))
}

export function hashOf(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

// A one-off random pick, from a fresh seed rather than Math.random alone.
export function randomOf<T>(items: readonly T[]): T | undefined {
  return items.length === 0 ? undefined : items[freshSeed() % items.length]
}

type State = {
  sharedDir?: string
  applied?: string
  appliedScene?: string
  appliedOverride?: string
  seenChoice?: number
  // When the scene on show was first chosen, shared by every open chat through
  // .themes-game.json: saving the same choice again (a menu re-applying it)
  // keeps the whole game where it is; only a new scene starts at kickoff.
  gameAnchor?: { scene: string; since: number }
  seenSettings?: number
  settings: Settings
  raw: Record<string, unknown>
  // whether the scene is on show: the last set reached a client that draws
  // themes, or a desktop or mobile app is attached or asked for the backdrop;
  // and why the last set was not drawn, when it was not
  isShown: boolean
  notDrawn?: string
  place?: { place: Place; at: number }
  teams?: TeamsCache
  // the followed game, by `league|team`: the board to show, or `isNone` when
  // the team's schedule has no final this season or last; none for the key
  // while its first lookup has not answered; and the team's next game, for the
  // situation bar
  game?: { key: string; board?: Board; isNone?: boolean; next?: Board; endedAt?: number }
  // every game on the followed team's league's scoreboard at the last poll,
  // by the same key, for the pickers' "On screen now"
  today?: { key: string; boards: Board[] }
  // what .themes-now.json last said, without its time, and when it was looked at
  nowText?: string
  nowAt?: number
  // the big play last called out over the field, shown until `until`
  callout?: { key: string; word: string; color?: string; until: number }
  // each fetch the mod made, newest last (FETCHES_KEPT of them), and the last
  // failure for each host; each team list's failures, by league path, and
  // when it may be asked for again
  fetches: FetchNote[]
  fetchErrors: Record<string, FetchNote>
  teamFailures: Record<string, { count: number; until: number; error: string }>
  // what last went wrong writing a file, by file, and in a tick
  fileErrors: Record<string, string>
  tickError?: { at: number; error: string }
  // when live data was last asked for, the backdrop last drawn, the status
  // file last written and the surfaces last read
  lastPoll?: number
  drawnAt?: number
  statusAt?: number
  surfacesAt?: number
  // the User-Agent every fetch sends, whether ESPN's answers show the host
  // sent it (true after a 2xx, false after a 403), and whether ESPN is being
  // asked through curl because the host did not
  userAgent?: string
  isAgentHonoured?: boolean
  isEspnViaCurl?: boolean
  // the followed team's schedule as served (this season's, and last season's
  // when this one has no final yet), read again after SCHEDULE_MS
  schedule?: { key: string; texts: string[]; at: number }
  // each feed's last data, by kind, keyed by what it was loaded for; and each
  // feed scene's last drawing, by id
  feeds: Record<string, { key: string; data: unknown; version: number }>
  drawings: Record<string, { key: string; svg: string; name: string }>
  // counts team lists arriving, so drawings that use them are made again
  teamsVersion: number
  // the shuffle's slot and settings as this session last saw them
  shuffle?: { slot: number; key: string }
  // the choice file's choice and when it was written, as last read: what is
  // shown is this, or the holiday in season (seasonalChoice)
  chosen?: { choice: string; at: number }
  pollKey?: string
  nextPoll: number
  isPolling: boolean
}

export const state: State = {
  settings: settingsOf({}),
  raw: {},
  isShown: false,
  nextPoll: 0,
  isPolling: false,
  feeds: {},
  drawings: {},
  teamsVersion: 0,
  fetches: [],
  fetchErrors: {},
  teamFailures: {},
  fileErrors: {},
}

// One fetch the mod made: the address without its query, when, and the
// answer's status or what went wrong.
export type FetchNote = { url: string; at: number; status?: number; error?: string; via?: "curl" }
const FETCHES_KEPT = 20

function debug($: EngineInterface, text: string): void {
  $.ui.log(`themes: ${text}`, { to: "debug" })
}

// The settings folder: ~/.config/claude-themes, or $CLAUDE_THEMES_DIR. It is
// the mod's own and outside its code, because an installed copy sits in the
// plugin cache, which every update replaces, and a session reloads a mod whose
// folder it watches on every write there. The files used to sit beside the
// mod's real folder (a mod loaded through a link resolves the link first). A
// choice or settings found there and not here are copied over once, and
// without a home folder that old place is still used.
const CARRIED = [".themes-choice", ".themes-settings.json", ".themes-location"]

export async function sharedDir($: EngineInterface): Promise<string> {
  if (state.sharedDir === undefined) {
    const stat = await $.fs.stat($.plugin.root, { resolve: true }).catch(() => undefined)
    const old = (stat?.realPath ?? $.plugin.root).replace(/\/[^/]+\/?$/, "")
    // a host or a test that keeps the environment from the mod reads as unset
    const unset = (value: Promise<string | undefined>) => value.catch(() => undefined)
    const home = (await unset($.env.get("HOME"))) ?? (await unset($.env.get("USERPROFILE")))
    const dir = ((await unset($.env.get("CLAUDE_THEMES_DIR"))) || (home ? `${home.replace(/\/+$/, "")}/.config/claude-themes` : "")).replace(/\/+$/, "")
    state.sharedDir = dir === "" ? old : await carriedOver($, old, dir)
  }
  return state.sharedDir
}

async function carriedOver($: EngineInterface, old: string, dir: string): Promise<string> {
  const holds = async (folder: string) => (await Promise.all(CARRIED.slice(0, 2).map(name => modifiedAt($, `${folder}/${name}`)))).some(at => at > 0)
  if (dir === old || (await holds(dir)) || !(await holds(old))) return dir
  try {
    for (const name of CARRIED) {
      const text = await readOrUndefined($, `${old}/${name}`)
      if (text !== undefined) await $.fs.write(`${dir}/${name}`, text)
    }
    return dir
  } catch {
    return old
  }
}

export async function choicePath($: EngineInterface): Promise<string> {
  return `${await sharedDir($)}/.themes-choice`
}
export async function settingsPath($: EngineInterface): Promise<string> {
  return `${await sharedDir($)}/.themes-settings.json`
}
async function teamsPath($: EngineInterface): Promise<string> {
  return `${await sharedDir($)}/.themes-teams.json`
}
async function placePath($: EngineInterface): Promise<string> {
  return `${await sharedDir($)}/.themes-location`
}
export async function statusPath($: EngineInterface): Promise<string> {
  return `${await sharedDir($)}/.themes-status.json`
}
export async function nowPath($: EngineInterface): Promise<string> {
  return `${await sharedDir($)}/.themes-now.json`
}
async function gamePath($: EngineInterface): Promise<string> {
  return `${await sharedDir($)}/.themes-game.json`
}

// Keeps the anchor of the game on show: the first chat to see a new scene
// records when it was chosen; the others, and later saves of the same
// choice, read that record instead of the choice file's time.
async function syncAnchor($: EngineInterface, choice: string, choiceAt: number): Promise<void> {
  if (state.gameAnchor?.scene === choice) return
  const path = await gamePath($)
  try {
    const held = JSON.parse((await readOrUndefined($, path)) ?? "null") as { scene?: unknown; since?: unknown } | null
    if (held !== null && held.scene === choice && typeof held.since === "number" && Number.isFinite(held.since)) {
      state.gameAnchor = { scene: choice, since: held.since }
      return
    }
  } catch {
    // An unreadable record is written again below.
  }
  state.gameAnchor = { scene: choice, since: choiceAt }
  await $.fs.write(path, JSON.stringify(state.gameAnchor)).catch(() => undefined)
}

async function modifiedAt($: EngineInterface, path: string): Promise<number> {
  return (await $.fs.stat(path).catch(() => undefined))?.mtimeMs ?? 0
}
function readOrUndefined($: EngineInterface, path: string): Promise<string | undefined> {
  return $.fs.read(path).catch(() => undefined)
}

export async function storedChoice($: EngineInterface): Promise<string> {
  const value = (await readOrUndefined($, await choicePath($)))?.trim()
  return value !== undefined && isChoice(value) ? value : DEFAULT_CHOICE
}

// A settings file that is there but does not parse (caught mid-write by
// another tool, or mistyped) keeps the settings last read: read as none, it
// dropped every choice to the defaults, and the next save wrote that over the
// person's file. A file that is gone is the defaults.
function rawOrKept(text: string | undefined): Record<string, unknown> {
  if (text === undefined) return {}
  try {
    JSON.parse(text)
  } catch {
    return state.raw
  }
  return rawOf(text)
}

export async function loadSettings($: EngineInterface): Promise<Settings> {
  state.raw = rawOrKept(await readOrUndefined($, await settingsPath($)))
  state.settings = settingsOf(state.raw)
  return state.settings
}

// Writes a change into the file as it stands now, keeping every other key
// (another tool may have written since), and draws what it changes here at
// once; every other session follows within a second.
export async function saveSettings($: EngineInterface, patch: Patch): Promise<Settings> {
  const path = await settingsPath($)
  state.raw = patched(rawOrKept(await readOrUndefined($, path)), patch)
  state.settings = settingsOf(state.raw)
  await $.fs.write(path, serialized(state.raw))
  state.seenSettings = await modifiedAt($, path)
  await reapply($)
  return state.settings
}

export async function storedPlace($: EngineInterface): Promise<Place> {
  const now = await $.clock.now()
  if (state.place !== undefined && now - state.place.at < 60_000) return state.place.place
  let place = HOME_PLACE
  const [lat, lon] = ((await readOrUndefined($, await placePath($))) ?? "").trim().split(/\s+/).map(Number)
  if (lat !== undefined && lon !== undefined && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) place = { lat, lon }
  state.place = { place, at: now }
  return place
}

// `label` follows the two numbers when a menu chose the place: "here" (the
// current location, which the Themes app keeps) or a city's name. Every
// reader takes the two numbers and leaves the rest.
export async function savePlace($: EngineInterface, place: Place, label?: string): Promise<void> {
  await $.fs.write(await placePath($), `${place.lat} ${place.lon}${label === undefined || label.trim() === "" ? "" : ` ${label.trim()}`}\n`)
  state.place = { place, at: await $.clock.now() }
  await reapply($)
}

// The User-Agent every fetch sends: the mod by name and version, honestly.
// ESPN answers the host's own agents (`Bun/1.3.0`, `Claude-User (...)`) with
// 403 and this one with 200 (Dec 12), which is why no score reached the app.
let agent: string | undefined
export async function userAgent($: EngineInterface): Promise<string> {
  if (agent === undefined) {
    const manifest = rawOf(await readOrUndefined($, `${$.plugin.root}/.claude-plugin/plugin.json`))
    agent = typeof manifest.version === "string" && /^[\w.+-]+$/.test(manifest.version) ? `claude-themes/${manifest.version}` : "claude-themes"
    state.userAgent = agent
  }
  return agent
}

const ESPN_HOST = "site.api.espn.com"

// Every fetch the mod makes goes through here, so each is noted for /themes
// status and `.themes-status.json`, and each failure is logged to the debug
// log with the host it came from. A 403 from ESPN means the host did not send
// the mod's User-Agent; ESPN is then asked through curl, which does.
export function getter($: EngineInterface): Get {
  return async (url, init) => {
    const bare = url.replace(/[?#].*$/, "")
    const isEspn = hostOf(bare) === ESPN_HOST
    const ua = await userAgent($)
    if (isEspn && state.isEspnViaCurl === true) return curlGet($, url, bare, ua)
    const at = await $.clock.now()
    let response
    try {
      response = await $.http.fetch(url, { ...init, timeoutMs: 20_000, headers: { "User-Agent": ua } })
    } catch (error) {
      // Each fetch's timing goes to the Network scene (hooks/net.ts), which
      // keeps the host alone, so measuring the line costs no request.
      void noteNet({ url, at, end: await $.clock.now(), error: String(error) }, sharedFiles($))
      noteFetch($, { url: bare, at, error: String(error) })
      throw error
    }
    void noteNet({ url, at, end: await $.clock.now(), status: response.status, headers: response.headers, length: response.text.length }, sharedFiles($))
    noteFetch($, { url: bare, at, status: response.status })
    if (isEspn && response.ok) state.isAgentHonoured = true
    if (isEspn && response.status === 403) {
      state.isAgentHonoured = false
      return curlGet($, url, bare, ua)
    }
    if (!response.ok) throw new Error(`${response.status} from ${bare}`)
    return response.text
  }
}

// The settings folder's own files by name, for a feed or command that keeps
// something across sessions (hooks/feeds.ts SharedFiles); only names of the
// mod's own, ".themes-<word>.json", so nothing outside it is reached.
export function sharedFiles($: EngineInterface): SharedFiles {
  const path = async (name: string) => {
    if (!/^\.themes-[a-z0-9-]+\.json$/.test(name)) throw new Error(`not one of the mod's files: ${name}`)
    return `${await sharedDir($)}/${name}`
  }
  return { read: async name => readOrUndefined($, await path(name)), write: async (name, text) => $.fs.write(await path(name), text) }
}

// ESPN through curl with the mod's User-Agent, for a host that sends its own
// in place of it. Only ESPN goes this way, and only after a 403; a curl that
// fails sends the next request through the host again.
async function curlGet($: EngineInterface, url: string, bare: string, ua: string): Promise<string> {
  const at = await $.clock.now()
  let result
  try {
    result = await $.process.run(["curl", "-sS", "--max-time", "20", "-A", ua, "-w", "\n%{http_code}", url], { timeoutMs: 25_000 })
  } catch (error) {
    state.isEspnViaCurl = false
    noteFetch($, { url: bare, at, error: String(error), via: "curl" })
    throw error
  }
  const cut = result.stdout.lastIndexOf("\n")
  const status = Number(result.stdout.slice(cut + 1).trim())
  if (result.exitCode !== 0 || cut < 0 || !Number.isFinite(status) || status === 0) {
    state.isEspnViaCurl = false
    const error = `curl exited ${result.exitCode}: ${result.stderr.trim() || "no status"}`
    noteFetch($, { url: bare, at, error, via: "curl" })
    throw new Error(error)
  }
  noteFetch($, { url: bare, at, status, via: "curl" })
  state.isEspnViaCurl = status >= 200 && status < 300
  if (!state.isEspnViaCurl) throw new Error(`${status} from ${bare} (curl)`)
  return result.stdout.slice(0, cut)
}

const hostOf = (url: string): string => url.replace(/^[a-z]+:\/\//i, "").split("/")[0] ?? url

function noteFetch($: EngineInterface, note: FetchNote): void {
  state.fetches.push(note)
  if (state.fetches.length > FETCHES_KEPT) state.fetches.splice(0, state.fetches.length - FETCHES_KEPT)
  if (note.error === undefined && (note.status ?? 0) < 400) return
  state.fetchErrors[hostOf(note.url)] = note
  debug($, `fetch failed: ${note.url}: ${note.error ?? `status ${note.status}`}`)
}

// How long a team list that failed `failures` times in a row waits before it
// is asked for again: two minutes, doubling, at most half an hour.
const TEAMS_RETRY_MS = 2 * 60_000
const TEAMS_RETRY_MOST_MS = 30 * 60_000
export const teamsBackoff = (failures: number): number => Math.min(TEAMS_RETRY_MOST_MS, TEAMS_RETRY_MS * 2 ** Math.max(0, failures - 1))

// Whether a league's list failed lately and waits out its backoff now.
export const isBackingOff = (league: League, now: number): boolean => now < (state.teamFailures[league.path]?.until ?? 0)

// Why a league's list last failed, while it waits to be asked again.
export const teamsFailure = (league: League): { error: string; until: number } | undefined => state.teamFailures[league.path]

// The teams of a league: from the cache file, else from ESPN when asked to
// fetch (a picker step, a command, a scene on show that lacks them).
const fetching = new Map<string, Promise<Team[] | undefined>>()

async function teamsCache($: EngineInterface): Promise<TeamsCache> {
  state.teams ??= cacheOf(await readOrUndefined($, await teamsPath($)))
  return state.teams
}

export function cachedTeams(league: League): Team[] | undefined {
  return state.teams?.leagues[league.path]?.teams
}

export function cachedGroups(league: League): Group[] | undefined {
  return state.teams?.leagues[league.path]?.groups
}

// Whether a league's list is being fetched now.
export const isFetching = (league: League): boolean => fetching.has(league.path)

// A list that failed is not asked for again until its backoff is over
// (teamsBackoff), whoever asks; only a person's own ask (`isAsked`: a command,
// the picker's Try again) goes ahead sooner.
export async function teamsOf($: EngineInterface, league: League, mayFetch: boolean, isAsked = false): Promise<Team[] | undefined> {
  const cache = await teamsCache($)
  const held = cache.leagues[league.path]
  const now = await $.clock.now()
  if (held !== undefined && (!mayFetch || now - held.at < TEAMS_LAST_MS)) return held.teams
  if (!mayFetch) return undefined
  if (!isAsked && isBackingOff(league, now)) return held?.teams
  let pending = fetching.get(league.path)
  if (pending === undefined) {
    const failed = (error: string): Team[] | undefined => {
      const count = (state.teamFailures[league.path]?.count ?? 0) + 1
      state.teamFailures[league.path] = { count, until: now + teamsBackoff(count), error }
      debug($, `teams for ${league.path}: ${error}; asked again in ${Math.round(teamsBackoff(count) / 60_000)} min`)
      return held?.teams
    }
    pending = (async () => {
      try {
        const get = getter($)
        // A US league's conferences and divisions come with it; soccer has none.
        const [teamsText, groupsText] = await Promise.all([get(teamsUrl(league)), league.path.startsWith("soccer/") ? undefined : get(groupsUrl(league)).catch(() => undefined)])
        const teams = parseTeams(teamsText)
        if (teams.length === 0) return failed("the answer listed no teams")
        let groups: Group[] | undefined
        try {
          groups = groupsText === undefined ? undefined : parseGroups(groupsText)
        } catch {
          groups = undefined
        }
        const path = await teamsPath($)
        const fresh = cacheOf(await readOrUndefined($, path))
        fresh.leagues[league.path] = { at: now, teams, ...(groups === undefined || groups.length === 0 ? {} : { groups }) }
        state.teams = fresh
        state.teamsVersion++
        delete state.teamFailures[league.path]
        // The list is in hand even when the file cannot be written.
        try {
          await $.fs.write(path, `${JSON.stringify(fresh)}\n`)
          delete state.fileErrors[".themes-teams.json"]
        } catch (error) {
          state.fileErrors[".themes-teams.json"] = String(error)
          debug($, `writing ${path}: ${String(error)}`)
        }
        return teams
      } catch (error) {
        return failed(String(error))
      } finally {
        fetching.delete(league.path)
      }
    })()
    fetching.set(league.path, pending)
  }
  return pending
}

// A side's team as the scene shows it now: the chosen one from the cache, a
// "random" one for this half hour, or, not cached yet, its name in the
// scene's own colors.
function sideTeam(sport: Sport, side: "home" | "away", own: readonly [string, string], now: number, other?: string): Team | undefined {
  const pick = state.settings.teams[sport]
  const abbr = pick?.[side]
  if (abbr === undefined) return undefined
  const teams = cachedTeams(leagueOf(sport, pick, side))
  if (abbr.toLowerCase() === RANDOM) return teams === undefined ? undefined : randomTeam(teams, sport, side, now, other)
  return findTeam(teams, abbr) ?? { abbr, name: abbr, color: own[0], alt: own[1] }
}

// The league the followed team plays in: its side's, else the sport's.
function liveLeague(sport: Sport, team: string): League {
  const pick = state.settings.teams[sport]
  const side = pick?.home?.toLowerCase() === team.toLowerCase() ? "home" : pick?.away?.toLowerCase() === team.toLowerCase() ? "away" : undefined
  return leagueOf(sport, pick, side)
}

// A sports scene's teams and game, from the settings and what is in memory:
// the followed team's board, `isNone` when it has no recent game, neither
// while its lookup has not answered; and the followed team's own color.
type SportsParts = {
  sport: Sport
  home?: Team
  away?: Team
  follows?: string
  board?: Board
  isNone?: boolean
  color?: string
  // the team's next game, for the situation bar, and the big play being
  // called out over the field now
  next?: Board
  callout?: { word: string; color?: string }
  // which game the scoreboard is showing: SIM, LIVE, REPLAY 2017, FINAL · DEC 6
  badge: Badge
  key: string
}

// With callouts off, the scene's name says so, so the app draws it again
// without them, and the scene's whole callouts group is taken out.
const calloutsKey = (key: string): string => (calloutsOf(state.settings) ? key : `${key}|nc`)
const withoutCallouts = (svg: string): string => (calloutsOf(state.settings) ? svg : removeGroup(svg, "callouts"))

// ---------- the sports strip ----------

// Every sports scene and bare field places its strip at x="79%" with
// width="13%" (src/sports/CONTRACT.md 1): the scoreboard's svg, the field's,
// basketball's floor and frame beside the field, and soccer's lens, the
// rounded rect that clips the pitch and outlines it.
const STRIP_X = /(\s)x="79%"/
const STRIP_WIDTH = /(\s)width="13%"/
const STRIP_TAG = /<(?:svg|rect)\b[^>]*>/g
const percent = (value: number): string => `${Math.round(value * 10) / 10}%`

// The scene with its strip moved to the chosen edges: each <svg> or <rect>
// start tag that carries both the strip's x and its width takes the new ones,
// and nothing else in the document changes. Each strip svg keeps its own
// viewBox and `meet`, so a wider box shows more of the field across at the
// same scale (the scenes draw ground well past their viewBoxes), and the
// scoreboard, held by its height, stays its size, centred over the field.
export function withStrip(svg: string, strip: Strip): string {
  if (isDefaultStrip(strip)) return svg
  const x = `x="${percent(strip.left)}"`
  const width = `width="${percent(strip.right - strip.left)}"`
  return svg.replace(STRIP_TAG, tag => (STRIP_X.test(tag) && STRIP_WIDTH.test(tag) ? tag.replace(STRIP_X, `$1${x}`).replace(STRIP_WIDTH, `$1${width}`) : tag))
}

// The strip chosen now; a scene drawn in another one carries it in its name,
// so the app draws it again (the default changes no name).
const withChosenStrip = (svg: string): string => withStrip(svg, stripOf(state.settings))
function stripKey(key: string): string {
  const strip = stripOf(state.settings)
  return isDefaultStrip(strip) ? key : `${key}|strip ${strip.left}-${strip.right}`
}
// The bare fields Kalshi's field format draws as its scenery.
const FIELD_FILES: ReadonlySet<string> = new Set(Object.values(FIELDS).map(field => field.file))

// ---------- whole games ----------

// Whether a sports scene plays its whole game now (src/sports/CONTRACT.md 7):
// it has one, the length is a whole game (the default for a simulated one),
// and no shuffle is on, since under shuffle the sports play their highlights
// so the shuffle keeps moving. A replay always plays its highlights.
export function playsWhole(entry: Entry | undefined, settings: Settings): boolean {
  return entry?.full !== undefined && entry.full.files.length > 0 && !isReplay(entry.id) && lengthOf(settings, false) === "full" && settings.shuffle.every <= 0
}

// Where a whole game is, `elapsed` seconds after it began: which segment,
// how far into it, and which game since (a game plays again after FINAL).
export function segmentAt(seconds: readonly number[], elapsed: number): { index: number; at: number; game: number } {
  const total = seconds.reduce((sum, each) => sum + each, 0)
  if (total <= 0) return { index: 0, at: 0, game: 0 }
  const game = Math.floor(Math.max(0, elapsed) / total)
  let at = Math.max(0, elapsed) - game * total
  for (let index = 0; index < seconds.length; index++) {
    const length = seconds[index] ?? 0
    if (at < length || index === seconds.length - 1) return { index, at: Math.min(at, length), game }
    at -= length
  }
  return { index: 0, at: 0, game }
}

// Every open chat shows the same moment: the game began when the choice was
// last written, which picking the scene again does, so it starts at kickoff.
const anchorOf = (): number => state.gameAnchor?.since ?? state.seenChoice ?? 0
const elapsedAt = (now: number): number => Math.max(0, (now - anchorOf()) / 1000)
export const wholeAt = (entry: Entry, now: number): { index: number; at: number; game: number } | undefined =>
  playsWhole(entry, state.settings) && entry.full !== undefined ? segmentAt(entry.full.seconds, elapsedAt(now)) : undefined
// What a Grandmasters scene's game is worked out from: the settings, the
// clock, the same anchor, and the settings file's time (a chosen game's start).
async function gmMoment($: EngineInterface): Promise<Moment> {
  return { raw: state.raw, now: await $.clock.now(), anchor: anchorOf(), settingsAt: state.seenSettings ?? 0 }
}

// A segment's scene name ends in its number and its file's hash, so the name
// changes at each boundary and the app draws the next one.
const SEGMENT_TAIL = /_f(\d+)-([a-z0-9]+)$/
const fileHash = (file: string): string => /-([a-z0-9]+)\.svg$/.exec(file)?.[1] ?? "0"
export const segmentName = (base: string, entry: Entry, index: number): string => `${base}_f${index}-${fileHash(entry.full?.files[index] ?? "")}`

// The delay a drawing starts at, so it shows the moment the game is at: the
// runtime writes it into the scene's `:root{--at:0s}` rule (src/sports/segments.ts).
export const withDelay = (svg: string, seconds: number): string => svg.replace(":root{--at:0s}", `:root{--at:${seconds > 0 ? -Math.round(seconds * 1000) / 1000 : 0}s}`)

// How far into its drawing a sports scene is now: into its segment (held at
// the end if the clock has passed it), or into its loop, by the same anchor.
function delayOf(entry: Entry, index: number | undefined, now: number): number {
  const elapsed = elapsedAt(now)
  if (index !== undefined && entry.full !== undefined) {
    const seconds = entry.full.seconds
    const total = seconds.reduce((sum, each) => sum + each, 0)
    const start = seconds.slice(0, index).reduce((sum, each) => sum + each, 0)
    let into = (elapsed % total) - start
    if (into < -1) into += total
    return Math.min(Math.max(0, into), seconds[index] ?? 0)
  }
  return entry.loop !== undefined && entry.loop > 0 ? elapsed % entry.loop : 0
}

// Which game the board shows (live.ts badgeGroup): a replay's year; a
// followed game LIVE in play, or FINAL for an hour after it ends; else SIM.
export function badgeOf(entry: Entry, sport: Sport, board: Board | undefined, follows: string | undefined, endedAt: number | undefined, now: number): Badge {
  if (isReplay(entry.id)) return { kind: "replay", text: entry.year === undefined ? "REPLAY" : `REPLAY ${entry.year}` }
  if (follows !== undefined && board?.state === "in") return { kind: "live", text: "LIVE" }
  if (follows !== undefined && board?.state === "post" && now < endOf(sport, board, endedAt) + FINAL_MS) return { kind: "final", text: finalText(board) }
  return { kind: "sim", text: "SIM" }
}

function partsOf(entry: Entry, now: number): SportsParts | undefined {
  const sport = sportOf(entry.id)
  if (sport === undefined || entry.teams === undefined) return undefined
  if (isReplay(entry.id)) return { sport, badge: badgeOf(entry, sport, undefined, undefined, undefined, now), key: stripKey(calloutsOf(state.settings) ? "" : "nc") }
  // A whole game's "random" teams change with each game, not mid game.
  const whole = wholeAt(entry, now)
  const randomAt = whole === undefined ? now : anchorOf() + whole.game * RANDOM_TEAM_MS
  const follows = entry.scoreboard === undefined ? undefined : state.settings.live[sport]
  const league = follows === undefined ? undefined : liveLeague(sport, follows)
  const game = follows !== undefined && league !== undefined && state.game?.key === `${league.path}|${follows.toLowerCase()}` ? state.game : undefined
  const teams = league === undefined ? undefined : cachedTeams(league)
  const board = game?.board === undefined ? undefined : dressBoard(game.board, teams)
  const isNone = board === undefined && game?.isNone === true
  const next = game?.next === undefined ? undefined : dressBoard(game.next, teams)
  // A followed game in play dresses the players in its own two teams; between
  // games the simulated one is the followed team's next game, or its last
  // with none to come. A side with no colors of its own, not cached yet,
  // keeps the scene's.
  const dressedAs = board?.state === "in" ? board : (next ?? board)
  const real = (side: "home" | "away"): Team | undefined => {
    const one = dressedAs?.[side]
    if (one === undefined) return undefined
    return findTeam(teams, one.abbr) ?? (one.isColorless === true ? undefined : { abbr: one.abbr, name: one.abbr, color: one.color, alt: one.alt })
  }
  const home = real("home") ?? sideTeam(sport, "home", entry.teams.home, randomAt)
  const away = real("away") ?? sideTeam(sport, "away", entry.teams.away, randomAt, home?.abbr)
  const badge = badgeOf(entry, sport, board, follows, game?.endedAt, now)
  const color = follows === undefined ? undefined : findTeam(teams, follows)?.color
  // A callout shows for CALLOUT_MS; the tick after that draws the scene again
  // without it.
  const held = state.callout
  const callout = game !== undefined && held !== undefined && held.key === game.key && now < held.until ? { word: held.word, ...(held.color === undefined ? {} : { color: held.color }) } : undefined
  const teamKey = [home, away].map(team => (team === undefined ? "-" : `${team.abbr}${team.color}${team.alt}`)).join("|")
  const gameKey = `${board !== undefined ? boardKey(board) : isNone ? "none" : "waiting"}${color ?? ""}${next === undefined ? "" : `|next ${boardKey(next)}`}${callout === undefined ? "" : `|${callout.word}`}`
  const key = home === undefined && away === undefined && follows === undefined ? "" : `${teamKey}|${follows === undefined ? "sim" : `${follows}:${gameKey}|${badge.text}`}`
  return {
    sport,
    badge,
    ...(home === undefined ? {} : { home }),
    ...(away === undefined ? {} : { away }),
    ...(follows === undefined ? {} : { follows }),
    ...(board === undefined ? {} : { board }),
    ...(isNone ? { isNone } : {}),
    ...(color === undefined ? {} : { color }),
    ...(next === undefined ? {} : { next }),
    ...(callout === undefined ? {} : { callout }),
    key: stripKey(calloutsKey(key)),
  }
}

// The star data, read the first time a sky is drawn.
let skyData: SkyData | undefined
async function skyDataOf($: EngineInterface): Promise<SkyData> {
  skyData ??= JSON.parse(await $.fs.read(`${$.plugin.root}/scenes/sky-data.json`)) as SkyData
  return skyData
}

const LOOK_LETTER: Readonly<Record<Window, string>> = { system: "s", light: "l", dark: "d" }
const SKY_TAIL = /^-(\d+)-(\d+)x(\d+)([lsd]?)(?:-([na])([0-9a-z]+))?$/

// A sky's name: its ten-minute slot, its place and the look, and the
// satellites drawn over it, when they are (satelliteTail).
function skyName(entry: Entry, now: number, place: Place, look: Window): string {
  return `${entry.scene}-${Math.floor(now / SKY_EVERY_MS)}-${Math.round((place.lat + 90) * 100)}x${Math.round((place.lon + 180) * 100)}${LOOK_LETTER[look]}${satelliteTail(entry)}`
}

// The satellites over the Constellations and Planets charts while
// `sky.satellites` is on (hooks/satellites.ts): the satellites feed is asked
// for them as for its own scene (needOf), and the sky's name carries the mode
// and the elements' version, so it is drawn again when either changes.
const SATELLITE_CHARTS: ReadonlySet<string> = new Set(["constellations", "planets"])
function satelliteOverlay(entry: Entry): { feed: Feed; mode: "notable" | "all" } | undefined {
  const mode = skySettingsOf(state.raw.sky).satellites
  const feed = FEEDS.find(each => each.kind === "satellites")
  return mode === "off" || feed === undefined || entry.live === undefined || !SATELLITE_CHARTS.has(entry.live) ? undefined : { feed, mode }
}
function satelliteTail(entry: Entry): string {
  const overlay = satelliteOverlay(entry)
  const data = state.feeds["satellites"]?.data as { version?: string } | undefined
  if (overlay === undefined || data === undefined) return ""
  return `-${overlay.mode === "all" ? "a" : "n"}${hashOf(`${data.version ?? ""}|${skySettingsOf(state.raw.sky).follow ?? ""}`)}`
}

export function entryForScene(name: string): Entry | undefined {
  const isNamed = (entry: Entry): boolean => (isSky(entry) ? name === entry.scene || (name.startsWith(`${entry.scene}-`) && SKY_TAIL.test(name.slice(entry.scene.length))) : entry.scene === name.split("_")[0])
  // A scene with options shares its file with one of its forms (hooks/forms.ts): the one on show is the one asked for.
  const shown = entryOf(state.applied)
  if (shown !== undefined && isNamed(shown)) return shown
  return ENTRIES.find(isNamed) ?? FORMS.find(isNamed)
}

// A real team for a feed, by code or name, from the sport's cached leagues;
// none cached yet, the first is fetched while the scene is on show and the
// drawing made again.
function matchTeam($: EngineInterface, sport: string, code: string | undefined, name: string | undefined): Team | undefined {
  const known = sportOf(sport)
  if (known === undefined) return undefined
  const leagues = LEAGUES[known]
  const wanted = name?.toLowerCase() ?? ""
  for (const league of leagues) {
    const teams = cachedTeams(league)
    const found =
      teams?.find(team => code !== undefined && team.abbr.toLowerCase() === code.toLowerCase()) ??
      teams?.find(team => {
        const full = team.name.toLowerCase()
        return wanted !== "" && (full === wanted || (wanted.length >= 4 && (full.includes(wanted) || wanted.includes(full))))
      })
    if (found !== undefined) return found
  }
  const first = leagues[0]
  if (first !== undefined && cachedTeams(first) === undefined && state.isShown && !fetching.has(first.path)) {
    // Drawn again only when the list came: a failure waits out its backoff.
    void teamsOf($, first, true).then(teams => (teams === undefined ? undefined : reapply($)))
  }
  return undefined
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

function feedSettings(feed: Feed): Record<string, unknown> {
  const own = feed.settings === undefined ? undefined : state.raw[feed.settings]
  return isObject(own) ? own : {}
}

const feedKey = (feed: Feed, place: Place): string => `${feed.kind}|${JSON.stringify(feedSettings(feed))}|${feed.usesPlace === true ? `${place.lat},${place.lon}` : ""}`

function contextOf($: EngineInterface, feed: Feed, entry: Entry, now: number, place: Place, base?: string, previous?: unknown): FeedContext {
  return {
    ...(previous === undefined ? {} : { previous }),
    now,
    look: windowOf(state.settings.look),
    place,
    settings: feedSettings(feed),
    entry,
    ...(base === undefined ? {} : { base }),
    // a bare field comes in the chosen strip, so Kalshi's field moves with it
    file: async name => (FIELD_FILES.has(name) ? withChosenStrip(await svgFile($, name)) : svgFile($, name)),
    team: (sport, code, name) => matchTeam($, sport, code, name),
    shared: sharedFiles($),
  }
}

// A feed scene as drawn now: made again only when its data, the look or a team
// list changed, its name a hash of the drawing. Until data for new settings
// comes, the last drawing stays.
async function feedDrawing($: EngineInterface, entry: Entry): Promise<State["drawings"][string] | undefined> {
  const feed = feedOf(entry)
  const prior = state.drawings[entry.id]
  if (feed === undefined) return prior
  const place = await storedPlace($)
  const held = state.feeds[feed.kind]
  if (held === undefined || held.key !== feedKey(feed, place)) return prior
  const key = stripKey(calloutsKey(`${held.key}|${held.version}|${windowOf(state.settings.look)}|${state.teamsVersion}`))
  if (prior?.key === key) return prior
  try {
    const context = contextOf($, feed, entry, await $.clock.now(), place)
    // A drawing of the moment is named by its key and made when drawn.
    if (feed.key !== undefined) {
      state.drawings[entry.id] = { key, svg: "", name: `${entry.scene}_${hashOf(calloutsKey(feed.key(held.data, context)))}` }
      return state.drawings[entry.id]
    }
    const base = entry.file === "" ? undefined : await svgFile($, entry.file)
    const svg = withoutCallouts(await feed.render(held.data, { ...context, ...(base === undefined ? {} : { base }) }))
    state.drawings[entry.id] = { key, svg, name: prior?.svg === svg ? prior.name : `${entry.scene}_${hashOf(svg)}` }
  } catch (error) {
    debug($, `${feed.kind} drawing: ${String(error)}`)
  }
  return state.drawings[entry.id]
}

// What a feed last loaded, for the picker and the commands.
export const feedData = (kind: string): unknown => state.feeds[kind]?.data

// The sport of a Kalshi game, where the data has one this mod draws.
export function kalshiSport(data: unknown): Sport | undefined {
  const sport = (data as KalshiData | undefined)?.game?.sport
  return sport === undefined ? undefined : sportOf(sport)
}

// Whether a market is a game's, so it can be shown on the field.
export const isGameData = (data: unknown): boolean => (data as KalshiData | undefined)?.game !== undefined || (data as KalshiData | undefined)?.category === "Sports"

export async function browse($: EngineInterface, options: { query?: string; category?: string; games?: boolean }): Promise<KalshiBrowse> {
  return browseKalshi(getter($), { ...options, now: await $.clock.now() })
}

export type View = { scene: string; override?: "light" | "dark" }

// What a choice shows now: the scene's name and the window it forces.
export async function viewOf($: EngineInterface, entry: Entry): Promise<View> {
  const look = windowOf(state.settings.look)
  // A one-way scene keeps its own window; a two-way one takes the look's, or
  // follows the computer for "system" and "all".
  const override = entry.scheme ?? (isTwoWay(entry) && look !== "system" ? look : undefined)
  const withOverride = (scene: string): View => (override === undefined ? { scene } : { scene, override })
  if (isSky(entry)) {
    const now = await $.clock.now()
    const place = await storedPlace($)
    const scene = skyName(entry, now, place, look)
    if (entry.live !== "daylight") return withOverride(scene)
    // The daylight sky's window follows the Sun: light until civil dusk,
    // decided again each slot.
    const middle = (Math.floor(now / SKY_EVERY_MS) + 0.5) * SKY_EVERY_MS
    const data = await skyDataOf($).catch(() => undefined)
    return { scene, override: data !== undefined && sunAltitude(data, middle, place.lat, place.lon) > -6 ? "light" : "dark" }
  }
  const feed = feedOf(entry)
  if (feed !== undefined) {
    const named = (await feedDrawing($, entry))?.name ?? entry.scene
    const held = state.feeds[feed.kind]
    const asked = held === undefined || feed.window === undefined ? undefined : feed.window(held.data, contextOf($, feed, entry, await $.clock.now(), await storedPlace($)))
    return asked === undefined ? withOverride(named) : { scene: named, override: asked }
  }
  // A Grandmasters scene names the game on show (hooks/grandmasters.ts).
  if (isGrandmasters(entry)) return withOverride(await gmName($, entry, await gmMoment($)))
  // A chess board scene with a game chosen to start on names it (hooks/boards.ts).
  const chess = chessName(entry, state.raw, state.chosen?.at ?? 0, await $.clock.now())
  if (chess !== undefined) return withOverride(chess)
  // A game or a random process names the showing: a variant, or a new deal (hooks/showings.ts).
  if (showsAnew(entry)) {
    await readTables(tableStore($))
    return withOverride(showingName(entry, await $.clock.now()))
  }
  const now = await $.clock.now()
  const parts = entry.teams === undefined ? undefined : partsOf(entry, now)
  const named = parts === undefined || parts.key === "" ? entry.scene : `${entry.scene}_${hashOf(parts.key)}`
  // A whole game names the segment playing now, so the app draws the next at each boundary.
  const whole = wholeAt(entry, now)
  return withOverride(whole === undefined ? named : segmentName(named, entry, whole.index))
}

// The app frosts its panels over a scene. However thin a theme sets that, the
// panels stay at least this opaque, so the chat reads wherever it sits.
const READABLE = 0.85
const readable = (glass: Entry["glass"]): NonNullable<Entry["glass"]> => ({ ...glass, opacity: Math.max(glass?.opacity ?? 0.6, READABLE) })

// Each reply and tool row sits on the app's own panel color, which follows
// light and dark, so the words read over any scene.
const READING: ThemeStyle = {
  AssistantMessage: { backgroundColor: "surface-1", radius: 12, paddingX: 14, paddingY: 10 },
  ToolUse: { backgroundColor: "surface-1", radius: 8, paddingX: 10, paddingY: 4 },
}

// What a scene needs in memory before its view is worked out: the team list
// its colors come from. A league not cached yet is fetched once the scene is
// on show, and the scene drawn again with its colors.
async function prepare($: EngineInterface, entry: Entry): Promise<void> {
  const sport = sportOf(entry.id)
  if (sport === undefined || entry.teams === undefined || isReplay(entry.id)) return
  const pick = state.settings.teams[sport]
  if (pick?.home === undefined && pick?.away === undefined) return
  await teamsCache($)
  const now = await $.clock.now()
  for (const side of ["home", "away"] as const) {
    const league = leagueOf(sport, pick, side)
    // A list that failed waits out its backoff, and the scene is drawn again
    // only when one comes: drawing again after a failure asked again at once,
    // forever (Dec 12).
    if (pick[side] !== undefined && cachedTeams(league) === undefined && state.isShown && !fetching.has(league.path) && !isBackingOff(league, now)) {
      void teamsOf($, league, true).then(teams => (teams === undefined ? undefined : reapply($)))
    }
  }
}

// Off clears the theme, which the person asked for; nothing clears it unasked.
export async function apply($: EngineInterface, choice: string): Promise<void> {
  state.applied = choice
  const entry = entryOf(choice)
  if (entry === undefined) {
    state.appliedScene = undefined
    state.appliedOverride = undefined
    await $.theme.clear()
    return
  }
  await prepare($, entry)
  const view = await viewOf($, entry)
  state.appliedScene = view.scene
  state.appliedOverride = view.override
  const look: ThemeSetArgs = {
    backdrop: { scene: view.scene, glass: readable(entry.glass) },
    ...(entry.colors === undefined ? {} : { colors: entry.colors }),
    ...(view.override === undefined ? {} : { overrideColorScheme: view.override }),
  }
  // Richest first: a build that refuses the reading cards or the sound still
  // takes the rest of the look.
  const sound = entry.sound === undefined ? {} : { sound: entry.sound }
  const attempts: ThemeSetArgs[] = [{ ...look, ...sound, style: READING }, { ...look, style: READING }, ...(entry.sound === undefined ? [] : [{ ...look, ...sound }]), look]
  let refusal: unknown
  for (const attempt of attempts) {
    try {
      // Not drawn (a terminal, or the app still attaching) is expected and
      // says nothing: a log line here shows in every watching session.
      const result = await $.theme.set(attempt)
      // A set made while the app is still attaching resolves not drawn. When
      // the app attached meanwhile, that answer is out of date: taking it
      // would stop every poll for good, since only a poll changes the view
      // and only a changed view sets the theme again.
      state.notDrawn = result?.isDrawn === true ? undefined : result?.reason
      state.isShown = result?.isDrawn === true || (await appAttached($))
      return
    } catch (error) {
      refusal = error
    }
  }
  $.ui.log(String(refusal))
}

// Applies the choice again when what it shows has changed: a sky's slot, a
// look, a team, a score, a market's drawing.
export async function reapply($: EngineInterface): Promise<void> {
  const entry = entryOf(state.applied)
  if (entry === undefined || state.applied === undefined) return
  await prepare($, entry)
  const view = await viewOf($, entry)
  if (view.scene !== state.appliedScene || view.override !== state.appliedOverride) await apply($, state.applied)
}

// Saving the choice is what switches every other open session.
export async function choose($: EngineInterface, choice: string): Promise<void> {
  const path = await choicePath($)
  await $.fs.write(path, `${choice}\n`)
  state.seenChoice = await modifiedAt($, path)
  state.chosen = { choice, at: state.seenChoice }
  await syncAnchor($, choice, state.seenChoice)
  await apply($, await drawnNow($, choice))
}

// What a choice draws now: a scene with options, the form its options name,
// or the next of them at each slot of All, in turn (hooks/forms.ts).
async function drawnNow($: EngineInterface, choice: string): Promise<string> {
  return drawnFor(choice, state.raw, state.settings.look, await $.clock.now(), anchorOf(), state.settings.shuffle.every)
}

// The types the catalog has, for the holidays that have scenes here.
const TYPES: ReadonlySet<string> = new Set(ENTRIES.map(entry => entry.theme))

// The holiday in season at a moment, when the settings ask for it: its type
// in the catalog, and when its season began.
export function seasonOf(settings: Pick<Settings, "holidays">, now: number): { type: string; since: number } | undefined {
  if (settings.holidays !== "in-season") return undefined
  const season = inSeason(localDay(now), TYPES)
  const type = season?.holiday.type
  return season === undefined || type === undefined ? undefined : { type, since: localStart(season.from) }
}

// In season (src/SETTINGS.md): while a holiday with scenes here is near (a
// week before its first day to three after its last, src/themes/holidays.ts)
// and the choice was made before that began, the holiday's first scene that
// shows at the look stands in for the choice. The choice file is never
// written, so the choice comes back when the season ends, and one made during
// it, by hand or by the shuffle, stands. A choice already of that holiday
// stands too, and Off stays off.
export function seasonalChoice(choice: string, choiceAt: number, settings: Settings, now: number): string {
  const season = seasonOf(settings, now)
  if (season === undefined || choice === OFF || choiceAt >= season.since || entryOf(choice)?.theme === season.type) return choice
  const scenes = ENTRIES.filter(entry => entry.theme === season.type)
  return (scenes.find(entry => canShow(entry, settings.look)) ?? scenes[0])?.id ?? choice
}

// The store a card table is kept in between showings (hooks/showings.ts), so
// a reload or a restart picks the table up where it was.
// A function declaration: the engine follows $ past an import only into one.
function tableStore($: EngineInterface): TableStore {
  return { get: key => $.store.get(key), set: (key, value) => $.store.set(key, value as JsonValue) }
}

// A session's start: the choice and the settings, and nothing else unless the
// scene needs it. Off stays off without clearing anything.
export async function start($: EngineInterface): Promise<void> {
  // CLAUDE_THEMES_VARY=off keeps each scene to its own game (hooks/showings.ts).
  setVarying((await $.env.get("CLAUDE_THEMES_VARY").catch(() => undefined))?.trim().toLowerCase() !== "off")
  const [choiceAt, settingsAt] = await Promise.all([modifiedAt($, await choicePath($)), modifiedAt($, await settingsPath($))])
  state.seenSettings = settingsAt
  state.seenChoice = choiceAt
  await loadSettings($)
  const { every } = state.settings.shuffle
  state.shuffle = every > 0 ? { slot: Math.floor((await $.clock.now()) / (every * 60_000)), key: shuffleKey(state.settings) } : { slot: -1, key: "off" }
  const choice = await storedChoice($)
  state.chosen = { choice, at: choiceAt }
  if (choice === OFF) {
    state.applied = OFF
    return
  }
  await syncAnchor($, choice, choiceAt)
  await apply($, await drawnNow($, seasonalChoice(choice, choiceAt, state.settings, await $.clock.now())))
}

// Takes in what another tool or session changed, then what time changed.
export async function follow($: EngineInterface, isForced = false): Promise<void> {
  const [choiceAt, settingsAt] = await Promise.all([modifiedAt($, await choicePath($)), modifiedAt($, await settingsPath($))])
  if (isForced || settingsAt !== state.seenSettings) {
    state.seenSettings = settingsAt
    await loadSettings($)
  }
  if (isForced || choiceAt !== state.seenChoice) {
    state.seenChoice = choiceAt
    const choice = await storedChoice($)
    state.chosen = { choice, at: choiceAt }
    if (choice !== OFF) await syncAnchor($, choice, choiceAt)
  }
  // The choice, or the holiday in season: a season beginning or ending, or
  // the setting turned on or off, shows at once.
  if (state.chosen !== undefined) {
    const shown = await drawnNow($, seasonalChoice(state.chosen.choice, state.chosen.at, state.settings, await $.clock.now()))
    if (shown !== state.applied) {
      await apply($, shown)
      return
    }
  }
  await reapply($)
}

// What the scene on show needs from the network, keyed so a change of team,
// market, a feed's settings or the place asks at once.
export type Need = { key: string; kind: "feed"; feed: Feed; entry: Entry; place: Place } | { key: string; kind: "game"; sport: Sport; league: League; team: string }

export async function needOf($: EngineInterface, entry: Entry | undefined): Promise<Need | undefined> {
  if (entry === undefined) return undefined
  const feed = feedOf(entry) ?? satelliteOverlay(entry)?.feed
  if (feed !== undefined) {
    const place = await storedPlace($)
    return { key: feedKey(feed, place), kind: "feed", feed, entry, place }
  }
  const sport = sportOf(entry.id)
  if (sport === undefined || isReplay(entry.id) || entry.scoreboard === undefined) return undefined
  const team = state.settings.live[sport]
  if (team === undefined || team.toLowerCase() === RANDOM) return undefined
  const league = liveLeague(sport, team)
  return { key: `${league.path}|${team.toLowerCase()}`, kind: "game", sport, league, team }
}

const SCHEDULE_MS = 6 * 60 * 60_000

// A team's latest final and next game from its schedule, read again after
// SCHEDULE_MS, with last season's when this one has no final yet. Only a
// schedule that names a game is kept; one that names none is read again at
// the next poll.
async function scheduleOf(get: Get, need: Extract<Need, { kind: "game" }>, now: number): Promise<{ board?: Board; next?: Board }> {
  const held = state.schedule?.key === need.key && now - state.schedule.at < SCHEDULE_MS ? state.schedule.texts : undefined
  const texts = held ?? [await get(scheduleUrl(need.league, need.team))]
  const found = latestFinal(need.sport, texts[0] ?? "{}", now)
  let board = found.board
  if (board === undefined && found.earlierSeason !== undefined) {
    texts[1] ??= await get(scheduleUrl(need.league, need.team, found.earlierSeason))
    board = latestFinal(need.sport, texts[1], now).board
  }
  if (held === undefined && (board !== undefined || found.next !== undefined)) state.schedule = { key: need.key, texts, at: now }
  return { ...(board === undefined ? {} : { board }), ...(found.next === undefined ? {} : { next: found.next }) }
}

// A big play since the last look at the followed game, called out over the
// field for CALLOUT_MS in the color of the team that made it.
function noteCallout(need: Extract<Need, { kind: "game" }>, before: Board | undefined, after: Board, now: number): void {
  const called = calloutOf(need.sport, before, after)
  if (called === undefined) return
  const side = called.side === undefined ? undefined : dressBoard(after, cachedTeams(need.league))[called.side]
  const color = side === undefined || side.isColorless === true ? undefined : side.color
  state.callout = { key: need.key, word: called.word, ...(color === undefined ? {} : { color }), until: now + CALLOUT_MS }
}

async function poll($: EngineInterface, need: Need): Promise<void> {
  const get = getter($)
  const now = await $.clock.now()
  state.lastPoll = now
  try {
    if (need.kind === "feed") {
      const { feed } = need
      const held = state.feeds[feed.kind]
      const data = await feed.load(get, contextOf($, feed, need.entry, now, need.place, undefined, held?.key === need.key ? held.data : undefined))
      const isOk = feed.isOk?.(data) ?? true
      // A failed load keeps the last good drawing, and asks again sooner.
      if (isOk || held?.key !== need.key) state.feeds[feed.kind] = { key: need.key, data, version: (held?.version ?? 0) + 1 }
      state.nextPoll = now + (isOk ? (typeof feed.every === "number" ? feed.every : feed.every(data, now)) : RETRY_MS)
    } else {
      // The chips take the league's colors where an answer has none; the list
      // is asked for here when no chosen team brought it.
      if (cachedTeams(need.league) === undefined && !fetching.has(need.league.path)) {
        void teamsOf($, need.league, true).then(teams => (teams === undefined ? undefined : reapply($)))
      }
      const scoreboard = await get(scoreboardUrl(need.league, now))
      const today = gameToday(need.sport, scoreboard, need.team, now)
      state.today = { key: need.key, boards: gamesToday(need.sport, scoreboard, now) }
      const prior = state.game?.key === need.key ? state.game : undefined
      if (today !== undefined) {
        // Game day: the matchup and the start time, then the score and the
        // clock. The bar's next game is this one until it starts; once it is
        // over, the one after it, from the schedule.
        let next = today.state === "pre" ? today : today.state === "in" ? prior?.next : undefined
        if (today.state === "post") next = (await scheduleOf(get, need, now).catch(() => ({ next: prior?.next }))).next
        if (next?.id === today.id && today.state !== "pre") next = undefined
        // A down and distance ESPN leaves out between plays is kept from the
        // last look (live.ts carrySituation).
        // When this session saw the game end, for the hour its FINAL stays on the board.
        const endedAt = prior?.board?.id === today.id ? (prior.endedAt ?? (prior.board.state === "in" && today.state === "post" ? now : undefined)) : undefined
        state.game = { key: need.key, board: carrySituation(prior?.board, today), ...(next === undefined ? {} : { next }), ...(endedAt === undefined ? {} : { endedAt }) }
        noteCallout(need, prior?.board, today, await $.clock.now())
        state.nextPoll = now + pollDelay(today, now)
      } else {
        // No game today: from the schedule, the latest final until the day of
        // the next game, and the next game for the bar; asked again every half
        // hour, at the next game's start, and when its day begins. Only a
        // schedule with no final this season or last and no game to come has
        // no recent game, and it is asked again soon, as a failed fetch is
        // (the catch below).
        const found = await scheduleOf(get, need, now)
        const board = scheduleBoard(found, now)
        state.game = { key: need.key, ...(board === undefined ? { isNone: true } : { board }), ...(found.next === undefined ? {} : { next: found.next }) }
        const delay = board === undefined ? RETRY_MS : board.state === "pre" ? Math.min(30 * 60_000, Math.max(60_000, board.start - now)) : 30 * 60_000
        state.nextPoll = Math.min(now + delay, scheduleTurn(found, now) ?? Number.POSITIVE_INFINITY)
      }
    }
  } catch (error) {
    debug($, `live data: ${String(error)}`)
    state.nextPoll = now + RETRY_MS
  }
}

// The scenes a shuffle picks from: the chosen type within the look, anything
// for the look, or anything at all; at the busy level saved with the shuffle,
// in each case. The pickers' own busy level narrows only their lists. While
// a holiday is in season (at `now`, when given) it shuffles that holiday's
// scenes at the look.
export function shufflePool(settings: Settings, now?: number): Entry[] {
  const { within } = settings.shuffle
  const busy = settings.shuffle.busy ?? 0
  const season = now === undefined ? undefined : seasonOf(settings, now)
  if (season !== undefined) return listed({ ...settings, busy: 0 }, season.type)
  if (within === "all") return ENTRIES.filter(entry => busy === 0 || entry.busy === busy)
  return listed({ ...settings, busy }, within === "type" ? settings.type : "")
}

// The scene for a shuffle slot: the same in every session, from the clock and
// the settings, so open chats agree and never fight over the choice file.
export function shufflePick(settings: Settings, slot: number): string | undefined {
  const pool = shufflePool(settings, slot * settings.shuffle.every * 60_000)
    .map(entry => entry.id)
    .sort()
  if (pool.length === 0) return undefined
  const seed = (at: number) => `${at}|${settings.shuffle.within}|${settings.look}|${settings.type}|${settings.shuffle.busy ?? 0}`
  let index = seeded(seed(slot), pool.length)
  if (pool.length > 1 && index === seeded(seed(slot - 1), pool.length)) index = (index + 1) % pool.length
  // A scene with options is one choice of the pool, drawn in any of its forms
  // that show at the look, so the shuffle reaches every one (hooks/forms.ts).
  const scene = sceneWithOptions(pool[index])
  const drawings = scene === undefined ? [] : drawingsOf(scene).filter(each => fitsLook(each.entry, settings.look))
  if (drawings.length > 1) return drawings[seeded(`${seed(slot)}|form`, drawings.length)]?.entry.id
  return pool[index]
}

// What a shuffle is set to, so a change to any of it moves it on at once.
const shuffleKey = (settings: Settings): string => `${settings.shuffle.every}|${settings.shuffle.within}|${settings.look}|${settings.type}|${settings.shuffle.busy ?? 0}`

// Moves the shuffle on at each slot it sees begin, and at once when it is
// turned on or set differently (its pace, pool, look, type or busy level); a
// session just started waits for the next. Off is remembered as a state of its
// own, so turning it on is a change.
async function shuffleTick($: EngineInterface, now: number): Promise<void> {
  const { every } = state.settings.shuffle
  if (every <= 0) {
    state.shuffle = { slot: -1, key: "off" }
    return
  }
  const slot = Math.floor(now / (every * 60_000))
  const key = shuffleKey(state.settings)
  const seen = state.shuffle
  state.shuffle = { slot, key }
  if (seen === undefined || (seen.slot === slot && seen.key === key)) return
  const pick = shufflePick(state.settings, slot)
  if (pick !== undefined && pick !== (await storedChoice($))) await choose($, pick)
}

// Once a second: follow the files, and ask for live data while a scene that
// needs it is on show (about once a minute, less once a game is over).
export async function tick($: EngineInterface): Promise<void> {
  try {
    await step($)
    await writeNow($)
  } catch (error) {
    state.tickError = { at: await $.clock.now(), error: String(error) }
    throw error
  }
}

// ---------- on screen now ----------

// What the scene on show displays that a person may pick (hooks/now.ts),
// written to .themes-now.json for the pickers: looked at every NOW_EVERY_MS
// and written only when it changed, by a session whose scene an app draws,
// since only that one holds the scene's live data.
const NOW_EVERY_MS = 3000

export async function nowFile($: EngineInterface): Promise<NowFile> {
  const now = await $.clock.now()
  const entry = entryOf(state.applied)
  const need = await needOf($, entry)
  const game = need?.kind === "game" && state.game?.key === need.key ? state.game : undefined
  const today = need?.kind === "game" && state.today?.key === need.key ? state.today.boards : undefined
  const teams = need?.kind === "game" ? cachedTeams(need.league) : undefined
  const world = loadedWorld()
  const gm = entry !== undefined && isGrandmasters(entry) ? gmNow(entry, state.raw) : undefined
  return nowOf({
    now,
    choice: state.applied,
    ...(gm === undefined ? {} : { grandmasters: gm }),
    settings: state.settings,
    raw: state.raw,
    place: await storedPlace($),
    feed: kind => state.feeds[kind]?.data,
    ...(need?.kind === "game"
      ? {
          follow: {
            sport: need.sport,
            team: need.team,
            league: need.league,
            ...(game?.board === undefined ? {} : { board: dressBoard(game.board, teams) }),
            ...(game?.next === undefined ? {} : { next: dressBoard(game.next, teams) }),
            ...(game?.isNone === true ? { isNone: true } : {}),
            ...(today === undefined ? {} : { today }),
          },
        }
      : {}),
    teams: league => cachedTeams(league),
    ...(world === undefined ? {} : { world }),
    ...(entry?.live?.startsWith("air-") === true ? { planes: heardPlanes(now) } : {}),
  })
}

async function writeNow($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  if (!state.isShown || (state.nowAt !== undefined && now - state.nowAt < NOW_EVERY_MS)) return
  state.nowAt = now
  const file = await nowFile($)
  const { at: _, ...rest } = file
  const text = JSON.stringify(rest)
  if (text === state.nowText) return
  try {
    await $.fs.write(await nowPath($), `${JSON.stringify(file, null, 2)}\n`)
    state.nowText = text
    delete state.fileErrors[".themes-now.json"]
  } catch (error) {
    state.fileErrors[".themes-now.json"] = String(error)
  }
}

// How often a scene that needs live data and is not known to be on show reads
// the roster of attached apps.
const SURFACES_EVERY_MS = 5000

// Whether a desktop or mobile app is attached to the session now.
export async function appAttached($: EngineInterface): Promise<boolean> {
  try {
    return (await $.session.surfaces()).some(surface => surface === "desktop" || surface === "mobile")
  } catch {
    return false
  }
}

// The app asked for the backdrop: it is on show, whatever the last set said.
export async function noteDrawn($: EngineInterface): Promise<void> {
  state.isShown = true
  state.drawnAt = await $.clock.now()
}

async function step($: EngineInterface): Promise<void> {
  await follow($)
  await shuffleTick($, await $.clock.now())
  const need = await needOf($, entryOf(state.applied))
  if (need === undefined || state.isPolling) return
  // A set that said not drawn may be out of date (apply): the roster says
  // whether an app came meanwhile.
  const now = await $.clock.now()
  if (!state.isShown && now - (state.surfacesAt ?? Number.NEGATIVE_INFINITY) >= SURFACES_EVERY_MS) {
    state.surfacesAt = now
    if (await appAttached($)) state.isShown = true
  }
  if (!state.isShown) return
  if (need.key === state.pollKey && now < state.nextPoll) return
  state.isPolling = true
  state.pollKey = need.key
  try {
    await poll($, need)
    await reapply($)
  } finally {
    state.isPolling = false
  }
}

// Each scene's SVG, read from its file the first time it is drawn, then kept
// while it is among the files used lately: a shuffle through every scene
// otherwise came to hold them all, about 25 MB.
export const FILES_KEPT = 16
const files = new Map<string, string>()
async function svgFile($: EngineInterface, file: string): Promise<string> {
  let svg = files.get(file)
  if (svg === undefined) {
    svg = await $.fs.read(`${$.plugin.root}/scenes/${file}`)
  }
  // the newest use goes last, and the oldest beyond the few kept is let go
  files.delete(file)
  files.set(file, svg)
  for (const held of files.keys()) {
    if (files.size <= FILES_KEPT) break
    files.delete(held)
  }
  return svg
}

// The last sky drawn, kept a few seconds: its glide starts from the time it is
// drawn, so an older string would start the turning in the wrong place.
let lastSky: { name: string; svg: string; at: number } | undefined
let lastSports: { name: string; svg: string; at: number } | undefined

// A whole game's segment file: only the one playing and the next stay in
// memory (each is about 100 KB, and a game has up to three dozen), and the
// next is read ahead so the boundary finds it ready.
async function segmentFile($: EngineInterface, entry: Entry, index: number): Promise<string> {
  const segments = entry.full?.files ?? []
  const file = segments[index] ?? entry.file
  const next = segments[(index + 1) % Math.max(1, segments.length)]
  for (const held of [...files.keys()]) if (held !== file && held !== next && segments.includes(held)) files.delete(held)
  const svg = await svgFile($, file)
  if (next !== undefined && next !== file && !files.has(next)) void svgFile($, next).catch(() => undefined)
  return svg
}
// A scene file as held in memory, read nothing (the status reads the board of
// the segment playing from it).
export const heldFile = (file: string): string | undefined => files.get(file)
const momentary = new Map<string, { name: string; svg: string; at: number }>()

const PLACEHOLDER = (look: Window, name: string): string => {
  const paper = look === "light" ? "#f4f1ea" : "#0d1117"
  const ink = look === "light" ? "#59606b" : "#8b949e"
  const media = look === "system" ? `@media (prefers-color-scheme: light){rect{fill:#f4f1ea}text{fill:#59606b}}` : ""
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice"><style>${media}</style>` +
    `<rect width="1600" height="1000" fill="${paper}"/><text x="1540" y="70" text-anchor="end" font-family="sans-serif" font-size="22" fill="${ink}">${name}: loading</text></svg>`
  )
}

// The drawing for a scene name the app asks for.
export async function sourceOf($: EngineInterface, entry: Entry, name: string): Promise<string> {
  if (isSky(entry)) {
    const now = await $.clock.now()
    if (lastSky?.name === name && now - lastSky.at < 5000) return lastSky.svg
    const [, slot, lat, lon, letter, overlay] = SKY_TAIL.exec(name.slice(entry.scene.length)) ?? []
    const place = lat === undefined || lon === undefined ? HOME_PLACE : { lat: Number(lat) / 100 - 90, lon: Number(lon) / 100 - 180 }
    const look: Window = letter === "l" ? "light" : letter === "d" ? "dark" : letter === "s" ? "system" : "dark"
    const start = (slot === undefined ? Math.floor(now / SKY_EVERY_MS) : Number(slot)) * SKY_EVERY_MS
    const layer = overlay === undefined ? undefined : skyOverlay(state.feeds["satellites"]?.data, overlay === "a" ? "all" : "notable", skySettingsOf(state.raw.sky).follow)
    const svg = renderSky(await skyDataOf($), start, place.lat, place.lon, entry.live as SkyKind, { until: start + SKY_EVERY_MS, now, look, ...(layer === undefined ? {} : { layer }) })
    lastSky = { name, svg, at: now }
    return svg
  }
  const feed = feedOf(entry)
  if (feed !== undefined) {
    const drawing = await feedDrawing($, entry)
    if (drawing === undefined && state.isShown) state.nextPoll = 0
    // A drawing of the moment is made now, and kept a few seconds at most.
    const held = state.feeds[feed.kind]
    if (feed.key !== undefined && drawing !== undefined && held !== undefined) {
      const now = await $.clock.now()
      const kept = momentary.get(entry.id)
      if (kept?.name === name && now - kept.at < 5000) return kept.svg
      try {
        const base = entry.file === "" ? undefined : await svgFile($, entry.file)
        const svg = withoutCallouts(await feed.render(held.data, contextOf($, feed, entry, now, await storedPlace($), base)))
        momentary.set(entry.id, { name, svg, at: now })
        return svg
      } catch (error) {
        debug($, `${feed.kind} drawing: ${String(error)}`)
        // a drawing that failed leaves the last one up: a drawing of the
        // moment has no svg of its own, so this once drew an empty backdrop
        if (kept !== undefined) return kept.svg
      }
    }
    // Until its data comes, a feed that draws into a scene shows the scene.
    if (drawing !== undefined && drawing.svg !== "") return drawing.svg
    return entry.file === "" ? PLACEHOLDER(windowOf(state.settings.look), entry.theme) : await svgFile($, entry.file)
  }
  // A Grandmasters scene's art with the game its name was made for.
  if (isGrandmasters(entry)) return gmSource($, entry, name, await gmMoment($), file => svgFile($, file))
  // A chess board scene, started at the game chosen (hooks/boards.ts).
  if (isChessPick(entry)) return chessSource(entry, name, await $.clock.now(), file => svgFile($, file))
  if (showsAnew(entry)) {
    await readTables(tableStore($))
    const shown = await showingSource(entry, name, await $.clock.now(), file => svgFile($, file))
    if (shown !== undefined) return shown
  }
  const now = await $.clock.now()
  const parts = entry.teams === undefined ? undefined : partsOf(entry, now)
  if (parts === undefined || entry.teams === undefined) return svgFile($, entry.file)
  // Kept a few seconds, like a sky: the drawing starts at the moment it is
  // served, so an older string would start the game in the wrong place.
  if (lastSports?.name === name && now >= lastSports.at && now - lastSports.at < 5000) return lastSports.svg
  const segment = entry.full === undefined ? undefined : SEGMENT_TAIL.exec(name)
  const index = segment === undefined || segment === null ? undefined : Number(segment[1])
  const source = index === undefined ? await svgFile($, entry.file) : await segmentFile($, entry, index)
  let svg = withChosenStrip(swapTeams(source, entry.teams, parts.home, parts.away))
  if (parts.follows !== undefined && entry.scoreboard !== undefined && parts.board?.state === "in") {
    svg = withScoreboard(svg, scoreboardGroup(entry.scoreboard, parts.board, parts.follows, parts.color === undefined ? {} : { color: parts.color }))
    // The real game's situation in the scene's bar, where it declares one
    // (src/sports/CONTRACT.md 6a), and its big plays in the callouts group in
    // place of the simulated ones.
    if (entry.situation !== undefined) svg = replaceGroup(svg, "situation", situationGroup(entry.situation, parts.sport, parts.follows, { board: parts.board }))
    svg = withCallout(svg, parts.callout?.word, parts.callout?.color)
  } else if (parts.follows !== undefined && entry.scoreboard !== undefined) {
    // Between games (none today, not started, over, or not answered yet) the
    // scene's own game plays on with its quarter, clock and situation, dressed
    // as the followed team's next game and marked SIM; the real last final and
    // next game run in a ticker across the bottom of the field. A real play
    // just called out (the last of a game) still shows for its moment.
    if (parts.badge.kind === "final" && parts.board !== undefined) {
      // For an hour after the followed game ends, its final is on the board
      // and its next game in the bar, over the simulated game playing on.
      svg = withScoreboard(svg, scoreboardGroup(entry.scoreboard, parts.board, parts.follows, parts.color === undefined ? {} : { color: parts.color }))
      if (entry.situation !== undefined) svg = replaceGroup(svg, "situation", situationGroup(entry.situation, parts.sport, parts.follows, { ...(parts.next === undefined ? {} : { next: parts.next }) }))
    } else if (entry.situation !== undefined) svg = withTicker(svg, tickerPages(parts, parts.follows), entry.situation.height)
    if (parts.callout !== undefined) svg = withCallout(svg, parts.callout.word, parts.callout.color)
  }
  // Every sports scene says which game it shows (src/FULL-GAME-PLAN.md 5).
  if (entry.scoreboard !== undefined) svg = withBadge(svg, entry.scoreboard, parts.badge)
  svg = withDelay(withoutCallouts(svg), delayOf(entry, index, now))
  lastSports = { name, svg, at: now }
  return svg
}

// How busy a scene is, as a meter of five, in the /themes list and the picker.
export const busyDots = (busy: number): string => `${"▪".repeat(busy)}${"▫".repeat(5 - busy)}`
