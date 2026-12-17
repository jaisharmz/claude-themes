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

// Two games of /play, from three backdrops (src/PLAY-CONTRACT.md):
//
// - dungeon, from dungeon-crawl and wfc-dungeon: a turn-based roguelike, four
//   floors down. Arrows, WASD or the vi keys move, a bump attacks, q drinks a
//   potion, > takes the stairs. The hero sees by shadowcasting and the map
//   remembers what was seen. From dungeon-crawl the floors are dug as the
//   backdrop digs them (rooms by binary space partition, corridors along the
//   tree) and drawn in its ASCII; from wfc-dungeon they are laid out on that
//   scene's tile grid (walled rooms, walled corridors with junctions, doors,
//   torches, pillars and pools) and drawn in its parchment and stone.
// - maze, from saver-maze: a brick maze dug before your eyes, then walked
//   with the arrows from the gap at the top to the gap at the bottom, against
//   a clock. Each win brings a larger maze, up to the size of the pane.
//
// Everything is drawn in text cells, a status row on top and a hint row
// below. The dungeon has no clock at all: nothing moves until a key. The maze
// ticks while it is dug and while its clock runs, and at no other time.

type GameId = "dungeon" | "maze"
type Style = "classic" | "tiles"
type P2 = [number, number]

const MAX_COLUMNS = 120
const MAX_ROWS = 40
// The smallest region each game is drawn in.
const LEAST: Record<GameId, P2> = { dungeon: [32, 12], maze: [24, 10] }

type State = {
  game: GameId
  scene: string
  ask: number
  seed: number
  w: number
  h: number
  dark: boolean
  paused: boolean
  best: { gold: number; deepest: number; maze: Record<string, number> }
  dungeon?: Dungeon
  maze?: Maze
  // Counts redraws, so every setState hands over a new object.
  n: number
}

type Surface = ClientSurface<State>

// ---------- Helpers ----------

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

// The state's own stream: each draw moves its seed on, so a test can replay a game.
function random(s: { seed: number }): () => number {
  return () => {
    let t = (s.seed = (s.seed + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const between = (rnd: () => number, low: number, high: number) => low + Math.floor(rnd() * (high - low + 1))

// A color part of the way from one to another.
function mix(from: string, to: string, share: number): string {
  const a = parseInt(from.slice(1), 16)
  const b = parseInt(to.slice(1), 16)
  const channel = (shift: number) => Math.round(((a >> shift) & 255) * (1 - share) + ((b >> shift) & 255) * share)
  return `#${((1 << 24) | (channel(16) << 16) | (channel(8) << 8) | channel(0)).toString(16).slice(1)}`
}

// How far apart two colors read, as WCAG counts it: 1 the same, 21 black on white.
function contrast(a: string, b: string): number {
  const lum = (color: string) => {
    const v = parseInt(color.slice(1), 16)
    const [r, g, bl] = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map(c => {
      const x = c / 255
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (bl ?? 0)
  }
  const [high, low] = [lum(a), lum(b)].sort((x, y) => y - x)
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05)
}

// Parts of a status line in order of importance: the first ones always
// show, the rest while there is room.
function fit(parts: string[], width: number, gap = "  "): string {
  const kept = parts.map(() => false)
  let length = 0
  parts.forEach((part, i) => {
    const more = part.length + (length > 0 ? gap.length : 0)
    if (part !== "" && length + more <= width) {
      kept[i] = true
      length += more
    }
  })
  return parts.filter((_, i) => kept[i]).join(gap)
}

// ---------- Drawing in cells (as hooks/play-client.ts draws) ----------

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

// A line across the board's middle, for "paused", "you died" and the like:
// the longest of its wordings that fits.
function banner(c: Canvas, top: number, rows: number, text: string | string[], ink: string, ground: string): void {
  const wordings = typeof text === "string" ? [text] : text
  const chosen = wordings.find(each => each.length + 2 <= c.w - 2) ?? wordings[wordings.length - 1] ?? ""
  const line = ` ${chosen} `.slice(0, Math.max(0, c.w - 2))
  write(c, Math.max(0, Math.floor((c.w - line.length) / 2)), top + Math.floor(rows / 2), line, ink, ground, true)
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

// The most a drawing may weigh, in the characters of its tree: the engine
// unmounts a Client past 100,000.
const BUDGET = 90000

// One Text per row, one span per run of cells that look alike: a space joins
// any run on its ground, whatever that run's ink.
function render(surface: Surface, c: Canvas, ground: string): RenderElement {
  return renderWithin(surface, c, ground, Infinity) ?? surface.elements.Text({ children: "" })
}

// The same, or nothing once the tree would pass `budget` characters.
function renderWithin(surface: Surface, c: Canvas, ground: string, budget: number): RenderElement | undefined {
  if (desktops.has(surface)) return boxes(surface, c, ground, budget)
  const { Box, Text } = surface.elements
  const rows: RenderElement[] = []
  let size = 0
  for (let y = 0; y < c.h; y++) {
    const spans: RenderElement[] = []
    let text = ""
    let fg = ""
    let bg = ""
    let bold = false
    const flush = () => {
      if (text === "") return
      spans.push(Text({ ...(fg === "" ? {} : { color: fg }), backgroundColor: bg, ...(bold ? { bold: true } : {}), children: text }))
      // A span's own weight in the tree, its text aside, is about 80.
      size += 85 + text.length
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
    size += 60
    if (size > budget) return undefined
    rows.push(Text({ mono: true, wrap: "clip", children: spans }))
  }
  return Box({ flexDirection: "column", backgroundColor: ground, children: rows })
}

// ---------- The dungeon: what lives in it ----------

const MAX_HEALTH = 16
const FLOORS_DOWN = 4
// Hit chance and potion strength, as the backdrop's hero has them, and the
// turns it takes to heal a point by resting.
const HERO_AIM = 0.8
const POTION = 8
const REST = 20

type Kind = "gold" | "potion" | "sword" | "armor" | "scroll"
type Species = { glyph: string; name: string; health: number; damage: P2; aim: number; verb: string; slow: boolean }

const GLYPH: Record<Kind, string> = { gold: "$", potion: "!", sword: ")", armor: "[", scroll: "?" }

// The backdrop's bestiary.
const SPECIES: Record<string, Species> = {
  rat: { glyph: "r", name: "rat", health: 2, damage: [1, 1], aim: 0.45, verb: "bites", slow: false },
  bat: { glyph: "b", name: "bat", health: 2, damage: [1, 2], aim: 0.4, verb: "bites", slow: false },
  kobold: { glyph: "k", name: "kobold", health: 3, damage: [1, 2], aim: 0.5, verb: "hits", slow: false },
  jelly: { glyph: "j", name: "jelly", health: 5, damage: [1, 2], aim: 0.45, verb: "stings", slow: true },
  goblin: { glyph: "g", name: "goblin", health: 4, damage: [1, 3], aim: 0.5, verb: "hits", slow: false },
  zombie: { glyph: "Z", name: "zombie", health: 7, damage: [1, 3], aim: 0.45, verb: "claws", slow: true },
  orc: { glyph: "o", name: "orc", health: 6, damage: [2, 3], aim: 0.5, verb: "hits", slow: false },
  ogre: { glyph: "O", name: "ogre", health: 10, damage: [2, 4], aim: 0.45, verb: "clubs", slow: true },
}

// What each floor holds, shallow to deep; a larger floor holds more of it.
const FLOORS: { monsters: string[]; items: Kind[] }[] = [
  { monsters: ["rat", "bat", "kobold", "rat"], items: ["gold", "sword", "potion"] },
  { monsters: ["kobold", "jelly", "goblin", "bat"], items: ["gold", "armor", "potion", "gold"] },
  { monsters: ["goblin", "zombie", "orc", "kobold"], items: ["gold", "scroll", "potion"] },
  { monsters: ["orc", "zombie", "ogre", "goblin"], items: ["gold", "potion", "gold"] },
]

type Monster = { kind: string; x: number; y: number; hp: number; awake: boolean }
type Item = { kind: Kind; x: number; y: number; amount: number; seen: boolean }

// A floor's map, one character a cell:
//   " " rock   "-" "|" a room's wall (dungeon-crawl)   "W" wall, "f" a torch on it (wfc-dungeon)
//   "." floor  "#" corridor  "+" door  "<" where you came down  ">" the stairs on
//   "B" pillar  "~" pool  "=" rug  "l" floor lit by a torch
const WALKABLE = ".#+<>=l"
const OPAQUE = " -|WfB"

type Level = { w: number; h: number; depth: number; tiles: string; memory: number[]; monsters: Monster[]; items: Item[] }

type Dungeon = {
  style: Style
  level: Level
  hero: { x: number; y: number; hp: number; gold: number; potions: number; reach: number; armored: boolean }
  turn: number
  // What happened on the last turn, in order.
  said: string[]
  // The monster last fought, for its health in the status row.
  foe?: { name: string; hp: number; max: number }
  phase: "play" | "dead" | "won"
}

type Get = (x: number, y: number) => string

const isWalkable = (glyph: string) => glyph !== "" && WALKABLE.includes(glyph)

// One step, as roguelikes allow it: onto open ground, and never diagonally
// into or out of a doorway.
function canStep(get: Get, fx: number, fy: number, tx: number, ty: number): boolean {
  if (!isWalkable(get(tx, ty))) return false
  const diagonal = fx !== tx && fy !== ty
  return !diagonal || (get(fx, fy) !== "+" && get(tx, ty) !== "+")
}

const tileOf = (level: Level): Get => (x, y) => (x >= 0 && y >= 0 && x < level.w && y < level.h ? (level.tiles[y * level.w + x] ?? " ") : " ")

const touching = (get: Get, ax: number, ay: number, bx: number, by: number) => Math.max(Math.abs(ax - bx), Math.abs(ay - by)) === 1 && canStep(get, ax, ay, bx, by) && canStep(get, bx, by, ax, ay)

// The four sides (north, east, south, west), then the diagonals, so a path
// prefers straight steps.
const SIDES: P2[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
]
const MOVES: P2[] = [...SIDES, [1, 1], [-1, 1], [-1, -1], [1, -1]]

// Breadth first from a cell to the nearest one that meets `goal`, through
// cells `open` allows and no farther than `most` cells: the first step there,
// "here" when already there, or nothing when no way is open.
function route(w: number, h: number, get: Get, fx: number, fy: number, goal: (x: number, y: number) => boolean, open: (x: number, y: number) => boolean, most = Infinity): P2 | "here" | undefined {
  if (goal(fx, fy)) return "here"
  const from = fy * w + fx
  const previous = new Map<number, number>([[from, -1]])
  const queue: number[] = [from]
  for (let head = 0; head < queue.length && head < most; head++) {
    const cell = queue[head] ?? 0
    const cx = cell % w
    const cy = Math.floor(cell / w)
    for (const [dx, dy] of MOVES) {
      const nx = cx + dx
      const ny = cy + dy
      const key = ny * w + nx
      if (nx < 0 || ny < 0 || nx >= w || ny >= h || previous.has(key) || !open(nx, ny) || !canStep(get, cx, cy, nx, ny)) continue
      previous.set(key, cell)
      if (goal(nx, ny)) {
        let step = key
        while ((previous.get(step) ?? -1) !== from) step = previous.get(step) ?? from
        return [step % w, Math.floor(step / w)]
      }
      queue.push(key)
    }
  }
  return undefined
}

// ---------- Digging a floor ----------

type Room = { x: number; y: number; width: number; height: number }
type Grid = { w: number; h: number; glyphs: string[]; roomOf: number[]; rooms: Room[]; start: number }

function blankGrid(w: number, h: number): Grid {
  return { w, h, glyphs: new Array<string>(w * h).fill(" "), roomOf: new Array<number>(w * h).fill(-1), rooms: [], start: 0 }
}

const isIn = (g: { w: number; h: number }, x: number, y: number) => x >= 0 && y >= 0 && x < g.w && y < g.h
const glyphAt = (g: Grid, x: number, y: number) => (isIn(g, x, y) ? (g.glyphs[y * g.w + x] ?? " ") : " ")
const roomAt = (g: Grid, x: number, y: number) => (isIn(g, x, y) ? (g.roomOf[y * g.w + x] ?? -1) : -1)

function setGlyph(g: Grid, x: number, y: number, glyph: string): void {
  if (isIn(g, x, y)) g.glyphs[y * g.w + x] = glyph
}

function addRoom(g: Grid, room: Room, wall: (edge: "top" | "side") => string): void {
  const index = g.rooms.length
  g.rooms.push(room)
  for (let y = room.y; y < room.y + room.height; y++) {
    for (let x = room.x; x < room.x + room.width; x++) {
      if (!isIn(g, x, y)) continue
      g.roomOf[y * g.w + x] = index
      const isEdge = y === room.y || y === room.y + room.height - 1
      setGlyph(g, x, y, isEdge ? wall("top") : x === room.x || x === room.x + room.width - 1 ? wall("side") : ".")
    }
  }
}

// A tiny binary heap of [cost, state], for the corridor searches.
function heap() {
  const items: [number, number][] = []
  const swap = (i: number, j: number) => {
    const a = items[i]
    const b = items[j]
    if (a && b) {
      items[i] = b
      items[j] = a
    }
  }
  const cost = (i: number) => items[i]?.[0] ?? Infinity
  return {
    size: () => items.length,
    push(item: [number, number]) {
      items.push(item)
      for (let i = items.length - 1; i > 0 && cost((i - 1) >> 1) > cost(i); i = (i - 1) >> 1) swap(i, (i - 1) >> 1)
    },
    pop(): [number, number] {
      const top = items[0] ?? [Infinity, -1]
      const last = items.pop()
      if (items.length > 0 && last) {
        items[0] = last
        for (let i = 0; ; ) {
          const left = 2 * i + 1
          const smallest = [left, left + 1].reduce((best, j) => (cost(j) < cost(best) ? j : best), i)
          if (smallest === i) break
          swap(i, smallest)
          i = smallest
        }
      }
      return top
    },
  }
}

// ----- dungeon-crawl: rooms by binary space partition, as the backdrop digs them -----

type Part = { x: number; y: number; width: number; height: number; halves?: [Part, Part]; down?: boolean; room?: number }

// Cut each part in two until it is too small to cut; a few parts stop early
// and give a bigger room. A cell is twice as tall as it is wide, so a part
// is cut down its width when it looks wide on screen.
function partition(part: Part, rnd: () => number, narrowest: number, shortest: number): void {
  const canDown = part.width >= 2 * narrowest
  const canAcross = part.height >= 2 * shortest
  if (!canDown && !canAcross) return
  if (part.width * part.height < narrowest * shortest * 3 && rnd() < 0.2) return
  const down = canDown && (!canAcross || rnd() < (part.width > part.height * 2 ? 0.75 : 0.3))
  const least = down ? narrowest : shortest
  const cut = between(rnd, least, (down ? part.width : part.height) - least)
  const first: Part = down ? { x: part.x, y: part.y, width: cut, height: part.height } : { x: part.x, y: part.y, width: part.width, height: cut }
  const second: Part = down
    ? { x: part.x + cut, y: part.y, width: part.width - cut, height: part.height }
    : { x: part.x, y: part.y + cut, width: part.width, height: part.height - cut }
  part.halves = [first, second]
  part.down = down
  partition(first, rnd, narrowest, shortest)
  partition(second, rnd, narrowest, shortest)
}

const leaves = (part: Part): Part[] => (part.halves ? [...leaves(part.halves[0]), ...leaves(part.halves[1])] : [part])

// A room inside its part, walls included, with a free cell all round so a
// corridor can pass between any two rooms.
function placeRoom(part: Part, rnd: () => number): Room {
  const width = between(rnd, Math.max(5, part.width - 6), part.width - 2)
  const height = between(rnd, Math.max(4, part.height - 5), part.height - 2)
  return { x: part.x + 1 + between(rnd, 0, part.width - 2 - width), y: part.y + 1 + between(rnd, 0, part.height - 2 - height), width, height }
}

// A corridor from room a's wall that faces b to b's wall that faces a, by the
// cheapest path through rock: straight runs cost least, every turn and every
// cell that hugs a room's wall costs more, and an existing corridor is cheap
// to reuse. Its two ends become doors.
function dig(g: Grid, a: Room, b: Room, down: boolean): void {
  const ends = (room: Room, facing: 1 | -1): [P2, P2][] => {
    const list: [P2, P2][] = []
    const span = down ? room.height : room.width
    for (let i = 1; i < span - 1; i++) {
      const door: P2 = down ? [facing === 1 ? room.x + room.width - 1 : room.x, room.y + i] : [room.x + i, facing === 1 ? room.y + room.height - 1 : room.y]
      const outside: P2 = down ? [door[0] + facing, door[1]] : [door[0], door[1] + facing]
      // Keep doors apart, so two never sit side by side.
      if (SIDES.some(([dx, dy]) => glyphAt(g, door[0] + dx, door[1] + dy) === "+")) continue
      if (!isIn(g, outside[0], outside[1]) || roomAt(g, outside[0], outside[1]) !== -1) continue
      list.push([outside, door])
    }
    return list
  }
  const sources = ends(a, 1)
  const targets = new Map(ends(b, -1).map(([outside, door]) => [outside[1] * g.w + outside[0], door]))
  const hugs = (x: number, y: number) => SIDES.some(([dx, dy]) => roomAt(g, x + dx, y + dy) !== -1)
  const best = new Float64Array(g.w * g.h * 4).fill(Infinity)
  const before = new Int32Array(g.w * g.h * 4).fill(-1)
  const queue = heap()
  const outward = down ? 1 : 2
  for (const [outside] of sources) {
    const state = (outside[1] * g.w + outside[0]) * 4 + outward
    best[state] = 0
    queue.push([0, state])
  }
  let end = -1
  while (queue.size() > 0) {
    const [cost, state] = queue.pop()
    if (cost > (best[state] ?? Infinity)) continue
    const cell = state >> 2
    const heading = state & 3
    if (targets.has(cell)) {
      end = state
      break
    }
    const x = cell % g.w
    const y = Math.floor(cell / g.w)
    SIDES.forEach(([dx, dy], turn) => {
      if (turn === (heading + 2) % 4) return
      const nx = x + dx
      const ny = y + dy
      if (!isIn(g, nx, ny) || roomAt(g, nx, ny) !== -1) return
      const step = (glyphAt(g, nx, ny) === "#" ? 1 : 2) + (hugs(nx, ny) ? 3 : 0) + (turn === heading ? 0 : 3)
      const next = (ny * g.w + nx) * 4 + turn
      if (cost + step < (best[next] ?? Infinity)) {
        best[next] = cost + step
        before[next] = state
        queue.push([cost + step, next])
      }
    })
  }
  if (end < 0) throw new Error("no corridor")
  const cells: number[] = []
  for (let state = end; state >= 0; state = before[state] ?? -1) cells.push(state >> 2)
  for (const cell of cells) setGlyph(g, cell % g.w, Math.floor(cell / g.w), "#")
  const first = cells[cells.length - 1] ?? -1
  const startDoor = sources.find(([outside]) => outside[1] * g.w + outside[0] === first)?.[1]
  const endDoor = targets.get(end >> 2)
  for (const door of [startDoor, endDoor]) if (door) setGlyph(g, door[0], door[1], "+")
}

// Joins the two halves of every cut by their closest pair of rooms, so the
// corridors follow the partition's tree and every room can be reached.
function connect(g: Grid, part: Part): number[] {
  if (!part.halves) return part.room === undefined ? [] : [part.room]
  const first = connect(g, part.halves[0])
  const second = connect(g, part.halves[1])
  let pair: [Room, Room] | undefined
  let closest = Infinity
  for (const i of first)
    for (const j of second) {
      const a = g.rooms[i]
      const b = g.rooms[j]
      if (!a || !b) continue
      const gap = Math.max(0, b.x - (a.x + a.width), a.x - (b.x + b.width)) + Math.max(0, b.y - (a.y + a.height), a.y - (b.y + b.height))
      if (gap < closest) {
        closest = gap
        pair = [a, b]
      }
    }
  if (pair) dig(g, pair[0], pair[1], part.down === true)
  return [...first, ...second]
}

function classicGrid(w: number, h: number, rnd: () => number): Grid | undefined {
  const narrowest = clamp(Math.round(w / 6), 9, 16)
  const shortest = clamp(Math.round(h / 3), 6, 10)
  const root: Part = { x: 0, y: 0, width: w, height: h }
  partition(root, rnd, narrowest, shortest)
  const parts = leaves(root)
  if (parts.length < 2) return undefined
  const g = blankGrid(w, h)
  parts.forEach(part => {
    part.room = g.rooms.length
    addRoom(g, placeRoom(part, rnd), edge => (edge === "top" ? "-" : "|"))
  })
  connect(g, root)
  g.start = between(rnd, 0, g.rooms.length - 1)
  return g
}

// ----- wfc-dungeon: walled rooms and corridors on that scene's tile grid -----

// A tile is six cells by three rows, about square on screen. Rooms are
// rectangles of tiles walled in stone; corridors run tile to tile through
// their middles, a row tall across and two columns wide down, walled on
// both sides, and meet in corners, tees and crossings; every corridor runs
// from a door to a door, as the scene's tile set allows no dead ends.
const TILE_W = 6
const TILE_H = 3

type TileRoom = { x: number; y: number; w: number; h: number }

function tileGrid(w: number, h: number, rnd: () => number): Grid | undefined {
  const gw = Math.floor(w / TILE_W)
  const gh = Math.floor(h / TILE_H)
  if (gw < 5 || gh < 3) return undefined
  const tile = (x: number, y: number) => y * gw + x
  const rooms: TileRoom[] = []
  const target = clamp(Math.round((gw * gh) / 10), 2, 14)
  // Rooms keep a tile apart, so a corridor can pass between any two.
  const crowds = (r: TileRoom) => rooms.some(o => r.x - 1 < o.x + o.w && o.x < r.x + r.w + 1 && r.y - 1 < o.y + o.h && o.y < r.y + r.h + 1)
  for (let tries = 0; tries < 400 && rooms.length < target; tries++) {
    const rw = between(rnd, 2, Math.min(4, gw))
    const rh = between(rnd, 2, Math.min(3, gh))
    const room = { x: between(rnd, 0, gw - rw), y: between(rnd, 0, gh - rh), w: rw, h: rh }
    if (!crowds(room)) rooms.push(room)
  }
  if (rooms.length < 2) return undefined
  const used = new Uint8Array(gw * gh)
  for (const r of rooms) for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) used[tile(x, y)] = 1
  const free = (x: number, y: number) => x >= 0 && y >= 0 && x < gw && y < gh && used[tile(x, y)] === 0

  // The tiles beside a room, and which of its walls each faces: 0 its top,
  // 1 its right, 2 its bottom, 3 its left.
  type Beside = { x: number; y: number; side: number }
  const beside = (r: TileRoom): Beside[] => {
    const list: Beside[] = []
    for (let x = r.x; x < r.x + r.w; x++) list.push({ x, y: r.y - 1, side: 0 }, { x, y: r.y + r.h, side: 2 })
    for (let y = r.y; y < r.y + r.h; y++) list.push({ x: r.x + r.w, y, side: 1 }, { x: r.x - 1, y, side: 3 })
    return list.filter(b => free(b.x, b.y))
  }
  const corridor = new Uint8Array(gw * gh)
  const steps: [number, number][] = []
  const doors: { room: TileRoom; at: Beside }[] = []
  const joined = new Set<string>()

  // The cheapest way through free tiles from beside one room to beside the
  // other: a turn costs, and a corridor already dug is cheap to share.
  const join = (a: number, b: number): boolean => {
    const ra = rooms[a]
    const rb = rooms[b]
    if (!ra || !rb) return false
    const from = beside(ra)
    const to = new Map(beside(rb).map(each => [tile(each.x, each.y), each]))
    if (from.length === 0 || to.size === 0) return false
    const best = new Float64Array(gw * gh * 4).fill(Infinity)
    const before = new Int32Array(gw * gh * 4).fill(-1)
    const queue = heap()
    for (const each of from)
      for (let heading = 0; heading < 4; heading++) {
        const state = tile(each.x, each.y) * 4 + heading
        best[state] = 0
        queue.push([0, state])
      }
    let end = -1
    while (queue.size() > 0) {
      const [cost, state] = queue.pop()
      if (cost > (best[state] ?? Infinity)) continue
      const at = state >> 2
      if (to.has(at)) {
        end = state
        break
      }
      const x = at % gw
      const y = Math.floor(at / gw)
      SIDES.forEach(([dx, dy], turn) => {
        const nx = x + dx
        const ny = y + dy
        if (!free(nx, ny)) return
        const step = (corridor[tile(nx, ny)] === 1 ? 0.5 : 1) + (turn === (state & 3) ? 0 : 1.5)
        const next = tile(nx, ny) * 4 + turn
        if (cost + step < (best[next] ?? Infinity)) {
          best[next] = cost + step
          before[next] = state
          queue.push([cost + step, next])
        }
      })
    }
    if (end < 0) return false
    const path: number[] = []
    for (let state = end; state >= 0; state = before[state] ?? -1) {
      const at = state >> 2
      if (path[path.length - 1] !== at) path.push(at)
    }
    path.forEach((at, i) => {
      corridor[at] = 1
      const next = path[i + 1]
      if (next !== undefined) steps.push([at, next])
    })
    const first = from.find(each => tile(each.x, each.y) === path[path.length - 1])
    const last = to.get(path[0] ?? -1)
    if (first) doors.push({ room: ra, at: first })
    if (last) doors.push({ room: rb, at: last })
    joined.add(`${Math.min(a, b)}-${Math.max(a, b)}`)
    return true
  }

  // A spanning tree by nearness, then a loop or two so not every way is the only way.
  const middle = (r: TileRoom): P2 => [r.x + r.w / 2, r.y + r.h / 2]
  const apart = (i: number, j: number) => {
    const [ax, ay] = middle(rooms[i] ?? { x: 0, y: 0, w: 0, h: 0 })
    const [bx, by] = middle(rooms[j] ?? { x: 0, y: 0, w: 0, h: 0 })
    return (ax - bx) ** 2 + (ay - by) ** 2
  }
  const inTree = [0]
  const outside = rooms.map((_, i) => i).filter(i => i > 0)
  while (outside.length > 0) {
    const pairs = outside.flatMap(j => inTree.map(i => [i, j] as const)).sort((p, q) => apart(p[0], p[1]) - apart(q[0], q[1]))
    const made = pairs.find(([i, j]) => join(i, j))
    if (!made) return undefined
    inTree.push(made[1])
    outside.splice(outside.indexOf(made[1]), 1)
  }
  for (let extra = 0; extra < 1 + Math.floor(rooms.length / 4); extra++) {
    const i = between(rnd, 0, rooms.length - 1)
    const j = between(rnd, 0, rooms.length - 1)
    if (i !== j && !joined.has(`${Math.min(i, j)}-${Math.max(i, j)}`)) join(i, j)
  }

  // Cells.
  const g = blankGrid(w, h)
  for (const r of rooms) addRoom(g, { x: r.x * TILE_W, y: r.y * TILE_H, width: r.w * TILE_W, height: r.h * TILE_H }, () => "W")
  const dug = new Uint8Array(w * h)
  const carve = (x: number, y: number) => {
    if (!isIn(g, x, y)) return
    setGlyph(g, x, y, ".")
    dug[y * w + x] = 1
  }
  const across = (y: number, from: number, to: number) => {
    for (let x = Math.min(from, to); x <= Math.max(from, to); x++) carve(x, y)
  }
  const downward = (x: number, from: number, to: number) => {
    for (let y = Math.min(from, to); y <= Math.max(from, to); y++) {
      carve(x, y)
      carve(x + 1, y)
    }
  }
  for (const [a, b] of steps) {
    const [ax, ay] = [a % gw, Math.floor(a / gw)]
    const [bx, by] = [b % gw, Math.floor(b / gw)]
    if (ay === by) across(ay * TILE_H + 1, Math.min(ax, bx) * TILE_W + 2, Math.max(ax, bx) * TILE_W + 3)
    else downward(ax * TILE_W + 2, Math.min(ay, by) * TILE_H + 1, Math.max(ay, by) * TILE_H + 1)
  }
  for (const { room, at } of doors) {
    const x0 = room.x * TILE_W
    const y0 = room.y * TILE_H
    const x1 = (room.x + room.w) * TILE_W - 1
    const y1 = (room.y + room.h) * TILE_H - 1
    const row = at.y * TILE_H + 1
    const column = at.x * TILE_W + 2
    if (at.side === 1) {
      across(row, x1 + 1, at.x * TILE_W + 3)
      setGlyph(g, x1, row, "+")
    } else if (at.side === 3) {
      across(row, at.x * TILE_W + 2, x0 - 1)
      setGlyph(g, x0, row, "+")
    } else if (at.side === 0) {
      downward(column, row, y0 - 1)
      setGlyph(g, column, y0, "+")
      setGlyph(g, column + 1, y0, "+")
    } else {
      downward(column, y1 + 1, row)
      setGlyph(g, column, y1, "+")
      setGlyph(g, column + 1, y1, "+")
    }
  }
  // Every corridor is walled in, as the tile set draws it.
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (dug[y * w + x] !== 1) continue
      for (const [dx, dy] of MOVES) if (glyphAt(g, x + dx, y + dy) === " " && isIn(g, x + dx, y + dy)) setGlyph(g, x + dx, y + dy, "W")
    }
  // Furniture from the tile set, kept off the ring of floor along the walls
  // so every door still reaches every other: pillars, a pool or a rug; and
  // torches along the top wall, lighting the floor under them.
  for (const room of g.rooms) {
    const x0 = room.x
    const y0 = room.y
    const x1 = room.x + room.width - 1
    const y1 = room.y + room.height - 1
    for (let x = x0 + 3; x < x1 - 1; x += 6) {
      if (glyphAt(g, x, y0) === "W" && glyphAt(g, x, y0 + 1) === ".") {
        setGlyph(g, x, y0, "f")
        setGlyph(g, x, y0 + 1, "l")
      }
    }
    const inner = room.width - 4 >= 6 && room.height - 4 >= 2
    const choice = rnd()
    if (!inner || choice < 0.35) continue
    if (choice < 0.6 && room.width >= 12 && room.height >= 7) {
      for (const [x, y] of [
        [x0 + 3, y0 + 2],
        [x1 - 3, y0 + 2],
        [x0 + 3, y1 - 2],
        [x1 - 3, y1 - 2],
      ] as P2[])
        if (glyphAt(g, x, y) === ".") setGlyph(g, x, y, "B")
    } else if (choice < 0.8) {
      const cx = Math.floor((x0 + x1) / 2)
      const cy = Math.floor((y0 + y1) / 2)
      for (let x = cx - 2; x <= cx + 1; x++) if (x > x0 + 1 && x < x1 - 1) setGlyph(g, x, cy, "~")
      if (room.height >= 8) for (let x = cx - 1; x <= cx; x++) setGlyph(g, x, cy + 1, "~")
    } else {
      for (let y = y0 + 2; y <= y1 - 2; y++) for (let x = x0 + 3; x <= x1 - 3; x++) if (glyphAt(g, x, y) === ".") setGlyph(g, x, y, "=")
    }
  }
  g.start = between(rnd, 0, g.rooms.length - 1)
  return g
}

// A free floor cell in a room, not in front of a door.
function spot(g: Grid, room: Room, rnd: () => number, taken: Set<number>): P2 | undefined {
  for (let tries = 0; tries < 60; tries++) {
    const x = between(rnd, room.x + 1, room.x + room.width - 2)
    const y = between(rnd, room.y + 1, room.y + room.height - 2)
    if (glyphAt(g, x, y) !== "." || taken.has(y * g.w + x)) continue
    if (SIDES.some(([dx, dy]) => glyphAt(g, x + dx, y + dy) === "+")) continue
    taken.add(y * g.w + x)
    return [x, y]
  }
  return undefined
}

// Stairs in the room farthest from the start by walking, then what lives
// on the floor. Undefined when some room cannot be reached.
function populate(g: Grid, depth: number, rnd: () => number): Level | undefined {
  const taken = new Set<number>()
  const startRoom = g.rooms[g.start]
  const start = startRoom && spot(g, startRoom, rnd, taken)
  if (!start) return undefined
  const get: Get = (x, y) => glyphAt(g, x, y)
  const distance = new Map<number, number>([[start[1] * g.w + start[0], 0]])
  const queue: P2[] = [start]
  for (let head = 0; head < queue.length; head++) {
    const [cx, cy] = queue[head] ?? [0, 0]
    for (const [dx, dy] of MOVES) {
      const key = (cy + dy) * g.w + cx + dx
      if (distance.has(key) || !canStep(get, cx, cy, cx + dx, cy + dy)) continue
      distance.set(key, (distance.get(cy * g.w + cx) ?? 0) + 1)
      queue.push([cx + dx, cy + dy])
    }
  }
  const reach = (room: Room) => distance.get((room.y + 1) * g.w + room.x + 1) ?? -1
  if (g.rooms.some(room => reach(room) < 0)) return undefined
  const far = g.rooms.reduce((best, room) => (reach(room) > reach(best) ? room : best))
  const stairs = spot(g, far, rnd, taken)
  if (!stairs) return undefined
  setGlyph(g, start[0], start[1], "<")
  setGlyph(g, stairs[0], stairs[1], ">")
  const plan = FLOORS[depth - 1] ?? FLOORS[0] ?? { monsters: ["rat"], items: ["gold"] }
  const items: Item[] = []
  const itemCount = clamp(g.rooms.length, plan.items.length, 10)
  for (let i = 0; i < itemCount; i++) {
    // Past the floor's own items, mostly gold and now and then a potion.
    const kind: Kind = plan.items[i] ?? (i % 4 === 0 ? "potion" : "gold")
    const room = g.rooms[between(rnd, 0, g.rooms.length - 1)]
    const at = room && spot(g, room, rnd, taken)
    if (!at) continue
    items.push({ kind, x: at[0], y: at[1], amount: kind === "gold" ? between(rnd, 4 + 4 * depth, 10 + 8 * depth) : 0, seen: false })
  }
  const lairs = g.rooms.filter((_, i) => i !== g.start)
  const monsters: Monster[] = []
  const monsterCount = clamp(g.rooms.length + depth - 1, 3, 14)
  for (let i = 0; i < monsterCount; i++) {
    const kind = plan.monsters[i % plan.monsters.length] ?? "rat"
    const species = SPECIES[kind]
    const room = lairs[between(rnd, 0, lairs.length - 1)]
    const at = room && spot(g, room, rnd, taken)
    if (!species || !at) continue
    // Deeper down, more of them are already up and hunting.
    monsters.push({ kind, x: at[0], y: at[1], hp: species.health, awake: rnd() < 0.15 * (depth - 1) })
  }
  return { w: g.w, h: g.h, depth, tiles: g.glyphs.join(""), memory: new Array<number>(g.w * g.h).fill(0), monsters, items }
}

// Two rooms and a corridor, for a floor no seed could dig.
function plainGrid(w: number, h: number): Grid {
  const g = blankGrid(w, h)
  const width = Math.max(5, Math.floor(w / 2) - 4)
  const height = Math.max(4, h - 2)
  addRoom(g, { x: 1, y: 1, width, height }, edge => (edge === "top" ? "-" : "|"))
  addRoom(g, { x: w - width - 1, y: 1, width, height }, edge => (edge === "top" ? "-" : "|"))
  const row = 1 + Math.floor(height / 2)
  for (let x = width + 1; x < w - width - 1; x++) setGlyph(g, x, row, "#")
  setGlyph(g, width, row, "+")
  setGlyph(g, w - width - 1, row, "+")
  return g
}

function newLevel(depth: number, style: Style, w: number, h: number, rnd: () => number): Level {
  for (let attempt = 0; attempt < 40; attempt++) {
    const own = seeded(Math.floor(rnd() * 2 ** 31))
    try {
      const g = style === "tiles" ? tileGrid(w, h, own) : classicGrid(w, h, own)
      const level = g && populate(g, depth, own)
      if (level) return level
    } catch {
      // A corridor found no way through; dig the floor again.
    }
  }
  const g = plainGrid(w, h)
  return populate(g, depth, seeded(Math.floor(rnd() * 2 ** 31))) ?? { w, h, depth, tiles: g.glyphs.join(""), memory: new Array<number>(w * h).fill(0), monsters: [], items: [] }
}

// ---------- Sight ----------

// What the hero sees: recursive shadowcasting over the eight octants, out to
// a radius in columns (a row counts as two, as it looks on screen). Rock and
// walls stop sight; doors, floor and pools let it through.
const SIGHT = 20
const OCTANTS = [
  [1, 0, 0, -1, -1, 0, 0, 1],
  [0, 1, -1, 0, 0, -1, 1, 0],
  [0, 1, 1, 0, 0, -1, -1, 0],
  [1, 0, 0, 1, -1, 0, 0, -1],
]

function sight(level: Level, ox: number, oy: number): Uint8Array {
  const seen = new Uint8Array(level.w * level.h)
  const get = tileOf(level)
  const isOn = (x: number, y: number) => x >= 0 && y >= 0 && x < level.w && y < level.h
  const blocks = (x: number, y: number) => !isOn(x, y) || OPAQUE.includes(get(x, y))
  if (isOn(ox, oy)) seen[oy * level.w + ox] = 1
  const cast = (row: number, start: number, end: number, xx: number, xy: number, yx: number, yy: number) => {
    if (start < end) return
    let newStart = start
    for (let j = row; j <= SIGHT; j++) {
      let dx = -j - 1
      const dy = -j
      let blocked = false
      while (dx <= 0) {
        dx++
        const x = ox + dx * xx + dy * xy
        const y = oy + dx * yx + dy * yy
        const left = (dx - 0.5) / (dy + 0.5)
        const right = (dx + 0.5) / (dy - 0.5)
        if (start < right) continue
        if (end > left) break
        const ax = x - ox
        const ay = (y - oy) * 2
        if (isOn(x, y) && ax * ax + ay * ay <= SIGHT * SIGHT) seen[y * level.w + x] = 1
        if (blocked) {
          if (blocks(x, y)) {
            newStart = right
            continue
          }
          blocked = false
          start = newStart
        } else if (blocks(x, y) && j < SIGHT) {
          blocked = true
          cast(j + 1, start, left, xx, xy, yx, yy)
          newStart = right
        }
      }
      if (blocked) break
    }
  }
  for (let octant = 0; octant < 8; octant++) cast(1, 1, 0, OCTANTS[0]?.[octant] ?? 0, OCTANTS[1]?.[octant] ?? 0, OCTANTS[2]?.[octant] ?? 0, OCTANTS[3]?.[octant] ?? 0)
  return seen
}

// ---------- Playing the dungeon ----------

function newDungeon(style: Style, w: number, h: number, rnd: () => number): Dungeon {
  const level = newLevel(1, style, w, h, rnd)
  const start = startOf(level)
  const d: Dungeon = {
    style,
    level,
    hero: { x: start[0], y: start[1], hp: MAX_HEALTH, gold: 0, potions: 0, reach: 3, armored: false },
    turn: 0,
    said: ["A new hero arrives. The way out is four floors down."],
    phase: "play",
  }
  look(d)
  return d
}

function startOf(level: Level): P2 {
  const at = level.tiles.indexOf("<")
  return at >= 0 ? [at % level.w, Math.floor(at / level.w)] : [1, 1]
}

// The map is remembered wherever the hero has seen; monsters in sight wake,
// and items in sight are noted.
function look(d: Dungeon): Uint8Array {
  const level = d.level
  const seen = sight(level, d.hero.x, d.hero.y)
  const get = tileOf(level)
  for (let i = 0; i < seen.length; i++) {
    if (seen[i] !== 1) continue
    level.memory[i] = 1
    // The rock just behind a wall seen is known too, so the tile style's
    // hatching rims every room and corridor as the scene draws it.
    const glyph = level.tiles[i] ?? " "
    if (glyph !== "W" && glyph !== "f") continue
    const x = i % level.w
    const y = Math.floor(i / level.w)
    for (let dy = -1; dy <= 1; dy++) for (let dx = -2; dx <= 2; dx++) if (get(x + dx, y + dy) === " " && x + dx >= 0 && x + dx < level.w && y + dy >= 0 && y + dy < level.h) level.memory[(y + dy) * level.w + x + dx] = 1
  }
  for (const monster of level.monsters) if (seen[monster.y * level.w + monster.x] === 1) monster.awake = true
  for (const item of level.items) if (seen[item.y * level.w + item.x] === 1) item.seen = true
  return seen
}

const say = (d: Dungeon, text: string) => d.said.push(text)
const speciesOf = (monster: Monster): Species => SPECIES[monster.kind] ?? { glyph: "?", name: "thing", health: 1, damage: [1, 1], aim: 0.4, verb: "hits", slow: false }

// A new turn: last turn's words go, and a foe already dead is forgotten.
function begin(d: Dungeon): void {
  d.said = []
  if (d.foe && d.foe.hp <= 0) d.foe = undefined
}

function attack(d: Dungeon, monster: Monster, rnd: () => number): void {
  const species = speciesOf(monster)
  monster.awake = true
  if (rnd() < HERO_AIM) {
    monster.hp -= between(rnd, 1, d.hero.reach)
    if (monster.hp <= 0) {
      d.level.monsters = d.level.monsters.filter(each => each !== monster)
      say(d, `You kill the ${species.name}!`)
    } else say(d, `You hit the ${species.name}.`)
  } else say(d, `You miss the ${species.name}.`)
  d.foe = { name: species.name, hp: Math.max(0, monster.hp), max: species.health }
}

function pickUp(d: Dungeon): void {
  const { hero, level } = d
  const item = level.items.find(each => each.x === hero.x && each.y === hero.y)
  if (!item) return
  level.items = level.items.filter(each => each !== item)
  if (item.kind === "gold") {
    hero.gold += item.amount
    say(d, `You find ${item.amount} gold.`)
  } else if (item.kind === "potion") {
    hero.potions++
    say(d, "You find a potion. q drinks one.")
  } else if (item.kind === "sword") {
    hero.reach = 5
    say(d, "You wield a short sword.")
  } else if (item.kind === "armor") {
    hero.armored = true
    say(d, "You put on chain mail.")
  } else {
    // A map scroll draws the whole floor, though not what is on it.
    for (let i = 0; i < level.memory.length; i++) if (level.tiles[i] !== " ") level.memory[i] = 1
    say(d, "You read a map scroll. The floor's map unfolds.")
  }
}

// The monsters' half of a turn: each awake one next to the hero strikes,
// the rest come on, the slow ones every other turn.
function monstersAct(d: Dungeon, rnd: () => number, best: State["best"]): void {
  const { hero, level } = d
  const get = tileOf(level)
  const occupied = (x: number, y: number) => level.monsters.some(m => m.x === x && m.y === y)
  for (const monster of level.monsters) {
    if (!monster.awake || d.phase !== "play") continue
    const species = speciesOf(monster)
    if (touching(get, monster.x, monster.y, hero.x, hero.y)) {
      if (rnd() < species.aim - (hero.armored ? 0.15 : 0)) {
        hero.hp -= between(rnd, species.damage[0], species.damage[1])
        say(d, `The ${species.name} ${species.verb} you.`)
      } else say(d, `The ${species.name} misses.`)
      d.foe ??= { name: species.name, hp: monster.hp, max: species.health }
      if (hero.hp <= 0) {
        hero.hp = 0
        d.phase = "dead"
        best.deepest = Math.max(best.deepest, level.depth)
        say(d, `You die on depth ${level.depth}.`)
      }
    } else if (!species.slow || d.turn % 2 === 0) {
      const step = route(
        level.w,
        level.h,
        get,
        monster.x,
        monster.y,
        (x, y) => touching(get, x, y, hero.x, hero.y),
        (x, y) => isWalkable(get(x, y)) && !occupied(x, y) && !(x === hero.x && y === hero.y),
        1500,
      )
      if (step !== undefined && step !== "here") {
        monster.x = step[0]
        monster.y = step[1]
      }
    }
  }
}

function endTurn(d: Dungeon, rnd: () => number, best: State["best"]): void {
  look(d)
  monstersAct(d, rnd, best)
  d.turn++
  if (d.phase === "play" && d.turn % REST === 0 && d.hero.hp < MAX_HEALTH) d.hero.hp++
  look(d)
}

// A step, or a blow when a monster stands there. A step into a wall is
// refused: no turn passes and nothing is drawn.
function heroStep(d: Dungeon, dx: number, dy: number, rnd: () => number, best: State["best"]): boolean {
  const { hero, level } = d
  const get = tileOf(level)
  const tx = hero.x + dx
  const ty = hero.y + dy
  if (!canStep(get, hero.x, hero.y, tx, ty)) return false
  const foe = level.monsters.find(m => m.x === tx && m.y === ty)
  begin(d)
  if (foe) attack(d, foe, rnd)
  else {
    hero.x = tx
    hero.y = ty
    pickUp(d)
    if (get(tx, ty) === ">") say(d, level.depth < FLOORS_DOWN ? "Stairs down: > or Enter takes them." : "The way out: > or Enter climbs out.")
  }
  endTurn(d, rnd, best)
  return true
}

function quaff(d: Dungeon, rnd: () => number, best: State["best"]): boolean {
  begin(d)
  if (d.hero.potions <= 0) {
    say(d, "You have no potions.")
    return true
  }
  d.hero.potions--
  d.hero.hp = Math.min(MAX_HEALTH, d.hero.hp + POTION)
  say(d, "You drink a potion and feel better.")
  endTurn(d, rnd, best)
  return true
}

function descend(d: Dungeon, rnd: () => number, best: State["best"]): boolean {
  const { hero, level } = d
  begin(d)
  if (tileOf(level)(hero.x, hero.y) !== ">") {
    say(d, "There are no stairs here.")
    return true
  }
  best.deepest = Math.max(best.deepest, level.depth)
  if (level.depth >= FLOORS_DOWN) {
    d.phase = "won"
    best.gold = Math.max(best.gold, hero.gold)
    say(d, `You climb out with ${hero.gold} gold!`)
    return true
  }
  d.level = newLevel(level.depth + 1, d.style, level.w, level.h, rnd)
  const start = startOf(d.level)
  hero.x = start[0]
  hero.y = start[1]
  d.foe = undefined
  say(d, `You descend to depth ${d.level.depth}.`)
  look(d)
  return true
}

// Arrows, WASD and the vi keys, with y u b n (or Home, PgUp, End, PgDn) on the diagonals.
const STEPS: Record<string, P2> = {
  up: [0, -1],
  down: [0, 1],
  left: [-1, 0],
  right: [1, 0],
  w: [0, -1],
  s: [0, 1],
  a: [-1, 0],
  d: [1, 0],
  k: [0, -1],
  j: [0, 1],
  h: [-1, 0],
  l: [1, 0],
  y: [-1, -1],
  u: [1, -1],
  b: [-1, 1],
  n: [1, 1],
  home: [-1, -1],
  pageup: [1, -1],
  end: [-1, 1],
  pagedown: [1, 1],
}

const keyName = (key: string) => (key.length === 1 ? key.toLowerCase() : key)
const isConfirm = (key: string) => key === "return" || key === "enter" || key === " " || key === "space"

function dungeonKey(s: State, d: Dungeon, key: string, rnd: () => number): boolean {
  if (key === "r") {
    s.dungeon = newDungeon(d.style, d.level.w, d.level.h, rnd)
    return true
  }
  if (d.phase !== "play") {
    if (!isConfirm(key)) return false
    s.dungeon = newDungeon(d.style, d.level.w, d.level.h, rnd)
    return true
  }
  const step = STEPS[keyName(key)]
  if (step) return heroStep(d, step[0], step[1], rnd, s.best)
  if (key === "q") return quaff(d, rnd, s.best)
  if (key === ">") return descend(d, rnd, s.best)
  if (isConfirm(key)) {
    if (tileOf(d.level)(d.hero.x, d.hero.y) === ">") return descend(d, rnd, s.best)
    begin(d)
    endTurn(d, rnd, s.best)
    return true
  }
  if (key === ".") {
    begin(d)
    endTurn(d, rnd, s.best)
    return true
  }
  return false
}

// ---------- Drawing the dungeon ----------

type Look = "light" | "dark"
const lookOf = (s: State): Look => (s.dark ? "dark" : "light")

// The dungeon-crawl backdrop's own inks, light and dark.
const CLASSIC: Record<Look, Record<string, string>> = {
  light: { page: "#f2efe8", bar: "#e6e0d4", text: "#48423a", hint: "#7b7466", wall: "#665e50", floor: "#aba18c", corridor: "#8a8172", door: "#96631f", stairs: "#285f8c", hero: "#1c1a17", monster: "#b3402f", gold: "#a07812", item: "#6d4da6", shade: "#48423a", shadeInk: "#f2efe8" },
  dark: { page: "#15171b", bar: "#1d2026", text: "#b7b1a4", hint: "#7f7a70", wall: "#8f97a4", floor: "#424954", corridor: "#5f6875", door: "#c4914d", stairs: "#73b6ee", hero: "#f5f2ea", monster: "#f07c66", gold: "#e6c055", item: "#b8a2ec", shade: "#e8e4da", shadeInk: "#15171b" },
}

// The wfc-dungeon tile set's colors: a map inked on parchment by day, the
// dungeon itself by night.
const TILES: Record<Look, Record<string, string>> = {
  light: {
    rock: "#dccca6",
    hatch: "#c7b48b",
    wall: "#4a3a2b",
    floor: "#faf4e5",
    flag: "#e3d5b6",
    door: "#9b6334",
    flame: "#d9662c",
    lit: "#fbefd2",
    pool: "#8fb4c3",
    ripple: "#c3dbe4",
    pillar: "#a89a80",
    rug: "#e9d9b8",
    stairs: "#8b7b5d",
    step: "#cdbd97",
    fog: "#ece3cd",
    hero: "#3a2c20",
    monster: "#b3402f",
    gold: "#b9872f",
    item: "#6d4da6",
    bar: "#e4d9bf",
    text: "#3a2c20",
    hint: "#7b6a52",
    shade: "#3a2c20",
    shadeInk: "#faf4e5",
  },
  dark: {
    rock: "#1e1a25",
    hatch: "#2c2735",
    wall: "#7c7388",
    floor: "#45404c",
    flag: "#3c3743",
    door: "#7a5131",
    flame: "#ffb24a",
    lit: "#5c4c3e",
    pool: "#2b4a64",
    ripple: "#3f6687",
    pillar: "#cfc7b6",
    rug: "#3a3442",
    stairs: "#2d2933",
    step: "#6b6373",
    fog: "#0f0d12",
    hero: "#f2e3c2",
    monster: "#f07c66",
    gold: "#c99b3b",
    item: "#b8a2ec",
    bar: "#17141c",
    text: "#d8cfbd",
    hint: "#857b8f",
    shade: "#f2e3c2",
    shadeInk: "#17141c",
  },
}

type Cell = [string, string, string, boolean]

function classicCell(glyph: string, ink: Record<string, string>): Cell {
  const page = ink.page ?? "#000000"
  const color: Record<string, string | undefined> = { "-": ink.wall, "|": ink.wall, ".": ink.floor, "#": ink.corridor, "+": ink.door, "<": ink.stairs, ">": ink.stairs }
  return [glyph, color[glyph] ?? ink.text ?? "#888888", page, glyph === ">" || glyph === "<"]
}

function tileCell(glyph: string, x: number, y: number, ink: Record<string, string>): Cell {
  const at = (name: string) => ink[name] ?? "#888888"
  if (glyph === " ") return [(x + y) % 4 === 0 ? "╱" : " ", at("hatch"), at("rock"), false]
  if (glyph === "W") return [" ", at("wall"), at("wall"), false]
  if (glyph === "f") return ["*", at("flame"), at("wall"), true]
  if (glyph === "+") return [" ", at("door"), at("door"), false]
  if (glyph === ">") return [">", at("step"), at("stairs"), true]
  if (glyph === "<") return ["<", at("stairs"), at("step"), true]
  if (glyph === "B") return ["o", at("pillar"), at("floor"), true]
  if (glyph === "~") return ["~", at("ripple"), at("pool"), false]
  if (glyph === "=") return [" ", at("rug"), at("rug"), false]
  if (glyph === "l") return [" ", at("lit"), at("lit"), false]
  // Floor flagged in tiles, a dot at each corner.
  return [x % TILE_W === 0 && y % TILE_H === 0 ? "·" : " ", at("flag"), at("floor"), false]
}

// Where the map's top left lands, centered in the view when it is smaller
// and following the hero when it is larger (the pane shrank mid-game).
function offset(size: number, view: number, at: number): number {
  if (size <= view) return -Math.floor((view - size) / 2)
  return clamp(at - Math.floor(view / 2), 0, size - view)
}

function drawDungeon(c: Canvas, s: State, d: Dungeon): string {
  const tiles = d.style === "tiles"
  const ink = tiles ? TILES[lookOf(s)] : CLASSIC[lookOf(s)]
  const at = (name: string) => ink[name] ?? "#888888"
  const ground = tiles ? at("fog") : at("page")
  const { level, hero } = d
  const top = 2
  const viewW = c.w
  const viewH = c.h - 3
  const ox = offset(level.w, viewW, hero.x)
  const oy = offset(level.h, viewH, hero.y)
  const seen = sight(level, hero.x, hero.y)
  const get = tileOf(level)
  const dim = new Map<string, string>()
  const faded = (color: string) => {
    let out = dim.get(color)
    if (out === undefined) {
      out = mix(color, ground, tiles ? 0.55 : 0.6)
      dim.set(color, out)
    }
    return out
  }
  for (let sy = 0; sy < viewH; sy++) {
    for (let sx = 0; sx < viewW; sx++) {
      const mx = sx + ox
      const my = sy + oy
      if (mx < 0 || my < 0 || mx >= level.w || my >= level.h) {
        put(c, sx, top + sy, " ", "", ground)
        continue
      }
      const i = my * level.w + mx
      const isSeen = seen[i] === 1
      if (!isSeen && level.memory[i] !== 1) {
        put(c, sx, top + sy, " ", "", ground)
        continue
      }
      const glyph = get(mx, my)
      const [ch, fg, bg, bold] = tiles ? tileCell(glyph, mx, my, ink) : classicCell(glyph, ink)
      // Rock looks the same seen or remembered, so its hatching runs on in one piece.
      if (isSeen || glyph === " ") put(c, sx, top + sy, ch, fg, bg, bold)
      else put(c, sx, top + sy, ch, faded(fg), tiles ? faded(bg) : bg, false)
    }
  }
  // Something standing on a tile its ink would vanish into (a monster in a
  // red-brown doorway) stands on the floor colour instead.
  const floor = tiles ? at("floor") : at("page")
  const place = (x: number, y: number, ch: string, fg: string, bold: boolean) => {
    const sx = x - ox
    const sy = y - oy
    if (sx < 0 || sy < 0 || sx >= viewW || sy >= viewH) return
    const under = c.bg[(top + sy) * c.w + sx] ?? floor
    put(c, sx, top + sy, ch, fg, contrast(fg, under) < 3 && contrast(fg, floor) > contrast(fg, under) ? floor : undefined, bold)
  }
  for (const item of level.items) {
    const i = item.y * level.w + item.x
    const color = item.kind === "gold" ? at("gold") : at("item")
    if (seen[i] === 1) place(item.x, item.y, GLYPH[item.kind], color, true)
    else if (item.seen && level.memory[i] === 1) place(item.x, item.y, GLYPH[item.kind], faded(color), false)
  }
  for (const monster of level.monsters) if (seen[monster.y * level.w + monster.x] === 1) place(monster.x, monster.y, speciesOf(monster).glyph, at("monster"), true)
  place(hero.x, hero.y, "@", d.phase === "dead" ? at("monster") : at("hero"), true)

  // The message line: this turn's words, the latest kept when they run long.
  let words = d.said.join(" ")
  if (words.length > c.w - 2) {
    const kept: string[] = []
    for (let i = d.said.length - 1; i >= 0; i--) {
      const next = [d.said[i] ?? "", ...kept].join(" ")
      if (next.length > c.w - 2 && kept.length > 0) break
      kept.unshift(d.said[i] ?? "")
    }
    words = kept.join(" ").slice(-(c.w - 2))
  }
  for (let x = 0; x < c.w; x++) put(c, x, 1, " ", "", at("bar"))
  write(c, 1, 1, words, at("text"), at("bar"))

  if (s.paused) banner(c, top, viewH, "paused · p resumes", at("shadeInk"), at("shade"))
  else if (d.phase === "dead") banner(c, top, viewH, [`you died on depth ${level.depth} with ${hero.gold} gold · r or Enter for a new hero`, `you died on depth ${level.depth} · r for a new hero`, "you died · r"], at("shadeInk"), at("shade"))
  else if (d.phase === "won") banner(c, top, viewH, [`you escaped with ${hero.gold} gold · r or Enter for a new dungeon`, `you escaped with ${hero.gold} gold · r plays again`, "you escaped · r"], at("shadeInk"), at("shade"))
  return ground
}

function dungeonStatus(s: State, d: Dungeon, width: number): string {
  const { hero, level } = d
  const kit = `${hero.reach > 3 ? ")" : ""}${hero.armored ? "[" : ""}`
  const best = s.best.gold > 0 ? `best $${s.best.gold}` : s.best.deepest > 0 ? `deepest ${s.best.deepest}` : "best -"
  return fit(
    [
      "Dungeon",
      `depth ${level.depth}/${FLOORS_DOWN}`,
      `HP ${hero.hp}/${MAX_HEALTH}`,
      `$${hero.gold}`,
      `!${hero.potions}`,
      d.foe ? `${d.foe.name} ${d.foe.hp}/${d.foe.max}` : "",
      best,
      kit,
      `turn ${d.turn}`,
    ],
    width,
  )
}

// ---------- The maze: dug, then walked ----------

// A grid of blocks, walls and cells alike, as the saver-maze backdrop has
// it: cell (c, r) is block (2c + 1, 2r + 1), and the block between two cells
// is their passage. A block is two cells wide on screen, so it is square.
type Maze = {
  level: number
  cols: number
  rows: number
  entry: number
  exit: number
  // When each block was dug, in steps of the digger; -1 for solid brick.
  rank: number[]
  total: number
  dug: number
  // Blocks the walker has been on.
  trail: number[]
  bx: number
  by: number
  phase: "dig" | "ready" | "run" | "won"
  // Milliseconds on the clock, counted in its ticks.
  elapsed: number
  isBest: boolean
}

const MAZE_TICK = 100
const DIG_TICK = 40
// About how many ticks the digging takes, whatever the maze's size.
const DIG_TICKS = 36

// A maze for the region at a level: the first fills about half the board,
// and each win is larger until the fourth fills it.
function mazeSize(level: number, w: number, h: number): P2 {
  const most: P2 = [Math.max(3, Math.floor((Math.floor(w / 2) - 1) / 2)), Math.max(2, Math.floor((h - 2 - 1) / 2))]
  const share = (start: number) => Math.min(1, start + ((1 - start) * (level - 1)) / 3)
  return [clamp(Math.round(most[0] * share(0.5)), Math.min(3, most[0]), most[0]), clamp(Math.round(most[1] * share(0.6)), Math.min(2, most[1]), most[1])]
}

// A random depth-first search: run ahead into new cells, back up when boxed in.
function newMaze(level: number, w: number, h: number, rnd: () => number): Maze {
  const [cols, rows] = mazeSize(level, w, h)
  const across = 2 * cols + 1
  const rank = new Array<number>(across * (2 * rows + 1)).fill(-1)
  let total = 0
  const open = (bx: number, by: number) => {
    const i = by * across + bx
    if ((rank[i] ?? 0) < 0) rank[i] = total++
  }
  const entry = rnd() < 0.5 ? 0 : cols - 1
  const exit = cols - 1 - entry
  open(2 * entry + 1, 0)
  const seen = new Set<number>([entry])
  const path: P2[] = [[entry, 0]]
  open(2 * entry + 1, 1)
  while (path.length > 0) {
    const [column, row] = path[path.length - 1] ?? [0, 0]
    const ways = SIDES.filter(([dx, dy]) => {
      const c = column + dx
      const r = row + dy
      return c >= 0 && r >= 0 && c < cols && r < rows && !seen.has(r * cols + c)
    })
    const way = ways[Math.floor(rnd() * ways.length)]
    if (!way) {
      path.pop()
      continue
    }
    const next: P2 = [column + way[0], row + way[1]]
    seen.add(next[1] * cols + next[0])
    open(2 * column + 1 + way[0], 2 * row + 1 + way[1])
    open(2 * next[0] + 1, 2 * next[1] + 1)
    path.push(next)
  }
  // The exit opens last.
  open(2 * exit + 1, 2 * rows)
  const trail = new Array<number>(rank.length).fill(0)
  const bx = 2 * entry + 1
  trail[bx] = 1
  return { level, cols, rows, entry, exit, rank, total, dug: 0, trail, bx, by: 0, phase: "dig", elapsed: 0, isBest: false }
}

const mazeAcross = (m: Maze) => 2 * m.cols + 1
const mazeDown = (m: Maze) => 2 * m.rows + 1
const isDug = (m: Maze, bx: number, by: number) => {
  if (bx < 0 || by < 0 || bx >= mazeAcross(m) || by >= mazeDown(m)) return false
  const rank = m.rank[by * mazeAcross(m) + bx] ?? -1
  return rank >= 0 && rank < m.dug
}
const sizeKey = (m: Maze) => `${m.cols}x${m.rows}`
const seconds = (ms: number) => (ms / 1000).toFixed(1)

function mazeKey(s: State, m: Maze, key: string, rnd: () => number): boolean {
  if (key === "r") {
    s.maze = newMaze(m.level, s.w, s.h, rnd)
    return true
  }
  const step = STEPS[keyName(key)]
  const isOrthogonal = step !== undefined && (step[0] === 0 || step[1] === 0)
  if (m.phase === "dig") {
    if (!isOrthogonal && !isConfirm(key)) return false
    m.dug = m.total
    m.phase = "ready"
    return true
  }
  if (m.phase === "won") {
    if (!isOrthogonal && !isConfirm(key)) return false
    s.maze = newMaze(m.level + 1, s.w, s.h, rnd)
    return true
  }
  if (!step || !isOrthogonal) return false
  const [dx, dy] = step
  if (!isDug(m, m.bx + dx, m.by + dy)) return false
  const across = mazeAcross(m)
  // A key goes from cell to cell: through the passage between them, or
  // through the gap at the top or the bottom.
  m.bx += dx
  m.by += dy
  m.trail[m.by * across + m.bx] = 1
  const isCell = m.bx % 2 === 1 && m.by % 2 === 1
  const isGap = m.by === 0 || m.by === mazeDown(m) - 1
  if (!isCell && !isGap && isDug(m, m.bx + dx, m.by + dy)) {
    m.bx += dx
    m.by += dy
    m.trail[m.by * across + m.bx] = 1
  }
  if (m.phase === "ready") m.phase = "run"
  if (m.by === mazeDown(m) - 1) {
    m.phase = "won"
    const key = sizeKey(m)
    const best = s.best.maze[key]
    m.isBest = best === undefined || m.elapsed < best
    if (m.isBest) s.best.maze[key] = m.elapsed
  }
  return true
}

// The digger's steps, or with less motion asked for, the whole maze at once.
function mazeTick(m: Maze, isStill: boolean): boolean {
  if (m.phase === "dig") {
    m.dug = isStill ? m.total : Math.min(m.total, m.dug + Math.max(1, Math.ceil(m.total / DIG_TICKS)))
    if (m.dug >= m.total) m.phase = "ready"
    return true
  }
  if (m.phase === "run") {
    m.elapsed += MAZE_TICK
    return true
  }
  return false
}

// The one route from the gap at the top to the gap at the bottom, lit when
// the walker is out.
function mazeRoute(m: Maze): Set<number> {
  const across = mazeAcross(m)
  const start = 2 * m.entry + 1
  const goal = (mazeDown(m) - 1) * across + 2 * m.exit + 1
  const previous = new Map<number, number>([[start, -1]])
  const queue = [start]
  for (let head = 0; head < queue.length; head++) {
    const at = queue[head] ?? 0
    if (at === goal) break
    for (const [dx, dy] of SIDES) {
      const x = (at % across) + dx
      const y = Math.floor(at / across) + dy
      const next = y * across + x
      if (!isDug(m, x, y) || previous.has(next)) continue
      previous.set(next, at)
      queue.push(next)
    }
  }
  const lit = new Set<number>()
  if (!previous.has(goal)) return lit
  for (let at = goal; at >= 0; at = previous.get(at) ?? -1) lit.add(at)
  return lit
}

// The saver-maze backdrop's colors.
const BRICKS: Record<Look, Record<string, string>> = {
  light: { ground: "#e9e2d4", brick: "#b2563c", mortar: "#e3d2bd", floor: "#f4ede1", trail: "#c4d3ea", route: "#e8a08a", digger: "#e8a526", walker: "#1f4fb5", gap: "#e9c9b8", bar: "#ddd3c0", text: "#3d2c22", hint: "#7a6a5c", shade: "#3d2c22", shadeInk: "#f4ede1" },
  dark: { ground: "#0e0f13", brick: "#5f2c22", mortar: "#2a1511", floor: "#22252d", trail: "#2f3d55", route: "#6b5130", digger: "#ffcf5a", walker: "#9cc8ff", gap: "#3a3226", bar: "#16171c", text: "#d9d2c6", hint: "#7e7a74", shade: "#e9e2d4", shadeInk: "#0e0f13" },
}

// A coarse maze, for a frame that would pass the tree's bounds: its bricks
// are solid blocks of brick on the floor's ground, so a row is a few long
// runs rather than a run for every wall.
function drawMaze(c: Canvas, s: State, m: Maze, isCoarse = false): string {
  const ink = BRICKS[lookOf(s)]
  const at = (name: string) => ink[name] ?? "#888888"
  const across = mazeAcross(m)
  const down = mazeDown(m)
  const top = 1
  const rows = c.h - 2
  const left = -offset(across * 2, c.w, m.bx * 2 + 1)
  const high = top - offset(down, rows, m.by)
  for (let y = top; y < top + rows; y++) for (let x = 0; x < c.w; x++) put(c, x, y, " ", "", at("ground"))
  const route = m.phase === "won" ? mazeRoute(m) : new Set<number>()
  const digger = m.phase === "dig" ? m.rank.indexOf(m.dug - 1) : -1
  for (let by = 0; by < down; by++) {
    const sy = high + by
    if (sy < top || sy >= top + rows) continue
    for (let bx = 0; bx < across; bx++) {
      const i = by * across + bx
      for (let k = 0; k < 2; k++) {
        const sx = left + bx * 2 + k
        if (sx < 0 || sx >= c.w) continue
        if (!isDug(m, bx, by)) {
          // Running bond: a course a row, a joint every two blocks, staggered.
          const isJoint = (sx + 2 * (by % 2)) % 4 === 3
          if (isCoarse) put(c, sx, sy, "█", at("brick"), at("floor"))
          else put(c, sx, sy, isJoint ? "▕" : "▁", at("mortar"), at("brick"))
          continue
        }
        const isGap = by === down - 1 && m.phase !== "won"
        const bg = route.has(i) ? at("route") : m.trail[i] === 1 ? at("trail") : isGap ? at("gap") : at("floor")
        put(c, sx, sy, " ", "", bg)
      }
    }
  }
  const mark = (block: number, color: string) => {
    if (block < 0) return
    const sx = left + (block % across) * 2
    const sy = high + Math.floor(block / across)
    if (sy < top || sy >= top + rows) return
    put(c, sx, sy, "▐", color, undefined, true)
    put(c, sx + 1, sy, "▌", color, undefined, true)
  }
  if (digger >= 0) mark(digger, at("digger"))
  else mark(m.by * across + m.bx, at("walker"))
  const best = s.best.maze[sizeKey(m)]
  if (s.paused) banner(c, top, rows, "paused · p resumes", at("shadeInk"), at("shade"))
  else if (m.phase === "ready") banner(c, top, rows, ["arrows walk to the gap at the bottom · the clock starts on your first step", "the clock starts on your first step", "walk to the bottom"], at("shadeInk"), at("shade"))
  else if (m.phase === "won") {
    const time = `out in ${seconds(m.elapsed)} s`
    const record = m.isBest ? " · a best for this size" : best !== undefined ? ` · best ${seconds(best)} s` : ""
    banner(c, top, rows, [`${time}${record} · a key for a larger maze`, `${time} · a key for a larger maze`, time], at("shadeInk"), at("shade"))
  }
  return at("ground")
}

function mazeStatus(s: State, m: Maze, width: number): string {
  const best = s.best.maze[sizeKey(m)]
  return fit(["Maze", `${seconds(m.elapsed)} s`, `best ${best === undefined ? "-" : `${seconds(best)} s`}`, `level ${m.level}`, `${m.cols}×${m.rows}`], width)
}

// ---------- The frame ----------

const HINTS: Record<GameId, string[]> = {
  dungeon: [
    "arrows, WASD or hjkl move (yubn diagonal) · bump to attack · q quaffs · > descends · r new hero · p pauses",
    "arrows/WASD/hjkl move · bump attacks · q quaffs · > descends · r new hero",
    "arrows move · bump attacks · q quaffs · > descends · r restarts",
    "arrows move · bump attacks · q quaff · > descend · r restart",
    "arrows · bump · q quaff · > down · r",
  ],
  maze: ["arrows walk from the top gap to the bottom one · r a new maze · p pauses · Esc to the prompt", "arrows walk to the bottom gap · r new maze · p pauses", "arrows walk · r new maze"],
}

const hintFor = (game: GameId, width: number) => HINTS[game].find(each => each.length <= width) ?? (HINTS[game][HINTS[game].length - 1] ?? "").slice(0, width)

const isTooSmall = (s: State) => s.w < LEAST[s.game][0] || s.h < LEAST[s.game][1]

function draw(surface: Surface, s: State): RenderElement {
  const ink = s.game === "maze" ? BRICKS[lookOf(s)] : s.scene === "wfc-dungeon" ? TILES[lookOf(s)] : CLASSIC[lookOf(s)]
  const bar = ink.bar ?? "#1b1d21"
  const text = ink.text ?? "#c8c8c8"
  if (isTooSmall(s)) {
    const c = canvas(s.w, s.h, bar)
    smallNote("Make the pane a little bigger to play.", s.w, s.h).forEach((line, y) => write(c, 0, y, line, text))
    return render(surface, c, bar)
  }
  const frame = (isCoarse: boolean): [Canvas, string] => {
    const c = canvas(s.w, s.h, bar)
    let ground = bar
    let status = ""
    if (s.game === "dungeon" && s.dungeon) {
      ground = drawDungeon(c, s, s.dungeon)
      status = dungeonStatus(s, s.dungeon, s.w - 2)
    } else if (s.game === "maze" && s.maze) {
      ground = drawMaze(c, s, s.maze, isCoarse)
      status = mazeStatus(s, s.maze, s.w - 2)
    }
    for (let x = 0; x < s.w; x++) {
      put(c, x, 0, " ", "", bar)
      put(c, x, s.h - 1, " ", "", bar)
    }
    write(c, 1, 0, status, text, bar, true)
    write(c, 1, s.h - 1, hintFor(s.game, s.w - 2), ink.hint ?? text, bar)
    return [c, ground]
  }
  const [fine, ground] = frame(false)
  return renderWithin(surface, fine, ground, BUDGET) ?? render(surface, ...frame(true))
}

// ---------- The clock ----------

// How often the shown game ticks, or 0 when nothing in it moves by itself.
function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.paused || isTooSmall(s)) return 0
  if (s.game === "maze" && s.maze) {
    if (s.maze.phase === "dig") return DIG_TICK
    if (s.maze.phase === "run") return MAZE_TICK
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
  if (s.game === "maze" && s.maze) return mazeTick(s.maze, surface.isMotionReduced)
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

const styleOf = (scene: string): Style => (scene === "wfc-dungeon" ? "tiles" : "classic")

// The current game, made for the region if it is not there yet.
function ensure(s: State): void {
  if (isTooSmall(s)) return
  const rnd = random(s)
  if (s.game === "dungeon") s.dungeon ??= newDungeon(styleOf(s.scene), s.w, s.h - 3, rnd)
  if (s.game === "maze") s.maze ??= newMaze(1, s.w, s.h, rnd)
}

function onKey(s: State, e: ClientKeyEvent): boolean {
  if (isTooSmall(s)) return false
  ensure(s)
  if (e.key === "p") {
    s.paused = !s.paused
    return true
  }
  if (s.paused) {
    if (e.key !== "r") return false
    s.paused = false
  }
  const rnd = random(s)
  if (s.game === "dungeon" && s.dungeon) return dungeonKey(s, s.dungeon, e.key, rnd)
  if (s.game === "maze" && s.maze) return mazeKey(s, s.maze, e.key, rnd)
  return false
}

// ---------- The module ----------

type Asked = { game: GameId; scene: string; ask: number; dark: boolean; seed: number | undefined }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as Record<string, JsonValue | undefined>) : {}
  const scene = typeof p.scene === "string" ? p.scene : ""
  const game: GameId = p.game === "maze" || p.game === "dungeon" ? p.game : scene === "saver-maze" ? "maze" : "dungeon"
  return { game, scene: scene === "" && game === "maze" ? "saver-maze" : scene, ask: typeof p.ask === "number" ? p.ask : 0, dark: p.dark !== false, seed: typeof p.seed === "number" ? p.seed : undefined }
}

// The region this instance has: its laid-out size, or before the first
// layout the size the pane asked for.
function regionOf(props: JsonValue, surface: Surface): P2 {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 72
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 22
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

// Whether the game shown has not begun, so a new size can dig it again.
function isUntouched(s: State): boolean {
  if (s.game === "dungeon") return s.dungeon === undefined || (s.dungeon.turn === 0 && s.dungeon.level.depth === 1)
  return s.maze === undefined || (s.maze.level === 1 && (s.maze.phase === "dig" || s.maze.phase === "ready"))
}

const Play: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    s = { game: asked.game, scene: asked.scene, ask: asked.ask, seed: asked.seed ?? freshSeed(), w, h, dark: asked.dark, paused: false, best: { gold: 0, deepest: 0, maze: {} }, n: 0 }
    ensure(s)
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || asked.game !== s.game || asked.scene !== s.scene || asked.dark !== s.dark || w !== s.w || h !== s.h) {
    // Play pressed again, another backdrop, another look, or a new size: a
    // new state, drawn now. A game under way keeps going at a new size.
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    const isNewGame = asked.ask !== next.ask || asked.game !== next.game || asked.scene !== next.scene
    if (isNewGame || ((w !== next.w || h !== next.h) && isUntouched(next))) {
      next.dungeon = undefined
      next.maze = undefined
      next.paused = false
    }
    next.ask = asked.ask
    next.game = asked.game
    next.scene = asked.scene
    next.dark = asked.dark
    next.w = w
    next.h = h
    ensure(next)
    next.n++
    s = next
    surface.setState(s)
  }
  sync(surface, s)
  return draw(surface, s)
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
