import { round } from "./model"
import { type PlayerId, PLAYERS } from "./model"
import { type Clock, frames } from "./render"
import { ROWS, type Span, type Timeline } from "./timeline"

// The plates in the right gutter: who is playing which color, where and when
// (or that the engines made the game up), and the score as it grows. The
// score is one strip of lines that steps up a line as each White move lands;
// a cover hides Black's half of the newest line until Black has moved.

export type PlateLook = {
  // The panel behind a block of text, given its size.
  panel: (width: number, height: number) => string
  // Classes: t (titles), n (names), e (event), m (moves), r (result), plus
  // the colors of the two markers and the cover.
  css: string
  white: string
  black: string
  cover: string
  // The names' and the moves' font sizes, and how wide their letters run at
  // most on average, in ems: text that would run past its room is set smaller.
  name: { size: number; em: number }
  move: { size: number; em: number }
  // The event line's size and letter-spacing in a wide window (class e).
  event: { size: number; spacing: number }
}

export const PLATE_WIDTH = 300
export const PLATE_HEIGHT = 600
// The plate's share of the window's width, as scenes.ts places it.
export const PLATE_SHARE = 13
const ROW = 30
const LIST_TOP = 214

// Markup's three, and nothing else: the desktop refuses a scene holding any
// other character reference (&#189; included), so ½ and á go in as themselves.
export function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

// The plate's text is set in three bands of window width, each sized to read
// at 12 px or more from its narrowest window up: wide from 1800 px, middle
// from 1400, narrow below (sized for 1000). An element that shows in only
// some bands carries x0, x1 or x2 for each band it hides in.
export const NARROW_BELOW = 1400
export const MIDDLE_BELOW = 1800
export const NARROWEST = 1000
const READABLE = 12
// The fewest plate units that read at 12 px in a window this wide.
const least = (windowWidth: number) => (READABLE * PLATE_WIDTH * 100) / (windowWidth * PLATE_SHARE)
const LEAST = [least(MIDDLE_BELOW), least(NARROW_BELOW), least(NARROWEST)] as const
// The event's and the MOVES heading's size in the middle band, and theirs and
// the names' in the narrow one; the wide band uses the look's own, 16 or more.
const MIDDLE_TEXT = Math.ceil(LEAST[1])
const NARROW_TEXT = Math.ceil(LEAST[2])
const hides = (shown: readonly boolean[]) => shown.map((on, band) => (on ? "" : ` x${band}`)).join("")

// A character's advance in ems, near enough for the plates' fonts (Futura,
// Avenir Next, Georgia italic): measured in Chrome, then padded 8%.
function advance(ch: string): number {
  if ("MW".includes(ch)) return 0.95
  if (/[A-Z]/.test(ch)) return 0.68
  if (/[0-9]/.test(ch)) return 0.6
  if ("mw".includes(ch)) return 0.82
  if ("fijlrt".includes(ch)) return 0.32
  if (" ,.'-".includes(ch)) return 0.28
  return 0.55
}
const across = (text: string, size: number, spacing: number) => [...text].reduce((sum, ch) => sum + advance(ch), 0) * size * 1.08 + spacing * text.length

// Lines that fit `room`, broken between words but never inside `kept`; a
// comma that ends a line is dropped.
function wrap(text: string, size: number, spacing: number, room: number, kept = ""): string[] {
  const lines: string[] = []
  let line = ""
  const words = kept ? text.replace(kept, kept.replaceAll(" ", " ")).split(" ") : text.split(" ")
  for (const word of words.map(each => each.replaceAll(" ", " "))) {
    if (line && across(`${line} ${word}`, size, spacing) > room) {
      lines.push(line)
      line = word
    } else line = line ? `${line} ${word}` : word
  }
  if (line) lines.push(line)
  return lines.map(each => each.replace(/,$/, ""))
}

// The event in at most two lines at one band's size: whole if it fits, else
// without the round ("game 9", kept on one line), else without the year as well.
const EVENT_X = 20
const NARROW_EVENT_X = 12
function eventLines(span: Span, size: number, spacing: number, room: number): string[] {
  const { game } = span
  const year = String(game.year)
  const event = game.event.includes(year) ? game.event : `${game.event}, ${year}`
  const at = event.indexOf(year)
  const head = event.slice(0, at).replace(/[ ,]+$/, "")
  const named = event.slice(0, at + year.length)
  const stage = event.slice(at + year.length).replace(/^[ ,]+/, "")
  const tries = [wrap(event, size, spacing, room, stage), ...[named, head].map(text => wrap(text, size, spacing, room))]
  const found = tries.find(lines => lines.length <= 2)
  if (found) return found
  // Too long even without the year: its first words, the year after them where it fits.
  const [first = "", second] = wrap(head, size, spacing, room)
  const last = `${second ?? first} ${year}`
  const dated = across(last, size, spacing) <= room ? last : (second ?? first)
  return second === undefined ? [dated] : [first, dated]
}

// The event as each band sets it, one element per distinct set of lines.
function eventTexts(span: Span, look: PlateMetrics): string {
  const room = PLATE_WIDTH - EVENT_X - 12
  const bands = [
    eventLines(span, look.event.size, look.event.spacing, room),
    eventLines(span, MIDDLE_TEXT, look.event.spacing, room),
    eventLines(span, NARROW_TEXT, 0, PLATE_WIDTH - NARROW_EVENT_X - 8),
  ].map(lines => lines.map(escape).join("\n"))
  return [...new Set(bands)]
    .map(text => {
      const [first, second] = text.split("\n")
      return `<text class="e${hides(bands.map(band => band === text))}" x="${EVENT_X}" y="130">${first}${second ? `<tspan x="${EVENT_X}" dy="1.4em">${second}</tspan>` : ""}</text>`
    })
    .join("")
}

function resultText(span: Span, ending = span.game.ending): string {
  const { game } = span
  const score = game.result === "1/2-1/2" ? "½-½" : game.result
  return `${score}  ${escape(ending)}`
}
// A narrow score's ending: the score already says it is a draw, so "draw by
// repetition" reads as "repetition" and "draw agreed" as "agreed".
const shortEnding = (ending: string) => ending.replace(/^draw (by )?/, "").replace(/^the /, "")

// The size a text of this look fits `room` at, or undefined when its own size fits.
function fit(text: string, font: { size: number; em: number }, room: number): number | undefined {
  const width = text.length * font.size * font.em
  return width > room ? Math.floor((font.size * room * 10) / width) / 10 : undefined
}
const sized = (size: number | undefined) => (size === undefined ? "" : ` style="font-size:${size}px"`)

// The two names, both at the size the longer one fits, so neither looks the
// lesser player: in full in the bands where that size reads at 12 px, the
// surnames in the others and always in the narrow one, where class n is
// set larger.
const NAME_X = 50
const NAME_ROOM = PLATE_WIDTH - NAME_X - 14
function pairSize(names: readonly string[], font: { size: number; em: number }): number | undefined {
  const fits = names.map(name => fit(name, font, NAME_ROOM)).filter(size => size !== undefined)
  return fits.length ? Math.min(...fits) : undefined
}
function nameTexts(white: PlayerId, black: PlayerId, look: PlateMetrics): [string, string] {
  const full = [PLAYERS[white].name, PLAYERS[black].name]
  const short = [PLAYERS[white].short, PLAYERS[black].short]
  const fullSize = pairSize(full, look.name)
  const inFull = [(fullSize ?? look.name.size) >= LEAST[0], (fullSize ?? look.name.size) >= LEAST[1], false]
  const shortSize = pairSize(short, { size: NARROW_TEXT, em: look.name.em })
  const texts = (names: string[], size: number | undefined, shown: boolean[]) =>
    shown.includes(true) ? names.map((name, i) => `<text class="n${hides(shown)}" x="${NAME_X}" y="${54 + i * 38}"${sized(size)}>${escape(name)}</text>`) : ["", ""]
  const [whiteFull = "", blackFull = ""] = texts(full, fullSize, inFull)
  const [whiteShort = "", blackShort = ""] = texts(short, shortSize, inFull.map(on => !on))
  return [whiteFull + whiteShort, blackFull + blackShort]
}

// The score's columns: the move number, White's move and Black's, sized so the
// moves read at a narrow window; a long move (exd8=Q+) is set smaller to fit.
const NUMBER_X = 16
const WHITE_X = 62
const BLACK_X = 176
const moveText = (x: number, y: number, room: number, san: string, look: PlateMetrics) => `<text x="${x}" y="${y}"${sized(fit(san, look.move, room))}>${escape(san)}</text>`

// Under 1400 px the right gutter is too slim for the score at its size (a
// 1000 px window's gutter is 130 px, so a 24 unit move is 10 px), so the list
// holds fewer moves, larger: the strip grows by GROW about the newest line,
// which stays where it was, eight lines show instead of ten, and the columns
// close up to fit (the move numbers set flush right). Under 1800 px the
// result line, smaller than the moves, is set larger, and a drawn one drops
// its "draw by" to fit. The names, the event and the heading take their
// band's size. Only CSS, since a scene has little room to spare.
const GROW = 1.25
const NUMBER_END = 46
const NARROW_WHITE = 52
const NARROW_BLACK = 146
// The result's size in the middle widths, and before GROW in the narrow ones.
const MIDDLE_RESULT = 20
const NARROW_RESULT = 23
function bandCss(): string {
  const newest = LIST_TOP + 72 + (ROWS - 1) * ROW
  const inStrip = (ROWS - 1) * ROW
  // The highlight and the cover grow about the newest line's baseline too,
  // their left edge `from` moved to `to` and their width scaled by `wide`;
  // the cover then starts where Black's narrow column does.
  const grow = (from: number, to: number, wide: number) => `translate(${round(to)}px,${newest}px) scale(${round(wide)},${GROW}) translate(${-from}px,-${newest}px)`
  const coverFrom = BLACK_X - 6
  const coverTo = GROW * (NARROW_BLACK - 6)
  const coverWide = (PLATE_WIDTH - 10 - coverTo) / (PLATE_WIDTH - 10 - coverFrom)
  return (
    `@media (min-width:${MIDDLE_BELOW}px){.x0{display:none}}` +
    `@media (max-width:${MIDDLE_BELOW - 1}px){.sl .r{font-size:${MIDDLE_RESULT}px}.e,.t{font-size:${MIDDLE_TEXT}px}}` +
    `@media (min-width:${NARROW_BELOW}px) and (max-width:${MIDDLE_BELOW - 1}px){.x1{display:none}}` +
    `@media (max-width:${NARROW_BELOW - 1}px){.x2{display:none}.n,.e,.t{font-size:${NARROW_TEXT}px}.e{letter-spacing:0;transform:translateX(${NARROW_EVENT_X - EVENT_X}px)}` +
    `.sl{transform:translate(0px,${newest}px) scale(${GROW}) translate(0px,-${inStrip}px)}` +
    `.sl [x="${NUMBER_X}"]{text-anchor:end;transform:translateX(${NUMBER_END - NUMBER_X}px)}` +
    `.sl [x="${WHITE_X}"]{transform:translateX(${NARROW_WHITE - WHITE_X}px)}` +
    `.sl [x="${BLACK_X}"]{transform:translateX(${NARROW_BLACK - BLACK_X}px)}` +
    `.sl .r{font-size:${NARROW_RESULT}px;transform:translateX(-6px)}` +
    `.hi{transform:${grow(0, 0, 1)}}.cv{transform:${grow(coverFrom, coverTo, coverWide)}}}`
  )
}

// The numbers and colors a plate's per-game text is set by: the look less
// its panel and its CSS, which the scene's art carries. Plain data, so the
// build hands it to the hooks in scenes/grandmasters.json.
export type PlateMetrics = Pick<PlateLook, "name" | "move" | "event">
export const metricsOf = (look: PlateLook): PlateMetrics => ({ name: look.name, move: look.move, event: look.event })

// The marks the runtime fills a scene's art at (hooks/grandmasters.ts): a
// slot's content runs from its opening comment to the next closing one. CSS
// takes the same words as a CSS comment.
export const slot = (name: string, content: string): string => `<!--game ${name}-->${content}<!--game end-->`
export const cssSlot = (content: string): string => `/*game css*/${content}/*game end*/`

// The plates as the scene's art draws them, the same for every game: the
// panels, the color markers, the MOVES heading, the list's clip, highlight
// and cover. The game's names, event and moves go in the slots.
const LIST = LIST_TOP + 72
export function plateArt(look: PlateLook, game: { names: string; rows: string }): { svg: string; css: string } {
  const names = `<circle class="mk" cx="28" cy="46" r="10" fill="${look.white}"/><circle class="mk" cx="28" cy="84" r="10" fill="${look.black}"/>${slot("names", game.names)}`
  const list =
    `<clipPath id="kgs"><rect x="0" y="${LIST - ROW + 8}" width="${PLATE_WIDTH}" height="${ROWS * ROW + 2}"/></clipPath>` +
    `<rect x="10" y="${LIST + (ROWS - 1) * ROW - ROW + 8}" width="${PLATE_WIDTH - 20}" height="${ROW}" rx="6" class="hi"/>` +
    `<g clip-path="url(#kgs)"><g class="sl" transform="translate(0 ${LIST})"><g class="m gs">${slot("moves", game.rows)}</g></g></g>` +
    `<rect class="gc cv" x="${BLACK_X - 6}" y="${LIST + (ROWS - 1) * ROW - ROW + 8}" width="${PLATE_WIDTH - BLACK_X - 4}" height="${ROW}" fill="${look.cover}"/>`
  const svg = look.panel(PLATE_WIDTH, 190) + names + `<g transform="translate(0 ${LIST_TOP})">${look.panel(PLATE_WIDTH, ROWS * ROW + 70)}<text class="t" x="20" y="34">MOVES</text></g>` + list
  return { svg, css: look.css + bandCss() }
}

// One game's plate text and the score's keyframes: who has which color, the
// event, the moves as they land and the result. The timeline holds one game.
export function plateGame(tl: Timeline, c: Clock, look: PlateMetrics): { names: string; rows: string; css: string } {
  const span = tl.spans[0]
  if (span === undefined) return { names: "", rows: "", css: "" }
  const [whiteName, blackName] = nameTexts(span.game.white, span.game.black, look)
  const names = whiteName + blackName + eventTexts(span, look)
  const steps: [number, string][] = []
  const covers: [number, string][] = []
  // The moves take their size from the strip (class m); the result line has its own.
  let rows = ""
  span.lines.forEach((line, i) => {
    const y = i * ROW
    if (line.result) {
      const wide = resultText(span)
      const narrow = resultText(span, shortEnding(span.game.ending))
      rows += narrow === wide ? `<text class="r" x="18" y="${y}">${wide}</text>` : `<text class="r x1 x2" x="18" y="${y}">${wide}</text><text class="r x0" x="18" y="${y}">${narrow}</text>`
    } else {
      rows += `<text x="${NUMBER_X}" y="${y}">${line.number}.</text>`
      if (line.white) rows += moveText(WHITE_X, y, BLACK_X - WHITE_X - 8, line.white, look)
      if (line.black) rows += moveText(BLACK_X, y, PLATE_WIDTH - BLACK_X - 10, line.black, look)
    }
    steps.push([line.tw, `translate:0 ${(ROWS - 1 - i) * ROW}px`])
    if (line.black && line.white && line.tb !== undefined && c.snap(line.tb) > c.snap(line.tw)) covers.push([line.tw, "opacity:1"], [line.tb, "opacity:0"])
  })
  const empty = `translate:0 ${ROWS * ROW}px`
  const track: [number, string][] = [[span.a, empty], ...steps]
  // Where the strip stands at a moment: its last step by then.
  const state = (t: number) => track.filter(([at]) => c.snap(at) <= c.snap(t)).reduce((last, step) => (c.snap(step[0]) >= c.snap(last[0]) ? step : last), track[0] ?? [0, empty])[1]
  // The last clearing sets the game out again, its score as it was at the start.
  track.push([tl.switches.at(-1) ?? tl.length, state(span.a)])
  // At rest the score reads to the end, beside the final position.
  const css =
    `.gs{${state(tl.still)};animation:gs ${c.duration} step-end infinite}` +
    frames("gs", track, c) +
    `.gc{opacity:0;animation:gc ${c.duration} step-end infinite}` +
    frames("gc", covers, c)
  return { names, rows, css }
}
