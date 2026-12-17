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

// The three puzzles of the puzzles backdrops (src/themes/puzzles.ts and
// src/themes/doubles.ts), played by hand, in their palette, light or dark with
// the window.
//
// Wells: falling four-square blocks in the backdrop's tall well, eight across.
// It scores the way the backdrop's rounds are won: lines, more for several at
// once, and most of all for leaving the well empty ("ALL CLEAR"). Every ten
// lines is a level, and each level falls faster.
//
// Mines: a minefield whose first click always opens a clearing, as the
// backdrop's fields do. A click opens a square, a right click or `f` flags one,
// and opening a number whose flags are all down opens its other neighbours.
//
// Doubles: sliding number tiles on a board four by four, in the backdrop's
// glazed clay. An arrow (or WASD, or a click toward a side) slides every tile
// that way; two equal tiles that meet become one of twice the value, each tile
// merging at most once a move, and the merged value is added to the score. A
// new 2, or one time in ten a 4, lands in an empty cell after every move that
// changes the board. Making a 2048 is cheered and the game goes on; it ends
// when no move changes the board. `n` or `r` deals a new board.
//
// Drawn in text cells: a top row (the game, its score, its best), the board,
// and a hint row of keys. A clock runs only while something moves.

type GameId = "wells" | "mines" | "doubles"
const GAMES: readonly GameId[] = ["wells", "mines", "doubles"]

const MIN_COLUMNS = 24
const MIN_ROWS = 10
const MAX_COLUMNS = 120
const MAX_ROWS = 40

type P2 = [number, number]

type State = {
  game: GameId
  ask: number
  seed: number
  w: number
  h: number
  paused: boolean
  // The best score in the well, the best time on each size of field, and the
  // best score at doubles (absent in a state kept from before doubles).
  best: { wells: number; mines: number[]; doubles?: number }
  wells?: Wells
  mines?: Mines
  doubles?: Doubles
  // The field size mines starts on next: 0 small, 1 medium, 2 large.
  size: number
  // Counts redraws, so every setState hands over a new object.
  n: number
}

type Surface = ClientSurface<State>

// ---------- Helpers ----------

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

// Seeded, so a test can replay a game; the seed lives in the state.
function random(s: State): () => number {
  return () => {
    let t = (s.seed = (s.seed + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffle(list: number[], rnd: () => number): number[] {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const swap = list[i] ?? 0
    list[i] = list[j] ?? 0
    list[j] = swap
  }
  return list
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
  for (let i = 0; i < text.length; i++) put(c, x + i, y, text[i] ?? " ", fg, bg, bold)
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

// ---------- The backdrop's palette ----------

// From src/themes/puzzles.ts: the panel, the well's glazed-clay pieces and
// the minefield's covers, flags and numbers, each in its light and dark look.
type Palette = {
  ground: string
  frame: string
  well: string
  guide: string
  ink: string
  strong: string
  flash: string
  glaze: readonly string[]
  floor: string
  cover: string
  coverAlt: string
  flag: string
  // The cursor over a covered square; over an open one it takes the gold the
  // backdrop lights its reasons with. Each with the ink that reads on it.
  focus: string
  onFocus: string
  gold: string
  onGold: string
  digits: readonly string[]
  // Doubles: an empty cell, then each tile 2 to 8192 and the number on it,
  // the glazes of src/themes/doubles.ts.
  socket: string
  tiles: readonly string[]
  numbers: readonly string[]
}

const LIGHT: Palette = {
  ground: "#f1ece2",
  frame: "#ddd4c3",
  well: "#e9e2d4",
  guide: "#e3dccd",
  ink: "#7a7163",
  strong: "#4a4339",
  flash: "#fffaf0",
  glaze: ["#c4694e", "#7c9f6b", "#4f9993", "#d3a13f", "#5a78a8", "#c57a8c", "#8f6f9f"],
  floor: "#ece6da",
  cover: "#cbbfa8",
  coverAlt: "#c3b69e",
  flag: "#c4553e",
  focus: "#4a4339",
  onFocus: "#f1ece2",
  gold: "#d9a441",
  onGold: "#4a4339",
  digits: ["", "#5d8f68", "#4f78a6", "#bf6a4c", "#8a63a0", "#a5753a", "#3d8c87", "#5d5850", "#8c857a"],
  socket: "#e2d9c8",
  tiles: ["#dfe6d5", "#d0e3df", "#93b580", "#5e9f98", "#5a78a8", "#8f6f9f", "#c57a8c", "#c4694e", "#d3a13f", "#2f7468", "#3a332d", "#5b3f6b", "#22344d"],
  numbers: ["#5c7650", "#3e736e", "#fbf8f1", "#fbf8f1", "#fbf8f1", "#fbf8f1", "#fbf8f1", "#fbf8f1", "#fffaf0", "#f3dc9e", "#e9bf5f", "#f0d48a", "#f0d48a"],
}

const DARK: Palette = {
  ground: "#16181d",
  frame: "#2a2e37",
  well: "#1e2128",
  guide: "#22252d",
  ink: "#9d968a",
  strong: "#ece4d4",
  flash: "#fff4dc",
  glaze: ["#e0896b", "#9cc088", "#6dbdb5", "#e9bf5f", "#839fd2", "#e39bad", "#b597c4"],
  floor: "#20232b",
  cover: "#454b59",
  coverAlt: "#4c5262",
  flag: "#ef7f63",
  focus: "#ece4d4",
  onFocus: "#16181d",
  gold: "#e9bf5f",
  onGold: "#16181d",
  digits: ["", "#8fc29a", "#86a8d8", "#e88f70", "#b796cc", "#d6a565", "#6cc0b9", "#c9c2b5", "#9a948a"],
  socket: "#252932",
  tiles: ["#2c3a2b", "#243a3b", "#9cc088", "#6dbdb5", "#839fd2", "#b597c4", "#e39bad", "#e0896b", "#e9bf5f", "#5fb89f", "#f1e6cc", "#d9c2e6", "#c4d4ee"],
  numbers: ["#b7d2a9", "#a6d5cf", "#17191e", "#17191e", "#17191e", "#17191e", "#17191e", "#17191e", "#17191e", "#10221d", "#7a5413", "#3c2747", "#1c2a40"],
}

// A line across the board's middle, for "a key starts" and "game over".
function banner(c: Canvas, row: number, text: string, look: Palette): void {
  const line = ` ${text} `.slice(0, Math.max(0, c.w - 2))
  write(c, Math.max(0, Math.floor((c.w - line.length) / 2)), row, line, look.ground, look.strong, true)
}

// ---------- Wells ----------

// The seven four-square pieces of the backdrop, each turning about its own
// point: a cell's middle for the three-wide ones, a grid corner for the bar
// and the square. `spawn` is that point's column as the piece comes in.
type Kind = { cells: readonly P2[]; center: P2; turns: number; spawn: number }
const KINDS: readonly Kind[] = [
  { cells: [[0, 1], [1, 1], [2, 1], [3, 1]], center: [2, 2], turns: 4, spawn: 4 },
  { cells: [[0, 0], [1, 0], [0, 1], [1, 1]], center: [1, 1], turns: 1, spawn: 4 },
  { cells: [[1, 0], [0, 1], [1, 1], [2, 1]], center: [1.5, 1.5], turns: 4, spawn: 3.5 },
  { cells: [[1, 0], [2, 0], [0, 1], [1, 1]], center: [1.5, 1.5], turns: 4, spawn: 3.5 },
  { cells: [[0, 0], [1, 0], [1, 1], [2, 1]], center: [1.5, 1.5], turns: 4, spawn: 3.5 },
  { cells: [[0, 0], [0, 1], [1, 1], [2, 1]], center: [1.5, 1.5], turns: 4, spawn: 3.5 },
  { cells: [[2, 0], [0, 1], [1, 1], [2, 1]], center: [1.5, 1.5], turns: 4, spawn: 3.5 },
]

const WELL_COLUMNS = 8
const WELL_ROWS = 20
const WELL_TICK = 50
const LOCK_MS = 500
const LOCK_RESETS = 15
const FLASH_MS = 200
const ALL_CLEAR_MS = 2000
// Points for one to four lines at once, times the level; an empty well after
// a clear is worth the most, as it ends each of the backdrop's rounds.
const LINE_POINTS = [0, 100, 300, 500, 800]
const ALL_CLEAR_POINTS = 1500

type Wells = {
  cols: number
  rows: number
  // Row by row from the top: 0 empty, else the piece's kind plus one.
  board: number[]
  kind: number
  turn: number
  // The piece's turning point, in cells.
  x: number
  y: number
  next: number
  bag: number[]
  score: number
  lines: number
  level: number
  phase: "ready" | "fall" | "clear" | "over"
  // Milliseconds toward the next row down, and resting on the stack.
  fall: number
  lock: number
  resets: number
  // Full rows flashing before they go, and for how much longer.
  flash: number[]
  wait: number
  // How much longer "ALL CLEAR" shows, and the points it brought.
  allClear: number
  bonus: number
}

const kindOf = (kind: number): Kind => KINDS[kind] ?? (KINDS[0] as Kind)

// A piece's cells as offsets from its turning point after `turn` quarter
// turns clockwise.
function shape(kind: number, turn: number): P2[] {
  const piece = kindOf(kind)
  const quarters = ((turn % 4) + 4) % 4
  return piece.cells.map(([column, row]): P2 => {
    let dx = column + 0.5 - piece.center[0]
    let dy = row + 0.5 - piece.center[1]
    for (let i = 0; i < quarters; i++) [dx, dy] = [-dy, dx]
    return [dx + 0, dy + 0]
  })
}

// The cells a piece covers, as [column, row].
function cellsAt(kind: number, turn: number, x: number, y: number): P2[] {
  return shape(kind, turn).map(([dx, dy]): P2 => [Math.round(x + dx - 0.5), Math.round(y + dy - 0.5)])
}

// Clear of the walls, the floor and the stack; above the well is open.
function fits(w: Wells, kind: number, turn: number, x: number, y: number): boolean {
  return cellsAt(kind, turn, x, y).every(([column, row]) => column >= 0 && column < w.cols && row < w.rows && (row < 0 || (w.board[row * w.cols + column] ?? 0) === 0))
}

// A shuffled bag of the seven, as the backdrop deals them.
function deal(w: Wells, rnd: () => number): number {
  if (w.bag.length === 0) w.bag = shuffle([0, 1, 2, 3, 4, 5, 6], rnd)
  return w.bag.shift() ?? 0
}

const levelMs = (level: number) => Math.max(50, Math.round(800 * Math.pow(0.82, level - 1)))

// Puts the next piece in with its top row at the top of the well; if it does
// not fit the game is over.
function spawn(w: Wells, rnd: () => number, kind?: number): void {
  w.kind = kind ?? w.next
  w.next = deal(w, rnd)
  w.turn = 0
  w.x = kindOf(w.kind).spawn + (w.cols - WELL_COLUMNS) / 2
  w.y = 0.5 - Math.min(...shape(w.kind, 0).map(([, dy]) => dy))
  w.fall = 0
  w.lock = 0
  w.resets = 0
  if (!fits(w, w.kind, w.turn, w.x, w.y)) w.phase = "over"
}

// A stack to start from, as `props.start` may hand it: a well eight across,
// rows from the top (0 empty, else a kind plus one), the piece and the next.
type WellsStart = { board: number[]; piece?: number; next?: number }

function wellsStart(start: JsonValue | undefined): WellsStart | undefined {
  if (start === null || typeof start !== "object" || Array.isArray(start)) return undefined
  const board = (start as { board?: unknown }).board
  if (!Array.isArray(board) || board.length % WELL_COLUMNS !== 0) return undefined
  const kind = (value: unknown) => (typeof value === "number" && value >= 0 && value < KINDS.length ? Math.floor(value) : undefined)
  return {
    board: board.map(cell => (typeof cell === "number" ? clamp(Math.floor(cell), 0, KINDS.length) : 0)),
    piece: kind((start as { piece?: unknown }).piece),
    next: kind((start as { next?: unknown }).next),
  }
}

function newWells(rows: number, rnd: () => number, start?: WellsStart): Wells {
  const cols = WELL_COLUMNS
  const w: Wells = { cols, rows, board: new Array<number>(cols * rows).fill(0), kind: 0, turn: 0, x: 0, y: 0, next: 0, bag: [], score: 0, lines: 0, level: 1, phase: "ready", fall: 0, lock: 0, resets: 0, flash: [], wait: 0, allClear: 0, bonus: 0 }
  if (start) {
    // Lined up by the floor, so a shorter well keeps the bottom of the stack.
    const given = start.board.length / cols
    for (let row = 0; row < Math.min(rows, given); row++) {
      for (let column = 0; column < cols; column++) w.board[(rows - 1 - row) * cols + column] = start.board[(given - 1 - row) * cols + column] ?? 0
    }
  }
  spawn(w, rnd, start?.piece ?? deal(w, rnd))
  // spawn dealt the next from the bag: keep the one asked for instead.
  if (start?.next !== undefined) {
    w.bag.unshift(w.next)
    w.next = start.next
  }
  w.phase = "ready"
  return w
}

const canFall = (w: Wells) => fits(w, w.kind, w.turn, w.x, w.y + 1)

// A move or a turn while resting on the stack buys a little more time.
function touched(w: Wells): void {
  if (!canFall(w) && w.resets < LOCK_RESETS) {
    w.lock = 0
    w.resets++
  }
}

function shift(w: Wells, dx: number): boolean {
  if (!fits(w, w.kind, w.turn, w.x + dx, w.y)) return false
  w.x += dx
  touched(w)
  return true
}

// A quarter turn, nudged off a wall or the stack when it would not fit.
const KICKS: readonly P2[] = [[0, 0], [-1, 0], [1, 0], [-2, 0], [2, 0], [0, -1]]

function rotate(w: Wells, dir: 1 | -1): boolean {
  if (kindOf(w.kind).turns === 1) return false
  const turn = (w.turn + dir + 4) % 4
  for (const [dx, dy] of KICKS) {
    if (!fits(w, w.kind, turn, w.x + dx, w.y + dy)) continue
    w.turn = turn
    w.x += dx
    w.y += dy
    touched(w)
    return true
  }
  return false
}

function softDrop(w: Wells): boolean {
  if (!canFall(w)) return false
  w.y++
  w.score++
  w.fall = 0
  return true
}

function hardDrop(w: Wells, rnd: () => number): void {
  let rows = 0
  while (canFall(w)) {
    w.y++
    rows++
  }
  w.score += 2 * rows
  lockPiece(w, rnd)
}

// Into the stack; full rows flash, then go. A piece locked above the well
// ends the game.
function lockPiece(w: Wells, rnd: () => number): void {
  const cells = cellsAt(w.kind, w.turn, w.x, w.y)
  if (cells.some(([, row]) => row < 0)) {
    w.phase = "over"
    return
  }
  for (const [column, row] of cells) w.board[row * w.cols + column] = w.kind + 1
  const full: number[] = []
  for (let row = 0; row < w.rows; row++) if (w.board.slice(row * w.cols, (row + 1) * w.cols).every(cell => cell !== 0)) full.push(row)
  if (full.length === 0) {
    spawn(w, rnd)
    return
  }
  w.score += (LINE_POINTS[full.length] ?? 800) * w.level
  w.lines += full.length
  w.flash = full
  w.wait = FLASH_MS
  w.phase = "clear"
}

function finishClear(w: Wells, rnd: () => number): void {
  const kept: number[] = []
  for (let row = 0; row < w.rows; row++) if (!w.flash.includes(row)) kept.push(...w.board.slice(row * w.cols, (row + 1) * w.cols))
  w.board = [...new Array<number>(w.flash.length * w.cols).fill(0), ...kept]
  w.flash = []
  if (w.board.every(cell => cell === 0)) {
    w.bonus = ALL_CLEAR_POINTS * w.level
    w.score += w.bonus
    w.allClear = ALL_CLEAR_MS
  }
  w.level = 1 + Math.floor(w.lines / 10)
  w.phase = "fall"
  spawn(w, rnd)
}

// One tick: the flash runs out, or the piece falls at its level's pace and
// locks once it has rested long enough. True when anything changed.
function stepWells(w: Wells, rnd: () => number): boolean {
  const wasShowing = w.allClear > 0
  if (w.allClear > 0) w.allClear = Math.max(0, w.allClear - WELL_TICK)
  const bannerGone = wasShowing && w.allClear === 0
  if (w.phase === "clear") {
    w.wait -= WELL_TICK
    if (w.wait <= 0) finishClear(w, rnd)
    return true
  }
  if (w.phase !== "fall") return bannerGone
  if (canFall(w)) {
    w.lock = 0
    w.fall += WELL_TICK
    const pace = levelMs(w.level)
    if (w.fall < pace) return bannerGone
    w.fall -= pace
    w.y++
    return true
  }
  w.lock += WELL_TICK
  if (w.lock < LOCK_MS) return bannerGone
  lockPiece(w, rnd)
  return true
}

const LEFT_KEYS = new Set(["left", "a", "h"])
const RIGHT_KEYS = new Set(["right", "d", "l"])
const UP_KEYS = new Set(["up", "w", "k"])
const DOWN_KEYS = new Set(["down", "s", "j"])
const PRESS_KEYS = new Set([" ", "space", "return"])

function wellsKey(st: State, w: Wells, key: string, rnd: () => number): boolean {
  if (key === "r") {
    st.wells = newWells(w.rows, rnd)
    return true
  }
  const isGameKey = LEFT_KEYS.has(key) || RIGHT_KEYS.has(key) || UP_KEYS.has(key) || DOWN_KEYS.has(key) || PRESS_KEYS.has(key) || key === "x" || key === "z"
  if (!isGameKey || w.phase === "over" || w.phase === "clear") return false
  if (w.phase === "ready") w.phase = "fall"
  if (LEFT_KEYS.has(key)) shift(w, -1)
  else if (RIGHT_KEYS.has(key)) shift(w, 1)
  else if (UP_KEYS.has(key) || key === "x") rotate(w, 1)
  else if (key === "z") rotate(w, -1)
  else if (DOWN_KEYS.has(key)) softDrop(w)
  else hardDrop(w, rnd)
  return true
}

// ---------- Mines ----------

// Three fields, the genre's usual small, medium and large, cut down to the
// pane when it is smaller, with the mines cut in step.
const SIZES: readonly { name: string; cols: number; rows: number; mines: number }[] = [
  { name: "small", cols: 9, rows: 9, mines: 10 },
  { name: "medium", cols: 16, rows: 16, mines: 40 },
  { name: "large", cols: 30, rows: 16, mines: 99 },
]

type Mines = {
  cols: number
  rows: number
  count: number
  size: number
  // One per square, row by row: 1 a mine. Empty until the first click.
  mines: number[]
  // 0 covered, 1 open, 2 flagged.
  shown: number[]
  cx: number
  cy: number
  phase: "ready" | "play" | "won" | "lost"
  time: number
}

function fieldFor(size: number, w: number, h: number): { cols: number; rows: number; count: number } {
  const want = SIZES[size] ?? (SIZES[0] as (typeof SIZES)[number])
  // Two columns a square, and a frame round the field.
  const cols = clamp(Math.floor((w - 2) / 2), 4, want.cols)
  const rows = clamp(h - 4, 4, want.rows)
  const share = (cols * rows) / (want.cols * want.rows)
  const count = clamp(Math.round(want.mines * share), 1, Math.max(1, cols * rows - 9))
  return { cols, rows, count }
}

function newMines(size: number, w: number, h: number): Mines {
  const { cols, rows, count } = fieldFor(size, w, h)
  return { cols, rows, count, size, mines: [], shown: new Array<number>(cols * rows).fill(0), cx: Math.floor(cols / 2), cy: Math.floor(rows / 2), phase: "ready", time: 0 }
}

function around(m: Mines, cell: number): number[] {
  const column = cell % m.cols
  const row = Math.floor(cell / m.cols)
  const list: number[] = []
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = column + dx
      const y = row + dy
      if ((dx !== 0 || dy !== 0) && x >= 0 && x < m.cols && y >= 0 && y < m.rows) list.push(y * m.cols + x)
    }
  }
  return list
}

const countAt = (m: Mines, cell: number) => around(m, cell).filter(other => m.mines[other] === 1).length

// Laid at the first click, never on it and, where the field has room, never
// next to it either, so the first click opens a clearing.
function lay(m: Mines, first: number, rnd: () => number): void {
  const cells = m.cols * m.rows
  const keepOut = new Set([first, ...around(m, first)])
  const isRoomy = cells - keepOut.size >= m.count
  const free = Array.from({ length: cells }, (_, cell) => cell).filter(cell => cell !== first && (!isRoomy || !keepOut.has(cell)))
  m.mines = new Array<number>(cells).fill(0)
  for (const cell of shuffle(free, rnd).slice(0, m.count)) m.mines[cell] = 1
}

// Opens a square; a square with no mines around opens its neighbours, out to
// the numbers at the edge of the clearing.
function open(m: Mines, cell: number, rnd: () => number): void {
  if (m.shown[cell] !== 0 || m.phase === "won" || m.phase === "lost") return
  if (m.phase === "ready") {
    lay(m, cell, rnd)
    m.phase = "play"
  }
  m.shown[cell] = 1
  if (m.mines[cell] === 1) {
    m.phase = "lost"
    return
  }
  const queue = [cell]
  while (queue.length > 0) {
    const at = queue.shift() ?? 0
    if (countAt(m, at) > 0) continue
    for (const other of around(m, at)) {
      if (m.shown[other] !== 0) continue
      m.shown[other] = 1
      queue.push(other)
    }
  }
  if (m.shown.every((shown, i) => shown === 1 || m.mines[i] === 1)) {
    m.phase = "won"
    m.shown = m.shown.map((shown, i) => (m.mines[i] === 1 ? 2 : shown))
  }
}

// Opening an open number whose flags are all down opens the rest round it.
function chord(m: Mines, cell: number, rnd: () => number): boolean {
  if (m.shown[cell] !== 1 || m.phase !== "play") return false
  const number = countAt(m, cell)
  const near = around(m, cell)
  const flags = near.filter(other => m.shown[other] === 2).length
  const covered = near.filter(other => m.shown[other] === 0)
  if (number === 0 || flags !== number || covered.length === 0) return false
  for (const other of covered) open(m, other, rnd)
  return true
}

// What a press does at a square: open it, or chord it if it is a number.
function press(m: Mines, cell: number, rnd: () => number): boolean {
  if (m.phase === "won" || m.phase === "lost") return false
  if (m.shown[cell] === 1) return chord(m, cell, rnd)
  if (m.shown[cell] !== 0) return false
  open(m, cell, rnd)
  return true
}

function flag(m: Mines, cell: number): boolean {
  if (m.phase === "won" || m.phase === "lost" || m.shown[cell] === 1) return false
  m.shown[cell] = m.shown[cell] === 2 ? 0 : 2
  return true
}

const flagsDown = (m: Mines) => m.shown.filter(shown => shown === 2).length

function minesKey(st: State, m: Mines, key: string, rnd: () => number): boolean {
  if (key === "r") {
    st.mines = newMines(m.size, st.w, st.h)
    return true
  }
  const size = ["1", "2", "3"].indexOf(key)
  if (size >= 0) {
    st.size = size
    st.mines = newMines(size, st.w, st.h)
    return true
  }
  const cell = m.cy * m.cols + m.cx
  if (LEFT_KEYS.has(key)) m.cx = (m.cx + m.cols - 1) % m.cols
  else if (RIGHT_KEYS.has(key)) m.cx = (m.cx + 1) % m.cols
  else if (UP_KEYS.has(key)) m.cy = (m.cy + m.rows - 1) % m.rows
  else if (DOWN_KEYS.has(key)) m.cy = (m.cy + 1) % m.rows
  else if (PRESS_KEYS.has(key)) return press(m, cell, rnd)
  else if (key === "f") return flag(m, cell)
  else return false
  return true
}

// ---------- Doubles ----------

// Sixteen exponents row by row from the top left (0 an empty cell, n a tile
// of 2^n), the score, and the last move as it is drawn: the board before it,
// where each tile went, and the new tile, for a few frames of sliding.
type Glide = { before: number[]; steps: Step[]; spawn: number; frame: number }
type Step = { from: number; to: number; absorbed: boolean }
type Doubles = {
  board: number[]
  score: number
  moves: number
  phase: "ready" | "play" | "over"
  // A 2048 made: cheered until the next move, then the game goes on.
  won: boolean
  cheer: boolean
  glide?: Glide
}

const UP = 0
const RIGHT = 1
const DOWN = 2
const LEFT = 3
const WIN = 11
const GLIDE_MS = 40
// Frames of sliding, then of the new tile growing in.
const SLIDE_FRAMES = 3
const GROW_FRAMES = 1

// The cells of each line in a direction, from the side the tiles slide toward.
function lineCells(direction: number, line: number): number[] {
  return [0, 1, 2, 3].map(place => {
    if (direction === UP) return place * 4 + line
    if (direction === DOWN) return (3 - place) * 4 + line
    if (direction === LEFT) return line * 4 + place
    return line * 4 + 3 - place
  })
}

// One move: where each tile goes and the board after. A tile merges with the
// one ahead of it if they match and that one has not merged this move.
function slideTiles(board: readonly number[], direction: number): { board: number[]; gained: number; steps: Step[] } {
  const next = new Array<number>(16).fill(0)
  const steps: Step[] = []
  let gained = 0
  for (let line = 0; line < 4; line++) {
    const cells = lineCells(direction, line)
    let place = 0
    let open = -1
    for (const cell of cells) {
      const rank = board[cell] ?? 0
      if (rank === 0) continue
      const openCell = open >= 0 ? (cells[open] ?? -1) : -1
      if (openCell >= 0 && next[openCell] === rank) {
        next[openCell] = rank + 1
        gained += 2 ** (rank + 1)
        steps.push({ from: cell, to: openCell, absorbed: true })
        open = -1
      } else {
        const target = cells[place] ?? 0
        next[target] = rank
        steps.push({ from: cell, to: target, absorbed: false })
        open = place
        place++
      }
    }
  }
  return { board: next, gained, steps }
}

const canSlide = (board: readonly number[]) => [UP, RIGHT, DOWN, LEFT].some(direction => slideTiles(board, direction).steps.some(each => each.from !== each.to))

// A new tile in an empty cell: a 2, or one time in ten a 4. Its cell, or -1.
function dropTile(board: number[], rnd: () => number): number {
  const empty: number[] = []
  board.forEach((rank, cell) => (rank === 0 ? empty.push(cell) : undefined))
  if (empty.length === 0) return -1
  const cell = empty[Math.floor(rnd() * empty.length)] ?? 0
  board[cell] = rnd() < 0.9 ? 1 : 2
  return cell
}

// A board to start from, as `props.start` may hand it: sixteen tile values
// (0 empty, else 2, 4, 8 ...) row by row, and the score so far.
type DoublesStart = { board: number[]; score: number }

function doublesStart(start: JsonValue | undefined): DoublesStart | undefined {
  if (start === null || typeof start !== "object" || Array.isArray(start)) return undefined
  const board = (start as { board?: unknown }).board
  if (!Array.isArray(board) || board.length !== 16) return undefined
  const ranks = board.map(value => (typeof value === "number" && value >= 2 ? clamp(Math.round(Math.log2(value)), 1, 17) : 0))
  const score = (start as { score?: unknown }).score
  return { board: ranks, score: typeof score === "number" && score >= 0 ? Math.floor(score) : 0 }
}

function newDoubles(rnd: () => number, start?: DoublesStart): Doubles {
  const board = start ? [...start.board] : new Array<number>(16).fill(0)
  if (!start) {
    dropTile(board, rnd)
    dropTile(board, rnd)
  }
  const d: Doubles = { board, score: start?.score ?? 0, moves: 0, phase: "ready", won: board.some(rank => rank >= WIN), cheer: false }
  if (!canSlide(board)) d.phase = "over"
  return d
}

// Slides every tile one way. A move that changes nothing is no move: no new
// tile, no count. True when the board changed.
function slideDoubles(d: Doubles, direction: number, rnd: () => number): boolean {
  if (d.phase === "over") return false
  const played = slideTiles(d.board, direction)
  if (!played.steps.some(each => each.from !== each.to)) return false
  const before = d.board
  const board = played.board
  const spawn = dropTile(board, rnd)
  d.board = board
  d.score += played.gained
  d.moves++
  d.phase = canSlide(board) ? "play" : "over"
  d.cheer = !d.won && board.some(rank => rank >= WIN)
  if (d.cheer) d.won = true
  d.glide = { before, steps: played.steps, spawn, frame: 0 }
  return true
}

const DIRECTION_KEYS: readonly [Set<string>, number][] = [
  [new Set(["up", "w", "k"]), UP],
  [new Set(["right", "d", "l"]), RIGHT],
  [new Set(["down", "s", "j"]), DOWN],
  [new Set(["left", "a", "h"]), LEFT],
]

function doublesKey(st: State, d: Doubles, key: string, rnd: () => number): boolean {
  // A new board: n or r any time; space or return once the board is locked
  // (an arrow held from the last move never deals one).
  if (key === "n" || key === "r" || (d.phase === "over" && PRESS_KEYS.has(key))) {
    st.doubles = newDoubles(rnd)
    return true
  }
  const direction = DIRECTION_KEYS.find(([keys]) => keys.has(key))?.[1]
  if (direction === undefined) return false
  // A key during the slide finishes it first.
  const hadGlide = d.glide !== undefined
  d.glide = undefined
  return slideDoubles(d, direction, rnd) || hadGlide
}

// One frame of the slide; true while it is still drawing.
function stepDoubles(d: Doubles): boolean {
  if (!d.glide) return false
  d.glide.frame++
  if (d.glide.frame >= SLIDE_FRAMES + GROW_FRAMES) d.glide = undefined
  return true
}

// ---------- Layout ----------

const PANEL = 14
const wellRows = (h: number) => clamp(h - 2, 8, WELL_ROWS)

// The well's left wall and top row, and whether the side panel fits.
function wellPlace(s: State, w: Wells): { left: number; top: number; panel: boolean } {
  const width = 2 * w.cols + 2
  const panel = s.w >= width + PANEL
  const left = Math.max(0, Math.floor((s.w - width - (panel ? PANEL : 0)) / 2))
  const top = 1 + Math.max(0, Math.floor((s.h - 3 - w.rows) / 2))
  return { left, top, panel }
}

// The field's first square.
function fieldPlace(s: State, m: Mines): { left: number; top: number } {
  return { left: Math.max(0, Math.floor((s.w - 2 * m.cols) / 2)), top: 1 + Math.max(1, Math.floor((s.h - 2 - m.rows) / 2)) }
}

// The doubles board: each tile's size in cells (a cell is about twice as
// tall as it is wide, so twice as many across), the gaps between, the frame
// round it (a gap wide at the sides, and a row above and below where there
// is room) and its first cell.
type DoublesPlace = { left: number; top: number; tileW: number; tileH: number; gapW: number; marginY: number; width: number; height: number }

function doublesPlace(s: State): DoublesPlace {
  const rows = s.h - 2
  const gapW = s.w >= 44 ? 2 : 1
  for (let tileH = 5; tileH >= 1; tileH--) {
    for (const marginY of [1, 0]) {
      const height = 4 * tileH + 3 + 2 * marginY
      const tileW = Math.min(2 * tileH + 2, Math.floor((s.w - 5 * gapW) / 4))
      if (height > rows || tileW < 4) continue
      const width = 4 * tileW + 5 * gapW
      return { left: Math.floor((s.w - width) / 2), top: 1 + Math.floor((rows - height) / 2), tileW, tileH, gapW, marginY, width, height }
    }
  }
  return { left: 0, top: 1, tileW: 4, tileH: 1, gapW, marginY: 0, width: 16 + 5 * gapW, height: 7 }
}

function regionOf(props: JsonValue, surface: Surface): P2 {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 60
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 22
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

// ---------- Drawing ----------

function drawWells(c: Canvas, s: State, w: Wells, look: Palette): void {
  const { left, top, panel } = wellPlace(s, w)
  const right = left + 2 * w.cols + 1
  // The floor is drawn when there is a row for it; else the hint row is it.
  const hasFloor = top + w.rows <= s.h - 2
  for (let row = 0; row < w.rows + (hasFloor ? 1 : 0); row++) {
    put(c, left, top + row, " ", "", look.frame)
    put(c, right, top + row, " ", "", look.frame)
  }
  if (hasFloor) for (let x = left; x <= right; x++) put(c, x, top + w.rows, " ", "", look.frame)
  const groundAt = (column: number) => (column % 2 === 0 ? look.well : look.guide)
  const cell = (column: number, row: number, text: string, fg: string, bg: string) => {
    if (row >= 0 && row < w.rows) write(c, left + 1 + column * 2, top + row, text, fg, bg)
  }
  for (let row = 0; row < w.rows; row++) {
    for (let column = 0; column < w.cols; column++) {
      const kind = w.board[row * w.cols + column] ?? 0
      cell(column, row, "  ", "", w.flash.includes(row) ? look.flash : kind > 0 ? (look.glaze[kind - 1] ?? look.ink) : groundAt(column))
    }
  }
  const color = look.glaze[w.kind] ?? look.ink
  if (w.phase === "fall") {
    // Where the piece would land, drawn faintly.
    let ghost = w.y
    while (fits(w, w.kind, w.turn, w.x, ghost + 1)) ghost++
    for (const [column, row] of cellsAt(w.kind, w.turn, w.x, ghost)) cell(column, row, "░░", color, groundAt(column))
  }
  if (w.phase === "fall" || w.phase === "ready") for (const [column, row] of cellsAt(w.kind, w.turn, w.x, w.y)) cell(column, row, "  ", "", color)
  if (panel) {
    const x = right + 3
    write(c, x, top, "NEXT", look.ink, undefined, true)
    const offsets = shape(w.next, 0)
    const minX = Math.min(...offsets.map(([dx]) => dx))
    const minY = Math.min(...offsets.map(([, dy]) => dy))
    for (const [dx, dy] of offsets) write(c, x + Math.round(dx - minX) * 2, top + 2 + Math.round(dy - minY), "  ", "", look.glaze[w.next] ?? look.ink)
    write(c, x, top + 5, "LINES", look.ink, undefined, true)
    write(c, x, top + 6, String(w.lines), look.strong, undefined, true)
    write(c, x, top + 8, "LEVEL", look.ink, undefined, true)
    write(c, x, top + 9, String(w.level), look.strong, undefined, true)
  }
  const middle = top + Math.floor(w.rows / 2)
  if (s.paused) banner(c, middle, "paused · p resumes", look)
  else if (w.phase === "ready") banner(c, middle, "a key starts · arrows move and turn", look)
  else if (w.phase === "over") banner(c, middle, `game over · ${w.score} points · r restarts`, look)
  else if (w.allClear > 0) banner(c, middle, `ALL CLEAR +${w.bonus}`, look)
}

function drawMines(c: Canvas, s: State, m: Mines, look: Palette): void {
  const { left, top } = fieldPlace(s, m)
  for (let y = top - 1; y <= top + m.rows; y++) {
    put(c, left - 1, y, " ", "", look.frame)
    put(c, left + 2 * m.cols, y, " ", "", look.frame)
  }
  for (let x = left - 1; x <= left + 2 * m.cols; x++) {
    put(c, x, top - 1, " ", "", look.frame)
    put(c, x, top + m.rows, " ", "", look.frame)
  }
  const isOver = m.phase === "won" || m.phase === "lost"
  for (let row = 0; row < m.rows; row++) {
    for (let column = 0; column < m.cols; column++) {
      const i = row * m.cols + column
      const shown = m.shown[i] ?? 0
      const isMine = m.mines[i] === 1
      let text = "  "
      let fg = look.ink
      let bg = (row + column) % 2 === 0 ? look.cover : look.coverAlt
      if (shown === 1) {
        bg = look.floor
        if (isMine) {
          // The one that went off.
          text = "● "
          fg = look.ground
          bg = look.flag
        } else {
          const number = countAt(m, i)
          if (number > 0) {
            text = `${number} `
            fg = look.digits[number] ?? look.ink
          }
        }
      } else if (shown === 2) {
        text = m.phase === "lost" && !isMine ? "× " : "▶ "
        fg = look.flag
      } else if (m.phase === "lost" && isMine) {
        text = "● "
        bg = look.floor
      }
      // The cursor lights a covered square, and an open one in gold.
      const isCursor = !isOver && column === m.cx && row === m.cy
      const isOpen = shown === 1
      if (isCursor) write(c, left + column * 2, top + row, text, isOpen ? look.onGold : look.onFocus, isOpen ? look.gold : look.focus, true)
      else write(c, left + column * 2, top + row, text, fg, bg, isOpen)
    }
  }
  const middle = top + Math.floor(m.rows / 2)
  const best = s.best.mines[m.size] ?? 0
  if (m.phase === "ready") {
    // On the frame below the field, so no square is hidden.
    const line = `${m.cols}×${m.rows} · ${m.count} mines · click a square`.slice(0, s.w)
    write(c, Math.max(0, Math.floor((s.w - line.length) / 2)), top + m.rows, line, look.strong, look.frame)
  }
  if (s.paused) banner(c, middle, "paused · p resumes", look)
  else if (m.phase === "lost") banner(c, middle, "a mine · r for a new field", look)
  else if (m.phase === "won") banner(c, middle, `cleared in ${m.time} s${best > 0 ? ` · best ${best} s` : ""} · r for another`, look)
}

function drawDoubles(c: Canvas, s: State, d: Doubles, look: Palette): void {
  const { left, top, tileW, tileH, gapW, marginY, width, height } = doublesPlace(s)
  // The frame, the well inside it, and a socket for each cell.
  for (let y = top; y < top + height; y++) {
    for (let x = left; x < left + width; x++) {
      const isRim = x < left + gapW || x >= left + width - gapW || y < top + marginY || y >= top + height - marginY
      put(c, x, y, " ", "", isRim ? look.frame : look.well)
    }
  }
  const cellX = (cell: number) => left + gapW + (cell % 4) * (tileW + gapW)
  const cellY = (cell: number) => top + marginY + Math.floor(cell / 4) * (tileH + 1)
  const block = (x: number, y: number, w: number, h: number, bg: string) => {
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) put(c, x + dx, y + dy, " ", "", bg)
  }
  // A tile, its value centred on its middle row; `inset` draws it a cell
  // smaller all round, as it grows in.
  const tile = (x: number, y: number, rank: number, inset: number) => {
    const bg = look.tiles[rank - 1] ?? look.strong
    const shrinkY = tileH >= 3 ? inset : 0
    block(x + inset, y + shrinkY, tileW - 2 * inset, tileH - 2 * shrinkY, bg)
    const value = String(2 ** rank)
    const label = value.length <= tileW - 2 * inset ? value : `2^${rank}`
    write(c, x + Math.floor((tileW - label.length) / 2), y + Math.floor((tileH - 1) / 2), label.slice(0, tileW), look.numbers[rank - 1] ?? look.ground, bg, true)
  }
  for (let cell = 0; cell < 16; cell++) block(cellX(cell), cellY(cell), tileW, tileH, look.socket)
  const glide = d.glide
  if (glide && glide.frame < SLIDE_FRAMES) {
    // Part way: each tile between its cell and where it is going, the ones
    // being taken in drawn first, under the tiles they slide into.
    const share = (glide.frame + 1) / (SLIDE_FRAMES + 1)
    const order = [...glide.steps].sort((a, b) => Number(b.absorbed) - Number(a.absorbed))
    for (const each of order) {
      const x = Math.round(cellX(each.from) + (cellX(each.to) - cellX(each.from)) * share)
      const y = Math.round(cellY(each.from) + (cellY(each.to) - cellY(each.from)) * share)
      tile(x, y, glide.before[each.from] ?? 1, 0)
    }
  } else {
    for (let cell = 0; cell < 16; cell++) {
      const rank = d.board[cell] ?? 0
      if (rank > 0) tile(cellX(cell), cellY(cell), rank, glide !== undefined && cell === glide.spawn ? 1 : 0)
    }
  }
  const middle = top + Math.floor(height / 2)
  if (d.phase === "over") banner(c, middle, `no moves · ${d.score} points · n deals again`, look)
  else if (d.cheer) banner(c, middle, `${2 ** WIN} · keep going`, look)
  else if (d.phase === "ready" && top + height < s.h - 1) {
    const line = ["an arrow slides every tile · equal tiles double", "arrows slide · equal tiles double", "arrows slide"].find(each => each.length <= s.w)
    if (line !== undefined) write(c, Math.floor((s.w - line.length) / 2), top + height, line, look.ink)
  }
}

const HINTS: Record<GameId, string> = {
  wells: "←→ or mouse · ↑ z turn · ↓ soft · space or click drops · r",
  mines: "click or space opens · right-click or f flags · 1 2 3 size · r",
  doubles: "arrows or WASD slide · or click toward a side · n new board",
}

const NAMES: Record<GameId, string> = { wells: " Wells ", mines: " Mines ", doubles: " Doubles " }

function sizeItems(): { size: number; text: string; x: number }[] {
  let x = NAMES.mines.length + 1
  return SIZES.map((size, i) => {
    const text = ` ${i + 1} ${size.name} `
    const item = { size: i, text, x }
    x += text.length
    return item
  })
}

// What the top row says on the right, longest first; the first that fits is drawn.
function status(s: State): string[] {
  if (s.game === "wells" && s.wells) {
    const w = s.wells
    return [`score ${w.score}  lines ${w.lines}  best ${s.best.wells}`, `score ${w.score}  best ${s.best.wells}`, `${w.score}`]
  }
  if (s.game === "mines" && s.mines) {
    const m = s.mines
    const left = m.count - flagsDown(m)
    const best = s.best.mines[m.size] ?? 0
    return [`mines ${left}  time ${m.time}${best > 0 ? `  best ${best}` : ""}`, `mines ${left}  time ${m.time}`, `${left}  ${m.time}`]
  }
  if (s.game === "doubles" && s.doubles) {
    const d = s.doubles
    const best = s.best.doubles ?? 0
    return [`score ${d.score}  best ${best}  moves ${d.moves}`, `score ${d.score}  best ${best}`, `${d.score}  ${best}`, `${d.score}`]
  }
  return []
}

// The top row: the game's name (and for mines the sizes), then the score and best.
function topRow(c: Canvas, s: State, look: Palette): void {
  const name = NAMES[s.game]
  write(c, 0, 0, name, look.ground, look.strong, true)
  let end = name.length
  if (s.game === "mines" && s.mines) {
    for (const item of sizeItems()) {
      const isOn = item.size === s.mines.size
      write(c, item.x, 0, item.text, isOn ? look.ground : look.ink, isOn ? look.ink : look.frame, isOn)
      end = item.x + item.text.length
    }
  }
  const said = status(s).find(text => end + text.length + 2 <= s.w)
  if (said !== undefined) write(c, s.w - said.length - 1, 0, said, look.strong)
}

function draw(surface: Surface, s: State, dark: boolean): RenderElement {
  const look = dark ? DARK : LIGHT
  const c = canvas(s.w, s.h, look.ground)
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) {
    smallNote("Make the pane a little bigger to play.", s.w, s.h).forEach((line, y) => write(c, 0, y, line, look.ink))
    return render(surface, c, look.ground)
  }
  for (let x = 0; x < s.w; x++) {
    put(c, x, 0, " ", "", look.frame)
    put(c, x, s.h - 1, " ", "", look.frame)
  }
  topRow(c, s, look)
  if (s.game === "wells" && s.wells) drawWells(c, s, s.wells, look)
  if (s.game === "mines" && s.mines) drawMines(c, s, s.mines, look)
  if (s.game === "doubles" && s.doubles) drawDoubles(c, s, s.doubles, look)
  write(c, 0, s.h - 1, HINTS[s.game].slice(0, s.w), look.ink, look.frame)
  return render(surface, c, look.ground)
}

// ---------- The clock ----------

// How often the game ticks, or 0 when nothing in it moves by itself.
function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.paused || s.w < MIN_COLUMNS || s.h < MIN_ROWS) return 0
  if (s.game === "wells") return s.wells?.phase === "fall" || s.wells?.phase === "clear" ? WELL_TICK : 0
  if (s.game === "mines") return s.mines?.phase === "play" && s.mines.time < 999 ? 1000 : 0
  if (s.game === "doubles") return s.doubles?.glide ? GLIDE_MS : 0
  return 0
}

// Each instance's running clock: its interval and what stops it.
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
  if (s.game === "wells" && s.wells) return stepWells(s.wells, random(s))
  if (s.game === "mines" && s.mines?.phase === "play") {
    s.mines.time = Math.min(999, s.mines.time + 1)
    return true
  }
  if (s.game === "doubles" && s.doubles) return stepDoubles(s.doubles)
  return false
}

function keepBest(s: State): void {
  if (s.wells) s.best.wells = Math.max(s.best.wells, s.wells.score)
  if (s.doubles) s.best.doubles = Math.max(s.best.doubles ?? 0, s.doubles.score)
  const m = s.mines
  if (m?.phase === "won") {
    const best = s.best.mines[m.size] ?? 0
    if (best === 0 || m.time < best) s.best.mines[m.size] = m.time
  }
}

// ---------- Input ----------

// Applies a change to the state and draws it; the state is copied first if
// the surface handed it over frozen.
function act(surface: Surface, change: (s: State) => boolean): void {
  const current = surface.state
  if (current === undefined) return
  const s: State = Object.isFrozen(current) ? (JSON.parse(JSON.stringify(current)) as State) : current
  if (!change(s)) return
  keepBest(s)
  const next = { ...s, n: s.n + 1 }
  surface.setState(next)
  sync(surface, next)
}

function ensure(s: State, start?: JsonValue): void {
  const rnd = random(s)
  if (s.game === "wells") s.wells ??= newWells(wellRows(s.h), rnd, wellsStart(start))
  if (s.game === "mines") s.mines ??= newMines(s.size, s.w, s.h)
  if (s.game === "doubles") s.doubles ??= newDoubles(rnd, doublesStart(start))
}

function onKey(s: State, e: ClientKeyEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  ensure(s)
  if (e.key === "p") {
    const isLive = (s.game === "wells" && (s.wells?.phase === "fall" || s.wells?.phase === "clear")) || (s.game === "mines" && s.mines?.phase === "play")
    if (!isLive && !s.paused) return false
    s.paused = !s.paused
    return true
  }
  if (s.paused) {
    if (e.key !== "r") return false
    s.paused = false
  }
  const rnd = random(s)
  if (s.game === "wells" && s.wells) return wellsKey(s, s.wells, e.key, rnd)
  if (s.game === "mines" && s.mines) return minesKey(s, s.mines, e.key, rnd)
  if (s.game === "doubles" && s.doubles) return doublesKey(s, s.doubles, e.key, rnd)
  return false
}

function wellsPointer(s: State, w: Wells, e: ClientPointerEvent, rnd: () => number): boolean {
  if (w.phase === "over" || w.phase === "clear") return false
  if (e.type === "down") {
    if (w.phase === "ready") {
      w.phase = "fall"
      return true
    }
    // A click drops the piece, a right click turns it.
    if (e.button === "right") return rotate(w, 1)
    hardDrop(w, rnd)
    return true
  }
  if (e.type !== "move" || w.phase !== "fall") return false
  // Over the well, the piece slides toward the pointer's column.
  const { left } = wellPlace(s, w)
  const column = Math.floor(((e.fine?.x ?? e.x + 0.5) - left - 1) / 2)
  if (column < 0 || column >= w.cols) return false
  const middle = () => {
    const columns = cellsAt(w.kind, w.turn, w.x, w.y).map(([at]) => at)
    return Math.round((Math.min(...columns) + Math.max(...columns)) / 2)
  }
  let moved = false
  for (let steps = 0; steps < w.cols && middle() !== column; steps++) {
    if (!shift(w, middle() < column ? 1 : -1)) break
    moved = true
  }
  return moved
}

function minesPointer(s: State, m: Mines, e: ClientPointerEvent, rnd: () => number): boolean {
  // The top row: a press on a size starts a field of it.
  if (e.type === "down" && e.y === 0) {
    const item = sizeItems().find(each => e.x >= each.x && e.x < each.x + each.text.length)
    if (item === undefined) return false
    s.size = item.size
    s.mines = newMines(item.size, s.w, s.h)
    return true
  }
  const { left, top } = fieldPlace(s, m)
  const column = Math.floor(((e.fine?.x ?? e.x + 0.5) - left) / 2)
  const row = e.y - top
  if (column < 0 || column >= m.cols || row < 0 || row >= m.rows) return false
  // The cursor follows the pointer, so the keys pick up where it is.
  const moved = m.cx !== column || m.cy !== row
  m.cx = column
  m.cy = row
  if (e.type === "move") return moved
  if (e.type !== "down") return false
  const cell = row * m.cols + column
  if (e.button === "right") return flag(m, cell) || moved
  return press(m, cell, rnd) || moved
}

// A press on the pane slides the tiles toward its side of the board; on a
// locked board it deals a new one.
function doublesPointer(s: State, d: Doubles, e: ClientPointerEvent, rnd: () => number): boolean {
  if (e.type !== "down") return false
  if (d.phase === "over") {
    s.doubles = newDoubles(rnd)
    return true
  }
  const { left, top, width, height } = doublesPlace(s)
  const x = (e.fine?.x ?? e.x + 0.5) - (left + width / 2)
  const y = (e.fine?.y ?? e.y + 0.5) - (top + height / 2)
  // a cell is about twice as tall as it is wide
  const direction = Math.abs(x) > 2 * Math.abs(y) ? (x > 0 ? RIGHT : LEFT) : y > 0 ? DOWN : UP
  const hadGlide = d.glide !== undefined
  d.glide = undefined
  return slideDoubles(d, direction, rnd) || hadGlide
}

function onPointer(s: State, e: ClientPointerEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS || s.paused) return false
  ensure(s)
  const rnd = random(s)
  if (s.game === "wells" && s.wells) return wellsPointer(s, s.wells, e, rnd)
  if (s.game === "mines" && s.mines) return minesPointer(s, s.mines, e, rnd)
  if (s.game === "doubles" && s.doubles) return doublesPointer(s, s.doubles, e, rnd)
  return false
}

// ---------- The module ----------

type Asked = { game: GameId; ask: number; seed: number | undefined; dark: boolean; start: JsonValue | undefined }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { game?: unknown; ask?: unknown; seed?: unknown; dark?: unknown; start?: JsonValue }) : {}
  const game = GAMES.find(each => each === p.game) ?? "wells"
  // With no word on the window's look, the dark one.
  return { game, ask: typeof p.ask === "number" ? p.ask : 0, seed: typeof p.seed === "number" ? p.seed : undefined, dark: typeof p.dark === "boolean" ? p.dark : true, start: p.start }
}

// A new size starts a board over only when it no longer fits.
function refit(s: State, w: number, h: number): void {
  s.w = w
  s.h = h
  if (s.wells && s.wells.rows !== wellRows(h)) s.wells = undefined
  if (s.mines) {
    const field = fieldFor(s.mines.size, w, h)
    if (field.cols !== s.mines.cols || field.rows !== s.mines.rows) s.mines = undefined
  }
  if (w >= MIN_COLUMNS && h >= MIN_ROWS) ensure(s)
}

const Puzzles: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    s = { game: asked.game, ask: asked.ask, seed: asked.seed ?? freshSeed(), w, h, paused: false, best: { wells: 0, mines: [0, 0, 0], doubles: 0 }, size: 0, n: 0 }
    if (w >= MIN_COLUMNS && h >= MIN_ROWS) ensure(s, asked.start)
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.onPointer(e => act(surface, st => onPointer(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || asked.game !== s.game || w !== s.w || h !== s.h) {
    // Play pressed again, or a new size: a new state, drawn now.
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    if (w !== next.w || h !== next.h) refit(next, w, h)
    if (asked.ask !== next.ask || asked.game !== next.game) {
      next.ask = asked.ask
      next.game = asked.game
      next.paused = false
      next.wells = undefined
      next.mines = undefined
      next.doubles = undefined
      if (w >= MIN_COLUMNS && h >= MIN_ROWS) ensure(next, asked.start)
    }
    next.n++
    s = next
    surface.setState(s)
  }
  sync(surface, s)
  return draw(surface, s, asked.dark)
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

export default Puzzles
