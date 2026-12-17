// The Live Earth drawings (hooks/earth.ts has the shared model). Two looks:
//
// - The globe: the Earth as two discs, one in each gutter the app's chrome
//   leaves alone (src/AGENT-RULES.md). The left disc is the day side, centred
//   on the point under the Sun; the right is the night side, centred on its
//   antipode. Together they show every point once, and as the Earth turns the
//   world flows across the window from left to right: out of the day disc at
//   dusk, into the night disc, out at dawn and back into the day. The globe is
//   redrawn at every load where the Earth has turned to, so it turns at the
//   Earth's own pace. Activity rests as dots and arcs, and what arrived since
//   the last drawing pulses in at its moment, replayed one load behind.
// - The follow map: a whole-window chart that slides beneath one ship or
//   train held in the right gutter, with everything else around it moving
//   live, by dead reckoning from its last report to the next load.
//
// Every gutter panel is a nested svg whose viewBox draws 12 units as at
// least 12 px in a 1440 by 900 window.

import type { FeedContext } from "./feeds"
import { RAD, antipode, greatCircle, angleBetween, localKm, project, projectPoint, subsolar, utcClock, vecOf, viewOf } from "./earth"
import type { EarthStatus, EarthWorld, LatLon, View } from "./earth"
import type { Ring } from "./air"

type Look = FeedContext["look"]

// ---------- small helpers ----------

export const fixed = (value: number, places = 1): string => {
  const scale = 10 ** places
  const out = Math.round(value * scale) / scale
  return (Object.is(out, -0) ? 0 : out).toString()
}
export const escapeText = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
export const grouped = (value: number): string => String(Math.round(Math.abs(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
// How wide words draw, roughly, at a size.
export const widthOf = (text: string, size: number): number => text.length * size * 0.56
// Words cut at a whole word to fit `width` units at `size`, with an ellipsis.
export function fit(text: string, width: number, size: number): string {
  const most = Math.max(4, Math.floor(width / (size * 0.56)))
  if (text.length <= most) return text
  const cut = text.slice(0, most - 1)
  const space = cut.lastIndexOf(" ")
  return `${(space > most * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,·.:;-]+$/, "")}…`
}
// Words in lines of at most `width` units, at most `lines` of them.
export function wrapTo(text: string, width: number, size: number, lines = 2): string[] {
  const most = Math.max(4, Math.floor(width / (size * 0.56)))
  const out: string[] = []
  let line = ""
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line === "") line = word
    else if (line.length + 1 + word.length <= most) line += ` ${word}`
    else {
      out.push(line)
      line = word
    }
  }
  if (line !== "") out.push(line)
  if (out.length > lines) {
    const kept = out.slice(0, lines)
    kept[lines - 1] = fit(`${kept[lines - 1] ?? ""} ${out[lines] ?? ""}…`, width, size)
    return kept
  }
  return out.map(each => fit(each, width, size))
}
type TextOptions = { cls?: string; anchor?: "middle" | "end" }
export function text(x: number, y: number, words: string, options: TextOptions = {}): string {
  return `<text x="${fixed(x)}" y="${fixed(y)}"${options.cls === undefined ? "" : ` class="${options.cls}"`}${options.anchor === undefined ? "" : ` text-anchor="${options.anchor}"`}>${escapeText(words)}</text>`
}

// A panel in a gutter: its box in percent of the window, and its viewBox.
export type Panel = { x: number; y: number; width: number; height: number; vw: number; vh: number }
export function nested(panel: Panel, body: string, align = "xMidYMin"): string {
  return `<svg x="${panel.x}%" y="${panel.y}%" width="${panel.width}%" height="${panel.height}%" viewBox="0 0 ${panel.vw} ${panel.vh}" preserveAspectRatio="${align} meet">${body}</svg>`
}

// Ramer-Douglas-Peucker over screen points.
export function simplify(points: readonly [number, number][], tolerance: number): [number, number][] {
  if (points.length < 3) return [...points]
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length > 0) {
    const [first, last] = stack.pop() ?? [0, 0]
    const [ax, ay] = points[first] ?? [0, 0]
    const [bx, by] = points[last] ?? [0, 0]
    const dx = bx - ax
    const dy = by - ay
    const length = Math.hypot(dx, dy)
    let farthest = -1
    let most = 0
    for (let at = first + 1; at < last; at++) {
      const [px, py] = points[at] ?? [0, 0]
      const distance = length === 0 ? Math.hypot(px - ax, py - ay) : Math.abs(dy * px - dx * py + bx * ay - by * ax) / length
      if (distance > most) {
        most = distance
        farthest = at
      }
    }
    if (farthest >= 0 && most > tolerance) {
      keep[farthest] = 1
      stack.push([first, farthest], [farthest, last])
    }
  }
  return points.filter((_, at) => keep[at] === 1)
}
const pathOf = (points: readonly [number, number][], isClosed: boolean): string => (points.length < 2 ? "" : `M${points.map(([x, y]) => `${fixed(x)} ${fixed(y)}`).join(" ")}${isClosed ? "Z" : ""}`)

// Sutherland-Hodgman against a box, for land on the follow map.
function clipToBox(points: readonly [number, number][], left: number, top: number, right: number, bottom: number): [number, number][] {
  type Edge = { inside: (p: [number, number]) => boolean; cross: (a: [number, number], b: [number, number]) => [number, number] }
  const at = (a: [number, number], b: [number, number], share: number): [number, number] => [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share]
  const edges: Edge[] = [
    { inside: p => p[0] >= left, cross: (a, b) => at(a, b, (left - a[0]) / (b[0] - a[0])) },
    { inside: p => p[0] <= right, cross: (a, b) => at(a, b, (right - a[0]) / (b[0] - a[0])) },
    { inside: p => p[1] >= top, cross: (a, b) => at(a, b, (top - a[1]) / (b[1] - a[1])) },
    { inside: p => p[1] <= bottom, cross: (a, b) => at(a, b, (bottom - a[1]) / (b[1] - a[1])) },
  ]
  let out = [...points]
  for (const edge of edges) {
    const input = out
    out = []
    for (let index = 0; index < input.length; index++) {
      const current = input[index] ?? [0, 0]
      const previous = input[(index + input.length - 1) % input.length] ?? [0, 0]
      if (edge.inside(current)) {
        if (!edge.inside(previous)) out.push(edge.cross(previous, current))
        out.push(current)
      } else if (edge.inside(previous)) out.push(edge.cross(previous, current))
    }
    if (out.length === 0) return out
  }
  return out
}

// ---------- the colors ----------

// Two palettes, the light window's and the dark one's. Each holds the page,
// the words, and both discs: the day side lit, the night side dark in either
// window, so the two read as day and night at a glance. Marks take bright
// colors on a dark disc and deep ones on a light disc.
type Palette = {
  page: string
  text: string
  muted: string
  accent: string
  rule: string
  card: string
  day: { sea: string; land: string; grid: string; edge: string; marks: readonly string[] }
  night: { sea: string; land: string; grid: string; edge: string; lights: string; marks: readonly string[] }
  map: { sea: string; land: string; coast: string; grid: string; trail: string; route: string }
}
// The marks: 0 blue, 1 violet, 2 amber, 3 teal, 4 grey, 5 red, 6 green, 7 orange.
const DEEP = ["#1d4ed8", "#7c3aed", "#b45309", "#0f766e", "#475569", "#dc2626", "#15803d", "#c2410c"]
const BRIGHT = ["#7cb4ff", "#c4a5ff", "#ffcb5c", "#5ee6d0", "#b6c2d1", "#ff8a80", "#7ee2a0", "#ffa462"]
const LIGHT: Palette = {
  page: "#eef1f3",
  text: "#1e293b",
  muted: "#4b5866",
  accent: "#c2410c",
  rule: "#c3cdd6",
  card: "#f8fafc",
  day: { sea: "#cbdfec", land: "#f6f1e3", grid: "#a9c1d1", edge: "#7f9bb0", marks: DEEP },
  night: { sea: "#16243a", land: "#26364c", grid: "#2b3f58", edge: "#46607f", lights: "#f3c36a", marks: BRIGHT },
  map: { sea: "#d3e3ee", land: "#f5f0e2", coast: "#8aa4b7", grid: "#b7cad7", trail: "#64748b", route: "#c2410c" },
}
const DARK: Palette = {
  page: "#070b12",
  text: "#e2e8f0",
  muted: "#9fb0c3",
  accent: "#fbbf24",
  rule: "#1f2b3b",
  card: "#0b131e",
  day: { sea: "#1c3a52", land: "#3a5266", grid: "#2b4d66", edge: "#5d84a3", marks: BRIGHT },
  night: { sea: "#0a1322", land: "#142236", grid: "#16273c", edge: "#2f4a68", lights: "#e9b85d", marks: BRIGHT },
  map: { sea: "#08121c", land: "#1a2a3a", coast: "#3d5c79", grid: "#132435", trail: "#8fa6bd", route: "#f59e0b" },
}
function rules(p: Palette): string {
  const marks = (scope: string, colors: readonly string[]) => colors.map((color, at) => `${scope}.k${at}{fill:${color};stroke:${color}}`).join("")
  return (
    `.pg{fill:${p.page}}.tx{fill:${p.text}}.tm{fill:${p.muted}}.ac{fill:${p.accent}}.ru{stroke:${p.rule}}.cd{fill:${p.card};fill-opacity:.9}` +
    `.dd .se{fill:${p.day.sea}}.dd .ld{fill:${p.day.land}}.dd .gr{stroke:${p.day.grid}}.dd .lb{stroke:${p.day.edge}}.dd .tw{stop-color:${p.night.sea}}` +
    `.dn .se{fill:${p.night.sea}}.dn .ld{fill:${p.night.land}}.dn .gr{stroke:${p.night.grid}}.dn .lb{stroke:${p.night.edge}}.dn .tw{stop-color:${p.day.sea}}.dn .lt{stroke:${p.night.lights}}` +
    marks(".dd ", p.day.marks) +
    marks(".dn ", p.night.marks) +
    marks(".kc", p === LIGHT ? DEEP : BRIGHT) +
    `.ms{fill:${p.map.sea}}.ml{fill:${p.map.land};stroke:${p.map.coast};stroke-width:1.1;stroke-linejoin:round}.mg{stroke:${p.map.grid}}.mt{stroke:${p.map.trail}}.mr{stroke:${p.map.route}}.bs{stop-color:${p.page}}`
  )
}
export function palette(look: Look): string {
  return look === "dark" ? rules(DARK) : look === "light" ? rules(LIGHT) : `${rules(LIGHT)}@media (prefers-color-scheme: dark){${rules(DARK)}}`
}
const FONTS =
  "text{font-family:ui-sans-serif,system-ui,-apple-system,Helvetica,Arial,sans-serif;font-size:13px}.mo{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}" +
  ".th{font-size:15px;font-weight:700;letter-spacing:.09em}.ts{font-size:12px;font-weight:600;letter-spacing:.05em}.tb{font-size:13px}.tn{font-size:12px}.tl{font-size:12px;font-weight:600}.tq{font-size:17px;font-weight:700}.b6{font-weight:600}"
// The motion every scene shares: a dot appearing, a ring pulsing once or
// again and again, an arc drawing itself and settling.
const MOTION =
  "@keyframes ea{from{opacity:0}to{opacity:1}}@keyframes ep{from{transform:scale(.25);opacity:.95}to{transform:scale(1);opacity:0}}" +
  "@keyframes er{0%{transform:scale(.25);opacity:.85}70%,100%{transform:scale(1);opacity:0}}@keyframes ed{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}@keyframes ef{0%,30%{opacity:1}100%{opacity:.4}}" +
  ".na{animation:ea .6s ease-out both}.np,.nr{opacity:0;fill:none;stroke-width:1.4;transform-box:fill-box;transform-origin:center}.np{animation:ep 2.6s ease-out both}.nr{animation:er 4.5s ease-out infinite}" +
  ".ar{stroke-width:1.3;stroke-linecap:round;opacity:.4}.nd{stroke-dasharray:1 1;animation:ed 1.8s ease-in-out both,ef 7s linear both}.dt{stroke:none}.ho{stroke-width:1.2}" +
  // after the palette, which colors fill and stroke alike: rings and arcs are lines only
  ".dd .np,.dn .np,.dd .nr,.dn .nr,.dd .ar,.dn .ar,.dd .ho,.dn .ho{fill:none}"
export const REDUCED = "@media (prefers-reduced-motion: reduce){*{animation:none!important}}"
export const BAND =
  `<defs><linearGradient id="eb" x1="0" y1="0" x2="1" y2="0"><stop offset="0" class="bs" stop-opacity="0"/><stop offset=".14" class="bs" stop-opacity=".55"/><stop offset=".86" class="bs" stop-opacity=".55"/><stop offset="1" class="bs" stop-opacity="0"/></linearGradient></defs><rect x="24%" y="0" width="56%" height="100%" fill="url(#eb)"/>`

// ---------- the status ----------

// The source is credited in the notes under it, so the line stays short.
export function statusLine(status: EarthStatus, at: number, now: number): string {
  if (status === "live") return `● LIVE · ${utcClock(at)}`
  if (status === "stale") return `◐ AS OF ${utcClock(at)}`
  return `○ SIMULATED · ${utcClock(now)}`
}

// ---------- the globe ----------

// Something on the globe: a dot, and when it arrives during the drawing a
// ring that pulses out from it once; `repeat` pulses it again and again.
export type GlobeMark = {
  at: LatLon
  // when it arrives, ms; one that arrived before the drawing rests as drawn
  time: number
  // the dot's radius in units (the discs are 176 across), and the ring's
  size: number
  ring?: number
  // its color, 0 to 7
  color: number
  repeat?: boolean
  // faded with age, 0.2 to 1
  opacity?: number
  // ringed for good: the thing chosen or called out
  isHeld?: boolean
}
export type GlobeArc = { from: LatLon; to: LatLon; time: number; color: number }
export type Row = { text: string; note?: string; color?: number; isStrong?: boolean }
export type ListCard = { title: string; rows: readonly Row[]; foot?: string; empty?: string }
export type GlobeInput = {
  // the scene's name in the left gutter's head, upper case
  title: string
  status: EarthStatus
  // the status line under it (statusLine), and a few words more
  statusText: string
  notes: readonly string[]
  // the right gutter's head: what is called out now
  callout: { title: string; lines: readonly string[]; color?: number }
  marks: readonly GlobeMark[]
  arcs: readonly GlobeArc[]
  left: ListCard
  right: ListCard
  // the night side's city lights, from the places data
  lights?: readonly LatLon[]
  // the drawing's first moment and how long it plays, ms
  start: number
  span: number
}

const DISC_R = 88
const HEAD = 96
const DISC_Y = HEAD + DISC_R
export const LEFT_TOP: Panel = { x: 11, y: 9, width: 14, height: 42, vw: 200, vh: 296 }
export const RIGHT_TOP: Panel = { x: 79, y: 9, width: 13, height: 42, vw: 186, vh: 296 }
export const LEFT_LIST: Panel = { x: 11, y: 53, width: 14, height: 33, vw: 200, vh: 290 }
export const RIGHT_LIST: Panel = { x: 79, y: 53, width: 13, height: 33, vw: 186, vh: 290 }

// Land on a disc: every ring with a point on the near side, the far side's
// points moved out along their great circle to the rim, so a continent that
// runs over the edge is cut by the rim itself, and the outline thinned to
// about half a unit.
function discLand(view: View, rings: readonly Ring[], radius: number): string {
  let path = ""
  for (const ring of rings) {
    const points: [number, number][] = []
    let near = 0
    for (let at = 0; at + 1 < ring.points.length; at += 2) {
      const [x, y, z] = project(view, vecOf({ lon: ring.points[at] ?? 0, lat: ring.points[at + 1] ?? 0 }))
      if (z >= 0) {
        near++
        points.push([x * radius, y * radius])
      } else {
        const out = Math.hypot(x, y) || 1
        points.push([(x / out) * radius, (y / out) * radius])
      }
    }
    if (near === 0) continue
    const thin = simplify([...points, points[0] ?? [0, 0]], 0.55)
    if (thin.length < 4) continue
    path += pathOf(thin.slice(0, -1), true)
  }
  return path
}
// The graticule's near side: meridians every 30 degrees and the parallels at 30.
function discGrid(view: View, radius: number): string {
  let path = ""
  const line = (points: LatLon[]) => {
    let run: [number, number][] = []
    const flush = () => {
      if (run.length > 1) path += pathOf(simplify(run, 0.4), false)
      run = []
    }
    for (const point of points) {
      const [x, y, z] = projectPoint(view, point)
      if (z < 0) flush()
      else run.push([x * radius, y * radius])
    }
    flush()
  }
  for (let lon = -180; lon < 180; lon += 30) line(Array.from({ length: 37 }, (_, at) => ({ lat: -90 + at * 5, lon })))
  for (const lat of [-60, -30, 0, 30, 60]) line(Array.from({ length: 73 }, (_, at) => ({ lat, lon: -180 + at * 5 })))
  return path
}
// An arc lifted off the globe: the great circle between two places, raised
// toward its middle by up to an eighth of the radius for the longest ones,
// so it never reaches the words over the disc.
// What the globe hides is left out, so an arc over the rim shows only on the
// side it is on.
function arcRuns(view: View, from: LatLon, to: LatLon, radius: number): string[] {
  const angle = angleBetween(from, to)
  const steps = Math.max(10, Math.ceil(angle / RAD / 3))
  const lift = 0.04 + 0.08 * Math.min(1, angle / (100 * RAD))
  const runs: string[] = []
  let run: [number, number][] = []
  greatCircle(from, to, steps).forEach((v, step) => {
    const high = 1 + lift * Math.sin((Math.PI * step) / steps)
    const [x, y, z] = project(view, v)
    const isSeen = z >= 0 || (x * high) ** 2 + (y * high) ** 2 > 1
    if (isSeen) run.push([x * high * radius, y * high * radius])
    else {
      if (run.length > 1) runs.push(pathOf(run, false))
      run = []
    }
  })
  if (run.length > 1) runs.push(pathOf(run, false))
  return runs
}

function disc(kind: "dd" | "dn", view: View, world: EarthWorld, input: GlobeInput, cx: number, cy: number): string {
  const r = DISC_R
  const seconds = (ms: number) => fixed(Math.max(0, (ms - input.start) / 1000), 1)
  const isArriving = (ms: number) => ms >= input.start && ms <= input.start + input.span
  let lights = ""
  if (kind === "dn")
    for (const light of input.lights ?? []) {
      const [x, y, z] = projectPoint(view, light)
      if (z > 0.05) lights += `M${fixed(x * r)} ${fixed(y * r)}h.01`
    }
  let marks = ""
  let rings = ""
  for (const mark of input.marks) {
    const [x, y, z] = projectPoint(view, mark.at)
    if (z < 0) continue
    const px = fixed(x * r)
    const py = fixed(y * r)
    const arriving = isArriving(mark.time)
    const fade = mark.opacity === undefined || mark.opacity >= 0.99 ? "" : ` opacity="${fixed(mark.opacity, 2)}"`
    marks += `<circle class="dt k${mark.color}${arriving ? " na" : ""}" cx="${px}" cy="${py}" r="${fixed(mark.size)}"${fade}${arriving ? ` style="animation-delay:${seconds(mark.time)}s"` : ""}/>`
    const ring = mark.ring ?? mark.size * 3.2
    if (arriving) rings += `<circle class="np k${mark.color}" cx="${px}" cy="${py}" r="${fixed(ring)}" style="animation-delay:${seconds(mark.time)}s"/>`
    else if (mark.repeat === true) rings += `<circle class="nr k${mark.color}" cx="${px}" cy="${py}" r="${fixed(ring)}" style="animation-delay:${fixed(-(Math.abs(Math.sin(x * 97 + y * 13)) * 4.5), 1)}s"/>`
    if (mark.isHeld === true) rings += `<circle class="ho k${mark.color}" cx="${px}" cy="${py}" r="${fixed(mark.size + 4.5)}"/>`
  }
  let arcs = ""
  for (const arc of input.arcs) {
    const arriving = isArriving(arc.time)
    for (const run of arcRuns(view, arc.from, arc.to, r)) {
      arcs += `<path class="ar k${arc.color}${arriving ? " nd" : ""}"${arriving ? ` pathLength="1" style="animation-delay:${seconds(arc.time)}s,${seconds(arc.time)}s"` : ""} d="${run}"/>`
    }
  }
  const id = kind === "dd" ? "gd" : "gn"
  return (
    `<g class="${kind}" transform="translate(${cx} ${cy})">` +
    `<defs><radialGradient id="${id}"><stop offset=".8" class="tw" stop-opacity="0"/><stop offset="1" class="tw" stop-opacity="${kind === "dd" ? ".35" : ".22"}"/></radialGradient></defs>` +
    `<circle class="se" r="${r}"/><path class="gr" fill="none" stroke-width=".6" opacity=".7" d="${discGrid(view, r)}"/>` +
    `<path class="ld" d="${discLand(view, world.coarse, r)}"/>` +
    (lights === "" ? "" : `<path class="lt" stroke-linecap="round" stroke-width="1.3" opacity=".8" d="${lights}"/>`) +
    `<circle r="${r}" fill="url(#${id})"/>` +
    arcs +
    marks +
    rings +
    `<circle class="lb" fill="none" stroke-width="1.2" r="${r}"/></g>`
  )
}

// A list in a gutter: a title, then rows of a colored dot, words and a note
// (beside the words where both fit, else under them), as many as fit.
export function listCard(card: ListCard, width: number, height: number, top = 0): string {
  let svg = text(0, top + 13, card.title.toUpperCase(), { cls: "ts tm" }) + `<path class="ru" stroke-width="1" d="M0 ${top + 21}H${width}"/>`
  let y = top + 21
  const bottom = height - (card.foot === undefined ? 0 : 34)
  let shown = 0
  for (const row of card.rows) {
    const indent = row.color === undefined ? 0 : 13
    const note = row.note ?? ""
    const rowHeight = note === "" ? 19 : 37
    if (y + rowHeight > bottom) break
    y += 18
    if (row.color !== undefined) svg += `<circle class="kc k${row.color}" cx="4.5" cy="${fixed(y - 4.5)}" r="3.8"/>`
    svg += text(indent, y, fit(row.text, width - indent, 13), { cls: row.isStrong === true ? "tb tx b6" : "tb tx" })
    if (note !== "") svg += text(indent, y + 15, fit(note, width - indent, 12), { cls: "tn tm" })
    y += rowHeight - 18
    shown++
  }
  if (shown === 0 && card.empty !== undefined) {
    for (const line of wrapTo(card.empty, width, 12, 3)) {
      y += 17
      svg += text(0, y, line, { cls: "tn tm" })
    }
  }
  if (card.foot !== undefined) {
    const lines = wrapTo(card.foot, width, 12, 2)
    lines.forEach((line, at) => {
      svg += text(0, height - 4 - (lines.length - 1 - at) * 15, line, { cls: "tn tm" })
    })
  }
  return svg
}

// A head: a title in capitals, then lines, each cut to the width.
function head(title: string, lines: readonly { text: string; cls: string }[], width: number, height: number): string {
  let svg = text(0, 15, fit(title, width, 19.5), { cls: "th tx" })
  let y = 15
  for (const line of lines) {
    const step = line.cls.includes("tq") ? 23 : 16
    if (y + step > height) break
    y += step
    svg += text(0, y, fit(line.text, width, line.cls.includes("tq") ? 18.5 : 12.5), { cls: line.cls })
  }
  return svg
}

const latWords = (lat: number) => `${Math.abs(Math.round(lat))}°${lat >= 0 ? "N" : "S"}`
const lonWords = (lon: number) => `${Math.abs(Math.round(lon))}°${lon >= 0 ? "E" : "W"}`

export function renderGlobe(input: GlobeInput, world: EarthWorld, look: Look): string {
  const sun = subsolar(input.start)
  const day = viewOf(sun)
  const night = viewOf(antipode(sun))
  const statusClass = input.status === "live" ? "ts ac" : "ts tm"
  const leftHead = head(input.title, [{ text: input.statusText, cls: statusClass }, ...input.notes.slice(0, 4).map(each => ({ text: each, cls: "tn tm" }))], LEFT_TOP.vw, HEAD - 4)
  const [first = "", ...rest] = input.callout.lines
  const wrapped = rest.flatMap(line => wrapTo(line, RIGHT_TOP.vw, 12.5, 2)).slice(0, 3)
  const rightHead = head(input.callout.title, [{ text: first, cls: "tq tx" }, ...wrapped.map(each => ({ text: each, cls: "tn tm" }))], RIGHT_TOP.vw, HEAD - 4)
  const caption = (words: string, width: number) => text(width / 2, HEAD + DISC_R * 2 + 15, words, { cls: "tn tm", anchor: "middle" })
  const left =
    leftHead +
    disc("dd", day, world, input, LEFT_TOP.vw / 2, DISC_Y) +
    caption(`DAY · the Sun over ${latWords(sun.lat)} ${lonWords(sun.lon)}`, LEFT_TOP.vw)
  const right = rightHead + disc("dn", night, world, input, RIGHT_TOP.vw / 2, DISC_Y) + caption("NIGHT · the other side", RIGHT_TOP.vw)
  const css = FONTS + palette(look) + MOTION + REDUCED
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${css}</style>` +
    `<rect class="pg" x="-3000" y="-3000" width="9000" height="9000"/>` +
    // each panel held to its gutter's left edge, so a head and the list under it line up
    nested(LEFT_TOP, left, "xMinYMin") +
    nested(RIGHT_TOP, right, "xMinYMin") +
    nested(LEFT_LIST, listCard(input.left, LEFT_LIST.vw, LEFT_LIST.vh), "xMinYMin") +
    nested(RIGHT_LIST, listCard(input.right, RIGHT_LIST.vw, RIGHT_LIST.vh), "xMinYMin") +
    BAND +
    `</svg>`
  )
}

// ---------- the follow map ----------

// Something that moves on the map: from where it is at the drawing's start
// to where it will be at its end, pointing along its course.
export type Mover = {
  id: string
  from: LatLon
  to: LatLon
  course: number
  color: number
  // the hull's length in units, about 10 to 22
  size: number
  // its words beside it when it is near the followed one
  label?: readonly [string, string]
  trail: readonly LatLon[]
  shape: "ship" | "train"
  isFollowed?: boolean
}
export type MapPoint = { at: LatLon; words: string; isMajor: boolean }
export type FollowInput = {
  title: string
  status: EarthStatus
  statusText: string
  notes: readonly string[]
  // the followed one's card in the right gutter
  card: { title: string; lines: readonly string[]; color: number }
  movers: readonly Mover[]
  points: readonly MapPoint[]
  // routes drawn under everything, the followed one's ahead dashed
  routes: readonly { points: readonly LatLon[]; isAhead?: boolean; isMain?: boolean }[]
  left: ListCard
  legend: readonly Row[]
  // where the followed one is at the start and at the end of the drawing
  center: LatLon
  end: LatLon
  kmPerPx: number
  span: number
}
// The followed one sits here, in the right gutter, and the map slides beneath it.
export const FOLLOW_AT = { x: 85.5, y: 60 }

// Words on the map stay inside the right gutter (79% to 92% of the window's
// width), below the followed one's card (to 39% of its height) and above the
// message box (from 86%), all through the drawing's pan. The map is drawn in
// pixels about FOLLOW_AT, so how far a label may reach depends on the window:
// each label is hidden on windows too narrow or too short to hold it there.
const LABEL_WIDTHS = [1000, 1280, 1440, 1600, 1920, 2400, 2560, 3200]
const LABEL_HEIGHTS = [700, 800, 900, 1000, 1080, 1200, 1440]
const LABEL_STYLE =
  LABEL_WIDTHS.map(width => `@media (max-width:${width - 1}px){.lw${width}{display:none}}`).join("") +
  LABEL_HEIGHTS.map(height => `@media (max-height:${height - 1}px){.lh${height}{display:none}}`).join("")
// The classes that hide a label's box (left, top, right, bottom, in pixels
// from the followed one), or undefined where no window holds it.
function labelClass(box: readonly [number, number, number, number]): string | undefined {
  const [left, top, right, bottom] = box
  const width = LABEL_WIDTHS.find(each => right <= each * ((92 - FOLLOW_AT.x) / 100) && -left <= each * ((FOLLOW_AT.x - 79) / 100))
  const height = LABEL_HEIGHTS.find(each => -top <= each * ((FOLLOW_AT.y - 39) / 100) && bottom <= each * ((86 - FOLLOW_AT.y) / 100))
  return width === undefined || height === undefined ? undefined : `lw${width} lh${height}`
}
// A box's reach over a pan that ends `dx`, `dy` from where it starts.
const spanned = (box: readonly [number, number, number, number], dx: number, dy: number): [number, number, number, number] => [
  Math.min(box[0], box[0] + dx),
  Math.min(box[1], box[1] + dy),
  Math.max(box[2], box[2] + dx),
  Math.max(box[3], box[3] + dy),
]
const REACH_PX = 2600

const SHIP = "M0-1 .42-.35 .42.9-.42.9-.42-.35Z"
const TRAIN = "M-.36-1H.36V1H-.36Z"

export function renderFollow(input: FollowInput, world: EarthWorld, look: Look): string {
  const scale = 1 / input.kmPerPx
  const toPx = (point: LatLon): [number, number] => {
    const [east, north] = localKm(input.center, point)
    return [east * scale, -north * scale]
  }
  const reachKm = REACH_PX * input.kmPerPx
  let land = ""
  for (const ring of world.air.land) {
    if (ring.north < input.center.lat - reachKm / 111 || ring.south > input.center.lat + reachKm / 111) continue
    const lonReach = reachKm / (111 * Math.max(0.2, Math.cos(input.center.lat * RAD)))
    if (ring.east < input.center.lon - lonReach || ring.west > input.center.lon + lonReach) continue
    const points: [number, number][] = []
    for (let at = 0; at + 1 < ring.points.length; at += 2) points.push(toPx({ lon: ring.points[at] ?? 0, lat: ring.points[at + 1] ?? 0 }))
    const cut = clipToBox(points, -REACH_PX, -REACH_PX, REACH_PX, REACH_PX)
    if (cut.length < 3) continue
    const thin = simplify([...cut, cut[0] ?? [0, 0]], 0.9)
    if (thin.length < 4) continue
    land += pathOf(thin.slice(0, -1), true)
  }
  // a grid every half degree of latitude and every degree of longitude
  let grid = ""
  for (let lat = Math.floor(input.center.lat - 8); lat <= input.center.lat + 8; lat += 0.5) {
    const [x0, y] = toPx({ lat, lon: input.center.lon - 25 })
    const [x1] = toPx({ lat, lon: input.center.lon + 25 })
    if (Math.abs(y) < REACH_PX) grid += `M${fixed(Math.max(-REACH_PX, x0), 0)} ${fixed(y, 0)}H${fixed(Math.min(REACH_PX, x1), 0)}`
  }
  for (let lon = Math.floor(input.center.lon - 25); lon <= input.center.lon + 25; lon += 1) {
    const [x, y0] = toPx({ lat: input.center.lat + 8, lon })
    const [, y1] = toPx({ lat: input.center.lat - 8, lon })
    if (Math.abs(x) < REACH_PX) grid += `M${fixed(x, 0)} ${fixed(Math.max(-REACH_PX, y0), 0)}V${fixed(Math.min(REACH_PX, y1), 0)}`
  }
  const seconds = Math.max(1, Math.round(input.span / 1000))
  const [panX, panY] = toPx(input.end)
  const isPanning = Math.hypot(panX, panY) > 0.4
  let keyframes = isPanning ? `@keyframes pan{from{transform:translate(0px,0px)}to{transform:translate(${fixed(-panX)}px,${fixed(-panY)}px)}}.pan{animation:pan ${seconds}s linear forwards}` : ""
  let routes = ""
  for (const route of input.routes) {
    const points = route.points.map(toPx).filter(([x, y]) => Math.abs(x) < REACH_PX * 1.5 && Math.abs(y) < REACH_PX * 1.5)
    if (points.length < 2) continue
    routes += `<path class="mr" fill="none" stroke-width="${route.isMain === true ? 2.6 : 1.4}" stroke-linecap="round"${route.isAhead === true ? ` stroke-dasharray="6 7"` : ""} opacity="${route.isMain === true ? 0.85 : 0.35}" d="${pathOf(simplify(points, 0.8), false)}"/>`
  }
  // Words on the map never cover each other or the followed one: each label
  // takes its box where it stands at the start, and one that would overlap a
  // box already taken is left off (the movers' first, then the places').
  const taken: [number, number, number, number][] = [[-24, -24, 24, 24]]
  const isFree = (box: [number, number, number, number]) => !taken.some(other => box[0] < other[2] && other[0] < box[2] && box[1] < other[3] && other[1] < box[3])
  const labelOf = new Map<number, string>()
  input.movers.forEach((mover, index) => {
    if (mover.label === undefined || mover.isFollowed === true) return
    const [x0, y0] = toPx(mover.from)
    const [x1, y1] = toPx(mover.to)
    const width = Math.max(widthOf(mover.label[0], 12.5), widthOf(mover.label[1], 12)) + 8
    const box: [number, number, number, number] = [x0 + 6, y0 - 10, x0 + 12 + width, y0 + 26]
    // the label rides with its mover while the map pans the other way
    const hidden = labelClass(spanned(box, x1 - x0 - panX, y1 - y0 - panY))
    if (hidden === undefined || !isFree(box)) return
    taken.push(box)
    labelOf.set(index, `<g class="${hidden}" transform="translate(10 4)"><rect class="cd" x="-3" y="-13" width="${fixed(width)}" height="34" rx="4"/>${text(1, 1, mover.label[0], { cls: "tl tx" })}${text(1, 16, mover.label[1], { cls: "tn tm" })}</g>`)
  })
  let points = ""
  for (const point of [...input.points].sort((a, b) => Number(b.isMajor) - Number(a.isMajor))) {
    const [x, y] = toPx(point.at)
    if (Math.abs(x) > REACH_PX || Math.abs(y) > REACH_PX) continue
    points += `<circle class="tm" cx="${fixed(x)}" cy="${fixed(y)}" r="${point.isMajor ? 3.4 : 2.2}"/>`
    const box: [number, number, number, number] = [x + 4, y - 10, x + 8 + widthOf(point.words, 12.5), y + 6]
    const hidden = labelClass(spanned(box, -panX, -panY))
    if (point.isMajor && hidden !== undefined && isFree(box)) {
      taken.push(box)
      points += `<g class="${hidden}">${text(x + 6, y + 4, point.words, { cls: "tl tm" })}</g>`
    }
  }
  let trails = ""
  let movers = ""
  input.movers.forEach((mover, index) => {
    const [x0, y0] = toPx(mover.from)
    const [x1, y1] = toPx(mover.to)
    if (Math.abs(x0) > REACH_PX && Math.abs(x1) > REACH_PX) return
    if (mover.trail.length > 1) trails += pathOf([...mover.trail.map(toPx), [x0, y0]], false)
    const moves = Math.hypot(x1 - x0, y1 - y0) > 0.4
    if (moves) keyframes += `@keyframes m${index}{from{transform:translate(${fixed(x0)}px,${fixed(y0)}px)}to{transform:translate(${fixed(x1)}px,${fixed(y1)}px)}}.m${index}{animation:m${index} ${seconds}s linear forwards}`
    const shape = mover.shape === "ship" ? SHIP : TRAIN
    const words = labelOf.get(index) ?? ""
    movers +=
      `<g${moves ? ` class="m${index}"` : ""} transform="translate(${fixed(x0)} ${fixed(y0)})">` +
      (mover.isFollowed === true ? `<circle class="ho kc k${mover.color}" r="${fixed(mover.size * 0.95)}"/>` : "") +
      `<path class="kc k${mover.color}" stroke="none" transform="rotate(${fixed(mover.course, 0)}) scale(${fixed(mover.size / 2, 2)})" d="${shape}"/>${words}</g>`
  })
  const css = FONTS + palette(look) + ".ho{stroke-width:1.6}g .ho.kc{fill:none}" + LABEL_STYLE + keyframes + REDUCED
  const leftHead =
    `<rect class="cd" x="-8" y="-6" width="${LEFT_LIST.vw + 16}" height="${HEAD}" rx="9"/>` +
    head(input.title, [{ text: input.statusText, cls: input.status === "live" ? "ts ac" : "ts tm" }, ...input.notes.slice(0, 4).map(each => ({ text: each, cls: "tn tm" }))], LEFT_TOP.vw, HEAD - 4)
  const legendHeight = 30 + input.legend.length * 19
  const leftBody = HEAD + 10
  const leftList =
    `<rect class="cd" x="-8" y="${leftBody - 6}" width="${LEFT_LIST.vw + 16}" height="${FOLLOW_LEFT.vh - leftBody - legendHeight - 10}" rx="9"/>` +
    `<g transform="translate(0 ${leftBody})">${listCard(input.left, FOLLOW_LEFT.vw, FOLLOW_LEFT.vh - leftBody - legendHeight - 16)}</g>` +
    `<rect class="cd" x="-8" y="${FOLLOW_LEFT.vh - legendHeight - 2}" width="${LEFT_LIST.vw + 16}" height="${legendHeight + 2}" rx="9"/>` +
    `<g transform="translate(0 ${FOLLOW_LEFT.vh - legendHeight + 2})">${listCard({ title: "Key", rows: input.legend }, FOLLOW_LEFT.vw, legendHeight)}</g>`
  const cardLines = input.card.lines.flatMap((line, at) => (at === 0 ? [fit(line, FOLLOW_CARD.vw, 13)] : wrapTo(line, FOLLOW_CARD.vw, 12, 2))).slice(0, 6)
  const cardHeight = 34 + cardLines.length * 17
  const card =
    `<rect class="cd" x="-8" y="-6" width="${FOLLOW_CARD.vw + 16}" height="${cardHeight}" rx="9"/>` +
    `<circle class="kc k${input.card.color}" cx="5" cy="9" r="5"/>` +
    text(15, 15, fit(input.card.title, FOLLOW_CARD.vw - 15, 19.5), { cls: "th tx" }) +
    cardLines.map((line, at) => text(0, 36 + at * 17, line, { cls: at === 0 ? "tb tx" : "tn tm" })).join("")
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${css}</style>` +
    `<rect class="ms" x="-3000" y="-3000" width="9000" height="9000"/>` +
    `<svg x="${FOLLOW_AT.x}%" y="${FOLLOW_AT.y}%" overflow="visible"><g${isPanning ? ` class="pan"` : ""}>` +
    `<path class="mg" fill="none" stroke-width=".8" d="${grid}"/><path class="ml" d="${land}"/>` +
    routes +
    `<path class="mt" fill="none" stroke-width="1.3" stroke-opacity=".55" stroke-linejoin="round" d="${trails}"/>` +
    points +
    movers +
    `</g></svg>` +
    BAND +
    nested(FOLLOW_LEFT, leftHead + leftList) +
    nested(FOLLOW_CARD, card) +
    `</svg>`
  )
}
export const FOLLOW_LEFT: Panel = { x: 11, y: 9, width: 14, height: 77, vw: 200, vh: 640 }
export const FOLLOW_CARD: Panel = { x: 79, y: 9, width: 13, height: 30, vw: 186, vh: 160 }

// Words for a distance.
export const kmWords = (km: number): string => (km < 10 ? `${fixed(km, 1)} km` : `${grouped(km)} km`)
