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

// The games of /play, run here at the surface: the hooks module only draws
// this Client, so a frame never goes through the engine. Everything is drawn
// in text cells, a menu row on top and a hint row below the board.
//
// Snake and the toy box use whole cells. A snake square is two, four or six
// cells wide and half as many tall, so it is square on screen, and the board
// (Small, Medium or Large, in squares) takes the largest that fits the pane.
// An options screen comes before a round and on `o`: size, speed, how much
// fruit, the mode and the snake's colours. Rally and bricks use half cells: each cell is a
// "▀" whose ink is the upper pixel and whose ground the lower, so the court is
// twice as tall in pixels as it is in rows and every pixel is about square.
//
// A clock runs only while something moves: a game waiting for its first key,
// paused, over, or in a window without the focus has none, and closing the
// pane ends the instance and its clock with it.
//
// Snake, rally, bricks and volley wear their backdrops' colours
// (src/themes/arcade.ts and bricks.ts), light or dark as `props.dark` says,
// so pressing Play steps into the scene; without a word, the dark look.

type GameId = "snake" | "rally" | "bricks" | "toys" | "volley"
// The toy box keeps 4 and volley comes in at 5, so the number keys people
// know still pick the same games.
const GAMES: readonly GameId[] = ["snake", "rally", "bricks", "toys", "volley"]
const LABELS: Record<GameId, string> = { snake: "Snake", rally: "Rally", bricks: "Bricks", toys: "Toy box", volley: "Volley" }

// The smallest region a game is drawn in, and the largest the games use: a
// window given over to /play full, where a Large snake board still has room
// for squares four cells wide.
const MIN_COLUMNS = 24
const MIN_ROWS = 10
const MAX_COLUMNS = 160
const MAX_ROWS = 60

type P2 = [number, number]

export type State = {
  game: GameId
  ask: number
  seed: number
  // The region the games were laid out for.
  w: number
  h: number
  paused: boolean
  best: { bricks: number; volley: number }
  // The snake's choices, the options screen while it shows, and the best
  // score for each size and mode ("medium/wrap").
  snakeOptions: SnakeOptions
  snakeMenu?: { row: number }
  snakeBest: Record<string, number>
  snake?: Snake
  rally?: Rally
  bricks?: Bricks
  toys?: Toys
  volley?: Volley
  // Counts redraws, so every setState hands over a new object.
  n: number
  // Seconds of a count of three before a game brought back from a post goes
  // on, so it never jumps straight back to full speed.
  wait?: number
  // When the arcade was last posted, by the wall clock, so a new instance can
  // tell the desktop making it again from a pane opened after a while.
  savedAt?: number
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

const pick = (rnd: () => number, low: number, high: number) => low + Math.floor(rnd() * (high - low + 1))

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

// A line across the board's middle, for "press a key" and "game over".
function banner(c: Canvas, top: number, rows: number, text: string, look: Looks): void {
  const line = ` ${text} `.slice(0, Math.max(0, c.w - 2))
  write(c, Math.max(0, Math.floor((c.w - line.length) / 2)), top + Math.floor(rows / 2), line, look.menu.bannerInk, look.menu.bannerGround, true)
}

// A grid of pixels two to a cell, drawn into the canvas from row `top`.
type Pixels = { w: number; h: number; color: string[] }

function pixels(w: number, h: number, bg: string): Pixels {
  return { w, h, color: new Array<string>(w * h).fill(bg) }
}

function plot(p: Pixels, x: number, y: number, color: string): void {
  const px = Math.floor(x)
  const py = Math.floor(y)
  if (px < 0 || py < 0 || px >= p.w || py >= p.h) return
  p.color[py * p.w + px] = color
}

function blit(c: Canvas, p: Pixels, top: number, left = 0): void {
  for (let row = 0; row * 2 < p.h; row++) {
    for (let x = 0; x < p.w; x++) {
      const upper = p.color[row * 2 * p.w + x] ?? ""
      const lower = p.color[(row * 2 + 1) * p.w + x] ?? upper
      if (upper === lower) put(c, left + x, top + row, " ", "", upper)
      else put(c, left + x, top + row, "▀", upper, lower)
    }
  }
}

// Three by five pixels per digit, for the rally's score.
const DIGITS = ["111101101101111", "010110010010111", "111001111100111", "111001111001111", "101101111001001", "111100111001111", "111100111101111", "111001001001001", "111101111101111", "111101111001111"]

function digits(p: Pixels, x: number, y: number, value: number, color: string): void {
  const text = String(value)
  for (let k = 0; k < text.length; k++) {
    const bits = DIGITS[Number(text[k])] ?? ""
    for (let i = 0; i < 15; i++) if (bits[i] === "1") plot(p, x + k * 4 + (i % 3), y + Math.floor(i / 3), color)
  }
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

// ---------- Looks ----------

// `a` laid over `b` at opacity `t`: how the backdrops draw their dimmed lines.
function mix(a: string, b: string, t: number): string {
  const channel = (hex: string, i: number) => parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16)
  return `#${[0, 1, 2].map(i => Math.round(channel(b, i) + (channel(a, i) - channel(b, i)) * t).toString(16).padStart(2, "0")).join("")}`
}

type MenuLook = { ground: string; ink: string; on: string; onInk: string; status: string; hint: string; bannerInk: string; bannerGround: string }
type SnakePalette = { body: string; alt: string; head: string; eye: string }
type SnakeLook = {
  ground: string
  board: string
  // the second shade of a board of two-cell squares, and the dots of a larger one
  grid: string
  dot: string
  wall: string
  // the dashed edge of a board that wraps
  edge: string
  palettes: Record<SnakeColor, SnakePalette>
  fruit: Record<FruitKind, string>
  // the marks on poison fruit
  mark: string
  portals: readonly [string, string]
}
type RallyLook = { ground: string; line: string; net: string; score: string; ink: string; ball: string }
type BricksLook = { ground: string; wall: string; paddle: string; ball: string }
type VolleyLook = { ground: string; wall: string; floor: string; ball: string; numbers: string; tones: readonly string[]; coral: string }
type Looks = { menu: MenuLook; snake: SnakeLook; rally: RallyLook; bricks: BricksLook; volley: VolleyLook }

// The volley backdrop's pastels by the row a block came in on, and the same
// hues deep enough to carry light numbers on a dark ground.
const PASTELS = ["#bcd5b3", "#efd59e", "#f0b9a8", "#b3cee6", "#d2c4e6"]
const DEEP_PASTELS = ["#4b6a50", "#86703f", "#8a5546", "#45637e", "#61587e"]
const CORAL = "#d8704e"

// The dark looks are the backdrops' dark ones. A few shades sit a hair off
// theirs (the snake's head and body, its first portal, the rally's white
// ball), because tests/play.test.tsx reads the board by these colours. The
// snake's portal pairs are blue and purple, as the backdrop's are.
const DARK_LOOKS: Looks = {
  menu: { ground: "#1b1d21", ink: "#9aa0a6", on: "#e8e8e8", onInk: "#111111", status: "#c8c8c8", hint: "#7d8590", bannerInk: "#111111", bannerGround: "#e8e8e8" },
  snake: {
    ground: "#0b100c",
    board: "#0e1510",
    grid: "#111913",
    dot: "#1f2d23",
    wall: "#24352a",
    edge: "#4b6b52",
    palettes: {
      meadow: { body: "#5fb85f", alt: "#4aa64a", head: "#a6e3a1", eye: "#0c130e" },
      ocean: { body: "#36b3a6", alt: "#2a978c", head: "#a3eee3", eye: "#06201c" },
      dusk: { body: "#9a82ef", alt: "#836bd8", head: "#dacfff", eye: "#150e2b" },
      chalk: { body: "#c9cbc6", alt: "#aeb0ab", head: "#f4f4f0", eye: "#1b1d21" },
    },
    fruit: { apple: "#ff6a5a", lemon: "#ffd75e", orange: "#ff9b3f", star: "#fff3b0", shrink: "#ff5fb0", bane: "#e8e2d0" },
    mark: "#0c130e",
    portals: ["#3fa9f5", "#c58cff"],
  },
  rally: { ground: "#0a0b0c", line: mix("#e8e8e8", "#0a0b0c", 0.5), net: mix("#e8e8e8", "#0a0b0c", 0.35), score: mix("#e8e8e8", "#0a0b0c", 0.2), ink: "#e8e8e8", ball: "#ffffff" },
  bricks: { ground: "#12171e", wall: "#2a3441", paddle: "#e6d3b3", ball: "#f8eddb" },
  volley: { ground: "#151a20", wall: mix("#d9d2c5", "#151a20", 0.28), floor: mix("#d9d2c5", "#151a20", 0.5), ball: "#ebe5d9", numbers: "#f2ece1", tones: DEEP_PASTELS, coral: CORAL },
}

const LIGHT_LOOKS: Looks = {
  menu: { ground: "#e5e0d6", ink: "#6f6a62", on: "#2b2d30", onInk: "#f2f0e9", status: "#3a3936", hint: "#837d73", bannerInk: "#f2f0e9", bannerGround: "#2b2d30" },
  snake: {
    ground: "#eef1e8",
    board: "#e3e9d8",
    grid: "#dde4d1",
    dot: "#c4cfb3",
    wall: "#aebd9b",
    edge: "#8ea07a",
    palettes: {
      meadow: { body: "#4f9a4a", alt: "#3e8639", head: "#2c6629", eye: "#eef1e8" },
      ocean: { body: "#23958a", alt: "#1b7c72", head: "#0f5650", eye: "#eef1e8" },
      dusk: { body: "#7a5fd6", alt: "#664bc0", head: "#41308a", eye: "#eef1e8" },
      chalk: { body: "#686c72", alt: "#565a5f", head: "#2b2d30", eye: "#eef1e8" },
    },
    fruit: { apple: "#e0503f", lemon: "#c99a12", orange: "#e0761c", star: "#a88a08", shrink: "#d6338a", bane: "#2b2d30" },
    mark: "#eef1e8",
    portals: ["#1f97d1", "#8858d4"],
  },
  rally: { ground: "#f2f0e9", line: mix("#2b2d30", "#f2f0e9", 0.5), net: mix("#2b2d30", "#f2f0e9", 0.35), score: mix("#2b2d30", "#f2f0e9", 0.2), ink: "#2b2d30", ball: "#2b2d30" },
  bricks: { ground: "#ece5da", wall: "#cdbfae", paddle: "#3c424b", ball: "#2e333a" },
  volley: { ground: "#f3eee5", wall: mix("#26303a", "#f3eee5", 0.28), floor: mix("#26303a", "#f3eee5", 0.5), ball: "#26303a", numbers: "#26303a", tones: PASTELS, coral: CORAL },
}

// ---------- Snake ----------

type Dir = "up" | "down" | "left" | "right"
const DIRS: readonly Dir[] = ["up", "down", "left", "right"]
const STEP: Record<Dir, P2> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }
const OPPOSITE: Record<Dir, Dir> = { up: "down", down: "up", left: "right", right: "left" }
const ARROWS: Record<string, Dir> = { up: "up", down: "down", left: "left", right: "right", w: "up", s: "down", a: "left", d: "right", k: "up", j: "down", h: "left", l: "right" }

// The choices of the options screen. A mode is the rule a round plays by;
// Shuffle draws one of the others for each round.
type SnakeSize = "small" | "medium" | "large"
type SnakeSpeed = "slow" | "normal" | "fast"
type SnakeFood = "1" | "3" | "5" | "random"
type SnakeRule = "classic" | "walls" | "portals" | "wrap" | "poison" | "moving" | "twin"
type SnakeMode = SnakeRule | "shuffle"
type SnakeColor = "meadow" | "ocean" | "dusk" | "chalk"
export type SnakeOptions = { size: SnakeSize; speed: SnakeSpeed; food: SnakeFood; mode: SnakeMode; color: SnakeColor }

// The board in squares, and the moves a second at the start and at the most.
const SNAKE_SIZES: Record<SnakeSize, P2> = { small: [10, 9], medium: [17, 15], large: [24, 21] }
const SNAKE_SPEEDS: Record<SnakeSpeed, P2> = { slow: [4.5, 8], normal: [7, 12], fast: [10, 16] }
const RULES: readonly SnakeRule[] = ["classic", "walls", "portals", "wrap", "poison", "moving", "twin"]
const MODE_NAMES: Record<SnakeMode, string> = { classic: "Classic", walls: "Walls", portals: "Portals", wrap: "Wrap", poison: "Poison", moving: "Moving food", twin: "Twin", shuffle: "Shuffle" }
const MODE_NOTES: Record<SnakeMode, string> = {
  classic: "eat and grow; keep off the edge and yourself",
  walls: "a wall block appears each time you eat",
  portals: "two pairs of portals: in one, out of its twin",
  wrap: "no walls: off one edge and back on the other",
  poison: "pink − fruit shrinks you, pale × fruit ends it",
  moving: "the fruit drifts a square now and then",
  twin: "each bite swaps which end is the head",
  shuffle: "a different mode every round",
}
const DEFAULT_SNAKE: SnakeOptions = { size: "medium", speed: "normal", food: "1", mode: "classic", color: "meadow" }

type OptionRow = { key: keyof SnakeOptions; label: string; values: readonly string[]; names: Readonly<Record<string, string>> }
const OPTION_ROWS: readonly OptionRow[] = [
  { key: "size", label: "Size", values: ["small", "medium", "large"], names: { small: "Small", medium: "Medium", large: "Large" } },
  { key: "speed", label: "Speed", values: ["slow", "normal", "fast"], names: { slow: "Slow", normal: "Normal", fast: "Fast" } },
  { key: "food", label: "Food", values: ["1", "3", "5", "random"], names: { "1": "1 apple", "3": "3 apples", "5": "5 apples", random: "Random" } },
  { key: "mode", label: "Mode", values: [...RULES, "shuffle"], names: MODE_NAMES },
  { key: "color", label: "Colour", values: ["meadow", "ocean", "dusk", "chalk"], names: { meadow: "Meadow", ocean: "Ocean", dusk: "Dusk", chalk: "Chalk" } },
]
// The row after the choices is Start.
const START_ROW = OPTION_ROWS.length

function optionsOf(value: unknown): SnakeOptions {
  const o: Record<string, string> = { ...DEFAULT_SNAKE }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const row of OPTION_ROWS) {
      const given = (value as Record<string, unknown>)[row.key]
      if (typeof given === "string" && row.values.includes(given)) o[row.key] = given
    }
  }
  return o as SnakeOptions
}

const bestKeyOf = (size: SnakeSize, rule: SnakeRule) => `${size}/${rule}`
const BEST_KEY = /^(small|medium|large)\/(classic|walls|portals|wrap|poison|moving|twin)$/

function bestOf(value: unknown): Record<string, number> {
  const best: Record<string, number> = {}
  if (value === null || typeof value !== "object" || Array.isArray(value)) return best
  for (const [key, score] of Object.entries(value as Record<string, unknown>)) {
    if (BEST_KEY.test(key) && typeof score === "number" && Number.isFinite(score) && score > 0) best[key] = Math.floor(score)
  }
  return best
}

// Fruit: three kinds of plain fruit worth one, two and three, a star worth
// five that does not stay long, and in Poison mode two that hurt.
type FruitKind = "apple" | "lemon" | "orange" | "star" | "shrink" | "bane"
const PLAIN: readonly FruitKind[] = ["apple", "lemon", "orange"]
const POINTS: Record<FruitKind, number> = { apple: 1, lemon: 2, orange: 3, star: 5, shrink: -1, bane: 0 }
// Ticks a fruit stays before it goes, to come back somewhere else.
const LIFE: Partial<Record<FruitKind, number>> = { star: 50, shrink: 90, bane: 90 }
const isPoison = (kind: FruitKind) => kind === "shrink" || kind === "bane"

type Fruit = { at: P2; kind: FruitKind; age: number }

type Snake = {
  // What the round was started with; the mode is the rule Shuffle drew.
  size: SnakeSize
  speed: SnakeSpeed
  rule: SnakeRule
  // The board in squares, inside its frame.
  cols: number
  rows: number
  body: P2[]
  dir: Dir
  queue: Dir[]
  fruit: Fruit[]
  // The plain fruit kept on the board, and the kinds this round grows.
  want: number
  orchard: FruitKind[]
  walls: P2[]
  // Portal pairs, end to end: 0 and 1 are a pair, 2 and 3 the other.
  portals: P2[]
  grow: number
  score: number
  eaten: number
  phase: "ready" | "run" | "over"
  end: "" | "crash" | "poison" | "short"
  // Ticks the pair last gone through stays lit, and which pair that is.
  flash: number
  lit: number
  // Ticks the snake waits after Twin turns it round, to give a beat to steer.
  hold: number
}

const isAt = (a: P2, x: number, y: number) => a[0] === x && a[1] === y
const has = (list: readonly P2[], x: number, y: number) => list.some(at => isAt(at, x, y))
const apart = (a: P2, x: number, y: number) => Math.abs(a[0] - x) + Math.abs(a[1] - y)
const inBoard = (s: Snake, x: number, y: number) => x >= 0 && y >= 0 && x < s.cols && y < s.rows

function snakeTaken(s: Snake, x: number, y: number): boolean {
  return has(s.body, x, y) || has(s.walls, x, y) || has(s.portals, x, y) || s.fruit.some(fruit => isAt(fruit.at, x, y))
}

// The squares straight ahead of the head, the way it is going.
function aheadOf(s: Snake, count: number): P2[] {
  const head = s.body[0] ?? [0, 0]
  const [dx, dy] = STEP[s.dir]
  return Array.from({ length: count }, (_, k): P2 => [head[0] + dx * (k + 1), head[1] + dy * (k + 1)])
}

// A random free square that passes `isOk`, or none on a full board.
function freeSquare(s: Snake, rnd: () => number, isOk: (x: number, y: number) => boolean = () => true): P2 | undefined {
  for (let tries = 0; tries < 300; tries++) {
    const x = pick(rnd, 0, s.cols - 1)
    const y = pick(rnd, 0, s.rows - 1)
    if (!snakeTaken(s, x, y) && isOk(x, y)) return [x, y]
  }
  const count = s.cols * s.rows
  const from = pick(rnd, 0, count - 1)
  for (let i = 0; i < count; i++) {
    const k = (from + i) % count
    const x = k % s.cols
    const y = Math.floor(k / s.cols)
    if (!snakeTaken(s, x, y) && isOk(x, y)) return [x, y]
  }
  return undefined
}

// Four long, somewhere in the middle half, facing a random way with room ahead.
function placeStart(s: Snake, rnd: () => number): void {
  for (let tries = 0; tries < 200; tries++) {
    const dir = DIRS[pick(rnd, 0, 3)] ?? "right"
    const [dx, dy] = STEP[dir]
    const x = pick(rnd, Math.floor(s.cols / 4), Math.ceil((s.cols * 3) / 4) - 1)
    const y = pick(rnd, Math.floor(s.rows / 4), Math.ceil((s.rows * 3) / 4) - 1)
    const body = [0, 1, 2, 3].map((k): P2 => [x - dx * k, y - dy * k])
    const room = [1, 2, 3, 4].every(k => inBoard(s, x + dx * k, y + dy * k))
    if (room && body.every(([bx, by]) => inBoard(s, bx, by))) {
      s.body = body
      s.dir = dir
      return
    }
  }
  const y = Math.floor(s.rows / 2)
  s.body = [[3, y], [2, y], [1, y], [0, y]]
  s.dir = "right"
}

// A wall block well clear of the head and the way it is going, and never
// boxing a fruit in on a side.
function addWall(s: Snake, rnd: () => number): void {
  const head = s.body[0] ?? [0, 0]
  const ahead = aheadOf(s, 5)
  const spot = freeSquare(s, rnd, (x, y) => apart(head, x, y) >= 3 && !has(ahead, x, y) && !s.fruit.some(fruit => apart(fruit.at, x, y) === 1))
  if (spot !== undefined) s.walls.push(spot)
}

// Two pairs, each end a square clear of the edge and three from any other
// portal, the first pair across the board, the second up and down it.
function placePortals(s: Snake, rnd: () => number): void {
  const head = s.body[0] ?? [0, 0]
  const ahead = aheadOf(s, 4)
  const halves: ((x: number, y: number) => boolean)[] = [
    x => x < s.cols / 2,
    x => x >= s.cols / 2,
    (_, y) => y < s.rows / 2,
    (_, y) => y >= s.rows / 2,
  ]
  for (const half of halves) {
    const isOk = (x: number, y: number) =>
      x >= 1 && y >= 1 && x <= s.cols - 2 && y <= s.rows - 2 && apart(head, x, y) >= 3 && !has(ahead, x, y) && s.portals.every(portal => apart(portal, x, y) >= 3)
    const spot = freeSquare(s, rnd, (x, y) => isOk(x, y) && half(x, y)) ?? freeSquare(s, rnd, isOk)
    if (spot === undefined) break
    s.portals.push(spot)
  }
  // A lone end has nowhere to lead.
  if (s.portals.length % 2 === 1) s.portals.pop()
}

// The plain kinds this round grows: two or three of them, most often the first.
function orchardOf(rnd: () => number): FruitKind[] {
  const kinds = [...PLAIN]
  for (let i = kinds.length - 1; i > 0; i--) {
    const j = pick(rnd, 0, i)
    const swap = kinds[i] as FruitKind
    kinds[i] = kinds[j] as FruitKind
    kinds[j] = swap
  }
  return kinds.slice(0, pick(rnd, 2, 3))
}

function plainKind(s: Snake, rnd: () => number): FruitKind {
  if (rnd() < 0.06) return "star"
  const weights = [0.6, 0.3, 0.1].slice(0, s.orchard.length)
  let r = rnd() * weights.reduce((sum, each) => sum + each, 0)
  for (let i = 0; i < s.orchard.length; i++) {
    r -= weights[i] ?? 0
    if (r < 0) return s.orchard[i] ?? "apple"
  }
  return s.orchard[0] ?? "apple"
}

// A fruit somewhere free and not right at the head; poison never in its path.
function spawn(s: Snake, rnd: () => number, kind: FruitKind): boolean {
  const head = s.body[0] ?? [0, 0]
  const ahead = isPoison(kind) ? aheadOf(s, 3) : []
  const at = freeSquare(s, rnd, (x, y) => apart(head, x, y) >= (isPoison(kind) ? 3 : 2) && !has(ahead, x, y))
  if (at === undefined) return false
  s.fruit.push({ at, kind, age: 0 })
  return true
}

// Keeps the plain fruit at the count chosen, and in Poison mode some poison too.
function refill(s: Snake, rnd: () => number): void {
  for (let guard = 0; guard < 10 && s.fruit.filter(fruit => !isPoison(fruit.kind)).length < s.want; guard++) {
    if (!spawn(s, rnd, plainKind(s, rnd))) break
  }
  if (s.rule !== "poison") return
  const poison = 1 + Math.floor(s.want / 2)
  for (let guard = 0; guard < 10 && s.fruit.filter(fruit => isPoison(fruit.kind)).length < poison; guard++) {
    if (!spawn(s, rnd, rnd() < 0.6 ? "shrink" : "bane")) break
  }
}

// The board a size plays on in a region: the size chosen, cut to the pane
// when even two-cell squares would not fit it. The options screen shows this.
function boardOf(size: SnakeSize, columns: number, rows: number): P2 {
  const [wide, tall] = SNAKE_SIZES[size]
  return [clamp(wide, 6, Math.floor((columns - 2 * FRAME_X) / 2)), clamp(tall, 5, rows - 2 * FRAME_Y)]
}

// A new round: its own start, fruit kinds, walls and portals from the seed,
// on the board its size plays on in this pane.
function newSnake(o: SnakeOptions, columns: number, rows: number, rnd: () => number, last?: SnakeRule): Snake {
  const [cols, tall] = boardOf(o.size, columns, rows)
  const others = RULES.filter(rule => rule !== last)
  const rule = o.mode === "shuffle" ? (others[pick(rnd, 0, others.length - 1)] ?? "classic") : o.mode
  const s: Snake = {
    size: o.size,
    speed: o.speed,
    rule,
    cols,
    rows: tall,
    body: [],
    dir: "right",
    queue: [],
    fruit: [],
    want: o.food === "random" ? pick(rnd, 1, 5) : Number(o.food),
    orchard: orchardOf(rnd),
    walls: [],
    portals: [],
    grow: 0,
    score: 0,
    eaten: 0,
    phase: "ready",
    end: "",
    flash: 0,
    lit: 0,
    hold: 0,
  }
  placeStart(s, rnd)
  if (rule === "walls") for (let i = pick(rnd, 1, 3); i > 0; i--) addWall(s, rnd)
  if (rule === "portals") placePortals(s, rnd)
  refill(s, rnd)
  return s
}

const newRound = (st: State, rnd: () => number): Snake => newSnake(st.snakeOptions, st.w, st.h - 2, rnd, st.snake?.rule)

// Moves a second, rising as it eats.
function snakeMs(s: Snake): number {
  const [start, most] = SNAKE_SPEEDS[s.speed]
  return Math.round(1000 / Math.min(most, start + s.eaten * 0.3))
}

function record(s: Snake, best: Record<string, number>): void {
  const key = bestKeyOf(s.size, s.rule)
  if (s.score > (best[key] ?? 0)) best[key] = s.score
}

function over(s: Snake, best: Record<string, number>, why: Snake["end"]): void {
  s.phase = "over"
  s.end = why
  record(s, best)
}

// Twin: the tail becomes the head, heading away from the rest of it.
function swapEnds(s: Snake): void {
  s.body.reverse()
  const head = s.body[0]
  const neck = s.body[1]
  const dx = head && neck ? head[0] - neck[0] : 0
  const dy = head && neck ? head[1] - neck[1] : 0
  s.dir = DIRS.find(dir => STEP[dir][0] === dx && STEP[dir][1] === dy) ?? OPPOSITE[s.dir]
  s.queue = []
  s.hold = 2
}

// The head has just come onto a fruit (the tail has not moved yet).
function eat(s: Snake, fruit: Fruit, best: Record<string, number>, rnd: () => number): void {
  if (fruit.kind === "bane") return over(s, best, "poison")
  if (fruit.kind === "shrink") {
    // Two squares shorter once the tail moves on; under two squares is the end.
    if (s.body.length - 3 < 2) return over(s, best, "short")
    s.body.splice(-2, 2)
    s.grow = 0
    s.score = Math.max(0, s.score + POINTS.shrink)
    return
  }
  s.score += POINTS[fruit.kind]
  s.eaten++
  s.grow += 2
  record(s, best)
  if (s.rule === "walls") addWall(s, rnd)
  if (s.rule === "twin") swapEnds(s)
}

// Fruit ages, a star or a poison whose time is up goes, and in Moving food
// mode a fruit now and then steps to a free square beside it.
function ageFruit(s: Snake, rnd: () => number): void {
  for (const fruit of s.fruit) fruit.age++
  s.fruit = s.fruit.filter(fruit => fruit.age < (LIFE[fruit.kind] ?? Number.MAX_SAFE_INTEGER))
  if (s.rule !== "moving") return
  for (const fruit of s.fruit) {
    if (rnd() >= 1 / 7) continue
    const steps = DIRS.map((dir): P2 => [fruit.at[0] + STEP[dir][0], fruit.at[1] + STEP[dir][1]]).filter(([x, y]) => inBoard(s, x, y) && !snakeTaken(s, x, y))
    const to = steps[pick(rnd, 0, steps.length - 1)]
    if (to !== undefined) fruit.at = to
  }
}

// Read through a call, since eating can end the round.
const isOver = (s: Snake) => s.phase === "over"

function stepSnake(s: Snake, best: Record<string, number>, rnd: () => number): void {
  if (s.phase !== "run") return
  if (s.hold > 0) {
    s.hold--
    return
  }
  if (s.flash > 0) s.flash--
  const turn = s.queue.shift()
  if (turn !== undefined) s.dir = turn
  const [dx, dy] = STEP[s.dir]
  const head = s.body[0] ?? [0, 0]
  let nx = head[0] + dx
  let ny = head[1] + dy
  // Into one portal and out of its twin, still heading the same way.
  for (let hop = 0; hop < 4; hop++) {
    const entered = s.portals.findIndex(portal => isAt(portal, nx, ny))
    if (entered < 0) break
    const exit = s.portals[entered ^ 1] ?? [nx, ny]
    nx = exit[0] + dx
    ny = exit[1] + dy
    s.flash = 3
    s.lit = entered >> 1
  }
  if (s.rule === "wrap") {
    nx = (nx + s.cols) % s.cols
    ny = (ny + s.rows) % s.rows
  }
  // The tail moves out of the way this step unless the snake is growing.
  const body = s.grow > 0 ? s.body : s.body.slice(0, -1)
  if (!inBoard(s, nx, ny) || has(s.walls, nx, ny) || has(body, nx, ny)) return over(s, best, "crash")
  s.body.unshift([nx, ny])
  const bite = s.fruit.findIndex(fruit => isAt(fruit.at, nx, ny))
  if (bite >= 0) {
    const [fruit] = s.fruit.splice(bite, 1)
    if (fruit !== undefined) eat(s, fruit, best, rnd)
    if (isOver(s)) return
  }
  if (s.grow > 0) s.grow--
  else s.body.pop()
  ageFruit(s, rnd)
  refill(s, rnd)
}

function changeOption(o: SnakeOptions, row: number, step: number): void {
  const option = OPTION_ROWS[row]
  if (option === undefined) return
  const values = option.values
  const at = values.indexOf(o[option.key])
  ;(o as Record<string, string>)[option.key] = values[(at + step + values.length) % values.length] ?? values[0] ?? ""
}

// Starts a round from the options screen.
function startSnake(st: State, rnd: () => number): void {
  st.snake = newRound(st, rnd)
  st.snakeMenu = undefined
  st.paused = false
}

function snakeMenuKey(st: State, menu: { row: number }, key: string, rnd: () => number): boolean {
  const rows = OPTION_ROWS.length + 1
  const dir = ARROWS[key]
  if (dir === "up" || dir === "down") {
    menu.row = (menu.row + (dir === "up" ? rows - 1 : 1)) % rows
    return true
  }
  if (dir === "left" || dir === "right") {
    if (menu.row >= START_ROW) return false
    changeOption(st.snakeOptions, menu.row, dir === "left" ? -1 : 1)
    return true
  }
  if (key === "return" || key === "enter" || key === " ") {
    startSnake(st, rnd)
    return true
  }
  // Back to the round the screen was opened over, still paused.
  if (key === "o" && st.snake !== undefined) {
    st.snakeMenu = undefined
    return true
  }
  return false
}

function snakeKey(st: State, key: string, rnd: () => number): boolean {
  if (st.snakeMenu !== undefined) return snakeMenuKey(st, st.snakeMenu, key, rnd)
  const s = st.snake
  if (s === undefined) {
    st.snakeMenu = { row: 0 }
    return true
  }
  if (key === "o") {
    st.snakeMenu = { row: 0 }
    if (s.phase === "run") st.paused = true
    return true
  }
  if (key === "p") {
    st.paused = !st.paused
    return true
  }
  if (key === "r" || (s.phase === "over" && (key === "return" || key === "enter"))) {
    st.snake = newRound(st, rnd)
    st.paused = false
    return true
  }
  if (st.paused) return false
  const dir = ARROWS[key]
  if (dir === undefined || s.phase === "over") return false
  const last = s.queue[s.queue.length - 1] ?? s.dir
  if (s.phase === "ready") {
    s.phase = "run"
    if (dir !== OPPOSITE[s.dir]) s.queue.push(dir)
    return true
  }
  if (dir === last || dir === OPPOSITE[last] || s.queue.length >= 3) return false
  s.queue.push(dir)
  return true
}

// ---------- Snake: drawing ----------

// The frame around the board: two cells across on the sides and a row
// above and below, about as thick both ways on screen.
const FRAME_X = 2
const FRAME_Y = 1
// Cells across and down a square, largest first.
const SQUARES: readonly P2[] = [
  [6, 3],
  [4, 2],
  [2, 1],
]

type Fit = { cw: number; ch: number; left: number; top: number }

// The largest squares that fit the board and its frame in the region, and
// where the board's first square sits so that it is centred.
function fitSnake(cols: number, rows: number, w: number, h: number): Fit {
  const [cw, ch] = SQUARES.find(([x, y]) => cols * x + 2 * FRAME_X <= w && rows * y + 2 * FRAME_Y <= h) ?? [2, 1]
  return { cw, ch, left: Math.floor((w - cols * cw) / 2), top: Math.floor((h - rows * ch) / 2) }
}

const fitsAtAll = (cols: number, rows: number, w: number, h: number) => cols * 2 + 2 * FRAME_X <= w && rows + 2 * FRAME_Y <= h

// Each shape by the rows of a square (one, two or three); a space leaves the
// board showing.
type Shape = "round" | "oval" | "small" | "star" | "minus" | "cross" | "ring"
const SHAPES: Record<Shape, readonly (readonly string[])[]> = {
  round: [["▐▌"], ["▗██▖", "▝██▘"], [" ▗██▖ ", "▐████▌", " ▝██▘ "]],
  oval: [["▐▌"], ["▄██▄", "▀██▀"], ["▗████▖", "██████", "▝████▘"]],
  small: [["▗▖"], [" ▗▖ ", " ▝▘ "], ["  ▄▄  ", " ▐██▌ ", "  ▀▀  "]],
  star: [["◆◆"], ["▗▟▙▖", "▝▜▛▘"], ["  ▟▙  ", " ▐██▌ ", "  ▜▛  "]],
  minus: [["−−"], [" ▁▁ ", " ▔▔ "], ["      ", " ──── ", "      "]],
  cross: [["××"], [" ╲╱ ", " ╱╲ "], [" ╲  ╱ ", "  ><  ", " ╱  ╲ "]],
  ring: [["()"], ["╭──╮", "╰──╯"], ["╭────╮", "│    │", "╰────╯"]],
}
const FRUIT_SHAPES: Record<FruitKind, Shape> = { apple: "round", lemon: "oval", orange: "small", star: "star", shrink: "minus", bane: "cross" }

const shapeOf = (shape: Shape, ch: number): readonly string[] => SHAPES[shape][ch - 1] ?? SHAPES[shape][0] ?? []

// Where a head's two eyes sit in its square, at its front.
function eyesOf(dir: Dir, cw: number, ch: number): P2[] {
  if (dir === "right") return [[cw - 2, 0], [cw - 2, ch - 1]]
  if (dir === "left") return [[1, 0], [1, ch - 1]]
  if (dir === "up") return [[1, 0], [cw - 2, 0]]
  return [[1, ch - 1], [cw - 2, ch - 1]]
}

function drawSnake(c: Canvas, st: State, s: Snake, top: number, rows: number, look: Looks): void {
  const SNAKE = look.snake
  const palette = SNAKE.palettes[st.snakeOptions.color]
  const { cw, ch, left, top: down } = fitSnake(s.cols, s.rows, c.w, rows)
  const y0 = top + down
  const wide = s.cols * cw
  const tall = s.rows * ch
  for (let y = top; y < top + rows; y++) for (let x = 0; x < c.w; x++) put(c, x, y, " ", "", SNAKE.ground)
  // The frame: solid, or dashed where the edges wrap.
  for (let y = y0 - FRAME_Y; y < y0 + tall + FRAME_Y; y++) {
    for (let x = left - FRAME_X; x < left + wide + FRAME_X; x++) {
      if (s.rule !== "wrap") put(c, x, y, " ", "", SNAKE.wall)
      else if (y < y0 || y >= y0 + tall) put(c, x, y, "╌", SNAKE.edge, SNAKE.ground)
      else put(c, x, y, x === left - 1 || x === left + wide ? "╎" : " ", SNAKE.edge, SNAKE.ground)
    }
  }
  // The board: two-cell squares alternate faintly, as the backdrop's grid
  // lines read; larger ones carry a dot where four squares meet.
  for (let y = 0; y < tall; y++) {
    for (let x = 0; x < wide; x++) {
      const gx = Math.floor(x / cw)
      const gy = Math.floor(y / ch)
      if (cw === 2) put(c, left + x, y0 + y, " ", "", (gx + gy) % 2 === 0 ? SNAKE.board : SNAKE.grid)
      else put(c, left + x, y0 + y, x % cw === 0 && y % ch === 0 && gx > 0 && gy > 0 ? "·" : " ", SNAKE.dot, SNAKE.board)
    }
  }
  const square = (at: P2, lines: readonly string[], fg: string, bg?: string, bold?: boolean) => {
    for (let r = 0; r < ch; r++) write(c, left + at[0] * cw, y0 + at[1] * ch + r, (lines[r] ?? "").padEnd(cw).slice(0, cw), fg, bg, bold)
  }
  const fill = (at: P2, bg: string) => square(at, [], "", bg)
  for (const wall of s.walls) fill(wall, SNAKE.wall)
  for (const fruit of s.fruit) {
    const shape = shapeOf(FRUIT_SHAPES[fruit.kind], ch)
    const color = SNAKE.fruit[fruit.kind]
    const life = LIFE[fruit.kind]
    // A star blinks as its time runs out.
    const fading = fruit.kind === "star" && life !== undefined && fruit.age > life - 12 && fruit.age % 2 === 1
    if (isPoison(fruit.kind)) square(fruit.at, shape, SNAKE.mark, color, true)
    else square(fruit.at, shape, fading ? mix(color, SNAKE.board, 0.45) : color)
  }
  s.portals.forEach((portal, i) => {
    const pair = i >> 1
    const color = SNAKE.portals[pair] ?? "#ffffff"
    const ring = shapeOf("ring", ch)
    if (s.flash > 0 && s.lit === pair) square(portal, ring, SNAKE.board, color, true)
    else square(portal, ring, color, undefined, true)
  })
  for (let i = s.body.length - 1; i >= 0; i--) {
    const part = s.body[i]
    if (part === undefined) continue
    if (i > 0) {
      fill(part, i % 2 === 0 ? palette.alt : palette.body)
      continue
    }
    if (cw === 2) {
      square(part, ["••"], palette.eye, palette.head, true)
      continue
    }
    fill(part, palette.head)
    for (const [ex, ey] of eyesOf(s.dir, cw, ch)) put(c, left + part[0] * cw + ex, y0 + part[1] * ch + ey, "•", palette.eye, palette.head, true)
  }
  const why = s.end === "poison" ? "poisoned" : s.end === "short" ? "shrunk away" : "game over"
  const said = st.paused ? "paused · p resumes" : s.phase === "ready" ? "an arrow key starts" : s.phase === "over" ? `${why} · ${s.score} points · r again · o options` : ""
  if (said === "") return
  // Across the middle, or the nearest row that hides nothing on the board,
  // or at least not the snake.
  const span = Math.min(c.w - 2, said.length + 2)
  const from = Math.floor((c.w - span) / 2)
  const clearOf = (squares: readonly P2[]) => (y: number) => !squares.some(([x, row]) => y >= y0 + row * ch && y < y0 + (row + 1) * ch && left + (x + 1) * cw > from && left + x * cw < from + span)
  const middle = y0 + Math.floor(tall / 2)
  const rowsBy = Array.from({ length: tall }, (_, i) => y0 + i).sort((p, q) => Math.abs(p - middle) - Math.abs(q - middle))
  const everything = [...s.body, ...s.portals, ...s.walls, ...s.fruit.map(fruit => fruit.at)]
  banner(c, rowsBy.find(clearOf(everything)) ?? rowsBy.find(clearOf(s.body)) ?? middle, 1, said, look)
}

// The options screen's lines: the five choices and Start always, then as
// the board has room the title, the mode's note, the best score and blank
// rows between.
type MenuLine = { text: string; x: number; y: number; row?: number; tone: "title" | "option" | "start" | "note" }
const MENU_LABEL = 7
const MENU_NAME = 11
const MENU_WIDTH = 30

function bestLine(st: State): string {
  const o = st.snakeOptions
  const size = OPTION_ROWS[0]?.names[o.size] ?? o.size
  if (o.mode === "shuffle") {
    const most = Math.max(0, ...RULES.map(rule => st.snakeBest[bestKeyOf(o.size, rule)] ?? 0))
    return `best ${most} on ${size}, any mode`
  }
  return `best ${st.snakeBest[bestKeyOf(o.size, o.mode)] ?? 0} on ${size} ${MODE_NAMES[o.mode]}`
}

function snakeMenuLines(st: State): MenuLine[] {
  const o = st.snakeOptions
  const rows = st.h - 2
  type Plan = { text: string; row?: number; tone: MenuLine["tone"]; drop: number }
  const options: Plan[] = OPTION_ROWS.map((option, row) => {
    const value = o[option.key]
    // The board this pane really gives the size, which can be cut from its full one.
    const [wide, tall] = boardOf(o.size, st.w, rows)
    const extra = option.key === "size" ? `  ${wide} × ${tall}` : ""
    return { text: `${option.label.padEnd(MENU_LABEL)}‹ ${(option.names[value] ?? value).padEnd(MENU_NAME)} ›${extra}`, row, tone: "option", drop: 0 }
  })
  const blank = (drop: number): Plan => ({ text: "", tone: "note", drop })
  let plan: Plan[] = [
    { text: "Snake", tone: "title", drop: 3 },
    blank(5),
    ...options,
    blank(4),
    { text: "▶ Start", row: START_ROW, tone: "start", drop: 0 },
    blank(6),
    { text: MODE_NOTES[o.mode], tone: "note", drop: 1 },
    { text: bestLine(st), tone: "note", drop: 2 },
  ]
  // A note too wide for the pane goes rather than ends mid-word.
  plan = plan.filter(line => line.tone !== "note" || line.text.length <= st.w - 2)
  for (let drop = 6; drop > 0 && plan.length > rows; drop--) plan = plan.filter(line => line.drop !== drop)
  const x = Math.max(1, Math.floor((st.w - MENU_WIDTH) / 2))
  const y = 1 + Math.max(0, Math.floor((rows - plan.length) / 2))
  return plan.flatMap((line, i): MenuLine[] => {
    if (line.text === "") return []
    const at = line.tone === "option" || line.tone === "start" ? x : Math.max(0, Math.floor((st.w - line.text.length) / 2))
    return [{ text: line.text, x: at, y: y + i, tone: line.tone, ...(line.row === undefined ? {} : { row: line.row }) }]
  })
}

function drawSnakeMenu(c: Canvas, st: State, top: number, rows: number, look: Looks): void {
  const SNAKE = look.snake
  const MENU = look.menu
  for (let y = top; y < top + rows; y++) for (let x = 0; x < c.w; x++) put(c, x, y, " ", "", SNAKE.ground)
  const selected = st.snakeMenu?.row
  for (const line of snakeMenuLines(st)) {
    if (line.tone === "title") write(c, line.x, line.y, line.text, MENU.status, SNAKE.ground, true)
    else if (line.tone === "note") write(c, line.x, line.y, line.text.slice(0, Math.max(0, c.w - line.x)), MENU.hint, SNAKE.ground)
    else if (line.row === selected) write(c, line.x - 1, line.y, ` ${line.text} `, MENU.onInk, MENU.on, true)
    else {
      write(c, line.x, line.y, line.text, MENU.status, SNAKE.ground, line.tone === "start")
      if (line.tone === "option") write(c, line.x, line.y, line.text.slice(0, MENU_LABEL), MENU.ink, SNAKE.ground)
    }
    // A swatch of the snake's colours beside its row: body, body, head.
    if (line.row === OPTION_ROWS.findIndex(option => option.key === "color")) {
      const palette = SNAKE.palettes[st.snakeOptions.color]
      const x = line.x + line.text.length + 2
      write(c, x, line.y, "  ", "", palette.body)
      write(c, x + 2, line.y, "  ", "", palette.alt)
      write(c, x + 4, line.y, "••", palette.eye, palette.head, true)
    }
  }
}

// A press on the options screen: on a choice's name or arrows it changes,
// on its label it is picked, and on Start the round starts.
function snakeMenuPointer(st: State, menu: { row: number }, e: ClientPointerEvent, rnd: () => number): boolean {
  if (e.type !== "down") return false
  const line = snakeMenuLines(st).find(each => each.y === e.y && each.row !== undefined && e.x >= each.x - 1 && e.x <= each.x + each.text.length)
  if (line?.row === undefined) return false
  menu.row = line.row
  if (line.row === START_ROW) {
    startSnake(st, rnd)
    return true
  }
  const before = line.x + MENU_LABEL
  if (e.x >= before - 1) changeOption(st.snakeOptions, line.row, e.x <= before + 1 ? -1 : 1)
  return true
}

// ---------- Rally ----------

const RALLY_TO = 7
const CPU_SPEED = 0.9
const MAX_BALL = 2.6

type Rally = {
  // The court in pixels, and the paddles' height.
  pw: number
  ph: number
  size: number
  // The paddles' top pixel: the person's on the left, the computer's on the right.
  you: number
  cpu: number
  bx: number
  by: number
  vx: number
  vy: number
  // How far off the computer aims at the ball, chosen at each return.
  aim: number
  // Ticks the ball blinks at the center before a serve.
  wait: number
  score: P2
  phase: "ready" | "serve" | "play" | "over"
}

function newRally(columns: number, rows: number): Rally {
  const ph = rows * 2
  const size = clamp(Math.round(ph / 5), 4, 10)
  const middle = (ph - size) / 2
  return { pw: columns, ph, size, you: middle, cpu: middle, bx: columns / 2, by: ph / 2, vx: 0, vy: 0, aim: 0, wait: 0, score: [0, 0], phase: "ready" }
}

function serve(r: Rally, toward: 1 | -1, rnd: () => number): void {
  const speed = clamp(r.pw / 48, 0.9, 1.6)
  r.bx = r.pw / 2
  r.by = r.ph / 2 + (rnd() - 0.5) * r.ph * 0.4
  r.vx = toward * speed
  r.vy = (rnd() - 0.5) * speed
  r.aim = 0
  r.wait = 10
  r.phase = "serve"
}

function point(r: Rally, winner: 0 | 1, rnd: () => number): void {
  r.score[winner]++
  if (r.score[winner] >= RALLY_TO) {
    r.phase = "over"
    return
  }
  // The side that lost the point gets the ball.
  serve(r, winner === 0 ? 1 : -1, rnd)
}

function stepRally(r: Rally, rnd: () => number): void {
  // The computer follows the ball on its way over, a little off, and drifts
  // home while it goes the other way. It is quick, not perfect.
  const goal = r.phase === "play" && r.vx > 0 ? r.by + r.aim - r.size / 2 : (r.ph - r.size) / 2
  r.cpu = clamp(r.cpu + clamp(goal - r.cpu, -CPU_SPEED, CPU_SPEED), 1, r.ph - 1 - r.size)
  if (r.phase === "serve") {
    r.wait--
    if (r.wait <= 0) r.phase = "play"
    return
  }
  if (r.phase !== "play") return
  const steps = Math.ceil(Math.max(Math.abs(r.vx), Math.abs(r.vy)) / 0.5)
  for (let i = 0; i < steps; i++) {
    let nx = r.bx + r.vx / steps
    let ny = r.by + r.vy / steps
    if (ny < 1) {
      ny = 2 - ny
      r.vy = Math.abs(r.vy)
    }
    if (ny >= r.ph - 1) {
      ny = 2 * (r.ph - 1) - ny - 0.001
      r.vy = -Math.abs(r.vy)
    }
    const hit = (top: number) => ny >= top - 0.5 && ny <= top + r.size + 0.5
    // The angle off a paddle follows where on it the ball lands.
    const bounce = (top: number) => {
      const off = clamp((ny - (top + r.size / 2)) / (r.size / 2), -1, 1)
      const speed = Math.min(MAX_BALL, Math.abs(r.vx) * 1.05)
      r.vy = off * speed * 0.95
      return speed
    }
    if (r.vx < 0 && r.bx >= 2 && nx < 2 && hit(r.you)) {
      nx = 4 - nx
      r.vx = bounce(r.you)
      r.aim = (rnd() * 2 - 1) * r.size * 0.62
    } else if (r.vx > 0 && r.bx < r.pw - 2 && nx >= r.pw - 2 && hit(r.cpu)) {
      nx = 2 * (r.pw - 2) - nx - 0.001
      r.vx = -bounce(r.cpu)
    }
    r.bx = nx
    r.by = ny
    if (r.bx < 0) return point(r, 1, rnd)
    if (r.bx >= r.pw) return point(r, 0, rnd)
  }
}

function rallyMove(r: Rally, top: number): void {
  r.you = clamp(top, 1, r.ph - 1 - r.size)
}

function rallyKey(st: State, r: Rally, key: string, rnd: () => number): boolean {
  if (key === "r") {
    st.rally = newRally(st.w, st.h - 2)
    return true
  }
  const dir = ARROWS[key]
  if (dir === "up" || dir === "down") {
    rallyMove(r, r.you + (dir === "up" ? -2 : 2))
    if (r.phase === "ready") serve(r, 1, rnd)
    return true
  }
  if (r.phase === "ready" && (key === " " || key === "space" || key === "return")) {
    serve(r, 1, rnd)
    return true
  }
  return false
}

function drawRally(c: Canvas, r: Rally, top: number, paused: boolean, look: Looks): void {
  const RALLY = look.rally
  const p = pixels(r.pw, r.ph, RALLY.ground)
  for (let x = 0; x < r.pw; x++) {
    plot(p, x, 0, RALLY.line)
    plot(p, x, r.ph - 1, RALLY.line)
  }
  const middle = Math.floor(r.pw / 2)
  for (let y = 2; y < r.ph - 2; y++) if (Math.floor(y / 2) % 2 === 0) plot(p, middle, y, RALLY.net)
  digits(p, middle - 3 - String(r.score[0]).length * 4, 3, r.score[0], RALLY.score)
  digits(p, middle + 3, 3, r.score[1], RALLY.score)
  for (let i = 0; i < r.size; i++) {
    plot(p, 1, Math.round(r.you) + i, RALLY.ink)
    plot(p, r.pw - 2, Math.round(r.cpu) + i, RALLY.ink)
  }
  if (r.phase === "play" || (r.phase === "serve" && r.wait % 4 < 2)) plot(p, r.bx, r.by, RALLY.ball)
  blit(c, p, top)
  const rows = Math.ceil(r.ph / 2)
  if (paused) banner(c, top, rows, "paused · p resumes", look)
  else if (r.phase === "ready") banner(c, top, rows, "up/down or the mouse · a key serves", look)
  else if (r.phase === "over") banner(c, top, rows, `${r.score[0] > r.score[1] ? "you win" : "the computer wins"} ${r.score[0]}-${r.score[1]} · r for a rematch`, look)
}

// ---------- Bricks ----------

// A brick: its left pixel, top pixel, width, and which clay it is. Each is
// two pixels tall with a pixel of mortar round it, laid in running bond.
type Brick = [number, number, number, number]
const CLAY = ["#b65a40", "#a74f38", "#c06a4d", "#9d4733", "#b9613f"]

type Bricks = {
  pw: number
  ph: number
  size: number
  px: number
  bx: number
  by: number
  vx: number
  vy: number
  speed: number
  wall: Brick[]
  score: number
  lives: number
  level: number
  phase: "ready" | "play" | "over"
}

function buildWall(pw: number, ph: number, rnd: () => number): Brick[] {
  const rows = clamp(Math.floor((ph * 0.4) / 3), 3, 6)
  const wall: Brick[] = []
  for (let row = 0; row < rows; row++) {
    const y = 3 + row * 3
    for (let x = row % 2 === 0 ? 1 : -2; x < pw - 1; x += 6) {
      const left = Math.max(1, x)
      const right = Math.min(pw - 2, x + 4)
      if (right - left >= 1) wall.push([left, y, right - left + 1, Math.floor(rnd() * CLAY.length)])
    }
  }
  return wall
}

const brickSpeed = (level: number) => Math.min(1.5, 0.85 + (level - 1) * 0.1)

function newBricks(columns: number, rows: number, rnd: () => number): Bricks {
  const pw = columns
  const ph = rows * 2
  const size = clamp(Math.round(pw / 7), 6, 14)
  const b: Bricks = { pw, ph, size, px: (pw - size) / 2, bx: 0, by: 0, vx: 0, vy: 0, speed: brickSpeed(1), wall: buildWall(pw, ph, rnd), score: 0, lives: 3, level: 1, phase: "ready" }
  rest(b)
  return b
}

// The ball sits on the paddle until it is launched.
function rest(b: Bricks): void {
  b.bx = b.px + b.size / 2
  b.by = b.ph - 2.5
  b.vx = 0
  b.vy = 0
  b.phase = "ready"
}

function launch(b: Bricks, rnd: () => number): void {
  if (b.phase !== "ready") return
  b.vx = (rnd() < 0.5 ? -1 : 1) * b.speed * 0.55
  b.vy = -Math.sqrt(b.speed * b.speed - b.vx * b.vx)
  b.phase = "play"
}

function brickAt(wall: Brick[], x: number, y: number): number {
  return wall.findIndex(([left, topY, width]) => x >= left && x < left + width && y >= topY && y < topY + 2)
}

function stepBricks(b: Bricks, best: State["best"], rnd: () => number): void {
  if (b.phase !== "play") return
  const steps = Math.ceil(Math.max(Math.abs(b.vx), Math.abs(b.vy)) / 0.45)
  const paddleRow = b.ph - 2
  for (let i = 0; i < steps; i++) {
    let nx = b.bx + b.vx / steps
    let ny = b.by + b.vy / steps
    if (nx < 1) {
      nx = 2 - nx
      b.vx = Math.abs(b.vx)
    }
    if (nx >= b.pw - 1) {
      nx = 2 * (b.pw - 1) - nx - 0.001
      b.vx = -Math.abs(b.vx)
    }
    if (ny < 1) {
      ny = 2 - ny
      b.vy = Math.abs(b.vy)
    }
    if (b.vy > 0 && b.by < paddleRow && ny >= paddleRow && nx >= b.px - 0.5 && nx <= b.px + b.size + 0.5) {
      const off = clamp((nx - (b.px + b.size / 2)) / (b.size / 2), -1, 1)
      b.speed = Math.min(brickSpeed(b.level) * 1.5, b.speed * 1.015)
      b.vx = off * b.speed * 0.8
      b.vy = -Math.sqrt(b.speed * b.speed - b.vx * b.vx)
      ny = paddleRow - 0.001
    }
    const hit = brickAt(b.wall, Math.floor(nx), Math.floor(ny))
    if (hit >= 0) {
      // Moving across alone would hit it: the ball came in through a side.
      if (brickAt(b.wall, Math.floor(nx), Math.floor(b.by)) >= 0) b.vx = -b.vx
      else b.vy = -b.vy
      b.wall.splice(hit, 1)
      b.score += 10 * b.level
      best.bricks = Math.max(best.bricks, b.score)
      if (b.wall.length === 0) {
        b.level++
        b.speed = brickSpeed(b.level)
        b.wall = buildWall(b.pw, b.ph, rnd)
        rest(b)
        return
      }
      continue
    }
    b.bx = nx
    b.by = ny
    if (b.by >= b.ph) {
      b.lives--
      if (b.lives <= 0) {
        b.phase = "over"
        return
      }
      b.speed = brickSpeed(b.level)
      rest(b)
      return
    }
  }
}

function bricksMove(b: Bricks, left: number): void {
  b.px = clamp(left, 1, b.pw - 1 - b.size)
  if (b.phase === "ready") b.bx = b.px + b.size / 2
}

function bricksKey(st: State, b: Bricks, key: string, rnd: () => number): boolean {
  if (key === "r") {
    st.bricks = newBricks(st.w, st.h - 2, rnd)
    return true
  }
  const dir = ARROWS[key]
  if (dir === "left" || dir === "right") {
    bricksMove(b, b.px + (dir === "left" ? -3 : 3))
    return true
  }
  if (b.phase === "ready" && (dir === "up" || key === " " || key === "space" || key === "return")) {
    launch(b, rnd)
    return true
  }
  return false
}

function drawBricks(c: Canvas, b: Bricks, top: number, paused: boolean, look: Looks): void {
  const BRICKS = look.bricks
  const p = pixels(b.pw, b.ph, BRICKS.ground)
  for (let x = 0; x < b.pw; x++) plot(p, x, 0, BRICKS.wall)
  for (let y = 0; y < b.ph; y++) {
    plot(p, 0, y, BRICKS.wall)
    plot(p, b.pw - 1, y, BRICKS.wall)
  }
  for (const [left, y, width, tone] of b.wall) {
    for (let x = left; x < left + width; x++) {
      plot(p, x, y, CLAY[tone] ?? "#b65a40")
      plot(p, x, y + 1, CLAY[tone] ?? "#b65a40")
    }
  }
  for (let i = 0; i < b.size; i++) plot(p, Math.round(b.px) + i, b.ph - 2, BRICKS.paddle)
  plot(p, b.bx, b.by, BRICKS.ball)
  blit(c, p, top)
  const rows = Math.ceil(b.ph / 2)
  if (paused) banner(c, top, rows, "paused · p resumes", look)
  else if (b.phase === "over") banner(c, top, rows, `game over · ${b.score} points · r restarts`, look)
  else if (b.phase === "ready") banner(c, top, rows, `${b.level > 1 ? `wall ${b.level} · ` : ""}${b.lives} ${b.lives === 1 ? "life" : "lives"} · space or a click launches`, look)
}

// ---------- Volley ----------

// Balls against numbered blocks, as the volley backdrop plays them: aim, fire
// a stream of balls, and every hit takes one off a block's number. When the
// last ball is down every block steps down a row, a new row comes in at the
// top and one more ball joins the stream. A block reaching the floor ends it.
//
// Half-cell pixels, as bricks. A block is seven cells across and three pixels
// tall, its top on an even pixel, so its number sits on one whole row: the
// block in slot k starts at pixel 2 + 4k and leaves one pixel of gap below.

const VOLLEY_PITCH = 8
const VOLLEY_TICK = 40
// Pixels a tick, and the ticks between the balls of one stream.
const VOLLEY_SPEED = 1.4
const VOLLEY_GAP = 3
const FIRST_BALLS = 3
// A long volley doubles its pace after this many ticks.
const VOLLEY_FAST = 250

type VolleyBlock = { col: number; slot: number; value: number; tone: number }
type VolleyBall = { x: number; y: number; vx: number; vy: number; phase: "wait" | "fly" | "home"; wait: number }

type Volley = {
  // The board in pixels, the cell it starts at, its block columns and slots.
  pw: number
  ph: number
  left: number
  cols: number
  slots: number
  blocks: VolleyBlock[]
  balls: VolleyBall[]
  // Balls this turn, the launcher's pixel, and where the first one landed
  // (-1 until one has), which is where the next turn fires from.
  count: number
  launcher: number
  next: number
  // Degrees above the floor, 90 straight up.
  angle: number
  turn: number
  // Rows dealt so far, for each new row's color.
  dealt: number
  ticks: number
  phase: "aim" | "fly" | "over"
}

function volleyBlockAt(v: Volley, x: number, y: number): number {
  const px = Math.floor(x)
  const py = Math.floor(y)
  return v.blocks.findIndex(block => {
    const x0 = 2 + block.col * VOLLEY_PITCH
    const y0 = 2 + block.slot * 4
    return px >= x0 && px <= x0 + 6 && py >= y0 && py <= y0 + 2
  })
}

// A new row in the top slot: two blocks or more, never every column, each
// worth about the balls that will meet it, now and then twice that.
function dealRow(v: Volley, rnd: () => number): void {
  const columns = Array.from({ length: v.cols }, (_, i) => i)
  for (let i = columns.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const swap = columns[i] ?? 0
    columns[i] = columns[j] ?? 0
    columns[j] = swap
  }
  const count = pick(rnd, Math.min(2, v.cols - 1), Math.max(2, v.cols - 2))
  for (const col of columns.slice(0, count)) {
    const value = pick(rnd, Math.ceil(v.count / 2), v.count + 2) * (rnd() < 0.15 ? 2 : 1)
    v.blocks.push({ col, slot: 0, value, tone: v.dealt % PASTELS.length })
  }
  v.dealt++
}

// Every block one slot down; true when one has gone past the last slot.
function stepDown(v: Volley): boolean {
  for (const block of v.blocks) block.slot++
  return v.blocks.some(block => block.slot >= v.slots)
}

// The board a region holds: its block columns, its size in pixels, the cell
// it starts at and its slots.
function volleyBoard(columns: number, rows: number, most = 9): Pick<Volley, "cols" | "pw" | "ph" | "left" | "slots"> {
  const cols = clamp(Math.floor((columns - 3) / VOLLEY_PITCH), 2, most)
  const pw = cols * VOLLEY_PITCH + 3
  const ph = rows * 2
  return { cols, pw, ph, left: Math.max(0, Math.floor((columns - pw) / 2)), slots: Math.max(2, Math.floor((ph - 6) / 4)) }
}

function newVolley(columns: number, rows: number, rnd: () => number): Volley {
  const board = volleyBoard(columns, rows)
  const { pw } = board
  const v: Volley = {
    ...board,
    blocks: [],
    balls: [],
    count: FIRST_BALLS,
    launcher: Math.floor(pw / 2),
    next: -1,
    angle: 90,
    turn: 1,
    dealt: 0,
    ticks: 0,
    phase: "aim",
  }
  // Two rows on the board to begin with, as the backdrop opens; one on a
  // board too short to give them room.
  dealRow(v, rnd)
  if (v.slots >= 4) {
    stepDown(v)
    dealRow(v, rnd)
  }
  return v
}

// Where a ball rests on the floor, and where the stream leaves from.
const restY = (v: Volley) => v.ph - 1.5
const originX = (v: Volley) => v.launcher + 0.5

// Points the aim at a pixel; one below the launcher aims flat to its side.
function aimAt(v: Volley, px: number, py: number): boolean {
  let angle = (Math.atan2(restY(v) - py, px - originX(v)) * 180) / Math.PI
  if (angle < 0) angle = px < originX(v) ? 180 : 0
  angle = clamp(angle, 10, 170)
  if (Math.abs(angle - v.angle) < 0.01) return false
  v.angle = angle
  return true
}

function fire(v: Volley): boolean {
  if (v.phase !== "aim") return false
  const radians = (v.angle * Math.PI) / 180
  const vx = Math.cos(radians) * VOLLEY_SPEED
  const vy = -Math.sin(radians) * VOLLEY_SPEED
  v.balls = Array.from({ length: v.count }, (_, k): VolleyBall => ({ x: originX(v), y: restY(v), vx, vy, phase: "wait", wait: k * VOLLEY_GAP }))
  v.next = -1
  v.ticks = 0
  v.phase = "fly"
  return true
}

function land(v: Volley, ball: VolleyBall, x: number): void {
  ball.x = clamp(x, 1, v.pw - 2)
  ball.y = restY(v)
  ball.phase = "home"
  if (v.next < 0) v.next = clamp(Math.floor(x), 2, v.pw - 3)
}

// One tick of one ball, in steps of under half a pixel: off the walls and the
// ceiling, off any block it meets (taking one off its number), and down.
function moveBall(v: Volley, ball: VolleyBall): void {
  const steps = Math.ceil(Math.max(Math.abs(ball.vx), Math.abs(ball.vy)) / 0.4)
  for (let i = 0; i < steps; i++) {
    let nx = ball.x + ball.vx / steps
    let ny = ball.y + ball.vy / steps
    if (nx < 1) {
      nx = 2 - nx
      ball.vx = Math.abs(ball.vx)
    }
    if (nx >= v.pw - 1) {
      nx = 2 * (v.pw - 1) - nx - 0.001
      ball.vx = -Math.abs(ball.vx)
    }
    if (ny < 1) {
      ny = 2 - ny
      ball.vy = Math.abs(ball.vy)
    }
    if (ball.vy > 0 && ny >= restY(v)) return land(v, ball, nx)
    const hit = volleyBlockAt(v, nx, ny)
    if (hit >= 0) {
      // Moving across alone would hit it: the ball came in through a side.
      const isSide = volleyBlockAt(v, nx, ball.y) === hit
      const isFace = volleyBlockAt(v, ball.x, ny) === hit
      if (isSide === isFace) {
        ball.vx = -ball.vx
        ball.vy = -ball.vy
      } else if (isSide) ball.vx = -ball.vx
      else ball.vy = -ball.vy
      const block = v.blocks[hit]
      if (block !== undefined && --block.value <= 0) v.blocks.splice(hit, 1)
      continue
    }
    ball.x = nx
    ball.y = ny
  }
}

// The last ball is down: the stream gathers where the first landed, the
// blocks step down, and a new row comes in, unless one reached the floor.
function endTurn(v: Volley, best: State["best"], rnd: () => number): void {
  if (v.next >= 0) v.launcher = v.next
  v.next = -1
  v.balls = []
  if (stepDown(v)) {
    // The turn shown stays the last one played.
    v.phase = "over"
  } else {
    v.turn++
    v.count++
    dealRow(v, rnd)
    v.phase = "aim"
  }
  best.volley = Math.max(best.volley, v.turn)
}

function stepVolley(v: Volley, best: State["best"], rnd: () => number): void {
  if (v.phase !== "fly") return
  v.ticks++
  const passes = v.ticks > VOLLEY_FAST ? 2 : 1
  for (let pass = 0; pass < passes; pass++) {
    for (const ball of v.balls) {
      if (ball.phase === "wait") {
        if (pass === 0 && --ball.wait < 0) ball.phase = "fly"
      } else if (ball.phase === "fly") {
        moveBall(v, ball)
      } else if (v.next >= 0) {
        // Landed balls roll along the floor to where the first one stopped.
        const home = v.next + 0.5
        ball.x += clamp(home - ball.x, -1.5, 1.5)
      }
    }
  }
  if (v.balls.every(ball => ball.phase === "home")) endTurn(v, best, rnd)
}

// Calls the stream home: every ball still out lands where it is.
function recall(v: Volley, best: State["best"], rnd: () => number): boolean {
  if (v.phase !== "fly") return false
  for (const ball of v.balls) if (ball.phase !== "home") land(v, ball, ball.phase === "wait" ? originX(v) : ball.x)
  endTurn(v, best, rnd)
  return true
}

function volleyKey(st: State, v: Volley, key: string, rnd: () => number): boolean {
  if (key === "r") {
    st.volley = newVolley(st.w, st.h - 2, rnd)
    return true
  }
  const dir = ARROWS[key]
  if (v.phase === "aim" && (dir === "left" || dir === "right")) {
    // The aim turns toward the arrow's side, three degrees a press.
    const angle = clamp(v.angle + (dir === "left" ? 3 : -3), 10, 170)
    if (angle === v.angle) return false
    v.angle = angle
    return true
  }
  if (v.phase === "aim" && (dir === "up" || key === " " || key === "space" || key === "return")) return fire(v)
  if (v.phase === "fly" && (dir === "down" || key === "x")) return recall(v, st.best, rnd)
  return false
}

function volleyPointer(v: Volley, e: ClientPointerEvent): boolean {
  if (v.phase === "over" || (e.type !== "move" && e.type !== "down")) return false
  const px = (e.fine?.x ?? e.x + 0.5) - v.left
  // The board starts under the menu row, two pixels a row.
  const py = ((e.fine?.y ?? e.y + 0.5) - 1) * 2
  const aimed = v.phase === "aim" && aimAt(v, px, py)
  if (e.type === "down") return fire(v) || aimed
  return aimed
}

function drawVolley(c: Canvas, v: Volley, top: number, rows: number, paused: boolean, best: number, look: Looks): void {
  const VOLLEY = look.volley
  for (let y = 0; y < rows; y++) for (let x = 0; x < c.w; x++) put(c, x, top + y, " ", "", VOLLEY.ground)
  const p = pixels(v.pw, v.ph, VOLLEY.ground)
  for (let x = 0; x < v.pw; x++) {
    plot(p, x, 0, VOLLEY.wall)
    plot(p, x, v.ph - 1, VOLLEY.floor)
  }
  for (let y = 0; y < v.ph - 1; y++) {
    plot(p, 0, y, VOLLEY.wall)
    plot(p, v.pw - 1, y, VOLLEY.wall)
  }
  const toneOf = (block: VolleyBlock) => VOLLEY.tones[block.tone] ?? VOLLEY.wall
  for (const block of v.blocks) {
    const x0 = 2 + block.col * VOLLEY_PITCH
    const y0 = 2 + block.slot * 4
    for (let y = y0; y < y0 + 3; y++) for (let x = x0; x < x0 + 7; x++) plot(p, x, y, toneOf(block))
  }
  if (v.phase === "aim" && !paused) {
    // The dotted aim line, cut at the first wall or block it meets.
    const radians = (v.angle * Math.PI) / 180
    for (let t = 3; t <= 45; t += 3) {
      const x = originX(v) + Math.cos(radians) * t
      const y = restY(v) - Math.sin(radians) * t
      if (x < 1 || x >= v.pw - 1 || y < 1 || volleyBlockAt(v, x, y) >= 0) break
      plot(p, x, y, VOLLEY.coral)
    }
  }
  for (let dx = -1; dx <= 1; dx++) plot(p, v.launcher + dx, v.ph - 2, VOLLEY.coral)
  const waiting = v.phase === "aim" ? v.count : v.balls.filter(ball => ball.phase === "wait").length
  if (waiting > 0) plot(p, v.launcher, v.ph - 3, VOLLEY.ball)
  for (const ball of v.balls) {
    if (ball.phase === "fly") plot(p, ball.x, ball.y, VOLLEY.ball)
    else if (ball.phase === "home") plot(p, ball.x, v.ph - 2, VOLLEY.ball)
  }
  blit(c, p, top, v.left)
  for (const block of v.blocks) {
    const text = String(block.value)
    write(c, v.left + 2 + block.col * VOLLEY_PITCH + Math.floor((7 - text.length) / 2), top + 1 + 2 * block.slot, text, VOLLEY.numbers, toneOf(block), true)
  }
  if (paused) banner(c, top, rows, "paused · p resumes", look)
  else if (v.phase === "over") banner(c, top, rows, `game over · turn ${v.turn} · best ${best} · r restarts`, look)
  else if (v.phase === "aim" && v.turn === 1) banner(c, top, rows, "aim with the mouse or left/right · a click or space fires", look)
}

// ---------- Toy box ----------

type Look = { name: string; kind: "player" | "ball"; color: string; mark?: string; markColor?: string; skin?: string; hair?: string; legs?: string }

// The cast of the sports scenes: two footballers, a keeper, the two
// basketball sides, the referee, and their balls. A head is drawn on its
// hair, dark enough that every skin reads at 3:1 or better, since some
// skins are as dark as the grass.
const CAST: readonly Look[] = [
  { name: "blue number 7", kind: "player", color: "#3b6fd8", mark: "7", markColor: "#ffffff", skin: "#f0c8a0", hair: "#4a3020", legs: "#dfe6f5" },
  { name: "red number 9", kind: "player", color: "#d64545", mark: "9", markColor: "#ffffff", skin: "#c68c5c", hair: "#1c1410", legs: "#2b2b2b" },
  { name: "the keeper", kind: "player", color: "#f2c230", mark: "1", markColor: "#222222", skin: "#e8b88a", hair: "#2a1d14", legs: "#222222" },
  { name: "navy number 3", kind: "player", color: "#22305a", mark: "3", markColor: "#f2f2f2", skin: "#8d5a3b", hair: "#0c0a09", legs: "#22305a" },
  { name: "white number 0", kind: "player", color: "#f2f2f2", mark: "0", markColor: "#22305a", skin: "#f0c8a0", hair: "#6b4a2a", legs: "#f2f2f2" },
  { name: "the referee", kind: "player", color: "#eeeeee", mark: "▌", markColor: "#111111", skin: "#d9a47a", hair: "#222222", legs: "#111111" },
  { name: "the soccer ball", kind: "ball", color: "#ffffff" },
  { name: "the basketball", kind: "ball", color: "#e8762c" },
]

type Toy = {
  look: number
  // The sprite's top left cell (a player is three across and three down).
  x: number
  y: number
  // Where it walks to; x below 0 when it has nowhere to go.
  tx: number
  ty: number
  // A ball's roll, in cells a tick.
  vx: number
  vy: number
  rest: number
  walk: number
  // The ball a player runs for, and the ticks it gives the chase.
  chase: number
  patience: number
}

type Toys = {
  cols: number
  rows: number
  toys: Toy[]
  held: number
  sel: number
  // Where in the toy the pointer took it, the pointer's last place, and its
  // last move, which a dropped ball keeps rolling with.
  grab: P2
  last: P2
  fling: P2
}

const lookOf = (toy: Toy): Look => CAST[toy.look] ?? { name: "a toy", kind: "ball", color: "#ffffff" }
const isBall = (toy: Toy) => lookOf(toy).kind === "ball"
const spanX = (toy: Toy) => (isBall(toy) ? 1 : 3)
const spanY = (toy: Toy) => (isBall(toy) ? 1 : 3)

function keepIn(t: Toys, toy: Toy): void {
  toy.x = clamp(toy.x, 0, t.cols - spanX(toy))
  toy.y = clamp(toy.y, 0, t.rows - spanY(toy))
}

function newToys(columns: number, rows: number, rnd: () => number): Toys {
  const t: Toys = { cols: columns, rows, toys: [], held: -1, sel: -1, grab: [0, 0], last: [0, 0], fling: [0, 0] }
  CAST.forEach((look, i) => {
    const ball = look.kind === "ball"
    const toy: Toy = {
      look: i,
      x: ball ? columns / 2 + (i % 2 === 0 ? -3 : 3) : ((i % 3) + 0.5) * (columns / 3) - 1.5 + (rnd() - 0.5) * 4,
      y: ball ? rows / 2 : (i < 3 ? 0.25 : 0.6) * rows - 1.5 + (rnd() - 0.5) * 2,
      tx: -1,
      ty: -1,
      vx: 0,
      vy: 0,
      rest: pick(rnd, 0, 20),
      walk: 0,
      chase: -1,
      patience: 0,
    }
    keepIn(t, toy)
    t.toys.push(toy)
  })
  return t
}

function fitToys(t: Toys, columns: number, rows: number): void {
  t.cols = columns
  t.rows = rows
  for (const toy of t.toys) keepIn(t, toy)
}

// One tick of the scene: balls roll and slow; each player rests, wanders to a
// spot, or runs for a ball and kicks it. A held toy waits in the hand.
function stepToys(t: Toys, rnd: () => number, isStill: boolean): boolean {
  let moved = false
  t.toys.forEach((toy, i) => {
    if (i === t.held) return
    if (isBall(toy)) {
      if (Math.abs(toy.vx) + Math.abs(toy.vy) < 0.03) {
        toy.vx = 0
        toy.vy = 0
        return
      }
      toy.x += toy.vx
      toy.y += toy.vy
      if (toy.x < 0 || toy.x > t.cols - 1) toy.vx = -toy.vx
      if (toy.y < 0 || toy.y > t.rows - 1) toy.vy = -toy.vy
      toy.vx *= 0.88
      toy.vy *= 0.88
      keepIn(t, toy)
      moved = true
      return
    }
    if (isStill) return
    if (toy.rest > 0) {
      toy.rest--
      return
    }
    if (toy.tx < 0) {
      const balls = t.toys.map((other, j) => [other, j] as const).filter(([other, j]) => isBall(other) && j !== t.held)
      if (balls.length > 0 && rnd() < 0.4) {
        const [, j] = balls[Math.floor(rnd() * balls.length)] ?? [toy, -1]
        toy.chase = j
        toy.patience = 60
      } else {
        toy.chase = -1
      }
      toy.tx = rnd() * (t.cols - 3)
      toy.ty = rnd() * (t.rows - 3)
    }
    const ball = toy.chase >= 0 && toy.chase !== t.held ? t.toys[toy.chase] : undefined
    if (ball !== undefined) {
      // Its feet, the middle of its bottom row, to the ball; a ball by the
      // edge is run for as near as the player can get.
      toy.tx = clamp(ball.x - 1, 0, t.cols - 3)
      toy.ty = clamp(ball.y - 2, 0, t.rows - 3)
      if (--toy.patience <= 0) {
        toy.chase = -1
        toy.tx = -1
        toy.rest = pick(rnd, 4, 20)
        return
      }
    }
    // A cell is about twice as tall as it is wide: count rows double.
    const dx = toy.tx - toy.x
    const dy = (toy.ty - toy.y) * 2
    const distance = Math.hypot(dx, dy)
    const speed = 0.45
    if (distance <= speed) {
      toy.x = toy.tx
      toy.y = toy.ty
      if (ball !== undefined && Math.abs(ball.x - (toy.x + 1)) <= 1.5 && Math.abs(ball.y - (toy.y + 2)) <= 1.5) {
        const angle = rnd() * Math.PI * 2
        ball.vx = Math.cos(angle) * 1.3
        ball.vy = Math.sin(angle) * 0.65
      }
      toy.tx = -1
      toy.chase = -1
      toy.rest = pick(rnd, 4, 30)
    } else {
      toy.x += (dx / distance) * speed
      toy.y += (dy / distance) * (speed / 2)
      toy.walk++
    }
    keepIn(t, toy)
    moved = true
  })
  return moved
}

// The toy under a cell, the one drawn on top first.
function toyAt(t: Toys, x: number, y: number): number {
  const order = drawOrder(t)
  for (let k = order.length - 1; k >= 0; k--) {
    const i = order[k] ?? -1
    const toy = t.toys[i]
    if (toy === undefined) continue
    const left = Math.round(toy.x)
    const top = Math.round(toy.y)
    if (isBall(toy) ? Math.abs(x - left) <= 1 && y === top : x >= left && x <= left + 2 && y >= top && y <= top + 2) return i
  }
  return -1
}

function drawOrder(t: Toys): number[] {
  return t.toys
    .map((toy, i) => [toy.y + spanY(toy), i] as const)
    .sort((a, b) => a[0] - b[0])
    .map(([, i]) => i)
    .filter(i => i !== t.held)
    .concat(t.held >= 0 ? [t.held] : [])
}

function drop(t: Toys, fling: P2): void {
  const toy = t.toys[t.held]
  t.held = -1
  if (toy === undefined) return
  if (isBall(toy)) {
    toy.vx = clamp(fling[0], -1.6, 1.6)
    toy.vy = clamp(fling[1], -0.8, 0.8)
  } else {
    // It lands, gets its bearings, and carries on from where it was put.
    toy.tx = -1
    toy.chase = -1
    toy.rest = 8
  }
}

function toysKey(st: State, t: Toys, e: ClientKeyEvent, rnd: () => number): boolean {
  if (e.key === "r") {
    st.toys = newToys(st.w, st.h - 2, rnd)
    return true
  }
  const count = t.toys.length
  const isBack = (e.key === "tab" && e.shift === true) || e.key === "b"
  if (e.key === "tab" || e.key === "n" || isBack) {
    if (t.held >= 0) drop(t, [0, 0])
    t.sel = t.sel < 0 ? (isBack ? count - 1 : 0) : (t.sel + (isBack ? count - 1 : 1)) % count
    return true
  }
  const dir = ARROWS[e.key]
  if (dir !== undefined && e.key.length > 1) {
    if (t.sel < 0) t.sel = 0
    t.held = t.sel
    const toy = t.toys[t.held]
    if (toy === undefined) return false
    const [dx, dy] = STEP[dir]
    toy.x += dx * 2
    toy.y += dy
    keepIn(t, toy)
    return true
  }
  if ((e.key === "return" || e.key === " " || e.key === "space") && t.held >= 0) {
    drop(t, [0, 0])
    return true
  }
  return false
}

function toysPointer(t: Toys, e: ClientPointerEvent): boolean {
  const x = e.fine?.x ?? e.x + 0.5
  // The board starts under the menu row.
  const y = (e.fine?.y ?? e.y + 0.5) - 1
  if (e.type === "down") {
    const i = toyAt(t, Math.floor(x), Math.floor(y))
    if (i < 0) return false
    const toy = t.toys[i]
    if (toy === undefined) return false
    t.held = i
    t.sel = i
    t.grab = [x - toy.x, y - toy.y]
    t.last = [x, y]
    t.fling = [0, 0]
    toy.vx = 0
    toy.vy = 0
    return true
  }
  if (t.held < 0) return false
  const toy = t.toys[t.held]
  if (toy === undefined) return false
  if (e.type === "move") {
    toy.x = x - t.grab[0]
    toy.y = y - t.grab[1]
    keepIn(t, toy)
    t.fling = [x - t.last[0], y - t.last[1]]
    t.last = [x, y]
    return true
  }
  if (e.type === "up") {
    drop(t, t.fling)
    return true
  }
  return false
}

const PITCH = { grass: "#2f7d3a", stripe: "#2b7436", line: "#9fd3a8", goal: "#f4f4f4", marker: "#ffe066" }

// The mown stripes are six cells wide, and wider on a big pane, so a row
// is never more than about a dozen runs of colour: a window-wide /play toys
// full stays well inside the tree's bounds.
const STRIPES = 12

function drawToys(c: Canvas, t: Toys, top: number, paused: boolean, look: Looks): void {
  const middle = Math.floor(t.cols / 2)
  const mid = Math.floor(t.rows / 2)
  const band = Math.max(6, Math.ceil(c.w / STRIPES))
  for (let y = 0; y < t.rows; y++) {
    for (let x = 0; x < c.w; x++) put(c, x, top + y, " ", "", Math.floor(x / band) % 2 === 0 ? PITCH.grass : PITCH.stripe)
    put(c, middle, top + y, "│", PITCH.line)
  }
  put(c, middle, top + mid, "┼", PITCH.line)
  for (let y = mid - 2; y <= mid + 2; y++) {
    put(c, 0, top + y, "▐", PITCH.goal)
    put(c, t.cols - 1, top + y, "▌", PITCH.goal)
  }
  for (const i of drawOrder(t)) {
    const toy = t.toys[i]
    if (toy === undefined) continue
    const look = lookOf(toy)
    const x = Math.round(toy.x)
    const y = top + Math.round(toy.y)
    const isHeld = i === t.held
    if (i === t.sel) put(c, isBall(toy) ? x : x + 1, y - 1, "▾", PITCH.marker, undefined, true)
    if (look.kind === "ball") {
      put(c, x, y, "●", look.color, undefined, isHeld)
      continue
    }
    const skin = look.skin ?? "#f0c8a0"
    const hair = look.hair ?? "#222222"
    const legs = look.legs ?? "#222222"
    if (isHeld) {
      // Picked up: arms in the air, feet off the ground.
      put(c, x, y, "\\", skin)
      put(c, x + 1, y, "●", skin, hair)
      put(c, x + 2, y, "/", skin)
      put(c, x + 1, y + 1, look.mark ?? " ", look.markColor ?? "#ffffff", look.color, true)
      put(c, x, y + 2, "'", legs)
      put(c, x + 2, y + 2, "'", legs)
      continue
    }
    put(c, x + 1, y, "●", skin, hair)
    put(c, x, y + 1, "▐", look.color)
    put(c, x + 1, y + 1, look.mark ?? " ", look.markColor ?? "#ffffff", look.color, true)
    put(c, x + 2, y + 1, "▌", look.color)
    const stride = toy.rest === 0 && Math.floor(toy.walk / 2) % 2 === 1
    put(c, x, y + 2, stride ? "/" : "|", legs)
    put(c, x + 2, y + 2, stride ? "\\" : "|", legs)
  }
  if (paused) banner(c, top, t.rows, "paused · p resumes", look)
}

// ---------- The menu, the hint and the frame ----------

type MenuItem = { game: GameId; text: string; x: number }

// The menu row: each game's number and name, one space apart, the shown one
// lit with a space either side. When the status would not fit beside it, the
// games not shown keep only their numbers, which still switch to them.
function menuItems(s: State): MenuItem[] {
  const lay = (isShort: boolean): MenuItem[] => {
    let x = 1
    return GAMES.map((game, i) => {
      const text = isShort && game !== s.game ? String(i + 1) : `${i + 1} ${LABELS[game]}`
      const item = { game, text, x }
      x += text.length + 1
      return item
    })
  }
  const full = lay(false)
  const said = status(s)
  return said === "" || menuEnd(full) + said.length + 2 <= s.w ? full : lay(true)
}

const menuEnd = (items: readonly MenuItem[]): number => {
  const last = items[items.length - 1]
  return last === undefined ? 0 : last.x + last.text.length + 1
}

const HINTS: Record<GameId, string> = {
  snake: "arrows steer · o options · r new round · p pauses",
  rally: "up/down or the mouse · r restarts · p pauses · Esc to prompt",
  bricks: "left/right or mouse · space launches · r restarts · p pauses",
  toys: "drag one · Tab picks, arrows carry, Enter drops · r resets",
  volley: "mouse or ←→ aims · click or space fires · ↓ calls back · r",
}

// The bottom row: the keys, and for snake the mode it plays first.
function hintOf(s: State): string {
  if (s.game !== "snake") return HINTS[s.game]
  if (s.snakeMenu !== undefined) return `Enter starts · ↑↓ choose · ←→ change${s.snake === undefined ? "" : " · o back"}`
  return s.snake === undefined ? HINTS.snake : `${MODE_NAMES[s.snake.rule]} · ${HINTS.snake}`
}

function status(s: State): string {
  if (s.game === "snake") return s.snake === undefined || s.snakeMenu !== undefined ? "" : `score ${s.snake.score}  best ${s.snakeBest[bestKeyOf(s.snake.size, s.snake.rule)] ?? 0}`
  if (s.game === "rally" && s.rally) return `you ${s.rally.score[0]} : ${s.rally.score[1]} cpu`
  if (s.game === "bricks" && s.bricks) return `${s.bricks.score}  lives ${s.bricks.lives}  wall ${s.bricks.level}`
  if (s.game === "toys" && s.toys) {
    const t = s.toys
    const toy = t.toys[t.held >= 0 ? t.held : t.sel]
    return toy === undefined ? "pick one up" : `${t.held >= 0 ? "holding " : ""}${lookOf(toy).name}`
  }
  if (s.game === "volley" && s.volley) return `turn ${s.volley.turn}  balls ${s.volley.count}`
  return ""
}

// The region this instance has: its laid-out size, or before the first
// layout the size the pane asked for.
function regionOf(props: JsonValue, surface: Surface): P2 {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 60
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 20
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

function ensure(s: State): void {
  const rnd = random(s)
  const columns = s.w
  const rows = s.h - 2
  // Snake opens on its options screen; Enter starts the round.
  if (s.game === "snake" && s.snake === undefined) s.snakeMenu ??= { row: 0 }
  if (s.game === "rally") s.rally ??= newRally(columns, rows)
  if (s.game === "bricks") s.bricks ??= newBricks(columns, rows, rnd)
  if (s.game === "toys") s.toys ??= newToys(columns, rows, rnd)
  if (s.game === "volley") s.volley ??= newVolley(columns, rows, rnd)
}

// ---------- A new size ----------

// A game part way through carries on at a new size: the court, the wall or
// the board is laid out again for the region, and what is in play is carried
// across in proportion. Until Dec 15 a new size started Rally, Bricks and
// Volley over: "it was part way through the game and it just got reset??".

function refitRally(r: Rally, columns: number, rows: number): Rally {
  const fresh = newRally(columns, rows)
  const fx = fresh.pw / r.pw
  const fy = fresh.ph / r.ph
  // Each paddle keeps its middle where it was, in proportion.
  const paddle = (top: number) => clamp((top + r.size / 2) * fy - fresh.size / 2, 1, fresh.ph - 1 - fresh.size)
  return {
    ...r,
    pw: fresh.pw,
    ph: fresh.ph,
    size: fresh.size,
    you: paddle(r.you),
    cpu: paddle(r.cpu),
    bx: clamp(r.bx * fx, 0, fresh.pw - 0.01),
    by: clamp(r.by * fy, 1, fresh.ph - 1.01),
    aim: r.aim * fy,
    score: [r.score[0], r.score[1]],
  }
}

// The wall is laid again for the new width, and each brick still standing
// takes the place nearest its own in the same course, so the gaps knocked
// out stay gaps; the score, lives and level go on.
function refitBricks(b: Bricks, columns: number, rows: number): Bricks {
  const pw = columns
  const ph = rows * 2
  const size = clamp(Math.round(pw / 7), 6, 14)
  const fx = pw / b.pw
  const places = buildWall(pw, ph, () => 0)
  const courses = [...new Set(places.map(([, top]) => top))].sort((a, z) => a - z)
  const kept = new Map<Brick, number>()
  for (const [left, top, width, clay] of b.wall) {
    const course = courses[Math.min(Math.max(0, Math.round((top - 3) / 3)), courses.length - 1)]
    const middle = (left + width / 2) * fx
    let nearest: Brick | undefined
    for (const place of places) {
      if (place[1] !== course || kept.has(place)) continue
      if (nearest === undefined || Math.abs(place[0] + place[2] / 2 - middle) < Math.abs(nearest[0] + nearest[2] / 2 - middle)) nearest = place
    }
    if (nearest !== undefined) kept.set(nearest, clay)
  }
  const next: Bricks = {
    ...b,
    pw,
    ph,
    size,
    px: clamp((b.px + b.size / 2) * fx - size / 2, 1, pw - 1 - size),
    wall: places.filter(place => kept.has(place)).map((place): Brick => [place[0], place[1], place[2], kept.get(place) ?? 0]),
    bx: clamp(b.bx * fx, 1, pw - 1.01),
    by: clamp((b.by * ph) / b.ph, 1, ph - 0.01),
  }
  // A ball waiting on the paddle stays on it.
  if (next.phase === "ready") rest(next)
  return next
}

// The board keeps its columns where the pane is wide enough for them and
// squeezes them where it is not, adding up blocks that land together; the
// blocks keep their slots from the top, the balls their places in
// proportion, and the turn, the balls' count and the aim go on.
function refitVolley(v: Volley, columns: number, rows: number): Volley {
  const board = volleyBoard(columns, rows, v.cols)
  const fx = board.pw / v.pw
  const fy = board.ph / v.ph
  const blocks = new Map<string, VolleyBlock>()
  for (const block of v.blocks) {
    const col = Math.min(board.cols - 1, Math.floor((block.col * board.cols) / v.cols))
    const slot = Math.min(block.slot, board.slots - 1)
    const there = blocks.get(`${col} ${slot}`)
    if (there === undefined) blocks.set(`${col} ${slot}`, { ...block, col, slot })
    else there.value += block.value
  }
  const next: Volley = { ...v, ...board, blocks: [...blocks.values()] }
  next.launcher = clamp(Math.round(v.launcher * fx), 2, board.pw - 3)
  next.next = v.next < 0 ? -1 : clamp(Math.round(v.next * fx), 2, board.pw - 3)
  next.balls = v.balls.map(ball => {
    if (ball.phase === "fly") return { ...ball, x: clamp(ball.x * fx, 1, board.pw - 1.01), y: clamp(ball.y * fy, 1, restY(next) - 0.1) }
    if (ball.phase === "wait") return { ...ball, x: originX(next), y: restY(next) }
    return { ...ball, x: clamp(ball.x * fx, 1, board.pw - 2), y: restY(next) }
  })
  return next
}

// A new size lays every game out again and keeps it going: the toys are
// kept in bounds, a snake board that still fits moves to the middle, and the
// others are carried across. Too small a pane to play in changes nothing;
// the games wait, laid out as they were, for it to grow.
function refit(s: State, w: number, h: number): void {
  s.w = w
  s.h = h
  if (w < MIN_COLUMNS || h < MIN_ROWS) return
  const snake = s.snake
  if (snake !== undefined && !fitsAtAll(snake.cols, snake.rows, w, h - 2)) {
    s.snake = newSnake({ ...s.snakeOptions, size: snake.size, speed: snake.speed, mode: snake.rule }, w, h - 2, random(s))
  }
  if (s.rally) s.rally = refitRally(s.rally, w, h - 2)
  if (s.bricks) s.bricks = refitBricks(s.bricks, w, h - 2)
  if (s.volley) s.volley = refitVolley(s.volley, w, h - 2)
  if (s.toys) fitToys(s.toys, w, h - 2)
  ensure(s)
}

function draw(surface: Surface, s: State, dark: boolean): RenderElement {
  const look = dark ? DARK_LOOKS : LIGHT_LOOKS
  const MENU = look.menu
  const c = canvas(s.w, s.h, MENU.ground)
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) {
    smallNote("Make the pane a little bigger to play.", s.w, s.h).forEach((line, y) => write(c, 0, y, line, MENU.status))
    return render(surface, c, MENU.ground)
  }
  const items = menuItems(s)
  for (const item of items) {
    if (item.game === s.game) write(c, item.x - 1, 0, ` ${item.text} `, MENU.onInk, MENU.on, true)
    else write(c, item.x, 0, item.text, MENU.ink)
  }
  const said = status(s)
  // At least a blank cell between the last game and the status.
  if (said !== "" && menuEnd(items) + said.length + 2 <= s.w) write(c, s.w - said.length - 1, 0, said, MENU.status)
  const top = 1
  let ground = MENU.ground
  if (s.game === "snake" && s.snakeMenu !== undefined) {
    drawSnakeMenu(c, s, top, s.h - 2, look)
    ground = look.snake.ground
  } else if (s.game === "snake" && s.snake) {
    drawSnake(c, s, s.snake, top, s.h - 2, look)
    ground = look.snake.ground
  } else if (s.game === "rally" && s.rally) {
    drawRally(c, s.rally, top, s.paused, look)
    ground = look.rally.ground
  } else if (s.game === "bricks" && s.bricks) {
    drawBricks(c, s.bricks, top, s.paused, look)
    ground = look.bricks.ground
  } else if (s.game === "toys" && s.toys) {
    drawToys(c, s.toys, top, s.paused, look)
    ground = PITCH.grass
  } else if (s.game === "volley" && s.volley) {
    drawVolley(c, s.volley, top, s.h - 2, s.paused, s.best.volley, look)
    ground = look.volley.ground
  }
  if ((s.wait ?? 0) > 0 && isMoving(s) && !s.paused) banner(c, top, s.h - 2, `on again in ${Math.ceil(s.wait ?? 0)}`, look)
  write(c, 0, s.h - 1, hintOf(s).slice(0, s.w), MENU.hint, MENU.ground)
  return render(surface, c, ground)
}

// ---------- The clock ----------

// How often the shown game ticks, or 0 when nothing in it moves by itself.
function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.paused || s.w < MIN_COLUMNS || s.h < MIN_ROWS) return 0
  if (s.game === "snake") return s.snakeMenu === undefined && s.snake?.phase === "run" ? snakeMs(s.snake) : 0
  if (s.game === "rally") return s.rally?.phase === "play" || s.rally?.phase === "serve" ? 70 : 0
  if (s.game === "bricks") return s.bricks?.phase === "play" ? 70 : 0
  if (s.game === "volley") return s.volley?.phase === "fly" ? VOLLEY_TICK : 0
  if (s.game === "toys" && s.toys) {
    const isRolling = s.toys.toys.some(toy => toy.vx !== 0 || toy.vy !== 0)
    return surface.isMotionReduced && !isRolling ? 0 : 100
  }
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
  if ((s.wait ?? 0) > 0 && isMoving(s)) {
    s.wait = Math.max(0, (s.wait ?? 0) - cadence(s, surface) / 1000)
    return true
  }
  const rnd = random(s)
  if (s.game === "snake" && s.snake) {
    if (s.snake.phase !== "run" || s.snakeMenu !== undefined) return false
    stepSnake(s.snake, s.snakeBest, rnd)
    return true
  }
  if (s.game === "rally" && s.rally) {
    stepRally(s.rally, rnd)
    return true
  }
  if (s.game === "bricks" && s.bricks) {
    stepBricks(s.bricks, s.best, rnd)
    return true
  }
  if (s.game === "toys" && s.toys) return stepToys(s.toys, rnd, surface.isMotionReduced)
  if (s.game === "volley" && s.volley) {
    if (s.volley.phase !== "fly") return false
    stepVolley(s.volley, s.best, rnd)
    return true
  }
  return false
}

// ---------- Input ----------

// Applies a change to the state and draws it; the state is copied first if
// the surface handed it over frozen.
function act(surface: Surface, change: (s: State) => boolean): void {
  const current = surface.state
  if (current === undefined) return
  const s: State = Object.isFrozen(current) ? (JSON.parse(JSON.stringify(current)) as State) : current
  if (!change(s)) return
  const next = { ...s, n: s.n + 1 }
  surface.setState(next)
  sync(surface, next)
  share(surface, next)
}

// The arcade goes to the hooks module, which keeps it in the store and hands
// it back as `saved` when the pane opens again or the mod reloads, so a game
// goes on where it was and the game chosen stays chosen; the snake's choices
// and bests go with it. One post carries both, since a later post in the same
// frame replaces an earlier one. What a reopen must not lose (the game shown,
// a pause, each game's phase and score, the choices) is sent at once; a ball
// or a paddle on its way at most every few seconds, so a rally is not written
// to the store at every tick.
const SAVE_EVERY_MS = 3000
// How old a posted arcade may be and still go on by itself when it comes
// back; older, a moving game comes back paused.
const RESUME_MS = 60_000
type Shared = { key: string; text: string; at: number }
const shared = new WeakMap<object, Shared>()
const prefsOfState = (s: State) => ({ options: s.snakeOptions, best: s.snakeBest })
const savedText = (s: State): string => JSON.stringify({ ...s, n: 0 })
const keyOf = (s: State): string =>
  JSON.stringify([s.game, s.paused, s.best, s.snakeOptions, s.snakeBest, s.snakeMenu ?? null, s.snake?.phase, s.snake?.score, s.snake?.rule, s.rally?.phase, s.rally?.score, s.bricks?.phase, s.bricks?.score, s.bricks?.lives, s.bricks?.level, s.volley?.phase, s.volley?.turn, s.toys?.held])
const sharedOf = (s: State): Shared => ({ key: keyOf(s), text: savedText(s), at: Date.now() })

function share(surface: Surface, s: State): void {
  const key = keyOf(s)
  const at = Date.now()
  const last = shared.get(surface)
  if (last !== undefined && last.key === key && at - last.at < SAVE_EVERY_MS) return
  const text = savedText(s)
  if (last?.text === text) return
  shared.set(surface, { key, text, at })
  surface.post({ snake: prefsOfState(s), arcade: { ...(JSON.parse(text) as Record<string, JsonValue>), savedAt: at } })
}

function switchTo(s: State, game: GameId): void {
  s.game = game
  s.paused = false
  ensure(s)
}

function onKey(s: State, e: ClientKeyEvent): boolean {
  const number = GAMES[Number(e.key) - 1]
  if (number !== undefined && e.key.length === 1) {
    switchTo(s, number)
    return true
  }
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  ensure(s)
  // Snake keeps its own pause, since o opens its options over a paused round.
  if (s.game === "snake") return snakeKey(s, e.key, random(s))
  if (e.key === "p") {
    s.paused = !s.paused
    return true
  }
  if (s.paused) {
    if (e.key !== "r") return false
    s.paused = false
  }
  const rnd = random(s)
  if (s.game === "rally" && s.rally) return rallyKey(s, s.rally, e.key, rnd)
  if (s.game === "bricks" && s.bricks) return bricksKey(s, s.bricks, e.key, rnd)
  if (s.game === "toys" && s.toys) return toysKey(s, s.toys, e, rnd)
  if (s.game === "volley" && s.volley) return volleyKey(s, s.volley, e.key, rnd)
  return false
}

function onPointer(s: State, e: ClientPointerEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  // The menu row: a press on a game's name (or its lit margin) switches to it.
  if (e.type === "down" && e.y === 0) {
    const item = menuItems(s).find(each => e.x >= each.x - 1 && e.x <= each.x + each.text.length)
    if (item === undefined) return false
    switchTo(s, item.game)
    return true
  }
  ensure(s)
  const rnd = random(s)
  if (s.game === "snake" && s.snakeMenu !== undefined) return snakeMenuPointer(s, s.snakeMenu, e, rnd)
  if (s.paused) return false
  if (s.game === "rally" && s.rally && (e.type === "move" || e.type === "down")) {
    const r = s.rally
    const was = r.you
    rallyMove(r, ((e.fine?.y ?? e.y + 0.5) - 1) * 2 - r.size / 2)
    if (e.type === "down" && r.phase === "ready") serve(r, 1, rnd)
    // A hover that leaves the paddle where it was draws nothing.
    return e.type === "down" || r.you !== was
  }
  if (s.game === "bricks" && s.bricks && (e.type === "move" || e.type === "down")) {
    const b = s.bricks
    const was = b.px
    bricksMove(b, (e.fine?.x ?? e.x + 0.5) - b.size / 2)
    if (e.type === "down") launch(b, rnd)
    return e.type === "down" || b.px !== was
  }
  if (s.game === "toys" && s.toys) return toysPointer(s.toys, e)
  if (s.game === "volley" && s.volley) return volleyPointer(s.volley, e)
  return false
}

// ---------- The module ----------

// The contract's props (src/PLAY-CONTRACT.md): the game, a count that says
// Play was pressed again, the region asked for and the window's look, and
// from the hooks module the snake's last choices and best scores and the
// arcade as it was last posted (`saved`). A test may add a seed.
type Asked = { game: GameId; ask: number; seed: number | undefined; dark: boolean; snakeOptions: SnakeOptions; snakeBest: Record<string, number>; saved: JsonValue | undefined }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { game?: unknown; ask?: unknown; seed?: unknown; dark?: unknown; snake?: unknown; saved?: JsonValue }) : {}
  const game = GAMES.find(each => each === p.game) ?? "snake"
  const snake = p.snake !== null && typeof p.snake === "object" && !Array.isArray(p.snake) ? (p.snake as { options?: unknown; best?: unknown }) : {}
  return {
    game,
    ask: typeof p.ask === "number" ? p.ask : 0,
    seed: typeof p.seed === "number" ? p.seed : undefined,
    dark: typeof p.dark === "boolean" ? p.dark : true,
    snakeOptions: optionsOf(snake.options),
    snakeBest: bestOf(snake.best),
    saved: p.saved,
  }
}

// ---------- The arcade as it was ----------

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value)
const areNumbers = (value: Record<string, unknown>, keys: readonly string[]) => keys.every(key => typeof value[key] === "number" && Number.isFinite(value[key]))

// Each game's state as an earlier version may have posted it: one that is
// not whole is dropped, and that game alone starts anew.
const WHOLE: Readonly<Record<GameId, (value: Record<string, unknown>) => boolean>> = {
  snake: value => areNumbers(value, ["cols", "rows", "score"]) && Array.isArray(value.body) && (value.body as unknown[]).length > 0 && Array.isArray(value.fruit) && Array.isArray(value.walls) && Array.isArray(value.portals) && typeof value.phase === "string",
  rally: value => areNumbers(value, ["pw", "ph", "size", "you", "cpu", "bx", "by", "vx", "vy"]) && Array.isArray(value.score) && typeof value.phase === "string",
  bricks: value => areNumbers(value, ["pw", "ph", "size", "px", "bx", "by", "score", "lives", "level"]) && Array.isArray(value.wall) && typeof value.phase === "string",
  toys: value => areNumbers(value, ["cols", "rows"]) && Array.isArray(value.toys),
  volley: value => areNumbers(value, ["pw", "ph", "cols", "slots", "launcher", "turn", "count"]) && Array.isArray(value.blocks) && Array.isArray(value.balls) && typeof value.phase === "string",
}

// Whether the game shown moves by itself now, what a restore pauses.
function isMoving(s: State): boolean {
  if (s.game === "snake") return s.snakeMenu === undefined && s.snake?.phase === "run"
  if (s.game === "rally") return s.rally?.phase === "play" || s.rally?.phase === "serve"
  if (s.game === "bricks") return s.bricks?.phase === "play"
  if (s.game === "volley") return s.volley?.phase === "fly"
  return false
}

// Whether a game has nothing to lose to a new one: it ended, or it has not
// got under way (a snake round not yet steered, a rally not yet scored in, a
// wall not yet hit, a volley not yet fired).
function isSpent(s: State, game: GameId): boolean {
  if (game === "snake") return s.snake?.phase === "over" || s.snake?.phase === "ready"
  if (game === "rally") return s.rally?.phase === "over" || (s.rally?.phase === "ready" && s.rally.score[0] + s.rally.score[1] === 0)
  if (game === "bricks") return s.bricks?.phase === "over" || (s.bricks?.phase === "ready" && s.bricks.score === 0)
  if (game === "volley") return s.volley?.phase === "over" || (s.volley?.phase === "aim" && s.volley.turn === 1)
  return false
}

// The arcade an earlier pane left, as the hooks module hands it back: kept
// when it is whole, so a reopen or a reload of the mod goes on with the game
// it was playing. A game that moves by itself comes back paused, to wait for
// the person; Play pressed again for a game that had ended or not got under
// way starts it anew, and for another game switches to it, keeping where
// that one was.
function restored(asked: Asked, w: number, h: number): State | undefined {
  const saved = asked.saved
  if (!isObject(saved) || !GAMES.includes(saved.game as GameId) || !areNumbers(saved, ["seed", "w", "h", "ask"])) return undefined
  const s = JSON.parse(JSON.stringify(saved)) as State
  for (const game of GAMES) {
    const one = (saved as Record<string, unknown>)[game]
    if (one !== undefined && !(isObject(one) && WHOLE[game](one))) s[game] = undefined
  }
  const best = isObject(saved.best) ? saved.best : {}
  s.best = { bricks: Number(best.bricks) || 0, volley: Number(best.volley) || 0 }
  s.snakeOptions = optionsOf(s.snakeOptions)
  s.snakeBest = bestOf(s.snakeBest)
  for (const [key, score] of Object.entries(asked.snakeBest)) s.snakeBest[key] = Math.max(s.snakeBest[key] ?? 0, score)
  if (s.snakeMenu !== undefined && !(isObject(s.snakeMenu) && typeof s.snakeMenu.row === "number")) s.snakeMenu = undefined
  s.paused = s.paused === true
  s.n = 0
  // The rounds still to come are dealt from new randomness, so an older copy
  // of the arcade never replays them.
  s.seed = (s.seed ^ (asked.seed ?? freshSeed())) | 0
  if (w !== s.w || h !== s.h) refit(s, w, h)
  if (asked.ask !== s.ask) {
    s.ask = asked.ask
    if (isSpent(s, asked.game)) {
      s[asked.game] = undefined
      if (asked.game === "snake") s.snakeMenu = undefined
    }
    if (asked.game !== s.game) {
      s.game = asked.game
      s.paused = false
    }
  }
  // A game the desktop made again a moment ago (the mod's code changed, a
  // fault) goes on after a count of three; one from a pane opened again
  // after a while, or one the person paused, comes back paused.
  const gap = typeof saved.savedAt === "number" && Number.isFinite(saved.savedAt) ? Date.now() - saved.savedAt : Infinity
  const isRecent = gap >= 0 && gap < RESUME_MS
  if (isMoving(s) && !(isRecent && !s.paused)) s.paused = true
  s.wait = isMoving(s) && !s.paused ? 3 : 0
  return s
}

const Play: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    s = restored(asked, w, h) ?? {
      game: asked.game,
      ask: asked.ask,
      seed: asked.seed ?? freshSeed(),
      w,
      h,
      paused: false,
      best: { bricks: 0, volley: 0 },
      snakeOptions: asked.snakeOptions,
      snakeBest: asked.snakeBest,
      n: 0,
    }
    if (w >= MIN_COLUMNS && h >= MIN_ROWS) ensure(s)
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.onPointer(e => act(surface, st => onPointer(st, e)))
    // What the hooks module already holds is not posted back to it.
    shared.set(surface, sharedOf(s))
    surface.setState(s)
  } else if (asked.ask !== s.ask || w !== s.w || h !== s.h) {
    // Play pressed again, or a new size: a new state, drawn now. Play
    // starts its game over; the others keep where they were, and a new size
    // carries every game across (refit).
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    if (w !== next.w || h !== next.h) refit(next, w, h)
    if (asked.ask !== next.ask) {
      next.ask = asked.ask
      next[asked.game] = undefined
      if (asked.game === "snake") next.snakeMenu = undefined
      if (w >= MIN_COLUMNS && h >= MIN_ROWS) switchTo(next, asked.game)
      else next.game = asked.game
    }
    next.n++
    s = next
    surface.setState(s)
    share(surface, s)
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

export default Play
