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

// The card games of the Game Night backdrops (src/themes/game-night.ts),
// played by hand on a felt table in the backdrop's palette, light or dark with
// the window. The rules and bots come from an earlier web version of these
// games, copied here because a surface module takes no runtime imports:
//
// Hold'em: no-limit, you against three to five bots, blinds that rise every
// ten hands, every street, side pots, and a showdown that names each hand.
// Blackjack: a six-deck shoe, the dealer peeks and stands on every 17, 3:2 for
// a blackjack, double on any two cards, split once.
// Teen Patti: three cards, blind or seen, chaal, show and sideshow, the boot
// doubling every five rounds.
//
// Hold'em and Teen Patti play to the last chips: a seat that runs out is out
// in the place it finished, everyone else plays on, and the table ends when
// one player holds every chip. If you go out first, the bots play on at a
// quicker pace while you watch, Enter skips to the result and r deals a new
// table.
// Solitaire: Klondike, drawing one or three, by keys or by dragging, with undo
// and an auto-complete once every card is face up.
//
// Chips are play money only: a session count starts at 1,000, a table takes
// its buy-in from it and gives back what is left, and the best count is kept.
// Nothing here buys, sells or pays out anything.

type GameId = "holdem" | "blackjack" | "teen-patti" | "solitaire"
const GAMES: readonly GameId[] = ["holdem", "blackjack", "teen-patti", "solitaire"]
const TITLES: Record<GameId, string> = { holdem: "Hold'em", blackjack: "Blackjack", "teen-patti": "Teen Patti", solitaire: "Solitaire" }

export const MIN_COLUMNS = 56
export const MIN_ROWS = 22
const MAX_COLUMNS = 120
const MAX_ROWS = 40
// A fresh session's chips, and a table's buy-in (the web version's starting stack).
export const STARTING_CHIPS = 1000

const fill = <T>(count: number, value: T): T[] => new Array<T>(count).fill(value)
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0)
const at = (list: readonly number[], index: number): number => list[index] ?? 0
const flag = (list: readonly boolean[], index: number): boolean => list[index] ?? false
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const grouped = (value: number) => Math.round(value).toLocaleString("en-US")

// ---------- Randomness (as the web version's) ----------

export type Rng = { next: () => number; int: (count: number) => number; pick: <T>(items: readonly T[]) => T; shuffle: <T>(items: readonly T[]) => T[] }

export function hashSeed(...parts: string[]): number {
  let hash = 2166136261
  for (const character of parts.join("|")) {
    hash ^= character.codePointAt(0) ?? 0
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

// The web version's makeRng, over a holder whose seed it advances, so a game's state
// carries its own randomness and a test can replay it.
function rngOver(holder: { seed: number }): Rng {
  const next = () => {
    holder.seed = (holder.seed + 0x6d2b79f5) >>> 0
    let mixed = holder.seed
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
  const int = (count: number) => Math.floor(next() * count)
  const pick = <T>(items: readonly T[]): T => items[int(items.length)] as T
  const shuffle = <T>(items: readonly T[]): T[] => {
    const copy = items.slice()
    for (let index = copy.length - 1; index > 0; index--) {
      const other = int(index + 1)
      const swap = copy[index] as T
      copy[index] = copy[other] as T
      copy[other] = swap
    }
    return copy
  }
  return { next, int, pick, shuffle }
}

export const makeRng = (seed: number): Rng => rngOver({ seed: seed >>> 0 })

// ---------- Drawing in cells ----------

type Canvas = { w: number; h: number; ch: string[]; fg: string[]; bg: string[]; bold: boolean[] }

function canvas(w: number, h: number, bg: string): Canvas {
  const size = w * h
  return { w, h, ch: fill(size, " "), fg: fill(size, ""), bg: fill(size, bg), bold: fill(size, false) }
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
  let k = 0
  for (const ch of text) put(c, x + k++, y, ch, fg, bg, bold)
}

const widthOf = (text: string) => [...text].length

function center(c: Canvas, cx: number, y: number, text: string, fg: string, bg?: string, bold?: boolean): void {
  write(c, Math.round(cx - widthOf(text) / 2), y, text, fg, bg, bold)
}

function fillRect(c: Canvas, x: number, y: number, w: number, h: number, bg: string): void {
  for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) put(c, col, row, " ", "", bg, false)
}

// ---------- The desktop's cells (hooks/play/puzzles.ts) ----------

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

const shade = (color: string, index: number) => parseInt(color.slice(index, index + 2), 16)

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
    const rowStart = y * c.w
    let isSplit = false
    let hasGlyph = false
    const counts = new Map<string, number>()
    for (let x = 0; x < c.w; x++) {
      const i = rowStart + x
      if (!isPixel(c.ch[i] ?? " ")) hasGlyph = true
      const up = upperOf(i)
      const down = lowerOf(i)
      if (up !== down) isSplit = true
      counts.set(up, (counts.get(up) ?? 0) + 1)
      counts.set(down, (counts.get(down) ?? 0) + 1)
    }
    let common = ground
    let most = -1
    for (const [color, count] of counts) {
      if (count > most) {
        most = count
        common = color
      }
    }
    const colorAt = (x: number) => {
      const i = rowStart + x
      if (!isPixel(c.ch[i] ?? " ")) return groundOf(i)
      const up = upperOf(i)
      return up === common ? lowerOf(i) : up
    }
    const cells = (from: number, to: number, color: string): RenderElement => {
      size += 76
      nodes++
      const spans: { text: string; ink: string; bold: boolean }[] = []
      let any = false
      for (let x = from; x < to; x++) {
        const i = rowStart + x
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
      rows.push(Box({ flexDirection: "column", height: 1, children: [halfRow(0, c.w, x => upperOf(rowStart + x)), halfRow(0, c.w, x => lowerOf(rowStart + x))] }))
    } else if (isSplit && step.halves) {
      const kinds: boolean[] = []
      for (let x = 0; x < c.w; x++) kinds.push(!isPixel(c.ch[rowStart + x] ?? " "))
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < c.w; k++) {
          const x = pass === 0 ? k : c.w - 1 - k
          const near = x + (pass === 0 ? -1 : 1)
          const i = rowStart + x
          if (kinds[x] || near < 0 || near >= c.w || !kinds[near]) continue
          if (upperOf(i) === lowerOf(i) && upperOf(i) === groundOf(rowStart + near)) kinds[x] = true
        }
      }
      const parts: RenderElement[] = []
      let start = 0
      for (let x = 1; x <= c.w; x++) {
        if (x < c.w && kinds[x] === kinds[start]) continue
        if (kinds[start]) parts.push(...runs(start, x, k => groundOf(rowStart + k), cells))
        else {
          size += 86
          nodes++
          parts.push(Box({ flexDirection: "column", width: x - start, height: 1, children: [halfRow(start, x, k => upperOf(rowStart + k)), halfRow(start, x, k => lowerOf(rowStart + k))] }))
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

// From src/themes/game-night.ts: a walnut room, green baize inside a padded
// rail, ivory cards with red and near-black suits, blue backs and gold trim.
export type Look = {
  ground: string
  bar: string
  ink: string
  dim: string
  felt: string
  feltEdge: string
  rail: string
  railLight: string
  feltInk: string
  feltDim: string
  card: string
  cardDim: string
  cardHi: string
  cardHeld: string
  red: string
  black: string
  back: string
  backAlt: string
  slot: string
  gold: string
  goldInk: string
  win: string
  lose: string
  button: string
  buttonInk: string
}

export const LOOKS: Record<"light" | "dark", Look> = {
  light: {
    ground: "#e9dfcc",
    bar: "#d9ccb2",
    ink: "#2b2419",
    dim: "#76695a",
    felt: "#2f7a50",
    feltEdge: "#296b46",
    rail: "#7a4b2a",
    railLight: "#93603a",
    feltInk: "#f4efdd",
    feltDim: "#b8d6c1",
    card: "#fffdf6",
    cardDim: "#d9d4c6",
    cardHi: "#ffe9a8",
    cardHeld: "#cfe2ff",
    red: "#c42f3a",
    black: "#1c1b20",
    back: "#2f5596",
    backAlt: "#3b66ad",
    slot: "#25633f",
    gold: "#e2b23e",
    goldInk: "#2b2010",
    win: "#ffd866",
    lose: "#f0a29a",
    button: "#f4efdd",
    buttonInk: "#1f3b2a",
  },
  dark: {
    ground: "#16130f",
    bar: "#221d17",
    ink: "#ece4d2",
    dim: "#9b917f",
    felt: "#1f5a3b",
    feltEdge: "#1a4d33",
    rail: "#4f321d",
    railLight: "#654127",
    feltInk: "#efe9d6",
    feltDim: "#9fc2ab",
    card: "#f3eee2",
    cardDim: "#a9a597",
    cardHi: "#ffe39a",
    cardHeld: "#bcd6ff",
    red: "#c8323e",
    black: "#1d1c21",
    back: "#2a4c86",
    backAlt: "#355b9c",
    slot: "#184a30",
    gold: "#d9aa3c",
    goldInk: "#211808",
    win: "#ffd866",
    lose: "#e59a92",
    button: "#e9e3cf",
    buttonInk: "#173022",
  },
}

// ---------- Cards ----------

// A card is 0..51, suit = floor(card / 13) in the order spades, hearts,
// diamonds, clubs. Hold'em and Teen Patti count rank 0 as a two and 12 as an
// ace; Blackjack and Klondike count 0 as an ace and 12 as a king.
export const SUITS = ["♠", "♥", "♦", "♣"]
const HIGH_LABELS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"]
const LOW_LABELS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"]
const suitOfCard = (card: number) => Math.floor(card / 13)
const isRedCard = (card: number) => suitOfCard(card) === 1 || suitOfCard(card) === 2

export type Face = { label: string; suit: number }
export const faceOf = (card: number, aceLow: boolean): Face => ({ label: (aceLow ? LOW_LABELS : HIGH_LABELS)[card % 13] ?? "?", suit: suitOfCard(card) })
export const cardText = (card: number, aceLow: boolean) => {
  const face = faceOf(card, aceLow)
  return `${face.label}${SUITS[face.suit] ?? ""}`
}

type CardLook = "face" | "dim" | "hi" | "held"

// One card at (x, y), `rows` of it showing: the rank and suit in its top left,
// the suit in the middle, and the rank and suit again in its bottom right, so
// a covered card still reads by its top row.
function drawCard(c: Canvas, look: Look, x: number, y: number, cw: number, rows: number, card: number, aceLow: boolean, tone: CardLook = "face", height = 3): void {
  const bg = tone === "dim" ? look.cardDim : tone === "hi" ? look.cardHi : tone === "held" ? look.cardHeld : look.card
  const ink = isRedCard(card) ? look.red : look.black
  const face = faceOf(card, aceLow)
  const corner = `${face.label}${SUITS[face.suit] ?? ""}`
  const suit = SUITS[face.suit] ?? ""
  for (let row = 0; row < Math.min(rows, height); row++) {
    for (let col = 0; col < cw; col++) put(c, x + col, y + row, " ", "", bg, false)
    if (row === 0) write(c, x, y, corner, ink, bg, true)
    else if (row === height - 1) write(c, x + cw - widthOf(corner), y + row, corner, ink, bg, true)
    else write(c, x + Math.floor((cw - 1) / 2), y + row, suit, ink, bg, false)
  }
}

// A face-down card: the blue back with a lighter panel inside.
function drawBack(c: Canvas, look: Look, x: number, y: number, cw: number, rows: number, height = 3, alt = false): void {
  for (let row = 0; row < Math.min(rows, height); row++) {
    for (let col = 0; col < cw; col++) {
      const inner = height >= 3 && row > 0 && row < height - 1 && col > 0 && col < cw - 1
      put(c, x + col, y + row, " ", "", inner !== alt ? look.backAlt : look.back, false)
    }
  }
}

// An empty place for a card, with a faint mark in it.
function drawSlot(c: Canvas, look: Look, x: number, y: number, cw: number, height: number, mark: string, tone: "slot" | "hi" = "slot"): void {
  const bg = tone === "hi" ? look.cardHi : look.slot
  fillRect(c, x, y, cw, height, bg)
  if (mark !== "") write(c, x + Math.floor((cw - widthOf(mark)) / 2), y + Math.floor((height - 1) / 2), mark, tone === "hi" ? look.goldInk : look.feltDim, bg)
}

// The table: baize inside a rail, an ellipse drawn in half-cell pixels so its
// edge is smooth, filling rows top..bottom.
function drawTable(c: Canvas, look: Look, top: number, bottom: number): void {
  const left = 1
  const right = c.w - 1
  const cx = (left + right) / 2
  const cy = (top + bottom + 1) / 2
  const rx = (right - left) / 2
  const ry = (bottom + 1 - top) / 2
  const colorAt = (x: number, py: number): string | undefined => {
    const dx = (x + 0.5 - cx) / rx
    const dy = (py / 2 + 0.25 - cy) / ry
    const d = Math.sqrt(dx * dx + dy * dy)
    if (d > 1) return undefined
    const railShare = Math.max(1.6 / rx, 0.9 / ry)
    if (d > 1 - railShare * 0.45) return look.rail
    if (d > 1 - railShare) return look.railLight
    if (d > 1 - railShare * 1.8) return look.feltEdge
    return look.felt
  }
  for (let y = top; y <= bottom; y++) {
    for (let x = 0; x < c.w; x++) {
      const upper = colorAt(x, y * 2)
      const lower = colorAt(x, y * 2 + 1)
      if (upper === undefined && lower === undefined) continue
      if (upper === lower) put(c, x, y, " ", "", upper, false)
      else if (upper === undefined) put(c, x, y, "▄", lower, look.ground, false)
      else if (lower === undefined) put(c, x, y, "▀", upper, look.ground, false)
      else put(c, x, y, "▀", upper, lower, false)
    }
  }
}

// The colour under a cell, for text written onto the table.
const groundAt = (c: Canvas, x: number, y: number, fallback: string) => (x >= 0 && y >= 0 && x < c.w && y < c.h ? (c.bg[y * c.w + x] ?? fallback) : fallback)

// Text on the felt, keeping each cell's own ground.
function writeOn(c: Canvas, x: number, y: number, text: string, fg: string, bold = false): void {
  let k = 0
  for (const ch of text) {
    const cell = x + k++
    put(c, cell, y, ch, fg, groundAt(c, cell, y, ""), bold)
  }
}

function centerOn(c: Canvas, cx: number, y: number, text: string, fg: string, bold = false): void {
  writeOn(c, Math.round(cx - widthOf(text) / 2), y, text, fg, bold)
}

// ---------- Buttons ----------

// A row of buttons: each has a key letter, a label and what it does; their
// places are kept so a click finds them.
type Button = { id: string; key: string; label: string; x: number; w: number }

function layButtons(list: readonly { id: string; key: string; label: string }[], width: number): Button[] {
  const sized = list.map(each => ({ ...each, w: widthOf(each.label) + 2 }))
  const total = sum(sized.map(each => each.w)) + Math.max(0, sized.length - 1) * 2
  let x = Math.max(0, Math.floor((width - total) / 2))
  return sized.map(each => {
    const placed = { ...each, x }
    x += each.w + 2
    return placed
  })
}

function drawButtons(c: Canvas, look: Look, y: number, buttons: readonly Button[], picked: number): void {
  buttons.forEach((button, index) => {
    const isPicked = index === picked
    const bg = isPicked ? look.gold : look.button
    const ink = isPicked ? look.goldInk : look.buttonInk
    fillRect(c, button.x, y, button.w, 1, bg)
    write(c, button.x + 1, y, button.label, ink, bg, isPicked)
    // The key letter, where it appears in the label, is underlined by colour.
    const where = button.label.toLowerCase().indexOf(button.key)
    if (where >= 0 && button.key.length === 1) put(c, button.x + 1 + where, y, button.label[where] ?? button.key, isPicked ? look.goldInk : look.red, bg, true)
  })
}

const buttonAt = (buttons: readonly Button[], x: number) => buttons.findIndex(button => x >= button.x && x < button.x + button.w)

// ---------- Hold'em: hands ----------

const RANK_NAMES = ["two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "jack", "queen", "king", "ace"]
const PLURAL_NAMES = ["twos", "threes", "fours", "fives", "sixes", "sevens", "eights", "nines", "tens", "jacks", "queens", "kings", "aces"]
export const CATEGORY_NAMES = ["High card", "Pair", "Two pair", "Three of a kind", "Straight", "Flush", "Full house", "Four of a kind", "Straight flush"]
const rankOf = (card: number) => card % 13

// "As", "Td", "2c" style, for tests.
export function parseCard(text: string): number {
  const rank = "23456789TJQKA".indexOf((text[0] ?? "").toUpperCase())
  const suit = "shdc".indexOf((text[1] ?? "").toLowerCase())
  if (rank < 0 || suit < 0) throw new Error(`bad card ${text}`)
  return suit * 13 + rank
}
export const parseCards = (text: string) => text.trim().split(/\s+/).map(parseCard)

// Highest card of a five-rank run in a 13-bit rank mask, or -1. The wheel (A2345) is five high.
function straightHigh(mask: number): number {
  for (let high = 12; high >= 4; high--) {
    const run = 0b11111 << (high - 4)
    if ((mask & run) === run) return high
  }
  const wheel = (1 << 12) | 0b1111
  return (mask & wheel) === wheel ? 3 : -1
}

function score(category: number, ranks: readonly number[]): number {
  let value = category
  for (let index = 0; index < 5; index++) value = value * 16 + (ranks[index] ?? 0)
  return value
}

const maskOf = (ranks: readonly number[]) => ranks.reduce((mask, rank) => mask | (1 << rank), 0)

// Best five-card score from five to seven cards; a bigger number is a better hand, equal numbers tie.
// The bots call this thousands of times a decision, so it counts into arrays
// it keeps rather than making new ones (a quarter of the time it took).
const SCORE_PLACES = [16 ** 5, 16 ** 4, 16 ** 3, 16 ** 2, 16, 1]
const heldCounts = fill(13, 0)
const suitMasks = fill(4, 0)
const suitCounts = fill(4, 0)

// A score from its category and up to five ranks, the first ones given.
function scoreOf(category: number, first: number, second: number, more: number, skipA: number, skipB: number): number {
  let value = category * at(SCORE_PLACES, 0)
  let slot = 1
  if (first >= 0) value += first * at(SCORE_PLACES, slot++)
  if (second >= 0) value += second * at(SCORE_PLACES, slot++)
  // then the highest `more` ranks held, leaving out the ones already counted
  let taken = 0
  for (let rank = 12; rank >= 0 && taken < more; rank--) {
    if (at(heldCounts, rank) === 0 || rank === skipA || rank === skipB) continue
    value += rank * at(SCORE_PLACES, slot++)
    taken++
  }
  return value
}

export function evaluate(cards: readonly number[]): number {
  heldCounts.fill(0)
  suitMasks.fill(0)
  suitCounts.fill(0)
  let mask = 0
  for (let index = 0; index < cards.length; index++) {
    const card = at(cards, index)
    const rank = rankOf(card)
    const suit = suitOfCard(card)
    heldCounts[rank] = at(heldCounts, rank) + 1
    mask |= 1 << rank
    suitMasks[suit] = at(suitMasks, suit) | (1 << rank)
    suitCounts[suit] = at(suitCounts, suit) + 1
  }
  let flushMask = 0
  for (let suit = 0; suit < 4; suit++) if (at(suitCounts, suit) >= 5) flushMask = at(suitMasks, suit)
  if (flushMask) {
    const high = straightHigh(flushMask)
    if (high >= 0) return scoreOf(8, high, -1, 0, -1, -1)
  }
  // The highest rank held four times, three times, and the two highest held at least twice.
  let quad = -1
  let trip = -1
  let pairA = -1
  let pairB = -1
  for (let rank = 12; rank >= 0; rank--) {
    const count = at(heldCounts, rank)
    if (count >= 4 && quad < 0) quad = rank
    if (count >= 3 && trip < 0) trip = rank
    if (count >= 2) {
      if (pairA < 0) pairA = rank
      else if (pairB < 0) pairB = rank
    }
  }
  if (quad >= 0) return scoreOf(7, quad, -1, 1, quad, -1)
  if (trip >= 0) {
    const house = pairA !== trip ? pairA : pairB
    if (house >= 0) return scoreOf(6, trip, house, 0, -1, -1)
  }
  if (flushMask) {
    let value = 5 * at(SCORE_PLACES, 0)
    let slot = 1
    for (let rank = 12; rank >= 0 && slot <= 5; rank--) if (flushMask & (1 << rank)) value += rank * at(SCORE_PLACES, slot++)
    return value
  }
  const high = straightHigh(mask)
  if (high >= 0) return scoreOf(4, high, -1, 0, -1, -1)
  if (trip >= 0) return scoreOf(3, trip, -1, 2, trip, -1)
  if (pairB >= 0) return scoreOf(2, pairA, pairB, 1, pairA, pairB)
  if (pairA >= 0) return scoreOf(1, pairA, -1, 3, pairA, -1)
  return scoreOf(0, -1, -1, 5, -1, -1)
}

export const categoryOf = (value: number) => Math.floor(value / 16 ** 5)
const rankAt = (value: number, index: number) => Math.floor(value / 16 ** (4 - index)) % 16

export function describe(value: number): string {
  const category = categoryOf(value)
  const first = rankAt(value, 0)
  const second = rankAt(value, 1)
  const plural = (rank: number) => PLURAL_NAMES[rank] ?? ""
  const name = RANK_NAMES[first] ?? ""
  switch (category) {
    case 8:
      return first === 12 ? "Royal flush" : `Straight flush, ${name} high`
    case 7:
      return `Four ${plural(first)}`
    case 6:
      return `Full house, ${plural(first)} over ${plural(second)}`
    case 5:
      return `Flush, ${name} high`
    case 4:
      return `Straight, ${name} high`
    case 3:
      return `Three ${plural(first)}`
    case 2:
      return `Two pair, ${plural(first)} and ${plural(second)}`
    case 1:
      return `Pair of ${plural(first)}`
    default:
      return `${(name[0] ?? "").toUpperCase()}${name.slice(1)} high`
  }
}

// ---------- Hold'em: the table ----------

// The web version keeps hole cards out of the state behind commitments, for
// play between phones. Here every seat but one is a bot on this machine, so
// the deck and the hole cards ride in the state and are simply not drawn
// until a showdown turns them over.

export type HoldemMove = { type: "fold" } | { type: "check" } | { type: "call" } | { type: "raise"; to: number }
export type Pot = { amount: number; winners: number[]; description: string; returned?: boolean }
export type LastHand = { hand: number; board: number[]; shown: number[]; pots: Pot[]; folded: boolean[] }
export type Holdem = {
  seats: number
  names: string[]
  stacks: number[]
  button: number
  hand: number
  level: number
  small: number
  big: number
  // "done" is a hand settled and on show, waiting for the next one.
  phase: "deal" | "betting" | "street" | "showdown" | "done" | "over"
  inHand: boolean[]
  folded: boolean[]
  bets: number[]
  committed: number[]
  currentBet: number
  raiseSize: number
  acted: boolean[]
  raiseOpen: boolean[]
  toAct: number
  street: number
  board: number[]
  shown: number[]
  showQueue: number[]
  smallSeat: number
  bigSeat: number
  lastAction: { seat: number; text: string }
  lastHand: LastHand | null
  winner: number
  // The cards: two per seat in the hand (-1 for none), and the rest of the deck.
  holes: number[]
  deck: number[]
  // What each seat did last this street, for its place at the table.
  said: string[]
}

export const STARTING_STACK = 1000
export const HANDS_PER_LEVEL = 10
const SMALL_BLINDS = [10, 20, 30, 50, 75, 100, 150, 200, 300, 400, 600, 800]
const BOARD_SIZES = [0, 3, 4, 5]

export function blindsFor(hand: number): { level: number; small: number; big: number } {
  const level = Math.floor((hand - 1) / HANDS_PER_LEVEL)
  const small = level < SMALL_BLINDS.length ? at(SMALL_BLINDS, level) : at(SMALL_BLINDS, SMALL_BLINDS.length - 1) * 2 ** (level - SMALL_BLINDS.length + 1)
  return { level: level + 1, small, big: small * 2 }
}

export function nextSeat(state: { seats: number }, from: number, accepts: (seat: number) => boolean): number {
  for (let step = 1; step <= state.seats; step++) {
    const seat = (from + step) % state.seats
    if (accepts(seat)) return seat
  }
  return -1
}

// Seats in table order starting left of the button: the order cards are dealt, shown, and odd chips paid.
export function seatsFromButton(state: { seats: number; button: number }, accepts: (seat: number) => boolean = () => true): number[] {
  return Array.from({ length: state.seats }, (_, step) => (state.button + 1 + step) % state.seats).filter(accepts)
}

export const isLive = (state: Holdem, seat: number) => flag(state.inHand, seat) && !flag(state.folded, seat)
export const canAct = (state: Holdem, seat: number) => isLive(state, seat) && at(state.stacks, seat) > 0
const countWhere = (state: { seats: number }, accepts: (seat: number) => boolean) => Array.from({ length: state.seats }, (_, seat) => seat).filter(accepts).length
export const liveCount = (state: Holdem) => countWhere(state, seat => isLive(state, seat))
export const actorCount = (state: Holdem) => countWhere(state, seat => canAct(state, seat))
export const potTotal = (state: Holdem) => sum(state.committed)

function needsToAct(state: Holdem, seat: number): boolean {
  if (!canAct(state, seat)) return false
  return at(state.bets, seat) < state.currentBet || (!flag(state.acted, seat) && actorCount(state) >= 2)
}

// A table of `names`, everyone on the starting stack unless `stacks` says.
export function newTable(names: readonly string[], firstButton: number, stacks?: readonly number[]): Holdem {
  const seats = names.length
  return startHand({
    seats,
    names: names.slice(),
    stacks: stacks?.slice() ?? fill(seats, STARTING_STACK),
    button: (firstButton + seats - 1) % seats,
    hand: 0,
    level: 1,
    small: 0,
    big: 0,
    phase: "deal",
    inHand: fill(seats, false),
    folded: fill(seats, false),
    bets: fill(seats, 0),
    committed: fill(seats, 0),
    currentBet: 0,
    raiseSize: 0,
    acted: fill(seats, false),
    raiseOpen: fill(seats, true),
    toAct: -1,
    street: 0,
    board: [],
    shown: fill(seats * 2, -1),
    showQueue: [],
    smallSeat: -1,
    bigSeat: -1,
    lastAction: { seat: -1, text: "" },
    lastHand: null,
    winner: -1,
    holes: fill(seats * 2, -1),
    deck: [],
    said: fill(seats, ""),
  })
}

function startHand(state: Holdem): Holdem {
  const hasChips = (seat: number) => at(state.stacks, seat) > 0
  const alive = countWhere(state, hasChips)
  if (alive <= 1) {
    return { ...state, phase: "over", toAct: -1, showQueue: [], winner: nextSeat(state, -1, hasChips) }
  }
  const hand = state.hand + 1
  const { level, small, big } = blindsFor(hand)
  const button = nextSeat(state, state.button, hasChips)
  const smallSeat = alive === 2 ? button : nextSeat(state, button, hasChips)
  const bigSeat = nextSeat(state, smallSeat, hasChips)
  const stacks = state.stacks.slice()
  const bets = fill(state.seats, 0)
  for (const [seat, blind] of [
    [smallSeat, small],
    [bigSeat, big],
  ] as const) {
    const posted = Math.min(blind, at(stacks, seat))
    stacks[seat] = at(stacks, seat) - posted
    bets[seat] = posted
  }
  const said = fill(state.seats, "")
  said[smallSeat] = `small blind ${at(bets, smallSeat)}`
  said[bigSeat] = `big blind ${at(bets, bigSeat)}`
  return {
    ...state,
    hand,
    level,
    small,
    big,
    button,
    smallSeat,
    bigSeat,
    stacks,
    bets,
    committed: bets.slice(),
    inHand: state.stacks.map(stack => stack > 0),
    folded: fill(state.seats, false),
    currentBet: Math.max(...bets),
    raiseSize: big,
    acted: fill(state.seats, false),
    raiseOpen: fill(state.seats, true),
    toAct: -1,
    street: 0,
    board: [],
    shown: fill(state.seats * 2, -1),
    showQueue: [],
    phase: "deal",
    holes: fill(state.seats * 2, -1),
    deck: [],
    said,
    lastAction: { seat: -1, text: "" },
  }
}

// Hole cards are dealt (two per seat, -1 for a seat out of the hand), the
// rest of the deck kept for the board, then betting opens.
export function withHoleCards(state: Holdem, holes: readonly number[], deck: readonly number[] = []): Holdem {
  return openRound({ ...state, holes: holes.slice(), deck: deck.slice() })
}

// How many board cards the next deal adds. With fewer than two players able to bet, the rest come at once.
export function boardCardsDue(state: Holdem): number {
  if (actorCount(state) < 2) return 5 - state.board.length
  return at(BOARD_SIZES, state.street + 1) - state.board.length
}

export function withBoardCards(state: Holdem, cards: readonly number[]): Holdem {
  const board = [...state.board, ...cards]
  return openRound({ ...state, board, street: BOARD_SIZES.indexOf(board.length) })
}

function openRound(state: Holdem): Holdem {
  const fresh: Holdem =
    state.street === 0
      ? { ...state, acted: fill(state.seats, false), raiseOpen: fill(state.seats, true) }
      : {
          ...state,
          bets: fill(state.seats, 0),
          currentBet: 0,
          raiseSize: state.big,
          acted: fill(state.seats, false),
          raiseOpen: fill(state.seats, true),
          said: state.said.map((text, seat) => (flag(state.folded, seat) ? text : "")),
        }
  const after = state.street === 0 ? state.bigSeat : state.button
  const toAct = nextSeat(fresh, after, seat => needsToAct(fresh, seat))
  if (toAct === -1) return closeRound({ ...fresh, phase: "betting", toAct: -1 })
  return { ...fresh, phase: "betting", toAct }
}

function closeRound(state: Holdem): Holdem {
  if (liveCount(state) === 1) return settleUncontested(state)
  if (state.street === 3) {
    return { ...state, phase: "showdown", toAct: -1, showQueue: seatsFromButton(state, seat => isLive(state, seat)) }
  }
  return { ...state, phase: "street", toAct: -1 }
}

export function raiseRange(state: Holdem, seat: number): { min: number; max: number } | null {
  if (state.phase !== "betting" || state.toAct !== seat || !flag(state.raiseOpen, seat)) return null
  if (countWhere(state, other => other !== seat && canAct(state, other)) === 0) return null
  const max = at(state.bets, seat) + at(state.stacks, seat)
  if (max <= state.currentBet) return null
  return { min: Math.min(max, state.currentBet + state.raiseSize), max }
}

export const toCall = (state: Holdem, seat: number) => Math.max(0, state.currentBet - at(state.bets, seat))

export function legalBet(state: Holdem, seat: number, move: HoldemMove): boolean {
  if (state.phase !== "betting" || state.toAct !== seat) return false
  switch (move.type) {
    case "fold":
      return true
    case "check":
      return toCall(state, seat) === 0
    case "call":
      return toCall(state, seat) > 0
    case "raise": {
      const range = raiseRange(state, seat)
      return Boolean(range) && Number.isInteger(move.to) && move.to >= (range?.min ?? 0) && move.to <= (range?.max ?? 0)
    }
    default:
      return false
  }
}

export function applyBet(state: Holdem, seat: number, move: HoldemMove): Holdem {
  const stacks = state.stacks.slice()
  const bets = state.bets.slice()
  const committed = state.committed.slice()
  const folded = state.folded.slice()
  let acted = state.acted.slice()
  let raiseOpen = state.raiseOpen.slice()
  let { currentBet, raiseSize } = state
  const putIn = (amount: number) => {
    stacks[seat] = at(stacks, seat) - amount
    bets[seat] = at(bets, seat) + amount
    committed[seat] = at(committed, seat) + amount
  }
  let text = ""
  if (move.type === "fold") {
    folded[seat] = true
    text = "folds"
  } else if (move.type === "check") {
    text = "checks"
  } else if (move.type === "call") {
    const amount = Math.min(currentBet - at(bets, seat), at(stacks, seat))
    putIn(amount)
    text = at(stacks, seat) === 0 ? `calls ${amount}, all in` : `calls ${amount}`
  } else {
    putIn(move.to - at(bets, seat))
    if (move.to - currentBet >= raiseSize) {
      raiseSize = move.to - currentBet
      acted = fill(state.seats, false)
      raiseOpen = fill(state.seats, true)
    }
    text = `${currentBet === 0 ? "bets" : "raises to"} ${move.to}${at(stacks, seat) === 0 ? ", all in" : ""}`
    currentBet = move.to
  }
  acted[seat] = true
  raiseOpen[seat] = false
  const said = state.said.slice()
  said[seat] = text
  const next: Holdem = { ...state, stacks, bets, committed, folded, acted, raiseOpen, currentBet, raiseSize, said, lastAction: { seat, text } }
  const following = liveCount(next) === 1 ? -1 : nextSeat(next, seat, other => needsToAct(next, other))
  if (following === -1) return closeRound({ ...next, toAct: -1 })
  return { ...next, toAct: following }
}

// ---------- Hold'em: showdown and pots ----------

// The seat at the front of the queue turns its cards over.
export function applyShow(state: Holdem, seat: number): Holdem {
  const shown = state.shown.slice()
  shown[seat * 2] = at(state.holes, seat * 2)
  shown[seat * 2 + 1] = at(state.holes, seat * 2 + 1)
  const next: Holdem = { ...state, shown, showQueue: state.showQueue.slice(1), lastAction: { seat, text: "shows" } }
  return next.showQueue.length ? next : settleShowdown(next)
}

// Main pot first, then each side pot, with the players still in the hand who put in enough to contest it.
export function buildPots(committed: readonly number[], live: readonly boolean[]): { amount: number; eligible: number[] }[] {
  const levels = [...new Set(committed.filter(amount => amount > 0))].sort((a, b) => a - b)
  const pots: { amount: number; eligible: number[] }[] = []
  let previous = 0
  for (const level of levels) {
    const amount = sum(committed.map(each => Math.max(0, Math.min(each, level) - previous)))
    const eligible = committed.map((_, seat) => seat).filter(seat => flag(live, seat) && at(committed, seat) >= level)
    previous = level
    const last = pots[pots.length - 1]
    if (last && (!eligible.length || !last.eligible.length || last.eligible.join() === eligible.join())) {
      last.amount += amount
      if (eligible.length) last.eligible = eligible
    } else {
      pots.push({ amount, eligible })
    }
  }
  return pots
}

// Splits each pot among its best hands; odd chips go to the winners closest to the button's left.
export function awardPots(pots: readonly { amount: number; eligible: readonly number[] }[], scores: readonly number[], order: readonly number[]) {
  const payouts = fill(scores.length, 0)
  const results = pots.map(pot => {
    const best = Math.max(...pot.eligible.map(seat => at(scores, seat)))
    const winners = order.filter(seat => pot.eligible.includes(seat) && at(scores, seat) === best)
    const share = Math.floor(pot.amount / winners.length)
    winners.forEach((seat, index) => {
      payouts[seat] = at(payouts, seat) + share + (index < pot.amount - share * winners.length ? 1 : 0)
    })
    return { amount: pot.amount, winners, best }
  })
  return { payouts, results }
}

// The web version deals the next hand at once; here the settled hand stays on the table
// until the person asks for the next one (nextHand).
function finishHand(state: Holdem, stacks: number[], pots: Pot[]): Holdem {
  const lastHand: LastHand = { hand: state.hand, board: state.board, shown: state.shown, pots, folded: state.folded }
  return { ...state, stacks, lastHand, bets: fill(state.seats, 0), committed: fill(state.seats, 0), phase: "done", toAct: -1 }
}

export const nextHand = (state: Holdem): Holdem => startHand(state)

function settleUncontested(state: Holdem): Holdem {
  const winner = nextSeat(state, -1, seat => isLive(state, seat))
  const stacks = state.stacks.slice()
  const amount = potTotal(state)
  stacks[winner] = at(stacks, winner) + amount
  return finishHand(state, stacks, [{ amount, winners: [winner], description: "" }])
}

function settleShowdown(state: Holdem): Holdem {
  const live = state.inHand.map((_, seat) => isLive(state, seat))
  const scores = live.map((isIn, seat) => (isIn ? evaluate([at(state.shown, seat * 2), at(state.shown, seat * 2 + 1), ...state.board]) : -1))
  const builtPots = buildPots(state.committed, live)
  const potsEligible = builtPots.map(pot => pot.eligible.length)
  const { payouts, results } = awardPots(builtPots, scores, seatsFromButton(state))
  const stacks = state.stacks.map((stack, seat) => stack + at(payouts, seat))
  // A pot only one player could win is an uncalled bet coming back, not a pot anyone won.
  const pots: Pot[] = results.map(({ amount, winners, best }, index) =>
    results.length > 1 && index > 0 && winners.length === 1 && at(potsEligible, index) === 1
      ? { amount, winners, description: "", returned: true }
      : { amount, winners, description: describe(best) },
  )
  return finishHand(state, stacks, pots)
}

// The dealer: a shuffled deck for the hole cards,
// dealt two at a time from the button's left, then one street at a time from
// what is left. When nobody can bet any more, one deal runs the board out.
export function dealHoldem(state: Holdem, rng: Rng): Holdem {
  if (state.phase === "deal") {
    const deck = rng.shuffle(Array.from({ length: 52 }, (_, card) => card))
    const holes = fill(state.seats * 2, -1)
    const order = seatsFromButton(state, seat => flag(state.inHand, seat))
    order.forEach((seat, index) => {
      holes[seat * 2] = at(deck, index * 2)
      holes[seat * 2 + 1] = at(deck, index * 2 + 1)
    })
    return withHoleCards(state, holes, deck.slice(order.length * 2))
  }
  if (state.phase === "street") {
    const count = boardCardsDue(state)
    return withBoardCards(state, state.deck.slice(state.board.length, state.board.length + count))
  }
  return state
}

// ---------- The bots' styles ----------

// Each bot seat plays the same sound rules with its own lean, so a table is
// not five copies of one player and a read on one does not fit them all:
// `loose` lowers the bar to play a hand (about -1 to 1), `bluff` scales how
// often it bets without one, and `press` how readily it raises with one.
// Seat 0 is the person's; its plain style is what a stand-in plays by.
export type Style = { loose: number; bluff: number; press: number }
const PLAIN: Style = { loose: 0, bluff: 1, press: 1 }
export const STYLES: readonly Style[] = [
  PLAIN,
  // steady
  PLAIN,
  // loose and bold
  { loose: 0.6, bluff: 1.6, press: 1.3 },
  // tight
  { loose: -0.6, bluff: 0.5, press: 0.9 },
  // sticky: plays more hands, seldom raises
  { loose: 0.4, bluff: 0.7, press: 0.6 },
  // tricky: bluffs twice as often
  { loose: -0.2, bluff: 2, press: 1.2 },
]
export const styleOf = (seat: number): Style => STYLES[seat] ?? PLAIN

// ---------- Hold'em: the bot ----------

// A tight, position-aware bot: preflop by a Chen-style hand score, postflop by Monte Carlo equity against the
// players still in, compared with the pot odds. Heads-up against a raise it weighs its equity against the hands
// this opponent has been raising with. It sometimes bluffs so it can't be read perfectly.

const EQUITY_SAMPLES = 140

// Bill Chen's formula: high card, pairs, suitedness and gaps, in roughly -1 to 20.
export function chenScore(cards: readonly number[]): number {
  const [high = 0, low = 0] = cards.map(rankOf).sort((a, b) => b - a)
  const points = (rank: number) => (rank === 12 ? 10 : rank === 11 ? 8 : rank === 10 ? 7 : rank === 9 ? 6 : (rank + 2) / 2)
  let value = points(high)
  if (high === low) return Math.max(5, value * 2)
  if (suitOfCard(cards[0] ?? 0) === suitOfCard(cards[1] ?? 0)) value += 2
  const gap = high - low - 1
  value -= [0, 1, 2, 4][gap] ?? 5
  if (gap <= 1 && high < 10) value += 1
  return Math.ceil(value)
}

export function estimateEquity(cards: readonly number[], board: readonly number[], opponents: number, rng: Rng, samples = EQUITY_SAMPLES): number {
  const used = new Set([...cards, ...board])
  const deck = Array.from({ length: 52 }, (_, card) => card).filter(card => !used.has(card))
  const needed = opponents * 2 + (5 - board.length)
  // Seven cards, the hand being scored then the board, written in place each sample.
  const seven = [at(cards, 0), at(cards, 1), ...board, ...fill(5 - board.length, 0)]
  let total = 0
  for (let sample = 0; sample < samples; sample++) {
    for (let index = 0; index < needed; index++) {
      const other = index + rng.int(deck.length - index)
      const swap = at(deck, index)
      deck[index] = at(deck, other)
      deck[other] = swap
    }
    for (let index = board.length; index < 5; index++) seven[2 + index] = at(deck, opponents * 2 + index - board.length)
    seven[0] = at(cards, 0)
    seven[1] = at(cards, 1)
    const mine = evaluate(seven)
    let best = 0
    let ties = 0
    for (let opponent = 0; opponent < opponents; opponent++) {
      seven[0] = at(deck, opponent * 2)
      seven[1] = at(deck, opponent * 2 + 1)
      const theirs = evaluate(seven)
      if (theirs > best) {
        best = theirs
        ties = 0
      }
      if (theirs === best) ties += 1
    }
    if (mine > best) total += 1
    else if (mine === best) total += 1 / (ties + 1)
  }
  return total / samples
}

// Every two-card hand, strongest first by the Chen score (high card breaks ties), so "the top 30%" is a range.
let rankedHandsMemo: number[][] | undefined
function rankedHands(): number[][] {
  if (rankedHandsMemo) return rankedHandsMemo
  const hands: number[][] = []
  for (let first = 0; first < 52; first++) for (let second = first + 1; second < 52; second++) hands.push([first, second])
  const key = (cards: number[]) => chenScore(cards) * 100 + Math.max(rankOf(at(cards, 0)), rankOf(at(cards, 1))) * 2 + Math.min(rankOf(at(cards, 0)), rankOf(at(cards, 1))) / 13
  rankedHandsMemo = hands
    .map(cards => ({ cards, key: key(cards) }))
    .sort((a, b) => b.key - a.key)
    .map(entry => entry.cards)
  return rankedHandsMemo
}

// Equity against one opponent whose hand is drawn from the top `share` of hands.
export function equityAgainstRange(cards: readonly number[], board: readonly number[], share: number, rng: Rng, samples = 220): number {
  const dead = new Set([...cards, ...board])
  const all = rankedHands()
  const range = all.slice(0, Math.max(30, Math.ceil(share * all.length))).filter(([a = 0, b = 0]) => !dead.has(a) && !dead.has(b))
  const deck = Array.from({ length: 52 }, (_, card) => card).filter(card => !dead.has(card))
  const needed = 5 - board.length
  // The deck less their two cards, and seven cards to score, written in place each sample.
  const rest = deck.slice()
  const seven = [at(cards, 0), at(cards, 1), ...board, ...fill(needed, 0)]
  let total = 0
  for (let sample = 0; sample < samples; sample++) {
    const theirs = range[rng.int(range.length)] ?? [0, 1]
    let size = 0
    for (const card of deck) if (card !== theirs[0] && card !== theirs[1]) rest[size++] = card
    for (let index = 0; index < needed; index++) {
      const other = index + rng.int(size - index)
      const swap = at(rest, index)
      rest[index] = at(rest, other)
      rest[other] = swap
    }
    for (let index = 0; index < needed; index++) seven[2 + board.length + index] = at(rest, index)
    seven[0] = at(cards, 0)
    seven[1] = at(cards, 1)
    const mine = evaluate(seven)
    seven[0] = theirs[0] ?? 0
    seven[1] = theirs[1] ?? 0
    const their = evaluate(seven)
    total += mine > their ? 1 : mine === their ? 0.5 : 0
  }
  return total / samples
}

// How often the opponent raises before the flop, heads-up, as this bot has seen it at this table. A hand the
// bot never acted in was one the opponent folded. Starts from a prior of about one hand in three.
type Memory = { hand: number; raised: boolean; hands: number; raises: number }
const opponentMemory = new Map<string, Memory>()

// Forgets what the bots at a table of `names` have seen, so a table played
// again from a saved point (a backdrop's showing, redrawn) plays the same.
export function forgetOpponents(names: readonly string[]): void {
  const prefix = `${names.join("|")}#`
  for (const key of [...opponentMemory.keys()]) if (key.startsWith(prefix)) opponentMemory.delete(key)
}

function readOpponent(state: Holdem, seat: number, opponent: number): number {
  const key = `${state.names.join("|")}#${seat}`
  let memory = opponentMemory.get(key)
  if (!memory || state.hand < memory.hand) memory = { hand: state.hand, raised: false, hands: 0, raises: 0 }
  if (state.hand > memory.hand) {
    memory.hands += state.hand - memory.hand
    if (memory.raised) memory.raises += 1
    memory = { ...memory, hand: state.hand, raised: false }
  }
  if (state.street === 0 && at(state.bets, opponent) > state.big) memory.raised = true
  opponentMemory.set(key, memory)
  return (memory.raises + (memory.raised ? 1 : 0) + 1.4) / (memory.hands + (memory.raised ? 1 : 0) + 4)
}

// Players still to act after this seat before the betting comes back around, preflop.
function playersBehind(state: Holdem, seat: number): number {
  let count = 0
  let current = seat
  while (current !== state.bigSeat) {
    current = nextSeat(state, current, other => isLive(state, other))
    if (current === -1 || current === seat) break
    if (canAct(state, current)) count += 1
  }
  return count
}

function raiseTo(state: Holdem, seat: number, target: number): HoldemMove | null {
  const range = raiseRange(state, seat)
  if (!range) return null
  let to = Math.round(Math.max(range.min, Math.min(range.max, target)))
  if (range.max - to < state.big) to = range.max
  return { type: "raise", to }
}

const passive = (state: Holdem, seat: number): HoldemMove => (toCall(state, seat) === 0 ? { type: "check" } : { type: "fold" })
const calling = (state: Holdem, seat: number): HoldemMove => (toCall(state, seat) === 0 ? { type: "check" } : { type: "call" })

// Heads-up against a raise: call when the equity against the hands this opponent raises with beats the price,
// and raise back with a clear edge. An opponent who raises every hand gets called by half the deck.
function facingRaise(state: Holdem, seat: number, cards: readonly number[], rng: Rng, opponent: number, samples = EQUITY_SAMPLES): HoldemMove {
  const style = styleOf(seat)
  const share = Math.min(1, Math.max(0.08, readOpponent(state, seat, opponent)))
  const owed = Math.min(toCall(state, seat), at(state.stacks, seat))
  const pot = potTotal(state)
  const price = owed / (pot + owed)
  const equity = equityAgainstRange(cards, state.board, share, rng, Math.round(samples * 1.6))
  const allIn = owed >= at(state.stacks, seat)
  if (!allIn && equity > price + 0.2 && equity > 0.6 && rng.next() < 0.75 * style.press) return raiseTo(state, seat, state.currentBet * 3) ?? { type: "call" }
  if (equity >= price + 0.02 - style.loose * 0.02) return { type: "call" }
  return { type: "fold" }
}

function preflop(state: Holdem, seat: number, cards: readonly number[], rng: Rng, samples = EQUITY_SAMPLES): HoldemMove {
  const live = Array.from({ length: state.seats }, (_, other) => other).filter(other => other !== seat && isLive(state, other))
  const lone = live.length === 1 ? (live[0] ?? -1) : -1
  if (lone >= 0) readOpponent(state, seat, lone)
  if (lone >= 0 && state.currentBet > state.big && toCall(state, seat) > 0) return facingRaise(state, seat, cards, rng, lone, samples)
  const style = styleOf(seat)
  const chen = chenScore(cards) + style.loose
  const behind = playersBehind(state, seat)
  const stackInBigs = (at(state.stacks, seat) + at(state.bets, seat)) / state.big
  const owed = toCall(state, seat)
  if (stackInBigs <= 12) {
    const shoveAt = behind <= 1 ? 7 : 9
    if (chen >= shoveAt) return raiseTo(state, seat, Infinity) ?? calling(state, seat)
    return owed <= state.big / 2 && chen >= 5 ? calling(state, seat) : passive(state, seat)
  }
  const unopened = state.currentBet <= state.big
  if (unopened) {
    const openAt = 5 + behind * 0.9
    if (chen >= openAt || (behind <= 2 && rng.next() < 0.06 * style.bluff)) return raiseTo(state, seat, state.big * 3) ?? calling(state, seat)
    if (owed > 0 && owed <= state.small && chen >= openAt - 2.5) return calling(state, seat)
    return passive(state, seat)
  }
  const raiseInBigs = state.currentBet / state.big
  if (chen >= 12 || (chen >= 10 && raiseInBigs <= 4) || rng.next() < 0.03 * style.bluff) {
    return raiseTo(state, seat, state.currentBet * 3) ?? calling(state, seat)
  }
  const affordable = owed <= at(state.stacks, seat) * 0.25
  if ((chen >= 7 && affordable) || (seat === state.bigSeat && chen >= 5 && owed <= state.big * 2.5)) return calling(state, seat)
  return passive(state, seat)
}

function postflop(state: Holdem, seat: number, cards: readonly number[], rng: Rng, samples = EQUITY_SAMPLES): HoldemMove {
  const style = styleOf(seat)
  const opponents = Math.min(5, liveCount(state) - 1)
  const equity = estimateEquity(cards, state.board, opponents, rng, samples)
  const pot = potTotal(state)
  const owed = toCall(state, seat)
  if (owed === 0) {
    if (equity > 0.7) return raiseTo(state, seat, pot * (0.6 + rng.next() * 0.3)) ?? { type: "check" }
    if (equity > 0.5 && rng.next() < 0.55 * style.press) return raiseTo(state, seat, pot * 0.5) ?? { type: "check" }
    if (opponents <= 2 && rng.next() < 0.12 * style.bluff) return raiseTo(state, seat, pot * 0.5) ?? { type: "check" }
    return { type: "check" }
  }
  const potOdds = owed / (pot + owed)
  if (equity > 0.8 && rng.next() < 0.7 * style.press) return raiseTo(state, seat, state.currentBet + Math.max(state.raiseSize, pot * 0.75)) ?? { type: "call" }
  if (equity >= potOdds + 0.03 - style.loose * 0.03) return { type: "call" }
  if (rng.next() < 0.03 * style.bluff) return raiseTo(state, seat, state.currentBet * 2.5) ?? { type: "fold" }
  return { type: "fold" }
}

// `samples` sizes the bot's Monte Carlo: Play uses the default; a backdrop
// that plays whole hands as it is drawn passes fewer, the same rules read
// from a smaller sample.
export function holdemBot(state: Holdem, seat: number, rng: Rng, samples = EQUITY_SAMPLES): HoldemMove {
  const cards = [at(state.holes, seat * 2), at(state.holes, seat * 2 + 1)]
  return state.street === 0 ? preflop(state, seat, cards, rng, samples) : postflop(state, seat, cards, rng, samples)
}

// ---------- Blackjack ----------

// The shoe is a count of each of the 52 cards left in it, never an order. The
// dealer's hole card is not drawn until the dealer plays; when the up card is
// an ace or a ten, the deal checks for dealer blackjack the way a peek would,
// and if there is none the hole card is later drawn from the cards that do
// not complete one. That gives exactly the odds of a real hole card.

export const DECKS = 6
export const MINIMUM_BET = 10
const RESHUFFLE_BELOW = 78

// rank 0 ace, 1..9 two to ten, 10 jack, 11 queen, 12 king.
const bjRank = (card: number) => card % 13
export const valueOf = (card: number) => (bjRank(card) === 0 ? 11 : Math.min(10, bjRank(card) + 1))
export const freshShoe = () => fill(52, DECKS)
export const shoeSize = (shoe: readonly number[]) => sum(shoe)

export function handTotal(cards: readonly number[]): { total: number; soft: boolean } {
  let total = 0
  let aces = 0
  for (const card of cards) {
    total += valueOf(card)
    if (bjRank(card) === 0) aces += 1
  }
  while (total > 21 && aces > 0) {
    total -= 10
    aces -= 1
  }
  return { total, soft: aces > 0 }
}

export type BjHand = { seat: number; cards: number[]; bet: number; doubled: boolean; split: boolean; done: boolean; outcome: string; payout: number }
export type BjRound = { dealer: number[]; hands: BjHand[]; net: number[]; round: number; reshuffled: boolean }
export type Blackjack = {
  solo: boolean
  seats: number
  names: string[]
  stacks: number[]
  bets: number[]
  phase: "bet" | "play" | "over"
  round: number
  shoe: number[]
  hands: BjHand[]
  active: number
  dealer: number[]
  peeked: boolean
  reshuffled: boolean
  lastRound: BjRound | null
  quit: boolean
  best: number
  // The table minimum: fixed alone, as in the web version's solo game; at a table it
  // rises on a schedule (tableMinimum), so a game ends in sensible time.
  minimum: number
}

// The minimum bet for a round at a table: 10, doubling roughly every eight rounds.
const MINIMUMS = [10, 20, 50, 100, 200, 500, 1000]
export const ROUNDS_PER_MINIMUM = 8
export const tableMinimum = (round: number) => MINIMUMS[Math.min(MINIMUMS.length - 1, Math.floor(round / ROUNDS_PER_MINIMUM))] ?? MINIMUM_BET

export const isBlackjack = (hand: { cards: readonly number[]; split: boolean }) => hand.cards.length === 2 && !hand.split && handTotal(hand.cards).total === 21
export const isBust = (cards: readonly number[]) => handTotal(cards).total > 21

// One card from the shoe, optionally from only the cards a test accepts. Returns the card and the new counts.
export function drawFromShoe(shoe: readonly number[], rng: Rng, accepts: (card: number) => boolean = () => true): { card: number; shoe: number[] } {
  const weights = shoe.map((count, card) => (accepts(card) ? count : 0))
  let pick = rng.int(sum(weights))
  for (let card = 0; card < 52; card++) {
    if (pick < at(weights, card)) {
      const next = shoe.slice()
      next[card] = at(next, card) - 1
      return { card, shoe: next }
    }
    pick -= at(weights, card)
  }
  throw new Error("the shoe is empty")
}

function drawer(shoe: readonly number[], rng: Rng) {
  let current = shoe.slice()
  return {
    draw(accepts?: (card: number) => boolean) {
      const drawn = drawFromShoe(current, rng, accepts)
      current = drawn.shoe
      return drawn.card
    },
    get shoe() {
      return current
    },
  }
}

// Alone against the dealer with `stack` chips, as the web version's solo table.
export function newBlackjack(stack: number, names: readonly string[] = ["You"]): Blackjack {
  const seats = names.length
  return {
    solo: seats === 1,
    seats,
    names: names.slice(),
    stacks: fill(seats, stack),
    bets: fill(seats, 0),
    phase: "bet",
    round: 0,
    shoe: freshShoe(),
    hands: [],
    active: -1,
    dealer: [],
    peeked: false,
    reshuffled: false,
    lastRound: null,
    quit: false,
    best: stack,
    minimum: MINIMUM_BET,
  }
}

const minimumOf = (state: Blackjack) => state.minimum ?? MINIMUM_BET
export const canBet = (state: Blackjack, seat: number) => at(state.stacks, seat) >= minimumOf(state)
export const bettors = (state: Blackjack) => state.stacks.map((_, seat) => seat).filter(seat => canBet(state, seat) && at(state.bets, seat) === 0)

// The web version's tables end after ten rounds; here a table plays on, its minimum
// rising, until at most one player can still bet: each plays the house, and
// the last with money wins the table.
function nextRound(state: Blackjack): Blackjack {
  const best = Math.max(state.best, ...state.stacks)
  const minimum = state.solo ? minimumOf(state) : tableMinimum(state.round)
  const next = { ...state, minimum }
  const able = state.stacks.filter((_, seat) => canBet(next, seat)).length
  const finished = state.solo ? state.quit || able === 0 : able <= 1
  return { ...next, best, bets: fill(state.seats, 0), hands: [], active: -1, dealer: [], peeked: false, phase: finished ? "over" : "bet" }
}

// The table's winner: the one player who can still bet, else the most chips, else nobody (the house).
export function blackjackWinner(state: Blackjack): number {
  const able = state.stacks.map((_, seat) => seat).filter(seat => canBet(state, seat))
  if (able.length === 1) return able[0] ?? -1
  const most = Math.max(...state.stacks)
  return most > 0 && state.stacks.filter(stack => stack === most).length === 1 ? state.stacks.indexOf(most) : -1
}

export function legalBlackjackBet(state: Blackjack, seat: number, amount: number): boolean {
  return state.phase === "bet" && bettors(state).includes(seat) && Number.isInteger(amount) && amount >= minimumOf(state) && amount % MINIMUM_BET === 0 && amount <= at(state.stacks, seat)
}

export function placeBet(state: Blackjack, seat: number, amount: number, rng: Rng): Blackjack {
  const stacks = state.stacks.slice()
  const bets = state.bets.slice()
  stacks[seat] = at(stacks, seat) - amount
  bets[seat] = amount
  const next = { ...state, stacks, bets }
  return bettors(next).length ? next : dealRound(next, rng)
}

const completesBlackjack = (upCard: number) => (card: number) => valueOf(card) + valueOf(upCard) === 21

function dealRound(state: Blackjack, rng: Rng): Blackjack {
  const shuffled = shoeSize(state.shoe) < RESHUFFLE_BELOW
  const cards = drawer(shuffled ? freshShoe() : state.shoe, rng)
  const seatsIn = state.bets.map((bet, seat) => (bet > 0 ? seat : -1)).filter(seat => seat >= 0)
  const firsts = seatsIn.map(() => cards.draw())
  const upCard = cards.draw()
  let hands: BjHand[] = seatsIn.map((seat, index) => ({ seat, cards: [at(firsts, index), cards.draw()], bet: at(state.bets, seat), doubled: false, split: false, done: false, outcome: "", payout: 0 }))
  hands = hands.map(hand => ({ ...hand, done: isBlackjack(hand) }))
  let dealer = [upCard]
  let peeked = false
  if (valueOf(upCard) >= 10) {
    // The peek: is the hole card the one card value that makes 21? Sample it now; if not, it stays in the shoe.
    const candidate = drawFromShoe(cards.shoe, rng)
    if (completesBlackjack(upCard)(candidate.card)) {
      dealer = [upCard, candidate.card]
      return settle({ ...state, shoe: candidate.shoe, hands, dealer, peeked: false, phase: "play", reshuffled: shuffled })
    }
    peeked = true
  }
  return advance({ ...state, shoe: cards.shoe, hands, dealer, peeked, phase: "play", active: -1, reshuffled: shuffled }, rng)
}

// Moves play to the next hand that still has a decision, or to the dealer when none is left.
function advance(state: Blackjack, rng: Rng): Blackjack {
  const active = state.hands.findIndex((hand, index) => index > state.active && !hand.done)
  if (active >= 0) return { ...state, active }
  return settle(playDealer(state, rng))
}

export type BjAction = "hit" | "stand" | "double" | "split"

export function options(state: Blackjack, seat: number): BjAction[] {
  if (state.phase !== "play" || state.active < 0) return []
  const hand = state.hands[state.active]
  if (!hand || hand.seat !== seat || hand.done) return []
  const list: BjAction[] = ["hit", "stand"]
  const twoCards = hand.cards.length === 2
  if (twoCards && at(state.stacks, seat) >= hand.bet) list.push("double")
  const alreadySplit = state.hands.some(other => other.seat === seat && other.split)
  if (twoCards && !alreadySplit && valueOf(at(hand.cards, 0)) === valueOf(at(hand.cards, 1)) && at(state.stacks, seat) >= hand.bet) list.push("split")
  return list
}

const finishBjHand = (hand: BjHand): BjHand => ({ ...hand, done: hand.done || handTotal(hand.cards).total >= 21 })

export function decide(state: Blackjack, seat: number, action: BjAction, rng: Rng): Blackjack {
  const cards = drawer(state.shoe, rng)
  const hands = state.hands.slice()
  const stacks = state.stacks.slice()
  const hand = hands[state.active]
  if (!hand) return state
  if (action === "hit") {
    hands[state.active] = finishBjHand({ ...hand, cards: [...hand.cards, cards.draw()] })
  } else if (action === "stand") {
    hands[state.active] = { ...hand, done: true }
  } else if (action === "double") {
    stacks[seat] = at(stacks, seat) - hand.bet
    hands[state.active] = { ...hand, cards: [...hand.cards, cards.draw()], bet: hand.bet * 2, doubled: true, done: true }
  } else if (action === "split") {
    stacks[seat] = at(stacks, seat) - hand.bet
    const aces = bjRank(at(hand.cards, 0)) === 0
    const pair = hand.cards.map(card => finishBjHand({ ...hand, cards: [card, cards.draw()], split: true, done: aces }))
    hands.splice(state.active, 1, ...pair)
  }
  const next = { ...state, hands, stacks, shoe: cards.shoe }
  const current = next.hands[state.active]
  return current?.done ? advance(next, rng) : next
}

// The hole card comes out now. Then the dealer draws to 17 and stands on every 17, soft ones included, unless
// every hand is already decided (all bust or blackjack).
export function playDealer<T extends { dealer: number[]; peeked: boolean; shoe: number[]; hands: { cards: number[]; split: boolean }[] }>(state: T, rng: Rng): T {
  const cards = drawer(state.shoe, rng)
  const upCard = at(state.dealer, 0)
  const hole = cards.draw(state.peeked ? card => !completesBlackjack(upCard)(card) : undefined)
  const dealer = [upCard, hole]
  const live = state.hands.some(hand => !isBust(hand.cards) && !isBlackjack(hand))
  while (live && handTotal(dealer).total < 17) dealer.push(cards.draw())
  return { ...state, dealer, shoe: cards.shoe, peeked: false }
}

export function payoutFor(hand: { cards: readonly number[]; bet: number; split: boolean }, dealer: readonly number[]): { outcome: string; payout: number } {
  const dealerBlackjack = dealer.length === 2 && handTotal(dealer).total === 21
  const player = handTotal(hand.cards).total
  const dealerTotal = handTotal(dealer).total
  if (isBlackjack(hand)) return dealerBlackjack ? { outcome: "push", payout: hand.bet } : { outcome: "blackjack", payout: hand.bet * 2.5 }
  if (dealerBlackjack) return { outcome: "lose", payout: 0 }
  if (player > 21) return { outcome: "bust", payout: 0 }
  if (dealerTotal > 21 || player > dealerTotal) return { outcome: "win", payout: hand.bet * 2 }
  if (player === dealerTotal) return { outcome: "push", payout: hand.bet }
  return { outcome: "lose", payout: 0 }
}

function settle(state: Blackjack): Blackjack {
  const stacks = state.stacks.slice()
  const net = fill(state.seats, 0)
  const hands = state.hands.map(hand => {
    const { outcome, payout } = payoutFor(hand, state.dealer)
    stacks[hand.seat] = at(stacks, hand.seat) + payout
    net[hand.seat] = at(net, hand.seat) + payout - hand.bet
    return { ...hand, outcome, payout, done: true }
  })
  const lastRound: BjRound = { dealer: state.dealer, hands, net, round: state.round + 1, reshuffled: Boolean(state.reshuffled) }
  return nextRound({ ...state, stacks, hands, lastRound, round: state.round + 1, reshuffled: false })
}

// ---------- Teen Patti: hands ----------

const TEEN_CATEGORIES = ["High card", "Pair", "Color", "Sequence", "Pure sequence", "Trail"]

// A sequence's place: A-K-Q is 13 (highest), A-2-3 is 12, then K-Q-J is 11 down to 4-3-2 at 2. Not a sequence: -1.
export function sequenceValue(ranks: readonly number[]): number {
  const [high = 0, middle = 0, low = 0] = ranks
  if (high === 12 && middle === 11 && low === 10) return 13
  if (high === 12 && middle === 1 && low === 0) return 12
  if (high - middle === 1 && middle - low === 1) return high
  return -1
}

const teenScore = (category: number, values: readonly number[]) => values.reduce((total, value) => total * 14 + value, category)

// A number that orders any two hands: higher wins, equal splits.
export function evaluateThree(cards: readonly number[]): number {
  const ranks = cards.map(rankOf).sort((a, b) => b - a)
  const flush = suitOfCard(at(cards, 0)) === suitOfCard(at(cards, 1)) && suitOfCard(at(cards, 1)) === suitOfCard(at(cards, 2))
  const sequence = sequenceValue(ranks)
  const [first = 0, second = 0, third = 0] = ranks
  if (first === third) return teenScore(5, [first, 0, 0])
  if (sequence >= 0) return teenScore(flush ? 4 : 3, [sequence, 0, 0])
  if (flush) return teenScore(2, ranks)
  if (first === second || second === third) {
    const pair = second
    const kicker = first === pair ? third : first
    return teenScore(1, [pair, kicker, 0])
  }
  return teenScore(0, ranks)
}

export const categoryOfThree = (value: number) => Math.floor(value / 14 ** 3)

export function describeThree(value: number): string {
  const category = categoryOfThree(value)
  const top = Math.floor(value / 14 ** 2) % 14
  const label = (rank: number) => HIGH_LABELS[rank] ?? ""
  if (category === 5) return `Trail of ${label(top)}s`
  if (category === 4 || category === 3) {
    const run = top === 13 ? "A-K-Q" : top === 12 ? "A-2-3" : `${label(top)}-${label(top - 1)}-${label(top - 2)}`
    return `${TEEN_CATEGORIES[category]} ${run}`
  }
  if (category === 1) return `Pair of ${label(top)}s`
  return `${TEEN_CATEGORIES[category]}, ${label(top)} high`
}

// ---------- Teen Patti: the table and the dealer ----------

// As with Hold'em, the hands ride in the state instead of behind commitments,
// and a settled round stays on show ("done") until the next is asked for.

export const STARTING_COINS = 1000
export const BOOT = 10
export const MAX_STAKE = BOOT * 32
export const POT_LIMIT = BOOT * 128
export const MAX_BLIND_TURNS = 4

export type TeenMove =
  | { type: "pack" }
  | { type: "see" }
  | { type: "chaal"; double: boolean }
  | { type: "show" }
  | { type: "sideshow" }
  | { type: "answer"; accept: boolean }
export type TeenRound = { round: number; pot: number; winners: number[]; description: string; how: string; shown: number[] }
export type Teen = {
  seats: number
  names: string[]
  coins: number[]
  round: number
  rounds: number
  boot: number
  stake: number
  button: number
  phase: "deal" | "bet" | "see" | "sideshow" | "judge" | "reveal" | "done" | "over"
  inRound: boolean[]
  packed: boolean[]
  seen: boolean[]
  blindTurns: number[]
  committed: number[]
  toAct: number
  asker: number
  asked: number
  showSeats: number[]
  shown: number[]
  lastAction: { seat: number; text: string }
  lastRound: TeenRound | null
  winners: number[]
  // Three cards a seat (-1 for none), the seats whose hands the person has
  // seen in a sideshow, and what each seat did last.
  hands: number[]
  peeked: number[]
  said: string[]
}

export const isActive = (state: Teen, seat: number) => flag(state.inRound, seat) && !flag(state.packed, seat)
export const activeSeats = (state: Teen) => Array.from({ length: state.seats }, (_, seat) => seat).filter(seat => isActive(state, seat))
export const potOf = (state: Teen) => sum(state.committed)

function previousSeat(state: { seats: number }, from: number, accepts: (seat: number) => boolean): number {
  for (let step = 1; step <= state.seats; step++) {
    const seat = (from - step + state.seats * 2) % state.seats
    if (accepts(seat)) return seat
  }
  return -1
}

const nextActive = (state: Teen, from: number) => nextSeat(state, from, seat => isActive(state, seat))
export const previousActive = (state: Teen, from: number) => previousSeat(state, from, seat => isActive(state, seat))
export const handOf = (state: Teen, seat: number) => [at(state.hands, seat * 3), at(state.hands, seat * 3 + 1), at(state.hands, seat * 3 + 2)]

// A table plays on until one player holds every coin. The web version stopped
// after ten rounds; a positive `rounds` still caps it, for a test.
export function newTeen(names: readonly string[], firstButton: number, coins?: readonly number[], rounds = 0): Teen {
  const seats = names.length
  return startRound({
    seats,
    names: names.slice(),
    coins: coins?.slice() ?? fill(seats, STARTING_COINS),
    round: 0,
    rounds,
    boot: BOOT,
    stake: BOOT,
    button: (firstButton + seats - 1) % seats,
    phase: "deal",
    inRound: fill(seats, false),
    packed: fill(seats, false),
    seen: fill(seats, false),
    blindTurns: fill(seats, 0),
    committed: fill(seats, 0),
    toAct: -1,
    asker: -1,
    asked: -1,
    showSeats: [],
    shown: fill(seats * 3, -1),
    lastAction: { seat: -1, text: "" },
    lastRound: null,
    winners: [],
    hands: fill(seats * 3, -1),
    peeked: [],
    said: fill(seats, ""),
  })
}

// The boot for a round: 10, and with no cap on rounds it doubles every
// BOOT_ROUNDS rounds, as blinds rise, so a game to the last coin ends.
export const BOOT_ROUNDS = 5
export const bootFor = (round: number, capped: boolean) => (capped ? BOOT : BOOT * 2 ** Math.floor(Math.max(0, round - 1) / BOOT_ROUNDS))

function startRound(state: Teen): Teen {
  const hasCoins = (seat: number) => at(state.coins, seat) > 0
  const alive = state.coins.filter(coins => coins > 0).length
  if (alive <= 1 || (state.rounds > 0 && state.round >= state.rounds)) {
    const most = Math.max(...state.coins)
    const winners = state.coins.map((_, seat) => seat).filter(seat => at(state.coins, seat) === most)
    return { ...state, phase: "over", toAct: -1, asker: -1, asked: -1, showSeats: [], committed: fill(state.seats, 0), winners }
  }
  const button = nextSeat(state, state.button, hasCoins)
  const coins = state.coins.slice()
  const boot = bootFor(state.round + 1, state.rounds > 0)
  const committed = coins.map(each => Math.min(boot, each))
  committed.forEach((posted, seat) => {
    coins[seat] = at(coins, seat) - posted
  })
  return {
    ...state,
    round: state.round + 1,
    button,
    coins,
    committed,
    boot,
    stake: boot,
    phase: "deal",
    inRound: state.coins.map(each => each > 0),
    packed: fill(state.seats, false),
    seen: fill(state.seats, false),
    blindTurns: fill(state.seats, 0),
    toAct: -1,
    asker: -1,
    asked: -1,
    showSeats: [],
    shown: fill(state.seats * 3, -1),
    hands: fill(state.seats * 3, -1),
    peeked: [],
    said: state.coins.map(each => (each > 0 ? `boot ${Math.min(boot, each)}` : "")),
    lastAction: { seat: -1, text: "" },
  }
}

const reveal = (state: Teen, text: string): Teen => ({ ...state, phase: "reveal", toAct: -1, asker: -1, asked: -1, showSeats: activeSeats(state), lastAction: { seat: state.lastAction.seat, text } })

// Cards are dealt three a seat, then the seat left of the dealer acts. A player whose boot took every coin they
// had leaves nothing to bet, so everyone shows at once.
export function withDeal(state: Teen, hands: readonly number[]): Teen {
  const dealt: Teen = { ...state, hands: hands.slice(), phase: "bet", toAct: nextActive(state, state.button) }
  if (activeSeats(dealt).some(seat => at(dealt.coins, seat) === 0)) return reveal(dealt, "Show")
  return dealt
}

export const withSeenCards = (state: Teen): Teen => ({ ...state, phase: "bet" })

// The dealer compared the two hands privately. The loser packs and play passes on from the asker; the asker
// loses a tie, so a sideshow always ends with someone packing.
function judgeSideshow(state: Teen): Teen {
  const { asker, asked } = state
  const loser = evaluateThree(handOf(state, asker)) > evaluateThree(handOf(state, asked)) ? asked : asker
  const peeked = state.peeked.slice()
  if (asker === 0 && !peeked.includes(asked)) peeked.push(asked)
  if (asked === 0 && !peeked.includes(asker)) peeked.push(asker)
  const packed = state.packed.slice()
  packed[loser] = true
  const said = state.said.slice()
  said[loser] = "loses the sideshow"
  const next: Teen = { ...state, packed, peeked, said, phase: "bet", asker: -1, asked: -1, lastAction: { seat: loser, text: "loses the sideshow" } }
  return { ...next, toAct: nextActive(next, state.asker) }
}

// A show: every hand still in turns over, and the best takes the pot.
function withShown(state: Teen): Teen {
  const shown = state.shown.slice()
  for (const seat of state.showSeats) handOf(state, seat).forEach((card, index) => (shown[seat * 3 + index] = card))
  const scores = state.coins.map((_, seat) => (state.showSeats.includes(seat) ? evaluateThree(shown.slice(seat * 3, seat * 3 + 3)) : -1))
  const best = Math.max(...scores)
  const winners = best < 0 ? state.showSeats.slice(0, 1) : seatsFromButton(state).filter(seat => at(scores, seat) === best)
  return payOut({ ...state, shown }, winners, best < 0 ? "" : describeThree(best), "show")
}

function payOut(state: Teen, winners: readonly number[], description: string, how: string): Teen {
  const pot = potOf(state)
  const share = Math.floor(pot / winners.length)
  const coins = state.coins.slice()
  winners.forEach((seat, index) => {
    coins[seat] = at(coins, seat) + share + (index < pot - share * winners.length ? 1 : 0)
  })
  const lastRound: TeenRound = { round: state.round, pot, winners: winners.slice(), description, how, shown: state.shown }
  return { ...state, coins, lastRound, committed: fill(state.seats, 0), phase: "done", toAct: -1, asker: -1, asked: -1 }
}

export const nextTeenRound = (state: Teen): Teen => startRound(state)

// What a chaal costs: a blind player bets the stake, a seen player twice the stake; doubling raises the stake.
export const chaalAmount = (state: Teen, seat: number, double: boolean) => state.stake * (flag(state.seen, seat) ? 2 : 1) * (double ? 2 : 1)
export const canDouble = (state: Teen) => state.stake * 2 <= state.boot * 32
export const showCost = (state: Teen, seat: number) => state.stake * (flag(state.seen, seat) ? 2 : 1)
export const mustSee = (state: Teen, seat: number) => !flag(state.seen, seat) && at(state.blindTurns, seat) >= MAX_BLIND_TURNS

// The most anyone can still put in before the round is capped: the pot limit, or the smallest bankroll left
// among the players still in (so nobody is ever asked for coins they don't have, and no side pots are needed).
export function roomFor(state: Teen, seat: number): number {
  const bankroll = Math.min(...activeSeats(state).map(each => at(state.committed, each) + at(state.coins, each)))
  return Math.max(0, Math.min(bankroll - at(state.committed, seat), state.boot * 128 - potOf(state)))
}

function pay(state: Teen, seat: number, amount: number): { state: Teen; paid: number; capped: boolean } {
  const paid = Math.min(amount, roomFor(state, seat))
  const coins = state.coins.slice()
  const committed = state.committed.slice()
  coins[seat] = at(coins, seat) - paid
  committed[seat] = at(committed, seat) + paid
  return { state: { ...state, coins, committed }, paid, capped: paid < amount }
}

export function sideshowTarget(state: Teen, seat: number): number {
  if (!flag(state.seen, seat) || activeSeats(state).length < 3) return -1
  const target = previousActive(state, seat)
  return target >= 0 && flag(state.seen, target) ? target : -1
}

export function canShow(state: Teen, seat: number): boolean {
  const active = activeSeats(state)
  if (active.length !== 2) return false
  const other = active.find(each => each !== seat) ?? -1
  return !(flag(state.seen, seat) && !flag(state.seen, other))
}

export function legalTeen(state: Teen, seat: number, move: TeenMove): boolean {
  if (state.phase === "sideshow") return seat === state.asked && move.type === "answer" && typeof move.accept === "boolean"
  if (state.phase !== "bet" || state.toAct !== seat) return false
  switch (move.type) {
    case "pack":
      return true
    case "see":
      return !flag(state.seen, seat)
    case "chaal":
      return typeof move.double === "boolean" && !mustSee(state, seat) && (!move.double || canDouble(state))
    case "show":
      return !mustSee(state, seat) && canShow(state, seat)
    case "sideshow":
      return sideshowTarget(state, seat) >= 0
    default:
      return false
  }
}

function passOn(state: Teen, seat: number, text: string): Teen {
  const said = state.said.slice()
  said[seat] = text
  return { ...state, said, phase: "bet", toAct: nextActive(state, seat), asker: -1, asked: -1, lastAction: { seat, text } }
}

export function applyTeen(state: Teen, seat: number, move: TeenMove): Teen {
  const saying = (next: Teen, text: string): Teen => {
    const said = next.said.slice()
    said[seat] = text
    return { ...next, said }
  }
  if (move.type === "answer") {
    if (!move.accept) return passOn(saying(state, "refuses"), state.asker, "sideshow refused")
    return { ...saying(state, "accepts"), phase: "judge", toAct: -1, lastAction: { seat, text: "accepts the sideshow" } }
  }
  if (move.type === "pack") {
    const packed = state.packed.slice()
    packed[seat] = true
    const next = saying({ ...state, packed, lastAction: { seat, text: "packs" } }, "packs")
    const left = activeSeats(next)
    if (left.length === 1) return payOut(next, left, "", "pack")
    return passOn(next, seat, "packs")
  }
  if (move.type === "see") {
    const seen = state.seen.slice()
    seen[seat] = true
    return { ...saying(state, "sees"), seen, phase: "see", lastAction: { seat, text: "sees" } }
  }
  if (move.type === "chaal") {
    const blind = !flag(state.seen, seat)
    const stake = move.double ? state.stake * 2 : state.stake
    const { state: paid, paid: amount, capped } = pay(state, seat, chaalAmount(state, seat, move.double))
    const text = `${blind ? "blind" : "chaal"} ${amount}`
    const blindTurns = state.blindTurns.slice()
    if (blind) blindTurns[seat] = at(blindTurns, seat) + 1
    const next = saying({ ...paid, stake, blindTurns, lastAction: { seat, text } }, text)
    return capped ? reveal(next, text) : passOn(next, seat, text)
  }
  if (move.type === "show") {
    const { state: paid, paid: amount } = pay(state, seat, showCost(state, seat))
    return reveal(saying({ ...paid, lastAction: { seat, text: "" } }, `show for ${amount}`), `show for ${amount}`)
  }
  const target = sideshowTarget(state, seat)
  const { state: paid, paid: amount, capped } = pay(state, seat, chaalAmount(state, seat, false))
  if (capped) return reveal({ ...paid, lastAction: { seat, text: "" } }, `chaal ${amount}`)
  return { ...saying(paid, `sideshow for ${amount}`), phase: "sideshow", toAct: -1, asker: seat, asked: target, lastAction: { seat, text: `sideshow for ${amount}` } }
}

// The dealer settles everything due at once: a deal, a look at one's cards, a sideshow, a show.
export function dealTeen(state: Teen, rng: Rng): Teen {
  let current = state
  for (let guard = 0; guard < 100; guard++) {
    if (current.phase === "deal") {
      const deck = rng.shuffle(Array.from({ length: 52 }, (_, card) => card))
      const hands = fill(current.seats * 3, -1)
      let next = 0
      current.inRound.forEach((inRound, seat) => {
        if (!inRound) return
        for (let index = 0; index < 3; index++) hands[seat * 3 + index] = at(deck, next + index)
        next += 3
      })
      current = withDeal(current, hands)
    } else if (current.phase === "see") current = withSeenCards(current)
    else if (current.phase === "judge") current = judgeSideshow(current)
    else if (current.phase === "reveal") current = withShown(current)
    else return current
  }
  return current
}

// ---------- Teen Patti: the bot ----------

// It bets blind for a turn or two (and sometimes bluffs a double), then looks.
// The web version's bot, seen, packed below a strength bar that rose with the stake
// alone, so it packed pairs to a player who doubled blind every turn, whose
// hand is any three cards: pressing Double won most tables. This one prices
// each bet instead: its chance of beating the hands its rivals could hold,
// against what the bet costs and what the pot pays.

const TEEN_SAMPLES = 160
// The share of a seen rival's hands the bot reads as bets on nothing.
const TEEN_BLUFFS = 0.3

// Roughly 0 (seven high) to 1 (a trail), from the hand's category and its top card.
export function strength(cards: readonly number[]): number {
  const value = evaluateThree(cards)
  const category = categoryOfThree(value)
  const top = Math.max(...cards.map(rankOf))
  const steps = [0, 0.45, 0.65, 0.75, 0.88, 0.95]
  return category === 0 ? Math.max(0, (top - 5) / 7) * 0.4 : at(steps, category) + (top / 12) * 0.05
}

const chaal = (state: Teen, double: boolean): TeenMove => ({ type: "chaal", double: double && canDouble(state) })

// How likely a seen rival still betting at this stake is to hold a hand of
// `power`: a player who looked and stayed in is choosier the higher the stake
// has gone (a bar of 0.1, and 0.1 more for each doubling, to 0.6), but some
// bet on anything.
function seenOdds(state: Teen, power: number): number {
  const bar = Math.min(0.6, 0.1 + 0.1 * Math.log2(Math.max(1, state.stake / state.boot)))
  return TEEN_BLUFFS + (1 - TEEN_BLUFFS) * clamp((power - bar) / 0.2 + 0.5, 0, 1)
}

// The chance `cards` beat every rival still in, a tie counting as a share.
// Each rival's hand is drawn from what the bot can know, never from the deal:
// a blind player holds any three cards, a seen one is weighted by seenOdds.
export function teenEquity(state: Teen, seat: number, cards: readonly number[], rng: Rng, samples = TEEN_SAMPLES): number {
  const rivals = activeSeats(state).filter(other => other !== seat)
  if (!rivals.length) return 1
  const deck = Array.from({ length: 52 }, (_, card) => card).filter(card => !cards.includes(card))
  const mine = evaluateThree(cards)
  let total = 0
  for (let sample = 0; sample < samples; sample++) {
    // Cards before `top` are dealt this sample; a hand put back moves `top` back.
    let top = 0
    const take = () => {
      const index = top + rng.int(deck.length - top)
      const card = at(deck, index)
      deck[index] = at(deck, top)
      deck[top] = card
      top += 1
      return card
    }
    let best = -1
    let ties = 0
    for (const rival of rivals) {
      let hand: number[] = []
      for (let attempt = 0; attempt < 8; attempt++) {
        const start = top
        hand = [take(), take(), take()]
        if (!flag(state.seen, rival) || attempt === 7 || rng.next() < seenOdds(state, strength(hand))) break
        top = start
      }
      const value = evaluateThree(hand)
      if (value > best) {
        best = value
        ties = 0
      }
      if (value === best) ties += 1
    }
    if (mine > best) total += 1
    else if (mine === best) total += 1 / (ties + 1)
  }
  return total / samples
}

function blindMove(state: Teen, seat: number, rng: Rng): TeenMove {
  if (mustSee(state, seat)) return { type: "see" }
  const style = styleOf(seat)
  const pressure = state.stake / state.boot
  const lookChance = 0.2 + at(state.blindTurns, seat) * 0.25 + (pressure >= 4 ? 0.25 : 0) - style.loose * 0.1
  if (rng.next() < lookChance) return { type: "see" }
  if (canShow(state, seat) && pressure >= 4 && rng.next() < 0.3) return { type: "show" }
  return chaal(state, rng.next() < 0.15 * style.bluff)
}

// Seen, it stays in while its chance of winning beats the price of the bet,
// by a margin that grows with the rivals still to bet after it; it raises
// with a strong hand, calls a show heads-up when that pays, asks a sideshow
// with a middling hand, and now and then bets on nothing.
function seenMove(state: Teen, seat: number, cards: readonly number[], rng: Rng, samples = TEEN_SAMPLES): TeenMove {
  const style = styleOf(seat)
  const equity = teenEquity(state, seat, cards, rng, samples)
  const pot = potOf(state)
  const cost = Math.min(chaalAmount(state, seat, false), roomFor(state, seat))
  const price = cost / (pot + cost)
  const rivals = activeSeats(state).length - 1
  const showable = rivals === 1 && canShow(state, seat)
  const sideshow = sideshowTarget(state, seat) >= 0
  // Near the pot limit everyone shows, so a strong hand calls the show itself.
  const reach = pot / (state.boot * 128)
  const margin = 0.03 + 0.02 * (rivals - 1) - style.loose * 0.04
  const strong = rivals > 1 ? 0.5 : 0.7
  if (equity >= strong) {
    if (showable && (reach > 0.6 || rng.next() < 0.15)) return { type: "show" }
    return chaal(state, rng.next() < 0.55 * style.press)
  }
  if (equity >= price + margin) {
    if (showable && rng.next() < 0.5) return { type: "show" }
    if (sideshow && rng.next() < 0.2) return { type: "sideshow" }
    return chaal(state, false)
  }
  if (sideshow && equity >= price && rng.next() < 0.5) return { type: "sideshow" }
  if (rng.next() < 0.05 * style.bluff) return chaal(state, rng.next() < 0.3)
  return { type: "pack" }
}

// A bot knows its own cards only once it has seen them.
// `samples` as for holdemBot.
export function teenBot(state: Teen, seat: number, rng: Rng, samples = TEEN_SAMPLES): TeenMove {
  const cards = flag(state.seen, seat) ? handOf(state, seat) : null
  if (state.phase === "sideshow") return { type: "answer", accept: Boolean(cards) && strength(cards ?? []) >= 0.3 + rng.next() * 0.25 - styleOf(seat).loose * 0.05 }
  if (!flag(state.seen, seat)) return blindMove(state, seat, rng)
  if (!cards) return { type: "pack" }
  return seenMove(state, seat, cards, rng, samples)
}

// ---------- Klondike ----------

// rank = card % 13 (0 ace to 12 king). Piles are named by strings: "stock", "waste", "f" (the foundations,
// one per suit; "f0".."f3" as a source) and "t0".."t6" (the tableau).

export type Pile = { down: number[]; up: number[] }
export type Klondike = {
  seed: string
  drawCount: number
  stock: number[]
  waste: number[]
  foundations: number[]
  tableau: Pile[]
  moves: number
  startedAt: number
  finishedAt: number
  won: boolean
  history: string[]
}

const klRank = (card: number) => card % 13
const HISTORY_LIMIT = 100

export function shuffledKlondike(seed: string): number[] {
  return makeRng(hashSeed("klondike", seed)).shuffle(Array.from({ length: 52 }, (_, card) => card))
}

export function newDeal(seed: string, drawCount: number): Klondike {
  const deck = shuffledKlondike(seed)
  const tableau: Pile[] = []
  let next = 0
  for (let pile = 0; pile < 7; pile++) {
    const cards = deck.slice(next, next + pile + 1)
    next += pile + 1
    tableau.push({ down: cards.slice(0, -1), up: cards.slice(-1) })
  }
  return { seed: String(seed), drawCount, stock: deck.slice(next), waste: [], foundations: [0, 0, 0, 0], tableau, moves: 0, startedAt: 0, finishedAt: 0, won: false, history: [] }
}

const tableauIndex = (name: string) => (/^t[0-6]$/.test(name) ? Number(name[1]) : -1)
const topOf = (list: readonly number[]) => list[list.length - 1]

// The cards a move would pick up, or null when that is not possible.
export function cardsAt(state: Klondike, from: string, count: number): number[] | null {
  if (from === "waste") return count === 1 && state.waste.length ? [at(state.waste, state.waste.length - 1)] : null
  if (/^f[0-3]$/.test(from)) {
    const suit = Number(from[1])
    return count === 1 && at(state.foundations, suit) > 0 ? [suit * 13 + at(state.foundations, suit) - 1] : null
  }
  const index = tableauIndex(from)
  if (index < 0 || !Number.isInteger(count) || count < 1) return null
  const up = state.tableau[index]?.up ?? []
  return count <= up.length ? up.slice(up.length - count) : null
}

export const fitsFoundation = (state: Klondike, card: number) => at(state.foundations, suitOfCard(card)) === klRank(card)

export function fitsTableau(state: Klondike, card: number, index: number): boolean {
  const pile = state.tableau[index]
  if (!pile) return false
  const top = topOf(pile.up)
  if (top === undefined) return pile.down.length === 0 && klRank(card) === 12
  return isRedCard(top) !== isRedCard(card) && klRank(top) === klRank(card) + 1
}

export function canMove(state: Klondike, from: string, count: number, to: string): boolean {
  if (state.won || from === to) return false
  const cards = cardsAt(state, from, count)
  if (!cards) return false
  if (to === "f") return cards.length === 1 && !/^f/.test(from) && fitsFoundation(state, at(cards, 0))
  const index = tableauIndex(to)
  return index >= 0 && fitsTableau(state, at(cards, 0), index)
}

export const canDraw = (state: Klondike) => !state.won && (state.stock.length > 0 || state.waste.length > 0)
export const allFaceUp = (state: Klondike) => state.tableau.every(pile => pile.down.length === 0)

// The layout as a short string, for undo. Characters 48..99 stand for cards; "|" and "." separate piles.
const encodeCards = (cards: readonly number[]) => cards.map(card => String.fromCharCode(48 + card)).join("")
const decodeCards = (text: string) => Array.from(text, character => character.charCodeAt(0) - 48)

export function encodeLayout(state: Klondike): string {
  return [encodeCards(state.stock), encodeCards(state.waste), state.foundations.join(","), ...state.tableau.map(pile => `${encodeCards(pile.down)}.${encodeCards(pile.up)}`)].join("|")
}

export function decodeLayout(text: string): Pick<Klondike, "stock" | "waste" | "foundations" | "tableau"> {
  const [stock = "", waste = "", foundations = "0,0,0,0", ...piles] = text.split("|")
  return {
    stock: decodeCards(stock),
    waste: decodeCards(waste),
    foundations: foundations.split(",").map(Number),
    tableau: piles.map(pile => {
      const [down = "", up = ""] = pile.split(".")
      return { down: decodeCards(down), up: decodeCards(up) }
    }),
  }
}

function withoutTop(state: Klondike, from: string, count: number): Partial<Klondike> {
  if (from === "waste") return { waste: state.waste.slice(0, -1) }
  if (/^f[0-3]$/.test(from)) {
    const foundations = state.foundations.slice()
    const suit = Number(from[1])
    foundations[suit] = at(foundations, suit) - 1
    return { foundations }
  }
  const index = tableauIndex(from)
  const tableau = state.tableau.slice()
  const pile = tableau[index] ?? { down: [], up: [] }
  const up = pile.up.slice(0, pile.up.length - count)
  tableau[index] = up.length || !pile.down.length ? { down: pile.down, up } : { down: pile.down.slice(0, -1), up: [at(pile.down, pile.down.length - 1)] }
  return { tableau }
}

function placed(state: Klondike, cards: readonly number[], to: string): Partial<Klondike> {
  if (to === "f") {
    const foundations = state.foundations.slice()
    const suit = suitOfCard(at(cards, 0))
    foundations[suit] = at(foundations, suit) + 1
    return { foundations }
  }
  const index = tableauIndex(to)
  const tableau = state.tableau.slice()
  const pile = tableau[index] ?? { down: [], up: [] }
  tableau[index] = { down: pile.down, up: [...pile.up, ...cards] }
  return { tableau }
}

function stamp(state: Klondike, time: number, changes: Partial<Klondike>): Klondike {
  const next: Klondike = { ...state, ...changes, moves: state.moves + 1, startedAt: state.startedAt || time || 0 }
  const won = next.foundations.every(count => count === 13)
  return { ...next, won, finishedAt: won ? time || next.startedAt : 0 }
}

const remembered = (state: Klondike) => [...state.history, encodeLayout(state)].slice(-HISTORY_LIMIT)

export function moveCards(state: Klondike, from: string, count: number, to: string, time: number): Klondike {
  const cards = cardsAt(state, from, count) ?? []
  const lifted = { ...state, ...withoutTop(state, from, count) }
  return stamp(state, time, { ...withoutTop(state, from, count), ...placed(lifted, cards, to), history: remembered(state) })
}

export function drawStock(state: Klondike, time: number): Klondike {
  if (!state.stock.length) return stamp(state, time, { stock: state.waste.slice().reverse(), waste: [], history: remembered(state) })
  const taken = state.stock.slice(-state.drawCount).reverse()
  return stamp(state, time, { stock: state.stock.slice(0, -taken.length), waste: [...state.waste, ...taken], history: remembered(state) })
}

export function undo(state: Klondike): Klondike {
  const last = state.history[state.history.length - 1]
  if (last === undefined || state.won) return state
  return { ...state, ...decodeLayout(last), history: state.history.slice(0, -1), moves: state.moves + 1 }
}

// One step of finishing by itself: a foundation move if there is one, else a draw.
function finishStep(state: Klondike, time: number): Klondike | null {
  const sources = ["waste", ...state.tableau.map((_, index) => `t${index}`)]
  const from = sources.find(source => canMove(state, source, 1, "f"))
  if (from) return moveCards(state, from, 1, "f", time)
  if (canDraw(state)) return drawStock(state, time)
  return null
}

// Plays only foundation moves and draws. Returns the finished state, or null if that alone can't win.
export function finishAlone(state: Klondike): Klondike | null {
  let current = state
  let idleDraws = 0
  const limit = (current.stock.length + current.waste.length + 1) * 2
  for (let guard = 0; guard < 2000 && !current.won; guard++) {
    const sources = ["waste", ...current.tableau.map((_, index) => `t${index}`)]
    const from = sources.find(source => canMove(current, source, 1, "f"))
    if (from) {
      current = moveCards(current, from, 1, "f", 0)
      idleDraws = 0
    } else if (canDraw(current) && idleDraws < limit) {
      current = drawStock(current, 0)
      idleDraws += 1
    } else {
      return null
    }
  }
  return current.won ? current : null
}

export const canFinish = (state: Klondike) => !state.won && allFaceUp(state) && finishAlone(state) !== null

export function finish(state: Klondike, time: number): Klondike {
  const done = finishAlone(state) ?? state
  return { ...done, history: [], moves: state.moves + 1, startedAt: state.startedAt || time || 0, finishedAt: time || state.startedAt || 0 }
}

// Foundation first, then a pile that already has cards, then an empty pile (kings only, and never a king that
// is already alone at the bottom of its own pile).
export function bestTarget(state: Klondike, from: string, count: number): string | null {
  const cards = cardsAt(state, from, count)
  if (!cards) return null
  if (canMove(state, from, count, "f")) return "f"
  const choices = state.tableau.map((_, index) => `t${index}`).filter(to => canMove(state, from, count, to))
  const filled = choices.find(to => (state.tableau[tableauIndex(to)]?.up.length ?? 0) > 0)
  if (filled) return filled
  const sourceIndex = tableauIndex(from)
  const source = state.tableau[sourceIndex]
  const pointless = source !== undefined && source.down.length === 0 && count === source.up.length
  return choices.length && !pointless ? (choices[0] ?? null) : null
}

// ---------- Reading a hand ----------

// The seat with the most chips, or -1 while two or more share the most.
export function leaderOf(stacks: readonly number[]): number {
  const most = Math.max(...stacks)
  return stacks.filter(each => each === most).length === 1 ? stacks.indexOf(most) : -1
}

// A change in chips, signed: +240, −60, or even.
export const signed = (value: number) => (value > 0 ? `+${grouped(value)}` : value < 0 ? `−${grouped(-value)}` : "even")

// What a hold'em hand is so far, from its hole cards and the board: the
// made hand by name, and with cards still to come what it draws to.
export function liveHand(hole: readonly number[], board: readonly number[]): string {
  const cards = [...hole, ...board]
  const value = evaluate(cards)
  const category = categoryOf(value)
  const draws: string[] = []
  if (board.length >= 3 && board.length < 5) {
    const bySuit = [0, 1, 2, 3].map(suit => cards.filter(card => suitOfCard(card) === suit).length)
    if (category < 5 && bySuit.some(count => count === 4)) draws.push("flush draw")
    if (category < 4) {
      const mask = maskOf(cards.map(rankOf))
      const outs = Array.from({ length: 13 }, (_, rank) => rank).filter(rank => !(mask & (1 << rank)) && straightHigh(mask | (1 << rank)) >= 0).length
      if (outs >= 2) draws.push("straight draw")
      else if (outs === 1) draws.push("gutshot")
    }
  }
  return [describe(value), ...draws].join(" · ")
}

// A blackjack hand's total as a player reads it: soft while an ace still counts 11.
export function totalText(cards: readonly number[], split = false): string {
  const { total, soft } = handTotal(cards)
  if (!split && cards.length === 2 && total === 21) return "Blackjack"
  if (total > 21) return "Bust"
  return soft && total < 21 ? `soft ${total}` : String(total)
}

// Hi-Lo: twos to sixes count +1, sevens to nines 0, tens, faces and aces -1.
export const hiLoTag = (card: number) => {
  const value = valueOf(card)
  return value <= 6 ? 1 : value <= 9 ? 0 : -1
}

// The running count of every card that has left the shoe (all of them face
// up: the hole card stays in the shoe until the dealer turns it), and the
// true count, the running count per deck still in the shoe.
export function hiLo(shoe: readonly number[]): { running: number; trueCount: number } {
  let running = 0
  shoe.forEach((left, card) => {
    running += (DECKS - left) * hiLoTag(card)
  })
  const decksLeft = Math.max(0.5, shoeSize(shoe) / 52)
  return { running, trueCount: Math.trunc(running / decksLeft) }
}

const countText = (shoe: readonly number[]) => {
  const { running, trueCount } = hiLo(shoe)
  const sign = (value: number) => (value > 0 ? `+${value}` : value < 0 ? `−${-value}` : "0")
  return `count ${sign(running)} · true ${sign(trueCount)}`
}

// ---------- The play state ----------

// A table plays to the end: stacks carry from hand to hand, a seat with no
// chips is out in the place it finished, and the last with chips wins the
// table. `places` is each seat's finishing place (0 while it plays on),
// `biggest` the largest pot so far, `party` the step of the end's flourish
// (-1 before the end), and `skip` plays the rest out at once once you are out.
// `ahead` is what each seat held as the hand began: of two seats out in one
// hand, the one that began it with more finishes higher.
type Ending = { places: number[]; biggest: number; party: number; skip: boolean; start: number[]; ahead?: number[] }
type HoldemUi = Ending & { table: Holdem; pick: number; raise: number }
// reveal: how many of the settled round's dealer cards are turned up so far.
type BlackjackUi = Ending & { table: Blackjack; pick: number; bet: number; reveal: number; round: number }
type TeenUi = Ending & { table: Teen; pick: number }
type Cursor = { pile: string; depth: number }
type Drag = { from: string; count: number; x: number; y: number; dx: number; dy: number; moved: boolean }
type KlondikeUi = { deal: Klondike; cursor: Cursor; held: { from: string; count: number } | null; drag: Drag | null; finishing: { from: Klondike; step: number } | null; counted: boolean }

export type State = {
  game: GameId
  ask: number
  seed: number
  w: number
  h: number
  paused: boolean
  // Counts redraws, so every setState hands over a new object.
  n: number
  // The session's play chips not at a table, and the most ever held.
  bank: number
  best: number
  bots: number
  drawCount: number
  note: string
  solved: { wins: number; moves: number; ms: number }
  holdem?: HoldemUi
  blackjack?: BlackjackUi
  teen?: TeenUi
  klondike?: KlondikeUi
}

type Surface = ClientSurface<State>

const BOT_NAMES = ["Ada", "Bao", "Cleo", "Dev", "Esme"]
const seatNames = (bots: number) => ["YOU", ...BOT_NAMES.slice(0, bots)]
// The flourish at a table's end runs this many ticks.
export const PARTY_STEPS = 40

// Chips at the table the person sits at.
function atTable(s: State): number {
  if (s.game === "holdem" && s.holdem) return at(s.holdem.table.stacks, 0)
  if (s.game === "blackjack" && s.blackjack) return at(s.blackjack.table.stacks, 0)
  if (s.game === "teen-patti" && s.teen) return at(s.teen.table.coins, 0)
  return 0
}

export const chipsOf = (s: State) => s.bank + atTable(s)

// Standing up: what is left at the table goes back to the session's chips.
function cashOut(s: State): void {
  s.bank += atTable(s)
  s.holdem = undefined
  s.blackjack = undefined
  s.teen = undefined
}

// A buy-in from the session's chips; out of chips, a fresh 1,000 to play on.
function buyIn(s: State, least: number, most: number): number {
  if (s.bank < least) {
    s.bank = STARTING_CHIPS
    s.note = "A fresh 1,000 play chips."
  }
  const taken = Math.min(most, s.bank)
  s.bank -= taken
  return taken
}

const ending = (start: number[]): Ending => ({ places: fill(start.length, 0), biggest: 0, party: -1, skip: false, start, ahead: start.slice() })

// A new game at the asked table: everyone on 1,000 (you on what you buy in with).
function sit(s: State): void {
  cashOut(s)
  const rng = rngOver(s)
  if (s.game === "holdem") {
    const names = seatNames(s.bots)
    const start = [buyIn(s, 20, STARTING_STACK), ...fill(s.bots, STARTING_STACK)]
    const table = dealHoldem(newTable(names, rng.int(names.length), start), rng)
    s.holdem = { ...ending(start), table, pick: 1, raise: 0 }
  } else if (s.game === "blackjack") {
    // Two bots share the shoe; each player plays the house.
    const names = ["YOU", "Bao", "Cleo"]
    const start = [buyIn(s, MINIMUM_BET, STARTING_STACK), STARTING_STACK, STARTING_STACK]
    const table = { ...newBlackjack(STARTING_STACK, names), stacks: start.slice() }
    s.blackjack = { ...ending(start), table, pick: 0, bet: MINIMUM_BET * 2, reveal: 0, round: 0 }
  } else if (s.game === "teen-patti") {
    const names = seatNames(s.bots)
    const start = [buyIn(s, BOOT, STARTING_COINS), ...fill(s.bots, STARTING_COINS)]
    const table = dealTeen(newTeen(names, rng.int(names.length), start, 0), rng)
    s.teen = { ...ending(start), table, pick: 0 }
  } else {
    s.klondike = { deal: newDeal(String(rng.int(1e9)), s.drawCount), cursor: { pile: "t0", depth: 1 }, held: null, drag: null, finishing: null, counted: false }
  }
}

export const ordinal = (place: number) => {
  const tens = place % 100
  const suffix = tens >= 11 && tens <= 13 ? "th" : place % 10 === 1 ? "st" : place % 10 === 2 ? "nd" : place % 10 === 3 ? "rd" : "th"
  return `${place}${suffix}`
}

// Seats that have just run out finish behind everyone still in: the one
// that began the hand with more (`ahead`) higher, else in seat order. The
// last one in, once alone, finishes first.
export function placesAfter(places: readonly number[], out: readonly boolean[], ahead: readonly number[] = []): number[] {
  const next = places.slice()
  const alive = out.filter(each => !each).length
  const fresh = out
    .map((each, seat) => (each && !next[seat] ? seat : -1))
    .filter(seat => seat >= 0)
    .sort((a, b) => at(ahead, b) - at(ahead, a) || a - b)
  fresh.forEach((seat, index) => {
    next[seat] = alive + 1 + index
  })
  if (alive === 1) next[out.indexOf(false)] = 1
  return next
}

// ---------- Layout ----------

const cardWidth = (s: State) => (s.w >= 100 ? 7 : 5)
const tableTop = 1
const tableBottom = (s: State) => s.h - 3

type SeatPlace = { x: number; y: number; w: number }

// The seats round the table, the person at the bottom and the rest clockwise,
// each a nameplate, its cards and a line of what it did.
function seatPlaces(s: State, seats: number, cardsEach: number): SeatPlace[] {
  const cw = cardWidth(s)
  const others = Math.max(cardsEach * cw + (cardsEach - 1), 17)
  const top = tableTop
  const bottom = tableBottom(s)
  const cx = s.w / 2
  const cy = (top + bottom + 1) / 2
  const rx = (s.w - 2) / 2
  const ry = (bottom + 1 - top) / 2
  // Yours is wider, so the name of your hand reads whole under your cards.
  const yours = Math.max(others, 25, Math.min(33, Math.floor(s.w * 0.42)))
  return Array.from({ length: seats }, (_, seat) => {
    const w = seat === 0 ? yours : others
    const angle = (seat / seats) * Math.PI * 2
    const x = Math.round(cx - 0.76 * rx * Math.sin(angle) - w / 2)
    const y = Math.round(cy + 0.74 * ry * Math.cos(angle) - 2.5)
    return { x: clamp(x, 1, s.w - w - 1), y: clamp(y, top, bottom - 4), w }
  })
}

// A plate of text: a dark strip behind it so it reads on felt, rail or room.
function plate(c: Canvas, look: Look, x: number, y: number, w: number, left: string, right: string, tone: "plain" | "gold" | "dim" = "plain"): void {
  const bg = tone === "gold" ? look.gold : look.rail
  const ink = tone === "gold" ? look.goldInk : tone === "dim" ? look.feltDim : look.feltInk
  fillRect(c, x, y, w, 1, bg)
  const room = w - widthOf(right) - (right === "" ? 0 : 1)
  write(c, x, y, [...left].slice(0, Math.max(0, room)).join(""), ink, bg, true)
  if (right !== "") write(c, x + w - widthOf(right), y, right, ink, bg, false)
}

function fitText(text: string, width: number): string {
  if (widthOf(text) <= width) return text
  return `${[...text].slice(0, Math.max(0, width - 1)).join("")}…`
}

function topRow(c: Canvas, s: State, look: Look, left: string): void {
  fillRect(c, 0, 0, s.w, 1, look.bar)
  const right = s.game === "solitaire" ? `wins ${s.solved.wins}${s.solved.wins ? ` · best ${s.solved.moves} moves` : ""} ` : `chips ${grouped(chipsOf(s))} · best ${grouped(Math.max(s.best, chipsOf(s)))} `
  write(c, 1, 0, TITLES[s.game], look.ink, look.bar, true)
  const room = s.w - widthOf(TITLES[s.game]) - widthOf(right) - 4
  write(c, widthOf(TITLES[s.game]) + 3, 0, fitText(`${s.paused ? "paused · " : ""}${left}`, Math.max(0, room)), look.dim, look.bar)
  write(c, s.w - widthOf(right), 0, right, look.ink, look.bar)
}

// The key hints, cut at a gap between two hints so no word is broken.
function hintRow(c: Canvas, s: State, look: Look, hints: readonly string[]): void {
  fillRect(c, 0, s.h - 1, s.w, 1, look.bar)
  let line = ""
  for (const hint of hints) {
    const next = line === "" ? hint : `${line}  ${hint}`
    if (widthOf(next) > s.w - 2) break
    line = next
  }
  write(c, 1, s.h - 1, line, look.dim, look.bar)
}

// Cards in a row from (x, y), each covered one showing `step` columns.
function fan(c: Canvas, look: Look, x: number, y: number, cw: number, step: number, cards: readonly number[], aceLow: boolean, tone: CardLook = "face", hidden: readonly boolean[] = []): void {
  cards.forEach((card, index) => {
    const left = x + index * step
    if (flag(hidden, index)) drawBack(c, look, left, y, index === cards.length - 1 ? cw : step, 3)
    else drawCard(c, look, left, y, index === cards.length - 1 ? cw : Math.max(step, 3), 3, card, aceLow, tone)
  })
}

const fanWidth = (count: number, cw: number, step: number) => (count <= 0 ? 0 : (count - 1) * step + cw)

function fanStep(count: number, cw: number, room: number): number {
  if (count <= 1) return cw + 1
  return clamp(Math.floor((room - cw) / (count - 1)), 3, cw + 1)
}

// A seat's nameplate: name, dealer button, the leader's crown or the place it
// went out in, and its chips.
function seatName(name: string, dealer: boolean, leader: boolean, place: number): string {
  return `${name}${dealer ? " D" : ""}${leader ? " ♛" : ""}${place > 1 ? ` out ${ordinal(place)}` : ""}`
}

// ---------- The end of a table ----------

// The finishing order, first to last, with the chips the winner took.
export function standingsText(names: readonly string[], places: readonly number[], stacks: readonly number[], winner: number): string {
  const order = names
    .map((_, seat) => seat)
    .filter(seat => at(places, seat) > 0)
    .sort((a, b) => at(places, a) - at(places, b))
  const each = order.map(seat => `${ordinal(at(places, seat))} ${names[seat] ?? ""}${seat === winner ? ` ${grouped(at(stacks, seat))}` : ""}`)
  return winner < 0 ? `All out: ${each.join(" · ")}` : each.join(" · ")
}

// The flourish over the table: confetti falling when you win, and the chips
// sweeping from every seat to the winner's; then the result, a summary and
// the finishing order, set where they cover no seat's name and chips.
function drawEnding(c: Canvas, s: State, look: Look, end: Ending, names: readonly string[], winner: number, places: readonly SeatPlace[], played: string, stacks: readonly number[]): void {
  const yours = at(stacks, 0)
  const step = Math.max(0, end.party)
  const cx = s.w / 2
  if (winner === 0) {
    const colors = [look.gold, look.red, look.backAlt, look.win, "#7fd18b", "#f08bd0"]
    const glyphs = ["*", "•", "+", "x", "o"]
    for (let index = 0; index < 60; index++) {
      const random = (salt: number) => {
        const value = Math.sin(index * 12.9898 + salt * 78.233 + s.seed * 0.001) * 43758.5453
        return value - Math.floor(value)
      }
      const x = Math.floor(random(1) * s.w)
      const y = 1 + Math.floor(random(2) * (s.h - 3) * 0.5 + step * (0.35 + random(3) * 0.6)) % (s.h - 3)
      // It falls behind the nameplates, so every seat's chips still read.
      if (places.some(place => (y === place.y || y === place.y + 4) && x >= place.x && x < place.x + place.w)) continue
      const ch = glyphs[index % glyphs.length] ?? "*"
      put(c, x, y, ch, colors[index % colors.length], groundAt(c, x, y, look.ground), true)
    }
  }
  // The chips sweep to the winner along the line from each seat.
  if (winner >= 0 && step < 16) {
    const to = places[winner]
    places.forEach((from, seat) => {
      if (!to || seat === winner) return
      const share = step / 15
      const x = Math.round(from.x + from.w / 2 + (to.x + to.w / 2 - from.x - from.w / 2) * share)
      const y = Math.round(from.y + (to.y - from.y) * share)
      put(c, x, y, "●", look.gold, groundAt(c, x, y, look.ground), true)
    })
  }
  const mine = at(end.places, 0)
  const headline = winner === 0 ? `You win the table with ${grouped(yours)} chips!` : winner > 0 ? `${names[winner] ?? ""} wins the table · you finished ${ordinal(mine || 2)}` : "The house wins the table"
  const knocked = end.places.filter(place => place > 1).length
  const summary = `${played} · ${knocked} knocked out · ${s.game === "blackjack" ? "most bet in a round" : "biggest pot"} ${grouped(end.biggest)}`
  const lines = [headline, summary, standingsText(names, end.places, stacks, winner), "Enter or New game starts again"]
  const width = Math.min(s.w - 4, Math.max(...lines.map(widthOf)) + 2)
  const left = Math.round(cx - width / 2)
  // A row the block would cover: a seat's nameplate (its chips), and on a
  // first try the line under it as well.
  const covers = (row: number, under: boolean) => places.some(place => (row === place.y || (under && row === place.y + 4)) && place.x < left + width && place.x + place.w > left)
  const middle = Math.round((tableTop + tableBottom(s)) / 2) - 3
  let top = middle
  search: for (const under of [true, false]) {
    for (const shift of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
      const row = middle + shift
      if (row <= tableTop || row + lines.length > tableBottom(s)) continue
      if (lines.some((_, index) => covers(row + index, under))) continue
      top = row
      break search
    }
  }
  lines.forEach((line, index) => plate(c, look, left, top + index, width, ` ${fitText(line, width - 1)}`, "", index === 0 && winner === 0 ? "gold" : index === lines.length - 1 ? "dim" : "plain"))
}

// ---------- Hold'em: drawing and play ----------

const holdemAlive = (t: Holdem) => t.stacks.filter(stack => stack > 0).length
// You are out once your chips are gone and the hand that took them is over:
// all in and still in the hand, you may yet win it.
export const holdemOut = (t: Holdem) => at(t.stacks, 0) === 0 && t.phase !== "over" && (t.phase === "done" || !isLive(t, 0))

// After every change: what each seat began the hand with; once a hand is
// settled, places for the seats that just went out, the biggest pot, and the
// flourish at the end.
function noteHoldem(ui: HoldemUi): void {
  const t = ui.table
  if (t.phase !== "done" && t.phase !== "over") {
    ui.ahead = t.stacks.map((stack, seat) => stack + at(t.committed, seat))
    return
  }
  ui.places = placesAfter(ui.places, t.stacks.map(stack => stack === 0), ui.ahead)
  const pot = sum((t.lastHand?.pots ?? []).filter(each => !each.returned).map(each => each.amount))
  ui.biggest = Math.max(ui.biggest, pot)
  if (t.phase === "over" && ui.party < 0) {
    ui.party = 0
    ui.skip = false
  }
}

function holdemButtons(s: State, ui: HoldemUi): Button[] {
  const t = ui.table
  if (t.phase === "over") return layButtons([{ id: "new", key: "n", label: "New game" }], s.w)
  if (holdemOut(t)) return ui.skip ? [] : layButtons([{ id: "skip", key: "⏎", label: "Skip to the end" }], s.w)
  if (t.phase === "done") return layButtons([{ id: "next", key: "n", label: holdemAlive(t) <= 1 ? "Results" : "Next hand" }], s.w)
  if (t.phase !== "betting" || t.toAct !== 0) return []
  const owed = toCall(t, 0)
  const list: { id: string; key: string; label: string }[] = [{ id: "fold", key: "f", label: "Fold" }]
  list.push(owed === 0 ? { id: "check", key: "c", label: "Check" } : { id: "call", key: "c", label: `Call ${grouped(Math.min(owed, at(t.stacks, 0)))}` })
  const range = raiseRange(t, 0)
  if (range) {
    const to = clamp(ui.raise || range.min, range.min, range.max)
    if (range.min < range.max) list.push({ id: "raise", key: "b", label: `${t.currentBet === 0 ? "Bet" : "Raise to"} ${grouped(to)} ↕` })
    list.push({ id: "all", key: "a", label: `All in ${grouped(range.max)}` })
  }
  return layButtons(list, s.w)
}

function holdemPlay(s: State, ui: HoldemUi, id: string): boolean {
  const t = ui.table
  const rng = rngOver(s)
  if (id === "new") {
    s.note = ""
    sit(s)
    return true
  }
  if (id === "skip") {
    if (!holdemOut(t)) return false
    ui.skip = true
    return true
  }
  if (id === "next") {
    if (t.phase !== "done") return false
    s.note = ""
    ui.table = dealHoldem(nextHand(t), rng)
    ui.raise = 0
    ui.pick = 1
    noteHoldem(ui)
    return true
  }
  const range = raiseRange(t, 0)
  let move: HoldemMove | null = null
  if (id === "fold") move = { type: "fold" }
  else if (id === "check") move = { type: "check" }
  else if (id === "call") move = { type: "call" }
  else if (id === "raise" && range) move = { type: "raise", to: clamp(ui.raise || range.min, range.min, range.max) }
  else if (id === "all" && range) move = { type: "raise", to: range.max }
  if (!move || !legalBet(t, 0, move)) return false
  ui.table = applyBet(t, 0, move)
  ui.raise = 0
  noteHoldem(ui)
  return true
}

// One step the table takes by itself: a deal, a bot's bet, a hand shown; with
// you out, the next hand too; at the end, a tick of the flourish.
function holdemStep(s: State, ui: HoldemUi): boolean {
  const t = ui.table
  const rng = rngOver(s)
  if (t.phase === "over") {
    if (ui.party < 0 || ui.party >= PARTY_STEPS) return false
    ui.party += 1
    return true
  }
  if (t.phase === "done") {
    if (holdemAlive(t) > 1 && at(t.stacks, 0) > 0) return false
    ui.table = dealHoldem(nextHand(t), rng)
  } else if (t.phase === "deal" || t.phase === "street") {
    ui.table = dealHoldem(t, rng)
  } else if (t.phase === "betting" && t.toAct > 0) {
    const chosen = holdemBot(t, t.toAct, rng)
    const move: HoldemMove = legalBet(t, t.toAct, chosen) ? chosen : toCall(t, t.toAct) === 0 ? { type: "check" } : { type: "fold" }
    ui.table = applyBet(t, t.toAct, move)
  } else if (t.phase === "showdown") {
    const seat = t.showQueue[0]
    if (seat === undefined) return false
    ui.table = applyShow(t, seat)
  } else return false
  noteHoldem(ui)
  return true
}

function holdemCadence(ui: HoldemUi): number {
  const t = ui.table
  if (t.phase === "over") return ui.party >= 0 && ui.party < PARTY_STEPS ? 80 : 0
  if (ui.skip) return 16
  const personIn = isLive(t, 0)
  // Out of the table, you watch it play on at a pace you can still follow.
  const watching = holdemOut(t)
  if (t.phase === "done") return holdemAlive(t) <= 1 ? 1600 : watching ? 1000 : 0
  if (t.phase === "deal") return 120
  if (t.phase === "street") return personIn ? 650 : 300
  if (t.phase === "betting" && t.toAct > 0) return personIn ? 700 : 260
  if (t.phase === "showdown") return watching ? 450 : 750
  return 0
}

function drawHoldem(c: Canvas, s: State, ui: HoldemUi, look: Look): void {
  const t = ui.table
  const cw = cardWidth(s)
  drawTable(c, look, tableTop, tableBottom(s))
  const places = seatPlaces(s, t.seats, 2)
  const done = t.phase === "done" || t.phase === "over"
  const last = done ? t.lastHand : null
  const board = last ? last.board : t.board
  const shown = last ? last.shown : t.shown
  const winners = new Set((last?.pots ?? []).filter(pot => !pot.returned).flatMap(pot => pot.winners))
  const leader = leaderOf(t.stacks)
  places.forEach((place, seat) => {
    const name = seatName(t.names[seat] ?? "", seat === t.button && t.phase !== "over", seat === leader, at(ui.places, seat))
    const acting = t.phase === "betting" && t.toAct === seat
    const won = done && winners.has(seat)
    plate(c, look, place.x, place.y, place.w, name, grouped(at(t.stacks, seat)), acting || won ? "gold" : flag(t.inHand, seat) || t.phase === "over" ? "plain" : "dim")
    const cardsX = place.x + Math.floor((place.w - (2 * cw + 1)) / 2)
    const inHand = flag(t.inHand, seat) && !flag(t.folded, seat)
    const holes = [at(t.holes, seat * 2), at(t.holes, seat * 2 + 1)]
    const faceUp = seat === 0 || at(shown, seat * 2) >= 0
    if (inHand && at(holes, 0) >= 0 && t.phase !== "over") {
      holes.forEach((card, index) => {
        const x = cardsX + index * (cw + 1)
        if (faceUp) drawCard(c, look, x, place.y + 1, cw, 3, card, false, won ? "hi" : "face")
        else drawBack(c, look, x, place.y + 1, cw, 3)
      })
    }
    // The line under: the chips in front of the seat and how they got there,
    // what it did, or the hand it holds; and on the right what it has won or
    // lost since the game began.
    let said = t.said[seat] ?? ""
    const bet = at(t.bets, seat) > 0 && !done ? `● ${grouped(at(t.bets, seat))}` : ""
    if (bet !== "" && !said.startsWith("folds")) {
      const word = said.includes("all in") || (inHand && at(t.stacks, seat) === 0) ? "all in" : said.includes("blind") ? "blind" : (said.split(" ")[0] ?? "")
      said = `${bet} ${word}`.trim()
    } else if (inHand && at(t.stacks, seat) === 0 && !done) said = "all in"
    if (inHand && at(shown, seat * 2) >= 0 && board.length === 5 && seat !== 0) said = CATEGORY_NAMES[categoryOf(evaluate([...holes, ...board]))] ?? said
    // Your own hand, named as each street comes, with what it draws to.
    if (seat === 0 && inHand && at(holes, 0) >= 0 && t.phase !== "over") said = `${bet === "" ? "" : `${bet} · `}${liveHand(holes, board)}`
    if (won && seat !== 0) {
      const gained = (last?.pots ?? []).filter(pot => pot.winners.includes(seat)).reduce((total, pot) => total + Math.floor(pot.amount / pot.winners.length), 0)
      said = `wins ${grouped(gained)}`
    }
    if (at(ui.places, seat) > 1) said = ""
    plate(c, look, place.x, place.y + 4, place.w, said, signed(at(t.stacks, seat) - at(ui.start, seat)), won ? "gold" : "plain")
  })
  // The middle: the pot, the board and, once settled, who won what.
  const cx = s.w / 2
  const boardY = Math.round((tableTop + tableBottom(s)) / 2) - 1
  const boardX = Math.round(cx - (5 * cw + 4) / 2)
  if (t.phase !== "over") {
    for (let index = 0; index < 5; index++) {
      const card = board[index]
      const x = boardX + index * (cw + 1)
      if (card === undefined) drawSlot(c, look, x, boardY, cw, 3, "")
      else drawCard(c, look, x, boardY, cw, 3, card, false)
    }
    const pot = done ? sum((last?.pots ?? []).map(each => each.amount)) : potTotal(t)
    centerOn(c, cx, boardY - 1, `Pot ${grouped(pot)}`, look.feltInk, true)
  }
  if (t.phase === "done" && last) {
    const lines = last.pots
      .filter(each => !each.returned)
      .map((each, index) => {
        const who = each.winners.map(seat => t.names[seat] ?? "").join(" and ")
        const verb = each.winners.length > 1 ? "split" : each.winners[0] === 0 ? "win" : "wins"
        return `${index > 0 ? "Side pot: " : ""}${who} ${verb} ${grouped(each.amount)}${each.description ? ` with ${each.description.charAt(0).toLowerCase()}${each.description.slice(1)}` : ""}`
      })
    // Above the pot, where no seat sits: the side seats flank the board.
    const room = s.w - 2 * (places[1]?.w ?? 13) - 8
    lines.slice(0, 2).forEach((line, index) => centerOn(c, cx, boardY - 2 - (lines.length > 1 ? 1 - index : 0), fitText(line, room), look.win, true))
  }
  if (t.phase === "over") drawEnding(c, s, look, ui, t.names, t.winner, places, `${t.hand} hands`, t.stacks)
  const buttons = holdemButtons(s, ui)
  if (buttons.length) drawButtons(c, look, s.h - 2, buttons, clamp(ui.pick, 0, buttons.length - 1))
  else {
    const waiting = ui.skip ? "Playing the rest out…" : t.phase === "showdown" ? "Showdown" : t.phase === "street" ? `Dealing the ${["flop", "turn", "river"][t.street] ?? "board"}…` : t.toAct > 0 ? `${t.names[t.toAct] ?? ""} to act…` : ""
    center(c, cx, s.h - 2, waiting, look.dim, look.ground)
  }
}

function holdemKey(s: State, ui: HoldemUi, key: string): boolean {
  const t = ui.table
  const buttons = holdemButtons(s, ui)
  const range = raiseRange(t, 0)
  if (key === "left" || key === "right") {
    if (!buttons.length) return false
    ui.pick = clamp(ui.pick + (key === "left" ? -1 : 1), 0, buttons.length - 1)
    return true
  }
  if ((key === "up" || key === "down") && range) {
    const current = clamp(ui.raise || range.min, range.min, range.max)
    ui.raise = clamp(current + (key === "up" ? t.big : -t.big), range.min, range.max)
    const raiseAt = buttons.findIndex(button => button.id === "raise")
    if (raiseAt >= 0) ui.pick = raiseAt
    return true
  }
  if (key === "return" || key === " ") {
    const button = buttons.length === 1 ? buttons[0] : buttons[clamp(ui.pick, 0, buttons.length - 1)]
    return button ? holdemPlay(s, ui, button.id) : false
  }
  const button = buttons.find(each => each.key === key)
  return button ? holdemPlay(s, ui, button.id) : false
}

// ---------- Blackjack: drawing and play ----------

// Your bots play basic strategy, and bet twice the minimum when the true count runs high.
export function blackjackBot(state: Blackjack, seat: number): BjAction {
  const hand = state.hands[state.active]
  const choices = options(state, seat)
  if (!hand || !choices.length) return "stand"
  const up = valueOf(at(state.dealer, 0))
  const { total, soft } = handTotal(hand.cards)
  const can = (action: BjAction) => choices.includes(action)
  const first = valueOf(at(hand.cards, 0))
  if (can("split")) {
    if (first === 11 || first === 8) return "split"
    if ((first === 9 && ![7, 10, 11].includes(up)) || ((first === 2 || first === 3 || first === 7) && up <= 7) || (first === 6 && up <= 6)) return "split"
  }
  if (soft) {
    if (total >= 19) return "stand"
    if (total === 18) return up >= 9 ? "hit" : up >= 3 && up <= 6 && can("double") ? "double" : "stand"
    return up >= 4 && up <= 6 && can("double") ? "double" : "hit"
  }
  if (total >= 17) return "stand"
  if (total >= 13) return up <= 6 ? "stand" : "hit"
  if (total === 12) return up >= 4 && up <= 6 ? "stand" : "hit"
  if (total === 11) return can("double") ? "double" : "hit"
  if (total === 10) return up <= 9 && can("double") ? "double" : "hit"
  if (total === 9) return up >= 3 && up <= 6 && can("double") ? "double" : "hit"
  return "hit"
}

export function blackjackBotBet(state: Blackjack, seat: number): number {
  const minimum = state.minimum ?? MINIMUM_BET
  const wanted = hiLo(state.shoe).trueCount >= 2 ? minimum * 2 : minimum
  const stack = at(state.stacks, seat)
  return Math.max(minimum, Math.min(wanted, stack - (stack % MINIMUM_BET)))
}

// Whether the settled round's dealer cards are all turned up yet.
const revealed = (ui: BlackjackUi) => !ui.table.lastRound || ui.reveal >= ui.table.lastRound.dealer.length

function noteBlackjack(ui: BlackjackUi): void {
  const t = ui.table
  const settled = t.lastRound
  if (settled && settled.round !== ui.round) {
    ui.round = settled.round
    ui.reveal = 1
    ui.biggest = Math.max(ui.biggest, settled.hands.reduce((total, hand) => total + hand.bet, 0))
  }
  if (t.phase === "bet" || t.phase === "over") ui.places = placesAfter(ui.places, t.stacks.map((_, seat) => !canBet(t, seat)), t.stacks)
  if (t.phase === "over" && ui.party < 0 && revealed(ui)) {
    const winner = blackjackWinner(t)
    if (winner >= 0) ui.places[winner] = 1
    ui.party = 0
    ui.skip = false
  }
}

const youOut = (ui: BlackjackUi) => !canBet(ui.table, 0) && ui.table.hands.every(hand => hand.seat !== 0)

function blackjackButtons(s: State, ui: BlackjackUi): Button[] {
  const t = ui.table
  if (t.phase === "over") return revealed(ui) ? layButtons([{ id: "new", key: "n", label: "New game" }], s.w) : []
  if (youOut(ui)) return ui.skip ? [] : layButtons([{ id: "skip", key: "⏎", label: "Skip to the end" }], s.w)
  if (t.phase === "bet") {
    if (!revealed(ui)) return []
    return layButtons(
      [
        { id: "less", key: "-", label: "−10" },
        { id: "deal", key: "⏎", label: `Deal ${grouped(ui.bet)}` },
        { id: "more", key: "+", label: "+10" },
      ],
      s.w,
    )
  }
  return layButtons(
    options(t, 0).map(action => ({ id: action, key: BJ_KEYS[action], label: BJ_LABELS[action] })),
    s.w,
  )
}

const BJ_LABELS: Record<BjAction, string> = { hit: "Hit", stand: "Stand", double: "Double", split: "Split" }
const BJ_KEYS: Record<BjAction, string> = { hit: "h", stand: "s", double: "d", split: "x" }

// The bots' bets go down as yours does (or by themselves once you are out), and the deal follows the last one.
function botBets(s: State, ui: BlackjackUi): void {
  const rng = rngOver(s)
  for (const seat of bettors(ui.table)) {
    if (seat === 0 || ui.table.phase !== "bet") continue
    ui.table = placeBet(ui.table, seat, blackjackBotBet(ui.table, seat), rng)
  }
}

function clampBet(ui: BlackjackUi): void {
  const stack = at(ui.table.stacks, 0)
  const minimum = ui.table.minimum ?? MINIMUM_BET
  ui.bet = clamp(ui.bet, minimum, Math.max(minimum, stack - (stack % MINIMUM_BET)))
}

function blackjackPlay(s: State, ui: BlackjackUi, id: string): boolean {
  const t = ui.table
  const rng = rngOver(s)
  if (id === "new") {
    sit(s)
    return true
  }
  if (id === "skip") {
    if (t.phase === "over") return false
    ui.skip = true
    return true
  }
  if (id === "less" || id === "more") {
    ui.bet += id === "more" ? MINIMUM_BET : -MINIMUM_BET
    clampBet(ui)
    return true
  }
  if (id === "deal") {
    clampBet(ui)
    if (!legalBlackjackBet(t, 0, ui.bet)) return false
    s.note = ""
    ui.table = placeBet(t, 0, ui.bet, rng)
    botBets(s, ui)
  } else {
    const action = id as BjAction
    if (!options(t, 0).includes(action)) return false
    ui.table = decide(t, 0, action, rng)
  }
  ui.pick = 0
  noteBlackjack(ui)
  clampBet(ui)
  return true
}

function blackjackStep(s: State, ui: BlackjackUi): boolean {
  const t = ui.table
  const rng = rngOver(s)
  if (!revealed(ui)) {
    ui.reveal += 1
    noteBlackjack(ui)
    return true
  }
  if (t.phase === "over") {
    if (ui.party < 0) {
      noteBlackjack(ui)
      return ui.party >= 0
    }
    if (ui.party >= PARTY_STEPS) return false
    ui.party += 1
    return true
  }
  if (t.phase === "bet" && youOut(ui)) {
    botBets(s, ui)
  } else if (t.phase === "play" && (t.hands[t.active]?.seat ?? 0) !== 0) {
    const seat = t.hands[t.active]?.seat ?? 0
    ui.table = decide(t, seat, blackjackBot(t, seat), rng)
  } else return false
  noteBlackjack(ui)
  clampBet(ui)
  return true
}

function blackjackCadence(ui: BlackjackUi): number {
  const t = ui.table
  if (ui.skip && t.phase !== "over") return 16
  if (!revealed(ui)) return 520
  if (t.phase === "over") return ui.party < 0 ? 400 : ui.party < PARTY_STEPS ? 80 : 0
  if (t.phase === "bet") return youOut(ui) ? 700 : 0
  if (t.phase === "play" && (t.hands[t.active]?.seat ?? 0) !== 0) return youOut(ui) ? 300 : 650
  return 0
}

function drawBlackjack(c: Canvas, s: State, ui: BlackjackUi, look: Look): void {
  const t = ui.table
  const cw = cardWidth(s)
  const cx = s.w / 2
  drawTable(c, look, tableTop, tableBottom(s))
  const settled = t.phase !== "play" ? t.lastRound : null
  const dealer = settled ? settled.dealer.slice(0, Math.max(1, ui.reveal)) : t.dealer
  const hidden = settled ? (ui.reveal < settled.dealer.length && dealer.length === 1 ? [false, true] : []) : [false, true]
  const dealerCards = hidden.length ? [...dealer, 0] : dealer
  const done = settled !== null && revealed(ui)
  const dealerY = tableTop + 3
  if (dealerCards.length && t.phase !== "over") {
    const step = fanStep(dealerCards.length, cw, s.w - 30)
    const width = fanWidth(dealerCards.length, cw, step)
    plate(c, look, Math.round(cx - 8), dealerY - 1, 16, "Dealer", hidden.length ? `shows ${valueOf(at(dealer, 0)) === 11 ? "A" : valueOf(at(dealer, 0))}` : totalText(dealer), "plain")
    fan(c, look, Math.round(cx - width / 2), dealerY, cw, step, dealerCards, true, "face", hidden)
  }
  // The shoe, upper right, and the table's rules printed on the felt.
  const shoeX = Math.min(s.w - cw - 4, Math.round(cx + s.w * 0.3))
  drawBack(c, look, shoeX, dealerY, cw, 3)
  plate(c, look, shoeX - 2, dealerY + 3, cw + 4, "shoe", String(shoeSize(t.shoe)), "dim")
  const ruleY = Math.round((tableTop + tableBottom(s)) / 2) - 3
  centerOn(c, cx, ruleY, "BLACKJACK PAYS 3 TO 2", look.feltDim, true)
  centerOn(c, cx, ruleY + 1, `dealer stands on all 17s · table minimum ${grouped(t.minimum ?? MINIMUM_BET)}`, look.feltDim)
  // The Hi-Lo count of the cards that are face up: the dealer's cards still
  // being turned over count only once they show.
  const counted = t.shoe.slice()
  if (settled) for (const card of settled.dealer.slice(Math.max(1, ui.reveal))) counted[card] = at(counted, card) + 1
  centerOn(c, cx, ruleY + 2, `Hi-Lo ${countText(counted)}`, look.feltInk)
  // The seats: you in the middle, the bots either side, each with a
  // nameplate (chips, crown, change or the place it went out in) and its
  // hands, one or two after a split.
  const hands = settled ? settled.hands : t.hands
  const column = Math.floor(s.w / 3)
  const middles = [s.w / 2, s.w / 6, (5 * s.w) / 6]
  const handY = tableBottom(s) - 5
  const leader = leaderOf(t.stacks)
  const seats: SeatPlace[] = []
  t.names.forEach((name, seat) => {
    const middle = middles[seat] ?? s.w / 2
    const plateW = Math.min(column - 1, 24)
    const left = Math.round(middle - plateW / 2)
    seats.push({ x: left, y: handY - 1, w: plateW })
    const stack = at(t.stacks, seat)
    plate(c, look, left, handY - 1, plateW, seatName(name, false, seat === leader, at(ui.places, seat)), `${grouped(stack)} ${signed(stack - at(ui.start, seat))}`, seat === 0 ? "gold" : "plain")
    const mine = hands.map((hand, index) => ({ hand, index })).filter(({ hand }) => hand.seat === seat)
    mine.forEach(({ hand, index }, order) => {
      const room = Math.floor((column - 2) / Math.max(1, mine.length))
      const at0 = Math.round(middle - (column - 2) / 2 + order * room)
      const step = fanStep(hand.cards.length, cw, room - 1)
      const width = fanWidth(hand.cards.length, cw, step)
      const x = at0 + Math.floor((room - width) / 2)
      const isActive = t.phase === "play" && index === t.active
      const tone: CardLook = done ? (hand.payout > hand.bet ? "hi" : hand.payout < hand.bet ? "dim" : "face") : "face"
      fan(c, look, x, handY, cw, step, hand.cards, true, tone)
      const outcome = done ? (hand.payout > hand.bet ? `+${grouped(hand.payout - hand.bet)}` : hand.payout === 0 ? `−${grouped(hand.bet)}` : "push") : ""
      plate(c, look, at0, handY + 3, room - 1, `● ${grouped(hand.bet)}`, outcome !== "" ? outcome : totalText(hand.cards, hand.split), isActive || (done && hand.payout > hand.bet) ? "gold" : "plain")
    })
  })
  if (t.phase === "bet" && revealed(ui) && settled && !youOut(ui)) {
    const net = at(settled.net, 0)
    const text = settled.hands.some(hand => hand.seat === 0) ? (net > 0 ? `You win ${grouped(net)}` : net < 0 ? `You lose ${grouped(-net)}` : "Push") : ""
    if (text !== "") centerOn(c, cx, ruleY + 4, `${text}${settled.reshuffled ? " · new shoe" : ""}`, net > 0 ? look.win : net < 0 ? look.lose : look.feltInk, true)
  }
  if (t.phase === "over" && revealed(ui)) drawEnding(c, s, look, ui, t.names, blackjackWinner(t), seats, `${t.round} rounds`, t.stacks)
  const buttons = blackjackButtons(s, ui)
  if (buttons.length) drawButtons(c, look, s.h - 2, buttons, clamp(ui.pick, 0, buttons.length - 1))
  else center(c, cx, s.h - 2, ui.skip ? "Playing the rest out…" : t.phase === "play" ? `${t.names[t.hands[t.active]?.seat ?? 0] ?? ""} plays…` : "The dealer plays…", look.dim, look.ground)
}

function blackjackKey(s: State, ui: BlackjackUi, key: string): boolean {
  const t = ui.table
  const buttons = blackjackButtons(s, ui)
  if (t.phase === "over" || youOut(ui)) {
    if (key !== "return" && key !== " " && key !== "n") return false
    const button = buttons[0]
    return button ? blackjackPlay(s, ui, button.id) : false
  }
  if (t.phase === "bet") {
    if (!revealed(ui)) return false
    if (key === "up" || key === "+" || key === "=" || key === "right") return blackjackPlay(s, ui, "more")
    if (key === "down" || key === "-" || key === "left") return blackjackPlay(s, ui, "less")
    if (key === "return" || key === " ") return blackjackPlay(s, ui, "deal")
    return false
  }
  if (key === "left" || key === "right") {
    if (!buttons.length) return false
    ui.pick = clamp(ui.pick + (key === "left" ? -1 : 1), 0, buttons.length - 1)
    return true
  }
  if (key === "return" || key === " ") {
    const button = buttons[clamp(ui.pick, 0, buttons.length - 1)]
    return button ? blackjackPlay(s, ui, button.id) : false
  }
  const button = buttons.find(each => each.key === key)
  return button ? blackjackPlay(s, ui, button.id) : false
}

// ---------- Teen Patti: drawing and play ----------

const teenAlive = (t: Teen) => t.coins.filter(coins => coins > 0).length
// You are out once your coins are gone and the round that took them is over.
export const teenOut = (t: Teen) => at(t.coins, 0) === 0 && t.phase !== "over" && (t.phase === "done" || !isActive(t, 0))

function noteTeen(ui: TeenUi): void {
  const t = ui.table
  if (t.phase !== "done" && t.phase !== "over") {
    ui.ahead = t.coins.map((coins, seat) => coins + at(t.committed, seat))
    return
  }
  ui.places = placesAfter(ui.places, t.coins.map(coins => coins === 0), ui.ahead)
  ui.biggest = Math.max(ui.biggest, t.lastRound?.pot ?? 0)
  if (t.phase === "over" && ui.party < 0) {
    ui.party = 0
    ui.skip = false
  }
}

function teenButtons(s: State, ui: TeenUi): Button[] {
  const t = ui.table
  if (t.phase === "over") return layButtons([{ id: "new", key: "n", label: "New game" }], s.w)
  if (teenOut(t)) return ui.skip ? [] : layButtons([{ id: "skip", key: "⏎", label: "Skip to the end" }], s.w)
  if (t.phase === "done") return layButtons([{ id: "next", key: "n", label: teenAlive(t) <= 1 ? "Results" : "Next round" }], s.w)
  if (t.phase === "sideshow" && t.asked === 0) {
    return layButtons(
      [
        { id: "accept", key: "y", label: "Yes, compare" },
        { id: "refuse", key: "n", label: "No" },
      ],
      s.w,
    )
  }
  if (t.phase !== "bet" || t.toAct !== 0) return []
  const list: { id: string; key: string; label: string }[] = []
  if (!flag(t.seen, 0)) list.push({ id: "see", key: "s", label: "See cards" })
  if (legalTeen(t, 0, { type: "chaal", double: false })) list.push({ id: "chaal", key: "c", label: `${flag(t.seen, 0) ? "Chaal" : "Blind"} ${chaalAmount(t, 0, false)}` })
  if (legalTeen(t, 0, { type: "chaal", double: true })) list.push({ id: "double", key: "d", label: `Double ${chaalAmount(t, 0, true)}` })
  if (legalTeen(t, 0, { type: "show" })) list.push({ id: "show", key: "w", label: `Show ${showCost(t, 0)}` })
  if (legalTeen(t, 0, { type: "sideshow" })) list.push({ id: "sideshow", key: "x", label: "Sideshow" })
  list.push({ id: "pack", key: "f", label: "Pack" })
  return layButtons(list, s.w)
}

function teenPlay(s: State, ui: TeenUi, id: string): boolean {
  const t = ui.table
  const rng = rngOver(s)
  if (id === "new") {
    sit(s)
    return true
  }
  if (id === "skip") {
    if (!teenOut(t)) return false
    ui.skip = true
    return true
  }
  if (id === "next") {
    if (t.phase !== "done") return false
    s.note = ""
    ui.table = dealTeen(nextTeenRound(t), rng)
    ui.pick = 0
    noteTeen(ui)
    return true
  }
  const moves: Record<string, TeenMove> = {
    see: { type: "see" },
    chaal: { type: "chaal", double: false },
    double: { type: "chaal", double: true },
    show: { type: "show" },
    sideshow: { type: "sideshow" },
    pack: { type: "pack" },
    accept: { type: "answer", accept: true },
    refuse: { type: "answer", accept: false },
  }
  const move = moves[id]
  if (!move || !legalTeen(t, 0, move)) return false
  ui.table = dealTeen(applyTeen(t, 0, move), rng)
  ui.pick = 0
  noteTeen(ui)
  return true
}

function teenStep(s: State, ui: TeenUi): boolean {
  const t = ui.table
  const rng = rngOver(s)
  if (t.phase === "over") {
    if (ui.party < 0 || ui.party >= PARTY_STEPS) return false
    ui.party += 1
    return true
  }
  if (t.phase === "done") {
    if (teenAlive(t) > 1 && at(t.coins, 0) > 0) return false
    ui.table = dealTeen(nextTeenRound(t), rng)
    noteTeen(ui)
    return true
  }
  const seat = t.phase === "sideshow" ? t.asked : t.phase === "bet" ? t.toAct : -1
  if (seat <= 0) return false
  const chosen = teenBot(t, seat, rng)
  const move: TeenMove = legalTeen(t, seat, chosen) ? chosen : t.phase === "sideshow" ? { type: "answer", accept: false } : { type: "pack" }
  ui.table = dealTeen(applyTeen(t, seat, move), rng)
  noteTeen(ui)
  return true
}

function teenCadence(ui: TeenUi): number {
  const t = ui.table
  if (t.phase === "over") return ui.party >= 0 && ui.party < PARTY_STEPS ? 80 : 0
  if (ui.skip) return 16
  if (t.phase === "done") return teenAlive(t) <= 1 ? 1600 : teenOut(t) ? 1000 : 0
  const seat = t.phase === "sideshow" ? t.asked : t.phase === "bet" ? t.toAct : -1
  return seat > 0 ? (isActive(t, 0) ? 750 : 300) : 0
}

function drawTeen(c: Canvas, s: State, ui: TeenUi, look: Look): void {
  const t = ui.table
  const cw = cardWidth(s)
  const cx = s.w / 2
  drawTable(c, look, tableTop, tableBottom(s))
  const done = t.phase === "done" || t.phase === "over"
  const shown = done && t.lastRound ? t.lastRound.shown : t.shown
  const winners = new Set(t.phase === "done" ? (t.lastRound?.winners ?? []) : [])
  const leader = leaderOf(t.coins)
  const places = seatPlaces(s, t.seats, 3)
  places.forEach((place, seat) => {
    const acting = (t.phase === "bet" && t.toAct === seat) || (t.phase === "sideshow" && t.asked === seat)
    const won = winners.has(seat)
    plate(c, look, place.x, place.y, place.w, seatName(t.names[seat] ?? "", seat === t.button && t.phase !== "over", seat === leader, at(ui.places, seat)), grouped(at(t.coins, seat)), acting || won ? "gold" : flag(t.inRound, seat) || t.phase === "over" ? "plain" : "dim")
    const cardsX = place.x + Math.floor((place.w - (3 * cw + 2)) / 2)
    const cards = handOf(t, seat)
    const inRound = flag(t.inRound, seat) && (!flag(t.packed, seat) || done) && t.phase !== "over"
    const faceUp = at(shown, seat * 3) >= 0 || (seat === 0 && flag(t.seen, 0)) || t.peeked.includes(seat)
    if (inRound && at(cards, 0) >= 0 && !(flag(t.packed, seat) && !faceUp)) {
      cards.forEach((card, index) => {
        const x = cardsX + index * (cw + 1)
        if (faceUp) drawCard(c, look, x, place.y + 1, cw, 3, card, false, won ? "hi" : flag(t.packed, seat) ? "dim" : "face")
        else drawBack(c, look, x, place.y + 1, cw, 3)
      })
    }
    // The line under: what the seat has in the pot this round and how it
    // plays, blind or seen; once seen (yours) or shown, the hand's name; and
    // on the right what it has won or lost since the game began.
    let said = t.said[seat] ?? ""
    const staked = at(t.committed, seat) > 0 && !done ? `● ${grouped(at(t.committed, seat))} ` : ""
    if (said === "" || /^(boot|blind|chaal|sees)/.test(said)) said = flag(t.inRound, seat) && !flag(t.packed, seat) && !done ? `${staked}${flag(t.seen, seat) ? "seen" : "blind"}` : said
    if (inRound && (at(shown, seat * 3) >= 0 || (seat === 0 && flag(t.seen, 0) && at(cards, 0) >= 0))) said = `${seat === 0 ? staked : ""}${describeThree(evaluateThree(cards))}`
    if (won) said = `wins ${grouped(Math.floor((t.lastRound?.pot ?? 0) / Math.max(1, winners.size)))}`
    if (at(ui.places, seat) > 1 || t.phase === "over") said = ""
    plate(c, look, place.x, place.y + 4, place.w, said, signed(at(t.coins, seat) - at(ui.start, seat)), won ? "gold" : "plain")
  })
  const middle = Math.round((tableTop + tableBottom(s)) / 2) - 1
  if (t.phase === "over") {
    drawEnding(c, s, look, ui, t.names, t.winners.length === 1 ? (t.winners[0] ?? -1) : -1, places, `${t.round} rounds`, t.coins)
  } else {
    const pot = done ? (t.lastRound?.pot ?? 0) : potOf(t)
    centerOn(c, cx, middle, `Pot ${grouped(pot)} · stake ${t.stake}`, look.feltInk, true)
    centerOn(c, cx, middle + 1, `round ${t.round} · boot ${t.boot}, next ×2 in ${BOOT_ROUNDS - ((t.round - 1) % BOOT_ROUNDS)} · blind pays half`, look.feltDim)
    // The table's convention for sequences, which tables differ on.
    if (!done) centerOn(c, cx, middle + 2, "A-K-Q is the top sequence, A-2-3 the next", look.feltDim)
  }
  if (t.phase === "done" && t.lastRound) {
    const round = t.lastRound
    const who = round.winners.map(seat => t.names[seat] ?? "").join(" and ")
    const verb = round.winners.length > 1 ? "split" : round.winners[0] === 0 ? "win" : "wins"
    centerOn(c, cx, middle + 2, fitText(`${who} ${verb} ${grouped(round.pot)}${round.description ? ` with ${round.description}` : round.how === "pack" ? ", the rest packed" : ""}`, s.w - 34), look.win, true)
  }
  if (t.phase === "sideshow" && t.asked === 0) centerOn(c, cx, middle + 3, `${t.names[t.asker] ?? ""} asks for a sideshow: compare hands, the lower packs`, look.win, true)
  const buttons = teenButtons(s, ui)
  if (buttons.length) drawButtons(c, look, s.h - 2, buttons, clamp(ui.pick, 0, buttons.length - 1))
  else {
    const seat = t.phase === "sideshow" ? t.asked : t.toAct
    center(c, cx, s.h - 2, ui.skip ? "Playing the rest out…" : seat > 0 ? `${t.names[seat] ?? ""} to act…` : "", look.dim, look.ground)
  }
}

function teenKey(s: State, ui: TeenUi, key: string): boolean {
  const buttons = teenButtons(s, ui)
  if (key === "left" || key === "right") {
    if (!buttons.length) return false
    ui.pick = clamp(ui.pick + (key === "left" ? -1 : 1), 0, buttons.length - 1)
    return true
  }
  if (key === "return" || key === " ") {
    const button = buttons.length === 1 ? buttons[0] : buttons[clamp(ui.pick, 0, buttons.length - 1)]
    return button ? teenPlay(s, ui, button.id) : false
  }
  const button = buttons.find(each => each.key === key)
  return button ? teenPlay(s, ui, button.id) : false
}

// ---------- Solitaire: layout ----------

type Klay = { cw: number; gap: number; left: number; topY: number; tableY: number; bottom: number }

function klondikeLayout(s: State): Klay {
  const cw = cardWidth(s)
  const gap = s.w >= 100 ? 3 : s.w >= 64 ? 2 : 1
  const total = 7 * cw + 6 * gap
  return { cw, gap, left: Math.max(0, Math.floor((s.w - total) / 2)), topY: 2, tableY: 6, bottom: s.h - 3 }
}

const pileX = (lay: Klay, column: number) => lay.left + column * (lay.cw + lay.gap)
const TOP_PILES = ["stock", "waste", "", "f0", "f1", "f2", "f3"]

// Where each card of a tableau pile sits: its row and how many rows show.
// Face-down cards and covered face-up cards show one row each; when a pile
// would run past the bottom, its face-down cards squeeze into fewer rows.
function pileRows(lay: Klay, pile: Pile): { card: number; down: boolean; y: number; rows: number }[] {
  const room = lay.bottom - lay.tableY + 1
  const needed = pile.down.length + Math.max(0, pile.up.length - 1) + 3
  const squeeze = needed > room ? Math.max(pile.down.length ? 1 : 0, pile.down.length - (needed - room)) : pile.down.length
  const out: { card: number; down: boolean; y: number; rows: number }[] = []
  let y = lay.tableY
  pile.down.forEach((card, index) => {
    const shows = index >= pile.down.length - squeeze
    if (!shows) return
    out.push({ card, down: true, y, rows: 1 })
    y += 1
  })
  pile.up.forEach((card, index) => {
    const isLast = index === pile.up.length - 1
    out.push({ card, down: false, y, rows: isLast ? 3 : 1 })
    y += 1
  })
  return out
}

// The waste's top cards as they show: one, or up to three fanned for draw three.
function wasteShown(deal: Klondike): number[] {
  return deal.waste.slice(-(deal.drawCount === 3 ? 3 : 1))
}

// The pile and depth under a cell, if any.
function klondikeAt(s: State, deal: Klondike, x: number, y: number): Cursor | null {
  const lay = klondikeLayout(s)
  const column = Math.floor((x - lay.left) / (lay.cw + lay.gap))
  const inCard = column >= 0 && column < 7 && x - pileX(lay, column) < lay.cw
  if (y >= lay.topY && y < lay.topY + 3) {
    const wasteEnd = pileX(lay, 1) + fanWidth(wasteShown(deal).length, lay.cw, 3)
    if (x >= pileX(lay, 1) && x < Math.max(wasteEnd, pileX(lay, 1) + lay.cw)) return { pile: "waste", depth: 1 }
    const pile = TOP_PILES[column] ?? ""
    return inCard && pile !== "" ? { pile, depth: 1 } : null
  }
  if (y < lay.tableY || !inCard) return null
  const pile = deal.tableau[column]
  if (!pile) return null
  const rows = pileRows(lay, pile)
  let depth = 1
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]
    if (row && y >= row.y) {
      const upIndex = index - (rows.length - pile.up.length)
      depth = upIndex >= 0 ? pile.up.length - upIndex : 0
      break
    }
  }
  return { pile: `t${column}`, depth }
}

// ---------- Solitaire: play ----------

const now = () => Date.now()
const toPile = (pile: string) => (/^f/.test(pile) ? "f" : pile)

function finishDealt(s: State, ui: KlondikeUi): void {
  if (!ui.deal.won || ui.counted) return
  ui.counted = true
  s.solved.wins += 1
  if (s.solved.moves === 0 || ui.deal.moves < s.solved.moves) s.solved.moves = ui.deal.moves
  const ms = ui.deal.finishedAt - ui.deal.startedAt
  if (ms > 0 && (s.solved.ms === 0 || ms < s.solved.ms)) s.solved.ms = ms
}

// After every move: once every card is face up and the foundations alone can
// win, the rest plays itself out a card at a time.
function afterMove(s: State, ui: KlondikeUi): void {
  ui.held = null
  if (ui.deal.won) finishDealt(s, ui)
  else if (canFinish(ui.deal)) ui.finishing = { from: ui.deal, step: 0 }
}

function tryMove(s: State, ui: KlondikeUi, from: string, count: number, to: string): boolean {
  if (!canMove(ui.deal, from, count, to)) {
    s.note = "That doesn't go there."
    return true
  }
  s.note = ""
  ui.deal = moveCards(ui.deal, from, count, to, now())
  afterMove(s, ui)
  return true
}

// A tap sends the cards to their best place; the stock draws.
function tap(s: State, ui: KlondikeUi, pile: string, depth: number): boolean {
  if (pile === "stock") {
    if (!canDraw(ui.deal)) return false
    s.note = ""
    ui.deal = drawStock(ui.deal, now())
    afterMove(s, ui)
    return true
  }
  const count = /^t/.test(pile) ? depth : 1
  const target = bestTarget(ui.deal, pile, count)
  if (target === null) {
    s.note = "No move for that."
    return true
  }
  return tryMove(s, ui, pile, count, target)
}

function finishTick(s: State, ui: KlondikeUi): boolean {
  const run = ui.finishing
  if (!run) return false
  let shown: Klondike | null = run.from
  for (let step = 0; step <= run.step && shown; step++) shown = finishStep(shown, 0)
  if (!shown || shown.won) {
    ui.deal = finish(run.from, now())
    ui.finishing = null
    finishDealt(s, ui)
    return true
  }
  run.step += 1
  return true
}

// What the board shows: mid auto-complete, the step it has reached.
function shownDeal(ui: KlondikeUi): Klondike {
  const run = ui.finishing
  if (!run) return ui.deal
  let shown = run.from
  for (let step = 0; step < run.step; step++) shown = finishStep(shown, 0) ?? shown
  return shown
}

function newKlondike(s: State, drawCount: number): void {
  s.drawCount = drawCount
  s.note = drawCount === 3 ? "Draw three." : "Draw one."
  sit(s)
}

const TABLE_BELOW = ["t0", "t1", "t1", "t3", "t4", "t5", "t6"]

function klondikeKey(s: State, ui: KlondikeUi, key: string): boolean {
  if (ui.finishing) return false
  const deal = ui.deal
  const cursor = ui.cursor
  const isTop = !/^t/.test(cursor.pile)
  const column = isTop ? Math.max(0, TOP_PILES.indexOf(cursor.pile)) : Number(cursor.pile[1])
  const upCount = isTop ? 0 : (deal.tableau[column]?.up.length ?? 0)
  if (key === "1" || key === "3") {
    newKlondike(s, Number(key))
    return true
  }
  if (key === "u" || key === "backspace") {
    if (!deal.history.length || deal.won) return false
    ui.deal = undo(deal)
    ui.held = null
    s.note = "Undone."
    return true
  }
  if (key === "f") {
    if (!canFinish(deal)) {
      s.note = "Not every card is face up yet."
      return true
    }
    ui.finishing = { from: deal, step: 0 }
    return true
  }
  if (key === "left" || key === "a" || key === "right" || key === "d") {
    const delta = key === "left" || key === "a" ? -1 : 1
    if (isTop) {
      let next = column
      do next = (next + delta + 7) % 7
      while ((TOP_PILES[next] ?? "") === "")
      ui.cursor = { pile: TOP_PILES[next] ?? "stock", depth: 1 }
    } else ui.cursor = { pile: `t${(column + delta + 7) % 7}`, depth: 1 }
    return true
  }
  if (key === "up" || key === "w") {
    if (!isTop && cursor.depth < upCount && !ui.held) ui.cursor = { ...cursor, depth: cursor.depth + 1 }
    else if (!isTop) ui.cursor = { pile: column === 2 ? "waste" : (TOP_PILES[column] ?? "stock"), depth: 1 }
    else return false
    return true
  }
  if (key === "down" || key === "s") {
    if (isTop) ui.cursor = { pile: TABLE_BELOW[column] ?? "t0", depth: 1 }
    else if (cursor.depth > 1) ui.cursor = { ...cursor, depth: cursor.depth - 1 }
    else return false
    return true
  }
  if (key === " " || key === "return") {
    if (ui.held) {
      const held = ui.held
      if (held.from === cursor.pile || cursor.pile === "stock" || cursor.pile === "waste") {
        ui.held = null
        s.note = ""
        return true
      }
      return tryMove(s, ui, held.from, held.count, toPile(cursor.pile))
    }
    if (key === "return" || cursor.pile === "stock") return tap(s, ui, cursor.pile, Math.max(1, cursor.depth))
    const count = isTop ? 1 : Math.max(1, Math.min(cursor.depth, upCount))
    if (!cardsAt(deal, cursor.pile, count)) return false
    ui.held = { from: cursor.pile, count }
    s.note = "Move to a pile and press space."
    return true
  }
  return false
}

function klondikePointer(s: State, ui: KlondikeUi, e: ClientPointerEvent): boolean {
  if (ui.finishing) return false
  const deal = ui.deal
  if (e.type === "down" && e.button !== "right") {
    const hit = klondikeAt(s, deal, e.x, e.y)
    if (!hit) return false
    ui.cursor = { pile: hit.pile, depth: Math.max(1, hit.depth) }
    ui.held = null
    if (hit.pile === "stock") {
      ui.drag = { from: "stock", count: 0, x: e.x, y: e.y, dx: 0, dy: 0, moved: false }
      return true
    }
    const count = /^t/.test(hit.pile) ? hit.depth : 1
    if (count < 1 || !cardsAt(deal, hit.pile, count)) return true
    // Where in the picked-up card the pointer took hold, so it stays put while dragged.
    const lay = klondikeLayout(s)
    const top = klondikeTopOf(lay, deal, hit.pile, count)
    ui.drag = { from: hit.pile, count, x: e.x, y: e.y, dx: e.x - top.x, dy: e.y - top.y, moved: false }
    return true
  }
  const drag = ui.drag
  if (!drag) return false
  if (e.type === "move") {
    if (drag.x === e.x && drag.y === e.y) return false
    drag.x = e.x
    drag.y = e.y
    drag.moved = drag.count > 0
    return drag.moved
  }
  if (e.type === "up" || e.type === "leave") {
    ui.drag = null
    if (e.type === "leave") return true
    if (!drag.moved) return tap(s, ui, drag.from, Math.max(1, drag.count))
    const hit = klondikeAt(s, deal, e.x, e.y)
    if (!hit || hit.pile === drag.from || hit.pile === "stock" || hit.pile === "waste") return true
    return tryMove(s, ui, drag.from, drag.count, toPile(hit.pile))
  }
  return false
}

// The top-left cell of the first of `count` cards picked up from a pile.
function klondikeTopOf(lay: Klay, deal: Klondike, pile: string, count: number): { x: number; y: number } {
  if (pile === "waste") return { x: pileX(lay, 1) + (wasteShown(deal).length - 1) * 3, y: lay.topY }
  if (/^f/.test(pile)) return { x: pileX(lay, 3 + Number(pile[1])), y: lay.topY }
  const column = Number(pile[1])
  const tableauPile = deal.tableau[column] ?? { down: [], up: [] }
  const rows = pileRows(lay, tableauPile)
  const row = rows[rows.length - count]
  return { x: pileX(lay, column), y: row?.y ?? lay.tableY }
}

function drawKlondike(c: Canvas, s: State, ui: KlondikeUi, look: Look): void {
  const lay = klondikeLayout(s)
  const deal = shownDeal(ui)
  const { cw } = lay
  fillRect(c, 0, 1, s.w, s.h - 2, look.felt)
  const cursor = ui.finishing ? { pile: "", depth: 0 } : ui.cursor
  const held = ui.held ?? (ui.drag && ui.drag.moved ? { from: ui.drag.from, count: ui.drag.count } : null)
  const toneFor = (pile: string, fromTop: number): CardLook => {
    if (held && held.from === pile && fromTop < held.count) return ui.drag?.moved ? "dim" : "held"
    if (cursor.pile === pile && fromTop < Math.max(1, cursor.depth)) return "hi"
    return "face"
  }
  // The stock and the waste.
  const stockX = pileX(lay, 0)
  if (deal.stock.length) {
    drawBack(c, look, stockX, lay.topY, cw, 3)
    if (cursor.pile === "stock") fillRect(c, stockX, lay.topY + 1, cw, 1, look.cardHi)
  } else drawSlot(c, look, stockX, lay.topY, cw, 3, deal.waste.length ? "↻" : "", cursor.pile === "stock" ? "hi" : "slot")
  writeOn(c, stockX, lay.topY + 3, String(deal.stock.length), look.feltDim)
  const waste = wasteShown(deal)
  if (!waste.length) drawSlot(c, look, pileX(lay, 1), lay.topY, cw, 3, "", cursor.pile === "waste" ? "hi" : "slot")
  waste.forEach((card, index) => {
    const isTop = index === waste.length - 1
    drawCard(c, look, pileX(lay, 1) + index * 3, lay.topY, isTop ? cw : 3, 3, card, true, isTop ? toneFor("waste", 0) : "face")
  })
  // The foundations, one per suit, each showing its suit while empty.
  deal.foundations.forEach((count, suit) => {
    const x = pileX(lay, 3 + suit)
    const pile = `f${suit}`
    if (count === 0) drawSlot(c, look, x, lay.topY, cw, 3, SUITS[suit] ?? "", cursor.pile === pile ? "hi" : "slot")
    else drawCard(c, look, x, lay.topY, cw, 3, suit * 13 + count - 1, true, toneFor(pile, 0))
  })
  // The tableau.
  deal.tableau.forEach((pile, column) => {
    const x = pileX(lay, column)
    const name = `t${column}`
    const rows = pileRows(lay, pile)
    if (!rows.length) drawSlot(c, look, x, lay.tableY, cw, 3, "K", cursor.pile === name ? "hi" : "slot")
    rows.forEach((row, index) => {
      if (row.down) drawBack(c, look, x, row.y, cw, row.rows, row.rows, index % 2 === 1)
      else drawCard(c, look, x, row.y, cw, row.rows, row.card, true, toneFor(name, rows.length - 1 - index))
    })
  })
  // Cards being dragged, drawn where the pointer holds them.
  const drag = ui.drag
  if (drag?.moved) {
    const cards = cardsAt(ui.deal, drag.from, drag.count) ?? []
    cards.forEach((card, index) => drawCard(c, look, drag.x - drag.dx, drag.y - drag.dy + index, cw, index === cards.length - 1 ? 3 : 1, card, true, "held"))
  }
  const status = ui.finishing
    ? "Finishing it off…"
    : ui.deal.won
      ? `Solved${ui.deal.finishedAt > ui.deal.startedAt ? ` in ${clock(ui.deal.finishedAt - ui.deal.startedAt)}` : ""} with ${ui.deal.moves} moves. r deals again.`
      : s.note !== ""
        ? s.note
        : `draw ${deal.drawCount} · moves ${deal.moves}`
  center(c, s.w / 2, s.h - 2, fitText(status, s.w - 2), ui.deal.won ? look.win : look.feltInk, look.felt, ui.deal.won)
}

const clock = (ms: number) => {
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

// ---------- Drawing ----------

const HINTS: Record<GameId, readonly string[]> = {
  holdem: ["←→ pick", "↑↓ bet size", "⏎ play", "f fold", "c check or call", "b bet", "a all in", "n next hand", "3 4 5 bots", "r new game"],
  blackjack: ["↑↓ bet", "⏎ deal", "h hit", "s stand", "d double", "x split", "←→ pick", "r new game"],
  "teen-patti": ["←→ pick", "⏎ play", "s see", "c chaal", "d double", "w show", "x sideshow", "f pack", "n next round", "3 4 5 bots", "r new game"],
  solitaire: ["arrows move", "space picks up and puts down", "⏎ sends home", "or drag", "u undo", "1 or 3 cards a draw", "f finish", "r new deal"],
}

// Whether you are out of a table that is still being played, watching the
// bots play it to the end.
export function watching(s: State): boolean {
  if (s.game === "holdem" && s.holdem) return holdemOut(s.holdem.table)
  if (s.game === "teen-patti" && s.teen) return teenOut(s.teen.table)
  if (s.game === "blackjack" && s.blackjack) return youOut(s.blackjack) && s.blackjack.table.phase !== "over"
  return false
}

const tableOver = (s: State) =>
  (s.game === "holdem" && s.holdem?.table.phase === "over") || (s.game === "teen-patti" && s.teen?.table.phase === "over") || (s.game === "blackjack" && s.blackjack?.table.phase === "over")

const endOf = (s: State): Ending | undefined => (s.game === "holdem" ? s.holdem : s.game === "teen-patti" ? s.teen : s.game === "blackjack" ? s.blackjack : undefined)

// The keys for what is on screen: a table's end, a table you watch from out
// of it (Enter skips to the result), or play.
export function hintsOf(s: State): readonly string[] {
  const bots = s.game === "blackjack" ? [] : ["3 4 5 bots"]
  if (tableOver(s)) return ["⏎ or r new game", ...bots]
  if (watching(s)) return endOf(s)?.skip ? ["playing the rest out", "r new game"] : ["⏎ skip to the end", "p pause", "r new game", ...bots]
  return HINTS[s.game]
}

function infoOf(s: State): string {
  if (s.note !== "" && s.game !== "solitaire") return s.note
  // Out and watching: the place you went out in leads the row.
  const out = watching(s) ? `out ${ordinal(at(endOf(s)?.places ?? [], 0) || 2)} · watching · ` : ""
  if (s.game === "holdem" && s.holdem?.table.phase === "over") return `the table is over after ${s.holdem.table.hand} hands`
  if (s.game === "teen-patti" && s.teen?.table.phase === "over") return `the table is over after ${s.teen.table.round} rounds`
  if (s.game === "blackjack" && s.blackjack?.table.phase === "over") return `the table is over after ${s.blackjack.table.round} rounds`
  if (s.game === "holdem" && s.holdem) {
    const t = s.holdem.table
    const left = HANDS_PER_LEVEL - ((Math.max(1, t.hand) - 1) % HANDS_PER_LEVEL)
    return `${out}hand ${t.hand} · blinds ${t.small}/${t.big}${out === "" ? ` · next in ${left} ${left === 1 ? "hand" : "hands"}` : ""}`
  }
  if (s.game === "blackjack" && s.blackjack) {
    const t = s.blackjack.table
    const left = ROUNDS_PER_MINIMUM - (t.round % ROUNDS_PER_MINIMUM)
    return `${out}round ${t.round + (t.phase === "play" ? 1 : 0)} · minimum ${grouped(t.minimum ?? MINIMUM_BET)}, rises in ${left}`
  }
  if (s.game === "teen-patti" && s.teen) return `${out}round ${s.teen.table.round} · boot ${s.teen.table.boot}`
  if (s.game === "solitaire" && s.klondike) return `Klondike, draw ${s.klondike.deal.drawCount}`
  return ""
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

function drawFrame(surface: Surface, s: State, dark: boolean): RenderElement {
  const look = LOOKS[dark ? "dark" : "light"]
  const c = canvas(s.w, s.h, look.ground)
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) {
    const lines = smallNote(`Make the pane a little bigger to play ${TITLES[s.game]}.`, s.w, s.h)
    lines.forEach((line, index) => write(c, Math.max(0, Math.floor((s.w - line.length) / 2)), Math.floor((s.h - lines.length) / 2) + index, line, look.ink))
    return render(surface, c, look.ground)
  }
  if (s.game === "holdem" && s.holdem) drawHoldem(c, s, s.holdem, look)
  if (s.game === "blackjack" && s.blackjack) drawBlackjack(c, s, s.blackjack, look)
  if (s.game === "teen-patti" && s.teen) drawTeen(c, s, s.teen, look)
  if (s.game === "solitaire" && s.klondike) drawKlondike(c, s, s.klondike, look)
  topRow(c, s, look, infoOf(s))
  hintRow(c, s, look, hintsOf(s))
  return render(surface, c, look.ground)
}

// ---------- The clock ----------

// How often the game ticks, or 0 when nothing in it moves by itself: a table
// waiting on the person, or a finished deal, has no ticks.
function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.paused || s.w < MIN_COLUMNS || s.h < MIN_ROWS) return 0
  if (s.game === "holdem" && s.holdem) return holdemCadence(s.holdem)
  if (s.game === "blackjack" && s.blackjack) return blackjackCadence(s.blackjack)
  if (s.game === "teen-patti" && s.teen) return teenCadence(s.teen)
  if (s.game === "solitaire" && s.klondike) return s.klondike.finishing ? 70 : 0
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

// Whether the table is playing itself out at once, you being out.
function skipping(s: State): boolean {
  if (s.game === "holdem" && s.holdem) return s.holdem.skip && s.holdem.table.phase !== "over"
  if (s.game === "blackjack" && s.blackjack) return s.blackjack.skip && s.blackjack.table.phase !== "over"
  if (s.game === "teen-patti" && s.teen) return s.teen.skip && s.teen.table.phase !== "over"
  return false
}

function step(s: State): boolean {
  if (s.game === "holdem" && s.holdem) return holdemStep(s, s.holdem)
  if (s.game === "blackjack" && s.blackjack) return blackjackStep(s, s.blackjack)
  if (s.game === "teen-patti" && s.teen) return teenStep(s, s.teen)
  if (s.game === "solitaire" && s.klondike) return finishTick(s, s.klondike)
  return false
}

// A tick is one step; skipping, as many as fit in a few milliseconds, so the
// rest of the game plays out over a handful of frames, never in one long call.
export const SKIP_SLICE_MS = 30
function tick(s: State, surface: Surface): boolean {
  if (!surface.isWindowFocused || s.paused) return false
  if (!skipping(s)) return step(s)
  const until = Date.now() + SKIP_SLICE_MS
  let moved = false
  while (skipping(s) && Date.now() < until) {
    if (!step(s)) break
    moved = true
  }
  return moved
}

// ---------- Input ----------

// The table's progress goes to the hooks module, which keeps it in the store
// and hands it back as `saved` when the pane opens again; posted only when it
// changes, at most once a frame.
const shared = new WeakMap<object, string>()

function share(surface: Surface, s: State): void {
  const saved = JSON.stringify({ ...s, n: 0 })
  if (shared.get(surface) === saved) return
  shared.set(surface, saved)
  surface.post({ cards: JSON.parse(saved) as JsonValue })
}

function act(surface: Surface, change: (s: State) => boolean): void {
  const current = surface.state
  if (current === undefined) return
  const s: State = Object.isFrozen(current) ? (JSON.parse(JSON.stringify(current)) as State) : current
  if (!change(s)) return
  s.best = Math.max(s.best, chipsOf(s))
  const next = { ...s, n: s.n + 1 }
  surface.setState(next)
  sync(surface, next)
  share(surface, next)
}

// Whether a clock would run: what "p" pauses.
const isMoving = (s: State) =>
  (s.game === "holdem" && s.holdem !== undefined && holdemCadence(s.holdem) > 0) ||
  (s.game === "teen-patti" && s.teen !== undefined && teenCadence(s.teen) > 0) ||
  (s.game === "blackjack" && s.blackjack !== undefined && blackjackCadence(s.blackjack) > 0) ||
  (s.game === "solitaire" && s.klondike?.finishing != null)

export function onKey(s: State, e: ClientKeyEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  if (key === "p") {
    if (!isMoving(s) && !s.paused) return false
    s.paused = !s.paused
    return true
  }
  if (s.paused) {
    if (key !== "r") return false
    s.paused = false
  }
  if (key === "r") {
    s.note = ""
    sit(s)
    return true
  }
  if ((key === "3" || key === "4" || key === "5") && (s.game === "holdem" || s.game === "teen-patti")) {
    s.bots = Number(key)
    s.note = `${key} bots at the table.`
    sit(s)
    return true
  }
  if (s.game === "holdem" && s.holdem) return holdemKey(s, s.holdem, key)
  if (s.game === "blackjack" && s.blackjack) return blackjackKey(s, s.blackjack, key)
  if (s.game === "teen-patti" && s.teen) return teenKey(s, s.teen, key)
  if (s.game === "solitaire" && s.klondike) return klondikeKey(s, s.klondike, key)
  return false
}

export function onPointer(s: State, e: ClientPointerEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS || s.paused) return false
  if (s.game === "solitaire" && s.klondike) return klondikePointer(s, s.klondike, e)
  if (e.type !== "down" || e.y !== s.h - 2) return false
  if (s.game === "holdem" && s.holdem) {
    const buttons = holdemButtons(s, s.holdem)
    const index = buttonAt(buttons, e.x)
    const button = buttons[index]
    if (!button) return false
    s.holdem.pick = index
    return holdemPlay(s, s.holdem, button.id)
  }
  if (s.game === "blackjack" && s.blackjack) {
    const buttons = blackjackButtons(s, s.blackjack)
    const index = buttonAt(buttons, e.x)
    const button = buttons[index]
    if (!button) return false
    if (s.blackjack.table.phase === "play") s.blackjack.pick = index
    return blackjackPlay(s, s.blackjack, button.id)
  }
  if (s.game === "teen-patti" && s.teen) {
    const buttons = teenButtons(s, s.teen)
    const index = buttonAt(buttons, e.x)
    const button = buttons[index]
    if (!button) return false
    s.teen.pick = index
    return teenPlay(s, s.teen, button.id)
  }
  return false
}

// ---------- The module ----------

type Asked = { game: GameId; ask: number; seed: number | undefined; dark: boolean; saved: JsonValue | undefined }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { game?: unknown; ask?: unknown; seed?: unknown; dark?: unknown; saved?: JsonValue }) : {}
  const game = GAMES.find(each => each === p.game) ?? "holdem"
  // With no word on the window's look, the dark one.
  return { game, ask: typeof p.ask === "number" ? p.ask : 0, seed: typeof p.seed === "number" ? p.seed : undefined, dark: typeof p.dark === "boolean" ? p.dark : true, saved: p.saved }
}

function regionOf(props: JsonValue, surface: Surface): [number, number] {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 76
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 36
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

export function freshState(game: GameId, ask: number, seed: number, w: number, h: number): State {
  const s: State = { game, ask, seed: seed >>> 0, w, h, paused: false, n: 0, bank: STARTING_CHIPS, best: STARTING_CHIPS, bots: 4, drawCount: 1, note: "", solved: { wins: 0, moves: 0, ms: 0 } }
  sit(s)
  return s
}

// A table saved by an earlier pane, as the hooks module hands it back: kept
// when it is whole, its game going on; a different game asked for stands up
// from it first.
export function restored(saved: JsonValue | undefined, asked: { game: GameId; ask: number }, w: number, h: number): State | undefined {
  if (saved === null || typeof saved !== "object" || Array.isArray(saved)) return undefined
  const s = JSON.parse(JSON.stringify(saved)) as State
  if (!GAMES.includes(s.game) || typeof s.bank !== "number" || typeof s.seed !== "number" || typeof s.solved !== "object") return undefined
  const table = s.game === "holdem" ? s.holdem : s.game === "blackjack" ? s.blackjack : s.game === "teen-patti" ? s.teen : s.klondike
  if (table === undefined) return undefined
  s.w = w
  s.h = h
  s.n = 0
  s.paused = false
  s.ask = asked.ask
  if (s.game !== asked.game) {
    cashOut(s)
    s.klondike = undefined
    s.game = asked.game
    s.note = ""
    sit(s)
  }
  return s
}

const Cards: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    // A saved table goes on where it was; the hands still to come are dealt
    // from new randomness, so an older copy of the table never replays them.
    const saved = restored(asked.saved, asked, w, h)
    if (saved !== undefined) saved.seed = (saved.seed ^ (asked.seed ?? freshSeed())) >>> 0
    s = saved ?? freshState(asked.game, asked.ask, asked.seed ?? freshSeed(), w, h)
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.onPointer(e => act(surface, st => onPointer(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || asked.game !== s.game || w !== s.w || h !== s.h) {
    // Play pressed again on another game: stand up from this table and sit
    // at that one. On the same game the table goes on; r starts a new game.
    // A new size only lays the same table out again.
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    next.w = w
    next.h = h
    next.ask = asked.ask
    if (asked.game !== next.game) {
      cashOut(next)
      next.game = asked.game
      next.paused = false
      next.note = ""
      next.klondike = undefined
      sit(next)
    }
    next.n++
    s = next
    surface.setState(s)
  }
  sync(surface, s)
  return drawFrame(surface, s, asked.dark)
}

export default Cards
