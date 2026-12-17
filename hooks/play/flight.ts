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

// The flight game of /play, from the flight-cockpit, flight-chase and
// flight-night backdrops (src/PLAY-CONTRACT.md): a course of ten rings to fly
// through for points and time. The arrows pitch and roll the plane, a bank
// turns it, W and S set the throttle; let go and it eases back to level.
//
// The view is pseudo-3D in half-cell pixels, as hooks/play-client.ts draws
// its courts: each pixel is a ray from the eye, turned by the camera's roll,
// pitch and heading, that meets the sky or the ground, so the horizon tilts
// and climbs as the plane does and the fields stream past underneath. Three
// views, each in its backdrop's colors:
//
// - cockpit: from the flight deck, under a frame, over the glare shield's
//   instruments (speed, altitude, heading, throttle, an attitude ball);
// - chase: from behind and above a small two-seater that banks in front of you;
// - night: dark country lit by towns and stars, rings of green lights, a green HUD.
//
// A frame costs one pass over the pixels and a few dozen projections. The
// ground keeps to few colors and goes to haze at a distance, so a row of
// cells stays a handful of runs and the tree stays well under its bounds.

type Variant = "cockpit" | "chase" | "night"
const VARIANTS: readonly Variant[] = ["cockpit", "chase", "night"]
type P2 = [number, number]

const MAX_COLUMNS = 120
const MAX_ROWS = 40
const MIN_COLUMNS = 30
const MIN_ROWS = 12
const TICK = 50
const DT = TICK / 1000
const DEGREE = Math.PI / 180

// The course: ten rings, the first straight ahead, each later one a gentle
// turn and climb or descent from the one before.
const RINGS = 10
const FIRST = 420
const SPACING = 520
const START_ALTITUDE = 300
// Past this far from the next ring, it is given up as missed.
const GIVE_UP = 2600

// Handling.
const ROLL_STEP = 12 * DEGREE
const MOST_ROLL = 60 * DEGREE
const PITCH_STEP = 4 * DEGREE
const MOST_PITCH = 30 * DEGREE
// How fast the plane levels itself once the keys are let go, a second.
const ROLL_RETURN = 45 * DEGREE
const PITCH_RETURN = 8 * DEGREE

type Ring = { x: number; y: number; z: number; heading: number; radius: number }

type Flight = {
  x: number
  y: number
  z: number
  heading: number
  pitch: number
  roll: number
  // Metres a second, and the throttle from 0.2 to 1.
  speed: number
  throttle: number
  rings: Ring[]
  next: number
  hits: number
  score: number
  elapsed: number
  phase: "ready" | "fly" | "crashed" | "done"
  // When the roll and pitch keys were last pressed, on the flight's clock.
  rollAt: number
  pitchAt: number
  // How far past the next ring's plane the plane was on the last tick.
  side: number
  // A word over the view for a moment: a ring flown through or missed.
  word: string
  flash: number
  isBest: boolean
}

type State = {
  variant: Variant
  scene: string
  ask: number
  seed: number
  w: number
  h: number
  dark: boolean
  paused: boolean
  best: Partial<Record<Variant, { score: number; time: number }>>
  flight?: Flight
  n: number
}

type Surface = ClientSurface<State>

// ---------- Helpers ----------

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const toward = (value: number, goal: number, most: number) => (value > goal ? Math.max(goal, value - most) : Math.min(goal, value + most))

function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

// A field's color from its place on the grid, the same every frame.
function hash(i: number, j: number): number {
  let value = Math.imul(i, 374761393) + Math.imul(j, 668265263)
  value = Math.imul(value ^ (value >>> 13), 1274126177)
  return (value ^ (value >>> 16)) >>> 0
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

// A line across the view's middle: the longest of its wordings that fits.
function banner(c: Canvas, top: number, rows: number, wordings: string[], ink: string, ground: string): void {
  const chosen = wordings.find(each => each.length + 2 <= c.w - 2) ?? wordings[wordings.length - 1] ?? ""
  const line = ` ${chosen} `.slice(0, Math.max(0, c.w - 2))
  write(c, Math.max(0, Math.floor((c.w - line.length) / 2)), top + Math.floor(rows / 2), line, ink, ground, true)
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

function blit(c: Canvas, p: Pixels, left: number, top: number): void {
  for (let row = 0; row * 2 < p.h; row++) {
    for (let x = 0; x < p.w; x++) {
      const upper = p.color[row * 2 * p.w + x] ?? ""
      const lower = p.color[(row * 2 + 1) * p.w + x] ?? upper
      if (upper === lower) put(c, left + x, top + row, " ", "", upper)
      else put(c, left + x, top + row, "▀", upper, lower)
    }
  }
}

// A straight line of pixels, a second pixel beside it when thick. Lines that
// run far outside the view are skipped, so a ring passing the eye costs nothing.
function line(p: Pixels, x0: number, y0: number, x1: number, y1: number, color: string, thick: boolean): void {
  const far = 4 * Math.max(p.w, p.h)
  if (Math.abs(x0) > far || Math.abs(x1) > far || Math.abs(y0) > far || Math.abs(y1) > far) return
  const steps = Math.min(600, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))))
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps
    const x = x0 + (x1 - x0) * t
    const y = y0 + (y1 - y0) * t
    plot(p, x, y, color)
    if (thick) {
      plot(p, x + 1, y, color)
      plot(p, x, y + 1, color)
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

// How many runs render will make: the measure of a frame's size.
function runs(c: Canvas): number {
  let count = 0
  for (let y = 0; y < c.h; y++) {
    let fg = ""
    let bg = ""
    let bold = false
    let open = false
    for (let x = 0; x < c.w; x++) {
      const i = y * c.w + x
      const ch = c.ch[i] ?? " "
      const cellFg = c.fg[i] ?? ""
      const cellBg = c.bg[i] ?? ""
      const cellBold = c.bold[i] ?? false
      const isBlank = ch === " "
      const joins = open && cellBg === bg && cellBold === bold && (isBlank || fg === "" || fg === cellFg)
      if (!joins) {
        count++
        open = true
        fg = isBlank ? "" : cellFg
        bg = cellBg
        bold = cellBold
      } else if (!isBlank && fg === "") fg = cellFg
    }
  }
  return count
}

// ---------- The course and the flying ----------

function newFlight(rnd: () => number): Flight {
  const rings: Ring[] = []
  let x = 0
  let y = START_ALTITUDE
  let z = 0
  let heading = 0
  for (let k = 0; k < RINGS; k++) {
    if (k > 0) {
      heading += (rnd() - 0.5) * 2 * 32 * DEGREE
      y = clamp(y + (rnd() - 0.5) * 220, 140, 620)
    }
    const distance = k === 0 ? FIRST : SPACING
    x += Math.sin(heading) * distance
    z += Math.cos(heading) * distance
    rings.push({ x, y, z, heading, radius: k === 0 ? 36 : 28 })
  }
  return { x: 0, y: START_ALTITUDE, z: 0, heading: 0, pitch: 0, roll: 0, speed: 85, throttle: 0.5, rings, next: 0, hits: 0, score: 0, elapsed: 0, phase: "ready", rollAt: 0, pitchAt: 0, side: -FIRST, word: "", flash: 0, isBest: false }
}

// Where a point stands along a ring's axis (past it when positive), and how
// far off its middle across the ring's face.
function ringFrame(ring: Ring, x: number, y: number, z: number): P2 {
  const ax = Math.sin(ring.heading)
  const az = Math.cos(ring.heading)
  const dx = x - ring.x
  const dz = z - ring.z
  return [dx * ax + dz * az, Math.hypot(dx * az - dz * ax, y - ring.y)]
}

function finish(f: Flight, best: State["best"], variant: Variant): void {
  f.phase = "done"
  const record = best[variant]
  f.isBest = record === undefined || f.score > record.score || (f.score === record.score && f.elapsed < record.time)
  if (f.isBest) best[variant] = { score: f.score, time: f.elapsed }
}

function fly(f: Flight, best: State["best"], variant: Variant): void {
  if (f.phase !== "fly") return
  f.elapsed += TICK
  if (f.flash > 0) f.flash--
  // Let go and the plane comes back to level, the wings first.
  if (f.elapsed - f.rollAt > 350) f.roll = toward(f.roll, 0, ROLL_RETURN * DT)
  if (f.elapsed - f.pitchAt > 700) f.pitch = toward(f.pitch, 0, PITCH_RETURN * DT)
  // The throttle sets a speed the plane eases to; a climb costs some of it.
  const goal = 40 + 90 * f.throttle
  f.speed = clamp(f.speed + (goal - f.speed) * 0.8 * DT - 4.9 * Math.sin(f.pitch) * DT, 35, 150)
  // A bank turns it, harder the slower it goes.
  f.heading += clamp((2.2 * 9.8 * Math.tan(f.roll)) / f.speed, -0.7, 0.7) * DT
  const run = f.speed * DT
  f.x += Math.sin(f.heading) * Math.cos(f.pitch) * run
  f.z += Math.cos(f.heading) * Math.cos(f.pitch) * run
  f.y += Math.sin(f.pitch) * run
  if (f.y <= 2) {
    f.y = 2
    f.phase = "crashed"
    return
  }
  const ring = f.rings[f.next]
  if (!ring) return
  const [along, off] = ringFrame(ring, f.x, f.y, f.z)
  const isPast = f.side < 0 && along >= 0
  const isLost = Math.hypot(f.x - ring.x, f.z - ring.z) > GIVE_UP
  if (!isPast && !isLost) {
    f.side = along
    return
  }
  if (isPast && off <= ring.radius) {
    const points = 100 + Math.round(50 * (1 - off / ring.radius))
    f.hits++
    f.score += points
    f.word = `+${points}`
  } else f.word = "missed"
  f.flash = 20
  f.next++
  const following = f.rings[f.next]
  if (following) f.side = ringFrame(following, f.x, f.y, f.z)[0]
  else finish(f, best, variant)
}

function flightKey(s: State, f: Flight, key: string): boolean {
  if (key === "r" || (f.phase !== "fly" && f.phase !== "ready" && (key === "return" || key === "enter" || key === " " || key === "space"))) {
    start(s)
    return true
  }
  if (f.phase === "crashed" || f.phase === "done") return false
  const name = key.length === 1 ? key.toLowerCase() : key
  if (name === "left" || name === "a") {
    f.roll = Math.max(-MOST_ROLL, f.roll - ROLL_STEP)
    f.rollAt = f.elapsed
  } else if (name === "right" || name === "d") {
    f.roll = Math.min(MOST_ROLL, f.roll + ROLL_STEP)
    f.rollAt = f.elapsed
  } else if (name === "up") {
    f.pitch = Math.min(MOST_PITCH, f.pitch + PITCH_STEP)
    f.pitchAt = f.elapsed
  } else if (name === "down") {
    f.pitch = Math.max(-MOST_PITCH, f.pitch - PITCH_STEP)
    f.pitchAt = f.elapsed
  } else if (name === "w") f.throttle = Math.min(1, Math.round((f.throttle + 0.1) * 10) / 10)
  else if (name === "s") f.throttle = Math.max(0.2, Math.round((f.throttle - 0.1) * 10) / 10)
  else if (f.phase === "ready" && (key === "return" || key === "enter" || key === " " || key === "space")) {
    // A plain start.
  } else return false
  if (f.phase === "ready") f.phase = "fly"
  return true
}

// Each view flies its own course, the same every time, so a best time means
// something; a seed in the props (a test's) picks another.

// ---------- The camera ----------

type Camera = { x: number; y: number; z: number; ch: number; sh: number; cp: number; sp: number; cr: number; sr: number; focal: number; cx: number; cy: number }

function cameraOf(x: number, y: number, z: number, heading: number, pitch: number, roll: number, focal: number, cx: number, cy: number): Camera {
  return { x, y, z, ch: Math.cos(heading), sh: Math.sin(heading), cp: Math.cos(pitch), sp: Math.sin(pitch), cr: Math.cos(roll), sr: Math.sin(roll), focal, cx, cy }
}

// A direction in the world into the camera's frame: across, up, ahead.
function view(cam: Camera, dx: number, dy: number, dz: number): [number, number, number] {
  const x1 = dx * cam.ch - dz * cam.sh
  const z1 = dx * cam.sh + dz * cam.ch
  const y2 = dy * cam.cp - z1 * cam.sp
  const z2 = dy * cam.sp + z1 * cam.cp
  return [x1 * cam.cr - y2 * cam.sr, x1 * cam.sr + y2 * cam.cr, z2]
}

// A point in the world to a pixel and its depth, or nothing behind the eye.
function project(cam: Camera, x: number, y: number, z: number): [number, number, number] | undefined {
  const [vx, vy, vz] = view(cam, x - cam.x, y - cam.y, z - cam.z)
  if (vz < 1) return undefined
  return [cam.cx + (cam.focal * vx) / vz, cam.cy - (cam.focal * vy) / vz, vz]
}

// ---------- The looks ----------

type Palette = {
  sky: [string, string, string]
  ridge: string
  fields: string[]
  haze: string
  far: number
  cell: number
  ring: string
  later: string
  frame: string
  bar: string
  text: string
  hint: string
  hud: string
  shade: string
  shadeInk: string
}

// Each backdrop's own colors: the cockpit's sky, land and haze; the chase
// view's patchwork countryside; the night's dark country and its lights.
const LOOKS: Record<Variant, Palette> = {
  cockpit: {
    sky: ["#4f87c4", "#9fc3e3", "#d9e7ef"],
    ridge: "#b2c2d0",
    fields: ["#8ba46d", "#6a8a4f", "#93aa6e", "#7a9a58"],
    haze: "#c2ccb4",
    far: 2600,
    cell: 190,
    // The route's magenta, as the cockpit's navigation display draws it.
    ring: "#e05bd6",
    later: "#f4f6f8",
    frame: "#1b2026",
    bar: "#1d232b",
    text: "#e8ecf1",
    hint: "#8d99a6",
    hud: "#43d17a",
    shade: "#0c0f13",
    shadeInk: "#e8ecf1",
  },
  chase: {
    sky: ["#7fb0de", "#b8d4ea", "#dbe6ee"],
    ridge: "#a9bccb",
    fields: ["#b9c784", "#86a85a", "#c9b97e", "#a3bf6d", "#7a9b52", "#d2c58e"],
    haze: "#d3dfd8",
    far: 2400,
    cell: 170,
    ring: "#f5c842",
    later: "#fbfaf6",
    frame: "#3a4652",
    bar: "#dfe6df",
    text: "#2c3742",
    hint: "#5a6772",
    hud: "#2c3742",
    shade: "#2c3742",
    shadeInk: "#f4f6f2",
  },
  night: {
    sky: ["#04060f", "#0c1430", "#2a2a44"],
    ridge: "#0b1020",
    fields: ["#070a14"],
    haze: "#0a0e1c",
    far: 3000,
    cell: 1000,
    ring: "#53f08a",
    later: "#fff2d6",
    frame: "#0a0f1e",
    bar: "#0c1222",
    text: "#c9d3e6",
    hint: "#7f8aa3",
    hud: "#53f08a",
    shade: "#c9d3e6",
    shadeInk: "#0a0f1e",
  },
}

// The plane from behind, in the chase view's colors.
const PLANE = { wing: "#f1eee6", stripe: "#d9633a", body: "#e9e5db", canopy: "#2b3a48", red: "#ff5a4e", green: "#4ee08a" }

// Sky above the horizon in three bands by height, a ridge of far hills along
// it, and the ground below as fields that go to haze far off. `coarse`
// doubles the fields' size, for a frame that would otherwise run long.
function paint(p: Pixels, cam: Camera, look: Palette, coarse: number): void {
  const cell = look.cell * coarse
  const far2 = (look.far / coarse) ** 2
  const fields = look.fields
  const [top, middle, low] = look.sky
  const dwx = cam.cr * cam.ch + cam.sr * cam.sp * cam.sh
  const dwy = -cam.sr * cam.cp
  const dwz = -cam.cr * cam.sh + cam.sr * cam.sp * cam.ch
  for (let py = 0; py < p.h; py++) {
    const vy = cam.cy - (py + 0.5)
    const vx = 0.5 - cam.cx
    // The ray through this row's first pixel, undone through roll, pitch
    // and heading; along the row it changes by a fixed step.
    const x1 = vx * cam.cr + vy * cam.sr
    const y1 = -vx * cam.sr * cam.cp + vy * cam.cr * cam.cp + cam.focal * cam.sp
    const z1 = vx * cam.sr * cam.sp - vy * cam.cr * cam.sp + cam.focal * cam.cp
    let wx = x1 * cam.ch + z1 * cam.sh
    let wy = y1
    let wz = -x1 * cam.sh + z1 * cam.ch
    const row = py * p.w
    for (let px = 0; px < p.w; px++, wx += dwx, wy += dwy, wz += dwz) {
      let color: string
      if (wy > 0) {
        const flat = wx * wx + wz * wz
        const rise = (wy * wy) / (flat + wy * wy)
        if (rise > 0.16) color = top
        else if (rise > 0.02) color = middle
        else {
          // Far hills: a height by bearing, the same however the plane turns.
          const bearing = Math.atan2(wx, wz)
          const hill = 0.035 + 0.02 * Math.sin(3 * bearing + 1) + 0.012 * Math.sin(7 * bearing + 2) + 0.006 * Math.sin(13 * bearing)
          color = wy * wy < hill * hill * flat ? look.ridge : low
        }
      } else {
        const t = cam.y / -wy
        const flat = (wx * wx + wz * wz) * t * t
        if (flat > far2 || fields.length === 1) color = flat > far2 * 0.55 ? look.haze : (fields[0] ?? look.haze)
        else {
          const gx = cam.x + wx * t
          const gz = cam.z + wz * t
          color = fields[hash(Math.floor(gx / cell), Math.floor(gz / cell)) % fields.length] ?? look.haze
        }
      }
      p.color[row + px] = color
    }
  }
}

// The night's lights: towns along the course, strung on a few streets, and
// a scatter of farms; the same every frame.
type Light = [number, number, string]
const TOWN = ["#ffcf87", "#ffb45c", "#e8eefc", "#ffe2b0"]

function lightsOf(f: Flight): Light[] {
  const rnd = seeded(Math.round(f.rings[0]?.x ?? 0) + 7919 * RINGS)
  const out: Light[] = []
  for (const ring of f.rings) {
    const side = rnd() < 0.5 ? -1 : 1
    const cx = ring.x + Math.cos(ring.heading) * side * (260 + rnd() * 400)
    const cz = ring.z - Math.sin(ring.heading) * side * (260 + rnd() * 400)
    for (let k = 0; k < 14; k++) {
      const street = Math.floor(k / 5)
      out.push([cx + (k % 5) * 45 - 90 + street * 20, cz + street * 70 - 70 + rnd() * 20, TOWN[k % TOWN.length] ?? "#ffcf87"])
    }
    for (let k = 0; k < 5; k++) out.push([ring.x + (rnd() - 0.5) * 2400, ring.z + (rnd() - 0.5) * 2400, "#ff9f43"])
  }
  return out
}

function stars(p: Pixels, cam: Camera, seed: number): void {
  const rnd = seeded(seed)
  for (let k = 0; k < 90; k++) {
    const bearing = rnd() * Math.PI * 2
    const height = 0.04 + rnd() * 1.3
    const [vx, vy, vz] = view(cam, Math.cos(height) * Math.sin(bearing), Math.sin(height), Math.cos(height) * Math.cos(bearing))
    if (vz <= 0.05) continue
    plot(p, cam.cx + (cam.focal * vx) / vz, cam.cy - (cam.focal * vy) / vz, k % 3 === 0 ? "#dfe6f5" : "#8f9ab5")
  }
}

// A ring as a loop of points: a line between them by day, lights by night.
function drawRing(p: Pixels, cam: Camera, ring: Ring, color: string, isNight: boolean): void {
  const points = 24
  const rx = Math.cos(ring.heading)
  const rz = -Math.sin(ring.heading)
  const middle = project(cam, ring.x, ring.y, ring.z)
  const isNear = middle !== undefined && (cam.focal * ring.radius) / middle[2] > 14
  let last: [number, number, number] | undefined
  for (let k = 0; k <= points; k++) {
    const angle = (k / points) * Math.PI * 2
    const at = project(cam, ring.x + rx * Math.cos(angle) * ring.radius, ring.y + Math.sin(angle) * ring.radius, ring.z + rz * Math.cos(angle) * ring.radius)
    if (isNight) {
      if (at && k < points) {
        plot(p, at[0], at[1], color)
        if (isNear) plot(p, at[0] + 1, at[1], color)
      }
    } else if (at && last) line(p, last[0], last[1], at[0], at[1], color, isNear)
    last = at
  }
}

// The two-seater from behind and a little above, banked by `bank`.
function drawPlane(p: Pixels, x: number, y: number, bank: number, scale: number): void {
  const c = Math.cos(bank)
  const s = Math.sin(bank)
  const at = (u: number, v: number): P2 => [x + (u * c - v * s) * scale, y + (u * s + v * c) * scale]
  const segment = (u0: number, v0: number, u1: number, v1: number, color: string) => {
    const [ax, ay] = at(u0, v0)
    const [bx, by] = at(u1, v1)
    line(p, ax, ay, bx, by, color, scale > 1.6)
  }
  segment(-14, 0, 14, 0, PLANE.wing)
  segment(-14, 0, -11, 0, PLANE.stripe)
  segment(11, 0, 14, 0, PLANE.stripe)
  segment(-5, 3, 5, 3, PLANE.wing)
  segment(0, 3, 0, -2, PLANE.stripe)
  segment(-1, 0, 1, 0, PLANE.body)
  segment(-1, 1, 1, 1, PLANE.body)
  const [cx, cy] = at(0, -1)
  plot(p, cx, cy, PLANE.canopy)
  const [lx, ly] = at(-14, 0)
  const [gx, gy] = at(14, 0)
  plot(p, lx, ly, PLANE.red)
  plot(p, gx, gy, PLANE.green)
}

// ---------- Drawing a frame ----------

const knots = (speed: number) => Math.round(speed * 1.944)
const feet = (altitude: number) => Math.round(altitude * 3.281)
const compass = (heading: number) => String(Math.round(((((heading / DEGREE) % 360) + 360) % 360) || 360)).padStart(3, "0")
const seconds = (ms: number) => (ms / 1000).toFixed(1)

// The eye for a view `columns` wide and `rows` tall: the pilot's, or for the
// chase view one behind and above the plane, rolled half as far, so the plane
// banks in front of you and the horizon tilts with it.
function cameraFor(f: Flight, variant: Variant, columns: number, rows: number): Camera {
  const focal = columns * 0.62
  const cx = columns / 2
  if (variant === "chase") {
    const back = 26
    const up = 7
    const fx = Math.sin(f.heading) * Math.cos(f.pitch)
    const fy = Math.sin(f.pitch)
    const fz = Math.cos(f.heading) * Math.cos(f.pitch)
    const ux = -Math.sin(f.heading) * Math.sin(f.pitch)
    const uy = Math.cos(f.pitch)
    const uz = -Math.cos(f.heading) * Math.sin(f.pitch)
    return cameraOf(f.x - fx * back + ux * up, f.y - fy * back + uy * up, f.z - fz * back + uz * up, f.heading, f.pitch - 0.1, f.roll * 0.5, focal, cx, rows * 2 * 0.4)
  }
  return cameraOf(f.x, f.y, f.z, f.heading, f.pitch, f.roll, focal, cx, rows * 2 * 0.45)
}

// The view's pixels, laid out for a region `columns` wide and `rows` tall.
function scene(f: Flight, variant: Variant, columns: number, rows: number, coarse: number): Pixels {
  const look = LOOKS[variant]
  const p = pixels(columns, rows * 2, look.haze)
  const cx = columns / 2
  const cam = cameraFor(f, variant, columns, rows)
  paint(p, cam, look, coarse)
  const isNight = variant === "night"
  if (isNight) {
    stars(p, cam, 4242)
    for (const [x, z, color] of lightsOf(f)) {
      const at = project(cam, x, 0, z)
      if (at && at[2] < 5000) plot(p, at[0], at[1], color)
    }
  }
  // The next three rings, far first; the next in its color, the others pale.
  const ahead = f.rings.slice(f.next, f.next + 3).map((ring, k) => [ring, k] as const)
  for (let i = ahead.length - 1; i >= 0; i--) {
    const [ring, k] = ahead[i] ?? []
    if (ring) drawRing(p, cam, ring, k === 0 ? look.ring : look.later, isNight)
  }
  if (variant === "chase") {
    // Where the plane really is, at its true size (ten metres of wing), so
    // a ring is flown through on screen exactly when it is in the air.
    const at = project(cam, f.x, f.y, f.z)
    if (at) drawPlane(p, at[0], at[1], f.roll * 0.5, Math.max(0.6, (cam.focal * 10) / at[2] / 28))
  } else {
    // The aircraft symbol at the middle, as the flight display draws it.
    const mark = isNight ? look.hud : "#f5c842"
    const y = cam.cy
    line(p, cx - 7, y, cx - 3, y, mark, false)
    line(p, cx + 3, y, cx + 7, y, mark, false)
    plot(p, cx, y, mark)
  }
  if (variant === "cockpit") {
    // The windscreen's frame: a brow across the top, posts down the sides.
    for (let x = 0; x < columns; x++) {
      const brow = 1 + Math.round(2 * Math.abs(x / columns - 0.5))
      for (let y = 0; y < brow; y++) plot(p, x, y, look.frame)
    }
    for (let y = 0; y < rows * 2; y++) {
      plot(p, 0, y, look.frame)
      plot(p, columns - 1, y, look.frame)
    }
  }
  return p
}

// Where the next ring is when it is off the view: an arrow at that edge.
function pointer(c: Canvas, f: Flight, variant: Variant, top: number, rows: number): void {
  const ring = f.rings[f.next]
  if (!ring || f.phase === "done") return
  const look = LOOKS[variant]
  const columns = c.w
  const cam = cameraFor(f, variant, columns, rows)
  const at = project(cam, ring.x, ring.y, ring.z)
  if (at && at[0] >= 0 && at[0] < columns && at[1] >= 0 && at[1] < rows * 2) return
  const [vx, vy] = view(cam, ring.x - cam.x, ring.y - cam.y, ring.z - cam.z)
  const across = vx
  const down = -vy * 2
  const x = Math.abs(across) >= Math.abs(down) ? (across < 0 ? 0 : columns - 1) : clamp(Math.round(columns / 2 + (across / Math.max(1, Math.abs(down))) * (rows / 2)), 0, columns - 1)
  const y = Math.abs(across) >= Math.abs(down) ? clamp(Math.round(rows / 2 + (down / Math.max(1, Math.abs(across))) * (columns / 4)), 0, rows - 1) : down < 0 ? 0 : rows - 1
  const arrow = Math.abs(across) >= Math.abs(down) ? (across < 0 ? "◀" : "▶") : down < 0 ? "▲" : "▼"
  // On the frame's dark, not the view: magenta on the fields read at 1:1.
  put(c, x, top + y, arrow, look.ring, look.frame, true)
}

// The glare shield's instruments, in the cockpit's colors: an attitude ball,
// speed, altitude, heading, the throttle and the next ring.
function panel(c: Canvas, f: Flight, top: number, rows: number): void {
  const ground = "#1b2026"
  for (let y = top; y < top + rows; y++) for (let x = 0; x < c.w; x++) put(c, x, y, " ", "", ground)
  const ball = pixels(10, rows * 2, "#7a4d29")
  const cr = Math.cos(f.roll)
  const sr = Math.sin(f.roll)
  const cp = Math.cos(f.pitch)
  const sp = Math.sin(f.pitch)
  for (let v = 0; v < ball.h; v++)
    for (let u = 0; u < ball.w; u++) {
      const vx = u + 0.5 - ball.w / 2
      const vy = ball.h / 2 - (v + 0.5)
      if (-vx * sr * cp + vy * cr * cp + 4 * sp > 0) plot(ball, u, v, "#3a78bf")
    }
  plot(ball, 4, ball.h / 2, "#f5c842")
  plot(ball, 5, ball.h / 2, "#f5c842")
  blit(c, ball, 1, top)
  const label = "#8d99a6"
  const value = "#e8ecf1"
  const ring = f.rings[f.next]
  const parts: [string, string][] = [
    ["SPD ", `${knots(f.speed)}`],
    ["ALT ", `${feet(f.y)}`],
    ["HDG ", compass(f.heading)],
    ["THR ", `${"■".repeat(Math.round(f.throttle * 10))}${"□".repeat(10 - Math.round(f.throttle * 10))}`],
    ["RING ", ring ? `${Math.round(Math.hypot(ring.x - f.x, ring.y - f.y, ring.z - f.z))} m` : "-"],
  ]
  let x = 13
  let y = top
  for (const [name, text] of parts) {
    const width = name.length + text.length + 3
    if (x + width > c.w) {
      if (y + 1 >= top + rows) break
      y++
      x = 13
    }
    write(c, x, y, name, label, ground)
    write(c, x + name.length, y, text, name === "THR " ? "#43d17a" : name === "RING " ? "#e05bd6" : value, ground, true)
    x += width
  }
}

// The night's head-up display, in green over the view, each readout on a
// strip of the night's dark so a ring's lights or the ground never wash it out.
function hud(c: Canvas, f: Flight, top: number, color: string, backing: string): void {
  const readout = (x: number, y: number, text: string) => write(c, x, y, ` ${text} `, color, backing, true)
  const speed = `${knots(f.speed)} KT`
  const altitude = `${feet(f.y)} FT`
  const heading = `HDG ${compass(f.heading)}`
  const throttle = `THR ${Math.round(f.throttle * 100)}%`
  const left = Math.max(speed.length, altitude.length)
  const right = Math.max(heading.length, throttle.length)
  readout(1, top + 1, speed.padEnd(left))
  readout(1, top + 2, altitude.padEnd(left))
  readout(Math.max(0, c.w - right - 3), top + 1, heading.padStart(right))
  readout(Math.max(0, c.w - right - 3), top + 2, throttle.padStart(right))
}

function drawFlight(c: Canvas, s: State, f: Flight): string {
  const look = LOOKS[s.variant]
  const top = 1
  const board = c.h - 2
  const panelRows = s.variant === "cockpit" && board >= 10 ? 2 : 0
  const rows = board - panelRows
  // Coarser fields when the finest would make too many runs to draw.
  for (const coarse of [1, 2, 4]) {
    blit(c, scene(f, s.variant, c.w, rows, coarse), 0, top)
    if (coarse === 4 || runs(c) < 800) break
  }
  if (panelRows > 0) panel(c, f, top + rows, panelRows)
  if (s.variant === "night") hud(c, f, top, look.hud, look.frame)
  pointer(c, f, s.variant, top, rows)
  if (f.flash > 0 && f.word !== "") {
    const word = ` ${f.word} `
    write(c, Math.floor((c.w - word.length) / 2), top + 2, word, f.word === "missed" ? "#ffffff" : look.shadeInk, f.word === "missed" ? "#b3402f" : look.shade, true)
  }
  const record = s.best[s.variant]
  if (s.paused) banner(c, top, rows, ["paused · p resumes"], look.shadeInk, look.shade)
  else if (f.phase === "ready") banner(c, top, rows, ["fly through the rings · an arrow or W starts", "an arrow starts"], look.shadeInk, look.shade)
  else if (f.phase === "crashed") banner(c, top, rows, ["you flew into the ground · r flies again", "crashed · r"], look.shadeInk, look.shade)
  else if (f.phase === "done") {
    const result = `${f.hits}/${RINGS} rings · ${f.score} points · ${seconds(f.elapsed)} s`
    const verdict = f.isBest ? " · a best" : record ? ` · best ${record.score}` : ""
    banner(c, top, rows, [`${result}${verdict} · r flies again`, `${result} · r`, `${f.score} points · r`], look.shadeInk, look.shade)
  }
  return look.haze
}

function status(s: State, f: Flight, width: number): string {
  const record = s.best[s.variant]
  const names: Record<Variant, string> = { cockpit: "Flight", chase: "Chase flight", night: "Night flight" }
  return fit([names[s.variant], `rings ${f.hits}/${RINGS}`, `${f.score} pts`, `${seconds(f.elapsed)} s`, record ? `best ${record.score}` : "best -", `next ${Math.min(f.next + 1, RINGS)}`], width)
}

const HINTS = ["↑↓ pitch · ←→ roll to turn · W/S throttle · fly through the rings · r restarts · p pauses", "↑↓ pitch · ←→ roll · W/S throttle · r restarts · p pauses", "↑↓ pitch · ←→ roll · W/S throttle · r", "arrows · W/S · r"]

const isTooSmall = (s: State) => s.w < MIN_COLUMNS || s.h < MIN_ROWS

function draw(surface: Surface, s: State): RenderElement {
  const look = LOOKS[s.variant]
  // The rows around the view follow the window's look; the view keeps its scene's.
  const bar = s.dark ? (s.variant === "chase" ? "#1d232b" : look.bar) : s.variant === "chase" ? look.bar : "#e7ecef"
  const ink = s.dark ? (s.variant === "chase" ? "#e8ecf1" : look.text) : s.variant === "chase" ? look.text : "#2c3742"
  const hint = s.dark ? "#8d99a6" : "#5a6772"
  const c = canvas(s.w, s.h, bar)
  if (isTooSmall(s) || !s.flight) {
    smallNote("Make the pane a little bigger to fly.", s.w, s.h).forEach((line, y) => write(c, 0, y, line, ink))
    return render(surface, c, bar)
  }
  const ground = drawFlight(c, s, s.flight)
  for (let x = 0; x < s.w; x++) {
    put(c, x, 0, " ", "", bar)
    put(c, x, s.h - 1, " ", "", bar)
  }
  write(c, 1, 0, status(s, s.flight, s.w - 2), ink, bar, true)
  write(c, 1, s.h - 1, HINTS.find(each => each.length <= s.w - 2) ?? (HINTS[HINTS.length - 1] ?? "").slice(0, s.w - 2), hint, bar)
  return render(surface, c, ground)
}

// ---------- The clock ----------

function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.paused || isTooSmall(s)) return 0
  return s.flight?.phase === "fly" ? TICK : 0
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
  if (!surface.isWindowFocused || s.paused || !s.flight || s.flight.phase !== "fly") return false
  fly(s.flight, s.best, s.variant)
  return true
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

// The state's own stream: every course, the first one too.
function random(s: { seed: number }): () => number {
  return () => {
    let t = (s.seed = (s.seed + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function onKey(s: State, e: ClientKeyEvent): boolean {
  if (isTooSmall(s) || !s.flight) return false
  if (e.key === "p" && (s.flight.phase === "fly" || s.paused)) {
    s.paused = !s.paused
    return true
  }
  if (s.paused) {
    if (e.key !== "r") return false
    s.paused = false
  }
  return flightKey(s, s.flight, e.key)
}

// ---------- The module ----------

type Asked = { variant: Variant; scene: string; ask: number; dark: boolean; seed: number | undefined }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as Record<string, JsonValue | undefined>) : {}
  const scene = typeof p.scene === "string" ? p.scene : ""
  const variant = VARIANTS.find(each => each === p.game) ?? VARIANTS.find(each => scene === `flight-${each}`) ?? "cockpit"
  return { variant, scene, ask: typeof p.ask === "number" ? p.ask : 0, dark: p.dark !== false, seed: typeof p.seed === "number" ? p.seed : undefined }
}

function regionOf(props: JsonValue, surface: Surface): P2 {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 72
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 22
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

// A fresh course from the state's own stream, so every flight, and every r,
// flies a new one.
function start(s: State): void {
  s.flight = newFlight(random(s))
  s.paused = false
}

const Play: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    s = { variant: asked.variant, scene: asked.scene, ask: asked.ask, seed: asked.seed ?? freshSeed(), w, h, dark: asked.dark, paused: false, best: {}, n: 0 }
    start(s)
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || asked.variant !== s.variant || asked.scene !== s.scene || asked.dark !== s.dark || w !== s.w || h !== s.h) {
    // Play pressed again or another view: a new flight. A new size or look
    // only redraws: the flight goes on.
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    const isNew = asked.ask !== next.ask || asked.variant !== next.variant || asked.scene !== next.scene
    next.ask = asked.ask
    next.variant = asked.variant
    next.scene = asked.scene
    next.dark = asked.dark
    next.w = w
    next.h = h
    if (isNew) start(next)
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
