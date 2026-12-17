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

// Wood turning, the game of the lathe backdrop (src/themes/woodturning.ts),
// played by hand in its workshop palette, light or dark with the window.
//
// A blank stands on the chuck, spinning, with the piece to make (a cup, a
// goblet, a bowl, a vase or a candlestick) drawn over it as a faint outline.
// The gouge rides on the tool rest: up and down move it along the piece, left
// presses it in and right draws it back, and wherever its rounded nose is in
// the wood the wood goes, so a deeper cut takes more and the profile follows
// the cut. With the mouse, the gouge follows the pointer along the surface and
// cuts down to it while the button is held. Cutting inside the outline is an
// over-cut, shown red, and costs points. `s` sands (a light pass that takes
// off the tool's ridges, and a little wood), `f` finishes with oil and scores
// it: how closely the profile matches, a bonus for a smooth surface, less the
// over-cuts. `n` mounts the next blank, 1 to 5 pick the piece, `r` starts this
// one again.
//
// Drawn in text cells, two pixels to a cell: a top row (the game, the piece,
// the score, the best), the lathe, and a hint row of keys. A clock runs only
// while the lathe spins (a few seconds after each cut) or shavings fly.

const MIN_COLUMNS = 30
const MIN_ROWS = 14
const MAX_COLUMNS = 120
const MAX_ROWS = 40
// A tick of the spin and the shavings, and how many ticks the lathe runs on
// after the last thing done.
const TICK_MS = 80
const RUN_ON = 30
// The gouge's rounded nose, in pixels.
export const NOSE = 2
// A little more than this inside the outline counts as cut past it.
const SLACK = 0.25

type P2 = [number, number]

// ---------- The pieces ----------

export type Target = {
  id: string
  name: string
  // The blank's radius as a share of its length.
  aspect: number
  // Height along the blank (0 at the chuck, 1 at the top) and radius as a
  // share of the blank's.
  points: readonly P2[]
  wood: string
  ring: string
  hollow: boolean
}

export const TARGETS: readonly Target[] = [
  { id: "cup", name: "cup", aspect: 0.3, wood: "#e6c48c", ring: "#b48446", hollow: true, points: [[0, 0.62], [0.03, 0.7], [0.06, 0.7], [0.09, 0.6], [0.2, 0.64], [0.5, 0.77], [0.8, 0.86], [0.87, 0.89], [0.91, 0.94], [0.95, 0.88], [1, 0.9]] },
  { id: "goblet", name: "goblet", aspect: 0.28, wood: "#cd8b5d", ring: "#8a4a28", hollow: true, points: [[0, 0.72], [0.03, 0.78], [0.06, 0.7], [0.1, 0.42], [0.15, 0.22], [0.2, 0.16], [0.26, 0.16], [0.3, 0.26], [0.34, 0.16], [0.39, 0.18], [0.44, 0.34], [0.51, 0.6], [0.6, 0.8], [0.75, 0.92], [0.9, 0.95], [1, 0.91]] },
  { id: "bowl", name: "bowl", aspect: 0.62, wood: "#93694a", ring: "#4b2f1e", hollow: true, points: [[0, 0.48], [0.04, 0.53], [0.08, 0.53], [0.12, 0.49], [0.18, 0.57], [0.32, 0.76], [0.55, 0.9], [0.78, 0.97], [0.9, 0.98], [1, 0.96]] },
  { id: "vase", name: "vase", aspect: 0.3, wood: "#d8b37c", ring: "#93673a", hollow: true, points: [[0, 0.58], [0.03, 0.64], [0.06, 0.6], [0.15, 0.8], [0.3, 0.95], [0.42, 0.95], [0.55, 0.82], [0.65, 0.6], [0.75, 0.38], [0.82, 0.28], [0.9, 0.27], [0.95, 0.33], [0.98, 0.4], [1, 0.41]] },
  { id: "candlestick", name: "candlestick", aspect: 0.25, wood: "#b8865c", ring: "#6e4529", hollow: false, points: [[0, 0.95], [0.04, 1], [0.08, 0.9], [0.12, 0.5], [0.16, 0.32], [0.22, 0.28], [0.26, 0.42], [0.3, 0.28], [0.42, 0.22], [0.55, 0.25], [0.62, 0.36], [0.66, 0.24], [0.75, 0.2], [0.8, 0.34], [0.84, 0.72], [0.87, 0.74], [0.89, 0.46], [0.95, 0.4], [1, 0.44]] },
]

// A smooth curve through the points with no overshoot (Fritsch and
// Carlson's monotone cubic), so a bead stays a bead.
function monotone(points: readonly P2[]): (h: number) => number {
  const n = points.length
  const xs = points.map(([x]) => x)
  const ys = points.map(([, y]) => y)
  const at = (list: readonly number[], i: number) => list[i] ?? 0
  const slopes = xs.slice(0, -1).map((x, i) => (at(ys, i + 1) - at(ys, i)) / (at(xs, i + 1) - x))
  const tangents = xs.map((_, i) => {
    if (i === 0) return at(slopes, 0)
    if (i === n - 1) return at(slopes, n - 2)
    const a = at(slopes, i - 1)
    const b = at(slopes, i)
    if (a * b <= 0) return 0
    const wa = 2 * (at(xs, i + 1) - at(xs, i)) + (at(xs, i) - at(xs, i - 1))
    const wb = at(xs, i + 1) - at(xs, i) + 2 * (at(xs, i) - at(xs, i - 1))
    return (wa + wb) / (wa / a + wb / b)
  })
  return (h: number) => {
    let i = 0
    while (i < n - 2 && h > at(xs, i + 1)) i++
    const x0 = at(xs, i)
    const span = at(xs, i + 1) - x0
    const t = Math.min(1, Math.max(0, (h - x0) / span))
    const t2 = t * t
    const t3 = t2 * t
    return (2 * t3 - 3 * t2 + 1) * at(ys, i) + (t3 - 2 * t2 + t) * span * at(tangents, i) + (-2 * t3 + 3 * t2) * at(ys, i + 1) + (t3 - t2) * span * at(tangents, i + 1)
  }
}

// One blank on the lathe: radii in pixels for each pixel row up from the
// chuck, as it is now and as the outline asks.
export type Piece = {
  kind: number
  length: number
  blank: number
  target: number[]
  radii: number[]
  sanded: number
  finished: boolean
  score?: Score
}

export type Score = {
  // How much of the stock between blank and outline is where it should be.
  match: number
  // The wood cut away inside the outline, as a share of that stock.
  over: number
  // How free the surface is of the gouge's ridges, beyond the outline's own shape.
  smooth: number
  points: number
}

export function newPiece(kind: number, length: number, blank: number): Piece {
  const target = TARGETS[kind] ?? TARGETS[0]
  const curve = monotone(target?.points ?? [[0, 1], [1, 1]])
  const rows = Math.max(4, Math.round(length))
  return {
    kind,
    length: rows,
    blank,
    target: Array.from({ length: rows }, (_, i) => curve(rows === 1 ? 0 : i / (rows - 1)) * blank),
    radii: new Array<number>(rows).fill(blank),
    sanded: 0,
    finished: false,
  }
}

// The gouge's nose at row `at`, its tip `reach` from the axis: every row it
// covers comes down to the nose's curve. Returns the wood taken.
export function cutAt(piece: Piece, at: number, reach: number): number {
  if (piece.finished) return 0
  let taken = 0
  const tip = Math.max(0.5, reach)
  for (let j = Math.ceil(at - NOSE); j <= Math.floor(at + NOSE); j++) {
    if (j < 0 || j >= piece.length) continue
    const d = j - at
    const edge = tip + (NOSE - Math.sqrt(Math.max(0, NOSE * NOSE - d * d)))
    const now = piece.radii[j] ?? 0
    if (now > edge) {
      taken += now - edge
      piece.radii[j] = edge
    }
  }
  return taken
}

// A pass of sandpaper: each row comes down toward its neighbours' mean, never
// up, and loses a little dust.
export function sand(piece: Piece): void {
  if (piece.finished) return
  const before = piece.radii.slice()
  for (let i = 0; i < piece.length; i++) {
    const here = before[i] ?? 0
    const mean = ((before[i - 1] ?? here) + 2 * here + (before[i + 1] ?? here)) / 4
    piece.radii[i] = Math.max(0.5, Math.min(here, mean) - 0.04)
  }
  piece.sanded++
}

export function scoreOf(piece: Piece): Score {
  let left = 0
  let over = 0
  let stock = 0
  let rough = 0
  for (let i = 0; i < piece.length; i++) {
    const r = piece.radii[i] ?? 0
    const t = piece.target[i] ?? 0
    stock += Math.max(0, piece.blank - t)
    if (r > t) left += r - t
    if (r < t - SLACK) over += t - SLACK - r
    if (i > 0 && i < piece.length - 1) {
      const e = (k: number) => (piece.radii[k] ?? 0) - (piece.target[k] ?? 0)
      rough += Math.abs(e(i) - (e(i - 1) + e(i + 1)) / 2)
    }
  }
  const total = Math.max(1, stock)
  const match = Math.max(0, Math.min(1, 1 - (left + over) / total))
  const smooth = Math.max(0, Math.min(1, 1 - rough / Math.max(1, piece.length) / 0.35))
  const points = Math.max(0, Math.round(800 * match + 200 * match * smooth - 600 * (over / total)))
  return { match, over: over / total, smooth, points }
}

// ---------- The state ----------

type Shaving = { x: number; y: number; vx: number; vy: number; life: number; dust: boolean }

export type State = {
  ask: number
  seed: number
  w: number
  h: number
  paused: boolean
  kind: number
  piece: Piece
  // Where the gouge's tip is: a row along the piece and a distance from the axis.
  at: number
  reach: number
  // The mouse button is down: the gouge cuts to the pointer.
  holding: boolean
  // The turn of the work, in turns, and how many ticks the lathe runs on.
  spin: number
  runOn: number
  shavings: Shaving[]
  best: number[]
  // Counts redraws, so every setState hands over a new object.
  n: number
}

type Surface = ClientSurface<State>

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


// ---------- The workshop's palette ----------

// From src/themes/woodturning.ts: the plank wall, the headstock and chuck,
// the gouge, the shelf's wood for the top and bottom rows, light and dark.
type Palette = {
  wall: string
  bar: string
  barInk: string
  ink: string
  guide: string
  over: string
  head: string
  headTop: string
  steel: string
  steelDark: string
  rest: string
  handle: string
  ferrule: string
  dust: string
}

const LIGHT: Palette = {
  wall: "#f4ecdf",
  bar: "#b98450",
  barInk: "#fff8ec",
  ink: "#4a3a2a",
  guide: "#3f6f9f",
  over: "#c0392b",
  head: "#45524e",
  headTop: "#5c6b66",
  steel: "#c4cbd2",
  steelDark: "#7d858e",
  rest: "#6d777c",
  handle: "#7b4f2c",
  ferrule: "#c9a14a",
  dust: "#e2cfae",
}

const DARK: Palette = {
  wall: "#2a231d",
  bar: "#6e4c2f",
  barInk: "#f4ecdf",
  ink: "#e8dccb",
  guide: "#8fb7dd",
  over: "#ef6a58",
  head: "#3a4542",
  headTop: "#4d5a56",
  steel: "#b5bdc5",
  steelDark: "#6b737c",
  rest: "#7d878c",
  handle: "#8a5a33",
  ferrule: "#c9a14a",
  dust: "#8d7756",
}

const OIL = "#8a4512"

function mix(from: string, to: string, share: number): string {
  if (from.length !== 7 || to.length !== 7) return share < 0.5 ? from : to
  const channel = (hex: string, at: number) => parseInt(hex.slice(at, at + 2), 16)
  const parts = [1, 3, 5].map(at => Math.round(channel(from, at) + (channel(to, at) - channel(from, at)) * share))
  return `#${parts.map(part => clamp(part, 0, 255).toString(16).padStart(2, "0")).join("")}`
}

type Woods = { w0: string; w1: string; w2: string; w3: string; w4: string; grain: string; face: string; ring: string; inner: string; deep: string; shaving: string }

function woodsOf(kind: number, oiled: boolean): Woods {
  const target = TARGETS[kind] ?? TARGETS[0]
  const raw = target?.wood ?? "#d8b37c"
  const wood = oiled ? mix(raw, OIL, 0.25) : raw
  const ring = target?.ring ?? "#93673a"
  return {
    w0: wood,
    w1: mix(wood, "#ffffff", 0.12),
    w2: mix(wood, "#ffffff", oiled ? 0.4 : 0.27),
    w3: mix(wood, "#000000", 0.3),
    w4: mix(wood, "#000000", 0.13),
    grain: mix(wood, "#000000", 0.38),
    face: mix(wood, "#000000", 0.07),
    ring: oiled ? mix(ring, OIL, 0.25) : ring,
    inner: mix(wood, "#000000", 0.22),
    deep: mix(wood, "#000000", 0.58),
    shaving: mix(raw, "#000000", 0.05),
  }
}

// ---------- Where things are ----------

// In pixels on the board (the rows between the top and hint rows, two pixels
// to a cell row): the axis's column, the chuck's top row, the piece's length
// and blank radius for this pane, and the tool rest's column.
type Place = { ax: number; chuck: number; length: number; blank: number; rest: number; ph: number }

function placeOf(w: number, h: number, kind: number): Place {
  const ph = 2 * (h - 2)
  const chuck = ph - 7
  const ax = Math.floor(w * 0.4)
  const room = Math.max(4, Math.min(ax - 2, w - ax - 16))
  const aspect = TARGETS[kind]?.aspect ?? 0.3
  const length = Math.max(6, Math.min(chuck - 5, Math.floor(room / aspect)))
  const blank = Math.max(3, Math.min(room, length * aspect))
  return { ax, chuck, length, blank, rest: ax + Math.ceil(blank) + 2, ph }
}

// The pixel row of a row of the piece.
const rowY = (p: Place, i: number) => p.chuck - 1 - i

// The least reach at which the nose at `at` touches no wood: where hovering
// puts the gouge.
function surfaceReach(piece: Piece, at: number): number {
  let most = 0.5
  for (let j = Math.ceil(at - NOSE); j <= Math.floor(at + NOSE); j++) {
    if (j < 0 || j >= piece.length) continue
    const d = j - at
    most = Math.max(most, (piece.radii[j] ?? 0) - (NOSE - Math.sqrt(Math.max(0, NOSE * NOSE - d * d))))
  }
  return most
}

// ---------- Drawing ----------

function drawBoard(c: Canvas, s: State, look: Palette): void {
  const p = placeOf(s.w, s.h, s.kind)
  const piece = s.piece
  const w = s.w
  const ph = p.ph
  const px: string[] = new Array<string>(w * ph).fill(look.wall)
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < ph ? y * w + x : -1)
  const set = (x: number, y: number, color: string) => {
    const i = at(Math.floor(x), Math.floor(y))
    if (i >= 0) px[i] = color
  }
  const blend = (x: number, y: number, color: string, share: number) => {
    const i = at(Math.floor(x), Math.floor(y))
    if (i >= 0) px[i] = mix(px[i] ?? look.wall, color, share)
  }
  // The headstock, and the chuck on it.
  const half = Math.ceil(p.blank) + 4
  for (let y = p.chuck + 4; y < ph; y++) for (let x = p.ax - half; x < p.ax + half + 8; x++) set(x, y, y === p.chuck + 4 ? look.headTop : look.head)
  const jaw = Math.max(3, Math.min(6, Math.round(p.blank * 0.45)))
  for (let y = p.chuck; y < p.chuck + 4; y++) {
    for (let x = p.ax - jaw; x < p.ax + jaw; x++) {
      const u = (x + 0.5 - p.ax) / jaw
      const lit = u < -0.6 ? look.steelDark : u < 0.2 ? look.steel : mix(look.steel, look.steelDark, 0.5)
      set(x, y, y === p.chuck && Math.abs(u) > 0.25 && Math.abs(u) < 0.7 ? look.steelDark : lit)
    }
  }
  // The tool rest beside the blank.
  for (let y = p.chuck - p.length - 2; y < p.chuck + 4; y++) set(p.rest, y, look.rest)

  // The wood: bands of light across the round, grain turning with the spin.
  const woods = woodsOf(piece.kind, piece.finished)
  const spin = s.spin
  for (let i = 0; i < piece.length; i++) {
    const r = piece.radii[i] ?? 0
    const y = rowY(p, i)
    for (let x = Math.floor(p.ax - r - 1); x <= Math.ceil(p.ax + r); x++) {
      const dx = x + 0.5 - p.ax
      if (Math.abs(dx) >= r) continue
      const u = clamp(dx / Math.max(0.5, r), -1, 1)
      let color = u < -0.8 ? woods.w0 : u < -0.2 ? woods.w2 : u < 0.55 ? woods.w1 : woods.w3
      // A grain line where the wood's turn puts one: eight round the work,
      // drawn closer together toward the edges as on a cylinder.
      const turn = Math.asin(u) / (2 * Math.PI) + spin
      const line = (((turn * 8) % 1) + 1) % 1
      if (line < 0.12 && Math.abs(u) < 0.92) color = mix(color, woods.grain, 0.45)
      set(x, y, color)
    }
  }
  // The top face: end grain round an off-centre pith, turning; hollowed once finished.
  const top = piece.radii[piece.length - 1] ?? 0
  const ry = Math.max(1, Math.round(top * 0.22))
  const yc = rowY(p, piece.length - 1) + 0.5
  const wall = Math.max(1.2, top * 0.12)
  const hollow = piece.finished && (TARGETS[piece.kind]?.hollow ?? false)
  const angle = spin * 2 * Math.PI
  for (let y = Math.floor(yc - ry); y <= Math.ceil(yc + ry); y++) {
    for (let x = Math.floor(p.ax - top); x <= Math.ceil(p.ax + top); x++) {
      const fx = (x + 0.5 - p.ax) / top
      const fy = (y + 0.5 - yc) / ry
      if (fx * fx + fy * fy > 1) continue
      const inside = Math.sqrt(fx * fx + fy * fy) * top
      if (hollow && inside < top - wall) {
        set(x, y, fy < -0.25 ? woods.inner : woods.deep)
        continue
      }
      const rx = fx * Math.cos(angle) - fy * Math.sin(angle) - 0.25
      const rz = fx * Math.sin(angle) + fy * Math.cos(angle) + 0.1
      const ring = (Math.sqrt(rx * rx + rz * rz) * 4.5) % 1
      set(x, y, ring < 0.32 ? woods.ring : woods.face)
    }
  }
  // The outline of the piece to make, faint; red where it is cut past.
  if (!piece.finished) {
    for (let i = 0; i < piece.length; i++) {
      const t = piece.target[i] ?? 0
      const r = piece.radii[i] ?? 0
      const y = rowY(p, i)
      const color = r < t - SLACK ? look.over : look.guide
      const share = r < t - SLACK ? 0.85 : 0.5
      blend(Math.floor(p.ax - t), y, color, share)
      blend(Math.floor(p.ax + t - 1e-6), y, color, share)
    }
  }
  // The gouge: steel to the tip, a ferrule, the handle off to the right.
  if (!piece.finished) {
    const y = rowY(p, Math.round(s.at))
    const tip = Math.floor(p.ax + s.reach)
    for (let x = tip; x < w; x++) {
      const along = x - tip
      if (along < 9) set(x, y, along === 0 && s.holding ? "#ffffff" : along < 2 ? look.steel : mix(look.steel, look.steelDark, 0.35))
      else if (along < 10) set(x, y, look.ferrule)
      else {
        set(x, y, look.handle)
        set(x, y + 1, mix(look.handle, "#000000", 0.25))
      }
    }
  }
  // Shavings in the air.
  for (const shaving of s.shavings) set(shaving.x, shaving.y, shaving.dust ? look.dust : woods.shaving)

  // Into cells: each cell is its upper pixel over its lower one.
  for (let row = 0; row < ph / 2; row++) {
    for (let x = 0; x < w; x++) {
      const upper = px[at(x, row * 2)] ?? look.wall
      const lower = px[at(x, row * 2 + 1)] ?? look.wall
      if (upper === lower) put(c, x, row + 1, " ", "", upper)
      else put(c, x, row + 1, "▀", upper, lower)
    }
  }
}

// What the top row says on the right, longest first; the first that fits is drawn.
function status(s: State): string[] {
  const name = TARGETS[s.kind]?.name ?? ""
  const best = s.best[s.kind] ?? 0
  const piece = s.piece
  const score = piece.score ?? scoreOf(piece)
  const pct = (value: number) => `${Math.round(value * 100)}%`
  const over = score.over > 0.0005 ? `  over ${pct(Math.max(0.01, score.over))}` : ""
  const bestText = best > 0 ? `  best ${best}` : ""
  if (piece.finished) {
    return [`${name}  ${score.points} points  match ${pct(score.match)}  smooth ${pct(score.smooth)}${over}${bestText}`, `${name}  ${score.points} points${bestText}`, `${score.points} points`, `${score.points}`]
  }
  return [`${name}  match ${pct(score.match)}  smooth ${pct(score.smooth)}${over}${bestText}`, `${name}  match ${pct(score.match)}${over}`, `${pct(score.match)}${over}`]
}

const HINTS_PLAY = [
  "↑↓ move  ← cut  → back  drag to cut  s sand  f finish  n next  1-5 piece  p pause",
  "↑↓ move  ← cut  → back  drag cuts  s sand  f finish  n next  1-5",
  "↑↓ move  ← cut  → back  s sand  f finish  n next",
  "↑↓ ← cut  s f n",
]
const HINTS_DONE = ["n next blank  r turn it again  1-5 pick a piece", "n next  r again  1-5 piece", "n r 1-5"]

function draw(surface: Surface, s: State, dark: boolean): RenderElement {
  const look = dark ? DARK : LIGHT
  const c = canvas(s.w, s.h, look.wall)
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) {
    smallNote("Make the pane a little bigger to play.", s.w, s.h).forEach((line, y) => write(c, 0, y, line, look.ink))
    return render(surface, c, look.wall)
  }
  for (let x = 0; x < s.w; x++) {
    put(c, x, 0, " ", "", look.bar)
    put(c, x, s.h - 1, " ", "", look.bar)
  }
  drawBoard(c, s, look)
  const name = " Wood turning "
  write(c, 0, 0, name, look.barInk, look.bar, true)
  const said = status(s).find(text => name.length + text.length + 2 <= s.w)
  if (said !== undefined) write(c, s.w - said.length - 1, 0, said, look.barInk, look.bar)
  if (s.paused) write(c, Math.max(0, Math.floor((s.w - 8) / 2)), 1, " paused ", look.barInk, look.bar, true)
  const hints = s.piece.finished ? HINTS_DONE : HINTS_PLAY
  const hint = hints.find(text => text.length + 1 <= s.w) ?? ""
  write(c, 1, s.h - 1, hint, look.barInk, look.bar)
  return render(surface, c, look.wall)
}

// ---------- The clock ----------

const isSmall = (s: State) => s.w < MIN_COLUMNS || s.h < MIN_ROWS

// How often the game ticks, or 0 when nothing moves: the lathe runs on a few
// seconds after each cut and sanding pass, and shavings fall till they land.
function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.paused || isSmall(s)) return 0
  return s.runOn > 0 || s.shavings.length > 0 ? TICK_MS : 0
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

export function tick(s: State, surface?: { isWindowFocused: boolean }): boolean {
  if ((surface !== undefined && !surface.isWindowFocused) || s.paused) return false
  if (s.runOn <= 0 && s.shavings.length === 0) return false
  if (s.runOn > 0) {
    s.runOn--
    s.spin = (s.spin + 0.07) % 1
  }
  const p = placeOf(s.w, s.h, s.kind)
  s.shavings = s.shavings
    .map(each => ({ ...each, x: each.x + each.vx, y: each.y + each.vy, vx: each.vx * 0.96, vy: each.vy + (each.dust ? 0.05 : 0.28), life: each.life - 1 }))
    .filter(each => each.life > 0 && each.y < p.ph && each.x < s.w && each.x >= 0)
  return true
}

// ---------- Cutting and the rest ----------

// The gouge moved in a straight line to (at, reach), cutting all the way.
function cutTo(s: State, at: number, reach: number): boolean {
  const piece = s.piece
  if (piece.finished) return false
  const toAt = clamp(at, 0, piece.length - 1)
  const toReach = clamp(reach, 0.5, piece.blank + 6)
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(toAt - s.at), Math.abs(toReach - s.reach)) / 0.5))
  let taken = 0
  for (let k = 1; k <= steps; k++) {
    const share = k / steps
    taken += cutAt(piece, s.at + (toAt - s.at) * share, s.reach + (toReach - s.reach) * share)
  }
  const moved = toAt !== s.at || toReach !== s.reach
  s.at = toAt
  s.reach = toReach
  if (taken > 0) {
    s.runOn = RUN_ON
    const p = placeOf(s.w, s.h, s.kind)
    const rnd = random(s)
    const count = Math.min(5, 1 + Math.floor(taken))
    for (let n = 0; n < count && s.shavings.length < 40; n++) {
      s.shavings.push({ x: p.ax + s.reach + 1, y: rowY(p, Math.round(s.at)), vx: 0.4 + rnd() * 1.3, vy: -(0.5 + rnd() * 1.4), life: 8 + Math.floor(rnd() * 9), dust: false })
    }
  }
  return moved || taken > 0
}

function sandPiece(s: State): boolean {
  if (s.piece.finished) return false
  sand(s.piece)
  s.runOn = RUN_ON
  const p = placeOf(s.w, s.h, s.kind)
  const rnd = random(s)
  for (let n = 0; n < 4 && s.shavings.length < 40; n++) {
    const i = Math.floor(rnd() * s.piece.length)
    s.shavings.push({ x: p.ax + (s.piece.radii[i] ?? 0) + 1, y: rowY(p, i), vx: 0.3 + rnd() * 0.5, vy: -(0.1 + rnd() * 0.4), life: 6 + Math.floor(rnd() * 6), dust: true })
  }
  return true
}

function finish(s: State): boolean {
  if (s.piece.finished) return false
  const score = scoreOf(s.piece)
  s.piece.finished = true
  s.piece.score = score
  s.best[s.kind] = Math.max(s.best[s.kind] ?? 0, score.points)
  s.runOn = 0
  s.holding = false
  return true
}

function mount(s: State, kind: number): void {
  const p = placeOf(s.w, s.h, kind)
  s.kind = kind
  s.piece = newPiece(kind, p.length, p.blank)
  s.at = Math.round(s.piece.length * 0.8)
  s.reach = s.piece.blank + 1
  s.holding = false
  s.shavings = []
  s.runOn = 0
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

export function onKey(s: State, e: ClientKeyEvent): boolean {
  if (isSmall(s)) return false
  if (e.key === "p") {
    if (s.piece.finished && !s.paused) return false
    s.paused = !s.paused
    return true
  }
  if (s.paused) {
    if (e.key !== "r") return false
    s.paused = false
  }
  const fast = e.shift === true
  const pick = Number(e.key)
  if (Number.isInteger(pick) && pick >= 1 && pick <= TARGETS.length && e.key.length === 1) {
    mount(s, pick - 1)
    return true
  }
  switch (e.key) {
    case "n":
      mount(s, (s.kind + 1) % TARGETS.length)
      return true
    case "r":
      mount(s, s.kind)
      return true
    case "s":
      return sandPiece(s)
    case "f":
      return finish(s)
    case "up":
    case "w":
      return cutTo(s, s.at + (fast ? 4 : 1), s.reach)
    case "down":
      return cutTo(s, s.at - (fast ? 4 : 1), s.reach)
    case "left":
    case "a":
      return cutTo(s, s.at, s.reach - (fast ? 2 : 0.5))
    case "right":
    case "d":
      return cutTo(s, s.at, s.reach + (fast ? 4 : 1))
    default:
      return false
  }
}

// The pointer in the piece's terms: a row along it and a distance from the axis.
function pointerOf(s: State, e: ClientPointerEvent): P2 {
  const p = placeOf(s.w, s.h, s.kind)
  const x = e.fine?.x ?? e.x + 0.5
  const y = ((e.fine?.y ?? e.y + 0.5) - 1) * 2
  return [p.chuck - 0.5 - y, Math.abs(x - p.ax)]
}

export function onPointer(s: State, e: ClientPointerEvent): boolean {
  if (isSmall(s) || s.paused || s.piece.finished) return false
  if (e.type === "up" || e.type === "leave") {
    if (!s.holding) return false
    s.holding = false
    return true
  }
  const [at, reach] = pointerOf(s, e)
  if ((e.type === "down" && e.button === "left") || (e.type === "move" && s.holding && e.button !== undefined)) {
    s.holding = true
    return cutTo(s, at, reach)
  }
  if (e.type !== "move") return false
  // Hovering: the gouge rides along the surface, cutting nothing.
  const row = clamp(at, 0, s.piece.length - 1)
  const rest = Math.max(reach, surfaceReach(s.piece, row) + 0.01)
  const next = Math.min(rest, s.piece.blank + 6)
  if (row === s.at && next === s.reach) return false
  s.at = row
  s.reach = next
  return true
}

// ---------- The module ----------

type Asked = { ask: number; seed: number | undefined; dark: boolean }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { ask?: unknown; seed?: unknown; dark?: unknown }) : {}
  return { ask: typeof p.ask === "number" ? p.ask : 0, seed: typeof p.seed === "number" ? p.seed : undefined, dark: typeof p.dark === "boolean" ? p.dark : true }
}

function regionOf(props: JsonValue, surface: Surface): P2 {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 60
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 22
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

// A new size keeps the piece: its rows and radii stretched to the new lathe.
function refit(s: State, w: number, h: number): void {
  s.w = w
  s.h = h
  if (isSmall(s)) return
  const p = placeOf(w, h, s.kind)
  const old = s.piece
  const fresh = newPiece(s.kind, p.length, p.blank)
  const scale = fresh.blank / old.blank
  fresh.radii = fresh.radii.map((_, i) => {
    const at = old.length === 1 ? 0 : (i / Math.max(1, fresh.length - 1)) * (old.length - 1)
    const low = Math.floor(at)
    const a = old.radii[low] ?? old.blank
    const b = old.radii[Math.min(old.length - 1, low + 1)] ?? a
    return (a + (b - a) * (at - low)) * scale
  })
  fresh.sanded = old.sanded
  fresh.finished = old.finished
  if (old.score !== undefined) fresh.score = old.score
  s.at = clamp((s.at / Math.max(1, old.length - 1)) * (fresh.length - 1), 0, fresh.length - 1)
  s.reach = s.reach * scale
  s.piece = fresh
  s.shavings = []
}

export function newState(w: number, h: number, ask: number, seed: number): State {
  const s: State = { ask, seed, w, h, paused: false, kind: 0, piece: newPiece(0, 4, 3), at: 0, reach: 4, holding: false, spin: 0, runOn: 0, shavings: [], best: TARGETS.map(() => 0), n: 0 }
  mount(s, 0)
  return s
}

const Woodturning: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    s = newState(w, h, asked.ask, asked.seed ?? freshSeed())
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.onPointer(e => act(surface, st => onPointer(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || w !== s.w || h !== s.h) {
    // Play pressed again (a fresh blank), or a new size (the same piece, refitted).
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    if (w !== next.w || h !== next.h) refit(next, w, h)
    if (asked.ask !== next.ask) {
      next.ask = asked.ask
      next.paused = false
      mount(next, next.kind)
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

export default Woodturning
