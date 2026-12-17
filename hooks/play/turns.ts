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

// Turn-based party games for the play pane, against the bot or a friend on
// the same keyboard, passed back and forth:
//
// Sea battle: each side hides a fleet on a grid and calls shots at the
// other's; a ship sinks when every square of it is hit, and the first to sink
// the whole fleet wins.
// Mancala: six pits a side and a store at each end, seeds sown
// counter-clockwise; the most seeds in a store at the end wins a game, and
// the first to two games wins the match.
// Word hunt: words traced through touching letters of a grid, against the
// clock, one turn each on the same grid.
// Anagrams: words made from six letters, against the clock, one turn each.
//
// "bot" is you against the bot; "duo" is two players passing the keys, with
// a cover screen between turns wherever one side's view is secret. 1 and 2
// switch, r plays again. Drawn in text cells, and as Boxes on the desktop
// (src/PLAY-CONTRACT.md, "Seen in the real app"). The word games' list is
// 12dicts (public domain), credited in NOTICE.md; it sits packed at the end.

type GameId = "seabattle" | "mancala" | "wordhunt" | "anagrams"
const GAMES: readonly GameId[] = ["seabattle", "mancala", "wordhunt", "anagrams"]

const MIN_COLUMNS = 44
const MIN_ROWS = 14
const MAX_COLUMNS = 120
const MAX_ROWS = 40
// The clock's step while something counts down: a turn's time, the bot's pause.
const TICK = 250

type State = {
  game: GameId
  ask: number
  seed: number
  w: number
  h: number
  mode: Mode
  // Games won this sitting, left player and right, since the game or the mode changed.
  wins: [number, number]
  sea?: Sea
  kalah?: Kalah
  word?: WordGame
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

// ---------- Names ----------

// A side as a note says it: "you" and "the bot", or "P1" and "P2".
const whoOf = (mode: Mode, side: Side): string => (mode === "bot" ? (side === 0 ? "you" : "the bot") : side === 0 ? "P1" : "P2")
// A plain verb for that side: "you sink", "the bot sinks".
const says = (who: string, verb: string) => `${who} ${who === "you" ? verb : `${verb}s`}`
const whose = (who: string) => (who === "you" ? "your" : `${who}'s`)
const other = (side: Side): Side => (side === 0 ? 1 : 0)

// ---------- Sea battle ----------

export type Ship = { name: string; size: number; x: number; y: number; across: boolean }
// A side's own board: its fleet, and the shots called on it, a number per
// square: 0 not shot, 1 a miss, 2 a hit, 3 part of a sunk ship.
export type Board = { ships: Ship[]; shots: number[] }
export type Shot = { result: "miss" | "hit" | "sunk" | "repeat"; ship?: string; over: boolean }

// Ten squares a side when the pane has room, else eight and a smaller fleet.
const FLEETS: Readonly<Record<number, readonly (readonly [string, number])[]>> = {
  10: [["carrier", 5], ["frigate", 4], ["gunboat", 3], ["corvette", 3], ["patrol boat", 2]],
  8: [["frigate", 4], ["gunboat", 3], ["corvette", 3], ["patrol boat", 2], ["tug", 2]],
}
export const fleetOf = (n: number): readonly (readonly [string, number])[] => FLEETS[n] ?? FLEETS[10] ?? []
export const seaSizeFor = (w: number, h: number) => (w >= 52 && h >= 17 ? 10 : 8)

export function shipCells(ship: Ship, n: number): number[] {
  const cells: number[] = []
  for (let k = 0; k < ship.size; k++) cells.push((ship.y + (ship.across ? 0 : k)) * n + ship.x + (ship.across ? k : 0))
  return cells
}

const onGrid = (ship: Ship, n: number) =>
  ship.x >= 0 && ship.y >= 0 && (ship.across ? ship.x + ship.size <= n && ship.y < n : ship.y + ship.size <= n && ship.x < n)

// A ship fits when it lies on the grid and covers no square of another.
export function canPlace(ships: readonly Ship[], ship: Ship, n: number): boolean {
  if (!onGrid(ship, n)) return false
  const taken = new Set(ships.flatMap(each => shipCells(each, n)))
  return shipCells(ship, n).every(cell => !taken.has(cell))
}

// The rest of the fleet laid at random after the ships already placed, or a
// whole fleet when those leave no room.
export function randomFleet(n: number, rnd: () => number, placed: readonly Ship[] = []): Ship[] {
  const fleet = fleetOf(n)
  for (let attempt = 0; attempt < 60; attempt++) {
    const ships = (attempt < 30 ? placed : []).slice()
    let isLaid = true
    for (const [name, size] of fleet.slice(ships.length)) {
      let ship: Ship | undefined
      for (let tries = 0; tries < 200 && ship === undefined; tries++) {
        const across = rnd() < 0.5
        const next = { name, size, across, x: Math.floor(rnd() * (across ? n - size + 1 : n)), y: Math.floor(rnd() * (across ? n : n - size + 1)) }
        if (canPlace(ships, next, n)) ship = next
      }
      if (ship === undefined) {
        isLaid = false
        break
      }
      ships.push(ship)
    }
    if (isLaid) return ships
  }
  return placed.slice()
}

export const newBoard = (n: number, ships: Ship[] = []): Board => ({ ships, shots: new Array<number>(n * n).fill(0) })

// A shot called on a board: a miss, a hit, or the last square of a ship,
// which sinks it; a square already called is refused.
export function fire(board: Board, n: number, cell: number): Shot {
  if (cell < 0 || cell >= n * n || (board.shots[cell] ?? 0) !== 0) return { result: "repeat", over: false }
  const ship = board.ships.find(each => shipCells(each, n).includes(cell))
  if (ship === undefined) {
    board.shots[cell] = 1
    return { result: "miss", over: false }
  }
  board.shots[cell] = 2
  const cells = shipCells(ship, n)
  if (!cells.every(each => (board.shots[each] ?? 0) >= 2)) return { result: "hit", ship: ship.name, over: false }
  for (const each of cells) board.shots[each] = 3
  return { result: "sunk", ship: ship.name, over: board.ships.every(each => isSunk(board, each, n)) }
}

const isSunk = (board: Board, ship: Ship, n: number) => shipCells(ship, n).every(cell => board.shots[cell] === 3)
export const afloat = (board: Board, n: number) => board.ships.filter(ship => !isSunk(board, ship, n)).length

const STEPS: readonly (readonly [number, number])[] = [[1, 0], [-1, 0], [0, 1], [0, -1]]

// The bot's next square on a board, from what the shots on it show (never
// the ships): a hit not yet sunk is chased, along its line once it has two;
// with none, squares of one colour of a checkerboard, since every ship covers
// at least one of them.
export function botShot(board: Board, n: number, rnd: () => number): number {
  const shotAt = (x: number, y: number) => (x >= 0 && y >= 0 && x < n && y < n ? (board.shots[y * n + x] ?? 0) : -1)
  let best = 0
  let choices: number[] = []
  for (let cell = 0; cell < n * n; cell++) {
    if (board.shots[cell] !== 2) continue
    const x = cell % n
    const y = Math.floor(cell / n)
    for (const [dx, dy] of STEPS) {
      let ahead = 1
      while (shotAt(x + dx * ahead, y + dy * ahead) === 2) ahead++
      if (shotAt(x + dx * ahead, y + dy * ahead) !== 0) continue
      let behind = 1
      while (shotAt(x - dx * behind, y - dy * behind) === 2) behind++
      const line = ahead + behind - 1
      const target = (y + dy * ahead) * n + x + dx * ahead
      if (line > best) {
        best = line
        choices = [target]
      } else if (line === best && !choices.includes(target)) choices.push(target)
    }
  }
  if (choices.length > 0) return choices[Math.floor(rnd() * choices.length)] ?? -1
  const open: number[] = []
  const even: number[] = []
  for (let cell = 0; cell < n * n; cell++) {
    if (board.shots[cell] !== 0) continue
    open.push(cell)
    if (((cell % n) + Math.floor(cell / n)) % 2 === 0) even.push(cell)
  }
  const pool = even.length > 0 ? even : open
  return pool[Math.floor(rnd() * pool.length)] ?? -1
}

const coordOf = (cell: number, n: number) => `${"ABCDEFGHIJ"[cell % n] ?? "?"}${Math.floor(cell / n) + 1}`

// place: a side lays its fleet; cover: the screen hidden between two
// players; aim: a side calls a shot (the bot's after `wait`); shown: a
// player's shot shown until a key passes the turn; over: a fleet is gone.
type SeaPhase = "place" | "cover" | "aim" | "shown" | "over"
type Sea = {
  n: number
  // Each side's own board: its fleet and the other side's shots on it.
  boards: [Board, Board]
  phase: SeaPhase
  // The side placing, aiming or being shown; the cover screen names it.
  turn: Side
  after: "place" | "aim"
  cursor: [number, number]
  across: boolean
  aims: [[number, number], [number, number]]
  note: string
  winner: number
  wait: number
  // The last square called on each board, or -1.
  last: [number, number]
}

function newSea(s: State, rnd: () => number): Sea {
  const n = seaSizeFor(s.w, s.h)
  const middle = Math.floor(n / 2)
  const sea: Sea = {
    n,
    boards: [newBoard(n), newBoard(n)],
    phase: "place",
    turn: 0,
    after: "place",
    cursor: [0, 0],
    across: true,
    aims: [[middle, middle], [middle, middle]],
    note: "",
    winner: -1,
    wait: 0,
    last: [-1, -1],
  }
  if (s.mode === "bot") sea.boards[1].ships = randomFleet(n, rnd)
  return sea
}

// The ship being placed, at the cursor, or none once the fleet is down.
function ghostOf(sea: Sea): Ship | undefined {
  const kind = fleetOf(sea.n)[sea.boards[sea.turn].ships.length]
  if (kind === undefined) return undefined
  return { name: kind[0], size: kind[1], x: sea.cursor[0], y: sea.cursor[1], across: sea.across }
}

function keepGhostOn(sea: Sea): void {
  const ghost = ghostOf(sea)
  const size = ghost?.size ?? 1
  sea.cursor = [clamp(sea.cursor[0], 0, sea.n - (sea.across ? size : 1)), clamp(sea.cursor[1], 0, sea.n - (sea.across ? 1 : size))]
}

function placeGhost(sea: Sea): void {
  const ghost = ghostOf(sea)
  if (ghost === undefined) return
  const ships = sea.boards[sea.turn].ships
  if (!canPlace(ships, ghost, sea.n)) {
    sea.note = "it overlaps another ship"
    return
  }
  ships.push(ghost)
  keepGhostOn(sea)
  sea.note = ghostOf(sea) === undefined ? "fleet ready: space or Enter starts, x shuffles" : ""
}

// The fleet is down: the bot is ready already, a second player places next,
// and once both have, the first shot.
function finishPlacing(s: State, sea: Sea): void {
  if (s.mode === "bot") {
    sea.phase = "aim"
    sea.turn = 0
    sea.note = "call your shots on the bot's waters"
  } else if (sea.turn === 0) {
    sea.phase = "cover"
    sea.turn = 1
    sea.after = "place"
    sea.cursor = [0, 0]
    sea.across = true
  } else {
    sea.phase = "cover"
    sea.turn = 0
    sea.after = "aim"
  }
}

function shoot(s: State, sea: Sea, side: Side, cell: number): void {
  const target = sea.boards[other(side)]
  const shot = fire(target, sea.n, cell)
  const who = whoOf(s.mode, side)
  if (shot.result === "repeat") {
    sea.note = `${coordOf(cell, sea.n)} was called already`
    return
  }
  sea.last[other(side)] = cell
  const what = shot.result === "sunk" ? `sank ${whose(whoOf(s.mode, other(side)))} ${shot.ship ?? "ship"}` : shot.result
  sea.note = `${says(who, "fire")} at ${coordOf(cell, sea.n)}: ${what}`
  if (shot.over) {
    sea.phase = "over"
    sea.winner = side
    s.wins[side]++
    sea.note += ` · ${says(who, "win")}`
    return
  }
  if (s.mode === "bot") {
    sea.turn = other(side)
    sea.wait = sea.turn === 1 ? 1000 : 0
  } else sea.phase = "shown"
}

function seaKey(s: State, sea: Sea, key: string, rnd: () => number): boolean {
  if (key === "r") {
    s.sea = newSea(s, rnd)
    return true
  }
  if (sea.phase === "over") return false
  if (sea.phase === "cover") {
    sea.phase = sea.after
    sea.note = sea.after === "place" ? `${whoOf(s.mode, sea.turn)} places a fleet` : ""
    return true
  }
  if (sea.phase === "shown") {
    sea.phase = "cover"
    sea.turn = other(sea.turn)
    sea.after = "aim"
    return true
  }
  const dir = dirOfKey(key)
  if (sea.phase === "place") {
    if (dir !== undefined) {
      sea.cursor = [sea.cursor[0] + dir[0], sea.cursor[1] + dir[1]]
      keepGhostOn(sea)
      return true
    }
    if (key === "t") {
      sea.across = !sea.across
      keepGhostOn(sea)
      return true
    }
    if (key === "x") {
      sea.boards[sea.turn].ships = randomFleet(sea.n, rnd)
      sea.note = "fleet ready: space or Enter starts, x shuffles"
      return true
    }
    if (key === "c") {
      sea.boards[sea.turn].ships = []
      sea.note = ""
      keepGhostOn(sea)
      return true
    }
    if (isFire(key)) {
      if (ghostOf(sea) === undefined) finishPlacing(s, sea)
      else placeGhost(sea)
      return true
    }
    return false
  }
  // aim: only a player's own turn; the bot's comes from the clock.
  if (s.mode === "bot" && sea.turn === 1) return false
  const aim = sea.aims[sea.turn]
  if (dir !== undefined) {
    aim[0] = clamp(aim[0] + dir[0], 0, sea.n - 1)
    aim[1] = clamp(aim[1] + dir[1], 0, sea.n - 1)
    return true
  }
  if (isFire(key)) {
    shoot(s, sea, sea.turn, aim[1] * sea.n + aim[0])
    return true
  }
  return false
}

function tickSea(s: State, sea: Sea, rnd: () => number): boolean {
  if (sea.wait <= 0) return false
  sea.wait -= TICK
  if (sea.wait <= 0 && s.mode === "bot" && sea.phase === "aim" && sea.turn === 1) shoot(s, sea, 1, botShot(sea.boards[0], sea.n, rnd))
  return true
}

// Where the two grids sit: the viewer's own on the left, the waters it
// calls shots on to the right, each with its row numbers and column letters.
function seaPlace(s: State, sea: Sea): { left: [number, number]; top: number } {
  const width = 3 + 2 * sea.n
  const gap = clamp(s.w - 2 * width - 8, 4, 12)
  const start = Math.max(0, Math.floor((s.w - 2 * width - gap) / 2))
  const block = sea.n + 4
  const top = 1 + Math.max(0, Math.floor((s.h - 2 - block) / 2)) + 2
  return { left: [start, start + width + gap], top }
}

// The square under a pointer on the grid drawn at `left`, or none.
function seaCellAt(sea: Sea, left: number, top: number, e: ClientPointerEvent): [number, number] | undefined {
  const x = Math.floor(((e.fine?.x ?? e.x + 0.5) - left - 3) / 2)
  const y = e.y - top
  return x >= 0 && y >= 0 && x < sea.n && y < sea.n ? [x, y] : undefined
}

function seaPointer(s: State, sea: Sea, e: ClientPointerEvent, rnd: () => number): boolean {
  if (sea.phase === "cover" || sea.phase === "shown") return e.type === "down" ? seaKey(s, sea, " ", rnd) : false
  const { left, top } = seaPlace(s, sea)
  if (sea.phase === "place") {
    const at = seaCellAt(sea, left[0], top, e)
    if (at === undefined) return false
    if (e.type === "down" && e.button === "right") {
      sea.across = !sea.across
      keepGhostOn(sea)
      return true
    }
    const moved = at[0] !== sea.cursor[0] || at[1] !== sea.cursor[1]
    sea.cursor = at
    keepGhostOn(sea)
    if (e.type === "down") {
      placeGhost(sea)
      return true
    }
    return moved
  }
  if (sea.phase !== "aim" || (s.mode === "bot" && sea.turn === 1)) return false
  const at = seaCellAt(sea, left[1], top, e)
  if (at === undefined) return false
  const aim = sea.aims[sea.turn]
  const moved = at[0] !== aim[0] || at[1] !== aim[1]
  aim[0] = at[0]
  aim[1] = at[1]
  if (e.type === "down") {
    shoot(s, sea, sea.turn, at[1] * sea.n + at[0])
    return true
  }
  return moved
}

type SeaLook = { water: string; dots: string; ship: string; hit: string; sunk: string; onHit: string }
const SEA_LIGHT: SeaLook = { water: "#d4e5eb", dots: "#a8c4cd", ship: "#8b929a", hit: "#d65a3c", sunk: "#8f3b27", onHit: "#fffdf8" }
const SEA_DARK: SeaLook = { water: "#1a2932", dots: "#33505d", ship: "#5c6773", hit: "#f27c5e", sunk: "#7a3e31", onHit: "#14161b" }

function drawGrid(c: Canvas, sea: Sea, board: Board, left: number, top: number, look: Palette, seaLook: SeaLook, view: { ships: boolean; cursor?: [number, number]; ghost?: Ship; blank?: boolean; last: number }): void {
  const n = sea.n
  for (let x = 0; x < n; x++) put(c, left + 3 + 2 * x, top - 1, "ABCDEFGHIJ"[x] ?? "", look.ink)
  const shipAt = new Set(view.ships ? board.ships.flatMap(ship => shipCells(ship, n)) : [])
  const ghost = view.ghost === undefined ? new Set<number>() : new Set(shipCells(view.ghost, n))
  const isGhostOk = view.ghost !== undefined && canPlace(board.ships, view.ghost, n)
  for (let y = 0; y < n; y++) {
    write(c, left, top + y, String(y + 1).padStart(2, " "), look.ink)
    for (let x = 0; x < n; x++) {
      const cell = y * n + x
      const shot = view.blank === true ? 0 : (board.shots[cell] ?? 0)
      let bg = seaLook.water
      let text = "· "
      let fg = seaLook.dots
      if (shipAt.has(cell) && view.blank !== true) {
        bg = seaLook.ship
        text = "  "
      }
      if (shot === 1) {
        text = "○ "
        fg = look.ink
      } else if (shot >= 2) {
        bg = shot === 3 ? seaLook.sunk : seaLook.hit
        text = "× "
        fg = seaLook.onHit
      }
      if (ghost.has(cell)) {
        bg = isGhostOk ? look.gold : look.p1
        fg = look.strong
        text = "  "
      }
      if (view.cursor !== undefined && view.cursor[0] === x && view.cursor[1] === y) {
        bg = look.gold
        fg = look.strong
        if (text === "· ") text = "◆ "
      }
      write(c, left + 3 + 2 * x, top + y, text, fg, bg, cell === view.last)
    }
  }
}

function drawSea(c: Canvas, s: State, sea: Sea, look: Palette, dark: boolean): void {
  const seaLook = dark ? SEA_DARK : SEA_LIGHT
  const { left, top } = seaPlace(s, sea)
  const viewer: Side = s.mode === "bot" ? 0 : sea.turn
  const isCover = sea.phase === "cover"
  const own = sea.boards[viewer]
  const theirs = sea.boards[other(viewer)]
  const me = whoOf(s.mode, viewer)
  const them = whoOf(s.mode, other(viewer))
  const isOver = sea.phase === "over"
  const ownCaption = isCover ? "" : `${whose(me)} fleet · ${afloat(own, sea.n)} afloat`
  const theirCaption = isCover ? "" : `${whose(them)} waters · ${afloat(theirs, sea.n)} afloat`
  const room = left[1] - left[0] - 4
  write(c, left[0] + 3, top - 2, ownCaption.slice(0, room), viewer === 0 ? look.p1 : look.p2, undefined, true)
  write(c, left[1] + 3, top - 2, theirCaption.slice(0, Math.max(0, s.w - left[1] - 3)), viewer === 0 ? look.p2 : look.p1, undefined, true)
  const placing = sea.phase === "place"
  const ghost = placing ? ghostOf(sea) : undefined
  drawGrid(c, sea, own, left[0], top, look, seaLook, { ships: !isCover, blank: isCover, last: sea.last[viewer], ...(ghost === undefined ? {} : { ghost }) })
  const isAiming = sea.phase === "aim" && !(s.mode === "bot" && sea.turn === 1)
  drawGrid(c, sea, theirs, left[1], top, look, seaLook, { ships: isOver, blank: isCover || placing, last: sea.last[other(viewer)], ...(isAiming ? { cursor: sea.aims[viewer] } : {}) })
  const noteRow = top + sea.n + 1
  if (isCover) {
    const next = whoOf(s.mode, sea.turn)
    banner(c, top + Math.floor(sea.n / 2), sea.after === "place" ? `${next} places a fleet · ${next === "P1" ? "P2" : "P1"} looks away · a key goes on` : `${next}'s turn · a key shows your boards`, look)
    return
  }
  let note = sea.note
  if (sea.phase === "place" && note === "") note = `${me}: place the ${ghostOf(sea)?.name ?? "fleet"} (${ghostOf(sea)?.size ?? 0} squares)`
  if (sea.phase === "aim" && s.mode === "bot" && sea.turn === 1) note = `${sea.note === "" ? "" : `${sea.note} · `}the bot is aiming`
  if (sea.phase === "shown") note = `${sea.note} · a key passes to ${whoOf(s.mode, other(sea.turn))}`
  if (isOver) note = `${sea.note} · r plays again`
  centre(c, noteRow, note, look.strong, undefined, true)
}

const seaHint = (sea: Sea | undefined): string => {
  if (sea?.phase === "place") return "arrows/WASD move · t turns · space places · x random fleet · 1 bot · 2 duo · c clears · r new"
  if (sea?.phase === "cover" || sea?.phase === "shown") return "any key or a click goes on · r new game · 1 bot · 2 duo"
  return "arrows/WASD aim · space, Enter or click fires · r rematch · 1 bot · 2 duo · sink every ship"
}

// ---------- Mancala ----------

// Fourteen places in sowing order, counter-clockwise on the screen: the left
// player's six pits left to right along the bottom (0 to 5), that player's
// store at the right end (6), the right player's six pits right to left
// along the top (7 to 12), and that player's store at the left end (13).
export const STORES: readonly [number, number] = [6, 13]
export const SEEDS = 4
export const FIRST_TO = 2
export const isOwnPit = (place: number, side: Side) => place >= side * 7 && place < side * 7 + 6
export const newPits = (seeds = SEEDS): number[] => [0, 1].flatMap(() => [...new Array<number>(6).fill(seeds), 0])

export type Sow = { pits: number[]; last: number; extra: boolean; captured: number; over: boolean; path: number[] }

// One move: the seeds of a side's pit (0 to 5) sown one by one
// counter-clockwise, past the other side's store. The last seed in the
// mover's store earns another turn; in the mover's own empty pit it takes
// itself and the pit opposite, when that has seeds. When either row is empty
// the game ends and each side's seeds go to its own store.
export function sow(pits: readonly number[], side: Side, pit: number): Sow | undefined {
  const start = side * 7 + pit
  let seeds = pit >= 0 && pit < 6 ? (pits[start] ?? 0) : 0
  if (seeds <= 0) return undefined
  const next = pits.slice()
  next[start] = 0
  let place = start
  const path: number[] = []
  while (seeds > 0) {
    place = (place + 1) % 14
    if (place === STORES[other(side)]) continue
    next[place] = (next[place] ?? 0) + 1
    seeds--
    path.push(place)
  }
  const extra = place === STORES[side]
  let captured = 0
  const opposite = 12 - place
  if (!extra && isOwnPit(place, side) && next[place] === 1 && (next[opposite] ?? 0) > 0) {
    captured = 1 + (next[opposite] ?? 0)
    next[STORES[side]] = (next[STORES[side]] ?? 0) + captured
    next[place] = 0
    next[opposite] = 0
  }
  const isEmpty = (each: Side) => next.slice(each * 7, each * 7 + 6).every(count => count === 0)
  const over = isEmpty(0) || isEmpty(1)
  if (over) {
    for (const each of [0, 1] as const) {
      for (let k = 0; k < 6; k++) {
        next[STORES[each]] = (next[STORES[each]] ?? 0) + (next[each * 7 + k] ?? 0)
        next[each * 7 + k] = 0
      }
    }
  }
  return { pits: next, last: place, extra, captured, over, path }
}

export const legalPits = (pits: readonly number[], side: Side): number[] => [0, 1, 2, 3, 4, 5].filter(pit => (pits[side * 7 + pit] ?? 0) > 0)

// Store against store, from `me`'s side, looking `depth` moves ahead (a
// move that earns another turn is the same side again), with alpha-beta.
function lookAhead(pits: readonly number[], toMove: Side, me: Side, depth: number, alpha: number, beta: number): number {
  const score = (pits[STORES[me]] ?? 0) - (pits[STORES[other(me)]] ?? 0)
  const moves = legalPits(pits, toMove)
  if (depth <= 0 || moves.length === 0) return score
  let best = toMove === me ? -Infinity : Infinity
  for (const pit of moves) {
    const move = sow(pits, toMove, pit)
    if (move === undefined) continue
    const value = move.over ? ((move.pits[STORES[me]] ?? 0) - (move.pits[STORES[other(me)]] ?? 0)) * 2 : lookAhead(move.pits, move.extra ? toMove : other(toMove), me, depth - 1, alpha, beta)
    if (toMove === me) {
      best = Math.max(best, value)
      alpha = Math.max(alpha, value)
    } else {
      best = Math.min(best, value)
      beta = Math.min(beta, value)
    }
    if (beta <= alpha) break
  }
  return best
}

// The bot's pit: the best a few moves ahead, a tie broken at random.
export function botPit(pits: readonly number[], side: Side, rnd: () => number, depth = 4): number {
  let best = -Infinity
  let choices: number[] = []
  for (const pit of legalPits(pits, side)) {
    const move = sow(pits, side, pit)
    if (move === undefined) continue
    const value = move.over ? ((move.pits[STORES[side]] ?? 0) - (move.pits[STORES[other(side)]] ?? 0)) * 2 : lookAhead(move.pits, move.extra ? side : other(side), side, depth - 1, -Infinity, Infinity)
    if (value > best) {
      best = value
      choices = [pit]
    } else if (value === best) choices.push(pit)
  }
  return choices[Math.floor(rnd() * choices.length)] ?? -1
}

// play: a side picks a pit; between: a game is done, a key starts the next;
// over: a side has won FIRST_TO games.
type Kalah = {
  pits: number[]
  turn: Side
  cursor: [number, number]
  games: [number, number]
  starter: Side
  phase: "play" | "between" | "over"
  wait: number
  // The places the last move sowed, and where its last seed fell.
  path: number[]
  last: number
  note: string
}

function newKalah(s: State, starter: Side = 0, games: [number, number] = [0, 0]): Kalah {
  const k: Kalah = { pits: newPits(), turn: starter, cursor: [2, 2], games, starter, phase: "play", wait: 0, path: [], last: -1, note: "" }
  if (s.mode === "bot" && starter === 1) k.wait = 900
  return k
}

function playPit(s: State, k: Kalah, side: Side, pit: number): void {
  const move = sow(k.pits, side, pit)
  if (move === undefined) {
    k.note = "that pit is empty"
    return
  }
  k.pits = move.pits
  k.path = move.path
  k.last = move.last
  k.cursor[side] = pit
  const who = whoOf(s.mode, side)
  k.note = move.captured > 0 ? `${says(who, "capture")} ${move.captured}` : move.extra ? `${who}: in the store, again` : `${says(who, "sow")} ${move.path.length}`
  if (move.over) {
    const [left, right] = [k.pits[STORES[0]] ?? 0, k.pits[STORES[1]] ?? 0]
    const winner = left > right ? 0 : right > left ? 1 : -1
    if (winner >= 0) k.games[winner as Side]++
    const result = winner < 0 ? `a draw, ${left} each` : `${says(whoOf(s.mode, winner as Side), "take")} the game ${Math.max(left, right)}–${Math.min(left, right)}`
    if (winner >= 0 && (k.games[winner as Side] ?? 0) >= FIRST_TO) {
      k.phase = "over"
      s.wins[winner as Side]++
      k.note = `${result} and ${winner === 0 && s.mode === "bot" ? "win" : "wins"} the match · r plays again`
    } else {
      k.phase = "between"
      k.note = `${result} · a key starts the next game`
    }
    return
  }
  if (!move.extra) k.turn = other(side)
  if (s.mode === "bot" && k.turn === 1) k.wait = 900
}

function kalahKey(s: State, k: Kalah, key: string, rnd: () => number): boolean {
  if (key === "r") {
    s.kalah = newKalah(s)
    return true
  }
  if (k.phase === "over") return false
  if (k.phase === "between") {
    s.kalah = newKalah(s, other(k.starter), k.games)
    return true
  }
  if (s.mode === "bot" && k.turn === 1) return false
  const side = k.turn
  const dir = dirOfKey(key)
  if (dir !== undefined && dir[0] !== 0) {
    // The top row runs right to left, so left on the screen is the next pit.
    const step = side === 0 ? dir[0] : -dir[0]
    k.cursor[side] = clamp(k.cursor[side] + step, 0, 5)
    return true
  }
  if (isFire(key)) {
    playPit(s, k, side, k.cursor[side])
    return true
  }
  return false
}

function tickKalah(s: State, k: Kalah, rnd: () => number): boolean {
  if (k.wait <= 0) return false
  k.wait -= TICK
  if (k.wait <= 0 && s.mode === "bot" && k.turn === 1 && k.phase === "play") playPit(s, k, 1, botPit(k.pits, 1, rnd))
  return true
}

// The board: a pit is `unit` cells wide and `pit` rows tall (three, or five
// in a tall pane), a store as tall as both rows; eight slots across, the
// left store first.
type KalahAt = { left: number; top: number; unit: number; pit: number; rows: number }
function kalahPlace(s: State): KalahAt {
  const unit = clamp(Math.floor((s.w - 6) / 8), 5, 11)
  const pit = s.h >= 30 ? 5 : 3
  const rows = 2 * pit + 3
  const width = 8 * unit + 2
  const left = Math.max(0, Math.floor((s.w - width) / 2))
  const top = 2 + Math.max(0, Math.floor((s.h - 2 - (rows + 3)) / 2))
  return { left, top, unit, pit, rows }
}

// A place's rectangle in cells.
function placeRect(place: number, at: KalahAt): { x: number; y: number; w: number; h: number } {
  const slot = place === 13 ? 0 : place === 6 ? 7 : place < 6 ? place + 1 : 13 - place
  const x = at.left + 1 + slot * at.unit
  if (place === 6 || place === 13) return { x, y: at.top + 1, w: at.unit - 1, h: 2 * at.pit + 1 }
  return { x, y: place < 6 ? at.top + at.pit + 2 : at.top + 1, w: at.unit - 1, h: at.pit }
}

function kalahPointer(s: State, k: Kalah, e: ClientPointerEvent, rnd: () => number): boolean {
  if (e.type !== "down") return false
  if (k.phase !== "play") return kalahKey(s, k, " ", rnd)
  if (s.mode === "bot" && k.turn === 1) return false
  const at = kalahPlace(s)
  for (let pit = 0; pit < 6; pit++) {
    const r = placeRect(k.turn * 7 + pit, at)
    if (e.x >= r.x && e.x < r.x + r.w && e.y >= r.y && e.y < r.y + r.h) {
      k.cursor[k.turn] = pit
      playPit(s, k, k.turn, pit)
      return true
    }
  }
  return false
}

type WoodLook = { tray: string; pit: string; fresh: string; seed: string; count: string }
const WOOD_LIGHT: WoodLook = { tray: "#c9a27a", pit: "#a47b55", fresh: "#b98d63", seed: "#f6dc8c", count: "#fffdf8" }
const WOOD_DARK: WoodLook = { tray: "#3b3028", pit: "#261f1a", fresh: "#33291f", seed: "#efc35c", count: "#eee7da" }

function drawKalah(c: Canvas, s: State, k: Kalah, look: Palette, dark: boolean): void {
  const wood = dark ? WOOD_DARK : WOOD_LIGHT
  const at = kalahPlace(s)
  const width = 8 * at.unit + 2
  const tall = 2 * at.rows
  // The tray and its pits as pixels, their corners cut so they read round.
  const p = pixels(width, tall)
  rect(p, 0, 0, width, tall, wood.tray)
  for (const [x, y] of [[0, 0], [width - 1, 0], [0, tall - 1], [width - 1, tall - 1]] as const) dot(p, x, y, "")
  const isLive = k.phase === "play" && !(s.mode === "bot" && k.turn === 1)
  for (let place = 0; place < 14; place++) {
    const r = placeRect(place, at)
    const isCursor = isLive && place === k.turn * 7 + k.cursor[k.turn]
    const color = isCursor ? (k.turn === 0 ? look.p1soft : look.p2soft) : k.path.includes(place) ? wood.fresh : wood.pit
    const x = r.x - at.left
    const y = 2 * (r.y - at.top)
    rect(p, x, y, r.w, 2 * r.h, color)
    for (const [cx, cy] of [[x, y], [x + r.w - 1, y], [x, y + 2 * r.h - 1], [x + r.w - 1, y + 2 * r.h - 1]] as const) dot(p, cx, cy, wood.tray)
  }
  blit(c, p, at.left, at.top)
  for (let place = 0; place < 14; place++) {
    const r = placeRect(place, at)
    const seeds = k.pits[place] ?? 0
    const middle = r.y + Math.floor(r.h / 2)
    const text = String(seeds)
    const isLast = place === k.last
    write(c, r.x + Math.floor((r.w - text.length) / 2), middle, text, isLast ? look.gold : wood.count, undefined, true)
    // Seeds as dots, above and below the count, as many as fit.
    const room = Math.max(0, r.w - 2)
    const rows = Array.from({ length: r.h }, (_, k) => r.y + k).filter(row => row !== middle)
    let left = seeds
    for (const row of rows) {
      const count = Math.min(room, left)
      if (count <= 0) break
      write(c, r.x + 1 + Math.floor((room - count) / 2), row, "•".repeat(count), wood.seed)
      left -= count
    }
  }
  // The players' names on their own sides, the one to move marked.
  const names: [string, string] = [whoOf(s.mode, 0), whoOf(s.mode, 1)]
  const label = (side: Side) => `${k.phase === "play" && k.turn === side ? "▶ " : ""}${names[side]} · store ${k.pits[STORES[side]] ?? 0}`
  write(c, at.left + 1, at.top - 1, label(1), look.p2, undefined, true)
  const bottom = label(0)
  write(c, at.left + width - 1 - bottom.length, at.top + at.rows, bottom, look.p1, undefined, true)
  let note = k.note
  if (k.phase === "play" && s.mode === "bot" && k.turn === 1) note = `${note === "" ? "" : `${note} · `}the bot is thinking`
  if (note === "" && k.phase === "play") note = `${whoOf(s.mode, k.turn)}: pick a pit on your row`
  centre(c, at.top + at.rows + 1, note, look.strong, undefined, true)
}

const kalahHint = "←→ or A D pick · space, Enter or click sows · r rematch · 1 bot · 2 duo · first to 2 games"

// ---------- The word list ----------

// WORDS_PACKED (at the end of the file) is 12dicts' 3of6game list (Alan
// Beale, public domain, credited in NOTICE.md) cut to the words of 3 to 7
// letters whose base word is in its common lists 3esl or 2+2+3cmn, with
// offensive words taken out, and front-coded: each word is a digit, the
// letters it shares with the word before, then the rest of it. Unpacked once,
// on the first word game.
type Lexicon = { list: string[]; set: Set<string>; prefixes: Set<string>; sixes: string[] }
let lexiconCache: Lexicon | undefined

function lexicon(): Lexicon {
  if (lexiconCache !== undefined) return lexiconCache
  const list: string[] = []
  const packed = WORDS_PACKED
  let word = ""
  let i = 0
  while (i < packed.length) {
    const keep = packed.charCodeAt(i) - 48
    let j = i + 1
    while (j < packed.length && packed.charCodeAt(j) >= 97) j++
    word = word.slice(0, keep) + packed.slice(i + 1, j)
    list.push(word)
    i = j
  }
  const prefixes = new Set<string>()
  for (const each of list) for (let k = 1; k < each.length; k++) prefixes.add(each.slice(0, k))
  lexiconCache = { list, set: new Set(list), prefixes, sixes: list.filter(each => each.length === 6) }
  return lexiconCache
}

export const isWord = (word: string) => lexicon().set.has(word)
export const wordList = (): readonly string[] => lexicon().list

function shuffled<T>(items: readonly T[], rnd: () => number): T[] {
  const out = items.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const swap = out[i] as T
    out[i] = out[j] as T
    out[j] = swap
  }
  return out
}

const longestFirst = (a: string, b: string) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0)

// ---------- Word hunt ----------

// Letters drawn about as often as English uses them, with no q, j, x or z,
// which make few words on a small grid.
const POOL = Object.entries({ e: 12, a: 9, i: 8, o: 8, t: 9, n: 7, s: 7, r: 7, l: 5, d: 4, h: 3, u: 4, c: 3, m: 3, p: 3, g: 3, b: 2, f: 2, w: 2, y: 2, k: 1, v: 1 })
  .map(([letter, weight]) => letter.repeat(weight))
  .join("")

// The squares touching one, diagonals too.
function touching(cell: number, n: number): number[] {
  const x = cell % n
  const y = Math.floor(cell / n)
  const out: number[] = []
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if ((dx !== 0 || dy !== 0) && x + dx >= 0 && x + dx < n && y + dy >= 0 && y + dy < n) out.push((y + dy) * n + x + dx)
    }
  }
  return out
}

const touches = (a: number, b: number, n: number) => touching(a, n).includes(b)

// A path of touching squares spelling the word, no square twice, or none.
export function pathOf(letters: readonly string[], n: number, word: string): number[] | undefined {
  const path: number[] = []
  const walk = (cell: number, at: number): boolean => {
    if (letters[cell] !== word[at] || path.includes(cell)) return false
    path.push(cell)
    if (at === word.length - 1) return true
    for (const next of touching(cell, n)) if (walk(next, at + 1)) return true
    path.pop()
    return false
  }
  if (word.length === 0) return undefined
  for (let cell = 0; cell < n * n; cell++) if (walk(cell, 0)) return path
  return undefined
}

// Every listed word of three letters or more on the grid, longest first.
export function solveGrid(letters: readonly string[], n: number): string[] {
  const { set, prefixes } = lexicon()
  const found = new Set<string>()
  const used = new Array<boolean>(n * n).fill(false)
  const walk = (cell: number, word: string): void => {
    const next = word + (letters[cell] ?? "")
    const isPrefix = prefixes.has(next)
    if (next.length >= 3 && set.has(next)) found.add(next)
    if (!isPrefix) return
    used[cell] = true
    for (const each of touching(cell, n)) if (!used[each]) walk(each, next)
    used[cell] = false
  }
  for (let cell = 0; cell < n * n; cell++) walk(cell, "")
  return [...found].sort(longestFirst)
}

// A grid with plenty of words: the best of a few draws.
export function makeGrid(n: number, rnd: () => number): { letters: string[]; answers: string[] } {
  const want = n === 4 ? 40 : 70
  let best: { letters: string[]; answers: string[] } = { letters: [], answers: [] }
  for (let tries = 0; tries < 30 && best.answers.length < want; tries++) {
    const letters = Array.from({ length: n * n }, () => POOL[Math.floor(rnd() * POOL.length)] ?? "e")
    const answers = solveGrid(letters, n)
    if (answers.length > best.answers.length) best = { letters, answers }
  }
  return best
}

export type Verdict = "ok" | "short" | "repeat" | "offgrid" | "letters" | "unknown"
const VERDICTS: Readonly<Record<Verdict, string>> = {
  ok: "",
  short: "three letters at least",
  repeat: "found already",
  offgrid: "not on the grid",
  letters: "not from these letters",
  unknown: "not in the word list",
}

// A word typed in the word hunt: long enough, new this turn, traced along
// touching squares without reusing one, and in the list.
export function checkHunt(letters: readonly string[], n: number, word: string, found: readonly string[]): Verdict {
  if (word.length < 3) return "short"
  if (found.includes(word)) return "repeat"
  if (pathOf(letters, n, word) === undefined) return "offgrid"
  if (!isWord(word)) return "unknown"
  return "ok"
}

export const huntPoints = (word: string): number => [0, 0, 0, 1, 2, 4, 6, 9][Math.min(7, word.length)] ?? 9

// ---------- Anagrams ----------

// Whether the word takes no letter more often than the letters hold it.
export function canMake(letters: readonly string[] | string, word: string): boolean {
  const counts = new Map<string, number>()
  for (const letter of letters) counts.set(letter, (counts.get(letter) ?? 0) + 1)
  for (const letter of word) {
    const left = counts.get(letter) ?? 0
    if (left <= 0) return false
    counts.set(letter, left - 1)
  }
  return true
}

export const anagramsOf = (letters: readonly string[] | string): string[] =>
  lexicon()
    .list.filter(word => word.length >= 3 && word.length <= letters.length && canMake(letters, word))
    .sort(longestFirst)

// Six letters from a six-letter word that makes plenty of others.
export function makeLetters(rnd: () => number): { letters: string[]; answers: string[] } {
  const sixes = lexicon().sixes
  let best: { letters: string[]; answers: string[] } = { letters: [], answers: [] }
  for (let tries = 0; tries < 24 && best.answers.length < 18; tries++) {
    const word = sixes[Math.floor(rnd() * sixes.length)] ?? "planet"
    const answers = anagramsOf(word)
    if (answers.length > best.answers.length) best = { letters: shuffled(word.split(""), rnd), answers }
  }
  return best
}

export function checkAnagram(letters: readonly string[], word: string, found: readonly string[]): Verdict {
  if (word.length < 3) return "short"
  if (found.includes(word)) return "repeat"
  if (!canMake(letters, word)) return "letters"
  if (!isWord(word)) return "unknown"
  return "ok"
}

export const anagramPoints = (word: string): number => [0, 0, 0, 1, 2, 4, 7][Math.min(6, word.length)] ?? 7

// ---------- A turn at words ----------

// The bot's words for a turn: a share of the answers, short ones likelier,
// capped so a person can beat it.
export function botWords(answers: readonly string[], share: number, cap: number, rnd: () => number): string[] {
  const count = Math.min(cap, Math.max(1, Math.round(answers.length * share)))
  return answers
    .map(word => ({ word, rank: word.length + rnd() * 3 }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, count)
    .map(each => each.word)
}

type WordKind = "wordhunt" | "anagrams"
// ready: the next turn waits for a key, its letters hidden; play: a turn
// runs; over: both have played.
type WordGame = {
  kind: WordKind
  n: number
  letters: string[]
  answers: string[]
  phase: "ready" | "play" | "over"
  turn: Side
  found: [string[], string[]]
  points: [number, number]
  typed: string
  // The squares lit by a drag, or by the bot's last word.
  path: number[]
  left: number
  note: string
  // The bot's words still to play this turn, and the turn time until the next.
  plan: string[]
  wait: number
}

const TURN_MS: Readonly<Record<WordKind, number>> = { wordhunt: 80000, anagrams: 60000 }
// The bot's turn runs this many times faster than the clock, so nobody
// waits a whole turn for it.
const BOT_SPEED = 8
const botGap = (g: WordGame, rnd: () => number) => (g.kind === "wordhunt" ? 3000 + rnd() * 5000 : 3000 + rnd() * 4000)

function newWordGame(s: State, kind: WordKind, rnd: () => number): WordGame {
  const n = s.w >= 96 && s.h >= 30 ? 5 : 4
  const made = kind === "wordhunt" ? makeGrid(n, rnd) : makeLetters(rnd)
  return { kind, n, letters: made.letters, answers: made.answers, phase: "ready", turn: 0, found: [[], []], points: [0, 0], typed: "", path: [], left: TURN_MS[kind], note: "", plan: [], wait: 0 }
}

function startTurn(s: State, g: WordGame, side: Side, rnd: () => number): void {
  g.phase = "play"
  g.turn = side
  g.typed = ""
  g.path = []
  g.note = ""
  g.left = TURN_MS[g.kind]
  if (s.mode === "bot" && side === 1) {
    g.plan = g.kind === "wordhunt" ? botWords(g.answers, 0.3, 14, rnd) : botWords(g.answers, 0.35, 9, rnd)
    g.wait = botGap(g, rnd)
  }
}

function endTurn(s: State, g: WordGame, rnd: () => number): void {
  if (g.turn === 0) {
    if (s.mode === "bot") startTurn(s, g, 1, rnd)
    else {
      g.phase = "ready"
      g.turn = 1
      g.typed = ""
      g.path = []
      g.note = ""
    }
    return
  }
  g.phase = "over"
  g.typed = ""
  g.path = []
  const [left, right] = g.points
  const winner = left > right ? 0 : right > left ? 1 : -1
  if (winner >= 0) s.wins[winner as Side]++
  g.note = winner < 0 ? `a draw at ${left}` : `${says(whoOf(s.mode, winner as Side), "win")} ${Math.max(left, right)}–${Math.min(left, right)}`
}

function submit(s: State, g: WordGame, word: string): Verdict {
  const found = g.found[g.turn]
  const verdict = g.kind === "wordhunt" ? checkHunt(g.letters, g.n, word, found) : checkAnagram(g.letters, word, found)
  if (verdict === "ok") {
    const points = g.kind === "wordhunt" ? huntPoints(word) : anagramPoints(word)
    found.push(word)
    g.points[g.turn] += points
    g.note = `${s.mode === "bot" && g.turn === 1 ? "bot: " : ""}${word.toUpperCase()} +${points}`
  } else g.note = `${word.toUpperCase()}: ${VERDICTS[verdict]}`
  g.typed = ""
  g.path = []
  return verdict
}

function typeLetter(g: WordGame, letter: string): boolean {
  if (g.typed.length >= (g.kind === "anagrams" ? g.letters.length : 12)) return false
  if (g.kind === "anagrams" && !canMake(g.letters, g.typed + letter)) {
    g.note = `no ${letter.toUpperCase()} left`
    return true
  }
  g.typed += letter
  g.path = []
  return true
}

function wordKey(s: State, g: WordGame, key: string, rnd: () => number): boolean {
  if (g.phase === "over") {
    if (key !== "r") return false
    s.word = newWordGame(s, g.kind, rnd)
    return true
  }
  const letter = key.length === 1 && key >= "a" && key <= "z" ? key : undefined
  if (g.phase === "ready") {
    startTurn(s, g, g.turn, rnd)
    if (letter !== undefined) typeLetter(g, letter)
    return true
  }
  if (s.mode === "bot" && g.turn === 1) return false
  if (letter !== undefined) return typeLetter(g, letter)
  if (key === "backspace" || key === "delete") {
    g.typed = g.typed.slice(0, -1)
    g.path = []
    return true
  }
  if (isSpace(key)) {
    if (g.kind === "anagrams") g.letters = shuffled(g.letters, rnd)
    g.typed = ""
    g.path = []
    return true
  }
  if (isEnter(key)) {
    if (g.typed !== "") submit(s, g, g.typed)
    return true
  }
  return false
}

function tickWord(s: State, g: WordGame, rnd: () => number): boolean {
  if (g.phase !== "play") return false
  const isBot = s.mode === "bot" && g.turn === 1
  const step = TICK * (isBot ? BOT_SPEED : 1)
  g.left -= step
  if (isBot) {
    g.wait -= step
    while (g.wait <= 0 && g.plan.length > 0 && g.left > 0) {
      const word = g.plan.shift() ?? ""
      submit(s, g, word)
      if (g.kind === "wordhunt") g.path = pathOf(g.letters, g.n, word) ?? []
      g.wait += botGap(g, rnd)
    }
  }
  if (g.left <= 0) {
    g.left = 0
    endTurn(s, g, rnd)
  }
  return true
}

// Where the word hunt's grid and its panel sit: square tiles of up to three
// rows, a column apart.
function huntPlace(s: State, g: WordGame): { n: number; th: number; tw: number; gx: number; left: number; top: number; panel: number; panelW: number; gridW: number } {
  const n = g.n
  const th = clamp(Math.floor((s.h - 5) / n), 1, 3)
  const tw = th === 1 ? 3 : 2 * th + 1
  const gx = 1
  const gridW = n * tw + (n - 1) * gx
  const panelW = clamp(s.w - gridW - 8, 18, 48)
  const left = Math.max(1, Math.floor((s.w - gridW - 3 - panelW) / 2))
  const top = 1 + Math.max(1, Math.floor((s.h - 2 - n * th) / 2))
  return { n, th, tw, gx, left, top, panel: left + gridW + 3, panelW, gridW }
}

function huntCellAt(s: State, g: WordGame, e: ClientPointerEvent): number | undefined {
  const at = huntPlace(s, g)
  const dx = e.x - at.left
  const dy = e.y - at.top
  if (dx < 0 || dy < 0 || dx % (at.tw + at.gx) >= at.tw) return undefined
  const column = Math.floor(dx / (at.tw + at.gx))
  const row = Math.floor(dy / at.th)
  return column < at.n && row < at.n ? row * at.n + column : undefined
}

// The anagram tiles: the letters in a row, wide as fits.
function anagramPlace(s: State, g: WordGame): { th: number; tw: number; gap: number; left: number; top: number } {
  const count = Math.max(1, g.letters.length)
  const th = s.h >= 20 ? 3 : 2
  const gap = 2
  const tw = clamp(Math.floor((s.w - 4 - (count - 1) * gap) / count), 3, 2 * th + 1)
  const width = count * tw + (count - 1) * gap
  return { th, tw, gap, left: Math.max(0, Math.floor((s.w - width) / 2)), top: Math.max(2, Math.floor((s.h - 16) / 2)) }
}

function wordPointer(s: State, g: WordGame, e: ClientPointerEvent, rnd: () => number): boolean {
  if (g.phase === "ready") return e.type === "down" ? wordKey(s, g, " ", rnd) : false
  if (g.phase !== "play" || (s.mode === "bot" && g.turn === 1)) return false
  if (g.kind === "anagrams") {
    if (e.type !== "down") return false
    const at = anagramPlace(s, g)
    const dx = e.x - at.left
    if (dx < 0 || e.y < at.top || e.y >= at.top + at.th || dx % (at.tw + at.gap) >= at.tw) return false
    const letter = g.letters[Math.floor(dx / (at.tw + at.gap))]
    return letter === undefined ? false : typeLetter(g, letter)
  }
  const cell = huntCellAt(s, g, e)
  const spell = () => {
    g.typed = g.path.map(each => g.letters[each] ?? "").join("")
  }
  if (e.type === "down") {
    if (cell === undefined) return false
    g.path = [cell]
    spell()
    return true
  }
  if (e.type === "move" && e.button === "left" && g.path.length > 0 && cell !== undefined) {
    const last = g.path[g.path.length - 1] ?? -1
    if (cell === last) return false
    if (cell === g.path[g.path.length - 2]) {
      g.path.pop()
      spell()
      return true
    }
    if (g.path.includes(cell) || !touches(last, cell, g.n)) return false
    g.path.push(cell)
    spell()
    return true
  }
  if (e.type === "up" && g.path.length > 0) {
    if (g.typed !== "") submit(s, g, g.typed)
    return true
  }
  return false
}

type TileLook = { tile: string; lit: string; head: string; ink: string; litInk: string; used: string }
const TILE_LIGHT: TileLook = { tile: "#e9dcc0", lit: "#e9bf5f", head: "#d9a23a", ink: "#3d3832", litInk: "#3d3832", used: "#f0e9da" }
const TILE_DARK: TileLook = { tile: "#2d313b", lit: "#8a6d2c", head: "#b38a33", ink: "#eee7da", litInk: "#14161b", used: "#1e2128" }

const clockOf = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

// Words laid out in columns from (x, y), as many rows as there are; the
// last cell says how many more did not fit.
function wordColumns(c: Canvas, words: readonly string[], x: number, y: number, width: number, rows: number, ink: string): void {
  if (rows <= 0 || width <= 0) return
  const column = Math.max(4, ...words.map(word => word.length + 2))
  const across = Math.max(1, Math.floor(width / column))
  const room = across * rows
  const shown = words.length > room ? words.slice(0, room - 1) : words
  shown.forEach((word, i) => write(c, x + (i % across) * column, y + Math.floor(i / across), word, ink))
  if (words.length > room) write(c, x + ((room - 1) % across) * column, y + rows - 1, `+${words.length - shown.length}`, ink, undefined, true)
}

// The timer as a bar of cells, filled in the side's colour, and the time.
function timerBar(c: Canvas, x: number, y: number, width: number, left: number, total: number, color: string, look: Palette): void {
  const label = ` ${clockOf(left)}`
  const bar = Math.max(1, width - label.length)
  const filled = Math.round((bar * clamp(left, 0, total)) / total)
  for (let k = 0; k < bar; k++) put(c, x + k, y, " ", "", k < filled ? color : look.frame)
  write(c, x + bar, y, label, look.strong, undefined, true)
}

function drawHunt(c: Canvas, s: State, g: WordGame, look: Palette, dark: boolean): void {
  const tiles = dark ? TILE_DARK : TILE_LIGHT
  const at = huntPlace(s, g)
  const p = pixels(at.gridW, 2 * at.n * at.th)
  const isHidden = g.phase === "ready"
  const lit = g.path.length > 0 ? g.path : g.typed === "" ? [] : (pathOf(g.letters, g.n, g.typed) ?? [])
  const head = lit[lit.length - 1]
  for (let cell = 0; cell < at.n * at.n; cell++) {
    const x = (cell % at.n) * (at.tw + at.gx)
    const y = Math.floor(cell / at.n) * at.th * 2
    const height = at.th === 1 ? 2 : 2 * at.th - 1
    const color = cell === head ? tiles.head : lit.includes(cell) ? tiles.lit : tiles.tile
    rect(p, x, y, at.tw, height, color)
    if (at.th > 1) for (const [cx, cy] of [[x, y], [x + at.tw - 1, y], [x, y + height - 1], [x + at.tw - 1, y + height - 1]] as const) dot(p, cx, cy, "")
  }
  blit(c, p, at.left, at.top)
  if (!isHidden) {
    for (let cell = 0; cell < at.n * at.n; cell++) {
      const x = at.left + (cell % at.n) * (at.tw + at.gx) + Math.floor(at.tw / 2)
      const y = at.top + Math.floor(cell / at.n) * at.th + (at.th === 3 ? 1 : 0)
      put(c, x, y, (g.letters[cell] ?? "").toUpperCase(), lit.includes(cell) ? tiles.litInk : tiles.ink, undefined, true)
    }
  }
  drawWordPanel(c, s, g, look, at.panel, at.top, at.panelW, Math.max(1, s.h - 1 - at.top))
}

function drawAnagrams(c: Canvas, s: State, g: WordGame, look: Palette, dark: boolean): void {
  const tiles = dark ? TILE_DARK : TILE_LIGHT
  const at = anagramPlace(s, g)
  const width = g.letters.length * at.tw + (g.letters.length - 1) * at.gap
  const p = pixels(width, 2 * at.th)
  // The letters the typed word has taken show spent.
  const spent = new Map<string, number>()
  for (const letter of g.typed) spent.set(letter, (spent.get(letter) ?? 0) + 1)
  const isSpent = g.letters.map(letter => {
    const left = spent.get(letter) ?? 0
    if (left <= 0) return false
    spent.set(letter, left - 1)
    return true
  })
  g.letters.forEach((_, i) => {
    const x = i * (at.tw + at.gap)
    rect(p, x, 0, at.tw, 2 * at.th - 1, isSpent[i] === true ? tiles.used : tiles.tile)
    for (const [cx, cy] of [[x, 0], [x + at.tw - 1, 0], [x, 2 * at.th - 2], [x + at.tw - 1, 2 * at.th - 2]] as const) dot(p, cx, cy, "")
  })
  blit(c, p, at.left, at.top)
  const letterRow = at.top + (at.th === 3 ? 1 : 0)
  if (g.phase !== "ready") g.letters.forEach((letter, i) => put(c, at.left + i * (at.tw + at.gap) + Math.floor(at.tw / 2), letterRow, letter.toUpperCase(), isSpent[i] === true ? look.ink : tiles.ink, undefined, true))
  // The word so far, a slot under each tile.
  const typedRow = at.top + at.th + 1
  for (let i = 0; i < g.letters.length; i++) {
    const x = at.left + i * (at.tw + at.gap)
    const letter = g.typed[i]
    for (let k = 0; k < at.tw; k++) put(c, x + k, typedRow, " ", "", letter === undefined ? look.frame : tiles.lit)
    if (letter !== undefined) put(c, x + Math.floor(at.tw / 2), typedRow, letter.toUpperCase(), tiles.litInk, undefined, true)
  }
  const panelTop = typedRow + 2
  drawWordPanel(c, s, g, look, Math.max(1, at.left), panelTop, Math.min(s.w - 2, Math.max(width, 40)), s.h - 1 - panelTop, true)
}

// The turn's side panel: whose turn and points, the clock, the word typed,
// the last verdict, and the words found so far.
function drawWordPanel(c: Canvas, s: State, g: WordGame, look: Palette, x: number, y: number, width: number, rows: number, isBelow = false): void {
  const who = whoOf(s.mode, g.turn)
  const color = g.turn === 0 ? look.p1 : look.p2
  if (g.phase === "ready") {
    const next = whoOf(s.mode, g.turn)
    const line = g.turn === 1 ? `${next}'s turn · ${whoOf(s.mode, 0)} looks away` : `${next}: ${TURN_MS[g.kind] / 1000} s to find words`
    write(c, x, y, line.slice(0, width), color, undefined, true)
    write(c, x, y + 1, "a key starts the clock".slice(0, width), look.strong)
    write(c, x, y + 3, (g.kind === "wordhunt" ? "words of 3+ letters along touching squares" : "words of 3 to 6 letters from the six").slice(0, width), look.ink)
    return
  }
  write(c, x, y, `${who} · ${g.points[g.turn]} points${s.mode === "bot" && g.turn === 1 ? " · sped up" : ""}`.slice(0, width), color, undefined, true)
  timerBar(c, x, y + 1, Math.min(width, 30), g.left, TURN_MS[g.kind], color, look)
  let line = y + 2
  if (!isBelow) {
    write(c, x, y + 3, `› ${g.typed.toUpperCase()}${s.mode === "bot" && g.turn === 1 ? "" : "_"}`.slice(0, width), look.strong, undefined, true)
    line = y + 4
  }
  write(c, x, line, g.note.slice(0, width), look.ink)
  wordColumns(c, g.found[g.turn], x, line + 2, width, Math.max(0, y + rows - line - 2), look.strong)
}

// Both turns played: each side's words and points, then the ones both missed.
function drawWordOver(c: Canvas, s: State, g: WordGame, look: Palette): void {
  const x = 2
  const width = s.w - 4
  centre(c, 2, `${g.note} · r plays again`, look.strong, undefined, true)
  let y = 4
  const rowsLeft = () => s.h - 2 - y
  const section = (title: string, words: readonly string[], color: string, share: number) => {
    if (rowsLeft() <= 0) return
    write(c, x, y, title.slice(0, width), color, undefined, true)
    y++
    const column = Math.max(4, ...words.map(word => word.length + 2))
    const across = Math.max(1, Math.floor(width / column))
    const rows = Math.min(Math.ceil(words.length / across), Math.max(1, Math.floor(rowsLeft() * share)))
    wordColumns(c, words, x, y, width, rows, look.strong)
    y += rows + 1
  }
  for (const side of [0, 1] as const) section(`${whoOf(s.mode, side)} · ${g.points[side]} points · ${g.found[side].length} words`, g.found[side], side === 0 ? look.p1 : look.p2, 0.4)
  const missed = g.answers.filter(word => !g.found[0].includes(word) && !g.found[1].includes(word))
  section(`missed by both · ${missed.length}`, missed, look.ink, 1)
}

const wordHint = (g: WordGame | undefined, kind: WordKind): string => {
  if (g?.phase === "over") return "r plays again · 1 bot · 2 duo · one turn each, most points wins"
  if (g?.phase === "ready") return "a key starts the turn · 1 bot · 2 duo · one turn each, most points wins"
  return kind === "wordhunt"
    ? "type or drag letters · Enter submits · backspace deletes · 1 bot · 2 duo · r once it ends"
    : "Enter submits · backspace deletes · space shuffles · 1 bot · 2 duo · r once it ends"
}

// ---------- The module ----------

const TITLES: Readonly<Record<GameId, string>> = { seabattle: "Sea battle", mancala: "Mancala", wordhunt: "Word hunt", anagrams: "Anagrams" }

function ensure(s: State): void {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return
  const rnd = random(s)
  if (s.game === "seabattle") s.sea ??= newSea(s, rnd)
  if (s.game === "mancala") s.kalah ??= newKalah(s)
  if ((s.game === "wordhunt" || s.game === "anagrams") && s.word?.kind !== s.game) s.word = newWordGame(s, s.game, rnd)
}

function restart(s: State): void {
  s.sea = undefined
  s.kalah = undefined
  s.word = undefined
  ensure(s)
}

// The top row's right side, longest first: the first that fits is drawn.
function status(s: State): string[] {
  const [a, b] = namesOf(s.mode)
  const [w0, w1] = s.wins
  if (s.game === "seabattle" && s.sea) {
    const sea = s.sea
    const ships = sea.phase === "place" || sea.phase === "cover" ? "" : ` · ships afloat ${afloat(sea.boards[0], sea.n)}–${afloat(sea.boards[1], sea.n)}`
    return [`${a} ${w0} · ${w1} ${b} won${ships}`, `${a} ${w0} · ${w1} ${b}`, `${w0}–${w1}`]
  }
  if (s.game === "mancala" && s.kalah) {
    const [g0, g1] = s.kalah.games
    return [`${a} ${g0} · ${g1} ${b} games · first to ${FIRST_TO} · matches ${w0}–${w1}`, `${a} ${g0} · ${g1} ${b} · first to ${FIRST_TO}`, `${g0}–${g1}`]
  }
  if (s.word) {
    const g = s.word
    const [p0, p1] = g.points
    const time = g.phase === "play" ? ` · ${clockOf(g.left)}` : ""
    return [`${a} ${p0} · ${p1} ${b}${time} · rounds ${w0}–${w1}`, `${a} ${p0} · ${p1} ${b}${time}`, `${p0}–${p1}`]
  }
  return []
}

function hintOf(s: State): string {
  if (s.game === "seabattle") return seaHint(s.sea)
  if (s.game === "mancala") return kalahHint
  return wordHint(s.word, s.game)
}

function draw(surface: Surface, s: State, dark: boolean): RenderElement {
  const look = dark ? DARK : LIGHT
  const c = canvas(s.w, s.h, look.ground)
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) {
    smallNote("Make the pane a little bigger to play.", s.w, s.h).forEach((text, y) => write(c, 0, y, text, look.ink))
    return render(surface, c, look.ground)
  }
  if (s.game === "seabattle" && s.sea) drawSea(c, s, s.sea, look, dark)
  if (s.game === "mancala" && s.kalah) drawKalah(c, s, s.kalah, look, dark)
  if (s.word?.phase === "over") drawWordOver(c, s, s.word, look)
  else if (s.word?.kind === "wordhunt") drawHunt(c, s, s.word, look, dark)
  else if (s.word?.kind === "anagrams") drawAnagrams(c, s, s.word, look, dark)
  frameRows(c, look, TITLES[s.game], status(s), hintOf(s))
  return render(surface, c, look.ground)
}

// ---------- The clock ----------

// How often the game ticks, or 0 when nothing in it moves by itself: only a
// word turn's clock and the bot's pause before it moves.
function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.w < MIN_COLUMNS || s.h < MIN_ROWS) return 0
  if (s.game === "seabattle") return (s.sea?.wait ?? 0) > 0 ? TICK : 0
  if (s.game === "mancala") return (s.kalah?.wait ?? 0) > 0 && s.kalah?.phase === "play" ? TICK : 0
  return s.word?.phase === "play" ? TICK : 0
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
  if (!surface.isWindowFocused) return false
  const rnd = random(s)
  if (s.game === "seabattle" && s.sea) return tickSea(s, s.sea, rnd)
  if (s.game === "mancala" && s.kalah) return tickKalah(s, s.kalah, rnd)
  if (s.word) return tickWord(s, s.word, rnd)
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
}

function onKey(s: State, e: ClientKeyEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS || e.ctrl === true || e.meta === true) return false
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  if (key === "1" || key === "2") {
    s.mode = key === "1" ? "bot" : "duo"
    s.wins = [0, 0]
    restart(s)
    return true
  }
  ensure(s)
  const rnd = random(s)
  if (s.game === "seabattle" && s.sea) return seaKey(s, s.sea, key, rnd)
  if (s.game === "mancala" && s.kalah) return kalahKey(s, s.kalah, key, rnd)
  if (s.word) return wordKey(s, s.word, key, rnd)
  return false
}

function onPointer(s: State, e: ClientPointerEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  ensure(s)
  const rnd = random(s)
  if (s.game === "seabattle" && s.sea) return seaPointer(s, s.sea, e, rnd)
  if (s.game === "mancala" && s.kalah) return kalahPointer(s, s.kalah, e, rnd)
  if (s.word) return wordPointer(s, s.word, e, rnd)
  return false
}

type Asked = { game: GameId; ask: number; seed: number | undefined; dark: boolean }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { game?: unknown; ask?: unknown; seed?: unknown; dark?: unknown }) : {}
  const game = GAMES.find(each => each === p.game) ?? "seabattle"
  // With no word on the window's look, the dark one.
  return { game, ask: typeof p.ask === "number" ? p.ask : 0, seed: typeof p.seed === "number" ? p.seed : undefined, dark: typeof p.dark === "boolean" ? p.dark : true }
}

// A new size keeps the game when it still fits: a ten-square sea that no
// longer fits starts again on eight.
function refit(s: State, w: number, h: number): void {
  s.w = w
  s.h = h
  if (s.sea && s.sea.n > seaSizeFor(w, h)) s.sea = undefined
  ensure(s)
}

const Turns: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface, [MAX_COLUMNS, MAX_ROWS])
  let s = surface.state
  if (s === undefined) {
    s = { game: asked.game, ask: asked.ask, seed: asked.seed ?? freshSeed(), w, h, mode: "bot", wins: [0, 0], n: 0 }
    ensure(s)
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.onPointer(e => act(surface, st => onPointer(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || asked.game !== s.game || w !== s.w || h !== s.h) {
    // Play pressed again, another game, or a new size: a new state, drawn now.
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    if (w !== next.w || h !== next.h) refit(next, w, h)
    if (asked.ask !== next.ask || asked.game !== next.game) {
      if (asked.game !== next.game) next.wins = [0, 0]
      next.ask = asked.ask
      next.game = asked.game
      restart(next)
    }
    next.n++
    s = next
    surface.setState(s)
  }
  sync(surface, s)
  return draw(surface, s, asked.dark)
}

export default Turns

// ---------- The words ----------

const WORDS_PACKED =
  "0aah1back4us3lone3ndon3shed3te5d5s4ing2bey5s3ot5s2domen3uct6s2et4s4ted2hor5s2ide5d5s4ing3lity2ject2laze3e4r4st3y2oard3de5s3lish3rt5ed5s3und6s4t3ve2reast3idge3oad3upt2s3cess4ond3ence5t6s3olve4rb6s3tain3urd2use5d5r6s5s4ing5ve3t4s4ted3zz2ysmal4s5es1cacia6s3deme6y2cede6d6s4nt6s4pt6s4ss3laim3ord6s4st6s4unt3rue6d6s3use6d6r6s2e3d3rbic3s3tate2he4d4s3ieve4ng3y2id4ic5ty4ly4s3ng2ne2olyte3rn5s2quire5t6s2re4age4s3id3obat4nym4ss3ylic2t3ed3ing4on6s4ve3or5s3ress3s3ual5ry2uity3men3te5ly1dage5s3mant3pt5ed6r5or5s2d3ed4r5s3ict6s4ng3ress3s3uce6d6s2ept5ly5s2here6d6s2ieu5s2join6s4urn3unct4st6s2miral5e6d6r6s4t5s2o3be3pt5ed6r5s3re5d5s4ing4n5ed5s2rift3oit2s2ult5s2vance3ent4rb6s5se5t6s3ice4se6d6r6s5or1egis2rate6d6s3ial6s3obic4sol1far2fable6y4ir6s3ect6s3irm6s4x5ed6s3lict3ord6s3ront2ghan6s2ield3re2loat2oot3ul2raid3esh2t3er5s1gain5st3pe3r3ve2e3d3ing3ncy4da6s4t5s3s2hast2ile4ity3ng3tate2low2o3nies5ze4y2ree5d5s3ound1ha2ead3m2old1id3e4d4s3ing3s2l3ed3ing3ment3s2m3ed3ing3less3s2r3bag6s3ed3fare4low3ier5st4ly4ng6s3less4ift5ne4ock3mail5n3port3s4hip3time3way6s3y2sle5s1jar1kin1larm5ed5s3s2beit3ino6s3um5in5s2chemy3ohol4ve6s2der5s2e3rt5ed5ly5s3s2falfa2gae4l3ebra2ias5es3bi5s3en5s3ght6s4n5ed5s3ke3mony3ve2kali6s2l3ay5ed5s3ege6d6s4rgy4y5s3ied5s3ot5s4w5ed5s4y5ed5s3ude6d6s4re3y4ing2manac3ond6s4st3s2oe4s3ft3ha3ne4g3of3ud2pha5s3ine6s2ready3ight2so2tar5s3er5ed5s3o4s2um4na6e5i5us4s2ways1malgam3ss5ed6s3teur3ze5d5s4ing2ber3ient4t3le5d5s4ing3ush2en4d5ed5s4ity2iable6y3d4st3ss3ty2mo4nia2nesia5ty2oeba6s3k3ng5st3ral4ous3unt6s2p3ere6s3le4ify4y3s3utee2ulet6s3se5d5s4ing1naemia3gram3log6s6y4yse6t5ze3rchy3tomy2chor6s5vy3ient2d3roid2emia5c4one3w2gel5ic5s4r5ed5s3ina3le5d5r6s5s4ing3rier5ly4y3st3uish4lar2imal6s5te4us3se5ed2kle5s2nals3ex5ed6s3oy5ed5s3ual6s4ity4l5s2oint6s3maly3rak6s3ther2swer6s2t3acid3e4d4ing4nna4s3hem6s4ill4rax3i4cs4gen4que4s3ler6s3onym3s4y2vil5s2xiety4ous2y3body3how3more3one3time3way6s1orta5s4ic1pace3rt3thy2e3d3s3x4es2hid5s2iece3ng2lenty3omb2ogee6s3logy3stle2p3all6s4rel3eal6s5r6s5se4nd6s3laud4e5s4ied6s4y3oint3rise4ove3s2ricot3on5s4pos2se4s2t3ly1quaria4tic3eous3ifer1rable2biter2c3ade6s4ne3ed3h4aic4ed5r6s6y5s4ing5ve4ly4way3ing3s3tic2dent3or3uous2e3a4s3na5s3s2gon3ue5d5s4ing2ia4s3d3se5n5s4ing2k2m3ada6s3band3ed3ful6s3hole3ies4ng3or5ed6r5s5y3pit6s3rest3s3y2oma5s3se3und4sal5e6d6s2raign4nge4y5ed5s3ears4st6s3ival5e6d6s3ow5s2senal5ic3on2t3ery3icle4san5t6e6s3s4y3work3y2ugula1scend6s5t6s4tic3ribe2exual2h3amed3en4s3ore3ram6s3tray2ide5s2k3ance3ed4w3ing3s2leep2pect6s4n5s3halt3ire6d6s5in2sail6s4ult4y5ed5s3ent6s4rt6s4ss4t5s3ign6s4st6s3uage4me6d6s4re6d6s2thma3ound3ray4ide3ute2under2ylum6s1te3lier2heism6t3lete2las5es2oll5s3m4ic4s3ne5d5s4ing3p2rium6s3ophy2tach6e5k6s4in6s3empt4nd6s4st6s3ic5s4re6d3ract3uned1uburn2ction2dible6y4o4t5ed5or5s2ger5s3ment3ur5ed5s4st2nt4ie6s4s4y2ra4l5ly4s3ora6s2stere2teur6s3hor6s3ism3o4psy4s3umn6s1vail5ed5s3rice3tar6s2enge6d6r6s4ue6s3r4age4red4s5e4t5ed5s2ian4ry4tor3d4ly3onic2ocado3id5ed5s3w4al6s4ed4ing4s1wait5ed5s3ke5n6s5s4ing3rd5ed5s4e3sh3y2e3d3s4ome2ful5ly2hile2ing2kward2ning6s2oke5n2ry1xe3d3s2ing3om5s3s2le4s1ye3s1zalea6s2ure0baa3ed3ing3s2bble6d6s3e4s3ied5s3oon6s3y4ing4sat5it2ck4ed5r6s4hoe4ing4lit5og4s4up6s3on2d3ass3der5st3e3ge5r6s5s3ly2ffle6d6s2g3el5s3gage4ed4ier5ng4y3pipe3s2h2il4ed4iff5ng4out4s3t4ed4ing4s2ke4d4r5s5y4s3ing2lance3cony3d4er5st4ing4ly3e4d4ful4s3ing3k4ed4ing4s3l4ad6s5st4ed5t6s4ing4oon5t6s4s5ed6s3m4s4y3oney3sam2mboo6s2n3al4na6s3d4age4ed4ied6s5ng5t6s4s4y3e3g4ed5r6s4ing4le6s4s3ish3jo5s3k4ed5r6s4ing4s3ned5r6s4ing3quet3s4hee3ter6s2ptism5ze2r3b4ed5ll5r6s4s3d4s3e4d4ly4r4s5t3f4ed4ing4ly4s3gain4e5d5s4ing3ing4um3k4ed5r4ing4s3ley3maid5n3n4s3on5s4que3rage4ed5l6s5n4ier5ng5o6s4oom3s3ter6s2sal5t3e4d4ly4r4s5t3h4ed5s4ful4ing3ic5s4l4n5g5s4s3k4ed5t6s4ing4s3que6s3s4es4ist4oon3te5d5s4ing5on2t3ch5es3ed3h4e5d5r6s5s4ing4s4tub3on5s3s4man3ted5n6s5r6s6y4ing4le6d6s2uble6s2wdier4y3l4ed4ing4s2y3ed3ing3onet4u5s3s2zaar6s1each5ed6s4on6s3d4ed4ing4s4y3gle6s3k4ed5r6s4s3m4ed4ing4s3n4ed4ing4s3r4d5ed5s4er6s4ing4s3st5ly5s3t4en5r6s4ing4s3u4s4ty3ver6s2bop2came4use3k4on6s4s3ome6s2d3bug6s3ded4ing3evil3lam3pan6s3rock5om3s4ide3time2e3ch5es3f4ed4ier5ng4s4y3hive3line3n3p4ed5r6s4ing4s3r4s3s4wax3t4le6d6s4s2fall6s3ell3it5s3ore2g3an3et5s3gar6s4ed4ing3in5s3onia3s3uile4n2half4ve6d6s3ead6s4ld4st3ind6s3old6s4ove2ige3ng5s2lated3ch5ed6s3ie5d5f6s5s5ve3l4e5s4ied6s4ow6s4s4y3ong6s4ved4w3t4ed4ing4s4way2moan6s3use6d6s2nch5ed6s3d4er6s4ing4s3eath4fit3ign3t3zene2quest2rate6d6s3eft4t5s3m4s3ries4y3serk3th5ed5s2seech4t5s3ide6s4ege3peak4oke3t4ed4ial5ng4ow6s4s2t3a3ray6s3s3ter6s4ing3ween2vel5ed5s3ies3y2ware3itch2yond1ias4ed5s4ing4sed2b3le5s3s2ceps3ker6s3ycle2d3den5r6s4ing3e4d4s3ing3s2er2g3amy3ger5st4ie6s3ot5ed5ry5s3wig6s2ke4d4r5s4s3ing5i6s2le3ge5s3k4ed4ing4s3l4ed5t6s4ing5on4ow6s4s2mbo5s2n3ary3d4er6s4ing4s3ge5d5s4ing4o3ned4ing3s2ofuel3logy3mass3nic3pic6s4sy3tech2ped5s3lane3olar2rch5es3d4ie6d6s4s3th5s2scuit3ect6s3hop6s3on3que6s3tro6s2t3chy3e4s3ing3s3ten5r6s4y2z3arre1lab4bed6r4s3ck5ed6n6r5s3dder4e5s3h3me5d5s4ing3nch4d5er5ly4k5ed6t5ly5s3re5d5s4ing3se4t5ed5s3tant3ze5d5r6s5s4ing2each4k5er5ly4ry4t5ed5s3d3ed5er5s4p5ed6r5s3mish3nd5ed6r5s3ss5ed6s3w2ight6s3mp5s3nd5ed6r5ly5s4k5ed6r5s3p4s3ss4ter3the6r4z5ed6s2oat5ed6r3b4s3c4k5ed5s4s3g4ged6r4s3ke5s3nd5e6r6s5s3od5ed5s4m5ed6r5s4per3ssom3t4ch6y4s4ted6r3use6s3w4er6s4ing4n4out4s4up6s2ubber3e4r4s5t3ff5ed5s3ish3nder4t5ed6r5ly5s3r4b5s4red5y4s4t5ed5s3sh5ed6r6s4ter1oa3r4d5ed6r5s4s3s4t5ed5s3t4er6s4ing4man4s2b3bed4ies5n6g6s4le6d6s4y3cat6s3s4led2d3e4d4s3ice6s4es4ly4ng3s3y2g3ey5ed5s3ged4ing4le6d6s3s3us2il4ed5r6s4ing4s2ld4er5st4ly3ero6s3l4s3ogna3ster3t4ed4ing4s2mb4ard4ed5r6s4ing4s2nanza3d4age4ed4ing4s3e4d4r4s3fire3go5s3ier5st4ng3k4ed5rs4ing4s3net6s3sai3us5es3y2o3bies4y3ed3gie6d6s3ing3k4ed5nd4ie6s5ng4let4s3m4ed5r6s4ing4s3n4s3r4ish4s3s4t5ed6r5s3t4ed5e6s4h5s4ies5ng4leg4s4y3ze5d5r6s5s4ing4y2p3ped4ing3s2rder6s3e4d5om4s3ing3n4e3ough3row6s2som5s3s4ed5s4ier5ly5ng4y2t3anic5y3ch5ed6r6s3h4er6s3s3tle6d6r6s4om6s2udoir3gh5s5t3lder3nce6d6r6s5y4d5ed6r5s4ty3quet3rbon3t4s2vine2w3ed4l5s4r3ing3l4ed5r6s4ing4s3s2x3car6s3ed4r5s4s3ing3wood3y2y3cott3hood3ish3s2zo4s1ra3ce5d5s4ing4ken6t3g4ged4s3id5ed5s4lle4n5ed5s5y4se6d6s3ke5d5s4ing3mble3n4ch4d5ed5s5y3s4h5er5ly4s5es5y3t4s3vado4e5d5ly5r6y5s6t4ing4o3wl5ed6r5s4n5y3y4ed4ing4s3zen6s4ier2each4d5ed5s5th4k5er5s5up4st6s4th6e6s6y3d3ech4d5er5s4ze6d6s5y3vity3w4ed5r6s6y4ing4s2ibe5d5ry5s4ing3ck5ed5s3dal4e5s4ge6d6s4le6d6s3ef5ed6r5ly5s4r5s3g4ade4ht6s4s3m4med4s3ne4g5s4k5s4y3sk5er6t5ly4tle6y3ttle2o3ach4d5en6r5ly5s3cade3gue6s3il5ed6r5s3ke5n5r6s3mide3nco6s4ze6d6s3och4d5ed5s4k5ed5s4m5s3s3th5el6r5s3ught3w4n5ed6r5ie5s4s5e6d6r6s2uise6d6r6s3nch4t3sh5ed6s4que3tal4e5s4ish1ubble6d6s5y2ck4ed5t6s4ing4le6d6s4s3olic2d3ded4ied6s5ng4y3ge5d5s5t6s4ing3s2ff4alo4ed5r6s5t6s4ing4oon4s2g3ged4ies5ng4y3le5r5s3s2ild5er5s5up4t2lb4ous4s3ge5d5s4ing4ur3imia3k4ed4ier5ng4s4y3l4dog4et6s4ied6s5on5sh4pen4s4y3wark2m3ble6d6s3med5r6s4ing3p4ed5r6s4ier5ng4s4y3s2n3ch5ed6s3dle6d6s3gee6s4le6d6r6s3ion6s3k4ed5r6s4ing4s3nies4y3s3t4ed4ing4s2oy4ant4ed4ing4s2rble6d6s3den6s3eau6s3geon5r6s4lar3ial6s4ed5s3ka5s3lap4ier4y3n4ed5r6s4ing5sh4out4s4t3p4ed4ing4s3r4ito4o5s5w6s4s3sar6s4t5s3y4ing2s3boy6s3ed4s3h4ed5l6s5s4ier4y3ied5r5s6t4ly4ng3load3sed4ing3t4ed5r4ier5ng4le6d6s4s4y3y4ing2t3ch5er3ler6s3t4e5d5r6s6y5s4ing4ock5n6s4s2xom2y3back3er5s3ing3out6s3s2zz4ard4ed5r6s5s4ing1ye3s2gone6s2law5s3ine6s2pass2te4s2way5s0cab3al5s4na6s4ret3bage4ie6s4y3er3in5et5s3le5d5s4ing3oose3s2cao3he5d5s5t4ing3kle6d6s3ti4us2d3aver3die6d6s4y3ence4t5s3mium3re5s3s2fe4s2ge4d4s4y3ing2hoots2irn5s2jole6d6s2ke4d4s3ing2lcium3f3iber5re4co4per3l4ed5r6s4ing4ous4s4us3m4ed5r5st4ing4ly4s3oric6e3ve5d5s4ing3ypso2m3e4l5s4o5s4ra6s3p4ed5r6s4ing4s4us4y3s2n3al5s4ry3cel6s5r6s3did5ed6s4le6s4or4y3e4d4s3ine6s5g3ker6s3ned5ry4ier5ng4on6s5t4y3oe5d5s4n5s4py3s3t4ed5en5r6s4ing4o5n6s5r5s3vas6s3yon6s2p3able3e4d4r5ed5s4s3ital3ped4ing3rice3s4ize4ule3tain4ion5ve4or6s4ure2r3amel4t5s4van4way3b4ine4on6s4s3cass3d4ed4iac5ng4s3e4d4en6s5r6s4ful4r5s4s5s3go5es5s3ibou4ng3mine3nage5l3ol5ed6r5s4use3p4ed5t6s4ing4ool4s3ried6r6s5on4ot6s4y3s3t4ed5l6s4ing4on6s5on4s3ve5d5r6s5s4ing2scade3e4d4s3h4ed5s5w6s4ier5ng3ing6s5o6s3k4et6s4s3sava3t4e5r6s5s4ing4le6s4off4s3ual6s2t3alog3ch5er6s5y3er5ed6r5s3fish3hode3ion6s3nap6s4ip3s3tier4le4y3walk2ucus3ght3lk5ed5s3sal4e5d5s4ing4tic3tion2valry3e4at6s4d4man4r5n6s4s3iar4ng4ty3ort6s2w3ed3ing3s1ease5d5s4ing2dar5s3e4d4s3ing2iling2leb5s4ry3l4ar6s4ist4o5s4s2ment6s2nsor6s4ure5s3t4aur4er6s4ral4s4ury2ramic3eal6s3t4ain4ify4s3vix1hafe5d5s4f5ed5s4ing3grin3in5ed5s4r5ed5s4se6s3let6s4ice4k5ed5s5y3mber4ois4p5ed5s3nce6d6l6r6s4ge6d6r6s4nel4t5ed5s3os4tic3p4el6s4ped4s4ter3r4ade4d4ge6d6r6s4iot5ty4m5ed6r5s4red4s4t5ed6r5s3se5d5r6s5s4ing4m5s4sis4te6n3t4eau4s4ted6l6r5y2eap5en6r5ly4t5ed6r5s3ck5ed6r5s5up3ddar3ek5ed5s5y4r5ed5io5s5y4se6s5y4tah3f4s3mist4o3rish4ry4ub6s3ss4t5s3w4ed4ier5ng4s4y2ic4k5en5s3de5d5s4ing3ef5ly5s3ffon3ld4e5s4i5es4l5ed6r5s5y3me5d5ra5s4ing4ney4p5s3n4a4os4s4tz3p4ped6r4s3rp5ed5s3sel6s3t4s3ve5s2oice6r6s4r5s3ke5d5r5s4ing3lera3mp5ed5s3ose6s5y3p4ped6r5y4s3ral4d5s4e5s4izo4tle4us3se5n3w4der4ed4ing4s2rome4nic2ubby3ck5ed5le5s3g4ged4s3m4med5y4p5s4s3nk5s5y3rch4n5ed5s3te5s4ney1iao2cada6s2der5s2gar5s2nch5ed6s3der6s3ema6s2pher6s2rca4le6d6s4uit5s2stern2tadel3e4d4s3ies4ng4zen3rus3y2vic5s4l5ly1lack5ed5s3d3im5ed5s3m4ber4med5y4or6s4p5ed5s4s3n4g5ed6r5s4k5ed5s4s3p4ped6r4s3ret6s4ify5ty3sh5ed6s4p5ed5s4s5ed6s5ic5y3tter3use6s3w4ed4ing4s3y2ean5ed6r5ly5s6e5up4r5ed6r5ly5s4t5s4ve6d6r6s3f4s4t5s3nch3rgy4ic6s4k5ed5s3ver2iche6d6s4k5ed6r5s3ent6s3ff5s3mate5x4b5ed6r5s4e5s3nch4g5s5y4ic6s4k5ed6r5s3p4ped6r4s3que6s2oak5ed5s3bber3ck5ed5s3d4s3g4ged4s3ne5d5s4ing3se5d5ly5r5s6t5t6s4ing4ure3t4h5e6d6s5s4s4ted3ud5ed5s5y4t5ed5s3ve5r5s3wn5ed5s3ying2ub4bed6r4s3ck5ed5s3e4d4s3ing3mp5ed5s4sy3ng4k5ed6r5s5y3ster3tch4ter1oach5ed6s3l4s3rse6n6r3st5al5ed6r5s3t4ed4ing4s3x4ed5s4ing2b3alt3ber4le6d6r6s3ra5s3s3web6s2caine3kier4pit4y3oa5s4nut4on6s2d3a4s3dle6d6s3e4d4s4x3ify4ng2ed4s3rce6d6s3xist2ffee6s5r6s4in6s2g3ency5t3nac6s5te3s2habit3ort6s2iffed3l4ed4ing4s3n4age4ed4ing4s2ke2la4s3d4er5st4ly4s3ic4tis3lage5r6s5te4ect5ge4ide5e6r6s4ude3ogne4n5el5s5y4r5ed5s3t4s3umn6s2ma4s3b4at6s4ed4ine6g4o5s4s3e4dic5y4ly4r5s4s4t5s3fier4ort4y3ic5al5s4ng3ma5nd5s4end6t4it6s4ode5n6s4une5te3p4act5ny5re5ss4el6s5te4ile4lex5y4ort5se6t5te4s4ute3rade2n3cave4eal5de5it5pt5rn6t4h5es5s4ise4oct4ur6s3demn4o5m6s5ne5r6s5s4uct5it3e4d4s3fer6s5ss4ide5ne5rm4orm4use3geal3ical4fer4ng3join4ure3k4ed5r4ing4s3nect5d4ing5ve4ote3quer3s4ent4ign5st4ole5rt4ul6s6t5me3tact5in4end6t5st5xt4ort5ur4rol3vene6t5rt5x5y6s4ict4oy6s2o3ed3ing3k4ed5r6s6y4ie6s5ng4out4s3l4ant4ed5r6s5st4ie6s5ng4ly4s3p4ed5r4ing4s3s3t4s2p3e4d4s3ied5r6s5s4lot4ng4ous3ped5r6s6y4ing3s4e5s3ter6s3y4cat4ing2ral5s3d4ial4on6s4s3e4d4s3ing3k4ed5r4ing4s3n4ea6s5r6s5t6s4ice5er4s4y3ona6s5er3ps5e6s4us3ral6s4ect4ode4upt3sage4et6s3tex2s3ied5r5s6t3mic4os3t4ar6s4ed4ing4ly4s4ume3y4ing2t3erie3s3tage4on6s2uch5ed6s3gar6s4h5ed5s3ld3ncil4sel4t5ed6r5ry5s5y3p4e5s4le6d6s6t4on6s4s3rage4ier4se6d6s4t5ed5ly5s3sin6s3ture2ve4r5ed5s5t6s4s4t5ed5s2w3ard6s3boy6s3ed4r5ed5s3girl3ing3l4ing4s3s2y3ly3ote6s2zied5r5s6t3y4ing1rab4bed5y4s3ck5ed6r5le6y5s3dle6d6s3ft5ed5s5y3g4gy4s3m4med6r4p5ed5on5s4s3ne5d5s4ial5ng5um4k5ed5s5y4ny3ppy3sh5ed6s4s5er5ly3te5d5r6s5s4ing3vat6s4e5d5n5s4ing3wl5ed6r5s3yon6s3ze5d5s4ier6s5ly4y2eak5ed5s5y4m5ed6r5s5y4se6d6s4te6d6s5or3che6s3dit6s4o5s3ed5s4k5s4p5er5s5y3mate3ole6s3pe5s4t3ss4t5ed5s3vice3w4ed4ing4man4s2ib4bed4s3ck5ed6t5s3ed4r5s4s3me5s4p5ed5s4son3nge6d6s4kle6y3ses4is4p5ed6r5ly5s5y3tic6s4ter2oak5ed5s3c4het4k5ed5s4s4us3ne5s4ies4y3ok5ed5s4n5ed6r5s3p4ped4s3quet3ss5ed6r6s5ly3tch3uch4ton3w4bar4d5ed5s4ed4ing4n5ed5s4s2ucial5fy3d4dy4e5ly5r5st3el5er5ly5ty3ise6d6r6s3mb5le6y5s4my4ple3nch6y3sade4h5ed6r6s4t5ed5s5y3tch3x2y3baby3ing3pt5ic5s3stal1ub3e4d4s3ic5le4ng4sm5t6s3s2ckoo6s2ddle6d6s5y2e3d3ing3s2ff4ed4ing4s2ing3sine2ll4ed4ing4s3prit3t4s4ure3vert2min2nning2p3cake3ola6s3ped4ing3s2rable4te6d6s5or3b4ed4ing4s3d4le6d6s4s3e4d4s3few6s3ing4o5s5us3l4ed5r6s4ier5ng4s4y3rant4ent4ied6s4y3se5d5s4ing5ve4or6s6y3t4ail6n4ly4sy3ve5d5s4ing4y2shier5on4y3p4s3s4ed5s4ing3tard4ody5m6s2t3away3back3e4ly4r4st3icle4e5s3lery5t6s3off6s4ut6s3s3ter6s4ing1yanide2borg6s2cle5d5s4ic5ng5st4one2mbal6s2nic5al5s2press2st4s1zar4ist4s0dab3bed4ing4le6d6r6s3s2cha5s2d3dies4y3s2ft4er5st2gger6s2hlia6s2ilies4y3nty3ries4y3s4es4ies4y2le4s3lied6s4y2m3age6d6s4sk3e4s3med4ing5t3p4ed5n6s5r6s5st4ing4ly4s3s4el6s2nce5d5r6s5s4ing3dies4y3ger6s4le6d6s3k2pper4led2re4d4s5ay3ing3k4en6s5r5st4ly3ling3n4ed4ing4s3t4ed4ing4s2sh4ed5s4ing2ta3e4d4s3ing2ub4ed4ing4s3nt5ed5s2wdle6d6s3n4ed4ing4s2y3long3s3time2ze4d3zle6d6s1eacon6s3d4en6s4ly4pan3f4en6s5r5st3l4er6s4ing4s4t3n4s3r4er5st4ly4s4th3th5ly5s2bacle4se6d6s4te6d6r6s3it5ed5s3rief5s3t4or6s4s3ug5s4nk6s4t5ed5s2cade6s4f5s4l5s4y5ed5s3ease4it6s5ve4ncy5t3ibel4de6d6r6s4mal3k4ed4ing4s3laim5re4ine3ode6d6r6s4r5s5um4y5ed5s3ree6d6s4ied6s4y2duce6d6s5t6s2ed4s3jay6s3m4ed4ing4s3p4en6s5r5st4ly3r2face6d6s4me6d6s4ult3eat6s4ct6s4nd6s5se4r5s3iant4cit4ed5s4le6d6s4ne6d6s3late4ect3orm6s3raud5y6s4ost3t4er5st4ly3unct4se6d6s3y4ing2grade4ee6s2ictic3gn5ed5s3ties4y2lay5ed5s3ete6d6s3i4ght4mit4s4ver3ta5s3ude6d6s4ge6d6s4xe3ve5d5s4ing2mand6s3ean6s4rit3ise3o4n5ic5s4s4te6d6s3ur5e5s2n3ial6s4ed5r5s4m5s4zen3ote6d6s3s4e5ly5r5st4ity3t4al4ed4ing5st4s4ure3ude6d6s3y4ing2part6s3end6s3ict6s3lete4ore5y6s3ort6s4se6d6s5it4t5s3rave4ess4ive3th5s3uty2rail6s3bies4y3ide6d6s4ve6d6s3vish2scend6t3ert6s5ve3ign6s4re6d6s4st6s3k4s4top3pair4ise5te4ot6s3sert3tiny4roy2tach4il6s5n6s3ect6s4nte4r5s4st6s3our6s4x5ed6s3ract2value3elop3iant5te4ce6s4l5ed5s4ous4se6d6s3oid4lve4te6d6e6s4ur6s5t2w3y1iagram3l4ect5d4ing4led4og6s4s3mond3per6s3ries5st4y2ce4d4s4y3ing3tate4ion4um6s2d2e3d3hard3s4el6s3t4ary4ed5r6s4ing4s2ffer6s4use2g3est6s3ger6s4ing3it5al5s3nify5ty3ress3s2ke4s2late6d6s3emma3l3ute6d6s2m3e4s3ly3med5r5st4ing3ple6d6s3s2n3ar5s3e4d4r5s4s3g4ed4hy4ier5ng4s4y3ing3ky3ned5r6s4ing3s3t2ocese3de5s3xide5n6s2p3loma3ped5r6s4ing3s2re4ct6s4r4st3t4ied6r6s4y2s3able4rm6s4vow3band5r6s3c4ard4ern4o5rd5s4s4us6s3dain3ease3gust3h4ed5s4ing3k4s3like3mal5y6s4iss3obey4wn6s3pel6s4lay4ose4ute3rupt3s4ect5d5nt4ing3tant4end4ill4ort4urb3use6d2tch5ed6s3her6s3ties4o5s4y2urnal2va4n5s4s3e4d4r5ge5s6e5t6s4s5t6s3ide6d6r6s4ne6d6r6s5g3orce3ulge3vied6s4y2zzier4y1oable2c3ile3k4ed5r6s5t6s4ing4s3s3tor6s2dge5d5r5s4ier5ng4y2e3r4s3s2g3ged4ie6s5ng4one4y3ma5s3s3wood2ilies4y3ng5s2le4d4ful4s3ing3l4ar6s4ed4ies5ng4op6s4s4y3phin2main6s3e4d4s3ino2n3ate6d6s3e3key6s3ned4ing3or5s3s3ut5s2odad6s4le6d6s3m4ed4ing4s3r4man6t4s4way2pe4d4s4y3ing2rk4s4y3m4ant4er6s4s3sal2s3age6s3e4d4s3ing3sier2t3com6s3e4d4s3ing3s3ted4ing2uble6d6s6t5y4t5ed6r5s3gh5s3r4ly3se5d5s4ing2ve4s2wager3dier4y3el5s3n4ed5r6s4ier5ng4s4y3ries4y2ze4d4n5s4s3ing1rab4ber3ft5ed6e6r5s5y3g4ged4on6s5on4s3in5ed6r5s3ke5s3m4a5s4s3nk3pe5d5r6y5s4ing3stic3w4er6s4ing4l5ed5s4n4s2ead5ed5s4m5ed6r5s5t5y4ry3dge6d6r6s3gs3nch3ss5ed6r6s5y3w2ibble3ed4r5s4s5t3ft5ed6r5s3ll5ed5s3nk5er5s3p4ped4s3ve5l6s5n5r6s5s4ing3zzle2oll3ne5d5s4ing3ol5ed5s4p5ed5s5y3p4let4out4ped6r4s3ught3ve5r5s3wn5ed5s4sy2udge6s3g4ged4s3id5s3m4med6r4s3nk5en5s2y3er5s3ing3ly3ness3wall1ual4ism5ty2b3bed4ing3ious3s2cal3hess4ies4y3k4ed4ing4s3t4ing4s2d3e4s3s2e3l4ed4ing4led4s3s3t4s2g3out6s2h2ke4s2ll4ed5r5st4ing4s4y3y2mb4er5st4ly3mies4y3p4ed4ing4s4y2n3ce5s3e4s3g4eon3k4ed4ing4s3ned4ing3s2o3s2pe4d4s3ing3lex2rable3ess3ing2sk4y3t4bin4ed5r6s4ier5ng4pan4s4y2ties4ful3y2vet5s1warf5ed5s4ves2ell5ed6r5s4t2indle1ye3d3ing3s2ing2namic5o6s4sty0each2ger5ly3le5s2r3ache3drum3ful3l4ier4obe4s4y3mark3n4ed5r6s5st4ing4s3plug3ring3s4hot3th5ed6n5ly5s5y3wax2se4d4l5s4s3ier5st4ly4ng3t4ern3y2t3en4r5s5y3ing3s2ves1bb3ed3ing3s2ony1chelon3o4ed5s4ing2lair6s3ipse2ology3nomy2stasy2zema1ddied5s3y4ing2ema2ge4d4s3ier5st4ng3y2ible3ct5s3fice5ed6s4y3t4ed4ing5on4or6s4s2ucate1el3s2rie5r5st4ly1fface6d6s3ect6s3igy3ort6s1gg3ed3head3ing3nog3s2o3s3tism6t2ret5s1ight5h6s5s5y2ther1ject5ed5s1ke3d3s2ing1lapse6d6s3stic3ted4ion2bow5ed5s2der5ly5s4st2ect5ed5or5s3gant4ies4y3ment3vate4en6s2f3in2icit6s3te5s4ism6t3xir6s2k3s2lipse2m3s2ope5d5s4ing2se2ude5d5s4ing3sive2ves1mail5ed5s3nate2balm6s4rgo5k6s4ssy3ed5s4r5s3lem6s3ody4ss3race4oil4yo6s2cee5d5s2erald4ge6d6s4y2igre6s3nent3r4ate4s3t4s4ted2otion5ve2pathy3eror3ire6s3loy6s3ower3ress3tied6r6s4y2u3late3s1nable6d6s3ct5ed5s3mel6s2case6d6s3hant3lave4ose3ode6d6s4re6s3rypt2d3ear6s4d4mic3game3ing6s4ve6s3less3orse4w5ed5s3s3ure6d6s2ema5s4ies4y3rgy2fold6s4rce2gage6d6s3ine6s3rave4oss3ulf6s2hance2igma6s2join6s4y5ed5s2large3ist6s4ven2mesh3ity2noble3ui2ough2quiry2rage6d6s3ich3oll6s2sign6s3lave3nare3ue5d5s4ing4re6d6s2tail6s3er5ed5s3huse3ice6d6s4re4tle5y3omb6s3rant5p6s4eat5e6s4ies4opy4ust4y3wine2velop3ied5s4ous3oy5s3y4ing2zyme6s1on3s1paulet2ic4s3gram3sode4tle3taph4het4ome2och5s3xies4y1qual5ed5ly5s4te6d6s5or3ine5ox4p5s4ty1ra3s4e5d5r6s5s4ing4ure2e2ode5d5s4ing3sion3tica2r3and6s5t4tic3ed3ing3or5s3s2satz2udite3pt5ed5s1scape6d6e6s3hew6s3ort6s3row2pouse2say5ed5s3ence2tate6s3eem6s3uary1tch4ed5r5s4ing2ernal2hanol3er3ic5al5s3nic6s3os1ulogy2nuch6s2reka3o4s1vacuee3de5d5s4ing3sion5ve2e3n4ed4ing4ly4s4t5s3r4y3s2ict5ed5s3dent3l4ly4s3nce6d6s2oke5d5s4ing3lve6d6s1we3r3s1xact5ed5ly5s3lt5ed5s3m4ine4ple4s2ceed6s4l5s4pt6s4rpt4ss3ise6d6s4te6d6s3laim4ude3rete3use6d6s2ec4s4ute3mpt6s3rt5ed5s3s2hale6d6s4ust3ibit3ort6s3ume6d6s2ile5d5s4ing3st5ed5s3t4ed4ing4s2odus3tic2pand6s5se3ect6s4l5s4nd6s5se4rt6s3ire6d6s5y3lain4ode5it5re3o4rt6s4s5e6d6s4und3ress3unge2tant3end6s5t3inct3ol5s4rt6s3ra5ct5s4eme4ude2ude5d5s4ing3lt5ed5s1ye3ball4row3d3ing3lash4id6s3s4ore2ing0fab3le5d5s3ric6s2cade6s3e4d4s4t5s3ial6s4le4ng3t4ion4or6s6y4s4ual3ulty2d3e4d4s3ing3s2ecal2il4ed4ing4s4ure3nt5ed6r5ly5s3r4er5st4ies4ly4s4way4y3th5s2jita6s2ke4d4r4s3ing2lcon6s3l4acy4en4ing4out5w4s3se5ly4ify5ty3ter6s2me4d3ily4ne6s3ous2n3atic3cied6r6s4y3fare3g4s3ned4ies5ng4y3s3tasy2r3away3ce5s3e4d4s3ing3m4ed5r6s4ing4s3ther2scia6s5sm6t3hion3t4ed5n6s5r5st4ing4s2t3al5ly3e4d4ful4s3her6s4om6s3igue3s3ten6s5r5st4ier6s4y3uous3wa5s2ucet6s3lt5ed5s5y3na5s2ve4s3or5ed5s2wn4ed4ing4s2x3ed4s3ing2ze4d4s3ing1ear4ed4ful4ing4s3st5ed5s3t4her4s4ure2cal3es2d3eral3ora6s3s2e3ble6r5y3d4bag4er6s4ing4s3l4er6s4ing4s3s3t2ign5ed5s3nt5ed5s3sty2line6s3l4a5s4ed5r6s4ing4ow6s4s3on5s5y3t2male6s3ur5s2n3ce5d5r5s4ing3d4ed5r6s4ing4s3nel3s2ral3ment3n4s3ret6s4ied6s4y3tile3vent4or5ur2ss4ed5s4ing3ter6s4ive4oon2ta4l3ch5ed6s3e4d4s3id4ng4sh3ter6s3us5es2ud4al4ed4ing4s2ver5ed5s2w3er4st2z1iance6e6s3sco6s3t4s2b3bed5r6s4ing3er5s3re5s4ous3s2ckle3tion2ddle6d6r6s3get6s6y2efdom3ld5ed6r5s3nd5s3rce6r4ier4y3sta6s2fteen4h5s4ies4y2g3ht5er5s3ment3s3ure6d6s2lch5ed6s3e4d4s4t5s3ial4ng3l4ed5r6s5t6s4ies5ng4s4y3m4ed4ier5ng4s4y3ter6s4h5y2n3agle4l5e6s5ly5s4nce3ch5es3d4er6s4ing4s3e4d4ly4r5y4s5se5t3ger6s3icky4ng4sh4te3s2r3e4arm4d4fly4man4s3ing3m4ed5r5st4ing4ly4s3s4t5ly5s2scal3h4ed5r6s6y5s4ier5ng4net4y3sile5on4ure3t4ful4s2t3ful3ness3s3ted5r5st4ing2ve4r5s4s2x3ated3ed5ly4r5s4s3ing3ture2zz4ed5s4ier5ng4le6d6s4y1jord5s1lab4by3ccid4k5s3g4ged4s3il5ed5s4r3k4e5d5s4ing4y3me5d5s4ing3n4ge6s4k5ed5s4nel4s3p4ped6r4s3re5d5s4ing3sh5ed6r6s5y4k5s3t4bed4ly4s4ten6r3unt6s3vor6s3w4ed4s3x3y4ed4ing4s2ea4s3ck5ed5s3d3e4ce6d6s4ing4s4t5s3sh5ed6s5ly5y3w3x4ed5s4ing2ick5ed6r5s3ed4r5s4s3ght6s6y3msy3nch4g5s4t5s3p4ped6r4s3rt5ed5s5y3t4s4ted2oat5ed5s3ck5ed5s3e4s3g4ged4s3od5ed5s4r5ed5s4zy3p4ped5y4s3ra5l4et6s4id5st3ss5ed6s3tsam3unce4r5ed5s4t5ed5s3w4ed5r6s6y4ing4n4s2u3b4bed4s3e4ncy5t4s3ff5ed5s5y3id5s3ke5s3ng4k5ed5s5y3rry3sh5ed6s4ter3te5d5s4ist4ter3x2y3by5s3er5s3ing1oal4ed4ing4s3m4ed4ing4s4y2b3bed4ing3s2cal3i3us5ed6s2dder2e3s2g3ged4ier5ng4y3horn3ies3s3y2ible6s3l4ed4ing4s3st5ed5s2ld4ed5r6s4ing4s3iage4o5s3k4s5y3lies4ow6s4y2ment6s2nd4ant4er5st4le6d6s5y4ue6s3t4s2od4ie6s4s3l4ed4ing5sh4s3t4age4ed5r4ing4man4s5ie2r3age6d6s4y5s3bade4ear4id6s4ore3ce5d5ps5s4ing3d4ed4ing4s3e4arm4go4ign4leg4man4saw5ee5t6s4ver3feit3gave4e5d5r6s6y5s5t6s4ing5ve4o5es5ne5t3k4ed4ing4s3lorn3m4al6s5t6s4ed5r4ing4s4ula3sake4ook3t4e5s4h4ies5fy4s4une4y3um5s3ward4ent2ssil6s3ter6s2ught3l4ed5r5st4ing4ly4s3nd5ed6r5ry5s3r4s4th6s2wl4s2x3ed4s3hole3ier5st4ng3trot3y2yer5s1racas4tal3gile3il5er5ty3me5d5s4ing3nc5s4k5ed6r5ly5s4tic3t4s3ud5s4ght3y4ed4ing4s3zzle2eak5ed5s5y3ckle3e4bie4d5om4ing4ly4man4r4s5t4way4ze6r6s3ight3nzy3sco6s4h5en6r5ly3t4ful4s4ted2iar5s3dge6s3ed4nd6s4r4s4ze6s3gate4ht6s4id3ll5ed5s5y3nge6d6s3sk5ed5s5y4son3tter3zz5ed6s5y2ock5s3g4s3lic6s3m3nd5s4t5al5ed5s3st5ed5s5y3th5ed5s5y3wn5ed5s3ze5n2ugal3it5ed5s5y3mpy2y3er5s3ing1uchsia3kers2dge5d5s4ing2el4ed4ing4led4s2gue5s2lcrum3fill3l4er5st4y2mble6d6s3e4d4s3ing2n3d4ed4ing4s3eral3gal4i4us3k4ier4s4y3nel6s4ier6s5ly4y2r3ious3l4ed4ing4ong4s3nace4ish3or3red4ier5ng4ow6s4y3s3ther4ive3y2se4d4s3ing4on6s3s4ed5s4ier5ng4y2tile3on5s3ure6s2zz4ier4y0gab3bed4ing4y3le5d5s3s2dget6s2ffe5r5s2g3a3ed4s3ged4ing4le6s3ing3s2iety3ly3n4ed5r6s4ful4ing4s3t4er4s2l3a4s4xy3e4s3l4ant4ed5ry5y6s4ing4on6s5p6s5ws4s3ore3s2mbit6s4le6d6r6s3e4ly4r5s4s3ing3ma5s3ut2nder6s3g4ed4ing4ly4s5ta4way3try2p3e4d4s3ing3s2rage6d6s3b4age4ed4le6d6s3den6s3gle6d6s3ish3land4ic3ment3ner6s5t6s4ish3ret6s3ter6s2s3eous4s3h4ed5s4ing3ket6s3p4ed4ing4s3sed4ier5ng4y3tric2te4d4s4way3her6s3or5s2uche5o6s3dier4y3ge5d5s4ing3nt3ze4y2ve4l5s2wk4ed4ing4s4y2y3er4st3s2ze4bo6s4d4lle4s4tte3ing1ear4box4ed4ing4s2cko5es5s2e3k4s4y3se3zer6s2isha6s2l3atin3d4ing3led4ing3s2m3s2nder6s3e4ra6l5ic4s5is4tic3ial4e5s4tal4us3ome6s3re5s3t4eel4ile4le6r5y4ry4s3uine4s2ology2rm4ane4s3und6s2stalt4ure2t3away3s3ting3up5s2yser6s1hastly2etto6s2ost5ed5ly5s3ul5s1iant5s2be4d4s3ing3lets2ddier4y2ft4ed4ing4s2g3ged4ing4le6d6s3s2ld4ed4ing4s3l4s3t4s2mmick2n3ger6s4ham3kgo3s4eng2raffe3d4ed5r6s4ing4le6d6s4s3l4ie6s5sh4s4y3th5s2st2t3s2ve4n5s4r5s4s3ing2zmo5s3zard1lacial5er3d4der4e5s4ly3m4or5ur3nce6d6s4d5s3re5d5s4ing3ss5es5y3ze5d5s4ing2eam5ed5s4n5ed5s3e4ful3n4s2ib4ber4ly3de5d5r6s5s4ing3mmer4pse3nt5ed5s3sten3tch4ter4z5y2oat5ed5s3b4al4e5s4s4ule3om5y3ried6s5fy4y3ss5ed6s5y3ve5d5s3w4ed5r6s4ing4s2ucose3e4d4ing4s3ing3m4ly4mer3t4en4s4ted5on1narled5y3sh5ed6s3t4s3w4ed4ing4s2occhi3me5s1oad4ed4ing4s3l4ie6s4s3t4ee6s4s2b3bed4ing4le6d6r6s3let6s4in6s3s2d3damn4ess3less4ike4y3s4end2er4s3s2fer5s2ggle6d6s2ing2ld4en4s3em5s3f4er6s4ing3lies4y2ndola3e4r5s3g4s3na2o3d4bye4ies4ly4s4y3ey3f4ed4ier5ng4s4y3n4s3se5d5s4ing2pher6s2re4d4s3ge5d5s4ing3ier5st4lla4ng3y2sh3ling3pel6s3sip6s2t3hic3ta4en2uge5d5r5s4ing3lash3rd5s4met3t2vern6s2wn4s1rab4bed4s3ce5d5s4ing3d4e5d5r6s5s4ing4s4ual3ft5ed5s3in5ed5s5y3m4mar4s3nary4d5ad5er5ly5ma5pa5s4ite4ny4ola4t5ed5s4ule3pe5s4h5ic5s4ple3sp5ed5s4s5ed6s5y3te5d5r6s5s4ify5n6g5s3ve5l6y5r5s6t4ies5ty4y3y4ed5r5st4ing5sh4s3ze5d5s4ing2ease6d6s5y4t5er5ly5s3ed5y4n5er5ly5s4t5ed6r5s3mlin3nade3w2id4dle4s3ef5s4ve6d6s3ll5e6d6s5s3m4ace4e4ier4ly4mer4y3n4ch4d5er5s4go6s4ned4s3p4e5d5s4ing4ped4s3sly4tle6y3t4s4ted6r5y3zzle6y2oan5ed5s3cer6s6y3ggy3in5s3mmet3om5ed5s4ve6d6s5y3pe5d5s4ing3ss5ed6r6s5ly3tto6s3uch6y4nd6s4p5ed5ie5s4se6d6s4t5ed5s3ve5l6s5s3w4er6s4ing4l5ed5s4n4s4th6s2ub4bed6r5y4s3dge6d6s3el3ff5ly3mble4py3nge5y4t5ed5s1uard5ed5s3va5s2ess5ed6s4t5ed5s2ff4aw6s2ide5d5s4ing3ld5er5s4e4t5y3nea6s3se5s3tar6s2lag5s3ch5es3f4s3l4ed5t6s4ies5ng4s4y3p4ed4ing4s2m3bo5s3drop3med4ing4y3s2n3boat3fire3k3man3ned5r6s4ing3s4hip5ot3wale2rgle6d6s3ney6s3u4s2sh4ed5r6s5s4ing4y3t4ed4ing4o4s4y2t3s4ier4y3ted5r6s4ing2y3s2zzle6d6r6s1ym3nast3s2psum2rate6d6s0habit5at5s2ck4ed5r6s4ing4les4s5aw2d3dock2g3gard4le6d6s3s2h2iku5s3l4ed4ing4s3r4cut4do6s4ier4net4pin4s4y2le3f4way3ibut3l4o5s4s4way3o4es4gen4s3t4ed5r6s4ing4s3ve5d5s4ing2m3let6s3med5r6s4ing4ock3per6s3s4ter2nd4bag4ed4ful4gun4ier5ly5ng4le6d6r6s4out4s5et4y3g4ar6s4ed5r6s4ing4man4out4s3ker6s4ie6s2pless3pen6s4ier5ly4y2rass3bor6s5ur3d4en6s5r5st4ier4ly4y3e4d4lip4m5s4s3ing3k4ed4ing4s3lot6s3m4ed4ful4ing4ony4s3ness3p4ed4ies5ng5st4oon4s4y3ried6s4ow6s4y3sh5er5ly3vest2s3h4ed5s4ing5sh3sle6d6s3te5n6s4ier5ly4y2t3ch5ed6s6t3e4d4ful4r5s4s3ing3red3s3ter2ughty3l4age4ed5r6s4ing4s3nch4t5ed5s2ve4n5s4s3ing3oc2wk4ed5r4ing5sh4s2y3ride3wire2zard6s3e4d4l5s4s3ier5st4ng3y1ead4ed5r6s4ier5ng4man4s5et4way4y3l4ed5r6s4ing4s4th6y3p4ed4ing4s3r4d4er6s4ing4ken4s5ay5e6s4t5en5h6s5s5y3t4ed5r6s4hen6r4ing4s3ve5d5n6s5s4ier6s5ly5ng4y2ck4le6d6r6s3tare4ic2dge5d5s4ing2ed4ed4ing4s3l4ed4ing4s2ft4ed4ier5ng4s4y2ifer6s3ght6s3nous3r4ess4s3st5ed5s2ld3ium4x5es3lish4o5s4uva3m4et6s4s3p4ed5r6s4ful4ing4s2m3line4ock3med4ing3p3s2n3ce3na3s2patic2r3ald6s3b4al4s3d4ed5r6s4ing4s3e4by4in4sy4tic3mit6s3nia6s3o4es4ic6s5n6e5sm4n5s3pes3ring3s4elf3tz2ssian2w3ed3ing3n3s2x3agon3ed4s3ing2y3day6s1iatus2ccup6s3k4ey6s4ory4s2d3den3e4ous6t4s3ing6s2ed3s2gh4er5st4ly4s4way2jab5s4ck6s2ke4d4r5s4s3ing2ll4ier4ock4s4top4y3t4s2m3self2nd4er6s4s3ge5d5s4ing3t4ed4ing4s2p3ped5r5st4ie6s4o5s4y3s4ter2re4d4s3ing2s3s4ed5s4ing3tory2t3ch5ed6r6s3her3man3s3ter6s4ing2ve4d4s3ing2ya1mm1oard5ed6r5s4se6r3x4ed5r5s4ing2bbies4le6d6s4y3nob6s3o4es4s2ck4ed5y4ing4s2e3d3ing3s2g3ged4ing3s2ist5ed5s2key2ld4er6s4ing4out4s4up6s3e4d4s3iday4er5st4ng3ler6s4ies4ow6s4y3ster3y2mage3e4boy4d4ly4r5s4s4y5s3ily4ng5id3onym2ncho6s3e4d4s5t6y4y5ed5s3ing3k4ed4ing4s3or5ed6e5s2od4ed4ie6s4lum4s3f4ed5r4ing4s3k4ed5y4ing4s4up6s4y3p4ed4la4s3ray3t4ed5r6s4ing4s3ves2p3e4d4ful4s3ing3ped5r6s4ing3s2rde5s3izon3mone3n4ed5t6s4ing4s3rid5fy4or6s3se5d5s4ing2se4d4s3ing3pice3t4age4ed5l6s5ss4ile5ng4s2t3bed6s3dog6s3el5s3head3line4y3s4hot3ted5r5st4ie6s5ng2und5ed5s3r4ly4s3se5d5s4ing2vel5s4r5ed5s2w3dy3ever3l4ed5r6s4ing4s1ub3bies4ub4y3cap6s3ris3s2ddle6d6s2e3s2ff4ed4ing4s4y2g3e4ly3ged4ing3s2h2la4s3k4ing4s3l4ed4ing4s2m3an5e5ly5s3ble6d6r6s5y4ug6s3drum3id3med4ing4us3or5ed5s3p4ed4ing4s3s2nch5ed6s3dred3g4er6s4ry3k4er6s4s4y3t4ed5r6s4ing4s2rdle6d6r6s3l4ed4ing4s3rah4ied6s4y3t4ful4ing4le6d6s4s2sband3h4ed5s4ing3k4ed4ier6s5ly5ng4s4y3tle6d6r6s2t3ch5es3s1ybrid6s2drant5te2ena5s2giene2mn4al6s4s2pe4d4r4s3hen6s3ing0ibis4es1ce3berg4ox3d3s2icle6s3er4st3ng2kier5st3y2on4ic4s2y1dea4l5ly5s4s2iocy4m5s4t5ic5s2le4d4r4s3ing3y2ol4ize4s2yll5ic5s1ffy2s1gloo5s2nite6d6s3ore6d6s2uana6s1lk2l3egal3icit3ness3s1mage5ry5s4ine6g3m4s2bibe6d6s3ue5d5s4ing2itate2mense4rse3oral3une2p3act6s4ir6s4le6d6s4rt6s4sse3each4de6d6s4l5s4ril4tus3inge4sh3lant4ied6s4ode5re4y3ort6s4se6d6s4und3ress4int4ove3s3ugn6s4lse4re4te6d6s1nane5ly2board4rn4und4x5es3red2cense4st3h4ed5s4ing3ise6d6s5or4te6d6s3line4ude3ome6r6s3ur5s2deed4nt6s4x5ed6s3ices5t6s4e5s4go3oor6s3uce6d6s5t6s4lge2ept5ly3rt5ia5ly3xact2famy4ncy5t6s3ect6s4r5no5s4st6s3idel4eld4rm3lame5te4ect4ict4ow6s4ux3o4rm6s3use6d6s2gest6s2habit4le6d6r6s3erit3ibit3uman2itial2ject6s3ure6d6s5y2k3ed3ing3ling3s3y2laid4nd4y5s3et5s2mate6s2n3ards4te3er3ing6s4t3s2put5s2quest4ire6y2road6s2s3ane3ect6s4rt6s4t5s3hore3ide6r6s4ght4pid4st6s3pect4ire3tall5nt4ead5p6s4ill3ular5in5t6s4re6d6r6s2tact4ke6s3eger4nd6s5se5t6s4r5im5n6s5s3o4ne6d6s3ro5s4ude3uit6s2vade6d6r6s4lid3ent6s4rse5t6s4st6s3ite6d6s3oice4ke6d6s4lve2ward6s1odine2n3ic4ze6d6r6s3s2ta1rate2e2is4es2k3ed3ing3s2on4ed4ic5es5ng4s4y1sland6s3e4s4t5s2olate3tope2sue5d5s4ing2thmus1talic6s2ch4ed5s4ing4y2em4ize4s2s3elf1vies2ories4y2y0jab3bed5r6s4ing3s2ck4al6s5ss4ed5t6s4ing4pot4s2de4d2gged3uar6s2il4ed5r6s4ing4s2lopy2m3b4s3med4ing3s2ngle6d6s3itor2r3gon3red4ing3s2smine2unt5ed5s5y2velin2w3bone3ed3ing3s2y3s2zz4ed5s4ier5ng4y1ealous3ns2er4ed4ing4s3z2llied6s4y2rk4ed4ier5ly5ng4s4y3sey6s2st4ed5r6s4ing4s2t3s3ted4ies5ng4y2wel5ed6r5ry5s1ibe4d4s3ing2ffies4y2g3ged5r6s4ing4le6d6s3s4aw6s2had5s2lt4ed4ing4s2ngle6d6s3x4ed5s4ing2tters6y2ve4d4s3ing1ob3bing3less3s2ck4ey6s4s3ular2g3ged5r6s4ing3s2hn4s2in4ed5r6s4ing4s4t5ed5ly5s3st5s2ke4d4r5s4s3ing2llied6r6s4y3t4ed4ing4s2stle6d6s2t3s3ted5r4ing2urnal5ey3st5ed5s2vial2wl4s2y3ful3ous3ride3s1ubilee2dge5d5s4ing3o2g3gle6d6r6s3s3ular2ice5d5r5s4ier5ng4y2kebox2mble6d6s4o5s3p4ed5r6s4ier5ng4s4y2ngle6s3ior6s4per3k4ed5r5t6s4ie6s5ng4s3ta5s2ries4st6s3or5s3y2s3t4ice5fy4ly2t3s3ted4ing0kale2put2raoke4t5e5s3ma2yak5s1ebab5s2el4ed4ing4s3n4ed5r5st4ing4ly4s3p4er6s4ing4s2g3ger3s2lp2nnel6s2pt2rb4s3nel6s2tchup3tle6s2y3ed3hole3ing3note3pad6s3s3word1haki5s1ibbutz2ck4ed5r6s4ing4off4s2d3ded5r4ie6s5ng4o3nap6s4ey6s3s2ll4ed5r6s4ing4s3n4s3o4s3t4er4s2mono6s2n3d4a4er5st4le6d6s5y4red4s3etic3folk3g4dom4ly4pin4s3k4ed4ing4s3ship4man2osk5s2pper6s2ss4ed5r6s5s4ing2t3chen3e4s3s4ch3ted5n6s4ies5ng4y2wi4s1lutz5es5y1nack5er2ead5ed5s3e4cap4d4ing4l5ed5s4s3ll4t3w2ife5d5s4ing3ght6s3t4s4ted6r3ves2ob4by4s3ck5ed6r5s3ll5s3t4s4ted5y3w4ing4n4s2uckle1oala5s2ok4s2sher2wtow6s1udos3zu5s0lab3el5ed5s3or5ed6r5s3s2ce4d4s3ier5st4ng3k4ed5y6s4ing4s3onic3quer3tate4ose3y2d3der6s3en3ies3le5d5s4ing3s3y4bug2g3er5s3ged4ing3oon6s3s2id3n3r4d5s4s3ty2ke4s2m3b4ed4ing4s3e4d4ly4nt6s4r4s5t3ing3med4ing3p4oon4s3s2nce5d5r5s4ing3d4ed4ing4s3e4s3guid3kier4y3tern2p3el5s3ped4ing3s4e5d5s4ing3top6s2rceny3d4ed5r6s4ing4s3ge5ly5r5s6s6t3k4ed4ing4s3va5e5l3ynx2sagna3er5s3h4ed5s4ing3s4es4o5ed6s5s3t4ed4ing4ly4s2tch5ed6s3e4ly4ncy5t4r5al4st4x3he5r6s5s3rine3te5r5s4ice2ud4ed4ing4s3gh5ed5s3nch4der5ry3rel6s2va3ish2w3ful3less3man3n4s3s4uit3yer6s2x3ity3ly2y3away3er5ed5s3ing3man3off6s4ut6s4ver3s2zier5st4ly3y1each5ed6s3d4ed5n5r6s4ing4s3f4ed4ier5ng4let4s4y3gue6s3k4age4ed4ing4s4y3n4ed5r5st4ing4s4t3p4ed4ing4s4t3rn5ed6r5s3se5d5s4h5ed6s4ing4t3ther3ve5n6s5s4ing2ctern4ure2d3ge5r6s5s2ech5es3k4s3r4ed4ing4s4y3ward5y2ft4ies5st4s4y2g3acy4l5ly4te6s3end6s3ged4ing4y3ible6y4on6s4t3s3ume6s3work2isure2mming3on5s5y3ur5s2nd4er6s4ing4s3gth6s6y3ient3s4es3t4il6s2opard3tard2per5s3rosy5us2sbian3ion6s3s4ee6s5n6s5r4on6s3t2t3down3hal3s3ter6s4ing4uce3up2vee5s4l5ed6r5s4r5ed5s3ied5s4ty3y4ing2wd4ly2xical5on1iable3ise6d6s5on3r4s2b3ber3el5ed5s4ral5ty3ido6s3rary2ce4nse3hen6s3k4ed4ing4s2d3ded3s2e3d3n4s3s3u2fe4r5s3t4ed4ing4s2ght5ed6n6r5ly5s2kable3e4d4ly4n5ed5s4s3ing2lac5s3ies3t4ing3y2mb4er6s4o4s3e4d4s3ing4t5ed5s3o4s3p4ed4ing4ly4s2ne4age5r4d4man4n5s4r5s4s4up6s3ger6s4o5es3ing6s3k4age4ed4ing4s3seed3t4el6s2on4ess4s2p3id5s3s2quefy5ur4id6s4or6s2sp4ed4ing4s3t4ed5n6s4ing4s2t3any3e4r5al5s3he5ly4ium3mus3ter6s4le6r3urgy2vable3e4d4ly4n5ed5s4r5s5y4s3id4ng6s2zard6s1lama5s1oad4ed4ing4s3f4ed5r6s4ing4s3m3n4ed5r4ing4s3th5e6d6s3ves2b3bed4ied6s5ng4y3e4s3s4ter2cal5e6s5ly5s4te6d6s3i3k4ed5r6s5t6s4ing4out4s4up6s3o3us5t6s2de4s3ge5d5r6s5s4ing2ft4ed4ier5ng4s4y2g3book3ged5r6s4ing3ic5al3jam6s3o4s3s2in4s3ter6s2ll4ed4ing4s2ne4ly4r5s3g4ed5r5st4ing5sh4s2o3k4ed5r4ing4out4s3m4ed4ing4s3n4ier6s4s4y3p4ed4ing4s4y3s4e5d5ly5n6s5r5s6t4ing3t4ed5r6s4ing4s2p3e4d4s3ing3ped4ing3s2rd4ed4ing4ly4s3e3ries4y2se4r5s4s3ing3s4es3t2t3ion6s3s3tery3us5es2ud4er5st4ly3nge6d6r6s3se5d5s4ier5ng4y3t4s2vable3e4d4ly4r5s4s3ing2w3brow3down3ed4r5ed5s4st3ing3land4ier5fe4y3s2yal5ly5ty2zenge1ube2cid5ly3k4ed4ier5ly5ng4s4y2g3e4s3gage4ed4ing3s2ll4aby4ed4ing4s2mbar4er6s3p4ed4ier5ng4s4y2nacy4r4tic3ch5ed6s3g4e5d5s4ing4s2pus2rch5ed6s3e4d4s3id5ly4ng3k4ed5r4ing4s2sh4er5s6t3t4ed5r4ier5ng4s4y2te4s2xury1ying2mph2nch5ed6s3x4es2ric5al5s0macabre4w5s3e4s3hete4ine4o3ro5s2d3am5s3den6s5r5st3e3ly3man3ness2estro2fia5s2g3enta3got6s3ic5al3ma3nate4et6s4ify4um6s3pie6s3s2id4en6s4s3l4box4ed5r6s4ing4man4s3m4ed4ing4s3n4ly4s3ze2jesty3or5ed5ly5s2ke4r5s4s4up6s3ing6s2lady4ise4ria3e4s3ice4gn6s3l4ard4et6s4s3t4ed4s3ware2ma4s3bo5s3mal6s4ies4oth4y2n3acle4ge6d6r6s4tee3date3e4s3ge5r6s4ier4le6d6s4o5es5s4y3hole5od4unt3ia5c6s5s4c3kind3lier4y3na4ed5r6s4ing5sh3or5s3s4ion3tel6s4is4le6d6s4ra6s3ual6s4re6s3y2p3le5s3ped4ing3s2r3ble6d6s3ch5ed6r6s3e4s3gin6s3ina6s5e6r6s4tal3k4ed5r6s5t6s4ing4s4up6s3mot6s3oon6s3quee5is3red4ied6s5ng4ow6s4y3s4h5al5es5y3t4ial5ni4s4yr6s3vel6s2s3cara4ot6s3h4ed5r5s4ing3k4ed4ing4s3on5ry5s3que6s3s4age4ed5s5ur4ing5ve3t4er6s6y4s2t3ador3ch5ed6s3e4d4s3h4s3inee5g3rix4on6s3s3te5d5r6s4ing3ure6d6r6s3zo5s2udlin3l4ed4ing4s3ve2ven5s2w3kish3s2x3ed4s3im5a6l5s5um4ng2y3be3hem3o4r5al5s2ze4s1ead4ow6s3ger4re3l4s3n4der4er5st4ing4ly4s4t3sles5y4ure3t4ier4s4y2cca5s2d3al5ed5s3dle6d6r6s3ia5n6s5te4c5al5s4um6s3ley6s2ek4er5st4ly3t4ing4s2g3a4ton3s2ld4ed4ing4s3ee5s3low6s3odic5y4n5s3t4ed4ing4s2mber6s3ento3o4ir6s4ry4s2n3ace6d6s3d4ed5r4ing4s3ial6s3orah3tal4hol4ion4or6s3u4s2ow4ed4ing4s2rcies4ury4y3e4ly4st3ge5d5r6s5s4ing3it5ed5s3maid3rier5ly4y2sa4s3h4ed5s4ing3s4age4ed5s4iah5er5ng4y3tizo2t3al5s3e4d4or6s4r5ed5s4s3h4ane4od6s4s3ing3ric4o5s3tle2w3ed3ing3s1hm1ic3a3e3ro5be5n6s3s2d3day4le6s3riff3size4t3term3way6s4eek4ife3year2en2ffed2ght5y3rant5te2ke4d4s3ing2ld4er5st5w6s4ly3e4age4r4s3ieu6s4tia3k4ed4ier5ng4man4s4y3l4ed5r6s5t4ing5on4s2me4d4s4tic3ic5ry5s4ng3osa6s2naret3ce5d5r5s4ing3d4ed5r6s4ful4ing4s5et3e4d4r5al5s4s3gle6d6s3i4bar5us4mal5um4ng4on6s4s4van3k4s3now6s3or5ed5s3ster3t4ed4ing4s4y3us5es4te6s2racle4ge6s3e4d3ror6s3th2sdeed3er5ly5s5y3fire5t6s3hap6s3lead5d3o3read3s4ed5s4ile5ng5on5ve4tep4us3t4ake4ed5r4ing4ook4s4y3use6d6s2te4r5s4s3t4en6s4s2x3ed4r5s4s3ing3ture1oan4ed5r4ing4s3t4ed4s2b3bed4ing3ile6s3s4ter2cha5s3k4ed5r6y4ing4s2d3al5s3e4l5ed6r5s4m5s4rn4s5t6y3icum4fy3s3ular5e6s2gul5s2hair2ist5en6r2jo4s2lar5s3d4ed5r4ing4s4y3e4s5t6s3lify4usk3t4ed5n4ing4s2m3ent6s3ma5s4ies4y3s2narch3ey5ed5s3grel3iker4tor3k4ey6s4s3o3soon4ter3tage4h5ly5s2o3ch5ed6r6s3d4ier5ly4s4y3ed3ing3n4ed4ing4lit4s3r4ed4ing4s3s4e3t4ed4ing4s2p3e4d5s4s3ing3ped4ing3s2ral5e5ly5s4ss3bid3e4s3gue6s3n4ing4s3on5ic5s4se3ph5ed5s3sel6s3tal6s5r6s4ify2saic6s3que6s3s4es4y3t4ly2te4l5s4s3h4er6s4s3if5s4on6s4ve6s3ley3or5ed5s3tled4o5es5s2und5s4t5ed5s3rn5ed6r5s3se5d5r5s4ier5ng4se6s4y3th5ed5s2vable3e4d4r5s4s3ie5s4ng2w3ed4r5s3ing3n3s1uch3k4ed4ier5ng4s4y3ous3us2d3died6r6s4le6d6s4y2ff4ed4in6g6s4le6d6r6s4s3ti2g3ged5r6s4ier5ng4y3s2latto3ch5ed6s3e4s3l4ah6s4ed5t6s4ing4s2mble6d6r6s3mies5fy4y3ps2nch5ed6s3dane2ral5s3der6s3k4ier4y3mur6s2scle6d6s3e4d4s4um6s3h4ed5s4ier5ng4y3ic5al4ng6s3k4et6s4rat4y3lin3s4ed5l6s5s4ing3t4ang5rd4er6s4ier4s4y2table4nt6s4te6d6s3e4d4ly4s3ing5y3t4er6s4on4s3ual2zzle6d6s1yopia5c2riad6s3tle6s2self3tery4ic6s5fy2th4ic4s0nab3bed4ing3s2chos2dir2g3ged4ing3s2h2il4ed4ing4s3ve5ly5te2me4d4ly4s3ing2na4s3nies4y2p3alm6s3e4s3kin6s3ped4ies5ng4y3s2rc4s3rate4ow6s3y2sal5ly3cent3tier5ly4y2tion6s4ve6s3tier4y3ural5e6s2ught6s6y3sea2val3e4l5s4s3ies3y2y3s1ear4by4ed5r5st4ing4ly4s3t4er5st4ly2bula6e6r6s2ck4ed4ing4s4tie3tar2e3d4ed4ier5ng4le6d6s4s4y2gate6d6s3lect2igh5ed5s3ther2mesis2on2phew6s2rd4ier4s4y3ve5d5s4ing4ous2st4ed4ing4le6d6s4s2t3s3ted4ing4le6d6s3work2ural4on6s3ter6s4ral5on2ver2w3bie6s4orn3er4st3ly3ness3s4man4y3t4s2xt3us1iacin2bble6d6s2ce4ly4r4st4ty3he5s3k4ed5l6s4ing4s2ece5s2ftier4y2gh4t5ie5ly5s2l2mble6r5y2ne4s4ty3ja5s3th5s2p3ped5r4ing4le6s4y3s2rvana2t3rate3s3wit6s2x3ed4s3ing1oble5r5s6t4y3ody2d3ded4ing3e4s3s3ule6s2es2ise5s4ier5ly4y2mad5ic5s3inal5ee2ne3fat3stop2odle6s3k4s3n3se5s2pe2r3m4al4s3th2se4d4s3ier5st4ng3tril3y2t3able6y4ry3ch5ed6s3e4d4pad4s3hing3ice6d6s4fy4ng4on6s2ught6s3n4s3rish2vel5la5s5ty3ice6s2w3here2xious2zzle6s1th1uance6d6s2b3s2clear5i5us2dge5d5s4ing3ist6s4ty2gget6s2ke4d4s3ing2ll4ify2mb4ed5r6s4ing4ly4s3eral5ic2n3s2ptial2rse5d5ry5s4ing3ture2t3meg6s3s3ted5r4ier5ng4y2zzle6d6s1ylon5s2mph5s0oaf3s2k3s2r3s2ses3is2t3h4s3meal3s1belisk3se4ity3y4ed4ing4s2ject6s2lige6d6s4que3ong6s2oe4s2scene4ure3erve4ss2tain6s3use2viate4ous1cclude3ult4py4r5s2ean5ic5s2her3re2tagon4ne4ve6s3opi5us2ular1dd3ball3er4st3ity3ly3ness3s2e3s2ious2or4s3ur5s2yssey1euvre6s1ff3beat3ed4nce5d6s5se4r5ed5s3hand3ice6r6s4ng3line4oad3s4et6s4ide2t3en1gle4d4s3ing2re4s1hm3s1il3ed3ier5st4ng3man3s3y2nk4s1kay4ed4ing4s2ra1ld3en4r4st3ie5s2ive5s1mega5s3let6s3n4s2inous3t4s4ted2nibus1nce2e3ness3rous3s4elf3time2going2ion5s2line3y2rush2set3hore3tage2to2us2ward6s2yx1odles2h2mph2ps2ze4d4s3ing1pacity3l4s3que2en4ed5r6s4ing4ly4s3ra5s5te2iate6s3ne5d5s4ing5on3um2ossum2pose6d6s3ress2s2t3ed3ic5al5s4mal5um4ng4on6s3s2ulent3s4es1racle6s3l4ly4s3nge6s3tion4or6s6y2b3it5al5ed6r5s3s2chard4id6s2dain6s3eal6s4r5ed5ly5s3inal2e3gano3s2gan5ic5s3ies3y2ient6s3fice3gin6s3ole6s2nate3ery2phan6s1smosis2trich1ther5s2ter5s3oman1uch2ght2nce5s2r3s2st4ed5r6s4ing4s2t3age6s3back4id6s3cast4ome4rop5y3did4o5es5ne5or3ed4r3fit6s4low3grew5ow4un6s3ing6s3last5w6s5y6s4et6s4ine5ve4ook3pace4ost4ut6s3rage5n4un6s3s4ell5t4ide5ze3ward4it6s1val4s3rian5es4y3tion2en4s3r4all5te4did5o5ue4eat4lap6y5y4pay4ran5un4s5aw5ee4t5ax5ly4use2um1we3d3s2ing2l3s2n3ed4r5s3ing3s1xen2ide5s4ize2ygen1yster6s1zone0pace4d4s3ific5y4ng3k4age4ed5r6s5t6s4ing4s3t4s2d3ded4ies5ng4le6d6s4ock4y3lock3re5s3s2ean5s2gan5s3e4ant4d4r5s4s3ing3oda6s2id3l4s3n4ed4ful4ing4s4t5ed6r5s3r4ed4ing4s2jama6s2l3ace6s4te6s3e4d4r4s5t4tte3ing3l4ed5t6s4id5ng4or4s4y3m4ed4ing4s3s4ied4y3try2mper6s2n3acea5he3cake3da5s4er6s3e4l5ed5s4s3g4s3ic5ky5s3ned4ing3oply3s4ies4y3t4ed4her4ies5ng4ry4s2p3a4cy4l4s4ya6s3er5ed5s3rika3yrus2r3able4de6d6s5ox4gon4pet4sol3cel6s4h5ed6s3don6s3e4d4nt6s4s3iah6s4ng6s4sh4ty3k4a5s4ed4ing4s4way3lay6s4or6s5ur3ody4le6d6s3quet3rot6s3se5d5s4ing4ley4nip3t4ake4ed4ial5ed6s5ng4ly4ner4s4way4y2s3s4age4e5d5s4ing5on5ve3t4a5s4e5d5l6s5s4ier6s5me5ng4or6s4ry4s4ure4y2t3ch5ed6s5y3e4nt6s4r4s3h4os4s4way3ient4na6s4o5s3ois3riot4ol6s5n6s3s3ted5r6n6s4ies5ng4y2ucity3nch6y3per6s3se5d5s4ing2ve4d4s3ing2w3ed3ing3n4ed4ing4s3s2y3able3back3day6s3ee5s4r5s3ing3load3ment3off6s4ut6s3roll3s1ea3ce4h5es5y4ock3k4ed4ing4s3l4ed4ing4s3nut6s3r4l5s5y4s3s4ant3t2bble6s2can5s3k4ed5r4ing4s2dal5ed5s3dle6d6r6s2e3d3ing3k4ed4ing4s3l4ed5r6s4ing4s3p4ed5r4ing4s3r4ed4ing4s3s3ve5d5s2g3ged4ing3s2lagic3ican3let6s3t4ed4ing4s3vic5s2n3al5ty4nce3cil6s3dant4ing3guin3nant4ed4ies5ng4y3s4ion5ve2on4ies4s4y3ple6d6s2p3ped5r6s6y4ier5ng4y3s3tide2r3cent4h5ed6s3fect4orm4ume3haps3il5s4od6s4sh3jure6y3k4ed4ier5ng4s4y3m4ed4ing5t6s4s3p4lex4s3sist4on6a6s3t4ain4ly4urb3usal5e6d6s3vade2sky3t4er6s4le6s4o4s2t3al5s3er5ed5s3ite3rify4ol3s3ted4ier5ng4y3unia2w3s3ter2yote6s1halanx4lic5us3ntom3raoh3se5d5s4ing2enom6s3w2legm2obia6s5c6s3enix3ne5d5me5s4ic6s5er6s5ng4y3oey3to5n6s5s2rase6d6s2ylum3sics1ianist4o5s3zza6s2c3colo3k4ax4ed5r6s5t6s4ier5ng4le6d6s4s4up6s4y3nic6s3s3ture2dgin6s2e3ce5d5s4ing3d3r4ce6d6s4s3s3ty2g3eon6s3ged4ies5ng4y3let6s3ment3pen6s3s4ty3tail2ke4d4s3ing2le4d4s4up6s3fer6s3grim3ing3l4age5r6s4ed4ing4ow6s4s3ot5ed5s2mento3ple6d6s2n3ball3cer6s4h5ed6s3e4d4s3g4ed4ing4s3head3ing4on6s3k4ed4ie6s5ng5sh4s4y3ned4ing3s3t4o5s4s3up5s2oneer3us5ly2pe4d4r5s4s3ing2quant4e5d5s4ing2racy4nha4te6d6s2stol6s5n6s2t3a4s3ch5ed6r6s3eous3fall3h4ier4y3ied5s4ful3s3ted4ing3y4ing2vot5al5ed5s2xel5s3ie5s2zza5s5zz1lacard5te4e5bo5d5s4id5ng3gue6d6s3id5s4n5er5ly5s4t5ed5s3n4e5d5r5s5t6s4ing4k5s4ned6r4s4t5ed6r5s3que6s3sma4ter5ic3te5au5d5s4ing4oon4ter3y4boy4ed5r6s4ful4ing4off4pen4s3za5s2ea4d5ed5s4s5e6d6s4t5ed5s3d4ge6d6s3nary4ty4um6s2iable4nt3ed4rs4s3ght6s3nth6s2od4ded6r4s3p4ped4s3t4s4ted6r3ugh6s3ver6s3w4ed4ing4s3y4s2uck5ed5s5y3g4ged4s3m4age4b5ed6r5s4e5d5s4met4p5ed6r5s4s3nder4ge6d6r6s4k5ed5s3ral6s3s4es4h5er2y3ing3wood1oach5ed6r6s2cked5t6s2d3cast3ium6s3s2em4s3t4ic4ry4s2grom6s2int5ed6r5s5y3se5d5s4ing4on6s2ke4d4r5s4s3ier5st4ng3y2lar3e4mic4nta4s3ice6d6s5y4o4sh4te6r5ic5y3ka5s3l4ed5n4ing4s4ute3o3y4gon4mer4p5s4s2mp4om6s5us2ncho6s3d4er6s4s3g4ed4ing4s3ied5s3tiff4oon3y4ing2och5es3dle6s3f4s3l4ed4ing4s3r4er5st4ly2p3corn3e4s3lar6s3ped5r6s4ies5ng4y3s3ular2rch5es3e4d4s3ing3k4er3ous3t4al6s4end6t5r6s4ico5on4ly4ray4s2se4d4r4s3h4er5st3ies4ng4t5ed5s3se5s6s4um6s3t4age5l4ed5r6s4ing4man4s4ure4war3y2t3able4to3ency5t3hole3ion6s3luck3s3ted5r6s6y4ies5ng4y2uch5es3ltry3nce6d6s4d5ed5s3r4ed4ing4s3t4ed4ing4s2verty2w3der6s6y3er5ed5s3wow6s2x1rairie4se6d6s3m4s3nce6d6s4k5s3ttle3wn5s3y4ed5r6s4ing4s2each3cede5pt4ise3date4ict3empt4n5ed5s3fab6s5ce4ect5r6s4ix3game3heat3late4ude3med4ier5se5um3nup6s3p4aid5re5y6s4ped5y4s3sage4ent5t6s4ide4s5ed6s4ume3tax4een5nd5xt4ty4zel3vail4ent4iew3war3y4ed4ing4s2ice5d5s5y4ing4kle3de5d5s4ing3ed4s5t6s3m4acy5l5ry5te4e5d5r6s5s4ing4ly4mer4p5ed5s3nce6s4t5ed6r5s3on5s4r5s5y3sm5s4on6s4sy3vacy5te4ies4y3ze5d5s4ing2o3bate4e5d5s4ing4lem3ceed5ss4ure3d4ded4igy4s4uce6t3f4ane4ess4fer4ile5t6s4s4use3geny4ram3ject3long3m4ise4o5s5te4pt6s4s3ne4g5s4oun4to3of5ed5s3p4ane4el6s5r4het4ose4ped4s3s4aic4e4per3tect5ge5in5st4on6s3ud5er5ly3ve5d5n5rb5s4ide5ng5so4oke5st3w4ess4l5ed6r5s4s3xies4y2ude5nt5s4ish3ne5d5s4ing2y3ing1salm5s2ych5e6d6s5ic5o6s5s1ub3erty3lic5sh3s2ck4er6s4s2dding4le6s3gy2eblo6s3rile2ff4ed5r4ier5ng4s4y2g3s2ke4d4s3ing2ll4ed5y6s4ing4out4s3p4ed4ing5t6s4s3sar6s5te4e5d5s4ing2ma4s3ice3mel6s3p4ed4ing4kin4s2n3ch5ed6r6s3dit6s3gent3ier5st4sh3k4s3ned4ing3s3t4ed5r6s4ing4s3y2p3a3il5s3pet6s4ies4y3s2re4e5d5s4ly4r4st3ge5d5s4ing3ify4st6s4tan5y3ple6s4ort5se3r4ed4ing4s3se5d5r6s5s4ing4ue6d6r6s5it3vey6s4iew2s3h4ed5r6s5s4ier5ng4y3s4es4ies4y2t3rid3s3t4ed5r6s4ing4s4y2zzle6d6r6s1ygmies4y2lon5s2ramid3e4s2thon6s0quack5ed5s3d4s3il5ed5s4nt3ke5d5s4ing3lify5ty4m5s3ntum3rk5s4rel5y4t5er6t5s5z3sar6s4h5ed6s3ver6s3y4s2easy3en5ly5s3ll5ed5s3nch3ried6s4y3st5ed5s3ue5d5s4ing2ibble3che6s4k5en6r5ie5ly3d3et5ed6r5ly5s3ll5s4t5ed5s3noa4t5et5s3p4ped4s3rk5s5y3t4e4s4ted6r3ver6s3z4zed2orum3ta5s4e5d5s4ing0rabbi5s5t6s4le3id5ly4es2ccoon3e4d4r5s4s3ial4er5st4ng4sm5t6s3k4ed5t6s4ing4s3quet3y2dar5s3ial6s5nt5te4cal4i4o5ed5s4sh4um5s3on2ffia4le6d6s3t4er6s4ing4s2g3e4d4s3ged4ing3ing3s3tag4ime2id4ed5r6s4ing4s3l4ed4ing4s4way3n4bow4ed4ier5ng4s4y3se5d5s4in6g6s2ke4d4s3ing2llied6s4y2m3ble6d6r6s3ekin3med4ing3p4age5nt5rt4ed4ing4s3rod6s3s2n3ch5ed6r6s4id4or3d4om3g4e5d5r6s5s4ing4y3k4ed4ing4le6d6s4s3sack4om6s3t4ed4ing4s2p3id5ly5s3ped5l6s5r6s4ing4ort3s3t4ly4or6s4ure2re4ly4r4st3ing4ty2scal6s3h4er5s4ly3p4ed4ing4s4y2t3chet3e4d4s3her3ify4ng6s4o5n6s5s3s3tan4ed4ier5ng4le6d6r6s4y2ucous3nchy2vage6d6s3e4d4n5s4r4s3ine6s5g6s4oli4sh2w3er4st2y3on3s2ze4d4s3ing3or5s3z4ed5s4ing1each5ed6s4t5ed5or5s3d4er6s4ied6r6s5ly5ng4out4s4y3gent3l4ign5se6m6t5ty5ze4ly4m5s4tor5y3m4ed4ing4s3p4ed5r6s4ing4ply4s3r4ed4ing4s3son6s2bate6s3el5s3irth3oot6s4rn4und3uff6s4ild6t4ke6d6s4t5s2call6s4nt6s4p5s4st6s3ede6d6s4ipt5ve4nt4ss3ipe6s4tal5e6d6s3kon6s3laim4ine4use3oil6s4rd6s4unt5p6s4ver3ruit3tal4ify4or6s6y4um6s3ur5s3ycle2d3den6s5r5st4ish3eem6s3head3id3neck5ss3o4es4ing4ne3raw6s4ess3s4kin3uce6d6s3wood2ed4s4y3f4er4s3k4ed4ing4s3l4ect5d4ing4s3nact4ter5ry2f3er5ee5s3ill6s4ne6d6r6s4t5s3lect5x4ux3orm6s3ract5in4esh3s3uel6s4ge6e6s4nd6s4sal5e6d6s4te6d6s2gain6s4l5e6d6s5ia5ly4rd6s4tta3ent6s3gae3ime6n6s4on6s3ress5t6s4oup3ular2hab5s4sh3eat6s3ire6d6s2ign5ed5s3n4ed4ing4s3ssue2ject6s3oice5n6s2lapse4te6d6s4x5ed6s4y5ed5s3ease4nt6s3iant4c5s4ed5f6s5s5ve4sh4ve6d6s3oad6s3y4ing2made4in6s4ke6s4nd6s4rk6s5ry4tch3edy3ind6s4ss4t5s4x5ed6s3nant3odel4rse4te6r6s4val5e6d6r6s2nal4me6d6s3d4er6s4ing4s3ege6d6s4w5al5ed5s3own3t4al6s4ed5r6s4ing4s2open6s3rder2p3aid5r6s4y5s3eal6s5t6s4l5s4nt6s3lace5y6s4ete4ica5ed6s4y3ort6s4se6d6s3ress4int5se4ove3s3tile3ulse4te6d2quest4iem5re2read6s3oute3un5s2sale3cind4ue6d6r6s3ell6s4nt6s4rve4t5s3hape3ide6d6s5ue4gn6s4n5s4st6s3old5ve4rt6s4und3pect4ite4ond3t4art5te4ed4ing5ve4ock5re4s3ult6s4me6d6s2tail6s5n6s4ke6n6s3ch5ed6s3ell6s4st6s3hink3ina6l6s5ue4re6d6e6s3ook5l6s4rt6s4uch3race6t5in4ead6t4ial5ed6s4o4y3urn6s2union5te3se5d5s4ing2v3alue4mp6s3eal6s4l5ed6r5ry5s4nge5ue4re6d6s5ie5se5t6s3iew6s4le6d6s4se6d6s5it4val5e6d6s3oke6d6s4lt6s5ve3s3ue5s3ved4ing2ward6s3ind6s4re6d6s3ork6s4und3rite4ote1hino5s3zome2ubarb2yme5d5s4ing3thm6s1ib3ald3bed4ing4on6s3s2ce3h4er5s6t4ly3kety3otta2d3ded5n4ing4le6d6s3e4r5s4s3ge5d5s3ing3s2fe3f4le6d6s4s3le5d5s4ing3t4s2g3ged4ing3ht5ed5ly5s3id5ly3or5s3s2le4d4s3ing2m3e3med4ing3s2nd4s3g4ed5r6s4ing4let4s3k4s3se5d5s4ing2ot4ed5r6s4ing4ous4s2p3e4n5ed5s4r4st3ped5r6s4ing4le6d6s3s2se4n4r5s4s3ing3k4ed4ier5ng4s4y3otto3que2te4s3ual6s3zier4y2val5ed5ry5s3er5s4t5ed5s3ulet1oach5es3d4ie6s4s4way3m4ed4ing4s3n4s3r4ed4ing4s3st5ed5s2b3bed5r6s6y4ing3e4d4s3in5g5s3ot5ic5s3s3ust2ck4ed5r6s5t6s4ier5ng4s4y3oco2d3e4nt6s4o5s3s2e3s2gue5s2il4ed4ing4s2le4s3l4ed5r6s4ing4s2maine4n5ce3p4ed4ing4s2of4ed5r4ing4s4top3k4ie6s4s3m4ed5r4ful4ier6s5ng4s4y3st5ed6r5s3t4ed5r4ing4s2pe4d4s3ing2sary3e4s4tte3ier5st3ter6s4rum3y2t3ary4te6d6s3e3or5s3s3ted5n5r4ing3und6a2uge5d5s4h5ed6r5ly5s4ing3nd5ed6r5ly5s5up3se5d5s4ing3t4e5d5r6s5s4ine6g4s3x2ve4d4r5s4s3ing2w3boat3dier6s4y3ed4r5s3ing3s2yal5ly5s5ty1ub3bed5r6s6y4ing5sh4le3down3ella4s3ies3le5s3ric6s3s3y2ckus2dder6s4y3e4ly4r4st2e3d3ful3s2ffian4le6d6s2g3by3ged5r3s2in4ed4g4ing4ous4s2le4d4r5s4s3ing6s2m3ble6d6s3mage4y3or5ed5s4ur6s3p4le6d6s4s3s2n3away3down3e4s3g4s3ner6s4ier5ng4y3off6s3s3way6s2pee5s3ture2ral2se4s3h4ed5s4ing3set6s3t4ed4ic6s5er5ng4le6d6r6s4s4y2t3s3ted4ing1ye0saber5s3le5s3re5s2c3het6s3k4ed4ing4s3red3s2d3den6s5r5st4le6d6r6s3ism5t6s3ly3ness2fari6s3e4ly4r4s5t4ty3fron2g3a4s3e4ly4s3ged4ing3s2id3l4ed4ing4or6s4s3nt5ed5ly5s2ke4s2lable4d5s4mi6s4ry3e4s3ient4ne4va3low3mon3on5s4on6s3sa5s3t4ed4ier5ng4s4y3ute6d6s3vage4e5d5r5s4ing4o5es5s2mba5s3e3ple6d6r6s2nctum3d4al6s4bag6r5ox4ed5r4ier5ng4man4s4y3e4ly4r4st3g3ity3k2p3ling3ped5r4ier5ng4y3s2rcasm4oma3dine3i4s2sh4ay6s4es3s4ed5s4ier5ng4y2t3anic3chel3e4d4s3in5g5y4re6s4sfy2uce5r6s5s4ier4y3na5s4ter3sage3te5ed5s2vage6d6s4nna5t6s3e4d4r5s4s3ing6s4or6s5ur3or5ed5s5y3vier4y2w3dust3ed3ing3mill3n3s2x3es2y3ing6s3s1cab4s3ds3ld5ed5s4e5d5s4ier5ng4lop4p5ed6l6r5s4y3m4med6r4per4s3n4dal4ned6r4s4t5y3r4ce6r4e5d5s4f5ed5s4ier5ng4let4red4s4ves4y3t4ter2ene5ry5s4ic4t5ed5s3pter2hema6s5e6d6r6s3ism6s3lep6s4ock3muck3olar4ol6s2ience3on5s3ssor2off5ed5s3ld5ed5s3nce6s4e5s3op5ed5s4t5ed6r5s3pe5d5s4ing3rch4e5d5r6s5s4ing4n5ed5s3tch3ur5ed6r5ge5s4t5ed5s3wl5ed5s2ram5s4p5e6d6r6s5py5s4tch4wl6s5ny3eam6s4e5ch5d5n6s5s4w5ed5s5y3ibe6s4mp6s4pt6s3oll6s4oge3ub5by5s4ffy4m5s4nch4ple2uba3ff5ed5le5s3ll5ed5s4pt6s3m4bag3rry3ttle2ythe6d6s1ea3bed4ird3food3gull3l4ant4ed5r6s4ing4s3m4an4ed4s3nce6s3port3r4ch4ed4ing4s3s4ick5de4on6s3t4ed4ing4s3ward4eed2c3ede6d6s3lude3ond6s3recy5t6e6s3s3t4ion4or6s4s3ular4re6d6s2dan5s4te6d6s3ge3uce6d6r6s2e3d4ed4ier5ng4s4y3ing3k4er6s4ing4s3m4ed4ing4ly4s3n3p4age4ed4ing4s3r4s3s4aw6s3the6d6s2gment3ue5d5s2ismic3ze5d5s4ing4ure2ldom3ect6s3f4ish3l4er6s4ing4out4s3ves2mi4nal6r4s2nate6s5or3d4er6s4ing4s3ile4or6s3se5d5s4ing4or6s6y4ual3t4ry2pia3sis3tic2quel6s4in6s4oia2rene3f4s3ial6s4es4ous3mon6s3pent3um5s3vant4e5d5r6s5s4ice5le5ng4o5s2same3sion2t3back3s3tee6s5r6s4ing4le6d6r6s3up5s2ven5s5th6y4r5al5e6d6r5s2w3age3ed4r5s3ing3n3s2x3ed4s3ism5t6s3ual1habby3ck5ed5le5s3de5d5s4ier5ng4ow6s6y4y3ft5ed5s3g4ged5y4s3h4s3ke5n5r6s5s4ier5ly5ng4y3le4l5ot6w4t3m4an6s4ble4e5d5s4ing4med4poo4s3nk5s4ty3pe5d5ly5s4ing3rd5s4e5d5s4ia5ng4k5s4p5en6r5ly5s3tter3ve5d5r6s5s4ing3wl5s2e3af4r5ed6r5s4th6e6s4ves3d4s3en4p4r5ed5s4t5s3ik5h6s5s3lf4l5ed5s4ter4ve6d6s3rbet4iff4ry2h2ied4ld6s4s3ft5ed5s5y3mmer5y3n4dig4e5d5r6s5s4gle4ier5ng4ned5y4s4y3p4ped6r4s3re5s4k5ed6r5s4t5s3tty3ver6s2oal5s3ck5ed6r5s3d4dy3e4box4d4ing4s3ne3o4ed4ing4k4s4t5er5s3p4ped6r4s3re5d5s4ing4n4t5ed6n6r5ly5s5y3t4gun4s3uld4t5ed5s3ve5d5l6s5s4ing3w4biz4ed5r6s4ier5ng4man4n4s4y2rank3ed5s4w5d5s3iek6s4ll6s4mp6s4ne6s5k6s4vel3oud6s3ub5s4g5s4nk2tick6s2uck5ed5s3dder3ffle3n4ned4s4t5ed5s3sh5ed6s3t4eye4out4s4ter5le2y3er4st3ing3ly3ness3ster1ibling2c3ced4ing3k4ed5n6s5r5st4ie6s5ng4le6s5y4o5s4s3s2de4bar4d4s3ing6s3le5d5s4ing2ege5s3nna3sta6s3ve5d5s4ing2ft4ed5r4ing4s2gh4ed4ing4s4t5ed5s3n4age5l6s4ed5r6s4ify5ng4s2lence5t3ica5on3k4en4ier4s4y3l4ier4s4y3o4s3t4ed4ing4s3ver6s6y2mian6s4lar5e6s3mer6s3per6s4le6r5y2n3ce5re3e4s4w5s5y3ful3g4e5d5r6s5s4ing4le6d6s5y4s3k4er6s4ing4s3ned5r6s4ing3s3uous4s5es2p3hon6s3ped4ing3s2r3e4d4n5s4s3ing3loin3s2s3es3sies4y3ter6s2t3com6s3e4d4s3ing3s3ter6s4ing3uate2x3es3teen4h5s4ies4y2zable3e4d4s3ing3zle6d6s1kate5d5r6s5s4ing2ein5s3ptic3tch6y3w4ed5r6s4ing4s2i3d4ded4s3ed4r5s4s3ff5s3ing3ll5ed6t5s3m4med4p5ed5s5y4s3n4ned5y4s3p4ped6r4s3rt5ed5s3s3t4s4ter2ulk5ed5s4l5s3nk5s2y3line3ward1lab4s3ck5ed6n6r5ly5s3g4ged4s3in3ke5d5s4ing3lom6s3m4med6r4s3nder4g4t5ed5s3p4ped6r4s3sh5ed6r6s3t4e5d5s4her4ing4s4ted3ve5d5r6s6y5s4ing5sh3w3y4er6s4ing4s2eaze6s5y3d4ded4ge6d6s4s3ek5ed6r5ly5s4p5er5s5y4t5ed5s4ve6s3igh6s3nder3pt3uth6s3w4ed4ing4s2ice5d5r5s4ing4k5ed6r5ly5s3d4e5r6s5s4ing3ght6s3m4e4ier4med6r4s4y3ng5s4k5s5y3p4ped6r4s3t4her4s3ver6s2ob4ber4s3g4an6s4ged4s3op5s3p4e5d5s4ing4ped5y4s3sh5ed6s3t4h5s4s4ted3uch4gh6s3w4ed5r5st4ing4ly4s2udge3g4ged6r4s3ice6d6s3m4ber4med4p5ed5s4s3ng4k3r4p5ed5s4red5y4s3sh5y2y3er4st3ly1mack5ed6r5s3ll5er5s3rt5ed6r5ly5s3sh5ed6r6s2ear5ed5s3ll5ed5s5y4t5ed6r5s2idgen3le5d5s4ing3rk5ed5s3te5s4h5s4ing4ten2ock5s3g4gy3ke5d5r6s5s4ier5ng4y3lder3och4th6s3ther2udge6d6s3g4ger5le4ly3t4s4ty1nack5ed5s3fu3g4ged4s3il5s3ke5d5s4ing3p4ped6r5y4s3re5d5s4ing4l5ed5s3tch3zzy2eak5ed6r5s5y3er5ed5s4ze6d6s2icker3de5ly3ff5ed6r5le5s3p4e5d5r6s5s4ing4ped6t4s3t4ch4s2ob4by4s3oker4p5ed6r5s4ty4ze6d6s3re5d5r5s4ing4kel4t5ed5s3t4s4ty3ut5s3w4ed4ier5ng4man4s4y2ub4bed4s3ck3ff5ed5le5s3g4ger5le4ly4s1oak4ed4ing4s3p4ed4ier5ng4s4y3r4ed4ing4s2b3bed4ing3er5ed5ly5s3s2ccer3ial6s4ety3k4ed5t6s4ing4s2d3a4s3ded5n4ing3ium3omy3s2fa4s3t4en6s5r5st4ies4ly4y2ggier4y2il4ed4ing4s3ree6s2journ2lace6d6s4r3d4er6s4ier3e4d4ly4mn4s3icit4d5ly5s4ng3o4ist4s3uble3ve5d5nt5r6s5s4ing2mber4re3e4day4how4one4way2n3ar4ta6s3g4s3ic3net6s4y3s2on4er5st3t4he6d6s4y2p3ped4ing3rano3s2rbet6s3cery3did3e4ly4s3ghum3rel6s4ier4ow6s4y3t4ed4ie6s5ng4s2uffle3ght3l4ful4s3nd5ed6r5ly5s3p4ed4ing4s3r4ce6d6s4ed4ing4ly4s3th2viet6s2w3ed4r3ing3n3s2y3bean1pa3ce5d5s5y4ing3de5s3m4med6r4s3n4dex4gle4iel4k5ed5s4ned6r4s3r4e5d5s4ing4k5ed5le6y5s4red5ow4s5e6r4tan3s4m5s3t4e5s4ial4s4ter4ula3wn5ed5s2eak5er5s4r5ed5s3c4ial5es5fy4k5le5s4s4ter5ra6e3d3ech4d5ed6r5s5y3ll5ed6r5s4t3nd5er5s4t3w4ed4ing4s2here6s3inx2ice4ier4y3der6s3ed4l5s4s3ffy3got6s3ke5d5s4ing4y3ll5ed5s3n4ach5l4dle6y4e5s4ner4s4y3ral6s4e5s4it6s3t4e4s4tle2lash6y4t5s4y5ed5s3een6s3ice6d6r6s4nt6s4t5s3otch3urge2oil5ed6r5s3ke5n5s3nge6d6r6s5y4sor3of5ed5s4k5ed5s5y4l5ed5s4n5ed5s3re5s4t5ed5s5y3t4s4ted6r5y3usal5e6s4t5ed5s2rain6s4ng4wl6s4y5ed6r5s3ead6s4e5s3ig5s4ng6s6y5t6s4te6s3out6s3uce6d6s4ng3y2ud4s3n4k5y3r4n5ed5s4red4s4t5ed5s3tter4um2y3ing3ware1quad5s4lid5l6s5or4re6d6s4sh4t5s4w5k6s5s3eak6s6y5l6s4eze4lch3id5s4nt6s4re6s5m6s5t6s4sh6y1tab4bed4le6d6r6s4s3ck5ed5s3dia5um3ff5ed6r5s3g4e5d5s4ger4ing4s3id4n5ed5s4r5s3ke5d5s4ing3le5r5st4k5ed6r5s4l5ed5s3men6s4ina4mer4p5ed5s3nce6s5h4d5by5s4k4za6s3ple6d6r6s3r4ch6y4dom4e5d5s4ing4k5er5ly4let4red5y4s4t5ed6r5le5s4ve6d6s3sh5ed6s4is3t4e5d5ly5s4ic5n6g6s5on4s4ue6s5re5s5te3unch3ve5d5s4ing3y4ed5r4ing4s2ead5y4k5s4l5s5th4m5ed6r5s5y3el5ed5s5y4p5ed6r5le6y5s4r5ed5s3llar3m4med4s3nch5il3p4dad4mom4pe6d6s4s5on3reo6s4ile4n5er5ly5s5um4oid3w4ard4ed4ing4s2ick5er5s5y3ff5ed6n6r5ly5s4le6d6s3gma6s3le5s4l5ed5s4t5ed5s3muli3ng5er5s5y4k5er5s5y4t5ed5s3pend3r4red6r5up4s3tch2ock5ed5s5y3dgy3ic5al5s3ke5d5r5s4ing3le5n5s4id3mach4p5ed5s3ne5d5r5s4ier5ng4y3od4ge6s4l5s4p5ed5s3p4gap4ped6r4s3rage4e5d5s5y6s4ied6s5ng4k5s4m5ed5s5y4y3ut5er5ly5s3ve5s3w4ed4ing4s2rafe6d6s4in6s5t6s4nd6s5ge4p5s4ta5um4w5s4y5ed5s3eak6s6y5m6s4et6s4ss4tch4w5ed5n5s3ict4de6s4fe4ke6r6s4ng6s6y4p5e6d6s5s4ve6d6n6s3obe6s4de4ke6d6s4ll6s4ng4ve3uck4m5s4ng4t5s2ub4bed5le5y4s3cco4k3d4ded4ent4ied6s5o6s4s4y3ff5ed5s5y3mble4p5ed5s3n4g4k4ned6r4s4t5ed5s3pefy4id4or6s3rdy3tter2yle5d5s4ing5sh6t4us3mie6d6s1uave5ly5r5st2b3bed4ing3due6d6s3ject3let6s4ime3mit6s3par4lot3s4et6s4ide6y5st4ume3text4le6r5y3urb6s3vert3way6s2cceed5ss4or6s4umb3h3k4ed5r6s4ing4le6d6s4s3tion2dden3s2e3d4e3s2ffer6s4ice5x4use2gar5ed5s5y3gest2icide3ng3t4e5d5s4ing4or6s4s2lfate4ide4ur3k4ed4ing4s4y3len4ied6s4y3phur3tan6s4ry2m3mary4ed5r6s6y4ing5t6s4on6s3o3p4s3s2n3beam4urn3dae6s4ial4own4ry3g3k4en3lit3ned4ier6s5ng4y3rise4oof3s4et6s4pot3tan6s3up2per5b5s3ine3per6s4le6r5y4ort5se3reme2re4ly4r4st4ty3f4ace4ed5it5r6s4ing4s3ge5d5on5ry5s4ing3lier4y3mise3name3pass4lus3real3vey6s4ive2shi3pect5nd3tain2ture6d6s1velte1wab4bed4s3ddle3g4ger4s3llow3m4p5ed5s5y3n4k5ed6r5s5y4ned4s3p4ped4s3rm5ed5s4thy3t4ch4h5e6d6s5s4s4ted3y4ed4ing4s2ear5s4t5ed6r5s5y3de5s3ep5er5s4t5en6r5ie5ly5s3ll5ed5s4ter3pt3rve6d6s2ift5er5ly5s3g4ged4s3ll5ed5s3m4mer4s3ndle4e5s4g5er5s3pe5d5s4ing3rl5ed5s3sh5ed6s3tch3vel6s2ollen3on5ed5s4p5ed5s3rd5s4e4n2um3ng1yllabi3van2mbol6s3ptom2napse3c4h3ergy3od5s4nym3tax2ringe3up5s5y2stem6s0tab3bed4ies5ng4y3le5au5d5s5t6s4ing4oid3oo5s3s2cit5ly3k4ed4ier6s5ng4le6d6r6s4s4y3o4s3t4ful4ic6s5le2d3pole2ffeta4ies4y2g3ged5r4ing3s2il4ed4ing4or6s4s3nt5ed5s2ke4n4off5ut4r5s4s3ing6s2le4nt6s4s3k4ed5r6s4ing4s3l4er5st4ied6s4ow4y3on5s2male6s3e4d4ly4r4s5t3ing3p4ed5r6s4ing4on6s4s2n3dem6s3g4ent4ier4le6d6s4o5ed5s4y3k4ard4ed5r6s4ing4s3ned5r4in6g6s3s3trum2p3as3e4d4r5ed5s4s3ing4oca3ped4ing3s2r3dier4y3get6s3iff6s3mac6s3nish3ot3p4s3red4ied6s5ng4y3s3t4an6s5r6s4ed4ing4ly4s2ser5s3k4ed4ing4s3sel6s3te5d5r6s5s4ier5ng4y2tters4le6d6s4oo6s2ught3nt5ed5s3t4er5st4ly2vern6s2wdry3ny2x3able3ed4s3i4cab4ed4ing4ng4s1ea3ch5er6s4up6s3k3m4ed4ing4s3pot6s3r4ful4gas4ing4s4y3s4e5d5r6s5s4ing3t4s2ch4ie6s4no4s2dious4um2e3d3ing3m4ed4ing4s3n4age4ier4s4y3s3ter6s4h5e6d6s2lex5ed6s3l4er6s4ies5ng4s4y2mp4ed5r6a6s5st4ing4le6s4o5s4s4t5ed5s2n3able4ncy5t6s3d4ed5r6s4ing4on6s4ril4s3et5s3fold3ner6s4is3on5s4r5s3s4e5d5ly5r5s6t4ile5ng5on3t4ed4h5s4s3uous4re6d2pee5s3id2quila2rm4ed4ing5te4s3n4s3race5in4ier5fy4or6s3se5ly2st4ed5r6s5s4ify5ng4s4y2tanus3her6s2xt4ed4ile5ng4s4ual5re1han4k5ed5s3t4ch3w4ed4ing4s2e3ater5re3e3ft5s3ir5s3m4e5d5s3n4ce3orem5y3rapy4e5by5in5of4mal3se5s4is3y2ick5en6r6t5ly3ef4ves3gh5s3mble3n4e4g5s5y4k5er5s4ly4ned6r4s3rd5ly5s4st6s6y4ty3s4tle2ong5s3rax4n5s5y3se3u4gh6t2rall4sh3ead6s5t6s4e5s4sh4w3ice4ft6y4ll6s4ve6d6s3oat6s6y4b5s4es4ne6s5g6s4ugh4ve4w5n5s3u4m5s4sh5t6s2ud4ded4s3g4s3mb5ed5s4p5ed5s3nder3s2wart6s2y3me3roid1iara5s2bia5s2c3k4ed5r6s5t6s4ing4le6d6s4s3s2dal3bit6s3e4d4s3ied5r5s6t4ng6s3y4ing2e3d3r4ed4s3s2ff4s2ger5s3ht5en6r5ly5s2l3e4d4r4s3ing3l4ed5r6s4ing4s3t4ed4ing4s2mber6s4re6s3e4d4ly4out4r5s4s3id5ly4ng6s2n3der3e4s3foil3ge5d5s4le6d6s3ier5st3ker6s4le6d6s3ned4ies4y3s4el3t4ed4ing4s3y2p3ped5r6s4ing3s4y3toe6d6s2rade6s3e4d5ly4s3ing2ssue6s2tan5ic5s3he5d5s4ing3le5d5s4ing3ters2zzy1oad4s3st5ed6r5s5y2bacco2d3ay3dies4le6d6r6s4y2e3d3hold3ing3nail3s2ffee6s3u2ga4s3gle6d6s3s2il4ed5r5t6s4ing4s2ken5s2ld3l4ed4ing4s2mato3b4oy6s4s3cat6s3e4s2n3al5ly3e4d4r5s4s3gs4ue6d6s3ic5s4ght4ng3nage3s4il6s2o3k3l4bar5ox4ed4ing4s3t4ed4h5ed5y4ing4s2p3az5es3iary4c5al5s3less3ped5r6s4ing4le6d6s3s4oil2r3ch5ed6s3e3ment3n4ado3pedo3que3rent4id3so5s3t4es4s4ure2ss4ed5r5s4ing2t3al5ed5ly5s3e4d4m5s4s3ing3s3ted5r6s4ing2ucan6s4h5ed6s5y3gh5ed6n6r5ly5s3pee6s3r4ed4ing5sm6t4ney4s3sle6d6s3t4ed4ing4s2w3ard6s3ed4l5ed5s4r5ed5s3ing3n4s3s2xic4n5s2y3ed3ing3s1race5d5r6s5s4hea4ing4k5ed6r5s4t5or5s3de5d5r6s5s4ing3ffic3gedy4ic3il5ed6r5s4n5ed6e6r5s4pse4t5or5s3m4p5ed5le5s4s4way3nce6s4sit5om3p4eze4ped6r4s3sh5ed6s5y3uma6s3vail4el6s3wl5ed6r5s3y4s2ead5ed5s4son4t5ed5s5y3ble6d6s3e4d4s4top3k4ked4s3llis3mble4or6s3nch4d5s5y3ss5es4tle2iad5s4ge4l5s3bal4e5s4une5te3ceps4k5ed5le5s5y3dent3ed4r4s3fle6d6s3gger3ke5s3ll5ed5s4ogy3m4med6r4s3nket3o4s3p4e4le6d6s6t5y4od6s4ped6r4s3te5ly3umph3via6l2od4den3ll5ed6y5s3op5ed6r5s3pe5s4hy4ic6s3t4s4ted6r3uble4gh6s4nce4pe6r6s4ser4t5s3wel6s2uancy5t6s3ce5s4k5ed6r5s3dge6d6s3e4r4st3ffle3ism6s3ly3mp5ed6t5s3ndle4k5s3ss5ed6s4t5ed6e5s5y3th5s2y3ing3out6s3st5s1sar4s2unami1ub3a4s3bier4y3e4r5s4s3ing3s3ular2ck4ed5r4ing4s2ft4ed4s2g3boat3ged4ing3s2ition2lip5s3le2mble6d6r6s3mies4y3or5s4ur6s3ult6s2na4s3dra6s3e4d4r5s4s3ic5s4ng3nel6s2rban6s4ine4o5s3een6s3f4ed4ing4s3gid3key6s3moil3n4ed4ing5p6s4out4s3ret6s3tle6s2sh4es3k4s3sle6d6s2tor5ed5s3u4s2x3edo6s4s1wang5ed5s2eak5ed5s3ed5s4n5s4t5ed6r5s3lfth4ve6s3nty3rp5s2ice3ddle3g4ged4s3n4e5d5s4ge6s4ing4kle4ned4s3rl5ed6r5s3st5ed6r5s3t4ch4s4ter2o3fold3s1ycoon6s2ke4s2pe4d4s5et3hoid5on3ical4fy4ng4st6s3o4s2ranny5t6s0udder5s1gh2lier5st3y1kulele1lcer5s1mber2pire6d6s3teen1nable3ided3rmed3ware2born2canny3le5an6r5s3ool4rk6s4uth4ver3ut2dated3er5go3id3o4es4ing4ne3ress3ue4ly3ying2earth4se5y3qual3ven2fair4zed3it3old6s3url6s2godly2happy3eard3inge3oly4ok6s3urt2icorn3fied6s4orm4y3on5s3que3sex4on3t4ary4e5d5s4ing4s4y2just2kempt3ind3nown2leash4ss3ike4t3oad6s4ck6s4ved3ucky2made4sk6s3et3oved2named3erve2pack6s4id3lug6s2ravel3eal4st3oll6s3uly2safe4id3crew3eat6s4en3old4und3ung4re2tamed3idy4e5d5s4l3o4ld3ried4ue5th2used4ual2veil6s2wary3ell3ind6s4se3ound3rap6s2zip5s1pbeat2chuck2date6d6s2end5ed5s2front2grade2held3ill3old6s2keep2land6s3ift6s3oad6s2on2ped4r5s3ing4ty2right4ver3oar4ot6s2s3cale3et5s3hot3ide3tage5rt5te3urge3wing2take3ight3own3urn6s2ward6s3ind1ranium2ban5e2chin6s2ea3thra2ge4d4ncy5t4s3ing2inal6s5ry5te4e2n3s1sable3ge5s2e3d3ful3less3r4s3s2her5ed5s2ing2ual5ly3rp5ed6r5s1tensil3ri5ne4us2ility5ze2most2opia6n6s2ter5ed5ly5s0vacancy5t4te6d6s3cine3uous4um6s2ginal3rant3ue5ly5r5st2in4er5st4ly2le4nce4s4t5ed5s3iant4d4se6s3ley6s3or3ue5d5r5s4ing3ve5s2mp4ed4ing5re4s2n3dal6s3e4s3illa4sh4ty3s2por5s4ur6s2riant4ed5s5ty4ous3mint3nish3sity3y4ing2se4s3sal6s3t4er5st4ly2t3s2ult5ed5s3nted1eal2ctor6s2er4ed4ing4s2g3an5s3ged4ie6s5ng2hicle2il4ed4ing4s3n4ed4s2lour3vet6y2nd4ed4ing4or6s4s3eer6s3ison3om4us3t4ed4ing4ral4s4ure3ue5s2randa3b4al4ose4s3dant4ict3ge5d5r5s4ing3ify3min3se5d5s4ion4us3tigo3ve3y2ssel6s3t4ed4ige5ng4ry4s2t3eran3o4ed5s4ing3s3ted4ing2x3ed4s3ing1ia3ble3duct3l4s2be4s3rant5te6o2car5s3e4roy4s3ious3tim6s4or6s6y2deo5ed5s2e3d3s3w4ed5r6s4ing4s2gil5s3or4ur2le4ly4r4st3ify3la5ge5in5s2ne4gar4s3tage4ner3yl2ola5s5te4ent5t6s4in6s2per5s2ral3gin6s3ile3tual5e6s3us5es2sa4ge6s4s3cous3e4s3ible6y4on6s4t5ed5or5s3or5s3ta5s3ual6s2ta4l5ly5s4min3riol2va4s3id5ly2xen5s1ocal5ly5s2dka5s2gue5s2ice5d5s4ing3d4ed4ing4s2lcano3e4s3ley6s3t4age4s3ume6s2mit5ed5s2odoo2rtex2te4d4r5s4s3ing4ve2uch5ed6r6s2w3ed4l5s3ing3s2yage6d6r6s3eur6s1ulgar3ture0wackier4o5s4y2d3ded4ing4le6d6s3e4d4r5s4s3ing3s2fer5s3fle6d6s3t4ed4ing4s2g3e4d4r5ed5s4s3ged4ing4le6d6s3ing3on5s3s2if4s3l4ed4ing4s3st5s3t4ed5r6s4ing4s3ve5d5r6s5s4ing2ke4d4n5ed5s4s3ing2lk4ed5r6s4ing4out4s4way3l4aby4ed5t6s5ye4ing4op6s5w6s4s3nut6s3rus3tz5ed6s2n3d4er6s4s3e4d4s3ing3ly3na5be3t4ed4ing4on4s2r3ble6d6r6s3d4ed5n6s5r6s4ing4s3e4s3fare3head3ier5st4ly3like4ock5rd3m4ed5r5st4ing4ly4s4th4ups3n4ed4ing4s3p4ath4ed4ing4s3rant4en6s4ing5or3s4hip3t4ime4s3y2s3abi3h4ed5r6s5s4ing4out3p4s3tage4e5d5r5s4ing2tch5ed6r6s3er5ed5s5y3t4age4s2ve4d4r5ed6r5s4s3ier5st4ng3y2x3ed4s3ing3y2y3lay6s3s4ide3ward1eak4en6s5r5st4ly3lth6y3n4ed4ing4s3pon6s3r4er6s4ied6r6s5ly5ng4s4y3sel6s3ther3ve5d5r6s5s4ing2b3bed4ing3cam6s3s4ite2d3ded4ing3ge5d5s4ing3lock3s2e3d4ed4ier5ng4s4y3ing3k4day4end4ly4s3p4ies5ng4s4y3s3vil6s2igh5ed5s5t6s6y3rd5er5ly5o6s2lcome3d4ed5r6s4ing4s3fare3l4ed4ing4s3sh5ed6s3t4er4s2nch5es3d4ed4ing4s3t2pt2re2st4ern2t3back3land4y3s3ted5r5st4ing1hack5ed5s3le5d5r6s5s4ing3m4my3rf5s4ves3t4not2eat3edle4l5ed5s4ze6d6s3n4ce3re5as5by5in3t4her4s4ted3w3y2ich3ff5s3le5d5s4ing4st3m4per4s5y3ne5d5r6s5s4ing4ny4y3p4ped4s3r4l5ed5s4r5ed4s3sk5ed6r6y5s5y4per4tle3t4e5n6s5r5s6t4ing4tle3z4zed2o3a3ever3le5s4ly3m3op5ed5s4sh3pper3rl5s3se2y1ick4ed5r5t6s4ing4s2de4ly4n5ed5s4r4st3get6s3ow5ed6r5s3th5s2eld5ed5s3ner6s2fe4ly2g3ging4le6d6s3s3wam6s2ki4s2ld4cat4er5st4ly4s3es3ier5st3l4ed4ful4ing4ow6s6y4s3t4ed4ing4s3y2mp4ed4ing4s4y2n3ce5d5s4h5ed6s4ing3d4ed5r4ier5ng4ow6s4s4up4y3e4d4ry4s3g4ed5r6s4ing4s3ing3k4ed4ing4s3ner6s4ing4ow6s3o4s3s4ome3ter6s4ry2pe4d4r5s4s3ing2re4d4s4tap3ier5st4ng3y2sdom3e4d4ly4r4s5t3h4ed5s4ing3ing3p4s4y3tful2t3ch5es3h4er6s4in4out3ness3s3ter4ier4y2ves2zard6s3ened1obble6d6s5y2e3s2k3e4n3s2lf4ed4ing4s3ves2man5ly3b4s3en2n3der6s3k4s3t2o3d4cut4ed5n4s4y3ed3f4ed5r4ing4s3ing3l4en6s4ier6s4len5y4y3s3zy2rd4ed4ing4s4y3e3k4day4ed5r6s4ing4man4out4s3ld5ly5s3m4ed4ing4s3n3ried6r6s4y3se5n6s4hip4t5ed5s3th5y2uld3nd5ed5s2ve4n2w3ed3ing3s1raith6s3ngle3p4ped6r4s3th2eak5ed5s4th6e6s3ck5ed6r5s3n4ch4s3st5ed5le5s3tch2iggle3ng5er5s4kle3st5s3t4e5r6s5s4he6d6s4ing4s4ten2ong5ed5ly5s3te3ught2ung2y3ly0yacht5s2k3ked4ing3s2m3mer3s2nk4ed4ing4s2p3ped4ing3s2rd4age4s3n4s2w3ed3ing3n4ed4ing4s3s1ea3h3r4ly4n5ed5s4s3s4t5s2ll4ed4ing4ow6s4s3p4ed4ing4s2n2oman2p2r2s3es2t2w3s1ield5ed5s2p3ped5e4ing3s1odel5ed5s2ga3hurt3urt6s2ke4d4l5s4s3ing2lk4s2n3der2re2u3ng5er3r4s3th5s2wl4ed4ing4s1ucca5s3k4y2m3my2p3pie6s3s2rt4s0zanier5st3y2p3ped5r4ing3s1eal4ot6s5us2bra5s2nith6s2ro4ed5s4ing4s2st1igzag6s2llion2nc3g4ed5r4ing4s2p3ped5r6s4ing3s2t3s1odiac6s2mbie6s2ne4d4s3ing2o3logy3m4ed4ing4s3s"
