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

// The classic duels and two mind games from the person's own games site,
// Zuzu, played against Zuzu's own bots in the
// play pane, on the Game Night table's colours, light or dark with the window.
// The rules and bots are copied here because a surface module takes no
// runtime imports; each section names the file it came from.
//
// Four in a Row, Dots and Boxes, Reversi and Ultimate Tic-Tac-Toe at Easy,
// Medium or Hard ("l" changes it), first move alternating between games.
// Liar's Die (one hidden die, one claim, believe it or call it) and Greed
// (choose how many dice to roll; any 1 scores nothing; first to 60), whose
// bots play the equilibrium and the exact race table.
//
// Drawn in text cells: a top row (the game, the level, the record), the
// board, a status line and a hint row of keys. A clock runs only while the
// bot is to move.

type GameId = "four-in-a-row" | "dots-and-boxes" | "reversi" | "ultimate-tic-tac-toe" | "liars-die" | "greed"
const GAMES: readonly GameId[] = ["four-in-a-row", "dots-and-boxes", "reversi", "ultimate-tic-tac-toe", "liars-die", "greed"]
const TITLES: Record<GameId, string> = {
  "four-in-a-row": "Four in a Row",
  "dots-and-boxes": "Dots and Boxes",
  reversi: "Reversi",
  "ultimate-tic-tac-toe": "Ultimate Tic-Tac-Toe",
  "liars-die": "Liar's Die",
  greed: "Greed",
}
export type Level = "easy" | "medium" | "hard"
const LEVELS: readonly Level[] = ["easy", "medium", "hard"]
const LEVEL_NAMES: Record<Level, string> = { easy: "Easy", medium: "Medium", hard: "Hard" }

export const MIN_COLUMNS = 48
export const MIN_ROWS = 20
const MAX_COLUMNS = 120
const MAX_ROWS = 40

const fill = <T>(count: number, value: T): T[] => new Array<T>(count).fill(value)
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0)
const at = (list: readonly number[], index: number): number => list[index] ?? 0
const flag = (list: readonly boolean[], index: number): boolean => list[index] ?? false
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const grouped = (value: number) => Math.round(value).toLocaleString("en-US")

// ---------- Randomness (Zuzu's web/platform/rng.mjs) ----------

export type Rng = { next: () => number; int: (count: number) => number; pick: <T>(items: readonly T[]) => T; shuffle: <T>(items: readonly T[]) => T[] }

export function hashSeed(...parts: string[]): number {
  let hash = 2166136261
  for (const character of parts.join("|")) {
    hash ^= character.codePointAt(0) ?? 0
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

// Zuzu's makeRng, over a holder whose seed it advances, so a game's state
// carries its own randomness and a test can replay it.
function rngOver(holder: { seed: number }): Rng {
  const next = () => {
    holder.seed = (holder.seed + 0x6d2b79f5) >>> 0
    let mixed = holder.seed
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
  const int = (count: number) => Math.floor(next() * count)
  const pick = <T>(items: readonly T[]): T => items[int(items.length)] as T
  const shuffle = <T>(items: readonly T[]): T[] => {
    const copy = items.slice()
    for (let index = copy.length - 1; index > 0; index--) {
      const other = int(index + 1)
      const swap = copy[index] as T
      copy[index] = copy[other] as T
      copy[other] = swap
    }
    return copy
  }
  return { next, int, pick, shuffle }
}

export const makeRng = (seed: number): Rng => rngOver({ seed: seed >>> 0 })

// ---------- Drawing in cells ----------

type Canvas = { w: number; h: number; ch: string[]; fg: string[]; bg: string[]; bold: boolean[] }

function canvas(w: number, h: number, bg: string): Canvas {
  const size = w * h
  return { w, h, ch: fill(size, " "), fg: fill(size, ""), bg: fill(size, bg), bold: fill(size, false) }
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
  let k = 0
  for (const ch of text) put(c, x + k++, y, ch, fg, bg, bold)
}

const widthOf = (text: string) => [...text].length

function center(c: Canvas, cx: number, y: number, text: string, fg: string, bg?: string, bold?: boolean): void {
  write(c, Math.round(cx - widthOf(text) / 2), y, text, fg, bg, bold)
}

function fillRect(c: Canvas, x: number, y: number, w: number, h: number, bg: string): void {
  for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) put(c, col, row, " ", "", bg, false)
}

// ---------- The desktop's cells (hooks/play/puzzles.ts) ----------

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

const shade = (color: string, index: number) => parseInt(color.slice(index, index + 2), 16)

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
    const rowStart = y * c.w
    let isSplit = false
    let hasGlyph = false
    const counts = new Map<string, number>()
    for (let x = 0; x < c.w; x++) {
      const i = rowStart + x
      if (!isPixel(c.ch[i] ?? " ")) hasGlyph = true
      const up = upperOf(i)
      const down = lowerOf(i)
      if (up !== down) isSplit = true
      counts.set(up, (counts.get(up) ?? 0) + 1)
      counts.set(down, (counts.get(down) ?? 0) + 1)
    }
    let common = ground
    let most = -1
    for (const [color, count] of counts) {
      if (count > most) {
        most = count
        common = color
      }
    }
    const colorAt = (x: number) => {
      const i = rowStart + x
      if (!isPixel(c.ch[i] ?? " ")) return groundOf(i)
      const up = upperOf(i)
      return up === common ? lowerOf(i) : up
    }
    const cells = (from: number, to: number, color: string): RenderElement => {
      size += 76
      nodes++
      const spans: { text: string; ink: string; bold: boolean }[] = []
      let any = false
      for (let x = from; x < to; x++) {
        const i = rowStart + x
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
      rows.push(Box({ flexDirection: "column", height: 1, children: [halfRow(0, c.w, x => upperOf(rowStart + x)), halfRow(0, c.w, x => lowerOf(rowStart + x))] }))
    } else if (isSplit && step.halves) {
      const kinds: boolean[] = []
      for (let x = 0; x < c.w; x++) kinds.push(!isPixel(c.ch[rowStart + x] ?? " "))
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < c.w; k++) {
          const x = pass === 0 ? k : c.w - 1 - k
          const near = x + (pass === 0 ? -1 : 1)
          const i = rowStart + x
          if (kinds[x] || near < 0 || near >= c.w || !kinds[near]) continue
          if (upperOf(i) === lowerOf(i) && upperOf(i) === groundOf(rowStart + near)) kinds[x] = true
        }
      }
      const parts: RenderElement[] = []
      let start = 0
      for (let x = 1; x <= c.w; x++) {
        if (x < c.w && kinds[x] === kinds[start]) continue
        if (kinds[start]) parts.push(...runs(start, x, k => groundOf(rowStart + k), cells))
        else {
          size += 86
          nodes++
          parts.push(Box({ flexDirection: "column", width: x - start, height: 1, children: [halfRow(start, x, k => upperOf(rowStart + k)), halfRow(start, x, k => lowerOf(rowStart + k))] }))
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


// ---------- The bots' clock (Zuzu's bot-level/level.mjs) ----------

// A search stops at its time budget in play. Tests pass maxNodes instead, so a bot's strength is the same on a
// busy machine as on an idle one.
type Clock = { nodes: number; deadline: number; maxNodes: number }
const nowMs = () => Date.now()
function searchClock(budgetMs: number, maxNodes: number): Clock {
  return maxNodes ? { nodes: 0, deadline: Infinity, maxNodes } : { nodes: 0, deadline: nowMs() + budgetMs, maxNodes: Infinity }
}
const expired = (clock: Clock) => clock.nodes >= clock.maxNodes || nowMs() > clock.deadline
export type BotOptions = { level?: Level; budgetMs?: number; maxNodes?: number }

// ---------- Four in a Row (Zuzu's four-in-a-row/game.mjs) ----------

const FIAR_COLUMNS = 7
const FIAR_ROWS = 6
export type Fiar = { cells: number[]; next: number; last: number; winner: number; line: number[] }
export const newFiar = (): Fiar => ({ cells: fill(FIAR_COLUMNS * FIAR_ROWS, -1), next: 0, last: -1, winner: -1, line: [] })

const fiarAt = (cells: ArrayLike<number>, column: number, row: number) => cells[row * FIAR_COLUMNS + column] ?? -1

export function dropRow(cells: readonly number[], column: number): number {
  for (let row = FIAR_ROWS - 1; row >= 0; row--) if (fiarAt(cells, column, row) === -1) return row
  return -1
}

function lineThrough(cells: readonly number[], column: number, row: number): number[] | null {
  const seat = fiarAt(cells, column, row)
  for (const [stepColumn, stepRow] of [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1],
  ] as const) {
    const line: [number, number][] = [[column, row]]
    for (const direction of [1, -1]) {
      let nextColumn = column + stepColumn * direction
      let nextRow = row + stepRow * direction
      while (nextColumn >= 0 && nextColumn < FIAR_COLUMNS && nextRow >= 0 && nextRow < FIAR_ROWS && fiarAt(cells, nextColumn, nextRow) === seat) {
        line.push([nextColumn, nextRow])
        nextColumn += stepColumn * direction
        nextRow += stepRow * direction
      }
    }
    if (line.length >= 4) return line.map(([lineColumn, lineRow]) => lineRow * FIAR_COLUMNS + lineColumn)
  }
  return null
}

export function playInto(state: Fiar, seat: number, column: number): Fiar {
  const row = dropRow(state.cells, column)
  const cells = state.cells.slice()
  cells[row * FIAR_COLUMNS + column] = seat
  const line = lineThrough(cells, column, row)
  const full = cells.every(cell => cell !== -1)
  return { cells, next: 1 - seat, last: row * FIAR_COLUMNS + column, winner: line ? seat : full ? -2 : -1, line: line ?? [] }
}

export const legalFiar = (state: Fiar, seat: number, column: number) =>
  state.winner === -1 && seat === state.next && Number.isInteger(column) && column >= 0 && column < FIAR_COLUMNS && dropRow(state.cells, column) !== -1

// Easy misses things on purpose, Medium is a short exhaustive search that only sees forced wins, and Hard
// searches as deep as its time allows with a positional evaluation.

function legalColumns(state: Fiar): number[] {
  return Array.from({ length: FIAR_COLUMNS }, (_, column) => column).filter(column => dropRow(state.cells, column) !== -1)
}

function fiarNegamax(state: Fiar, depth: number): number {
  if (state.winner === -2) return 0
  if (state.winner >= 0) return -(1000 + depth)
  if (depth === 0) return 0
  let best = -Infinity
  for (const column of legalColumns(state)) best = Math.max(best, -fiarNegamax(playInto(state, state.next, column), depth - 1))
  return best
}

function shortSearch(state: Fiar, seat: number, rng: Rng, depth: number): number {
  let best = -Infinity
  let choices: number[] = []
  for (const column of legalColumns(state)) {
    const value = -fiarNegamax(playInto(state, seat, column), depth) - Math.abs(column - 3) * 0.5
    if (value > best + 1e-9) {
      best = value
      choices = [column]
    } else if (Math.abs(value - best) < 1e-9) choices.push(column)
  }
  return rng.pick(choices)
}

const winningColumns = (state: Fiar, seat: number) => legalColumns(state).filter(column => playInto(state, seat, column).winner === seat)

function fiarEasy(state: Fiar, seat: number, rng: Rng): number {
  const wins = winningColumns(state, seat)
  if (wins.length && rng.next() < 0.9) return rng.pick(wins)
  const blocks = winningColumns(state, 1 - seat)
  if (blocks.length && rng.next() < 0.5) return rng.pick(blocks)
  if (rng.next() < 0.35) return rng.pick(legalColumns(state))
  return shortSearch(state, seat, rng, 1)
}

// Hard works on one mutable board: cells by row * columns + column, row 0 at the top, and the next free row
// of each column, so a move and its undo cost two writes.
const WINDOWS: number[][] = []
for (let row = 0; row < FIAR_ROWS; row++) {
  for (let column = 0; column < FIAR_COLUMNS; column++) {
    for (const [stepColumn, stepRow] of [
      [1, 0],
      [0, 1],
      [1, 1],
      [1, -1],
    ] as const) {
      const endColumn = column + stepColumn * 3
      const endRow = row + stepRow * 3
      if (endColumn < 0 || endColumn >= FIAR_COLUMNS || endRow < 0 || endRow >= FIAR_ROWS) continue
      WINDOWS.push([0, 1, 2, 3].map(step => (row + stepRow * step) * FIAR_COLUMNS + column + stepColumn * step))
    }
  }
}
const SEARCH_ORDER = [3, 2, 4, 1, 5, 0, 6]
const WIN_SCORE = 1_000_000
// Zobrist keys, a 32-bit and a 21-bit half per disc, so a position's key is one exact integer for the table.
const fiarZobristRng = (() => {
  let value = 0x9e3779b9
  return () => {
    value = (Math.imul(value ^ (value >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0
    return value
  }
})()
const FIAR_HIGH = Array.from({ length: 2 * FIAR_COLUMNS * FIAR_ROWS }, () => fiarZobristRng())
const FIAR_LOW = Array.from({ length: 2 * FIAR_COLUMNS * FIAR_ROWS }, () => fiarZobristRng() & 0x1fffff)
const EXACT = 0
const LOWER = 1
const UPPER = 2

type FiarBoard = { cells: Int8Array; free: number[]; high: number; low: number }
type Entry = { depth: number; value: number; flag: number; move: number }
type FiarClock = Clock & { killers: number[]; table: Map<number, Entry> }

function winsAt(cells: Int8Array, column: number, row: number, seat: number): boolean {
  for (const [stepColumn, stepRow] of [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1],
  ] as const) {
    let count = 1
    for (const direction of [1, -1]) {
      let nextColumn = column + stepColumn * direction
      let nextRow = row + stepRow * direction
      while (nextColumn >= 0 && nextColumn < FIAR_COLUMNS && nextRow >= 0 && nextRow < FIAR_ROWS && cells[nextRow * FIAR_COLUMNS + nextColumn] === seat) {
        count += 1
        nextColumn += stepColumn * direction
        nextRow += stepRow * direction
      }
    }
    if (count >= 4) return true
  }
  return false
}

// Three in a window with the fourth empty is a threat. Seat 0 moves first, so its threats on odd rows
// counted from the bottom tend to come true at the end, and seat 1's on even rows.
function fiarEvaluate(board: FiarBoard, seat: number): number {
  const { cells, free } = board
  let total = 0
  for (const window of WINDOWS) {
    const counts = [0, 0]
    let empty = -1
    for (const index of window) {
      const value = cells[index] ?? -1
      if (value === -1) empty = index
      else counts[value] = at(counts, value) + 1
    }
    for (const owner of [0, 1]) {
      if (at(counts, 1 - owner)) continue
      const mine = at(counts, owner)
      let value = mine === 2 ? 4 : mine === 3 ? 24 : 0
      if (mine === 3) {
        const row = Math.floor(empty / FIAR_COLUMNS)
        const column = empty % FIAR_COLUMNS
        if (row < at(free, column)) {
          const fromBottom = FIAR_ROWS - row
          if ((owner === 0) === (fromBottom % 2 === 1)) value += 30
        }
      }
      total += owner === seat ? value : -value
    }
  }
  for (let row = 0; row < FIAR_ROWS; row++) {
    const value = cells[row * FIAR_COLUMNS + 3] ?? -1
    if (value !== -1) total += value === seat ? 6 : -6
  }
  return total
}

function fiarPlace(board: FiarBoard, seat: number, column: number, row: number): void {
  const index = row * FIAR_COLUMNS + column
  board.cells[index] = seat
  board.free[column] = row - 1
  board.high ^= at(FIAR_HIGH, seat * 42 + index)
  board.low ^= at(FIAR_LOW, seat * 42 + index)
}

function fiarUnplace(board: FiarBoard, seat: number, column: number, row: number): void {
  const index = row * FIAR_COLUMNS + column
  board.cells[index] = -1
  board.free[column] = row
  board.high ^= at(FIAR_HIGH, seat * 42 + index)
  board.low ^= at(FIAR_LOW, seat * 42 + index)
}

function fiarHardSearch(board: FiarBoard, seat: number, depth: number, alpha: number, beta: number, ply: number, clock: FiarClock): number {
  const { cells, free } = board
  if ((++clock.nodes & 511) === 0 && expired(clock)) throw clock
  let any = false
  for (const column of SEARCH_ORDER) {
    const row = at(free, column)
    if (row < 0) continue
    any = true
    if (winsAt(cells, column, row, seat)) return WIN_SCORE - ply
  }
  if (!any) return 0
  if (depth <= 0) return fiarEvaluate(board, seat)
  // A column the opponent wins in must be blocked; two of them lose.
  const forced: number[] = []
  for (const column of SEARCH_ORDER) {
    const row = at(free, column)
    if (row >= 0 && winsAt(cells, column, row, 1 - seat)) forced.push(column)
  }
  if (forced.length > 1) return -(WIN_SCORE - ply - 1)
  const key = (board.high >>> 0) * 2097152 + board.low + seat
  const entry = clock.table.get(key)
  let hinted = -1
  if (entry) {
    hinted = entry.move
    if (entry.depth >= depth) {
      if (entry.flag === EXACT) return entry.value
      if (entry.flag === LOWER && entry.value >= beta) return entry.value
      if (entry.flag === UPPER && entry.value <= alpha) return entry.value
    }
  }
  const originalAlpha = alpha
  const candidates = forced.length ? forced : orderedColumns(board, hinted >= 0 ? hinted : clock.killers[ply])
  let best = -Infinity
  let bestColumn = -1
  for (const column of candidates) {
    const row = at(free, column)
    if (row < 0) continue
    fiarPlace(board, seat, column, row)
    let value: number
    // Never play under the opponent's winning square.
    if (row > 0 && !forced.length && winsAt(cells, column, row - 1, 1 - seat)) value = -(WIN_SCORE - ply - 2)
    else value = -fiarHardSearch(board, 1 - seat, depth - 1, -beta, -alpha, ply + 1, clock)
    fiarUnplace(board, seat, column, row)
    if (value > best) {
      best = value
      bestColumn = column
    }
    if (best > alpha) alpha = best
    if (alpha >= beta) {
      clock.killers[ply] = column
      break
    }
  }
  if (best === -Infinity) return 0
  const flagged = best <= originalAlpha ? UPPER : best >= beta ? LOWER : EXACT
  if (clock.table.size > 400_000) clock.table.clear()
  clock.table.set(key, { depth, value: best, flag: flagged, move: bestColumn })
  return best
}

function orderedColumns(board: FiarBoard, killer: number | undefined): number[] {
  if (killer === undefined || at(board.free, killer) < 0) return SEARCH_ORDER
  return [killer, ...SEARCH_ORDER.filter(column => column !== killer)]
}

function fiarHard(state: Fiar, seat: number, rng: Rng, budgetMs: number, maxNodes: number): number {
  const board: FiarBoard = { cells: Int8Array.from(state.cells), free: Array.from({ length: FIAR_COLUMNS }, (_, column) => dropRow(state.cells, column)), high: 0, low: 0 }
  state.cells.forEach((cell, index) => {
    if (cell === -1) return
    board.high ^= at(FIAR_HIGH, cell * 42 + index)
    board.low ^= at(FIAR_LOW, cell * 42 + index)
  })
  const legal = legalColumns(state)
  if (legal.length === 1) return at(legal, 0)
  const clock: FiarClock = { ...searchClock(budgetMs, maxNodes), killers: [], table: new Map() }
  // A little noise at the root so equal moves vary between games.
  const noise = new Map(legal.map(column => [column, rng.next() * 3]))
  let ordered = SEARCH_ORDER.filter(column => legal.includes(column))
  let chosen = at(ordered, 0)
  const empties = state.cells.filter(cell => cell === -1).length
  for (let depth = 1; depth <= empties; depth++) {
    try {
      const scored: [number, number][] = []
      let alpha = -Infinity
      for (const column of ordered) {
        const row = at(board.free, column)
        fiarPlace(board, seat, column, row)
        let value: number
        try {
          value = winsAt(board.cells, column, row, seat) ? WIN_SCORE : -fiarHardSearch(board, 1 - seat, depth - 1, -Infinity, -alpha + 4, 1, clock)
        } finally {
          fiarUnplace(board, seat, column, row)
        }
        if (Math.abs(value) < WIN_SCORE / 2) value += noise.get(column) ?? 0
        scored.push([column, value])
        if (value > alpha) alpha = value
      }
      scored.sort((first, second) => second[1] - first[1])
      ordered = scored.map(([column]) => column)
      chosen = at(ordered, 0)
      if (Math.abs(scored[0]?.[1] ?? 0) >= WIN_SCORE / 2) break
    } catch (error) {
      if (error !== clock) throw error
      break
    }
  }
  return chosen
}

export function fiarMove(state: Fiar, seat: number, rng: Rng, { level = "medium", budgetMs = 300, maxNodes = 0 }: BotOptions = {}): number {
  if (level === "easy") return fiarEasy(state, seat, rng)
  if (level === "hard") return fiarHard(state, seat, rng, budgetMs, maxNodes)
  return shortSearch(state, seat, rng, 4)
}

// ---------- Dots and Boxes (Zuzu's dots-and-boxes/game.mjs) ----------

// On a 5x5 grid of dots (4x4 boxes). Edges are numbered 0-19 for the horizontal ones (row by row, 4 per row of
// dots) and 20-39 for the vertical ones (row by row, 5 per row of boxes). A move is one edge number.
const DOTS_SIZE = 4
const HORIZONTAL_COUNT = (DOTS_SIZE + 1) * DOTS_SIZE
export const EDGE_COUNT = HORIZONTAL_COUNT * 2
const BOX_COUNT = DOTS_SIZE * DOTS_SIZE
export type Dots = { edges: number[]; boxes: number[]; scores: number[]; next: number; last: number }
export const newDots = (): Dots => ({ edges: fill(EDGE_COUNT, -1), boxes: fill(BOX_COUNT, -1), scores: [0, 0], next: 0, last: -1 })

const horizontal = (row: number, column: number) => row * DOTS_SIZE + column
const vertical = (row: number, column: number) => HORIZONTAL_COUNT + row * (DOTS_SIZE + 1) + column

function edgesOfBox(box: number): number[] {
  const row = Math.floor(box / DOTS_SIZE)
  const column = box % DOTS_SIZE
  return [horizontal(row, column), horizontal(row + 1, column), vertical(row, column), vertical(row, column + 1)]
}

function boxesOfEdge(edge: number): number[] {
  if (edge < HORIZONTAL_COUNT) {
    const row = Math.floor(edge / DOTS_SIZE)
    const column = edge % DOTS_SIZE
    return [row - 1, row].filter(boxRow => boxRow >= 0 && boxRow < DOTS_SIZE).map(boxRow => boxRow * DOTS_SIZE + column)
  }
  const offset = edge - HORIZONTAL_COUNT
  const row = Math.floor(offset / (DOTS_SIZE + 1))
  const column = offset % (DOTS_SIZE + 1)
  return [column - 1, column].filter(boxColumn => boxColumn >= 0 && boxColumn < DOTS_SIZE).map(boxColumn => row * DOTS_SIZE + boxColumn)
}

const sidesDrawn = (edges: readonly number[], box: number) => edgesOfBox(box).filter(edge => at(edges, edge) !== -1).length
const openEdges = (state: Dots) => state.edges.map((owner, edge) => (owner === -1 ? edge : -1)).filter(edge => edge !== -1)

export function drawEdge(state: Dots, seat: number, edge: number): Dots {
  const edges = state.edges.slice()
  edges[edge] = seat
  const boxes = state.boxes.slice()
  const scores = state.scores.slice()
  let completed = 0
  for (const box of boxesOfEdge(edge)) {
    if (sidesDrawn(edges, box) === 4) {
      boxes[box] = seat
      scores[seat] = at(scores, seat) + 1
      completed += 1
    }
  }
  return { edges, boxes, scores, next: completed ? seat : 1 - seat, last: edge }
}

export const dotsOver = (state: Dots) => at(state.scores, 0) + at(state.scores, 1) === BOX_COUNT
export const legalDots = (state: Dots, seat: number, edge: number) => !dotsOver(state) && seat === state.next && Number.isInteger(edge) && edge >= 0 && edge < EDGE_COUNT && at(state.edges, edge) === -1

const completes = (state: Dots, edge: number) => boxesOfEdge(edge).some(box => sidesDrawn(state.edges, box) === 3)
const isSafe = (state: Dots, edge: number) => boxesOfEdge(edge).every(box => sidesDrawn(state.edges, box) < 2)

// How many boxes the opponent collects in a row after `seat` draws `edge` and hands over the turn.
function boxesGivenAway(state: Dots, seat: number, edge: number): number {
  let current = drawEdge(state, seat, edge)
  const opponent = 1 - seat
  const before = at(current.scores, opponent)
  for (;;) {
    const taking = openEdges(current).find(each => completes(current, each))
    if (taking === undefined) break
    current = drawEdge(current, opponent, taking)
  }
  return at(current.scores, opponent) - before
}

function chooseEdge(state: Dots, seat: number, rng: Rng): number {
  const open = openEdges(state)
  const taking = open.filter(edge => completes(state, edge))
  if (taking.length) return rng.pick(taking)
  const safe = open.filter(edge => isSafe(state, edge))
  if (safe.length) return rng.pick(safe)
  let fewest = Infinity
  let choices: number[] = []
  for (const edge of open) {
    const given = boxesGivenAway(state, seat, edge)
    if (given < fewest) {
      fewest = given
      choices = [edge]
    } else if (given === fewest) choices.push(edge)
  }
  return rng.pick(choices)
}

// Easy grabs most boxes it sees and otherwise plays loosely. Medium is chooseEdge above: it takes every box and
// avoids handing any over, but never plans the endgame. Hard plays the endgame exactly: once every move gives
// something away, the board is chains and loops, and it opens them in the best order and declines the last two
// boxes of a chain (four of a loop) when keeping control is worth more. Before that, it searches the remaining
// safe moves to be the one who is not forced to open the first long chain.

function easyEdge(state: Dots, seat: number, rng: Rng): number {
  const open = openEdges(state)
  const taking = open.filter(edge => completes(state, edge))
  if (taking.length && rng.next() < 0.8) return rng.pick(taking)
  const safe = open.filter(edge => isSafe(state, edge) && !completes(state, edge))
  if (safe.length && rng.next() < 0.75) return rng.pick(safe)
  if (!safe.length && rng.next() < 0.5) return chooseEdge(state, seat, rng)
  return rng.pick(open)
}

const keyOf = (state: Dots) => state.edges.map(owner => (owner === -1 ? "0" : "1")).join("")

// Takes every box on offer for the side to move. Returns the boxes taken and the position after.
function takeAll(state: Dots): { count: number; state: Dots } {
  const mover = state.next
  let current = state
  for (;;) {
    const taking = openEdges(current).find(edge => completes(current, edge))
    if (taking === undefined) return { count: at(current.scores, mover) - at(state.scores, mover), state: current }
    current = drawEdge(current, mover, taking)
  }
}

type Part = { loop: boolean; length: number; opening: number }

// Chains and loops of the position, which must have no safe move and no box on offer. A box with two or more
// open sides left (a junction) is treated like the edge of the board; then the answer is close, not exact.
function components(state: Dots): { parts: Part[]; inexact: boolean } {
  const incomplete = (box: number) => at(state.boxes, box) === -1
  const junction = (box: number) => sidesDrawn(state.edges, box) < 2
  const seen = new Set<number>()
  const parts: Part[] = []
  let inexact = false
  for (let box = 0; box < BOX_COUNT; box++) {
    if (incomplete(box) && junction(box)) inexact = true
    if (!incomplete(box) || junction(box) || seen.has(box)) continue
    const boxes: number[] = []
    const stack = [box]
    const edges = new Set<number>()
    seen.add(box)
    while (stack.length) {
      const current = stack.pop() ?? 0
      boxes.push(current)
      for (const edge of edgesOfBox(current)) {
        if (at(state.edges, edge) !== -1) continue
        edges.add(edge)
        for (const other of boxesOfEdge(edge)) {
          if (other === current || !incomplete(other) || junction(other) || seen.has(other)) continue
          seen.add(other)
          stack.push(other)
        }
      }
    }
    const inner = (edge: number) => boxesOfEdge(edge).filter(other => boxes.includes(other)).length === 2
    const ends = [...edges].filter(edge => !inner(edge))
    const loop = ends.length === 0
    const length = boxes.length
    // The move that opens it: the middle of a two-box chain hands both boxes over in a way that can't be
    // declined, an end edge of a longer chain, any edge of a loop.
    let opening: number
    if (loop) opening = [...edges][0] ?? 0
    else if (length === 2) opening = [...edges].find(inner) ?? 0
    else opening = ends[0] ?? 0
    parts.push({ loop, length, opening })
  }
  return { parts, inexact }
}

const endgameMemo = new Map<string, number>()

// Net boxes for the side that has to open one of these components, with best play by both sides.
function endgameValue(list: readonly Part[]): number {
  if (!list.length) return 0
  const key = list
    .map(part => (part.loop ? "l" : "c") + part.length)
    .sort()
    .join(",")
  const known = endgameMemo.get(key)
  if (known !== undefined) return known
  let best = -Infinity
  const tried = new Set<string>()
  list.forEach((part, index) => {
    const kind = (part.loop ? "l" : "c") + part.length
    if (tried.has(kind)) return
    tried.add(kind)
    const value = -openingCost(
      part,
      list.filter((_, other) => other !== index),
    )
    if (value > best) best = value
  })
  endgameMemo.set(key, best)
  return best
}

// What the opponent nets when this part is opened: take it all and move next, or decline the last two (four
// for a loop) and make the opener move again.
function openingCost(part: Part, rest: readonly Part[]): number {
  const after = endgameValue(rest)
  const { length } = part
  if (part.loop) return Math.max(length + after, length - 8 - after)
  if (length <= 2) return length + after
  return Math.max(length + after, length - 4 - after)
}

const safeEdges = (state: Dots) => openEdges(state).filter(edge => isSafe(state, edge))
type Search = Clock & { memo: Map<string, number>; exact: boolean }

// Net boxes from here on for the side to move, in a position with no box on offer.
function moverValue(state: Dots, search: Search): number {
  const key = keyOf(state)
  const known = search.memo.get(key)
  if (known !== undefined) return known
  if ((++search.nodes & 63) === 0 && expired(search)) throw search
  const safe = safeEdges(state)
  let value: number
  if (!safe.length) {
    const list = components(state)
    value = list.inexact && search.exact ? exactValue(state, search) : endgameValue(list.parts)
  } else {
    value = -Infinity
    for (const edge of safe) value = Math.max(value, -moverValue(drawEdge(state, state.next, edge), search))
  }
  search.memo.set(key, value)
  return value
}

// Net boxes from here for the side to move once no safe move is left, by searching every line. Used when a
// junction makes the chain count only approximate; by then few lines are left.
function exactValue(state: Dots, search: Search): number {
  const key = "x" + keyOf(state)
  const known = search.memo.get(key)
  if (known !== undefined) return known
  if ((++search.nodes & 63) === 0 && expired(search)) throw search
  const mover = state.next
  const open = openEdges(state)
  let best = open.length ? -Infinity : 0
  const taking = open.filter(edge => completes(state, edge))
  if (taking.length) {
    const all = takeAll(state)
    for (const edge of taking) {
      const next = drawEdge(state, mover, edge)
      best = Math.max(best, at(next.scores, mover) - at(state.scores, mover) + exactValue(next, search))
    }
    for (const edge of open) {
      if (completes(state, edge)) continue
      const given = takeAll(drawEdge(state, mover, edge))
      if (given.count === all.count) best = Math.max(best, -given.count - exactValue(given.state, search))
    }
  } else {
    for (const edge of open) best = Math.max(best, -exactValue(drawEdge(state, mover, edge), search))
  }
  search.memo.set(key, best)
  return best
}

// With boxes on offer: the best net for the side to move, and the edge that gets it.
function capturePlan(state: Dots, search: Search): { edge: number; value: number | null } {
  const mover = state.next
  const all = takeAll(state)
  const open = openEdges(state)
  const taking = open.filter(edge => completes(state, edge))
  if (all.count > 4) return { edge: at(taking, 0), value: null }
  let best: { edge: number; value: number } = { edge: at(taking, 0), value: -Infinity }
  for (const edge of taking) {
    const next = drawEdge(state, mover, edge)
    const gained = at(next.scores, mover) - at(state.scores, mover)
    const value = openEdges(next).some(each => completes(next, each)) ? gained + (capturePlan(next, search).value ?? 0) : gained + moverValue(next, search)
    if (value > best.value) best = { edge, value }
  }
  // Declining: draw a line that gives the opponent exactly the boxes on offer and nothing more.
  for (const edge of open) {
    if (completes(state, edge)) continue
    const next = drawEdge(state, mover, edge)
    const given = takeAll(next)
    if (given.count !== all.count) continue
    const value = -given.count - moverValue(given.state, search)
    if (value > best.value) best = { edge, value }
  }
  return best
}

const isSearch = (error: unknown): error is Search => typeof error === "object" && error !== null && "memo" in error

function hardEdge(state: Dots, seat: number, rng: Rng, budgetMs: number, maxNodes: number): number {
  const started = nowMs()
  try {
    return planEdge(state, seat, rng, { memo: new Map(), ...searchClock(budgetMs * 0.7, Math.round(maxNodes * 0.7)), exact: true })
  } catch (error) {
    if (!isSearch(error)) throw error
  }
  try {
    return planEdge(state, seat, rng, { memo: new Map(), ...searchClock(budgetMs - (nowMs() - started), maxNodes), exact: false })
  } catch (error) {
    if (!isSearch(error)) throw error
    const safe = safeEdges(state)
    return safe.length ? rng.pick(safe) : chooseEdge(state, seat, rng)
  }
}

function planEdge(state: Dots, seat: number, rng: Rng, search: Search): number {
  const open = openEdges(state)
  if (open.some(edge => completes(state, edge))) return capturePlan(state, search).edge
  const safe = safeEdges(state)
  if (safe.length > 18) return rng.pick(safe)
  let best = -Infinity
  let choices: number[] = []
  const consider = (edge: number, value: number) => {
    if (value > best) {
      best = value
      choices = [edge]
    } else if (value === best) choices.push(edge)
  }
  if (safe.length) {
    search.exact = search.exact && safe.length <= 10
    for (const edge of rng.shuffle(safe)) consider(edge, -moverValue(drawEdge(state, seat, edge), search))
    return rng.pick(choices)
  }
  const list = components(state)
  if (list.inexact && search.exact) {
    for (const edge of open) consider(edge, -exactValue(drawEdge(state, seat, edge), search))
    return rng.pick(choices)
  }
  if (!list.parts.length) return chooseEdge(state, seat, rng)
  list.parts.forEach((part, index) =>
    consider(
      part.opening,
      -openingCost(
        part,
        list.parts.filter((_, other) => other !== index),
      ),
    ),
  )
  return rng.pick(choices)
}

export function dotsMove(state: Dots, seat: number, rng: Rng, { level = "medium", budgetMs = 300, maxNodes = 0 }: BotOptions = {}): number {
  if (level === "easy") return easyEdge(state, seat, rng)
  if (level === "hard") return hardEdge(state, seat, rng, budgetMs, maxNodes)
  return chooseEdge(state, seat, rng)
}

// ---------- Reversi (Zuzu's reversi/game.mjs) ----------

// On 8x8. Cells are numbered row * 8 + column from the top left; -1 is empty, 0 is Black, 1 is White.
// Black (seat 0) moves first. A player with no move passes automatically.
const SIDE = 8
const DIRECTIONS = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
] as const
const WEIGHTS = [
  100, -20, 10, 5, 5, 10, -20, 100, -20, -50, -2, -2, -2, -2, -50, -20, 10, -2, 1, 1, 1, 1, -2, 10, 5, -2, 1, 0, 0, 1, -2, 5, 5, -2, 1, 0, 0, 1, -2, 5, 10, -2, 1, 1, 1, 1, -2, 10, -20, -50, -2, -2, -2, -2, -50, -20, 100, -20, 10, 5, 5, 10, -20,
  100,
]
export type Reversi = { cells: number[]; next: number; last: number; flipped: number[]; passed: number; over: boolean }

export function newReversi(): Reversi {
  const cells = fill(SIDE * SIDE, -1)
  cells[27] = 1
  cells[36] = 1
  cells[28] = 0
  cells[35] = 0
  return { cells, next: 0, last: -1, flipped: [], passed: -1, over: false }
}

export function flipsFor(cells: readonly number[], seat: number, index: number): number[] {
  if (at(cells, index) !== -1) return []
  const row = Math.floor(index / SIDE)
  const column = index % SIDE
  const flips: number[] = []
  for (const [stepRow, stepColumn] of DIRECTIONS) {
    const run: number[] = []
    let nextRow = row + stepRow
    let nextColumn = column + stepColumn
    while (nextRow >= 0 && nextRow < SIDE && nextColumn >= 0 && nextColumn < SIDE && at(cells, nextRow * SIDE + nextColumn) === 1 - seat) {
      run.push(nextRow * SIDE + nextColumn)
      nextRow += stepRow
      nextColumn += stepColumn
    }
    if (run.length && nextRow >= 0 && nextRow < SIDE && nextColumn >= 0 && nextColumn < SIDE && at(cells, nextRow * SIDE + nextColumn) === seat) flips.push(...run)
  }
  return flips
}

export function movesFor(cells: readonly number[], seat: number): number[] {
  const moves: number[] = []
  for (let index = 0; index < cells.length; index++) if (at(cells, index) === -1 && flipsFor(cells, seat, index).length) moves.push(index)
  return moves
}

export const countOf = (cells: readonly number[], seat: number) => cells.filter(value => value === seat).length

export function placeDisc(state: Reversi, seat: number, index: number): Reversi {
  const flipped = flipsFor(state.cells, seat, index)
  const cells = state.cells.slice()
  cells[index] = seat
  for (const each of flipped) cells[each] = seat
  const opponent = 1 - seat
  const opponentCanMove = movesFor(cells, opponent).length > 0
  const iCanMove = !opponentCanMove && movesFor(cells, seat).length > 0
  return { cells, next: opponentCanMove ? opponent : seat, last: index, flipped, passed: !opponentCanMove && iCanMove ? opponent : -1, over: !opponentCanMove && !iCanMove }
}

export const legalReversi = (state: Reversi, seat: number, index: number) =>
  !state.over && seat === state.next && Number.isInteger(index) && index >= 0 && index < 64 && flipsFor(state.cells, seat, index).length > 0

function reversiEvaluate(cells: readonly number[], seat: number): number {
  let total = 0
  for (let index = 0; index < cells.length; index++) {
    if (at(cells, index) === seat) total += at(WEIGHTS, index)
    else if (at(cells, index) === 1 - seat) total -= at(WEIGHTS, index)
  }
  return total + 4 * (movesFor(cells, seat).length - movesFor(cells, 1 - seat).length)
}

function withMove(cells: readonly number[], seat: number, move: number): number[] {
  const next = cells.slice()
  next[move] = seat
  for (const each of flipsFor(cells, seat, move)) next[each] = seat
  return next
}

function reversiNegamax(cells: number[], seat: number, depth: number, alpha: number, beta: number, passedBefore: boolean): number {
  const moves = movesFor(cells, seat)
  if (!moves.length) {
    if (passedBefore) return 1000 * (countOf(cells, seat) - countOf(cells, 1 - seat))
    return -reversiNegamax(cells, 1 - seat, depth, -beta, -alpha, true)
  }
  if (depth === 0) return reversiEvaluate(cells, seat)
  let best = -Infinity
  for (const move of moves) {
    const value = -reversiNegamax(withMove(cells, seat, move), 1 - seat, depth - 1, -beta, -alpha, false)
    if (value > best) best = value
    if (best > alpha) alpha = best
    if (alpha >= beta) break
  }
  return best
}

function mediumCell(state: Reversi, seat: number, rng: Rng): number {
  const moves = movesFor(state.cells, seat)
  const empties = countOf(state.cells, -1)
  const depth = empties <= 8 ? empties : 3
  // Corners first makes the alpha-beta cutoffs come early.
  const ordered = moves.slice().sort((first, second) => at(WEIGHTS, second) - at(WEIGHTS, first))
  let best = -Infinity
  let choices: number[] = []
  for (const move of ordered) {
    const value = -reversiNegamax(withMove(state.cells, seat, move), 1 - seat, depth - 1, -Infinity, -best + 1e-9, false)
    if (value > best + 1e-9) {
      best = value
      choices = [move]
    } else if (Math.abs(value - best) < 1e-9) choices.push(move)
  }
  return rng.pick(choices)
}

// Easy grabs a corner most of the time and otherwise plays the greediest-looking square, or any square.
function easyCell(state: Reversi, seat: number, rng: Rng): number {
  const moves = movesFor(state.cells, seat)
  const corners = moves.filter(move => at(WEIGHTS, move) === 100)
  if (corners.length && rng.next() < 0.75) return rng.pick(corners)
  if (rng.next() < 0.35) return rng.pick(moves)
  let best = -Infinity
  let choices: number[] = []
  for (const move of moves) {
    const value = flipsFor(state.cells, seat, move).length + at(WEIGHTS, move) / 25
    if (value > best) {
      best = value
      choices = [move]
    } else if (value === best) choices.push(move)
  }
  return rng.pick(choices)
}

// Hard: iterative deepening under a time budget, exact in the endgame.
const CORNER_OF: Record<number, number> = { 1: 0, 8: 0, 9: 0, 6: 7, 15: 7, 14: 7, 48: 56, 57: 56, 49: 56, 55: 63, 62: 63, 54: 63 }
const EDGE_RUNS = [
  [0, 1],
  [0, 8],
  [7, -1],
  [7, 8],
  [56, 1],
  [56, -8],
  [63, -1],
  [63, -8],
] as const
const NEIGHBOURS = Array.from({ length: 64 }, (_, index) =>
  DIRECTIONS.map(([stepRow, stepColumn]) => [Math.floor(index / 8) + stepRow, (index % 8) + stepColumn] as const)
    .filter(([row, column]) => row >= 0 && row < 8 && column >= 0 && column < 8)
    .map(([row, column]) => row * 8 + column),
)

// Discs that can never flip, approximately: unbroken runs along an edge starting from an owned corner.
function edgeStable(cells: readonly number[], seat: number): number {
  const stable = new Set<number>()
  for (const [corner, step] of EDGE_RUNS) {
    if (at(cells, corner) !== seat) continue
    for (let index = corner, taken = 0; taken < 8 && at(cells, index) === seat; index += step, taken++) stable.add(index)
  }
  return stable.size
}

function evaluateHard(cells: readonly number[], seat: number): number {
  const opponent = 1 - seat
  let position = 0
  let frontier = 0
  let empties = 0
  let discs = 0
  for (let index = 0; index < 64; index++) {
    const value = at(cells, index)
    if (value === -1) {
      empties += 1
      continue
    }
    const sign = value === seat ? 1 : -1
    discs += sign
    // An X or C square is only dangerous while its corner is open.
    const corner = CORNER_OF[index]
    const weight = corner !== undefined && at(cells, corner) !== -1 ? 4 : at(WEIGHTS, index)
    position += sign * weight
    if ((NEIGHBOURS[index] ?? []).some(each => at(cells, each) === -1)) frontier += sign
  }
  const mine = movesFor(cells, seat).length
  const theirs = movesFor(cells, opponent).length
  const mobility = mine + theirs ? (100 * (mine - theirs)) / (mine + theirs + 2) : 0
  const stability = edgeStable(cells, seat) - edgeStable(cells, opponent)
  return position + 1.2 * mobility - 6 * frontier + 18 * stability + (empties < 12 ? 4 * discs : 0)
}

const OUT_OF_TIME = { timeout: true }

function finalScore(cells: readonly number[], seat: number): number {
  const difference = countOf(cells, seat) - countOf(cells, 1 - seat)
  return (difference > 0 ? 100000 : difference < 0 ? -100000 : 0) + difference * 100
}

function reversiHardSearch(cells: number[], seat: number, depth: number, alpha: number, beta: number, passedBefore: boolean, clock: Clock): number {
  if ((clock.nodes += 1) % 256 === 0 && expired(clock)) throw OUT_OF_TIME
  const moves = movesFor(cells, seat)
  if (!moves.length) {
    if (passedBefore) return finalScore(cells, seat)
    return -reversiHardSearch(cells, 1 - seat, depth, -beta, -alpha, true, clock)
  }
  if (depth <= 0) return evaluateHard(cells, seat)
  // Cheap ordering near the leaves; a fewest-replies ordering higher up, where cutoffs pay for it.
  let ordered: { move: number; next: number[] | null; key?: number }[]
  if (depth >= 3) {
    ordered = moves
      .map(move => {
        const next = withMove(cells, seat, move)
        return { move, next, key: movesFor(next, 1 - seat).length * 10 - at(WEIGHTS, move) / 10 }
      })
      .sort((first, second) => (first.key ?? 0) - (second.key ?? 0))
  } else {
    ordered = moves.sort((first, second) => at(WEIGHTS, second) - at(WEIGHTS, first)).map(move => ({ move, next: null }))
  }
  let best = -Infinity
  for (const entry of ordered) {
    const value = -reversiHardSearch(entry.next ?? withMove(cells, seat, entry.move), 1 - seat, depth - 1, -beta, -alpha, false, clock)
    if (value > best) best = value
    if (best > alpha) alpha = best
    if (alpha >= beta) break
  }
  return best
}

function hardCell(state: Reversi, seat: number, rng: Rng, budgetMs: number, maxNodes: number): number {
  const moves = movesFor(state.cells, seat)
  if (moves.length === 1) return at(moves, 0)
  const clock = searchClock(budgetMs, maxNodes)
  const empties = countOf(state.cells, -1)
  const margin = 3
  let ordered = moves.slice().sort((first, second) => at(WEIGHTS, second) - at(WEIGHTS, first))
  let choices = [at(ordered, 0)]
  for (let depth = 1; depth <= empties; depth++) {
    const exact = depth >= empties
    try {
      let best = -Infinity
      const scored: [number, number][] = []
      for (const move of ordered) {
        // Half a point below the bar, so a move that only fails low can never tie with a proven score.
        const floor = (exact ? best : best - margin) - 0.5
        const value = -reversiHardSearch(withMove(state.cells, seat, move), 1 - seat, depth - 1, -Infinity, -floor, false, clock)
        scored.push([move, value])
        if (value > best) best = value
      }
      scored.sort((first, second) => second[1] - first[1])
      ordered = scored.map(([move]) => move)
      choices = scored.filter(([, value]) => value >= best - (exact ? 0 : margin)).map(([move]) => move)
    } catch (error) {
      if (error !== OUT_OF_TIME) throw error
      break
    }
    if (exact) break
  }
  return rng.pick(choices)
}

export function reversiMove(state: Reversi, seat: number, rng: Rng, { level = "medium", budgetMs = 320, maxNodes = 0 }: BotOptions = {}): number {
  if (level === "easy") return easyCell(state, seat, rng)
  if (level === "hard") return hardCell(state, seat, rng, budgetMs, maxNodes)
  return mediumCell(state, seat, rng)
}

// ---------- Ultimate Tic-Tac-Toe (Zuzu's ultimate-tic-tac-toe/game.mjs) ----------

// Nine small boards in a big one. A move is a cell number 0-80: board * 9 + cell, with boards and cells both
// counted left to right, top to bottom. boards[b] is -1 while open, the winning seat once won, and 2 when it
// filled with no winner.
const LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
]
const FILLED = 2
const POSITION_WEIGHT = [1.2, 1, 1.2, 1, 1.5, 1, 1.2, 1, 1.2]
export type Uttt = { cells: number[]; boards: number[]; next: number; forced: number; winner: number; last: number }
export const newUttt = (): Uttt => ({ cells: fill(81, -1), boards: fill(9, -1), next: 0, forced: -1, winner: -1, last: -1 })

const lineOwner = (values: readonly number[], seat: number) => LINES.some(line => line.every(index => at(values, index) === seat))
const cellsOfBoard = (cells: readonly number[], board: number) => cells.slice(board * 9, board * 9 + 9)

export function playableCells(state: Uttt): number[] {
  if (state.winner !== -1) return []
  const boards = state.forced === -1 ? [0, 1, 2, 3, 4, 5, 6, 7, 8].filter(board => at(state.boards, board) === -1) : [state.forced]
  const moves: number[] = []
  for (const board of boards) {
    for (let cell = 0; cell < 9; cell++) if (at(state.cells, board * 9 + cell) === -1) moves.push(board * 9 + cell)
  }
  return moves
}

export function placeMark(state: Uttt, seat: number, move: number): Uttt {
  const cells = state.cells.slice()
  cells[move] = seat
  const board = Math.floor(move / 9)
  const boards = state.boards.slice()
  const small = cellsOfBoard(cells, board)
  if (lineOwner(small, seat)) boards[board] = seat
  else if (small.every(value => value !== -1)) boards[board] = FILLED
  const target = move % 9
  const winner = lineOwner(boards, seat) ? seat : boards.every(value => value !== -1) ? -2 : -1
  return { cells, boards, next: 1 - seat, forced: at(boards, target) === -1 ? target : -1, winner, last: move }
}

export const legalUttt = (state: Uttt, seat: number, move: number) => seat === state.next && Number.isInteger(move) && playableCells(state).includes(move)

function lineScore(values: readonly number[], seat: number, scale: readonly number[]): number {
  let total = 0
  for (const line of LINES) {
    let mine = 0
    let theirs = 0
    let blocked = false
    for (const index of line) {
      if (at(values, index) === seat) mine += 1
      else if (at(values, index) === 1 - seat) theirs += 1
      else if (at(values, index) === FILLED) blocked = true
    }
    if (blocked || (mine && theirs)) continue
    total += at(scale, mine) - at(scale, theirs)
  }
  return total
}

function utttEvaluate(state: Uttt, seat: number): number {
  let total = lineScore(state.boards, seat, [0, 12, 45, 0])
  for (let board = 0; board < 9; board++) {
    const owner = at(state.boards, board)
    if (owner === seat) total += 25 * at(POSITION_WEIGHT, board)
    else if (owner === 1 - seat) total -= 25 * at(POSITION_WEIGHT, board)
    else if (owner === -1) total += lineScore(cellsOfBoard(state.cells, board), seat, [0, 1, 4, 0]) * at(POSITION_WEIGHT, board)
  }
  // Sending the opponent to a free choice of boards gives them a lot.
  if (state.forced === -1) total += state.next === seat ? 6 : -6
  return total
}

function utttNegamax(state: Uttt, depth: number, alpha: number, beta: number): number {
  const seat = state.next
  if (state.winner === -2) return 0
  if (state.winner !== -1) return -(10000 + depth)
  if (depth === 0) return utttEvaluate(state, seat)
  let best = -Infinity
  for (const move of playableCells(state)) {
    const value = -utttNegamax(placeMark(state, seat, move), depth - 1, -beta, -alpha)
    if (value > best) best = value
    if (best > alpha) alpha = best
    if (alpha >= beta) break
  }
  return best
}

function utttMedium(state: Uttt, seat: number, rng: Rng): number {
  const moves = playableCells(state)
  const depth = moves.length <= 9 ? 4 : 3
  let best = -Infinity
  let choices: number[] = []
  for (const move of moves) {
    const value = -utttNegamax(placeMark(state, seat, move), depth - 1, -Infinity, Infinity)
    if (value > best + 1e-9) {
      best = value
      choices = [move]
    } else if (Math.abs(value - best) < 1e-9) choices.push(move)
  }
  return rng.pick(choices)
}

// Easy: one move ahead with a third of its moves random. Medium: the fixed-depth search above. Hard: the
// same evaluation, deeper, on one mutable board with iterative deepening, a transposition table and a clock.
function utttEasy(state: Uttt, seat: number, rng: Rng): number {
  const moves = playableCells(state)
  const winning = moves.filter(move => placeMark(state, seat, move).winner === seat)
  if (winning.length && rng.next() < 0.9) return rng.pick(winning)
  if (rng.next() < 0.35) return rng.pick(moves)
  let best = -Infinity
  let choice = at(moves, 0)
  for (const move of moves) {
    const value = utttEvaluate(placeMark(state, seat, move), seat) + rng.next() * 8
    if (value > best) {
      best = value
      choice = move
    }
  }
  return choice
}

const LINE_COUNT = LINES.length
const FLAT_LINES = LINES.flat()
const WIN_VALUE = 100_000
const utttZobristRng = (() => {
  let value = 0x2545f491
  return () => {
    value = (Math.imul(value ^ (value >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0
    return value
  }
})()
const UTTT_HIGH = Array.from({ length: 162 + 10 }, () => utttZobristRng())
const UTTT_LOW = Array.from({ length: 162 + 10 }, () => utttZobristRng() & 0x1fffff)

type UtttBoard = { cells: Int8Array; boards: Int8Array; next: number; forced: number; winner: number; high: number; low: number }
type UtttClock = Clock & { killers: number[]; table: Map<number, Entry>; undo: number[] }

function lineScoreAt(values: Int8Array, offset: number, seat: number, scale: readonly number[]): number {
  let total = 0
  for (let line = 0; line < LINE_COUNT; line++) {
    let mine = 0
    let theirs = 0
    let blocked = false
    for (let step = 0; step < 3; step++) {
      const value = values[offset + at(FLAT_LINES, line * 3 + step)]
      if (value === seat) mine += 1
      else if (value === 1 - seat) theirs += 1
      else if (value === FILLED) blocked = true
    }
    if (blocked || (mine && theirs)) continue
    total += at(scale, mine) - at(scale, theirs)
  }
  return total
}

const BIG_SCALE = [0, 14, 60, 0]
const SMALL_SCALE = [0, 1, 5, 0]

// Value of the position for the side to move. A small board counts by how many big lines through it are still
// open for each side, so a board nobody can use is worth little.
function utttHardEvaluate(board: UtttBoard): number {
  const seat = board.next
  const { cells, boards } = board
  let total = lineScoreAt(boards, 0, seat, BIG_SCALE)
  for (let index = 0; index < 9; index++) {
    const owner = boards[index]
    if (owner === seat) total += 30 * at(POSITION_WEIGHT, index)
    else if (owner === 1 - seat) total -= 30 * at(POSITION_WEIGHT, index)
    else if (owner === -1) total += lineScoreAt(cells, index * 9, seat, SMALL_SCALE) * at(POSITION_WEIGHT, index)
  }
  if (board.forced === -1) total += 8
  return total
}

function utttHardMoves(board: UtttBoard): number[] {
  const moves: number[] = []
  const { cells, boards, forced } = board
  for (let index = 0; index < 9; index++) {
    if (boards[index] !== -1 || (forced !== -1 && forced !== index)) continue
    for (let cell = 0; cell < 9; cell++) if (cells[index * 9 + cell] === -1) moves.push(index * 9 + cell)
  }
  return moves
}

function smallLine(cells: Int8Array, offset: number, seat: number): boolean {
  for (let line = 0; line < LINE_COUNT; line++) {
    if (cells[offset + at(FLAT_LINES, line * 3)] === seat && cells[offset + at(FLAT_LINES, line * 3 + 1)] === seat && cells[offset + at(FLAT_LINES, line * 3 + 2)] === seat) return true
  }
  return false
}

function makeMove(board: UtttBoard, move: number, undo: number[]): void {
  const seat = board.next
  const index = Math.floor(move / 9)
  undo.push(board.boards[index] ?? -1, board.forced, board.winner)
  board.cells[move] = seat
  board.high ^= at(UTTT_HIGH, seat * 81 + move)
  board.low ^= at(UTTT_LOW, seat * 81 + move)
  if (smallLine(board.cells, index * 9, seat)) board.boards[index] = seat
  else {
    let full = true
    for (let cell = 0; cell < 9; cell++)
      if (board.cells[index * 9 + cell] === -1) {
        full = false
        break
      }
    if (full) board.boards[index] = FILLED
  }
  const target = move % 9
  if (board.boards[index] !== -1 && smallLine(board.boards, 0, seat)) board.winner = seat
  else if (board.boards.every(value => value !== -1)) board.winner = -2
  board.forced = board.boards[target] === -1 ? target : -1
  board.next = 1 - seat
}

function undoMove(board: UtttBoard, move: number, undo: number[]): void {
  const winner = undo.pop() ?? -1
  const forced = undo.pop() ?? -1
  const owner = undo.pop() ?? -1
  const seat = 1 - board.next
  board.next = seat
  board.cells[move] = -1
  board.high ^= at(UTTT_HIGH, seat * 81 + move)
  board.low ^= at(UTTT_LOW, seat * 81 + move)
  board.boards[Math.floor(move / 9)] = owner
  board.forced = forced
  board.winner = winner
}

const tableKey = (board: UtttBoard) => (board.high >>> 0) * 2097152 + ((board.low ^ at(UTTT_LOW, 162 + board.forced + 1)) & 0x1fffff) + board.next

function orderMoves(board: UtttBoard, moves: readonly number[], hinted: number, killer: number | undefined): number[] {
  const scored = moves.map(move => {
    let value = 0
    if (move === hinted) value += 1e6
    else if (move === killer) value += 1e5
    const target = move % 9
    if (board.boards[target] !== -1) value -= 50
    value += at(POSITION_WEIGHT, move % 9) * 2
    return [move, value] as const
  })
  return scored.sort((first, second) => second[1] - first[1]).map(([move]) => move)
}

function utttHardSearch(board: UtttBoard, depth: number, alpha: number, beta: number, ply: number, clock: UtttClock): number {
  if (board.winner === -2) return 0
  if (board.winner !== -1) return -(WIN_VALUE - ply)
  if ((++clock.nodes & 255) === 0 && expired(clock)) throw clock
  if (depth <= 0) return utttHardEvaluate(board)
  const key = tableKey(board)
  const entry = clock.table.get(key)
  let hinted = -1
  if (entry) {
    hinted = entry.move
    if (entry.depth >= depth) {
      if (entry.flag === 0) return entry.value
      if (entry.flag === 1 && entry.value >= beta) return entry.value
      if (entry.flag === 2 && entry.value <= alpha) return entry.value
    }
  }
  const originalAlpha = alpha
  const moves = orderMoves(board, utttHardMoves(board), hinted, clock.killers[ply])
  let best = -Infinity
  let bestMove = at(moves, 0)
  for (const move of moves) {
    makeMove(board, move, clock.undo)
    const value = -utttHardSearch(board, depth - 1, -beta, -alpha, ply + 1, clock)
    undoMove(board, move, clock.undo)
    if (value > best) {
      best = value
      bestMove = move
    }
    if (best > alpha) alpha = best
    if (alpha >= beta) {
      clock.killers[ply] = move
      break
    }
  }
  if (clock.table.size > 300_000) clock.table.clear()
  clock.table.set(key, { depth, value: best, flag: best <= originalAlpha ? 2 : best >= beta ? 1 : 0, move: bestMove })
  return best
}

function utttHard(state: Uttt, seat: number, rng: Rng, budgetMs: number, maxNodes: number): number {
  const board: UtttBoard = { cells: Int8Array.from(state.cells), boards: Int8Array.from(state.boards), next: seat, forced: state.forced, winner: state.winner, high: 0, low: 0 }
  state.cells.forEach((value, index) => {
    if (value === -1) return
    board.high ^= at(UTTT_HIGH, value * 81 + index)
    board.low ^= at(UTTT_LOW, value * 81 + index)
  })
  const moves = utttHardMoves(board)
  if (moves.length === 1) return at(moves, 0)
  const clock: UtttClock = { ...searchClock(budgetMs, maxNodes), killers: [], table: new Map(), undo: [] }
  const noise = new Map(moves.map(move => [move, rng.next() * 3]))
  let ordered = orderMoves(board, moves, -1, -1)
  let chosen = at(ordered, 0)
  const empties = state.cells.filter(value => value === -1).length
  for (let depth = 1; depth <= empties; depth++) {
    try {
      const scored: [number, number][] = []
      let alpha = -Infinity
      for (const move of ordered) {
        makeMove(board, move, clock.undo)
        let value: number
        try {
          value = -utttHardSearch(board, depth - 1, -Infinity, -alpha + 4, 1, clock)
        } finally {
          undoMove(board, move, clock.undo)
        }
        if (Math.abs(value) < WIN_VALUE / 2) value += noise.get(move) ?? 0
        scored.push([move, value])
        if (value > alpha) alpha = value
      }
      scored.sort((first, second) => second[1] - first[1])
      ordered = scored.map(([move]) => move)
      chosen = at(ordered, 0)
      if (Math.abs(scored[0]?.[1] ?? 0) >= WIN_VALUE / 2) break
    } catch (error) {
      if (error !== clock) throw error
      break
    }
  }
  return chosen
}

export function utttMove(state: Uttt, seat: number, rng: Rng, { level = "medium", budgetMs = 300, maxNodes = 0 }: BotOptions = {}): number {
  if (level === "easy") return utttEasy(state, seat, rng)
  if (level === "hard") return utttHard(state, seat, rng, budgetMs, maxNodes)
  return utttMedium(state, seat, rng)
}

// ---------- Liar's Die (Zuzu's liars-die/game.mjs) ----------

// One hidden die, one claim, believe it or call it. Accept pays the claim; a challenged true claim pays the
// claim + 1; a caught lie pays the challenger 1. Rolling alternates for 10 rounds. Zuzu hides the die behind a
// commitment for play between phones; here the roll simply is not drawn for the other seat.

export const LIARS_ROUNDS = 10

// rollerStrategy[value][claim]: chance a roller of `value` claims "at least `claim`". Only a roll of 1 lies.
export const ROLLER_STRATEGY: Record<number, Record<number, number>> = Object.fromEntries(
  [1, 2, 3, 4, 5, 6].map(value => {
    if (value >= 2) return [value, { [value]: 1 }]
    return [value, { 2: 101 / 420, 3: 1 / 4, 4: 1 / 5, 5: 1 / 6, 6: 1 / 7 }]
  }),
)

// challengeChance[claim]: makes a lying 1 indifferent, since (1 − q)·c − q = 2, what an unchallenged 2 pays.
export const CHALLENGE_CHANCE: Record<number, number> = { 1: 0, 2: 0, 3: 1 / 4, 4: 2 / 5, 5: 1 / 2, 6: 4 / 7 }

export function payoff(value: number, claim: number, challenged: boolean): { roller: number; challenger: number } {
  if (!challenged) return { roller: claim, challenger: 0 }
  return value >= claim ? { roller: claim + 1, challenger: 0 } : { roller: 0, challenger: 1 }
}

function sample(weights: Record<number, number>, rng: Rng): number {
  let roll = rng.next()
  const entries = Object.entries(weights)
  for (const [option, chance] of entries) {
    roll -= chance
    if (roll < 0) return Number(option)
  }
  return Number(entries[entries.length - 1]?.[0] ?? 1)
}

export type LiarsEntry = { round: number; roller: number; claim: number; response: "accept" | "challenge"; value: number; winner: number; points: number }
export type Liars = { phase: "claim" | "respond" | "over"; round: number; rounds: number; roller: number; value: number; claim: number; scores: number[]; history: LiarsEntry[] }

export const newLiars = (rng: Rng): Liars => ({ phase: "claim", round: 0, rounds: LIARS_ROUNDS, roller: 0, value: rng.int(6) + 1, claim: 0, scores: [0, 0], history: [] })

export const liarsToMove = (state: Liars) => (state.phase === "claim" ? state.roller : state.phase === "respond" ? 1 - state.roller : -1)

function finishLiarsRound(state: Liars, entry: LiarsEntry, rng: Rng): Liars {
  const scores = state.scores.slice()
  scores[entry.winner] = at(scores, entry.winner) + entry.points
  const round = state.round + 1
  const over = round >= state.rounds
  return { ...state, scores, history: [...state.history, entry], round, roller: round % 2, claim: 0, value: over ? 0 : rng.int(6) + 1, phase: over ? "over" : "claim" }
}

export function liarsClaim(state: Liars, claim: number): Liars {
  return { ...state, claim, phase: "respond" }
}

export function liarsRespond(state: Liars, response: "accept" | "challenge", rng: Rng): Liars {
  const base = { round: state.round, roller: state.roller, claim: state.claim }
  if (response === "accept") return finishLiarsRound(state, { ...base, response, value: state.value, winner: state.roller, points: state.claim }, rng)
  const truthful = state.value >= state.claim
  return finishLiarsRound(state, { ...base, response, value: state.value, winner: truthful ? state.roller : 1 - state.roller, points: truthful ? state.claim + 1 : 1 }, rng)
}

export function liarsBot(state: Liars, rng: Rng): { claim: number } | { response: "accept" | "challenge" } {
  if (state.phase === "claim") return { claim: sample(ROLLER_STRATEGY[state.value] ?? { 1: 1 }, rng) }
  return { response: rng.next() < (CHALLENGE_CHANCE[state.claim] ?? 0) ? "challenge" : "accept" }
}

// ---------- Greed (Zuzu's greed/game.mjs) ----------

// Choose how many dice to roll; any 1 scores nothing, otherwise the sum scores. A race to 60 with equal turns.
// The bot plays the exact chance-of-winning table for the race.
export const MAX_DICE = 10
const TARGET_SCORE = 60

// distribution[points] for one roll of `count` dice: points 0 on any 1, else the sum of faces 2 to 6.
export const ROLL_DISTRIBUTION: number[][] = (() => {
  const table: number[][] = [[]]
  let ways = [1]
  for (let count = 1; count <= MAX_DICE; count++) {
    const next = fill(ways.length + 6, 0)
    ways.forEach((number, total) => {
      for (let face = 2; face <= 6; face++) next[total + face] = at(next, total + face) + number
    })
    ways = next
    const all = 6 ** count
    const distribution = ways.map(number => number / all)
    distribution[0] = 1 - (5 / 6) ** count
    table.push(distribution)
  }
  return table
})()

export function expectedPoints(count: number): number {
  return (ROLL_DISTRIBUTION[count] ?? []).reduce((total, chance, points) => total + chance * points, 0)
}

const compare = (first: number, second: number) => (first > second ? 1 : first === second ? 0.5 : 0)
type RaceTables = { atStart: Float64Array; beforeSecond: Float64Array; afterRound: (s0: number, s1: number) => number }
let raceMemo: RaceTables | null = null

// atStart[s0 * target + s1]: chance seat 0 wins (draws count half) when seat 0 is about to roll.
// beforeSecond[s0 * target + s1]: the same when seat 1 is about to roll, the last turn of the round.
function buildTables(): RaceTables {
  const width = TARGET_SCORE
  const atStart = new Float64Array(width * width)
  const beforeSecond = new Float64Array((width + 6 * MAX_DICE) * width)
  const afterRound = (s0: number, s1: number) => (s0 >= width || s1 >= width ? compare(s0, s1) : (atStart[s0 * width + s1] ?? 0))
  const distribution = (count: number) => ROLL_DISTRIBUTION[count] ?? []
  for (let s0 = width; s0 < width + 6 * MAX_DICE; s0++) {
    for (let s1 = 0; s1 < width; s1++) {
      let best = Infinity
      for (let count = 1; count <= MAX_DICE; count++) {
        const value = distribution(count).reduce((total, chance, points) => total + chance * compare(s0, s1 + points), 0)
        best = Math.min(best, value)
      }
      beforeSecond[s0 * width + s1] = best
    }
  }
  for (let s1 = width - 1; s1 >= 0; s1--) {
    for (let s0 = width - 1; s0 >= 0; s0--) {
      // Both players scoring zero returns to this same state, so solve that loop by iteration.
      const firstRest: number[] = []
      const secondRest: number[] = []
      for (let count = 1; count <= MAX_DICE; count++) {
        let first = 0
        let second = 0
        distribution(count).forEach((chance, points) => {
          if (points === 0) return
          first += chance * (beforeSecond[(s0 + points) * width + s1] ?? 0)
          second += chance * afterRound(s0, s1 + points)
        })
        firstRest[count] = first
        secondRest[count] = second
      }
      let start = 0.5
      let second = 0.5
      for (let iteration = 0; iteration < 500; iteration++) {
        second = Infinity
        for (let count = 1; count <= MAX_DICE; count++) second = Math.min(second, at(secondRest, count) + at(distribution(count), 0) * start)
        let next = -Infinity
        for (let count = 1; count <= MAX_DICE; count++) next = Math.max(next, at(firstRest, count) + at(distribution(count), 0) * second)
        const done = Math.abs(next - start) < 1e-13
        start = next
        if (done) break
      }
      atStart[s0 * width + s1] = start
      beforeSecond[s0 * width + s1] = second
    }
  }
  return { atStart, beforeSecond, afterRound }
}

function raceTables(): RaceTables {
  raceMemo ??= buildTables()
  return raceMemo
}

// Chance seat 0 wins after `seat` rolls `count` dice from these scores.
export function chanceAfter(scores: readonly number[], seat: number, count: number): number {
  const { beforeSecond, afterRound } = raceTables()
  const s0 = at(scores, 0)
  const s1 = at(scores, 1)
  return (ROLL_DISTRIBUTION[count] ?? []).reduce((total, chance, points) => total + chance * (seat === 0 ? (beforeSecond[(s0 + points) * TARGET_SCORE + s1] ?? 0) : afterRound(s0, s1 + points)), 0)
}

export function bestCount(scores: readonly number[], seat: number): number {
  let bestValue = seat === 0 ? -Infinity : Infinity
  let best = 1
  for (let count = 1; count <= MAX_DICE; count++) {
    const value = chanceAfter(scores, seat, count)
    if (seat === 0 ? value > bestValue + 1e-12 : value < bestValue - 1e-12) {
      bestValue = value
      best = count
    }
  }
  return best
}

export function winChance(scores: readonly number[], seat: number): number {
  const value = chanceAfter(scores, seat, bestCount(scores, seat))
  return seat === 0 ? value : 1 - value
}

export type GreedRoll = { seat: number; round: number; count: number; values: number[]; points: number }
export type Greed = { phase: "choose" | "over"; mover: number; round: number; scores: number[]; target: number; last: GreedRoll | null; log: { seat: number; round: number; count: number; points: number }[] }

export const newGreed = (): Greed => ({ phase: "choose", mover: 0, round: 0, scores: [0, 0], target: TARGET_SCORE, last: null, log: [] })

export function applyRoll(state: Greed, values: readonly number[]): Greed {
  const points = values.includes(1) ? 0 : sum(values)
  const scores = state.scores.slice()
  scores[state.mover] = at(scores, state.mover) + points
  const roll: GreedRoll = { seat: state.mover, round: state.round, count: values.length, values: values.slice(), points }
  const roundOver = state.mover === 1
  const over = roundOver && scores.some(score => score >= state.target)
  return {
    ...state,
    scores,
    last: roll,
    log: [...state.log, { seat: roll.seat, round: roll.round, count: roll.count, points }].slice(-10),
    phase: over ? "over" : "choose",
    mover: 1 - state.mover,
    round: roundOver ? state.round + 1 : state.round,
  }
}

export const rollDice = (count: number, rng: Rng) => Array.from({ length: count }, () => rng.int(6) + 1)

// ---------- The palette ----------

// The Game Night room and baize (src/themes/game-night.ts), and each board's
// own colours as Zuzu draws them: red and yellow discs in a blue frame, black
// and white on green, and red against blue on paper for the pencil games.
export type Look = {
  ground: string
  bar: string
  ink: string
  dim: string
  felt: string
  feltInk: string
  feltDim: string
  gold: string
  goldInk: string
  win: string
  lose: string
  button: string
  buttonInk: string
  frame: string
  frameWood: string
  hole: string
  seat: [string, string]
  seatLight: [string, string]
  board: string
  boardAlt: string
  hint: string
  disc: [string, string]
  paper: string
  paperAlt: string
  faint: string
  dot: string
  tint: [string, string]
  cursor: string
  face: string
  pip: string
  back: string
}

export const LOOKS: Record<"light" | "dark", Look> = {
  light: {
    ground: "#e9dfcc",
    bar: "#d9ccb2",
    ink: "#2b2419",
    dim: "#76695a",
    felt: "#2f7a50",
    feltInk: "#f4efdd",
    feltDim: "#b8d6c1",
    gold: "#e2b23e",
    goldInk: "#2b2010",
    win: "#ffd866",
    lose: "#f0a29a",
    button: "#f4efdd",
    buttonInk: "#1f3b2a",
    frame: "#2f4aa8",
    frameWood: "#7a4b2a",
    hole: "#162550",
    seat: ["#e8475a", "#f2c23a"],
    seatLight: ["#ff8e9b", "#ffe28a"],
    board: "#3a9c66",
    boardAlt: "#2f8a58",
    hint: "#7cc79c",
    disc: ["#18161c", "#f6f3ec"],
    paper: "#fbf6ea",
    paperAlt: "#f3ecdb",
    faint: "#e4d9c2",
    dot: "#3a3328",
    tint: ["#f6d0d5", "#d3e3f7"],
    cursor: "#e2b23e",
    face: "#fffdf6",
    pip: "#1c1b20",
    back: "#2f5596",
  },
  dark: {
    ground: "#16130f",
    bar: "#221d17",
    ink: "#ece4d2",
    dim: "#9b917f",
    felt: "#1f5a3b",
    feltInk: "#efe9d6",
    feltDim: "#9fc2ab",
    gold: "#d9aa3c",
    goldInk: "#211808",
    win: "#ffd866",
    lose: "#e59a92",
    button: "#e9e3cf",
    buttonInk: "#173022",
    frame: "#263d8f",
    frameWood: "#4f321d",
    hole: "#0d1630",
    seat: ["#e0434f", "#efbd34"],
    seatLight: ["#ff8a95", "#ffdf85"],
    board: "#2f8556",
    boardAlt: "#26734a",
    hint: "#5fae82",
    disc: ["#121015", "#efebe2"],
    paper: "#2a251e",
    paperAlt: "#241f19",
    faint: "#3a3329",
    dot: "#d9cfbb",
    tint: ["#5b2b33", "#24405f"],
    cursor: "#d9aa3c",
    face: "#f3eee2",
    pip: "#1d1c21",
    back: "#2a4c86",
  },
}

// The pencil games' seat colours: red for the first mover, blue for the second.
const INK_SEAT: Record<"light" | "dark", [string, string]> = { light: ["#d1495b", "#3f7ec9"], dark: ["#e0606f", "#5b98e0"] }

// ---------- Buttons ----------

type Button = { id: string; key: string; label: string; x: number; w: number }

function layButtons(list: readonly { id: string; key: string; label: string }[], width: number): Button[] {
  const sized = list.map(each => ({ ...each, w: widthOf(each.label) + 2 }))
  const total = sum(sized.map(each => each.w)) + Math.max(0, sized.length - 1) * 1
  let x = Math.max(0, Math.floor((width - total) / 2))
  return sized.map(each => {
    const placed = { ...each, x }
    x += each.w + 1
    return placed
  })
}

function drawButtons(c: Canvas, look: Look, y: number, buttons: readonly Button[], picked: number): void {
  buttons.forEach((button, index) => {
    const isPicked = index === picked
    const bg = isPicked ? look.gold : look.button
    const ink = isPicked ? look.goldInk : look.buttonInk
    fillRect(c, button.x, y, button.w, 1, bg)
    write(c, button.x + 1, y, button.label, ink, bg, isPicked)
  })
}

const buttonAt = (buttons: readonly Button[], x: number) => buttons.findIndex(button => x >= button.x && x < button.x + button.w)

// ---------- Pixels ----------

// A disc in a square of 2k columns by k rows (2k by 2k half-cell pixels):
// each cell takes the disc's colour in the pixels inside the circle.
// With `whole`, each cell is in or out as a whole, except that the top and
// bottom rows keep only their inner half: a coarser outline with a gap above
// and below, and split cells on two rows of the square instead of all, which
// keeps a board of 64 discs inside the desktop's budget.
function disc(c: Canvas, x0: number, y0: number, k: number, radius: number, color: string, ground: string, whole = false): void {
  const center = k
  for (let row = 0; row < k; row++) {
    for (let col = 0; col < 2 * k; col++) {
      const inside = (py: number) => (col + 0.5 - center) ** 2 + (py + 0.5 - center) ** 2 <= radius * radius
      const upper = whole ? (row > 0 || k === 1) && inside(row * 2 + 0.5) : inside(row * 2)
      const lower = whole ? (row < k - 1 || k === 1) && inside(row * 2 + 0.5) : inside(row * 2 + 1)
      const x = x0 + col
      const y = y0 + row
      const under = c.ch[y * c.w + x] === " " ? (c.bg[y * c.w + x] ?? ground) : ground
      if (upper && lower) put(c, x, y, " ", "", color, false)
      else if (upper) put(c, x, y, "▀", color, under, false)
      else if (lower) put(c, x, y, "▄", color, under, false)
    }
  }
}

// A die in cells: its face colour with pips at the places of a three by three grid.
const PIPS: Record<number, number[]> = { 1: [4], 2: [2, 6], 3: [2, 4, 6], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] }
type DieSize = { w: number; h: number }
const dieSizeFor = (h: number): DieSize => (h >= 30 ? { w: 11, h: 5 } : { w: 7, h: 3 })

function drawDie(c: Canvas, look: Look, x: number, y: number, size: DieSize, value: number, tone: "face" | "back" | "gold" = "face"): void {
  const bg = tone === "back" ? look.back : tone === "gold" ? look.gold : look.face
  fillRect(c, x, y, size.w, size.h, bg)
  if (tone === "back") {
    write(c, x + Math.floor(size.w / 2), y + Math.floor(size.h / 2), "?", look.feltInk, bg, true)
    return
  }
  const columns = size.w === 11 ? [2, 5, 8] : [1, 3, 5]
  const rows = size.h === 5 ? [1, 2, 3] : [0, 1, 2]
  for (const place of PIPS[value] ?? []) put(c, x + at(columns, place % 3), y + at(rows, Math.floor(place / 3)), "●", look.pip, bg, false)
}

// ---------- The play state ----------

export type State = {
  game: GameId
  ask: number
  seed: number
  w: number
  h: number
  paused: boolean
  n: number
  level: Level
  // The person's seat: 0 moves first, and it alternates game to game.
  you: number
  // Wins, losses and draws against the bot, by game.
  record: Record<string, number[]>
  counted: boolean
  note: string
  cursor: number
  fiar?: Fiar
  dots?: Dots
  reversi?: Reversi
  uttt?: Uttt
  liars?: Liars
  greed?: Greed
}

type Surface = ClientSurface<State>

// The seat to move now, or -1 when the game is over.
export function toMove(s: State): number {
  if (s.game === "four-in-a-row" && s.fiar) return s.fiar.winner === -1 ? s.fiar.next : -1
  if (s.game === "dots-and-boxes" && s.dots) return dotsOver(s.dots) ? -1 : s.dots.next
  if (s.game === "reversi" && s.reversi) return s.reversi.over ? -1 : s.reversi.next
  if (s.game === "ultimate-tic-tac-toe" && s.uttt) return s.uttt.winner === -1 ? s.uttt.next : -1
  if (s.game === "liars-die" && s.liars) return liarsToMove(s.liars)
  if (s.game === "greed" && s.greed) return s.greed.phase === "choose" ? s.greed.mover : -1
  return -1
}

// The winning seat, -2 for a draw, -1 while it is still going.
export function outcome(s: State): number {
  const by = (scores: readonly number[]) => (at(scores, 0) === at(scores, 1) ? -2 : at(scores, 0) > at(scores, 1) ? 0 : 1)
  if (s.game === "four-in-a-row" && s.fiar) return s.fiar.winner
  if (s.game === "dots-and-boxes" && s.dots) return dotsOver(s.dots) ? by(s.dots.scores) : -1
  if (s.game === "reversi" && s.reversi) return s.reversi.over ? by([countOf(s.reversi.cells, 0), countOf(s.reversi.cells, 1)]) : -1
  if (s.game === "ultimate-tic-tac-toe" && s.uttt) return s.uttt.winner
  if (s.game === "liars-die" && s.liars) return s.liars.phase === "over" ? by(s.liars.scores) : -1
  if (s.game === "greed" && s.greed) return s.greed.phase === "over" ? by(s.greed.scores) : -1
  return -1
}

const hasLevels = (game: GameId) => game !== "liars-die" && game !== "greed"

function newGame(s: State): void {
  const rng = rngOver(s)
  s.counted = false
  s.fiar = s.dots = s.reversi = s.uttt = s.liars = s.greed = undefined
  if (s.game === "four-in-a-row") {
    s.fiar = newFiar()
    s.cursor = 3
  } else if (s.game === "dots-and-boxes") {
    s.dots = newDots()
    s.cursor = 0
  } else if (s.game === "reversi") {
    s.reversi = newReversi()
    s.cursor = 19
  } else if (s.game === "ultimate-tic-tac-toe") {
    s.uttt = newUttt()
    s.cursor = 40
  } else if (s.game === "liars-die") {
    s.liars = newLiars(rng)
    s.cursor = 2
  } else {
    s.greed = newGreed()
    s.cursor = 3
  }
}

function countResult(s: State): void {
  const result = outcome(s)
  if (result === -1 || s.counted) return
  s.counted = true
  const record = s.record[s.game] ?? [0, 0, 0]
  const slot = result === -2 ? 2 : result === s.you ? 0 : 1
  record[slot] = at(record, slot) + 1
  s.record[s.game] = record
}

// ---------- Moves ----------

const levelOf = (s: State): BotOptions => ({ level: s.level })

// The bot's move, played: one per tick.
function botStep(s: State): boolean {
  const seat = toMove(s)
  if (seat < 0 || seat === s.you) return false
  const rng = rngOver(s)
  if (s.game === "four-in-a-row" && s.fiar) {
    const column = fiarMove(s.fiar, seat, rng, levelOf(s))
    if (!legalFiar(s.fiar, seat, column)) return false
    s.fiar = playInto(s.fiar, seat, column)
  } else if (s.game === "dots-and-boxes" && s.dots) {
    const edge = dotsMove(s.dots, seat, rng, levelOf(s))
    if (!legalDots(s.dots, seat, edge)) return false
    s.dots = drawEdge(s.dots, seat, edge)
  } else if (s.game === "reversi" && s.reversi) {
    const cell = reversiMove(s.reversi, seat, rng, levelOf(s))
    if (!legalReversi(s.reversi, seat, cell)) return false
    s.reversi = placeDisc(s.reversi, seat, cell)
  } else if (s.game === "ultimate-tic-tac-toe" && s.uttt) {
    const cell = utttMove(s.uttt, seat, rng, levelOf(s))
    if (!legalUttt(s.uttt, seat, cell)) return false
    s.uttt = placeMark(s.uttt, seat, cell)
  } else if (s.game === "liars-die" && s.liars) {
    const choice = liarsBot(s.liars, rng)
    s.liars = "claim" in choice ? liarsClaim(s.liars, choice.claim) : liarsRespond(s.liars, choice.response, rng)
  } else if (s.game === "greed" && s.greed) {
    s.greed = applyRoll(s.greed, rollDice(bestCount(s.greed.scores, seat), rng))
  } else return false
  countResult(s)
  return true
}

// The person's move at the cursor (or a given place).
function play(s: State, place: number): boolean {
  if (toMove(s) !== s.you) return false
  const seat = s.you
  const rng = rngOver(s)
  if (s.game === "four-in-a-row" && s.fiar) {
    if (!legalFiar(s.fiar, seat, place)) return false
    s.fiar = playInto(s.fiar, seat, place)
  } else if (s.game === "dots-and-boxes" && s.dots) {
    if (!legalDots(s.dots, seat, place)) return false
    s.dots = drawEdge(s.dots, seat, place)
  } else if (s.game === "reversi" && s.reversi) {
    if (!legalReversi(s.reversi, seat, place)) return false
    s.reversi = placeDisc(s.reversi, seat, place)
  } else if (s.game === "ultimate-tic-tac-toe" && s.uttt) {
    if (!legalUttt(s.uttt, seat, place)) return false
    s.uttt = placeMark(s.uttt, seat, place)
  } else if (s.game === "liars-die" && s.liars) {
    if (s.liars.phase === "claim") {
      if (place < 1 || place > 6) return false
      s.liars = liarsClaim(s.liars, place)
    } else s.liars = liarsRespond(s.liars, place === 1 ? "challenge" : "accept", rng)
  } else if (s.game === "greed" && s.greed) {
    if (place < 1 || place > MAX_DICE) return false
    s.greed = applyRoll(s.greed, rollDice(place, rng))
  } else return false
  s.note = ""
  countResult(s)
  return true
}

// ---------- Layouts ----------

type Grid = { x: number; y: number; k: number }

function fiarGrid(s: State): Grid {
  const k = clamp(Math.min(Math.floor((s.w - 4) / 14), Math.floor((s.h - 4) / 7)), 1, 5)
  const height = 7 * k + 1
  return { x: Math.floor((s.w - (14 * k + 2)) / 2), y: 1 + k + Math.max(0, Math.floor((s.h - 3 - height) / 2)), k }
}

function reversiGrid(s: State): Grid {
  const k = clamp(Math.min(Math.floor((s.h - 6) / 8), Math.floor((s.w - 6) / 16)), 1, 4)
  return { x: Math.floor((s.w - 16 * k) / 2), y: 2 + Math.max(0, Math.floor((s.h - 5 - 8 * k) / 2)), k }
}

// Dots: a box is bw columns (its 2-column left edge included) by bh rows (its top edge included).
function dotsGrid(s: State): Grid & { bw: number; bh: number } {
  const bh = clamp(Math.min(Math.floor((s.h - 6) / 4), Math.floor((s.w - 6) / 8)), 2, 6)
  const bw = 2 * bh
  return { x: Math.floor((s.w - (4 * bw + 2)) / 2), y: 1 + Math.max(0, Math.floor((s.h - 3 - (4 * bh + 1)) / 2)), k: bh, bw, bh }
}

// Ultimate: a cell is cw by ch, with one-cell gaps between the small boards.
function utttGrid(s: State): Grid & { cw: number; ch: number } {
  const ch = clamp(Math.min(Math.floor((s.h - 6) / 9), Math.floor((s.w - 6) / 21)), 1, 3)
  const cw = 2 * ch + 1
  return { x: Math.floor((s.w - (9 * cw + 2)) / 2), y: 1 + Math.max(0, Math.floor((s.h - 3 - (9 * ch + 2)) / 2)), k: ch, cw, ch }
}

// A small board's cell by its row and column on the 9 by 9 grid.
const utttCellOf = (row: number, column: number) => (Math.floor(row / 3) * 3 + Math.floor(column / 3)) * 9 + (row % 3) * 3 + (column % 3)
const utttRowColumn = (cell: number): [number, number] => {
  const board = Math.floor(cell / 9)
  const inner = cell % 9
  return [Math.floor(board / 3) * 3 + Math.floor(inner / 3), (board % 3) * 3 + (inner % 3)]
}

// Each edge's middle on a doubled grid: horizontal edges sit at (2c + 1, 2r), vertical ones at (2c, 2r + 1).
function edgeMiddle(edge: number): [number, number] {
  if (edge < HORIZONTAL_COUNT) return [2 * (edge % DOTS_SIZE) + 1, 2 * Math.floor(edge / DOTS_SIZE)]
  const offset = edge - HORIZONTAL_COUNT
  return [2 * (offset % (DOTS_SIZE + 1)), 2 * Math.floor(offset / (DOTS_SIZE + 1)) + 1]
}

// The nearest edge from `edge` in a direction, by its middle.
function edgeToward(edge: number, dx: number, dy: number): number {
  const [x0, y0] = edgeMiddle(edge)
  let best = edge
  let bestScore = Infinity
  for (let other = 0; other < EDGE_COUNT; other++) {
    if (other === edge) continue
    const [x, y] = edgeMiddle(other)
    const along = (x - x0) * dx + (y - y0) * dy
    if (along <= 0) continue
    const across = Math.abs((x - x0) * dy) + Math.abs((y - y0) * dx)
    const score = along + across * 2
    if (score < bestScore) {
      bestScore = score
      best = other
    }
  }
  return best
}

// ---------- Drawing ----------

function drawFiar(c: Canvas, s: State, f: Fiar, look: Look): void {
  const { x, y, k } = fiarGrid(s)
  const seatColor = (seat: number) => look.seat[seat === 0 ? 0 : 1]
  fillRect(c, x, y, 14 * k + 2, 6 * k, look.frame)
  fillRect(c, x - 1, y + 6 * k, 14 * k + 4, 1, look.frame)
  const radius = k * 0.86
  for (let row = 0; row < FIAR_ROWS; row++) {
    for (let column = 0; column < FIAR_COLUMNS; column++) {
      const index = row * FIAR_COLUMNS + column
      const cell = at(f.cells, index)
      const left = x + 1 + column * 2 * k
      const top = y + row * k
      disc(c, left, top, k, radius, cell === -1 ? look.hole : seatColor(cell), look.frame)
      // The winning line, and the last disc dropped, wear a lighter middle.
      if (cell !== -1 && (f.line.includes(index) || index === f.last) && k >= 2) disc(c, left, top, k, k * (f.line.includes(index) ? 0.5 : 0.3), f.line.includes(index) ? "#ffffff" : look.seatLight[cell === 0 ? 0 : 1], seatColor(cell))
    }
  }
  // The disc about to drop, over the column the cursor is on.
  if (toMove(s) === s.you) disc(c, x + 1 + s.cursor * 2 * k, y - k, k, radius, seatColor(s.you), look.felt)
}

function drawReversi(c: Canvas, s: State, r: Reversi, look: Look): void {
  const { x, y, k } = reversiGrid(s)
  const yours = toMove(s) === s.you
  // A wooden frame sets the board off the baize.
  fillRect(c, x - 2, y - 1, 16 * k + 4, 8 * k + 2, look.frameWood)
  const hints = new Set(yours ? movesFor(r.cells, s.you) : [])
  for (let index = 0; index < 64; index++) {
    const row = Math.floor(index / 8)
    const column = index % 8
    const left = x + column * 2 * k
    const top = y + row * k
    const isCursor = yours && index === s.cursor
    const square = isCursor ? look.cursor : (row + column) % 2 === 0 ? look.board : look.boardAlt
    fillRect(c, left, top, 2 * k, k, square)
    const value = at(r.cells, index)
    // A dot in the middle of the square: the last disc placed, or a legal move.
    const dot = (color: string) => fillRect(c, left + k - 1, top + Math.floor((k - 1) / 2), 2, 1, color)
    if (value !== -1) {
      disc(c, left, top, k, k * 0.78, look.disc[value === 0 ? 0 : 1], square, true)
      if (index === r.last && k >= 2) dot(look.gold)
    } else if (hints.has(index)) dot(isCursor ? look.goldInk : look.hint)
  }
}

function drawDots(c: Canvas, s: State, d: Dots, look: Look, dark: boolean): void {
  const g = dotsGrid(s)
  const inks = INK_SEAT[dark ? "dark" : "light"]
  const yours = toMove(s) === s.you
  fillRect(c, g.x - 2, g.y - 1, 4 * g.bw + 6, 4 * g.bh + 3, look.paper)
  for (let box = 0; box < BOX_COUNT; box++) {
    const owner = at(d.boxes, box)
    const left = g.x + (box % DOTS_SIZE) * g.bw + 2
    const top = g.y + Math.floor(box / DOTS_SIZE) * g.bh + 1
    if (owner === -1) continue
    fillRect(c, left, top, g.bw - 2, g.bh - 1, look.tint[owner === 0 ? 0 : 1])
    const label = owner === s.you ? "you" : "bot"
    if (g.bw - 2 >= 3) write(c, left + Math.floor((g.bw - 2 - 3) / 2), top + Math.floor((g.bh - 2) / 2), label, inks[owner === 0 ? 0 : 1], look.tint[owner === 0 ? 0 : 1], true)
  }
  for (let edge = 0; edge < EDGE_COUNT; edge++) {
    const owner = at(d.edges, edge)
    const isCursor = yours && edge === s.cursor
    const color = isCursor ? look.cursor : owner === -1 ? look.faint : inks[owner === 0 ? 0 : 1]
    if (edge < HORIZONTAL_COUNT) {
      const row = Math.floor(edge / DOTS_SIZE)
      const column = edge % DOTS_SIZE
      fillRect(c, g.x + column * g.bw + 2, g.y + row * g.bh, g.bw - 2, 1, color)
      if (edge === d.last) write(c, g.x + column * g.bw + 1 + Math.floor(g.bw / 2), g.y + row * g.bh, "•", "#ffffff", color, true)
    } else {
      const offset = edge - HORIZONTAL_COUNT
      const row = Math.floor(offset / (DOTS_SIZE + 1))
      const column = offset % (DOTS_SIZE + 1)
      fillRect(c, g.x + column * g.bw, g.y + row * g.bh + 1, 2, g.bh - 1, color)
      if (edge === d.last) write(c, g.x + column * g.bw, g.y + row * g.bh + Math.floor(g.bh / 2), "•", "#ffffff", color, true)
    }
  }
  for (let row = 0; row <= DOTS_SIZE; row++) for (let column = 0; column <= DOTS_SIZE; column++) fillRect(c, g.x + column * g.bw, g.y + row * g.bh, 2, 1, look.dot)
}

function drawUttt(c: Canvas, s: State, u: Uttt, look: Look, dark: boolean): void {
  const g = utttGrid(s)
  const inks = INK_SEAT[dark ? "dark" : "light"]
  const yours = toMove(s) === s.you
  const playable = new Set(yours ? playableCells(u) : [])
  fillRect(c, g.x - 1, g.y - 1, 9 * g.cw + 4, 9 * g.ch + 4, look.faint)
  for (let row = 0; row < 9; row++) {
    for (let column = 0; column < 9; column++) {
      const cell = utttCellOf(row, column)
      const board = Math.floor(cell / 9)
      const owner = at(u.boards, board)
      const left = g.x + column * g.cw + Math.floor(column / 3)
      const top = g.y + row * g.ch + Math.floor(row / 3)
      const base = (row + column) % 2 === 0 ? look.paper : look.paperAlt
      const bg = yours && cell === s.cursor ? look.cursor : owner === 0 || owner === 1 ? look.tint[owner] : playable.has(cell) ? (dark ? "#3d3520" : "#fff1c4") : base
      fillRect(c, left, top, g.cw, g.ch, bg)
      const mark = at(u.cells, cell)
      if (mark !== -1) write(c, left + Math.floor(g.cw / 2), top + Math.floor((g.ch - 1) / 2), mark === 0 ? "X" : "O", cell === u.last ? look.goldInk : inks[mark === 0 ? 0 : 1], cell === u.last ? look.gold : bg, true)
    }
  }
}

function drawLiars(c: Canvas, s: State, l: Liars, look: Look): void {
  const size = dieSizeFor(s.h)
  const cx = Math.floor(s.w / 2)
  const top = Math.max(2, Math.floor((s.h - 3) / 2) - size.h - 2)
  const yourRoll = l.roller === s.you
  const names = (seat: number) => (seat === s.you ? "You" : "Bot")
  centerOnFelt(c, look, cx, top, `${names(0)} ${at(l.scores, 0)}  ·  ${names(1)} ${at(l.scores, 1)}`, look.feltInk, true)
  centerOnFelt(c, look, cx, top + 1, l.phase === "over" ? `after ${l.rounds} rolls` : `roll ${l.round + 1} of ${l.rounds} · ${yourRoll ? "you roll" : "the bot rolls"}`, look.feltDim)
  if (l.phase !== "over") {
    drawDie(c, look, cx - Math.floor(size.w / 2), top + 3, size, l.value, yourRoll ? "face" : "back")
    const said =
      l.phase === "respond"
        ? `${yourRoll ? "You claim" : "The bot claims"} at least ${l.claim}`
        : yourRoll
          ? `You rolled a ${l.value}. Claim at least…`
          : "The bot is choosing a claim…"
    centerOnFelt(c, look, cx, top + 4 + size.h, said, look.win, true)
  }
  const last = l.history[l.history.length - 1]
  if (last) {
    const who = (seat: number) => (seat === s.you ? "you" : "the bot")
    const claim = `${last.roller === s.you ? "You" : "The bot"} claimed ${last.claim}`
    const line =
      last.response === "accept"
        ? `${claim}, accepted: ${who(last.winner)} +${last.points}`
        : `${claim} with a ${last.value}, challenged: ${last.value >= last.claim ? "true" : "a lie"}, ${who(last.winner)} +${last.points}`
    centerOnFelt(c, look, cx, top + 6 + size.h, fitText(line, s.w - 4), look.feltDim)
  }
}

function drawGreed(c: Canvas, s: State, g: Greed, look: Look): void {
  const size = dieSizeFor(s.h - 6)
  const cx = Math.floor(s.w / 2)
  const top = 2
  const barWidth = Math.min(40, s.w - 24)
  ;[0, 1].forEach(seat => {
    const score = at(g.scores, seat)
    const name = seat === s.you ? "You" : "Bot"
    const filled = Math.round((Math.min(score, g.target) / g.target) * barWidth)
    const left = cx - Math.floor((barWidth + 12) / 2)
    writeFelt(c, look, left, top + seat, `${name}${seat === 0 ? " (first)" : ""}`.slice(0, 11), seat === toMove(s) ? look.win : look.feltInk, true)
    fillRect(c, left + 12, top + seat, barWidth, 1, look.faint)
    fillRect(c, left + 12, top + seat, filled, 1, look.seat[seat === 0 ? 0 : 1])
    writeFelt(c, look, left + 13 + barWidth, top + seat, `${score}`, look.feltInk, true)
  })
  centerOnFelt(c, look, cx, top + 2, `first to ${g.target}; any 1 scores nothing`, look.feltDim)
  const roll = g.last
  if (roll) {
    const perRow = Math.max(1, Math.min(roll.values.length, Math.floor((s.w - 2) / (size.w + 1))))
    roll.values.forEach((value, index) => {
      const column = index % perRow
      const row = Math.floor(index / perRow)
      const inRow = Math.min(perRow, roll.values.length - row * perRow)
      const left = cx - Math.floor((inRow * (size.w + 1) - 1) / 2) + column * (size.w + 1)
      drawDie(c, look, left, top + 4 + row * (size.h + 1), size, value, value === 1 ? "gold" : "face")
    })
    const rows = Math.ceil(roll.values.length / perRow)
    const who = roll.seat === s.you ? "You" : "The bot"
    centerOnFelt(c, look, cx, top + 4 + rows * (size.h + 1), `${who} rolled ${roll.count} ${roll.count === 1 ? "die" : "dice"}: ${roll.points === 0 ? "a 1, nothing" : `+${roll.points}`}`, roll.points === 0 ? look.lose : look.win, true)
  }
  if (toMove(s) === s.you) {
    const count = clamp(s.cursor, 1, MAX_DICE)
    const bust = Math.round((1 - (5 / 6) ** count) * 100)
    const chance = Math.round(winChance(g.scores, s.you) * 100)
    centerOnFelt(c, look, cx, s.h - 4, fitText(`${count} ${count === 1 ? "die" : "dice"}: ${expectedPoints(count).toFixed(1)} points on average, busts ${bust}% · your chance ${chance}%`, s.w - 2), look.feltDim)
  }
}

function writeFelt(c: Canvas, look: Look, x: number, y: number, text: string, fg: string, bold = false): void {
  write(c, x, y, text, fg, look.felt, bold)
}

function centerOnFelt(c: Canvas, look: Look, cx: number, y: number, text: string, fg: string, bold = false): void {
  center(c, cx, y, text, fg, look.felt, bold)
}

function fitText(text: string, width: number): string {
  if (widthOf(text) <= width) return text
  return `${[...text].slice(0, Math.max(0, width - 1)).join("")}…`
}

function buttonsOf(s: State): Button[] {
  if (outcome(s) !== -1) return []
  if (s.game === "liars-die" && s.liars && toMove(s) === s.you) {
    if (s.liars.phase === "claim") return layButtons([1, 2, 3, 4, 5, 6].map(claim => ({ id: String(claim), key: String(claim), label: `${claim}+` })), s.w)
    return layButtons(
      [
        { id: "0", key: "a", label: `Accept, pay ${s.liars.claim}` },
        { id: "1", key: "c", label: "Challenge" },
      ],
      s.w,
    )
  }
  if (s.game === "greed" && s.greed && toMove(s) === s.you) return layButtons(Array.from({ length: MAX_DICE }, (_, index) => ({ id: String(index + 1), key: String((index + 1) % 10), label: String(index + 1) })), s.w)
  return []
}

// The status line: whose move, or how the game ended.
function statusOf(s: State): string {
  const result = outcome(s)
  const scoreText = () => {
    if (s.game === "dots-and-boxes" && s.dots) return ` ${at(s.dots.scores, s.you)} boxes to ${at(s.dots.scores, 1 - s.you)}.`
    if (s.game === "reversi" && s.reversi) return ` ${countOf(s.reversi.cells, s.you)} discs to ${countOf(s.reversi.cells, 1 - s.you)}.`
    if (s.game === "liars-die" && s.liars) return ` ${at(s.liars.scores, s.you)} to ${at(s.liars.scores, 1 - s.you)}.`
    if (s.game === "greed" && s.greed) return ` ${at(s.greed.scores, s.you)} to ${at(s.greed.scores, 1 - s.you)}.`
    return ""
  }
  if (result === -2) return `A draw.${scoreText()} r plays again.`
  if (result !== -1) return `${result === s.you ? "You win!" : "The bot wins."}${scoreText()} r plays again.`
  if (s.note !== "") return s.note
  const yours = toMove(s) === s.you
  if (s.game === "reversi" && s.reversi) {
    const passed = s.reversi.passed !== -1 ? `${s.reversi.passed === s.you ? "You have no move and pass. " : "The bot has no move and passes. "}` : ""
    return `${passed}${yours ? "Your move" : "The bot is thinking…"} · you ${s.you === 0 ? "black" : "white"} ${countOf(s.reversi.cells, s.you)}, bot ${countOf(s.reversi.cells, 1 - s.you)}`
  }
  if (s.game === "dots-and-boxes" && s.dots) return `${yours ? "Your line" : "The bot is drawing…"} · boxes: you ${at(s.dots.scores, s.you)}, bot ${at(s.dots.scores, 1 - s.you)}`
  if (s.game === "ultimate-tic-tac-toe" && s.uttt) return `${yours ? `Your move as ${s.you === 0 ? "X" : "O"}` : "The bot is thinking…"}${yours && s.uttt.forced !== -1 ? " · the lit board" : yours ? " · any lit board" : ""}`
  if (s.game === "four-in-a-row") return yours ? `Your move: ${s.you === 0 ? "red" : "yellow"}, ←→ and ⏎` : "The bot is thinking…"
  if (s.game === "liars-die" && s.liars) return yours ? (s.liars.phase === "claim" ? "Pick a claim" : "Accept or challenge") : "The bot is thinking…"
  if (s.game === "greed") return yours ? "How many dice?" : "The bot is rolling…"
  return ""
}

const HINTS: Record<GameId, readonly string[]> = {
  "four-in-a-row": ["←→ column", "⏎ drop", "or click", "l level", "r new game"],
  "dots-and-boxes": ["arrows pick a line", "⏎ draw it", "or click", "l level", "r new game"],
  reversi: ["arrows move", "⏎ place", "or click", "l level", "r new game"],
  "ultimate-tic-tac-toe": ["arrows move", "⏎ mark", "or click", "l level", "r new game"],
  "liars-die": ["1-6 claim", "a accept", "c challenge", "←→ ⏎ pick", "r new game"],
  greed: ["1-9, 0 for ten dice", "←→ ⏎ pick", "r new game"],
}

function topRow(c: Canvas, s: State, look: Look): void {
  fillRect(c, 0, 0, s.w, 1, look.bar)
  const record = s.record[s.game] ?? [0, 0, 0]
  const right = `you ${at(record, 0)} · bot ${at(record, 1)}${at(record, 2) ? ` · drawn ${at(record, 2)}` : ""} `
  write(c, 1, 0, TITLES[s.game], look.ink, look.bar, true)
  const info = `${s.paused ? "paused · " : ""}${hasLevels(s.game) ? `${LEVEL_NAMES[s.level]} · ` : ""}${s.you === 0 ? "you go first" : "the bot goes first"}`
  write(c, widthOf(TITLES[s.game]) + 3, 0, fitText(info, Math.max(0, s.w - widthOf(TITLES[s.game]) - widthOf(right) - 4)), look.dim, look.bar)
  write(c, s.w - widthOf(right), 0, right, look.ink, look.bar)
}

function hintRow(c: Canvas, s: State, look: Look): void {
  fillRect(c, 0, s.h - 1, s.w, 1, look.bar)
  let line = ""
  for (const hint of HINTS[s.game]) {
    const next = line === "" ? hint : `${line}  ${hint}`
    if (widthOf(next) > s.w - 2) break
    line = next
  }
  write(c, 1, s.h - 1, line, look.dim, look.bar)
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

function drawFrame(surface: Surface, s: State, dark: boolean): RenderElement {
  const look = LOOKS[dark ? "dark" : "light"]
  const c = canvas(s.w, s.h, look.ground)
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) {
    const lines = smallNote(`Make the pane a little bigger to play ${TITLES[s.game]}.`, s.w, s.h)
    lines.forEach((line, index) => write(c, Math.max(0, Math.floor((s.w - line.length) / 2)), Math.floor((s.h - lines.length) / 2) + index, line, look.ink))
    return render(surface, c, look.ground)
  }
  fillRect(c, 0, 1, s.w, s.h - 2, look.felt)
  if (s.game === "four-in-a-row" && s.fiar) drawFiar(c, s, s.fiar, look)
  if (s.game === "reversi" && s.reversi) drawReversi(c, s, s.reversi, look)
  if (s.game === "dots-and-boxes" && s.dots) drawDots(c, s, s.dots, look, dark)
  if (s.game === "ultimate-tic-tac-toe" && s.uttt) drawUttt(c, s, s.uttt, look, dark)
  if (s.game === "liars-die" && s.liars) drawLiars(c, s, s.liars, look)
  if (s.game === "greed" && s.greed) drawGreed(c, s, s.greed, look)
  const buttons = buttonsOf(s)
  const picked = Math.max(0, buttons.findIndex(button => button.id === String(s.cursor)))
  if (buttons.length) {
    drawButtons(c, look, s.h - 2, buttons, picked)
    centerOnFelt(c, look, s.w / 2, s.h - 3, fitText(statusOf(s), s.w - 2), look.feltInk, true)
  } else centerOnFelt(c, look, s.w / 2, s.h - 2, fitText(statusOf(s), s.w - 2), outcome(s) === s.you ? look.win : look.feltInk, true)
  topRow(c, s, look)
  hintRow(c, s, look)
  return render(surface, c, look.ground)
}

// ---------- The clock ----------

const BOT_TICK = 450

function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.paused || s.w < MIN_COLUMNS || s.h < MIN_ROWS) return 0
  const seat = toMove(s)
  if (seat < 0 || seat === s.you) return 0
  return s.game === "liars-die" || s.game === "greed" ? 900 : BOT_TICK
}

const clocks = new WeakMap<object, { ms: number; stop: () => void }>()

function sync(surface: Surface, s: State): void {
  const ms = cadence(s, surface)
  const running = clocks.get(surface)
  if (running?.ms === ms) return
  running?.stop()
  clocks.delete(surface)
  if (ms > 0) clocks.set(surface, { ms, stop: surface.every(ms, () => act(surface, st => tick(st, surface))) })
}

function tick(s: State, surface: Surface): boolean {
  if (!surface.isWindowFocused || s.paused) return false
  return botStep(s)
}

// ---------- Input ----------

function act(surface: Surface, change: (s: State) => boolean): void {
  const current = surface.state
  if (current === undefined) return
  const s: State = Object.isFrozen(current) ? (JSON.parse(JSON.stringify(current)) as State) : current
  if (!change(s)) return
  const next = { ...s, n: s.n + 1 }
  surface.setState(next)
  sync(surface, next)
}

// A new game: the other seat moves first this time.
function restart(s: State): void {
  s.you = 1 - s.you
  s.note = ""
  newGame(s)
}

const DELTAS: Record<string, [number, number]> = { left: [-1, 0], a: [-1, 0], right: [1, 0], d: [1, 0], up: [0, -1], w: [0, -1], down: [0, 1], s: [0, 1] }

export function onKey(s: State, e: ClientKeyEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  if (key === "p") {
    const botToMove = toMove(s) >= 0 && toMove(s) !== s.you
    if (!botToMove && !s.paused) return false
    s.paused = !s.paused
    return true
  }
  if (s.paused) {
    if (key !== "r") return false
    s.paused = false
  }
  if (key === "r") {
    restart(s)
    return true
  }
  if (key === "l" && hasLevels(s.game)) {
    s.level = LEVELS[(LEVELS.indexOf(s.level) + 1) % LEVELS.length] ?? "medium"
    newGame(s)
    s.note = `Level: ${LEVEL_NAMES[s.level]}. A new game.`
    return true
  }
  const delta = DELTAS[key]
  const yours = toMove(s) === s.you
  if (s.game === "four-in-a-row") {
    if (delta && delta[0] !== 0) {
      s.cursor = clamp(s.cursor + delta[0], 0, FIAR_COLUMNS - 1)
      return true
    }
    if (/^[1-7]$/.test(key)) s.cursor = Number(key) - 1
    if (key === "return" || key === " " || key === "down" || /^[1-7]$/.test(key)) return play(s, s.cursor) || /^[1-7]$/.test(key)
    return false
  }
  if (s.game === "reversi" || s.game === "ultimate-tic-tac-toe") {
    const side = s.game === "reversi" ? 8 : 9
    const [row, column] = s.game === "reversi" ? [Math.floor(s.cursor / 8), s.cursor % 8] : utttRowColumn(s.cursor)
    if (delta) {
      const nextRow = clamp(row + delta[1], 0, side - 1)
      const nextColumn = clamp(column + delta[0], 0, side - 1)
      s.cursor = s.game === "reversi" ? nextRow * 8 + nextColumn : utttCellOf(nextRow, nextColumn)
      return true
    }
    if (key === "return" || key === " ") {
      if (play(s, s.cursor)) return true
      if (yours) s.note = "Not a legal move there."
      return yours
    }
    return false
  }
  if (s.game === "dots-and-boxes") {
    if (delta) {
      s.cursor = edgeToward(s.cursor, delta[0], delta[1])
      return true
    }
    if (key === "return" || key === " ") {
      if (play(s, s.cursor)) return true
      if (yours) s.note = "That line is drawn."
      return yours
    }
    return false
  }
  // The mind games: buttons, by arrows and Return or by their keys.
  const buttons = buttonsOf(s)
  if (!buttons.length) return false
  const index = Math.max(0, buttons.findIndex(button => button.id === String(s.cursor)))
  if (delta && delta[0] !== 0) {
    s.cursor = Number(buttons[clamp(index + delta[0], 0, buttons.length - 1)]?.id ?? s.cursor)
    return true
  }
  const pressed = key === "return" || key === " " ? buttons[index] : buttons.find(button => button.key === key)
  if (!pressed) return false
  s.cursor = Number(pressed.id)
  const done = play(s, Number(pressed.id))
  // After a claim, the next round's picker starts on 2 again; after a roll the count stays.
  if (done && s.game === "liars-die") s.cursor = 2
  return done
}

export function onPointer(s: State, e: ClientPointerEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS || s.paused) return false
  if (e.type !== "down" && e.type !== "move") return false
  const fx = e.fine?.x ?? e.x + 0.5
  const fy = e.fine?.y ?? e.y + 0.5
  let place = -1
  if (s.game === "four-in-a-row") {
    const g = fiarGrid(s)
    const column = Math.floor((fx - g.x - 1) / (2 * g.k))
    if (column >= 0 && column < FIAR_COLUMNS) place = column
  } else if (s.game === "reversi") {
    const g = reversiGrid(s)
    const column = Math.floor((fx - g.x) / (2 * g.k))
    const row = Math.floor((fy - g.y) / g.k)
    if (row >= 0 && row < 8 && column >= 0 && column < 8) place = row * 8 + column
  } else if (s.game === "ultimate-tic-tac-toe") {
    const g = utttGrid(s)
    for (let column = 0; column < 9 && place < 0; column++) {
      const left = g.x + column * g.cw + Math.floor(column / 3)
      if (fx < left || fx >= left + g.cw) continue
      for (let row = 0; row < 9; row++) {
        const top = g.y + row * g.ch + Math.floor(row / 3)
        if (fy >= top && fy < top + g.ch) place = utttCellOf(row, column)
      }
    }
  } else if (s.game === "dots-and-boxes") {
    const g = dotsGrid(s)
    const gx = ((fx - g.x - 1) / g.bw) * 2
    const gy = ((fy - g.y - 0.5) / g.bh) * 2
    let best = Infinity
    for (let edge = 0; edge < EDGE_COUNT; edge++) {
      const [x, y] = edgeMiddle(edge)
      const distance = Math.hypot(x - gx, y - gy)
      if (distance < best && distance < 1.1) {
        best = distance
        place = edge
      }
    }
  } else if (e.type === "down" && e.y === s.h - 2) {
    const buttons = buttonsOf(s)
    const button = buttons[buttonAt(buttons, e.x)]
    if (!button) return false
    s.cursor = Number(button.id)
    const done = play(s, Number(button.id))
    if (done && s.game === "liars-die") s.cursor = 2
    return done
  }
  if (place < 0) return false
  const moved = s.cursor !== place
  s.cursor = place
  if (e.type === "move") return moved
  return play(s, place) || moved
}

// ---------- The module ----------

type Asked = { game: GameId; ask: number; seed: number | undefined; dark: boolean; level: Level | undefined }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { game?: unknown; ask?: unknown; seed?: unknown; dark?: unknown; level?: unknown }) : {}
  const game = GAMES.find(each => each === p.game) ?? "four-in-a-row"
  const level = LEVELS.find(each => each === p.level)
  return { game, ask: typeof p.ask === "number" ? p.ask : 0, seed: typeof p.seed === "number" ? p.seed : undefined, dark: typeof p.dark === "boolean" ? p.dark : true, level }
}

function regionOf(props: JsonValue, surface: Surface): [number, number] {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 76
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 36
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

export function freshState(game: GameId, ask: number, seed: number, w: number, h: number, level: Level = "medium"): State {
  const s: State = { game, ask, seed: seed >>> 0, w, h, paused: false, n: 0, level, you: 0, record: {}, counted: false, note: "", cursor: 0 }
  newGame(s)
  return s
}

const Classics: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    s = freshState(asked.game, asked.ask, asked.seed ?? freshSeed(), w, h, asked.level)
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.onPointer(e => act(surface, st => onPointer(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || asked.game !== s.game || w !== s.w || h !== s.h) {
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    next.w = w
    next.h = h
    if (asked.ask !== next.ask || asked.game !== next.game) {
      next.ask = asked.ask
      next.game = asked.game
      next.paused = false
      next.you = 0
      next.note = ""
      newGame(next)
    }
    next.n++
    s = next
    surface.setState(s)
  }
  sync(surface, s)
  return drawFrame(surface, s, asked.dark)
}

export default Classics
