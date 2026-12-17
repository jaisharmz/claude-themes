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

// The automata and falling-sand backdrops, played. `props.game` picks one of
// seven sandboxes:
//
// - life: Conway's Life on a board of its own size, up to 1,024 cells a side,
//   seen through a view that zooms (z out, x in) and pans (the arrows, or a
//   drag once the cells are smaller than a pixel). It opens on the backdrop's
//   own pieces; g walks the number keys through the stamps and four groups
//   of presets: Evolving (methuselahs, a switch engine, soups and crashes),
//   Shooters (guns, puffers and a gun duel), Logic (gates, a half and a full
//   adder, a 2-bit adder, a 2-by-2 multiplier, a 2-to-4 decoder and a 4-to-1
//   multiplexer) and Circuits (a 2-bit subtractor, a 2-bit comparator and a
//   2-bit ALU with four operations), all built from glider guns,
//   eaters and the vanishing crossing, with inputs that switch guns on and
//   off and outputs read as glider or no glider at labelled ports.
// - rule: an elementary automaton of any rule number, grown a row at a time.
// - wireworld: wire, electron heads and tails, painted, stamped and run.
// - brain: Brian's Brain, three states that fire, tire and rest.
// - ant: Langton's ant and its many-colour kin, one-state turmites.
// - reaction: Gray-Scott reaction-diffusion on a coarse grid.
// - sand: sand, water, stone, wood, fire and smoke painted with a brush.
//
// Every board is drawn in half-cell pixels, two to a text cell, so a pixel is
// about square. At one cell a pixel a cell is a pixel; zoomed in a cell takes
// two to four pixels a side; zoomed out a pixel shades the share of its block
// of cells that is alive, so a board ten times the pane still reads.
//
// Life's board is bit-packed, 32 cells to a word, and a generation adds the
// neighbours as bits, 32 cells at once, skipping rows whose neighbourhood is
// empty: a busy 1,000 by 1,000 board steps in well under a millisecond.
//
// The world lives beside the instance, not in its state: the state is a
// counter whose change asks for the next frame. A clock runs only while
// something moves, and none in a window without the focus.

type Variant = "life" | "wireworld" | "sand" | "rule" | "brain" | "ant" | "reaction"
const VARIANTS: readonly Variant[] = ["life", "wireworld", "sand", "rule", "brain", "ant", "reaction"]

type P2 = [number, number]
type State = { n: number }
type Surface = ClientSurface<State>

// The spans the terminal's rows may take before their colours merge.
const SPAN_BUDGET = 1000

// The smallest region drawn as a board, and the largest the boards use.
const MIN_COLUMNS = 20
const MIN_ROWS = 6
const MAX_COLUMNS = 160
const MAX_ROWS = 60
// The largest board a side, and the panel's width beside a wide board.
const MAX_BOARD = 1024
const PANEL = 28
const PANEL_FROM = 70

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

// Seeded, so a test can replay a run; the seed lives in the world.
function randomOf(world: { seed: number }): () => number {
  return () => {
    let t = (world.seed = (world.seed + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Each speed: milliseconds between ticks and generations a tick, slowest
// first; + and - move along it. The fast ones run many generations a tick,
// within a few milliseconds.
const SPEEDS: readonly [number, number][] = [[1000, 1], [500, 1], [250, 1], [125, 1], [64, 1], [32, 1], [32, 4], [32, 16], [32, 64]]
const DEFAULT_SPEED = 3
const rateOf = (speed: number) => {
  const [ms, gens] = SPEEDS[speed] ?? [125, 1]
  return Math.round((1000 / ms) * gens)
}
// A tick's work stops here, whatever the speed asked for.
const TICK_BUDGET_MS = 14
// Sand ticks at a fixed rate; it moves a pixel a tick.
const SAND_MS = 50

// Zoom: cells a pixel, from four pixels a cell to sixteen cells a pixel.
const ZOOMS = [0.25, 1 / 3, 0.5, 1, 2, 3, 4, 6, 8, 12, 16]
const ONE = 3

// ---------- The bit-packed plane ----------

// A Life board: row y is `stride` 32-bit words, cell x in word x >> 5 at bit
// x & 31. Its edges wrap, or with `isOpen` the cells past them are dead.
export type Plane = { w: number; h: number; stride: number; cells: Int32Array; spare: Int32Array; s0: Int32Array; s1: Int32Array; live: Uint8Array; isOpen: boolean }

export function plane(w: number, h: number, isOpen = false): Plane {
  const stride = (w + 31) >>> 5
  return { w, h, stride, cells: new Int32Array(stride * h), spare: new Int32Array(stride * h), s0: new Int32Array(stride * 3), s1: new Int32Array(stride * 3), live: new Uint8Array(h), isOpen }
}

export function cellAt(p: Plane, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= p.w || y >= p.h) return 0
  return ((p.cells[y * p.stride + (x >>> 5)] ?? 0) >>> (x & 31)) & 1
}

// Sets a cell, its place wrapped onto the board.
export function setCell(p: Plane, x: number, y: number, value: number): void {
  const cx = ((x % p.w) + p.w) % p.w
  const cy = ((y % p.h) + p.h) % p.h
  const i = cy * p.stride + (cx >>> 5)
  const bit = 1 << (cx & 31)
  p.cells[i] = value ? (p.cells[i] ?? 0) | bit : (p.cells[i] ?? 0) & ~bit
}

// One generation. Each row's sums of three across are made once, into a slot
// of three that rolls down the board: s0 the low bit, s1 the high. A cell's
// nine-cell count is the three rows' sums added as bits, and it lives on a
// count of 3, or of 4 counting itself. Answers whether anything changed.
export function planeStep(p: Plane): boolean {
  const { w, h, stride, cells, isOpen, s0, s1, live } = p
  const to = p.spare
  const last = stride - 1
  const top = (w - 1) & 31
  const mask = top === 31 ? -1 : (1 << (top + 1)) - 1
  for (let y = 0; y < h; y++) {
    let any = 0
    const o = y * stride
    for (let j = 0; j < stride; j++) any |= cells[o + j]!
    live[y] = any !== 0 ? 1 : 0
  }
  const sums = (y: number, k: number) => {
    const d = k * stride
    if (y < 0 || y >= h) {
      for (let j = 0; j < stride; j++) s0[d + j] = s1[d + j] = 0
      return
    }
    const o = y * stride
    const wrapWest = isOpen ? 0 : (cells[o + last]! >>> top) & 1
    const wrapEast = isOpen ? 0 : cells[o]! & 1
    for (let j = 0; j < stride; j++) {
      const c = cells[o + j]!
      const west = (c << 1) | (j === 0 ? wrapWest : cells[o + j - 1]! >>> 31)
      const east = j === last ? (c >>> 1) | (wrapEast << top) : (c >>> 1) | (cells[o + j + 1]! << 31)
      const x = west ^ c
      s0[d + j] = x ^ east
      s1[d + j] = (west & c) | (east & x)
    }
  }
  const wrapRow = (y: number) => (isOpen ? y : (y + h) % h)
  const isLive = (y: number) => (y < 0 || y >= h ? false : live[y] === 1)
  let changed = false
  let ku = 0
  let km = 1
  let kd = 2
  let ready = false
  for (let y = 0; y < h; y++) {
    const up = wrapRow(y - 1)
    const down = wrapRow(y + 1)
    const o = y * stride
    if (!isLive(up) && !isLive(y) && !isLive(down)) {
      for (let j = 0; j < stride; j++) to[o + j] = 0
      ready = false
      continue
    }
    if (!ready) {
      sums(up, ku)
      sums(y, km)
    }
    sums(down, kd)
    const du = ku * stride
    const dm = km * stride
    const dd = kd * stride
    for (let j = 0; j < stride; j++) {
      const a0 = s0[du + j]!
      const a1 = s1[du + j]!
      const b0 = s0[dm + j]!
      const b1 = s1[dm + j]!
      const c0 = s0[dd + j]!
      const c1 = s1[dd + j]!
      const x0 = a0 ^ b0
      const t0 = x0 ^ c0
      const carry = (a0 & b0) | (c0 & x0)
      const pa = a1 ^ b1
      const pb = c1 ^ carry
      const t1 = pa ^ pb
      const g1 = a1 & b1
      const g2 = c1 & carry
      const g3 = pa & pb
      const t2 = g1 ^ g2 ^ g3
      const t3 = (g1 & g2) | (g1 & g3) | (g2 & g3)
      const alive = cells[o + j]!
      let next = ~t3 & ((t0 & t1 & ~t2) | (alive & ~t0 & ~t1 & t2))
      if (j === last) next &= mask
      if (next !== alive) changed = true
      to[o + j] = next
    }
    const rest = ku
    ku = km
    km = kd
    kd = rest
    ready = true
  }
  p.cells = to
  p.spare = cells
  return changed
}

const bitsIn = (value: number) => {
  let x = value - ((value >>> 1) & 0x55555555)
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24
}

export function planePopulation(p: Plane): number {
  let count = 0
  for (let i = 0; i < p.cells.length; i++) count += bitsIn(p.cells[i]!)
  return count
}

// Live cells in row y from x for n cells, clipped to the board.
function countRow(p: Plane, y: number, x: number, n: number): number {
  if (y < 0 || y >= p.h) return 0
  let from = Math.max(0, x)
  const end = Math.min(p.w, x + n)
  let count = 0
  const o = y * p.stride
  while (from < end) {
    const word = from >>> 5
    const bit = from & 31
    const take = Math.min(32 - bit, end - from)
    const part = take === 32 ? p.cells[o + word]! : (p.cells[o + word]! >>> bit) & ((1 << take) - 1)
    count += bitsIn(part)
    from += take
  }
  return count
}

function planeFrom(bytes: Uint8Array, w: number, h: number, isOpen = false): Plane {
  const p = plane(w, h, isOpen)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (bytes[y * w + x] === 1) setCell(p, x, y, 1)
  return p
}

// A copy of a plane at another size, centred on it.
function refitPlane(from: Plane, w: number, h: number): Plane {
  const to = plane(w, h, from.isOpen)
  const dx = Math.floor((w - from.w) / 2)
  const dy = Math.floor((h - from.h) / 2)
  for (let y = 0; y < from.h; y++) {
    const ty = y + dy
    if (ty < 0 || ty >= h) continue
    for (let x = 0; x < from.w; x++) {
      const tx = x + dx
      if (tx >= 0 && tx < w && cellAt(from, x, y) === 1) setCell(to, tx, ty, 1)
    }
  }
  return to
}
// ---------- Patterns ----------

// The shapes of the Life backdrops (src/themes/automata.ts), each checked
// there by running it, and the stamps the number keys put down.
const GUN = [
  "........................O...........",
  "......................O.O...........",
  "............OO......OO............OO",
  "...........O...O....OO............OO",
  "OO........O.....O...OO..............",
  "OO........O...O.OO....O.O...........",
  "..........O.....O.......O...........",
  "...........O...O....................",
  "............OO......................",
]
const EATER = ["OO..", "O.O.", "..O.", "..OO"]

const SHAPES: Record<string, readonly string[]> = {
  glider: [".O.", "..O", "OOO"],
  lwss: [".O..O", "O....", "O...O", "OOOO."],
  mwss: ["...O..", ".O...O", "O.....", "O....O", "OOOOO."],
  hwss: ["...OO..", ".O....O", "O......", "O.....O", "OOOOOO."],
  rpentomino: [".OO", "OO.", ".O."],
  gun: GUN,
  eater: EATER,
  block: ["OO", "OO"],
  beehive: [".OO.", "O..O", ".OO."],
  loaf: [".OO.", "O..O", ".O.O", "..O."],
  boat: ["OO.", "O.O", ".O."],
  ship: ["OO.", "O.O", ".OO"],
  tub: [".O.", "O.O", ".O."],
  pond: [".OO.", "O..O", "O..O", ".OO."],
  snake: ["OO.O", "O.OO"],
  carrier: ["OO..", "O..O", "..OO"],
  barge: [".O..", "O.O.", ".O.O", "..O."],
  blinker: ["OOO"],
  toad: [".OOO", "OOO."],
  beacon: ["OO..", "OO..", "..OO", "..OO"],
  clock: ["..O.", "O.O.", ".O.O", ".O.."],
  pulsar: ["..OOO...OOO..", ".............", "O....O.O....O", "O....O.O....O", "O....O.O....O", "..OOO...OOO..", ".............", "..OOO...OOO..", "O....O.O....O", "O....O.O....O", "O....O.O....O", ".............", "..OOO...OOO.."],
  caterer: ["..O.....", "O...OOOO", "O...O...", "O.......", "...O....", ".OO....."],
  mold: ["...OO.", "..O..O", "O..O.O", "....O.", "O.OO..", ".O...."],
  octagon: ["...OO...", "..O..O..", ".O....O.", "O......O", "O......O", ".O....O.", "..O..O..", "...OO..."],
  fumarole: ["...OO...", ".O....O.", ".O....O.", ".O....O.", "..O..O..", "O.O..O.O", "OO....OO"],
  unix: [".OO.....", ".OO.....", "........", ".O......", "O.O.....", "O..O..OO", "....O.OO", "..OO...."],
  figureEight: ["OOO...", "OOO...", "OOO...", "...OOO", "...OOO", "...OOO"],
  galaxy: ["OOOOOO.OO", "OOOOOO.OO", ".......OO", "OO.....OO", "OO.....OO", "OO.....OO", "OO.......", "OO.OOOOOO", "OO.OOOOOO"],
  penta: ["..O....O..", "OO.OOOO.OO", "..O....O.."],
  queenBee: [".........O............", ".......O.O............", "......O.O.............", "OO...O..O...........OO", "OO....O.O...........OO", ".......O.O............", ".........O............"],
}

const STAMPS = [
  { name: "glider", short: "glider", shape: "glider" },
  { name: "spaceship", short: "ship", shape: "lwss" },
  { name: "pulsar", short: "pulsar", shape: "pulsar" },
  { name: "glider gun", short: "gun", shape: "gun" },
  { name: "R-pentomino", short: "R-pent", shape: "rpentomino" },
  { name: "eater", short: "eater", shape: "eater" },
  { name: "acorn", short: "acorn", shape: "acorn" },
  { name: "Simkin gun", short: "Simkin", shape: "simkin" },
] as const

function cellsOf(rows: readonly string[]): P2[] {
  return rows.flatMap((row, y) => [...row].flatMap((c, x): P2[] => (c === "O" ? [[x, y]] : [])))
}

// Turns a pattern a quarter at a time (turn 0 to 3), mirrored when 4 to 7.
function oriented(cells: readonly P2[], turn: number): P2[] {
  return cells.map(([x, y]) => {
    let p: P2 = [x, y]
    for (let i = 0; i < (turn & 3); i++) p = [-p[1], p[0]]
    if (turn & 4) p = [-p[0], p[1]]
    return p
  })
}

function boundsOf(cells: readonly P2[]): [number, number, number, number] {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of cells) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x)
    bottom = Math.max(bottom, y)
  }
  return cells.length === 0 ? [0, 0, 0, 0] : [left, top, right, bottom]
}

function normalized(cells: readonly P2[]): P2[] {
  const [left, top] = boundsOf(cells)
  return cells.map(([x, y]): P2 => [x - left, y - top])
}

function shapeOf(name: string, turn = 0): P2[] {
  if (name === "gun+eater") {
    // The eater sits where each glider meets it, so nothing leaves the gun to
    // wrap round the board (the backdrop's EATER_AT, found by simulation).
    const cells = [...cellsOf(GUN), ...cellsOf(EATER).map(([x, y]): P2 => [x + 28, y + 14])]
    return normalized(oriented(cells, turn))
  }
  return normalized(oriented(cellsOf(SHAPES[name] ?? []), turn))
}

// Every cell a piece reaches over its first generations, on an open plane,
// so the seeding keeps the next piece clear of all its phases.
const reaches = new Map<string, P2[]>()

function reachOf(name: string, turn: number, generations: number): P2[] {
  const key = `${name}:${turn}:${generations}`
  const known = reaches.get(key)
  if (known) return known
  const pack = (x: number, y: number) => (x + 1024) * 4096 + y + 1024
  const NEIGHBOURS = [-4097, -4096, -4095, -1, 1, 4095, 4096, 4097]
  let alive = new Set(shapeOf(name, turn).map(([x, y]) => pack(x, y)))
  const seen = new Set(alive)
  for (let g = 0; g < generations; g++) {
    const counts = new Map<number, number>()
    for (const cell of alive) for (const step of NEIGHBOURS) counts.set(cell + step, (counts.get(cell + step) ?? 0) + 1)
    const next = new Set<number>()
    for (const [cell, n] of counts) if (n === 3 || (n === 2 && alive.has(cell))) next.add(cell)
    alive = next
    for (const cell of alive) seen.add(cell)
  }
  const area = [...seen].map((cell): P2 => [Math.floor(cell / 4096) - 1024, (cell % 4096) - 1024])
  reaches.set(key, area)
  return area
}

// Patterns written as run-length text ("b" dead, "o" alive, "$" a new row, a
// number repeating what follows). Each named one below was checked here by
// running it: see tests/play-life.test.ts and src/automata/NOTICE.md.
export function fromRle(text: string): P2[] {
  const cells: P2[] = []
  let x = 0
  let y = 0
  let count = ""
  for (const ch of text) {
    if (ch >= "0" && ch <= "9") {
      count += ch
      continue
    }
    const n = count === "" ? 1 : Number(count)
    count = ""
    if (ch === "b" || ch === ".") x += n
    else if (ch === "o" || ch === "O") {
      for (let k = 0; k < n; k++) cells.push([x + k, y])
      x += n
    } else if (ch === "$") {
      y += n
      x = 0
    } else if (ch === "!") break
  }
  return cells
}

// Methuselahs, small seeds with long histories, and their known lifespans on
// an open plane (the tests run each to it): the R-pentomino (Conway, 1970),
// Acorn (Charles Corderman), diehard, which dies, rabbits (Andrew Trevorrow,
// 1986) and the B-heptomino.
export const METHUSELAHS = {
  rpentomino: { rle: "b2o$2ob$bo!", lifespan: 1103, population: 116 },
  acorn: { rle: "bo5b$3bo3b$2o2b3o!", lifespan: 5206, population: 633 },
  diehard: { rle: "6bob$2o6b$bo3b3o!", lifespan: 130, population: 0 },
  rabbits: { rle: "o3b3o$3o2bob$bo!", lifespan: 17331, population: 1744 },
  bheptomino: { rle: "ob2o$3ob$bo!", lifespan: 148, population: 28 },
} as const

// Paul Callahan's ten cells of unbounded growth (1997): they become a switch
// engine that lays a line of blocks for ever.
export const SWITCH_ENGINE = "6bo$4bob2o$4bobo$4bo$2bo$obo!"

// Michael Simkin's glider gun (2015): 36 cells that fire a glider every 120
// generations, up and to the left.
export const SIMKIN_GUN = "2o5b2o$2o5b2o2$4b2o$4b2o5$22b2ob2o$21bo5bo$21bo6bo2b2o$21b3o3bo3b2o$26bo4$20b2o$20bo$21b3o$23bo!"

// The space rake (a backward rake, c/2): it flies right and leaves a glider
// every 20 generations flying back. Its 65 cells were checked here by
// running them for 3,000 generations.
export const SPACE_RAKE = "11b2o5b4o$9b2ob2o3bo3bo$9b4o8bo$10b2o5bo2bob2$8bo13b$7b2o8b2o3b$6bo9bo2bo2b$7b5o4bo2bo2b$8b4o3b2ob2o2b$11bo4b2o4b4$18b4o$o2bo13bo3bo$4bo16bo$o3bo12bo2bo$b4o!"
// The space rake with its upper engine taken off: what is left is a puffer,
// its front keeping its shape every 100 generations while its smoke spreads
// and throws gliders back. Found here by taking the rake apart.
export const SMOKY_PUFFER = "18b4o$17bo3bo$21bo$17bo2bo3$17b2o$16bo2bo$16bo2bo$15b2ob2o$16b2o4$18b4o$o2bo13bo3bo$4bo16bo$o3bo12bo2bo$b4o!"

// Cells as the rows of "O" and "." the shapes table keeps.
function rowsOf(cells: readonly P2[]): string[] {
  const [left, top, right, bottom] = boundsOf(cells)
  const rows = Array.from({ length: bottom - top + 1 }, () => new Array<string>(right - left + 1).fill("."))
  for (const [x, y] of cells) {
    const row = rows[y - top]
    if (row) row[x - left] = "O"
  }
  return rows.map(row => row.join(""))
}

SHAPES.acorn = rowsOf(fromRle(METHUSELAHS.acorn.rle))
SHAPES.simkin = rowsOf(fromRle(SIMKIN_GUN))
// ---------- Looks ----------

// Each board's colors: index 0 its ground, then the inks its pixels take.
// The chrome is the top row and the hint row around the board.
type Chrome = { ground: string; ink: string; bright: string; mark: string }
type Look = { key: string; colors: readonly string[]; chrome: Chrome }

// Life in ink on graph paper, or phosphor green on a dark board, as the
// backdrops draw it; the cursor in the Wireworld tail's warm red, or amber,
// and paler over a live cell, so a keyboard player sees both.
function lifeLook(dark: boolean): Look {
  return dark
    ? { key: "life-dark", colors: ["#0b1210", "#3fcf86", "#ffb454", "#fff1c2"], chrome: { ground: "#132019", ink: "#5f9b7d", bright: "#3fcf86", mark: "#ffb454" } }
    : { key: "life-light", colors: ["#f5f2e9", "#2b3a42", "#d9512f", "#f2a58e"], chrome: { ground: "#e3ddcf", ink: "#55646b", bright: "#2b3a42", mark: "#d9512f" } }
}

function ruleLook(dark: boolean): Look {
  return dark
    ? { key: "rule-dark", colors: ["#0b1210", "#2f9e68", "#ffb454", "#fff1c2"], chrome: { ground: "#132019", ink: "#5f9b7d", bright: "#2f9e68", mark: "#ffb454" } }
    : { key: "rule-light", colors: ["#f6f2e8", "#26323a", "#d9512f", "#f2a58e"], chrome: { ground: "#e6e0d1", ink: "#55646b", bright: "#26323a", mark: "#d9512f" } }
}

// Copper wire, blue heads and red tails, as the Wireworld backdrops.
const WIRE_CURSOR = 4

function wireLook(dark: boolean): Look {
  return dark
    ? { key: "wire-dark", colors: ["#0c0e13", "#5aa7ff", "#ff6a4a", "#6b5428", "#e8e8e8"], chrome: { ground: "#161a22", ink: "#a08850", bright: "#5aa7ff", mark: "#ff6a4a" } }
    : { key: "wire-light", colors: ["#f6f2e8", "#2563c9", "#d9512f", "#c9a86e", "#2b3a42"], chrome: { ground: "#ebe5d6", ink: "#8a6f3a", bright: "#2563c9", mark: "#d9512f" } }
}

// Sand's inks, by code: see sandCode.
const SAND_CODE = { water: 1, stone: 2, wood: 3, fire: 4, flame: 5, ember: 6, smoke: 7, glass: 8, cursor: 9, sand: 10 }
type SandInks = { ground: string; water: string; stone: string; wood: string; fire: string; flame: string; ember: string; smoke: string; glass: string; cursor: string; sands: readonly string[]; chrome: Chrome }

// The palettes of the sand backdrops (src/themes/sand.ts and Anthropic's
// Falling Sand), each with a counterpart for the other window mode.
const SAND_LOOKS: Record<string, { light: SandInks; dark: SandInks }> = {
  hourglass: {
    dark: { ground: "#1d1622", water: "#4f86c6", stone: "#4d372d", wood: "#7a4b2d", fire: "#df6a32", flame: "#f0a948", ember: "#b4432a", smoke: "#5d566b", glass: "#5d5a78", cursor: "#efc07c", sands: ["#e3a95c"], chrome: { ground: "#2a2233", ink: "#9b8fae", bright: "#efc07c", mark: "#e3a95c" } },
    light: { ground: "#f3ece2", water: "#3b7fb8", stone: "#a8988a", wood: "#7a4b2d", fire: "#df6a32", flame: "#e89a2e", ember: "#b4432a", smoke: "#c3bccb", glass: "#9a96b8", cursor: "#55321d", sands: ["#d39548"], chrome: { ground: "#e6ddd0", ink: "#7a6a5a", bright: "#55321d", mark: "#c4802f" } },
  },
  elements: {
    dark: { ground: "#1b212c", water: "#2d6da3", stone: "#424959", wood: "#6a5036", fire: "#df6a32", flame: "#f0a948", ember: "#b4432a", smoke: "#7d8794", glass: "#4f5769", cursor: "#f0a948", sands: ["#b8955f"], chrome: { ground: "#10131a", ink: "#8a93a6", bright: "#f0a948", mark: "#b8955f" } },
    light: { ground: "#e7e3da", water: "#3b7fb8", stone: "#8b8f9b", wood: "#6a5036", fire: "#df6a32", flame: "#e89a2e", ember: "#b4432a", smoke: "#a9b0b8", glass: "#9aa1ae", cursor: "#2d6da3", sands: ["#b8955f"], chrome: { ground: "#d9d4ca", ink: "#5e6573", bright: "#2d6da3", mark: "#a3824f" } },
  },
  painting: {
    light: { ground: "#efe8dc", water: "#4f6d9a", stone: "#a89f92", wood: "#6a4330", fire: "#df6a32", flame: "#e89a2e", ember: "#b4432a", smoke: "#c9c2b8", glass: "#c9c4bb", cursor: "#472d20", sands: ["#d9a441", "#c4573a", "#f7ecd4", "#2f8f88", "#7b4b6e", "#4f6d9a", "#e58f7b"], chrome: { ground: "#e1dcd3", ink: "#6a4330", bright: "#472d20", mark: "#b98b3e" } },
    dark: { ground: "#1f1a17", water: "#4f6d9a", stone: "#6b6259", wood: "#8a5c41", fire: "#df6a32", flame: "#f0a948", ember: "#b4432a", smoke: "#4a443e", glass: "#5a544c", cursor: "#f7ecd4", sands: ["#d9a441", "#c4573a", "#f7ecd4", "#2f8f88", "#7b4b6e", "#4f6d9a", "#e58f7b"], chrome: { ground: "#2a2420", ink: "#b9a58e", bright: "#f7ecd4", mark: "#d9a441" } },
  },
  falling: {
    light: { ground: "#f0e0c7", water: "#1c706b", stone: "#bfa88f", wood: "#8d583c", fire: "#c06e3c", flame: "#e89a2e", ember: "#a04a2a", smoke: "#c9b9a6", glass: "#d6c2a8", cursor: "#1f1f1f", sands: ["#ce943f"], chrome: { ground: "#ebd9bd", ink: "#85614a", bright: "#1f1f1f", mark: "#ce943f" } },
    dark: { ground: "#261a2b", water: "#298c85", stone: "#54455c", wood: "#a05632", fire: "#da9f48", flame: "#eec177", ember: "#b4602f", smoke: "#4a3a4d", glass: "#4f3d4f", cursor: "#f2dbad", sands: ["#c27f39"], chrome: { ground: "#301f2e", ink: "#9c8aa0", bright: "#f2dbad", mark: "#c27f39" } },
  },
}

function sandFamily(scene: string): string {
  if (scene === "sand-hourglass") return "hourglass"
  if (scene === "sand-elements") return "elements"
  if (scene === "sand-painting") return "painting"
  return "falling"
}

function sandLook(scene: string, dark: boolean): Look {
  const family = sandFamily(scene)
  const inks = (SAND_LOOKS[family] ?? SAND_LOOKS.falling)?.[dark ? "dark" : "light"]
  if (inks === undefined) return lifeLook(dark)
  const colors = [inks.ground, inks.water, inks.stone, inks.wood, inks.fire, inks.flame, inks.ember, inks.smoke, inks.glass, inks.cursor, ...inks.sands]
  return { key: `sand-${family}-${dark ? "dark" : "light"}`, colors, chrome: inks.chrome }
}
// ---------- Life ----------

// A board being seeded: what is drawn, and what is spoken for (each piece's
// reach and a cell round it, spaceship lanes, a glider's path).
type Seeding = { w: number; h: number; cells: Uint8Array; taken: Uint8Array }

function isClear(s: Seeding, area: readonly P2[], x: number, y: number, margin: number): boolean {
  for (const [a, b] of area) {
    for (let dy = -margin; dy <= margin; dy++) {
      for (let dx = -margin; dx <= margin; dx++) {
        const px = x + a + dx
        const py = y + b + dy
        if (px < 0 || py < 0 || px >= s.w || py >= s.h || s.taken[py * s.w + px] === 1) return false
      }
    }
  }
  return true
}

function claim(s: Seeding, area: readonly P2[], x: number, y: number, margin: number): void {
  for (const [a, b] of area) {
    for (let dy = -margin; dy <= margin; dy++) {
      for (let dx = -margin; dx <= margin; dx++) {
        const px = x + a + dx
        const py = y + b + dy
        if (px >= 0 && py >= 0 && px < s.w && py < s.h) s.taken[py * s.w + px] = 1
      }
    }
  }
}

// A piece centred on (fx, fy), as shares of the board, left out where any
// of its phases would come within three cells of another piece or the edge.
// Pieces that never meet keep the board as calm as its backdrop.
function seedPiece(s: Seeding, name: string, fx: number, fy: number, turn = 0): boolean {
  const cells = shapeOf(name, turn)
  const area = reachOf(name, turn, name === "gun+eater" ? 120 : 30)
  const [left, top, right, bottom] = boundsOf(area)
  const x = Math.round(fx * s.w - (left + right + 1) / 2)
  const y = Math.round(fy * s.h - (top + bottom + 1) / 2)
  if (!isClear(s, area, x, y, 2)) return false
  claim(s, area, x, y, 1)
  for (const [a, b] of cells) s.cells[(y + b) * s.w + x + a] = 1
  return true
}

// Spaceships in one lane, flying the same way at one speed, so they never
// meet; the board wraps, so they fly on for ever.
function seedLane(s: Seeding, names: readonly string[], fy: number, turn: number): void {
  const ships = names.map(name => shapeOf(name, turn))
  const tall = Math.max(...ships.map(cells => boundsOf(cells)[3] + 1))
  const y = clamp(Math.round(fy * s.h - tall / 2), 2, s.h - tall - 2)
  if (y < 2) return
  for (let row = y - 2; row < y + tall + 2; row++) for (let x = 0; x < s.w; x++) if (s.taken[row * s.w + x] === 1) return
  const GAP = 9
  let x = 2
  for (const cells of ships) {
    const [, , right, bottom] = boundsOf(cells)
    if (x + right + 3 > s.w) break
    for (const [a, b] of cells) s.cells[(y + tall - 1 - bottom + b) * s.w + x + a] = 1
    x += right + 1 + GAP
  }
  for (let row = y - 2; row < y + tall + 2; row++) for (let column = 0; column < s.w; column++) s.taken[row * s.w + column] = 1
}

// A glider flying down and right into an eater at the end of its path, so it
// crosses the board once and is gone, as the backdrops' gliders do.
function seedGlider(s: Seeding, fx: number, fy: number): void {
  const gx = Math.round(fx * s.w) + 1
  const gy = Math.round(fy * s.h) + 1
  const reach = Math.min(s.w - gx - 7, s.h - gy - 7)
  if (reach < 10) return
  const path: P2[] = []
  for (let t = 0; t <= reach; t++) for (let j = -1; j <= 4; j++) for (let k = -1; k <= 4; k++) path.push([t + k, t + j])
  if (!isClear(s, path, gx, gy, 0)) return
  claim(s, path, gx, gy, 0)
  for (const [a, b] of shapeOf("glider")) s.cells[(gy + b) * s.w + gx + a] = 1
  // Found by running a glider into an eater at every offset: any (d, d) from
  // 6 on swallows it whole.
  for (const [a, b] of shapeOf("eater")) s.cells[(gy + reach + b) * s.w + gx + reach + a] = 1
  claim(s, reachOf("eater", 0, 2), gx + reach, gy + reach, 1)
}

// One step of seeding a board: a piece, a lane of spaceships, or a glider
// with its eater. Steps run in order, so the big pieces claim room first.
type Step = ["piece", string, number, number, number?] | ["lane", readonly string[], number, number] | ["glider", number, number]

// Each board's kind of pattern, after its backdrop: a gun and oscillators for
// Life; guns, a convoy and oscillators everywhere for the swarm; a gun and
// ships along the edges for traffic; oscillators and a wandering glider for
// the garden; still lifes and slow oscillators for drift; still lifes and a
// few blinkers for still. Steps that do not fit the pane are left out.
const LIFE_LAYOUTS: Record<string, readonly Step[]> = {
  "life-night": [
    ["piece", "gun+eater", 0.3, 0.27],
    ["piece", "pulsar", 0.8, 0.27],
    ["piece", "penta", 0.24, 0.8],
    ["piece", "toad", 0.62, 0.82],
    ["piece", "beacon", 0.88, 0.62],
    ["piece", "blinker", 0.06, 0.62],
    ["piece", "blinker", 0.9, 0.9, 1],
    ["piece", "pulsar", 0.55, 0.62],
    ["piece", "beacon", 0.07, 0.9],
  ],
  "life-swarm": [
    // The second gun stands on its side, so both fit a short pane.
    ["piece", "gun+eater", 0.28, 0.24],
    ["piece", "gun+eater", 0.84, 0.5, 1],
    ["lane", ["lwss", "mwss", "hwss", "lwss"], 0.9, 4],
    ["piece", "pulsar", 0.5, 0.75],
    ["piece", "queenBee", 0.2, 0.62],
    ["piece", "figureEight", 0.62, 0.12],
    ["piece", "galaxy", 0.62, 0.5],
    ["piece", "mold", 0.06, 0.88],
    ["piece", "beacon", 0.3, 0.9],
    ["piece", "toad", 0.66, 0.92],
    ["piece", "blinker", 0.05, 0.5],
    ["piece", "caterer", 0.4, 0.62],
    ["piece", "clock", 0.62, 0.3],
  ],
  "life-traffic": [
    ["lane", ["lwss", "lwss"], 0.06, 4],
    ["lane", ["mwss"], 0.94, 0],
    ["piece", "gun+eater", 0.3, 0.47],
    ["piece", "queenBee", 0.75, 0.3],
    ["piece", "galaxy", 0.75, 0.62],
    ["piece", "penta", 0.58, 0.75, 1],
    ["piece", "figureEight", 0.92, 0.45],
    ["piece", "octagon", 0.92, 0.72],
    ["piece", "beacon", 0.6, 0.25],
    ["piece", "pulsar", 0.12, 0.8],
  ],
  "life-garden": [
    ["glider", 0.02, 0.02],
    ["piece", "figureEight", 0.44, 0.12],
    ["piece", "penta", 0.66, 0.1],
    ["piece", "figureEight", 0.88, 0.14],
    ["piece", "mold", 0.56, 0.32],
    ["piece", "galaxy", 0.8, 0.38],
    ["piece", "octagon", 0.9, 0.62],
    ["piece", "unix", 0.8, 0.85],
    ["piece", "clock", 0.63, 0.88],
    ["piece", "beacon", 0.06, 0.32],
    ["piece", "pulsar", 0.13, 0.64],
    ["piece", "blinker", 0.3, 0.5],
    ["piece", "fumarole", 0.3, 0.86],
    ["piece", "penta", 0.48, 0.66, 1],
    ["piece", "toad", 0.07, 0.93],
    ["piece", "caterer", 0.66, 0.6],
    ["piece", "pulsar", 0.4, 0.86],
    ["piece", "clock", 0.95, 0.4],
  ],
  "life-drift": [
    ["glider", 0.02, 0.02],
    ["piece", "beehive", 0.4, 0.12],
    ["piece", "toad", 0.65, 0.08],
    ["piece", "loaf", 0.88, 0.16],
    ["piece", "figureEight", 0.72, 0.24],
    ["piece", "clock", 0.56, 0.32],
    ["piece", "barge", 0.78, 0.45],
    ["piece", "boat", 0.6, 0.58],
    ["piece", "block", 0.92, 0.6],
    ["piece", "beacon", 0.7, 0.75],
    ["piece", "pond", 0.88, 0.86],
    ["piece", "blinker", 0.05, 0.2, 1],
    ["piece", "carrier", 0.06, 0.42],
    ["piece", "blinker", 0.16, 0.6],
    ["piece", "snake", 0.25, 0.7],
    ["piece", "octagon", 0.34, 0.85],
    ["piece", "ship", 0.1, 0.86],
    ["piece", "tub", 0.47, 0.9],
  ],
  "life-still": [
    ["piece", "beehive", 0.1, 0.16],
    ["piece", "loaf", 0.84, 0.12],
    ["piece", "boat", 0.46, 0.08],
    ["piece", "pond", 0.88, 0.78],
    ["piece", "ship", 0.26, 0.82],
    ["piece", "tub", 0.6, 0.62],
    ["piece", "block", 0.06, 0.58],
    ["piece", "snake", 0.7, 0.36],
    ["piece", "barge", 0.36, 0.44],
    ["piece", "carrier", 0.55, 0.9],
    ["piece", "eater", 0.94, 0.46],
    ["piece", "beehive", 0.76, 0.9, 1],
    ["piece", "blinker", 0.18, 0.36],
    ["piece", "beacon", 0.8, 0.58],
    ["piece", "toad", 0.38, 0.7],
  ],
}

const LIFE_TITLES: Record<string, string> = {
  "life-night": "Life",
  "life-swarm": "Life · swarm",
  "life-traffic": "Life · traffic",
  "life-garden": "Life · garden",
  "life-drift": "Life · drift",
  "life-still": "Life · still",
}


// ---------- Worlds ----------

// The pointer's stroke: what it paints, and the pixel it last painted; or a
// drag that pans the view, from where it started.
type Stroke = { mode: number; x: number; y: number } | { pan: true; from: P2; view: P2 }

// What the number keys do now: stamp, load a preset of a group, or switch
// the inputs of the circuit on the board.
type KeySet = "stamps" | "evolving" | "shooters" | "logic" | "circuits" | "inputs" | "brushes" | "presets"

type Common = {
  // The board in cells; a fitted board is the pane's own size and follows it.
  w: number
  h: number
  isFitted: boolean
  seed: number
  cursor: P2
  isCursorShown: boolean
  stroke: Stroke | undefined
  isRunning: boolean
  speed: number
  // Steps in a row that changed nothing. Two, and the world has come to rest:
  // the clock stops until the person does something.
  quiet: number
  // The view: an index into ZOOMS, and the board cell at its top left.
  zoom: number
  view: P2
  keys: KeySet
  // The preset on the board, by group and place, for the panel.
  preset: string
}

function common(w: number, h: number, seed: number): Common {
  return { w, h, isFitted: true, seed, cursor: [Math.floor(w / 2), Math.floor(h / 2)], isCursorShown: false, stroke: undefined, isRunning: false, speed: DEFAULT_SPEED, quiet: 0, zoom: ONE, view: [0, 0], keys: "presets", preset: "" }
}

// ---------- Logic: devices built from glider guns ----------

// A gun of a circuit: where its canonical frame lands on the board, how many
// generations ahead it runs, and whether it is on or waiting to be switched
// off at a phase where that is clean.
type Gun = { at: (p: P2) => P2; lead: number; isOn: boolean; isLeaving: boolean }
type DeviceInput = { label: string; value: number; guns: Gun[]; key: P2; switches?: P2[] }
type DeviceOutput = { label: string; at: P2; seen: number }
type Device = { name: string; kind: "gate" | "add" | "mul" | "sub" | "cmp" | "mux" | "alu"; inputs: DeviceInput[]; outputs: DeviceOutput[]; born: number; table: (values: readonly number[]) => Record<string, number> }

// The Gosper gun's thirty phases, from generation 120 of its canonical
// placement (turn 0, firing down and right), each cut to the gun's own cells:
// the gliders already flying are left out.
let gunPhases: P2[][] | undefined

function phasesOfGun(): P2[][] {
  if (gunPhases) return gunPhases
  const pack = (x: number, y: number) => (x + 1024) * 4096 + y + 1024
  const NEIGHBOURS = [-4097, -4096, -4095, -1, 1, 4095, 4096, 4097]
  const stepSet = (alive: Set<number>) => {
    const counts = new Map<number, number>()
    for (const cell of alive) for (const d of NEIGHBOURS) counts.set(cell + d, (counts.get(cell + d) ?? 0) + 1)
    const next = new Set<number>()
    for (const [cell, n] of counts) if (n === 3 || (n === 2 && alive.has(cell))) next.add(cell)
    return next
  }
  let alive = new Set(cellsOf(GUN).map(([x, y]) => pack(x, y)))
  for (let g = 0; g < 120; g++) alive = stepSet(alive)
  const out: P2[][] = []
  for (let k = 0; k < 30; k++) {
    // Clusters of cells within two of each other; keep those touching the gun's box.
    const left = new Set(alive)
    const kept: P2[] = []
    for (const start of alive) {
      if (!left.has(start)) continue
      left.delete(start)
      const group = [start]
      for (let i = 0; i < group.length; i++) {
        const c = group[i] ?? 0
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
          const n = c + dx * 4096 + dy
          if (left.has(n)) {
            left.delete(n)
            group.push(n)
          }
        }
      }
      const cells = group.map((c): P2 => [Math.floor(c / 4096) - 1024, (c % 4096) - 1024])
      if (cells.some(([x, y]) => x >= 0 && x <= 35 && y >= 0 && y <= 8)) kept.push(...cells)
    }
    out.push(kept)
    alive = stepSet(alive)
  }
  gunPhases = out
  return out
}

// Phases (of thirty) at which a gun can be cleared without cutting a glider
// in two: found by running one alone.
const GUN_CLEAR_FROM = 2
const GUN_CLEAR_TO = 23

// The circuits: lanes on a grid whose columns are guns firing down and right
// and whose rows are guns firing up and right (src/automata/NOTICE.md). A
// crossing of column i and row j stands at (24.5 + i + j, 11.5 + j - i) from
// the circuit's offset, and wherever two gliders meet there they vanish, so a
// stream that crosses another carries on only where the other is missing:
// out = mine AND NOT theirs. A gun crossed by inputs is their NOR; the inputs
// that cross it later carry on as AND. Every lane ends in an eater.
//
// Each wire: [0 a column or 1 a row, lane, first index it may cross, the index
// where its eater stands, the input it carries or -1 for a gun always on].
// Each port: [label, wire, index where it is read]. The first seven were laid
// out by a search for lane orders that cross exactly the wanted lanes. The
// full adder, decoder, multiplexer, subtractor, comparator and ALU were
// compiled from formulas: each wire is a gun or an input crossed in turn by
// the wires that switch it off (a AND NOT b AND NOT c), each of those built
// the same way, packed as a staircase of lanes whose guns, streams and
// eaters keep three cells apart. All are checked in Life for every input
// (tests/play-life-*.test.ts). An input is a set of guns switched
// on and off together: the vanishing crossing cannot copy a signal, so each
// place an input is used has a gun of its own, as a chip's input pins feed
// several gates.
type CircuitData = { size: P2; offset: P2; inputs: readonly string[]; wires: readonly (readonly [number, number, number, number, number])[]; ports: readonly (readonly [string, number, number])[] }

const CIRCUITS: Record<string, CircuitData> = {
  NOT: { size: [143, 139], offset: [13, 53], inputs: ["A"], wires: [[0, 20, 0, 60, -1], [1, 30, 0, 40, 0]], ports: [["NOT", 0, 50]] },
  AND: { size: [193, 189], offset: [3, 73], inputs: ["A", "B"], wires: [[0, 40, 0, 75, -1], [1, 30, 0, 55, 0], [1, 60, 0, 80, 1]], ports: [["AND", 2, 70], ["NOR", 0, 70]] },
  OR: { size: [213, 209], offset: [3, 73], inputs: ["A", "B"], wires: [[0, 40, 0, 100, -1], [1, 30, 0, 48, 0], [1, 60, 0, 48, 1], [1, 90, 10, 70, -1]], ports: [["OR", 3, 60]] },
  XOR: { size: [318, 289], offset: [-22, 133], inputs: ["A", "B"], wires: [[0, 60, 0, 45, 1], [1, 30, 45, 115, 0], [0, 5, 50, 95, 0], [1, 80, -20, 115, 1], [0, 100, 0, 150, -1], [1, 130, 70, 160, -1]], ports: [["XOR", 5, 140]] },
  HALF: { size: [302, 252], offset: [36, 85], inputs: ["A", "B"], wires: [[1, 0, -3, 8, 0], [1, 36, -3, 108, 1], [0, 0, -3, 116, -1], [0, 36, 69, 80, 0], [0, 72, 69, 116, 1], [1, 72, 33, 80, -1], [1, 108, -3, 108, -1]], ports: [["S", 6, 86], ["C", 1, 14]] },
  ADD2: { size: [816, 693], offset: [36, 418], inputs: ["A0", "A1", "B0", "B1"], wires: [[1, 144, 177, 260, 1], [0, 180, 141, 152, 3], [1, 216, 105, 260, 3], [0, 108, 213, 224, 1], [0, 252, 141, 260, -1], [0, 0, -3, 116, 1], [1, 0, -3, 8, 3], [0, 72, 69, 116, 3], [1, 72, 69, 80, 1], [1, 108, -3, 296, -1], [1, 36, 141, 224, -1], [0, 144, 33, 44, 0], [0, 216, 33, 116, 2], [0, 36, 177, 260, -1], [1, 180, 33, 44, 0], [1, 252, 33, 296, 2], [0, 288, 105, 288, -1], [1, 138, 373, 384, 0], [1, 174, 373, 456, 2], [0, 376, 135, 182, -1], [1, 30, 409, 420, 1], [1, 102, 409, 420, 3], [0, 412, 27, 182, -1], [1, 66, 337, 348, 1], [1, 210, 337, 456, 3], [0, 340, 63, 218, -1], [0, 448, 171, 254, -1], [1, 246, 445, 484, -1], [1, -160, 157, 168, 0], [1, -124, 157, 168, 2], [0, 160, -163, -44, -1], [0, 196, -91, -80, 0], [0, 232, -91, -44, 2], [1, -88, 193, 240, -1], [1, -52, 157, 268, -1]], ports: [["S1", 16, 266], ["C1", 27, 462], ["S0", 34, 246]] },
  MUL2: { size: [674, 573], offset: [156, 298], inputs: ["A0", "A1", "B0", "B1"], wires: [[1, 0, -3, 8, 1], [1, 72, -3, 224, 2], [0, 0, -3, 80, -1], [0, 72, 33, 44, 0], [0, 144, 33, 80, 3], [1, 36, 69, 152, -1], [1, 108, 33, 44, 0], [1, 180, 33, 224, 3], [0, 36, 105, 188, -1], [0, 108, 141, 152, 1], [0, 180, 141, 188, 2], [1, 144, 105, 188, -1], [0, 216, 69, 224, -1], [1, 216, 213, 252, -1], [1, -84, 67, 78, 1], [1, -48, 67, 178, 3], [0, 70, -87, -40, -1], [0, 106, -123, -112, 0], [0, 142, -123, -40, 2], [1, -120, 103, 150, -1], [1, 30, -153, -142, 0], [1, 66, -153, -106, 1], [0, -150, 27, 74, -1], [1, 102, -117, -70, 2], [0, -114, 63, 110, -1], [1, 138, -81, -42, 3], [0, -78, 99, 146, -1], [1, -90, -33, -22, 0], [1, -54, -33, 6, 2], [0, -30, -93, -46, -1]], ports: [["P1", 13, 230], ["P2", 15, 156], ["P3", 25, -64], ["P0", 28, -16]] },
  FULL: { size: [421, 352], offset: [206, 108], inputs: ["A", "B", "Cin"], wires: [[1, 0, -31, 8, -1], [0, -14, -83, 8, -1], [1, -14, -31, -6, 2], [0, -28, -45, -6, -1], [1, -28, -85, -20, -1], [0, -42, -45, -20, 1], [1, -42, -45, -34, 0], [0, -82, -45, -20, 0], [1, -42, -85, -74, 1], [1, -80, -59, -6, -1], [0, -28, -83, -72, 2], [0, -42, -137, -72, -1], [1, -94, -59, -34, 1], [0, -56, -97, -86, 0], [1, -134, -59, -34, 0], [0, -56, -137, -126, 1], [1, 176, -31, 8, -1], [0, -14, 37, 184, -1], [1, 162, -31, -6, 1], [0, -28, 145, 170, -1], [1, 148, -31, -20, 2], [1, 108, -31, -6, 0], [0, -28, 91, 116, -1], [1, 94, -31, -20, 2], [1, 54, -31, -6, 0], [0, -28, 37, 62, -1], [1, 40, -31, -20, 1]], ports: [["S", 0, 0], ["Cout", 16, 0]] }, 
  DEC2: { size: [215, 188], offset: [44, 2], inputs: ["S0", "S1"], wires: [[1, 0, -31, 8, -1], [0, -14, -3, 8, 1], [0, -28, -3, 8, 0], [1, 38, -17, 8, 0], [0, -14, 35, 46, 1], [1, 78, -17, 8, 1], [0, -14, 75, 86, 0], [1, 132, -17, 8, 1], [0, -14, 115, 140, -1], [1, 118, -17, -6, 0]], ports: [["D0", 0, 0], ["D1", 3, 0], ["D2", 5, 0], ["D3", 7, 0]] }, 
  MUX4: { size: [269, 268], offset: [230, 174], inputs: ["D0", "D1", "D2", "D3", "S0", "S1"], wires: [[1, 0, -17, 8, -1], [0, -14, -175, 8, -1], [1, -14, -71, -6, 3], [0, -28, -31, -6, -1], [1, -28, -31, -20, 4], [0, -68, -31, -6, -1], [1, -28, -71, -60, 5], [1, -69, -67, -6, 2], [0, -28, -86, -61, -1], [1, -83, -31, -20, 5], [0, -64, -72, -61, 4], [1, -120, -67, -6, 1], [0, -28, -137, -112, -1], [1, -134, -31, -20, 4], [0, -64, -123, -112, 5], [1, -172, -45, -6, 0], [0, -28, -175, -164, 4], [0, -42, -175, -164, 5]], ports: [["Y", 0, 0]] }, 
  SUB2: { size: [433, 420], offset: [98, 56], inputs: ["A0", "A1", "B0", "B1"], wires: [[1, 0, -31, 8, -1], [0, -14, -57, 8, -1], [1, -14, -31, -6, 2], [0, -28, -17, -6, 0], [1, -54, -31, -6, 0], [0, -28, -57, -46, 2], [1, 150, -45, 8, -1], [0, -14, 50, 158, -1], [1, 136, -45, -6, 2], [0, -28, 133, 144, 0], [0, -42, 105, 144, -1], [1, 122, -99, -34, -1], [0, -56, 105, 130, 3], [1, 108, -59, -48, 1], [0, -96, 105, 130, 1], [1, 108, -99, -88, 3], [1, 67, -82, -6, -1], [0, -28, 50, 75, 2], [1, 53, -31, -20, 0], [0, -65, 10, 75, -1], [1, 53, -82, -57, 3], [0, -79, 50, 61, 1], [1, 13, -82, -57, 1], [0, -79, 10, 21, 3], [1, 296, -31, 8, -1], [0, -14, 200, 304, -1], [1, 282, -31, -6, 3], [0, -28, 279, 290, 1], [1, 244, -45, -6, 2], [0, -28, 241, 252, 0], [0, -42, 241, 252, 1], [1, 203, -54, -6, 3], [0, -28, 200, 211, 0], [0, -51, 186, 211, -1], [1, 189, -54, -43, 2]], ports: [["D0", 0, 0], ["D1", 6, 0], ["Bo", 24, 0]] }, 
  CMP2: { size: [420, 370], offset: [174, 95], inputs: ["A0", "A1", "B0", "B1"], wires: [[1, 0, -31, 8, -1], [0, -14, -96, 8, -1], [1, -14, -31, -6, 1], [0, -28, -17, -6, 3], [1, -52, -45, -6, 0], [0, -28, -55, -44, 2], [0, -42, -55, -44, 3], [1, -93, -54, -6, 1], [0, -28, -96, -85, 2], [0, -51, -110, -85, -1], [1, -107, -54, -43, 0], [1, 68, -111, 8, -1], [0, -14, 37, 76, -1], [1, 54, -71, -6, -1], [0, -28, 37, 62, 2], [1, 40, -31, -20, 0], [0, -68, 37, 62, 0], [1, 40, -71, -60, 2], [0, -108, 37, 76, -1], [1, 54, -165, -100, -1], [0, -122, 37, 62, 3], [1, 40, -125, -114, 1], [0, -162, 37, 62, 1], [1, 40, -165, -154, 3], [1, 207, -31, 8, -1], [0, -14, 111, 215, -1], [1, 193, -31, -6, 3], [0, -28, 190, 201, 1], [1, 155, -45, -6, 2], [0, -28, 152, 163, 0], [0, -42, 152, 163, 1], [1, 114, -54, -6, 3], [0, -28, 111, 122, 0], [0, -51, 97, 122, -1], [1, 100, -54, -43, 2]], ports: [["GT", 0, 0], ["EQ", 11, 0], ["LT", 24, 0]] }, 
  ALU2: { size: [751, 710], offset: [375, 256], inputs: ["A0", "A1", "B0", "B1", "F0", "F1"], wires: [[1, 0, -45, 8, -1], [0, -14, -257, 8, -1], [1, -14, -45, -6, 2], [0, -28, -17, -6, 4], [0, -42, -17, -6, 0], [1, -54, -45, -6, 0], [0, -28, -57, -46, 4], [0, -42, -57, -46, 2], [1, -95, -54, -6, 2], [0, -28, -98, -87, 0], [0, -51, -112, -87, -1], [1, -109, -54, -43, 5], [1, -149, -54, -6, 0], [0, -28, -152, -141, 2], [0, -51, -166, -141, -1], [1, -163, -54, -43, 5], [1, -200, -94, -6, 0], [0, -28, -203, -192, 4], [0, -51, -217, -192, -1], [1, -214, -54, -43, 5], [0, -91, -217, -192, -1], [1, -214, -94, -83, 2], [1, -254, -94, -6, 0], [0, -28, -257, -246, 5], [0, -51, -271, -246, -1], [1, -268, -54, -43, 4], [0, -91, -271, -246, -1], [1, -268, -94, -83, 2], [1, 337, -17, 8, -1], [0, -14, 127, 345, -1], [1, 323, -94, -6, 1], [0, -28, 320, 331, 5], [0, -51, 306, 331, -1], [1, 309, -54, -43, 4], [0, -91, 306, 331, -1], [1, 309, -94, -83, 3], [1, 268, -92, -6, -1], [0, -28, 265, 276, 4], [0, -51, 251, 276, -1], [1, 254, -54, -43, 5], [0, -89, 237, 276, -1], [1, 254, -92, -81, 3], [1, 240, -92, -81, 1], [1, 208, -122, -6, -1], [0, -28, 191, 216, -1], [1, 194, -31, -20, 4], [0, -68, 191, 216, -1], [1, 194, -71, -60, 5], [0, -105, 151, 216, -1], [1, 194, -122, -97, 3], [0, -119, 191, 202, 1], [1, 154, -122, -97, 1], [0, -119, 151, 162, 3], [1, 130, -59, -6, -1], [0, -28, 127, 138, 4], [0, -42, 127, 138, 5], [0, -56, 33, 138, -1], [1, 116, -110, -48, 0], [0, -70, 99, 124, -1], [1, 102, -73, -62, 2], [0, -107, 85, 124, -1], [1, 102, -164, -99, -1], [0, -121, 85, 110, 3], [1, 88, -124, -113, 1], [0, -161, 85, 110, 1], [1, 88, -164, -153, 3], [1, 50, -138, -48, -1], [0, -70, 33, 58, 0], [1, 36, -87, -62, -1], [0, -84, 33, 44, 2], [0, -121, -7, 58, -1], [1, 36, -138, -113, 3], [0, -135, 33, 44, 1], [1, -4, -138, -113, 1], [0, -135, -7, 4, 3]], ports: [["Y0", 0, 0], ["Y1", 28, 0]] }, 
}

const LANE_R0 = 32.5
const EATER_CELLS = cellsOf(EATER)

// A wire's gun frame: canonical gun cells to board cells, and its lead.
function wireFrame(wire: readonly number[], ox: number, oy: number): { at: (p: P2) => P2; lead: number } {
  const [dir = 0, lane = 0, from = 0] = wire
  if (dir === 0) {
    const s = lane + from - 9
    return { at: ([x, y]) => [x + s + ox, y - 2 * lane + s + oy], lead: (((-4 * s) % 30) + 30) % 30 }
  }
  const s = from + lane - 9
  return { at: ([x, y]) => [x + s + ox, 23 - y + 2 * lane - s + oy], lead: (((4 - 4 * s) % 30) + 30) % 30 }
}

// Each circuit sits in the Logic or the Circuits group of presets.
type LogicKind = { key: string; name: string; kind: Device["kind"]; group: "logic" | "circuits"; data: string; table: (v: readonly number[]) => Record<string, number> }

const LOGIC: readonly LogicKind[] = [
  { key: "not", name: "NOT", kind: "gate", group: "logic", data: "NOT", table: ([a = 0]) => ({ NOT: 1 - a }) },
  { key: "and", name: "AND", kind: "gate", group: "logic", data: "AND", table: ([a = 0, b = 0]) => ({ AND: a & b, NOR: 1 - (a | b) }) },
  { key: "or", name: "OR", kind: "gate", group: "logic", data: "OR", table: ([a = 0, b = 0]) => ({ OR: a | b }) },
  { key: "xor", name: "XOR", kind: "gate", group: "logic", data: "XOR", table: ([a = 0, b = 0]) => ({ XOR: a ^ b }) },
  { key: "half", name: "Half adder", kind: "gate", group: "logic", data: "HALF", table: ([a = 0, b = 0]) => ({ S: a ^ b, C: a & b }) },
  { key: "full", name: "Full adder", kind: "gate", group: "logic", data: "FULL", table: ([a = 0, b = 0, c = 0]) => ({ S: a ^ b ^ c, Cout: (a + b + c) >> 1 }) },
  {
    key: "add2",
    name: "2-bit adder",
    kind: "add",
    group: "logic",
    data: "ADD2",
    table: ([a0 = 0, a1 = 0, b0 = 0, b1 = 0]) => {
      const sum = a0 + 2 * a1 + b0 + 2 * b1
      return { S0: sum & 1, S1: (sum >> 1) & 1, C1: sum >> 2 }
    },
  },
  {
    key: "mul2",
    name: "2x2 multiplier",
    kind: "mul",
    group: "logic",
    data: "MUL2",
    table: ([a0 = 0, a1 = 0, b0 = 0, b1 = 0]) => {
      const product = (a0 + 2 * a1) * (b0 + 2 * b1)
      return { P0: product & 1, P1: (product >> 1) & 1, P2: (product >> 2) & 1, P3: product >> 3 }
    },
  },
  {
    key: "dec2",
    name: "2-to-4 decoder",
    kind: "gate",
    group: "logic",
    data: "DEC2",
    table: ([s0 = 0, s1 = 0]) => {
      const n = s0 + 2 * s1
      return { D0: n === 0 ? 1 : 0, D1: n === 1 ? 1 : 0, D2: n === 2 ? 1 : 0, D3: n === 3 ? 1 : 0 }
    },
  },
  {
    key: "mux4",
    name: "4-to-1 mux",
    kind: "mux",
    group: "logic",
    data: "MUX4",
    // Y is the data input the select bits name.
    table: values => ({ Y: values[(values[4] ?? 0) + 2 * (values[5] ?? 0)] ?? 0 }),
  },
  {
    key: "sub2",
    name: "2-bit subtractor",
    kind: "sub",
    group: "circuits",
    data: "SUB2",
    // D is A - B in two bits; Bo, the borrow, says it went below zero.
    table: ([a0 = 0, a1 = 0, b0 = 0, b1 = 0]) => {
      const difference = a0 + 2 * a1 - (b0 + 2 * b1)
      return { D0: difference & 1, D1: (difference >> 1) & 1, Bo: difference < 0 ? 1 : 0 }
    },
  },
  {
    key: "cmp2",
    name: "2-bit comparator",
    kind: "cmp",
    group: "circuits",
    data: "CMP2",
    table: ([a0 = 0, a1 = 0, b0 = 0, b1 = 0]) => {
      const [a, b] = [a0 + 2 * a1, b0 + 2 * b1]
      return { GT: a > b ? 1 : 0, EQ: a === b ? 1 : 0, LT: a < b ? 1 : 0 }
    },
  },
  {
    key: "alu2",
    name: "2-bit ALU",
    kind: "alu",
    group: "circuits",
    data: "ALU2",
    // F picks the operation: 0 add (the sum's low two bits), 1 AND, 2 OR, 3 XOR.
    table: ([a0 = 0, a1 = 0, b0 = 0, b1 = 0, f0 = 0, f1 = 0]) => {
      const y = aluResult(a0 + 2 * a1, b0 + 2 * b1, f0 + 2 * f1)
      return { Y0: y & 1, Y1: y >> 1 }
    },
  },
]

// The ALU's four operations, named as its panel shows them.
const ALU_OPS = ["+", "AND", "OR", "XOR"]
function aluResult(a: number, b: number, op: number): number {
  return [(a + b) & 3, a & b, a | b, a ^ b][op] ?? 0
}

export function logicNames(): string[] {
  return LOGIC.filter(each => CIRCUITS[each.data] !== undefined).map(each => each.key)
}

// Puts a circuit's guns and eaters on the plane with its top left at (x, y),
// its inputs at `values`, and answers the device that keeps its inputs and ports.
function placeCircuit(p: Plane, kind: LogicKind, x: number, y: number, generation: number, values?: readonly number[]): Device | undefined {
  const data = CIRCUITS[kind.data]
  if (data === undefined) return undefined
  const phases = phasesOfGun()
  const [ox, oy] = [data.offset[0] + x, data.offset[1] + y]
  const inputs: DeviceInput[] = data.inputs.map((label, k) => ({ label, value: values?.[k] ?? 0, guns: [], key: [0, 0] }))
  const frames = data.wires.map(wire => wireFrame(wire, ox, oy))
  data.wires.forEach((wire, k) => {
    const frame = frames[k]
    if (frame === undefined) return
    const [, , from = 0, to = 0, input = -1] = wire
    const owner = inputs[input]
    const isOn = owner === undefined || owner.value === 1
    if (isOn) for (const cell of phases[frame.lead] ?? []) setCell(p, ...frame.at(cell), 1)
    const end = Math.floor(LANE_R0 + to - from)
    for (const [a, b] of EATER_CELLS) setCell(p, ...frame.at([a + end, b + end - 14]), 1)
    if (owner !== undefined) {
      owner.guns.push({ at: frame.at, lead: frame.lead, isOn, isLeaving: false })
      // The label sits on the first gun of each input, at the gun's middle.
      if (owner.guns.length === 1) owner.key = frame.at([18, 4])
    }
  })
  const outputs: DeviceOutput[] = data.ports.map(([label, wireAt, index]) => {
    const wire = data.wires[wireAt] ?? [0, 0, 0, 0, -1]
    const frame = frames[wireAt] ?? { at: (q: P2) => q }
    const r = Math.round(LANE_R0 + index - (wire[2] ?? 0))
    return { label, at: frame.at([r + 1, r - 12]), seen: -Infinity }
  })
  return { name: kind.name, kind: kind.kind, inputs, outputs, born: generation, table: kind.table }
}

// Switches an input: its guns stamped in phase at once, or cleared at their
// next clean phase.
function switchInput(p: Plane, device: Device, index: number, generation: number): boolean {
  const input = device.inputs[index]
  if (input === undefined) return false
  input.value = 1 - input.value
  const phases = phasesOfGun()
  for (const gun of input.guns) {
    if (input.value === 1) {
      if (gun.isLeaving) {
        gun.isLeaving = false
        continue
      }
      if (gun.isOn) continue
      const phase = (((generation - device.born + gun.lead) % 30) + 30) % 30
      for (const cell of phases[phase] ?? []) setCell(p, ...gun.at(cell), 1)
      gun.isOn = true
    } else if (gun.isOn) gun.isLeaving = true
  }
  return true
}

// Before a generation: guns waiting to go are cleared at a clean phase.
function tendDevices(p: Plane, devices: readonly Device[], generation: number): void {
  for (const device of devices) {
    for (const input of device.inputs) {
      for (const gun of input.guns) {
        if (!gun.isLeaving) continue
        const phase = (((generation - device.born + gun.lead) % 30) + 30) % 30
        if (phase < GUN_CLEAR_FROM || phase > GUN_CLEAR_TO) continue
        for (let y = -1; y <= 9; y++) for (let x = -1; x <= 36; x++) setCell(p, ...gun.at([x, y]), 0)
        gun.isOn = false
        gun.isLeaving = false
      }
    }
  }
}

// After a generation: a port that holds a live cell has seen a glider.
function readPorts(p: Plane, devices: readonly Device[], generation: number): void {
  for (const device of devices) {
    for (const port of device.outputs) {
      const [x, y] = port.at
      let any = 0
      for (let dy = -2; dy <= 2 && any === 0; dy++) any = countRow(p, y + dy, x - 2, 5)
      if (any > 0) port.seen = generation
    }
  }
}

// A port reads 1 while a glider passed it in the last two periods.
export const portValue = (port: DeviceOutput, generation: number) => (generation - port.seen <= 60 ? 1 : 0)

// The values a device's ports should show for its inputs now.
const expected = (device: Device) => device.table(device.inputs.map(input => input.value))

// ---------- Life ----------

type Life = Common & {
  kind: "life"
  scene: string
  plane: Plane
  generation: number
  turn: number
  devices: Device[]
  // The population two generations back and one, and the last generation it
  // changed against two before: the board settled one before that.
  pops: [number, number]
  lastChange: number
  // A soup reseeds itself once it settles, after a short rest.
  isReseeding: boolean
  // The last generation changed no cell: the board is still, and settled.
  isStill: boolean
}

// A board settles once its population has kept to a period of one or two for
// this many generations.
const SETTLE_AFTER = 300
// A board with no cell changing has settled at once.
export const settledAt = (world: { generation: number; lastChange: number; isStill?: boolean }) => (world.isStill === true || world.generation - world.lastChange >= SETTLE_AFTER ? world.lastChange - 1 : undefined)

// One generation of Life, with the circuits tended. Answers whether a cell changed.
function lifeStep(world: Life): boolean {
  if (world.devices.length > 0) tendDevices(world.plane, world.devices, world.generation)
  const changed = planeStep(world.plane)
  world.isStill = !changed
  world.generation++
  const pop = planePopulation(world.plane)
  if (pop !== world.pops[0]) world.lastChange = world.generation
  world.pops = [world.pops[1], pop]
  if (world.devices.length > 0) readPorts(world.plane, world.devices, world.generation)
  return changed
}

function newLifeWorld(w: number, h: number, scene: string, seed: number): Life {
  return { ...common(w, h, seed), kind: "life", scene, plane: plane(w, h), generation: 0, turn: 0, devices: [], pops: [-1, -1], lastChange: 0, isReseeding: false, isStill: false, keys: "stamps" }
}

// Starts the settle count over, for a new board.
function freshLife(world: Life): void {
  world.generation = 0
  world.lastChange = 0
  world.pops = [-1, -1]
  world.devices = []
  world.quiet = 0
  world.isStill = false
}

function seedLife(world: Life): void {
  const s: Seeding = { w: world.w, h: world.h, cells: new Uint8Array(world.w * world.h), taken: new Uint8Array(world.w * world.h) }
  for (const step of LIFE_LAYOUTS[world.scene] ?? LIFE_LAYOUTS["life-night"] ?? []) {
    if (step[0] === "piece") seedPiece(s, step[1], step[2], step[3], step[4] ?? 0)
    else if (step[0] === "lane") seedLane(s, step[1], step[2], step[3])
    else seedGlider(s, step[1], step[2])
  }
  world.plane = planeFrom(s.cells, world.w, world.h)
  freshLife(world)
  world.preset = ""
}

// A stamp centred on the cursor, wrapped round the board, its box cleared
// first so it lands as drawn.
function stamp(world: Life, shape: string): void {
  const cells = shapeOf(shape, world.turn)
  const [, , right, bottom] = boundsOf(cells)
  const x0 = world.cursor[0] - Math.floor(right / 2)
  const y0 = world.cursor[1] - Math.floor(bottom / 2)
  for (let y = 0; y <= bottom; y++) for (let x = 0; x <= right; x++) setCell(world.plane, x0 + x, y0 + y, 0)
  for (const [x, y] of cells) setCell(world.plane, x0 + x, y0 + y, 1)
}

// ---------- Life presets ----------

// A preset: its name, what the panel says of it, the board it wants, the
// zoom and speed it opens at, and what it puts down.
// FIT: the zoom that shows the whole board, worked out when it is drawn.
const FIT = -1
type Preset = { key: string; name: string; note: string; size: P2; zoom: number; speed: number; isReseeding?: boolean; put: (world: Life) => void }

// Cells put down centred on (fx, fy), as shares of the board.
function putCells(world: Life, cells: readonly P2[], fx = 0.5, fy = 0.5, turn = 0): void {
  const placed = normalized(oriented(cells, turn))
  const [, , right, bottom] = boundsOf(placed)
  const x0 = Math.round(world.w * fx - right / 2)
  const y0 = Math.round(world.h * fy - bottom / 2)
  for (const [x, y] of placed) setCell(world.plane, x0 + x, y0 + y, 1)
}

// A soup: a square of random cells at the density that runs longest.
function putSoup(world: Life, side: number, density: number): void {
  const rnd = randomOf(world)
  const x0 = Math.floor((world.w - side) / 2)
  const y0 = Math.floor((world.h - side) / 2)
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) if (rnd() < density) setCell(world.plane, x0 + x, y0 + y, 1)
}

// A gun firing across the board into an eater `reach` cells along its stream
// (any reach from 26 on swallows it whole; found by simulation).
function putGunIntoEater(world: Life, x: number, y: number, turn: number, reach: number): void {
  const cells = [...cellsOf(GUN), ...cellsOf(EATER).map(([a, b]): P2 => [a + reach, b + reach - 14])]
  const turned = oriented(cells, turn)
  const [left, top] = boundsOf(turned)
  for (const [a, b] of turned) setCell(world.plane, x + a - left, y + b - top, 1)
}

const EVOLVING: readonly Preset[] = [
  { key: "acorn", name: "Acorn", note: "5,206 gens", size: [1024, 1024], zoom: ONE, speed: 6, put: world => putCells(world, fromRle(METHUSELAHS.acorn.rle)) },
  { key: "rpentomino", name: "R-pentomino", note: "1,103 gens", size: [512, 512], zoom: ONE, speed: 5, put: world => putCells(world, fromRle(METHUSELAHS.rpentomino.rle)) },
  { key: "rabbits", name: "Rabbits", note: "17,331 gens", size: [1024, 1024], zoom: ONE, speed: 7, put: world => putCells(world, fromRle(METHUSELAHS.rabbits.rle)) },
  { key: "bheptomino", name: "B-heptomino", note: "148 gens", size: [256, 256], zoom: ONE, speed: 4, put: world => putCells(world, fromRle(METHUSELAHS.bheptomino.rle)) },
  { key: "diehard", name: "Diehard", note: "dies at 130", size: [256, 256], zoom: ONE, speed: 4, put: world => putCells(world, fromRle(METHUSELAHS.diehard.rle)) },
  { key: "puffer", name: "Smoky puffer", note: "smoke for ever", size: [1024, 512], zoom: ONE + 1, speed: 6, put: world => putCells(world, fromRle(SMOKY_PUFFER), 0.15, 0.5) },
  { key: "switch", name: "Switch engine", note: "grows for ever", size: [1024, 1024], zoom: ONE, speed: 6, put: world => putCells(world, fromRle(SWITCH_ENGINE), 0.3, 0.3) },
  {
    key: "crash",
    name: "Gun meets fleet",
    note: "debris that churns",
    size: [512, 384],
    zoom: ONE + 1,
    speed: 5,
    put: world => {
      // A gun's stream runs into a column of spaceships flying left; what is
      // left of each crash is struck by the next gliders.
      putCells(world, cellsOf(GUN), 0.2, 0.25)
      for (const [name, fy] of [["lwss", 0.38], ["mwss", 0.5], ["hwss", 0.62], ["lwss", 0.74]] as const) putCells(world, cellsOf(SHAPES[name] ?? []), 0.7, fy)
    },
  },
  { key: "soup", name: "Soup", note: "reseeds when settled", size: [384, 256], zoom: ONE, speed: 6, isReseeding: true, put: world => putSoup(world, 96, 0.375) },
]

const SHOOTERS: readonly Preset[] = [
  { key: "gosper", name: "Gosper gun", note: "a glider every 30", size: [256, 192], zoom: ONE, speed: 4, put: world => putGunIntoEater(world, Math.round(world.w * 0.1), Math.round(world.h * 0.1), 0, 140) },
  { key: "simkin", name: "Simkin gun", note: "a glider every 120", size: [256, 192], zoom: ONE, speed: 5, put: world => putCells(world, fromRle(SIMKIN_GUN), 0.8, 0.8) },
  {
    key: "duel",
    name: "Gun duel",
    note: "streams that vanish",
    size: [256, 192],
    zoom: ONE,
    speed: 4,
    put: world => {
      // Two guns, one turned upside down 23 rows below the other and run 4
      // generations ahead: each pair of gliders meets and vanishes.
      const gun = cellsOf(GUN)
      const x0 = Math.round(world.w * 0.3)
      const y0 = Math.round(world.h * 0.35)
      for (const [x, y] of gun) setCell(world.plane, x0 + x, y0 + y, 1)
      for (const [x, y] of runCells(gun.map(([x, y]): P2 => [x, 23 - y]), 4)) setCell(world.plane, x0 + x, y0 + y, 1)
    },
  },
  {
    key: "lasers",
    name: "Lasers",
    note: "four guns, four eaters",
    size: [384, 256],
    zoom: ONE + 1,
    speed: 5,
    put: world => {
      // Four guns firing parallel streams down the board, each into its eater.
      for (let k = 0; k < 4; k++) putGunIntoEater(world, Math.round(world.w * 0.05) + k * 46, Math.round(world.h * 0.05) + k * 10, 0, 150 - k * 10)
    },
  },
  { key: "rake", name: "Space rake", note: "flies, fires back", size: [1024, 384], zoom: ONE + 1, speed: 5, put: world => putCells(world, fromRle(SPACE_RAKE), 0.1, 0.5) },
  {
    key: "fleet",
    name: "Fleet",
    note: "ships for ever",
    size: [384, 192],
    zoom: ONE,
    speed: 4,
    put: world => {
      // Spaceships of three sizes in lanes, flying left round the board.
      const lanes: [string, number, number][] = [["lwss", 0.15, 0.2], ["mwss", 0.4, 0.35], ["hwss", 0.65, 0.5], ["lwss", 0.25, 0.65], ["mwss", 0.75, 0.8], ["glider", 0.5, 0.92]]
      for (const [name, fx, fy] of lanes) putCells(world, cellsOf(SHAPES[name] ?? []), fx, fy)
    },
  },
]

// The logic presets load a circuit on a board of its size.
function circuitPresets(group: LogicKind["group"]): readonly Preset[] {
  return LOGIC.filter(each => each.group === group && CIRCUITS[each.data] !== undefined).map(each => {
    const data = CIRCUITS[each.data] ?? { size: [64, 64] as P2 }
    return {
      key: each.key,
      name: each.name,
      note: `${data.size[0]}x${data.size[1]}`,
      size: [Math.min(MAX_BOARD, data.size[0]), Math.min(MAX_BOARD, data.size[1])] as P2,
      zoom: FIT,
      speed: 5,
      put: (world: Life) => {
        const device = placeCircuit(world.plane, each, 0, 0, world.generation)
        if (device) world.devices.push(device)
      },
    }
  })
}

const GROUPS: Readonly<Record<string, { title: string; presets: readonly Preset[] }>> = {
  evolving: { title: "Evolving", presets: EVOLVING },
  shooters: { title: "Shooters", presets: SHOOTERS },
  logic: { title: "Logic", presets: circuitPresets("logic") },
  circuits: { title: "Circuits", presets: circuitPresets("circuits") },
}

export function presetsOf(group: string): readonly { key: string; name: string; note: string }[] {
  return GROUPS[group]?.presets ?? []
}

// Runs cells on an open plane, for building pieces in a phase.
function runCells(cells: readonly P2[], generations: number): P2[] {
  const pack = (x: number, y: number) => (x + 1024) * 4096 + y + 1024
  const NEIGHBOURS = [-4097, -4096, -4095, -1, 1, 4095, 4096, 4097]
  let alive = new Set(cells.map(([x, y]) => pack(x, y)))
  for (let g = 0; g < generations; g++) {
    const counts = new Map<number, number>()
    for (const cell of alive) for (const d of NEIGHBOURS) counts.set(cell + d, (counts.get(cell + d) ?? 0) + 1)
    const next = new Set<number>()
    for (const [cell, n] of counts) if (n === 3 || (n === 2 && alive.has(cell))) next.add(cell)
    alive = next
  }
  return [...alive].map((c): P2 => [Math.floor(c / 4096) - 1024, (c % 4096) - 1024])
}

// Loads a preset: a fresh board of its size, its pieces, its zoom and speed.
function loadPreset(world: Life, group: string, index: number): boolean {
  const preset = GROUPS[group]?.presets[index]
  if (preset === undefined) return false
  const [w, h] = preset.size
  world.w = w
  world.h = h
  world.isFitted = false
  world.plane = plane(w, h)
  freshLife(world)
  preset.put(world)
  world.zoom = preset.zoom
  world.speed = preset.speed
  world.isReseeding = preset.isReseeding === true
  world.preset = `${group}:${preset.key}`
  world.cursor = [Math.floor(w / 2), Math.floor(h / 2)]
  world.view = [Number.NaN, Number.NaN]
  world.isRunning = true
  if (world.devices.length > 0) world.keys = "inputs"
  return true
}

// A preset by its key, in any group.
export function presetPlace(key: string): [string, number] | undefined {
  for (const [group, { presets }] of Object.entries(GROUPS)) {
    const index = presets.findIndex(each => each.key === key)
    if (index >= 0) return [group, index]
  }
  return undefined
}

// What a Life backdrop opens on: its own pieces, or a preset for the scenes
// made of one.
const SCENE_PRESETS: Readonly<Record<string, string>> = { "life-evolving": "rpentomino", "life-shooters": "gosper", "life-adder": "add2" }

function newLife(w: number, h: number, scene: string, seed: number): Life {
  const world = newLifeWorld(w, h, scene, seed)
  const preset = SCENE_PRESETS[scene]
  const place = preset === undefined ? undefined : presetPlace(preset)
  if (place !== undefined) {
    loadPreset(world, place[0], place[1])
    world.isRunning = scene !== "life-adder" ? world.isRunning : true
    world.keys = world.devices.length > 0 ? "inputs" : place[0] === "evolving" ? "evolving" : place[0] === "shooters" ? "shooters" : "stamps"
  } else {
    seedLife(world)
    world.keys = "stamps"
  }
  return world
}

// ---------- The elementary automaton ----------

// The rules the number keys pick, Rule 30 first: chaos, Sierpinski's
// triangle, the universal 110, more chaos, stripes, nested triangles and
// traffic. [ and ] step through all 256.
const RULES = [30, 90, 110, 45, 73, 105, 150, 184, 54]

// Rule 110's ether, the background its gliders cross: this tile of 14 cells
// comes back every 7 rows. A glider sits on it as these 6 cells written over
// cells 4 to 9 of a tile, and drifts 28 cells left in 105 rows; the still one
// stays put. Both were found here by perturbing the ether and watching.
export const ETHER = "11111000100110"
export const GLIDER_110 = "111100"
const STILL_110 = "111111"

type Rule = Common & { kind: "rule"; cells: Uint8Array; first: Uint8Array; frontier: number; row: number; rule: number }

function newRule(w: number, h: number, seed: number, rule = 30): Rule {
  const first = new Uint8Array(w)
  first[Math.floor(w / 2)] = 1
  const world: Rule = { ...common(w, h, seed), kind: "rule", cells: new Uint8Array(w * h), first, frontier: 0, row: 0, rule, keys: "presets" }
  restartRule(world)
  // Grown to the foot of the board, so it opens looking like its backdrop.
  for (let y = 1; y < h; y++) ruleStep(world)
  return world
}

// The first row as Rule 110's ether with gliders written on some tiles.
function etherRow(w: number, gliders: readonly [number, string][]): Uint8Array {
  const row = new Uint8Array(w)
  for (let x = 0; x < w; x++) row[x] = ETHER.charCodeAt(x % 14) - 48
  for (const [tile, cells] of gliders) for (let k = 0; k < cells.length; k++) row[(tile * 14 + 4 + k) % w] = cells.charCodeAt(k) - 48
  return row
}

function restartRule(world: Rule): void {
  world.cells.fill(0)
  world.cells.set(world.first, 0)
  world.frontier = 0
  world.row = 0
}

// The next row from the last on a ring, by the rule's bit for each
// neighbourhood; once the board is full it scrolls up a row. Answers whether
// a cell changed.
function ruleStep(world: Rule): boolean {
  const { w, h, cells, rule } = world
  let changed = false
  if (world.frontier >= h - 1) {
    for (let i = 0; i < (h - 1) * w && !changed; i++) if (cells[i] !== cells[i + w]) changed = true
    cells.copyWithin(0, w)
  } else world.frontier++
  const to = world.frontier * w
  const from = to - w
  for (let x = 0; x < w; x++) {
    const left = cells[from + (x === 0 ? w - 1 : x - 1)] ?? 0
    const middle = cells[from + x] ?? 0
    const right = cells[from + (x === w - 1 ? 0 : x + 1)] ?? 0
    const next = (rule >> ((left << 2) | (middle << 1) | right)) & 1
    if (cells[to + x] !== next) changed = true
    cells[to + x] = next
  }
  world.row++
  return changed
}

// A row of any rule on a ring, for tests and the backdrop.
export function elementaryRow(row: Uint8Array, rule: number): Uint8Array {
  const w = row.length
  const out = new Uint8Array(w)
  for (let x = 0; x < w; x++) out[x] = (rule >> (((row[(x + w - 1) % w] ?? 0) << 2) | ((row[x] ?? 0) << 1) | (row[(x + 1) % w] ?? 0))) & 1
  return out
}

// The rule presets the panel lists: the rules, and Rule 110 on its ether.
const RULE_PRESETS: readonly { name: string; note: string }[] = [
  ...RULES.map(rule => ({ name: `Rule ${rule}`, note: rule === 110 ? "universal" : rule === 30 ? "chaos" : rule === 90 ? "Sierpinski" : rule === 184 ? "traffic" : "" })),
  { name: "110 gliders", note: "on its ether" },
]

function ruleGliders(world: Rule): void {
  const tiles = Math.floor(world.w / 14)
  const gliders: [number, string][] = []
  const rnd = randomOf(world)
  for (let k = 0; k < Math.max(2, Math.floor(tiles / 6)); k++) gliders.push([Math.floor(rnd() * tiles), rnd() < 0.75 ? GLIDER_110 : STILL_110])
  world.rule = 110
  world.first = etherRow(world.w, gliders)
  restartRule(world)
}


// ---------- Brian's Brain ----------

// Brian Silverman's rule: a resting cell fires beside exactly two firing
// cells, a firing cell tires, and a tired one rests. Most of it flies apart
// in streaks.
const FIRING = 1
const TIRED = 2

type Brain = Common & { kind: "brain"; cells: Uint8Array; spare: Uint8Array; tick: number; pick: number }

const BRAIN_PRESETS: readonly { name: string; note: string }[] = [
  { name: "Soup", note: "a square of sparks" },
  { name: "Sparse", note: "a few everywhere" },
  { name: "Seed pair", note: "two cells, then a storm" },
  { name: "Ring", note: "a ring of fire" },
]

function newBrain(w: number, h: number, seed: number): Brain {
  const world: Brain = { ...common(w, h, seed), kind: "brain", cells: new Uint8Array(w * h), spare: new Uint8Array(w * h), tick: 0, pick: 0, keys: "presets" }
  seedBrain(world, 0)
  return world
}

function seedBrain(world: Brain, pick: number): void {
  const { w, h } = world
  const rnd = randomOf(world)
  world.cells.fill(0)
  world.tick = 0
  world.pick = pick
  const at = (x: number, y: number, value: number) => {
    if (x >= 0 && y >= 0 && x < w && y < h) world.cells[y * w + x] = value
  }
  if (pick === 0) {
    const side = Math.min(w, h, 40)
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) if (rnd() < 0.3) at(Math.floor((w - side) / 2) + x, Math.floor((h - side) / 2) + y, FIRING)
  } else if (pick === 1) {
    for (let i = 0; i < w * h; i++) if (rnd() < 0.02) world.cells[i] = FIRING
  } else if (pick === 2) {
    at(Math.floor(w / 2), Math.floor(h / 2), FIRING)
    at(Math.floor(w / 2) + 1, Math.floor(h / 2), FIRING)
  } else {
    const r = Math.min(w, h) / 4
    for (let k = 0; k < 360; k += 3) at(Math.round(w / 2 + r * Math.cos((k * Math.PI) / 180)), Math.round(h / 2 + r * Math.sin((k * Math.PI) / 180)), FIRING)
  }
}

export function brainStep(world: { w: number; h: number; cells: Uint8Array; spare: Uint8Array }): boolean {
  const { w, h } = world
  const from = world.cells
  const to = world.spare
  let changed = false
  for (let y = 0; y < h; y++) {
    const up = ((y + h - 1) % h) * w
    const middle = y * w
    const down = ((y + 1) % h) * w
    for (let x = 0; x < w; x++) {
      const state = from[middle + x]!
      let next = 0
      if (state === FIRING) next = TIRED
      else if (state === 0) {
        const left = x === 0 ? w - 1 : x - 1
        const right = x === w - 1 ? 0 : x + 1
        let n = 0
        if (from[up + left] === FIRING) n++
        if (from[up + x] === FIRING) n++
        if (from[up + right] === FIRING) n++
        if (from[middle + left] === FIRING) n++
        if (from[middle + right] === FIRING) n++
        if (from[down + left] === FIRING) n++
        if (from[down + x] === FIRING) n++
        if (from[down + right] === FIRING) n++
        next = n === 2 ? FIRING : 0
      }
      if (next !== state) changed = true
      to[middle + x] = next
    }
  }
  world.cells = to
  world.spare = from
  return changed
}

// ---------- Langton's ant and its kin ----------

// An ant turns by its rule's letter for the colour it stands on (R right, L
// left, N on, U back), moves the colour on one, and steps forward. "RL" is
// Langton's ant, whose chaos gives way near step 10,000 to a highway it
// builds for ever; the longer rules are one-state turmites with many colours.
type Ant = Common & { kind: "ant"; cells: Uint8Array; ants: { x: number; y: number; d: number }[]; rule: string; steps: number; pick: number }

const ANT_PRESETS: readonly { name: string; rule: string; ants: number; note: string }[] = [
  { name: "Langton's ant", rule: "RL", ants: 1, note: "highway near 10,000" },
  { name: "Symmetric", rule: "LLRR", ants: 1, note: "grows mirrored" },
  { name: "Square", rule: "LRRRRRLLR", ants: 1, note: "fills a square" },
  { name: "Triangle", rule: "RRLLLRLLLRRR", ants: 1, note: "a growing wedge" },
  { name: "Chaos", rule: "RLR", ants: 1, note: "never settles" },
  { name: "Two ants", rule: "RL", ants: 2, note: "they meet" },
]

const DX = [0, 1, 0, -1]
const DY = [-1, 0, 1, 0]

function newAnt(w: number, h: number, seed: number): Ant {
  const world: Ant = { ...common(w, h, seed), kind: "ant", cells: new Uint8Array(w * h), ants: [], rule: "RL", steps: 0, pick: 0, keys: "presets" }
  seedAnt(world, 0)
  world.speed = 6
  return world
}

function seedAnt(world: Ant, pick: number): void {
  const preset = ANT_PRESETS[pick] ?? ANT_PRESETS[0]
  world.pick = pick
  world.cells.fill(0)
  world.steps = 0
  world.rule = preset?.rule ?? "RL"
  const [cx, cy] = [Math.floor(world.w / 2), Math.floor(world.h / 2)]
  world.ants = preset?.ants === 2 ? [{ x: cx - 12, y: cy, d: 0 }, { x: cx + 12, y: cy + 3, d: 2 }] : [{ x: cx, y: cy, d: 0 }]
}

export function antStep(world: { w: number; h: number; cells: Uint8Array; ants: { x: number; y: number; d: number }[]; rule: string }): void {
  const { w, h, cells, rule } = world
  const colours = rule.length
  for (const ant of world.ants) {
    const i = ant.y * w + ant.x
    const colour = cells[i] ?? 0
    const turn = rule[colour] ?? "R"
    ant.d = (ant.d + (turn === "R" ? 1 : turn === "L" ? 3 : turn === "U" ? 2 : 0)) & 3
    cells[i] = (colour + 1) % colours
    ant.x = (ant.x + (DX[ant.d] ?? 0) + w) % w
    ant.y = (ant.y + (DY[ant.d] ?? 0) + h) % h
  }
}

// ---------- Gray-Scott reaction-diffusion ----------

// Two chemicals: U fed in at rate F, V removed at F + k, and U + 2V -> 3V. U
// diffuses twice as fast as V, at Pearson's rates (0.2097 and 0.105 a step on
// a five-point Laplacian; on Karl Sims's nine-point one these presets die
// out). Each tick runs many steps on a grid the size of the view.
type Reaction = Common & { kind: "reaction"; u: Float32Array; v: Float32Array; u2: Float32Array; v2: Float32Array; feed: number; kill: number; tick: number; pick: number }

const REACTION_PRESETS: readonly { name: string; feed: number; kill: number }[] = [
  { name: "Mitosis", feed: 0.0367, kill: 0.0649 },
  { name: "Coral", feed: 0.0545, kill: 0.062 },
  { name: "Stripes", feed: 0.029, kill: 0.057 },
  { name: "Spots", feed: 0.03, kill: 0.062 },
]
const REACTION_STEPS = 24

function newReaction(w: number, h: number, seed: number): Reaction {
  const size = w * h
  const world: Reaction = { ...common(w, h, seed), kind: "reaction", u: new Float32Array(size), v: new Float32Array(size), u2: new Float32Array(size), v2: new Float32Array(size), feed: 0.0367, kill: 0.0649, tick: 0, pick: 0, keys: "presets", isRunning: true }
  seedReaction(world, 0)
  return world
}

function seedReaction(world: Reaction, pick: number): void {
  const preset = REACTION_PRESETS[pick] ?? REACTION_PRESETS[0]
  world.pick = pick
  world.feed = preset?.feed ?? 0.0367
  world.kill = preset?.kill ?? 0.0649
  world.u.fill(1)
  world.v.fill(0)
  world.tick = 0
  const rnd = randomOf(world)
  const { w, h } = world
  for (let k = 0; k < 8; k++) dropReaction(world, Math.floor(rnd() * w), Math.floor(rnd() * h), 3)
}

// A drop of V, for a seed or a stroke.
function dropReaction(world: Reaction, cx: number, cy: number, r: number): void {
  const { w, h } = world
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    const i = (((cy + dy) % h) + h) % h * w + ((((cx + dx) % w) + w) % w)
    world.u[i] = 0.5
    world.v[i] = 0.25
  }
}

export function reactionStep(world: { w: number; h: number; u: Float32Array; v: Float32Array; u2: Float32Array; v2: Float32Array; feed: number; kill: number }): void {
  const { w, h, feed, kill } = world
  const u = world.u
  const v = world.v
  const un = world.u2
  const vn = world.v2
  for (let y = 0; y < h; y++) {
    const up = ((y + h - 1) % h) * w
    const middle = y * w
    const down = ((y + 1) % h) * w
    for (let x = 0; x < w; x++) {
      const left = x === 0 ? w - 1 : x - 1
      const right = x === w - 1 ? 0 : x + 1
      const i = middle + x
      const a = u[i]!
      const b = v[i]!
      const lu = u[up + x]! + u[down + x]! + u[middle + left]! + u[middle + right]! - 4 * a
      const lv = v[up + x]! + v[down + x]! + v[middle + left]! + v[middle + right]! - 4 * b
      const react = a * b * b
      un[i] = a + 0.2097 * lu - react + feed * (1 - a)
      vn[i] = b + 0.105 * lv + react - (feed + kill) * b
    }
  }
  world.u = un
  world.v = vn
  world.u2 = u
  world.v2 = v
}

// ---------- Wireworld ----------

const EMPTY = 0
const HEAD = 1
const TAIL = 2
const WIRE = 3

const BRUSHES = [
  { name: "wire", value: WIRE },
  { name: "electron", value: HEAD },
  { name: "tail", value: TAIL },
  { name: "erase", value: EMPTY },
] as const

// Clock loops after the Wireworld backdrops, each carrying one electron
// round and sending one down each output wire a lap, laid out on an 80 by 50
// board and scaled to the pane's.
type Loop = { x: number; y: number; size: number; outputs: ["top" | "bottom" | "left" | "right", number][] }

const BUSY_CIRCUIT: Loop[] = [
  { x: 3, y: 4, size: 7, outputs: [["right", 20], ["bottom", 8]] },
  { x: 3, y: 22, size: 7, outputs: [["right", 16]] },
  { x: 3, y: 38, size: 7, outputs: [["right", 18], ["top", 3]] },
  { x: 70, y: 6, size: 7, outputs: [["left", 20], ["bottom", 10]] },
  { x: 70, y: 26, size: 7, outputs: [["left", 14]] },
  { x: 70, y: 40, size: 7, outputs: [["left", 18]] },
]

const QUIET_CIRCUIT: Loop[] = [
  { x: 3, y: 6, size: 9, outputs: [["right", 20]] },
  { x: 68, y: 20, size: 9, outputs: [["left", 20]] },
  { x: 3, y: 34, size: 9, outputs: [["right", 16]] },
]

function setWire(world: Wire, x: number, y: number, value: number): void {
  if (x >= 0 && y >= 0 && x < world.w && y < world.h) world.cells[y * world.w + x] = value
}

// A square loop with an electron on its top edge heading right.
function drawLoop(world: Wire, x: number, y: number, size: number): void {
  for (let i = 0; i < size; i++) {
    setWire(world, x + i, y, WIRE)
    setWire(world, x + i, y + size - 1, WIRE)
    setWire(world, x, y + i, WIRE)
    setWire(world, x + size - 1, y + i, WIRE)
  }
  setWire(world, x + 2, y, HEAD)
  setWire(world, x + 1, y, TAIL)
}

function seedCircuit(world: Wire): void {
  world.cells.fill(EMPTY)
  world.tick = 0
  world.devices = []
  const loops = world.pick === 1 ? QUIET_CIRCUIT : BUSY_CIRCUIT
  const sx = world.w / 80
  const sy = world.h / 50
  for (const { x, y, size, outputs } of loops) {
    // A loop on the right keeps its distance from the right edge.
    const left = x < 40 ? Math.round(x * sx) : world.w - Math.round((80 - x) * sx)
    const top = Math.round(y * sy)
    if (left < 0 || top < 0 || left + size > world.w || top + size > world.h) continue
    drawLoop(world, left, top, size)
    const middle = Math.floor(size / 2)
    for (const [side, length] of outputs) {
      const reach = Math.max(2, Math.round(length * (side === "top" || side === "bottom" ? sy : sx)))
      for (let i = 1; i <= reach; i++) {
        if (side === "top") setWire(world, left + middle, top - i, WIRE)
        if (side === "bottom") setWire(world, left + middle, top + size - 1 + i, WIRE)
        if (side === "left") setWire(world, left - i, top + middle, WIRE)
        if (side === "right") setWire(world, left + size - 1 + i, top + middle, WIRE)
      }
    }
  }
}

// A diode in a wire along row y with its gap at column x: wire above and
// below the gap and the cell before it. Electrons pass toward `forward` (1
// for rightward) and die going back. The shape was found by trying every
// small block in a wire for one that passes one way only.
function drawDiode(world: Wire, x: number, y: number, forward: 1 | -1): void {
  setWire(world, x, y, EMPTY)
  for (const dy of [-1, 1]) {
    setWire(world, x, y + dy, WIRE)
    setWire(world, x - forward, y + dy, WIRE)
  }
}

// The starter circuit: a clock whose electrons split at a fork, one way
// through a diode that passes them, the other through one turned round.
function seedStarter(world: Wire): void {
  world.cells.fill(EMPTY)
  world.tick = 0
  world.devices = []
  const { w, h } = world
  const middle = Math.floor(h / 2)
  const size = 7
  const x0 = 2
  drawLoop(world, x0, middle - 3, size)
  const fork = x0 + size + 5
  for (let x = x0 + size; x <= fork; x++) setWire(world, x, middle, WIRE)
  const arm = clamp(Math.floor(h / 4), 3, 8)
  for (let y = middle - arm; y <= middle + arm; y++) setWire(world, fork, y, WIRE)
  const end = w - 3
  for (let x = fork; x <= end; x++) {
    setWire(world, x, middle - arm, WIRE)
    setWire(world, x, middle + arm, WIRE)
  }
  const gap = fork + Math.max(4, Math.floor((end - fork) / 2))
  drawDiode(world, gap, middle - arm, 1)
  drawDiode(world, gap, middle + arm, -1)
}

function newWire(w: number, h: number, scene: string, seed: number): Wire {
  const world: Wire = { ...common(w, h, seed), kind: "wire", scene, cells: new Uint8Array(w * h), spare: new Uint8Array(w * h), tick: 0, brush: 0, pick: scene === "wireworld-quiet" ? 1 : 0, devices: [], counter: [], count: 0, keys: "brushes" }
  seedCircuit(world)
  return world
}

// Heads become tails, tails wire, and wire a head beside one or two heads.
// Answers whether a cell changed.
function wireStep(world: Wire): boolean {
  const { w, h } = world
  const from = world.cells
  const to = world.spare
  let changed = false
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const state = from[i] ?? EMPTY
      if (state === HEAD) to[i] = TAIL
      else if (state === TAIL) to[i] = WIRE
      else if (state === WIRE) {
        let near = 0
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy
          if (ny < 0 || ny >= h) continue
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx
            if ((dx === 0 && dy === 0) || nx < 0 || nx >= w) continue
            if (from[ny * w + nx] === HEAD) near++
          }
        }
        to[i] = near === 1 || near === 2 ? HEAD : WIRE
      } else to[i] = EMPTY
      if (to[i] !== state) changed = true
    }
  }
  world.cells = to
  world.spare = from
  world.tick++
  return changed
}

function electronsOf(cells: Uint8Array): number {
  let count = 0
  for (let i = 0; i < cells.length; i++) if (cells[i] === HEAD) count++
  return count
}

type Wire = Common & { kind: "wire"; scene: string; cells: Uint8Array; spare: Uint8Array; tick: number; brush: number; pick: number; devices: Device[]; counter: P2[][]; count: number; computer?: Computer }

// Two gates found by trying every small pattern between two input wires and
// an output wire (src/themes/circuits.ts): inputs come in from the left on the
// first and last rows, trains of electrons six ticks apart, and the answer
// leaves on the right of the middle row. Neither sends an electron back up an
// input.
const XOR_GATE = ["########.........", "........#........", ".......####......", ".......#..#######", ".......####......", "........#........", "########........."]
const OR_GATE = ["#######..........", ".......#.##......", "......###..######", ".......#.##......", "#######.........."]

// Wire along straight runs between corners, each run across or down.
function wireRun(world: Wire, points: readonly P2[], value = WIRE): void {
  for (let k = 1; k < points.length; k++) {
    let [x, y] = points[k - 1] ?? [0, 0]
    const [tx, ty] = points[k] ?? [0, 0]
    setWire(world, x, y, value)
    while (x !== tx || y !== ty) {
      x += Math.sign(tx - x)
      y += Math.sign(ty - y)
      setWire(world, x, y, value)
    }
  }
}

function stampWire(world: Wire, rows: readonly string[], x: number, y: number): void {
  rows.forEach((row, dy) => [...row].forEach((c, dx) => c === "#" && setWire(world, x + dx, y + dy, WIRE)))
}

// A source: a 4 by 3 loop lapping in 6 ticks, an electron on it, and its
// train leaving right from the middle of its right side, `mirrored` for one
// below the gate so both trains keep step. A switch cell on its wire turns
// the train on or off.
function source(world: Wire, x: number, y: number, mirrored: boolean): P2 {
  for (let k = 0; k < 4; k++) {
    setWire(world, x + k, y, WIRE)
    setWire(world, x + k, y + 2, WIRE)
  }
  setWire(world, x, y + 1, WIRE)
  setWire(world, x + 3, y + 1, WIRE)
  const top = mirrored ? y + 2 : y
  setWire(world, x + 1, top, TAIL)
  setWire(world, x + 2, top, HEAD)
  return [x + 4, y + 1]
}

// A port: the cell on an output wire whose heads it counts.
const WIRE_PORT_TICKS = 12
export const wirePortValue = (port: DeviceOutput, tick: number) => (tick - port.seen <= WIRE_PORT_TICKS ? 1 : 0)

// A gate with its two sources and their switches, inputs on rows y and y +
// span, the answer read `reach` cells past the gate.
function gateWithSources(world: Wire, rows: readonly string[], x: number, y: number, inputs: DeviceInput[], reach: number): P2 {
  const span = rows.length - 1
  stampWire(world, rows, x, y)
  const a = source(world, x - 16, y - 5, false)
  const b = source(world, x - 16, y + span + 3, true)
  wireRun(world, [a, [x - 5, a[1]], [x - 5, y], [x - 1, y]])
  wireRun(world, [b, [x - 5, b[1]], [x - 5, y + span], [x - 1, y + span]])
  const [ia, ib] = inputs
  ia?.switches?.push([a[0] + 1, a[1]])
  ib?.switches?.push([b[0] + 1, b[1]])
  const out: P2 = [x + (rows[0]?.length ?? 17), y + Math.floor(span / 2)]
  wireRun(world, [out, [out[0] + reach, out[1]]])
  return [out[0] + reach - 2, out[1]]
}

// Switches an input of a Wireworld device: its switch cells made wire or cut.
function switchWire(world: Wire, device: Device, index: number): boolean {
  const input = device.inputs[index]
  if (input === undefined) return false
  input.value = 1 - input.value
  for (const [x, y] of input.switches ?? []) setWire(world, x, y, input.value === 1 ? WIRE : EMPTY)
  return true
}

function wireInputs(labels: readonly string[]): DeviceInput[] {
  return labels.map(label => ({ label, value: 1, guns: [], key: [0, 0], switches: [] }))
}

// The XOR and OR gates, fed by the same two switched inputs.
function seedGates(world: Wire): void {
  const inputs = wireInputs(["A", "B"])
  const x = Math.max(20, Math.floor(world.w / 2) - 10)
  const xor = gateWithSources(world, XOR_GATE, x, 8, inputs, 12)
  const or = gateWithSources(world, OR_GATE, x, 30, inputs, 12)
  inputs.forEach((input, k) => (input.key = input.switches?.[0] ?? [0, k]))
  // A switch's label sits just left of it.
  for (const input of inputs) input.key = [input.key[0] - 2, input.key[1]]
  world.devices.push({ name: "XOR and OR", kind: "gate", inputs, outputs: [{ label: "XOR", at: xor, seen: -Infinity }, { label: "OR", at: or, seen: -Infinity }], born: world.tick, table: ([a = 0, b = 0]) => ({ XOR: a ^ b, OR: a | b }) })
}

// A loop lapping in `lap` ticks (a rectangle w by h laps in 2(w + h) - 8),
// with an electron on it, sending one down its output every lap.
function clockLoop(world: Wire, x: number, y: number, w: number, h: number): P2 {
  for (let k = 0; k < w; k++) {
    setWire(world, x + k, y, WIRE)
    setWire(world, x + k, y + h - 1, WIRE)
  }
  for (let k = 0; k < h; k++) {
    setWire(world, x, y + k, WIRE)
    setWire(world, x + w - 1, y + k, WIRE)
  }
  setWire(world, x + 1, y, TAIL)
  setWire(world, x + 2, y, HEAD)
  return [x + w, y + Math.floor(h / 2)]
}

// Clocks whose laps are 18, 30 and 42 ticks, in the ratio 3 : 5 : 7 (a loop
// always laps in an even number), so their trains line up again only every
// 630 ticks. Each passes a diode, so nothing runs back into its loop, then
// fans out down a branching tree of Y-forks (a wire splits into two diagonal
// ones; a square fork would give the next cell three heads, and kill the
// electron). Neighbouring trees' last branches meet, and where two electrons
// arrive together they cancel.
export const COPRIME_LAPS = [18, 30, 42]

// A wire from a point by diagonal steps, then straight on to the right.
function branch(world: Wire, [x, y]: P2, rise: number, run: number): P2 {
  const side = Math.sign(rise)
  for (let k = 1; k <= Math.abs(rise); k++) setWire(world, x + k, y + side * k, WIRE)
  const [bx, by] = [x + Math.abs(rise), y + rise]
  for (let k = 1; k <= run; k++) setWire(world, bx + k, by, WIRE)
  return [bx + run, by]
}

function seedCoprime(world: Wire): void {
  const sizes: P2[] = [[7, 6], [10, 9], [13, 12]]
  const gap = Math.max(14, Math.floor((world.h - 8) / 3))
  const tips: P2[][] = []
  sizes.forEach(([w, h], k) => {
    const y = 4 + k * gap + Math.floor((gap - h) / 2)
    const out = clockLoop(world, 2, y, w, h)
    const end: P2 = [26, out[1]]
    wireRun(world, [out, end])
    drawDiode(world, 20, out[1], 1)
    // A tree: each end forks up and down, three times, spreading less each time.
    let ends: P2[] = [end]
    for (const [rise, run] of [[Math.floor(gap / 4), 8], [Math.floor(gap / 8), 6], [1, 6]] as const) {
      ends = ends.flatMap(at => [branch(world, at, -Math.max(1, rise), run), branch(world, at, Math.max(1, rise), run)])
    }
    tips.push(ends)
  })
  // Each tree's lowest tip and the next tree's highest run on toward each
  // other and meet, then go on as one wire to the right.
  for (let k = 0; k + 1 < tips.length; k++) {
    const a = tips[k]?.[tips[k]!.length - 1]
    const b = tips[k + 1]?.[0]
    if (a === undefined || b === undefined) continue
    const x = Math.max(a[0], b[0])
    const lead: P2[] = [a[0] < x ? branch(world, a, 0, x - a[0]) : a, b[0] < x ? branch(world, b, 0, x - b[0]) : b]
    const half = Math.floor((lead[1]![1] - lead[0]![1]) / 2)
    const meet = branch(world, lead[0]!, half, 0)
    branch(world, lead[1]!, -(lead[1]![1] - lead[0]![1] - half), 0)
    branch(world, meet, 0, Math.max(2, world.w - 4 - meet[0]))
  }
  // The other tips run on to the right edge.
  for (const ends of tips) for (const at of ends.slice(1, -1)) branch(world, at, 0, Math.max(2, world.w - 4 - at[0]))
}


// A 4-bit ripple counter. A clock loop sends a pulse every 52 ticks. Each
// bit is an XOR gate whose answer loops back to its own first input: a pulse
// on its second input with the loop empty goes round it (the bit is 1); the
// next pulse meets the circling electron at the gate and both vanish (back to
// 0). Each bit's loop laps in the time between its pulses, 52, 104, 208 and
// 416 ticks, set by its width (found by trying each), and a tap off its top
// sends the next bit one pulse per lap, so each bit counts half as fast as
// the one before. A one-cell diagonal jog in each loop's left side makes its
// lap even, as the clock's is. The count steps once every 52 ticks; between
// steps a carry ripples up through the bits.
export const COUNTER_PERIOD = 52
const COUNTER_STAGES: readonly P2[] = [[4, 0], [8, 22], [8, 74], [8, 178]]

function seedCounter(world: Wire): void {
  const H = world.h
  world.counter = []
  const ch = COUNTER_PERIOD / 2
  const cy = H - ch - 2
  // The clock: a 4 by 26 loop, lapping in 52.
  wireRun(world, [[2, cy], [5, cy], [5, cy + ch - 1], [2, cy + ch - 1], [2, cy]])
  setWire(world, 3, cy, TAIL)
  setWire(world, 4, cy, HEAD)
  let feed: P2 = [6, cy + Math.floor(ch / 2)]
  const clock = wireInputs(["clock"])
  clock[0]?.switches?.push([7, feed[1]])
  if (clock[0]) clock[0].key = [3, feed[1] + 2]
  let [gx, gy] = [14, cy - 10]
  for (const [height, extra] of COUNTER_STAGES) {
    stampWire(world, XOR_GATE, gx, gy)
    wireRun(world, [feed, [gx - 6, feed[1]], [gx - 6, gy + 6], [gx - 1, gy + 6]])
    const top = gy - height
    const middle = top + Math.floor((gy - top) / 2)
    const points: P2[] = [[gx + 17, gy + 3], [gx + 19 + extra, gy + 3], [gx + 19 + extra, top], [gx - 4, top], [gx - 4, middle], [gx - 3, middle + 1], [gx - 3, gy], [gx - 1, gy]]
    wireRun(world, points)
    const cells: P2[] = []
    for (let k = 1; k < points.length; k++) {
      let [x, y] = points[k - 1] ?? [0, 0]
      const [tx, ty] = points[k] ?? [0, 0]
      cells.push([x, y])
      while (x !== tx || y !== ty) {
        x += Math.sign(tx - x)
        y += Math.sign(ty - y)
        cells.push([x, y])
      }
    }
    world.counter.push(cells)
    wireRun(world, [[gx + 8, top - 1], [gx + 8, top - 4]])
    feed = [gx + 8, top - 4]
    gy = top - 14
    gx += 4
  }
  world.devices.push({ name: "Counter", kind: "gate", inputs: clock, outputs: [], born: world.tick, table: () => ({}) })
}

// The count: each bit is 1 while its loop holds an electron.
export function counterValue(world: Wire): number {
  return world.counter.reduce((sum, cells, k) => sum + (cells.some(([x, y]) => world.cells[y * world.w + x] === HEAD) ? 1 << k : 0), 0)
}

// NOR and NAND from the XOR and OR gates and a clock: NOT x is XOR(x, a
// clock's train), so NOR(A, B) is XOR(OR(A, B), clock) and NAND(A, B) is
// OR(NOT A, NOT B). A gate passes an electron only when its two trains arrive
// in the same tick, so each clock reaches its gate by a detour (a U of
// `detour` cells) and, for NOR, a one-cell jog, which together set its delay
// to the tick: found by trying each, and checked for every input
// (tests/play-life.test.ts).
function seedNor(world: Wire): void {
  const inputs = wireInputs(["A", "B"])
  const [ox, oy] = [30, 14]
  stampWire(world, OR_GATE, ox, oy)
  const a = source(world, ox - 16, oy - 5, false)
  const b = source(world, ox - 16, oy + 7, true)
  wireRun(world, [a, [ox - 5, a[1]], [ox - 5, oy], [ox - 1, oy]])
  wireRun(world, [b, [ox - 5, b[1]], [ox - 5, oy + 4], [ox - 1, oy + 4]])
  const [xx, xy] = [64, oy + 2]
  stampWire(world, XOR_GATE, xx, xy)
  wireRun(world, [[ox + 17, oy + 2], [xx - 1, xy]])
  const clock = source(world, xx - 30, xy + 12, true)
  const [bx, detour] = [xx - 20, 1]
  const middle = Math.floor((clock[1] + xy + 6) / 2)
  wireRun(world, [clock, [bx, clock[1]], [bx, clock[1] + detour], [bx + 2, clock[1] + detour], [bx + 2, clock[1]], [xx - 6, clock[1]], [xx - 6, middle], [xx - 5, middle - 1], [xx - 5, xy + 6], [xx - 1, xy + 6]])
  const out: P2 = [xx + 17, xy + 3]
  wireRun(world, [out, [out[0] + 12, out[1]]])
  inputs[0]?.switches?.push([a[0] + 1, a[1]])
  inputs[1]?.switches?.push([b[0] + 1, b[1]])
  inputs.forEach(input => (input.key = [(input.switches?.[0]?.[0] ?? 0) - 2, input.switches?.[0]?.[1] ?? 0]))
  world.devices.push({ name: "NOR", kind: "gate", inputs, outputs: [{ label: "NOR", at: [out[0] + 10, out[1]], seen: -Infinity }], born: world.tick, table: ([p = 0, q = 0]) => ({ NOR: 1 - (p | q) }) })
}

function seedNand(world: Wire): void {
  const inputs = wireInputs(["A", "B"])
  const [xx, cy, detour] = [34, 40, 3]
  const half = (sign: number): { out: P2; switch: P2 } => {
    const gy = sign < 0 ? cy - 12 : cy + 6
    stampWire(world, XOR_GATE, xx, gy)
    const inRow = sign < 0 ? gy : gy + 6
    const clockRow = sign < 0 ? gy + 6 : gy
    const input = source(world, xx - 18, sign < 0 ? gy - 6 : gy + 10, sign > 0)
    wireRun(world, [input, [xx - 5, input[1]], [xx - 5, inRow], [xx - 1, inRow]])
    const clock = source(world, xx - 30, sign < 0 ? gy + 8 : gy - 4, sign < 0)
    wireRun(world, [clock, [xx - 22, clock[1]], [xx - 22, clock[1] - sign * detour], [xx - 20, clock[1] - sign * detour], [xx - 20, clock[1]], [xx - 8, clock[1]], [xx - 8, clockRow], [xx - 1, clockRow]])
    return { out: [xx + 17, gy + 3], switch: [input[0] + 1, input[1]] }
  }
  const top = half(-1)
  const bottom = half(1)
  const ox = xx + 30
  stampWire(world, OR_GATE, ox, cy - 2)
  wireRun(world, [top.out, [ox - 4, top.out[1]], [ox - 4, cy - 2], [ox - 1, cy - 2]])
  wireRun(world, [bottom.out, [ox - 4, bottom.out[1]], [ox - 4, cy + 2], [ox - 1, cy + 2]])
  const out: P2 = [ox + 17, cy]
  wireRun(world, [out, [out[0] + 12, out[1]]])
  inputs[0]?.switches?.push(top.switch)
  inputs[1]?.switches?.push(bottom.switch)
  inputs.forEach(input => (input.key = [(input.switches?.[0]?.[0] ?? 0) - 2, input.switches?.[0]?.[1] ?? 0]))
  world.devices.push({ name: "NAND", kind: "gate", inputs, outputs: [{ label: "NAND", at: [out[0] + 10, out[1]], seen: -Infinity }], born: world.tick, table: ([p = 0, q = 0]) => ({ NAND: 1 - (p & q) }) })
}

// ---------- The GCD computer ----------

// A machine built in Wireworld that works out a greatest common divisor by
// Euclid's subtraction: a ring holds A and B, a subtractor finds A - B and
// whether A >= B, and then A takes the difference or the ring swaps A and B,
// once every 1,080 ticks, until B is 0 and A is the answer. Its design and the
// checks behind it are in the backdrop's source (wireworld-computer.ts). Here
// it is the wire as a bitmap and its electrons just after each pair was loaded.
const COMPUTER = {
  size: [232, 185] as P2,
  // the wire, row by row, a bit a cell, in base64
  wire: [
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA////////PwAAAPD///",
    "////8DAAAAAAAAAAAAAAABAAAAAAAgAAAAEAAAAAAAAAIAAAAAAAAAAAAAAP3//////z8AAADQ////////AwAAAAAAAAAAAAAABQAAAAAAAAAA",
    "AFAAAAAAAAAAAAAAAAAAAAAAAAD9//////8/AAAA0P///////wMAAAAAAAAAAAAAAAEAAAAAACAAAAAQAAAAAAAAAgAAAAAAAAAAAAAA/f////",
    "//PwAAAND///////8DAAAAAAAAAAAAAAAFAAAAAAAAAAAAUAAAAAAAAAAAAAAAAAAAAAAAAP3//////z8AAADQ////////AwAAAAAAAAAAAAAA",
    "AQAAAAAAIAAAABAAAAAAAAACAAAAAAAAAAAAAAD9//////8/AAAA0P///////wMAAAAAAAAAAAAAAAUAAAAAAAAAAABQAAAAAAAAAAAAAAAAAA",
    "AAAAAA/f//////PwAAAND///////8DAAAAAAAAAAAAAAABAAAAAAAgAAAAEAAAAAAAAAIAAAAAAAAAAAAAAP3//////z8AAADQ////////AwAA",
    "AAAAAAAAAAAABQAAAAAAAAAAAFAAAAAAAAAAAAAAAAAAAAAAAAD9//////8/AAAA0P///////wMAAAAAAAAAAAAAAAEAAAAAACAAAAAQAAAAAA",
    "AAAgAAAAAAAAAAAAAA/f//////PwAAAND///////8DAAAAAAAAAAAAAAAFAAAAAAAAAAAAUAAAAAAAAAAAAAAAAAAAAAAAAP3//////z8AAADQ",
    "////////AwAAAAAAAAAAAAAAAQAAAAAAIAAAABAAAAAAAAACAAAAAAAAAAAAAAD9//////8/AAAA0P///////wMAAAAAAAAAAAAAAAUAAAAAAA",
    "AAAABQAAAAAAAAAAAAAAAAAAAAAAAA/f//////PwAAAND///////8DAAAAAAAAAAAAAAABAAAAAAAgAAAAEAAAAAAAAAIAAAAAAAAAAAAAAP3/",
    "/////z8AAADQ////////AwAAAAAAAAAAAAAABQAAAAAAAAAAAFAAAAAAAAAAAAAAAAAAAAAAAAD9//////8/AAAA0P///////wMAAAAAAAAAAA",
    "AAAAEAAAAAACAAAAAQAAAAAAAAAgAAAAAAAAAAAAAA/f//////PwAAAND///////8DAAAAAAAAAAAAAAAFAAAAAAAAAAAAUAAAAAAAAAAAAAAA",
    "AAAAAAAAAP3//////z8AAADQ////////AwAAAAAAAAAAAAAAAQAAAAAAIAAAABAAAAAAAAACAAAAAAAAAAAA8P/9//////8/AAD/3////////w",
    "MAAAAAAAAAAAAQAAQAAAAAAAAAAAFAAAAAAAAAAAAAAAAAAAAAAPD//f//////PwAA/9////////8DAAAAAAAAAAAAAAABAAAAAAAgAAAAEAAA",
    "AAAAAAIAAAAAAAAAAAAAAP///////z8AAADw////////AwAAAAAAAAAAAAAAAAAABAAAAAAAABAAAAAAAAAAAMD///////8PAAAAAAAEAAAAAA",
    "AAEAAAAAAAAAAAQAAAAAAAAAgAAAAAAAQAAAAAAAAQAAAAAAAAAABA////////DwAAAAAABAAAAAAAABAAAAAAAAAAAEABAAAAAAAAAAAAAAAE",
    "AAAAAAAAEAAAAAAAAAAAQP///////w8AAAAAAAQAAAAAAAAQAAAAAAAAAABAAAAAAAAACAAAAAAABAAAAAAAABAAAAAAAAAAAED///////8PAA",
    "AAAAAEAAAAAAAAEAAAAAAAAAAAQAEAAAAAAAAAAAAAAAQAAAAAAAAQAAAAAAAAAABA////////DwAAAAAABAAAAAAAABAAAAAAAAAAAEAAAAAA",
    "AAAIAAAAAAAEAAAAAAAAEAAAAAAAAAAAQP///////w8AAAAAAAQAAAAAAAAQAAAAAAAAAABAAQAAAAAAAAAAAAAABAAAAAAAABAAAAAAAAAAAE",
    "D///////8PAAAAAAAEAAAAAAAAEAAAAAAAAAAAQAAAAAAAAAgAAAAAAAQAAAAAAAAQAAAAAAAAAABA////////DwAAAAAABAAAAAAAABAAAAAA",
    "AAAAAEABAAAAAAAAAAAAAAAEAAAAAAAAEAAAAAAAAAAAQP///////w8AAAAAAAQAAAAAAAAQAAAAAAAAAABAAAAAAAAACAAAAAAABAAAAAAAAB",
    "AAAAAAAAAAAED///////8PAAAAADgEAAAAAAAAEAAAAAAA/wAAQAEAAAAAAAAAAAAAKAQAAAAAAAAQAABwAACBAABA////////DwAAAAAoBAAA",
    "AAAAABAAAFAAAIEAAEAAAAAAAAAIAAAAACgEAAAAAAAAEAAAUAAAgQAAQP///////w8AAAAAKA4AAAAAAAAQAABQAACBAABAAQAAAAAAAAAAAA",
    "AoBAAAAAAAABAAAFAAAIEAAED///////8PAAAA8O/7AAAAAAAAEAAAUP//gQAAQAAAAAAAAAgAAAAQAIAAAAAAAPAfAABQAQCAAABA////////",
    "DwAAABAAgAAAAAAAEAAAAFD//4EAAEABAAAAAAAAAAAAEACA/////wcQAAAOUAAAgQAAQP///////w8AAAAQAIAAAAAABBAAAArcAwCBAABAAA",
    "AAAAAACAAAABAAgAAAAAAEEAAACgQCAIEAAED///////8PAAAA8P/L/wcAAAQQAAAKBAIAgQAAQAEAAAAAAAAAAAAAACwABAAABBAAAAoEAgCB",
    "AABA////////DwAAAAAAHgAEAAAEOMABCgQCAME/AEAAAAAAAAAIAAAAAAAKAAQAAAQQQIF7BAIAgSD8f////////w8AAAAAAB8ADgAA/O9DgU",
    "AE//9/IAQAAQAAAAAAAAAAAAAABAAEAAAEAEKBQAQCAgAg/H////////8PAAAAAAD84fsAAATwc4/g/wEC/z8AQAAAAAAAAAgAAAAAAAQhgAAA",
    "BBAQiEAAAAIBAADA////////////AQAABCGAAAAEOBD8PwAAAgEAAAAAAAAAAAAAAAABAAAEIYAAAAQQEAgAAAACAgAAAAAAAAAAAAAAAAEAAD",
    "4hgAAAvO//BwAAAAIEAAAAAAAAAAAAAAAAAQAAJRG4AACkAAAAAAAAAggAAMD///////8PAAABAAAhD6QAAKQAAAAAAAACEAAAQAAAAAAAAAgA",
    "AAEAACEAogAApAAAAAAAAAIgAABA////////DwAAAQAA4f/hAACkAAAAAAAAAkAAAEABAAAAAAAAAAABAAABAAAAAOQAAPD///8DgAAAQP////",
    "///w8AAAEAgAAAAAAABAAAEAAAAAAAAQBAAAAAAAAACAAAAQBQAAAAAAAEAADw//9/AAACAED///////8PAAABAPABAAAAAPz//wEAAEAAAAQA",
    "QAEAAAAAAAAAAP//3wAAAAAAAAAA8f//fwAACABA////////DwAAAABwAQAAAAD8AMARAAAAAAAQAEAAAAAAAAAIAAAAABABAAAAAAQBQPD//3",
    "8AACAAQP///////w8AAAAAAAH4////BwJAAAAAQAAAIABAAQAAAAAAAAAAAAAAAQgAAAAEBEDw//9/AAAgAED///////8PAAAAAAABCAAAAAQI",
    "QBAAAAAAACAAQAAAAAAAAAgAAAAAQAEIAAAABBBA8P//fwAAIABA////////DwAAAAD/AAgAAAAEIEAAAABAAAAgAEABAAAAAAAAAAAAAEEBCA",
    "AAAARAQPD//38AACAAQP///////w8AAAAAAQEoAAAABIBAEAAAAAAAIABAAAAAAAAACAAAAAABAfD///cHAEHw//8HAAAgAED///////8fAAAA",
    "QAEBKAAACAAAQgAAAAQAACAAQAEAAAAAAOD/////AAEIAAAcAABEAAAABAAAIABA////////DwAAAEAB/wsAAAgAAEgAAAAEAAAgAEAAAAAAAA",
    "AIAAAAAAEACgAACAAAcAAAAAQAACAAQP///////w8AAAAAAf8L/H////8HAOD/BwAAIABAAQAAAAAAAAAAAAABAQgEQAEAAAgAIAAAAAAgAED/",
    "//////8PAAAAAAEBCARAAQAAEAAgAAAAACAAQAAAAAAAAAgAAAD+//8fDkABAAAgACAAAAAAIABA////////DwAAAAIAAAgEQAEAAEAAIAAAAA",
    "AgAEABAAAAAAAAAAAAAoAD8PvBAQAAgAAgAAAAACAAQP///////w8AAAACgAIAAAEAAAAAASAAAAAAIABAAAAAAAAACAAAAAKAAgAAAQAAAAAC",
    "IAAAAAAgAED///////8PAAAAAoACAAABAAAAAAQgAAAAACAAQAEAAAAAAAAAAAAC4B7/AQEAAAAACCAAAAAAIABA////////DwAAAAIgEAEBAQ",
    "AAAAAQIAAAAAAgAEAAAAAAAAAIAAAAAiAQAQEBAAAAACAgAAAAACD8f////////w8AAAACIBABAQEAAAAAQCAAAAAAIAQAAQAAAAAAAAAAAMIh",
    "EAEBAQAAAACAIAAAAAAg/H////////8PAAAAQqEQAQEBAAAAAAAhAAAAACAAQAAAAAAAAAgAAABCwfcBAQEAAAAAACIAAAAAIADA////////Dw",
    "AAAEKhBAABAQAAAAAAJAAAAAAgAAAAAAAAAAAAAAAAQiEE/wEBAAAAAAA4AAAAACAAAAAAAAAAAAAAAABCIQQBAAEAAAAAAAAAAAAAIAAAAAAA",
    "AAAAAAAAAEIhBAEAAQAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAcj+E//8BAAAAAAAAAAAAACAAAAAAAAAAAAAAAAASAAQBAAAAAAAAAAAAAAAAIA",
    "AAAAAAAAAAAAAAAP6//wAAAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAA4AAAAAAAAAAAAAAA",
    "AAAAIAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAAQAAAAAAAAA",
    "AAAAAAAAAAIAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAEABAAAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAAgP//",
    "////////////////PwAAAAAAAAAAAAAAAABAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "AAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "AAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP///////z8AAAAAAAAAAAAAAAAAAA",
    "AAAAAAAAAAAQAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD9//////8/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUAAAAAAAAAAAAAAAAAAAAA",
    "AAAAAAAAAAAAAAAA/f//////PwAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP3//////z8AAAAAAA",
    "AAAAAAAAAAAAAAAAAAAAAABQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD9//////8/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAACAA",
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAA/f//////PwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP3///",
    "///z8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD9//////8/AAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "AAUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/f//////PwAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAgAAAAAAAAAAAAAAAAAAAAAA",
    "AAAAAAAP3//////z8AAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD9//////8/AAAAAAAAAAAAAAAA",
    "AAAAAAAAAAAAAAEAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/f//////PwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFAAAAAAAAAAAAAAAAAA",
    "AAAAAAAAAAAAAAAAAAAP3//////z8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD9//////8/AAAA",
    "AAAAAAAAAAAAAAAAAAAAAAAAAAUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/f//////PwAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAA",
    "AgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP3//////z8AAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD9",
    "//////8/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAPD//f//////PwAAAAAAAAAAAAAAAAAAAAAAAA",
    "AAEAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADw//3//////z8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAIAAAAAAAAAAAAAAAAAAA",
    "AAAAAAAAAAD///////8/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "AAAA==",
  ].join(""),
  // the electrons just after A and B were loaded, as base-36 cell numbers
  starts: [
    { pair: [48, 18], heads: "2oh 2ux 6wb 6wh 6wn 6wt 739 78v 791 797 79d 79j 7yq dap dmd dmj dmp dmv dn1 dn7 dnd dz4 dz5 hk1 hk7 hkd hkj hkp hkv hl1 hx1 hxd hxj hxp hxv hy1 hy7 i5s iaz ib5 ihp ihv ipg jl5 jrl mnk mnq mzl mzm pvm q76 q7i q7o q7u q80 q86 q8c q8i qdm qk8 qke qkk qkq qkw ql2 ql8", tails: "2og 6wa 6wg 6wm 6ws 78w 792 798 79e 79k 7sa dao dm8 dme dmk dmq dmw dn2 dn8 dne dso hk2 hk8 hke hkk hkq hkw hl2 hx0 hxc hxi hxo hxu hy0 hy6 ib0 ib6 ib7 ib8 ic6 ic8 ihu iim ip2 iph jl6 mnj mnp mt5 pvl q77 q7j q7p q7v q81 q87 q8d q8j qk7 qkd qkj qkp qkv ql1 ql7" },
    { pair: [55, 34], heads: "2oh 2ux 6wb 6wh 6wn 6wt 739 78v 791 797 79d 79j 7yq dap dmd dmj dmp dmv dn1 dn7 dnd dz4 dz5 hk1 hk7 hkd hkj hkp hkv hl1 hx1 hxd hxj hxp hxv hy1 hy7 iaz ib5 ihp ihv j2g j8g jlb jyv jz1 kow mnk mnq mzl mzm pvm q76 q7i q7o q7u q80 q86 q8c q8i qdm qk8 qke qkk qkq qkw ql2 ql8", tails: "2og 6wa 6wg 6wm 6ws 78w 792 798 79e 79k 7sa dao dm8 dme dmk dmq dmw dn2 dn8 dne dso hk2 hk8 hke hkk hkq hkw hl2 hx0 hxc hxi hxo hxu hy0 hy6 ib0 ib6 ib7 ib8 ihu j2f jew jlc jyw jz2 kvc mnj mnp mt5 pvl q77 q7j q7p q7v q81 q87 q8d q8j qk7 qkd qkj qkp qkv ql1 ql7" },
    { pair: [91, 35], heads: "2oh 2ux 6wb 6wh 6wn 6wt 739 78v 791 797 79d 79j 7yq dap dmd dmj dmp dmv dn1 dn7 dnd dz4 dz5 hk1 hk7 hkd hkj hkp hkv hl1 hx1 hxd hxj hxp hxv hy1 hy7 iaz ib5 ihp ihv j2g j8g jlb jyv jz1 lkf lqv lrk lx9 lxb m3i mne mnq mzl mzm mzs pvm q76 q7i q7o q7u q80 q86 q8c q8i qdm qk8 qke qkk qkq qkw ql2 ql8", tails: "2og 6wa 6wg 6wm 6ws 78w 792 798 79e 79k 7sa dao dm8 dme dmk dmq dmw dn2 dn8 dne dso hk2 hk8 hke hkk hkq hkw hl2 hx0 hxc hxi hxo hxu hy0 hy6 ib0 ib6 ib7 ib8 ihu j2f jew jlc jyw jz2 lqw ly0 m3p m9y mnb mnc mnd mnp mt5 mzr pvl q77 q7j q7p q7v q81 q87 q8d q8j qk7 qkd qkj qkp qkv ql1 ql7" },
  ] as { pair: P2; heads: string; tails: string }[],
  // A and B pass this cell, bit s of word w at phase + 54 w + 6 s (mod 108)
  read: { at: [116, 109] as P2, phase: 59 },
  // the starts above stand at this tick of the machine; a step is 1,080 ticks
  start: -60,
}
const COMPUTER_WORD = 54
const COMPUTER_SLOT = 6
const COMPUTER_RING = 108
const COMPUTER_STEP = 1080
// Fast enough to watch a step every two seconds or so.
const COMPUTER_SPEED = 7

type Computer = {
  origin: P2
  pair: number
  lap: number[]
  words: P2
  steps: P2[]
  restAt: number
  // the electrons' heads and tails, so a tick visits only the cells beside them
  heads: number[]
  tails: number[]
  scanned: number
}

const modulo = (value: number, by: number) => ((value % by) + by) % by

// Base64 to bytes by hand, so nothing is imported.
function bytesOf(text: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  const clean = text.replace(/=+$/, "")
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let bits = 0
  let count = 0
  let at = 0
  for (const character of clean) {
    bits = (bits << 6) | alphabet.indexOf(character)
    count += 6
    if (count >= 8) {
      count -= 8
      out[at++] = (bits >> count) & 255
    }
  }
  return out
}

// The machine in the middle of the board, loaded with one of its pairs.
function seedComputer(world: Wire, pair = 0): void {
  const start = COMPUTER.starts[modulo(pair, COMPUTER.starts.length)]
  if (start === undefined) return
  const [width, height] = COMPUTER.size
  const origin: P2 = [Math.max(0, Math.floor((world.w - width) / 2)), Math.max(0, Math.floor((world.h - height) / 2))]
  world.cells.fill(EMPTY)
  world.spare.fill(0)
  const bytes = bytesOf(COMPUTER.wire)
  for (let i = 0; i < width * height; i++) if (((bytes[i >> 3] ?? 0) >> (i & 7)) & 1) setWire(world, origin[0] + (i % width), origin[1] + Math.floor(i / width), WIRE)
  const place = (list: string, value: number) => {
    for (const text of list.split(" ")) {
      const i = parseInt(text, 36)
      setWire(world, origin[0] + (i % width), origin[1] + Math.floor(i / width), value)
    }
  }
  place(start.heads, HEAD)
  place(start.tails, TAIL)
  world.tick = 0
  world.speed = Math.max(world.speed, COMPUTER_SPEED)
  world.computer = { origin, pair: modulo(pair, COMPUTER.starts.length), lap: [0, 0], words: [0, 0], steps: [], restAt: -1, heads: [], tails: [], scanned: Number.NEGATIVE_INFINITY }
}

// The machine's board is large and mostly quiet wire, so a tick visits only
// the cells beside its electrons. The lists are rebuilt from the board every
// 64 ticks, and at once if they no longer match it, so a cell drawn by hand
// joins in. `spare` counts each wire cell's head neighbours and is left zero.
function computerStep(world: Wire, computer: Computer): boolean {
  const { w, h, cells } = world
  const count = world.spare
  if (world.tick - computer.scanned >= 64 || computer.heads.some(i => cells[i] !== HEAD) || computer.tails.some(i => cells[i] !== TAIL)) {
    computer.heads = []
    computer.tails = []
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] === HEAD) computer.heads.push(i)
      else if (cells[i] === TAIL) computer.tails.push(i)
    }
    computer.scanned = world.tick
  }
  const touched: number[] = []
  for (const i of computer.heads) {
    const x = i % w
    const y = (i - x) / w
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy
      if (ny < 0 || ny >= h) continue
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx
        if ((dx === 0 && dy === 0) || nx < 0 || nx >= w) continue
        const j = ny * w + nx
        if (cells[j] !== WIRE) continue
        if (count[j] === 0) touched.push(j)
        count[j] = (count[j] ?? 0) + 1
      }
    }
  }
  for (const i of computer.tails) cells[i] = WIRE
  for (const i of computer.heads) cells[i] = TAIL
  const heads: number[] = []
  for (const j of touched) {
    if ((count[j] ?? 0) <= 2) {
      cells[j] = HEAD
      heads.push(j)
    }
    count[j] = 0
  }
  const changed = computer.heads.length + computer.tails.length > 0
  computer.tails = computer.heads
  computer.heads = heads
  world.tick++
  return changed
}

// A and B pass the ring's read cell a bit every six ticks, A then B, so they
// are read off the board a lap at a time, the way the machine reads them. Two
// steps after B reaches 0 the machine is loaded with its next pair.
function readComputer(world: Wire, computer: Computer): void {
  const tick = world.tick + COMPUTER.start
  const k = modulo(tick - COMPUTER.read.phase, COMPUTER_RING)
  if (k % COMPUTER_SLOT !== 0) return
  const word = Math.floor(k / COMPUTER_WORD)
  const bit = (k % COMPUTER_WORD) / COMPUTER_SLOT
  const x = computer.origin[0] + COMPUTER.read.at[0]
  const y = computer.origin[1] + COMPUTER.read.at[1]
  if (bit < 8 && world.cells[y * world.w + x] === HEAD) computer.lap[word] = (computer.lap[word] ?? 0) | (1 << bit)
  if (k !== COMPUTER_RING - COMPUTER_SLOT) return
  computer.words = [computer.lap[0] ?? 0, computer.lap[1] ?? 0]
  computer.lap = [0, 0]
  if (tick < 0 || modulo(tick, COMPUTER_STEP) >= COMPUTER_RING) return
  computer.steps.push(computer.words)
  if (computer.words[1] === 0 && computer.restAt < 0) computer.restAt = tick
  if (computer.restAt >= 0 && tick - computer.restAt >= 2 * COMPUTER_STEP) seedComputer(world, computer.pair + 1)
}

// The panel: the pair, A and B as read off the ring, the step and the rule it took.
function computerLines(computer: Computer): Piece[][] {
  const pair = COMPUTER.starts[computer.pair]?.pair ?? [0, 0]
  const [a, b] = computer.steps[computer.steps.length - 1] ?? pair
  const before = computer.steps[computer.steps.length - 2]
  const bits = (value: number) => value.toString(2).padStart(8, "0")
  const last: Piece[] =
    before === undefined
      ? [{ text: "loaded" }]
      : before[1] === 0
        ? [{ text: "at rest: " }, { text: `gcd = ${a}`, tone: "bright" }]
        : before[0] >= before[1]
          ? [{ text: `${before[0]} - ${before[1]} = ${a}` }]
          : [{ text: `${before[0]} < ${before[1]}: swap` }]
  return [
    [{ text: "GCD computer", tone: "bright" }],
    [],
    [{ text: `gcd(${pair[0]}, ${pair[1]})`, tone: "bright" }],
    [{ text: "Euclid by subtraction" }],
    [],
    [{ text: "A " }, { text: `${a}`.padStart(3), tone: "bright" }, { text: `  ${bits(a)}` }],
    [{ text: "B " }, { text: `${b}`.padStart(3), tone: "bright" }, { text: `  ${bits(b)}` }],
    [],
    [{ text: `step ${Math.max(0, computer.steps.length - 1)}  ` }, ...last],
    [],
    [{ text: "A >= B: A := A - B" }],
    [{ text: "A < B: swap A, B" }],
    [{ text: "A, B read off the ring" }],
  ]
}

type WirePreset = { name: string; short: string; note: string; size?: P2; seed: (world: Wire) => void }

const WIRE_PRESETS: readonly WirePreset[] = [
  { name: "Clock loops", short: "loops", note: "the backdrop", seed: world => seedCircuit(world) },
  { name: "Slow loops", short: "slow", note: "three in step", seed: world => seedCircuit(world) },
  { name: "Diodes", short: "diodes", note: "one way only", seed: world => seedStarter(world) },
  { name: "XOR and OR", short: "gates", note: "switch A and B", size: [96, 48], seed: world => seedGates(world) },
  { name: "Coprime clocks", short: "clocks", note: "repeats every 630", size: [128, 64], seed: world => seedCoprime(world) },
  { name: "Counter", short: "counter", note: "4 bits, 0 to 15", size: [232, 120], seed: world => seedCounter(world) },
  { name: "NOR", short: "NOR", note: "XOR(OR, clock)", size: [130, 64], seed: world => seedNor(world) },
  { name: "NAND", short: "NAND", note: "OR of two NOTs", size: [130, 80], seed: world => seedNand(world) },
  { name: "GCD computer", short: "GCD", note: "Euclid, 7,264 cells", size: [236, 189], seed: world => seedComputer(world) },
]

function loadWirePreset(world: Wire, index: number): boolean {
  const preset = WIRE_PRESETS[index]
  if (preset === undefined) return false
  world.pick = index
  if (preset.size !== undefined && (world.w < preset.size[0] || world.h < preset.size[1])) {
    world.w = Math.max(world.w, preset.size[0])
    world.h = Math.max(world.h, preset.size[1])
    world.cells = new Uint8Array(world.w * world.h)
    world.spare = new Uint8Array(world.w * world.h)
    world.isFitted = false
    world.zoom = FIT
    world.view = [Number.NaN, Number.NaN]
  }
  world.cells.fill(EMPTY)
  world.devices = []
  world.counter = []
  world.count = 0
  world.computer = undefined
  world.tick = 0
  preset.seed(world)
  if (world.devices.length > 0) world.keys = "inputs"
  world.isRunning = true
  return true
}

// A tick of Wireworld, with the devices' ports read.
function wireTick(world: Wire): boolean {
  const changed = world.computer !== undefined ? computerStep(world, world.computer) : wireStep(world)
  if (world.computer !== undefined) readComputer(world, world.computer)
  // The count is read once a step, after the carries have rippled.
  if (world.counter.length > 0 && world.tick % COUNTER_PERIOD === 27) world.count = counterValue(world)
  for (const device of world.devices) for (const port of device.outputs) if (world.cells[port.at[1] * world.w + port.at[0]] === HEAD) port.seen = world.tick
  return changed
}

type Sand = Common & {
  kind: "sand"
  scene: string
  cells: Uint8Array
  // A fire's or smoke's ticks to live, and a grain's color, carried as it moves.
  life: Uint8Array
  tone: Uint8Array
  // The tick each cell last moved in, so nothing moves twice in one tick.
  mark: Uint8Array
  // Rows to look at this tick and the next: a row with nothing that changed
  // in or beside it last tick has nothing that can change in this one.
  awake: Uint8Array
  next: Uint8Array
  seen: Uint8Array
  queue: Int32Array
  tick: number
  material: number
  brush: number
  // The color the next sand stroke pours, for the strata of sand-painting.
  pour: number
  isStill: boolean
}

// ---------- Sand ----------

const AIR = 0
const SAND = 1
const WATER = 2
const STONE = 3
const WOOD = 4
const FIRE = 5
const SMOKE = 6
const GLASS = 7
// Wood alight: it stays put, burns down, and lights what touches it.
const EMBER = 8

const MATERIALS = [
  { key: "1", name: "sand", value: SAND },
  { key: "2", name: "water", value: WATER },
  { key: "3", name: "stone", value: STONE },
  { key: "4", name: "wood", value: WOOD },
  { key: "5", name: "fire", value: FIRE },
  { key: "6", name: "smoke", value: SMOKE },
  { key: "0", name: "erase", value: AIR },
] as const

const BRUSH_MAX = 6

function newSand(w: number, h: number, scene: string, seed: number): Sand {
  const size = w * h
  const world: Sand = {
    ...common(w, h, seed),
    kind: "sand",
    scene,
    cells: new Uint8Array(size),
    life: new Uint8Array(size),
    tone: new Uint8Array(size),
    mark: new Uint8Array(size),
    awake: new Uint8Array(h).fill(1),
    next: new Uint8Array(h),
    seen: new Uint8Array(size),
    queue: new Int32Array(size),
    tick: 0,
    material: SAND,
    brush: 1,
    pour: 0,
    isStill: false,
    isRunning: true,
  }
  seedSand(world)
  return world
}

function wakeAll(world: Sand): void {
  world.awake.fill(1)
  world.isStill = false
}

// Ticks a fire, smoke or ember has to live.
function lifespan(world: Sand, value: number): number {
  if (value !== FIRE && value !== SMOKE && value !== EMBER) return 0
  const roll = randomOf(world)()
  return value === FIRE ? 12 + Math.floor(roll * 14) : value === SMOKE ? 50 + Math.floor(roll * 60) : 60 + Math.floor(roll * 70)
}

function place(world: Sand, x: number, y: number, value: number, tone = 0): void {
  if (x < 0 || y < 0 || x >= world.w || y >= world.h) return
  const i = y * world.w + x
  world.cells[i] = value
  world.tone[i] = value === SAND ? tone : 0
  world.life[i] = lifespan(world, value)
}

function fill(world: Sand, x0: number, y0: number, x1: number, y1: number, value: number, tone = 0): void {
  for (let y = Math.max(0, y0); y <= Math.min(world.h - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(world.w - 1, x1); x++) place(world, x, y, value, tone)
}

// Columns of a material standing on what is below, `heights[x]` tall.
function heap(world: Sand, heights: readonly number[], value: number, tone = 0): void {
  heights.forEach((tall, x) => {
    let y = world.h - 1
    while (y >= 0 && world.cells[y * world.w + x] !== AIR) y--
    for (let k = 0; k < tall && y >= 0; k++, y--) place(world, x, y, value, tone)
  })
}

// A rolling line no steeper than a pixel a column, so a dune of sand on it
// stands at its angle of repose and does not slide.
function dunes(w: number, base: number, swell: number, phase: number): number[] {
  const out: number[] = []
  for (let x = 0; x < w; x++) {
    const value = base + swell * (0.6 * Math.sin((x / w) * Math.PI * 2.2 + phase) + 0.4 * Math.sin((x / w) * Math.PI * 5.1 + phase * 2))
    const before = out[x - 1]
    const target = Math.max(0, Math.round(value))
    out.push(before === undefined ? target : clamp(target, before - 1, before + 1))
  }
  return out
}

function seedSand(world: Sand): void {
  const { w, h } = world
  world.cells.fill(AIR)
  world.life.fill(0)
  world.tone.fill(0)
  world.pour = 0
  const family = sandFamily(world.scene)
  if (family === "hourglass") seedHourglass(world)
  else if (family === "elements") seedCave(world)
  else if (family === "painting") seedCase(world)
  else {
    // Anthropic's Falling Sand: stone posts with shelves at the sides, low
    // dunes between, and sand on each shelf, a little of it over the lip.
    heap(world, dunes(w, h * 0.14, h * 0.06, 0.7), SAND)
    for (const side of [-1, 1]) {
      const post = side < 0 ? Math.round(w * 0.16) : w - 1 - Math.round(w * 0.16)
      const inward = -side
      const reach = Math.max(4, Math.round(w * 0.11))
      for (let y = Math.round(h * 0.28); y < h; y++) {
        place(world, post, y, STONE)
        place(world, post + side, y, STONE)
      }
      for (const [height, length] of [[0.34, reach], [0.6, Math.round(reach * 0.75)]] as const) {
        const y = Math.round(h * height)
        for (let k = -3; k <= length; k++) place(world, post + inward * k, y, STONE)
        const tip = post + inward * length
        for (let k = 0; k < Math.min(5, length); k++) for (let up = 1; up <= 3 - Math.floor(k / 2); up++) place(world, tip - inward * k, y - up, SAND)
      }
    }
  }
  wakeAll(world)
}

// An hourglass in the middle, as tall as the board allows: two bulbs whose
// walls step in at most a pixel a row toward a neck one pixel wide (steeper
// than the angle of repose, so the upper bulb drains to the last grain),
// wooden caps and posts, and sand in the upper bulb, pouring.
function seedHourglass(world: Sand): void {
  const { w, h } = world
  const rows = Math.min(30, Math.floor((h - 6) / 2))
  const middle = Math.floor(w / 2)
  const neck = Math.floor(h / 2)
  const widest = Math.min(14, Math.floor(w / 2) - 5, Math.round(rows * 0.42))
  if (rows < 4 || widest < 2) {
    heap(world, dunes(w, h * 0.2, h * 0.05, 0.3), SAND)
    return
  }
  const halfWidth = (r: number) => {
    const fromNeck = rows - 1 - r
    const shoulder = r === 0 ? widest - 2 : r === 1 ? widest - 1 : widest
    return Math.min(widest, Math.floor(fromNeck * 0.72 + 0.3), shoulder)
  }
  const inside = new Uint8Array(w * h)
  for (let r = 0; r < rows; r++) {
    const half = halfWidth(r)
    for (let dx = -half; dx <= half; dx++) {
      inside[(neck - rows + r) * w + middle + dx] = 1
      inside[(neck + rows - r) * w + middle + dx] = 1
    }
  }
  inside[neck * w + middle] = 1
  for (let y = neck - rows; y <= neck + rows; y++) {
    for (let x = middle - widest - 1; x <= middle + widest + 1; x++) {
      if (inside[y * w + x] === 1) continue
      let isNear = false
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (inside[(y + dy) * w + x + dx] === 1) isNear = true
      if (isNear) place(world, x, y, GLASS)
    }
  }
  const capLeft = middle - widest - 3
  const capRight = middle + widest + 3
  for (const y of [neck - rows - 2, neck - rows - 1, neck + rows + 1, neck + rows + 2]) fill(world, capLeft, y, capRight, y, WOOD)
  for (let y = neck - rows; y <= neck + rows; y++) {
    place(world, capLeft + 1, y, WOOD)
    place(world, capRight - 1, y, WOOD)
  }
  // The sand rests in the upper bulb from the neck up, a little over half full.
  const bulb: number[] = []
  for (let y = neck - 1; y >= neck - rows; y--) for (let x = 0; x < w; x++) if (inside[y * w + x] === 1) bulb.push(y * w + x)
  for (const i of bulb.slice(0, Math.round(bulb.length * 0.55))) place(world, i % w, Math.floor(i / w), SAND)
}

// The cave pool of the Elements backdrop: rock under a pool with a sandy
// floor, a reed on the far bank, a brazier alight on a ledge, and rock
// overhead where the smoke gathers.
function seedCave(world: Sand): void {
  const { w, h } = world
  const left = Math.round(w * 0.3)
  const right = Math.round(w * 0.66)
  const bank = Math.round(h * 0.74)
  const bed = Math.round(h * 0.9)
  for (let x = 0; x < w; x++) {
    let top = x < left ? bank : x > right ? bank + 2 : bed
    // The pool's sides slope in, a pixel a row.
    if (x >= left && x < left + (bed - bank)) top = bank + (x - left)
    if (x <= right && x > right - (bed - bank - 2)) top = Math.min(top, bank + 2 + (right - x))
    fill(world, x, top, x, h - 1, STONE)
  }
  for (let x = left + 1; x < right; x++) {
    let y = 0
    while (y < h && world.cells[y * w + x] === AIR) y++
    if (y < h) place(world, x, y - 1, SAND)
  }
  // Water up to the lower bank, so none spills over it.
  for (let y = bank + 2; y < h; y++) for (let x = left; x <= right; x++) if (world.cells[y * w + x] === AIR) place(world, x, y, WATER)
  // Rock overhead, hanging lower in places.
  for (let x = 0; x < w; x++) fill(world, x, 0, x, Math.round(1 + 1.5 * (1 + Math.sin(x * 0.45)) + (x % 9 === 0 ? 2 : 0)), STONE)
  // The reed on the far bank.
  const reed = Math.min(w - 4, right + Math.round(w * 0.12))
  const reedTop = Math.round(h * 0.38)
  for (let y = reedTop; y < bank + 2; y++) place(world, reed, y, WOOD)
  for (let k = 1; k <= 4; k++) {
    place(world, reed - k, reedTop + 4 + k, WOOD)
    place(world, reed + k, reedTop + 9 + k, WOOD)
  }
  // The brazier: a stone cup of wood on a ledge, one coal of it alight.
  const ledge = Math.round(h * 0.46)
  const cup = Math.round(w * 0.12)
  fill(world, 0, ledge, cup + 4, ledge + 1, STONE)
  fill(world, cup - 2, ledge - 3, cup - 2, ledge - 1, STONE)
  fill(world, cup + 3, ledge - 3, cup + 3, ledge - 1, STONE)
  fill(world, cup - 1, ledge - 2, cup + 2, ledge - 1, WOOD)
  place(world, cup, ledge - 2, EMBER)
}

// The glass case of Sand painting on a wooden plank, with strata of colored
// sand already poured; each new stroke of sand pours the next color.
function seedCase(world: Sand): void {
  const { w, h } = world
  const inner = Math.min(46, w - 10)
  const left = Math.floor((w - inner) / 2) - 1
  const right = left + inner + 1
  const top = Math.round(h * 0.12)
  const floor = h - 3
  fill(world, left - 2, floor + 1, right + 2, h - 1, WOOD)
  fill(world, left, floor, right, floor, GLASS)
  fill(world, left, top, left, floor, GLASS)
  fill(world, right, top, right, floor, GLASS)
  const colors = SAND_LOOKS.painting?.light.sands.length ?? 1
  const layers = 5
  for (let k = 0; k < layers; k++) {
    const thick = dunes(inner, (h - top) * 0.07, (h - top) * 0.03, k * 1.7 + 0.4)
    const heights = Array.from({ length: w }, (_, x) => (x > left && x < right ? (thick[x - left - 1] ?? 0) : 0))
    heap(world, heights, SAND, k % colors)
  }
  world.pour = layers % colors
}

// The code of each pixel's ink: fire burns bright while young.
function sandCode(world: Sand, i: number): number {
  const value = world.cells[i] ?? AIR
  if (value === AIR) return 0
  if (value === SAND) return SAND_CODE.sand + (world.tone[i] ?? 0)
  if (value === WATER) return SAND_CODE.water
  if (value === STONE) return SAND_CODE.stone
  if (value === WOOD) return SAND_CODE.wood
  if (value === FIRE) return (world.life[i] ?? 0) > 7 ? SAND_CODE.flame : SAND_CODE.fire
  if (value === EMBER) return SAND_CODE.ember
  if (value === SMOKE) return SAND_CODE.smoke
  return SAND_CODE.glass
}

const isGas = (value: number) => value === AIR || value === SMOKE || value === FIRE

// One tick of the sand world. Rows go from the bottom up, each scanned the
// way that alternates by tick, so piles grow evenly on both sides. Answers
// whether anything changed; when nothing did, the world is still and its
// clock stops until the next stroke.
function sandTick(world: Sand): boolean {
  const { w, h, cells, life, tone, mark } = world
  const awake = world.awake
  const next = world.next
  const rnd = randomOf(world)
  world.tick++
  const now = (world.tick % 250) + 1
  next.fill(0)
  let changed = false
  const wake = (i: number) => {
    const y = (i - (i % w)) / w
    if (y > 0) next[y - 1] = 1
    next[y] = 1
    if (y < h - 1) next[y + 1] = 1
  }
  const swap = (i: number, j: number) => {
    const value = cells[i] ?? AIR
    const lives = life[i] ?? 0
    const shade = tone[i] ?? 0
    cells[i] = cells[j] ?? AIR
    life[i] = life[j] ?? 0
    tone[i] = tone[j] ?? 0
    cells[j] = value
    life[j] = lives
    tone[j] = shade
    mark[j] = now
    mark[i] = now
    wake(i)
    wake(j)
    changed = true
  }
  const become = (i: number, value: number) => {
    place(world, i % w, (i - (i % w)) / w, value)
    mark[i] = now
    wake(i)
    changed = true
  }
  for (let y = h - 1; y >= 0; y--) {
    if (awake[y] !== 1) continue
    const backward = ((world.tick + y) & 1) === 1
    for (let k = 0; k < w; k++) {
      const x = backward ? w - 1 - k : k
      const i = y * w + x
      const value = cells[i] ?? AIR
      if (value === AIR || value === STONE || value === WOOD || value === GLASS || mark[i] === now) continue
      const below = i + w
      const hasBelow = y + 1 < h
      const side = rnd() < 0.5 ? -1 : 1
      if (value === SAND) {
        if (!hasBelow) continue
        const under = cells[below] ?? AIR
        if (isGas(under) || (under === WATER && rnd() < 0.6)) {
          swap(i, below)
          continue
        }
        // Down and aside, at the angle of repose, if both cells it passes are open.
        for (const d of [side, -side]) {
          const nx = x + d
          if (nx < 0 || nx >= w) continue
          const beside = cells[i + d] ?? AIR
          const diagonal = cells[below + d] ?? AIR
          if ((isGas(beside) || beside === WATER) && (isGas(diagonal) || diagonal === WATER)) {
            swap(i, below + d)
            break
          }
        }
      } else if (value === WATER) {
        if (!hasBelow) continue
        if (isGas(cells[below] ?? AIR)) {
          swap(i, below)
          continue
        }
        let moved = false
        for (const d of [side, -side]) {
          const nx = x + d
          if (nx < 0 || nx >= w) continue
          if (isGas(cells[i + d] ?? AIR) && isGas(cells[below + d] ?? AIR)) {
            swap(i, below + d)
            moved = true
            break
          }
        }
        if (moved) continue
        // Along the row toward the nearest place it can fall from, so water
        // spreads until it is level and then rests.
        let toward = 0
        let nearest = Infinity
        for (const d of [side, -side]) {
          for (let reach = 1; reach < nearest; reach++) {
            const nx = x + d * reach
            if (nx < 0 || nx >= w) break
            const along = cells[i + d * reach] ?? AIR
            if (along !== AIR && along !== SMOKE) break
            if (isGas(cells[below + d * reach] ?? AIR)) {
              nearest = reach
              toward = d
              break
            }
          }
        }
        if (toward !== 0) swap(i, i + toward)
      } else if (value === FIRE || value === EMBER) {
        let isDoused = false
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx
            const ny = y + dy
            if ((dx === 0 && dy === 0) || nx < 0 || ny < 0 || nx >= w || ny >= h) continue
            const j = ny * w + nx
            const near = cells[j] ?? AIR
            if (near === WATER) isDoused = true
            else if (near === WOOD && rnd() < (value === FIRE ? 0.08 : 0.025)) become(j, EMBER)
          }
        }
        // Water puts a fire out in a puff of steam, and an ember back to wood.
        if (isDoused) {
          become(i, value === FIRE ? SMOKE : WOOD)
          continue
        }
        const left = (life[i] ?? 0) - 1
        if (left <= 0) {
          become(i, rnd() < (value === FIRE ? 0.3 : 0.6) ? SMOKE : AIR)
          continue
        }
        life[i] = left
        wake(i)
        changed = true
        const nx = x + Math.floor(rnd() * 3) - 1
        const j = i - w + nx - x
        if (y === 0 || nx < 0 || nx >= w || cells[j] !== AIR) continue
        if (value === EMBER) {
          // Flames lick up from it.
          if (rnd() < 0.3) {
            place(world, nx, y - 1, FIRE)
            life[j] = 5 + Math.floor(rnd() * 8)
            mark[j] = now
          }
        } else if (rnd() < 0.7) {
          // A flame rises and flickers.
          swap(i, j)
        }
      } else if (value === SMOKE) {
        // It thins as it rises, and fast once it reaches the top.
        const left = (life[i] ?? 0) - (y === 0 ? 4 : 1)
        if (left <= 0) {
          become(i, AIR)
          continue
        }
        life[i] = left
        wake(i)
        changed = true
        if (y === 0 || rnd() > 0.85) continue
        if (cells[i - w] === AIR) {
          swap(i, i - w)
          continue
        }
        let moved = false
        for (const d of [side, -side]) {
          const nx = x + d
          if (nx >= 0 && nx < w && cells[i - w + d] === AIR) {
            swap(i, i - w + d)
            moved = true
            break
          }
        }
        if (!moved && x + side >= 0 && x + side < w && cells[i + side] === AIR && rnd() < 0.5) swap(i, i + side)
      }
    }
  }
  // Water finds its level through gaps too, every other tick, and on every
  // tick that would otherwise be the last, so nothing stops unlevel.
  if ((world.tick % 2 === 0 || !changed) && level(world, wake)) changed = true
  world.awake = next
  world.next = awake
  world.isStill = !changed
  return changed
}

// Each body of water (cells joined side to side) moves its highest drop to
// the lowest open cell beside it that is lower and has something under it to
// rest on. Spreading along rows cannot carry water up the far side of a
// U-bend, and leaves the last drops of a layer crossing the whole surface to
// find a gap; this fills them. Every move takes water down, so it ends.
function level(world: Sand, wake: (i: number) => void): boolean {
  const { w, h, cells, seen, queue } = world
  const size = w * h
  seen.fill(0)
  let moved = false
  for (let start = 0; start < size; start++) {
    if (cells[start] !== WATER || seen[start] === 1) continue
    let head = 0
    let tail = 0
    queue[tail++] = start
    seen[start] = 1
    // The smallest index is the highest row's first cell, the largest the lowest's last.
    let top = start
    let low = -1
    const look = (j: number) => {
      const value = cells[j]
      if (value === WATER) {
        if (seen[j] !== 1) {
          seen[j] = 1
          queue[tail++] = j
        }
      } else if (value === AIR && j > low) {
        const under = j + w
        if (under >= size || !isGas(cells[under] ?? AIR)) low = j
      }
    }
    while (head < tail) {
      const i = queue[head++] ?? 0
      const x = i % w
      if (i < top) top = i
      if (x > 0) look(i - 1)
      if (x < w - 1) look(i + 1)
      if (i >= w) look(i - w)
      if (i + w < size) look(i + w)
    }
    if (low >= 0 && Math.floor(low / w) > Math.floor(top / w)) {
      cells[low] = WATER
      cells[top] = AIR
      wake(low)
      wake(top)
      moved = true
    }
  }
  return moved
}

// A dab of the brush, a disc `brush` pixels out each way: solids and the
// eraser take any cell; sand, water and smoke only open ones; fire lights wood.
function dab(world: Sand, cx: number, cy: number, material: number): void {
  const r = world.brush
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > r * r + r) continue
      const x = cx + dx
      const y = cy + dy
      if (x < 0 || y < 0 || x >= world.w || y >= world.h) continue
      const here = world.cells[y * world.w + x] ?? AIR
      if (material === AIR || material === STONE || material === WOOD) place(world, x, y, material)
      else if (material === FIRE) {
        if (here === WOOD) place(world, x, y, EMBER)
        else if (isGas(here)) place(world, x, y, FIRE)
      } else if (isGas(here)) place(world, x, y, material, world.pour)
      if (y > 0) world.awake[y - 1] = 1
      world.awake[y] = 1
      if (y < world.h - 1) world.awake[y + 1] = 1
    }
  }
  world.isStill = false
}

// Turns the world end over end, as the hourglass is turned.
function flip(world: Sand): void {
  const { w, h } = world
  for (const layer of [world.cells, world.life, world.tone]) {
    for (let y = 0; y < Math.floor(h / 2); y++) {
      const top = layer.slice(y * w, y * w + w)
      layer.copyWithin(y * w, (h - 1 - y) * w, (h - y) * w)
      layer.set(top, (h - 1 - y) * w)
    }
  }
  wakeAll(world)
}

function sandKey(world: Sand, key: string): boolean {
  const material = MATERIALS.findIndex(each => each.key === key)
  if (material >= 0) {
    world.material = MATERIALS[material]?.value ?? SAND
    return true
  }
  if (key === "[" || key === "]") {
    const was = world.brush
    world.brush = clamp(world.brush + (key === "]" ? 1 : -1), 0, BRUSH_MAX)
    return world.brush !== was
  }
  if (key === "f") {
    flip(world)
    return true
  }
  if (key === "c") {
    world.cells.fill(AIR)
    world.life.fill(0)
    world.tone.fill(0)
    world.isStill = true
    return true
  }
  if (key === "r") {
    seedSand(world)
    return true
  }
  return false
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


// The desktop's drawing as cells, for the Boxes below: what each cell shows,
// its ink and its ground, as the other games' canvases have them.
type Canvas = { w: number; h: number; ch: string[]; fg: string[]; bg: string[]; bold: boolean[] }

function canvas(w: number, h: number, bg: string): Canvas {
  const size = w * h
  return { w, h, ch: new Array<string>(size).fill(" "), fg: new Array<string>(size).fill(""), bg: new Array<string>(size).fill(bg), bold: new Array<boolean>(size).fill(false) }
}

// A top or hint row's pieces written into row y, as chromeRow lays them out.
function writePieces(c: Canvas, y: number, pieces: readonly Piece[], chrome: Chrome, zones?: Instance["zones"]): void {
  let x = 0
  for (const piece of pieces) {
    if (x >= c.w) break
    const text = piece.text.slice(0, c.w - x)
    if (text === "") continue
    const tone = piece.tone ?? "ink"
    const color = tone === "on" ? chrome.ground : tone === "bright" ? chrome.bright : tone === "mark" ? chrome.mark : chrome.ink
    const back = tone === "on" ? chrome.bright : chrome.ground
    for (let k = 0; k < text.length; k++) {
      const i = y * c.w + x + k
      c.ch[i] = text[k] ?? " "
      c.fg[i] = color
      c.bg[i] = back
      c.bold[i] = tone === "bright" || tone === "on"
    }
    if (piece.pick !== undefined && zones) zones.push({ from: x, to: x + text.length, pick: piece.pick })
    x += text.length
  }
}

// The top row's pieces: the status on the left, the keys that fit on the right.
function topPieces(left: readonly (readonly Piece[])[], right: readonly (readonly Piece[])[], width: number): Piece[] {
  const status = fitting(left, width)
  const room = width - widthOf(status) - 2
  const keys = right.find(choice => widthOf(choice) <= room) ?? []
  const pad = Math.max(0, width - widthOf(status) - widthOf(keys))
  return [...status, { text: " ".repeat(pad) }, ...keys]
}

// A piece of the top or hint row: its text, how it stands out, and the pick
// a click on it makes.
type Piece = { text: string; tone?: "ink" | "bright" | "mark" | "on"; pick?: number }

const widthOf = (pieces: readonly Piece[]) => pieces.reduce((sum, piece) => sum + piece.text.length, 0)

// The first choice that fits, from the longest down.
function fitting(choices: readonly (readonly Piece[])[], width: number): readonly Piece[] {
  return choices.find(choice => widthOf(choice) <= width) ?? choices[choices.length - 1] ?? []
}

// ---------- The instance ----------

type World = Life | Rule | Wire | Sand | Brain | Ant | Reaction

type Instance = {
  game: Variant
  scene: string
  ask: number
  dark: boolean
  columns: number
  rows: number
  world: World
  // Each view pixel's ink code this frame.
  frame: Uint8Array
  // How far inks are merged to keep the sand's drawing small: 0 none, 1 one
  // sand colour and one fire, 2 a few inks in all.
  coarse: number
  // Where the hint row's picks and the board's labels are, for a click on one.
  zones: { from: number; to: number; pick: number }[]
  labels: { x: number; y: number; to: number; input: number; device: number }[]
  clock: { ms: number; stop: () => void } | undefined
}

// Which worlds zoom; sand and the reaction keep one cell a pixel.
const zooms = (world: World) => world.kind !== "sand" && world.kind !== "reaction"
const cellsPerPixel = (world: World) => ZOOMS[clamp(world.zoom, 0, ZOOMS.length - 1)] ?? 1

// The board's pixels: the pane less the top and hint rows; the panel covers
// the right of it when shown.
const pixelsOf = (inst: Instance): P2 => [Math.max(1, inst.columns), Math.max(2, (inst.rows - 2) * 2)]

function hasPanel(inst: Instance): boolean {
  return inst.columns >= PANEL_FROM && inst.rows >= 12 && panelLines(inst).length > 0
}

const openWidth = (inst: Instance) => pixelsOf(inst)[0] - (hasPanel(inst) ? PANEL : 0)

// The smallest zoom, of those that shrink or keep cells, that shows all the board.
function fitZoom(world: World, width: number, height: number): number {
  for (let z = 0; z < ZOOMS.length; z++) {
    const c = ZOOMS[z] ?? 1
    if (Math.ceil(world.w / c) <= width && Math.ceil(world.h / c) <= height) return z
  }
  return ZOOMS.length - 1
}

// Keeps the view on the board: a board smaller than the view sits in its
// middle; a bigger one is clamped to its edges. A view not yet placed is
// centred on the board.
function clampView(inst: Instance): void {
  const { world } = inst
  const [, height] = pixelsOf(inst)
  const width = openWidth(inst)
  if (world.zoom === FIT || !zooms(world)) world.zoom = zooms(world) ? fitZoom(world, width, height) : ONE
  const c = cellsPerPixel(world)
  const across = width * c
  const down = height * c
  const place = (at: number, size: number, room: number) => {
    if (size <= room) return -Math.floor((room - size) / 2)
    if (Number.isNaN(at)) return Math.floor((size - room) / 2)
    return clamp(Math.round(at), 0, size - room)
  }
  // At sixteen cells a pixel, blocks start on whole blocks, so a still board
  // does not shimmer as it pans.
  const snap = (value: number) => (c > 1 && value > 0 ? Math.floor(value / c) * c : value)
  world.view = [snap(place(world.view[0], world.w, Math.floor(across))), snap(place(world.view[1], world.h, Math.floor(down)))]
}

// A board cell to the view pixel it is drawn at.
function pixelOf(world: World, x: number, y: number): P2 {
  const c = cellsPerPixel(world)
  return [Math.floor((x - world.view[0]) / c), Math.floor((y - world.view[1]) / c)]
}

// A view pixel to the board cell under it (its block's top left when zoomed out).
function cellOf(world: World, px: number, py: number): P2 {
  const c = cellsPerPixel(world)
  return [world.view[0] + Math.floor(px * c), world.view[1] + Math.floor(py * c)]
}

// Zooms one step, keeping the cell at the pixel (or the view's middle) in place.
function zoomBy(inst: Instance, step: number, around?: P2): boolean {
  const { world } = inst
  if (!zooms(world)) return false
  const [, height] = pixelsOf(inst)
  const width = openWidth(inst)
  const next = clamp(world.zoom + step, 0, ZOOMS.length - 1)
  if (next === world.zoom) return false
  const [px, py] = around ?? [Math.floor(width / 2), Math.floor(height / 2)]
  const [cx, cy] = cellOf(world, px, py)
  world.zoom = next
  const c = cellsPerPixel(world)
  world.view = [cx - px * c, cy - py * c]
  clampView(inst)
  return true
}

// ---------- Looks for the new worlds ----------

const mix = (from: string, to: string, share: number) => {
  const part = (at: number) => Math.round(shade(from, at) + (shade(to, at) - shade(from, at)) * share)
  return `#${[1, 3, 5].map(at => part(at).toString(16).padStart(2, "0")).join("")}`
}

// Life's inks: ground, live, cursor, cursor on live, three shades of a
// zoomed-out block, and past the board's edge.
const LIFE_CODE = { live: 1, cursor: 2, cursorLive: 3, faint: 4, half: 5, dense: 6, outside: 7 }

function withShades(look: Look, ink: string): Look {
  const ground = look.colors[0] ?? "#000000"
  const colors = [...look.colors.slice(0, 4)]
  while (colors.length < 4) colors.push(ink)
  colors.push(mix(ground, ink, 0.35), mix(ground, ink, 0.6), mix(ground, ink, 0.82), look.chrome.ground)
  return { ...look, colors }
}

// Brian's Brain in the night's colours: firing white-blue, tired violet.
function brainLook(dark: boolean): Look {
  return dark
    ? { key: "brain-dark", colors: ["#0d0f1a", "#9ad7ff", "#6b4fd8", "#ffb454", "#1a1d2e"], chrome: { ground: "#151827", ink: "#7f86b0", bright: "#9ad7ff", mark: "#ffb454" } }
    : { key: "brain-light", colors: ["#f4f2ec", "#1f5fbf", "#9c88e6", "#d9512f", "#e6e1d6"], chrome: { ground: "#e6e1d6", ink: "#5b6276", bright: "#1f5fbf", mark: "#d9512f" } }
}

// The ant's colours along a warm ramp, the ant itself bright.
function antLook(dark: boolean, colours: number): Look {
  const ground = dark ? "#10110f" : "#f5f1e6"
  const far = dark ? "#f0a948" : "#7a3b18"
  const near = dark ? "#3f6f5a" : "#c9b48a"
  const colors = [ground]
  for (let k = 1; k < colours; k++) colors.push(mix(near, far, colours <= 2 ? 1 : (k - 1) / (colours - 2)))
  colors.push(dark ? "#ff5d73" : "#d0263f", dark ? "#ffffff" : "#1b1b1b", dark ? "#1a1b18" : "#e8e2d2")
  return { key: `ant-${dark ? "dark" : "light"}-${colours}`, colors, chrome: { ground: dark ? "#1a1b18" : "#e8e2d2", ink: dark ? "#8d8f80" : "#6a6152", bright: dark ? "#f0a948" : "#7a3b18", mark: dark ? "#ff5d73" : "#d0263f" } }
}

// The reaction in five steps from the ground to the ink.
function reactionLook(dark: boolean): Look {
  const ground = dark ? "#0b1014" : "#f3efe6"
  const ink = dark ? "#62d2c4" : "#1d5f74"
  const colors = [ground, mix(ground, ink, 0.25), mix(ground, ink, 0.45), mix(ground, ink, 0.65), mix(ground, ink, 0.85), ink, dark ? "#ffb454" : "#d9512f", dark ? "#151b20" : "#e5dfd2"]
  return { key: `reaction-${dark ? "dark" : "light"}`, colors, chrome: { ground: dark ? "#151b20" : "#e5dfd2", ink: dark ? "#7d9399" : "#5d6a6e", bright: ink, mark: dark ? "#ffb454" : "#d9512f" } }
}

function lookOf(inst: Instance): Look {
  const { world, dark } = inst
  if (world.kind === "life") {
    const look = lifeLook(dark)
    return withShades(look, look.colors[1] ?? "#3fcf86")
  }
  if (world.kind === "rule") {
    const look = ruleLook(dark)
    return withShades(look, look.colors[1] ?? "#2f9e68")
  }
  if (world.kind === "wire") {
    const look = wireLook(dark)
    return { ...look, colors: [...look.colors, look.chrome.ground] }
  }
  if (world.kind === "brain") return brainLook(dark)
  if (world.kind === "ant") return antLook(dark, world.rule.length)
  if (world.kind === "reaction") return reactionLook(dark)
  return sandLook(world.scene, dark)
}

// ---------- Each pixel's ink ----------

// The highest-ranked state in a block of a byte grid, for Wireworld and the
// Brain: an electron or a spark shows however far out the view is.
function blockMost(cells: Uint8Array, w: number, h: number, x0: number, y0: number, c: number, rank: readonly number[]): number {
  let best = 0
  let bestRank = 0
  for (let y = Math.max(0, y0); y < Math.min(h, y0 + c); y++) {
    const o = y * w
    for (let x = Math.max(0, x0); x < Math.min(w, x0 + c); x++) {
      const state = cells[o + x]!
      const r = rank[state] ?? 0
      if (r > bestRank) {
        bestRank = r
        best = state
      }
    }
  }
  return best
}

// The share of live cells in a block as an ink: none, faint, half, dense or full.
const densityCode = (count: number, area: number) => (count === 0 ? 0 : count * 2 >= area ? LIFE_CODE.live : count * 5 >= area ? LIFE_CODE.dense : count * 16 >= area ? LIFE_CODE.half : LIFE_CODE.faint)

function compose(inst: Instance): void {
  const { world } = inst
  const [width, height] = pixelsOf(inst)
  if (inst.frame.length !== width * height) inst.frame = new Uint8Array(width * height)
  const frame = inst.frame
  const c = cellsPerPixel(world)
  const [vx, vy] = world.view
  const isOutside = (x: number, y: number) => x < 0 || y < 0 || x >= world.w || y >= world.h
  const outside = world.kind === "life" || world.kind === "rule" ? LIFE_CODE.outside : world.kind === "wire" ? WIRE_CURSOR + 1 : world.kind === "brain" ? 4 : world.kind === "ant" ? world.rule.length + 2 : 7
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const i = py * width + px
      const x = vx + Math.floor(px * c)
      const y = vy + Math.floor(py * c)
      const size = Math.max(1, Math.round(c))
      if (c <= 1 ? isOutside(x, y) : x + size <= 0 || y + size <= 0 || x >= world.w || y >= world.h) {
        frame[i] = outside
        continue
      }
      if (world.kind === "life") {
        if (c <= 1) frame[i] = cellAt(world.plane, x, y)
        else {
          let count = 0
          for (let k = 0; k < size; k++) count += countRow(world.plane, y + k, x, size)
          frame[i] = densityCode(count, size * size)
        }
      } else if (world.kind === "rule") {
        if (c <= 1) frame[i] = world.cells[y * world.w + x] ?? 0
        else {
          let count = 0
          for (let k = 0; k < size && y + k < world.h; k++) for (let j = 0; j < size && x + j < world.w; j++) count += world.cells[(y + k) * world.w + x + j] ?? 0
          frame[i] = densityCode(count, size * size)
        }
      } else if (world.kind === "wire") frame[i] = c <= 1 ? (world.cells[y * world.w + x] ?? 0) : blockMost(world.cells, world.w, world.h, x, y, size, [0, 3, 2, 1])
      else if (world.kind === "brain") frame[i] = c <= 1 ? (world.cells[y * world.w + x] ?? 0) : blockMost(world.cells, world.w, world.h, x, y, size, [0, 2, 1])
      else if (world.kind === "ant") frame[i] = world.cells[Math.min(world.h - 1, y + (size >> 1)) * world.w + Math.min(world.w - 1, x + (size >> 1))] ?? 0
      else if (world.kind === "reaction") {
        const v = world.v[y * world.w + x] ?? 0
        frame[i] = v < 0.06 ? 0 : v < 0.12 ? 1 : v < 0.18 ? 2 : v < 0.24 ? 3 : v < 0.3 ? 4 : 5
      } else frame[i] = sandCode(world, y * world.w + x)
    }
  }
  if (world.kind === "sand" && inst.coarse > 0) for (let i = 0; i < frame.length; i++) frame[i] = coarsen(world, frame[i] ?? 0, inst.coarse)
  // The ants, then the cursor, over the cells.
  const mark = (x: number, y: number, code: (under: number) => number) => {
    const [px, py] = pixelOf(world, x, y)
    const k = c < 1 ? Math.round(1 / c) : 1
    for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) {
      const qx = px + dx
      const qy = py + dy
      if (qx >= 0 && qy >= 0 && qx < width && qy < height) frame[qy * width + qx] = code(frame[qy * width + qx] ?? 0)
    }
  }
  if (world.kind === "ant") for (const ant of world.ants) mark(ant.x, ant.y, () => world.rule.length)
  if (world.isCursorShown && !(world.kind === "sand" && inst.coarse >= 2)) {
    const [x, y] = world.cursor
    if (!isOutside(x, y)) {
      const code = (under: number) =>
        world.kind === "sand" ? SAND_CODE.cursor : world.kind === "wire" ? WIRE_CURSOR : world.kind === "brain" ? 3 : world.kind === "ant" ? world.rule.length + 1 : world.kind === "reaction" ? 6 : under === LIFE_CODE.live ? LIFE_CODE.cursorLive : LIFE_CODE.cursor
      mark(x, y, code)
    }
  }
}

// A code with inks merged, for a sand drawing near the tree's size.
function coarsen(world: World, code: number, coarse: number): number {
  if (world.kind !== "sand") return code
  if (code >= SAND_CODE.sand) return SAND_CODE.sand
  if (code === SAND_CODE.flame || code === SAND_CODE.ember) return coarse >= 2 ? SAND_CODE.wood : SAND_CODE.fire
  if (coarse < 2) return code
  if (code === SAND_CODE.glass) return SAND_CODE.stone
  if (code === SAND_CODE.fire) return SAND_CODE.wood
  return code === SAND_CODE.smoke ? 0 : code
}

// ---------- The pane as cells ----------

function paneCanvas(inst: Instance, look: Look): Canvas {
  const { columns, rows, world } = inst
  const ground = look.colors[0] ?? look.chrome.ground
  const c = canvas(Math.max(1, columns), Math.max(1, rows), look.chrome.ground)
  inst.zones = []
  inst.labels = []
  if (columns < MIN_COLUMNS || rows < MIN_ROWS) {
    smallNote("Make the pane a little bigger to play.", c.w, c.h).forEach((line, y) => writePieces(c, y, [{ text: line }], look.chrome))
    return c
  }
  clampView(inst)
  compose(inst)
  const [width] = pixelsOf(inst)
  for (let row = 0; row < rows - 2; row++) {
    for (let x = 0; x < columns; x++) {
      const a = look.colors[inst.frame[2 * row * width + x] ?? 0] ?? ground
      const b = look.colors[inst.frame[(2 * row + 1) * width + x] ?? 0] ?? ground
      const i = (row + 1) * c.w + x
      c.ch[i] = a === b ? " " : "▀"
      c.fg[i] = a === b ? "" : a
      c.bg[i] = b
    }
  }
  writeLabels(inst, c, look)
  const top = topOf(inst)
  writePieces(c, 0, topPieces(top.left, top.right, columns), look.chrome)
  if (hasPanel(inst)) writePanel(inst, c, look)
  writePieces(c, rows - 1, fitting(hintOf(inst), columns), look.chrome, inst.zones)
  return c
}

// The circuits' inputs and outputs, named on the board where they are, lit
// while they carry gliders.
function writeLabels(inst: Instance, c: Canvas, look: Look): void {
  const { world } = inst
  if (world.kind !== "life" && world.kind !== "wire") return
  const devices = world.kind === "life" ? world.devices : world.devices
  const room = openWidth(inst)
  devices.forEach((device, d) => {
    const put = (text: string, x: number, y: number, isLit: boolean, input: number) => {
      const [px, py] = pixelOf(world, x, y)
      const row = 1 + Math.floor(py / 2)
      const from = clamp(px - Math.floor(text.length / 2), 0, Math.max(0, room - text.length))
      if (row < 1 || row > inst.rows - 2 || px < 0 || px >= room) return
      for (let k = 0; k < text.length && from + k < room; k++) {
        const i = row * c.w + from + k
        c.ch[i] = text[k] ?? " "
        c.fg[i] = isLit ? look.chrome.ground : look.chrome.bright
        c.bg[i] = isLit ? look.chrome.mark : look.chrome.ground
        c.bold[i] = true
      }
      if (input >= 0) inst.labels.push({ x: from, to: from + text.length, y: row, input, device: d })
    }
    const generation = world.kind === "life" ? world.generation : world.tick
    device.inputs.forEach((input, k) => put(`${input.label} ${input.value}`, input.key[0], input.key[1], input.value === 1, k))
    for (const port of device.outputs) {
      const value = world.kind === "life" ? portValue(port, generation) : wirePortValue(port, generation)
      put(`${port.label} ${value}`, port.at[0], port.at[1], value === 1, -1)
    }
  })
  if (world.kind === "wire") {
    // The counter's bits, named at the top left of each loop, lit while set.
    world.counter.forEach((cells, k) => {
      const corner = cells[3]
      if (corner === undefined) return
      const isSet = ((world.count >> k) & 1) === 1
      const [px, py] = pixelOf(world, corner[0], corner[1])
      const row = 1 + Math.floor(py / 2)
      const text = `bit ${k} ${isSet ? 1 : 0}`
      if (row < 1 || row > inst.rows - 2 || px < 0 || px + text.length >= room) return
      for (let j = 0; j < text.length; j++) {
        const i = row * c.w + px + j
        c.ch[i] = text[j] ?? " "
        c.fg[i] = isSet ? look.chrome.ground : look.chrome.bright
        c.bg[i] = isSet ? look.chrome.mark : look.chrome.ground
        c.bold[i] = true
      }
    })
  }
}

// ---------- The panel ----------

function presetLines(title: string, items: readonly { name: string; note: string }[], current: number, width: number): Piece[][] {
  const lines: Piece[][] = [[{ text: title, tone: "bright" }], []]
  items.forEach((item, k) => {
    const number = k < 9 ? `${k + 1}` : k === 9 ? "0" : " "
    const name = item.name.slice(0, width - 3)
    const room = width - 3 - name.length
    const note = item.note.length + 1 <= room ? ` ${item.note}` : ""
    lines.push([{ text: number, tone: k === current ? "on" : "mark" }, { text: ` ${name}`, tone: k === current ? "bright" : "ink" }, { text: note }])
  })
  return lines
}

function deviceLines(device: Device, generation: number, readOut: (port: DeviceOutput) => number, width: number): Piece[][] {
  const lines: Piece[][] = [[{ text: device.name, tone: "bright" }], []]
  const values = device.inputs.map(input => input.value)
  const want = device.table(values)
  // Two inputs and three outputs a line, so a 2-bit circuit's fit the panel.
  for (let k = 0; k < device.inputs.length; k += 2) {
    const pair = device.inputs.slice(k, k + 2)
    lines.push([{ text: k === 0 ? "in   " : "     " }, ...pair.flatMap((input, j): Piece[] => [{ text: `${k + j + 1} `, tone: "mark" }, { text: `${input.label}=` }, { text: `${input.value}  `, tone: input.value ? "bright" : "ink" }])])
  }
  const outs = device.outputs.map(port => ({ label: port.label, value: readOut(port), want: want[port.label] ?? 0 }))
  for (let k = 0; k < outs.length; k += 3) {
    lines.push([{ text: k === 0 ? "out  " : "     " }, ...outs.slice(k, k + 3).flatMap((out): Piece[] => [{ text: `${out.label}=` }, { text: `${out.value}  `, tone: out.value ? "bright" : "ink" }])])
  }
  const isRight = outs.every(out => out.value === out.want)
  lines.push([{ text: isRight ? "     matches the table" : "     settling", tone: isRight ? "bright" : "ink" }], [])
  if (device.kind === "gate") {
    const names = device.inputs.map(input => input.label)
    const outNames = Object.keys(want)
    lines.push([{ text: `${names.join(" ")} | ${outNames.join(" ")}` }])
    for (let n = 0; n < 1 << names.length; n++) {
      const row = names.map((_, k) => (n >> k) & 1)
      const result = device.table(row)
      const isNow = row.every((value, k) => value === values[k])
      lines.push([{ text: `${row.map((value, k) => `${value}`.padEnd((names[k] ?? "").length)).join(" ")} | ${outNames.map(name => `${result[name] ?? 0}`.padEnd(name.length)).join(" ")}`, tone: isNow ? "on" : "ink" }])
    }
  } else if (device.kind === "mux") {
    // The select bits as a number, and the data input they pass through.
    const select = (values[4] ?? 0) + 2 * (values[5] ?? 0)
    lines.push([{ text: `S = ${select}: Y = D${select} = ${values[select] ?? 0}`, tone: "bright" }])
    for (let k = 0; k < 4; k++) lines.push([{ text: ` D${k} ${values[k] ?? 0}`, tone: k === select ? "on" : "ink" }])
  } else {
    // A and B as numbers, the table as a grid of what the circuit makes of them.
    const a = (values[0] ?? 0) + 2 * (values[1] ?? 0)
    const b = (values[2] ?? 0) + 2 * (values[3] ?? 0)
    const op = (values[4] ?? 0) + 2 * (values[5] ?? 0)
    const sign = device.kind === "add" ? "+" : device.kind === "sub" ? "-" : device.kind === "mul" ? "x" : device.kind === "cmp" ? "?" : (ALU_OPS[op] ?? "+")
    const cell = (x: number, y: number): string => {
      if (device.kind === "add") return `${x + y}`
      if (device.kind === "sub") return `${x - y}`
      if (device.kind === "mul") return `${x * y}`
      if (device.kind === "cmp") return x > y ? ">" : x === y ? "=" : "<"
      return `${aluResult(x, y, op)}`
    }
    lines.push([{ text: device.kind === "cmp" ? `${a} ${cell(a, b)} ${b}` : `${a} ${sign} ${b} = ${cell(a, b)}`, tone: "bright" }])
    const head = device.kind === "alu" ? (sign === "+" ? "A+B" : sign.padEnd(3)) : `A${sign}B`
    lines.push([{ text: `${head}  0  1  2  3` }])
    for (let row = 0; row < 4; row++) {
      const pieces: Piece[] = [{ text: ` ${row}  ` }]
      for (let col = 0; col < 4; col++) pieces.push({ text: cell(row, col).padStart(2), tone: row === a && col === b ? "on" : "ink" }, { text: " " })
      lines.push(pieces)
    }
  }
  return lines.map(line => {
    let left = width
    return line.flatMap(piece => {
      if (left <= 0) return []
      const text = piece.text.slice(0, left)
      left -= text.length
      return [{ ...piece, text }]
    })
  })
}

function panelLines(inst: Instance): Piece[][] {
  const { world } = inst
  const width = PANEL - 2
  if (world.kind === "life") {
    const device = world.devices[world.devices.length - 1]
    if (device !== undefined && (world.keys === "inputs" || world.keys === "logic" || world.keys === "circuits")) return deviceLines(device, world.generation, port => portValue(port, world.generation), width)
    const group = GROUPS[world.keys]
    if (group === undefined) return []
    const [onGroup, onKey] = world.preset.split(":")
    const current = onGroup === world.keys ? group.presets.findIndex(each => each.key === onKey) : -1
    const lines = presetLines(group.title, group.presets, current, width)
    const settled = settledAt(world)
    lines.push([], [{ text: "Settle " }, { text: settled === undefined ? "evolving" : `gen ${settled.toLocaleString("en-US")}`, tone: "bright" }])
    return lines
  }
  if (world.kind === "rule") {
    const current = RULES.indexOf(world.rule)
    const lines = presetLines(`Rule ${world.rule}`, RULE_PRESETS, current, width)
    lines.splice(1, 0, [{ text: world.rule.toString(2).padStart(8, "0").split("").join(" ") }], [{ text: "[ ] any rule, 0-255" }])
    return lines
  }
  if (world.kind === "wire") {
    if (world.computer !== undefined) return computerLines(world.computer)
    if (world.counter.length > 0) {
      // The counter: its count, its bits, and what each loop laps in.
      const bits = world.count.toString(2).padStart(world.counter.length, "0")
      return [
        [{ text: "Counter", tone: "bright" }],
        [],
        [{ text: "count " }, { text: `${world.count}`, tone: "bright" }, { text: ` = ${bits}` }],
        [],
        ...world.counter.map((_, k): Piece[] => [{ text: `bit ${k} ` }, { text: `${(world.count >> k) & 1}`, tone: (world.count >> k) & 1 ? "bright" : "ink" }, { text: `  laps in ${COUNTER_PERIOD << k}` }]),
        [],
        [{ text: "a pulse every 52 ticks;" }],
        [{ text: "each bit halves the last" }],
        [],
        [{ text: "1", tone: "mark" }, { text: ` clock ${world.devices[0]?.inputs[0]?.value === 1 ? "on" : "off"}` }],
      ]
    }
    const device = world.devices[world.devices.length - 1]
    if (device !== undefined && world.keys === "inputs") return deviceLines(device, world.tick, port => wirePortValue(port, world.tick), width)
    if (world.keys !== "presets") return []
    return presetLines("Wireworld", WIRE_PRESETS, world.pick, width)
  }
  if (world.kind === "brain") return presetLines("Brian's Brain", BRAIN_PRESETS, world.pick, width)
  if (world.kind === "ant") return [...presetLines("Ants", ANT_PRESETS.map(each => ({ name: each.name, note: each.rule })), world.pick, width), [], [{ text: `step ${world.steps.toLocaleString("en-US")}` }]]
  if (world.kind === "reaction") return [...presetLines("Gray-Scott", REACTION_PRESETS.map(each => ({ name: each.name, note: `F ${each.feed}` })), world.pick, width), [], [{ text: `F ${world.feed} k ${world.kill}` }]]
  return []
}

function writePanel(inst: Instance, c: Canvas, look: Look): void {
  const x0 = inst.columns - PANEL
  for (let y = 1; y < inst.rows - 1; y++) {
    for (let x = x0; x < inst.columns; x++) {
      const i = y * c.w + x
      c.ch[i] = x === x0 ? "│" : " "
      c.fg[i] = look.chrome.ink
      c.bg[i] = look.chrome.ground
      c.bold[i] = false
    }
  }
  const lines = panelLines(inst)
  lines.slice(0, inst.rows - 2).forEach((line, k) => {
    const y = 1 + k
    let x = x0 + 2
    for (const piece of line) {
      const tone = piece.tone ?? "ink"
      const color = tone === "on" ? look.chrome.ground : tone === "bright" ? look.chrome.bright : tone === "mark" ? look.chrome.mark : look.chrome.ink
      const back = tone === "on" ? look.chrome.bright : look.chrome.ground
      for (const ch of piece.text) {
        if (x >= inst.columns) break
        const i = y * c.w + x
        c.ch[i] = ch
        c.fg[i] = color
        c.bg[i] = back
        c.bold[i] = tone === "bright" || tone === "on"
        x++
      }
    }
  })
}

// ---------- The terminal's rows ----------

// Each row a Text of spans. A cell of two pixels on the board's ground is
// drawn in the glyph that shows its inked half (" ", "▀", "▄" or "█"), so a
// stretch of one ink on the ground is one span; past the budget, near
// colours merge a step.
function textRows(surface: Surface, c: Canvas, ground: string): RenderElement {
  const { Box, Text } = surface.elements
  for (const near of [0, 24, 64, 128, 255]) {
    let total = 0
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
        let ch = c.ch[i] ?? " "
        let ink = c.fg[i] || ""
        let back = c.bg[i] || ground
        const weight = c.bold[i] ?? false
        if (ch === "▀") {
          const upper = ink
          const lower = back
          if (upper === lower) {
            ch = upper === ground ? " " : "█"
            ink = upper === ground ? "" : upper
            back = ground
          } else if (lower === ground) {
            ch = "▀"
            ink = upper
          } else if (upper === ground) {
            ch = "▄"
            ink = lower
            back = ground
          }
        }
        const isBlank = ch === " "
        const sameBack = isNear(back, bg, near)
        const sameInk = isBlank || fg === "" || isNear(fg, ink, near)
        if (text !== "" && sameBack && sameInk && weight === bold) {
          if (!isBlank && fg === "") fg = ink
          text += ch
          continue
        }
        flush()
        fg = isBlank ? "" : ink
        bg = back
        bold = weight
        text = ch
      }
      flush()
      total += spans.length
      rows.push(Text({ mono: true, wrap: "clip", children: spans }))
    }
    if (total <= SPAN_BUDGET || near === 255) return Box({ flexDirection: "column", backgroundColor: ground, children: rows })
  }
  return Box({})
}

function draw(surface: Surface, inst: Instance): RenderElement {
  const look = lookOf(inst)
  const ground = look.colors[0] ?? look.chrome.ground
  // Sand merges its inks before a frame would pass the tree's bounds.
  const c = paneCanvas(inst, look)
  if (desktops.has(surface)) return boxes(surface, c, inst.columns < MIN_COLUMNS || inst.rows < MIN_ROWS ? look.chrome.ground : ground) ?? surface.elements.Box({})
  return textRows(surface, c, ground)
}

// ---------- The top and hint rows ----------

function runKeys(world: World): Piece[][] {
  const rate = `${rateOf(world.speed)}/s`
  if (world.isRunning) {
    return [
      [{ text: `running ${rate}`, tone: "mark" }, { text: " · space pauses · . steps · +- speed " }],
      [{ text: `running ${rate}`, tone: "mark" }, { text: " · space pauses · +- " }],
      [{ text: `${rate} `, tone: "mark" }, { text: "space pauses " }],
      [{ text: `${rate} `, tone: "mark" }],
    ]
  }
  return [
    [{ text: "stopped", tone: "mark" }, { text: ` · space runs · . steps · +- ${rate} ` }],
    [{ text: "stopped", tone: "mark" }, { text: " · space runs · . steps " }],
    [{ text: "space runs ", tone: "mark" }],
  ]
}

// The zoom as cells to a pixel, or pixels to a cell.
function zoomText(world: World): string {
  const c = cellsPerPixel(world)
  return c >= 1 ? (c === 1 ? "1:1" : `${c}:1`) : `1:${Math.round(1 / c)}`
}

function topOf(inst: Instance): { left: Piece[][]; right: Piece[][] } {
  const { world } = inst
  const view = zooms(world) && (world.zoom !== ONE || !world.isFitted) ? `  ${zoomText(world)}` : ""
  if (world.kind === "life") {
    const title = LIFE_TITLES[world.scene] ?? "Life"
    const named = world.preset === "" ? title : `Life · ${GROUPS[world.preset.split(":")[0] ?? ""]?.presets.find(each => each.key === world.preset.split(":")[1])?.name ?? title}`
    const settled = settledAt(world)
    const pop = world.pops[1] < 0 ? planePopulation(world.plane) : world.pops[1]
    const stats = `  gen ${world.generation}  pop ${pop}${settled === undefined || world.generation === 0 ? "" : `  settled ${settled}`}${view}`
    return { left: [[{ text: ` ${named}`, tone: "bright" }, { text: stats }], [{ text: ` ${title}`, tone: "bright" }, { text: stats }], [{ text: " Life", tone: "bright" }, { text: `  gen ${world.generation}  pop ${pop}` }]], right: runKeys(world) }
  }
  if (world.kind === "rule") {
    const alive = world.cells.subarray(world.frontier * world.w, world.frontier * world.w + world.w).reduce((sum, v) => sum + v, 0)
    return { left: [[{ text: ` Rule ${world.rule}`, tone: "bright" }, { text: `  row ${world.row}  ${alive} alive${view}` }]], right: runKeys(world) }
  }
  if (world.kind === "wire") {
    const count = electronsOf(world.cells)
    const name = world.pick > 2 ? ` · ${WIRE_PRESETS[world.pick]?.name ?? ""}` : ""
    if (world.computer !== undefined) {
      const [a, b] = world.computer.steps[world.computer.steps.length - 1] ?? COMPUTER.starts[world.computer.pair]?.pair ?? [0, 0]
      const step = Math.max(0, world.computer.steps.length - 1)
      return { left: [[{ text: ` Wireworld${name}`, tone: "bright" }, { text: `  A ` }, { text: `${a}`, tone: "mark" }, { text: `  B ` }, { text: `${b}`, tone: "mark" }, { text: `  step ${step}  tick ${world.tick}${view}` }], [{ text: " GCD computer", tone: "bright" }, { text: `  A ${a}  B ${b}` }]], right: runKeys(world) }
    }
    if (world.counter.length > 0) {
      const bits = world.count.toString(2).padStart(world.counter.length, "0")
      return { left: [[{ text: ` Wireworld${name}`, tone: "bright" }, { text: `  count ` }, { text: `${world.count}`, tone: "mark" }, { text: ` = ${bits}  tick ${world.tick}${view}` }], [{ text: " Counter", tone: "bright" }, { text: `  ${world.count} = ${bits}` }]], right: runKeys(world) }
    }
    return { left: [[{ text: ` Wireworld${name}`, tone: "bright" }, { text: `  tick ${world.tick}  ${count} electron${count === 1 ? "" : "s"}${view}` }], [{ text: " Wireworld", tone: "bright" }, { text: `  tick ${world.tick}  ${count} electron${count === 1 ? "" : "s"}` }]], right: runKeys(world) }
  }
  if (world.kind === "brain") {
    let firing = 0
    for (let i = 0; i < world.cells.length; i++) if (world.cells[i] === FIRING) firing++
    return { left: [[{ text: " Brian's Brain", tone: "bright" }, { text: `  tick ${world.tick}  ${firing} firing${view}` }]], right: runKeys(world) }
  }
  if (world.kind === "ant") {
    return { left: [[{ text: ` Ant ${world.rule}`, tone: "bright" }, { text: `  step ${world.steps}${view}` }]], right: runKeys(world) }
  }
  if (world.kind === "reaction") {
    return { left: [[{ text: ` Gray-Scott · ${REACTION_PRESETS[world.pick]?.name ?? ""}`, tone: "bright" }, { text: `  tick ${world.tick}` }]], right: runKeys(world) }
  }
  const family = sandFamily(world.scene)
  const title = family === "hourglass" ? "Hourglass" : family === "elements" ? "Elements" : family === "painting" ? "Sand painting" : "Falling sand"
  const material = MATERIALS.find(each => each.value === world.material)?.name ?? "sand"
  const status = world.isRunning ? `  ${material} · brush ${world.brush}` : "  paused"
  const flips = family === "hourglass"
  const space = `space ${world.isRunning ? "pauses" : "runs"}`
  return {
    left: [[{ text: ` ${title}`, tone: "bright" }, { text: status }]],
    right: [
      [{ text: `${flips ? "f flips · " : ""}${space} · c clear · r reset ` }],
      [{ text: `${flips ? "f flips · " : ""}${space} ` }],
      [{ text: flips ? "f flips " : "" }],
    ],
  }
}

const NEXT_KEYS: Readonly<Record<string, string>> = { stamps: "evolving", evolving: "shooters", shooters: "logic", logic: "circuits", circuits: "stamps", inputs: "stamps" }
const KEY_NAMES: Readonly<Record<string, string>> = { stamps: "stamps", evolving: "Evolving", shooters: "Shooters", logic: "Logic", circuits: "Circuits", inputs: "inputs", brushes: "brushes", presets: "presets" }

function hintOf(inst: Instance): Piece[][] {
  const { world } = inst
  const zoom = zooms(world) ? " · z x zoom" : ""
  if (world.kind === "life") {
    const more = ` · g ${KEY_NAMES[NEXT_KEYS[world.keys] ?? "stamps"] ?? "more"}`
    if (world.keys === "stamps") {
      // Longest names first; the R-pentomino keeps its name while it can.
      const names = (form: 0 | 1 | 2, count: number = STAMPS.length) =>
        STAMPS.slice(0, count).flatMap((each, i): Piece[] => [{ text: `${i + 1}`, tone: "mark" }, { text: ` ${form === 0 ? each.name : form === 1 && i === 4 ? each.name : each.short} ` }])
      return [
        [{ text: " " }, ...names(0), { text: `· t turns · drag draws · c clears · r randomizes${more}${zoom}` }],
        [{ text: " " }, ...names(1), { text: `· t turn · c clear · r random${more}${zoom}` }],
        [{ text: " " }, ...names(2), { text: `· t turn · c clear · r random${more}` }],
        [{ text: " " }, ...names(2), { text: `· c clear${more}` }],
        [{ text: " " }, ...names(2, 5), { text: `·${more}` }],
        [{ text: " " }, ...names(2, 5)],
        [{ text: " 1-8 stamp · g more" }],
      ]
    }
    if (world.keys === "inputs") {
      const device = world.devices[world.devices.length - 1]
      const inputs = (device?.inputs ?? []).flatMap((input, i): Piece[] => [{ text: `${i + 1}`, tone: "mark" }, { text: ` ${input.label} ` }])
      return [
        [{ text: " switch inputs " }, ...inputs, { text: `· click a label${more}${zoom} · f fit` }],
        [{ text: " " }, ...inputs, { text: `${more}${zoom}` }],
        [{ text: " " }, ...inputs],
      ]
    }
    const group = GROUPS[world.keys]
    const presets = (group?.presets ?? []).flatMap((each, i): Piece[] => [{ text: `${i + 1}`, tone: "mark" }, { text: ` ${each.name} ` }])
    return [
      [{ text: ` ${group?.title ?? ""}: ` }, ...presets, { text: `${more}${zoom}` }],
      [{ text: ` 1-${group?.presets.length ?? 0} ${group?.title ?? ""}${more}${zoom} · f fit · b board` }],
      [{ text: ` 1-${group?.presets.length ?? 0} load${more}` }],
    ]
  }
  if (world.kind === "rule") {
    const rules = RULES.flatMap((rule, i): Piece[] => [{ text: `${rule}`, tone: rule === world.rule ? "on" : "ink", pick: i }, { text: " " }])
    return [
      [{ text: " rules 1-9: " }, ...rules, { text: `· 0 gliders · [ ] any · drag draws the top row · c clears · r randomizes${zoom}` }],
      [{ text: " rules 1-9: " }, ...rules, { text: "· draw the top row · c clear · r random" }],
      [{ text: " 1-9: " }, ...rules, { text: "· draw row 1 · c clear · r random" }],
      [{ text: " 1-9: " }, ...rules, { text: "· c clear · r random" }],
      [{ text: " 1-9: " }, ...rules],
    ]
  }
  if (world.kind === "wire") {
    const more = " · g presets"
    if (world.keys === "presets" || world.keys === "inputs") {
      const device = world.devices[world.devices.length - 1]
      if (world.keys === "inputs" && device !== undefined) {
        const inputs = device.inputs.flatMap((input, i): Piece[] => [{ text: `${i + 1}`, tone: "mark" }, { text: ` ${input.label} ` }])
        return [[{ text: " switch inputs " }, ...inputs, { text: `· g brushes${zoom}` }], [{ text: " " }, ...inputs]]
      }
      const presets = WIRE_PRESETS.flatMap((each, i): Piece[] => [{ text: `${i + 1}`, tone: i === world.pick ? "on" : "mark", pick: i }, { text: ` ${each.short} ` }])
      return [[{ text: " " }, ...presets, { text: `· g brushes${zoom}` }], [{ text: " " }, ...presets], [{ text: ` 1-${WIRE_PRESETS.length} presets · g brushes` }]]
    }
    const brushes = BRUSHES.flatMap((each, i): Piece[] => [{ text: `${i + 1} ${each.name}`, tone: i === world.brush ? "on" : "ink", pick: i }, { text: " " }])
    return [
      [{ text: " " }, ...brushes, { text: `· right click: electron · n starter circuit · r resets · c clears${more}${zoom}` }],
      [{ text: " " }, ...brushes, { text: "· right click: electron · n circuit · c clear" }],
      [{ text: " " }, ...brushes, { text: "· n circuit · c clear · r reset" }],
      [{ text: " " }, ...brushes, { text: "· n circuit" }],
      [{ text: " " }, ...brushes],
    ]
  }
  if (world.kind === "brain" || world.kind === "ant" || world.kind === "reaction") {
    const list = world.kind === "brain" ? BRAIN_PRESETS : world.kind === "ant" ? ANT_PRESETS : REACTION_PRESETS
    const presets = list.flatMap((each, i): Piece[] => [{ text: `${i + 1}`, tone: i === world.pick ? "on" : "mark", pick: i }, { text: ` ${each.name} ` }])
    const draws = world.kind === "ant" ? "click adds an ant" : "drag draws"
    return [
      [{ text: " " }, ...presets, { text: `· ${draws} · c clears · r restarts${zoom}` }],
      [{ text: " " }, ...presets, { text: `· c clear · r restart` }],
      [{ text: " " }, ...presets],
      [{ text: ` 1-${list.length} presets` }],
    ]
  }
  const materials = MATERIALS.flatMap((each, i): Piece[] => [{ text: `${each.key} ${each.name}`, tone: each.value === world.material ? "on" : "ink", pick: i }, { text: " " }])
  return [
    [{ text: " " }, ...materials, { text: `· [ ] brush ${world.brush} · right click erases` }],
    [{ text: " " }, ...materials, { text: "· [ ] brush" }],
    [...materials],
  ]
}

// ---------- The clock ----------

// How often the world ticks, or 0 when nothing in it moves by itself.
function cadence(inst: Instance, surface: Surface): number {
  const { world } = inst
  if (!surface.isWindowFocused || !world.isRunning || inst.columns < MIN_COLUMNS || inst.rows < MIN_ROWS) return 0
  if (world.kind === "sand") return world.isStill ? 0 : SAND_MS
  if (world.quiet >= 2) return 0
  return SPEEDS[world.speed]?.[0] ?? 125
}

function sync(surface: Surface, inst: Instance): void {
  const ms = cadence(inst, surface)
  if (inst.clock?.ms === ms) return
  inst.clock?.stop()
  inst.clock = ms > 0 ? { ms, stop: surface.every(ms, () => act(surface, tick)) } : undefined
}

// One step of whatever the world is. Answers whether anything changed.
function stepWorld(world: World): boolean {
  if (world.kind === "life") return lifeStep(world)
  if (world.kind === "rule") return ruleStep(world)
  if (world.kind === "wire") return wireTick(world)
  if (world.kind === "brain") {
    world.tick++
    return brainStep(world)
  }
  if (world.kind === "ant") {
    for (let k = 0; k < 16; k++) antStep(world)
    world.steps += 16
    return true
  }
  if (world.kind === "reaction") {
    for (let k = 0; k < REACTION_STEPS; k++) reactionStep(world)
    world.tick++
    return true
  }
  return sandTick(world)
}

function tick(inst: Instance, surface: Surface): boolean {
  const { world } = inst
  if (!surface.isWindowFocused || !world.isRunning) return false
  if (world.kind === "sand") return sandTick(world)
  const [, gens] = SPEEDS[world.speed] ?? [125, 1]
  const start = Date.now()
  let changed = false
  for (let g = 0; g < gens; g++) {
    if (stepWorld(world)) changed = true
    if (Date.now() - start > TICK_BUDGET_MS) break
  }
  world.quiet = changed ? 0 : world.quiet + 1
  // A soup that has settled starts again.
  if (world.kind === "life" && world.isReseeding && settledAt(world) !== undefined) {
    const place = presetPlace(world.preset.split(":")[1] ?? "")
    if (place) loadPreset(world, place[0], place[1])
  }
  return true
}

// Input wakes a world that had come to rest, so its clock starts again.
function stir(inst: Instance, changed: boolean): boolean {
  if (changed) inst.world.quiet = 0
  return changed
}

// ---------- Input ----------

const instances = new WeakMap<object, Instance>()

// Applies a change and asks for the frame that shows it; then starts or
// stops the clock, which a tick that found the sand still stops.
function act(surface: Surface, change: (inst: Instance, surface: Surface) => boolean): void {
  const inst = instances.get(surface)
  if (inst === undefined) return
  if (change(inst, surface)) surface.setState({ n: (surface.state?.n ?? 0) + 1 })
  sync(surface, inst)
}

const ARROWS: Record<string, P2> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0], w: [0, -1], s: [0, 1], a: [-1, 0], d: [1, 0] }

// Sets one cell the way the stroke paints.
function paintPixel(world: World, x: number, y: number, mode: number): void {
  if (x < 0 || y < 0 || x >= world.w || y >= world.h) return
  if (world.kind === "life") setCell(world.plane, x, y, mode)
  else if (world.kind === "wire" || world.kind === "brain") world.cells[y * world.w + x] = mode
  else if (world.kind === "ant") world.cells[y * world.w + x] = mode
  else if (world.kind === "rule") world.first[x] = mode
  else if (world.kind === "reaction") dropReaction(world, x, y, 2)
  else dab(world, x, y, mode)
}

// Paints along the line from the stroke's last cell, so a quick drag leaves no gaps.
function paintLine(world: World, stroke: { mode: number; x: number; y: number }, x: number, y: number): void {
  let [cx, cy] = [stroke.x, stroke.y]
  const dx = Math.abs(x - cx)
  const dy = -Math.abs(y - cy)
  const sx = cx < x ? 1 : -1
  const sy = cy < y ? 1 : -1
  let error = dx + dy
  for (let guard = 0; guard < 4096; guard++) {
    paintPixel(world, cx, cy, stroke.mode)
    if (cx === x && cy === y) break
    const twice = 2 * error
    if (twice >= dy) {
      error += dy
      cx += sx
    }
    if (twice <= dx) {
      error += dx
      cy += sy
    }
  }
  stroke.x = x
  stroke.y = y
  // The rule's first row changed: it grows again from there.
  if (world.kind === "rule") restartRule(world)
}

// What a press paints.
function strokeMode(world: World, x: number, y: number, button: ClientPointerEvent["button"]): number {
  if (world.kind === "life") return button === "right" ? 0 : cellAt(world.plane, x, y) === 1 ? 0 : 1
  if (world.kind === "rule") return button === "right" ? 0 : world.first[x] === 1 ? 0 : 1
  if (world.kind === "wire") {
    if (button === "right") return HEAD
    if (button === "middle") return TAIL
    const brush = BRUSHES[world.brush]?.value ?? WIRE
    return brush !== EMPTY && world.cells[y * world.w + x] === brush ? EMPTY : brush
  }
  if (world.kind === "brain") return button === "right" ? 0 : FIRING
  if (world.kind === "ant") return button === "right" ? 0 : 1
  if (world.kind === "reaction") return 1
  return button === "right" ? AIR : world.material
}

function onPointer(inst: Instance, e: ClientPointerEvent): boolean {
  const { world } = inst
  if (inst.columns < MIN_COLUMNS || inst.rows < MIN_ROWS) return false
  // A press on the hint row picks what it names.
  if (e.type === "down" && e.y === inst.rows - 1 && world.stroke === undefined) {
    const zone = inst.zones.find(each => e.x >= each.from && e.x < each.to)
    return zone === undefined ? false : pick(inst, zone.pick)
  }
  // A press on a circuit's input label switches it.
  if (e.type === "down" && world.stroke === undefined) {
    const label = inst.labels.find(each => e.y === each.y && e.x >= each.x && e.x < each.to)
    if (label !== undefined) return switchOf(world, label.device, label.input)
  }
  if (e.type === "leave") {
    const was = world.isCursorShown
    world.isCursorShown = false
    return was
  }
  if (e.type === "enter") return false
  // The view pixel under the pointer: its column, and the upper or lower half
  // of its row, under the top row. Without the fraction of a cell, the upper.
  const px = e.fine ? Math.floor(e.fine.x) : e.x
  const py = Math.floor(((e.fine ? e.fine.y : e.y + 0.25) - 1) * 2)
  const [x, y] = cellOf(world, px, py)
  const isInside = x >= 0 && y >= 0 && x < world.w && y < world.h && px < openWidth(inst)
  const isMoved = !world.isCursorShown || world.cursor[0] !== x || world.cursor[1] !== y
  if (isInside) world.cursor = [x, y]
  if (e.type === "down") {
    if (!isInside && !(e.shift || e.button === "middle")) return false
    // Zoomed out past a cell a pixel, or with shift or the middle button, a drag pans.
    if (cellsPerPixel(world) > 1 || e.shift || (e.button === "middle" && world.kind !== "wire")) {
      world.stroke = { pan: true, from: [px, py], view: [world.view[0], world.view[1]] }
      return false
    }
    // The ant: a click sets an ant down there.
    if (world.kind === "ant" && e.button !== "right") {
      world.ants.push({ x, y, d: 0 })
      return true
    }
    // The cursor steps aside while a stroke paints, so the stroke shows.
    world.isCursorShown = false
    const stroke = { mode: strokeMode(world, x, y, e.button), x, y }
    world.stroke = stroke
    if (world.kind === "sand" && stroke.mode === SAND) world.pour = (world.pour + 1) % Math.max(1, sandLook(world.scene, inst.dark).colors.length - SAND_CODE.sand)
    paintLine(world, stroke, x, y)
    return true
  }
  if (e.type === "up") {
    const hadStroke = world.stroke !== undefined && !("pan" in world.stroke)
    world.stroke = undefined
    return hadStroke
  }
  // A move: while held it paints or pans, else it only moves the cursor.
  const stroke = world.stroke
  if (stroke && e.button !== undefined) {
    if ("pan" in stroke) {
      const c = cellsPerPixel(world)
      world.view = [stroke.view[0] - Math.round((px - stroke.from[0]) * c), stroke.view[1] - Math.round((py - stroke.from[1]) * c)]
      clampView(inst)
      return true
    }
    paintLine(world, stroke, clamp(x, 0, world.w - 1), clamp(y, 0, world.h - 1))
    return true
  }
  world.stroke = undefined
  if (!isInside) return false
  world.isCursorShown = true
  return isMoved
}

// An input of a device switched, by its label or its number.
function switchOf(world: World, device: number, input: number): boolean {
  if (world.kind === "life") {
    const found = world.devices[device]
    return found === undefined ? false : switchInput(world.plane, found, input, world.generation)
  }
  if (world.kind === "wire") {
    const found = world.devices[device]
    return found === undefined ? false : switchWire(world, found, input)
  }
  return false
}

// The pick a number key or a click on the hint row makes.
function pick(inst: Instance, index: number): boolean {
  const { world } = inst
  if (world.kind === "rule") {
    if (index === 9) {
      ruleGliders(world)
      world.isRunning = true
      return true
    }
    const rule = RULES[index]
    if (rule === undefined) return false
    world.rule = rule
    restartRule(world)
    world.isRunning = true
    return true
  }
  if (world.kind === "wire") {
    if (world.keys === "inputs") return switchOf(world, world.devices.length - 1, index)
    if (world.keys === "presets") return loadWirePreset(world, index)
    if (BRUSHES[index] === undefined) return false
    world.brush = index
    return true
  }
  if (world.kind === "brain") {
    if (BRAIN_PRESETS[index] === undefined) return false
    seedBrain(world, index)
    world.isRunning = true
    return true
  }
  if (world.kind === "ant") {
    if (ANT_PRESETS[index] === undefined) return false
    seedAnt(world, index)
    world.isRunning = true
    return true
  }
  if (world.kind === "reaction") {
    if (REACTION_PRESETS[index] === undefined) return false
    seedReaction(world, index)
    world.isRunning = true
    return true
  }
  if (world.kind === "sand") {
    const material = MATERIALS[index]
    if (material === undefined) return false
    world.material = material.value
    return true
  }
  if (world.keys === "inputs") return switchOf(world, world.devices.length - 1, index)
  if (world.keys !== "stamps") {
    const done = loadPreset(world, world.keys, index)
    if (done && world.devices.length === 0 && world.keys === "logic") world.keys = "logic"
    return done
  }
  const each = STAMPS[index]
  if (each === undefined) return false
  stamp(world, each.shape)
  world.isCursorShown = true
  return true
}

// Board sizes b steps through, after the pane's own.
const SIZES = [256, 512, 1024]

function resizeBoard(inst: Instance): boolean {
  const { world } = inst
  if (!zooms(world) || world.kind === "rule") return false
  const [width, height] = [openWidth(inst), pixelsOf(inst)[1]]
  const at = world.isFitted ? -1 : SIZES.indexOf(Math.max(world.w, world.h))
  const side = SIZES[at + 1]
  const [w, h] = side === undefined ? [width, height] : [side, side]
  inst.world = refit(world, w, h)
  inst.world.isFitted = side === undefined
  inst.world.zoom = side === undefined ? ONE : FIT
  inst.world.view = [Number.NaN, Number.NaN]
  return true
}

function onKey(inst: Instance, e: ClientKeyEvent): boolean {
  const { world } = inst
  if (inst.columns < MIN_COLUMNS || inst.rows < MIN_ROWS || e.ctrl || e.meta) return false
  const key = e.key
  const arrow = ARROWS[key]
  if (arrow !== undefined && !(world.kind === "life" && (key === "a" || key === "d" || key === "s" || key === "w") && world.keys === "inputs")) {
    const [width, height] = [openWidth(inst), pixelsOf(inst)[1]]
    const c = cellsPerPixel(world)
    const canPan = zooms(world) && (world.w > width * c || world.h > height * c)
    if (canPan) {
      // The view pans an eighth of itself, shift half; the cursor rides along.
      const step = Math.max(1, Math.round(((e.shift ? 4 : 1) * Math.min(width, height) * c) / 8))
      const before: P2 = [world.view[0], world.view[1]]
      world.view = [world.view[0] + arrow[0] * step, world.view[1] + arrow[1] * step]
      clampView(inst)
      world.cursor = [clamp(world.cursor[0] + world.view[0] - before[0], 0, world.w - 1), clamp(world.cursor[1] + world.view[1] - before[1], 0, world.h - 1)]
      return true
    }
    const step = e.shift ? 4 : 1
    world.cursor = [(((world.cursor[0] + arrow[0] * step) % world.w) + world.w) % world.w, (((world.cursor[1] + arrow[1] * step) % world.h) + world.h) % world.h]
    world.isCursorShown = true
    return true
  }
  if (key === " " || key === "space" || key === "p") {
    world.isRunning = !world.isRunning
    if (world.kind === "sand" && world.isRunning) wakeAll(world)
    return true
  }
  if (key === "return") {
    const [x, y] = world.cursor
    paintLine(world, { mode: strokeMode(world, x, y, "left"), x, y }, x, y)
    world.isCursorShown = true
    return true
  }
  if (world.kind === "sand") return sandKey(world, key)
  if (key === "z" || key === "x") return zoomBy(inst, key === "z" ? 1 : -1, world.isCursorShown ? pixelOf(world, world.cursor[0], world.cursor[1]) : undefined)
  if (key === "f" && zooms(world)) {
    world.zoom = FIT
    world.view = [Number.NaN, Number.NaN]
    return true
  }
  if (key === "b") return resizeBoard(inst)
  if (key === "." || key === ">") {
    world.isRunning = false
    stepWorld(world)
    return true
  }
  if (key === "+" || key === "=" || key === "-" || key === "_") {
    const was = world.speed
    world.speed = clamp(world.speed + (key === "+" || key === "=" ? 1 : -1), 0, SPEEDS.length - 1)
    return world.speed !== was
  }
  const isNumber = key.length === 1 && key >= "0" && key <= "9"
  if (isNumber) return pick(inst, key === "0" ? 9 : Number(key) - 1)
  if (world.kind === "life") return lifeKey(inst, world, key)
  if (world.kind === "rule") {
    if (key === "[" || key === "]") {
      world.rule = (world.rule + (key === "]" ? 1 : 255)) % 256
      restartRule(world)
      return true
    }
    if (key === "c") {
      world.first.fill(0)
      restartRule(world)
      return true
    }
    if (key === "r") {
      const rnd = randomOf(world)
      for (let x = 0; x < world.w; x++) world.first[x] = rnd() < 0.5 ? 1 : 0
      restartRule(world)
      return true
    }
    return false
  }
  if (world.kind === "wire") {
    if (key === "g") {
      world.keys = world.keys === "brushes" ? "presets" : world.keys === "presets" && world.devices.length > 0 ? "inputs" : "brushes"
      return true
    }
    if (key === "n") {
      seedStarter(world)
      return true
    }
    if (key === "r") {
      if (world.pick > 1) return loadWirePreset(world, world.pick)
      seedCircuit(world)
      return true
    }
    if (key === "c") {
      world.cells.fill(EMPTY)
      world.devices = []
      world.tick = 0
      return true
    }
    return false
  }
  if (key === "c") {
    if (world.kind === "brain") world.cells.fill(0)
    else if (world.kind === "ant") {
      world.cells.fill(0)
      world.ants = []
      world.steps = 0
    } else if (world.kind === "reaction") {
      world.u.fill(1)
      world.v.fill(0)
    }
    return true
  }
  if (key === "r") return pick(inst, world.kind === "brain" || world.kind === "ant" || world.kind === "reaction" ? world.pick : 0)
  return false
}

function lifeKey(inst: Instance, world: Life, key: string): boolean {
  if (key === "g") {
    world.keys = ((world.keys === "logic" || world.keys === "circuits") && world.devices.length > 0 ? "inputs" : NEXT_KEYS[world.keys] ?? "stamps") as KeySet
    return true
  }
  if (key === "t") {
    world.turn = (world.turn + 1) % 4
    return true
  }
  if (key === "c") {
    world.plane = plane(world.w, world.h)
    freshLife(world)
    world.preset = ""
    if (world.keys === "inputs") world.keys = "stamps"
    return true
  }
  if (key === "r") {
    const rnd = randomOf(world)
    world.plane = plane(world.w, world.h)
    for (let y = 0; y < world.h; y++) for (let x = 0; x < world.w; x++) if (rnd() < 0.3) setCell(world.plane, x, y, 1)
    freshLife(world)
    world.preset = ""
    return true
  }
  if (key === "n") {
    const place = world.preset === "" ? undefined : presetPlace(world.preset.split(":")[1] ?? "")
    if (place) return loadPreset(world, place[0], place[1])
    const fresh = newLife(world.w, world.h, world.scene, world.seed)
    Object.assign(world, { plane: fresh.plane, generation: 0, lastChange: 0, pops: [-1, -1], devices: [] })
    if (inst.world.isFitted) seedLife(world)
    return true
  }
  return false
}

// ---------- Refitting a world to a new size ----------

// Copies a grid into one of another size, centred across, and centred down
// or, for sand, standing on the floor.
function refitGrid(from: Uint8Array, fw: number, fh: number, tw: number, th: number, isFloored: boolean): Uint8Array {
  const to = new Uint8Array(tw * th)
  const dx = Math.floor((tw - fw) / 2)
  const dy = isFloored ? th - fh : Math.floor((th - fh) / 2)
  for (let y = 0; y < fh; y++) {
    const ty = y + dy
    if (ty < 0 || ty >= th) continue
    for (let x = 0; x < fw; x++) {
      const tx = x + dx
      if (tx >= 0 && tx < tw) to[ty * tw + tx] = from[y * fw + x] ?? 0
    }
  }
  return to
}

function refitFloats(from: Float32Array, fw: number, fh: number, tw: number, th: number, fill: number): Float32Array {
  const to = new Float32Array(tw * th).fill(fill)
  const dx = Math.floor((tw - fw) / 2)
  const dy = Math.floor((th - fh) / 2)
  for (let y = 0; y < fh; y++) {
    const ty = y + dy
    if (ty < 0 || ty >= th) continue
    for (let x = 0; x < fw; x++) {
      const tx = x + dx
      if (tx >= 0 && tx < tw) to[ty * tw + tx] = from[y * fw + x] ?? fill
    }
  }
  return to
}

// The world at a new size, its cells kept centred: for a fitted board when
// the pane changes, and for b's board sizes.
function refit(world: World, w: number, h: number): World {
  if (world.w === w && world.h === h) return world
  const [dx, dy] = [Math.floor((w - world.w) / 2), Math.floor((h - world.h) / 2)]
  const cursor: P2 = [clamp(world.cursor[0] + dx, 0, w - 1), clamp(world.cursor[1] + dy, 0, h - 1)]
  const keep = { w, h, cursor, view: [Number.NaN, Number.NaN] as P2 }
  if (world.kind === "life") {
    // The circuits' guns and ports move with the cells.
    const shift = (p: P2): P2 => [p[0] + dx, p[1] + dy]
    for (const device of world.devices) {
      for (const input of device.inputs) {
        input.key = shift(input.key)
        for (const gun of input.guns) {
          const at = gun.at
          gun.at = q => shift(at(q))
        }
      }
      for (const port of device.outputs) port.at = shift(port.at)
    }
    return Object.assign(world, keep, { plane: refitPlane(world.plane, w, h) })
  }
  if (world.kind === "wire") {
    const shift = (p: P2): P2 => [p[0] + dx, p[1] + dy]
    for (const device of world.devices) {
      for (const input of device.inputs) {
        input.key = shift(input.key)
        input.switches = (input.switches ?? []).map(shift)
      }
      for (const port of device.outputs) port.at = shift(port.at)
    }
    // The computer moves with its cells, and finds its electrons again.
    if (world.computer !== undefined) world.computer = { ...world.computer, origin: shift(world.computer.origin), heads: [], tails: [], scanned: Number.NEGATIVE_INFINITY }
    return Object.assign(world, keep, { cells: refitGrid(world.cells, world.w, world.h, w, h, false), spare: new Uint8Array(w * h) })
  }
  if (world.kind === "brain") return Object.assign(world, keep, { cells: refitGrid(world.cells, world.w, world.h, w, h, false), spare: new Uint8Array(w * h) })
  if (world.kind === "ant") {
    const cells = refitGrid(world.cells, world.w, world.h, w, h, false)
    const ants = world.ants.map(ant => ({ x: clamp(ant.x + dx, 0, w - 1), y: clamp(ant.y + dy, 0, h - 1), d: ant.d }))
    return Object.assign(world, keep, { cells, ants })
  }
  if (world.kind === "reaction") {
    const u = refitFloats(world.u, world.w, world.h, w, h, 1)
    const v = refitFloats(world.v, world.w, world.h, w, h, 0)
    return Object.assign(world, keep, { u, v, u2: new Float32Array(w * h), v2: new Float32Array(w * h) })
  }
  if (world.kind === "rule") {
    const next = newRule(w, h, world.seed, world.rule)
    next.first = refitGrid(world.first, world.w, 1, w, 1, false)
    restartRule(next)
    for (let y = 1; y < Math.min(h, world.frontier + 1); y++) ruleStep(next)
    return Object.assign(next, { seed: world.seed, isRunning: world.isRunning, speed: world.speed, cursor, zoom: world.zoom, isFitted: world.isFitted })
  }
  const next = newSand(w, h, world.scene, world.seed)
  next.cells = refitGrid(world.cells, world.w, world.h, w, h, true)
  next.life = refitGrid(world.life, world.w, world.h, w, h, true)
  next.tone = refitGrid(world.tone, world.w, world.h, w, h, true)
  next.material = world.material
  next.brush = world.brush
  next.pour = world.pour
  wakeAll(next)
  return Object.assign(next, { seed: world.seed, isRunning: world.isRunning, speed: world.speed, cursor })
}

// ---------- The module ----------

type Props = { game: Variant; scene: string; ask: number; dark: boolean; seed: number | undefined; size: P2 | undefined }

function propsOf(props: JsonValue): Props {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as Record<string, JsonValue | undefined>) : {}
  const game = VARIANTS.find(each => each === p.game) ?? "life"
  const size = Array.isArray(p.size) ? p.size : []
  const [w, h] = [Number(size[0] ?? 0), Number(size[1] ?? 0)]
  return {
    game,
    scene: typeof p.scene === "string" ? p.scene : "",
    ask: typeof p.ask === "number" ? p.ask : 0,
    dark: typeof p.dark === "boolean" ? p.dark : true,
    seed: typeof p.seed === "number" ? p.seed : undefined,
    size: w > 0 && h > 0 ? [w, h] : undefined,
  }
}

// The region this instance has: its laid-out size, or before the first
// layout the size the pane asked for.
function regionOf(p: Props, surface: Surface): P2 {
  const w = surface.columns > 0 ? surface.columns : (p.size?.[0] ?? 72)
  const h = surface.rows > 0 ? surface.rows : (p.size?.[1] ?? 24)
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

// The variant a backdrop plays: its game, or the elementary automaton from a
// rule scene.
const variantOf = (p: Props): Variant => (p.scene.startsWith("rule-") ? "rule" : p.game)

function worldOf(p: Props, columns: number, rows: number, seed: number): World {
  const w = Math.max(1, columns)
  const h = Math.max(2, (rows - 2) * 2)
  const game = variantOf(p)
  if (game === "wireworld") {
    const world = newWire(w, h, p.scene, seed)
    // The counter's backdrop opens on the counter, its whole board in view.
    if (p.scene === "wireworld-counter") loadWirePreset(world, WIRE_PRESETS.findIndex(each => each.short === "counter"))
    // The computer's backdrop opens on the computer.
    if (p.scene === "wireworld-computer") loadWirePreset(world, WIRE_PRESETS.findIndex(each => each.short === "GCD"))
    return world
  }
  if (game === "sand") return newSand(w, h, p.scene, seed)
  if (game === "brain") return newBrain(w, h, seed)
  if (game === "ant") {
    // The ant's highway needs room: a board four times the pane, seen at 4 to 1.
    const world = newAnt(Math.min(MAX_BOARD, w * 2), Math.min(MAX_BOARD, h * 2), seed)
    world.isFitted = false
    world.zoom = FIT
    world.view = [Number.NaN, Number.NaN]
    return world
  }
  if (game === "reaction") return newReaction(w, h, seed)
  if (game === "rule") {
    if (p.scene !== "rule-110") return newRule(w, h, seed)
    // Rule 110 on its ether, a ring wide enough for its gliders to pass each other.
    const ring = Math.min(MAX_BOARD, 14 * Math.max(10, Math.floor((w * 4) / 14)))
    const world = newRule(ring, Math.min(MAX_BOARD, h * 4), seed, 110)
    ruleGliders(world)
    for (let y = 1; y < world.h; y++) ruleStep(world)
    world.isFitted = false
    world.zoom = FIT
    world.view = [Number.NaN, Number.NaN]
    return world
  }
  return newLife(w, h, p.scene, seed)
}

function instanceOf(p: Props, columns: number, rows: number, seed: number): Instance {
  return { game: p.game, scene: p.scene, ask: p.ask, dark: p.dark, columns, rows, world: worldOf(p, columns, rows, seed), frame: new Uint8Array(0), coarse: 0, zones: [], labels: [], clock: undefined }
}

const Play: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const p = propsOf(props)
  const [columns, rows] = regionOf(p, surface)
  let inst = instances.get(surface)
  if (surface.state === undefined || inst === undefined) {
    inst?.clock?.stop()
    inst = instanceOf(p, columns, rows, p.seed ?? freshSeed())
    instances.set(surface, inst)
    if (surface.state === undefined) {
      surface.onKey(e => act(surface, each => stir(each, onKey(each, e))))
      surface.onPointer(e => act(surface, each => stir(each, onPointer(each, e))))
      surface.setState({ n: 0 })
    }
  } else if (p.ask !== inst.ask || p.game !== inst.game || p.scene !== inst.scene) {
    // Play pressed again, or on another backdrop: start over on its game.
    inst.clock?.stop()
    inst = instanceOf(p, columns, rows, p.seed ?? inst.world.seed)
    instances.set(surface, inst)
  } else if (columns !== inst.columns || rows !== inst.rows) {
    inst.columns = columns
    inst.rows = rows
    // A fitted board follows the pane; a board of its own size keeps it, and
    // only the view changes.
    if (inst.world.isFitted) inst.world = refit(inst.world, Math.max(1, columns), Math.max(2, (rows - 2) * 2))
  }
  inst.dark = p.dark
  sync(surface, inst)
  return draw(surface, inst)
}

// ---------- For the tests ----------

// A circuit alone on a board of its size, run `generations` with its inputs
// at `values` and each [generation, input] in `switches` switched on the way:
// answers what its ports read at the end, what they should, and whether the
// board then repeats every 30 generations (no debris).
export function runCircuit(key: string, values: readonly number[], generations: number, switches: readonly (readonly [number, number])[] = []): { out: Record<string, number>; want: Record<string, number>; isPeriodic: boolean } {
  const kind = LOGIC.find(each => each.key === key)
  const data = kind === undefined ? undefined : CIRCUITS[kind.data]
  if (kind === undefined || data === undefined) return { out: {}, want: {}, isPeriodic: false }
  const world = newLifeWorld(data.size[0], data.size[1], "", 1)
  const device = placeCircuit(world.plane, kind, 0, 0, 0, values)
  if (device === undefined) return { out: {}, want: {}, isPeriodic: false }
  world.devices.push(device)
  for (let g = 0; g < generations; g++) {
    for (const [at, input] of switches) if (at === world.generation) switchInput(world.plane, device, input, world.generation)
    lifeStep(world)
  }
  const before = world.plane.cells.slice()
  let isPeriodic = true
  for (let g = 0; g < 30; g++) lifeStep(world)
  for (let i = 0; i < before.length; i++) if (before[i] !== world.plane.cells[i]) isPeriodic = false
  const out = Object.fromEntries(device.outputs.map(port => [port.label, portValue(port, world.generation)]))
  return { out, want: expected(device), isPeriodic }
}

// The circuits as the backdrops draw them (src/themes/life-computing.ts):
// lanes, ports and inputs as hooks/play/life.ts places them.
export function circuitOf(key: string): ({ name: string } & CircuitData) | undefined {
  const kind = LOGIC.find(each => each.key === key)
  const data = kind === undefined ? undefined : CIRCUITS[kind.data]
  return kind === undefined || data === undefined ? undefined : { name: kind.name, ...data }
}

// A circuit running in Life on a board of its size, inputs switched as the
// player switches them, its ports read as the player reads them: a backdrop
// takes every value it shows from here.
export type CircuitRun = { generation: () => number; cell: (x: number, y: number) => number; flip: (input: number) => void; step: () => void; read: () => Record<string, number> }

export function circuitRun(key: string, values: readonly number[]): CircuitRun | undefined {
  const kind = LOGIC.find(each => each.key === key)
  const data = kind === undefined ? undefined : CIRCUITS[kind.data]
  if (kind === undefined || data === undefined) return undefined
  const world = newLifeWorld(data.size[0], data.size[1], "", 1)
  const device = placeCircuit(world.plane, kind, 0, 0, 0, values)
  if (device === undefined) return undefined
  world.devices.push(device)
  return {
    generation: () => world.generation,
    cell: (x, y) => cellAt(world.plane, x, y),
    flip: input => {
      switchInput(world.plane, device, input, world.generation)
    },
    step: () => {
      lifeStep(world)
    },
    read: () => Object.fromEntries(device.outputs.map(port => [port.label, portValue(port, world.generation)])),
  }
}

// A Wireworld preset on a board of its own, stepped by `wireworldTick`.
export function wirePreset(index: number, w: number, h: number): Wire {
  const world = newWire(w, h, "wireworld", 1)
  loadWirePreset(world, index)
  return world
}
export { wireTick as wireworldTick, switchWire as wireSwitch, GUN as GOSPER_GUN, cellsOf as cellsOfRows }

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
