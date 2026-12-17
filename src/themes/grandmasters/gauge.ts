import { MATE, whiteShare } from "../../chess/eval-bar"
import { MARGIN, STRIP_SHARE, WIDTH } from "./geometry"
import { type Clock, frames } from "./render"
import { MIDDLE_BELOW, NARROW_BELOW, NARROWEST, slot } from "./score"
import type { Timeline } from "./timeline"

// Who is winning: a slim bar beside the game, White's share from White's end,
// eased to each new evaluation as the move that made it is set down, with the
// evaluation written on a chip at the leading end (+1.3, M3, 1-0).
//
// It stands at the strip's right edge, beside the window and above the lid:
// the one place in the strip no arm ever reaches (the far elbow swings out
// past the left edge on a reach, and the near one further still).
//
// The near player is at the bottom of the bar, as on a board seen from his
// side, so when he has Black the bar is the other way up: White's share hangs
// from the top. A scene's two games can be seated either way, so the bar
// turns over, level, at the moment the board is cleared.

// The bar's box in the strip's units.
export const BAR = { x: 400, y: 10, width: 20, height: 360 }

// A look's bar: its outline (which also clips White's share), the ground and
// White's colors, the art behind and over it (case, edge, grain, the middle
// mark), and the chip behind the label, drawn in ems about the label's end:
// right edge at .35em (the bar's right edge), middle at 0, 3.1em by 1.4em.
// css styles the label (class zt); the plates' `text` rule already sets its
// font and color.
export type GaugeLook = { shape: string; black: string; white: string; under: string; over: string; chip: string; css: string }

// Seconds the bar takes to settle on a new value.
const EASE = 0.8
// The pieces' fade at a game's end (scenes.ts' FADE): the bar goes to the next
// game's opening value while they go.
const CLEAR = 1.1
// Units between the bar's end and its chip.
const GAP = 6
// Label lines in the strip, ems apart.
const PITCH = 2

// The label's font size in each of score.ts' three bands of window width,
// the fewest strip units that read at 12 px at the band's narrowest window
// (score.ts sizes the narrow band for 1000 px), and one more.
const UNITS = WIDTH + MARGIN.left + MARGIN.right
const least = (windowWidth: number) => Math.ceil((12 * UNITS * 100) / (windowWidth * STRIP_SHARE)) + 1
const SIZES = [least(MIDDLE_BELOW), least(NARROW_BELOW), least(NARROWEST)] as const

export function label(cp: number): string {
  if (Math.abs(cp) >= MATE - 1000) {
    const plies = MATE - Math.abs(cp)
    if (plies === 0) return cp > 0 ? "1-0" : "0-1"
    return `M${Math.ceil(plies / 2)}`
  }
  const pawns = Math.round(Math.abs(cp) / 10) / 10
  return pawns === 0 ? "0.0" : `${cp > 0 ? "+" : "-"}${pawns.toFixed(1)}`
}

// One moment of the bar: White's evaluation in centipawns, and whether White
// sits far (the board seen from Black's side, so White's share is on top).
type State = { cp: number; flip: boolean }

// How far White's share is moved out of the bar, in hundredths of its height:
// down from the top when White's end is the bottom, up from the bottom when
// it is the top.
const shift = (s: State) => Math.round(100 * (1 - whiteShare(s.cp))) * (s.flip ? -1 : 1) || 0
const LEVEL = 50
// The label's end: true for the top, where the far player's share is.
const onTop = (s: State) => (Math.round(s.cp / 10) / 10 > -0.05) === s.flip

// The bar as the scene's art draws it, the same for every game: its case,
// White's share clipped to it, and the chip; the labels a game uses go in
// the slot, and the keyframes in the game's CSS.
export function gaugeArt(look: GaugeLook, labels: string): { svg: string; css: string } {
  const { x, y, width, height } = BAR
  const svg =
    `<clipPath id="zc"><path d="${look.shape}"/></clipPath>${look.under}<path d="${look.shape}" fill="${look.black}"/>` +
    `<g clip-path="url(#zc)"><g transform="translate(${x} ${y}) scale(1 ${height / 100})"><rect class="zb" width="${width}" height="100" fill="${look.white}"/></g></g>${look.over}` +
    `<g transform="translate(${x + width} ${y + height / 2})"><g class="ze"><clipPath id="zk"><rect x="-2.75em" y="-.7em" width="3.1em" height="1.4em"/></clipPath>${look.chip}` +
    `<g clip-path="url(#zk)"><text class="zt zl">${slot("labels", labels)}</text></g></g></g>`
  const css =
    `.ze{font-size:${SIZES[0]}px}@media (max-width:${MIDDLE_BELOW - 1}px){.ze{font-size:${SIZES[1]}px}}@media (max-width:${NARROW_BELOW - 1}px){.ze{font-size:${SIZES[2]}px}}` +
    `.zt{text-anchor:end}${look.css}`
  return { svg, css }
}

// One game's bar: the evaluation after each ply (`values`, index 0 after the
// first move, White's centipawns) eased in as each move is set down, the
// label's lines, and where its chip sits.
export function gaugeGame(tl: Timeline, c: Clock, values: readonly number[]): { labels: string; css: string } {
  const labels: string[] = []
  const index = (s: State) => {
    const text = label(s.cp)
    const at = labels.indexOf(text)
    if (at >= 0) return at
    labels.push(text)
    return labels.length - 1
  }
  const games = tl.spans.map(span => {
    const flip = span.white === "far"
    const opening: State = { cp: span.first > 0 ? (values[span.first - 1] ?? 0) : 0, flip }
    const plies = span.landed.map((t, i) => ({ t, state: { cp: values[span.first + i] ?? 0, flip } }))
    return { opening, plies, end: span.b }
  })
  const first = games[0]
  if (!first) return { labels: "", css: "" }
  // The bar's points: between two, it eases from one value to the next.
  const points: [number, number][] = [[0, shift(first.opening)]]
  const last = () => points.at(-1)?.[1] ?? 0
  const step = c.length / 10000
  // The stepped tracks: the label's line and its end.
  const lines: [number, string][] = []
  const ends: [number, string][] = []
  const show = (t: number, s: State) => {
    lines.push([t, line(index(s))])
    ends.push([t, `translate:${end(onTop(s))}`])
  }
  show(0, first.opening)
  // At rest (timeline.ts' still) the game is over and not yet cleared.
  let still = first.opening
  games.forEach((game, g) => {
    for (const { t, state } of game.plies) {
      points.push([t, last()], [t + EASE, shift(state)])
      show(t, state)
    }
    const final = game.plies.at(-1)?.state ?? game.opening
    if (g === 0) still = final
    // Once the game is cleared away, the next one's opening value (the first
    // game's again at the end of the loop, as the board is set out again).
    const next = games[g + 1]?.opening ?? first.opening
    const at = game.end
    points.push([at - CLEAR, last()])
    if (next.flip !== final.flip) points.push([at - step, final.flip ? -LEVEL : LEVEL], [at, next.flip ? -LEVEL : LEVEL], [at + EASE, shift(next)])
    else points.push([at, shift(next)])
    show(at, next)
  })
  points.push([c.length, last()])
  const length = c.duration
  const css =
    `.zb{translate:0 ${shift(still)}px;animation:zb ${length} ease-in-out infinite}${eased("zb", points, c)}` +
    `.zl{${line(index(still))};animation:zl ${length} step-end infinite}${frames("zl", lines, c)}` +
    `.ze{translate:${end(onTop(still))};animation:ze ${length} step-end infinite}${frames("ze", ends, c)}`
  const text = labels.map((each, i) => `<tspan x="0" ${i === 0 ? 'y=".36em"' : `dy="${PITCH}em"`}>${each}</tspan>`).join("")
  return { labels: text, css }
}

// The label strip moved to show its line i.
const line = (i: number) => `translate:0 ${i ? `-${i * PITCH}em` : 0}`

// Where the chip sits: just beyond the bar's top or bottom end.
function end(top: boolean): string {
  const reach = BAR.height / 2 + GAP
  return `-.35em ${top ? `calc(-${reach}px - .7em)` : `calc(${reach}px + .7em)`}`
}

// Smooth keyframes for the bar, a value written once for a whole hold
// ("12.3%,15.6%{...}"); points closer than one frame keep the later.
function eased(name: string, points: readonly (readonly [number, number])[], c: Clock): string {
  const snapped: [number, number][] = []
  for (const [t, value] of points) {
    const k = Math.min(10000, Math.max(0, c.snap(t)))
    while (snapped.length && (snapped.at(-1)?.[0] ?? -1) >= k) snapped.pop()
    snapped.push([k, value])
  }
  const runs: [number[], number][] = []
  for (const [k, value] of snapped) {
    const run = runs.at(-1)
    if (run && run[1] === value) run[0][1] = k
    else runs.push([[k], value])
  }
  return `@keyframes ${name}{${runs.map(([ks, value]) => `${ks.map(k => `${k / 100}%`).join(",")}{translate:0 ${value}px}`).join("")}}`
}
