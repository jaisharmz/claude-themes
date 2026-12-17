import type { ClientKeyEvent, ClientModule, ClientSurface, JsonValue, RenderElement } from "claude-code"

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

// Duels: seven arena games for two people on one keyboard, or one person
// against a bot (src/themes/party.ts plays air hockey by itself).
//
// The left player has WASD and space, the right one the arrows and Enter;
// against the bot the person plays the left side with either set. 1 is a
// match against the bot, 2 a match for two, r a rematch, p a pause.
//
// A key gives no word when it is let go, and the keyboard repeats only the
// last key held, so two people cannot both hold keys at once. Every control
// is a tap whose effect lasts: a mallet or a wrestler glides on after a
// nudge, a paddle slides to where the taps sent it, a snake keeps its
// heading, a car keeps its heading and its speed notch.
//
// Drawn in text cells: a top row (the game, the score, the first-to-N), the
// arena in half-cell pixels, and a hint row of keys. The clock runs only
// while something moves.

type GameId = "hockey" | "sumo" | "pingpong" | "snakes" | "racing" | "reaction" | "maths"
const GAMES: readonly GameId[] = ["hockey", "sumo", "pingpong", "snakes", "racing", "reaction", "maths"]

type Phase = "ready" | "play" | "point" | "over"

type State = {
  game: GameId
  ask: number
  seed: number
  w: number
  h: number
  mode: Mode
  paused: boolean
  phase: Phase
  score: [number, number]
  // The game's own clock: milliseconds of play, so a test can replay it.
  t: number
  // When a point's pause ends, on that clock.
  until: number
  // What the banner says over a point's pause or the match's end.
  note: string
  // When the bot may press its next key.
  botNext: number
  // Who receives the next serve or face-off: the side that lost the point.
  serve: Side
  hockey?: Hockey
  sumo?: Sumo
  pong?: Pong
  snakes?: Snakes
  racing?: Racing
  reaction?: Reaction
  maths?: Maths
  // Counts redraws, so every setState hands over a new object.
  n: number
}

type Surface = ClientSurface<State>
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

// ---------- Rules shared by the games ----------

const MIN_COLUMNS = 40
const MIN_ROWS = 14
const MOST: [number, number] = [120, 40]
const TICK = 40
// The reaction duel measures milliseconds, so it ticks finer.
const REACTION_TICK = 20
const POINT_MS = 1300

const NAMES: Record<GameId, string> = {
  hockey: "Air hockey",
  sumo: "Sumo",
  pingpong: "Ping pong",
  snakes: "Snake duel",
  racing: "Racing duel",
  reaction: "Reaction duel",
  maths: "Maths duel",
}

// Points (goals, bouts, rounds, races, answers) to win the match.
export const FIRST_TO: Record<GameId, number> = { hockey: 7, sumo: 3, pingpong: 7, snakes: 3, racing: 2, reaction: 5, maths: 10 }

const WHAT: Record<GameId, string> = { hockey: "goals", sumo: "bouts", pingpong: "points", snakes: "rounds", racing: "races", reaction: "rounds", maths: "answers" }

type HintPair = { bot: string; duo: string }
const HINTS: Record<GameId, HintPair> = {
  hockey: { bot: "WASD or arrows nudge your mallet · 2 two players · r rematch · p pause", duo: "left WASD · right arrows · taps nudge the mallets · 1 vs bot · r rematch · p" },
  sumo: { bot: "WASD or arrows push · space or Enter charges · 2 two players · r · p", duo: "left WASD, space charges · right arrows, Enter · 1 vs bot · r · p" },
  pingpong: { bot: "W S or ↑ ↓ move your paddle · 2 two players · r rematch · p pause", duo: "left W S · right ↑ ↓ · 1 vs bot · r rematch · p pause" },
  snakes: { bot: "WASD or arrows turn · 2 two players · r rematch · p pause", duo: "left WASD · right arrows · 1 vs bot · r rematch · p pause" },
  racing: { bot: "W S or ↑ ↓ speed · A D or ← → steer · 2 two players · r · p", duo: "left W S speed, A D steer · right arrows · 1 vs bot · r · p" },
  reaction: { bot: "space or Enter on green, not before · 2 two players · r rematch", duo: "left space · right Enter · on green, not before · 1 vs bot · r" },
  maths: { bot: "WASD or arrows pick the answer · 2 two players · r rematch · p", duo: "left WASD · right arrows · pick the answer · 1 vs bot · r · p" },
}

type Body = { x: number; y: number; vx: number; vy: number }
type Cell = [number, number]

const body = (x: number, y: number): Body => ({ x, y, vx: 0, vy: 0 })
const other = (side: Side): Side => (side === 0 ? 1 : 0)
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

// A tap's push: velocity added in its direction, the speed kept under `most`.
function nudge(b: Body, dir: readonly [number, number], amount: number, most: number): void {
  b.vx += dir[0] * amount
  b.vy += dir[1] * amount
  const speed = Math.hypot(b.vx, b.vy)
  if (speed > most) {
    b.vx *= most / speed
    b.vy *= most / speed
  }
}

// Friction for `dt` seconds, given what is left of a speed after one tick.
const drag = (b: Body, perTick: number, dt: number) => {
  const keep = Math.pow(perTick, dt / (TICK / 1000))
  b.vx *= keep
  b.vy *= keep
}

// A key from the right player's set, for a direction.
function arrowOf(dir: readonly [number, number]): string {
  if (dir[0] < 0) return "left"
  if (dir[0] > 0) return "right"
  return dir[1] < 0 ? "up" : "down"
}

// The arrow toward (dx, dy): its axis picked with odds by how far there is to
// go along each, so a run of presses moves diagonally too.
function arrowToward(dx: number, dy: number, rnd: () => number): string {
  const ax = Math.abs(dx)
  const ay = Math.abs(dy)
  return rnd() * (ax + ay) < ax ? (dx < 0 ? "left" : "right") : dy < 0 ? "up" : "down"
}

// ---------- Air hockey ----------

// The rink fills the arena, pixels square, a rail round it with a goal mouth
// open in each end. A mallet stays in its own half; a tap nudges it and it
// glides to a stop. The puck slides almost freely, off the rails and the
// mallets, faster off a moving mallet, and one left lying in a half slides
// over to the other.
export type Hockey = { w: number; h: number; puck: Body; mallets: [Body, Body]; mouth: number; puckR: number; malletR: number; still: number; aim: number; lean: number }

export function newHockey(w: number, h: number, serve: Side = 0): Hockey {
  const puckR = clamp(h * 0.035, 1.2, 2.4)
  const malletR = clamp(h * 0.065, 2, 4)
  return {
    w,
    h,
    puck: body(w / 2 + (serve === 0 ? -1 : 1) * w * 0.16, h / 2),
    mallets: [body(w * 0.1, h / 2), body(w * 0.9, h / 2)],
    mouth: clamp(h * 0.2, 4, h / 2 - 2),
    puckR,
    malletR,
    still: 0,
    aim: h / 2,
    lean: 0,
  }
}

// A puck left lying in one half this long slides over to the other, so a
// player cannot sit on it and a lost puck comes back into play.
export const HOLD_MS = 5000

const malletMost = (g: Hockey) => g.w * 0.95
const puckMost = (g: Hockey) => g.w * 2.2

export function hockeyNudge(g: Hockey, side: Side, dir: readonly [number, number]): void {
  nudge(g.mallets[side], dir, malletMost(g) * 0.35, malletMost(g))
}

// The puck off a mallet, as off a wall that moves.
function strike(puck: Body, mallet: Body, reach: number): void {
  const dx = puck.x - mallet.x
  const dy = puck.y - mallet.y
  const d = Math.hypot(dx, dy)
  if (d >= reach || d === 0) return
  const nx = dx / d
  const ny = dy / d
  puck.x = mallet.x + nx * reach
  puck.y = mallet.y + ny * reach
  const along = (puck.vx - mallet.vx) * nx + (puck.vy - mallet.vy) * ny
  if (along < 0) {
    puck.vx -= 1.9 * along * nx
    puck.vy -= 1.9 * along * ny
  }
}

// Whether the puck's centre is level with the goal mouth.
export const inMouth = (g: Hockey) => Math.abs(g.puck.y - g.h / 2) < g.mouth - g.puckR * 0.5

// One step of `dt` seconds; the side that scored, if the puck went in. The
// left goal is the left player's to defend, so a puck in it scores for the
// right player (1), and one in the right goal for the left player (0).
export function hockeyStep(g: Hockey, dt: number): Side | undefined {
  const steps = 4
  const part = dt / steps
  const left = 1
  const right = g.w - 1
  const top = 1
  const bottom = g.h - 1
  const mid = g.w / 2
  const p = g.puck
  for (let step = 0; step < steps; step++) {
    g.mallets.forEach((m, side) => {
      m.x += m.vx * part
      m.y += m.vy * part
      const low = side === 0 ? left + g.malletR : mid + g.malletR
      const high = side === 0 ? mid - g.malletR : right - g.malletR
      if (m.x < low) {
        m.x = low
        m.vx = Math.max(0, m.vx)
      }
      if (m.x > high) {
        m.x = high
        m.vx = Math.min(0, m.vx)
      }
      if (m.y < top + g.malletR) {
        m.y = top + g.malletR
        m.vy = Math.max(0, m.vy)
      }
      if (m.y > bottom - g.malletR) {
        m.y = bottom - g.malletR
        m.vy = Math.min(0, m.vy)
      }
    })
    p.x += p.vx * part
    p.y += p.vy * part
    for (const m of g.mallets) strike(p, m, g.puckR + g.malletR)
    const speed = Math.hypot(p.vx, p.vy)
    if (speed > puckMost(g)) {
      p.vx *= puckMost(g) / speed
      p.vy *= puckMost(g) / speed
    }
    if (p.y < top + g.puckR) {
      p.y = top + g.puckR
      p.vy = Math.abs(p.vy) * 0.9
    }
    if (p.y > bottom - g.puckR) {
      p.y = bottom - g.puckR
      p.vy = -Math.abs(p.vy) * 0.9
    }
    if (p.x < left + g.puckR) {
      if (!inMouth(g)) {
        p.x = left + g.puckR
        p.vx = Math.abs(p.vx) * 0.9
      } else if (p.x < left - g.puckR) return 1
    }
    if (p.x > right - g.puckR) {
      if (!inMouth(g)) {
        p.x = right - g.puckR
        p.vx = -Math.abs(p.vx) * 0.9
      } else if (p.x > right + g.puckR) return 0
    }
  }
  for (const m of g.mallets) drag(m, 0.84, dt)
  drag(p, 0.993, dt)
  g.still = Math.hypot(p.vx, p.vy) < g.w * 0.08 ? g.still + dt * 1000 : 0
  if (g.still >= HOLD_MS) {
    p.vx = (p.x < g.w / 2 ? 1 : -1) * g.w * 0.45
    g.still = 0
  }
  return undefined
}

// Where the bot means to send the puck, as a height on the left end: at
// the goal, or at the goal's mirror image past a side rail, for a bank shot.
function pickAim(g: Hockey, rnd: () => number): number {
  const roll = rnd()
  if (roll < 0.5) return g.h / 2 + (rnd() - 0.5) * g.mouth * 1.2
  return roll < 0.75 ? 2 - g.h / 2 : 2 * (g.h - 1) - g.h / 2
}

// The bot's mallet. With the puck in its half it gets round behind the puck,
// on the line from its aim through the puck, and drives through it; else it
// waits on guard in front of its goal, level with the puck, and picks its
// next aim.
export function hockeyBot(g: Hockey, rnd: () => number): string | undefined {
  const m = g.mallets[1]
  const p = g.puck
  const reach = g.malletR + g.puckR
  // On guard a little off the puck's line, so a puck that hits the mallet
  // comes off it at an angle.
  let tx = g.w * 0.86
  let ty = g.h / 2 + (p.y - g.h / 2) * 0.6 + g.lean
  const isMine = p.x > g.w / 2 - g.puckR
  const isComing = p.vx > g.w * 0.6 && p.x < m.x - reach
  if (!isMine || isComing) {
    if (rnd() < 0.06) {
      g.aim = pickAim(g, rnd)
      g.lean = (rnd() - 0.5) * reach * 1.4
    }
  } else {
    const ax = -p.x
    const ay = g.aim - p.y
    const length = Math.hypot(ax, ay) || 1
    const ux = ax / length
    const uy = ay / length
    // Along the aim from the puck: below zero is behind it, where a strike starts.
    const along = (m.x - p.x) * ux + (m.y - p.y) * uy
    const sx = p.x - ux * (reach + 2)
    const sy = p.y - uy * (reach + 2)
    if (along < -reach * 0.5 && Math.hypot(m.x - sx, m.y - sy) < reach) {
      tx = p.x + ux * 4
      ty = p.y + uy * 4
    } else if (along > -reach * 0.5) {
      // In front of the puck or beside it: round it, on the side it is on.
      tx = p.x + reach * 1.4
      ty = p.y + (m.y < p.y ? -1 : 1) * reach * 1.6
    } else {
      tx = sx
      ty = sy
    }
  }
  tx = clamp(tx, g.w / 2 + g.malletR, g.w - 1 - g.malletR)
  ty = clamp(ty, 1 + g.malletR, g.h - 1 - g.malletR)
  const dx = tx - m.x
  const dy = ty - m.y
  if (Math.abs(dx) < 1.2 && Math.abs(dy) < 1.2) return undefined
  // Already gliding there fast enough: no press.
  const towards = (m.vx * dx + m.vy * dy) / Math.max(0.01, Math.hypot(dx, dy))
  if (towards > Math.hypot(dx, dy) * 4) return undefined
  return arrowToward(dx, dy, rnd)
}

// ---------- Sumo ----------

// A round ring of clay; two wrestlers start apart. A tap pushes your wrestler
// that way and it slides to a stop; space or Enter charges at the other one,
// then needs a moment before the next charge. Out of the ring loses the bout.
export type Sumo = { cx: number; cy: number; ring: number; radius: number; wrestlers: [Body, Body]; cool: [number, number] }

export const CHARGE_MS = 1800

export function newSumo(w: number, h: number): Sumo {
  const ring = Math.max(6, Math.min(h / 2 - 2, w / 2 - 3))
  const cx = w / 2
  const cy = h / 2
  return { cx, cy, ring, radius: ring * 0.19, wrestlers: [body(cx - ring * 0.45, cy), body(cx + ring * 0.45, cy)], cool: [0, 0] }
}

const sumoMost = (g: Sumo) => g.ring * 2.4

export function sumoNudge(g: Sumo, side: Side, dir: readonly [number, number]): void {
  nudge(g.wrestlers[side], dir, sumoMost(g) * 0.3, sumoMost(g))
}

// A charge at the other wrestler, when the last one has worn off.
export function sumoCharge(g: Sumo, side: Side, t: number): boolean {
  if (t < g.cool[side]) return false
  const me = g.wrestlers[side]
  const foe = g.wrestlers[other(side)]
  const d = Math.hypot(foe.x - me.x, foe.y - me.y) || 1
  me.vx += ((foe.x - me.x) / d) * sumoMost(g) * 0.9
  me.vy += ((foe.y - me.y) / d) * sumoMost(g) * 0.9
  g.cool[side] = t + CHARGE_MS
  return true
}

export function sumoStep(g: Sumo, dt: number): void {
  const steps = 3
  const part = dt / steps
  const [a, b] = g.wrestlers
  for (let step = 0; step < steps; step++) {
    for (const w of g.wrestlers) {
      w.x += w.vx * part
      w.y += w.vy * part
    }
    const dx = b.x - a.x
    const dy = b.y - a.y
    const d = Math.hypot(dx, dy)
    const reach = g.radius * 2
    if (d < reach && d > 0) {
      const nx = dx / d
      const ny = dy / d
      const overlap = (reach - d) / 2
      a.x -= nx * overlap
      a.y -= ny * overlap
      b.x += nx * overlap
      b.y += ny * overlap
      const va = a.vx * nx + a.vy * ny
      const vb = b.vx * nx + b.vy * ny
      if (va - vb > 0) {
        // Equal weights: the closing speed shared out, a little lost.
        const mean = (va + vb) / 2
        const half = (0.6 * (va - vb)) / 2
        a.vx += (mean - half - va) * nx
        a.vy += (mean - half - va) * ny
        b.vx += (mean + half - vb) * nx
        b.vy += (mean + half - vb) * ny
      }
    }
  }
  for (const w of g.wrestlers) drag(w, 0.82, dt)
}

// Which wrestlers are out: a centre past the ring's edge.
export function sumoOut(g: Sumo): [boolean, boolean] {
  const out = (w: Body) => Math.hypot(w.x - g.cx, w.y - g.cy) > g.ring
  return [out(g.wrestlers[0]), out(g.wrestlers[1])]
}

// The bot's wrestler: into the other one, charging when close; with its back
// to the edge it works round toward the middle as it pushes.
export function sumoBot(g: Sumo, t: number, rnd: () => number): string | undefined {
  const me = g.wrestlers[1]
  const foe = g.wrestlers[0]
  const mine = Math.hypot(me.x - g.cx, me.y - g.cy)
  const apart = Math.hypot(foe.x - me.x, foe.y - me.y)
  if (t >= g.cool[1] && apart < g.radius * 3.2 && rnd() < 0.9) return "return"
  if (mine > g.ring * 0.7 && rnd() < 0.5) return arrowToward(g.cx - me.x, g.cy - me.y, rnd)
  return arrowToward(foe.x - me.x, foe.y - me.y, rnd)
}

// ---------- Ping pong ----------

// A table across the arena, a paddle at each end. A tap sends your paddle a
// step up or down and it slides there. The ball comes off the paddle at an
// angle by where it hit, a little faster every time.
export type Pong = { w: number; h: number; ball: Body; paddles: [number, number]; targets: [number, number]; size: number; miss: number }

export function newPong(w: number, h: number, serve: Side, rnd: () => number): Pong {
  const size = clamp(Math.round(h * 0.24), 4, 12)
  const angle = (rnd() - 0.5) * 0.9
  const speed = w * 0.45
  const dir = serve === 0 ? -1 : 1
  return { w, h, ball: { x: w / 2, y: h / 2, vx: dir * Math.cos(angle) * speed, vy: Math.sin(angle) * speed }, paddles: [h / 2, h / 2], targets: [h / 2, h / 2], size, miss: 0 }
}

// Where each paddle's face is: the x the ball turns at.
const faceOf = (g: Pong, side: Side) => (side === 0 ? 3 : g.w - 3)
const pongStepSize = (g: Pong) => Math.max(2, Math.round(g.size * 0.6))

export function pongMove(g: Pong, side: Side, dy: number): void {
  const half = g.size / 2
  g.targets[side] = clamp(g.targets[side] + dy * pongStepSize(g), 1 + half, g.h - 1 - half)
}

// One step; the side that won the point, if the ball got past a paddle.
export function pongStep(g: Pong, dt: number): Side | undefined {
  const glide = g.h * 2.2 * dt
  for (const side of [0, 1] as const) {
    const gap = g.targets[side] - g.paddles[side]
    g.paddles[side] += clamp(gap, -glide, glide)
  }
  const steps = 4
  const part = dt / steps
  const b = g.ball
  for (let step = 0; step < steps; step++) {
    const was = b.x
    b.x += b.vx * part
    b.y += b.vy * part
    if (b.y < 2) {
      b.y = 2
      b.vy = Math.abs(b.vy)
    }
    if (b.y > g.h - 2) {
      b.y = g.h - 2
      b.vy = -Math.abs(b.vy)
    }
    for (const side of [0, 1] as const) {
      const face = faceOf(g, side)
      const crossed = side === 0 ? b.vx < 0 && was - 1 >= face && b.x - 1 < face : b.vx > 0 && was + 1 <= face && b.x + 1 > face
      if (!crossed) continue
      const rel = (b.y - g.paddles[side]) / (g.size / 2 + 1)
      if (Math.abs(rel) > 1) continue
      const angle = rel * 0.95
      const speed = Math.min(g.w * 1.3, Math.hypot(b.vx, b.vy) * 1.07)
      b.vx = (side === 0 ? 1 : -1) * Math.cos(angle) * speed
      b.vy = Math.sin(angle) * speed
      b.x = side === 0 ? face + 1 : face - 1
    }
    if (b.x < -1) return 1
    if (b.x > g.w + 1) return 0
  }
  return undefined
}

// Where the ball meets the right paddle's face, its bounces off the rails
// unfolded; or the middle while it heads away.
export function pongLanding(g: Pong): number {
  const b = g.ball
  if (b.vx <= 0) return g.h / 2
  const time = (faceOf(g, 1) - 1 - b.x) / b.vx
  const low = 2
  const span = g.h - 4
  let k = (b.y + b.vy * time - low) % (2 * span)
  if (k < 0) k += 2 * span
  return low + (k > span ? 2 * span - k : k)
}

// The bot's paddle: toward where the ball will come, with an error drawn at
// each hit, once the ball is on its way; else back to the middle.
export function pongBot(g: Pong): string | undefined {
  const want = g.ball.vx > 0 && g.ball.x > g.w * 0.3 ? pongLanding(g) + g.miss : g.h / 2
  const gap = want - g.targets[1]
  if (Math.abs(gap) < pongStepSize(g) * 0.6) return undefined
  return gap < 0 ? "up" : "down"
}

// ---------- Snake duel ----------

// Two snakes in one walled yard, a square two pixels across to a cell. A tap
// turns your snake and it keeps going that way; fruit makes it longer. A
// snake that runs into a wall, itself or the other is out, and two heads
// meeting put both out.
export type Snake = { body: Cell[]; dir: Cell; queue: Cell[]; grow: number; dead: boolean }
export type Snakes = { cols: number; rows: number; snakes: [Snake, Snake]; food: Cell[]; every: number; clock: number }

const SNAKE_EVERY = 120
const FRUITS = 3

const cellKey = (cell: Cell) => cell[0] * 1000 + cell[1]
const isWall = (g: Snakes, [x, y]: Cell) => x <= 0 || y <= 0 || x >= g.cols - 1 || y >= g.rows - 1

export function newSnakes(w: number, h: number, rnd: () => number): Snakes {
  const cols = Math.max(12, Math.floor(w / 2))
  const rows = Math.max(8, Math.floor(h / 2))
  const top = Math.max(2, Math.round(rows / 3))
  const low = Math.min(rows - 3, Math.round((rows * 2) / 3))
  const left: Snake = { body: [[5, top], [4, top], [3, top], [2, top]], dir: [1, 0], queue: [], grow: 0, dead: false }
  const right: Snake = { body: [[cols - 6, low], [cols - 5, low], [cols - 4, low], [cols - 3, low]], dir: [-1, 0], queue: [], grow: 0, dead: false }
  const g: Snakes = { cols, rows, snakes: [left, right], food: [], every: SNAKE_EVERY, clock: 0 }
  for (let i = 0; i < FRUITS; i++) placeFruit(g, rnd)
  return g
}

function placeFruit(g: Snakes, rnd: () => number): void {
  const taken = new Set<number>([...g.snakes.flatMap(snake => snake.body.map(cellKey)), ...g.food.map(cellKey)])
  for (let tries = 0; tries < 400; tries++) {
    const cell: Cell = [1 + Math.floor(rnd() * (g.cols - 2)), 1 + Math.floor(rnd() * (g.rows - 2))]
    if (!isWall(g, cell) && !taken.has(cellKey(cell))) {
      g.food.push(cell)
      return
    }
  }
}

// A turn, queued for the next steps (two at most), never straight back.
export function snakeTurn(snake: Snake, dir: Cell): boolean {
  const last = snake.queue[snake.queue.length - 1] ?? snake.dir
  if ((dir[0] === -last[0] && dir[1] === -last[1]) || (dir[0] === last[0] && dir[1] === last[1]) || snake.queue.length >= 2) return false
  snake.queue.push(dir)
  return true
}

// One step of both snakes at once; which of them went out.
export function snakeStep(g: Snakes, rnd: () => number): [boolean, boolean] {
  for (const snake of g.snakes) if (!snake.dead) snake.dir = snake.queue.shift() ?? snake.dir
  const heads = g.snakes.map(snake => {
    const head = snake.body[0] ?? [0, 0]
    return [head[0] + snake.dir[0], head[1] + snake.dir[1]] as Cell
  }) as [Cell, Cell]
  // Every body cell, but a tail that moves out of the way this step.
  const taken = new Set<number>()
  for (const snake of g.snakes) snake.body.forEach((cell, i) => (i < snake.body.length - 1 || snake.grow > 0 || snake.dead ? taken.add(cellKey(cell)) : undefined))
  const dead: [boolean, boolean] = [false, false]
  for (const side of [0, 1] as const) {
    if (g.snakes[side].dead) continue
    const head = heads[side]
    if (isWall(g, head) || taken.has(cellKey(head))) dead[side] = true
  }
  const [a, b] = g.snakes
  const aHead = a.body[0] ?? [0, 0]
  const bHead = b.body[0] ?? [0, 0]
  const meet = cellKey(heads[0]) === cellKey(heads[1])
  const swap = cellKey(heads[0]) === cellKey(bHead) && cellKey(heads[1]) === cellKey(aHead)
  if (!a.dead && !b.dead && (meet || swap)) {
    dead[0] = true
    dead[1] = true
  }
  for (const side of [0, 1] as const) {
    const snake = g.snakes[side]
    if (snake.dead) continue
    if (dead[side]) {
      snake.dead = true
      continue
    }
    snake.body.unshift(heads[side])
    if (snake.grow > 0) snake.grow--
    else snake.body.pop()
    const eaten = g.food.findIndex(cell => cellKey(cell) === cellKey(heads[side]))
    if (eaten >= 0) {
      g.food.splice(eaten, 1)
      snake.grow += 2
      placeFruit(g, rnd)
    }
  }
  return dead
}

const STEPS: readonly Cell[] = [[1, 0], [-1, 0], [0, 1], [0, -1]]

// The bot's snake: the first step of the shortest way to a fruit, keeping
// clear of the cells the other head could take next; with no way, the step
// with the most room. Now and then, any safe step.
export function snakeBot(g: Snakes, rnd: () => number): string | undefined {
  const me = g.snakes[1]
  const foe = g.snakes[0]
  if (me.dead) return undefined
  const head = me.body[0] ?? [0, 0]
  const blocked = new Set<number>()
  for (const snake of g.snakes) snake.body.forEach((cell, i) => (i < snake.body.length - 1 ? blocked.add(cellKey(cell)) : undefined))
  const foeHead = foe.body[0] ?? [-9, -9]
  const near = new Set<number>(foe.dead ? [] : STEPS.map(([dx, dy]) => cellKey([foeHead[0] + dx, foeHead[1] + dy])))
  const free = (cell: Cell) => !isWall(g, cell) && !blocked.has(cellKey(cell))
  const options = STEPS.filter(([dx, dy]) => !(dx === -me.dir[0] && dy === -me.dir[1])).filter(([dx, dy]) => free([head[0] + dx, head[1] + dy]))
  if (options.length === 0) return undefined
  const safe = options.filter(([dx, dy]) => !near.has(cellKey([head[0] + dx, head[1] + dy])))
  const pool = safe.length > 0 ? safe : options
  const room = (start: Cell) => {
    const seen = new Set<number>([cellKey(start)])
    const queue: Cell[] = [start]
    while (queue.length > 0 && seen.size < 200) {
      const [x, y] = queue.shift() ?? [0, 0]
      for (const [dx, dy] of STEPS) {
        const next: Cell = [x + dx, y + dy]
        if (free(next) && !seen.has(cellKey(next))) {
          seen.add(cellKey(next))
          queue.push(next)
        }
      }
    }
    return seen.size
  }
  let pick: Cell | undefined
  if (rnd() < 0.05) pick = pool[Math.floor(rnd() * pool.length)]
  if (pick === undefined) {
    // Breadth first from each first step, to the nearest fruit.
    const fruit = new Set(g.food.map(cellKey))
    let best = Infinity
    for (const first of pool) {
      const start: Cell = [head[0] + first[0], head[1] + first[1]]
      if (room(start) < me.body.length) continue
      const seen = new Set<number>([cellKey(head), cellKey(start)])
      let frontier: Cell[] = [start]
      for (let depth = 0; depth < best && frontier.length > 0; depth++) {
        if (frontier.some(cell => fruit.has(cellKey(cell)))) {
          best = depth
          pick = first
          break
        }
        const next: Cell[] = []
        for (const [x, y] of frontier) {
          for (const [dx, dy] of STEPS) {
            const cell: Cell = [x + dx, y + dy]
            if (free(cell) && !seen.has(cellKey(cell))) {
              seen.add(cellKey(cell))
              next.push(cell)
            }
          }
        }
        frontier = next
      }
    }
  }
  if (pick === undefined) {
    let most = -1
    for (const first of pool) {
      const size = room([head[0] + first[0], head[1] + first[1]])
      if (size > most) {
        most = size
        pick = first
      }
    }
  }
  if (pick === undefined) return undefined
  const last = me.queue[me.queue.length - 1] ?? me.dir
  if (pick[0] === last[0] && pick[1] === last[1]) return undefined
  return arrowOf(pick)
}

// ---------- Racing duel ----------

// One looping road through grass, its own shape: a loop pinched at the top
// and swollen at one end. A car keeps its heading and its speed notch (0 to
// 4) until a tap changes them; grass holds it to a crawl. Four checkpoints
// round the loop make a lap, three laps a race.
export type Car = { x: number; y: number; heading: number; speed: number; notch: number; cp: number; laps: number }
export type Racing = { w: number; h: number; cars: [Car, Car] }

export const LAPS = 3
const TRACK_POINTS = 120
const CHECKPOINTS = [0, 30, 60, 90] as const
const TURN = Math.PI / 12
const NOTCHES = 4

type Track = { points: Cell[]; half: number; road: Uint8Array; length: number }
const tracks = new Map<string, Track>()

// The road's middle line, a closed curve in the arena's pixels.
function centreLine(w: number, h: number): Cell[] {
  const points: Cell[] = []
  for (let i = 0; i < TRACK_POINTS; i++) {
    const t = (i / TRACK_POINTS) * TAU
    const r = 1 + 0.2 * Math.cos(2 * t) + 0.08 * Math.sin(3 * t)
    points.push([w / 2 + w * 0.34 * r * Math.cos(t), h / 2 + h * 0.4 * r * Math.sin(t) * 0.92])
  }
  return points
}

function segmentGap(px: number, py: number, a: Cell, b: Cell): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const along = clamp(((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1)
  return Math.hypot(px - a[0] - dx * along, py - a[1] - dy * along)
}

export function trackOf(w: number, h: number): Track {
  const key = `${w}x${h}`
  const known = tracks.get(key)
  if (known !== undefined) return known
  const points = centreLine(w, h)
  const half = Math.max(3.2, h * 0.085)
  const road = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let near = Infinity
      for (let i = 0; i < points.length && near > half; i++) near = Math.min(near, segmentGap(x + 0.5, y + 0.5, points[i] ?? [0, 0], points[(i + 1) % points.length] ?? [0, 0]))
      if (near <= half) road[y * w + x] = 1
    }
  }
  let length = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i] ?? [0, 0]
    const b = points[(i + 1) % points.length] ?? [0, 0]
    length += Math.hypot(b[0] - a[0], b[1] - a[1])
  }
  const track = { points, half, road, length }
  tracks.set(key, track)
  return track
}

const onRoad = (track: Track, w: number, x: number, y: number) => track.road[Math.floor(y) * w + Math.floor(x)] === 1
const carMost = (track: Track) => track.length / 7

export function newRacing(w: number, h: number): Racing {
  const track = trackOf(w, h)
  const [x0, y0] = track.points[0] ?? [w / 2, h / 2]
  const [x1, y1] = track.points[1] ?? [w / 2, h / 2 + 1]
  const heading = Math.atan2(y1 - y0, x1 - x0)
  // Side by side on the start line, across the road.
  const across = track.half * 0.45
  const car = (side: number): Car => ({ x: x0 + Math.cos(heading + Math.PI / 2) * across * side, y: y0 + Math.sin(heading + Math.PI / 2) * across * side, heading, speed: 0, notch: 0, cp: 1, laps: 0 })
  return { w, h, cars: [car(-1), car(1)] }
}

// A tap: up and down move the speed notch, left and right turn a step.
export function racingKey(g: Racing, side: Side, dir: readonly [number, number]): boolean {
  const car = g.cars[side]
  if (dir[1] !== 0) {
    const notch = clamp(car.notch - dir[1], 0, NOTCHES)
    if (notch === car.notch) return false
    car.notch = notch
    return true
  }
  car.heading = wrapAngle(car.heading + dir[0] * TURN)
  return true
}

// One step; the side that finished its last lap first, if one did.
export function racingStep(g: Racing, dt: number): Side | undefined {
  const track = trackOf(g.w, g.h)
  const most = carMost(track)
  for (const car of g.cars) {
    let target = (car.notch / NOTCHES) * most
    if (!onRoad(track, g.w, car.x, car.y)) target = Math.min(target, most * 0.3)
    car.speed += (target - car.speed) * Math.min(1, dt * 2.5)
    car.x = clamp(car.x + Math.cos(car.heading) * car.speed * dt, 1, g.w - 2)
    car.y = clamp(car.y + Math.sin(car.heading) * car.speed * dt, 1, g.h - 2)
  }
  const [a, b] = g.cars
  const apart = Math.hypot(b.x - a.x, b.y - a.y)
  if (apart < 2.6 && apart > 0) {
    const push = (2.6 - apart) / 2
    const nx = (b.x - a.x) / apart
    const ny = (b.y - a.y) / apart
    a.x -= nx * push
    a.y -= ny * push
    b.x += nx * push
    b.y += ny * push
    a.speed *= 0.92
    b.speed *= 0.92
  }
  for (const side of [0, 1] as const) {
    const car = g.cars[side]
    const [px, py] = track.points[CHECKPOINTS[car.cp] ?? 0] ?? [0, 0]
    if (Math.hypot(car.x - px, car.y - py) > track.half * 1.6) continue
    if (car.cp === 0) car.laps++
    car.cp = (car.cp + 1) % CHECKPOINTS.length
    if (car.laps >= LAPS) return side
  }
  return undefined
}

// The bot's car: steered at a point a little way round the road from the
// nearest one, at notch 3, so a person at full speed on a good line wins.
export function racingBot(g: Racing, rnd: () => number): string | undefined {
  const track = trackOf(g.w, g.h)
  const car = g.cars[1]
  let nearest = 0
  let gap = Infinity
  track.points.forEach(([x, y], i) => {
    const d = Math.hypot(x - car.x, y - car.y)
    if (d < gap) {
      gap = d
      nearest = i
    }
  })
  const [tx, ty] = track.points[(nearest + 7) % track.points.length] ?? [car.x, car.y]
  const turn = wrapAngle(Math.atan2(ty - car.y, tx - car.x) - car.heading)
  if (rnd() < 0.08) return undefined
  if (Math.abs(turn) > TURN * 0.6) return turn > 0 ? "right" : "left"
  if (car.notch < 3) return "up"
  return undefined
}

// ---------- Reaction duel ----------

// A light in the middle stays dark for a while, then goes green: the first
// to press their key on green wins the round. A press before green is a
// false start and loses it. Sometimes the light flashes gold first, to catch
// the hasty.
export type Reaction = { stage: "wait" | "go"; goAt: number; fakeAt: number; fakeUntil: number; times: [number, number]; botDelay: number; botFooled: boolean }

export function newReaction(t: number, rnd: () => number): Reaction {
  const goAt = t + 1500 + rnd() * 3000
  const isFake = rnd() < 0.4 && goAt - t > 1800
  const fakeAt = isFake ? t + 600 + rnd() * (goAt - t - 1400) : -1
  return { stage: "wait", goAt, fakeAt, fakeUntil: fakeAt < 0 ? -1 : fakeAt + 420, times: [-1, -1], botDelay: 230 + rnd() * 200, botFooled: isFake && rnd() < 0.06 }
}

export const isFakeOn = (g: Reaction, t: number) => g.stage === "wait" && g.fakeAt >= 0 && t >= g.fakeAt && t < g.fakeUntil

// A press: on green it wins, before green it loses. The side that won.
export function reactionPress(g: Reaction, side: Side, t: number): { winner: Side; early: boolean } {
  if (g.stage === "go") {
    g.times[side] = Math.round(t - g.goAt)
    return { winner: side, early: false }
  }
  return { winner: other(side), early: true }
}

export function reactionBot(g: Reaction, t: number): string | undefined {
  if (g.stage === "go" && t - g.goAt >= g.botDelay) return "return"
  if (g.botFooled && g.fakeAt >= 0 && t >= g.fakeAt + 300 && g.stage === "wait") return "return"
  return undefined
}

// ---------- Maths duel ----------

// A sum in the middle and four answers round it, up, left, down and right.
// The left player answers with W A S D, the right one with the arrows; the
// first right answer scores, and a wrong one shuts that player out of that
// sum. Sums grow harder as the score climbs.
export type Maths = { text: string; answer: number; choices: [number, number, number, number]; locked: [boolean, boolean]; picked: [number, number]; askedAt: number; botAt: number; botRight: boolean }

const MATHS_LIMIT = 12000
// up, left, down, right: the slot each direction picks.
const slotOf = (dir: readonly [number, number]) => (dir[1] < 0 ? 0 : dir[0] < 0 ? 1 : dir[1] > 0 ? 2 : 3)
const SLOT_KEYS: readonly string[] = ["up", "left", "down", "right"]

export function newMaths(level: number, t: number, rnd: () => number): Maths {
  const pick = (low: number, high: number) => low + Math.floor(rnd() * (high - low + 1))
  const kind = Math.floor(rnd() * (level < 3 ? 2 : 4))
  const top = 9 + level * 5
  let a = pick(2, top)
  let b = pick(2, top)
  let text = ""
  let answer = 0
  if (kind === 0) {
    text = `${a} + ${b}`
    answer = a + b
  } else if (kind === 1) {
    if (b > a) [a, b] = [b, a]
    text = `${a} - ${b}`
    answer = a - b
  } else if (kind === 2) {
    a = pick(2, 12)
    b = pick(2, Math.min(12, 4 + level))
    text = `${a} × ${b}`
    answer = a * b
  } else {
    b = pick(2, Math.min(12, 4 + level))
    answer = pick(2, 12)
    text = `${answer * b} ÷ ${b}`
  }
  // Near misses: off by one, two or ten, or a times-table neighbour.
  const near = [answer + 1, answer - 1, answer + 2, answer - 2, answer + 10, answer - 10, kind === 2 ? answer + a : answer + 3, kind === 2 ? answer - b : answer - 3]
  const wrong: number[] = []
  while (wrong.length < 3) {
    const value = near.length > 0 ? (near.splice(Math.floor(rnd() * near.length), 1)[0] ?? answer + 5) : answer + 4 + wrong.length
    if (value >= 0 && value !== answer && !wrong.includes(value)) wrong.push(value)
  }
  const choices = [answer, ...wrong]
  for (let i = choices.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const swap = choices[i] ?? 0
    choices[i] = choices[j] ?? 0
    choices[j] = swap
  }
  const hard = kind >= 2 ? 700 : 0
  return { text, answer, choices: [choices[0] ?? 0, choices[1] ?? 0, choices[2] ?? 0, choices[3] ?? 0], locked: [false, false], picked: [-1, -1], askedAt: t, botAt: t + 1400 + hard + rnd() * 1800, botRight: rnd() < 0.82 }
}

// An answer: "right", "wrong" (that player is shut out), or "shut" (already).
export function mathsAnswer(g: Maths, side: Side, dir: readonly [number, number]): "right" | "wrong" | "shut" {
  if (g.locked[side]) return "shut"
  const slot = slotOf(dir)
  g.picked[side] = slot
  if (g.choices[slot] === g.answer) return "right"
  g.locked[side] = true
  return "wrong"
}

export function mathsBot(g: Maths, t: number, rnd: () => number): string | undefined {
  if (g.locked[1] || t < g.botAt) return undefined
  const right = g.choices.indexOf(g.answer)
  if (g.botRight) return SLOT_KEYS[right]
  const wrong = [0, 1, 2, 3].filter(slot => slot !== right)
  return SLOT_KEYS[wrong[Math.floor(rnd() * wrong.length)] ?? 0]
}

// ---------- A match ----------

const arenaOf = (s: State): [number, number] => [s.w, Math.max(2, (s.h - 2) * 2)]
const tooSmall = (s: State) => s.w < MIN_COLUMNS || s.h < MIN_ROWS
const stepMs = (s: State) => (s.game === "reaction" ? REACTION_TICK : TICK)
// How long the bot waits between presses, in each game (0: every tick).
const BOT_GAP: Record<GameId, number> = { hockey: 105, sumo: 115, pingpong: 100, snakes: 0, racing: 130, reaction: 0, maths: 0 }

// The round's pieces set out again, the score kept.
function newRound(s: State): void {
  const rnd = random(s)
  const [w, h] = arenaOf(s)
  if (s.game === "hockey") s.hockey = newHockey(w, h, s.serve)
  if (s.game === "sumo") s.sumo = newSumo(w, h)
  if (s.game === "pingpong") s.pong = newPong(w, h, s.serve, rnd)
  if (s.game === "snakes") s.snakes = newSnakes(w, h, rnd)
  if (s.game === "racing") s.racing = newRacing(w, h)
  if (s.game === "reaction") s.reaction = newReaction(s.t, rnd)
  if (s.game === "maths") s.maths = newMaths(s.score[0] + s.score[1], s.t, rnd)
  s.botNext = s.t + 300
}

function startMatch(s: State): void {
  s.score = [0, 0]
  s.phase = "ready"
  s.paused = false
  s.note = ""
  s.t = 0
  s.until = 0
  s.serve = 0
  s.hockey = undefined
  s.sumo = undefined
  s.pong = undefined
  s.snakes = undefined
  s.racing = undefined
  s.reaction = undefined
  s.maths = undefined
  if (!tooSmall(s)) newRound(s)
}

function who(s: State, side: Side): string {
  return namesOf(s.mode)[side]
}

const winsWord = (s: State, side: Side) => (s.mode === "bot" && side === 0 ? "win" : "wins")
const takesWord = (s: State, side: Side) => (s.mode === "bot" && side === 0 ? "take" : "takes")

// A point to `winner` (none for a draw), then a pause, or the match's end.
function award(s: State, winner: Side | undefined, note: string): void {
  if (winner !== undefined) s.score[winner]++
  if (winner !== undefined && s.score[winner] >= FIRST_TO[s.game]) {
    s.phase = "over"
    s.note = `${who(s, winner)} ${winsWord(s, winner)} ${s.score[winner]}–${s.score[other(winner)]} · r rematch`
    return
  }
  s.phase = "point"
  s.until = s.t + POINT_MS
  s.note = note
  if (winner !== undefined) s.serve = other(winner)
}

// One player's key in play: what it does in this game.
function press(s: State, side: Side, key: string): boolean {
  const dir = dirOfKey(key)
  const fire = isFire(key)
  if (s.game === "hockey" && s.hockey && dir) {
    hockeyNudge(s.hockey, side, dir)
    return true
  }
  if (s.game === "sumo" && s.sumo) {
    if (fire) return sumoCharge(s.sumo, side, s.t)
    if (dir) {
      sumoNudge(s.sumo, side, dir)
      return true
    }
  }
  if (s.game === "pingpong" && s.pong && dir && dir[1] !== 0) {
    pongMove(s.pong, side, dir[1])
    return true
  }
  if (s.game === "snakes" && s.snakes && dir) return snakeTurn(s.snakes.snakes[side], dir)
  if (s.game === "racing" && s.racing && dir) return racingKey(s.racing, side, dir)
  if (s.game === "reaction" && s.reaction && fire) {
    const { winner, early } = reactionPress(s.reaction, side, s.t)
    award(s, winner, early ? `${who(s, side)} went early · ${who(s, winner)} ${takesWord(s, winner)} it` : `${who(s, winner)} · ${s.reaction.times[winner]} ms`)
    return true
  }
  if (s.game === "maths" && s.maths && dir) {
    const g = s.maths
    const said = mathsAnswer(g, side, dir)
    if (said === "right") award(s, side, `${who(s, side)} · ${g.text} = ${g.answer}`)
    else if (said === "wrong" && g.locked[0] && g.locked[1]) award(s, undefined, `both wrong · ${g.text} = ${g.answer}`)
    return said !== "shut"
  }
  return false
}

// The bot's key for the right side, if it presses one now.
export function botKey(s: State, rnd: () => number): string | undefined {
  if (s.game === "hockey" && s.hockey) return hockeyBot(s.hockey, rnd)
  if (s.game === "sumo" && s.sumo) return sumoBot(s.sumo, s.t, rnd)
  if (s.game === "pingpong" && s.pong) return pongBot(s.pong)
  if (s.game === "snakes" && s.snakes) return snakeBot(s.snakes, rnd)
  if (s.game === "racing" && s.racing) return racingBot(s.racing, rnd)
  if (s.game === "reaction" && s.reaction) return reactionBot(s.reaction, s.t)
  if (s.game === "maths" && s.maths) return mathsBot(s.maths, s.t, rnd)
  return undefined
}

// One tick of play; whether anything on screen changed.
function tick(s: State, surface: Surface): boolean {
  if (!surface.isWindowFocused) return false
  return step(s, stepMs(s))
}

// A tick without a surface, for the tests: a point's pause counted down, or
// the game moved on.
export function step(s: State, ms: number): boolean {
  if (s.paused || tooSmall(s)) return false
  if (s.phase === "point") {
    s.t += ms
    if (s.t < s.until) return false
    s.phase = "play"
    newRound(s)
    return true
  }
  if (s.phase !== "play") return false
  s.t += ms
  return advance(s, ms)
}

// The game moved on by `ms`, the bot pressing as it goes. Exported for the
// tests, which play a game without a surface.
export function advance(s: State, ms: number): boolean {
  const rnd = random(s)
  const dt = ms / 1000
  if (s.mode === "bot" && s.game !== "snakes" && s.t >= s.botNext) {
    const key = botKey(s, rnd)
    if (key !== undefined) {
      press(s, 1, key)
      s.botNext = s.t + BOT_GAP[s.game] * (0.7 + rnd() * 0.6)
    }
    if (s.phase !== "play") return true
  }
  if (s.game === "hockey" && s.hockey) {
    const scored = hockeyStep(s.hockey, dt)
    if (scored !== undefined) award(s, scored, `goal · ${who(s, scored)}`)
    return true
  }
  if (s.game === "sumo" && s.sumo) {
    sumoStep(s.sumo, dt)
    const [leftOut, rightOut] = sumoOut(s.sumo)
    if (leftOut && rightOut) award(s, undefined, "both out · the bout again")
    else if (leftOut) award(s, 1, `${who(s, 0)} out · ${who(s, 1)} ${takesWord(s, 1)} the bout`)
    else if (rightOut) award(s, 0, `${who(s, 1)} out · ${who(s, 0)} ${takesWord(s, 0)} the bout`)
    return true
  }
  if (s.game === "pingpong" && s.pong) {
    const before = s.pong.ball.vx
    const won = pongStep(s.pong, dt)
    // A new error for the bot each time the ball heads its way.
    if (before < 0 && s.pong.ball.vx > 0) s.pong.miss = gauss(rnd) * s.pong.size * 0.32
    if (won !== undefined) award(s, won, `point · ${who(s, won)}`)
    return true
  }
  if (s.game === "snakes" && s.snakes) {
    const g = s.snakes
    g.clock += ms
    if (g.clock < g.every) return false
    g.clock -= g.every
    if (s.mode === "bot") {
      const key = snakeBot(g, rnd)
      if (key !== undefined) press(s, 1, key)
    }
    const [leftOut, rightOut] = snakeStep(g, rnd)
    if (leftOut && rightOut) award(s, undefined, "both out · a draw")
    else if (leftOut) award(s, 1, `${who(s, 0)} crashed · ${who(s, 1)} ${takesWord(s, 1)} the round`)
    else if (rightOut) award(s, 0, `${who(s, 1)} crashed · ${who(s, 0)} ${takesWord(s, 0)} the round`)
    return true
  }
  if (s.game === "racing" && s.racing) {
    const won = racingStep(s.racing, dt)
    if (won !== undefined) award(s, won, `${who(s, won)} ${takesWord(s, won)} the race`)
    return true
  }
  if (s.game === "reaction" && s.reaction) {
    const g = s.reaction
    if (g.stage === "wait" && s.t >= g.goAt) {
      g.stage = "go"
      return true
    }
    if (g.stage === "go" && s.t - g.goAt > 3000) {
      award(s, undefined, "nobody pressed · again")
      return true
    }
    // Redrawn only as the gold flash comes and goes.
    return isFakeOn(g, s.t) !== isFakeOn(g, s.t - ms)
  }
  if (s.game === "maths" && s.maths) {
    const g = s.maths
    if (s.t - g.askedAt > MATHS_LIMIT) {
      award(s, undefined, `time · ${g.text} = ${g.answer}`)
      return true
    }
    // The time bar shrinks in steps of a quarter second.
    return Math.floor((s.t - g.askedAt) / 250) !== Math.floor((s.t - ms - g.askedAt) / 250)
  }
  return false
}

// ---------- Drawing ----------

// Each game's own ground on top of the party's palette.
type Look = Palette & { ice: string; iceLine: string; clay: string; rope: string; table: string; tableLine: string; yard: string; wall: string; grass: string; road: string; lamp: string }

const LIGHT_LOOK: Look = { ...LIGHT, ice: "#e4edf0", iceLine: "#c3d3da", clay: "#e6cfa6", rope: "#b0864a", table: "#3f8579", tableLine: "#e9f0ea", yard: "#ebe4d6", wall: "#d6ccba", grass: "#b5cf98", road: "#8d8983", lamp: "#d6cfc2" }
const DARK_LOOK: Look = { ...DARK, ice: "#1c2530", iceLine: "#33465a", clay: "#3d3328", rope: "#8a6a3c", table: "#1d3b37", tableLine: "#9fb8b0", yard: "#1c1f26", wall: "#2f343e", grass: "#223322", road: "#45484f", lamp: "#2c3039" }

// Three by five pixel letters, for the sums and the light's GO.
const GLYPHS: Record<string, string> = {
  "0": "111101101101111",
  "1": "010110010010111",
  "2": "111001111100111",
  "3": "111001111001111",
  "4": "101101111001001",
  "5": "111100111001111",
  "6": "111100111101111",
  "7": "111001001001001",
  "8": "111101111101111",
  "9": "111101111001111",
  "+": "000010111010000",
  "-": "000000111000000",
  "×": "000101010101000",
  "÷": "010000111000010",
  " ": "000000000000000",
  G: "111100101101111",
  O: "111101101101111",
}

const glyphWidth = (text: string, scale: number) => text.length * 4 * scale - scale

function glyphs(p: Pix, text: string, x: number, y: number, scale: number, color: string): void {
  for (let i = 0; i < text.length; i++) {
    const bits = GLYPHS[text[i] ?? " "] ?? GLYPHS[" "] ?? ""
    for (let k = 0; k < 15; k++) if (bits[k] === "1") rect(p, x + i * 4 * scale + (k % 3) * scale, y + Math.floor(k / 3) * scale, scale, scale, color)
  }
}

function drawHockey(p: Pix, g: Hockey, look: Look): void {
  rect(p, 0, 0, g.w, g.h, look.frame)
  rect(p, 1, 1, g.w - 2, g.h - 2, look.ice)
  // The creases round the goals, the centre line and circle.
  ring(p, 1, g.h / 2, g.mouth, look.iceLine)
  ring(p, g.w - 1, g.h / 2, g.mouth, look.iceLine)
  rect(p, Math.floor(g.w / 2), 1, 1, g.h - 2, look.iceLine)
  ring(p, g.w / 2, g.h / 2, Math.min(g.h * 0.2, g.w * 0.12), look.iceLine)
  rect(p, 0, 0, g.w, 1, look.frame)
  rect(p, 0, g.h - 1, g.w, 1, look.frame)
  rect(p, 0, 1, 1, g.h - 2, look.frame)
  rect(p, g.w - 1, 1, 1, g.h - 2, look.frame)
  // The goal mouths, open in the end rails, each in its defender's colour.
  rect(p, 0, g.h / 2 - g.mouth, 1, g.mouth * 2, look.p1soft)
  rect(p, g.w - 1, g.h / 2 - g.mouth, 1, g.mouth * 2, look.p2soft)
  g.mallets.forEach((m, side) => {
    disc(p, m.x, m.y, g.malletR, side === 0 ? look.p1 : look.p2)
    disc(p, m.x, m.y, g.malletR * 0.42, look.ground)
  })
  disc(p, g.puck.x, g.puck.y, g.puckR, look.strong)
}

function drawSumo(p: Pix, g: Sumo, look: Look): void {
  // A raised square of clay, the straw ring on it.
  const edge = g.ring + Math.max(2, g.ring * 0.12)
  rect(p, g.cx - edge, g.cy - edge, edge * 2, edge * 2, look.clay)
  disc(p, g.cx, g.cy, g.ring + 1, look.rope)
  disc(p, g.cx, g.cy, g.ring, look.clay)
  // The two lines the wrestlers start behind.
  rect(p, g.cx - g.ring * 0.2 - 1, g.cy - g.ring * 0.12, 1, g.ring * 0.24, look.rope)
  rect(p, g.cx + g.ring * 0.2, g.cy - g.ring * 0.12, 1, g.ring * 0.24, look.rope)
  g.wrestlers.forEach((w, side) => {
    const foe = g.wrestlers[other(side as Side)]
    disc(p, w.x, w.y, g.radius, side === 0 ? look.p1 : look.p2)
    const d = Math.hypot(foe.x - w.x, foe.y - w.y) || 1
    disc(p, w.x + ((foe.x - w.x) / d) * g.radius * 0.5, w.y + ((foe.y - w.y) / d) * g.radius * 0.5, Math.max(0.8, g.radius * 0.28), look.strong)
  })
}

function drawPong(p: Pix, g: Pong, look: Look): void {
  rect(p, 0, 0, g.w, g.h, look.table)
  rect(p, 0, 0, g.w, 1, look.tableLine)
  rect(p, 0, g.h - 1, g.w, 1, look.tableLine)
  rect(p, 0, Math.floor(g.h / 2), g.w, 1, look.tableLine)
  rect(p, Math.floor(g.w / 2), 0, 1, g.h, look.tableLine)
  for (const side of [0, 1] as const) rect(p, side === 0 ? 1 : g.w - 3, g.paddles[side] - g.size / 2, 2, g.size, side === 0 ? look.p1 : look.p2)
  rect(p, g.ball.x - 1, g.ball.y - 1, 2, 2, look.white)
}

function drawSnakes(p: Pix, g: Snakes, look: Look): void {
  const ox = Math.floor((p.w - g.cols * 2) / 2)
  const oy = Math.floor((p.h - g.rows * 2) / 2)
  rect(p, ox, oy, g.cols * 2, g.rows * 2, look.wall)
  rect(p, ox + 2, oy + 2, (g.cols - 2) * 2, (g.rows - 2) * 2, look.yard)
  const square = ([x, y]: Cell, color: string) => rect(p, ox + x * 2, oy + y * 2, 2, 2, color)
  for (const cell of g.food) square(cell, look.gold)
  g.snakes.forEach((snake, side) => {
    const color = snake.dead ? (side === 0 ? look.p1soft : look.p2soft) : side === 0 ? look.p1 : look.p2
    snake.body.forEach((cell, i) => square(cell, i === 0 ? look.strong : color))
  })
}

function drawRacing(p: Pix, g: Racing, look: Look): void {
  const track = trackOf(g.w, g.h)
  for (let i = 0; i < p.c.length; i++) p.c[i] = track.road[i] === 1 ? look.road : look.grass
  // The start line, straight across the road at its rightmost point.
  const [x0, y0] = track.points[0] ?? [0, 0]
  for (let x = Math.floor(x0 - track.half - 1); x <= x0 + track.half + 1; x++) if (onRoad(track, g.w, x, y0)) dot(p, x, Math.floor(y0), look.white)
  g.cars.forEach((car, side) => {
    disc(p, car.x, car.y, 1.6, side === 0 ? look.p1 : look.p2)
    dot(p, car.x + Math.cos(car.heading) * 1.6 - 0.5, car.y + Math.sin(car.heading) * 1.6 - 0.5, look.strong)
  })
}

function drawReaction(p: Pix, g: Reaction, t: number, look: Look): void {
  rect(p, 0, 0, Math.floor(p.w / 2), p.h, look.p1soft)
  rect(p, Math.floor(p.w / 2), 0, p.w - Math.floor(p.w / 2), p.h, look.p2soft)
  const r = Math.min(p.h * 0.34, p.w * 0.16)
  disc(p, p.w / 2, p.h / 2, r + 1, look.strong)
  disc(p, p.w / 2, p.h / 2, r, g.stage === "go" ? look.green : isFakeOn(g, t) ? look.gold : look.lamp)
  if (g.stage === "go") {
    const scale = r >= 9 ? 2 : 1
    glyphs(p, "GO", p.w / 2 - glyphWidth("GO", scale) / 2, p.h / 2 - (5 * scale) / 2, scale, look.white)
  }
}

function drawMaths(c: Canvas, p: Pix, s: State, g: Maths, look: Look): void {
  const top = 1
  const rows = s.h - 2
  const panel = 10
  const middle = top + Math.floor(rows / 2)
  // The sum, in large pixel figures where it fits between the side answers.
  const room = s.w - 2 * (panel + 3)
  const figures = g.text.replace(/ /g, "")
  const scale = glyphWidth(figures, 2) <= room && rows >= 16 ? 2 : 1
  const width = glyphWidth(figures, scale)
  glyphs(p, figures, Math.floor((p.w - width) / 2), Math.floor(p.h / 2 - (5 * scale) / 2), scale, look.strong)
  // The time left, a bar along the arena's foot.
  const left = clamp(1 - (s.t - g.askedAt) / MATHS_LIMIT, 0, 1)
  rect(p, 0, p.h - 1, Math.round(p.w * left), 1, look.ink)
  blit(c, p, 0, 1)
  const places: [number, number][] = [
    [Math.floor((s.w - panel) / 2), top + 1],
    [2, middle - 1],
    [Math.floor((s.w - panel) / 2), top + rows - 3],
    [s.w - panel - 2, middle - 1],
  ]
  const keysOf = s.mode === "duo" ? ["W  ↑", "A  ←", "S  ↓", "D  →"] : ["W or ↑", "A or ←", "S or ↓", "D or →"]
  places.forEach(([x, y], slot) => {
    const isRight = s.phase === "point" && g.choices[slot] === g.answer
    const by = g.picked[0] === slot ? 0 : g.picked[1] === slot ? 1 : -1
    const bg = isRight ? look.green : by === 0 ? look.p1soft : by === 1 ? look.p2soft : look.panel
    const ink = isRight ? look.white : look.strong
    fillCells(c, x, y, panel, 2, bg)
    const number = String(g.choices[slot])
    write(c, x + Math.floor((panel - number.length) / 2), y, number, ink, bg, true)
    const label = keysOf[slot] ?? ""
    write(c, x + Math.floor((panel - label.length) / 2), y + 1, label, isRight ? look.white : look.ink, bg)
  })
}

// Words over the arena after its pixels: whose side is whose, and the
// running counts each game keeps.
function overlay(c: Canvas, s: State, look: Look): void {
  const [left, right] = namesOf(s.mode)
  const low = s.h - 2
  if (s.game === "sumo" && s.sumo) {
    const g = s.sumo
    for (const side of [0, 1] as const) {
      const ready = s.t >= g.cool[side]
      const text = `${side === 0 ? left : right} ${ready ? "charge ready" : "charging"}`
      const x = side === 0 ? 1 : s.w - text.length - 1
      write(c, x, low, text, ready ? (side === 0 ? look.p1 : look.p2) : look.ink, undefined, ready)
    }
  }
  if (s.game === "racing" && s.racing) {
    s.racing.cars.forEach((car, side) => {
      const bars = "▮".repeat(car.notch) + "▯".repeat(NOTCHES - car.notch)
      const text = `${side === 0 ? left : right} lap ${Math.min(LAPS, car.laps + 1)}/${LAPS} ${bars}`
      write(c, side === 0 ? 1 : s.w - text.length - 1, side === 0 ? 1 : 1, text, side === 0 ? look.p1 : look.p2, undefined, true)
    })
  }
  if (s.game === "reaction" && s.reaction) {
    const g = s.reaction
    const keys: [string, string] = s.mode === "duo" ? ["space", "Enter"] : ["space or Enter", "the bot"]
    for (const side of [0, 1] as const) {
      const centreX = side === 0 ? Math.floor(s.w / 4) : Math.floor((s.w * 3) / 4)
      const name = side === 0 ? left : right
      const lines = [name, keys[side], g.times[side] >= 0 ? `${g.times[side]} ms` : ""]
      lines.forEach((text, i) => write(c, centreX - Math.floor(text.length / 2), 2 + i, text, look.strong, undefined, i === 0))
    }
    if (g.stage === "wait" && s.phase === "play") centre(c, s.h - 3, isFakeOn(g, s.t) ? "not yet" : "wait for green", look.strong)
  }
}

function status(s: State): string[] {
  const [left, right] = namesOf(s.mode)
  const [a, b] = s.score
  const n = FIRST_TO[s.game]
  return [`${left} ${a} – ${b} ${right}   first to ${n} ${WHAT[s.game]}`, `${left} ${a} – ${b} ${right}  first to ${n}`, `${a} – ${b}`]
}

function draw(surface: Surface, s: State, dark: boolean): RenderElement {
  const look = dark ? DARK_LOOK : LIGHT_LOOK
  const c = canvas(s.w, s.h, look.ground)
  if (tooSmall(s)) {
    smallNote("Make the pane a little bigger to play.", s.w, s.h).forEach((text, y) => write(c, 0, y, text, look.ink))
    return render(surface, c, look.ground)
  }
  frameRows(c, look, NAMES[s.game], status(s), HINTS[s.game][s.mode])
  const [w, h] = arenaOf(s)
  const p = pixels(w, h)
  if (s.game === "hockey" && s.hockey) drawHockey(p, s.hockey, look)
  if (s.game === "sumo" && s.sumo) drawSumo(p, s.sumo, look)
  if (s.game === "pingpong" && s.pong) drawPong(p, s.pong, look)
  if (s.game === "snakes" && s.snakes) drawSnakes(p, s.snakes, look)
  if (s.game === "racing" && s.racing) drawRacing(p, s.racing, look)
  if (s.game === "reaction" && s.reaction) drawReaction(p, s.reaction, s.t, look)
  if (s.game === "maths" && s.maths) drawMaths(c, p, s, s.maths, look)
  else blit(c, p, 0, 1)
  overlay(c, s, look)
  const middle = 1 + Math.floor((s.h - 2) / 2) + (s.game === "maths" ? 3 : 0)
  if (s.paused) banner(c, middle, "paused · p resumes", look)
  else if (s.phase === "ready") banner(c, middle, `first to ${FIRST_TO[s.game]} ${WHAT[s.game]} · a key starts`, look)
  else if (s.phase === "point" || s.phase === "over") banner(c, middle, s.note, look)
  return render(surface, c, look.ground)
}

// ---------- The clock ----------

function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.paused || tooSmall(s)) return 0
  return s.phase === "play" || s.phase === "point" ? stepMs(s) : 0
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
}

// A key: 1 and 2 pick the match, r a rematch, p a pause; else a player's key.
// Against the bot every player key is the person's own.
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
  if (key === "p") {
    if (s.phase !== "play" && s.phase !== "point") return false
    s.paused = !s.paused
    return true
  }
  if (s.paused || s.phase === "over") return false
  const own = sideOfKey(key)
  if (own === undefined) return false
  const side: Side = s.mode === "duo" ? own : 0
  if (s.phase === "ready") {
    // The first key starts the match and does nothing else, so it can be
    // neither an answer nor a false start.
    s.phase = "play"
    if (s.game === "reaction" || s.game === "maths") newRound(s)
    return true
  }
  if (s.phase !== "play") return false
  return press(s, side, key)
}

// ---------- The module ----------

type Asked = { game: GameId; ask: number; seed: number | undefined; dark: boolean }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { game?: unknown; ask?: unknown; seed?: unknown; dark?: unknown }) : {}
  const game = GAMES.find(each => each === p.game) ?? "hockey"
  return { game, ask: typeof p.ask === "number" ? p.ask : 0, seed: typeof p.seed === "number" ? p.seed : undefined, dark: typeof p.dark === "boolean" ? p.dark : true }
}

export function newState(game: GameId, w: number, h: number, seed: number, mode: Mode = "bot"): State {
  const s: State = { game, ask: 0, seed, w, h, mode, paused: false, phase: "ready", score: [0, 0], t: 0, until: 0, note: "", botNext: 0, serve: 0, n: 0 }
  startMatch(s)
  return s
}

const Duel: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface, MOST)
  let s = surface.state
  if (s === undefined) {
    s = newState(asked.game, w, h, asked.seed ?? freshSeed())
    s.ask = asked.ask
    surface.onKey(e => act(surface, st => onKey(st, e)))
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
    else if (!tooSmall(next)) {
      // A new size sets the round out again for it, the score kept.
      newRound(next)
      if (next.phase === "point") next.phase = "play"
    }
    next.n++
    s = next
    surface.setState(s)
  }
  sync(surface, s)
  return draw(surface, s, asked.dark)
}

export default Duel
export type { GameId as DuelGame, State as DuelState }
