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

// Party: seven aim-and-timing games against the bot or a friend at the same
// keyboard (src/themes/party.ts plays darts and mini golf by itself).
//
//   darts     a wobbling sight; 501 down to a double, or round the clock
//   cuppong   a rack of six cups: side aim, arc and a power meter
//   archery   four ends, the target farther each time, wind to aim off for
//   minigolf  six holes of walls, slopes, a sweeper and a shuttle
//   bowling   five frames: where to start, the hook and a swinging aim
//   knockout  three pucks a side, flicked at once on a shrinking floe
//   tanks     an artillery duel over hills: angle, power and wind
//
// The players take turns, so either set of keys (WASD and space, or the
// arrows and Enter) plays whoever's turn it is. 1 is a match against the
// bot, 2 a match for two at one keyboard, r a rematch, p a pause.
//
// Drawn in text cells: a top row (the game, the score, the rule), the game in
// half-cell pixels with words beside it, and a hint row of keys. The clock
// runs only while something moves or the bot is thinking.

type GameId = "darts" | "cuppong" | "archery" | "minigolf" | "bowling" | "knockout" | "tanks"
const GAMES: readonly GameId[] = ["darts", "cuppong", "archery", "minigolf", "bowling", "knockout", "tanks"]

// ready: waiting for a first key. aim: a player (or the bot) lines up a shot.
// fly: the shot moves. between: a pause that shows what happened. over: the
// match is decided.
type Phase = "ready" | "aim" | "fly" | "between" | "over"

type State = {
  game: GameId
  ask: number
  seed: number
  w: number
  h: number
  mode: Mode
  paused: boolean
  phase: Phase
  // Whose shot it is.
  turn: Side
  // The game's own clock in milliseconds, so a test can replay it.
  t: number
  // When a pause ends, and who shoots next then (-1: the match is over).
  until: number
  then: Side | -1
  // Whether the pause hands over a fresh turn or the same one going on.
  fresh: boolean
  note: string
  // When the bot acts next.
  botAt: number
  // Matches each side has won since the pane opened.
  wins: [number, number]
  darts?: Darts
  cups?: Cups
  archery?: Archery
  golf?: Golf
  bowling?: Bowling
  knockout?: Knockout
  tanks?: Tanks
  // Counts redraws, so every setState hands over a new object.
  n: number
}

type Surface = ClientSurface<State>

const TICK = 40
const MIN_COLUMNS = 40
const MIN_ROWS = 16
const MOST: [number, number] = [120, 40]
const BETWEEN_MS = 1500
const BOT_THINK = 900

// ---------- kit: shared by party.ts, duel.ts and turns.ts (copied, since a surface module imports nothing) ----------

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const TAU = Math.PI * 2

// Seeded, so a test can replay a game; the seed lives in the state.
function random(s: { seed: number }): () => number {
  return () => {
    let t = (s.seed = (s.seed + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// A roughly normal number, mean 0 and spread 1, for a bot's aim.
const gauss = (rnd: () => number) => (rnd() + rnd() + rnd() + rnd() - 2) * 1.73

// ---------- Drawing in cells ----------

type Canvas = { w: number; h: number; ch: string[]; fg: string[]; bg: string[]; bold: boolean[] }

function canvas(w: number, h: number, bg: string): Canvas {
  const size = w * h
  return { w, h, ch: new Array<string>(size).fill(" "), fg: new Array<string>(size).fill(""), bg: new Array<string>(size).fill(bg), bold: new Array<boolean>(size).fill(false) }
}

function put(c: Canvas, x: number, y: number, ch: string, fg?: string, bg?: string, bold?: boolean): void {
  x = Math.floor(x)
  y = Math.floor(y)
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

// A line of words centred on row `y`.
function centre(c: Canvas, y: number, text: string, fg: string, bg?: string, bold?: boolean): void {
  const line = text.slice(0, c.w)
  write(c, Math.floor((c.w - line.length) / 2), y, line, fg, bg, bold)
}

function fillCells(c: Canvas, x: number, y: number, w: number, h: number, bg: string): void {
  for (let row = y; row < y + h; row++) for (let column = x; column < x + w; column++) put(c, column, row, " ", "", bg)
}

// ---------- Half-cell pixels ----------

// A picture two pixels to a cell, top and bottom, so its pixels are square on
// the code font. "" is no paint: the cell's own ground shows.
type Pix = { w: number; h: number; c: string[] }

const pixels = (w: number, h: number, fill = ""): Pix => ({ w, h, c: new Array<string>(Math.max(0, w * h)).fill(fill) })

function dot(p: Pix, x: number, y: number, color: string): void {
  x = Math.round(x)
  y = Math.round(y)
  if (x < 0 || y < 0 || x >= p.w || y >= p.h) return
  p.c[y * p.w + x] = color
}

const pixelAt = (p: Pix, x: number, y: number): string => (x < 0 || y < 0 || x >= p.w || y >= p.h ? "" : (p.c[y * p.w + x] ?? ""))

function rect(p: Pix, x: number, y: number, w: number, h: number, color: string): void {
  const x0 = Math.max(0, Math.round(x))
  const y0 = Math.max(0, Math.round(y))
  const x1 = Math.min(p.w, Math.round(x + w))
  const y1 = Math.min(p.h, Math.round(y + h))
  for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) p.c[yy * p.w + xx] = color
}

// A filled disc, its centre and radius in pixels.
function disc(p: Pix, cx: number, cy: number, r: number, color: string): void {
  const y0 = Math.max(0, Math.floor(cy - r))
  const y1 = Math.min(p.h - 1, Math.ceil(cy + r))
  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy
    const half = r * r - dy * dy
    if (half < 0) continue
    const span = Math.sqrt(half)
    const x0 = Math.max(0, Math.round(cx - span))
    const x1 = Math.min(p.w, Math.round(cx + span))
    for (let x = x0; x < x1; x++) p.c[y * p.w + x] = color
  }
  if (r < 0.8) dot(p, cx - 0.5, cy - 0.5, color)
}

function ring(p: Pix, cx: number, cy: number, r: number, color: string): void {
  const steps = Math.max(12, Math.ceil(r * 8))
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * TAU
    dot(p, cx - 0.5 + Math.cos(a) * r, cy - 0.5 + Math.sin(a) * r, color)
  }
}

function line(p: Pix, x0: number, y0: number, x1: number, y1: number, color: string): void {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))))
  for (let i = 0; i <= steps; i++) dot(p, x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, color)
}

// The picture onto the canvas with its top-left pixel at cell (left, top):
// "▀" ink over ground, or one colour as the cell's ground.
function blit(c: Canvas, p: Pix, left: number, top: number): void {
  for (let row = 0; row * 2 < p.h; row++) {
    for (let x = 0; x < p.w; x++) {
      const cx = left + x
      const cy = top + row
      if (cx < 0 || cy < 0 || cx >= c.w || cy >= c.h) continue
      const i = cy * c.w + cx
      const ground = c.bg[i] ?? ""
      const up = pixelAt(p, x, row * 2) || ground
      const down = pixelAt(p, x, row * 2 + 1) || ground
      if (up === down) {
        c.ch[i] = " "
        c.bg[i] = up
      } else {
        c.ch[i] = "▀"
        c.fg[i] = up
        c.bg[i] = down
      }
    }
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

// ---------- The party's palette ----------

// From src/themes/party.ts: a warm room by day, a dim one at night; the left
// player in coral, the right one in blue, gold for what scores.
type Palette = {
  ground: string
  frame: string
  panel: string
  ink: string
  strong: string
  p1: string
  p1soft: string
  p2: string
  p2soft: string
  gold: string
  green: string
  white: string
  shadow: string
}

const LIGHT: Palette = {
  ground: "#f4efe6",
  frame: "#e4dccd",
  panel: "#ebe4d6",
  ink: "#736a5d",
  strong: "#3d3832",
  p1: "#d65a3c",
  p1soft: "#efb6a2",
  p2: "#2f78b0",
  p2soft: "#a9c9e3",
  gold: "#d9a23a",
  green: "#5e9b58",
  white: "#fffdf8",
  shadow: "#cfc6b6",
}

const DARK: Palette = {
  ground: "#14161b",
  frame: "#252932",
  panel: "#1c1f26",
  ink: "#9c958a",
  strong: "#eee7da",
  p1: "#f27c5e",
  p1soft: "#7a3e31",
  p2: "#5aa8e2",
  p2soft: "#2c4a63",
  gold: "#efc35c",
  green: "#7fc274",
  white: "#f4efe6",
  shadow: "#0c0d10",
}

// A line across the board's middle, for "a key starts" and "game over".
function banner(c: Canvas, row: number, text: string, look: Palette): void {
  const line = ` ${text} `.slice(0, Math.max(0, c.w - 2))
  write(c, Math.max(0, Math.floor((c.w - line.length) / 2)), row, line, look.ground, look.strong, true)
}

// What a pane too small to play in says: the words wrapped to its width, or
// "Too small" when they would not fit its rows; never a word cut in two.
function smallNote(text: string, w: number, h: number): string[] {
  for (const said of [text, "Too small"]) {
    const lines: string[] = []
    let row = ""
    for (const word of said.split(" ")) {
      const next = row === "" ? word : `${row} ${word}`
      if (next.length <= w) row = next
      else {
        if (row !== "") lines.push(row)
        row = word
      }
    }
    if (row !== "") lines.push(row)
    if (lines.length <= h && lines.every(each => each.length <= w)) return lines
  }
  return []
}

// The top row (the game's name on the left, the first status that fits on
// the right) and the hint row of keys at the bottom.
function frameRows(c: Canvas, look: Palette, name: string, status: readonly string[], hint: string): void {
  for (let x = 0; x < c.w; x++) {
    put(c, x, 0, " ", "", look.frame)
    put(c, x, c.h - 1, " ", "", look.frame)
  }
  const title = ` ${name} `
  write(c, 0, 0, title, look.ground, look.strong, true)
  const said = status.find(text => title.length + text.length + 2 <= c.w)
  if (said !== undefined) write(c, c.w - said.length - 1, 0, said, look.strong, look.frame)
  write(c, 0, c.h - 1, ` ${hint}`.slice(0, c.w), look.ink, look.frame)
}

// ---------- Two players on one keyboard ----------

// "bot": you (the left player, WASD and space, or the arrows) against the
// bot. "duo": the left player on WASD and space, the right one on the arrows
// and Enter. 1 and 2 switch, and start the match over.
type Mode = "bot" | "duo"
type Side = 0 | 1

const isSpace = (key: string) => key === " " || key === "space"
const isEnter = (key: string) => key === "return" || key === "enter"

// Which player a key belongs to in a two-player game, or none.
function sideOfKey(key: string): Side | undefined {
  if (key === "w" || key === "a" || key === "s" || key === "d" || isSpace(key)) return 0
  if (key === "up" || key === "down" || key === "left" || key === "right" || isEnter(key)) return 1
  return undefined
}

// A key's direction on the screen, x right and y down, from either set.
function dirOfKey(key: string): [number, number] | undefined {
  if (key === "w" || key === "up") return [0, -1]
  if (key === "s" || key === "down") return [0, 1]
  if (key === "a" || key === "left") return [-1, 0]
  if (key === "d" || key === "right") return [1, 0]
  return undefined
}

const isFire = (key: string) => isSpace(key) || isEnter(key)

// The two players' names, as the top row and banners say them.
const namesOf = (mode: Mode): [string, string] => (mode === "bot" ? ["you", "bot"] : ["P1", "P2"])

function regionOf(props: JsonValue, surface: { columns: number; rows: number }, most: [number, number]): [number, number] {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 76
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 30
  return [Math.min(most[0], Math.floor(w)), Math.min(most[1], Math.floor(h))]
}

// ---------- kit end ----------

// ---------- Darts ----------

// The board in its own units: 1 is the outside of the double ring, y down.
// The rings are wider than a real board's so that they read in pixels.
const DART_BULL = 0.07
const DART_OUTER_BULL = 0.16
const DART_TRIPLE: readonly [number, number] = [0.5, 0.6]
const DART_DOUBLE: readonly [number, number] = [0.88, 1]
// The numbers clockwise from the top, as every board has them.
const DART_ORDER: readonly number[] = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5]
export const DARTS_LEGS = 2
// How far the sight wanders, in board units, and how far a key moves it.
const DART_WOBBLE = 0.1
const DART_STEP = 0.05

type DartsRule = "501" | "clock"
export type DartHit = { points: number; number: number; mult: 0 | 1 | 2 | 3; label: string }
type Dart = { x: number; y: number; side: Side; label: string }

export type Darts = {
  rule: DartsRule
  // 501: the points each side has left. Round the clock: the number each
  // side needs next, 1 to 20, then 25 for the bull, 26 once home.
  left: [number, number]
  legs: [number, number]
  // Who threw first this leg; the next leg the other does.
  starter: Side
  // This turn's darts, on the board until the turn is over.
  thrown: Dart[]
  // What the side had at the turn's start, for a bust.
  turnFrom: number
  aim: [number, number]
  // Each side's last turn, for the panel.
  last: [string, string]
}

// The segment under a point: 0 is the 20 at the top, then clockwise.
function dartSegment(x: number, y: number): number {
  const angle = Math.atan2(x, -y)
  return Math.floor(((((angle + Math.PI / 20) % TAU) + TAU) % TAU) / (TAU / 20)) % 20
}

// What a dart at (x, y) scores.
export function dartScore(x: number, y: number): DartHit {
  const r = Math.hypot(x, y)
  if (r < DART_BULL) return { points: 50, number: 25, mult: 2, label: "bull" }
  if (r < DART_OUTER_BULL) return { points: 25, number: 25, mult: 1, label: "25" }
  if (r > DART_DOUBLE[1]) return { points: 0, number: 0, mult: 0, label: "miss" }
  const number = DART_ORDER[dartSegment(x, y)] ?? 20
  const mult = r >= DART_DOUBLE[0] ? 2 : r >= DART_TRIPLE[0] && r < DART_TRIPLE[1] ? 3 : 1
  return { points: number * mult, number, mult, label: `${mult === 2 ? "D" : mult === 3 ? "T" : ""}${number}` }
}

// The middle of number n's bed at radius r (25 is the bull).
export function dartSpot(number: number, r: number): [number, number] {
  if (number === 25) return [0, 0]
  const angle = (Math.max(0, DART_ORDER.indexOf(number)) * TAU) / 20
  return [Math.sin(angle) * r, -Math.cos(angle) * r]
}

const DART_SINGLE = 0.75
const DART_TRIPLE_MID = (DART_TRIPLE[0] + DART_TRIPLE[1]) / 2
const DART_DOUBLE_MID = (DART_DOUBLE[0] + DART_DOUBLE[1]) / 2

function newDarts(rule: DartsRule, starter: Side): Darts {
  const start = rule === "501" ? 501 : 1
  return { rule, left: [start, start], legs: [0, 0], starter, thrown: [], turnFrom: start, aim: [0, 0], last: ["", ""] }
}

// Where the sight is at time t: the aim and a slow wander round it.
export function dartSight(aim: readonly [number, number], t: number, amount = DART_WOBBLE): [number, number] {
  const u = t / 1000
  const [ax, ay] = aim
  return [ax + amount * (0.75 * Math.sin(u * 1.9) + 0.25 * Math.sin(u * 4.3 + 1)), ay + amount * (0.75 * Math.sin(u * 1.3 + 2) + 0.25 * Math.cos(u * 3.7))]
}

// The bot's target: treble 20 while the score is high, a single that leaves
// a double, the double itself; round the clock, the bed it needs.
export function dartsTarget(g: Darts, side: Side): [number, number] {
  const left = g.left[side]
  if (g.rule === "clock") return left >= 25 ? [0, 0] : dartSpot(left, DART_SINGLE)
  if (left === 50) return [0, 0]
  if (left <= 40 && left % 2 === 0) return dartSpot(left / 2, DART_DOUBLE_MID)
  if (left <= 60) {
    for (const leave of [32, 40, 16, 24, 8, 36, 20, 12, 4, 2]) {
      const need = left - leave
      if (need >= 1 && need <= 20) return dartSpot(need, DART_SINGLE)
    }
  }
  if (left <= 100 && left > 60) {
    // A treble that leaves a double of 40 or under.
    for (const number of [20, 19, 18, 17, 16, 15]) {
      const rest = left - number * 3
      if (rest >= 2 && rest <= 40 && rest % 2 === 0) return dartSpot(number, DART_TRIPLE_MID)
    }
  }
  return dartSpot(20, DART_TRIPLE_MID)
}

// The bot's throw: its target, off by a hand's error.
export function dartsBot(g: Darts, side: Side, rnd: () => number): [number, number] {
  const [x, y] = dartsTarget(g, side)
  return [x + gauss(rnd) * 0.1, y + gauss(rnd) * 0.1]
}

// What a dart did to the match: "on" (throw again), "turn" (the turn is
// over), "bust", "leg" (the side won the leg) or "match".
export type DartResult = "on" | "turn" | "bust" | "leg" | "match"

export function dartThrow(g: Darts, side: Side, x: number, y: number): { hit: DartHit; result: DartResult } {
  const hit = dartScore(x, y)
  g.thrown.push({ x, y, side, label: hit.label })
  let result: DartResult = g.thrown.length >= 3 ? "turn" : "on"
  if (g.rule === "501") {
    const after = g.left[side] - hit.points
    if (after < 0 || after === 1 || (after === 0 && hit.mult !== 2)) {
      g.left[side] = g.turnFrom
      result = "bust"
    } else {
      g.left[side] = after
      if (after === 0) result = "leg"
    }
  } else {
    const need = g.left[side]
    if (hit.number === need || (need === 25 && hit.number === 25)) {
      g.left[side] = need === 20 ? 25 : need === 25 ? 26 : need + 1
      if (g.left[side] === 26) result = "leg"
    }
  }
  if (result === "leg") {
    g.legs[side]++
    if (g.legs[side] >= DARTS_LEGS) result = "match"
  }
  if (result !== "on") g.last[side] = g.thrown.map(dart => dart.label).join(" ")
  return { hit, result }
}

function dartsBegin(s: State, g: Darts): void {
  g.thrown = []
  g.turnFrom = g.left[s.turn]
  g.aim = [0, 0]
  if (g.rule === "501") g.aim = dartSpot(20, DART_TRIPLE_MID)
}

// A throw, the person's or the bot's, and what follows it.
function dartsShoot(s: State, g: Darts, x: number, y: number): void {
  const side = s.turn
  const { hit, result } = dartThrow(g, side, x, y)
  const name = who(s, side)
  if (result === "on") {
    s.note = hit.label
    s.botAt = s.t + 700
    return
  }
  if (result === "bust") pause(s, `${hit.label} · bust · back to ${g.left[side]}`, other(side))
  else if (result === "turn") pause(s, `${g.last[side]} · ${g.rule === "501" ? `${g.left[side]} left` : `next ${clockName(g.left[side])}`}`, other(side))
  else if (result === "match") finish(s, side, `${hit.label} · ${name} ${winWord(s, side)} the match ${g.legs[0]}–${g.legs[1]}`)
  else {
    pause(s, `${hit.label} · ${name} ${takeWord(s, side)} the leg`, other(g.starter))
    const legs = g.legs
    const fresh = newDarts(g.rule, other(g.starter))
    fresh.legs = legs
    fresh.last = g.last
    s.darts = fresh
    // The darts of the winning throw stay up through the pause.
    fresh.thrown = g.thrown
  }
}

const clockName = (need: number) => (need === 25 ? "bull" : need > 25 ? "home" : String(need))

function dartsKey(s: State, g: Darts, key: string): boolean {
  const dir = dirOfKey(key)
  if (dir !== undefined) {
    const [x, y] = [g.aim[0] + dir[0] * DART_STEP, g.aim[1] + dir[1] * DART_STEP]
    const r = Math.hypot(x, y)
    const most = 1.1
    g.aim = r > most ? [(x / r) * most, (y / r) * most] : [x, y]
    return true
  }
  if (!isFire(key)) return false
  const rnd = random(s)
  const [x, y] = dartSight(g.aim, s.t)
  dartsShoot(s, g, x + gauss(rnd) * 0.012, y + gauss(rnd) * 0.012)
  return true
}

function dartsBotTurn(s: State, g: Darts): boolean {
  const rnd = random(s)
  const [x, y] = dartsBot(g, s.turn, rnd)
  dartsShoot(s, g, x, y)
  return true
}

// The board's look, and the darts' (each side's flight colour).
type DartLook = { surround: string; dark: string; cream: string; red: string; green: string; flights: [string, string]; numbers: string }
const DART_LIGHT: DartLook = { surround: "#2e2a27", dark: "#3b3632", cream: "#efe3c8", red: "#cf4b37", green: "#4f8f52", flights: ["#ffcf3a", "#38d0e6"], numbers: "#f4efe6" }
const DART_DARK: DartLook = { surround: "#0b0c0f", dark: "#2a2724", cream: "#d9ccae", red: "#c24433", green: "#477f49", flights: ["#ffd84f", "#4cdcf0"], numbers: "#d9d2c4" }

function drawDarts(c: Canvas, s: State, g: Darts, look: Palette): void {
  const [pw, ph] = arenaOf(s)
  const board = isDarkLook(look) ? DART_DARK : DART_LIGHT
  const panelX = Math.floor(s.w * 0.6)
  const R = Math.max(6, Math.floor(Math.min(ph / 2 - 4, panelX / 2 - 5)))
  const cx = Math.floor(panelX / 2)
  const cy = Math.floor(ph / 2)
  const p = pixels(pw, ph)
  const outer = R * 1.2
  for (let y = Math.floor(cy - outer); y <= cy + outer; y++) {
    for (let x = Math.floor(cx - outer); x <= cx + outer; x++) {
      const nx = (x + 0.5 - cx) / R
      const ny = (y + 0.5 - cy) / R
      const r = Math.hypot(nx, ny)
      if (r > 1.2) continue
      let color = board.surround
      if (r < DART_BULL) color = board.red
      else if (r < DART_OUTER_BULL) color = board.green
      else if (r <= 1) {
        const even = dartSegment(nx, ny) % 2 === 0
        const isRing = r >= DART_DOUBLE[0] || (r >= DART_TRIPLE[0] && r < DART_TRIPLE[1])
        color = isRing ? (even ? board.red : board.green) : even ? board.dark : board.cream
      }
      dot(p, x, y, color)
    }
  }
  // The darts: a flight in the thrower's colour above a dark tip.
  for (const dart of g.thrown) {
    const x = cx + dart.x * R - 0.5
    const y = cy + dart.y * R - 0.5
    dot(p, x, y, isDarkLook(look) ? "#f6f1e6" : "#1d1b19")
    dot(p, x, y - 1, board.flights[dart.side])
  }
  // The sight, while someone aims.
  if (s.phase === "aim") {
    // The bot's sight settles on its target and barely wanders.
    const [ax, ay] = isBotTurn(s) ? dartSight(dartsTarget(g, s.turn), s.t, 0.025) : dartSight(g.aim, s.t)
    const x = Math.round(cx + ax * R - 0.5)
    const y = Math.round(cy + ay * R - 0.5)
    const ink = s.turn === 0 ? look.p1 : look.p2
    for (const [dx, dy] of [[-2, 0], [2, 0], [0, -2], [0, 2], [-1, 0], [1, 0], [0, -1], [0, 1]] as const) dot(p, x + dx, y + dy, Math.abs(dx) + Math.abs(dy) === 2 ? "#ffffff" : ink)
  }
  blit(c, p, 0, 1)
  // The numbers round the board, when there is room for them.
  if (R >= 14) {
    for (let i = 0; i < 20; i++) {
      const angle = (i * TAU) / 20
      const label = String(DART_ORDER[i] ?? "")
      const x = Math.round(cx + Math.sin(angle) * R * 1.1 - label.length / 2)
      const row = 1 + Math.floor((cy - Math.cos(angle) * R * 1.1) / 2)
      write(c, x, row, label, board.numbers, board.surround, true)
    }
  }
  // The panel: the rule, each side's score and legs, their last turns.
  const x = panelX + 2
  const top = 1 + Math.max(1, Math.floor((s.h - 2) / 2) - 6)
  const [left, right] = namesOf(s.mode)
  write(c, x, top, g.rule === "501" ? "501 · double to finish" : "round the clock", look.strong, undefined, true)
  write(c, x, top + 1, `first to ${DARTS_LEGS} legs · m switches`, look.ink)
  const row = (side: Side, y: number, name: string) => {
    const mark = s.turn === side && (s.phase === "aim" || s.phase === "fly") ? "▶" : " "
    const score = g.rule === "501" ? String(g.left[side]) : `next ${clockName(g.left[side])}`
    write(c, x, y, `${mark} ${name.padEnd(4)}`, side === 0 ? look.p1 : look.p2, undefined, true)
    write(c, x + 7, y, score.padStart(8), look.strong, undefined, true)
    write(c, x + 16, y, `legs ${g.legs[side]}`, look.ink)
    write(c, x + 2, y + 1, g.last[side] === "" ? "" : `last ${g.last[side]}`.slice(0, s.w - x - 3), look.ink)
  }
  row(0, top + 3, left)
  row(1, top + 6, right)
  const now = g.thrown.filter(dart => dart.side === s.turn).map(dart => dart.label)
  if (s.phase === "aim" && now.length > 0) write(c, x, top + 9, `this turn ${now.join(" ")}`.slice(0, s.w - x - 1), look.strong)
  if (s.phase === "aim" && g.rule === "501" && g.left[s.turn] <= 170) {
    const tip = checkout(g.left[s.turn])
    if (tip !== "") write(c, x, top + 10, `out ${tip}`, look.gold, undefined, true)
  }
}

// A way to finish from a score in three darts or fewer, or "".
function checkout(left: number): string {
  if (left === 50) return "bull"
  if (left <= 40 && left % 2 === 0) return `D${left / 2}`
  for (const first of [60, 57, 54, 51, 50, 48, 45, 42, 40, 39, 38, 36, 34, 33, 32, 30, 25, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]) {
    const rest = left - first
    if (rest >= 2 && rest <= 40 && rest % 2 === 0) return `${dartName(first)} D${rest / 2}`
  }
  return ""
}

const dartName = (points: number) => (points === 50 ? "bull" : points === 25 ? "25" : points > 40 || (points > 20 && points % 3 === 0) ? `T${points / 3}` : points > 20 ? `D${points / 2}` : String(points))

// ---------- Cup pong ----------

// The table seen from above, in metres: x across (0 the middle), y away from
// the thrower, z up. Only the far part of the table is drawn, large enough
// that the cups read; the ball's height lifts it off its shadow.
const CUP_HALF_WIDTH = 0.45
const CUP_LENGTH = 2
export const CUP_RIM = 0.06
export const CUP_HEIGHT = 0.12
const CUP_BALL = 0.02
const CUP_START_Z = 0.35
const CUP_G = 9.8
const CUP_VIEW_FROM = 0.95
// The meter goes 0 to full and back in this long.
const CUP_METER_MS = 1400
const CUP_SPEED_LOW = 3
const CUP_SPEED_SPAN = 2

export type Ball3 = { x: number; y: number; z: number; vx: number; vy: number; vz: number; bounces: number; rimmed: boolean }

export type Cups = {
  // racks[side]: the cups that side defends, true while standing.
  racks: [boolean[], boolean[]]
  // Side aim in degrees (0 straight down the table) and the arc's angle.
  aim: number
  arc: number
  // When the power meter started, or -1 while it is idle.
  meter: number
  // Throws left this turn.
  balls: number
  ball?: Ball3
  trail: [number, number][]
}

// The rack, apex toward the thrower, cups touching.
export const CUP_SPOTS: readonly (readonly [number, number])[] = (() => {
  const spots: [number, number][] = []
  const rowGap = CUP_RIM * 2 * 0.87
  for (let row = 0; row < 3; row++) for (let i = 0; i <= row; i++) spots.push([(i - row / 2) * CUP_RIM * 2, 1.6 + row * rowGap])
  return spots
})()

function newCups(): Cups {
  return { racks: [CUP_SPOTS.map(() => true), CUP_SPOTS.map(() => true)], aim: 0, arc: 50, meter: -1, balls: 2, trail: [] }
}

// Whether a ball coming down through the rims at (x, y) drops into a
// standing cup (`in`), clips one's rim, or touches none.
export function cupHit(rack: readonly boolean[], x: number, y: number): { cup: number; rim: boolean } | undefined {
  let rim: { cup: number; rim: boolean } | undefined
  for (let i = 0; i < CUP_SPOTS.length; i++) {
    if (rack[i] !== true) continue
    const [cx, cy] = CUP_SPOTS[i] ?? [0, 0]
    const d = Math.hypot(x - cx, y - cy)
    if (d < CUP_RIM - CUP_BALL * 0.5) return { cup: i, rim: false }
    if (d < CUP_RIM + CUP_BALL && rim === undefined) rim = { cup: i, rim: true }
  }
  return rim
}

export const cupPower = (g: Cups, t: number) => {
  const u = (Math.max(0, t - g.meter) / CUP_METER_MS) % 2
  return u <= 1 ? u : 2 - u
}

export function cupLaunch(aim: number, arc: number, power: number): Ball3 {
  const speed = CUP_SPEED_LOW + CUP_SPEED_SPAN * clamp(power, 0, 1)
  const side = (aim * Math.PI) / 180
  const up = (arc * Math.PI) / 180
  return { x: 0, y: 0, z: CUP_START_Z, vx: speed * Math.cos(up) * Math.sin(side), vy: speed * Math.cos(up) * Math.cos(side), vz: speed * Math.sin(up), bounces: 0, rimmed: false }
}

// The ball moved on by dt: the cup it fell in, "miss" once it is done, or
// nothing while it flies.
export function cupStep(ball: Ball3, rack: readonly boolean[], dt: number): number | "miss" | undefined {
  const steps = Math.max(1, Math.ceil(dt / 0.004))
  const h = dt / steps
  for (let i = 0; i < steps; i++) {
    const z0 = ball.z
    ball.vz -= CUP_G * h
    ball.x += ball.vx * h
    ball.y += ball.vy * h
    ball.z += ball.vz * h
    if (z0 > CUP_HEIGHT && ball.z <= CUP_HEIGHT && !ball.rimmed) {
      const hit = cupHit(rack, ball.x, ball.y)
      if (hit !== undefined && !hit.rim) return hit.cup
      if (hit !== undefined) {
        // Off the rim: thrown back and aside, and done with that rack.
        const [cx, cy] = CUP_SPOTS[hit.cup] ?? [0, 0]
        const away = Math.atan2(ball.y - cy, ball.x - cx)
        const speed = Math.hypot(ball.vx, ball.vy) * 0.45
        ball.vx = Math.cos(away) * speed
        ball.vy = Math.sin(away) * speed
        ball.vz = Math.abs(ball.vz) * 0.35
        ball.rimmed = true
      }
    }
    // Inside the rack's footprint the cups stand in the way of a low ball.
    if (ball.z <= 0) {
      const onTable = Math.abs(ball.x) <= CUP_HALF_WIDTH && ball.y >= 0 && ball.y <= CUP_LENGTH
      if (!onTable || ball.bounces >= 2) return "miss"
      ball.z = 0
      ball.vz = -ball.vz * 0.55
      ball.vx *= 0.8
      ball.vy *= 0.8
      ball.bounces++
      if (ball.vz < 0.4) return "miss"
    }
    if (ball.y > CUP_LENGTH + 0.6 || Math.abs(ball.x) > CUP_HALF_WIDTH + 0.6 || ball.z < -0.5) return "miss"
  }
  return undefined
}

// The speed that carries a ball at this arc down through cup i's rim, as the
// meter's share; for the bot, which then misses by a little.
export function cupPowerFor(cup: number, arc: number): { aim: number; power: number } {
  const [x, y] = CUP_SPOTS[cup] ?? [0, 1.6]
  const d = Math.hypot(x, y)
  const up = (arc * Math.PI) / 180
  const rise = CUP_START_Z - CUP_HEIGHT + d * Math.tan(up)
  const speed = Math.sqrt((CUP_G * d * d) / (2 * Math.cos(up) * Math.cos(up) * Math.max(0.01, rise)))
  return { aim: (Math.atan2(x, y) * 180) / Math.PI, power: (speed - CUP_SPEED_LOW) / CUP_SPEED_SPAN }
}

// The bot's throw: a standing cup, the front ones first, and its arc.
export function cupsBot(g: Cups, side: Side, rnd: () => number): { aim: number; arc: number; power: number; cup: number } {
  const rack = g.racks[other(side)]
  const standing = CUP_SPOTS.map((_, i) => i).filter(i => rack[i] === true)
  const front = standing.filter(i => (CUP_SPOTS[i]?.[1] ?? 0) <= Math.min(...standing.map(j => CUP_SPOTS[j]?.[1] ?? 9)) + 0.01)
  const pool = rnd() < 0.7 && front.length > 0 ? front : standing
  const cup = pool[Math.floor(rnd() * pool.length)] ?? 0
  const arc = 45 + Math.round(rnd() * 3) * 5
  const { aim, power } = cupPowerFor(cup, arc)
  return { aim: aim + gauss(rnd) * 1.4, arc, power: clamp(power + gauss(rnd) * 0.022, 0, 1), cup }
}

function cupsBegin(g: Cups): void {
  g.balls = 2
  g.meter = -1
  g.aim = 0
  g.ball = undefined
  g.trail = []
}

// The second throw of a turn keeps its aim and arc.
function cupsAgain(g: Cups): void {
  g.ball = undefined
  g.trail = []
  g.meter = -1
}

function cupsThrow(s: State, g: Cups, power: number): void {
  g.ball = cupLaunch(g.aim, g.arc, power)
  g.trail = []
  g.meter = -1
  g.balls--
  s.phase = "fly"
}

function cupsKey(s: State, g: Cups, key: string): boolean {
  if (isFire(key)) {
    if (g.meter < 0) g.meter = s.t
    else cupsThrow(s, g, cupPower(g, s.t))
    return true
  }
  const dir = dirOfKey(key)
  if (dir === undefined) return false
  if (dir[0] !== 0) g.aim = clamp(g.aim + dir[0], -12, 12)
  if (dir[1] !== 0) g.arc = clamp(g.arc - dir[1] * 5, 25, 70)
  return true
}

function cupsBotTurn(s: State, g: Cups): boolean {
  const shot = cupsBot(g, s.turn, random(s))
  g.aim = shot.aim
  g.arc = shot.arc
  cupsThrow(s, g, shot.power)
  return true
}

function cupsFly(s: State, g: Cups, ms: number): boolean {
  const ball = g.ball
  if (ball === undefined) return false
  const rack = g.racks[other(s.turn)]
  const result = cupStep(ball, rack, ms / 1000)
  g.trail.push([ball.x, ball.y])
  if (g.trail.length > 40) g.trail.shift()
  if (result === undefined) return true
  const side = s.turn
  const left = () => rack.filter(Boolean).length
  if (result !== "miss") {
    rack[result] = false
    if (left() === 0) {
      finish(s, side, `in · ${who(s, side)} ${winWord(s, side)} with ${g.racks[side].filter(Boolean).length} cups standing`)
      return true
    }
    pause(s, `in! ${left()} to go`, g.balls > 0 ? side : other(side), 1100, g.balls === 0)
  } else pause(s, ball.rimmed ? "off the rim" : "miss", g.balls > 0 ? side : other(side), 1000, g.balls === 0)
  return true
}

type CupLook = { table: string; edge: string; line: string; cups: [string, string]; rim: string; ball: string; shadow: string }
const CUP_LIGHT: CupLook = { table: "#3d7192", edge: "#eef3f6", line: "#5b8aa8", cups: ["#d65a3c", "#2f78b0"], rim: "#fbe9e1", ball: "#ffffff", shadow: "#284d65" }
const CUP_DARK: CupLook = { table: "#1f3a4d", edge: "#a8bccb", line: "#2d5068", cups: ["#e2684b", "#4f97d0"], rim: "#f0c9bd", ball: "#f4efe6", shadow: "#132634" }

function drawCups(c: Canvas, s: State, g: Cups, look: Palette): void {
  const [pw, ph] = arenaOf(s)
  const tone = isDarkLook(look) ? CUP_DARK : CUP_LIGHT
  const panelX = Math.floor(s.w * 0.62)
  const k = Math.min((ph - 2) / (CUP_LENGTH - CUP_VIEW_FROM + 0.08), (panelX - 4) / (CUP_HALF_WIDTH * 2 + 0.1))
  const mid = Math.floor(panelX / 2)
  const sx = (x: number) => mid + x * k
  const sy = (y: number) => ph - 1 - (y - CUP_VIEW_FROM) * k
  const p = pixels(pw, ph)
  rect(p, sx(-CUP_HALF_WIDTH), sy(CUP_LENGTH), CUP_HALF_WIDTH * 2 * k, (CUP_LENGTH - CUP_VIEW_FROM) * k + 1, tone.table)
  rect(p, sx(-CUP_HALF_WIDTH), sy(CUP_LENGTH), CUP_HALF_WIDTH * 2 * k, 1, tone.edge)
  rect(p, sx(-CUP_HALF_WIDTH) - 1, sy(CUP_LENGTH), 1, (CUP_LENGTH - CUP_VIEW_FROM) * k + 1, tone.edge)
  rect(p, sx(CUP_HALF_WIDTH), sy(CUP_LENGTH), 1, (CUP_LENGTH - CUP_VIEW_FROM) * k + 1, tone.edge)
  // The middle line, in two long dashes.
  rect(p, mid, sy(1.45), 1, (1.45 - CUP_VIEW_FROM) * k * 0.4, tone.line)
  // The aim, along the table, while someone aims.
  if (s.phase === "aim") {
    const side = (g.aim * Math.PI) / 180
    for (let d = CUP_VIEW_FROM; d < 1.5; d += 0.08) dot(p, sx(Math.sin(side) * d), sy(Math.cos(side) * d), s.turn === 0 ? look.p1 : look.p2)
  }
  const owner = other(s.turn)
  const rack = g.racks[owner]
  const r = Math.max(1.5, CUP_RIM * k)
  CUP_SPOTS.forEach(([x, y], i) => {
    if (rack[i] !== true) return
    disc(p, sx(x), sy(y), r, tone.cups[owner])
    disc(p, sx(x), sy(y), Math.max(0.8, r - 1.2), tone.rim)
  })
  const ball = g.ball
  if (ball !== undefined && ball.y >= CUP_VIEW_FROM - 0.3) {
    for (const [x, y] of g.trail) if (y > CUP_VIEW_FROM) dot(p, sx(x), sy(y), tone.line)
    if (ball.y >= CUP_VIEW_FROM) dot(p, sx(ball.x), sy(ball.y), tone.shadow)
    disc(p, sx(ball.x), sy(ball.y) - Math.max(0, ball.z) * k * 0.55, ball.z > 0.5 ? 1.5 : 1, tone.ball)
  }
  blit(c, p, 0, 1)
  // The panel: the arc and power, the cups left on each side.
  const x = panelX + 2
  const top = 1 + Math.max(1, Math.floor((s.h - 2) / 2) - 6)
  const [leftName, rightName] = namesOf(s.mode)
  write(c, x, top, "sink all six to win", look.strong, undefined, true)
  write(c, x, top + 1, "two throws a turn", look.ink)
  const turnName = who(s, s.turn)
  write(c, x, top + 3, `${turnName} to throw · ${g.balls} left`.slice(0, s.w - x - 1), s.turn === 0 ? look.p1 : look.p2, undefined, true)
  write(c, x, top + 5, `side ${g.aim >= 0 ? "+" : ""}${Math.round(g.aim)}°`, look.strong)
  write(c, x, top + 6, `arc  ${Math.round(g.arc)}°`, look.strong)
  const power = s.phase === "aim" && g.meter >= 0 ? cupPower(g, s.t) : 0
  const bar = Math.max(4, Math.min(16, s.w - x - 9))
  write(c, x, top + 7, "power ", look.strong)
  for (let i = 0; i < bar; i++) put(c, x + 6 + i, top + 7, " ", "", i < Math.round(power * bar) ? look.gold : look.frame)
  write(c, x, top + 9, `${leftName} ${g.racks[0].filter(Boolean).length} cups`, look.p1)
  write(c, x, top + 10, `${rightName} ${g.racks[1].filter(Boolean).length} cups`, look.p2)
}

// ---------- Archery ----------

// The target face in its own units: 1 is the edge of the outer ring, ten
// rings of a tenth each, the gold in the middle. Each end the target stands
// farther off: it looks smaller, the sight wanders more and the wind, which
// changes every arrow, carries the arrow farther.
export const ARCHERY_ENDS: readonly number[] = [18, 30, 45, 60]
export const ARCHERY_ARROWS = 3
const ARCHERY_STEP = 0.04

export type ArrowHit = { x: number; y: number; side: Side; score: number }

export type Archery = {
  end: number
  // Arrows shot by the side whose turn it is, this end.
  shot: number
  // Every arrow's score, by side.
  scores: [number[], number[]]
  aim: [number, number]
  // When the bow was drawn, or -1 before the draw.
  drawn: number
  // The wind for the next arrow: minus blows left, plus right, in steps.
  wind: number
  hits: ArrowHit[]
  // The arrow in the air: where it will strike and when.
  flight?: { x: number; y: number; at: number; score: number }
}

// What an arrow at (x, y) scores: 10 in the gold's middle down to 1, or 0.
export function arrowScore(x: number, y: number): number {
  const r = Math.hypot(x, y)
  return r > 1 ? 0 : Math.max(1, 10 - Math.floor(r * 10))
}

const sway = (distance: number) => 0.035 * Math.sqrt(distance / 18)
// How far one step of wind carries an arrow at this distance.
export const windDrift = (wind: number, distance: number) => wind * 0.02 * (distance / 18)

// Where the sight is: the aim and the archer's sway, which grows once the
// bow has been held past two and a half seconds.
export function archerySight(aim: readonly [number, number], distance: number, held: number, t: number): [number, number] {
  const tired = 1 + Math.max(0, (held - 2500) / 2000)
  const amount = sway(distance) * tired
  const u = t / 1000
  return [aim[0] + amount * (0.7 * Math.sin(u * 1.6) + 0.3 * Math.sin(u * 3.9 + 1)), aim[1] + amount * (0.7 * Math.sin(u * 1.1 + 2) + 0.3 * Math.cos(u * 4.4))]
}

function newArchery(rnd: () => number): Archery {
  return { end: 0, shot: 0, scores: [[], []], aim: [0, 0], drawn: -1, wind: newWind(rnd), hits: [] }
}

const newWind = (rnd: () => number) => Math.round((rnd() * 2 - 1) * 5)

// The arrow loosed from where the sight is now; it lands a moment later.
function archeryLoose(s: State, g: Archery, x: number, y: number): void {
  const distance = ARCHERY_ENDS[g.end] ?? 18
  const at = [x + windDrift(g.wind, distance), y]
  g.flight = { x: at[0] ?? 0, y: at[1] ?? 0, at: s.t + 450, score: arrowScore(at[0] ?? 0, at[1] ?? 0) }
  g.drawn = -1
  s.phase = "fly"
}

// The bot aims off for the wind it reads, with a hand's error.
export function archeryBot(g: Archery, rnd: () => number): [number, number] {
  const distance = ARCHERY_ENDS[g.end] ?? 18
  const spread = 0.085 * Math.sqrt(distance / 18)
  return [-windDrift(g.wind, distance) + gauss(rnd) * spread, gauss(rnd) * spread]
}

function archeryKey(s: State, g: Archery, key: string): boolean {
  const dir = dirOfKey(key)
  if (dir !== undefined) {
    g.aim = [clamp(g.aim[0] + dir[0] * ARCHERY_STEP, -1.3, 1.3), clamp(g.aim[1] + dir[1] * ARCHERY_STEP, -1.3, 1.3)]
    return true
  }
  if (!isFire(key)) return false
  if (g.drawn < 0) {
    g.drawn = s.t
    return true
  }
  const distance = ARCHERY_ENDS[g.end] ?? 18
  const [x, y] = archerySight(g.aim, distance, s.t - g.drawn, s.t)
  archeryLoose(s, g, x, y)
  return true
}

function archeryBotTurn(s: State, g: Archery): boolean {
  const [x, y] = archeryBot(g, random(s))
  archeryLoose(s, g, x, y)
  return true
}

function archeryBegin(g: Archery): void {
  // A new end, both sides even: the arrows come out of the target.
  if (g.scores[0].length === g.scores[1].length) g.hits = []
  g.shot = 0
  g.aim = [0, 0]
  g.drawn = -1
}

const total = (scores: readonly number[]) => scores.reduce((sum, each) => sum + each, 0)

// The arrow strikes: scored, then the next arrow, the other side, the next
// end, or the match.
function archeryFly(s: State, g: Archery): boolean {
  const flight = g.flight
  if (flight === undefined || s.t < flight.at) return false
  const side = s.turn
  g.hits.push({ x: flight.x, y: flight.y, side, score: flight.score })
  g.scores[side].push(flight.score)
  g.flight = undefined
  g.shot++
  g.wind = newWind(random(s))
  const said = flight.score === 0 ? "a miss" : flight.score === 10 ? "10, in the gold" : String(flight.score)
  if (g.shot < ARCHERY_ARROWS) {
    pause(s, said, side, 900, false)
    return true
  }
  const starter: Side = g.end % 2 === 0 ? 0 : 1
  if (side === starter) {
    pause(s, `${said} · ${who(s, side)} ${total(g.scores[side])}`, other(side))
    return true
  }
  if (g.end + 1 < ARCHERY_ENDS.length) {
    pause(s, `${said} · end ${g.end + 1} done · ${total(g.scores[0])}–${total(g.scores[1])}`, other(starter))
    g.end++
    return true
  }
  const [a, b] = [total(g.scores[0]), total(g.scores[1])]
  finish(s, a === b ? undefined : a > b ? 0 : 1, a === b ? `a tie at ${a}` : `${who(s, a > b ? 0 : 1)} ${winWord(s, a > b ? 0 : 1)} ${Math.max(a, b)}–${Math.min(a, b)}`)
  return true
}

type ArcheryLook = { sky: string; grass: string; boss: string; rings: readonly string[]; lines: string; flights: [string, string]; shaft: string }
const ARCHERY_LIGHT: ArcheryLook = { sky: "#dfe9ee", grass: "#9cc27f", boss: "#c9b27c", rings: ["#f7f4ec", "#2e2c2a", "#3f8fd2", "#df4b39", "#f2c43c"], lines: "#8c8a86", flights: ["#d65a3c", "#2f78b0"], shaft: "#4a3b2c" }
const ARCHERY_DARK: ArcheryLook = { sky: "#151b24", grass: "#27402a", boss: "#6e5f3f", rings: ["#dcd7cb", "#111214", "#2f72aa", "#bd3d2e", "#d8ad35"], lines: "#55534f", flights: ["#f27c5e", "#5aa8e2"], shaft: "#e9dcc4" }

function drawArchery(c: Canvas, s: State, g: Archery, look: Palette): void {
  const [pw, ph] = arenaOf(s)
  const tone = isDarkLook(look) ? ARCHERY_DARK : ARCHERY_LIGHT
  const panelX = Math.floor(s.w * 0.6)
  const distance = ARCHERY_ENDS[g.end] ?? 18
  const p = pixels(pw, ph)
  const horizon = Math.floor(ph * 0.62)
  rect(p, 0, 0, panelX, horizon, tone.sky)
  rect(p, 0, horizon, panelX, ph - horizon, tone.grass)
  const most = Math.min(ph / 2 - 3, panelX / 2 - 4)
  const R = Math.max(4, most * Math.pow(18 / distance, 0.55))
  const cx = Math.floor(panelX / 2)
  const cy = Math.floor(ph * 0.45)
  rect(p, cx - R * 1.2, cy - R * 1.2, R * 2.4, R * 2.4, tone.boss)
  // The stand's legs.
  line(p, cx - R * 0.8, cy + R * 1.2, cx - R * 1.1, horizon + 2, tone.shaft)
  line(p, cx + R * 0.8, cy + R * 1.2, cx + R * 1.1, horizon + 2, tone.shaft)
  for (let ringIndex = 0; ringIndex < 5; ringIndex++) disc(p, cx, cy, R * (1 - ringIndex * 0.2), tone.rings[ringIndex] ?? "#ffffff")
  if (R >= 10) ring(p, cx, cy, R * 0.05, tone.lines)
  for (const hit of g.hits) {
    const x = cx + hit.x * R - 0.5
    const y = cy + hit.y * R - 0.5
    dot(p, x, y, tone.shaft)
    dot(p, x + 1, y - 1, tone.flights[hit.side])
  }
  if (g.flight !== undefined) {
    // The arrow on its way: a shrinking streak toward where it will land.
    const left = clamp((g.flight.at - s.t) / 450, 0, 1)
    const x = cx + g.flight.x * R
    const y = cy + g.flight.y * R + left * R * 0.8
    line(p, x, y, x + left * 6, y + left * 4, tone.shaft)
  }
  if (s.phase === "aim") {
    const sight = isBotTurn(s) ? archerySight(archeryBot({ ...g }, () => 0.5), distance, 0, s.t) : g.drawn < 0 ? g.aim : archerySight(g.aim, distance, s.t - g.drawn, s.t)
    const x = Math.round(cx + sight[0] * R - 0.5)
    const y = Math.round(cy + sight[1] * R - 0.5)
    const ink = s.turn === 0 ? look.p1 : look.p2
    const reach = g.drawn < 0 && !isBotTurn(s) ? 1 : 2
    for (let d = 1; d <= reach + 1; d++) {
      dot(p, x - d, y, d === 1 ? ink : "#ffffff")
      dot(p, x + d, y, d === 1 ? ink : "#ffffff")
      dot(p, x, y - d, d === 1 ? ink : "#ffffff")
      dot(p, x, y + d, d === 1 ? ink : "#ffffff")
    }
  }
  blit(c, p, 0, 1)
  const x = panelX + 2
  const top = 1 + Math.max(1, Math.floor((s.h - 2) / 2) - 7)
  write(c, x, top, `end ${g.end + 1} of ${ARCHERY_ENDS.length} · ${distance} m`, look.strong, undefined, true)
  write(c, x, top + 1, `${ARCHERY_ARROWS} arrows each, most points wins`, look.ink)
  const arrow = g.wind === 0 ? "calm" : `${g.wind < 0 ? "←".repeat(Math.min(5, -g.wind)) : "→".repeat(Math.min(5, g.wind))} ${Math.abs(g.wind)}`
  write(c, x, top + 3, `wind ${arrow}`, look.gold, undefined, true)
  const [leftName, rightName] = namesOf(s.mode)
  const row = (side: Side, y: number, name: string) => {
    const mark = s.turn === side && s.phase !== "over" ? "▶" : " "
    write(c, x, y, `${mark} ${name.padEnd(4)} ${String(total(g.scores[side])).padStart(3)}`, side === 0 ? look.p1 : look.p2, undefined, true)
    const last = g.scores[side].slice(-ARCHERY_ARROWS).join(" ")
    write(c, x + 13, y, last.slice(0, Math.max(0, s.w - x - 14)), look.ink)
  }
  row(0, top + 5, leftName)
  row(1, top + 6, rightName)
  if (s.phase === "aim" && !isBotTurn(s)) write(c, x, top + 8, g.drawn < 0 ? "space draws the bow" : "space looses · don't hold too long", look.strong)
}

// ---------- Mini golf ----------

// A course in its own units, 64 across and 36 down, fitted to the pane. The
// outline and the walls are segments the ball bounces off; a slope pushes
// the ball while it is on it (a bowl pushes toward the cup); two moving
// pieces of this course's own: the sweeper, a bar turning on a post, and the
// shuttle, a bar sliding back and forth across a gap.
const COURSE_W = 64
const COURSE_H = 36
export const GOLF_BALL = 0.6
export const GOLF_CUP = 0.95
const GOLF_DECEL = 5
const GOLF_DRAG = 0.4
const GOLF_STOP = 0.5
// Faster than this over the cup and the ball lips out.
const GOLF_DROP = 14
const GOLF_SPEED = 40
const GOLF_MAX_STROKES = 6
// The bot plans its putt for this long after it starts thinking, so the
// moving pieces stand where its search saw them.
const GOLF_LEAD = 2400

type Seg = readonly [number, number, number, number]
type Slope = { x: number; y: number; w: number; h: number; ax: number; ay: number; bowl?: number }
type Sweeper = { x: number; y: number; arm: number; speed: number; phase: number }
type Shuttle = { x: number; y0: number; y1: number; travel: number; period: number }
export type Hole = { name: string; par: number; tee: readonly [number, number]; cup: readonly [number, number]; outline: readonly (readonly [number, number])[]; walls: readonly Seg[]; slopes: readonly Slope[]; sweepers: readonly Sweeper[]; shuttles: readonly Shuttle[] }

const box = (x0: number, y0: number, x1: number, y1: number): (readonly [number, number])[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

export const HOLES: readonly Hole[] = [
  { name: "the post", par: 2, tee: [11, 18], cup: [53, 18], outline: box(6, 9, 58, 27), walls: [[31, 13.5, 31, 22.5]], slopes: [], sweepers: [], shuttles: [] },
  { name: "the corner", par: 3, tee: [10, 26.5], cup: [44, 11], outline: [[6, 21], [38, 21], [38, 6], [50, 6], [50, 27], [45, 32], [6, 32]], walls: [], slopes: [], sweepers: [], shuttles: [] },
  { name: "the camber", par: 2, tee: [10, 13], cup: [53, 13], outline: box(6, 7, 58, 29), walls: [], slopes: [{ x: 22, y: 7, w: 20, h: 22, ax: 0, ay: 16 }], sweepers: [], shuttles: [] },
  { name: "the sweeper", par: 3, tee: [10, 18], cup: [53, 18], outline: box(6, 11, 58, 25), walls: [], slopes: [], sweepers: [{ x: 32, y: 18, arm: 5.5, speed: 1.6, phase: 0 }], shuttles: [] },
  {
    name: "the shuttle",
    par: 3,
    tee: [11, 18],
    cup: [51, 18],
    outline: box(6, 8, 58, 28),
    walls: [[30, 8, 30, 15], [30, 21, 30, 28]],
    slopes: [{ x: 40, y: 8, w: 18, h: 20, ax: 0, ay: 0, bowl: 9 }],
    sweepers: [],
    shuttles: [{ x: 32, y0: 9.5, y1: 14.5, travel: 12, period: 4.5 }],
  },
  {
    name: "the keep",
    par: 3,
    tee: [11, 25],
    cup: [50, 18],
    outline: box(6, 6, 58, 30),
    walls: [[42, 11, 56, 11], [56, 11, 56, 25], [42, 25, 56, 25], [42, 11, 42, 16], [42, 20, 42, 25]],
    slopes: [{ x: 14, y: 22, w: 20, h: 8, ax: 0, ay: -12 }],
    sweepers: [{ x: 37, y: 18, arm: 4, speed: 1.2, phase: 1 }],
    shuttles: [],
  },
]

export type Roll = { x: number; y: number; vx: number; vy: number }

export type Golf = {
  hole: number
  ball: Roll
  aim: number
  power: number
  // Strokes taken on this hole by the side playing it.
  stroke: number
  cards: [number[], number[]]
  // How long the ball has rolled, in seconds.
  rolled: number
  // The bot's search: the candidate it reached, the best one and its score,
  // and when it will putt.
  plan?: { next: number; best: number; score: number; at: number }
}

const segmentsOf = (hole: Hole): Seg[] => {
  const out: Seg[] = []
  hole.outline.forEach(([x, y], i) => {
    const [nx, ny] = hole.outline[(i + 1) % hole.outline.length] ?? [x, y]
    out.push([x, y, nx, ny])
  })
  return [...out, ...hole.walls]
}

// Where the moving pieces stand at time t (seconds): each as a segment and
// its velocity, for the bounce.
type Mover = { seg: Seg; at: (px: number, py: number) => [number, number] }
function moversAt(hole: Hole, t: number): Mover[] {
  const out: Mover[] = []
  for (const sweeper of hole.sweepers) {
    const angle = sweeper.phase + sweeper.speed * t
    const [dx, dy] = [Math.cos(angle) * sweeper.arm, Math.sin(angle) * sweeper.arm]
    out.push({ seg: [sweeper.x - dx, sweeper.y - dy, sweeper.x + dx, sweeper.y + dy], at: (px, py) => [-sweeper.speed * (py - sweeper.y), sweeper.speed * (px - sweeper.x)] })
  }
  for (const shuttle of hole.shuttles) {
    const w = TAU / shuttle.period
    const share = (1 - Math.cos(w * t)) / 2
    const shift = share * shuttle.travel
    const speed = (Math.sin(w * t) * w * shuttle.travel) / 2
    out.push({ seg: [shuttle.x, shuttle.y0 + shift, shuttle.x, shuttle.y1 + shift], at: () => [0, speed] })
  }
  return out
}

// The ball off a segment moving at the given velocity: pushed clear and its
// speed into the segment turned back, most of it.
function bounce(b: Roll, [x0, y0, x1, y1]: Seg, mvx: number, mvy: number): boolean {
  const dx = x1 - x0
  const dy = y1 - y0
  const length2 = dx * dx + dy * dy
  const u = length2 > 0 ? clamp(((b.x - x0) * dx + (b.y - y0) * dy) / length2, 0, 1) : 0
  const px = x0 + u * dx
  const py = y0 + u * dy
  let nx = b.x - px
  let ny = b.y - py
  let d = Math.hypot(nx, ny)
  if (d >= GOLF_BALL) return false
  if (d < 1e-6) {
    // Dead on the line: out along its normal, toward where the ball came from.
    nx = -dy
    ny = dx
    d = Math.hypot(nx, ny) || 1
    if (nx * b.vx + ny * b.vy > 0) {
      nx = -nx
      ny = -ny
    }
  }
  nx /= d
  ny /= d
  b.x = px + nx * GOLF_BALL
  b.y = py + ny * GOLF_BALL
  const along = (b.vx - mvx) * nx + (b.vy - mvy) * ny
  if (along < 0) {
    b.vx -= 1.75 * along * nx
    b.vy -= 1.75 * along * ny
  }
  return true
}

function slopeAt(hole: Hole, x: number, y: number): [number, number] | undefined {
  for (const slope of hole.slopes) {
    if (x < slope.x || x > slope.x + slope.w || y < slope.y || y > slope.y + slope.h) continue
    if (slope.bowl === undefined) return [slope.ax, slope.ay]
    const [cx, cy] = hole.cup
    const d = Math.hypot(cx - x, cy - y)
    return d < 0.5 ? [0, 0] : [((cx - x) / d) * slope.bowl, ((cy - y) / d) * slope.bowl]
  }
  return undefined
}

// The step for a ball at its speed: short enough that it never jumps a wall.
const golfDt = (b: Roll) => Math.min(1 / 60, 0.3 / Math.max(1e-6, Math.hypot(b.vx, b.vy)))

// One small step of the ball at time t: "holed", "stopped", or nothing.
export function golfStep(b: Roll, hole: Hole, walls: readonly Seg[], t: number, dt: number): "holed" | "stopped" | undefined {
  const pull = slopeAt(hole, b.x, b.y)
  if (pull !== undefined) {
    b.vx += pull[0] * dt
    b.vy += pull[1] * dt
  }
  const speed = Math.hypot(b.vx, b.vy)
  const slow = (GOLF_DECEL + GOLF_DRAG * speed) * dt
  if (speed <= slow) {
    b.vx = 0
    b.vy = 0
  } else {
    b.vx *= (speed - slow) / speed
    b.vy *= (speed - slow) / speed
  }
  b.x += b.vx * dt
  b.y += b.vy * dt
  let touched = false
  for (const wall of walls) touched = bounce(b, wall, 0, 0) || touched
  // The moving pieces, each pushing with its own speed where it touches.
  for (const sweeper of hole.sweepers) {
    const angle = sweeper.phase + sweeper.speed * t
    const [dx, dy] = [Math.cos(angle) * sweeper.arm, Math.sin(angle) * sweeper.arm]
    if (Math.abs(b.x - sweeper.x) > sweeper.arm + 1 || Math.abs(b.y - sweeper.y) > sweeper.arm + 1) continue
    const along = clamp(((b.x - sweeper.x) * dx + (b.y - sweeper.y) * dy) / (sweeper.arm * sweeper.arm), -1, 1)
    const [px, py] = [sweeper.x + along * dx, sweeper.y + along * dy]
    bounce(b, [sweeper.x - dx, sweeper.y - dy, sweeper.x + dx, sweeper.y + dy], -sweeper.speed * (py - sweeper.y), sweeper.speed * (px - sweeper.x))
  }
  for (const shuttle of hole.shuttles) {
    const w = TAU / shuttle.period
    const shift = ((1 - Math.cos(w * t)) / 2) * shuttle.travel
    if (Math.abs(b.x - shuttle.x) > 1.5) continue
    bounce(b, [shuttle.x, shuttle.y0 + shift, shuttle.x, shuttle.y1 + shift], 0, (Math.sin(w * t) * w * shuttle.travel) / 2)
  }
  const [cx, cy] = hole.cup
  const now = Math.hypot(b.vx, b.vy)
  if (Math.hypot(b.x - cx, b.y - cy) < GOLF_CUP) {
    if (now < GOLF_DROP) return "holed"
    // Too fast: over the lip, turned a little and slowed.
    const turn = (b.x - cx) * b.vy - (b.y - cy) * b.vx > 0 ? 0.12 : -0.12
    const [vx, vy] = [b.vx, b.vy]
    b.vx = (vx * Math.cos(turn) - vy * Math.sin(turn)) * 0.8
    b.vy = (vx * Math.sin(turn) + vy * Math.cos(turn)) * 0.8
  }
  // On a slope a ball rolls on, unless a wall holds it there.
  if (now < GOLF_STOP && (touched || slopeAt(hole, b.x, b.y) === undefined)) return "stopped"
  return undefined
}

// The ball rolled on from time t for up to `seconds`: what became of it and
// how long that took.
function golfRun(b: Roll, hole: Hole, walls: readonly Seg[], t: number, seconds: number): { result: "holed" | "stopped" | undefined; time: number } {
  let time = 0
  while (time < seconds - 1e-9) {
    const dt = Math.min(golfDt(b), seconds - time)
    const result = golfStep(b, hole, walls, t + time, dt)
    time += dt
    if (result !== undefined) return { result, time }
  }
  return { result: undefined, time }
}

// A whole putt, played out from time t: where the ball comes to rest.
export function golfRoll(hole: Hole, from: readonly [number, number], angle: number, power: number, t: number, seconds = 12): { x: number; y: number; holed: boolean; time: number } {
  const speed = GOLF_SPEED * clamp(power, 0, 1)
  const b: Roll = { x: from[0], y: from[1], vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed }
  const { result, time } = golfRun(b, hole, segmentsOf(hole), t, seconds)
  return { x: b.x, y: b.y, holed: result === "holed", time }
}

// How far each square of the course is from the cup, the ball's way round
// the walls (a distance by square, 0 at the cup): the bot's sense of where
// a ball is better left.
const fields = new Map<number, Float64Array>()
function fieldOf(index: number): Float64Array {
  const known = fields.get(index)
  if (known !== undefined) return known
  const hole = HOLES[index] ?? HOLES[0]
  const field = new Float64Array(COURSE_W * COURSE_H).fill(Infinity)
  if (hole === undefined) return field
  const walls = segmentsOf(hole)
  const open = new Uint8Array(COURSE_W * COURSE_H)
  for (let y = 0; y < COURSE_H; y++) {
    for (let x = 0; x < COURSE_W; x++) {
      const [px, py] = [x + 0.5, y + 0.5]
      if (!inside(hole.outline, px, py)) continue
      if (walls.some(wall => gapTo(wall, px, py) < GOLF_BALL + 0.1)) continue
      open[y * COURSE_W + x] = 1
    }
  }
  const [cx, cy] = [Math.floor(hole.cup[0]), Math.floor(hole.cup[1])]
  const queue: number[] = [cy * COURSE_W + cx]
  field[cy * COURSE_W + cx] = 0
  // Few enough squares for a plain relaxation by sweeps of the queue.
  for (let head = 0; head < queue.length; head++) {
    const at = queue[head] ?? 0
    const [x, y] = [at % COURSE_W, Math.floor(at / COURSE_W)]
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      const [nx, ny] = [x + dx, y + dy]
      if (nx < 0 || ny < 0 || nx >= COURSE_W || ny >= COURSE_H) continue
      const next = ny * COURSE_W + nx
      if (open[next] !== 1) continue
      const cost = (field[at] ?? 0) + (dx !== 0 && dy !== 0 ? 1.414 : 1)
      if (cost < (field[next] ?? Infinity)) {
        field[next] = cost
        queue.push(next)
      }
    }
  }
  fields.set(index, field)
  return field
}

function gapTo([x0, y0, x1, y1]: Seg, px: number, py: number): number {
  const dx = x1 - x0
  const dy = y1 - y0
  const u = clamp(((px - x0) * dx + (py - y0) * dy) / Math.max(1e-6, dx * dx + dy * dy), 0, 1)
  return Math.hypot(px - x0 - u * dx, py - y0 - u * dy)
}

function inside(outline: readonly (readonly [number, number])[], x: number, y: number): boolean {
  let isIn = false
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [xi, yi] = outline[i] ?? [0, 0]
    const [xj, yj] = outline[j] ?? [0, 0]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) isIn = !isIn
  }
  return isIn
}

// The putts the bot tries: every 4 degrees at seven strengths, then a fan
// round the straight line to the cup at gentle ones.
const GOLF_POWERS = [0.2, 0.35, 0.5, 0.7, 1]
const GOLF_ANGLES = 60
const GOLF_COARSE = GOLF_ANGLES * GOLF_POWERS.length
const GOLF_FAN = 15
export const GOLF_CANDIDATES = GOLF_COARSE + GOLF_FAN * 8
// The bot searches a few candidates at a time, for at most this long a tick.
const GOLF_SLICE = 4
const GOLF_SLICE_MS = 6

function candidate(hole: Hole, from: readonly [number, number], i: number): [number, number] {
  if (i < GOLF_COARSE) return [((i % GOLF_ANGLES) * TAU) / GOLF_ANGLES, GOLF_POWERS[Math.floor(i / GOLF_ANGLES)] ?? 1]
  const j = i - GOLF_COARSE
  const straight = Math.atan2(hole.cup[1] - from[1], hole.cup[0] - from[0])
  return [straight + (((j % GOLF_FAN) - (GOLF_FAN - 1) / 2) * 1.5 * Math.PI) / 180, 0.1 + Math.floor(j / GOLF_FAN) * 0.06]
}

// How good a putt is: holed beats everything, else the distance left the
// ball's way round.
function putScore(index: number, result: { x: number; y: number; holed: boolean; time: number }): number {
  if (result.holed) return -1000 + result.time
  const field = fieldOf(index)
  const x = clamp(Math.floor(result.x), 0, COURSE_W - 1)
  const y = clamp(Math.floor(result.y), 0, COURSE_H - 1)
  const value = field[y * COURSE_W + x] ?? Infinity
  return Number.isFinite(value) ? value : 5000
}

// The bot's search over candidates [from, to) for a putt at time t.
export function golfSearch(index: number, ball: readonly [number, number], t: number, from = 0, to = GOLF_CANDIDATES, best = { at: -1, score: Infinity }): { at: number; score: number } {
  const hole = HOLES[index] ?? (HOLES[0] as Hole)
  for (let i = from; i < Math.min(to, GOLF_CANDIDATES); i++) {
    const [angle, power] = candidate(hole, ball, i)
    const score = putScore(index, golfRoll(hole, ball, angle, power, t, 8))
    if (score < best.score) best = { at: i, score }
  }
  return best
}

export function golfCandidate(index: number, ball: readonly [number, number], i: number): [number, number] {
  return candidate(HOLES[index] ?? (HOLES[0] as Hole), ball, i)
}

function newGolf(): Golf {
  const hole = HOLES[0] as Hole
  return { hole: 0, ball: { x: hole.tee[0], y: hole.tee[1], vx: 0, vy: 0 }, aim: Math.atan2(hole.cup[1] - hole.tee[1], hole.cup[0] - hole.tee[0]), power: 0.5, stroke: 0, cards: [[], []], rolled: 0 }
}

// A side steps up to the tee of the hole being played.
function golfBegin(g: Golf): void {
  // Both sides have played the hole: on to the next.
  if (g.cards[0].length === g.cards[1].length && g.cards[0].length === g.hole + 1) g.hole++
  const hole = HOLES[g.hole] ?? (HOLES[0] as Hole)
  g.ball = { x: hole.tee[0], y: hole.tee[1], vx: 0, vy: 0 }
  g.aim = Math.atan2(hole.cup[1] - hole.tee[1], hole.cup[0] - hole.tee[0])
  g.power = 0.5
  g.stroke = 0
  g.plan = undefined
}

function golfPutt(s: State, g: Golf, angle: number, power: number): void {
  const speed = GOLF_SPEED * clamp(power, 0.02, 1)
  g.ball.vx = Math.cos(angle) * speed
  g.ball.vy = Math.sin(angle) * speed
  g.stroke++
  g.rolled = 0
  g.plan = undefined
  s.phase = "fly"
}

function golfKey(s: State, g: Golf, key: string): boolean {
  if (isFire(key)) {
    golfPutt(s, g, g.aim, g.power)
    return true
  }
  const dir = dirOfKey(key)
  if (dir === undefined) return false
  if (dir[0] !== 0) g.aim += (dir[0] * 3 * Math.PI) / 180
  if (dir[1] !== 0) g.power = clamp(Math.round((g.power - dir[1] * 0.05) * 20) / 20, 0.05, 1)
  return true
}

// The pointer aims from the ball, as far as it is pulled; a click putts.
function golfPointer(s: State, g: Golf, e: ClientPointerEvent): boolean {
  if (s.phase !== "aim" || isBotTurn(s)) return false
  const place = golfPlace(s)
  const px = e.fine?.x ?? e.x + 0.5
  const py = ((e.fine?.y ?? e.y + 0.5) - 1) * 2
  const x = (px - place.left) / place.k
  const y = (py - place.top) / place.k
  const d = Math.hypot(x - g.ball.x, y - g.ball.y)
  if (e.type === "move" || e.type === "down") {
    if (d < 0.3) return false
    g.aim = Math.atan2(y - g.ball.y, x - g.ball.x)
    g.power = clamp(Math.round((d / 24) * 20) / 20, 0.05, 1)
    if (e.type === "down") golfPutt(s, g, g.aim, g.power)
    return true
  }
  return false
}

// The bot thinks in slices of its search, one a tick, and putts when its
// planned moment comes.
function golfBotTurn(s: State, g: Golf): boolean {
  const plan = (g.plan ??= { next: 0, best: -1, score: Infinity, at: s.t + GOLF_LEAD })
  if (plan.next < GOLF_CANDIDATES && s.t < plan.at) {
    const began = Date.now()
    while (plan.next < GOLF_CANDIDATES && Date.now() - began < GOLF_SLICE_MS) {
      const found = golfSearch(g.hole, [g.ball.x, g.ball.y], plan.at / 1000, plan.next, plan.next + GOLF_SLICE, { at: plan.best, score: plan.score })
      plan.next += GOLF_SLICE
      plan.best = found.at
      plan.score = found.score
    }
    if (plan.next >= GOLF_CANDIDATES) {
      const [angle, power] = golfCandidate(g.hole, [g.ball.x, g.ball.y], Math.max(0, plan.best))
      g.aim = angle
      g.power = power
    }
    return plan.next >= GOLF_CANDIDATES
  }
  if (s.t < plan.at) return false
  if (plan.next < GOLF_CANDIDATES) {
    // Out of time: the best putt found so far.
    const [angle, power] = golfCandidate(g.hole, [g.ball.x, g.ball.y], Math.max(0, plan.best))
    g.aim = angle
    g.power = power
  }
  const rnd = random(s)
  golfPutt(s, g, g.aim + gauss(rnd) * 0.035, g.power * (1 + gauss(rnd) * 0.05))
  return true
}

function golfFly(s: State, g: Golf, ms: number): boolean {
  const hole = HOLES[g.hole] ?? (HOLES[0] as Hole)
  const { result } = golfRun(g.ball, hole, segmentsOf(hole), (s.t - ms) / 1000, ms / 1000)
  g.rolled += ms / 1000
  if (result === undefined && g.rolled < 12) return true
  const side = s.turn
  const isLast = side === 1
  if (result === "holed" || g.stroke >= GOLF_MAX_STROKES) {
    const strokes = g.stroke
    g.cards[side].push(strokes)
    if (result === "holed") g.ball = { x: hole.cup[0], y: hole.cup[1], vx: 0, vy: 0 }
    const said = result === "holed" ? (strokes === 1 ? "a hole in one!" : `in, ${strokes} strokes · par ${hole.par}`) : `picked up at ${GOLF_MAX_STROKES}`
    if (!isLast) {
      pause(s, said, 1)
      return true
    }
    if (g.hole + 1 < HOLES.length) {
      pause(s, `${said} · ${who(s, 0)} ${total(g.cards[0])}, ${who(s, 1)} ${total(g.cards[1])}`, 0)
      return true
    }
    const [a, b] = [total(g.cards[0]), total(g.cards[1])]
    finish(s, a === b ? undefined : a < b ? 0 : 1, a === b ? `${said} · level at ${a}` : `${said} · ${who(s, a < b ? 0 : 1)} ${winWord(s, a < b ? 0 : 1)}, ${Math.min(a, b)} to ${Math.max(a, b)}`)
    return true
  }
  g.ball.vx = 0
  g.ball.vy = 0
  pause(s, `stroke ${g.stroke}`, side, 500, false)
  return true
}

// Where the course sits in the arena: its scale in pixels a unit, and its
// top-left pixel.
function golfPlace(s: State): { k: number; left: number; top: number } {
  const [pw, ph] = arenaOf(s)
  const k = Math.min(pw / COURSE_W, (ph - 1) / COURSE_H)
  return { k, left: Math.floor((pw - COURSE_W * k) / 2), top: Math.floor((ph - COURSE_H * k) / 2) }
}

type GolfLook = { rough: string; green: string; slope: string; chevron: string; wall: string; cup: string; flag: string; ball: string; mover: string; post: string }
const GOLF_LIGHT: GolfLook = { rough: "#cfdcb9", green: "#6fae5e", slope: "#5f9e50", chevron: "#8cc47a", wall: "#b98a5a", cup: "#25321f", flag: "#d65a3c", ball: "#ffffff", mover: "#d9a23a", post: "#7a5a3a" }
const GOLF_DARK: GolfLook = { rough: "#1a2219", green: "#2f5e33", slope: "#284f2b", chevron: "#3f7443", wall: "#8a6a48", cup: "#070a07", flag: "#f27c5e", ball: "#f4efe6", mover: "#efc35c", post: "#5c4530" }

// The course's still parts, drawn once for each hole, size and look.
const courses = new Map<string, Pix>()

function golfCourse(s: State, index: number, tone: GolfLook): Pix {
  const [pw, ph] = arenaOf(s)
  const key = `${index} ${pw} ${ph} ${tone.green}`
  const known = courses.get(key)
  if (known !== undefined) return known
  const hole = HOLES[index] ?? (HOLES[0] as Hole)
  const { k, left, top } = golfPlace(s)
  const p = pixels(pw, ph)
  rect(p, 0, 0, pw, ph, tone.rough)
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const [ux, uy] = [(x + 0.5 - left) / k, (y + 0.5 - top) / k]
      if (!inside(hole.outline, ux, uy)) continue
      const slope = slopeAt(hole, ux, uy)
      dot(p, x, y, slope !== undefined ? tone.slope : tone.green)
    }
  }
  // Chevrons on the slopes, pointing downhill, sparse so a row stays cheap.
  for (const slope of hole.slopes) {
    for (let uy = slope.y + 3; uy < slope.y + slope.h - 1; uy += 6) {
      for (let ux = slope.x + 3; ux < slope.x + slope.w - 1; ux += 7) {
        const pull = slopeAt(hole, ux, uy)
        if (pull === undefined || (pull[0] === 0 && pull[1] === 0)) continue
        const d = Math.hypot(pull[0], pull[1])
        const [dx, dy] = [pull[0] / d, pull[1] / d]
        const [x, y] = [left + ux * k, top + uy * k]
        dot(p, x + dx * 1.5, y + dy * 1.5, tone.chevron)
        dot(p, x - dy, y + dx, tone.chevron)
        dot(p, x + dy, y - dx, tone.chevron)
      }
    }
  }
  for (const [x0, y0, x1, y1] of segmentsOf(hole)) line(p, left + x0 * k, top + y0 * k, left + x1 * k, top + y1 * k, tone.wall)
  const [cx, cy] = [left + hole.cup[0] * k, top + hole.cup[1] * k]
  disc(p, cx, cy, Math.max(1.2, GOLF_CUP * k), tone.cup)
  if (courses.size > 24) courses.clear()
  courses.set(key, p)
  return p
}

function drawGolf(c: Canvas, s: State, g: Golf, look: Palette): void {
  const tone = isDarkLook(look) ? GOLF_DARK : GOLF_LIGHT
  const hole = HOLES[g.hole] ?? (HOLES[0] as Hole)
  const still = golfCourse(s, g.hole, tone)
  const p: Pix = { w: still.w, h: still.h, c: still.c.slice() }
  const { k, left, top } = golfPlace(s)
  const at = (x: number, y: number): [number, number] => [left + x * k, top + y * k]
  for (const mover of moversAt(hole, s.t / 1000)) {
    const [x0, y0, x1, y1] = mover.seg
    const [a, b] = [at(x0, y0), at(x1, y1)]
    line(p, a[0], a[1], b[0], b[1], tone.mover)
  }
  for (const sweeper of hole.sweepers) dot(p, ...at(sweeper.x - 0.5 / k, sweeper.y - 0.5 / k), tone.post)
  const [cx, cy] = at(hole.cup[0], hole.cup[1])
  // The flag, unless the ball is close.
  if (Math.hypot(g.ball.x - hole.cup[0], g.ball.y - hole.cup[1]) > 3) {
    line(p, cx, cy - 1, cx, cy - 4 * Math.max(1, k * 0.8), tone.post)
    const tip = cy - 4 * Math.max(1, k * 0.8)
    rect(p, cx + 1, tip, 2, 2, tone.flag)
  }
  if (s.phase === "aim") {
    const ink = s.turn === 0 ? look.p1 : look.p2
    const reach = 3 + g.power * 14
    for (let d = 1.5; d <= reach; d += 1.5) dot(p, ...at(g.ball.x + Math.cos(g.aim) * d, g.ball.y + Math.sin(g.aim) * d), ink)
  }
  const [bx, by] = at(g.ball.x, g.ball.y)
  if (!(s.phase === "between" && Math.hypot(g.ball.x - hole.cup[0], g.ball.y - hole.cup[1]) < 0.01)) {
    disc(p, bx, by, Math.max(1, GOLF_BALL * k), tone.ball)
  }
  blit(c, p, 0, 1)
  // A line of words under the course: the hole, its par and the strokes.
  const row = s.h - 2
  const [leftName, rightName] = namesOf(s.mode)
  const said = `hole ${g.hole + 1}/${HOLES.length} ${hole.name} · par ${hole.par} · ${who(s, s.turn)} stroke ${g.stroke + (s.phase === "aim" ? 1 : 0)} · power ${Math.round(g.power * 100)}%`
  centre(c, row, ` ${said} `, look.strong, look.frame)
  const card = `${leftName} ${total(g.cards[0])} · ${rightName} ${total(g.cards[1])}`
  write(c, Math.max(0, s.w - card.length - 1), 1, card, look.strong, look.frame)
}

// ---------- Bowling ----------

// The lane on its side, the pins on the right, in its own units: x along
// the lane, y across it (the lane is -10 to 10, the gutters beyond). The
// ball starts where the player set it, takes the aim the swinging arrow
// shows at the moment of the press, and hooks with its spin, most of all
// late, as a real ball does.
export const BOWLING_FRAMES = 5
const LANE_END = 64
const LANE_HALF = 10
const GUTTER = 12
const BALL_START = 4
const BOWL_BALL = 2.1
const PIN_R = 1.15
const BOWL_SPEED = 32
const HEAD_PIN = 46
const SWING_DEGREES = 5
const HOOK = 6

export type Pin = { x: number; y: number; vx: number; vy: number; down: boolean; gone: boolean }
type BowlBall = { x: number; y: number; vx: number; vy: number; spin: number; gutter: boolean }

export type Bowling = {
  frame: number
  // The roll within the side's frame: 0, 1 and, in the last frame, 2.
  inFrame: number
  rolls: [number[], number[]]
  pins: Pin[]
  ball?: BowlBall
  start: number
  spin: number
  rolled: number
  // Pins standing when the ball was let go, to count what it knocked.
  standing: number
  // The bot's chosen release: where, the spin, and the aim it waits for.
  plan?: { start: number; spin: number; angle: number }
}

export const PIN_SPOTS: readonly (readonly [number, number])[] = (() => {
  const spots: [number, number][] = []
  for (let row = 0; row < 4; row++) for (let i = 0; i <= row; i++) spots.push([HEAD_PIN + row * 4.33, (i - row / 2) * 5])
  return spots
})()

const rack = (): Pin[] => PIN_SPOTS.map(([x, y]) => ({ x, y, vx: 0, vy: 0, down: false, gone: false }))

// The aim the arrow shows at time t, in degrees.
export const bowlingSwing = (t: number) => SWING_DEGREES * Math.sin((t / 1000) * 2.4)

function newBowling(): Bowling {
  return { frame: 0, inFrame: 0, rolls: [[], []], pins: rack(), start: 0, spin: 0, rolled: 0, standing: 10 }
}

export function bowlingRelease(start: number, spin: number, angle: number): BowlBall {
  const a = (angle * Math.PI) / 180
  return { x: BALL_START, y: start, vx: Math.cos(a) * BOWL_SPEED, vy: Math.sin(a) * BOWL_SPEED, spin, gutter: false }
}

function collide(a: { x: number; y: number; vx: number; vy: number }, b: { x: number; y: number; vx: number; vy: number }, ra: number, rb: number, ma: number, mb: number, restitution: number): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const d = Math.hypot(dx, dy)
  if (d >= ra + rb || d < 1e-6) return 0
  const [nx, ny] = [dx / d, dy / d]
  // Pushed apart, by their masses.
  const overlap = ra + rb - d
  a.x -= nx * overlap * (mb / (ma + mb))
  a.y -= ny * overlap * (mb / (ma + mb))
  b.x += nx * overlap * (ma / (ma + mb))
  b.y += ny * overlap * (ma / (ma + mb))
  const closing = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny
  if (closing <= 0) return 0
  const impulse = ((1 + restitution) * closing) / (1 / ma + 1 / mb)
  a.vx -= (impulse / ma) * nx
  a.vy -= (impulse / ma) * ny
  b.vx += (impulse / mb) * nx
  b.vy += (impulse / mb) * ny
  return closing
}

// The lane moved on by dt; whether everything has come to rest.
export function bowlingStep(ball: BowlBall, pins: Pin[], dt: number): boolean {
  const steps = Math.max(1, Math.ceil(dt / (1 / 240)))
  const h = dt / steps
  for (let i = 0; i < steps; i++) {
    if (ball.x < LANE_END + 6) {
      if (!ball.gutter) ball.vy += ball.spin * HOOK * Math.pow(clamp(ball.x / HEAD_PIN, 0, 1.2), 2) * h
      ball.x += ball.vx * h
      ball.y += ball.vy * h
      if (!ball.gutter && Math.abs(ball.y) > LANE_HALF) {
        // Into the gutter: it runs out the lane's length and touches nothing.
        ball.gutter = true
        ball.y = Math.sign(ball.y) * (LANE_HALF + (GUTTER - LANE_HALF) / 2)
        ball.vy = 0
      }
      if (!ball.gutter) for (const pin of pins) if (!pin.gone && collide(ball, pin, BOWL_BALL, PIN_R, 5, 1, 0.7) > 1.5) pin.down = true
    }
    for (let a = 0; a < pins.length; a++) {
      const pin = pins[a]
      if (pin === undefined || pin.gone) continue
      for (let b = a + 1; b < pins.length; b++) {
        const next = pins[b]
        if (next === undefined || next.gone) continue
        if (collide(pin, next, PIN_R, PIN_R, 1, 1, 0.6) > 1) {
          pin.down = true
          next.down = true
        }
      }
    }
    for (const pin of pins) {
      if (pin.gone) continue
      const speed = Math.hypot(pin.vx, pin.vy)
      const slow = 18 * h
      if (speed <= slow) {
        pin.vx = 0
        pin.vy = 0
      } else {
        pin.vx *= (speed - slow) / speed
        pin.vy *= (speed - slow) / speed
      }
      pin.x += pin.vx * h
      pin.y += pin.vy * h
      if (Math.abs(pin.y) > LANE_HALF || pin.x > LANE_END) pin.down = true
      if (Math.abs(pin.y) > GUTTER || pin.x > LANE_END + 3) pin.gone = true
    }
  }
  const isStill = pins.every(pin => pin.gone || Math.hypot(pin.vx, pin.vy) < 0.2)
  return ball.x >= LANE_END + 6 && isStill
}

// Each frame's running total, undefined while it waits on rolls to come.
export function bowlingScore(rolls: readonly number[], frames = BOWLING_FRAMES): (number | undefined)[] {
  const out: (number | undefined)[] = []
  let at = 0
  let sum = 0
  let known = true
  for (let frame = 0; frame < frames; frame++) {
    const a = rolls[at]
    const b = rolls[at + 1]
    const c = rolls[at + 2]
    if (frame === frames - 1) {
      const [first, second] = [a ?? 0, b ?? 0]
      const done = a !== undefined && b !== undefined && (first + second < 10 || c !== undefined)
      if (known && done) sum += first + second + (first + second >= 10 ? (c ?? 0) : 0)
      out.push(known && done ? sum : undefined)
      break
    }
    if (a === 10) {
      if (b !== undefined && c !== undefined && known) sum += 10 + b + c
      else known = false
      out.push(known ? sum : undefined)
      at += 1
      continue
    }
    if (a !== undefined && b !== undefined && a + b === 10) {
      if (c !== undefined && known) sum += 10 + c
      else known = false
    } else if (a !== undefined && b !== undefined && known) sum += a + b
    else known = false
    out.push(known ? sum : undefined)
    at += 2
  }
  return out
}

// A frame's marks as a scorecard writes them: X, a spare's /, a miss's -.
function frameMarks(rolls: readonly number[], frames = BOWLING_FRAMES): string[] {
  const out: string[] = []
  const digit = (value: number | undefined) => (value === undefined ? " " : value === 0 ? "-" : String(value))
  let at = 0
  for (let frame = 0; frame < frames; frame++) {
    const a = rolls[at]
    const b = rolls[at + 1]
    const c = rolls[at + 2]
    if (frame === frames - 1) {
      // The last frame: up to three balls, a full rack after a strike or a spare.
      const first = a === 10 ? "X" : digit(a)
      const second = b === undefined ? " " : a === 10 ? (b === 10 ? "X" : digit(b)) : (a ?? 0) + b === 10 ? "/" : digit(b)
      const third = c === undefined ? " " : a === 10 && b !== 10 && (b ?? 0) + c === 10 ? "/" : c === 10 ? "X" : digit(c)
      out.push(first + second + third)
      break
    }
    if (a === 10) {
      out.push(" X")
      at += 1
      continue
    }
    out.push(digit(a) + (b === undefined ? " " : (a ?? 0) + b === 10 ? "/" : digit(b)))
    at += 2
  }
  return out
}

// Where the ball reaches the head pin's row, for a release; the ball alone.
function arrivesAt(start: number, spin: number, angle: number): number {
  const ball = bowlingRelease(start, spin, angle)
  const dt = 1 / 120
  for (let i = 0; i < 1000 && ball.x < HEAD_PIN; i++) {
    ball.vy += ball.spin * HOOK * Math.pow(clamp(ball.x / HEAD_PIN, 0, 1.2), 2) * dt
    ball.x += ball.vx * dt
    ball.y += ball.vy * dt
    if (Math.abs(ball.y) > LANE_HALF) return 99
  }
  return ball.y
}

// The bot's release: the pocket beside the head pin on a full rack, else
// the middle of what stands; the spot and spin that bring the ball there.
export function bowlingBot(g: Bowling, rnd: () => number): { start: number; spin: number; angle: number } {
  const standing = g.pins.filter(pin => !pin.gone && !pin.down)
  const target = standing.length >= 9 ? 2.2 : standing.length === 0 ? 0 : standing.reduce((sum, pin) => sum + pin.y, 0) / standing.length
  let best = { start: 0, spin: 0, angle: 0, miss: Infinity }
  for (let start = -6; start <= 6; start += 2) {
    for (let spin = -2; spin <= 2; spin++) {
      for (let angle = -SWING_DEGREES; angle <= SWING_DEGREES; angle += 0.5) {
        const miss = Math.abs(arrivesAt(start, spin, angle) - target) + Math.abs(spin - 1) * 0.05
        if (miss < best.miss) best = { start, spin, angle, miss }
      }
    }
  }
  return { start: best.start, spin: best.spin, angle: clamp(best.angle + gauss(rnd) * 0.6, -SWING_DEGREES, SWING_DEGREES) }
}

function bowlingBegin(g: Bowling): void {
  g.inFrame = 0
  g.pins = rack()
  g.ball = undefined
  g.start = 0
  g.spin = 0
  g.plan = undefined
}

function bowlingRoll(s: State, g: Bowling, angle: number): void {
  g.ball = bowlingRelease(g.start, g.spin, angle)
  g.standing = g.pins.filter(pin => !pin.gone && !pin.down).length
  g.rolled = 0
  g.plan = undefined
  s.phase = "fly"
}

function bowlingKey(s: State, g: Bowling, key: string): boolean {
  if (isFire(key)) {
    bowlingRoll(s, g, bowlingSwing(s.t))
    return true
  }
  const dir = dirOfKey(key)
  if (dir === undefined) return false
  if (dir[1] !== 0) g.start = clamp(g.start + dir[1], -8, 8)
  if (dir[0] !== 0) g.spin = clamp(g.spin + dir[0], -3, 3)
  return true
}

// The bot sets its spot and spin, then lets go when the arrow swings past
// the aim it wants.
function bowlingBotTurn(s: State, g: Bowling): boolean {
  if (g.plan === undefined) {
    g.plan = bowlingBot(g, random(s))
    g.start = g.plan.start
    g.spin = g.plan.spin
    return true
  }
  if (Math.abs(bowlingSwing(s.t) - g.plan.angle) > 0.45) return false
  bowlingRoll(s, g, bowlingSwing(s.t))
  return true
}

function bowlingFly(s: State, g: Bowling, ms: number): boolean {
  const ball = g.ball
  if (ball === undefined) return false
  g.rolled += ms / 1000
  const isDone = bowlingStep(ball, g.pins, ms / 1000) || g.rolled > 5
  if (!isDone) return true
  const side = s.turn
  const knocked = g.standing - g.pins.filter(pin => !pin.gone && !pin.down).length
  g.rolls[side].push(knocked)
  const isLast = g.frame === BOWLING_FRAMES - 1
  const first = g.rolls[side][g.rolls[side].length - 2] ?? 0
  const said = g.standing === 10 && knocked === 10 ? "strike!" : g.inFrame > 0 && knocked === g.standing && knocked > 0 ? "spare" : ball.gutter ? "gutter ball" : `${knocked} down`
  // The pins that fell are swept; a full rack comes back after a strike or
  // a spare in the last frame.
  const sweep = () => {
    g.pins = g.pins.filter(pin => !pin.gone && !pin.down).map(pin => ({ ...pin, vx: 0, vy: 0 }))
    g.ball = undefined
  }
  const fresh = () => {
    g.pins = rack()
    g.ball = undefined
  }
  let again = false
  if (!isLast) {
    if (g.inFrame === 0 && knocked < 10) {
      g.inFrame = 1
      sweep()
      again = true
    }
  } else if (g.inFrame === 0) {
    g.inFrame = 1
    if (knocked === 10) fresh()
    else sweep()
    again = true
  } else if (g.inFrame === 1) {
    const isBonus = first === 10 || first + knocked === 10
    if (isBonus) {
      g.inFrame = 2
      if (g.pins.every(pin => pin.gone || pin.down)) fresh()
      else sweep()
      again = true
    }
  }
  if (again) {
    pause(s, said, side, 1000, false)
    return true
  }
  const totals = bowlingScore(g.rolls[side])
  const score = totals.filter(value => value !== undefined).pop() ?? 0
  if (side === 0) {
    pause(s, `${said} · ${who(s, 0)} ${score}`, 1)
    return true
  }
  if (g.frame + 1 < BOWLING_FRAMES) {
    g.frame++
    pause(s, `${said} · frame ${g.frame + 1} next`, 0)
    return true
  }
  const [a, b] = [bowlingScore(g.rolls[0]).pop() ?? 0, bowlingScore(g.rolls[1]).pop() ?? 0]
  finish(s, a === b ? undefined : a > b ? 0 : 1, a === b ? `${said} · a tie at ${a}` : `${said} · ${who(s, a > b ? 0 : 1)} ${winWord(s, a > b ? 0 : 1)} ${Math.max(a, b)}–${Math.min(a, b)}`)
  return true
}

type BowlLook = { lane: string; board: string; gutter: string; mark: string; pin: string; pinDown: string; pit: string }
const BOWL_LIGHT: BowlLook = { lane: "#e3c08e", board: "#d8b27d", gutter: "#8f8a84", mark: "#b0794a", pin: "#ffffff", pinDown: "#b9b2a6", pit: "#3a3733" }
const BOWL_DARK: BowlLook = { lane: "#6e5634", board: "#644e2f", gutter: "#32343a", mark: "#a9784c", pin: "#efe9dc", pinDown: "#6d675e", pit: "#0b0c0e" }

function bowlingPlace(s: State): { k: number; left: number; top: number } {
  const [pw, ph] = arenaOf(s)
  const k = Math.min((pw - 2) / (LANE_END + 4), (ph * 0.55) / (GUTTER * 2))
  return { k, left: Math.floor((pw - (LANE_END + 4) * k) / 2), top: 2 }
}

function drawBowling(c: Canvas, s: State, g: Bowling, look: Palette): void {
  const [pw, ph] = arenaOf(s)
  const tone = isDarkLook(look) ? BOWL_DARK : BOWL_LIGHT
  const { k, left, top } = bowlingPlace(s)
  const at = (x: number, y: number): [number, number] => [left + x * k, top + (y + GUTTER) * k]
  const p = pixels(pw, ph)
  const [x0, y0] = at(0, -GUTTER)
  rect(p, x0, y0, LANE_END * k, GUTTER * 2 * k, tone.gutter)
  rect(p, x0, at(0, -LANE_HALF)[1], LANE_END * k, LANE_HALF * 2 * k, tone.lane)
  // Two wide boards down the middle, the aiming marks and the foul line.
  rect(p, x0, at(0, -3)[1], LANE_END * k, 6 * k, tone.board)
  for (let i = -2; i <= 2; i++) dot(p, ...at(16 + Math.abs(i) * 2, i * 3.5), tone.mark)
  rect(p, at(BALL_START - 1.5, 0)[0], at(0, -LANE_HALF)[1], 1, LANE_HALF * 2 * k, tone.mark)
  rect(p, at(LANE_END, 0)[0], y0, 4 * k, GUTTER * 2 * k, tone.pit)
  for (const pin of g.pins) {
    if (pin.gone) continue
    const [x, y] = at(pin.x, pin.y)
    if (pin.down) line(p, x - 1, y, x + 1, y + 1, tone.pinDown)
    else disc(p, x, y, Math.max(1, PIN_R * k), tone.pin)
  }
  const ink = s.turn === 0 ? look.p1 : look.p2
  if (s.phase === "aim") {
    const angle = (bowlingSwing(s.t) * Math.PI) / 180
    for (let d = 4; d < 30; d += 2.5) dot(p, ...at(BALL_START + Math.cos(angle) * d, g.start + Math.sin(angle) * d), ink)
  }
  const ball = g.ball
  const [bx, by] = ball === undefined ? at(BALL_START, g.start) : at(ball.x, ball.y)
  if (ball === undefined || ball.x < LANE_END + 2) disc(p, bx, by, Math.max(1.2, BOWL_BALL * k), ink)
  blit(c, p, 0, 1)
  // The scorecard under the lane.
  const laneRows = Math.ceil((top + GUTTER * 2 * k) / 2) + 2
  const row = 1 + laneRows
  const [leftName, rightName] = namesOf(s.mode)
  const spin = g.spin === 0 ? "straight" : `${g.spin < 0 ? "↑" : "↓"} hook ${Math.abs(g.spin)}`
  centre(c, row, `frame ${g.frame + 1}/${BOWLING_FRAMES} · ${who(s, s.turn)} ball ${g.inFrame + 1} · spot ${g.start > 0 ? "+" : ""}${g.start} · ${spin}`, look.strong, undefined, true)
  const card = (side: Side, y: number, name: string) => {
    if (y >= s.h - 1) return
    const marks = frameMarks(g.rolls[side])
    const totals = bowlingScore(g.rolls[side])
    let x = Math.max(0, Math.floor((s.w - (6 + BOWLING_FRAMES * 6 + 6)) / 2))
    write(c, x, y, name.padEnd(5), side === 0 ? look.p1 : look.p2, undefined, true)
    x += 6
    for (let frame = 0; frame < BOWLING_FRAMES; frame++) {
      const isNow = frame === g.frame && side === s.turn && s.phase !== "over"
      write(c, x, y, ` ${(marks[frame] ?? "").padEnd(3)} `, look.strong, isNow ? look.frame : look.panel)
      const value = totals[frame]
      if (y + 1 < s.h - 1) write(c, x, y + 1, ` ${value === undefined ? "" : String(value)}`.padEnd(5), look.ink, look.panel)
      x += 6
    }
    const sum = totals.filter(value => value !== undefined).pop() ?? 0
    write(c, x, y, String(sum).padStart(4), look.strong, undefined, true)
  }
  card(0, row + 2, leftName)
  card(1, row + 4, rightName)
}

// ---------- Knockout ----------

// A round floe, radius 1 to begin with, three pucks a side. Each round both
// sides set a flick for every puck they have left (a direction and a
// strength), then all of them go at once; a puck whose middle leaves the
// floe is out. The floe shrinks after every round. A side with no pucks
// loses the game; first to two games.
export const KNOCKOUT_GAMES = 2
export const PUCK_R = 0.085
const PUCK_SPEED = 2.4
const PUCK_DECEL = 1.1
const SHRINK = 0.86
const FLOE_LEAST = 0.42

export type Puck = { side: Side; x: number; y: number; vx: number; vy: number; angle: number; power: number; out: boolean; set: boolean }

export type Knockout = {
  pucks: Puck[]
  radius: number
  round: number
  games: [number, number]
  // The puck being aimed, among the side's own still on the floe.
  pick: number
  // Who aims first this round.
  first: Side
  moved: number
}

function newPucks(): Puck[] {
  const out: Puck[] = []
  for (const side of [0, 1] as const) {
    const sign = side === 0 ? -1 : 1
    for (const [x, y] of [[0.55, -0.38], [0.66, 0], [0.55, 0.38]] as const) out.push({ side, x: sign * x, y, vx: 0, vy: 0, angle: side === 0 ? 0 : 180, power: 0.6, out: false, set: false })
  }
  return out
}

function newKnockout(): Knockout {
  return { pucks: newPucks(), radius: 1, round: 0, games: [0, 0], pick: 0, first: 0, moved: 0 }
}

const ownPucks = (g: Knockout, side: Side) => g.pucks.filter(puck => puck.side === side && !puck.out)

// The floe moved on by dt: pucks slide, knock each other and fall off.
// Whether everything has stopped.
export function knockoutStep(g: Knockout, dt: number): boolean {
  const steps = Math.max(1, Math.ceil(dt / (1 / 240)))
  const h = dt / steps
  for (let i = 0; i < steps; i++) {
    for (const puck of g.pucks) {
      if (puck.out) continue
      const speed = Math.hypot(puck.vx, puck.vy)
      const slow = PUCK_DECEL * h
      if (speed <= slow) {
        puck.vx = 0
        puck.vy = 0
      } else {
        puck.vx *= (speed - slow) / speed
        puck.vy *= (speed - slow) / speed
      }
      puck.x += puck.vx * h
      puck.y += puck.vy * h
    }
    for (let a = 0; a < g.pucks.length; a++) {
      const one = g.pucks[a]
      if (one === undefined || one.out) continue
      for (let b = a + 1; b < g.pucks.length; b++) {
        const two = g.pucks[b]
        if (two === undefined || two.out) continue
        const dx = two.x - one.x
        const dy = two.y - one.y
        const d = Math.hypot(dx, dy)
        if (d >= PUCK_R * 2 || d < 1e-6) continue
        const [nx, ny] = [dx / d, dy / d]
        const overlap = PUCK_R * 2 - d
        one.x -= (nx * overlap) / 2
        one.y -= (ny * overlap) / 2
        two.x += (nx * overlap) / 2
        two.y += (ny * overlap) / 2
        const closing = (one.vx - two.vx) * nx + (one.vy - two.vy) * ny
        if (closing <= 0) continue
        const impulse = (closing * 1.9) / 2
        one.vx -= impulse * nx
        one.vy -= impulse * ny
        two.vx += impulse * nx
        two.vy += impulse * ny
      }
    }
    for (const puck of g.pucks) if (!puck.out && Math.hypot(puck.x, puck.y) > g.radius) puck.out = true
  }
  return g.pucks.every(puck => puck.out || Math.hypot(puck.vx, puck.vy) < 0.01)
}

// The bot's flicks: each puck at the nearest of the other side's, harder the
// farther it is; one near the edge with nothing close drifts in instead.
export function knockoutBot(g: Knockout, side: Side, rnd: () => number): { angle: number; power: number }[] {
  const theirs = ownPucks(g, other(side))
  return ownPucks(g, side).map(puck => {
    const near = theirs.slice().sort((a, b) => Math.hypot(a.x - puck.x, a.y - puck.y) - Math.hypot(b.x - puck.x, b.y - puck.y))[0]
    const edge = Math.hypot(puck.x, puck.y) / g.radius
    if (near === undefined || (edge > 0.8 && Math.hypot(near.x - puck.x, near.y - puck.y) > g.radius)) {
      return { angle: (Math.atan2(-puck.y, -puck.x) * 180) / Math.PI + gauss(rnd) * 8, power: clamp(0.3 + gauss(rnd) * 0.05, 0.1, 1) }
    }
    const d = Math.hypot(near.x - puck.x, near.y - puck.y)
    return { angle: (Math.atan2(near.y - puck.y, near.x - puck.x) * 180) / Math.PI + gauss(rnd) * 7, power: clamp(0.55 + d * 0.35 + gauss(rnd) * 0.07, 0.15, 1) }
  })
}

function knockoutBegin(g: Knockout): void {
  g.pick = 0
}

function knockoutLaunch(s: State, g: Knockout): void {
  for (const puck of g.pucks) {
    if (puck.out) continue
    const a = (puck.angle * Math.PI) / 180
    puck.vx = Math.cos(a) * puck.power * PUCK_SPEED
    puck.vy = Math.sin(a) * puck.power * PUCK_SPEED
    puck.set = false
  }
  g.moved = 0
  s.phase = "fly"
}

// A side has set every flick: the other side aims, or all go.
function knockoutSetAll(s: State, g: Knockout): void {
  const side = s.turn
  if (side === g.first) {
    s.turn = other(side)
    s.botAt = s.t + BOT_THINK
    g.pick = 0
    if (ownPucks(g, s.turn).length === 0) knockoutLaunch(s, g)
    return
  }
  knockoutLaunch(s, g)
}

function knockoutKey(s: State, g: Knockout, key: string): boolean {
  const mine = ownPucks(g, s.turn)
  const puck = mine[g.pick]
  if (puck === undefined) return false
  if (isFire(key)) {
    puck.set = true
    g.pick++
    if (g.pick >= mine.length) knockoutSetAll(s, g)
    return true
  }
  const dir = dirOfKey(key)
  if (dir === undefined) return false
  if (dir[0] !== 0) puck.angle += dir[0] * 10
  if (dir[1] !== 0) puck.power = clamp(Math.round((puck.power - dir[1] * 0.1) * 10) / 10, 0.1, 1)
  return true
}

function knockoutBotTurn(s: State, g: Knockout): boolean {
  const mine = ownPucks(g, s.turn)
  knockoutBot(g, s.turn, random(s)).forEach((flick, i) => {
    const puck = mine[i]
    if (puck === undefined) return
    puck.angle = flick.angle
    puck.power = flick.power
    puck.set = true
  })
  knockoutSetAll(s, g)
  return true
}

function knockoutFly(s: State, g: Knockout, ms: number): boolean {
  g.moved += ms
  if (!knockoutStep(g, ms / 1000) && g.moved < 6000) return true
  const [a, b] = [ownPucks(g, 0).length, ownPucks(g, 1).length]
  if (a > 0 && b > 0) {
    g.round++
    g.radius = Math.max(FLOE_LEAST, g.radius * SHRINK)
    for (const puck of g.pucks) if (!puck.out && Math.hypot(puck.x, puck.y) > g.radius) puck.out = true
    g.first = other(g.first)
    const [c, d] = [ownPucks(g, 0).length, ownPucks(g, 1).length]
    if (c > 0 && d > 0) {
      pause(s, `round ${g.round + 1} · the floe shrinks · ${c} against ${d}`, g.first)
      return true
    }
    return knockoutGameOver(s, g, c, d)
  }
  return knockoutGameOver(s, g, a, b)
}

function knockoutGameOver(s: State, g: Knockout, a: number, b: number): boolean {
  const winner: Side | undefined = a === b ? undefined : a > b ? 0 : 1
  if (winner === undefined) {
    g.pucks = newPucks()
    g.radius = 1
    g.round = 0
    pause(s, "all off · the game again", g.first)
    return true
  }
  g.games[winner]++
  if (g.games[winner] >= KNOCKOUT_GAMES) {
    finish(s, winner, `${who(s, winner)} ${winWord(s, winner)} ${g.games[winner]}–${g.games[other(winner)]}`)
    return true
  }
  g.pucks = newPucks()
  g.radius = 1
  g.round = 0
  g.first = other(winner)
  pause(s, `${who(s, winner)} ${takeWord(s, winner)} the game · ${g.games[0]}–${g.games[1]}`, g.first)
  return true
}

type FloeLook = { water: string; ripple: string; floe: string; edge: string }
const FLOE_LIGHT: FloeLook = { water: "#9ec9dc", ripple: "#b7d8e6", floe: "#f3f7f8", edge: "#cfe1e9" }
const FLOE_DARK: FloeLook = { water: "#102a38", ripple: "#163646", floe: "#c9d6dc", edge: "#8fa7b3" }

function drawKnockout(c: Canvas, s: State, g: Knockout, look: Palette): void {
  const [pw, ph] = arenaOf(s)
  const tone = isDarkLook(look) ? FLOE_DARK : FLOE_LIGHT
  const panelX = Math.floor(s.w * 0.64)
  const R = Math.max(6, Math.min(ph / 2 - 2, panelX / 2 - 2))
  const cx = Math.floor(panelX / 2)
  const cy = Math.floor(ph / 2)
  const p = pixels(pw, ph)
  rect(p, 0, 0, panelX, ph, tone.water)
  for (let y = 4; y < ph; y += 9) rect(p, ((y * 7) % 11) + 2, y, 5, 1, tone.ripple)
  disc(p, cx, cy, g.radius * R + 0.6, tone.edge)
  disc(p, cx, cy, g.radius * R - 0.4, tone.floe)
  const aiming = s.phase === "aim" ? ownPucks(g, s.turn) : []
  for (const puck of g.pucks) {
    if (puck.out) continue
    const [x, y] = [cx + puck.x * R, cy + puck.y * R]
    const ink = puck.side === 0 ? look.p1 : look.p2
    disc(p, x, y, Math.max(1.2, PUCK_R * R), ink)
    // Only the side aiming sees its own arrows; the other's flicks stay hidden.
    if (s.phase === "aim" && puck.side === s.turn && !isBotTurn(s)) {
      const a = (puck.angle * Math.PI) / 180
      const isPicked = aiming[g.pick] === puck
      const reach = 2 + puck.power * R * 0.45
      for (let d = PUCK_R * R + 1.5; d < PUCK_R * R + reach; d += isPicked ? 1 : 2) dot(p, x + Math.cos(a) * d, y + Math.sin(a) * d, isPicked ? look.strong : ink)
    }
  }
  blit(c, p, 0, 1)
  const x = panelX + 2
  const top = 1 + Math.max(1, Math.floor((s.h - 2) / 2) - 6)
  const [leftName, rightName] = namesOf(s.mode)
  write(c, x, top, `game ${g.games[0] + g.games[1] + 1} · round ${g.round + 1}`, look.strong, undefined, true)
  write(c, x, top + 1, `first to ${KNOCKOUT_GAMES} games`, look.ink)
  write(c, x, top + 3, `${leftName} ${ownPucks(g, 0).length} pucks · ${g.games[0]} won`, look.p1, undefined, true)
  write(c, x, top + 4, `${rightName} ${ownPucks(g, 1).length} pucks · ${g.games[1]} won`, look.p2, undefined, true)
  if (s.phase === "aim" && !isBotTurn(s)) {
    const puck = ownPucks(g, s.turn)[g.pick]
    if (puck !== undefined) {
      write(c, x, top + 6, `${who(s, s.turn)}: puck ${g.pick + 1} of ${ownPucks(g, s.turn).length}`, s.turn === 0 ? look.p1 : look.p2, undefined, true)
      write(c, x, top + 7, `strength ${Math.round(puck.power * 10)}/10`, look.strong)
      if (s.mode === "duo") write(c, x, top + 9, "the other player looks away", look.ink)
    }
  }
}

// ---------- Tanks ----------

// Two tanks on hills drawn in pixels, taking turns: the angle, the power,
// and the wind, which changes every shot. A shell digs a crater where it
// lands and hurts a tank near it. A tank at no armour loses the game; first
// to two games.
export const TANK_GAMES = 2
const TANK_ARMOUR = 100

export type Tank = { x: number; y: number; armour: number; angle: number; power: number }
export type Shell = { x: number; y: number; vx: number; vy: number }

export type Tanks = {
  ground: number[]
  tanks: [Tank, Tank]
  wind: number
  shell?: Shell
  trail: [number, number][]
  games: [number, number]
  // The crater just made, shown for a moment.
  blast?: { x: number; y: number; at: number }
  w: number
  h: number
  // The bot's chosen shot, which it dials in before firing.
  plan?: { angle: number; power: number }
}

const gravityOf = (h: number) => 0.85 * h
const blastOf = (w: number) => Math.max(3, Math.round(w * 0.045))
const muzzleOf = (w: number, h: number) => Math.sqrt(1.15 * w * gravityOf(h))

// Hills from a few waves, seeded, with a flat pad under each tank.
export function newTerrain(w: number, h: number, rnd: () => number): number[] {
  const waves = [0, 1, 2].map(i => ({ size: (0.05 + rnd() * 0.08) / (i + 1), length: (0.6 + rnd() * 0.8) / (i + 1), phase: rnd() * TAU }))
  const ground: number[] = []
  for (let x = 0; x < w; x++) {
    let y = h * 0.62
    for (const wave of waves) y += Math.sin((x / w) * TAU * (1 / wave.length) + wave.phase) * wave.size * h
    // A ridge between the two, so a flat shot does not do.
    y -= Math.exp(-(((x - w / 2) / (w * 0.12)) ** 2)) * h * (0.1 + rnd() * 0.12)
    ground.push(clamp(Math.round(y), Math.round(h * 0.3), h - 3))
  }
  for (const at of [Math.round(w * 0.12), Math.round(w * 0.88)]) {
    const level = ground[at] ?? h - 3
    for (let x = at - 3; x <= at + 3; x++) if (x >= 0 && x < w) ground[x] = level
  }
  return ground
}

function newTanks(w: number, h: number, rnd: () => number, games: [number, number] = [0, 0]): Tanks {
  const ground = newTerrain(w, h, rnd)
  const place = (x: number, angle: number): Tank => ({ x, y: ground[x] ?? h - 3, armour: TANK_ARMOUR, angle, power: 60 })
  return { ground, tanks: [place(Math.round(w * 0.12), 50), place(Math.round(w * 0.88), 130)], wind: Math.round((rnd() * 2 - 1) * 5), trail: [], games, w, h }
}

export function tankFire(g: Tanks, side: Side): Shell {
  const tank = g.tanks[side]
  const a = (tank.angle * Math.PI) / 180
  const speed = (muzzleOf(g.w, g.h) * tank.power) / 100
  return { x: tank.x + Math.cos(a) * 3, y: tank.y - 3 - Math.sin(a) * 3, vx: Math.cos(a) * speed, vy: -Math.sin(a) * speed }
}

// The shell moved on by dt: where it burst (on the ground or a tank), "gone"
// off the side, or nothing while it flies.
export function shellStep(g: Tanks, shell: Shell, dt: number): { x: number; y: number } | "gone" | undefined {
  const steps = Math.max(1, Math.ceil(dt / 0.005))
  const h = dt / steps
  const gravity = gravityOf(g.h)
  for (let i = 0; i < steps; i++) {
    shell.vx += g.wind * 0.02 * gravity * h
    shell.vy += gravity * h
    shell.x += shell.vx * h
    shell.y += shell.vy * h
    if (shell.x < -g.w * 0.5 || shell.x > g.w * 1.5 || shell.y > g.h + 2) return "gone"
    for (const tank of g.tanks) if (Math.abs(shell.x - tank.x) <= 2.5 && shell.y >= tank.y - 3 && shell.y <= tank.y) return { x: shell.x, y: shell.y }
    const ground = g.ground[Math.floor(shell.x)]
    if (ground !== undefined && shell.y >= ground) return { x: shell.x, y: ground }
  }
  return undefined
}

// A burst at (x, y): a crater dug, armour lost to the blast, tanks settled
// onto the ground left. The armour each side lost.
export function tankBlast(g: Tanks, x: number, y: number): [number, number] {
  const r = blastOf(g.w)
  for (let column = Math.floor(x - r); column <= Math.ceil(x + r); column++) {
    if (column < 0 || column >= g.w) continue
    const depth = Math.sqrt(Math.max(0, r * r - (column - x) ** 2))
    const top = g.ground[column] ?? g.h
    if (y - depth <= top) g.ground[column] = Math.min(g.h - 1, Math.max(top, Math.round(y + depth * 0.8)))
  }
  const lost: [number, number] = [0, 0]
  g.tanks.forEach((tank, side) => {
    const d = Math.hypot(tank.x - x, tank.y - 1 - y)
    const reach = r * 1.9
    if (d < reach) {
      const harm = Math.round(55 * (1 - d / reach)) + (d < 2.5 ? 10 : 0)
      tank.armour = Math.max(0, tank.armour - harm)
      lost[side as Side] = harm
    }
    const under = Math.min(...[-2, -1, 0, 1, 2].map(dx => g.ground[clamp(tank.x + dx, 0, g.w - 1)] ?? g.h))
    tank.y = under
  })
  return lost
}

// Where a shot would burst, played out on a copy.
function tankLanding(g: Tanks, side: Side, angle: number, power: number): { x: number; y: number } | undefined {
  const copy: Tanks = { ...g, tanks: [{ ...g.tanks[0] }, { ...g.tanks[1] }] }
  copy.tanks[side].angle = angle
  copy.tanks[side].power = power
  const shell = tankFire(copy, side)
  for (let i = 0; i < 600; i++) {
    const result = shellStep(copy, shell, 0.04)
    if (result === "gone") return undefined
    if (result !== undefined) return result
  }
  return undefined
}

// The bot tries a spread of angles and powers, keeps the shot that bursts
// nearest the other tank and well clear of its own, then misses a little.
export function tanksBot(g: Tanks, side: Side, rnd: () => number): { angle: number; power: number } {
  const target = g.tanks[other(side)]
  const self = g.tanks[side]
  let best = { angle: side === 0 ? 45 : 135, power: 70, miss: Infinity }
  const tryShot = (up: number, power: number) => {
    const angle = side === 0 ? up : 180 - up
    const at = tankLanding(g, side, angle, power)
    if (at === undefined || Math.hypot(at.x - self.x, at.y - self.y) < blastOf(g.w) * 2.2) return
    const miss = Math.hypot(at.x - target.x, at.y - target.y)
    if (miss < best.miss) best = { angle, power, miss }
  }
  // A coarse spread, then a fine one round the best of it.
  for (let up = 15; up <= 80; up += 10) for (let power = 25; power <= 100; power += 6) tryShot(up, power)
  const rough = { up: side === 0 ? best.angle : 180 - best.angle, power: best.power }
  for (let up = rough.up - 5; up <= rough.up + 5; up += 2.5) for (let power = rough.power - 6; power <= rough.power + 6; power += 2) if (up >= 5 && up <= 85 && power >= 10 && power <= 100) tryShot(up, power)
  return { angle: clamp(Math.round(best.angle + gauss(rnd) * 2), 0, 180), power: clamp(Math.round(best.power + gauss(rnd) * 3), 10, 100) }
}

function tanksBegin(s: State, g: Tanks): void {
  g.wind = Math.round((random(s)() * 2 - 1) * 5)
  g.plan = undefined
  g.shell = undefined
  g.trail = []
}

function tanksShoot(s: State, g: Tanks): void {
  g.shell = tankFire(g, s.turn)
  g.trail = []
  g.plan = undefined
  s.phase = "fly"
}

function tanksKey(s: State, g: Tanks, key: string): boolean {
  const tank = g.tanks[s.turn]
  if (isFire(key)) {
    tanksShoot(s, g)
    return true
  }
  const dir = dirOfKey(key)
  if (dir === undefined) return false
  // Left and right tip the barrel that way; up and down set the power.
  if (dir[0] !== 0) tank.angle = clamp(tank.angle - dir[0] * 2, 0, 180)
  if (dir[1] !== 0) tank.power = clamp(tank.power - dir[1] * 2, 10, 100)
  return true
}

// The bot dials its angle and power in a few steps at a time, then fires.
function tanksBotTurn(s: State, g: Tanks): boolean {
  const tank = g.tanks[s.turn]
  const plan = (g.plan ??= tanksBot(g, s.turn, random(s)))
  if (tank.angle === plan.angle && tank.power === plan.power) {
    tanksShoot(s, g)
    return true
  }
  tank.angle += clamp(plan.angle - tank.angle, -6, 6)
  tank.power += clamp(plan.power - tank.power, -6, 6)
  s.botAt = s.t + 80
  return true
}

function tanksFly(s: State, g: Tanks, ms: number): boolean {
  if (g.blast !== undefined) {
    if (s.t < g.blast.at) return true
    g.blast = undefined
  }
  const shell = g.shell
  if (shell === undefined) return false
  const result = shellStep(g, shell, ms / 1000)
  g.trail.push([shell.x, shell.y])
  if (g.trail.length > 60) g.trail.shift()
  if (result === undefined) return true
  g.shell = undefined
  const side = s.turn
  if (result === "gone") {
    pause(s, "off the hills", other(side), 1000)
    return true
  }
  const lost = tankBlast(g, result.x, result.y)
  g.blast = { x: result.x, y: result.y, at: s.t + 400 }
  const [a, b] = [g.tanks[0].armour, g.tanks[1].armour]
  const said = lost[other(side)] > 0 ? `hit · ${who(s, other(side))} −${lost[other(side)]}` : lost[side] > 0 ? `too close · ${who(s, side)} −${lost[side]}` : "a miss"
  if (a > 0 && b > 0) {
    pause(s, said, other(side), 1300)
    return true
  }
  const winner: Side | undefined = a <= 0 && b <= 0 ? undefined : a > 0 ? 0 : 1
  if (winner === undefined) {
    s.tanks = newTanks(g.w, g.h, random(s), g.games)
    pause(s, "both knocked out · again", 0)
    return true
  }
  g.games[winner]++
  if (g.games[winner] >= TANK_GAMES) {
    finish(s, winner, `${said} · ${who(s, winner)} ${winWord(s, winner)} ${g.games[winner]}–${g.games[other(winner)]}`)
    return true
  }
  s.tanks = newTanks(g.w, g.h, random(s), g.games)
  pause(s, `${said} · ${who(s, winner)} ${takeWord(s, winner)} the game`, other(winner), 1800)
  return true
}

type TankLook = { sky: string; grass: string; earth: string; deep: string; trail: string; blast: string; tread: string }
const TANK_LIGHT: TankLook = { sky: "#e7eef2", grass: "#77a85a", earth: "#b48a5c", deep: "#9a734b", trail: "#8d8983", blast: "#f2a33a", tread: "#3d3832" }
const TANK_DARK: TankLook = { sky: "#11151c", grass: "#3f6b34", earth: "#5a4430", deep: "#47352a", trail: "#5c5a56", blast: "#f0a540", tread: "#0c0d10" }

function drawTanks(c: Canvas, s: State, g: Tanks, look: Palette): void {
  const [pw, ph] = arenaOf(s)
  const tone = isDarkLook(look) ? TANK_DARK : TANK_LIGHT
  const p = pixels(pw, ph)
  rect(p, 0, 0, pw, ph, tone.sky)
  for (let x = 0; x < Math.min(pw, g.w); x++) {
    const top = g.ground[x] ?? ph
    rect(p, x, top, 1, 2, tone.grass)
    rect(p, x, top + 2, 1, Math.max(0, Math.round((ph - top) * 0.5)), tone.earth)
    rect(p, x, top + 2 + Math.round((ph - top) * 0.5), 1, ph, tone.deep)
  }
  for (const [x, y] of g.trail) dot(p, x, y, tone.trail)
  g.tanks.forEach((tank, side) => {
    const ink = side === 0 ? look.p1 : look.p2
    rect(p, tank.x - 2, tank.y - 2, 5, 2, ink)
    rect(p, tank.x - 2, tank.y - 1, 5, 1, tone.tread)
    rect(p, tank.x - 1, tank.y - 3, 3, 1, ink)
    const a = (tank.angle * Math.PI) / 180
    line(p, tank.x, tank.y - 3, tank.x + Math.cos(a) * 3, tank.y - 3 - Math.sin(a) * 3, ink)
    // Armour as a bar over the tank.
    const bar = Math.round((tank.armour / TANK_ARMOUR) * 6)
    rect(p, tank.x - 3, tank.y - 7, 7, 1, look.frame)
    rect(p, tank.x - 3, tank.y - 7, bar + 1, 1, tank.armour > 40 ? look.green : look.p1)
  })
  if (g.shell !== undefined) dot(p, g.shell.x, g.shell.y, look.strong)
  if (g.blast !== undefined) disc(p, g.blast.x, g.blast.y, blastOf(g.w), tone.blast)
  blit(c, p, 0, 1)
  const tank = g.tanks[s.turn]
  const wind = g.wind === 0 ? "calm" : `${g.wind < 0 ? "←" : "→"} ${Math.abs(g.wind)}`
  const said = ` ${who(s, s.turn)}: angle ${Math.round(tank.angle)}° · power ${Math.round(tank.power)} · wind ${wind} `
  write(c, Math.max(0, Math.floor((s.w - said.length) / 2)), 1, said, look.strong, look.frame, true)
  const [leftName, rightName] = namesOf(s.mode)
  write(c, 1, 2, `${leftName} ${g.tanks[0].armour}`, look.p1, undefined, true)
  const right = `${rightName} ${g.tanks[1].armour}`
  write(c, s.w - right.length - 1, 2, right, look.p2, undefined, true)
}

// ---------- A match ----------

const arenaOf = (s: State): [number, number] => [s.w, Math.max(2, (s.h - 2) * 2)]
const tooSmall = (s: State) => s.w < MIN_COLUMNS || s.h < MIN_ROWS
const other = (side: Side): Side => (side === 0 ? 1 : 0)
const isBotTurn = (s: State) => s.mode === "bot" && s.turn === 1
const who = (s: State, side: Side) => namesOf(s.mode)[side]
const winWord = (s: State, side: Side) => (s.mode === "bot" && side === 0 ? "win" : "wins")
const takeWord = (s: State, side: Side) => (s.mode === "bot" && side === 0 ? "take" : "takes")
const isDarkLook = (look: Palette) => look.ground === DARK.ground

// A pause that shows what happened; then `then` shoots, starting a fresh
// turn unless it is the same turn going on.
function pause(s: State, note: string, then: Side | -1, ms = BETWEEN_MS, fresh = true): void {
  s.phase = "between"
  s.note = note
  s.until = s.t + ms
  s.then = then
  s.fresh = fresh
}

function finish(s: State, winner: Side | undefined, note: string): void {
  if (winner !== undefined) s.wins[winner]++
  pause(s, `${note} · r rematch`, -1, 0)
  s.phase = "over"
}

// The game's own start of a turn.
function beginTurn(s: State): void {
  if (s.game === "darts" && s.darts) dartsBegin(s, s.darts)
  if (s.game === "cuppong" && s.cups) cupsBegin(s.cups)
  if (s.game === "archery" && s.archery) archeryBegin(s.archery)
  if (s.game === "minigolf" && s.golf) golfBegin(s.golf)
  if (s.game === "bowling" && s.bowling) bowlingBegin(s.bowling)
  if (s.game === "knockout" && s.knockout) knockoutBegin(s.knockout)
  if (s.game === "tanks" && s.tanks) tanksBegin(s, s.tanks)
}

// The same turn goes on after its pause: the next ball, arrow or putt.
function againTurn(s: State): void {
  if (s.game === "cuppong" && s.cups) cupsAgain(s.cups)
  if (s.game === "archery" && s.archery) s.archery.drawn = -1
  if (s.game === "minigolf" && s.golf) s.golf.plan = undefined
  if (s.game === "bowling" && s.bowling) s.bowling.plan = undefined
}

function handTo(s: State, side: Side, fresh: boolean): void {
  s.turn = side
  s.phase = "aim"
  s.note = ""
  s.botAt = s.t + BOT_THINK
  if (fresh) beginTurn(s)
  else againTurn(s)
}

// A new match of the game: the left side shoots first.
function startMatch(s: State): void {
  const rnd = random(s)
  s.paused = false
  s.phase = "ready"
  s.turn = 0
  s.note = ""
  s.then = 0
  s.fresh = true
  s.darts = s.game === "darts" ? newDarts(s.darts?.rule ?? "501", 0) : undefined
  s.cups = s.game === "cuppong" ? newCups() : undefined
  s.archery = s.game === "archery" ? newArchery(rnd) : undefined
  s.golf = s.game === "minigolf" ? newGolf() : undefined
  s.bowling = s.game === "bowling" ? newBowling() : undefined
  s.knockout = s.game === "knockout" ? newKnockout() : undefined
  const [pw, ph] = arenaOf(s)
  s.tanks = s.game === "tanks" ? newTanks(pw, ph, rnd) : undefined
}

// The bot's go, when its moment has come; whether anything changed.
function botActs(s: State): boolean {
  if (s.game === "darts" && s.darts) return dartsBotTurn(s, s.darts)
  if (s.game === "cuppong" && s.cups) return cupsBotTurn(s, s.cups)
  if (s.game === "archery" && s.archery) return archeryBotTurn(s, s.archery)
  if (s.game === "minigolf" && s.golf) return golfBotTurn(s, s.golf)
  if (s.game === "bowling" && s.bowling) return bowlingBotTurn(s, s.bowling)
  if (s.game === "knockout" && s.knockout) return knockoutBotTurn(s, s.knockout)
  if (s.game === "tanks" && s.tanks) return tanksBotTurn(s, s.tanks)
  return false
}

function fly(s: State, ms: number): boolean {
  if (s.game === "cuppong" && s.cups) return cupsFly(s, s.cups, ms)
  if (s.game === "archery" && s.archery) return archeryFly(s, s.archery)
  if (s.game === "minigolf" && s.golf) return golfFly(s, s.golf, ms)
  if (s.game === "bowling" && s.bowling) return bowlingFly(s, s.bowling, ms)
  if (s.game === "knockout" && s.knockout) return knockoutFly(s, s.knockout, ms)
  if (s.game === "tanks" && s.tanks) return tanksFly(s, s.tanks, ms)
  return false
}

// Whether the aim on screen moves by itself: a wobbling sight, a meter, a
// swinging arrow, a turning sweeper.
function aimMoves(s: State): boolean {
  if (s.game === "darts" || s.game === "bowling") return true
  if (s.game === "cuppong") return (s.cups?.meter ?? -1) >= 0
  if (s.game === "archery") return (s.archery?.drawn ?? -1) >= 0 || isBotTurn(s)
  if (s.game === "minigolf") return (HOLES[s.golf?.hole ?? 0]?.sweepers.length ?? 0) + (HOLES[s.golf?.hole ?? 0]?.shuttles.length ?? 0) > 0 || isBotTurn(s)
  return isBotTurn(s)
}

// One tick of the game's clock, without a surface, for the tests too.
export function step(s: State, ms: number): boolean {
  if (s.paused || tooSmall(s)) return false
  if (s.phase === "between") {
    s.t += ms
    if (s.t < s.until) return false
    if (s.then === -1) {
      s.phase = "over"
      return true
    }
    handTo(s, s.then, s.fresh)
    return true
  }
  if (s.phase === "fly") {
    s.t += ms
    return fly(s, ms)
  }
  if (s.phase !== "aim") return false
  s.t += ms
  if (isBotTurn(s) && s.t >= s.botAt) return botActs(s) || aimMoves(s)
  return aimMoves(s)
}

// ---------- Drawing ----------

const NAMES: Record<GameId, string> = { darts: "Darts", cuppong: "Cup pong", archery: "Archery", minigolf: "Mini golf", bowling: "Bowling", knockout: "Knockout", tanks: "Tanks" }

const RULES: Record<GameId, string> = {
  darts: `first to ${DARTS_LEGS} legs`,
  cuppong: "sink all six",
  archery: `${ARCHERY_ENDS.length} ends, most points`,
  minigolf: `${HOLES.length} holes, fewest strokes`,
  bowling: `${BOWLING_FRAMES} frames, most pins`,
  knockout: `first to ${KNOCKOUT_GAMES} games`,
  tanks: `first to ${TANK_GAMES} games`,
}

const KEYS: Record<GameId, string> = {
  darts: "WASD or arrows aim · space or Enter throws · m 501 or clock",
  cuppong: "←→ side · ↑↓ arc · space starts the meter, again throws",
  archery: "arrows aim · space draws, again looses · aim off for the wind",
  minigolf: "←→ aim · ↑↓ power · space putts · or point and click",
  bowling: "↑↓ spot · ←→ hook · space rolls on the swinging arrow",
  knockout: "←→ turn · ↑↓ strength · space sets each puck",
  tanks: "←→ angle · ↑↓ power · space fires",
}

function hintOf(s: State): string {
  const tail = `1 vs bot · 2 two players · r rematch`
  return `${KEYS[s.game]} · ${tail}`
}

function status(s: State): string[] {
  const [left, right] = namesOf(s.mode)
  const score = scoreOf(s)
  const wins = s.wins[0] + s.wins[1] > 0 ? `  matches ${s.wins[0]}–${s.wins[1]}` : ""
  return [`${left} ${score[0]} – ${score[1]} ${right}  ${RULES[s.game]}${wins}`, `${left} ${score[0]} – ${score[1]} ${right}  ${RULES[s.game]}`, `${score[0]} – ${score[1]}`]
}

// The match score the top row shows, as each game keeps it.
function scoreOf(s: State): [string, string] {
  if (s.darts) return s.darts.rule === "501" ? [`${s.darts.left[0]} (${s.darts.legs[0]})`, `(${s.darts.legs[1]}) ${s.darts.left[1]}`] : [`${s.darts.legs[0]}`, `${s.darts.legs[1]}`]
  if (s.cups) return [`${s.cups.racks[1].filter(cup => !cup).length}`, `${s.cups.racks[0].filter(cup => !cup).length}`]
  if (s.archery) return [String(total(s.archery.scores[0])), String(total(s.archery.scores[1]))]
  if (s.golf) return [String(total(s.golf.cards[0])), String(total(s.golf.cards[1]))]
  if (s.bowling) return [String(bowlingScore(s.bowling.rolls[0]).filter(v => v !== undefined).pop() ?? 0), String(bowlingScore(s.bowling.rolls[1]).filter(v => v !== undefined).pop() ?? 0)]
  if (s.knockout) return [String(s.knockout.games[0]), String(s.knockout.games[1])]
  if (s.tanks) return [String(s.tanks.games[0]), String(s.tanks.games[1])]
  return ["0", "0"]
}

function draw(surface: Surface, s: State, dark: boolean): RenderElement {
  const look = dark ? DARK : LIGHT
  const c = canvas(s.w, s.h, look.ground)
  if (tooSmall(s)) {
    smallNote("Make the pane a little bigger to play.", s.w, s.h).forEach((text, y) => write(c, 0, y, text, look.ink))
    return render(surface, c, look.ground)
  }
  frameRows(c, look, NAMES[s.game], status(s), hintOf(s))
  if (s.darts) drawDarts(c, s, s.darts, look)
  if (s.cups) drawCups(c, s, s.cups, look)
  if (s.archery) drawArchery(c, s, s.archery, look)
  if (s.golf) drawGolf(c, s, s.golf, look)
  if (s.bowling) drawBowling(c, s, s.bowling, look)
  if (s.knockout) drawKnockout(c, s, s.knockout, look)
  if (s.tanks) drawTanks(c, s, s.tanks, look)
  const middle = 1 + Math.floor((s.h - 2) / 2)
  if (s.paused) banner(c, middle, "paused · p resumes", look)
  else if (s.phase === "ready") banner(c, middle, `${NAMES[s.game]} · ${RULES[s.game]} · a key starts`, look)
  else if (s.phase === "over") banner(c, middle, s.note, look)
  else if (s.phase === "between") banner(c, 3, s.note, look)
  else if (s.phase === "aim" && isBotTurn(s)) banner(c, 3, "the bot lines up", look)
  return render(surface, c, look.ground)
}

// ---------- The clock ----------

function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.paused || tooSmall(s)) return 0
  if (s.phase === "fly" || s.phase === "between") return TICK
  if (s.phase === "aim") return aimMoves(s) || isBotTurn(s) ? TICK : 0
  return 0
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
  if (!surface.isWindowFocused) return false
  return step(s, TICK)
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

// A key: 1 and 2 pick the match, r a rematch, p a pause, m darts' rule;
// else the shot of whoever's turn it is.
export function onKey(s: State, e: ClientKeyEvent): boolean {
  if (tooSmall(s)) return false
  const key = e.key
  if (key === "1" || key === "2") {
    s.mode = key === "1" ? "bot" : "duo"
    startMatch(s)
    return true
  }
  if (key === "r") {
    startMatch(s)
    return true
  }
  if (key === "m" && s.game === "darts") {
    s.darts = newDarts(s.darts?.rule === "501" ? "clock" : "501", 0)
    startMatch(s)
    return true
  }
  if (key === "p") {
    if (s.phase === "ready" || s.phase === "over") return false
    s.paused = !s.paused
    return true
  }
  if (s.paused || s.phase === "over") return false
  if (s.phase === "ready") {
    if (sideOfKey(key) === undefined) return false
    handTo(s, 0, true)
    return true
  }
  if (s.phase !== "aim" || isBotTurn(s)) return false
  if (s.game === "darts" && s.darts) return dartsKey(s, s.darts, key)
  if (s.game === "cuppong" && s.cups) return cupsKey(s, s.cups, key)
  if (s.game === "archery" && s.archery) return archeryKey(s, s.archery, key)
  if (s.game === "minigolf" && s.golf) return golfKey(s, s.golf, key)
  if (s.game === "bowling" && s.bowling) return bowlingKey(s, s.bowling, key)
  if (s.game === "knockout" && s.knockout) return knockoutKey(s, s.knockout, key)
  if (s.game === "tanks" && s.tanks) return tanksKey(s, s.tanks, key)
  return false
}

function onPointer(s: State, e: ClientPointerEvent): boolean {
  if (tooSmall(s) || s.paused) return false
  if (s.phase === "ready" && e.type === "down") {
    handTo(s, 0, true)
    return true
  }
  if (s.game === "minigolf" && s.golf) return golfPointer(s, s.golf, e)
  return false
}

// ---------- The module ----------

type Asked = { game: GameId; ask: number; seed: number | undefined; dark: boolean }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { game?: unknown; ask?: unknown; seed?: unknown; dark?: unknown }) : {}
  const game = GAMES.find(each => each === p.game) ?? "darts"
  return { game, ask: typeof p.ask === "number" ? p.ask : 0, seed: typeof p.seed === "number" ? p.seed : undefined, dark: typeof p.dark === "boolean" ? p.dark : true }
}

export function newState(game: GameId, w: number, h: number, seed: number, mode: Mode = "bot"): State {
  const s: State = { game, ask: 0, seed, w, h, mode, paused: false, phase: "ready", turn: 0, t: 0, until: 0, then: 0, fresh: true, note: "", botAt: 0, wins: [0, 0], n: 0 }
  startMatch(s)
  return s
}

const Party: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface, MOST)
  let s = surface.state
  if (s === undefined) {
    s = newState(asked.game, w, h, asked.seed ?? freshSeed())
    s.ask = asked.ask
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.onPointer(e => act(surface, st => onPointer(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || asked.game !== s.game || w !== s.w || h !== s.h) {
    // Play pressed again, another game, or a new size: drawn now.
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    const isNew = asked.ask !== next.ask || asked.game !== next.game
    next.ask = asked.ask
    next.game = asked.game
    next.w = w
    next.h = h
    if (isNew) startMatch(next)
    else if (next.tanks !== undefined) {
      // The hills are drawn to the pane: a new size lays new ones, the games kept.
      const [pw, ph] = arenaOf(next)
      next.tanks = newTanks(pw, ph, random(next), next.tanks.games)
      if (next.phase === "fly") next.phase = "aim"
    }
    next.n++
    s = next
    surface.setState(s)
  }
  sync(surface, s)
  return draw(surface, s, asked.dark)
}

export default Party
export type { GameId as PartyGame, State as PartyState }
