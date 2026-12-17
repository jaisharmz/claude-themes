import type { EngineInterface } from "claude-code"

import type { Entry } from "./catalog"
import { FEEDS } from "./feeds"
import { boardLine, nextLine } from "./live"
import { appAttached, entryOf, heldFile, labelOf, needOf, sharedDir, state, statusPath, wholeAt } from "./runtime"
import type { FetchNote } from "./runtime"
import { calloutsOf, rawOf } from "./settings"
import { SPORT_NAMES, sportOf } from "./teams"

// What the mod is doing, so a quiet scoreboard can be diagnosed: the scene and
// whether it is on show, the followed game, the polls, the last fetches and
// what failed, the team lists and the feeds. /themes status says it, and every
// session writes it as JSON to `.themes-status.json` in the settings folder,
// at most every STATUS_EVERY_MS.

export const STATUS_EVERY_MS = 30_000
// A session no app draws leaves alone a status written this recently by one
// that an app does draw, so the file says what the app's session is doing.
const APP_STATUS_KEPT_MS = 2 * 60_000

type Note = { url: string; at: string; status?: number; error?: string; via?: "curl" }
// The sports scene on show: where its whole game is (the part playing, of
// how many, and the board there: "Q2 5:57"), or that it plays highlights.
export type GamePlace = { sport: string; length: "full" | "highlights"; part: number | null; parts: number | null; board: string | null }

export type Status = {
  at: string
  session: string
  surfaces: readonly string[]
  // whether a desktop or mobile app is attached to this session
  isApp: boolean
  folder: string
  scene: { choice: string | null; label: string | null; name: string | null; window: string | null }
  isShown: boolean
  // why the last theme set was not drawn, and when the app last asked for the backdrop
  notDrawn: string | null
  backdropAskedAt: string | null
  live: { sport: string; team: string; league: string; board: string | null; next: string | null; isNone: boolean } | null
  game: GamePlace | null
  lastPoll: string | null
  nextPoll: string | null
  isPolling: boolean
  fetches: Note[]
  errors: Record<string, Note>
  // the User-Agent every fetch sends; whether ESPN's answers show the host
  // sent it (null until ESPN has answered); whether ESPN is asked through curl
  userAgent: { value: string | null; isHonoured: boolean | null; isEspnViaCurl: boolean }
  teams: { league: string; teams: number; at: string }[]
  teamFailures: { league: string; failures: number; error: string; retryAt: string }[]
  feeds: { kind: string; key: string; version: number; isOk: boolean | null }[]
  callouts: boolean
  callout: string | null
  fileErrors: Record<string, string>
  tickError: { at: string; error: string } | null
}

const iso = (ms: number | undefined): string | null => (ms === undefined || !Number.isFinite(ms) || ms <= 0 ? null : new Date(ms).toISOString())
const note = (each: FetchNote): Note => ({ url: each.url, at: iso(each.at) ?? "", ...(each.status === undefined ? {} : { status: each.status }), ...(each.error === undefined ? {} : { error: each.error }), ...(each.via === undefined ? {} : { via: each.via }) })

export async function statusOf($: EngineInterface): Promise<Status> {
  const now = await $.clock.now()
  const surfaces = await $.session.surfaces().catch(() => [] as const)
  const session = await $.session.id().catch(() => "")
  const entry = entryOf(state.applied)
  const need = await needOf($, entry).catch(() => undefined)
  const game = need?.kind === "game" && state.game?.key === need.key ? state.game : undefined
  const held = state.callout
  return {
    at: iso(now) ?? "",
    session,
    surfaces,
    isApp: await appAttached($),
    folder: await sharedDir($).catch(() => ""),
    scene: {
      choice: state.applied ?? null,
      label: state.applied === undefined ? null : labelOf(state.applied),
      name: state.appliedScene ?? null,
      window: state.appliedOverride ?? null,
    },
    isShown: state.isShown,
    notDrawn: state.notDrawn ?? null,
    backdropAskedAt: iso(state.drawnAt),
    live:
      need?.kind === "game"
        ? {
            sport: need.sport,
            team: need.team,
            league: need.league.path,
            board: game?.board === undefined ? null : boardLine(game.board),
            next: game?.next === undefined ? null : nextLine(game.next, need.team),
            isNone: game?.isNone === true,
          }
        : null,
    game: gameOf(entry, now),
    lastPoll: iso(state.lastPoll),
    nextPoll: need === undefined ? null : iso(state.nextPoll),
    isPolling: state.isPolling,
    fetches: state.fetches.map(note),
    errors: Object.fromEntries(Object.entries(state.fetchErrors).map(([host, each]) => [host, note(each)])),
    userAgent: { value: state.userAgent ?? null, isHonoured: state.isAgentHonoured ?? null, isEspnViaCurl: state.isEspnViaCurl === true },
    teams: Object.entries(state.teams?.leagues ?? {}).map(([league, list]) => ({ league, teams: list.teams.length, at: iso(list.at) ?? "" })),
    teamFailures: Object.entries(state.teamFailures).map(([league, failed]) => ({ league, failures: failed.count, error: failed.error, retryAt: iso(failed.until) ?? "" })),
    feeds: Object.entries(state.feeds).map(([kind, data]) => {
      const feed = FEEDS.find(each => each.kind === kind)
      let isOk: boolean | null = null
      try {
        isOk = feed?.isOk === undefined ? null : feed.isOk(data.data)
      } catch {
        isOk = false
      }
      return { kind, key: data.key, version: data.version, isOk }
    }),
    callouts: calloutsOf(state.settings),
    callout: held !== undefined && now < held.until ? held.word : null,
    fileErrors: { ...state.fileErrors },
    tickError: state.tickError === undefined ? null : { at: iso(state.tickError.at) ?? "", error: state.tickError.error },
  }
}

// ---------- where a whole game is ----------

// A reel of the board (src/sports/broadcast.ts): a stack of rows under a
// clip, stepped by keyframes, so the row inside the clip at a moment is what
// the board shows then. Its keys may step several rows at once (steps(m)).
type Reel = { duration: number; first: number; keys: { pct: number; y: number; steps: number }[]; rows: { y: number; text: string }[]; clip: { top: number; bottom: number } }

const numberOf = (text: string | undefined): number => Number(text ?? Number.NaN)
const unescaped = (text: string): string => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")

function reelOf(svg: string, name: string): Reel | undefined {
  const group = new RegExp(`<g clip-path="url\\(#([\\w-]+)\\)"[^>]*><g class="${name}">([\\s\\S]*?)</g></g>`).exec(svg)
  if (group === null) return undefined
  const clip = new RegExp(`<clipPath id="${group[1] ?? ""}"><rect[^>]*?\\by="(-?[\\d.]+)"[^>]*?\\bheight="([\\d.]+)"`).exec(svg)
  if (clip === null) return undefined
  const rows = [...(group[2] ?? "").matchAll(/<text[^>]*?\by="(-?[\d.]+)"[^>]*>([^<]*)<\/text>/g)].map(match => ({ y: numberOf(match[1]), text: unescaped(match[2] ?? "") }))
  const rule = new RegExp(`\\.${name}\\{translate:0 (-?[\\d.]+)px(?:;animation:${name} ([\\d.]+)s)?`).exec(svg)
  const frames = new RegExp(`@keyframes ${name}\\{((?:[\\d.]+%\\{[^}]*\\})*)\\}`).exec(svg)
  const keys = [...(frames?.[1] ?? "").matchAll(/([\d.]+)%\{([^}]*)\}/g)].flatMap(match => {
    const y = /translate:0 (-?[\d.]+)px/.exec(match[2] ?? "")
    return y === null ? [] : [{ pct: numberOf(match[1]), y: numberOf(y[1]), steps: numberOf(/steps\((\d+)\)/.exec(match[2] ?? "")?.[1] ?? "0") }]
  })
  const top = numberOf(clip[1])
  return { duration: numberOf(rule?.[2] ?? "0"), first: numberOf(rule?.[1] ?? "0"), keys, rows, clip: { top, bottom: top + numberOf(clip[2]) } }
}

// The reel's shift `at` seconds in: the key in force, and for one that steps
// through rows, as many of its steps as are done.
function shiftAt(reel: Reel, at: number): number {
  if (reel.keys.length === 0 || !(reel.duration > 0)) return reel.first
  const pct = Math.min(100, Math.max(0, (at / reel.duration) * 100))
  let index = -1
  reel.keys.forEach((key, k) => {
    if (key.pct <= pct + 1e-9) index = k
  })
  const key = reel.keys[index]
  if (key === undefined) return reel.first
  const next = reel.keys[index + 1]
  if (key.steps <= 0 || next === undefined || next.pct <= key.pct) return key.y
  return key.y + ((next.y - key.y) * Math.floor(((pct - key.pct) / (next.pct - key.pct)) * key.steps + 1e-9)) / key.steps
}

// What a whole game's segment shows on its board `at` seconds in: the period
// (xp) and the clock, minutes (xm0) and seconds (xs1) or the match minute
// alone: "Q2 5:57", "2H 47'", or "TOP 3" with no clock.
export function boardAt(svg: string, at: number): string | undefined {
  const shown = (name: string): string | undefined => {
    const reel = reelOf(svg, name)
    if (reel === undefined) return undefined
    const shift = shiftAt(reel, at)
    return reel.rows.find(row => row.y + shift >= reel.clip.top - 1e-6 && row.y + shift <= reel.clip.bottom + 1e-6)?.text
  }
  const minutes = shown("xm0")
  const seconds = shown("xs1")
  const parts = [shown("xp"), minutes === undefined || seconds === undefined ? minutes : `${minutes}:${seconds}`].filter((part): part is string => part !== undefined && part !== "")
  return parts.length === 0 ? undefined : parts.join(" ")
}

// The board is read from the segment the runtime holds for the app, so the
// status reads no file of its own; until the app draws it, the board is null.
function gameOf(entry: Entry | undefined, now: number): GamePlace | null {
  const sport = entry === undefined ? undefined : sportOf(entry.id)
  if (entry === undefined || sport === undefined) return null
  const whole = wholeAt(entry, now)
  const file = whole === undefined ? undefined : entry.full?.files[whole.index]
  if (whole === undefined || file === undefined) return { sport, length: "highlights", part: null, parts: null, board: null }
  const svg = heldFile(file)
  return { sport, length: "full", part: whole.index + 1, parts: entry.full?.files.length ?? null, board: svg === undefined ? null : (boardAt(svg, whole.at) ?? null) }
}

// A time as the person reads it, "1:33:54 PM", and how far from now.
function clock(text: string | null): string {
  if (text === null) return "never"
  const at = new Date(text)
  const hours = at.getHours()
  return `${hours % 12 === 0 ? 12 : hours % 12}:${String(at.getMinutes()).padStart(2, "0")}:${String(at.getSeconds()).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`
}

function distance(text: string | null, now: string): string {
  if (text === null) return ""
  const ms = Date.parse(text) - Date.parse(now)
  const size = Math.abs(ms)
  const words = size < 60_000 ? `${Math.round(size / 1000)} s` : size < 2 * 60 * 60_000 ? `${Math.round(size / 60_000)} min` : `${Math.round(size / (60 * 60_000))} h`
  return ms >= 0 ? ` (in ${words})` : ` (${words} ago)`
}

const SHOWN_FETCHES = 8

export function statusText(status: Status): string {
  const lines: string[] = []
  const { scene, live } = status
  lines.push(`Scene: ${scene.label === null ? "none" : `${scene.label} (${scene.choice})`}${scene.name === null ? "" : `, drawn as ${scene.name}${scene.window === null ? "" : `, ${scene.window}`}`}`)
  lines.push(
    `Shown: ${status.isShown ? "yes" : "no"}. Apps attached: ${status.surfaces.length === 0 ? "none" : status.surfaces.join(", ")}.` +
      `${status.notDrawn === null ? "" : ` The last set was not drawn: ${status.notDrawn}.`}` +
      ` Backdrop last asked for: ${clock(status.backdropAskedAt)}${distance(status.backdropAskedAt, status.at)}.`,
  )
  const game = status.game
  if (game !== null) {
    const name = SPORT_NAMES[game.sport as keyof typeof SPORT_NAMES] ?? game.sport
    lines.push(`Game: ${game.length === "full" ? [name, "Full game", ...(game.part === null || game.parts === null ? [] : [`part ${game.part} of ${game.parts}`]), ...(game.board === null ? [] : [game.board])].join(" · ") : `${name} · Highlights`}`)
  }
  if (live === null) lines.push("Live team: none (the scene on show follows no real game).")
  else {
    lines.push(`Live team: ${live.team} in ${live.league}. Real game: ${live.board ?? (live.isNone ? "none this season or last" : "waiting for the first answer")}. Next: ${(live.next ?? "none known").replace(/^NEXT · /, "")}. Until a game is in play the scoreboard shows the scene's simulated game, marked SIM, and the ticker shows these.`)
  }
  lines.push(`Polls: last ${clock(status.lastPoll)}${distance(status.lastPoll, status.at)}, next ${status.nextPoll === null ? "none (nothing on show needs live data)" : `${clock(status.nextPoll)}${distance(status.nextPoll, status.at)}`}${status.isPolling ? ", one in flight" : ""}.`)
  const shown = status.fetches.slice(-SHOWN_FETCHES)
  lines.push(`Fetches: ${status.fetches.length === 0 ? "none yet" : `the last ${shown.length} of ${status.fetches.length}, newest last:`}`)
  for (const each of shown) lines.push(`  ${clock(each.at)}  ${each.error === undefined ? String(each.status ?? "") : `failed: ${each.error}`}  ${each.url}${each.via === undefined ? "" : ` (via ${each.via})`}`)
  const agent = status.userAgent
  lines.push(
    `User-Agent: ${agent.value ?? "not sent yet"}, ${agent.isHonoured === null ? "ESPN has not answered yet" : agent.isHonoured ? "sent as asked (ESPN answered)" : "replaced by the host (ESPN answered 403)"}` +
      `${agent.isEspnViaCurl ? "; ESPN is asked through curl" : ""}.`,
  )
  const errors = Object.entries(status.errors)
  lines.push(`Last error by host: ${errors.length === 0 ? "none" : ""}`)
  for (const [host, each] of errors) lines.push(`  ${host}: ${clock(each.at)}${distance(each.at, status.at)}, ${each.error ?? `status ${each.status}`} (${each.url})`)
  lines.push(`Team lists: ${status.teams.length === 0 ? "none cached" : status.teams.map(each => `${each.league} (${each.teams})`).join(", ")}.`)
  for (const each of status.teamFailures) lines.push(`  ${each.league} failed ${each.failures}x: ${each.error}; asked again at ${clock(each.retryAt)}${distance(each.retryAt, status.at)}.`)
  lines.push(`Feeds: ${status.feeds.length === 0 ? "none loaded" : status.feeds.map(each => `${each.kind} v${each.version}${each.isOk === false ? " (last load failed)" : ""}`).join(", ")}.`)
  lines.push(`Callouts: ${status.callouts ? "on" : "off"}${status.callout === null ? "" : `, showing ${status.callout}`}.`)
  for (const [file, error] of Object.entries(status.fileErrors)) lines.push(`Could not write ${file}: ${error}`)
  if (status.tickError !== null) lines.push(`Last tick error, ${clock(status.tickError.at)}: ${status.tickError.error}`)
  lines.push(`Written as JSON to ${status.folder}/.themes-status.json, at most every ${STATUS_EVERY_MS / 1000} s.`)
  return lines.join("\n")
}

// Writes the status file when STATUS_EVERY_MS has passed since the last write.
export async function writeStatus($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  if (state.statusAt !== undefined && now - state.statusAt < STATUS_EVERY_MS) return
  state.statusAt = now
  const status = await statusOf($)
  const path = await statusPath($)
  if (!status.isApp) {
    const other = rawOf(await $.fs.read(path).catch(() => undefined))
    const at = Date.parse(typeof other.at === "string" ? other.at : "")
    if (other.isApp === true && other.session !== status.session && now - at < APP_STATUS_KEPT_MS) return
  }
  try {
    await $.fs.write(path, `${JSON.stringify(status, null, 2)}\n`)
    delete state.fileErrors[".themes-status.json"]
  } catch (error) {
    state.fileErrors[".themes-status.json"] = String(error)
  }
}
