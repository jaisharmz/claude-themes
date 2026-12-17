// A real game on a sports scene's scoreboard: the followed team's game today
// from ESPN's scoreboard, or, on a day it plays none, its latest final from
// its schedule until the day of its next game; drawn in the box the scene
// declares in place of its own scoreboard group (src/sports/CONTRACT.md). The
// game's situation (down and distance, count and runners, the next game) goes
// in the scene's situation bar, and its big plays in the callouts group.

import { escapeXml } from "./teams"
import type { League, Sport, Team } from "./teams"

// A schedule's events carry no team colors, so such a side is marked and
// dressed from the league's team list where that is cached. `id` is ESPN's
// team id, which the situation and the plays name a team by.
export const NO_COLOR = "#888888"
export type Side = { abbr: string; score: string; color: string; alt: string; isWinner: boolean; isColorless?: true; id?: string }
// A play as ESPN names it: the last play of a game in play, or one of a soccer
// match's goals and cards. `kind` is ESPN's type ("Passing Touchdown", "Red
// Card"), `side` the team that made it.
export type Play = { id: string; kind: string; text: string; scoreValue: number; side?: "home" | "away"; clock?: string }
// A game in play's situation, from ESPN's scoreboard: football's down and
// distance, the ball's spot, who has it and whether it is in the red zone;
// baseball's count, outs and runners.
export type Situation = {
  down?: string
  spot?: string
  possession?: "home" | "away"
  isRedZone?: true
  balls?: number
  strikes?: number
  outs?: number
  bases?: readonly [boolean, boolean, boolean]
}
export type Board = {
  id: string
  state: "pre" | "in" | "post"
  home: Side
  away: Side
  detail: string
  start: number
  // the game clock in seconds, where the sport keeps one
  clock?: number
  situation?: Situation
  play?: Play
  // a soccer match's goals and cards so far
  events?: Play[]
}
export type Box = { x: number; y: number; width: number; height: number }

const BASE = "https://site.api.espn.com/apis/site/v2/sports"

const ymd = (ms: number): string => {
  const day = new Date(ms)
  return `${day.getFullYear()}${String(day.getMonth() + 1).padStart(2, "0")}${String(day.getDate()).padStart(2, "0")}`
}

export const scoreboardUrl = (league: League, now: number): string => `${BASE}/${league.path}/scoreboard?dates=${ymd(now)}`
export const scheduleUrl = (league: League, abbr: string, season?: number): string =>
  `${BASE}/${league.path}/teams/${encodeURIComponent(abbr.toLowerCase())}/schedule${season === undefined ? "" : `?season=${season}`}`

type EspnCompetitor = { homeAway?: string; winner?: boolean; score?: unknown; team?: { id?: string; abbreviation?: string; color?: string; alternateColor?: string } }
type EspnStatus = { clock?: number; period?: number; displayClock?: string; type?: { state?: string; name?: string; shortDetail?: string; completed?: boolean } }
type EspnPlay = { id?: string; type?: { text?: string }; text?: string; scoreValue?: number; team?: { id?: string } }
type EspnSituation = {
  lastPlay?: EspnPlay
  downDistanceText?: string
  shortDownDistanceText?: string
  possessionText?: string
  possession?: string
  isRedZone?: boolean
  balls?: number
  strikes?: number
  outs?: number
  onFirst?: unknown
  onSecond?: unknown
  onThird?: unknown
}
type EspnDetail = { type?: { id?: string; text?: string }; clock?: { value?: number; displayValue?: string }; team?: { id?: string }; scoreValue?: number; scoringPlay?: boolean; redCard?: boolean }
type EspnEvent = { id?: string; date?: string; status?: EspnStatus; competitions?: { status?: EspnStatus; competitors?: EspnCompetitor[]; situation?: EspnSituation; details?: EspnDetail[] }[] }

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"]

function clockTime(ms: number): string {
  const at = new Date(ms)
  const hours = at.getHours()
  return `${hours % 12 === 0 ? 12 : hours % 12}:${String(at.getMinutes()).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`
}

// The period and clock as a scoreboard writes them; before the start, the
// kickoff's day (today, a weekday this week, else its date) and its time.
function detailOf(sport: Sport, status: EspnStatus, start: number, now: number): string {
  const state = status.type?.state
  const short = status.type?.shortDetail ?? ""
  if (state === "pre") {
    const day = new Date(start)
    const today = new Date(now)
    const sameDay = day.toDateString() === today.toDateString()
    const named = sameDay ? "TODAY" : start > now && start - now < 6 * 24 * 60 * 60_000 ? (WEEKDAYS[day.getDay()] ?? "") : `${MONTHS[day.getMonth()]} ${day.getDate()}`
    return `${named} · ${/\bTBD\b/.test(short) ? "TBD" : clockTime(start)}`
  }
  if (state === "post") {
    const final = short.toUpperCase().replace(/^FT$/, "FINAL")
    const day = new Date(start)
    const today = new Date(now)
    return day.toDateString() === today.toDateString() ? final : `${final} · ${MONTHS[day.getMonth()]} ${day.getDate()}`
  }
  if (/HALFTIME/.test(status.type?.name ?? "")) return "HALF"
  if ((sport === "basketball" || sport === "football") && typeof status.period === "number" && status.period > 0) {
    const regular = 4
    const period = status.period <= regular ? `Q${status.period}` : status.period === regular + 1 ? "OT" : `${status.period - regular}OT`
    return status.displayClock === undefined ? period : `${period} ${status.displayClock}`
  }
  // A match's half with its minute: "2H 73'".
  if (sport === "soccer" && typeof status.period === "number" && status.period > 0) {
    const half = status.period === 1 ? "1H" : status.period === 2 ? "2H" : status.period >= 5 ? "PENS" : "ET"
    return short === "" ? half : `${half} ${short}`
  }
  return short
}

const scoreText = (score: unknown): string => {
  if (typeof score === "string") return score
  if (typeof score === "object" && score !== null && "displayValue" in score) return String((score as { displayValue: unknown }).displayValue)
  return ""
}

function boardOf(sport: Sport, event: EspnEvent, now: number): Board | undefined {
  const competition = event.competitions?.[0]
  const status = event.status ?? competition?.status
  const state = status?.type?.state
  if (competition === undefined || status === undefined || (state !== "pre" && state !== "in" && state !== "post")) return undefined
  const sideOf = (where: "home" | "away"): Side | undefined => {
    const one = competition.competitors?.find(each => each.homeAway === where)
    const abbr = one?.team?.abbreviation
    if (one === undefined || abbr === undefined) return undefined
    const hex = (value: string | undefined) => (/^#?[0-9a-fA-F]{6}$/.test(value ?? "") ? `#${(value ?? "").replace("#", "").toLowerCase()}` : undefined)
    const own = hex(one.team?.color)
    const color = own ?? NO_COLOR
    return {
      abbr,
      score: state === "pre" ? "" : scoreText(one.score),
      color,
      alt: hex(one.team?.alternateColor) ?? color,
      isWinner: state === "post" && one.winner === true,
      ...(own === undefined ? { isColorless: true as const } : {}),
      ...(typeof one.team?.id === "string" ? { id: one.team.id } : {}),
    }
  }
  const home = sideOf("home")
  const away = sideOf("away")
  if (home === undefined || away === undefined) return undefined
  const start = Date.parse(event.date ?? "") || now
  const sideById = (id: string | undefined): "home" | "away" | undefined => (id === undefined ? undefined : id === home.id ? "home" : id === away.id ? "away" : undefined)
  const raw = competition.situation
  const situation = state === "in" && raw !== undefined ? situationOf(raw, sideById) : undefined
  const last = raw?.lastPlay
  const play: Play | undefined =
    last?.id === undefined
      ? undefined
      : { id: last.id, kind: last.type?.text ?? "", text: last.text ?? "", scoreValue: typeof last.scoreValue === "number" ? last.scoreValue : 0, ...withSide(sideById(last.team?.id)) }
  const events = (competition.details ?? []).map((detail, index): Play => {
    const kind = detail.redCard === true ? "Red Card" : detail.scoringPlay === true ? "Goal" : (detail.type?.text ?? "")
    const clock = detail.clock?.displayValue
    return {
      id: `${detail.type?.id ?? index}|${detail.clock?.value ?? index}|${detail.team?.id ?? ""}`,
      kind,
      text: detail.type?.text ?? kind,
      scoreValue: typeof detail.scoreValue === "number" ? detail.scoreValue : 0,
      ...withSide(sideById(detail.team?.id)),
      ...(clock === undefined ? {} : { clock }),
    }
  })
  return {
    id: event.id ?? "",
    state,
    home,
    away,
    detail: detailOf(sport, status, start, now),
    start,
    ...(typeof status.clock === "number" ? { clock: status.clock } : {}),
    ...(situation === undefined ? {} : { situation }),
    ...(play === undefined ? {} : { play }),
    ...(events.length === 0 ? {} : { events }),
  }
}

const withSide = (side: "home" | "away" | undefined): { side?: "home" | "away" } => (side === undefined ? {} : { side })

// A runner on a base is `true` on ESPN's scoreboard, or the runner himself.
const isOn = (value: unknown): boolean => value === true || (typeof value === "object" && value !== null)

function situationOf(raw: EspnSituation, sideById: (id: string | undefined) => "home" | "away" | undefined): Situation | undefined {
  const down = raw.shortDownDistanceText ?? raw.downDistanceText
  const possession = sideById(raw.possession)
  const count = (value: unknown): number | undefined => (typeof value === "number" && value >= 0 ? value : undefined)
  const balls = count(raw.balls)
  const strikes = count(raw.strikes)
  const outs = count(raw.outs)
  const hasBases = "onFirst" in raw || "onSecond" in raw || "onThird" in raw
  const situation: Situation = {
    ...(down === undefined || down === "" ? {} : { down: down.toUpperCase() }),
    ...(raw.possessionText === undefined || raw.possessionText === "" ? {} : { spot: raw.possessionText.toUpperCase() }),
    ...(possession === undefined ? {} : { possession }),
    ...(raw.isRedZone === true ? { isRedZone: true as const } : {}),
    ...(balls === undefined ? {} : { balls }),
    ...(strikes === undefined ? {} : { strikes }),
    ...(outs === undefined ? {} : { outs }),
    ...(hasBases ? { bases: [isOn(raw.onFirst), isOn(raw.onSecond), isOn(raw.onThird)] as const } : {}),
  }
  return Object.keys(situation).length === 0 ? undefined : situation
}

// A game in play with its last down and distance kept while ESPN leaves them
// out between plays (a timeout, a review), within the same quarter and score:
// never across the half, a quarter's end or a score, when the drive is over.
export function carrySituation(before: Board | undefined, after: Board): Board {
  const kept = before?.situation
  if (before === undefined || kept?.down === undefined || after.state !== "in" || after.situation?.down !== undefined || before.id !== after.id) return after
  const period = (board: Board) => board.detail.split(" ")[0]
  if (after.detail === "HALF" || period(before) !== period(after) || before.home.score !== after.home.score || before.away.score !== after.away.score) return after
  const { down, spot, possession, isRedZone } = kept
  return {
    ...after,
    situation: {
      ...after.situation,
      down,
      ...(spot === undefined ? {} : { spot }),
      ...(possession === undefined ? {} : { possession }),
      ...(isRedZone === true ? { isRedZone } : {}),
    },
  }
}

const plays = (board: Board, abbr: string): boolean => [board.home.abbr, board.away.abbr].some(each => each.toLowerCase() === abbr.toLowerCase())

// The team's game in a day's scoreboard: one in play first, then one just
// finished, then the next to start.
export function gameToday(sport: Sport, source: string, abbr: string, now: number): Board | undefined {
  const boards = gamesToday(sport, source, now).filter(board => plays(board, abbr))
  const rank = { in: 0, post: 1, pre: 2 }
  return boards.sort((a, b) => rank[a.state] - rank[b.state] || b.start - a.start)[0]
}

// Every game on a day's scoreboard, as ESPN lists them, for the pickers' "On
// screen now" (hooks/now.ts) as well as the followed team's own.
export function gamesToday(sport: Sport, source: string, now: number): Board[] {
  const events = (JSON.parse(source) as { events?: EspnEvent[] }).events ?? []
  return events.map(event => boardOf(sport, event, now)).filter((board): board is Board => board !== undefined)
}

// The team's latest final in its schedule and its next game to start, and the
// season to look in for a final when the schedule shown is a new one with
// nothing played yet.
export function latestFinal(sport: Sport, source: string, now: number): { board?: Board; next?: Board; earlierSeason?: number } {
  const data = JSON.parse(source) as { events?: EspnEvent[]; requestedSeason?: { year?: number } }
  const boards = (data.events ?? []).map(event => boardOf(sport, event, now)).filter((board): board is Board => board !== undefined)
  const board = boards.filter(each => each.state === "post").sort((a, b) => b.start - a.start)[0]
  const next = boards.filter(each => each.state === "pre" && each.start > now).sort((a, b) => a.start - b.start)[0]
  const upcoming = next === undefined ? {} : { next }
  if (board !== undefined) return { board, ...upcoming }
  const year = data.requestedSeason?.year
  return typeof year === "number" ? { earlierSeason: year - 1, ...upcoming } : upcoming
}

// Local midnight at the start of a moment's day.
const dayStart = (ms: number): number => {
  const day = new Date(ms)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

// What the scoreboard shows from the schedule when the day's scoreboard has no
// game of the team's: its latest final, with the score, until the day of its
// next game; on that day, or with no final at all, the next game. The next
// game itself goes in the situation bar (situationGroup).
export function scheduleBoard(found: { board?: Board; next?: Board }, now: number): Board | undefined {
  const { board, next } = found
  if (next !== undefined && (board === undefined || dayStart(next.start) <= now)) return next
  return board
}

// When the schedule's choice changes by itself: the start of the next game's
// day, if it is still to come.
export function scheduleTurn(found: { board?: Board; next?: Board }, now: number): number | undefined {
  if (found.next === undefined) return undefined
  const at = dayStart(found.next.start)
  return at > now ? at : undefined
}

// A board's sides dressed in their teams' colors from the league's list, where
// the answer carried none (a schedule's events do not).
export function dressBoard(board: Board, teams: readonly Team[] | undefined): Board {
  const dress = (side: Side): Side => {
    const team = side.isColorless === true ? teams?.find(each => each.abbr.toLowerCase() === side.abbr.toLowerCase()) : undefined
    if (team === undefined) return side
    const { isColorless: _, ...rest } = side
    return { ...rest, color: team.color, alt: team.alt }
  }
  return { ...board, home: dress(board.home), away: dress(board.away) }
}

// How long until the board is worth asking again: a minute in play, until
// the start before one, and half an hour once it is over.
export function pollDelay(board: Board | undefined, now: number): number {
  if (board?.state === "in") return 60_000
  if (board?.state === "pre") return Math.min(5 * 60_000, Math.max(60_000, board.start - now))
  return 30 * 60_000
}

// What a board shows, so a change to any of it draws the scene again: the
// score, the clock and the situation.
export const boardKey = (board: Board | undefined): string =>
  board === undefined
    ? "none"
    : `${board.state}|${board.away.abbr}${board.away.score}|${board.home.abbr}${board.home.score}|${board.detail}${board.situation === undefined ? "" : `|${JSON.stringify(board.situation)}`}${board.play === undefined ? "" : `|${board.play.id}`}`

// A board as one line, for /themes status: "SF 33 / NYG 23 · FINAL · Dec 6",
// or before the start "LAR @ SF · SUN · 1:25 PM".
export const boardLine = (board: Board): string =>
  board.state === "pre" ? `${board.away.abbr} @ ${board.home.abbr} · ${board.detail}` : `${board.away.abbr} ${board.away.score} / ${board.home.abbr} ${board.home.score} · ${board.detail}`

const fixed = (value: number): string => (Math.round(value * 10) / 10).toString()

// ---------- fitting words to a box ----------

// Each character's width in em in a bold sans-serif (Helvetica and Arial agree
// on them), so words are fitted to a box by the room they take, not by how
// many letters they have. Any other character counts as a wide one.
const WIDTHS: readonly (readonly [number, string])[] = [
  [0.238, "'"],
  [0.278, " .,/Iijl"],
  [0.333, "!():;-·ft"],
  [0.389, "r*"],
  [0.5, "z"],
  [0.556, "0123456789Jacekvxys#$–"],
  [0.584, "+=<>"],
  [0.611, "FLTZbdghnopqu?"],
  [0.667, "EPSVXY"],
  [0.722, "ABCDHKNRU&"],
  [0.778, "GOQw"],
  [0.833, "M"],
  [0.889, "m%"],
  [0.944, "W"],
  [0.975, "@"],
  [1, "…"],
]
const EM = new Map(WIDTHS.flatMap(([width, chars]) => [...chars].map(char => [char, width] as const)))
export const emWidth = (words: string): number => [...words].reduce((sum, char) => sum + (EM.get(char) ?? 0.75), 0)

// Words are fitted with a little room to spare, for a sans-serif a little
// wider than Helvetica.
const SPARE = 0.95

// The first wording, longest first, that fits `room` at `size`.
const fitting = (wordings: readonly string[], size: number, room: number): string | undefined => wordings.find(words => emWidth(words) * size <= room * SPARE)

// A bar's words take this share of its height. Every scene's bar is at least
// 19 px tall at a 1440 px window, so its words are 12 px or more there
// (src/sports/CONTRACT.md 6): a line too long for the bar is said shorter,
// never drawn smaller.
const BAR_TEXT = 0.66

// A scoreboard's words take this share of a row, about what the scenes' own
// boards give theirs.
const ROW_TEXT = 0.66

// The room the live mark takes before the first status line, in em.
const DOT = 0.8

// The period and clock (or final and date) as one or two lines: "Q1" over
// "11:20", "2H" over "73'", "FINAL" over "Dec 6".
function statusLines(detail: string): string[] {
  const dated = detail.split(" · ")
  if (dated.length === 2) return dated
  const timed = /^(\S+) (\d+:\d\d|\d+'(?:\+\d+')?)$/.exec(detail)
  return timed === null ? [detail] : [timed[1] ?? detail, timed[2] ?? ""]
}

// The status's lines arranged to be largest in their room: on one line, as
// written, or a word to a line, each line at most a row tall.
function arranged(lines: readonly string[], tall: number, room: number, row: number, live: boolean): { lines: string[]; size: number; step: number } {
  const words = lines.join(" ").split(" ")
  const options = [[lines.join(" ")], [...lines], words]
  let best = { lines: [lines.join(" ")], size: 0, step: row }
  for (const option of options) {
    const step = Math.min(tall / option.length, row)
    const size = Math.min(step * ROW_TEXT, ...option.map((line, index) => (room * SPARE) / (emWidth(line) + (live && index === 0 ? DOT : 0))))
    if (size > best.size) best = { lines: option, size, step }
  }
  return best
}

// The scoreboard group: both sides with a chip of their color and their score,
// and the period and clock, or the final, inside the scene's box. A box at
// least half as tall as wide stacks all three; a wider one sets the sides in
// two rows with the status beside them, as a broadcast does. With no game, the
// followed team alone: "…" while its lookup has not answered, and NO RECENT
// GAME only when its schedule truly has none (`isNone`). The words are sized
// to the box's rows, as large as the scenes' own boards draw theirs.
export function scoreboardGroup(box: Box, board: Board | undefined, team: string, options: { isNone?: boolean; color?: string } = {}): string {
  const { x, y, width, height } = box
  const pad = Math.min(width, height) * 0.07
  const ink = "#f4f6f9"
  const dim = "#c3cbd6"
  let body = ""
  const label = (tx: number, ty: number, size: number, words: string, options: { anchor?: string; color?: string; weight?: number } = {}) =>
    `<text x="${fixed(tx)}" y="${fixed(ty)}" font-size="${fixed(size)}" fill="${options.color ?? ink}" font-weight="${options.weight ?? 700}"${options.anchor === undefined ? "" : ` text-anchor="${options.anchor}"`}>${escapeXml(words)}</text>`
  const live = board?.state === "in"
  const lines = board !== undefined ? statusLines(board.detail) : options.isNone === true ? ["NO RECENT", "GAME"] : ["…"]
  const teamColor = options.color ?? NO_COLOR
  const sides: readonly Side[] = board === undefined ? [{ abbr: team, score: "", color: teamColor, alt: teamColor, isWinner: false }] : [board.away, board.home]
  const stacked = height / width >= 0.5
  const rows = stacked ? 3 : 2
  const row = (height - pad * 2) / rows
  // The sides' column: a chip, the name, the score at its right edge; one
  // size for both sides, the widest fitted with a score of two digits or more.
  const column = stacked ? width - pad * 2 : width * 0.62 - pad
  const chip = row * 0.62
  const nameAt = chip * 0.28 + row * 0.22
  const scoreEnd = column - (stacked ? 0 : pad * 0.6)
  const widest = Math.max(...sides.map(side => emWidth(side.abbr) + 0.6 + Math.max(emWidth(side.score), emWidth("00"))))
  const size = Math.min(row * ROW_TEXT, ((scoreEnd - nameAt) * SPARE) / widest)
  sides.forEach((side, index) => {
    const cy = y + pad + row * (index + 0.5)
    const look = { weight: side.isWinner ? 800 : 700, ...(board?.state === "post" && !side.isWinner ? { color: dim } : {}) }
    body += `<rect x="${fixed(x + pad)}" y="${fixed(cy - chip / 2)}" width="${fixed(chip * 0.28)}" height="${fixed(chip)}" rx="${fixed(chip * 0.08)}" fill="${side.color}" stroke="#ffffff" stroke-opacity=".5" stroke-width="1"/>`
    body += label(x + pad + nameAt, cy + size * 0.36, size, side.abbr, look)
    if (side.score !== "") body += label(x + pad + scoreEnd, cy + size * 0.36, size, side.score, { anchor: "end", ...look })
  })
  // The status: in the rows the sides leave when stacked, else in a column of
  // its own beside them.
  const left = stacked ? x + pad : x + width * 0.62 + pad * 0.6
  const room = stacked ? width - pad * 2 : width * 0.38 - pad * 1.6
  const top = stacked ? y + pad + row * sides.length : y + pad
  const tall = stacked ? row * (rows - sides.length) : row * 2
  if (!stacked) body += `<rect x="${fixed(x + width * 0.62)}" y="${fixed(y + pad * 0.8)}" width="1" height="${fixed(height - pad * 1.6)}" fill="#ffffff" fill-opacity=".22"/>`
  const status = arranged(lines, tall, room, row, live)
  const first = top + (tall - status.step * status.lines.length) / 2
  status.lines.forEach((line, index) => {
    const cy = first + status.step * (index + 0.5)
    const dot = live && index === 0 ? DOT * status.size : 0
    const start = left + (room - emWidth(line) * status.size - dot) / 2
    if (dot > 0) body += `<circle cx="${fixed(start + status.size * 0.3)}" cy="${fixed(cy)}" r="${fixed(status.size * 0.22)}" fill="#ff4d4f"/>`
    body += label(start + dot + (emWidth(line) * status.size) / 2, cy + status.size * 0.36, status.size, line, { anchor: "middle", color: index === 0 ? ink : dim, weight: 600 })
  })
  return (
    `<g id="scoreboard" font-family="sans-serif">` +
    `<rect x="${fixed(x)}" y="${fixed(y)}" width="${fixed(width)}" height="${fixed(height)}" rx="${fixed(Math.min(height * 0.12, 12))}" fill="#0b0f14" fill-opacity=".86" stroke="#ffffff" stroke-opacity=".18"/>` +
    `${body}</g>`
  )
}

// Where a scene's top-level `<g id="...">` group starts and ends, the whole
// balanced group, or undefined when the scene has none.
export function groupSpan(svg: string, id: string): { start: number; end: number } | undefined {
  const open = new RegExp(`<g\\b[^>]*\\bid=["']${id}["'][^>]*>`).exec(svg)
  if (open === null) return undefined
  const start = open.index
  if (open[0].endsWith("/>")) return { start, end: start + open[0].length }
  const tags = /<g\b[^>]*?(\/?)>|<\/g\s*>/g
  tags.lastIndex = start + open[0].length
  let depth = 1
  for (let tag = tags.exec(svg); tag !== null; tag = tags.exec(svg)) {
    if (tag[0].startsWith("</")) depth--
    else if (tag[1] !== "/") depth++
    if (depth === 0) return { start, end: tag.index + tag[0].length }
  }
  return undefined
}

// The scene with its own group of that id replaced by this one, whole; a
// scene without one is left as it is. An empty group removes it.
export function replaceGroup(svg: string, id: string, group: string): string {
  const span = groupSpan(svg, id)
  return span === undefined ? svg : `${svg.slice(0, span.start)}${group}${svg.slice(span.end)}`
}

export const removeGroup = (svg: string, id: string): string => replaceGroup(svg, id, "")

// The scene with its own scoreboard group taken out and this one in its
// place, or set last when it has none.
export function withScoreboard(svg: string, group: string): string {
  if (groupSpan(svg, "scoreboard") !== undefined) return replaceGroup(svg, "scoreboard", group)
  const end = svg.lastIndexOf("</svg>")
  return end < 0 ? svg : `${svg.slice(0, end)}${group}${svg.slice(end)}`
}

// ---------- the situation bar ----------

const WEEKDAY_TIME = /^(TODAY|SUN|MON|TUE|WED|THU|FRI|SAT|[A-Z][a-z]{2} \d+) · (.+)$/

// The next game as the bar says it, longest first: "NEXT · SUN 1:25 PM · vs
// LAR", then "SUN 1:25 PM · vs LAR", "SUN 1:25 · vs LAR"; "@ LAR" when the
// team is the visitor.
export function nextWordings(next: Board, team: string): string[] {
  const isHome = next.home.abbr.toLowerCase() === team.toLowerCase()
  const against = `${isHome ? "vs" : "@"} ${isHome ? next.away.abbr : next.home.abbr}`
  const when = WEEKDAY_TIME.exec(next.detail)
  if (when === null) return [`NEXT · ${next.detail} · ${against}`, `${next.detail} · ${against}`, against]
  const [day, time] = [when[1] ?? "", when[2] ?? ""]
  return [`NEXT · ${day} ${time} · ${against}`, `${day} ${time} · ${against}`, `${day} ${time.replace(/ [AP]M$/, "")} · ${against}`, against]
}

export const nextLine = (next: Board, team: string): string => nextWordings(next, team)[0] ?? ""

// The words, chip and runners the bar shows for a game in play: `text` when it
// fits, else the first of `shorter` that does.
type Line = { text: string; shorter?: readonly string[]; chip?: string; isAlert?: true; bases?: readonly [boolean, boolean, boolean] }

// Between plays (a kickoff, a timeout, the half): the clock, and what ESPN
// calls the last play.
function playLine(board: Board): Line {
  const kind = board.play?.kind.toUpperCase() ?? ""
  return kind === "" ? { text: board.detail } : { text: `${board.detail} · ${kind}`, shorter: [kind, board.detail] }
}

// A basketball play in a word, for a bar with no room for ESPN's own name of it.
const PLAY_WORDS: readonly (readonly [RegExp, string])[] = [
  [/rebound/i, "REB"],
  [/free throw/i, "FT"],
  [/foul/i, "FOUL"],
  [/turnover|traveling|bad pass|lost ball|violation/i, "TO"],
  [/steal/i, "STL"],
  [/block/i, "BLK"],
  [/timeout/i, "TIMEOUT"],
  [/dunk/i, "DUNK"],
  [/layup/i, "LAYUP"],
  [/jump ?ball/i, "JUMP BALL"],
  [/three|3pt/i, "3PT"],
  [/shot|jumper/i, "SHOT"],
]
const playWord = (kind: string): string => PLAY_WORDS.find(([pattern]) => pattern.test(kind))?.[1] ?? (kind.split(" ")[0] ?? "").toUpperCase()

export function situationLine(sport: Sport, board: Board): Line {
  const situation = board.situation
  const sideOf = (side: "home" | "away" | undefined) => (side === undefined ? undefined : board[side])
  if (sport === "football") {
    const holder = sideOf(situation?.possession)
    if (situation?.down === undefined) return playLine(board)
    const text = `${situation.down}${situation.spot === undefined ? "" : ` · ${situation.spot}`}`
    return { text, shorter: [situation.down], ...(holder === undefined ? {} : { chip: holder.color }), ...(situation.isRedZone === true ? { isAlert: true as const } : {}) }
  }
  if (sport === "baseball") {
    if (situation?.balls === undefined && situation?.outs === undefined) return playLine(board)
    const outs = situation.outs ?? 0
    return {
      text: `${situation.balls ?? 0}-${situation.strikes ?? 0} · ${outs} ${outs === 1 ? "OUT" : "OUTS"}`,
      ...(situation.bases === undefined ? {} : { bases: situation.bases }),
    }
  }
  if (sport === "soccer") {
    // The latest goal or card, else the match's half and minute.
    const last = board.events?.[board.events.length - 1]
    if (last === undefined) return { text: board.detail }
    const by = sideOf(last.side)
    const kind = last.kind.toUpperCase()
    const team = by === undefined ? "" : ` · ${by.abbr}`
    const clock = last.clock === undefined ? "" : ` ${last.clock}`
    return { text: `${kind}${team}${clock}`, shorter: [`${kind}${team}`, kind], ...(by === undefined ? {} : { chip: by.color }), ...(last.kind === "Red Card" ? { isAlert: true as const } : {}) }
  }
  // Basketball: the last play and the team that made it, in a word when ESPN's
  // name for it does not fit; else who has the ball, where ESPN says. The
  // period and clock are on the scoreboard.
  const play = board.play
  const holder = sideOf(situation?.possession)
  if (play !== undefined && play.kind !== "") {
    const by = sideOf(play.side)
    const team = by === undefined ? "" : ` · ${by.abbr}`
    const word = playWord(play.kind)
    const chip = (by ?? holder)?.color
    return { text: `${play.kind.toUpperCase()}${team}`, shorter: [`${word}${team}`, word], ...(chip === undefined ? {} : { chip }) }
  }
  if (holder !== undefined) return { text: `${holder.abbr} BALL`, chip: holder.color }
  return { text: board.detail }
}

// The situation group, drawn in the box the scene declares for its bar: the
// game in play's situation; with none in play, the next game; "…" while the
// first answer is on its way; and nothing at all when there is no game to
// name. The words are sized to the bar's height and said shorter when long.
export function situationGroup(box: Box, sport: Sport, team: string, view: { board?: Board; next?: Board; isNone?: boolean }): string {
  const { board, next } = view
  const line: Line | undefined =
    board?.state === "in"
      ? situationLine(sport, board)
      : next !== undefined
        ? (([text, ...shorter]) => ({ text: text ?? "", shorter }))(nextWordings(next, team))
        : board === undefined && view.isNone !== true
          ? { text: "…" }
          : undefined
  if (line === undefined) return `<g id="situation"/>`
  const { x, y, width, height } = box
  const pad = height * 0.18
  let left = x + pad
  let body = ""
  if (line.chip !== undefined) {
    const chip = height - pad * 2
    body += `<rect x="${fixed(left)}" y="${fixed(y + pad)}" width="${fixed(chip * 0.32)}" height="${fixed(chip)}" rx="${fixed(chip * 0.08)}" fill="${line.chip}" stroke="#ffffff" stroke-opacity=".5" stroke-width="1"/>`
    left += chip * 0.32 + pad
  }
  let right = x + width - pad
  if (line.bases !== undefined) {
    // A small diamond: second at the top, first at the right, third at the left.
    const size = (height - pad * 2) * 0.42
    const cx = right - size * 1.5
    const cy = y + height / 2
    const spots: readonly [number, number, boolean][] = [
      [cx + size, cy + size * 0.35, line.bases[0]],
      [cx, cy - size * 0.55, line.bases[1]],
      [cx - size, cy + size * 0.35, line.bases[2]],
    ]
    for (const [bx, by, isOn] of spots) {
      body += `<rect x="${fixed(bx - size / 2)}" y="${fixed(by - size / 2)}" width="${fixed(size)}" height="${fixed(size)}" transform="rotate(45 ${fixed(bx)} ${fixed(by)})" fill="${isOn ? "#ffd23f" : "none"}" stroke="#f4f6f9" stroke-opacity=".8" stroke-width="1"/>`
    }
    right = cx - size * 1.8
  }
  const wordings = [line.text, ...(line.shorter ?? [])]
  const room = right - left
  const fits = fitting(wordings, height * BAR_TEXT, room)
  // Only a line with no wording short enough is drawn smaller.
  const words = fits ?? wordings[wordings.length - 1] ?? ""
  const size = fits === undefined ? Math.min(height * BAR_TEXT, (room * SPARE) / Math.max(emWidth(words), 1)) : height * BAR_TEXT
  body += `<text x="${fixed(left)}" y="${fixed(y + height / 2 + size * 0.36)}" font-size="${fixed(size)}" fill="#f4f6f9" font-weight="700">${escapeXml(words)}</text>`
  return `<g id="situation" font-family="sans-serif">${barBackground(box, line.isAlert === true ? "#7a121b" : "#0b0f14")}${body}</g>`
}

// A bar's background: across the field box at any strip width, as the
// scenes' own bars are (src/sports/broadcast.ts): it reaches two view widths
// past each side of the declared box, and the field's svg clips it at its
// edges, so a wide strip shows a full-width bar, not a tab in its middle.
const REACH = 2
function barBackground(box: Box, fill: string): string {
  const { x, y, width, height } = box
  return (
    `<rect x="${fixed(x - width * REACH)}" y="${fixed(y)}" width="${fixed(width * (1 + 2 * REACH))}" height="${fixed(height)}" fill="${fill}" fill-opacity=".86"/>` +
    `<rect x="${fixed(x - width * REACH)}" y="${fixed(y + height - 1)}" width="${fixed(width * (1 + 2 * REACH))}" height="1" fill="#ffffff" fill-opacity=".18"/>`
  )
}

// ---------- between games: the simulated game, marked, and a ticker ----------

// The real games as the ticker words them while the followed team's game is
// not in play, a page each and each page's wordings longest first: the last
// final and the next game ("LAST · SF 33–23 NYG", "NEXT · SUN 1:25 PM vs
// LAR"); on game day the game's time alone ("TODAY 1:25 PM vs LAR"); NO RECENT
// GAME only when the schedule truly has none; "…" while the first answer is on
// its way.
export function tickerPages(view: { board?: Board; next?: Board; isNone?: boolean }, team: string): string[][] {
  const { board } = view
  const upcoming = view.next ?? (board?.state === "pre" ? board : undefined)
  const last = board?.state === "post" ? board : undefined
  const sides = (game: Board) => {
    const isHome = game.home.abbr.toLowerCase() === team.toLowerCase()
    return { us: isHome ? game.home : game.away, them: isHome ? game.away : game.home, isHome }
  }
  const pages: string[][] = []
  const when = upcoming === undefined ? undefined : WEEKDAY_TIME.exec(upcoming.detail)
  const day = when?.[1] ?? upcoming?.detail ?? ""
  if (last !== undefined && day !== "TODAY") {
    const { us, them } = sides(last)
    const score = `${us.abbr} ${us.score}–${them.score} ${them.abbr}`
    pages.push([`LAST · ${score}`, score])
  }
  if (upcoming !== undefined) {
    const { them, isHome } = sides(upcoming)
    const against = `${isHome ? "vs" : "@"} ${them.abbr}`
    const time = when?.[2] ?? ""
    const at = (clock: string) => (clock === "" ? day : `${day} ${clock}`)
    const short = time.replace(/ [AP]M$/, "")
    pages.push(
      day === "TODAY"
        ? [`TODAY ${time} ${against}`, `TODAY ${short} ${against}`, `TODAY ${against}`]
        : [`NEXT · ${at(time)} ${against}`, `NEXT · ${at(short)} ${against}`, `${at(time)} ${against}`, `${at(short)} ${against}`, against],
    )
  }
  if (pages.length > 0) return pages
  return [view.isNone === true ? [`${team} · NO RECENT GAME`, "NO RECENT GAME"] : ["…"]]
}

// The ticker group in its box: the pages on one line when they fit, else each
// on its own, taking turns every four seconds. Its words are sized like the
// bar's. With reduced motion the last page (the next game) stays.
export function tickerGroup(box: Box, pages: readonly (readonly string[])[]): string {
  const { x, y, width, height } = box
  const pad = height * 0.18
  const room = width - pad * 2
  const big = height * BAR_TEXT
  const text = (words: string, extra = "") => {
    const size = emWidth(words) * big <= room * SPARE ? big : (room * SPARE) / Math.max(emWidth(words), 1)
    return `<text${extra} x="${fixed(x + pad)}" y="${fixed(y + height / 2 + size * 0.36)}" font-size="${fixed(size)}" fill="#f4f6f9" font-weight="700">${escapeXml(words)}</text>`
  }
  const wordingOf = (page: readonly string[]) => fitting(page, big, room) ?? page[page.length - 1] ?? ""
  const together = pages.map(page => page[0] ?? "").join(" · ")
  let body: string
  if (pages.length === 1 || fitting([together], big, room) !== undefined) body = text(pages.length === 1 ? wordingOf(pages[0] ?? []) : together)
  else {
    const turn = 4
    const every = turn * pages.length
    const shown = (100 / pages.length).toFixed(2)
    body =
      `<style>@keyframes themes-ticker{0%{opacity:1}${(Number(shown) - 4).toFixed(2)}%{opacity:1}${shown}%{opacity:0}${(100 - 4).toFixed(2)}%{opacity:0}100%{opacity:1}}` +
      `.themes-ticker-page{opacity:0;animation:themes-ticker ${every}s linear infinite}` +
      `@media (prefers-reduced-motion:reduce){.themes-ticker-page{animation:none}.themes-ticker-page.is-last{opacity:1}}</style>` +
      pages
        .map((page, index) => text(wordingOf(page), ` class="themes-ticker-page${index === pages.length - 1 ? " is-last" : ""}" style="animation-delay:${-index * turn}s"`))
        .join("")
  }
  return `<g id="ticker" font-family="sans-serif">${barBackground(box, "#0b0f14")}${body}</g>`
}

// The svg element around a point in the scene, nested inside the root one:
// where its opening tag starts, the tag, its attributes and where it ends.
function svgAround(svg: string, index: number): { start: number; tag: string; attrs: string; end: number } | undefined {
  const tags = /<svg\b([^>]*)>|<\/svg\s*>/g
  const open: { start: number; tag: string; attrs: string }[] = []
  let tag = tags.exec(svg)
  for (; tag !== null && tag.index < index; tag = tags.exec(svg)) {
    if (tag[0].startsWith("</")) open.pop()
    else if (!tag[0].endsWith("/>")) open.push({ start: tag.index, tag: tag[0], attrs: tag[1] ?? "" })
  }
  const around = open[open.length - 1]
  if (around === undefined || open.length < 2) return undefined
  for (let depth = 1; tag !== null; tag = tags.exec(svg)) {
    if (tag[0].startsWith("</")) depth--
    else if (!tag[0].endsWith("/>")) depth++
    if (depth === 0) return { ...around, end: tag.index + tag[0].length }
  }
  return undefined
}

const viewBoxOf = (attrs: string): Box | undefined => {
  const numbers = /\bviewBox=["']([^"']+)["']/.exec(attrs)?.[1]?.trim().split(/[\s,]+/).map(Number)
  if (numbers === undefined || numbers.length !== 4 || !numbers.every(Number.isFinite)) return undefined
  const [x, y, width, height] = numbers as [number, number, number, number]
  return { x, y, width, height }
}

// The scene with the ticker across the bottom of its field's box, at every
// window shape: in an svg of its own laid over the field's, with the field's
// place and view but pinned to the bottom (the field's is pinned to the top),
// so it sits on the box's bottom edge, over the field and outside its camera.
// `height` is the ticker's in the field's units, the bar's. A scene with no
// field svg is left as it is.
export function withTicker(svg: string, pages: readonly (readonly string[])[], height: number): string {
  const inside = groupSpan(svg, "situation") ?? groupSpan(svg, "camera")
  const field = inside === undefined ? undefined : svgAround(svg, inside.start)
  const view = field === undefined ? undefined : viewBoxOf(field.attrs)
  if (field === undefined || view === undefined) return svg
  const attrs = field.attrs.replace(/\s+(?:preserveAspectRatio|overflow|id)=(["'])[^"']*\1/g, "")
  const group = tickerGroup({ x: view.x, y: view.y + view.height - height, width: view.width, height }, pages)
  return `${svg.slice(0, field.end)}<svg${attrs} preserveAspectRatio="xMidYMax meet" overflow="hidden">${group}</svg>${svg.slice(field.end)}`
}

// The mark on every sports scene's scoreboard, saying which game is on: SIM
// (the scene's own game, or a followed team's between its games), LIVE (a
// followed game in play), REPLAY and its year (a famous game replayed), or
// FINAL and its day (a followed game, for an hour after it ends). A tab
// across the middle of the board's top edge; four tenths of it reach into
// the box, less than the boards leave above their first row there.
export type BadgeKind = "sim" | "live" | "replay" | "final"
const BADGE_LOOKS: Readonly<Record<BadgeKind, { fill: string; ink: string }>> = {
  sim: { fill: "#ffd23f", ink: "#111111" },
  live: { fill: "#e5243b", ink: "#ffffff" },
  replay: { fill: "#4a86e8", ink: "#ffffff" },
  final: { fill: "#c3cbd6", ink: "#111111" },
}
export type Badge = { kind: BadgeKind; text: string }

export function badgeGroup(box: Box, badge: Badge): string {
  const look = BADGE_LOOKS[badge.kind]
  const size = box.height * 0.175
  const tall = size * 1.25
  const wide = (emWidth(badge.text) + 0.9) * size
  const left = box.x + (box.width - wide) / 2
  const middle = box.y - tall * 0.1
  return (
    `<g id="badge" font-family="sans-serif">` +
    `<rect x="${fixed(left)}" y="${fixed(middle - tall / 2)}" width="${fixed(wide)}" height="${fixed(tall)}" rx="${fixed(tall / 2)}" fill="${look.fill}" stroke="#0b0f14" stroke-width="1.5"/>` +
    `<text x="${fixed(left + wide / 2)}" y="${fixed(middle + size * 0.36)}" font-size="${fixed(size)}" font-weight="800" text-anchor="middle" fill="${look.ink}">${escapeXml(badge.text)}</text></g>`
  )
}

// The scene with its badge set just after its scoreboard group, and the svg
// around that group showing what reaches past its box.
export function withBadge(svg: string, box: Box, badge: Badge): string {
  const span = groupSpan(svg, "scoreboard")
  if (span === undefined) return svg
  const marked = `${svg.slice(0, span.end)}${badgeGroup(box, badge)}${svg.slice(span.end)}`
  const around = svgAround(marked, span.start)
  if (around === undefined) return marked
  const tag = /\boverflow=/.test(around.tag) ? around.tag.replace(/\boverflow=(["'])[^"']*\1/, `overflow="visible"`) : around.tag.replace(/^<svg\b/, `<svg overflow="visible"`)
  return `${marked.slice(0, around.start)}${tag}${marked.slice(around.start + around.tag.length)}`
}

// SIM, as it was the only mark.
export const simBadge = (box: Box): string => badgeGroup(box, { kind: "sim", text: "SIM" })
export const withSimBadge = (svg: string, box: Box): string => withBadge(svg, box, { kind: "sim", text: "SIM" })

// How long a followed game stays FINAL on the board after it ends, and how
// long each sport's game lasts, for a final this session never saw in play.
export const FINAL_MS = 60 * 60_000
const GAME_MS: Readonly<Record<Sport, number>> = { football: 3.25 * 3_600_000, basketball: 2.25 * 3_600_000, baseball: 3 * 3_600_000, soccer: 1.9 * 3_600_000 }
export const endOf = (sport: Sport, board: Board, seenEnding?: number): number => seenEnding ?? board.start + GAME_MS[sport]

// FINAL with the game's day, as the badge says it: "FINAL · DEC 6".
export const finalText = (board: Board): string => {
  const day = new Date(board.start)
  return `FINAL · ${(MONTHS[day.getMonth()] ?? "").toUpperCase()} ${day.getDate()}`
}

// ---------- callouts ----------

// How long a callout shows over the field.
export const CALLOUT_MS = 3000

export type Callout = { word: string; side?: "home" | "away" }

const pointsOf = (side: Side): number => Number.parseInt(side.score, 10) || 0

// The big play between two looks at the same game, if there was one: a new
// last play ESPN names (an interception, a fumble, a home run), a new goal or
// red card, else what the score says (six or more points a touchdown, three a
// field goal). The first look at a game calls nothing out, so opening the app
// in the middle of a game does not shout about a touchdown from an hour ago.
export function calloutOf(sport: Sport, before: Board | undefined, after: Board): Callout | undefined {
  if (before === undefined || before.id !== after.id || before.state === "post" || after.state === "pre") return undefined
  const play = after.play !== undefined && after.play.id !== before.play?.id ? after.play : undefined
  const kind = play?.kind ?? ""
  const words = `${kind} ${play?.text ?? ""}`
  const scored = (["home", "away"] as const).map(side => ({ side, points: pointsOf(after[side]) - pointsOf(before[side]) })).filter(each => each.points > 0)
  const top = scored.sort((a, b) => b.points - a.points)[0]
  const by = withSide
  // A play ESPN names is the team's that made it; one read from the score,
  // the team's that scored most.
  const named = (word: string): Callout => ({ word, ...by(play?.side ?? top?.side) })
  const counted = (word: string): Callout => ({ word, ...by(top?.side ?? play?.side) })
  if (sport === "football") {
    if (/interception/i.test(kind)) return named(/touchdown/i.test(kind) || (top?.points ?? 0) >= 6 ? "PICK SIX!" : "INTERCEPTION!")
    if (/fumble/i.test(kind)) return named("FUMBLE!")
    if (/safety/i.test(kind)) return named("SAFETY!")
    if (/touchdown/i.test(kind)) return named("TOUCHDOWN!")
    if (/field goal good/i.test(kind)) return named("FIELD GOAL IS GOOD")
    if ((top?.points ?? 0) >= 6) return counted("TOUCHDOWN!")
    if (top?.points === 3) return counted("FIELD GOAL IS GOOD")
    return undefined
  }
  if (sport === "baseball") {
    if (play !== undefined && /home run|homers|homered/i.test(words)) return { word: /grand slam/i.test(words) || play.scoreValue === 4 ? "GRAND SLAM!" : "HOME RUN!", ...by(play.side ?? top?.side) }
    return undefined
  }
  if (sport === "soccer") {
    const seen = new Set((before.events ?? []).map(each => each.id))
    const fresh = (after.events ?? []).filter(each => !seen.has(each.id))
    const red = fresh.find(each => each.kind === "Red Card")
    const goal = fresh.find(each => each.kind === "Goal")
    if (goal !== undefined || top !== undefined) return { word: "GOAL!", ...by(goal?.side ?? top?.side) }
    if (red !== undefined) return { word: "RED CARD", ...by(red.side) }
    return undefined
  }
  // Basketball: a basket as the clock runs out.
  if (play !== undefined && play.scoreValue > 0 && after.clock === 0) return { word: "BUZZER BEATER!", ...by(play.side) }
  return undefined
}

// The viewBox of the svg element around a point in the scene: the field's,
// for the callouts group.
function viewBoxAt(svg: string, index: number): Box | undefined {
  const tags = /<svg\b([^>]*)>|<\/svg\s*>/g
  const open: string[] = []
  for (let tag = tags.exec(svg); tag !== null && tag.index < index; tag = tags.exec(svg)) {
    if (tag[0].startsWith("</")) open.pop()
    else if (!tag[0].endsWith("/>")) open.push(tag[1] ?? "")
  }
  for (let at = open.length - 1; at >= 0; at--) {
    const numbers = /\bviewBox=["']([^"']+)["']/.exec(open[at] ?? "")?.[1]?.trim().split(/[\s,]+/).map(Number)
    if (numbers !== undefined && numbers.length === 4 && numbers.every(Number.isFinite)) {
      const [x, y, width, height] = numbers as [number, number, number, number]
      return { x, y, width, height }
    }
  }
  return undefined
}

const inkOn = (color: string): string => {
  const n = Number.parseInt(color.replace("#", ""), 16)
  return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 150 ? "#111111" : "#ffffff"
}

// The callouts group for a real play: one banner across the field's strip in
// the color of the team that made the play, popping in and fading on its own
// after about three seconds; none, an empty group, so the scene's own
// simulated exclamations never show over a real game.
export function calloutGroup(view: Box, word: string | undefined, color = "#c8102e"): string {
  if (word === undefined) return `<g id="callouts"/>`
  const width = view.width * 0.92
  const height = Math.min(view.width * 0.2, view.height * 0.09)
  const x = view.x + (view.width - width) / 2
  const y = view.y + view.height * 0.38
  const size = Math.min(height * 0.6, (width * 0.9) / (0.64 * word.length))
  const ink = inkOn(color)
  return (
    `<g id="callouts" font-family="sans-serif">` +
    `<style>@keyframes themes-callout{0%{opacity:0;transform:scale(.6)}8%{opacity:1;transform:scale(1.12)}16%{transform:scale(1)}80%{opacity:1}100%{opacity:0;transform:scale(1)}}` +
    `#themes-callout{transform-box:fill-box;transform-origin:center;animation:themes-callout ${CALLOUT_MS / 1000}s ease-out forwards}` +
    `@media (prefers-reduced-motion:reduce){#themes-callout{display:none}}</style>` +
    `<g id="themes-callout">` +
    `<rect x="${fixed(x)}" y="${fixed(y)}" width="${fixed(width)}" height="${fixed(height)}" rx="${fixed(height * 0.18)}" fill="${color}" stroke="#ffffff" stroke-opacity=".7" stroke-width="2"/>` +
    `<text x="${fixed(x + width / 2)}" y="${fixed(y + height / 2 + size * 0.36)}" font-size="${fixed(size)}" font-weight="900" text-anchor="middle" fill="${ink}">${escapeXml(word)}</text>` +
    `</g></g>`
  )
}

// The scene with its callouts group holding this callout (or none), drawn in
// the coordinates of the svg the group sits in. A scene with no callouts group
// is left as it is.
export function withCallout(svg: string, word: string | undefined, color?: string): string {
  const span = groupSpan(svg, "callouts")
  if (span === undefined) return svg
  const view = viewBoxAt(svg, span.start)
  if (view === undefined) return replaceGroup(svg, "callouts", `<g id="callouts"/>`)
  return replaceGroup(svg, "callouts", calloutGroup(view, word, color))
}
