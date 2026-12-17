import type { ClientKeyEvent, ClientModule, ClientPointerEvent, ClientSurface, JsonValue, RenderElement } from "claude-code"

// ---------- A fresh seed ----------

// A seed for a game nobody asked to repeat: the system's random bytes, the
// clock, Math.random and a count, mixed, so a runtime whose Math.random
// repeats still deals a new game. Every game module carries this same copy,
// since a surface module imports nothing (tests/play-seeds.test.ts checks
// that they match).
let freshCount = 0
export function freshSeed(): number {
  const bytes = new Uint32Array(1)
  try {
    crypto.getRandomValues(bytes)
  } catch {
    // no system randomness here: the clock, Math.random and the count still differ
  }
  freshCount = (freshCount + 1) | 0
  let mixed = (bytes[0] ?? 0) ^ Math.imul(Date.now() | 0, 0x9e3779b1) ^ ((Math.random() * 2 ** 32) | 0) ^ Math.imul(freshCount, 0x85ebca6b)
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x85ebca6b)
  mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35)
  return ((mixed ^ (mixed >>> 16)) >>> 0) % 2 ** 31
}

// American checkers (English draughts) against an engine of its own, drawn
// in text cells. Black moves first; a capture must be taken when there is
// one, a capturing piece jumps on while it can, and a man that reaches the
// far row is crowned, which ends its move. A side left without a move loses;
// a threefold repetition, or forty moves each with no capture and no man
// moving, is a draw.
//
// The engine is an alpha-beta search deepened one ply at a time, with forced
// captures played out at the leaves. It runs in slices of a few milliseconds,
// one a tick, as the chess engine does (hooks/play/chess.ts): the root moves
// carry on where the last slice stopped, and everything finished below them
// waits in the transposition table.
//
// The board and pieces are the board-checkers scene's (src/themes/board-games.ts),
// and the game picks up from the position that backdrop shows when the pane
// hands one in (props.start, from hooks/play/start.ts). The person plays the
// side to move there.

// ---------- The rules ----------

// A square is 0 (a1) to 63 (h8); the dark squares are those whose file and
// rank are both even or both odd. Red is positive and plays up the board,
// Black negative and plays down; a man is 1 and a king 2.
export const RED = 1
export const BLACK = -1

export const isDark = (square: number): boolean => ((square >> 3) + (square & 7)) % 2 === 0
const inside = (file: number, rank: number) => file >= 0 && file < 8 && rank >= 0 && rank < 8

// A move: the squares the piece stands on in turn, what it takes, and whether
// it is crowned at the end.
export type Leap = { path: number[]; taken: number[]; crowned: boolean }

// The square's number in the game's notation, 1 to 32 from Black's back row.
export const numberOf = (square: number): number => (7 - (square >> 3)) * 4 + ((square & 7) >> 1) + 1
export const textOf = (leap: Leap): string => leap.path.map(numberOf).join(leap.taken.length > 0 ? "x" : "-")

function mulberry(seed: number): () => number {
  let state = seed | 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), state | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return (t ^ (t >>> 14)) | 0
  }
}
const keyRandom = mulberry(1812)
const PIECE_HI = Int32Array.from({ length: 5 * 64 }, () => keyRandom())
const PIECE_LO = Int32Array.from({ length: 5 * 64 }, () => keyRandom())
const SIDE_HI = keyRandom()
const SIDE_LO = keyRandom()
const pieceKey = (piece: number, square: number) => (piece + 2) * 64 + square

// Plies a game and its search can hold.
const STACK = 1024

export class Draughts {
  board = new Int8Array(64)
  turn = BLACK
  // Plies since the last capture or man's move.
  quiet = 0
  hi = 0
  lo = 0
  ply = 0
  private leaps: Leap[] = []
  private movers: number[] = []
  private taken: number[][] = []
  private quiets = new Int16Array(STACK)
  hiStack = new Int32Array(STACK)
  loStack = new Int32Array(STACK)

  static start(): Draughts {
    const position = new Draughts()
    for (let square = 0; square < 64; square++) {
      if (!isDark(square)) continue
      if (square >> 3 <= 2) position.board[square] = RED
      if (square >> 3 >= 5) position.board[square] = BLACK
    }
    position.rehash()
    return position
  }

  // From 64 letters, a1 to h8: r and b for men, R and B for kings, anything
  // else for an empty square.
  static fromBoard(board: string, turn: number): Draughts {
    const position = new Draughts()
    for (let square = 0; square < 64; square++) {
      const letter = board.charAt(square)
      if (!isDark(square)) continue
      position.board[square] = letter === "r" ? RED : letter === "R" ? 2 * RED : letter === "b" ? BLACK : letter === "B" ? 2 * BLACK : 0
    }
    position.turn = turn > 0 ? RED : BLACK
    position.rehash()
    return position
  }

  text(): string {
    return Array.from(this.board, piece => (piece === 1 ? "r" : piece === 2 ? "R" : piece === -1 ? "b" : piece === -2 ? "B" : ".")).join("")
  }

  clone(): Draughts {
    const copy = Draughts.fromBoard(this.text(), this.turn)
    copy.quiet = this.quiet
    copy.ply = this.ply
    copy.leaps = [...this.leaps]
    copy.movers = [...this.movers]
    copy.taken = this.taken.map(list => [...list])
    copy.quiets.set(this.quiets)
    copy.hiStack.set(this.hiStack)
    copy.loStack.set(this.loStack)
    return copy
  }

  private rehash(): void {
    let hi = 0
    let lo = 0
    for (let square = 0; square < 64; square++) {
      const piece = this.board[square] ?? 0
      if (piece === 0) continue
      hi ^= PIECE_HI[pieceKey(piece, square)] ?? 0
      lo ^= PIECE_LO[pieceKey(piece, square)] ?? 0
    }
    if (this.turn > 0) {
      hi ^= SIDE_HI
      lo ^= SIDE_LO
    }
    this.hi = hi
    this.lo = lo
  }

  private toggle(piece: number, square: number): void {
    this.hi ^= PIECE_HI[pieceKey(piece, square)] ?? 0
    this.lo ^= PIECE_LO[pieceKey(piece, square)] ?? 0
  }

  // Every move the side to move may make: the captures when there are any,
  // each jumping on while it can, otherwise the steps.
  moves(): Leap[] {
    const board = this.board
    const turn = this.turn
    const captures: Leap[] = []
    const steps: Leap[] = []
    const crown = turn > 0 ? 7 : 0
    for (let from = 0; from < 64; from++) {
      const piece = board[from] ?? 0
      if (piece * turn <= 0) continue
      const isKing = Math.abs(piece) === 2
      const ways = isKing ? [-1, 1] : [turn]
      const explore = (here: number, path: number[], taken: number[]) => {
        let more = false
        for (const dr of ways) {
          for (const df of [-1, 1]) {
            const file = (here & 7) + 2 * df
            const rank = (here >> 3) + 2 * dr
            if (!inside(file, rank)) continue
            const over = here + df + 8 * dr
            const land = rank * 8 + file
            if ((board[over] ?? 0) * turn >= 0 || taken.includes(over)) continue
            if (board[land] !== 0 && land !== from) continue
            more = true
            if (!isKing && rank === crown) captures.push({ path: [...path, land], taken: [...taken, over], crowned: true })
            else explore(land, [...path, land], [...taken, over])
          }
        }
        if (!more && taken.length > 0) captures.push({ path, taken, crowned: false })
      }
      explore(from, [from], [])
      if (captures.length > 0) continue
      for (const dr of ways) {
        for (const df of [-1, 1]) {
          const file = (from & 7) + df
          const rank = (from >> 3) + dr
          if (inside(file, rank) && board[rank * 8 + file] === 0) steps.push({ path: [from, rank * 8 + file], taken: [], crowned: !isKing && rank === crown })
        }
      }
    }
    return captures.length > 0 ? captures : steps
  }

  make(leap: Leap): void {
    const board = this.board
    const from = leap.path[0] ?? 0
    const to = leap.path[leap.path.length - 1] ?? 0
    const piece = board[from] ?? 0
    const ply = this.ply
    this.leaps[ply] = leap
    this.movers[ply] = piece
    this.quiets[ply] = this.quiet
    this.hiStack[ply] = this.hi
    this.loStack[ply] = this.lo
    this.ply = ply + 1
    this.toggle(piece, from)
    board[from] = 0
    const taken: number[] = []
    for (const square of leap.taken) {
      const victim = board[square] ?? 0
      taken.push(victim)
      this.toggle(victim, square)
      board[square] = 0
    }
    this.taken[ply] = taken
    const landed = leap.crowned ? 2 * this.turn : piece
    this.toggle(landed, to)
    board[to] = landed
    this.quiet = leap.taken.length > 0 || Math.abs(piece) === 1 ? 0 : this.quiet + 1
    this.turn = -this.turn
    this.hi ^= SIDE_HI
    this.lo ^= SIDE_LO
  }

  unmake(): void {
    const ply = --this.ply
    const leap = this.leaps[ply]
    if (leap === undefined) return
    const board = this.board
    const from = leap.path[0] ?? 0
    const to = leap.path[leap.path.length - 1] ?? 0
    board[to] = 0
    board[from] = this.movers[ply] ?? 0
    const taken = this.taken[ply] ?? []
    leap.taken.forEach((square, i) => {
      board[square] = taken[i] ?? 0
    })
    this.turn = -this.turn
    this.quiet = this.quiets[ply] ?? 0
    this.hi = this.hiStack[ply] ?? 0
    this.lo = this.loStack[ply] ?? 0
  }

  repetitions(): number {
    let count = 1
    for (let ply = this.ply - 2; ply >= 0 && ply >= this.ply - this.quiet; ply -= 2) if (this.hiStack[ply] === this.hi && this.loStack[ply] === this.lo) count++
    return count
  }

  isRepeat(): boolean {
    for (let ply = this.ply - 4; ply >= 0 && ply >= this.ply - this.quiet; ply -= 2) if (this.hiStack[ply] === this.hi && this.loStack[ply] === this.lo) return true
    return false
  }
}

// Forty moves each with no capture and no man moving.
const QUIET_PLIES = 80

export type Outcome = { over: false } | { over: true; winner: number; why: "moves" | "repetition" | "quiet" }

export function outcomeOf(position: Draughts, legal: readonly Leap[] = position.moves()): Outcome {
  if (legal.length === 0) return { over: true, winner: -position.turn, why: "moves" }
  if (position.repetitions() >= 3) return { over: true, winner: 0, why: "repetition" }
  if (position.quiet >= QUIET_PLIES) return { over: true, winner: 0, why: "quiet" }
  return { over: false }
}

const samePath = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((square, i) => b[i] === square)

// The position after moves given as paths of squares, from a board; stops at
// the first move that is not legal.
export function replay(board: string, turn: number, moves: readonly (readonly number[])[]): Draughts {
  const position = Draughts.fromBoard(board, turn)
  for (const path of moves) {
    const leap = position.moves().find(each => samePath(each.path, path))
    if (leap === undefined) break
    position.make(leap)
  }
  return position
}

// ---------- The engine ----------

const MAN = 100
const KING = 160
const WIN = 100_000
const WIN_NEAR = WIN - 1000
const INFINITE = 1_000_000
const MAX_PLY = 80
const EXACT = 0
const LOWER = 1
const UPPER = 2

// The score for the side to move: material, men pressing forward (more so
// as the board empties), a guarded back row while it is full, the centre,
// and with the board thin, the side ahead closing in and trading down.
export function evaluate(position: Draughts): number {
  const board = position.board
  let score = 0
  let pieces = 0
  let redWorth = 0
  let blackWorth = 0
  for (let square = 0; square < 64; square++) {
    if ((board[square] ?? 0) !== 0) pieces++
  }
  const late = pieces <= 10
  const redKings: number[] = []
  const blackKings: number[] = []
  for (let square = 0; square < 64; square++) {
    const piece = board[square] ?? 0
    if (piece === 0) continue
    const side = piece > 0 ? 1 : -1
    const rank = square >> 3
    const file = square & 7
    let value = Math.abs(piece) === 2 ? KING : MAN
    if (Math.abs(piece) === 1) {
      const ahead = side > 0 ? rank : 7 - rank
      value += ahead * (late ? 8 : 3)
      if (ahead === 0 && pieces > 16) value += 12
    } else (side > 0 ? redKings : blackKings).push(square)
    if (file >= 2 && file <= 5 && rank >= 2 && rank <= 5) value += 4
    if (side > 0) redWorth += value
    else blackWorth += value
    score += side * value
  }
  if (late) {
    const lead = redWorth - blackWorth
    // Ahead, trade down; and bring the kings to the other side's pieces.
    score += Math.sign(lead) * Math.min(Math.abs(lead), 300) * ((24 - pieces) / 24) * 0.5
    const near = (kings: number[], side: number) => {
      let sum = 0
      for (const king of kings) {
        let best = 14
        for (let square = 0; square < 64; square++) {
          if ((board[square] ?? 0) * side >= 0) continue
          best = Math.min(best, Math.max(Math.abs((king & 7) - (square & 7)), Math.abs((king >> 3) - (square >> 3))))
        }
        sum += 14 - best
      }
      return sum
    }
    if (lead > 0) score += 3 * near(redKings, 1)
    if (lead < 0) score -= 3 * near(blackKings, -1)
  }
  return Math.round(score) * position.turn
}

type Table = { hi: Int32Array; lo: Int32Array; data: Float64Array }
const BUCKETS = 1 << 16
let shared: Table | undefined

function freshTable(): Table {
  if (shared === undefined) shared = { hi: new Int32Array(2 * BUCKETS), lo: new Int32Array(2 * BUCKETS), data: new Float64Array(2 * BUCKETS) }
  else shared.data.fill(0)
  return shared
}

// An entry packed into one number above zero: the move's place in the list,
// how it was bounded, the depth and the score.
const pack = (depth: number, flag: number, score: number, move: number): number => ((move * 4 + flag) * 64 + depth) * 262144 + (score + 131072)
const toTable = (score: number, ply: number) => (score >= WIN_NEAR ? score + ply : score <= -WIN_NEAR ? score - ply : score)
const fromTable = (score: number, ply: number) => (score >= WIN_NEAR ? score - ply : score <= -WIN_NEAR ? score + ply : score)

function probe(table: Table, position: Draughts): number {
  const bucket = (position.lo & (BUCKETS - 1)) * 2
  if (table.hi[bucket] === position.hi && table.lo[bucket] === position.lo) return table.data[bucket] ?? 0
  if (table.hi[bucket + 1] === position.hi && table.lo[bucket + 1] === position.lo) return table.data[bucket + 1] ?? 0
  return 0
}

function store(table: Table, position: Draughts, depth: number, data: number): void {
  const bucket = (position.lo & (BUCKETS - 1)) * 2
  const held = table.data[bucket] ?? 0
  const same = table.hi[bucket] === position.hi && table.lo[bucket] === position.lo
  const slot = held === 0 || same || depth >= Math.floor(held / 262144) % 64 ? bucket : bucket + 1
  table.hi[slot] = position.hi
  table.lo[slot] = position.lo
  table.data[slot] = data
}

type Slice = { position: Draughts; table: Table; nodes: number; limit: number; until: number; stop: boolean }

const timer = (globalThis as { performance?: { now: () => number } }).performance
const now = (): number => (timer === undefined ? Date.now() : timer.now())

// Captures first, the most first; then moves toward the crown and the centre.
// Nothing here learns during a search, so a slice that starts a node again
// tries its moves in the same order.
function ordered(position: Draughts, moves: Leap[], hinted: number): Leap[] {
  const scored = moves.map((leap, i) => {
    const from = leap.path[0] ?? 0
    const to = leap.path[leap.path.length - 1] ?? 0
    const forward = position.turn > 0 ? (to >> 3) - (from >> 3) : (from >> 3) - (to >> 3)
    const score = (i === hinted ? 1e6 : 0) + leap.taken.length * 1000 + (leap.crowned ? 500 : 0) + forward * 4 - Math.abs(3.5 - (to & 7))
    return [leap, score, i] as const
  })
  return scored.sort((a, b) => b[1] - a[1] || a[2] - b[2]).map(([leap]) => leap)
}

function search(slice: Slice, depth: number, alpha: number, beta: number, ply: number): number {
  const position = slice.position
  if ((++slice.nodes & 127) === 0 && (slice.nodes >= slice.limit || now() >= slice.until)) slice.stop = true
  if (slice.stop) return 0
  if (position.quiet >= QUIET_PLIES || position.isRepeat()) return 0
  const moves = position.moves()
  if (moves.length === 0) return -WIN + ply
  // A capture is forced, so the leaves play captures out before they judge.
  const forced = (moves[0]?.taken.length ?? 0) > 0
  if ((depth <= 0 && !forced) || ply >= MAX_PLY) return evaluate(position)
  const at = Math.max(0, depth)
  const entry = probe(slice.table, position)
  let hinted = -1
  if (entry !== 0) {
    const score = fromTable((entry % 262144) - 131072, ply)
    const rest = Math.floor(entry / 262144)
    const flag = Math.floor(rest / 64) % 4
    hinted = Math.floor(rest / 256)
    if (rest % 64 >= at && (flag === EXACT || (flag === LOWER && score >= beta) || (flag === UPPER && score <= alpha))) return score
  }
  const floor = alpha
  let best = -INFINITE
  let bestIndex = 0
  const tried = ordered(position, moves, hinted)
  for (let i = 0; i < tried.length; i++) {
    const leap = tried[i]
    if (leap === undefined) continue
    position.make(leap)
    let score: number
    if (i === 0) score = -search(slice, depth - 1, -beta, -alpha, ply + 1)
    else {
      score = -search(slice, depth - 1, -alpha - 1, -alpha, ply + 1)
      if (score > alpha && score < beta && !slice.stop) score = -search(slice, depth - 1, -beta, -alpha, ply + 1)
    }
    position.unmake()
    if (slice.stop) return 0
    if (score > best) {
      best = score
      bestIndex = moves.indexOf(leap)
      if (score > alpha) {
        alpha = score
        if (alpha >= beta) break
      }
    }
  }
  store(slice.table, position, at, pack(Math.min(63, at), best >= beta ? LOWER : best > floor ? EXACT : UPPER, toTable(best, ply), bestIndex))
  return best
}

// How hard each level tries; the lower levels pick among near misses.
type Level = { depth: number; ms: number; margin: number; exact: boolean }
export const LEVELS: readonly Level[] = [
  { depth: 2, ms: 500, margin: 0, exact: false },
  { depth: 2, ms: 500, margin: 120, exact: true },
  { depth: 4, ms: 800, margin: 50, exact: true },
  { depth: 6, ms: 1200, margin: 15, exact: true },
  { depth: 10, ms: 1600, margin: 0, exact: false },
  { depth: 40, ms: 2000, margin: 0, exact: false },
]
const levelOf = (level: number): Level => LEVELS[Math.min(5, Math.max(1, Math.round(level)))] ?? { depth: 6, ms: 1200, margin: 15, exact: true }

export const TICK_MS = 25
const SLICE_MS = 6
const SLICE_NODES = 20000
const FIRST_MS = 300

export type Job = {
  key: string
  position: Draughts
  level: number
  table: Table
  random: () => number
  root: Leap[]
  scores: number[]
  depth: number
  index: number
  alpha: number
  partial: number[]
  partialBest: Leap | undefined
  partialScore: number
  done: number
  best: Leap | undefined
  score: number
  elapsed: number
  finished: boolean
}

export function newJob(position: Draughts, level: number, seed: number, key = ""): Job {
  const copy = position.clone()
  const root = ordered(copy, copy.moves(), -1)
  const random = mulberry(seed ^ (copy.ply * 7919))
  return {
    key,
    position: copy,
    level,
    table: freshTable(),
    random: () => (random() >>> 0) / 4294967296,
    root,
    scores: root.map(() => 0),
    depth: 1,
    index: 0,
    alpha: -INFINITE,
    partial: [],
    partialBest: undefined,
    partialScore: -INFINITE,
    done: 0,
    best: root[0],
    score: 0,
    elapsed: 0,
    finished: root.length <= 1,
  }
}

function searchRoot(job: Job, slice: Slice): boolean {
  const position = job.position
  const { exact, margin } = levelOf(job.level)
  for (; job.index < job.root.length; job.index++) {
    const leap = job.root[job.index]
    if (leap === undefined) continue
    position.make(leap)
    let score: number
    if (exact) score = -search(slice, job.depth - 1, -INFINITE, job.alpha <= -INFINITE ? INFINITE : -(job.alpha - margin - 1), 1)
    else if (job.index === 0) score = -search(slice, job.depth - 1, -INFINITE, -job.alpha, 1)
    else {
      score = -search(slice, job.depth - 1, -job.alpha - 1, -job.alpha, 1)
      if (score > job.alpha && !slice.stop) score = -search(slice, job.depth - 1, -INFINITE, -job.alpha, 1)
    }
    position.unmake()
    if (slice.stop) return false
    job.partial.push(score)
    if (score > job.partialScore) {
      job.partialScore = score
      job.partialBest = leap
    }
    if (score > job.alpha) job.alpha = score
  }
  const ranked = job.root.map((leap, i) => [leap, job.partial[i] ?? -INFINITE] as const).sort((a, b) => b[1] - a[1])
  job.root = ranked.map(([leap]) => leap)
  job.scores = ranked.map(([, score]) => score)
  job.best = job.partialBest
  job.score = job.partialScore
  job.index = 0
  job.alpha = -INFINITE
  job.partial = []
  job.partialBest = undefined
  job.partialScore = -INFINITE
  return true
}

export function step(job: Job, ms: number, nodes: number): void {
  if (job.finished) return
  const level = levelOf(job.level)
  const slice: Slice = { position: job.position, table: job.table, nodes: 0, limit: nodes, until: now() + ms, stop: false }
  while (!job.finished) {
    if (!searchRoot(job, slice)) break
    job.done = job.depth
    if (job.depth >= level.depth || Math.abs(job.score) >= WIN_NEAR || job.elapsed >= level.ms * 0.45) job.finished = true
    else job.depth++
  }
}

export function chosen(job: Job): Leap | undefined {
  const level = levelOf(job.level)
  if (level.margin <= 0 || job.done === 0) return job.best
  let pick = job.best
  let top = -INFINITE
  job.root.forEach((leap, i) => {
    const score = job.scores[i] ?? -INFINITE
    if (score < job.score - level.margin) return
    const value = score + job.random() * level.margin
    if (value > top) {
      top = value
      pick = leap
    }
  })
  return pick
}

export function advance(job: Job): boolean {
  const level = levelOf(job.level)
  job.elapsed += TICK_MS
  step(job, SLICE_MS, SLICE_NODES)
  // The level's time is a promise: a search that has not finished even one
  // depth by then (a machine under load) plays the best root move it has.
  if (job.elapsed >= level.ms) {
    if (job.done === 0 && job.partialBest !== undefined) job.best = job.partialBest
    job.finished = true
  }
  return job.finished && job.elapsed >= FIRST_MS
}

// The engine's move, searched in slices as the clock would run them.
export function think(board: string, turn: number, level = 5, seed = 1): { path: number[]; depth: number; ms: number; score: number } {
  const job = newJob(Draughts.fromBoard(board, turn), level, seed)
  while (!advance(job)) continue
  return { path: chosen(job)?.path ?? [], depth: job.done, ms: job.elapsed, score: job.score }
}

// ---------- Colours ----------

type Look = { ground: string; bar: string; ink: string; dim: string; light: string; dark: string; red: string; black: string; crown: string; mark: string; accent: string }

const hex = (color: string, at: number) => parseInt(color.slice(at, at + 2), 16)

function mix(from: string, to: string, share: number): string {
  const parts = [1, 3, 5].map(at => Math.round(hex(from, at) + (hex(to, at) - hex(from, at)) * share))
  return `#${parts.map(part => Math.min(255, Math.max(0, part)).toString(16).padStart(2, "0")).join("")}`
}

function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map(at => {
    const c = hex(color, at) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrast(a: string, b: string): number {
  const [high = 0, low = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high + 0.05) / (low + 0.05)
}

// The pieces stand only on the dark squares. Red and that green are close in
// brightness, so the dark squares are deepened toward the frame and the red
// lifted toward its own rim colour, by the least that lets both sides read.
type Scene = Omit<Look, "dark" | "red"> & { dark: string; frame: string; red: string; rim: string }

function legible(scene: Scene): Look {
  let best = { score: -1, dark: scene.dark, red: scene.red }
  for (let deep = 0; deep <= 0.7; deep += 0.1) {
    for (let lift = 0; lift <= 0.8; lift += 0.1) {
      const dark = mix(scene.dark, scene.frame, deep)
      const red = mix(scene.red, scene.rim, lift)
      const worst = Math.min(contrast(red, dark), contrast(scene.black, dark), contrast(dark, scene.light) / 1.2)
      const score = Math.min(worst, 1.9) - (deep + lift) * 0.02
      if (score > best.score) best = { score, dark, red }
    }
  }
  return { ground: scene.ground, bar: scene.bar, ink: scene.ink, dim: scene.dim, light: scene.light, dark: best.dark, red: best.red, black: scene.black, crown: scene.crown, mark: scene.mark, accent: scene.accent }
}

// Green and buff, deeper at night, as the board-checkers scene is drawn.
export function lookOf(isDark: boolean): Look {
  return legible(
    isDark
      ? { ground: "#131916", bar: "#1f2722", ink: "#e2e8e2", dim: "#97a39b", light: "#b6ab8f", dark: "#40664c", frame: "#22352a", red: "#c8453a", rim: "#e48a7c", black: "#2a2826", crown: "#efc955", mark: "#e6c85a", accent: "#e6c85a" }
      : { ground: "#ecebe4", bar: "#e0ded4", ink: "#2c332e", dim: "#66706a", light: "#ece2c6", dark: "#5e8b69", frame: "#3f5f47", red: "#c8453a", rim: "#e48a7c", black: "#2a2826", crown: "#efc955", mark: "#f0d672", accent: "#3f5f47" },
  )
}

// ---------- Drawing in cells ----------

type Canvas = { w: number; h: number; ch: string[]; fg: string[]; bg: string[]; bold: boolean[] }

function canvas(w: number, h: number, bg: string): Canvas {
  const size = w * h
  return { w, h, ch: new Array<string>(size).fill(" "), fg: new Array<string>(size).fill(""), bg: new Array<string>(size).fill(bg), bold: new Array<boolean>(size).fill(false) }
}

function put(c: Canvas, x: number, y: number, ch: string, fg?: string, bg?: string, bold?: boolean): void {
  if (x < 0 || y < 0 || x >= c.w || y >= c.h) return
  const i = y * c.w + x
  c.ch[i] = ch
  if (fg !== undefined) c.fg[i] = fg
  if (bg !== undefined) c.bg[i] = bg
  if (bold !== undefined) c.bold[i] = bold
}

function write(c: Canvas, x: number, y: number, text: string, fg: string, bg?: string, bold?: boolean): void {
  let i = 0
  for (const ch of text) put(c, x + i++, y, ch, fg, bg, bold)
}

function fill(c: Canvas, x: number, y: number, w: number, h: number, bg: string): void {
  for (let row = y; row < y + h; row++) for (let column = x; column < x + w; column++) put(c, column, row, " ", "", bg, false)
}

// ---------- The desktop's cells ----------

// The desktop app paints a Text span's background only behind the font's
// glyphs, so rows of spans show thin seams, and a "▀" does not split a line
// in half. There a row is a row of Boxes, whose backgrounds fill exactly: a
// Box for each run of one background, its glyphs in a Text inside, and a row
// of two-pixel cells two half-height rows of Boxes. The terminal keeps its
// Text rows (render below).
const desktops = new WeakSet<object>()

function onDesktop(surface: object, props: JsonValue): void {
  const kind = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { surface?: unknown }).surface : undefined
  if (kind === "desktop") desktops.add(surface)
  else desktops.delete(surface)
}

// The engine unmounts a tree past 100,000 characters or 20,000 nodes, and a
// Box costs more than a span. A frame near the bounds is drawn a step
// coarser: near colours merged, then each two-pixel cell one colour, then
// runs too narrow to see folded into their neighbour.
const BOX_BUDGET = 90000
const BOX_NODES = 18000
type BoxStep = { near: number; halves: boolean; least: number }
const BOX_STEPS: readonly BoxStep[] = [
  { near: 0, halves: true, least: 1 },
  { near: 18, halves: true, least: 1 },
  { near: 18, halves: false, least: 1 },
  { near: 18, halves: false, least: 2 },
  { near: 48, halves: false, least: 3 },
  { near: 48, halves: false, least: 5 },
  { near: 96, halves: false, least: 8 },
]
const boxSteps = new WeakMap<object, number>()

// The canvas as Boxes, within `budget` characters, or nothing when even the
// coarsest step would not fit a finite budget. A frame starts one step finer
// than the last one drawn, so a busy board costs two tries, not seven.
function boxes(surface: Surface, c: Canvas, ground: string, budget = Infinity): RenderElement | undefined {
  const most = Math.min(budget, BOX_BUDGET)
  const first = Math.max(0, (boxSteps.get(surface) ?? 0) - 1)
  for (let step = first; step < BOX_STEPS.length; step++) {
    const tree = boxTree(surface, c, ground, BOX_STEPS[step] ?? { near: 0, halves: true, least: 1 }, most)
    if (tree !== undefined) {
      boxSteps.set(surface, step)
      return tree
    }
  }
  return budget === Infinity ? boxTree(surface, c, ground, { near: 255, halves: false, least: c.w }, Infinity) : undefined
}

const shade = (color: string, at: number) => parseInt(color.slice(at, at + 2), 16)

function isNear(a: string, b: string, near: number): boolean {
  if (a === b) return true
  if (near <= 0 || a.length !== 7 || b.length !== 7) return false
  return Math.abs(shade(a, 1) - shade(b, 1)) <= near && Math.abs(shade(a, 3) - shade(b, 3)) <= near && Math.abs(shade(a, 5) - shade(b, 5)) <= near
}

// A cell is two pixels: "▀" its ink over its ground, "▄" its ground over its
// ink, "█" its ink twice, a space its ground twice. Anything else is a glyph.
const isPixel = (ch: string) => ch === " " || ch === "▀" || ch === "▄" || ch === "█"

function boxTree(surface: Surface, c: Canvas, ground: string, step: BoxStep, budget: number): RenderElement | undefined {
  const { Box, Text } = surface.elements
  let size = 0
  let nodes = 0
  const groundOf = (i: number) => c.bg[i] || ground
  const upperOf = (i: number) => {
    const ch = c.ch[i] ?? " "
    return ch === "▀" || ch === "█" ? c.fg[i] || ground : groundOf(i)
  }
  const lowerOf = (i: number) => {
    const ch = c.ch[i] ?? " "
    return ch === "▄" || ch === "█" ? c.fg[i] || ground : groundOf(i)
  }
  // Runs of near colours from x0 to x1 (as wide as `least` at the narrowest),
  // each drawn by `make`.
  const runs = (x0: number, x1: number, colorAt: (x: number) => string, make: (from: number, to: number, color: string) => RenderElement): RenderElement[] => {
    const out: RenderElement[] = []
    let start = x0
    for (let x = x0 + 1; x <= x1; x++) {
      if (x < x1 && (x - start < step.least || isNear(colorAt(x), colorAt(start), step.near))) continue
      out.push(make(start, x, colorAt(start)))
      start = x
    }
    return out
  }
  const halfRow = (x0: number, x1: number, colorAt: (x: number) => string) => {
    size += 78
    nodes++
    return Box({
      flexDirection: "row",
      height: "50%",
      children: runs(x0, x1, colorAt, (from, to, color) => {
        size += 80
        nodes++
        return Box({ width: to - from, height: "100%", backgroundColor: color })
      }),
    })
  }
  const rows: RenderElement[] = []
  for (let y = 0; y < c.h; y++) {
    const at = y * c.w
    let isSplit = false
    let hasGlyph = false
    const counts = new Map<string, number>()
    for (let x = 0; x < c.w; x++) {
      const i = at + x
      if (!isPixel(c.ch[i] ?? " ")) hasGlyph = true
      const up = upperOf(i)
      const down = lowerOf(i)
      if (up !== down) isSplit = true
      counts.set(up, (counts.get(up) ?? 0) + 1)
      counts.set(down, (counts.get(down) ?? 0) + 1)
    }
    // A cell of two colours drawn as one, at a coarse step: the one that is
    // not the row's commonest, so a thin line or a ball still shows.
    let common = ground
    let most = -1
    for (const [color, count] of counts) {
      if (count > most) {
        most = count
        common = color
      }
    }
    const colorAt = (x: number) => {
      const i = at + x
      if (!isPixel(c.ch[i] ?? " ")) return groundOf(i)
      const up = upperOf(i)
      return up === common ? lowerOf(i) : up
    }
    // A run of cells, its glyphs in a Text in spans of one ink and weight.
    const cells = (from: number, to: number, color: string): RenderElement => {
      size += 76
      nodes++
      const spans: { text: string; ink: string; bold: boolean }[] = []
      let any = false
      for (let x = from; x < to; x++) {
        const i = at + x
        const raw = c.ch[i] ?? " "
        const ch = isPixel(raw) ? " " : raw
        const last = spans[spans.length - 1]
        if (ch === " ") {
          if (last !== undefined) last.text += " "
          else spans.push({ text: " ", ink: "", bold: false })
          continue
        }
        any = true
        const ink = c.fg[i] || ""
        const bold = c.bold[i] ?? false
        if (last !== undefined && (last.ink === "" || (last.ink === ink && last.bold === bold))) {
          last.text += ch
          last.ink = ink
          last.bold = bold
        } else spans.push({ text: ch, ink, bold })
      }
      if (!any) return Box({ width: to - from, height: 1, backgroundColor: color })
      const styled = (span: { text: string; ink: string; bold: boolean }) => ({ ...(span.ink === "" ? {} : { color: span.ink }), ...(span.bold ? { bold: true } : {}) })
      const only = spans.length === 1 ? spans[0] : undefined
      // What a Text weighs serialized: its own props, then each span's.
      size += 70 + (to - from) * 2
      nodes++
      const text =
        only !== undefined
          ? Text({ ...styled(only), wrap: "clip", children: only.text })
          : Text({
              wrap: "clip",
              children: spans.map(span => {
                size += 56
                nodes++
                return Text({ ...styled(span), children: span.text })
              }),
            })
      return Box({ width: to - from, height: 1, backgroundColor: color, children: text })
    }
    size += 76
    nodes++
    if (isSplit && step.halves && !hasGlyph) {
      rows.push(Box({ flexDirection: "column", height: 1, children: [halfRow(0, c.w, x => upperOf(at + x)), halfRow(0, c.w, x => lowerOf(at + x))] }))
    } else if (isSplit && step.halves) {
      // A glyph over pixels: the glyphs' runs as cells, the pixels between
      // them as half-height rows.
      const kinds: boolean[] = []
      for (let x = 0; x < c.w; x++) kinds.push(!isPixel(c.ch[at + x] ?? " "))
      // A blank beside a glyph on its ground goes with the glyph's cells.
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < c.w; k++) {
          const x = pass === 0 ? k : c.w - 1 - k
          const near = x + (pass === 0 ? -1 : 1)
          const i = at + x
          if (kinds[x] || near < 0 || near >= c.w || !kinds[near]) continue
          if (upperOf(i) === lowerOf(i) && upperOf(i) === groundOf(at + near)) kinds[x] = true
        }
      }
      const parts: RenderElement[] = []
      let start = 0
      for (let x = 1; x <= c.w; x++) {
        if (x < c.w && kinds[x] === kinds[start]) continue
        if (kinds[start]) parts.push(...runs(start, x, k => groundOf(at + k), cells))
        else {
          size += 86
          nodes++
          parts.push(Box({ flexDirection: "column", width: x - start, height: 1, children: [halfRow(start, x, k => upperOf(at + k)), halfRow(start, x, k => lowerOf(at + k))] }))
        }
        start = x
      }
      rows.push(Box({ flexDirection: "row", height: 1, children: parts }))
    } else {
      rows.push(Box({ flexDirection: "row", height: 1, children: runs(0, c.w, colorAt, cells) }))
    }
    if (size > budget || nodes > BOX_NODES) return undefined
  }
  return Box({ flexDirection: "column", backgroundColor: ground, children: rows })
}

// One Text per row, one span per run of cells that look alike: a space joins
// any run on its ground, whatever that run's ink.
function render(surface: Surface, c: Canvas, ground: string): RenderElement {
  if (desktops.has(surface)) return boxes(surface, c, ground) ?? surface.elements.Box({})
  const { Box, Text } = surface.elements
  const rows: RenderElement[] = []
  for (let y = 0; y < c.h; y++) {
    const spans: RenderElement[] = []
    let text = ""
    let fg = ""
    let bg = ""
    let bold = false
    const flush = () => {
      if (text === "") return
      spans.push(Text({ ...(fg === "" ? {} : { color: fg }), backgroundColor: bg, ...(bold ? { bold: true } : {}), children: text }))
      text = ""
    }
    for (let x = 0; x < c.w; x++) {
      const i = y * c.w + x
      const ch = c.ch[i] ?? " "
      const cellFg = c.fg[i] ?? ""
      const cellBg = c.bg[i] ?? ground
      const cellBold = c.bold[i] ?? false
      const isBlank = ch === " "
      const joins = text !== "" && cellBg === bg && cellBold === bold && (isBlank || fg === "" || fg === cellFg)
      if (!joins) {
        flush()
        fg = isBlank ? "" : cellFg
        bg = cellBg
        bold = cellBold
      } else if (!isBlank && fg === "") {
        fg = cellFg
      }
      text += ch
    }
    flush()
    rows.push(Text({ mono: true, wrap: "clip", children: spans }))
  }
  return Box({ flexDirection: "column", backgroundColor: ground, children: rows })
}

// A man is a disc; a king wears a crown, above the disc when a square has
// the rows for it, in the disc's place when it has one.
export const MAN_GLYPH = "●"
export const KING_GLYPH = "♛"

// ---------- The game ----------

type Start = { board: string; turn: number; red?: string; black?: string; lastMove?: number[] }

type State = {
  ask: number
  game: number
  w: number
  h: number
  start: string
  first: number
  red: string
  black: string
  before: number[]
  moves: number[][]
  texts: string[]
  you: number
  level: number
  flip: boolean
  cursor: number
  keyed: boolean
  // The squares of a move under way: the picked piece, then each landing
  // square chosen so far in a jump of several.
  path: number[]
  down: number
  again: boolean
  paused: boolean
  seed: number
  n: number
}

type Surface = ClientSurface<State>

const MIN_COLUMNS = 18
const MIN_ROWS = 11
const MAX_COLUMNS = 160
const MAX_ROWS = 60
const START_BOARD = Draughts.start().text()

const positions = new WeakMap<object, { game: number; moves: number[][]; position: Draughts }>()

function positionOf(surface: object, s: State): Draughts {
  const held = positions.get(surface)
  if (held !== undefined && held.game === s.game && held.moves.length <= s.moves.length && held.moves.every((path, i) => samePath(path, s.moves[i] ?? []))) {
    for (const path of s.moves.slice(held.moves.length)) {
      const leap = held.position.moves().find(each => samePath(each.path, path))
      if (leap === undefined) break
      held.position.make(leap)
      held.moves.push(path)
    }
    if (held.moves.length === s.moves.length) return held.position
  }
  const position = replay(s.start, s.first, s.moves)
  positions.set(surface, { game: s.game, moves: s.moves.map(path => [...path]), position })
  return position
}

const jobs = new WeakMap<object, Job>()
// The engine's coin among near-equal moves, its own for each game, so the
// same position in a new game can meet another reply.
export const gameSeed = (s: State): number => (s.seed ^ Math.imul(s.game + 1, 0x9e3779b1)) | 0
const jobKey = (surface: object, s: State) => `${s.game}/${s.moves.length}/${positionOf(surface, s).hi}/${positionOf(surface, s).lo}`
const isEngineTurn = (position: Draughts, s: State, outcome: Outcome) => !outcome.over && position.turn !== s.you

function startOf(value: unknown): Start | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  if (typeof raw.board !== "string" || raw.board.length !== 64) return undefined
  const turn = raw.turn === "red" || raw.turn === 1 ? RED : BLACK
  if (outcomeOf(Draughts.fromBoard(raw.board, turn)).over) return undefined
  const last = Array.isArray(raw.lastMove) ? raw.lastMove.filter((square): square is number => typeof square === "number" && square >= 0 && square < 64) : []
  return {
    board: raw.board,
    turn,
    ...(typeof raw.red === "string" ? { red: raw.red } : {}),
    ...(typeof raw.black === "string" ? { black: raw.black } : {}),
    ...(last.length >= 2 ? { lastMove: last } : {}),
  }
}

function begin(s: State, start: Start | undefined): void {
  const position = start === undefined ? Draughts.start() : Draughts.fromBoard(start.board, start.turn)
  s.game++
  s.start = position.text()
  s.first = position.turn
  s.red = start?.red ?? ""
  s.black = start?.black ?? ""
  s.before = start?.lastMove ?? []
  s.moves = []
  s.texts = []
  s.you = position.turn
  s.flip = false
  s.path = []
  s.down = -1
  s.again = false
  s.paused = false
  s.cursor = s.you > 0 ? 18 : 45
}

// Red at the bottom, as the scene has it, when Red is the person's side.
const redBelow = (s: State) => s.you > 0 !== s.flip

// A square is 2k cells across and k down, about square on screen; the board
// grows until the height or the width stops it. The panel of names and
// moves stands beside it, or in a tall, narrow pane goes above and below
// (`isStacked`, from `panelX`, `panelW` wide).
type Layout = { k: number; boardX: number; boardY: number; panelX: number; panelW: number; isStacked: boolean }

// The narrowest the panel beside the board may be: a player's line by surname.
const PANEL_MIN = 20
const MOST_K = 7

function layoutOf(w: number, h: number): Layout | undefined {
  if (w < MIN_COLUMNS || h < MIN_ROWS) return undefined
  for (let k = MOST_K; k >= 1; k--) {
    const board = 16 * k
    const panelX = 2 + board + 2
    if (h >= 8 * k + 3 && w - panelX - 1 >= PANEL_MIN) return { k, boardX: 2, boardY: 1 + Math.floor((h - 3 - 8 * k) / 2), panelX, panelW: w - panelX - 1, isStacked: false }
    if (h >= 8 * k + 5 && w - 1 >= 2 + board) {
      const left = Math.floor((w - 2 - board) / 2)
      return { k, boardX: left + 2, boardY: 2 + Math.floor((h - 5 - 8 * k) / 2), panelX: left, panelW: w - left - 1, isStacked: true }
    }
    if (h >= 8 * k + 3 && w - 1 >= 2 + board) return { k, boardX: Math.max(2, Math.floor((w - board) / 2)), boardY: 1 + Math.floor((h - 3 - 8 * k) / 2), panelX: w, panelW: 0, isStacked: false }
  }
  return undefined
}

function squareAt(layout: Layout, s: State, x: number, y: number): number {
  const bx = x - layout.boardX
  const by = y - layout.boardY
  if (bx < 0 || by < 0 || bx >= 16 * layout.k || by >= 8 * layout.k) return -1
  const column = Math.floor(bx / (2 * layout.k))
  const row = Math.floor(by / layout.k)
  return redBelow(s) ? (7 - row) * 8 + column : row * 8 + (7 - column)
}

function screenOf(s: State, square: number): { column: number; row: number } {
  const file = square & 7
  const rank = square >> 3
  return redBelow(s) ? { column: file, row: 7 - rank } : { column: 7 - file, row: rank }
}

// Where a square's piece is drawn in the region, for the tests.
export function cellOf(w: number, h: number, square: number, redAtBottom = true): { x: number; y: number } | undefined {
  const layout = layoutOf(w, h)
  if (layout === undefined) return undefined
  const file = square & 7
  const rank = square >> 3
  const column = redAtBottom ? file : 7 - file
  const row = redAtBottom ? 7 - rank : rank
  return { x: layout.boardX + column * 2 * layout.k + layout.k - 1, y: layout.boardY + row * layout.k + (layout.k >> 1) }
}

const sideName = (side: number) => (side > 0 ? "Red" : "Black")

function outcomeText(outcome: Outcome, s: State): string {
  if (!outcome.over) return ""
  if (outcome.why === "moves") return outcome.winner === s.you ? "no moves left, you win" : "no moves left, the engine wins"
  if (outcome.why === "repetition") return "threefold repetition, drawn"
  return "forty moves without progress, drawn"
}

const HINTS = [
  "click a piece, then each square it lands on · arrows+Enter · f flip · u undo · n new · 1-5 level",
  "click or arrows+Enter · f flip · u undo · n new · 1-5 level",
  "click · arrows+Enter · f u n · 1-5",
]

// The legal moves that begin with the squares chosen so far.
const following = (legal: readonly Leap[], path: readonly number[]) => legal.filter(leap => path.length > 0 && path.every((square, i) => leap.path[i] === square))

function draw(surface: Surface, s: State, look: Look): RenderElement {
  const c = canvas(s.w, s.h, look.ground)
  const layout = layoutOf(s.w, s.h)
  if (layout === undefined) {
    smallNote("Make the pane a little bigger to play checkers.", s.w, s.h).forEach((line, y) => write(c, 0, y, line, look.ink))
    return render(surface, c, look.ground)
  }
  const position = positionOf(surface, s)
  const legal = position.moves()
  const outcome = outcomeOf(position, legal)
  const { k, boardX, boardY } = layout

  fill(c, 0, 0, s.w, 1, look.bar)
  fill(c, 0, s.h - 1, s.w, 1, look.bar)
  write(c, 1, 0, "Checkers", look.ink, look.bar, true)
  write(c, 10, 0, `level ${s.level}`, look.dim, look.bar)
  const mustTake = !outcome.over && !isEngineTurn(position, s, outcome) && (legal[0]?.taken.length ?? 0) > 0
  const status = s.paused ? "paused" : outcome.over ? outcomeText(outcome, s) : isEngineTurn(position, s, outcome) ? "thinking…" : mustTake ? "your move, a capture is forced" : "your move"
  if (19 + status.length < s.w) write(c, s.w - status.length - 1, 0, status, outcome.over ? look.accent : look.ink, look.bar, outcome.over)
  write(c, 1, s.h - 1, (HINTS.find(each => each.length <= s.w - 2) ?? "").slice(0, s.w - 2), look.dim, look.bar)

  const last = s.moves[s.moves.length - 1] ?? s.before
  const lastSquares = new Set(last)
  const options = following(legal, s.path)
  const targets = new Set<number>()
  for (const leap of options) {
    const next = leap.path[s.path.length]
    if (next !== undefined) targets.add(next)
  }
  // Pieces that may move now, shown when nothing is picked and a capture is forced.
  const movers = new Set<number>(mustTake && s.path.length === 0 ? legal.map(leap => leap.path[0] ?? 0) : [])
  const chosen = new Set(s.path)
  const showsCursor = s.keyed && !outcome.over
  for (let square = 0; square < 64; square++) {
    const { column, row } = screenOf(s, square)
    const x = boardX + column * 2 * k
    const y = boardY + row * k
    const base = isDark(square) ? look.dark : look.light
    const away = luminance(base) > 0.3 ? "#000000" : "#ffffff"
    let ground = base
    if (lastSquares.has(square)) ground = mix(base, look.mark, 0.4)
    if (movers.has(square)) ground = mix(base, look.mark, 0.3)
    if (chosen.has(square)) ground = mix(base, look.mark, 0.75)
    if (showsCursor && square === s.cursor) ground = mix(ground, away, 0.22)
    fill(c, x, y, 2 * k, k, ground)
    const gx = x + k - 1
    const gy = y + (k >> 1)
    const piece = position.board[square] ?? 0
    if (piece !== 0) {
      // A highlight that would wash a piece out tints the square round it,
      // not the cell it stands in, which keeps the plain square: red on the
      // gold of the last move would read at about 1:1.
      const color = piece > 0 ? look.red : look.black
      const under = (ink: string) => (contrast(ink, ground) >= contrast(ink, base) ? ground : base)
      if (Math.abs(piece) === 2 && k >= 2) {
        put(c, gx, gy, MAN_GLYPH, color, under(color), true)
        put(c, gx, gy - 1, KING_GLYPH, look.crown, under(look.crown), true)
      } else put(c, gx, gy, Math.abs(piece) === 2 ? KING_GLYPH : MAN_GLYPH, color, under(color), true)
    } else if (targets.has(square)) put(c, gx, gy, "•", mix(base, away, 0.5), ground, true)
    if (showsCursor && square === s.cursor && k >= 2) {
      const edge = mix(base, away, 0.65)
      put(c, x, y, "▛", edge)
      put(c, x + 2 * k - 1, y + k - 1, "▟", edge)
    }
  }
  // The squares' numbers down the side and the files below, as the game's
  // notation names them.
  for (let i = 0; i < 8; i++) {
    put(c, boardX - 2, boardY + i * k + (k >> 1), String(redBelow(s) ? 8 - i : i + 1), look.dim)
    put(c, boardX + i * 2 * k + k - 1, boardY + 8 * k, "abcdefgh".charAt(redBelow(s) ? i : 7 - i), look.dim)
  }
  if (layout.isStacked) drawStacked(c, s, look, layout, position, outcome)
  else if (layout.panelW > 0) drawPanel(c, s, look, layout, position, outcome)
  if (outcome.over || s.paused) {
    const line = ` ${s.paused ? "paused · p resumes" : `${outcomeText(outcome, s)} · n new · u undo`} `.slice(0, 16 * k)
    write(c, boardX + Math.max(0, Math.floor((16 * k - line.length) / 2)), boardY + 4 * k, line, look.bar, look.ink, true)
  }
  return render(surface, c, look.ground)
}

// A player's line in the room there is: the full name, then the surname,
// then a shorter word for who plays it, so no name is cut.
function playerLine(named: string, who: string, short: string, count: number, room: number): string {
  const surname = named.split(" ").filter(Boolean).pop() ?? named
  const forms = [`${named} (${who}) · ${count}`, `${surname} (${who}) · ${count}`, `${surname} (${short}) · ${count}`, `${surname} · ${count}`, surname]
  return forms.find(each => each.length <= room) ?? (forms[forms.length - 1] ?? "").slice(0, Math.max(0, room))
}

function wrapWords(text: string, width: number): string[] {
  const lines: string[] = []
  let line = ""
  for (const word of text.split(" ")) {
    const next = line === "" ? word : `${line} ${word}`
    if (next.length <= width) line = next
    else {
      if (line !== "") lines.push(line)
      line = word.slice(0, Math.max(1, width))
    }
  }
  if (line !== "") lines.push(line)
  return lines
}

// One side's line: a dot when it is to move, its man, who plays it and its pieces left.
function drawPlayer(c: Canvas, s: State, look: Look, position: Draughts, outcome: Outcome, shown: number, x: number, y: number, room: number): void {
  if (room < 5) return
  const named = (shown > 0 ? s.red : s.black) || sideName(shown)
  const isYou = shown === s.you
  const isToMove = !outcome.over && position.turn === shown
  const count = Array.from(position.board).filter(piece => piece * shown > 0).length
  put(c, x, y, isToMove ? "●" : " ", look.accent, undefined, true)
  put(c, x + 2, y, MAN_GLYPH, shown > 0 ? look.red : look.black, look.dark, true)
  write(c, x + 4, y, playerLine(named, isYou ? "you" : `engine ${s.level}`, isYou ? "you" : "engine", count, room - 4), isToMove ? look.ink : look.dim, undefined, isToMove)
}

// The moves in pairs, numbered from where the game began.
function movePairs(s: State): string[] {
  const lines: string[] = []
  let number = 1
  let i = 0
  if (s.first > 0 && s.texts.length > 0) {
    lines.push(`${number}. …      ${s.texts[0] ?? ""}`)
    i = 1
    number++
  }
  for (; i < s.texts.length; i += 2) {
    lines.push(`${number}. ${(s.texts[i] ?? "").padEnd(7)}${s.texts[i + 1] ?? ""}`)
    number++
  }
  return lines
}

const noteOf = (s: State) => (s.before.length === 0 ? "Black moves first" : "picked up from the backdrop")

// The panel beside the board: the names, who is to move, and the moves so
// far, as many as fit. A move list too wide for the panel goes, rather than
// cut; the note before the first move wraps.
function drawPanel(c: Canvas, s: State, look: Look, layout: Layout, position: Draughts, outcome: Outcome): void {
  const x = layout.panelX
  const w = layout.panelW
  let y = layout.boardY
  for (const side of [-1, 1]) {
    drawPlayer(c, s, look, position, outcome, redBelow(s) ? side : -side, x, y, w)
    y++
  }
  y++
  const rows = layout.boardY + 8 * layout.k - y
  if (rows <= 0) return
  const lines = movePairs(s)
  if (lines.length === 0) {
    // The note shows whole or not at all.
    const note = wrapWords(noteOf(s), w)
    if (note.length <= rows) note.forEach((line, i) => write(c, x, y + i, line, look.dim))
    return
  }
  const shown = lines.slice(-rows).map(line => line.trimEnd())
  if (shown.some(line => line.length > w)) return
  shown.forEach((line, index) => write(c, x, y + index, line, index === shown.length - 1 ? look.ink : look.dim))
}

// A tall, narrow pane: the far side's player above the board, the near
// side's below it, then the latest moves run together as many rows as fit.
function drawStacked(c: Canvas, s: State, look: Look, layout: Layout, position: Draughts, outcome: Outcome): void {
  const x = layout.panelX
  drawPlayer(c, s, look, position, outcome, redBelow(s) ? -1 : 1, x, layout.boardY - 1, layout.panelW)
  const below = layout.boardY + 8 * layout.k + 1
  drawPlayer(c, s, look, position, outcome, redBelow(s) ? 1 : -1, x, below, layout.panelW)
  const rows = c.h - 2 - below
  if (rows <= 0) return
  const pairs = movePairs(s).map(pair => pair.replace(/ +/g, " ").trim())
  const lines: string[] = []
  if (pairs.length === 0) {
    const note = wrapWords(noteOf(s), layout.panelW)
    if (note.length <= rows) lines.push(...note)
  }
  else {
    // Filled from the latest move back, so the newest are always shown.
    let line = ""
    for (let i = pairs.length - 1; i >= 0 && lines.length < rows; i--) {
      const pair = pairs[i] ?? ""
      const next = line === "" ? pair : `${pair}  ${line}`
      if (next.length <= layout.panelW) line = next
      else {
        if (line !== "") lines.unshift(line)
        line = pair.length <= layout.panelW ? pair : ""
      }
    }
    if (line !== "" && lines.length < rows) lines.unshift(line)
  }
  lines.slice(-rows).forEach((line, i) => write(c, x, below + 1 + i, line, look.dim))
}

// ---------- Input ----------

function act(surface: Surface, change: (s: State) => boolean): void {
  const current = surface.state
  if (current === undefined) return
  const s: State = Object.isFrozen(current) ? (JSON.parse(JSON.stringify(current)) as State) : current
  if (!change(s)) return
  const next: State = { ...s, n: s.n + 1 }
  surface.setState(next)
  sync(surface, next)
}

function play(s: State, leap: Leap): void {
  s.moves = [...s.moves, [...leap.path]]
  s.texts = [...s.texts, textOf(leap)]
  s.path = []
}

// A press on a square: pick a piece, land the picked one on the next square
// of its move (or straight on its last), or let it go.
function press(surface: object, s: State, square: number): boolean {
  const position = positionOf(surface, s)
  const legal = position.moves()
  const outcome = outcomeOf(position, legal)
  if (outcome.over || isEngineTurn(position, s, outcome) || square < 0) return false
  s.cursor = square
  if (s.path.length > 0) {
    const options = following(legal, s.path)
    const further = [...s.path, square]
    const along = options.filter(leap => leap.path[s.path.length] === square)
    if (along.length > 0) {
      const done = along.find(leap => leap.path.length === further.length)
      if (done !== undefined) play(s, done)
      else s.path = further
      return true
    }
    const ending = options.filter(leap => leap.path[leap.path.length - 1] === square)
    const only = ending[0]
    if (ending.length === 1 && only !== undefined) {
      play(s, only)
      return true
    }
  }
  if ((position.board[square] ?? 0) * position.turn > 0 && legal.some(leap => leap.path[0] === square)) {
    s.path = s.path.length === 1 && s.path[0] === square ? [] : [square]
    return true
  }
  if (s.path.length > 0) {
    s.path = []
    return true
  }
  return false
}

function undo(s: State): boolean {
  for (let i = s.moves.length - 1; i >= 0; i--) {
    if ((i % 2 === 0 ? s.first : -s.first) !== s.you) continue
    s.moves = s.moves.slice(0, i)
    s.texts = s.texts.slice(0, i)
    s.path = []
    return true
  }
  return false
}

const ARROWS: Record<string, [number, number]> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0], w: [0, -1], s: [0, 1], a: [-1, 0], d: [1, 0] }

function onKey(surface: object, s: State, e: ClientKeyEvent): boolean {
  const key = e.key
  if (/^[1-5]$/.test(key)) {
    s.level = Number(key)
    return true
  }
  if (key === "f") {
    s.flip = !s.flip
    return true
  }
  if (key === "p") {
    s.paused = !s.paused
    return true
  }
  if (key === "n") {
    begin(s, undefined)
    return true
  }
  if (key === "r") {
    begin(s, { board: s.start, turn: s.first, red: s.red, black: s.black, lastMove: s.before })
    return true
  }
  if (key === "u") return undo(s)
  const arrow = ARROWS[key]
  if (arrow !== undefined) {
    if (!s.keyed) {
      s.keyed = true
      return true
    }
    const { column, row } = screenOf(s, s.cursor)
    const toColumn = Math.min(7, Math.max(0, column + arrow[0]))
    const toRow = Math.min(7, Math.max(0, row + arrow[1]))
    s.cursor = redBelow(s) ? (7 - toRow) * 8 + toColumn : toRow * 8 + (7 - toColumn)
    return true
  }
  if (key === "return" || key === " " || key === "space") {
    s.keyed = true
    return press(surface, s, s.cursor)
  }
  return false
}

function onPointer(surface: object, s: State, e: ClientPointerEvent): boolean {
  const layout = layoutOf(s.w, s.h)
  if (layout === undefined) return false
  if (e.type === "down") {
    const square = squareAt(layout, s, e.x, e.y)
    const wasKeyed = s.keyed
    s.keyed = false
    s.down = square
    s.again = square >= 0 && s.path.length === 1 && s.path[0] === square
    if (s.again) return wasKeyed
    return press(surface, s, square) || wasKeyed
  }
  if (e.type === "up") {
    const square = squareAt(layout, s, e.x, e.y)
    const { down, again } = s
    s.down = -1
    s.again = false
    if (square < 0 || down < 0) return false
    if (square === down) {
      if (!again) return false
      s.path = []
      return true
    }
    if (s.path[0] !== down) return false
    return press(surface, s, square)
  }
  return false
}

// ---------- The clock ----------

const clocks = new WeakMap<object, () => void>()

function sync(surface: Surface, s: State): void {
  const position = positionOf(surface, s)
  const thinking = layoutOf(s.w, s.h) !== undefined && !s.paused && surface.isWindowFocused && isEngineTurn(position, s, outcomeOf(position))
  const running = clocks.get(surface)
  if (thinking && running === undefined) clocks.set(surface, surface.every(TICK_MS, () => engineTick(surface)))
  if (!thinking && running !== undefined) {
    running()
    clocks.delete(surface)
  }
}

function engineTick(surface: Surface): void {
  const s = surface.state
  if (s === undefined || s.paused || !surface.isWindowFocused) return
  const position = positionOf(surface, s)
  if (!isEngineTurn(position, s, outcomeOf(position))) return
  const key = jobKey(surface, s)
  let job = jobs.get(surface)
  if (job === undefined || job.key !== key) {
    job = newJob(position, s.level, gameSeed(s), key)
    jobs.set(surface, job)
  }
  job.level = s.level
  if (!advance(job)) return
  const path = chosen(job)?.path ?? []
  jobs.delete(surface)
  act(surface, st => {
    if (jobKey(surface, st) !== key) return false
    const leap = positionOf(surface, st)
      .moves()
      .find(each => samePath(each.path, path))
    if (leap === undefined) return false
    play(st, leap)
    return true
  })
}

// ---------- The module ----------

type Props = { ask: number; size: [number, number]; dark: boolean; start?: Start; seed?: number }

function propsOf(props: JsonValue): Props {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as Record<string, unknown>) : {}
  const size = Array.isArray(p.size) ? p.size : []
  const start = startOf(p.start)
  return {
    ask: typeof p.ask === "number" ? p.ask : 0,
    size: [Number(size[0] ?? 0) || 72, Number(size[1] ?? 0) || 24],
    dark: p.dark !== false,
    ...(start === undefined ? {} : { start }),
    ...(typeof p.seed === "number" ? { seed: p.seed } : {}),
  }
}

function regionOf(props: Props, surface: Surface): [number, number] {
  const w = surface.columns > 0 ? surface.columns : props.size[0]
  const h = surface.rows > 0 ? surface.rows : props.size[1]
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

const looks = { light: lookOf(false), dark: lookOf(true) }

const Checkers: ClientModule<JsonValue, State> = (raw, surface) => {
  onDesktop(surface, raw)
  const props = propsOf(raw)
  const [w, h] = regionOf(props, surface)
  const look = props.dark ? looks.dark : looks.light
  let s = surface.state
  if (s === undefined) {
    s = { ask: props.ask, game: 0, w, h, start: START_BOARD, first: BLACK, red: "", black: "", before: [], moves: [], texts: [], you: BLACK, level: 3, flip: false, cursor: 45, keyed: false, path: [], down: -1, again: false, paused: false, seed: props.seed ?? freshSeed(), n: 0 }
    begin(s, props.start)
    surface.onKey(e => act(surface, st => onKey(surface, st, e)))
    surface.onPointer(e => act(surface, st => onPointer(surface, st, e)))
    surface.setState(s)
  } else if (props.ask !== s.ask || w !== s.w || h !== s.h) {
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    next.w = w
    next.h = h
    if (props.ask !== next.ask) {
      next.ask = props.ask
      begin(next, props.start)
    }
    next.n++
    s = next
    surface.setState(s)
  }
  sync(surface, s)
  return draw(surface, s, look)
}

// What a pane too small to play in says: the words wrapped to its width, or
// "Too small" when they would not fit its rows; never a word cut in two.
function smallNote(text: string, w: number, h: number): string[] {
  for (const said of [text, "Too small"]) {
    const lines: string[] = []
    let line = ""
    for (const word of said.split(" ")) {
      const next = line === "" ? word : `${line} ${word}`
      if (next.length <= w) line = next
      else {
        if (line !== "") lines.push(line)
        line = word
      }
    }
    if (line !== "") lines.push(line)
    if (lines.length <= h && lines.every(each => each.length <= w)) return lines
  }
  return []
}

export default Checkers
