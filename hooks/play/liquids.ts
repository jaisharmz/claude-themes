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

// Liquids, the liquid-sorting puzzle of the liquids backdrop
// (src/themes/liquids.ts), played by hand in its palette, light or dark with
// the window.
//
// Test tubes hold four layers each. A pour moves the top run of one colour
// from one tube onto another that is empty or shows the same colour on top,
// as much of it as fits. A level is solved when every tube is empty or full of
// one colour. Every level is dealt at random and checked by the solver below
// before it is shown, so each one can be finished; they grow harder by more
// colours, then by taking away a third empty tube, then by dealing no two
// layers of a colour together. `h` asks the same solver for the next pour.
//
// The rules, the solver and the levels are exported for the backdrop, which
// plays its levels with them at build time, and for the tests.
//
// Drawn in text cells: a top row (the game, the level, the moves), the racks
// of tubes in half-cell pixels, and a hint row of keys. A clock runs only
// while a pour pours, a level is being celebrated, or a hint is being found.

// ---------- The rules ----------

export const CAPACITY = 4

// Each tube bottom to top, each layer a colour's index.
export type Tubes = number[][]
export type Pour = readonly [from: number, to: number]

const topOf = (tube: readonly number[]) => tube[tube.length - 1]

// The colour on top of a tube and how many layers of it run down from the top.
export function topRun(tube: readonly number[]): { color: number; count: number } | undefined {
  const color = topOf(tube)
  if (color === undefined) return undefined
  let count = 0
  for (let i = tube.length - 1; i >= 0 && tube[i] === color; i--) count++
  return { color, count }
}

export const isComplete = (tube: readonly number[]) => tube.length === CAPACITY && tube.every(color => color === tube[0])

export const isSolved = (tubes: readonly (readonly number[])[]) => tubes.every(tube => tube.length === 0 || isComplete(tube))

export function canPour(tubes: readonly (readonly number[])[], from: number, to: number): boolean {
  const source = tubes[from]
  const target = tubes[to]
  if (source === undefined || target === undefined || from === to || source.length === 0 || target.length >= CAPACITY) return false
  return target.length === 0 || topOf(target) === topOf(source)
}

// A pour: the source's whole top run, as much of it as fits. The tubes come
// back new; the ones handed in are left as they were.
export function pour(tubes: readonly (readonly number[])[], from: number, to: number): { tubes: Tubes; amount: number; color: number } | undefined {
  if (!canPour(tubes, from, to)) return undefined
  const run = topRun(tubes[from] ?? [])
  if (run === undefined) return undefined
  const amount = Math.min(run.count, CAPACITY - (tubes[to] ?? []).length)
  const next = tubes.map(tube => [...tube])
  for (let i = 0; i < amount; i++) {
    next[from]?.pop()
    next[to]?.push(run.color)
  }
  return { tubes: next, amount, color: run.color }
}

// ---------- The solver ----------

// The pours worth trying: none out of a finished tube, none of a tube's only
// colour into an empty one, and of several empty tubes only the first, since
// they are all alike. None of these cuts loses a solution.
export function poursOf(tubes: readonly (readonly number[])[]): Pour[] {
  const out: Pour[] = []
  const empty = tubes.findIndex(tube => tube.length === 0)
  for (let from = 0; from < tubes.length; from++) {
    const source = tubes[from] ?? []
    if (source.length === 0 || isComplete(source)) continue
    const run = topRun(source)
    const isOnly = run !== undefined && run.count === source.length
    for (let to = 0; to < tubes.length; to++) {
      if (to === from) continue
      const target = tubes[to] ?? []
      if (target.length === 0) {
        if (to !== empty || isOnly) continue
      } else if (target.length >= CAPACITY || topOf(target) !== run?.color) continue
      out.push([from, to])
    }
  }
  return out
}

// Runs of one colour, less one for each colour: a pour joins at most two runs
// into one, so at least this many pours are left. It never overestimates, so
// at weight 1 the search below finds a shortest solution.
export function poursLeft(tubes: readonly (readonly number[])[]): number {
  let runs = 0
  const colours = new Set<number>()
  for (const tube of tubes) {
    for (let i = 0; i < tube.length; i++) {
      colours.add(tube[i] ?? 0)
      if (i === 0 || tube[i] !== tube[i - 1]) runs++
    }
  }
  return runs - colours.size
}

// Tubes in any order are one position.
const keyOf = (tubes: readonly (readonly number[])[]) => tubes.map(tube => tube.join(".")).sort().join("|")

type Node = { tubes: Tubes; g: number; f: number; parent: number; pour: Pour | undefined }

export type Search = { step: (budget: number) => Pour[] | "none" | undefined; expanded: () => number }

// A* over positions, with the guess above weighted: at 1 it finds a shortest
// solution, above 1 a short one much faster. It runs a slice at a time, so a
// hard position never holds up a frame: `step` answers the pours to a solved
// rack, "none" when there is no way to one, or undefined when its slice ran
// out first.
export function search(start: readonly (readonly number[])[], weight = 1.2): Search {
  const nodes: Node[] = []
  const heap: number[] = []
  const seen = new Map<string, number>()
  let expanded = 0
  const nodeAt = (index: number) => nodes[index] as Node
  const less = (a: number, b: number) => {
    const x = nodeAt(a)
    const y = nodeAt(b)
    return x.f < y.f || (x.f === y.f && x.g > y.g)
  }
  const swap = (i: number, j: number) => {
    const held = heap[i] as number
    heap[i] = heap[j] as number
    heap[j] = held
  }
  const push = (index: number) => {
    heap.push(index)
    let i = heap.length - 1
    while (i > 0) {
      const up = (i - 1) >> 1
      if (!less(heap[i] as number, heap[up] as number)) break
      swap(i, up)
      i = up
    }
  }
  const pop = (): number | undefined => {
    const top = heap[0]
    const end = heap.pop()
    if (heap.length > 0 && end !== undefined) {
      heap[0] = end
      let i = 0
      for (;;) {
        const left = 2 * i + 1
        let best = i
        if (left < heap.length && less(heap[left] as number, heap[best] as number)) best = left
        if (left + 1 < heap.length && less(heap[left + 1] as number, heap[best] as number)) best = left + 1
        if (best === i) break
        swap(i, best)
        i = best
      }
    }
    return top
  }
  const add = (tubes: Tubes, g: number, parent: number, step: Pour | undefined) => {
    const key = keyOf(tubes)
    const known = seen.get(key)
    if (known !== undefined && nodeAt(known).g <= g) return
    nodes.push({ tubes, g, f: g + weight * poursLeft(tubes), parent, pour: step })
    seen.set(key, nodes.length - 1)
    push(nodes.length - 1)
  }
  add(
    start.map(tube => [...tube]),
    0,
    -1,
    undefined,
  )
  let answer: Pour[] | "none" | undefined
  return {
    expanded: () => expanded,
    step(budget: number) {
      if (answer !== undefined) return answer
      for (let n = 0; n < budget; n++) {
        const index = pop()
        if (index === undefined) return (answer = "none")
        const node = nodeAt(index)
        // A position reached again more cheaply was queued again; skip the old entry.
        if (seen.get(keyOf(node.tubes)) !== index) continue
        expanded++
        if (isSolved(node.tubes)) {
          const path: Pour[] = []
          for (let at = index; at > 0; at = nodeAt(at).parent) path.push(nodeAt(at).pour as Pour)
          return (answer = path.reverse())
        }
        for (const next of poursOf(node.tubes)) {
          const after = pour(node.tubes, next[0], next[1])
          if (after) add(after.tubes, node.g + 1, index, next)
        }
      }
      return undefined
    },
  }
}

export function solve(tubes: readonly (readonly number[])[], budget = 60000, weight = 1.2): Pour[] | "none" | undefined {
  return search(tubes, weight).step(budget)
}

// ---------- Levels ----------

export function seeded(seed: number): () => number {
  let state = seed | 0
  return () => {
    let t = (state = (state + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// A level's make: its colours, its empty tubes, and whether the deal may put
// two layers of one colour together. Levels 1 and 2 have three and four
// colours; from level 3 each new count of colours comes first with a third
// empty tube and then without it; from level 7 no two layers of a colour
// touch. `most` is the most colours the pane has room for.
export type Plan = { colours: number; spares: number; tight: boolean }
export const MOST_COLOURS = 12

export function planOf(level: number, most = MOST_COLOURS): Plan {
  const cap = Math.max(2, Math.min(most, MOST_COLOURS))
  if (level <= 2) return { colours: Math.min(cap, level + 2), spares: 2, tight: false }
  const step = level - 3
  const wanted = 5 + Math.floor(step / 2)
  return { colours: Math.min(cap, wanted), spares: step % 2 === 0 && wanted <= cap ? 3 : 2, tight: level >= 7 }
}

// Every layer shuffled into full tubes, then the empty ones. A deal never
// starts with a tube already finished.
export function deal(plan: Plan, rnd: () => number): Tubes {
  const layers: number[] = []
  for (let color = 0; color < plan.colours; color++) for (let i = 0; i < CAPACITY; i++) layers.push(color)
  for (let tries = 0; ; tries++) {
    for (let i = layers.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1))
      const held = layers[i] as number
      layers[i] = layers[j] as number
      layers[j] = held
    }
    const tubes: Tubes = []
    for (let t = 0; t < plan.colours; t++) tubes.push(layers.slice(t * CAPACITY, (t + 1) * CAPACITY))
    const touching = tubes.some(tube => tube.some((color, i) => i > 0 && tube[i - 1] === color))
    if (tubes.some(isComplete) || (plan.tight && touching && tries < 500)) continue
    for (let i = 0; i < plan.spares; i++) tubes.push([])
    return tubes
  }
}

// A level the solver has finished, with the pours it found. A deal it cannot
// finish is dealt again.
export function levelOf(plan: Plan, seed: number, weight = 1.2): { tubes: Tubes; solution: Pour[] } {
  const rnd = seeded(seed)
  for (;;) {
    const tubes = deal(plan, rnd)
    const solution = solve(tubes, 60000, weight)
    if (Array.isArray(solution) && solution.length > 0) return { tubes, solution }
  }
}

// ---------- Colours ----------

// The liquids, each [light, dark]: the first six are the backdrop's.
export const LIQUIDS: readonly (readonly [string, string])[] = [
  ["#d9503f", "#ff6a57"],
  ["#3f7fd6", "#5e9eff"],
  ["#43a457", "#59cc78"],
  ["#e8b62c", "#ffd24d"],
  ["#8b5cc9", "#ab80f0"],
  ["#ec8a33", "#ff9e4a"],
  ["#2aa3ae", "#3ccbd6"],
  ["#df6aa2", "#ff86bd"],
  ["#93bf3b", "#b4e25a"],
  ["#94673f", "#c48f5f"],
  ["#858d97", "#aeb5bf"],
  ["#fbf8f1", "#f1eee6"],
]

// ---------- Play ----------

const MIN_COLUMNS = 24
const MIN_ROWS = 10
const MAX_COLUMNS = 120
const MAX_ROWS = 40
const TICK = 40
const POUR_MS = 560
const PARTY_MS = 1800
// Positions the hint search looks at per call, a few milliseconds' worth.
const HINT_SLICE = 6000

type Anim = { from: number; to: number; color: number; amount: number; ms: number }

type State = {
  ask: number
  seed: number
  w: number
  h: number
  level: number
  // The level as dealt, and as it stands.
  start: Tubes
  tubes: Tubes
  // Each pour made: from, to, and how many layers went.
  history: [number, number, number][]
  cursor: number
  // The tube lifted for a pour, or -1.
  selected: number
  hint: [number, number] | null
  // "" or what the hint search says: "thinking", or "stuck" when no pour leads out.
  note: string
  won: boolean
  // The fewest moves each level was solved in.
  best: Record<string, number>
  anim: Anim | null
  // Milliseconds of celebration left.
  party: number
  // Counts redraws, so every setState hands over a new object.
  n: number
}

type Surface = ClientSurface<State>

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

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

// A grid of pixels two to a cell, drawn into the canvas from row `top`.
type Pixels = { w: number; h: number; color: string[] }

function pixels(w: number, h: number, bg: string): Pixels {
  return { w, h, color: new Array<string>(w * h).fill(bg) }
}

function plot(p: Pixels, x: number, y: number, color: string): void {
  const px = Math.floor(x)
  const py = Math.floor(y)
  if (color === "" || px < 0 || py < 0 || px >= p.w || py >= p.h) return
  p.color[py * p.w + px] = color
}

function blit(c: Canvas, p: Pixels, top: number): void {
  for (let row = 0; row * 2 < p.h; row++) {
    for (let x = 0; x < p.w; x++) {
      const upper = p.color[row * 2 * p.w + x] ?? ""
      const lower = p.color[(row * 2 + 1) * p.w + x] ?? upper
      if (upper === lower) put(c, x, top + row, " ", "", upper)
      else put(c, x, top + row, "▀", upper, lower)
    }
  }
}

// ---------- The desktop's cells ----------

// The desktop app paints a Text span's background only behind the font's
// glyphs, so rows of spans show thin seams, and a "▀" does not split a line
// in half. There a row is a row of Boxes, whose backgrounds fill exactly: a
// Box for each run of one background, its glyphs in a Text inside, and a row
// of two-pixel cells two half-height rows of Boxes. The terminal keeps its
// Text rows (render below). From hooks/play/puzzles.ts.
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

// From src/themes/liquids.ts: the bench, the glass, the wooden rack and the
// cork, each in its light and dark look.
type Look = {
  ground: string
  frame: string
  ink: string
  strong: string
  air: string
  wall: string
  shine: string
  wood: string
  woodEdge: string
  cork: string
  gold: string
  onGold: string
  liquids: readonly string[]
}

const LIGHT: Look = {
  ground: "#f3efe7",
  frame: "#e3dccf",
  ink: "#7d7568",
  strong: "#4a4339",
  air: "#e6ebec",
  wall: "#97a3b1",
  shine: "#fdfefe",
  wood: "#c99a62",
  woodEdge: "#a07043",
  cork: "#b98a55",
  gold: "#d9a441",
  onGold: "#4a4339",
  liquids: LIQUIDS.map(([light]) => light),
}

const DARK: Look = {
  ground: "#15181d",
  frame: "#262a33",
  ink: "#9a9488",
  strong: "#ece4d4",
  air: "#20262e",
  wall: "#66748a",
  shine: "#b9c6d6",
  wood: "#7a5638",
  woodEdge: "#56391f",
  cork: "#a8814f",
  gold: "#e9bf5f",
  onGold: "#15181d",
  liquids: LIQUIDS.map(([, dark]) => dark),
}

// Two colours mixed, `t` of the way from a to b.
function mix(a: string, b: string, t: number): string {
  if (a.length !== 7 || b.length !== 7) return a
  const part = (at: number) => Math.round(shade(a, at) + (shade(b, at) - shade(a, at)) * t)
  return `#${[1, 3, 5].map(at => part(at).toString(16).padStart(2, "0")).join("")}`
}

// A line across the board, for "solved" and the like.
function banner(c: Canvas, row: number, text: string, look: Look): void {
  const line = ` ${text} `.slice(0, Math.max(0, c.w - 2))
  write(c, Math.max(0, Math.floor((c.w - line.length) / 2)), row, line, look.ground, look.strong, true)
}

// ---------- Layout ----------

// A tube in pixels: a rim row, a row of headroom, four layers of `lh` rows
// and a glass bottom, `bw` pixels of bore between two walls. With `lh` even
// and each rim on an even pixel row, every layer fills whole cells, which the
// desktop draws without splitting them.
type Geometry = { bw: number; lh: number; tw: number; th: number; gap: number }
// Above each rack's rims: a row of cells for the markers, then room to lift.
const HEAD = 6
const SHELF = 2
const LIFT = 2

type Tier = { first: number; count: number; left: number; top: number }
type Layout = Geometry & { tiers: Tier[]; boardTop: number }

const tubeHeight = (lh: number) => 4 * lh + 3

// What a board of `count` tubes a rack costs to draw, in characters, roughly:
// a few spans or Boxes a tube on every row it touches.
const costOf = (g: Geometry, perTier: number, tiers: number) => tiers * (g.th / 2 + 2) * (perTier * 4 + 2) * 90

// The biggest tubes that fit the pane, in one rack or two, and cost little
// enough to draw; none when the pane is too small for them.
function layoutOf(count: number, w: number, h: number): Layout | undefined {
  const boardPixels = 2 * (h - 2)
  let best: { score: number; layout: Layout } | undefined
  for (const tiers of [1, 2, 3]) {
    const per = Math.ceil(count / tiers)
    for (const bw of [6, 5, 4, 3, 2]) {
      for (const gap of [3, 2, 1]) {
        const width = per * (bw + 2) + (per - 1) * gap
        if (width > w - 2) continue
        for (const lh of [8, 6, 4, 2]) {
          const th = tubeHeight(lh)
          const band = HEAD + th + SHELF
          // Room over the first rack's markers for a tube tipped level over it.
          const lead = 2 * Math.ceil((bw + 2) / 2)
          const total = lead + tiers * band + (tiers - 1) * 2
          if (total > boardPixels) continue
          const g: Geometry = { bw, lh, tw: bw + 2, th, gap }
          if (costOf(g, per, tiers) > 70000) continue
          // Layers about as tall as they are wide look most like liquid in a tube.
          const score = 100 * Math.min(bw, lh) + 10 * (bw + lh) + gap - 30 * (tiers - 1)
          if (best !== undefined && best.score >= score) continue
          const top = lead + 2 * Math.floor((boardPixels - total) / 4)
          const list: Tier[] = []
          for (let t = 0; t < tiers; t++) {
            const first = t * per
            const n = Math.max(0, Math.min(per, count - first))
            const span = n * (bw + 2) + (n - 1) * gap
            list.push({ first, count: n, left: Math.floor((w - span) / 2), top: top + t * (band + 2) })
          }
          best = { score, layout: { ...g, tiers: list, boardTop: 1 } }
        }
      }
    }
  }
  return best?.layout
}

// The most colours a pane has room for, two empty tubes beside them.
function mostColours(w: number, h: number): number {
  for (let colours = MOST_COLOURS; colours > 2; colours--) if (layoutOf(colours + 3, w, h) !== undefined) return colours
  return 2
}

// Where tube `index` stands: its left wall's column and its rim's pixel row.
function spotOf(layout: Layout, index: number): { x: number; y: number; tier: number } {
  for (let t = 0; t < layout.tiers.length; t++) {
    const tier = layout.tiers[t] as Tier
    if (index >= tier.first && index < tier.first + tier.count) {
      return { x: tier.left + (index - tier.first) * (layout.tw + layout.gap), y: tier.top + HEAD, tier: t }
    }
  }
  return { x: 0, y: 0, tier: 0 }
}

// ---------- Drawing ----------

// A tube's liquid as pixel rows from the bottom, each a colour.
function stackOf(tube: readonly number[], lh: number, look: Look, extra = 0, extraColor = -1, less = 0): string[] {
  const rows: string[] = []
  for (const color of tube) for (let i = 0; i < lh; i++) rows.push(look.liquids[color] ?? look.strong)
  for (let i = 0; i < extra; i++) rows.push(look.liquids[extraColor] ?? look.strong)
  return rows.slice(0, Math.max(0, rows.length - less))
}

// The colour of a tube's pixel at (u, v): u across from its left wall, v
// down from its rim; "" outside it. The left wall catches the light, the
// liquid's top row is its meniscus, and the corners of the bottom are round.
function tubePixel(g: Geometry, u: number, v: number, stack: readonly string[], look: Look, wall: string, corked: boolean, shift = 0): string {
  if (u < 0 || u >= g.tw || v < -2 || v >= g.th) return ""
  const isWall = u === 0 || u === g.tw - 1
  if (v < 0) return corked && !isWall ? look.cork : ""
  const bottom = g.th - 1
  if (v === bottom) return isWall ? "" : wall
  if (isWall) return u === 0 && v > 0 && v < g.th / 2 && wall !== look.gold ? mix(wall, look.shine, 0.45) : wall
  if (v === 0) return corked ? look.cork : ""
  const fromBottom = bottom - 1 - v - shift
  const color = fromBottom < 0 ? undefined : stack[fromBottom]
  if (color === undefined) return look.air
  if (fromBottom === stack.length - 1 && g.lh >= 2) return mix(color, "#ffffff", 0.32)
  return color
}

function drawTube(p: Pixels, g: Geometry, x: number, y: number, stack: readonly string[], look: Look, wall: string, corked: boolean): void {
  for (let v = -2; v < g.th; v++) for (let u = 0; u < g.tw; u++) plot(p, x + u, y + v, tubePixel(g, u, v, stack, look, wall, corked))
  // The rim flares a pixel each side where the gap leaves room.
  if (g.gap >= 2) {
    plot(p, x - 1, y, wall)
    plot(p, x + g.tw, y, wall)
  }
}

// A tube turned `angle` radians clockwise about the middle of its mouth, at
// (px, py): each pixel of its box is looked up in the upright tube. Tipped
// past level, its liquid runs down the tube to the mouth.
function drawTurned(p: Pixels, g: Geometry, px: number, py: number, angle: number, stack: readonly string[], look: Look): void {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const bore = g.th - 2
  const shift = Math.round(clamp((Math.abs(angle) - 1.15) / 0.45, 0, 1) * Math.max(0, bore - stack.length))
  const reach = Math.ceil(Math.hypot(g.tw, g.th)) + 1
  for (let y = Math.floor(py - reach); y <= py + reach; y++) {
    for (let x = Math.floor(px - reach); x <= px + reach; x++) {
      const dx = x + 0.5 - px
      const dy = y + 0.5 - py
      const u = dx * cos + dy * sin + g.tw / 2
      const v = -dx * sin + dy * cos
      if (u < 0 || v < 0) continue
      const color = tubePixel(g, Math.floor(u), Math.floor(v), stack, look, look.wall, false, shift)
      if (color !== "") plot(p, x, y, color)
    }
  }
}

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t))

// Where a pour is in its flight: the source's mouth and turn, the layers
// still in it, and whether the stream runs.
function flight(layout: Layout, s: State, anim: Anim): { x: number; y: number; angle: number; held: number; streams: boolean; side: number } {
  const p = clamp(anim.ms / POUR_MS, 0, 1)
  const home = spotOf(layout, anim.from)
  const target = spotOf(layout, anim.to)
  const homeX = home.x + layout.tw / 2
  const homeY = home.y - LIFT
  // The body leans toward the side with more room.
  const side = target.x + layout.tw / 2 < s.w / 2 ? -1 : 1
  const tilt = (q: number) => side * (1.56 + 0.16 * q)
  const lipX = target.x + layout.tw / 2
  const lipY = target.y - 3
  const at = (angle: number) => {
    // The mouth's middle, so its lower corner is just over the target's mouth.
    const corner = (side * layout.tw) / 2
    return { x: lipX - corner * Math.cos(angle), y: lipY - corner * Math.sin(angle) }
  }
  const total = anim.amount * layout.lh
  if (p < 0.3) {
    const q = ease(p / 0.3)
    const angle = tilt(0) * q
    const end = at(tilt(0))
    return { x: homeX + (end.x - homeX) * q, y: homeY + (end.y - homeY) * q, angle, held: total, streams: false, side }
  }
  if (p < 0.75) {
    const q = (p - 0.3) / 0.45
    const angle = tilt(q)
    const spot = at(angle)
    return { x: spot.x, y: spot.y, angle, held: Math.round(total * (1 - q)), streams: true, side }
  }
  const q = ease((p - 0.75) / 0.25)
  const angle = tilt(1) * (1 - q)
  const start = at(tilt(1))
  return { x: start.x + (homeX - start.x) * q, y: start.y + (homeY - start.y) * q, angle, held: 0, streams: false, side }
}

function drawBoard(c: Canvas, s: State, layout: Layout, look: Look): void {
  const board = pixels(s.w, 2 * (s.h - 2), look.ground)
  const anim = s.anim
  const hint = s.hint
  // The racks: a wooden shelf under each row of tubes.
  for (const tier of layout.tiers) {
    if (tier.count === 0) continue
    const span = tier.count * layout.tw + (tier.count - 1) * layout.gap
    const shelf = tier.top + HEAD + layout.th
    for (let x = tier.left - 2; x < tier.left + span + 2; x++) {
      plot(board, x, shelf, look.wood)
      plot(board, x, shelf + 1, look.woodEdge)
    }
  }
  for (let index = 0; index < s.tubes.length; index++) {
    if (anim !== null && index === anim.from) continue
    const tube = s.tubes[index] ?? []
    const spot = spotOf(layout, index)
    const lifted = index === s.selected ? LIFT : 0
    const isHinted = hint !== null && (hint[0] === index || hint[1] === index)
    // The target holds back what has not yet poured into it.
    const less = anim !== null && index === anim.to ? Math.round(flight(layout, s, anim).held) : 0
    const isPouring = anim !== null && index === anim.to
    drawTube(board, layout, spot.x, spot.y - lifted, stackOf(tube, layout.lh, look, 0, -1, less), look, isHinted ? look.gold : look.wall, isComplete(tube) && !isPouring)
  }
  if (anim !== null) {
    const now = flight(layout, s, anim)
    const source = s.tubes[anim.from] ?? []
    if (now.streams) {
      const target = spotOf(layout, anim.to)
      const x = target.x + Math.floor(layout.tw / 2)
      const surface = target.y + layout.th - 2 - ((s.tubes[anim.to] ?? []).length * layout.lh - now.held)
      for (let y = target.y - 2; y <= surface; y++) plot(board, x, y, look.liquids[anim.color] ?? look.strong)
    }
    drawTurned(board, layout, now.x, now.y, now.angle, stackOf(source, layout.lh, look, now.held, anim.color), look)
  }
  blit(c, board, 1)
  // The markers, a row of cells over each rack.
  if (anim === null && !s.won) {
    for (let index = 0; index < s.tubes.length; index++) {
      const spot = spotOf(layout, index)
      const row = 1 + (spot.y - HEAD) / 2
      const middle = spot.x + Math.floor(layout.tw / 2)
      if (hint !== null && hint[1] === index) put(c, middle, row, "▼", look.gold, undefined, true)
      else if (index === s.cursor) put(c, middle, row, s.selected === index ? "▲" : "▼", s.selected >= 0 ? look.strong : look.ink, undefined, true)
    }
  }
  // The celebration: a few sparks over the racks, a different few each tick.
  if (s.party > 0) {
    const rnd = seeded(Math.floor(s.party / 120) + s.level * 31)
    for (const tier of layout.tiers) {
      const row = 1 + tier.top / 2
      for (let k = 0; k < 5; k++) put(c, Math.floor(rnd() * s.w), row + Math.floor(rnd() * 2), rnd() < 0.5 ? "✦" : "·", look.gold, undefined, true)
    }
  }
}

const HINTS: readonly string[] = [
  "click a tube, then another · ←→ enter · u undo · r restart · h hint · n next",
  "click a tube, then another · u undo · r restart · h hint · n next",
  "click two tubes · u undo · r restart · h hint · n next",
  "u undo · r restart · h hint · n next",
  "u undo · r · h · n",
]
const WON_HINTS: readonly string[] = ["n or enter for the next level · u undo · r restart", "n next level · u undo · r restart", "n next level", "n"]

// What the top row says on the right, longest first; the first that fits is drawn.
function status(s: State): string[] {
  const moves = s.history.length
  const best = s.best[String(s.level)]
  if (s.note === "stuck") return [`no pour leads out · u undo · moves ${moves}`, `stuck · moves ${moves}`, "stuck"]
  if (s.note === "thinking") return [`finding a hint · moves ${moves}`, `… · moves ${moves}`, "…"]
  if (s.won) return [`solved in ${moves} moves${best !== undefined ? ` · best ${best}` : ""}`, `solved · ${moves}`, `${moves}`]
  return [`level ${s.level}  moves ${moves}${best !== undefined ? `  best ${best}` : ""}`, `level ${s.level}  moves ${moves}`, `${s.level} · ${moves}`]
}

const NAME = " Liquids "

function draw(surface: Surface, s: State, dark: boolean): RenderElement {
  const look = dark ? DARK : LIGHT
  const c = canvas(s.w, s.h, look.ground)
  const layout = s.w >= MIN_COLUMNS && s.h >= MIN_ROWS ? layoutOf(s.tubes.length, s.w, s.h) : undefined
  if (layout === undefined) {
    smallNote("Make the pane a little bigger to play.", s.w, s.h).forEach((line, y) => write(c, 0, y, line, look.ink))
    return render(surface, c, look.ground)
  }
  for (let x = 0; x < s.w; x++) {
    put(c, x, 0, " ", "", look.frame)
    put(c, x, s.h - 1, " ", "", look.frame)
  }
  drawBoard(c, s, layout, look)
  write(c, 0, 0, NAME, look.ground, look.strong, true)
  const said = status(s).find(text => NAME.length + text.length + 2 <= s.w)
  if (said !== undefined) write(c, s.w - said.length - 1, 0, said, look.strong, look.frame)
  if (s.won && s.anim === null) {
    const first = layout.tiers[0]
    banner(c, 1 + (first?.top ?? 0) / 2, `solved in ${s.history.length} moves`, look)
  }
  const hints = s.won ? WON_HINTS : HINTS
  const hint = hints.find(text => text.length <= s.w) ?? ""
  write(c, 0, s.h - 1, hint, look.ink, look.frame)
  return render(surface, c, look.ground)
}

// ---------- The game ----------

function newLevel(s: State, level: number): void {
  const most = Math.min(MOST_COLOURS, mostColours(s.w, s.h))
  const made = levelOf(planOf(level, most), s.seed + level * 7919)
  s.level = level
  s.start = made.tubes.map(tube => [...tube])
  s.tubes = made.tubes.map(tube => [...tube])
  s.history = []
  s.cursor = 0
  s.selected = -1
  s.hint = null
  s.note = ""
  s.won = false
  s.anim = null
  s.party = 0
}

function restart(s: State): void {
  s.tubes = s.start.map(tube => [...tube])
  s.history = []
  s.selected = -1
  s.hint = null
  s.note = ""
  s.won = false
  s.anim = null
  s.party = 0
}

// A pour from `from` to `to`, if the rules allow it: drawn as a flight.
function tryPour(s: State, from: number, to: number): boolean {
  const done = pour(s.tubes, from, to)
  if (done === undefined) return false
  s.tubes = done.tubes
  s.history.push([from, to, done.amount])
  s.anim = { from, to, color: done.color, amount: done.amount, ms: 0 }
  s.selected = -1
  s.hint = null
  s.note = ""
  s.cursor = to
  if (isSolved(s.tubes)) {
    s.won = true
    const best = s.best[String(s.level)]
    if (best === undefined || s.history.length < best) s.best[String(s.level)] = s.history.length
  }
  return true
}

function undo(s: State): boolean {
  const last = s.history.pop()
  if (last === undefined) return false
  const [from, to, amount] = last
  for (let i = 0; i < amount; i++) {
    const color = s.tubes[to]?.pop()
    if (color !== undefined) s.tubes[from]?.push(color)
  }
  s.anim = null
  s.selected = -1
  s.hint = null
  s.note = ""
  s.won = false
  s.party = 0
  return true
}

// The tube a press lands on: the first press lifts it, the second pours it
// into the tube pressed next, or lifts that one instead when it cannot.
function press(s: State, index: number): boolean {
  if (s.won) return false
  const tube = s.tubes[index]
  if (tube === undefined) return false
  s.cursor = index
  if (s.selected < 0) {
    if (tube.length === 0) return true
    s.selected = index
    return true
  }
  if (s.selected === index) {
    s.selected = -1
    return true
  }
  if (tryPour(s, s.selected, index)) return true
  s.selected = tube.length > 0 ? index : -1
  return true
}

// The hint: the first pour of a solution from here, found a slice at a time.
const searches = new WeakMap<object, { key: string; run: Search }>()

function think(surface: Surface, s: State): void {
  const key = JSON.stringify(s.tubes)
  let held = searches.get(surface)
  if (held === undefined || held.key !== key) {
    held = { key, run: search(s.tubes, 1.5) }
    searches.set(surface, held)
  }
  const answer = held.run.step(HINT_SLICE)
  if (answer === undefined) {
    s.note = "thinking"
    return
  }
  if (answer === "none") {
    s.note = "stuck"
    s.hint = null
    return
  }
  const first = answer[0]
  s.note = ""
  s.hint = first === undefined ? null : [first[0], first[1]]
}

// Finishes a pour still in flight, so the next press acts on the rack as it stands.
function settle(s: State): boolean {
  if (s.anim === null) return false
  s.anim = null
  if (s.won) s.party = PARTY_MS
  return true
}

const LEFT_KEYS = new Set(["left", "a"])
const RIGHT_KEYS = new Set(["right", "d"])
const UP_KEYS = new Set(["up", "w"])
const DOWN_KEYS = new Set(["down", "s"])
const PRESS_KEYS = new Set([" ", "space", "return", "enter"])

function onKey(surface: Surface, s: State, e: ClientKeyEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  const layout = layoutOf(s.tubes.length, s.w, s.h)
  if (layout === undefined) return false
  const settled = settle(s)
  const key = e.key
  if (key === "n" || (s.won && PRESS_KEYS.has(key))) {
    newLevel(s, s.level + 1)
    return true
  }
  if (key === "r") {
    restart(s)
    return true
  }
  if (key === "u") return undo(s) || settled
  if (key === "h") {
    if (s.won) return false
    think(surface, s)
    return true
  }
  const count = s.tubes.length
  if (LEFT_KEYS.has(key) || RIGHT_KEYS.has(key)) {
    s.cursor = (s.cursor + (LEFT_KEYS.has(key) ? -1 : 1) + count) % count
    return true
  }
  if (UP_KEYS.has(key) || DOWN_KEYS.has(key)) {
    // To the nearest tube in the rack above or below.
    const here = spotOf(layout, s.cursor)
    const tier = layout.tiers[here.tier + (UP_KEYS.has(key) ? -1 : 1)]
    if (tier === undefined || tier.count === 0) return settled
    let nearest = tier.first
    for (let i = tier.first; i < tier.first + tier.count; i++) if (Math.abs(spotOf(layout, i).x - here.x) < Math.abs(spotOf(layout, nearest).x - here.x)) nearest = i
    s.cursor = nearest
    return true
  }
  if (PRESS_KEYS.has(key)) return press(s, s.cursor) || settled
  return settled
}

// The tube under a pointer: anywhere in its column of its rack, the gap
// beside it shared with its neighbour.
function tubeAt(layout: Layout, x: number, y: number): number {
  const pixelY = 2 * (y - 1)
  for (const tier of layout.tiers) {
    if (pixelY < tier.top || pixelY >= tier.top + HEAD + layout.th + SHELF) continue
    for (let i = tier.first; i < tier.first + tier.count; i++) {
      const left = tier.left + (i - tier.first) * (layout.tw + layout.gap)
      const reach = Math.floor(layout.gap / 2)
      if (x >= left - reach && x < left + layout.tw + layout.gap - reach) return i
    }
  }
  return -1
}

function onPointer(s: State, e: ClientPointerEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  const layout = layoutOf(s.tubes.length, s.w, s.h)
  if (layout === undefined) return false
  const index = tubeAt(layout, e.x, e.y)
  if (e.type === "move") {
    if (index < 0 || index === s.cursor || s.anim !== null) return false
    s.cursor = index
    return true
  }
  if (e.type !== "down") return false
  const settled = settle(s)
  if (s.won) {
    newLevel(s, s.level + 1)
    return true
  }
  if (e.button === "right" || index < 0) {
    if (s.selected < 0) return settled
    s.selected = -1
    return true
  }
  return press(s, index) || settled
}

// ---------- The clock ----------

// How often the game ticks, or 0 when nothing in it moves by itself.
function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.w < MIN_COLUMNS || s.h < MIN_ROWS) return 0
  return s.anim !== null || s.party > 0 || s.note === "thinking" ? TICK : 0
}

// Each instance's running clock: its interval and what stops it.
const clocks = new WeakMap<object, { ms: number; stop: () => void }>()

function sync(surface: Surface, s: State): void {
  const ms = cadence(s, surface)
  const running = clocks.get(surface)
  if (running?.ms === ms) return
  running?.stop()
  clocks.delete(surface)
  if (ms > 0) clocks.set(surface, { ms, stop: surface.every(ms, () => act(surface, st => tick(surface, st))) })
}

function tick(surface: Surface, s: State): boolean {
  if (!surface.isWindowFocused) return false
  let changed = false
  if (s.anim !== null) {
    s.anim.ms += TICK
    if (s.anim.ms >= POUR_MS) settle(s)
    changed = true
  } else if (s.party > 0) {
    s.party = Math.max(0, s.party - TICK)
    changed = true
  }
  if (s.note === "thinking") {
    think(surface, s)
    changed = true
  }
  return changed
}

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

// ---------- The module ----------

type Asked = { ask: number; seed: number | undefined; dark: boolean; level: number | undefined }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { ask?: unknown; seed?: unknown; dark?: unknown; level?: unknown }) : {}
  // With no word on the window's look, the dark one.
  return {
    ask: typeof p.ask === "number" ? p.ask : 0,
    seed: typeof p.seed === "number" ? p.seed : undefined,
    dark: typeof p.dark === "boolean" ? p.dark : true,
    level: typeof p.level === "number" ? p.level : undefined,
  }
}

function regionOf(props: JsonValue, surface: Surface): [number, number] {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 60
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 22
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

function fresh(asked: Asked, w: number, h: number): State {
  const s: State = {
    ask: asked.ask,
    seed: asked.seed ?? freshSeed(),
    w,
    h,
    level: 1,
    start: [],
    tubes: [],
    history: [],
    cursor: 0,
    selected: -1,
    hint: null,
    note: "",
    won: false,
    best: {},
    anim: null,
    party: 0,
    n: 0,
  }
  newLevel(s, asked.level ?? 1)
  return s
}

const Liquids: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    s = fresh(asked, w, h)
    surface.onKey(e => act(surface, st => onKey(surface, st, e)))
    surface.onPointer(e => act(surface, st => onPointer(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || w !== s.w || h !== s.h) {
    // Play pressed again: level 1 of a new deal. A new size keeps the level.
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    next.w = w
    next.h = h
    if (asked.ask !== next.ask) {
      next.ask = asked.ask
      next.seed = asked.seed ?? (next.seed * 31 + 17) % 2 ** 31
      newLevel(next, 1)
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

export default Liquids
