// Lichess TV: the top game being played on Lichess right now, on a board in
// the left gutter, with both players, their ratings and clocks, the last move
// tinted, and an evaluation bar beside the board saying who is winning. It
// reads Lichess's public endpoints, needs no account, and sends nothing about
// the person.
//
// The runtime hands in its own fetch as `get`. A refresh asks for the game's
// moves (one request), and also for the channel list once a minute or when a
// game ends (two), and for Lichess's cloud evaluation of the newest position,
// once per position and one request at a time. After a 429 it asks for
// nothing for a minute, as Lichess's API page says to, and a cloud that keeps
// answering 429 waits longer each time.
//
// The bar follows the board: each move it shows eases the bar to that
// position's evaluation, the cloud's where Lichess has one, else this file's
// own quick guess (material and a piece-square table, played out through the
// captures), labelled with a "~".
//
// Lichess delays an ongoing game's export by a few moves, and the runtime
// refreshes every 10 to 20 seconds, so the board plays the game back about
// one refresh behind, each move at the pace it was played (the clock tags say
// how long each move took). Each load extends one timeline of absolute times
// that it carries from the load before, so one drawing hands over to the next
// with nothing jumping. When the replay falls too far behind, or the featured
// game changes, the pieces glide into the new position over a second or two.
// With no game to show, the Opera Game (Morphy, Paris 1858) replays in a loop.
//
// The rules (legal moves, SAN, check) are src/chess/chess.ts's. renderLichess
// is pure and returns one SVG.

import { BISHOP, KING, KNIGHT, PAWN, Position, QUEEN, ROOK, fromOf, isCapture, isCastle, isEnPassant, letterOf, promotionOf, squareName, toOf } from "../src/chess/chess"
import { MATE, whiteShare } from "../src/chess/eval-bar"

export const LICHESS = "https://lichess.org"
export const LICHESS_CHANNELS = `${LICHESS}/api/tv/channels`
export const lichessExportUrl = (id: string): string => `${LICHESS}/game/export/${encodeURIComponent(id)}?clocks=true&evals=false&opening=true&literate=false`

export type LichessGet = (url: string) => Promise<string>
export type LichessLook = "system" | "light" | "dark"
export const LICHESS_LOOKS: readonly LichessLook[] = ["system", "light", "dark"]
// The TV channels that play standard chess, so this file's rules fit them.
export type LichessChannel = "best" | "bullet" | "blitz" | "rapid" | "classical" | "ultraBullet" | "bot" | "computer"
export const LICHESS_TV_CHANNELS: readonly LichessChannel[] = ["best", "bullet", "blitz", "rapid", "classical", "ultraBullet", "bot", "computer"]

// How often the runtime should call loadLichess while the scene is on. The
// loader itself spaces the channel list to once a minute and goes quiet for a
// minute after a 429, so a faster caller still stays polite.
export const LICHESS_REFRESH_MS = 15_000
const CHANNEL_EVERY_MS = 60_000
const QUIET_MS = 60_000
// A game is kept through failed refreshes this long, then the famous game shows.
const STALE_MS = 120_000
// A finished game stays on this long after its last move has played.
const RESULT_HOLD_MS = 8_000
// A new game starts this much of its own time behind its latest known move,
// so there are always moves in hand until the next refresh.
const BUFFER_S = 20
// When more than this is scheduled ahead, the replay skips ahead.
const MAX_LAG_MS = 50_000
// A move that should already have played plays this soon after a redraw.
const LEAD_MS = 300
// Beats already played are dropped this long after.
const KEEP_MS = 3_000
// The pace: no two moves closer than MIN_BEAT seconds, the first two moves
// (whose clocks do not run on Lichess) FIRST_BEAT apart, and a game without
// clocks NO_CLOCK_BEAT apart.
const MIN_BEAT = 0.6
const MAX_BEAT = 600
const FIRST_BEAT = 1.5
const NO_CLOCK_BEAT = 2.5
const GLIDE_MS = 450
const JUMP_MS = 1_200
const SETUP_MS = 1_600
const PROMOTE_MS = 180
// The side to move's clock keeps running this long past the last known move.
const TAIL_MS = 45_000

export type LichessPlayer = { name: string; title?: string; rating?: number }
// One half-move: its SAN as played, its UCI, and the mover's clock after it in seconds.
export type LichessPly = { san: string; uci: string; clock?: number }
export type LichessResult = "*" | "1-0" | "0-1" | "1/2-1/2"
export type LichessGame = {
  id: string
  white: LichessPlayer
  black: LichessPlayer
  // the side at the bottom: the featured player's
  orientation: "white" | "black"
  speed?: string
  rated: boolean
  // seconds, from the time control
  initial?: number
  increment?: number
  opening?: string
  plies: readonly LichessPly[]
  result: LichessResult
  // how it ended, in words: "checkmate", "resignation", "time", "stalemate", "draw" ...
  ending?: string
}
// The replay's timeline: the position after `ply` half-moves stands from `at`
// (ms) on, its move gliding in from then. A jump arrives from a position other
// than the one before (a skip ahead, a new game), all pieces gliding at once.
export type LichessBeat = { ply: number; at: number; jump?: boolean }

// A TV channel's featured game as the channel list names it: its player on
// the side the channel follows, that player's rating, and the game's id.
export type LichessTv = { channel: LichessChannel; gameId: string; player: LichessPlayer; color: "white" | "black" }

export type LichessData = {
  // a live game is shown
  ok: boolean
  fetchedAt: number
  channel: LichessChannel
  // every standard channel's featured game, from the last channel list read
  // (once a minute), for the pickers' "On screen now" (hooks/now.ts)
  channels?: readonly LichessTv[]
  game?: LichessGame
  timeline: readonly LichessBeat[]
  // the board the first beat glides from when it is a jump: 64 letters, a1 to
  // h8, "." for an empty square
  from?: string
  // when the channel list was last read, and when a load last worked
  checkedAt?: number
  lastGoodAt?: number
  // after a 429: no requests before this
  quietUntil?: number
  requests: number
  problems: readonly string[]
  // The bar: the evaluation after each ply of the game shown (0 is the start),
  // the plies whose position the cloud was asked for and answered, with an
  // evaluation or a 404, and what the bar eases from before a first beat
  // that is a jump.
  evals?: Readonly<Record<number, LichessEval>>
  asked?: readonly number[]
  fromEval?: LichessEval
  // after 429s from the cloud: it is not asked before this, and how many in a row
  cloudQuietUntil?: number
  cloudStrikes?: number
}

// An evaluation from White's side in centipawns, a forced mate as ±(MATE -
// plies to mate) as src/chess/evals.ts writes them, and MATE itself for a
// mate on the board. `approx` marks this file's own guess, labelled "~".
export type LichessEval = { cp: number; approx?: true }

export type LichessOptions = { previous?: LichessData; now?: number; channel?: LichessChannel }

// ---------- reading answers ----------

type Obj = Record<string, unknown>
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value)
const textOf = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined)
const numberOf = (value: unknown): number | undefined => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN
  return Number.isFinite(n) ? n : undefined
}
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const pathOf = (url: string): string => url.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/, "")
const GAME_ID = /^[A-Za-z0-9]{8}$/

// The featured game of a channel in /api/tv/channels.
export function featuredOf(text: string, channel: LichessChannel = "best"): { id: string; orientation: "white" | "black" } | { problem: string } {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { problem: "/api/tv/channels: the answer is not JSON" }
  }
  if (!isObj(value)) return { problem: "/api/tv/channels: an unexpected answer" }
  const entry = value[channel]
  const id = isObj(entry) ? textOf(entry.gameId) : undefined
  if (!isObj(entry) || id === undefined || !GAME_ID.test(id)) return { problem: `/api/tv/channels: no ${channel} game on` }
  return { id, orientation: entry.color === "black" ? "black" : "white" }
}

// Every standard channel's featured game in /api/tv/channels, in the order
// LICHESS_TV_CHANNELS lists them; none when the answer is not one.
export function channelsOf(text: string): LichessTv[] | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isObj(value)) return undefined
  const out: LichessTv[] = []
  for (const channel of LICHESS_TV_CHANNELS) {
    const entry = value[channel]
    const gameId = isObj(entry) ? textOf(entry.gameId) : undefined
    if (!isObj(entry) || gameId === undefined || !GAME_ID.test(gameId)) continue
    const user = isObj(entry.user) ? entry.user : {}
    const title = textOf(user.title)
    const rating = numberOf(entry.rating)
    const player: LichessPlayer = { name: textOf(user.name) ?? "?", ...(title === undefined ? {} : { title }), ...(rating === undefined ? {} : { rating }) }
    out.push({ channel, gameId, player, color: entry.color === "black" ? "black" : "white" })
  }
  return out
}

const CLOCK = /\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/

// A PGN's tags, and its moves with the clock after each, skipping variations,
// annotation glyphs and move numbers.
export function readPgn(text: string): { tags: Record<string, string>; moves: { san: string; clock?: number }[]; result?: string } {
  const tags: Record<string, string> = {}
  for (const match of text.matchAll(/^\s*\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/gm)) tags[match[1] ?? ""] = (match[2] ?? "").replace(/\\(.)/g, "$1")
  const body = text.replace(/^\s*\[.*\]\s*$/gm, " ")
  const moves: { san: string; clock?: number }[] = []
  let depth = 0
  let result: string | undefined
  for (const match of body.matchAll(/\{([^}]*)\}|\(|\)|;[^\n]*|[^\s{}();]+/g)) {
    const token = match[0]
    if (token === "(") depth++
    else if (token === ")") depth = Math.max(0, depth - 1)
    else if (depth > 0 || token.startsWith(";")) continue
    else if (token.startsWith("{")) {
      const clock = CLOCK.exec(match[1] ?? "")
      const last = moves[moves.length - 1]
      if (clock !== null && last !== undefined) last.clock = Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3])
    } else if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(token)) result = token
    else if (/^\$\d+$/.test(token)) continue
    else {
      const san = token.replace(/^\d+\.+/, "")
      if (san !== "") moves.push({ san })
    }
  }
  return result === undefined ? { tags, moves } : { tags, moves, result }
}

const SPEEDS = ["ultraBullet", "bullet", "blitz", "rapid", "classical", "correspondence"]

function speedOf(event: string | undefined, initial: number | undefined, increment: number | undefined): string | undefined {
  const named = SPEEDS.find(speed => new RegExp(`\\b${speed}\\b`, "i").test(event ?? ""))
  if (named !== undefined) return named
  if (initial === undefined) return undefined
  // Lichess's own bands, by the estimated game length.
  const estimate = initial + 40 * (increment ?? 0)
  return estimate < 30 ? "ultraBullet" : estimate < 180 ? "bullet" : estimate < 480 ? "blitz" : estimate < 1500 ? "rapid" : "classical"
}

function playerOf(tags: Record<string, string>, side: "White" | "Black"): LichessPlayer {
  const player: LichessPlayer = { name: textOf(tags[side]) ?? side }
  const title = textOf(tags[`${side}Title`])
  if (title !== undefined) player.title = title
  const rating = numberOf(tags[`${side}Elo`])
  if (rating !== undefined) player.rating = rating
  return player
}

// A game export, every move checked against the rules. Moves past one that
// does not read are left off, and said so.
export function gameOf(text: string, id: string, orientation: "white" | "black" = "white"): { game: LichessGame; problems: string[] } | { problem: string } {
  const pgn = readPgn(text)
  // Only standard chess from the usual start: the replay always begins there.
  const variant = pgn.tags["Variant"] ?? "Standard"
  if (variant !== "Standard" || pgn.tags["SetUp"] === "1") return { problem: `${id}: ${variant === "Standard" ? "a set-up position" : variant} is not drawn` }
  if (pgn.moves.length === 0 && pgn.tags["White"] === undefined) return { problem: `${id}: not a game` }
  const problems: string[] = []
  const position = Position.start()
  const plies: LichessPly[] = []
  for (const move of pgn.moves) {
    let encoded: number
    try {
      encoded = position.fromSan(move.san)
    } catch (error) {
      problems.push(`${id}: ${move.san} after ${plies.length} moves: ${(error as Error).message}`)
      break
    }
    const ply: LichessPly = { san: move.san, uci: position.uci(encoded) }
    if (move.clock !== undefined) ply.clock = move.clock
    plies.push(ply)
    position.make(encoded)
  }
  const tagResult = pgn.tags["Result"] ?? pgn.result ?? "*"
  const result: LichessResult = tagResult === "1-0" || tagResult === "0-1" || tagResult === "1/2-1/2" ? tagResult : "*"
  const control = /^(\d+)\+(\d+)$/.exec(pgn.tags["TimeControl"] ?? "")
  const initial = control === null ? undefined : Number(control[1])
  const increment = control === null ? undefined : Number(control[2])
  const game: LichessGame = { id, white: playerOf(pgn.tags, "White"), black: playerOf(pgn.tags, "Black"), orientation, rated: /^rated\b/i.test(pgn.tags["Event"] ?? ""), plies, result }
  const speed = speedOf(pgn.tags["Event"], initial, increment)
  if (speed !== undefined) game.speed = speed
  if (initial !== undefined) game.initial = initial
  if (increment !== undefined) game.increment = increment
  const opening = textOf(pgn.tags["Opening"])
  if (opening !== undefined && opening !== "?") game.opening = opening
  if (result !== "*") game.ending = endingOf(position, pgn.tags["Termination"], result)
  return { game, problems }
}

function endingOf(position: Position, termination: string | undefined, result: LichessResult): string {
  const stuck = position.legalMoves().length === 0
  if (stuck && position.inCheck()) return "checkmate"
  if (stuck) return "stalemate"
  if (/time/i.test(termination ?? "")) return "time"
  if (/abandon/i.test(termination ?? "")) return "abandonment"
  if (/infraction/i.test(termination ?? "")) return "rules infraction"
  return result === "1/2-1/2" ? "draw" : "resignation"
}

// ---------- the timeline ----------

// How long the ply-th half-move (1 based) took, in seconds, from the clocks.
export function beatOf(game: LichessGame, ply: number): number {
  if (ply <= 2) return FIRST_BEAT
  const after = game.plies[ply - 1]?.clock
  const before = game.plies[ply - 3]?.clock
  if (after === undefined || before === undefined) return NO_CLOCK_BEAT
  return clamp(before + (game.increment ?? 0) - after, MIN_BEAT, MAX_BEAT)
}

// The ply to start a new game's replay from: about BUFFER_S of the game's own
// time behind its latest known move.
export function bufferStart(game: LichessGame): number {
  let sum = 0
  for (let ply = game.plies.length; ply >= 1; ply--) {
    sum += beatOf(game, ply)
    if (sum >= BUFFER_S) return ply - 1
  }
  return 0
}

const lastOf = <T>(list: readonly T[]): T | undefined => list[list.length - 1]

// The plies after the timeline's last beat, each at its own pace, none in the past.
function chain(game: LichessGame, timeline: LichessBeat[], now: number): void {
  let last = lastOf(timeline)
  for (let ply = (last?.ply ?? 0) + 1; ply <= game.plies.length; ply++) {
    const gap = last?.jump ? SETUP_MS + 300 : 0
    const at = Math.round(Math.max((last?.at ?? now) + Math.max(beatOf(game, ply) * 1000, gap), now + LEAD_MS))
    last = { ply, at }
    timeline.push(last)
  }
}

// Drops the beats played long ago, keeping the one standing as the anchor.
function pruned(timeline: readonly LichessBeat[], from: string | undefined, now: number): { timeline: LichessBeat[]; from?: string } {
  let index = -1
  for (let i = 0; i < timeline.length; i++) if ((timeline[i]?.at ?? 0) <= now - KEEP_MS) index = i
  if (index < 0) return from === undefined ? { timeline: [...timeline] } : { timeline: [...timeline], from }
  const anchor = timeline[index]
  const rest = timeline.slice(index + 1)
  return { timeline: anchor === undefined ? rest : [{ ply: anchor.ply, at: anchor.at }, ...rest] }
}

const placementOf = (position: Position): string => {
  let out = ""
  for (let rank = 0; rank < 8; rank++) for (let file = 0; file < 8; file++) out += letterOf(position.board[rank * 16 + file] ?? 0) || "."
  return out
}
const START_PLACEMENT = placementOf(Position.start())

// The positions after each ply, the moves, and the king in check after each.
type Replay = { boards: string[]; moves: number[]; checks: number[] }
function replayOf(plies: readonly { uci: string }[]): Replay {
  const position = Position.start()
  const boards = [placementOf(position)]
  const moves: number[] = []
  const checks: number[] = [-1]
  for (const ply of plies) {
    const move = position.fromUci(ply.uci)
    if (move === undefined) break
    position.make(move)
    moves.push(move)
    boards.push(placementOf(position))
    const king = position.kings[position.turn > 0 ? 0 : 1] ?? 0
    checks.push(position.inCheck() ? (king >> 4) * 8 + (king & 7) : -1)
  }
  return { boards, moves, checks }
}

// The board a drawing of `data` shows at `at`, ignoring a glide in progress.
export function boardAt(data: LichessData, at: number): string | undefined {
  const game = data.game
  const first = data.timeline[0]
  if (game === undefined || first === undefined) return undefined
  let shown: LichessBeat | undefined
  for (const beat of data.timeline) if (beat.at <= at) shown = beat
  const boards = replayOf(game.plies).boards
  if (shown === undefined) return first.jump ? (data.from ?? boards[first.ply]) : boards[Math.max(0, first.ply - 1)]
  return boards[Math.min(shown.ply, boards.length - 1)]
}

// The replay of `game` as of `now`, carried on from the data before.
export function timelineOf(game: LichessGame, previous: LichessData | undefined, now: number): { timeline: LichessBeat[]; from?: string } {
  const before = previous?.game
  if (before !== undefined && before.id === game.id && previous !== undefined && previous.timeline.length > 0) {
    const kept = pruned(previous.timeline, previous.from, now)
    const last = lastOf(kept.timeline)
    // More beats than plies: the game was taken back. Glide to where it stands.
    if (last === undefined || last.ply > game.plies.length) {
      const from = boardAt(previous, now)
      const timeline = [{ ply: game.plies.length, at: now + LEAD_MS, jump: true }]
      return from === undefined ? { timeline } : { timeline, from }
    }
    chain(game, kept.timeline, now)
    const end = lastOf(kept.timeline)
    if (end !== undefined && end.at - now > MAX_LAG_MS) {
      // Too far behind: keep what has played, then skip ahead.
      const played = kept.timeline.filter(beat => beat.at <= now)
      const target = bufferStart(game)
      const standing = lastOf(played)?.ply ?? kept.timeline[0]?.ply ?? 0
      if (target > standing) {
        const timeline = [...played, { ply: target, at: now + LEAD_MS, jump: true }]
        chain(game, timeline, now)
        return kept.from === undefined || played.length > 0 ? { timeline } : { timeline, from: kept.from }
      }
    }
    return kept
  }
  // A new game: the pieces glide from the board shown now (the last game's,
  // the Opera Game's, or a fresh set) into the new game's position.
  const from = (previous === undefined ? undefined : previous.game === undefined ? operaBoardAt(now) : boardAt(previous, now)) ?? START_PLACEMENT
  const timeline: LichessBeat[] = [{ ply: bufferStart(game), at: now + LEAD_MS, jump: true }]
  chain(game, timeline, now)
  return { timeline, from }
}

// ---------- who is winning ----------

// Lichess's cloud evaluation of one position: the best line's score from
// White's side, or a 404 for a position nobody has analysed there.
export const lichessCloudUrl = (fen: string): string => `${LICHESS}/api/cloud-eval?fen=${encodeURIComponent(fen)}&multiPv=1`
// After a 429 the cloud waits a minute, then two, four, at most sixteen.
const CLOUD_QUIET_MS = 60_000
const CLOUD_QUIET_MOST_MS = 16 * 60_000
export const cloudBackoff = (strikes: number): number => Math.min(CLOUD_QUIET_MOST_MS, CLOUD_QUIET_MS * 2 ** Math.max(0, strikes - 1))
// Scores past this are a mate's, so a plain one is held under it.
const CP_MOST = 5_000
const MATE_BAND = MATE - 1000

// The position as FEN, with the en passant square only when a pawn can take
// there, as Lichess writes it.
export function fenOf(position: Position): string {
  const rows: string[] = []
  for (let rank = 7; rank >= 0; rank--) {
    let row = ""
    let empty = 0
    for (let file = 0; file < 8; file++) {
      const letter = letterOf(position.board[rank * 16 + file] ?? 0)
      if (letter === "") empty++
      else {
        row += (empty > 0 ? String(empty) : "") + letter
        empty = 0
      }
    }
    rows.push(row + (empty > 0 ? String(empty) : ""))
  }
  const castling = ["K", "Q", "k", "q"].filter((_, index) => (position.castling & (1 << index)) !== 0).join("") || "-"
  const passant = position.passant
  const behind = passant - 16 * position.turn
  const takes = passant >= 0 && [behind - 1, behind + 1].some(square => !(square & 0x88) && position.board[square] === PAWN * position.turn)
  return `${rows.join("/")} ${position.turn > 0 ? "w" : "b"} ${castling} ${takes ? squareName(passant) : "-"} ${position.halfmove} ${position.fullmove}`
}

// The cloud's answer as an evaluation. Its mate counts the mating side's
// moves: 2n - 1 plies when that side is to move, 2n when the other is.
export function cloudEvalOf(text: string, whiteToMove: boolean): LichessEval | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  const line = isObj(value) && Array.isArray(value.pvs) ? value.pvs[0] : undefined
  if (!isObj(line)) return undefined
  const mate = numberOf(line.mate)
  if (mate !== undefined && mate !== 0) return mateIn(mate, whiteToMove)
  const cp = numberOf(line.cp)
  return cp === undefined ? undefined : { cp: clamp(Math.round(cp), -CP_MOST, CP_MOST) }
}
const mateIn = (moves: number, whiteToMove: boolean): LichessEval => ({ cp: Math.sign(moves) * (MATE - (2 * Math.abs(moves) - (moves > 0 === whiteToMove ? 1 : 0))) })

// This file's own guess, for a position the cloud does not have: material
// and a piece-square table, played out through the captures on offer (and
// every way out of a check), so a piece about to be taken back is not counted
// lost. At most a few milliseconds a position in the hooks' runtime, which
// runs about twenty times slower than Node: a one-ply search there took 13 to
// 23 ms a position, so there is none.
const WORTH = [0, 100, 320, 330, 500, 900, 0]
const PHASE = [0, 0, 1, 1, 2, 4, 0]
// Each piece's bonus on each square, from its own side (rank 0 its home):
// [type * 2] in the middlegame, [type * 2 + 1] in the endgame. Pawns gain as
// they advance, knights and bishops toward the middle, rooks on the seventh,
// and the king stays tucked in until the endgame, then comes out.
const SPOTS: Int16Array[] = []
for (let type = PAWN; type <= KING; type++) {
  for (const late of [false, true]) {
    const table = new Int16Array(64)
    for (let square = 0; square < 64; square++) {
      const file = square & 7
      const rank = square >> 3
      // 0 on the rim to 3 in the four middle squares
      const ring = Math.min(file, 7 - file, rank, 7 - rank)
      const middle = (file === 3 || file === 4) && (rank === 3 || rank === 4)
      table[square] =
        type === PAWN
          ? ((late ? [0, 0, 10, 20, 35, 55, 85, 0] : [0, 0, 5, 10, 20, 35, 60, 0])[rank] ?? 0) + (middle ? 10 : 0)
          : type === KNIGHT
            ? ring * 12 - 18
            : type === BISHOP
              ? ring * 6 - 8
              : type === ROOK
                ? rank === 6 ? 15 : 0
                : type === QUEEN
                  ? ring * 3 - 4
                  : late
                    ? ring * 12 - 20
                    : rank === 0 ? (file <= 2 || file >= 6 ? 20 : 0) : rank === 1 ? -10 : -30
    }
    SPOTS[type * 2 + (late ? 1 : 0)] = table
  }
}

// The position's balance in centipawns, from White's side.
function balanceOf(position: Position): number {
  const board = position.board
  let middle = 0
  let late = 0
  let phase = 0
  let bishops = 0
  for (let square = 0; square < 128; square++) {
    if (square & 0x88) {
      square += 7
      continue
    }
    const piece = board[square] ?? 0
    if (piece === 0) continue
    const side = piece > 0 ? 1 : -1
    const type = piece * side
    const own = (side > 0 ? square >> 4 : 7 - (square >> 4)) * 8 + (square & 7)
    const worth = WORTH[type] ?? 0
    middle += side * (worth + (SPOTS[type * 2]?.[own] ?? 0))
    late += side * (worth + (SPOTS[type * 2 + 1]?.[own] ?? 0))
    phase += PHASE[type] ?? 0
    if (type === BISHOP) bishops += side
  }
  const weight = Math.min(phase, 24)
  return Math.round((middle * weight + late * (24 - weight)) / 24) + (bishops >= 2 ? 30 : bishops <= -2 ? -30 : 0)
}

// A mate in the search scores SURE less the plies to it.
const SURE = 100_000
const QUIET_PLIES = 6
const GUESS_NODES = 100
const LISTS = Array.from({ length: QUIET_PLIES + 1 }, () => new Int32Array(256))
let nodesLeft = 0

// The moves in `list`, takings of the biggest pieces by the smallest first.
function ordered(position: Position, list: Int32Array, count: number): number[] {
  const board = position.board
  const ranked: [number, number][] = []
  for (let i = 0; i < count; i++) {
    const move = list[i] ?? 0
    const victim = isEnPassant(move) ? PAWN : Math.abs(board[toOf(move)] ?? 0)
    const rank = (isCapture(move) ? 10 * (WORTH[victim] ?? 0) - (WORTH[Math.abs(board[fromOf(move)] ?? 0)] ?? 0) / 10 + 1 : 0) + (promotionOf(move) === QUEEN ? 8_000 : 0)
    ranked.push([rank, move])
  }
  return ranked.sort((a, b) => b[0] - a[0]).map(each => each[1])
}

// The balance from the side to move once the captures on offer have played
// out (alpha-beta): it stands pat when nothing is worth taking, except in
// check, where it tries every way out, and none is mate.
function settled(position: Position, alpha: number, beta: number, ply: number): number {
  nodesLeft--
  const check = position.inCheck()
  const stand = balanceOf(position) * position.turn
  let best = check ? -(SURE - ply) : stand
  if (best >= beta) return best
  const list = LISTS[ply]
  if (list === undefined || nodesLeft <= 0) return check ? stand : best
  const count = position.generate(list, check)
  for (const move of ordered(position, list, count)) {
    position.make(move)
    if (position.illegal()) {
      position.unmake()
      continue
    }
    const score = -settled(position, -beta, -Math.max(alpha, best), ply + 1)
    position.unmake()
    if (score > best) {
      best = score
      if (best >= beta) return best
    }
  }
  return best
}

export function guessOf(position: Position): LichessEval {
  if (position.legalMoves().length === 0) return { cp: position.inCheck() ? -position.turn * MATE : 0 }
  if (position.insufficientMaterial()) return { cp: 0 }
  nodesLeft = GUESS_NODES
  const score = settled(position, -2 * SURE, 2 * SURE, 0) * position.turn
  // A mate it found is certain: every way out for the side mated was tried.
  if (Math.abs(score) > SURE - 100) return { cp: Math.sign(score) * (MATE - (SURE - Math.abs(score))) }
  return { cp: clamp(score, -CP_MOST, CP_MOST), approx: true }
}

// How much of the bar is White's: half when level, all of it for a mate.
export const evalShare = (value: LichessEval | undefined): number => (value === undefined ? 0.5 : whiteShare(value.cp))

// The bar's label: +1.3, −0.4, M3 (−M3 for Black's mate), 1-0 for a mate on
// the board, and "~" before this file's own guesses.
const MINUS = "\u2212"
export function evalLabel(value: LichessEval): string {
  const { cp } = value
  const rough = value.approx === true ? "~" : ""
  if (Math.abs(cp) >= MATE) return cp > 0 ? "1-0" : "0-1"
  if (Math.abs(cp) >= MATE_BAND) return `${rough}${cp < 0 ? MINUS : ""}M${Math.max(1, Math.ceil((MATE - Math.abs(cp)) / 2))}`
  const pawns = Math.round(Math.abs(cp) / 10) / 10
  return `${rough}${pawns === 0 ? "" : cp > 0 ? "+" : MINUS}${pawns.toFixed(1)}`
}

// The evaluation standing after `ply`: its own, or the last one before it.
function heldEval(evals: Readonly<Record<number, LichessEval>> | undefined, ply: number): LichessEval | undefined {
  for (let at = ply; at >= 0; at--) {
    const value = evals?.[at]
    if (value !== undefined) return value
  }
  return undefined
}

// The evaluation a drawing of `data` shows at `at`.
export function evalAt(data: LichessData, at: number): LichessEval | undefined {
  const first = data.timeline[0]
  if (data.game === undefined || first === undefined) return undefined
  let shown: LichessBeat | undefined
  for (const beat of data.timeline) if (beat.at <= at) shown = beat
  if (shown === undefined) return first.jump ? data.fromEval : heldEval(data.evals, first.ply - 1)
  return heldEval(data.evals, shown.ply)
}

// One cloud request at a time, even across loads that overlap.
let cloudBusy = false

type Read = (url: string) => Promise<{ text: string } | { problem: string }>

// The bar's evaluations for a game just read: those the last load had for
// the same game, a guess for each new position the replay shows, and the
// cloud's for the newest position, asked once.
async function weigh(data: LichessData, carried: LichessData | undefined, previous: LichessData | undefined, read: Read, now: number, problems: string[]): Promise<void> {
  const game = data.game
  if (game === undefined) return
  const same = carried?.game?.id === game.id
  const evals: Record<number, LichessEval> = same ? { ...(carried?.evals ?? {}) } : {}
  const asked = same ? [...(carried?.asked ?? [])] : []
  const first = data.timeline[0]
  if (first?.jump === true) {
    // A jump eases the bar from what was shown, as the pieces glide from it.
    const before = carried?.timeline[0]
    const from = same && before?.jump === true && before.at === first.at ? carried?.fromEval : carried === undefined ? undefined : carried.game === undefined ? operaEvalAt(now) : evalAt(carried, now)
    if (from !== undefined) data.fromEval = from
  }
  // From the position before the first beat, which the bar shows until it.
  const newest = game.plies.length
  const lowest = first === undefined ? newest : Math.max(0, first.ply - 1)
  const position = Position.start()
  let reached = 0
  for (let ply = 0; ply <= newest; ply++) {
    if (ply > 0) {
      const move = position.fromUci(game.plies[ply - 1]?.uci ?? "")
      if (move === undefined) break
      position.make(move)
    }
    reached = ply
    if (ply >= lowest && evals[ply] === undefined) evals[ply] = guessOf(position)
  }
  const strikes = previous?.cloudStrikes
  const quiet = previous?.cloudQuietUntil
  if (quiet !== undefined && now < quiet) data.cloudQuietUntil = quiet
  if (strikes !== undefined) data.cloudStrikes = strikes
  // A finished position is already exact, and a quiet cloud is not asked.
  const ask = reached === newest && !asked.includes(newest) && evals[newest]?.approx === true && !cloudBusy && (quiet === undefined || now >= quiet)
  if (ask) {
    cloudBusy = true
    let answer: { text: string } | { problem: string }
    try {
      answer = await read(lichessCloudUrl(fenOf(position)))
    } finally {
      cloudBusy = false
    }
    if ("text" in answer || /\b404\b/.test(answer.problem)) {
      const value = "text" in answer ? cloudEvalOf(answer.text, position.turn > 0) : undefined
      if (value !== undefined) evals[newest] = value
      asked.push(newest)
      delete data.cloudStrikes
      delete data.cloudQuietUntil
    } else if (isRateLimit(answer.problem)) {
      // Told to wait: every request waits the minute, the cloud longer each time.
      const count = (strikes ?? 0) + 1
      data.cloudStrikes = count
      data.cloudQuietUntil = now + cloudBackoff(count)
      data.quietUntil = now + QUIET_MS
      problems.push(answer.problem)
    } else problems.push(answer.problem)
  }
  data.evals = evals
  data.asked = asked
}

// ---------- loading ----------

function keep(previous: LichessData | undefined, now: number, channel: LichessChannel, requests: number, problems: string[], quietUntil?: number): LichessData {
  const base: LichessData =
    previous?.game !== undefined && now - (previous.lastGoodAt ?? 0) < STALE_MS
      ? { ...previous, ...pruned(previous.timeline, previous.from, now), fetchedAt: now, requests, problems }
      : { ok: false, fetchedAt: now, channel, timeline: [], requests, problems }
  if (base.from === undefined) delete base.from
  if (quietUntil !== undefined) base.quietUntil = quietUntil
  else delete base.quietUntil
  if (previous?.checkedAt !== undefined && base.checkedAt === undefined) base.checkedAt = previous.checkedAt
  // The cloud's backoff outlasts the game it was asked about.
  if (previous?.cloudQuietUntil !== undefined && now < previous.cloudQuietUntil) base.cloudQuietUntil = previous.cloudQuietUntil
  else delete base.cloudQuietUntil
  if (previous?.cloudStrikes !== undefined) base.cloudStrikes = previous.cloudStrikes
  return base
}

const isRateLimit = (problem: string) => /\b429\b/.test(problem)

// One refresh. Pass the last load's data as `previous`: it carries the
// replay's timeline, so the next drawing continues the last one.
export async function loadLichess(get: LichessGet, options: LichessOptions = {}): Promise<LichessData> {
  const result = await loadTv(get, options)
  return result.channels === undefined && options.previous?.channels !== undefined ? { ...result, channels: options.previous.channels } : result
}

async function loadTv(get: LichessGet, options: LichessOptions): Promise<LichessData> {
  const now = options.now ?? Date.now()
  const previous = options.previous
  const channel = options.channel ?? previous?.channel ?? "best"
  let requests = 0
  const problems: string[] = []
  const read = async (url: string): Promise<{ text: string } | { problem: string }> => {
    requests++
    try {
      return { text: await get(url) }
    } catch (error) {
      return { problem: `${pathOf(url)}: ${String(error).replace(/^Error: /, "").slice(0, 120)}` }
    }
  }
  const failed = (problem: string): LichessData => {
    problems.push(problem)
    return keep(previous, now, channel, requests, problems, isRateLimit(problem) ? now + QUIET_MS : undefined)
  }

  // Told to wait: nothing is asked until the minute is up.
  if (previous?.quietUntil !== undefined && now < previous.quietUntil) return { ...keep(previous, now, channel, 0, [...previous.problems], previous.quietUntil) }

  const before = previous?.game
  const sameChannel = previous?.channel === channel
  // A finished game stays until its last moves have played and a moment more.
  if (before !== undefined && before.result !== "*" && sameChannel && previous !== undefined) {
    const end = lastOf(previous.timeline)?.at ?? 0
    if (now < end + RESULT_HOLD_MS) return keep(previous, now, channel, 0, [])
  }

  let id = sameChannel ? before?.id : undefined
  let orientation = before?.orientation ?? "white"
  let checkedAt = sameChannel ? previous?.checkedAt : undefined
  let channels = previous?.channels
  const mustCheck = id === undefined || before?.result !== "*" || checkedAt === undefined || now - checkedAt >= CHANNEL_EVERY_MS
  if (mustCheck) {
    const answer = await read(LICHESS_CHANNELS)
    if ("problem" in answer) return failed(answer.problem)
    const listed = channelsOf(answer.text)
    const featured = featuredOf(answer.text, channel)
    if ("problem" in featured) return listed === undefined ? failed(featured.problem) : { ...failed(featured.problem), channels: listed }
    if (listed !== undefined) channels = listed
    checkedAt = now
    if (featured.id !== id) orientation = featured.orientation
    id = featured.id
  }
  if (id === undefined) return failed("no game")

  // The same finished game still on: nothing new to read.
  if (before !== undefined && previous !== undefined && before.id === id && before.result !== "*") {
    return { ...keep(previous, now, channel, requests, problems), checkedAt, lastGoodAt: now, ...(channels === undefined ? {} : { channels }) }
  }

  const answer = await read(lichessExportUrl(id))
  if ("problem" in answer) return failed(answer.problem)
  const got = gameOf(answer.text, id, orientation)
  if ("problem" in got) return failed(got.problem)
  problems.push(...got.problems)
  const carried = previous !== undefined && sameChannel ? previous : undefined
  const { timeline, from } = timelineOf(got.game, carried, now)
  const data: LichessData = { ok: true, fetchedAt: now, channel, game: got.game, timeline, lastGoodAt: now, requests, problems, ...(channels === undefined ? {} : { channels }) }
  if (from !== undefined) data.from = from
  if (checkedAt !== undefined) data.checkedAt = checkedAt
  // The cloud and the 429s it may bring follow the game's own requests.
  await weigh(data, carried, previous, read, now, problems)
  data.requests = requests
  return data
}

// What a drawing depends on besides the time: draw again when this changes.
export function lichessKey(data: LichessData, look: LichessLook): string {
  const game = data.game
  if (!data.ok || game === undefined) return `none|${look}`
  const first = data.timeline[0]
  const last = lastOf(data.timeline)
  // The bar too: a guess the cloud replaces draws again.
  const evals = Object.values(data.evals ?? {})
  const sure = evals.filter(each => each.approx !== true).length
  return `${game.id}|${first?.ply ?? 0}@${first?.at ?? 0}|${last?.ply ?? 0}@${last?.at ?? 0}|${game.result}|${evals.length}.${sure}|${look}`
}

// ---------- drawing ----------

type Palette = {
  ground: string
  ink: string
  dim: string
  accent: string
  light: string
  dark: string
  frame: string
  mark: string
  check: string
  whiteFill: string
  whiteEdge: string
  blackFill: string
  blackEdge: string
  blackLine: string
  box: string
  boxOn: string
  textOn: string
  low: string
  // the evaluation bar's outline, which must show on the page in both looks
  gauge: string
}
// Paper and sage by day, slate by night: the board's own colours, not a site's.
const PAPER: Palette = {
  ground: "#f2eee5",
  ink: "#2b3037",
  dim: "#7b828b",
  accent: "#b5562f",
  light: "#ebe4d3",
  dark: "#a7b48f",
  frame: "#8f977f",
  mark: "#e3b94c",
  check: "#d4473c",
  whiteFill: "#fbf9f3",
  whiteEdge: "#2b3037",
  blackFill: "#30353d",
  blackEdge: "#1c2026",
  blackLine: "#e7e1d2",
  box: "#cfc8b8",
  boxOn: "#2b3037",
  textOn: "#f6f3ec",
  low: "#c4432f",
  gauge: "#8f977f",
}
const SLATE: Palette = {
  ground: "#0e1116",
  ink: "#e4e7eb",
  dim: "#8a929c",
  accent: "#efa564",
  light: "#59636e",
  dark: "#38414b",
  frame: "#252c34",
  mark: "#d9b54a",
  check: "#ef5a4c",
  whiteFill: "#f2efe8",
  whiteEdge: "#12151a",
  blackFill: "#15191e",
  blackEdge: "#b3bcc6",
  blackLine: "#b3bcc6",
  box: "#2f3740",
  boxOn: "#e4e7eb",
  textOn: "#0e1116",
  low: "#ff7a63",
  gauge: "#56616d",
}

function colors(p: Palette): string {
  return (
    `.g{fill:${p.ground}}.i{fill:${p.ink}}.d{fill:${p.dim}}.a{fill:${p.accent}}.l{fill:${p.light}}.k{fill:${p.dark}}.fr{stroke:${p.frame}}` +
    `.hl{fill:${p.mark}}.ch{fill:${p.check}}.wp{fill:${p.whiteFill};stroke:${p.whiteEdge}}.wl{stroke:${p.whiteEdge}}.wd{fill:${p.whiteEdge}}` +
    `.bp{fill:${p.blackFill};stroke:${p.blackEdge}}.bl{stroke:${p.blackLine}}.bd{fill:${p.blackLine}}` +
    `.bx{fill:none;stroke:${p.box}}.bo{fill:${p.boxOn}}.ct{fill:${p.ink}}.ct.on{fill:${p.textOn}}.ct.low{fill:${p.low}}.cl{fill:${p.light}}.ck{fill:${p.dark}}` +
    `.ew{fill:${p.whiteFill}}.eb{fill:${p.blackFill}}.eo{stroke:${p.gauge}}.band{stop-color:${p.ground}}`
  )
}

const fx = (value: number) => (Math.round(value * 10) / 10).toString()
const f3 = (value: number) => (Math.round(value * 1000) / 1000).toString()
const s2 = (ms: number) => (Math.round(ms / 10) / 100).toString()

function esc(text: string): string {
  return text.replace(/[\u0000-\u001f]/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}
const cut = (text: string, width: number) => (text.length <= width ? text : `${text.slice(0, Math.max(1, width - 1)).trimEnd()}…`)

function wrap(text: string, width: number, lines: number): string[] {
  const out: string[] = []
  let line = ""
  // Only plain spaces break a line, so a no-break space holds a name together.
  for (const word of text.split(/[ \t\n]+/).filter(Boolean)) {
    const next = line === "" ? word : `${line} ${word}`
    if (next.length <= width) {
      line = next
      continue
    }
    if (line !== "") out.push(line)
    line = word
    if (out.length === lines) break
  }
  if (out.length < lines && line !== "") out.push(line)
  else if (line !== "" && out.length === lines) out[lines - 1] = cut(`${out[lines - 1] ?? ""} ${line}`, width)
  return out.slice(0, lines).map(each => cut(each, width))
}

// Pieces on a 100 unit square, standing on a slab. Each is a few plain shapes
// drawn as one path, outlined underneath (paint-order) so the shapes join into
// one silhouette, with a detail line or two in the side's line colour.
const SLAB = "M24 86h52a4 4 0 0 0 4-4v-3a4 4 0 0 0-4-4H24a4 4 0 0 0-4 4v3a4 4 0 0 0 4 4z"
const COLLAR = (y: number, half: number) => `M${50 - half} ${y}h${half * 2}a3 3 0 0 1 0 6H${50 - half}a3 3 0 0 1 0-6z`
const SHAPES: Record<string, { body: string; lines?: string; dots?: string }> = {
  P: { body: `${SLAB}M37 35a13 13 0 1 0 26 0a13 13 0 1 0-26 0z${COLLAR(48, 14)}M41 53C41 63 37 70 30 76H70C63 70 59 63 59 53z` },
  R: { body: `${SLAB}M29 20h9v7h6v-7h12v7h6v-7h9v20H29zM34 40h32l-3 36H37z${COLLAR(66, 18)}`, lines: "M36 46H64" },
  N: {
    body: `${SLAB}M31 76C30 63 37 56 46 50C40 51 33 53 28 51C23 49 22 44 25 40L39 25C41 20 45 16 51 14L53 19C64 22 72 33 72 50C72 62 69 70 69 76z`,
    lines: "M60 26C66 34 68 45 66 58",
    dots: "M40 31a3.2 3.2 0 1 0 6.4 0a3.2 3.2 0 1 0-6.4 0z",
  },
  B: { body: `${SLAB}M45 14a5 5 0 1 0 10 0a5 5 0 1 0-10 0zM50 20C61 28 66 38 61 48C58 53 42 53 39 48C34 38 39 28 50 20z${COLLAR(51, 13)}M42 56C42 65 38 71 34 76H66C62 71 58 65 58 56z`, lines: "M55 31L46 41" },
  Q: {
    body: `${SLAB}M31 62L22 32L35 47L36 24L45 44L50 18L55 44L64 24L65 47L78 32L69 62zM18 32a4 4 0 1 0 8 0a4 4 0 1 0-8 0zM32 24a4 4 0 1 0 8 0a4 4 0 1 0-8 0zM45.5 17a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM60 24a4 4 0 1 0 8 0a4 4 0 1 0-8 0zM74 32a4 4 0 1 0 8 0a4 4 0 1 0-8 0z${COLLAR(60, 19)}M33 65L30 76H70L67 65z`,
    lines: "M34 54H66",
  },
  K: {
    body: `${SLAB}M47 8h6v7h7v6h-7v9h-6v-9h-7v-6h7zM50 37C44 29 30 30 30 41C30 50 37 56 38 63H62C63 56 70 50 70 41C70 30 56 29 50 37z${COLLAR(62, 14)}M39 67L35 76H65L61 67z`,
    lines: "M50 37V58",
  },
}

function pieceDefs(): string {
  let out = ""
  for (const [kind, shape] of Object.entries(SHAPES)) {
    for (const side of ["w", "b"] as const) {
      out +=
        `<symbol id="${side}${kind}" viewBox="0 0 100 100"><path class="${side}p" stroke-width="6" stroke-linejoin="round" paint-order="stroke" d="${shape.body}"/>` +
        (shape.lines === undefined ? "" : `<path class="${side}l" fill="none" stroke-width="3" stroke-linecap="round" d="${shape.lines}"/>`) +
        (shape.dots === undefined ? "" : `<path class="${side}d" d="${shape.dots}"/>`) +
        `</symbol>`
    }
  }
  return out
}

// The panel is drawn in 360 units, as wide as the left gutter: the
// evaluation bar at its left edge, then the board, drawn 45 to a square and
// scaled to the room left. Its words are set three times, once for each
// width the gutter comes in, as hooks/kalshi.ts does: each view is laid out
// in units of about a pixel at the narrowest window that shows it, under
// 1400 px the narrow one (a 1000 px window's gutter is 140 px), to 1800 px
// the wide one, and the widest above, so no word is drawn under 12 px. A
// slimmer view puts each name on a line of its own and wraps to fewer
// characters a line. The board, its pieces, the bar and the running frames
// of the clocks and the bar's label are drawn once and only moved to each
// view's place, so the drawing stays light.
const WIDTH = 360
const SQUARE = 45
const BOARD = 8 * SQUARE
const XWIDE_FROM = 1800
const NARROW_BELOW = 1400

type View = {
  cls: string
  // the view's width in its own units, all of it the board's
  width: number
  header: number
  spacing: number
  name: number
  rating: number
  clock: number
  box: { width: number; height: number }
  move: number
  small: number
  result: number
  // the name on a line of its own, the rating and the clock under it
  stacked: boolean
  // lines the opening may take
  lines: number
  // the evaluation bar's width, the gap to the board, and its label's size:
  // the label runs up the bar, so the bar is a little wider than the type
  bar: number
  gap: number
  label: number
}
const XWIDE: View = { cls: "vx", width: 240, header: 12.5, spacing: 1.2, name: 16, rating: 13, clock: 21, box: { width: 80, height: 34 }, move: 16, small: 12.5, result: 13, stacked: false, lines: 2, bar: 15, gap: 5, label: 12.5 }
const WIDE: View = { cls: "vw", width: 184, header: 12, spacing: 1, name: 14, rating: 12.5, clock: 19, box: { width: 74, height: 28 }, move: 15, small: 12, result: 12.5, stacked: true, lines: 2, bar: 14, gap: 4, label: 12 }
const NARROW: View = { cls: "vn", width: 128, header: 12, spacing: 0.8, name: 13, rating: 12, clock: 17, box: { width: 66, height: 25 }, move: 14, small: 12, result: 12, stacked: true, lines: 3, bar: 14, gap: 4, label: 12 }
const VIEWS: readonly View[] = [XWIDE, WIDE, NARROW]
// A view's units to the panel's.
const scaleOf = (view: View) => WIDTH / view.width
// The board's side in a view's units: what the bar leaves.
const boardOf = (view: View) => view.width - view.bar - view.gap
// Characters of a sans-serif size that fit a width, on average.
const charsOf = (width: number, size: number, em = 0.5) => Math.max(4, Math.floor(width / (size * em)))

type Stage = {
  // keyframes and elements
  style: string
  body: string
}

// One element's values over time, as keyframes over [origin, origin + span].
type Point = { t: number; x?: number; y?: number; opacity?: number }

// Points at the same moment merge, the later winning. 0% takes each value from
// the first stop that has it, 100% from the last.
function keyframesOf(name: string, points: readonly Point[], origin: number, span: number): string {
  const stops = new Map<string, { x?: number; y?: number; opacity?: number }>()
  for (const point of [...points].sort((a, b) => a.t - b.t)) {
    const at = f3(clamp(((point.t - origin) / span) * 100, 0, 100))
    const stop = stops.get(at) ?? {}
    if (point.x !== undefined && point.y !== undefined) {
      stop.x = point.x
      stop.y = point.y
    }
    if (point.opacity !== undefined) stop.opacity = point.opacity
    stops.set(at, stop)
  }
  const start: { x?: number; y?: number; opacity?: number } = {}
  const end: { x?: number; y?: number; opacity?: number } = {}
  for (const stop of stops.values()) {
    if (start.x === undefined && stop.x !== undefined) {
      start.x = stop.x
      start.y = stop.y
    }
    if (start.opacity === undefined && stop.opacity !== undefined) start.opacity = stop.opacity
    if (stop.x !== undefined) {
      end.x = stop.x
      end.y = stop.y
    }
    if (stop.opacity !== undefined) end.opacity = stop.opacity
  }
  const values = (stop: { x?: number; y?: number; opacity?: number }) =>
    (stop.x !== undefined && stop.y !== undefined ? `transform:translate(${fx(stop.x)}px,${fx(stop.y)}px);` : "") + (stop.opacity !== undefined ? `opacity:${stop.opacity}` : "")
  let out = `0%{${values(start)}}`
  for (const [at, stop] of stops) if (at !== "0" && at !== "100") out += `${at}%{${values(stop)}}`
  out += `100%{${values(end)}}`
  return `@keyframes ${name}{${out}}`
}

type Actor = { letter: string; points: Point[]; square: number; alive: boolean; home: number }

// Where a square (0 = a1 to 63 = h8) is drawn, from the board's top left.
function placeOf(square: number, orientation: "white" | "black"): { x: number; y: number } {
  const file = square & 7
  const rank = square >> 3
  return orientation === "white" ? { x: file * SQUARE, y: (7 - rank) * SQUARE } : { x: (7 - file) * SQUARE, y: rank * SQUARE }
}
const to64 = (square88: number) => (square88 >> 4) * 8 + (square88 & 7)

// The pieces' lives over a stretch of time: each a piece of the set that
// glides, fades when taken, and is swapped when promoted.
function cast(placement: string, origin: number, orientation: "white" | "black") {
  const actors: Actor[] = []
  const on: (number | undefined)[] = new Array<number | undefined>(64).fill(undefined)
  const born = (letter: string, square: number, t: number, opacity: number) => {
    const { x, y } = placeOf(square, orientation)
    actors.push({ letter, points: [{ t, x, y, opacity }], square, alive: true, home: square })
    return actors.length - 1
  }
  for (let square = 0; square < 64; square++) {
    const letter = placement[square] ?? "."
    if (letter !== ".") on[square] = born(letter, square, origin, 1)
  }
  const glide = (actor: Actor, to: number, t: number, length: number) => {
    const from = placeOf(actor.square, orientation)
    const end = placeOf(to, orientation)
    actor.points.push({ t, x: from.x, y: from.y }, { t: t + length, x: end.x, y: end.y })
    actor.square = to
  }
  const fade = (actor: Actor, t: number, length: number, opacity: number) => {
    actor.points.push({ t, opacity: opacity === 0 ? 1 : 0 }, { t: t + length, opacity })
  }
  return {
    actors,
    on,
    // One move as chess.ts encodes it, played at t.
    play(move: number, side: number, t: number, length: number) {
      const from = to64(fromOf(move))
      const to = to64(toOf(move))
      const mover = on[from]
      if (mover === undefined) return
      const victimSquare = isEnPassant(move) ? to - 8 * side : to
      const victim = on[victimSquare]
      if (victim !== undefined && victim !== mover) {
        const taken = actors[victim]
        if (taken !== undefined) {
          fade(taken, t + length * 0.4, length * 0.6, 0)
          taken.alive = false
        }
        on[victimSquare] = undefined
      }
      const actor = actors[mover]
      if (actor === undefined) return
      glide(actor, to, t, length)
      on[from] = undefined
      on[to] = mover
      if (isCastle(move)) {
        const short = (to & 7) === 6
        const rookFrom = short ? to + 1 : to - 2
        const rookTo = short ? to - 1 : to + 1
        const rook = on[rookFrom]
        const rookActor = rook === undefined ? undefined : actors[rook]
        if (rook !== undefined && rookActor !== undefined) {
          glide(rookActor, rookTo, t, length)
          on[rookFrom] = undefined
          on[rookTo] = rook
        }
      }
      const promotion = promotionOf(move)
      if (promotion) {
        fade(actor, t + length, PROMOTE_MS, 0)
        actor.alive = false
        const queen = born(letterOf(promotion * side), to, t, 0)
        const made = actors[queen]
        if (made !== undefined) made.points.push({ t: t + length, opacity: 0 }, { t: t + length + PROMOTE_MS, opacity: 1 })
        on[to] = queen
      }
    },
    // Every piece to a new position at once: each glides to the nearest
    // square its kind needs, the spare ones fade, the missing ones appear.
    morph(placement: string, t: number, length: number) {
      const wanted: number[] = []
      for (let square = 0; square < 64; square++) {
        const letter = placement[square] ?? "."
        const standing = on[square]
        if (letter === ".") continue
        if (standing !== undefined && actors[standing]?.letter === letter) continue
        wanted.push(square)
      }
      const spare: number[] = []
      for (let square = 0; square < 64; square++) {
        const standing = on[square]
        if (standing === undefined) continue
        const letter = placement[square] ?? "."
        if (actors[standing]?.letter !== letter) spare.push(standing)
      }
      const pairs: [number, number, number][] = []
      for (const index of spare) {
        const actor = actors[index]
        if (actor === undefined) continue
        for (const square of wanted) {
          if (placement[square] !== actor.letter) continue
          pairs.push([Math.hypot((square & 7) - (actor.square & 7), (square >> 3) - (actor.square >> 3)), index, square])
        }
      }
      pairs.sort((a, b) => a[0] - b[0])
      const moved = new Set<number>()
      const filled = new Set<number>()
      const next = [...on]
      for (const index of spare) {
        const actor = actors[index]
        if (actor !== undefined && next[actor.square] === index) next[actor.square] = undefined
      }
      for (const [, index, square] of pairs) {
        if (moved.has(index) || filled.has(square)) continue
        const actor = actors[index]
        if (actor === undefined) continue
        moved.add(index)
        filled.add(square)
        glide(actor, square, t, length)
        next[square] = index
      }
      for (const index of spare) {
        const actor = actors[index]
        if (actor === undefined || moved.has(index)) continue
        fade(actor, t, length * 0.6, 0)
        actor.alive = false
      }
      for (const square of wanted) {
        if (filled.has(square)) continue
        const index = born(placement[square] ?? "P", square, t, 0)
        actors[index]?.points.push({ t: t + length * 0.4, opacity: 0 }, { t: t + length, opacity: 1 })
        next[square] = index
      }
      for (let square = 0; square < 64; square++) on[square] = next[square]
    },
    // The loop's end: every piece of the set back home and shown.
    home(t: number, length: number) {
      for (const actor of actors) {
        const at = placeOf(actor.home, orientation)
        if (actor.alive) glide(actor, actor.home, t, length)
        else {
          actor.points.push({ t, x: at.x, y: at.y, opacity: 0 }, { t: t + length, opacity: 1 })
          actor.square = actor.home
          actor.alive = true
        }
      }
    },
  }
}

function piecesOf(actors: readonly Actor[], origin: number, span: number): Stage {
  let style = ""
  let body = ""
  actors.forEach((actor, index) => {
    const side = actor.letter === actor.letter.toUpperCase() ? "w" : "b"
    const href = `#${side}${actor.letter.toUpperCase()}`
    const moving = actor.points.length > 1
    let x = 0
    let y = 0
    let opacity = 1
    // The last values, by time, are where the piece rests without motion.
    for (const point of [...actor.points].sort((a, b) => a.t - b.t)) {
      if (point.x !== undefined) x = point.x
      if (point.y !== undefined) y = point.y
      if (point.opacity !== undefined) opacity = point.opacity
    }
    if (!moving) {
      if (opacity > 0) body += `<use href="${href}" x="${fx(x)}" y="${fx(y)}" width="${SQUARE}" height="${SQUARE}"/>`
      return
    }
    const name = `p${index}`
    style += keyframesOf(name, actor.points, origin, span)
    body += `<g class="m" style="animation-name:${name}" transform="translate(${fx(x)} ${fx(y)})"${opacity === 0 ? ' opacity="0"' : ""}><use href="${href}" width="${SQUARE}" height="${SQUARE}"/></g>`
  })
  return { style, body }
}

function boardBody(orientation: "white" | "black"): string {
  let dark = ""
  for (let square = 0; square < 64; square++) {
    if (((square >> 3) + (square & 7)) % 2 === 0) {
      const { x, y } = placeOf(square, orientation)
      dark += `M${x} ${y}h${SQUARE}v${SQUARE}h-${SQUARE}z`
    }
  }
  let labels = ""
  for (let i = 0; i < 8; i++) {
    const file = orientation === "white" ? i : 7 - i
    const rank = orientation === "white" ? i : 7 - i
    // The square under each label decides its colour, so it reads on both.
    const fileSquare = orientation === "white" ? file : 56 + file
    const rankSquare = orientation === "white" ? rank * 8 : rank * 8 + 7
    const onDark = (square: number) => ((square >> 3) + (square & 7)) % 2 === 0
    labels += `<text x="${i * SQUARE + SQUARE - 2}" y="${BOARD - 3}" text-anchor="end" class="${onDark(fileSquare) ? "cl" : "ck"}">${"abcdefgh".charAt(file)}</text>`
    labels += `<text x="2" y="${(7 - i) * SQUARE + 15}" class="${onDark(rankSquare) ? "cl" : "ck"}">${rank + 1}</text>`
  }
  // The coordinates only where the squares are big enough for 12 px letters.
  return (
    `<rect x="-1.5" y="-1.5" width="${BOARD + 3}" height="${BOARD + 3}" rx="2" fill="none" stroke-width="3" class="fr"/>` +
    `<rect class="l" x="0" y="0" width="${BOARD}" height="${BOARD}"/><path class="k" d="${dark}"/>` +
    `<g class="vl" font-family="sans-serif" font-size="${fx((12 * BOARD) / boardOf(XWIDE))}" font-weight="700">${labels}</g>`
  )
}

// A time control's minutes as Lichess writes them: 3, 1, ½, ¼, 1.5.
function minutesOf(seconds: number): string {
  const named: Record<number, string> = { 15: "¼", 30: "½", 45: "¾" }
  return named[seconds] ?? (seconds % 60 === 0 ? String(seconds / 60) : fx(seconds / 60))
}

// Seconds as a chess clock shows them: 1:05:09, 4:07, 0:09.
function clockText(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds - 1e-6))
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const rest = String(whole % 60).padStart(2, "0")
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`
}

// A side's clock after `ply` half-moves: its own last tag, or the start.
function clockAt(game: LichessGame, ply: number, side: 0 | 1): number | undefined {
  for (let p = ply; p >= 1; p--) if ((p - 1) % 2 === side) return game.plies[p - 1]?.clock ?? game.initial
  return game.initial
}

// Text that changes over time, as frames: each shown only in its own window.
type Frame = { start: number; end: number; text: string; cls: string }
// The frames as one group, opened with `attributes`: its place and its type.
function framesBody(frames: readonly Frame[], now: number, attributes: string): string {
  let out = ""
  const merged: Frame[] = []
  for (const frame of frames) {
    const last = merged[merged.length - 1]
    if (last !== undefined && last.text === frame.text && last.cls === frame.cls && Math.abs(last.end - frame.start) < 1) last.end = frame.end
    else merged.push({ ...frame })
  }
  for (const frame of merged) {
    if (frame.end <= now || frame.text === "") continue
    const delay = Math.round((frame.start - now) / 10) / 100
    const duration = Math.round((frame.end - now) / 10) / 100 - delay
    const timing = `animation-delay:${delay}s${Math.abs(duration - 1) > 0.001 ? `;animation-duration:${Math.round(duration * 100) / 100}s` : ""}`
    out += `<text class="f ${frame.cls}" style="${timing}">${esc(frame.text)}</text>`
  }
  return out === "" ? "" : `<g ${attributes}>${out}</g>`
}

// A player's name with the title in the accent colour, cut to its room.
function nameLine(player: LichessPlayer, y: number, room: number, size: number): string {
  const title = player.title === undefined ? "" : `<tspan class="a" font-weight="800">${esc(player.title)}</tspan> `
  const chars = charsOf(room, size, 0.58) - (player.title === undefined ? 0 : player.title.length + 1)
  return `<text x="0" y="${fx(y)}" font-size="${fx(size)}" font-weight="700" class="i">${title}${esc(cut(player.name, chars))}</text>`
}

// Words wrapped down a view from a baseline: the svg and the last baseline.
function linesOf(words: string, y: number, size: number, chars: number, most: number, cls: string, weight = "", step = 1.3): { svg: string; y: number } {
  const lines = wrap(words, chars, most)
  const svg = lines
    .map((line, index) => `<text x="0" y="${fx(y + index * size * step)}" font-size="${fx(size)}"${weight === "" ? "" : ` font-weight="${weight}"`} class="${cls}">${esc(line)}</text>`)
    .join("")
  return { svg, y: y + Math.max(0, lines.length - 1) * size * step }
}

// About how wide spaced-out capitals run.
const capsWidth = (words: string, size: number, spacing: number) => words.length * (size * 0.58 + spacing)

// What this is on the left, and on the right the first of `rights` that fits
// beside it ("BLITZ · 3+0", else "3+0"), or nothing.
function header(view: View, left: string, rights: readonly string[]): { svg: string; height: number } {
  const room = view.width - capsWidth(left, view.header, view.spacing) - 8
  const right = rights.find(each => capsWidth(each, view.header, view.spacing) <= room) ?? ""
  const type = ` font-size="${fx(view.header)}" letter-spacing="${view.spacing}"`
  return {
    svg:
      `<text x="0" y="${fx(view.header)}"${type} class="d">${esc(left)}</text>` +
      (right === "" ? "" : `<text x="${view.width}" y="${fx(view.header)}"${type} text-anchor="end" class="d">${esc(right)}</text>`),
    height: view.header + 9,
  }
}

const moveLabel = (ply: number, san: string) => `${Math.floor((ply - 1) / 2) + 1}${ply % 2 === 1 ? "." : "…"} ${san}`

function resultLine(game: LichessGame): string {
  const score = game.result === "1/2-1/2" ? "½-½" : game.result
  const winner = game.result === "1-0" ? "White" : game.result === "0-1" ? "Black" : undefined
  const ending = game.ending ?? (winner === undefined ? "draw" : "resignation")
  if (winner === undefined) return `${score} · ${ending === "draw" ? "Draw" : ending.charAt(0).toUpperCase() + ending.slice(1)}`
  return `${score} · ${winner} wins ${ending === "time" ? "on time" : ending === "abandonment" ? "by abandonment" : `by ${ending}`}`
}

// Where each view puts a thing drawn once (the board, a clock's frames), in
// panel units, as a CSS transform per gutter width.
// `sy` stretches a thing drawn once to another shape (the bar to each board).
type Place = { cls: string; at: (view: View) => { x: number; y: number; scale?: number; sy?: number } }

function viewsCss(places: readonly Place[]): string {
  const rules = (view: View) =>
    places
      .map(place => {
        const { x, y, scale, sy } = place.at(view)
        const scaled = sy !== undefined ? ` scale(${f3(scale ?? 1)},${f3(sy)})` : scale === undefined || Math.abs(scale - 1) < 0.001 ? "" : ` scale(${f3(scale)})`
        return `.${place.cls}{transform:translate(${fx(x)}px,${fx(y)}px)${scaled}}`
      })
      .join("")
  return (
    `.vw,.vn{display:none}${rules(XWIDE)}` +
    `@media (max-width:${XWIDE_FROM - 1}px){.vx,.vl{display:none}.vw{display:inline}${rules(WIDE)}}` +
    `@media (max-width:${NARROW_BELOW - 1}px){.vw{display:none}.vn{display:inline}${rules(NARROW)}}`
  )
}

// The layout made for a view, from layouts made for every view.
function layoutFor<T extends { view: View }>(layouts: readonly T[], view: View): T {
  const found = layouts.find(layout => layout.view === view)
  if (found === undefined) throw new Error(`no layout for the ${view.cls} view`)
  return found
}

// One view's words, set in its own units.
const viewOf = (view: View, body: string) => `<g class="${view.cls}" transform="scale(${f3(scaleOf(view))})">${body}</g>`

// `height` is the widest view's, in panel units: the slimmer ones run longer
// in panel units but are shown smaller, so they still end well inside the
// gutter, and the panel may draw past its box.
function frame(look: LichessLook, style: string, defs: string, panel: string, height: number): string {
  const palette = look === "dark" ? colors(SLATE) : look === "light" ? colors(PAPER) : `${colors(PAPER)}@media (prefers-color-scheme: dark){${colors(SLATE)}}`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${palette}` +
    `text{font-family:sans-serif}.mono{font-family:monospace}.rest{display:none}.f{opacity:0;animation:y 1s step-end 1}@keyframes y{from,to{opacity:1}}` +
    `${style}@media (prefers-reduced-motion: reduce){*{animation:none!important}.f{display:none}.rest{display:inline}}</style>` +
    `<defs>${defs}<linearGradient id="lx-band" x1="0" y1="0" x2="1" y2="0"><stop offset="0" class="band" stop-opacity="0"/><stop offset=".15" class="band" stop-opacity=".55"/>` +
    `<stop offset=".85" class="band" stop-opacity=".55"/><stop offset="1" class="band" stop-opacity="0"/></linearGradient></defs>` +
    `<rect class="g" x="-3000" y="-3000" width="9000" height="9000"/>` +
    // The left gutter, between the sessions sidebar and the chat: 11% to 25%
    // of the width, 9% to 86% of the height, the panel at its top.
    `<svg x="11%" y="9%" width="14%" height="77%" viewBox="-3 0 ${WIDTH + 6} ${Math.ceil(height)}" preserveAspectRatio="xMidYMin meet" overflow="visible">${panel}</svg>` +
    `<rect x="24%" y="0" width="56%" height="100%" fill="url(#lx-band)"/></svg>`
  )
}

// A player's row in a view, from y down: where the name, the rating and the
// clock's box go, how tall it is, and the room the name has.
type Row = { nameY: number; ratingY: number; box: { x: number; y: number }; height: number; room: number }
function rowOf(view: View, y: number): Row {
  const { box } = view
  if (view.stacked) {
    const top = y + view.name + 5
    return { nameY: y + view.name, ratingY: top + box.height / 2 + view.rating * 0.36, box: { x: view.width - box.width, y: top }, height: view.name + 5 + box.height, room: view.width }
  }
  return { nameY: y + view.name, ratingY: y + view.name + 4 + view.rating, box: { x: view.width - box.width, y }, height: Math.max(view.name + view.rating + 7, box.height), room: view.width - box.width - 8 }
}

// The clock's baseline in its box, for a size.
const clockAnchor = (view: View, row: Row, size: number) => ({ x: row.box.x + view.box.width / 2, y: row.box.y + view.box.height / 2 + size * 0.36 })

// ---------- the evaluation bar ----------

// The bar is drawn once, BAR units wide and as tall as the board, and
// stretched to each view's: Black's colour under White's, White's part
// anchored at White's end, the bottom, or the top when the board is shown
// from Black's side. Its label runs up the bar at the leading end, dark on
// White's colour or light on Black's, drawn at LABEL and scaled to each view.
const BAR = 20
const LABEL = 30
// A beat eases the bar this long, or less when the next beat comes sooner.
const BAR_MS = 700

const barY = (share: number, whiteOnTop: boolean) => (whiteOnTop ? 0 : BOARD * (1 - share))

// White's part over time: each point a share at a moment, merged as keyframesOf does.
function barKeyframes(name: string, points: readonly { t: number; share: number }[], origin: number, span: number, whiteOnTop: boolean): string {
  const stops = new Map<string, number>()
  for (const point of [...points].sort((a, b) => a.t - b.t)) stops.set(f3(clamp(((point.t - origin) / span) * 100, 0, 100)), point.share)
  const css = (share: number) => `transform:translate(0px,${fx(barY(share, whiteOnTop))}px) scale(1,${f3(share)})`
  const shares = [...stops.values()]
  let out = `0%{${css(shares[0] ?? 0.5)}}`
  for (const [at, share] of stops) if (at !== "0" && at !== "100") out += `${at}%{${css(share)}}`
  out += `100%{${css(shares[shares.length - 1] ?? 0.5)}}`
  return `@keyframes ${name}{${out}}`
}

// The bar at rest at `share`, its part moved by the keyframes named `name`.
function barBody(name: string, share: number, whiteOnTop: boolean): string {
  return (
    `<g class="ve"><rect class="eb" width="${BAR}" height="${BOARD}"/>` +
    `<rect class="ew m" style="animation-name:${name}" width="${BAR}" height="${BOARD}" transform="translate(0 ${fx(barY(share, whiteOnTop))}) scale(1 ${f3(share)})"/>` +
    // the middle, where the game is level
    `<rect class="d" y="${BOARD / 2 - 1}" width="${BAR}" height="2" opacity=".55"/>` +
    `<rect width="${BAR}" height="${BOARD}" fill="none" stroke-width="1.5" vector-effect="non-scaling-stroke" class="eo"/></g>`
  )
}

// One side's labels (0 White, 1 Black), at its end of the bar, turned to run up it.
function labelGroup(side: 0 | 1, atTop: boolean, inner: string): string {
  return `<g class="vq${side}"><g transform="rotate(-90) translate(0 ${fx(LABEL * 0.36)})" text-anchor="${atTop ? "end" : "start"}" font-size="${LABEL}" font-weight="700">${inner}</g></g>`
}
const labelClass = (side: 0 | 1) => (side === 0 ? "wd" : "bd")
// The side whose end a label sits at: the one ahead, White when level.
const leaderOf = (value: LichessEval): 0 | 1 => (value.cp >= 0 ? 0 : 1)

// Where each view puts the board and the bar beside it, and the labels at the bar's ends.
function barPlaces(boardY: (view: View) => number, whiteOnTop: boolean): Place[] {
  const end = (view: View, atTop: boolean) => {
    const k = scaleOf(view)
    const y = atTop ? boardY(view) + 4 : boardY(view) + boardOf(view) - 4
    return { x: (view.bar / 2) * k, y: y * k, scale: (view.label * k) / LABEL }
  }
  return [
    { cls: "vb", at: view => ({ x: (view.bar + view.gap) * scaleOf(view), y: boardY(view) * scaleOf(view), scale: (boardOf(view) * scaleOf(view)) / BOARD }) },
    { cls: "ve", at: view => ({ x: 0, y: boardY(view) * scaleOf(view), scale: (view.bar * scaleOf(view)) / BAR, sy: (boardOf(view) * scaleOf(view)) / BOARD }) },
    { cls: "vq0", at: view => end(view, whiteOnTop) },
    { cls: "vq1", at: view => end(view, !whiteOnTop) },
  ]
}

// ---------- a live game ----------

function liveDrawing(data: LichessData, game: LichessGame, look: LichessLook, now: number): string {
  const replay = replayOf(game.plies)
  const count = replay.moves.length
  const timeline = (data.timeline.length > 0 ? data.timeline : [{ ply: count, at: data.fetchedAt }]).map(beat => ({ ...beat, ply: Math.min(beat.ply, count) }))
  const first = timeline[0] ?? { ply: count, at: now }
  const lastBeat = lastOf(timeline) ?? first
  const over = game.result !== "*"
  const orientation = game.orientation
  // The glide each beat's move takes.
  const glideOf = (index: number): number => {
    const beat = timeline[index]
    if (beat === undefined) return 0
    if (beat.jump) return index === 0 && data.from !== undefined ? SETUP_MS : JUMP_MS
    const next = timeline[index + 1]
    return next === undefined ? GLIDE_MS : Math.min(GLIDE_MS, (next.at - beat.at) * 0.8)
  }
  const ending = lastBeat.at + glideOf(timeline.length - 1)
  const origin = Math.min(first.at, now)
  const end = Math.max(ending + 400, now + 1000)
  const span = end - origin
  const delay = s2(origin - now)

  // The pieces.
  const startBoard = first.jump ? (data.from ?? replay.boards[first.ply] ?? START_PLACEMENT) : (replay.boards[Math.max(0, first.ply - 1)] ?? START_PLACEMENT)
  const stage = cast(startBoard, origin, orientation)
  timeline.forEach((beat, index) => {
    const length = glideOf(index)
    if (beat.jump) stage.morph(replay.boards[beat.ply] ?? START_PLACEMENT, beat.at, length)
    else if (beat.ply >= 1 && (index > 0 || !first.jump)) {
      const move = replay.moves[beat.ply - 1]
      // A beat right after the one before plays its move; any other jumps.
      const before = index === 0 ? beat.ply - 1 : (timeline[index - 1]?.ply ?? -1)
      if (move !== undefined && before === beat.ply - 1) stage.play(move, beat.ply % 2 === 1 ? 1 : -1, beat.at, length)
      else stage.morph(replay.boards[beat.ply] ?? START_PLACEMENT, beat.at, JUMP_MS)
    }
  })
  const pieces = piecesOf(stage.actors, origin, span)

  // The last move's two squares and the king in check, stepping with each beat.
  const markFrom: Point[] = []
  const markTo: Point[] = []
  const check: Point[] = []
  const markAt = (points: Point[], t: number, square: number | undefined) => {
    if (square === undefined) points.push({ t, opacity: 0 })
    else points.push({ t, ...placeOf(square, orientation), opacity: 1 })
  }
  const lastMove = (ply: number) => {
    const move = replay.moves[ply - 1]
    return move === undefined ? undefined : [to64(fromOf(move)), to64(toOf(move))]
  }
  const before = first.jump ? undefined : lastMove(first.ply - 1)
  markAt(markFrom, origin, before?.[0])
  markAt(markTo, origin, before?.[1])
  check.push({ t: origin, opacity: 0 })
  timeline.forEach((beat, index) => {
    const squares = lastMove(beat.ply)
    markAt(markFrom, beat.at, squares?.[0])
    markAt(markTo, beat.at, squares?.[1])
    const king = replay.checks[beat.ply] ?? -1
    check.push({ t: beat.at, opacity: 0 })
    if (king >= 0) check.push({ t: beat.at + glideOf(index), ...placeOf(king, orientation), opacity: 1 })
  })
  const stepped = (name: string, points: readonly Point[], shape: string, cls: string) => {
    const last = [...points].sort((a, b) => a.t - b.t).reduce<Point>((rest, point) => ({ ...rest, ...point }), { t: 0, x: 0, y: 0, opacity: 0 })
    return {
      style: keyframesOf(name, points, origin, span),
      body: `<g class="s ${cls}" style="animation-name:${name}" transform="translate(${fx(last.x ?? 0)} ${fx(last.y ?? 0)})" opacity="${last.opacity ?? 0}">${shape}</g>`,
    }
  }
  const squareShape = `<rect width="${SQUARE}" height="${SQUARE}" opacity=".55"/>`
  const marks = [
    stepped("hf", markFrom, squareShape, "hl"),
    stepped("ht", markTo, squareShape, "hl"),
    stepped("hc", check, `<circle cx="${SQUARE / 2}" cy="${SQUARE / 2}" r="${SQUARE * 0.46}" opacity=".5"/><circle cx="${SQUARE / 2}" cy="${SQUARE / 2}" r="${SQUARE * 0.3}" opacity=".45"/>`, "ch"),
  ]

  // The clocks, the move just played and the result, as frames.
  const hasClocks = game.initial !== undefined || game.plies.some(ply => ply.clock !== undefined)
  const segments = timeline.map((beat, index) => {
    const next = timeline[index + 1]
    const last = next === undefined
    const live = !(last && over)
    return { ply: beat.ply, start: index === 0 ? Math.min(beat.at, now) : beat.at, end: next?.at ?? (live ? beat.at + TAIL_MS : Number.POSITIVE_INFINITY), live, tail: last && live }
  })
  // Past every refresh: a frame that lasts this long stays.
  const FOREVER = now + 1e9
  const clockFrames = (side: 0 | 1): Frame[] => {
    const frames: Frame[] = []
    for (const segment of segments) {
      const value = clockAt(game, segment.ply, side)
      if (value === undefined) continue
      const toMove = segment.ply % 2 === side && segment.live
      const running = toMove && segment.ply >= 2
      const end = Number.isFinite(segment.end) ? segment.end : FOREVER
      const cls = (low: boolean) => `ct mono${toMove ? " on" : low ? " low" : ""}`
      if (!running) {
        // A clock that is not running holds its time past the last known
        // move too, so a refresh that fails leaves it showing, not blank.
        frames.push({ start: segment.start, end: segment.tail ? FOREVER : end, text: clockText(value), cls: cls(value < 10 && segment.live) })
        continue
      }
      const beatAt = timeline.find(beat => beat.ply === segment.ply)?.at ?? segment.start
      let t = Math.max(segment.start, now - 1000)
      while (t < end) {
        const left = value - (t - beatAt) / 1000
        const shown = Math.max(0, Math.ceil(left - 1e-6))
        const next = shown === 0 ? end : Math.min(end, beatAt + (value - (shown - 1)) * 1000)
        frames.push({ start: t, end: next <= t ? end : next, text: clockText(shown), cls: cls(false) })
        if (next <= t) break
        t = next
      }
      if (segment.tail) {
        const left = Math.max(0, value - (end - beatAt) / 1000)
        frames.push({ start: end, end: FOREVER, text: clockText(left), cls: cls(left < 10) })
      }
    }
    return frames
  }
  // Which clock box is lit, stepping with the beats: one set of keyframes
  // for every view's box.
  const boxes = (side: 0 | 1) => {
    const points: Point[] = [{ t: origin, opacity: 0 }]
    for (const segment of segments) points.push({ t: segment.start, opacity: segment.live && segment.ply % 2 === side ? 1 : 0 })
    return { style: keyframesOf(`b${side}`, points, origin, span), final: lastOf(points)?.opacity ?? 0 }
  }
  const lit = [boxes(0), boxes(1)] as const
  // A clock of hours needs room for seven characters.
  const hours = [game.initial ?? 0, ...game.plies.map(ply => ply.clock ?? 0)].some(seconds => seconds >= 3600)
  const clockSize = (view: View) => Math.min(view.clock, (view.box.width - 8) / (0.61 * (hours ? 7 : 5)))
  const top: 0 | 1 = orientation === "white" ? 1 : 0
  const bottom: 0 | 1 = top === 1 ? 0 : 1
  const playerOf = (side: 0 | 1) => (side === 0 ? game.white : game.black)

  const control = game.initial === undefined ? undefined : `${minutesOf(game.initial)}+${game.increment ?? 0}`
  const speed = game.speed?.toUpperCase()
  const rights = [[speed, control].filter((each): each is string => each !== undefined).join(" · "), control, speed].filter((each): each is string => each !== undefined && each !== "")
  const lastSan = lastBeat.ply === 0 ? "" : moveLabel(lastBeat.ply, game.plies[lastBeat.ply - 1]?.san ?? "")

  // Each view's layout, in its own units, and its words.
  const layouts = VIEWS.map(view => {
    const head = header(view, "LICHESS TV", rights)
    const topRow = rowOf(view, head.height)
    const boardY = head.height + topRow.height + 10
    const bottomRow = rowOf(view, boardY + boardOf(view) + 8)
    const moveY = boardY + boardOf(view) + 8 + bottomRow.height + 8 + view.move
    const rowOfSide = (side: 0 | 1) => (side === top ? topRow : bottomRow)
    const size = clockSize(view)
    const player = (side: 0 | 1) => {
      const row = rowOfSide(side)
      const rating = playerOf(side).rating
      let svg = nameLine(playerOf(side), row.nameY, row.room, view.name)
      if (rating !== undefined) svg += `<text x="0" y="${fx(row.ratingY)}" font-size="${fx(view.rating)}" class="d">${rating}</text>`
      if (!hasClocks) return svg
      const { x, y } = row.box
      const { width, height } = view.box
      svg += `<rect x="${fx(x)}" y="${fx(y)}" width="${width}" height="${height}" rx="6" stroke-width="1.5" class="bx"/>`
      svg += `<rect class="s bo" style="animation-name:b${side}" x="${fx(x + 1)}" y="${fx(y + 1)}" width="${width - 2}" height="${height - 2}" rx="5" opacity="${lit[side].final}"/>`
      const value = clockAt(game, lastBeat.ply, side)
      if (value !== undefined) {
        const at = clockAnchor(view, row, size)
        const toMove = !over && lastBeat.ply % 2 === side
        svg += `<text class="rest ct mono${toMove ? " on" : ""}" x="${fx(at.x)}" y="${fx(at.y)}" font-size="${fx(size)}" font-weight="700" text-anchor="middle">${clockText(value)}</text>`
      }
      return svg
    }
    let words = head.svg + player(top) + player(bottom)
    words += lastSan === "" ? "" : `<text class="rest i" x="0" y="${fx(moveY)}" font-size="${fx(view.move)}" font-weight="600">${esc(lastSan)}</text>`
    // The opening under the move, then the result once the last move has
    // played, so nothing shifts when a game ends.
    const step = view.small * 1.35
    const opening = game.opening === undefined ? { svg: "", y: moveY } : linesOf(game.opening, moveY + view.small * 1.55, view.small, charsOf(view.width, view.small), view.lines, "d", "", 1.35)
    words += opening.svg
    if (over) {
      const resultY = moveY + view.small * 1.55 + Math.max(0, opening.y - moveY - view.small * 1.55) + step + 6
      wrap(resultLine(game), charsOf(view.width, view.result, 0.52), 2).forEach((line, index) => {
        const y = resultY + index * view.result * 1.3
        words += framesBody([{ start: ending, end: FOREVER, text: line, cls: "a" }], now, `transform="translate(0 ${fx(y)})" font-size="${fx(view.result)}" font-weight="700"`)
        words += `<text class="rest a" x="0" y="${fx(y)}" font-size="${fx(view.result)}" font-weight="700">${esc(line)}</text>`
      })
    }
    const height = moveY + view.small * 1.55 + view.lines * step + 2 * view.result * 1.3 + 4
    return { view, words, boardY, moveY, size, rowOfSide, height }
  })
  const layoutOf = (view: View) => layoutFor(layouts, view)

  // The parts drawn once, each moved to its place in the view on show.
  const CLOCK = 30
  const MOVE = 24
  const clockPlace = (side: 0 | 1): Place => ({
    cls: `vc${side}`,
    at: view => {
      const layout = layoutOf(view)
      const k = scaleOf(view)
      const at = clockAnchor(view, layout.rowOfSide(side), layout.size)
      return { x: at.x * k, y: at.y * k, scale: (layout.size * k) / CLOCK }
    },
  })
  const whiteOnTop = orientation === "black"
  const places: Place[] = [
    ...barPlaces(view => layoutOf(view).boardY, whiteOnTop),
    { cls: "vm", at: view => ({ x: 0, y: layoutOf(view).moveY * scaleOf(view), scale: (view.move * scaleOf(view)) / MOVE }) },
    ...(hasClocks ? [clockPlace(0), clockPlace(1)] : []),
  ]
  const moveFrames: Frame[] = segments.map(segment => ({
    start: segment.start,
    end: segment.end === Number.POSITIVE_INFINITY || segment.tail ? FOREVER : segment.end,
    text: segment.ply === 0 ? "" : moveLabel(segment.ply, game.plies[segment.ply - 1]?.san ?? ""),
    cls: "i",
  }))
  const clocks = hasClocks ? ([0, 1] as const).map(side => framesBody(clockFrames(side), now, `class="vc${side}" text-anchor="middle" font-size="${CLOCK}" font-weight="700"`)).join("") : ""

  // The evaluation bar: each beat eases it to its position's evaluation, or
  // holds the last one where a position has none, and steps the label.
  const held: (LichessEval | undefined)[] = []
  for (let ply = 0; ply <= count; ply++) held.push(data.evals?.[ply] ?? held[ply - 1])
  const evalOf = (ply: number) => held[clamp(ply, 0, count)]
  const startShare = evalShare(first.jump ? data.fromEval : evalOf(first.ply - 1))
  const barPoints = [{ t: origin, share: startShare }]
  let shareBefore = startShare
  timeline.forEach((beat, index) => {
    const next = timeline[index + 1]
    const ease = beat.jump ? glideOf(index) : next === undefined ? BAR_MS : Math.min(BAR_MS, (next.at - beat.at) * 0.8)
    const share = evalShare(evalOf(beat.ply))
    barPoints.push({ t: beat.at, share: shareBefore }, { t: beat.at + ease, share })
    shareBefore = share
  })
  const resting = evalOf(lastBeat.ply)
  const labels = ([0, 1] as const).map(side => {
    const frames: Frame[] = segments.map(segment => {
      const value = evalOf(segment.ply)
      return {
        start: segment.start,
        end: segment.end === Number.POSITIVE_INFINITY || segment.tail ? FOREVER : segment.end,
        text: value !== undefined && leaderOf(value) === side ? evalLabel(value) : "",
        cls: labelClass(side),
      }
    })
    const rest = resting !== undefined && leaderOf(resting) === side ? `<text class="rest ${labelClass(side)}">${esc(evalLabel(resting))}</text>` : ""
    return labelGroup(side, side === 0 ? whiteOnTop : !whiteOnTop, framesBody(frames, now, `class="ql"`) + rest)
  })

  const panel =
    layouts.map(layout => viewOf(layout.view, layout.words)).join("") +
    `<g class="vb">${boardBody(orientation)}${marks.map(mark => mark.body).join("")}${pieces.body}</g>` +
    barBody("ev", shareBefore, whiteOnTop) +
    labels.join("") +
    clocks +
    framesBody(moveFrames, now, `class="vm" font-size="${MOVE}" font-weight="600"`)
  const style =
    `.m{animation:none ${s2(span)}s ease-in-out ${delay}s 1 both}.s{animation:none ${s2(span)}s step-end ${delay}s 1 both}` +
    barKeyframes("ev", barPoints, origin, span, whiteOnTop) +
    pieces.style +
    marks.map(mark => mark.style).join("") +
    lit[0].style +
    lit[1].style +
    viewsCss(places)
  return frame(look, style, pieceDefs(), panel, layoutOf(XWIDE).height * scaleOf(XWIDE))
}

// ---------- no game: the Opera Game ----------

// Paul Morphy against the Duke of Brunswick and Count Isouard, played in a box
// at the Paris Opera in 1858: the published score, checked move by move as it
// is read.
const OPERA = "e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#"
// Lichess's cloud evaluation of each position before the mate, read Dec 12,
// 2026 (centipawns from White's side, Mn a mate in n): every one is in the
// cloud, so the bar follows Morphy's attack as it was, sacrifices and all.
const OPERA_CLOUD = "19 18 22 18 55 58 98 95 140 153 146 168 208 202 203 203 214 200 354 346 537 539 560 539 628 564 606 1088 3642 4466 M2 M1 M1"
const OPERA_START_MS = 3_000
const OPERA_BEAT_MS = 2_600
const OPERA_HOLD_MS = 7_000
const OPERA_RESET_MS = 1_800

// Its evaluations come from OPERA_CLOUD, and the mate on the board from the
// guess, which reads it exactly; made once and kept.
type Opera = { moves: number[]; replay: Replay; loop: number; evals: LichessEval[] }
let opera: Opera | undefined
function operaGame(): Opera {
  if (opera !== undefined) return opera
  const position = Position.start()
  const moves: number[] = []
  const cloud = OPERA_CLOUD.split(" ")
  const evalOf = (ply: number): LichessEval => {
    const token = cloud[ply]
    const mate = token === undefined ? undefined : /^M(\d+)$/.exec(token)?.[1]
    if (mate !== undefined) return mateIn(Number(mate), position.turn > 0)
    return token === undefined ? guessOf(position) : { cp: Number(token) }
  }
  const evals = [evalOf(0)]
  for (const san of OPERA.split(" ")) {
    const move = position.fromSan(san)
    moves.push(move)
    position.make(move)
    evals.push(evalOf(moves.length))
  }
  opera = { moves, replay: replayOf(moves.map(move => ({ uci: uciOf(move) }))), loop: OPERA_START_MS + moves.length * OPERA_BEAT_MS + OPERA_HOLD_MS + OPERA_RESET_MS + 800, evals }
  return opera
}

// How many of the Opera Game's moves stand at a moment of its loop.
function operaPlayedAt(now: number): number {
  const { moves, loop } = operaGame()
  const t = now % loop
  if (t >= OPERA_START_MS + moves.length * OPERA_BEAT_MS + OPERA_HOLD_MS) return 0
  return clamp(Math.floor((t - OPERA_START_MS) / OPERA_BEAT_MS) + 1, 0, moves.length)
}

// The Opera Game's board and evaluation at a moment of its loop, for a live
// game to glide in from.
const operaBoardAt = (now: number): string | undefined => operaGame().replay.boards[operaPlayedAt(now)]
const operaEvalAt = (now: number): LichessEval | undefined => operaGame().evals[operaPlayedAt(now)]

function operaDrawing(data: LichessData, look: LichessLook, now: number): string {
  const { moves, replay, loop, evals } = operaGame()
  const stage = cast(START_PLACEMENT, 0, "white")
  const markFrom: Point[] = [{ t: 0, opacity: 0 }]
  const markTo: Point[] = [{ t: 0, opacity: 0 }]
  const check: Point[] = [{ t: 0, opacity: 0 }]
  moves.forEach((move, index) => {
    const t = OPERA_START_MS + index * OPERA_BEAT_MS
    stage.play(move, index % 2 === 0 ? 1 : -1, t, 700)
    markFrom.push({ t, ...placeOf(to64(fromOf(move)), "white"), opacity: 1 })
    markTo.push({ t, ...placeOf(to64(toOf(move)), "white"), opacity: 1 })
    const king = replay.checks[index + 1] ?? -1
    check.push({ t, opacity: 0 })
    if (king >= 0) check.push({ t: t + 700, ...placeOf(king, "white"), opacity: 1 })
  })
  const reset = OPERA_START_MS + moves.length * OPERA_BEAT_MS + OPERA_HOLD_MS
  stage.home(reset, OPERA_RESET_MS)
  for (const points of [markFrom, markTo, check]) points.push({ t: reset, opacity: 0 }, { t: loop, opacity: 0 })
  const pieces = piecesOf(stage.actors, 0, loop)
  // The bar eases with each move and back with the reset, so the loop ends
  // where it began. Each label shows while its position stands, and the
  // start's again through the reset.
  const shares = evals.map(evalShare)
  const level = shares[0] ?? 0.5
  const barPoints = [{ t: 0, share: level }]
  moves.forEach((_, index) => {
    const t = OPERA_START_MS + index * OPERA_BEAT_MS
    barPoints.push({ t, share: shares[index] ?? level }, { t: t + 700, share: shares[index + 1] ?? level })
  })
  barPoints.push({ t: reset, share: shares[moves.length] ?? level }, { t: reset + OPERA_RESET_MS, share: level }, { t: loop, share: level })
  let labelStyle = ""
  const labelTexts: [string, string] = ["", ""]
  evals.forEach((value, ply) => {
    const side = leaderOf(value)
    const shown: Point[] =
      ply === 0
        ? [{ t: 0, opacity: 1 }, { t: OPERA_START_MS, opacity: 0 }, { t: reset, opacity: 1 }, { t: loop, opacity: 1 }]
        : [{ t: 0, opacity: 0 }, { t: OPERA_START_MS + (ply - 1) * OPERA_BEAT_MS, opacity: 1 }, { t: ply === moves.length ? reset : OPERA_START_MS + ply * OPERA_BEAT_MS, opacity: 0 }, { t: loop, opacity: 0 }]
    labelStyle += keyframesOf(`q${ply}`, shown, 0, loop)
    labelTexts[side] += `<text class="s ${labelClass(side)}" style="animation-name:q${ply}" opacity="${ply === 0 ? 1 : 0}">${esc(evalLabel(value))}</text>`
  })
  const mark = (name: string, shape: string, cls: string) => `<g class="s ${cls}" style="animation-name:${name}" opacity="0">${shape}</g>`
  const squareShape = `<rect width="${SQUARE}" height="${SQUARE}" opacity=".55"/>`
  const note = data.problems.length > 0 ? "Lichess is out of reach, so a classic replays." : "No game on Lichess TV, so a classic replays."
  // Each view's words: the players above and below the board, each wrapped
  // to its width, then the game's name, its last move and why it is on.
  const layouts = VIEWS.map(view => {
    const head = header(view, "LICHESS TV", ["NO GAME ON"])
    const players = (name: string, place: string, y: number) => {
      const names = linesOf(name, y + view.name, view.name, charsOf(view.width, view.name, 0.58), 2, "i", "700", 1.2)
      const where = linesOf(place, names.y + view.rating + 5, view.rating, charsOf(view.width, view.rating), 2, "d")
      return { svg: names.svg + where.svg, y: where.y }
    }
    const above = players("Duke Karl & Count\u00a0Isouard", "in a box at the Paris Opera", head.height)
    const boardY = above.y + 10
    const under = players("Paul Morphy", "Paris, 1858", boardY + boardOf(view) + 8)
    const titleY = under.y + 10 + view.move
    const lastY = titleY + view.result * 1.6
    const why = linesOf(note, lastY + view.small * 1.6, view.small, charsOf(view.width, view.small), view.lines, "d", "", 1.35)
    const words =
      head.svg +
      above.svg +
      under.svg +
      `<text x="0" y="${fx(titleY)}" font-size="${fx(view.move)}" font-weight="600" class="i">The Opera Game</text>` +
      `<text x="0" y="${fx(lastY)}" font-size="${fx(view.result)}" font-weight="700" class="a">17. Rd8# · 1-0</text>` +
      why.svg
    return { view, words, boardY, height: why.y + view.small * 1.35 + 4 }
  })
  const layoutOf = (view: View) => layoutFor(layouts, view)
  const style =
    `.m{animation:none ${s2(loop)}s ease-in-out -${s2(now % loop)}s infinite}.s{animation:none ${s2(loop)}s step-end -${s2(now % loop)}s infinite}` +
    pieces.style +
    keyframesOf("hf", markFrom, 0, loop) +
    keyframesOf("ht", markTo, 0, loop) +
    keyframesOf("hc", check, 0, loop) +
    barKeyframes("ev", barPoints, 0, loop, false) +
    labelStyle +
    viewsCss(barPlaces(view => layoutOf(view).boardY, false))
  const panel =
    layouts.map(layout => viewOf(layout.view, layout.words)).join("") +
    `<g class="vb">${boardBody("white")}` +
    mark("hf", squareShape, "hl") +
    mark("ht", squareShape, "hl") +
    mark("hc", `<circle cx="${SQUARE / 2}" cy="${SQUARE / 2}" r="${SQUARE * 0.46}" opacity=".5"/><circle cx="${SQUARE / 2}" cy="${SQUARE / 2}" r="${SQUARE * 0.3}" opacity=".45"/>`, "ch") +
    `${pieces.body}</g>` +
    barBody("ev", level, false) +
    labelGroup(0, false, labelTexts[0]) +
    labelGroup(1, true, labelTexts[1])
  return frame(look, style, pieceDefs(), panel, layoutOf(XWIDE).height * scaleOf(XWIDE))
}

function uciOf(move: number): string {
  const name = (square: number) => `${"abcdefgh".charAt(square & 7)}${(square >> 4) + 1}`
  const promotion = promotionOf(move)
  return name(fromOf(move)) + name(toOf(move)) + (promotion ? (letterOf(-promotion) || "") : "")
}

// One whole SVG for the backdrop. look "system" follows the app's light and
// dark through prefers-color-scheme; "light" and "dark" hold one. `now` puts
// the replay at the right moment when the drawing is shown.
export function renderLichess(data: LichessData, look: LichessLook = "system", now: number = data.fetchedAt): string {
  const game = data.game
  if (!data.ok || game === undefined) return operaDrawing(data, look, now)
  return liveDrawing(data, game, look, now)
}
