// The four Air traffic drawings (hooks/air.ts loads what they show). Each is
// quiet scenery across the whole window with its words in the two gutters the
// app's chrome leaves alone (src/AGENT-RULES.md), every gutter panel a nested
// svg whose viewBox draws 12 units as at least 12 px in a 1440 by 900 window.
// Planes move by CSS from where dead reckoning puts them when the drawing is
// made to where it puts them at the next load, and rest at the first moment
// without motion.

import type { FeedContext } from "./feeds"
import { EARTH_KM, KM_PER_NM, airSettingsOf, angleDiff, approachOf, bearingOf, distanceKm, kmOfFeet, localKm, predict, rangeNm, shownFlight, simulatedTower, towerOf, trailOf, travel, whereIs } from "./air"
import type { AirData, AirView, AirWorld, Airport, LatLon, Plane, Ring, Route } from "./air"
import { renderCockpit } from "./air-cockpit"
import { renderSpotter, spotterAirport } from "./air-spotter"

type Look = FeedContext["look"]
type Context = Pick<FeedContext, "look" | "now" | "place" | "settings">

const RAD = Math.PI / 180

// ---------- small helpers ----------

export const fixed = (value: number, places = 1): string => {
  const scale = 10 ** places
  const out = Math.round(value * scale) / scale
  return (Object.is(out, -0) ? 0 : out).toString()
}
export const whole = (value: number): string => fixed(value, 0)
export const escapeText = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
export const grouped = (value: number): string => String(Math.round(Math.abs(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
export const lerp = (a: number, b: number, share: number) => a + (b - a) * share
const pad2 = (value: number) => String(value).padStart(2, "0")
export const utcClock = (ms: number): string => {
  const date = new Date(ms)
  return `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())} UTC`
}
export function duration(minutes: number): string {
  const total = Math.max(0, Math.round(minutes))
  const hours = Math.floor(total / 60)
  return hours === 0 ? `${total} min` : `${hours} h ${pad2(total % 60)} min`
}
// Minutes to go at the speed now, or at a jet's cruise once more than 300 nm
// remain and the plane is still climbing to it.
export function minutesToGo(km: number, speed: number): number | undefined {
  if (speed < 60) return undefined
  const cruise = km / KM_PER_NM > 300 ? Math.max(speed, 460) : speed
  return (km / (cruise * KM_PER_NM)) * 60
}
export const flightLevel = (feet: number) => (feet >= 18000 ? `FL${String(Math.round(feet / 100)).padStart(3, "0")}` : `${grouped(Math.round(feet / 100) * 100)} ft`)
const arrow = (rate: number) => (rate > 300 ? "↑" : rate < -300 ? "↓" : "")

// Words cut to lines of at most `most` characters, at whole words.
export function wrap(text: string, most: number, lines = 2): string[] {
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
    const lastLine = kept[lines - 1] ?? ""
    kept[lines - 1] = lastLine.length >= most ? `${lastLine.slice(0, most - 1)}…` : `${lastLine}…`
    return kept
  }
  return out.map(each => (each.length > most ? `${each.slice(0, most - 1)}…` : each))
}

type TextOptions = { size?: number; cls?: string; anchor?: "start" | "middle" | "end"; weight?: number; fill?: string; spacing?: number }
export function label(x: number, y: number, text: string, options: TextOptions = {}): string {
  const size = options.size ?? 12
  const attributes = [
    `x="${fixed(x)}"`,
    `y="${fixed(y)}"`,
    `font-size="${size}"`,
    ...(options.cls === undefined ? [] : [`class="${options.cls}"`]),
    ...(options.anchor === undefined || options.anchor === "start" ? [] : [`text-anchor="${options.anchor}"`]),
    ...(options.weight === undefined ? [] : [`font-weight="${options.weight}"`]),
    ...(options.fill === undefined ? [] : [`fill="${options.fill}"`]),
    ...(options.spacing === undefined ? [] : [`letter-spacing="${options.spacing}"`]),
  ]
  return `<text ${attributes.join(" ")}>${escapeText(text)}</text>`
}

// A panel in a gutter: its box in percent of the window, and its viewBox.
export type Panel = { x: number; y: number; width: number; height: number; vw: number; vh: number }
export const LEFT_FULL: Panel = { x: 11, y: 9, width: 14, height: 77, vw: 200, vh: 640 }
export const RIGHT_FULL: Panel = { x: 79, y: 9, width: 13, height: 77, vw: 186, vh: 640 }
export const LEFT_TOP: Panel = { x: 11, y: 9, width: 14, height: 35, vw: 200, vh: 290 }
export const LEFT_BOTTOM: Panel = { x: 11, y: 51, width: 14, height: 35, vw: 200, vh: 290 }
export const RIGHT_TOP: Panel = { x: 79, y: 9, width: 13, height: 35, vw: 186, vh: 290 }
export const RIGHT_BOTTOM: Panel = { x: 79, y: 51, width: 13, height: 35, vw: 186, vh: 290 }
export function nested(panel: Panel, body: string, align = "xMidYMin"): string {
  return `<svg x="${panel.x}%" y="${panel.y}%" width="${panel.width}%" height="${panel.height}%" viewBox="0 0 ${panel.vw} ${panel.vh}" preserveAspectRatio="${align} meet">${body}</svg>`
}
// One piece of a gutter's block: its size in the block's units, what it
// draws, and its own viewBox where its units are not 0 0 vw vh.
export type Piece = { vw: number; vh: number; body: string; viewBox?: string; cls?: string }
// A gutter's pieces as one block: stacked top to bottom in one nested svg
// with a shared viewBox, so at any window shape they scale together and
// stay together, held under the title bar, rather than each shrinking in
// its own place and leaving gaps between them in a narrow window.
export function stacked(x: number, width: number, pieces: readonly Piece[], gap = 8): string {
  const wide = Math.max(...pieces.map(piece => piece.vw))
  let y = 0
  const inner = pieces
    .map(piece => {
      const svg = `<svg${piece.cls === undefined ? "" : ` class="${piece.cls}"`} x="${fixed((wide - piece.vw) / 2)}" y="${fixed(y)}" width="${piece.vw}" height="${fixed(piece.vh)}" viewBox="${piece.viewBox ?? `0 0 ${piece.vw} ${fixed(piece.vh)}`}" preserveAspectRatio="xMidYMin meet">${piece.body}</svg>`
      y += piece.vh + gap
      return svg
    })
    .join("")
  return `<svg x="${x}%" y="9%" width="${width}%" height="77%" viewBox="0 0 ${wide} ${fixed(Math.max(1, y - gap))}" preserveAspectRatio="xMidYMin meet">${inner}</svg>`
}

// ICAO type designators people know by name.
const TYPES: Readonly<Record<string, string>> = {
  A319: "Airbus A319", A320: "Airbus A320", A321: "Airbus A321", A19N: "Airbus A319neo", A20N: "Airbus A320neo", A21N: "Airbus A321neo", A332: "Airbus A330-200", A333: "Airbus A330-300", A338: "Airbus A330-800", A339: "Airbus A330-900",
  A343: "Airbus A340-300", A346: "Airbus A340-600", A359: "Airbus A350-900", A35K: "Airbus A350-1000", A388: "Airbus A380", BCS1: "Airbus A220-100", BCS3: "Airbus A220-300",
  B712: "Boeing 717", B734: "Boeing 737-400", B737: "Boeing 737-700", B738: "Boeing 737-800", B739: "Boeing 737-900", B37M: "Boeing 737 MAX 7", B38M: "Boeing 737 MAX 8", B39M: "Boeing 737 MAX 9", B3XM: "Boeing 737 MAX 10",
  B744: "Boeing 747-400", B748: "Boeing 747-8", B752: "Boeing 757-200", B753: "Boeing 757-300", B762: "Boeing 767-200", B763: "Boeing 767-300", B764: "Boeing 767-400", B772: "Boeing 777-200", B77L: "Boeing 777-200LR", B77W: "Boeing 777-300ER", B778: "Boeing 777-8", B779: "Boeing 777-9",
  B788: "Boeing 787-8", B789: "Boeing 787-9", B78X: "Boeing 787-10", E170: "Embraer 170", E75L: "Embraer 175", E75S: "Embraer 175", E190: "Embraer 190", E195: "Embraer 195", E290: "Embraer E190-E2", E295: "Embraer E195-E2",
  CRJ2: "Bombardier CRJ200", CRJ7: "Bombardier CRJ700", CRJ9: "Bombardier CRJ900", DH8D: "Dash 8-400", AT72: "ATR 72", AT76: "ATR 72-600", MD11: "MD-11", C68A: "Cessna Latitude", C680: "Cessna Sovereign", GLF4: "Gulfstream IV", GLF5: "Gulfstream V", GLF6: "Gulfstream G650", GLEX: "Global Express", GALX: "Gulfstream G200", LJ31: "Learjet 31", H25B: "Hawker 800", PC12: "Pilatus PC-12",
}
export const typeName = (code: string): string => TYPES[code] ?? (code === "" ? "type unknown" : code)
const portName = (port: { iata: string; code: string }) => port.iata || port.code

// The words for where the data stands.
export function statusWords(data: AirData, now: number): { mark: string; line: string; note: string } {
  if (data.status === "live") return { mark: "● LIVE", line: `adsb.lol · ${utcClock(data.fetchedAt)}`, note: "" }
  if (data.status === "estimated") return { mark: "◐ ESTIMATED", line: `moved on from ${utcClock(data.plane?.at ?? data.fetchedAt)}`, note: data.note }
  return { mark: "○ SIMULATED", line: `no live data · ${utcClock(now)}`, note: data.note }
}

// Every gutter word sits on a card of the page's color, so it reads over the map.
const card = (panel: Panel, height: number, cls = "cd") => `<rect x="0" y="0" width="${panel.vw}" height="${fixed(height)}" rx="10" class="${cls}"/>`

// The plane seen from above, nose up, about 26 units long.
const PLANE = "M0-13 1.7-9.6 1.9-3.2 12.5 3.2 12.5 5.2 1.9 2.4 1.4 8.4 5 11 5 12.6 0 11.4-5 12.6-5 11-1.4 8.4-1.9 2.4-12.5 5.2-12.5 3.2-1.9-3.2-1.7-9.6Z"

// Under the chat each view has only its plain page, so it needs no soft band to read over.

export const REDUCED = "@media (prefers-reduced-motion: reduce){*{animation:none!important}}"
export const FONTS = "text{font-family:ui-sans-serif,system-ui,-apple-system,Helvetica,Arial,sans-serif}.mo{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}"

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

// Points as path data: M then implicit lines, whole units.
export const pathOf = (points: readonly [number, number][], isClosed: boolean): string => (points.length < 2 ? "" : `M${points.map(([x, y]) => `${whole(x)} ${whole(y)}`).join(" ")}${isClosed ? "Z" : ""}`)

// A ring cut to a box (Sutherland-Hodgman on its four sides), so the map
// keeps only the points a window can show.
export function clipToBox(points: readonly [number, number][], left: number, top: number, right: number, bottom: number): [number, number][] {
  let out: [number, number][] = [...points]
  const sides: [(point: [number, number]) => boolean, (a: [number, number], b: [number, number]) => [number, number]][] = [
    [([x]) => x >= left, (a, b) => [left, a[1] + ((b[1] - a[1]) * (left - a[0])) / (b[0] - a[0])]],
    [([x]) => x <= right, (a, b) => [right, a[1] + ((b[1] - a[1]) * (right - a[0])) / (b[0] - a[0])]],
    [([, y]) => y >= top, (a, b) => [a[0] + ((b[0] - a[0]) * (top - a[1])) / (b[1] - a[1]), top]],
    [([, y]) => y <= bottom, (a, b) => [a[0] + ((b[0] - a[0]) * (bottom - a[1])) / (b[1] - a[1]), bottom]],
  ]
  for (const [isInside, crossing] of sides) {
    if (out.length === 0) break
    const next: [number, number][] = []
    for (let at = 0; at < out.length; at++) {
      const current = out[at] ?? [0, 0]
      const previous = out[(at + out.length - 1) % out.length] ?? [0, 0]
      if (isInside(current)) {
        if (!isInside(previous)) next.push(crossing(previous, current))
        next.push(current)
      } else if (isInside(previous)) next.push(crossing(previous, current))
    }
    out = next
  }
  return out
}

// The palettes of the two maps: a paper chart by day, a night chart by dark.
type MapColors = { page: string; sea: string; land: string; coast: string; grid: string; route: string; ahead: string; plane: string; traffic: string; text: string; muted: string; accent: string; card: string; runway: string; ring: string }
const PAPER: MapColors = { page: "#eef2f4", sea: "#c6dbe8", land: "#f6f0e1", coast: "#87a3b5", grid: "#adc3d1", route: "#c2410c", ahead: "#9a5a3c", plane: "#1e293b", traffic: "#5b6b7c", text: "#1e293b", muted: "#4b5563", accent: "#c2410c", card: "#f8fafc", runway: "#6b7280", ring: "#8aa0b0" }
const NIGHT: MapColors = { page: "#09121c", sea: "#08121c", land: "#1b2a3a", coast: "#3d5c79", grid: "#17293a", route: "#f59e0b", ahead: "#d8a35a", plane: "#f8fafc", traffic: "#8fa6bd", text: "#e5edf5", muted: "#a3b3c4", accent: "#f59e0b", card: "#0d1824", runway: "#7d8a99", ring: "#3c5a78" }
function mapRules(colors: MapColors): string {
  return (
    `.pg{fill:${colors.page}}.se{fill:${colors.sea}}.ld{fill:${colors.land}}.cs{stroke:${colors.coast};stroke-width:1.1;stroke-linejoin:round}.ln{fill:none}.gr{fill:none;stroke:${colors.grid};stroke-width:.8}` +
    `.rt{fill:none;stroke:${colors.route};stroke-width:3;stroke-linecap:round}.ra{fill:none;stroke:${colors.ahead};stroke-width:2;stroke-dasharray:7 7;stroke-linecap:round}` +
    `.pl{fill:${colors.plane}}.ph{fill:none;stroke:${colors.page};stroke-width:3.5;stroke-linejoin:round}.tf{fill:${colors.traffic}}.tl{fill:none;stroke:${colors.traffic};stroke-width:1.2;stroke-opacity:.55}` +
    `.tx{fill:${colors.text}}.tm{fill:${colors.muted}}.ac{fill:${colors.accent}}.cd{fill:${colors.card};fill-opacity:.88}.ap{fill:${colors.page};stroke:${colors.route};stroke-width:3}` +
    `.hl{stroke:${colors.page};stroke-width:3px;stroke-linejoin:round;paint-order:stroke}.rw{stroke:${colors.runway};stroke-linecap:butt}.rg{fill:none;stroke:${colors.ring};stroke-width:1.2}.rd{fill:none;stroke:${colors.ring};stroke-width:1;stroke-dasharray:4 6}.bs{stop-color:${colors.page}}.pb{fill:${colors.grid}}.pf{fill:${colors.route}}`
  )
}
function mapStyle(look: Look): string {
  return look === "dark" ? mapRules(NIGHT) : look === "light" ? mapRules(PAPER) : `${mapRules(PAPER)}@media (prefers-color-scheme: dark){${mapRules(NIGHT)}}`
}

// How long a drawing animates: from now until a little after the next load.
export function spanOf(data: AirData, now: number): number {
  return clamp(data.fetchedAt + data.nextMs + 90_000 - now, 30_000, 45 * 60_000)
}

// ---------- the flight path: an oblique map of the whole route ----------

type Vec = [number, number, number]
const vecOf = (point: LatLon): Vec => [Math.cos(point.lat * RAD) * Math.cos(point.lon * RAD), Math.cos(point.lat * RAD) * Math.sin(point.lon * RAD), Math.sin(point.lat * RAD)]
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const unit = (a: Vec): Vec => {
  const length = Math.hypot(a[0], a[1], a[2]) || 1
  return [a[0] / length, a[1] / length, a[2] / length]
}

// A land ring held to the cap of the globe within `radius` (radians) of a
// centre: every point farther out is moved in along its own great circle to
// the cap's edge, so what lies beyond folds flat onto that circle, in the
// right order, and a continent's far side never reaches a map that shows a
// few hundred km. (Cutting the ring there instead would join its exits by
// chords straight across the map.) A cap under 80 degrees keeps the route
// map's projection from folding near its poles.
function ringInCap(ring: Ring, center: Vec, radius: number): LatLon[] {
  const reach = Math.min(radius, 80 * RAD)
  const limit = Math.cos(reach)
  const out: LatLon[] = []
  for (let at = 0; at + 1 < ring.points.length; at += 2) {
    const point = { lon: ring.points[at] ?? 0, lat: ring.points[at + 1] ?? 0 }
    const p = vecOf(point)
    const along = dot(p, center)
    if (along >= limit) {
      out.push(point)
      continue
    }
    const side = unit([p[0] - along * center[0], p[1] - along * center[1], p[2] - along * center[2]])
    const [x, y, z] = [limit * center[0] + Math.sin(reach) * side[0], limit * center[1] + Math.sin(reach) * side[1], limit * center[2] + Math.sin(reach) * side[2]]
    out.push({ lat: Math.asin(clamp(z, -1, 1)) / RAD, lon: Math.atan2(y, x) / RAD })
  }
  return out
}

// The route laid straight: its great circle is the map's equator, the
// origin and the destination `span` units apart. Across, a route flown west
// is turned half round, so north stays roughly up (routePoint); down the
// right gutter, the origin is at the top and what lies left of the route,
// flying, is on the right (routeDown).
export type RouteFrame = { m: Vec; e: Vec; n: Vec; flip: 1 | -1; scale: number; half: number }
export const ROUTE_SPAN = 1080
export function routeFrame(origin: LatLon, destination: LatLon, span = ROUTE_SPAN): RouteFrame {
  const o = vecOf(origin)
  const d = vecOf(destination)
  let n = cross(o, d)
  if (Math.hypot(...n) < 1e-6) n = cross(o, [0, 0, 1])
  n = unit(n)
  const m = unit([o[0] + d[0], o[1] + d[1], o[2] + d[2]])
  const e = cross(n, m)
  const half = Math.max(40, (Math.acos(clamp(dot(o, d), -1, 1)) / 2) * EARTH_KM)
  return { m, e, n, flip: n[2] < 0 ? -1 : 1, scale: span / 2 / half, half }
}
export function routePoint(frame: RouteFrame, point: LatLon): [number, number, number] {
  const p = vecOf(point)
  const x = Math.atan2(dot(p, frame.e), dot(p, frame.m))
  const y = Math.asin(clamp(dot(p, frame.n), -1, 1))
  // the third number is the angle from the route's middle, to drop the far side
  return [frame.flip * x * EARTH_KM * frame.scale, -frame.flip * y * EARTH_KM * frame.scale, x]
}
export function routeDown(frame: RouteFrame, point: LatLon): [number, number, number] {
  const p = vecOf(point)
  const along = Math.atan2(dot(p, frame.e), dot(p, frame.m))
  const across = Math.asin(clamp(dot(p, frame.n), -1, 1))
  return [across * EARTH_KM * frame.scale, along * EARTH_KM * frame.scale, along]
}

// Land in the frame: rings near enough to show, cut to what a window of any
// shape shows (`box`), simplified to about a pixel. The land's own edge is
// the coast; a ring that touches Natural Earth's seams at 180 degrees is
// filled without an edge, and its coast drawn apart with the seams left out.
type Box = readonly [number, number, number, number]
function frameLand(air: AirWorld, project: (point: LatLon) => [number, number, number] | undefined, isNear: (ring: Ring) => boolean, tolerance: number, box: Box, cap: { center: Vec; radius: number }): { land: string; plain: string; coast: string } {
  let land = ""
  let plain = ""
  let coast = ""
  const [left, top, right, bottom] = box
  for (const ring of air.land) {
    if (!isNear(ring)) continue
    const points: [number, number][] = []
    const seam: boolean[] = []
    let isBroken = false
    for (const { lat, lon } of ringInCap(ring, cap.center, cap.radius)) {
      const spot = project({ lat, lon })
      if (spot === undefined) {
        isBroken = true
        break
      }
      points.push([spot[0], spot[1]])
      seam.push(Math.abs(lon) > 179.98 || lat < -89.9)
    }
    if (isBroken || points.length < 3) continue
    const hasSeam = seam.some(Boolean)
    const cut = clipToBox(points, left, top, right, bottom)
    if (cut.length < 3) continue
    const thin = simplify([...cut, cut[0] ?? [0, 0]], tolerance)
    if (thin.length < 4) continue
    if (!hasSeam) {
      land += pathOf(thin.slice(0, -1), true)
      continue
    }
    plain += pathOf(thin.slice(0, -1), true)
    let run: [number, number][] = []
    const isIn = ([x, y]: [number, number]) => x >= left && x <= right && y >= top && y <= bottom
    for (let at = 0; at < points.length; at++) {
      const next = (at + 1) % points.length
      const point = points[at] ?? [0, 0]
      if (run.length === 0 && isIn(point)) run.push(point)
      if ((seam[at] === true && seam[next] === true) || !isIn(points[next] ?? point)) {
        if (run.length > 1) coast += pathOf(simplify(run, tolerance), false)
        run = []
      } else if (run.length > 0) run.push(points[next] ?? point)
    }
    if (run.length > 1) coast += pathOf(simplify(run, tolerance), false)
  }
  return { land, plain, coast }
}

// Parallels and meridians every few degrees, in the frame.
function frameGrid(project: (point: LatLon) => [number, number, number] | undefined, stepDegrees: number, isShown: (x: number, y: number) => boolean): string {
  let out = ""
  const line = (points: LatLon[]) => {
    let run: [number, number][] = []
    let lastX: number | undefined
    for (const point of points) {
      const spot = project(point)
      const isBreak = spot === undefined || !isShown(spot[0], spot[1]) || (lastX !== undefined && Math.abs(spot[2] - lastX) > 1)
      if (isBreak) {
        if (run.length > 1) out += pathOf(simplify(run, 1), false)
        run = []
      }
      if (spot !== undefined && isShown(spot[0], spot[1])) run.push([spot[0], spot[1]])
      lastX = spot?.[2]
    }
    if (run.length > 1) out += pathOf(simplify(run, 1), false)
  }
  const sample = Math.max(0.5, stepDegrees / 4)
  for (let lat = -80; lat <= 80; lat += stepDegrees) {
    const points: LatLon[] = []
    for (let lon = -180; lon <= 180; lon += sample) points.push({ lat, lon })
    line(points)
  }
  for (let lon = -180; lon < 180; lon += stepDegrees) {
    const points: LatLon[] = []
    for (let lat = -85; lat <= 85; lat += sample) points.push({ lat, lon })
    line(points)
  }
  return out
}

// A route for a plane whose route is not known: its track, 600 km behind and ahead.
function guessedRoute(plane: Plane): Route {
  const back = travel(plane, plane.track + 180, 600)
  const ahead = travel(plane, plane.track, 600)
  const port = (point: LatLon) => ({ code: "?", iata: "?", name: "route not known", city: "", lat: point.lat, lon: point.lon, elevation: 0 })
  return { callsign: plane.callsign, airline: "", origin: port(back), destination: port(ahead) }
}

// The words above the route on the left: who is flying and how.
function flightCard(data: AirData, plane: Plane, route: Route | undefined, now: number, panel: Panel): Piece {
  const status = statusWords(data, now)
  const fix = predict(plane, now)
  const lines: string[] = []
  let y = 22
  lines.push(label(14, y, status.mark, { size: 12, cls: "ac", weight: 600, spacing: 1 }))
  // the status line beside the mark where both fit, else under it
  const line = status.line.replace(/^adsb\.lol · /, "")
  if (status.mark.length * 8.4 + line.length * 6.4 + 12 > panel.vw - 28) {
    y += 17
    lines.push(label(14, y, line, { size: 12, cls: "tm" }))
  } else lines.push(label(panel.vw - 14, y, line, { size: 12, cls: "tm", anchor: "end" }))
  y += 36
  lines.push(label(14, y, plane.callsign || plane.registration || plane.hex.toUpperCase(), { size: 30, cls: "tx", weight: 700 }))
  y += 22
  for (const words of wrap(route?.airline || (data.status === "simulated" ? "Simulated flight" : "airline not known"), 26, 1)) lines.push(label(14, y, words, { size: 14, cls: "tx" }))
  y += 18
  lines.push(label(14, y, `${typeName(plane.type)}${plane.registration !== "" && plane.registration !== "SIM" ? ` · ${plane.registration}` : ""}`, { size: 12, cls: "tm" }))
  y += 30
  const rows: [string, string][] = [
    ["ALTITUDE", fix.isGround ? "on the ground" : `${grouped(Math.round(fix.altitude / 25) * 25)} ft ${arrow(plane.rate)}`.trim()],
    ["GROUND SPEED", `${grouped(fix.speed)} kt`],
    ["HEADING", `${String(Math.round(fix.track) % 360).padStart(3, "0")}°`],
  ]
  for (const [name, value] of rows) {
    lines.push(label(14, y, name, { size: 12, cls: "tm", spacing: 0.8 }))
    lines.push(label(panel.vw - 14, y, value, { size: 15, cls: "tx", anchor: "end", weight: 600 }))
    y += 26
  }
  if (Math.abs(plane.rate) > 300 && !fix.isGround) {
    lines.push(label(14, y, `${plane.rate > 0 ? "climbing" : "descending"} ${grouped(plane.rate)} ft/min`, { size: 12, cls: "tm" }))
    y += 20
  }
  for (const words of wrap(status.note, 28, 2)) {
    lines.push(label(14, y, words, { size: 12, cls: "tm" }))
    y += 17
  }
  return { vw: panel.vw, vh: y + 4, body: card(panel, y + 4) + lines.join("") }
}

// The two airports in the left gutter's last card: where from and where to,
// their full names, and where the words come from.
function portsCard(route: Route, credit: string, panel: Panel): Piece {
  const lines: string[] = []
  let y = 22
  for (const [role, port] of [
    ["FROM", route.origin],
    ["TO", route.destination],
  ] as const) {
    lines.push(label(14, y, role, { size: 12, cls: "tm", spacing: 1.2 }))
    lines.push(label(panel.vw - 14, y, portName(port), { size: 15, cls: "tx", anchor: "end", weight: 700 }))
    y += 18
    for (const words of wrap(port.city === "" ? port.name : `${port.name}, ${port.city}`, 28, 2)) {
      lines.push(label(14, y, words, { size: 12, cls: "tx" }))
      y += 16
    }
    y += 12
  }
  lines.push(label(14, y, credit, { size: 12, cls: "tm" }))
  return { vw: panel.vw, vh: y + 10, body: card(panel, y + 10) + lines.join("") }
}

// How long is left: time and distance to go, the arrival time and a bar.
function timeCard(plane: Plane, route: Route, isGuessed: boolean, now: number, panel: Panel): Piece {
  const fix = predict(plane, now)
  const toGo = distanceKm(fix, route.destination)
  const flown = distanceKm(route.origin, fix)
  const share = clamp(flown / Math.max(1, flown + toGo), 0, 1)
  const minutes = minutesToGo(toGo, fix.speed)
  const lines: string[] = []
  let y = 22
  lines.push(label(14, y, isGuessed ? "ON ITS TRACK" : "TIME TO GO", { size: 12, cls: "tm", spacing: 1 }))
  y += 32
  lines.push(label(14, y, isGuessed ? `${String(Math.round(fix.track)).padStart(3, "0")}°` : minutes === undefined ? "—" : duration(minutes), { size: 26, cls: "tx", weight: 700 }))
  y += 24
  if (!isGuessed) {
    if (minutes !== undefined) lines.push(label(14, y, `arrives about ${utcClock(now + minutes * 60_000)}`, { size: 13, cls: "tx" }))
    y += 20
    lines.push(label(14, y, `${grouped(toGo / KM_PER_NM)} nm to go`, { size: 13, cls: "tx" }))
    lines.push(label(panel.vw - 14, y, `${grouped(flown / KM_PER_NM)} nm flown`, { size: 12, cls: "tm", anchor: "end" }))
    y += 14
    lines.push(`<rect x="14" y="${y}" width="${panel.vw - 28}" height="6" rx="3" class="pb"/><rect x="14" y="${y}" width="${fixed((panel.vw - 28) * share)}" height="6" rx="3" class="pf"/>`)
    y += 24
    lines.push(label(14, y, `${Math.round(share * 100)}% of the way`, { size: 12, cls: "tm" }))
    y += 10
  } else {
    lines.push(label(14, y, "no route found for this callsign", { size: 12, cls: "tm" }))
    y += 8
  }
  return { vw: panel.vw, vh: y + 12, body: card(panel, y + 12) + lines.join("") }
}

// The left gutter's three cards, one under the other: the flight, the time
// to go and the two airports. The route's own map runs down the right gutter.
// Each panel's height in units is no more than its share of a 900 px tall
// window, so 12 units read as 12 px in a 1440 by 900 window.
const PATH_TIME: Panel = { x: 11, y: 45, width: 14, height: 18, vw: 200, vh: 160 }
const PATH_PORTS: Panel = { x: 11, y: 64, width: 14, height: 22, vw: 200, vh: 190 }
// The map down the right gutter, in its own units, 186 across so 12 units read
// as 12 px in a 1440 by 900 window: the origin ROUTE_RUN units above the
// destination, each named at its end.
const ROUTE_MAP: Panel = { x: 79, y: 9, width: 13, height: 77, vw: 186, vh: 500 }
const ROUTE_RUN = 330

export function renderPath(data: AirData, air: AirWorld, context: Context): string {
  const { now, look } = context
  const shown = shownFlight(data, air, context.place, now)
  const plane = shown.plane
  if (plane === undefined) return emptyMap(look, "No flight to show near here.")
  const isGuessed = shown.route === undefined
  const route = shown.route ?? guessedRoute(plane)
  const frame = routeFrame(route.origin, route.destination, ROUTE_RUN)
  const halfWide = ROUTE_MAP.vw / 2
  const halfTall = ROUTE_MAP.vh / 2
  const project = (point: LatLon): [number, number, number] | undefined => {
    const spot = routeDown(frame, point)
    return Math.abs(spot[2]) > 2.9 ? undefined : spot
  }
  // what the map's panel shows, with a little over
  const isShown = (x: number, y: number) => Math.abs(x) < halfWide + 20 && Math.abs(y) < halfTall + 20
  const radius = Math.min(Math.PI, Math.hypot(halfWide + 20, halfTall + 20) / frame.scale / EARTH_KM)
  const middle = { lat: Math.asin(frame.m[2]) / RAD, lon: Math.atan2(frame.m[1], frame.m[0]) / RAD }
  const isNear = (ring: Ring) => {
    const center = { lat: (ring.south + ring.north) / 2, lon: (ring.west + ring.east) / 2 }
    const size = distanceKm(center, { lat: ring.north, lon: ring.east }) / EARTH_KM
    return distanceKm(middle, center) / EARTH_KM < radius + size
  }
  // coarser for a route whose panel holds a great deal of coast, to stay well inside the app's size limit
  const cap = { center: frame.m, radius: radius + 0.05 }
  const box: Box = [-halfWide - 12, -halfTall - 12, halfWide + 12, halfTall + 12]
  let shapes = frameLand(air, project, isNear, 0.7, box, cap)
  for (const tolerance of [1.3, 2.2]) {
    if (shapes.land.length + shapes.plain.length + shapes.coast.length < 50000) break
    shapes = frameLand(air, project, isNear, tolerance, box, cap)
  }
  const { land, plain, coast } = shapes
  const span = ROUTE_MAP.vh / frame.scale / 111.2
  const step = [1, 2, 5, 10, 15, 30].find(each => span / each <= 8) ?? 30
  const grid = frameGrid(project, step, isShown)

  // the plane now and at the next load, and the flown part of the route
  const seconds = spanOf(data, now) / 1000
  const at = (ms: number) => routeDown(frame, predict(plane, ms))
  const start = at(now)
  const end = at(now + seconds * 1000)
  const ahead = at(now + 120_000)
  const angle = (from: readonly number[], to: readonly number[]) => (Math.hypot((to[0] ?? 0) - (from[0] ?? 0), (to[1] ?? 0) - (from[1] ?? 0)) < 0.2 ? 180 : Math.atan2((to[1] ?? 0) - (from[1] ?? 0), (to[0] ?? 0) - (from[0] ?? 0)) / RAD + 90)
  const turn = angle(start, ahead)
  // the turn at the end taken the short way round from the turn at the start
  const endTurn = turn + angleDiff(angle(end, at(now + seconds * 1000 + 120_000)), turn)
  const origin = routeDown(frame, route.origin)
  const destination = routeDown(frame, route.destination)
  const trail = shown.trail.filter(([, , ms]) => ms < now).map(([lat, lon]) => routeDown(frame, { lat, lon }))
  const flownPoints: [number, number][] = [[origin[0], origin[1]], ...trail.map(([x, y]): [number, number] => [x, y]), [start[0], start[1]]]
  const flown = `M${flownPoints.map(([x, y]) => `${fixed(x)} ${fixed(y)}`).join(" ")}`
  const motion = Math.hypot(end[0] - start[0], end[1] - start[1]) > 0.2
  // which way north is on the map, where the plane is
  const north = routeDown(frame, { lat: Math.min(89.9, plane.lat + 0.5), lon: plane.lon })
  const northTurn = Math.atan2(north[1] - start[1], north[0] - start[0]) / RAD + 90

  const css =
    FONTS +
    mapStyle(look) +
    (motion
      ? `@keyframes fp{from{transform:translate(${fixed(start[0])}px,${fixed(start[1])}px) rotate(${fixed(turn)}deg)}to{transform:translate(${fixed(end[0])}px,${fixed(end[1])}px) rotate(${fixed(endTurn)}deg)}}` +
        `.fp{animation:fp ${whole(seconds)}s linear forwards}@keyframes fg{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}.fg{animation:fg ${whole(seconds)}s linear forwards}`
      : "") +
    `.mf{fill:none;stroke-width:1.5}` +
    REDUCED
  // each airport's code and city at its end of the route, on a card
  const portTag = (port: Route["origin"], role: string, y: number, isAbove: boolean) => {
    const tall = port.city === "" ? 42 : 56
    const top = isAbove ? y - 12 - tall : y + 12
    return (
      `<rect x="-62" y="${fixed(top)}" width="124" height="${tall}" rx="8" class="cd"/>` +
      label(0, top + 15, role, { size: 12, cls: "tm", anchor: "middle", spacing: 1.2 }) +
      label(0, top + 37, portName(port), { size: 22, cls: "tx", anchor: "middle", weight: 700 }) +
      (port.city === "" ? "" : label(0, top + 51, port.city.slice(0, 16), { size: 12, cls: "tx", anchor: "middle" }))
    )
  }
  const panel = `x="${-halfWide + 1}" y="${-halfTall + 1}" width="${ROUTE_MAP.vw - 2}" height="${ROUTE_MAP.vh - 2}" rx="10"`
  const map =
    `<svg x="${ROUTE_MAP.x}%" y="${ROUTE_MAP.y}%" width="${ROUTE_MAP.width}%" height="${ROUTE_MAP.height}%" viewBox="${-halfWide} ${-halfTall} ${ROUTE_MAP.vw} ${ROUTE_MAP.vh}" preserveAspectRatio="xMidYMin meet">` +
    `<clipPath id="rm"><rect ${panel}/></clipPath><g clip-path="url(#rm)">` +
    `<rect x="-3000" y="-3000" width="7000" height="7000" class="se"/>` +
    `<path class="gr" d="${grid}"/><path class="ld cs" d="${land}"/><path class="ld" d="${plain}"/><path class="cs ln" d="${coast}"/>` +
    `<path class="ra" d="M${fixed(start[0])} ${fixed(start[1])} ${fixed(destination[0])} ${fixed(destination[1])}"/>` +
    `<path class="rt" d="${flown}"/>` +
    (motion ? `<path class="rt fg" pathLength="1" stroke-dasharray="1 1" stroke-dashoffset="1" d="M${fixed(start[0])} ${fixed(start[1])} ${fixed(end[0])} ${fixed(end[1])}"/>` : "") +
    `<circle cx="${fixed(origin[0])}" cy="${fixed(origin[1])}" r="6" class="ap"/><circle cx="${fixed(destination[0])}" cy="${fixed(destination[1])}" r="6" class="ap"/>` +
    `<g class="${motion ? "fp" : ""}" transform="translate(${fixed(start[0])} ${fixed(start[1])}) rotate(${fixed(turn)})"><path class="ph" d="${PLANE}"/><path class="pl" d="${PLANE}"/></g>` +
    `</g>` +
    (isGuessed ? "" : portTag(route.origin, "FROM", origin[1], true) + portTag(route.destination, "TO", destination[1], false)) +
    `<g transform="translate(${fixed(halfWide - 20)} ${fixed(-halfTall + 24)})"><circle r="13" class="cd"/><path d="M0-9L4 3L0 1L-4 3Z" class="ac" transform="rotate(${fixed(northTurn)})"/></g>` +
    label(halfWide - 20, -halfTall + 54, "N", { size: 12, cls: "tm", anchor: "middle" }) +
    `<rect ${panel} class="rg mf"/></svg>`
  const credit = data.status === "simulated" ? "simulated flight" : "adsb.lol (ODbL) · adsbdb"
  // the three cards one under the other in the left gutter, as one block
  const panels = stacked(11, 14, [flightCard(data, plane, shown.route, now, LEFT_TOP), timeCard(plane, route, isGuessed, now, PATH_TIME), ...(isGuessed ? [] : [portsCard(route, credit, PATH_PORTS)])], 12)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${css}</style><rect width="100%" height="100%" class="pg"/>${map}${panels}</svg>`
}

export function emptyMap(look: Look, words: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${FONTS}${mapStyle(look)}</style><rect width="100%" height="100%" class="se"/>${nested(LEFT_TOP, card(LEFT_TOP, 60) + label(14, 36, words, { size: 13, cls: "tx" }))}</svg>`
}

// ---------- follow on the map: track up, panning with the plane ----------

// The followed plane sits in the right gutter, nose up; the map turns so its
// track points up and slides down beneath it. Units are screen pixels from
// the plane.
// The follow map is framed in the right gutter like the area's, in its own
// units, 186 across so 12 units read as 12 px in a 1440 by 900 window: the
// followed plane at its middle, its range ring FOLLOW_RING units round it.
// A label stays inside the frame at both ends of its plane's move: no
// further than LABEL_REACH from the middle across, between LABEL_TOP and
// LABEL_BOTTOM down.
const FOLLOW: Panel = { x: 79, y: 9, width: 13, height: 77, vw: 186, vh: 500 }
export const FOLLOW_RING = 76
export const LABEL_REACH = 62
export const LABEL_TOP = -140
export const LABEL_BOTTOM = 105
// at most this many of the planes round it carry their words
const FOLLOW_LABELS = 6

// The traffic the map shows round the followed plane, nearest first: within
// a quarter past its range ring, the ground left out above the lowest range.
// The left gutter lists the first NEARBY_LISTED of them.
export const NEARBY_LISTED = 9
export function trafficNear(plane: Plane, traffic: readonly Plane[], now: number): { plane: Plane; km: number; altitude: number }[] {
  const start = predict(plane, now)
  const range = rangeNm(start.altitude)
  const near: { plane: Plane; km: number; altitude: number }[] = []
  for (const other of traffic) {
    if (other.hex === plane.hex || (other.isGround && range > 20)) continue
    const fix = predict(other, now)
    const km = Math.hypot(...localKm(start, fix))
    if (km > range * KM_PER_NM * 1.25) continue
    near.push({ plane: other, km, altitude: fix.altitude })
  }
  return near.sort((a, b) => a.km - b.km)
}

export function renderFollow(data: AirData, air: AirWorld, context: Context): string {
  const { now, look } = context
  const shown = shownFlight(data, air, context.place, now)
  const plane = shown.plane
  if (plane === undefined) return emptyMap(look, "No flight to show near here.")
  const seconds = spanOf(data, now) / 1000
  const start = predict(plane, now)
  const end = predict(plane, now + seconds * 1000)
  const range = rangeNm(start.altitude)
  const scale = FOLLOW_RING / (range * KM_PER_NM)
  const track = start.track
  // the world, north up, in px from the plane now
  const world = (point: LatLon): [number, number] => {
    const [east, north] = localKm(start, point)
    return [east * scale, -north * scale]
  }
  // the screen, track up: the world turned by the track
  const turn = (x: number, y: number): [number, number] => {
    const cos = Math.cos(-track * RAD)
    const sin = Math.sin(-track * RAD)
    return [x * cos - y * sin, x * sin + y * cos]
  }
  const reach = 260 / scale
  const isNear = (ring: Ring) => {
    const center = { lat: (ring.south + ring.north) / 2, lon: (ring.west + ring.east) / 2 }
    return distanceKm(start, center) - distanceKm(center, { lat: ring.north, lon: ring.east }) < reach
  }
  // land cut to a square that covers the frame at any turn of the map
  let land = ""
  const reachPx = 200
  for (const ring of air.land) {
    if (!isNear(ring)) continue
    const points = ringInCap(ring, vecOf(start), (reach * 1.5) / EARTH_KM).map(point => world(point))
    const cut = clipToBox(points, -reachPx, -reachPx, reachPx, reachPx)
    if (cut.length < 3) continue
    const thin = simplify([...cut, cut[0] ?? [0, 0]], 1)
    if (thin.length < 4) continue
    land += pathOf(thin.slice(0, -1), true)
  }
  // runways of the airports in reach, to scale
  let runways = ""
  const airports: { airport: Airport; x: number; y: number }[] = []
  for (const airport of air.airports) {
    if (Math.abs(airport.lat - start.lat) > 6 || distanceKm(start, airport) > reach * 0.7) continue
    const [x, y] = world(airport)
    airports.push({ airport, x, y })
    for (const runway of airport.runways) {
      const [ax, ay] = world(runway.a)
      const [bx, by] = world(runway.b)
      runways += `<line x1="${fixed(ax)}" y1="${fixed(ay)}" x2="${fixed(bx)}" y2="${fixed(by)}" stroke-width="${fixed(Math.max(1.6, (runway.width / 3280.84) * scale))}"/>`
    }
  }
  // the world slides so the plane stays put
  const [moveX, moveY] = world(end)
  const isMoving = Math.hypot(moveX, moveY) > 0.5
  const trail = shown.trail.filter(([, , ms]) => ms < now).map(([lat, lon]) => world({ lat, lon }))
  const trailPath = trail.length === 0 ? "" : `M${[...trail, [0, 0] as [number, number]].map(([x, y]) => `${fixed(x)} ${fixed(y)}`).join(" ")}`

  // the traffic, in screen px: each plane's place from the followed one, turned
  const relative = (other: Plane, ms: number, self: LatLon): [number, number, number] => {
    const fix = predict(other, ms)
    const [east, north] = localKm(self, fix)
    const [x, y] = turn(east * scale, -north * scale)
    return [x, y, fix.altitude]
  }
  type Shown = { plane: Plane; from: [number, number, number]; to: [number, number, number]; km: number }
  const others: Shown[] = trafficNear(plane, shown.traffic, now).map(({ plane: other, km }) => ({ plane: other, from: relative(other, now, start), to: relative(other, now + seconds * 1000, end), km }))
  const drawn = others.slice(0, 60)
  let keyframes = ""
  let traffic = ""
  let tags = ""
  let trails = ""
  // the labels' boxes so far, at both ends of their moves, and the followed plane's own block
  const taken: [number, number, number, number][] = [[-60, -16, 60, 60]]
  const labelBox = ([x, y]: readonly number[]): [number, number, number, number] => [(x ?? 0) - 32, (y ?? 0) + 10, (x ?? 0) + 32, (y ?? 0) + 40]
  const isClear = (box: [number, number, number, number]) => taken.every(([left, top, right, bottom]) => box[2] < left || box[0] > right || box[3] < top || box[1] > bottom)
  drawn.forEach((each, index) => {
    const rotation = angleDiff(predict(each.plane, now).track, track)
    const moves = Math.hypot(each.to[0] - each.from[0], each.to[1] - each.from[1]) > 0.5
    if (moves) keyframes += `@keyframes t${index}{from{transform:translate(${fixed(each.from[0])}px,${fixed(each.from[1])}px)}to{transform:translate(${fixed(each.to[0])}px,${fixed(each.to[1])}px)}}.t${index}{animation:t${index} ${whole(seconds)}s linear forwards}`
    // the nearest few carry their words, each inside the frame and clear of the others
    const boxes = [labelBox(each.from), labelBox(each.to)]
    const isLabelled =
      taken.length <= FOLLOW_LABELS && [each.from, each.to].every(([x, y]) => Math.abs(x) <= LABEL_REACH && y >= LABEL_TOP && y <= LABEL_BOTTOM) && boxes.every(isClear)
    if (isLabelled) taken.push(...boxes)
    const rate = arrow(each.plane.rate)
    const words = isLabelled
      ? label(0, 22, each.plane.callsign || each.plane.hex.toUpperCase(), { size: 12, cls: "tx hl", anchor: "middle", weight: 600 }) +
        label(0, 36, `${each.plane.isGround ? "GND" : flightLevel(each.from[2])} ${rate}`.trim(), { size: 12, cls: "tm hl", anchor: "middle" })
      : ""
    traffic += `<g${moves ? ` class="t${index}"` : ""} transform="translate(${fixed(each.from[0])} ${fixed(each.from[1])})"><path class="tf" transform="rotate(${fixed(rotation)}) scale(.48)" d="${PLANE}"/></g>`
    // the words ride in a group of their own, on the same move, drawn over every plane
    if (words !== "") tags += `<g${moves ? ` class="t${index}"` : ""} transform="translate(${fixed(each.from[0])} ${fixed(each.from[1])})">${words}</g>`
    const history = trailOfPlane(each.plane, now)
    if (history.length > 1) trails += pathOf(history.map(point => world(point)), false)
  })
  // the airports' codes, upright, where they stay in the gutter while the map slides
  let codes = ""
  airports.forEach((each, index) => {
    const [x0, y0] = turn(each.x, each.y)
    const [x1, y1] = turn(each.x - moveX, each.y - moveY)
    if (![[x0, y0], [x1, y1]].every(([x, y]) => Math.abs(x ?? 0) <= LABEL_REACH && (y ?? 0) >= LABEL_TOP && (y ?? 0) <= LABEL_BOTTOM)) return
    const box: [number, number, number, number] = [Math.min(x0, x1) - 16, Math.min(y0, y1) + 6, Math.max(x0, x1) + 16, Math.max(y0, y1) + 22]
    if (!isClear(box)) return
    taken.push(box)
    if (isMoving) keyframes += `@keyframes c${index}{from{transform:translate(${fixed(x0)}px,${fixed(y0)}px)}to{transform:translate(${fixed(x1)}px,${fixed(y1)}px)}}.c${index}{animation:c${index} ${whole(seconds)}s linear forwards}`
    codes += `<g${isMoving ? ` class="c${index}"` : ""} transform="translate(${fixed(x0)} ${fixed(y0)})">${label(0, 18, each.airport.iata || each.airport.code, { size: 12, cls: "tm hl", anchor: "middle", weight: 600 })}</g>`
  })
  const css =
    FONTS +
    mapStyle(look) +
    (isMoving ? `@keyframes pan{from{transform:translate(0px,0px)}to{transform:translate(${fixed(-moveX)}px,${fixed(-moveY)}px)}}.pan{animation:pan ${whole(seconds)}s linear forwards}` : "") +
    keyframes +
    REDUCED
  const status = statusWords(data, now)
  const block =
    `<rect x="-58" y="18" width="116" height="40" rx="7" class="cd"/>` +
    label(0, 34, plane.callsign || plane.hex.toUpperCase(), { size: 14, cls: "tx", anchor: "middle", weight: 700 }) +
    label(0, 51, `${start.isGround ? "GND" : flightLevel(start.altitude)} ${arrow(plane.rate)} ${grouped(start.speed)} kt`.replace(/\s+/g, " "), { size: 12, cls: "tm", anchor: "middle" })
  const ticks = Array.from({ length: 36 }, (_, index) => {
    const bearing = index * 10
    const angle = (bearing - track) * RAD
    const inner = FOLLOW_RING - (index % 3 === 0 ? 12 : 6)
    return `M${fixed(Math.sin(angle) * inner)} ${fixed(-Math.cos(angle) * inner)} ${fixed(Math.sin(angle) * FOLLOW_RING)} ${fixed(-Math.cos(angle) * FOLLOW_RING)}`
  }).join("")
  const northAngle = -track * RAD
  const north = `M${fixed(Math.sin(northAngle) * (FOLLOW_RING + 4))} ${fixed(-Math.cos(northAngle) * (FOLLOW_RING + 4))}l${fixed(Math.sin(northAngle + 2.6) * 12)} ${fixed(-Math.cos(northAngle + 2.6) * 12)}l${fixed(Math.sin(northAngle - 2.6) * 12 - Math.sin(northAngle + 2.6) * 12)} ${fixed(-Math.cos(northAngle - 2.6) * 12 + Math.cos(northAngle + 2.6) * 12)}Z`
  const frame = `x="${-FOLLOW.vw / 2 + 1}" y="${-FOLLOW.vh / 2 + 1}" width="${FOLLOW.vw - 2}" height="${FOLLOW.vh - 2}" rx="10"`
  const anchor =
    `<svg x="${FOLLOW.x}%" y="${FOLLOW.y}%" width="${FOLLOW.width}%" height="${FOLLOW.height}%" viewBox="${-FOLLOW.vw / 2} ${-FOLLOW.vh / 2} ${FOLLOW.vw} ${FOLLOW.vh}" preserveAspectRatio="xMidYMin meet">` +
    `<clipPath id="fm"><rect ${frame}/></clipPath><g clip-path="url(#fm)"><rect ${frame} class="se"/>` +
    `<g transform="rotate(${fixed(-track)})"><g${isMoving ? ` class="pan"` : ""}>` +
    `<path class="ld cs" d="${land}"/><g class="rw">${runways}</g>` +
    `<path class="tl" d="${trails}"/>` +
    (trailPath === "" ? "" : `<path class="rt" d="${trailPath}"/>`) +
    (isMoving ? `<path class="rt fg" pathLength="1" stroke-dasharray="1 1" stroke-dashoffset="1" d="M0 0 ${fixed(moveX)} ${fixed(moveY)}"/>` : "") +
    `</g></g>` +
    `<circle r="${FOLLOW_RING}" class="rg"/><circle r="${FOLLOW_RING / 2}" class="rd"/><path class="rg" d="${ticks}"/><path class="ac" d="${north}"/>` +
    label(0, -FOLLOW_RING - 10, `${range} nm · track ${String(Math.round(track)).padStart(3, "0")}°`, { size: 12, cls: "tm", anchor: "middle" }) +
    label(0, -FOLLOW_RING / 2 - 6, `${range / 2} nm`, { size: 12, cls: "tm", anchor: "middle" }) +
    traffic +
    tags +
    codes +
    `<path class="ph" transform="scale(1.1)" d="${PLANE}"/><path class="pl ac" transform="scale(1.1)" d="${PLANE}"/>` +
    block +
    `</g><rect ${frame} class="rg"/></svg>`
  const css2 = isMoving ? ".fg{animation:fg " + whole(seconds) + "s linear forwards}@keyframes fg{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}" : ""
  // the left gutter: the flight and the traffic around it
  const panel = LEFT_FULL
  const lines: string[] = []
  let y = 22
  lines.push(label(14, y, status.mark, { size: 12, cls: "ac", weight: 600, spacing: 1 }))
  lines.push(label(panel.vw - 14, y, utcClock(data.status === "simulated" ? now : data.fetchedAt), { size: 12, cls: "tm", anchor: "end" }))
  y += 36
  lines.push(label(14, y, plane.callsign || plane.hex.toUpperCase(), { size: 30, cls: "tx", weight: 700 }))
  y += 22
  const route = shown.route
  if (route !== undefined) {
    lines.push(label(14, y, `${portName(route.origin)} → ${portName(route.destination)}`, { size: 15, cls: "tx", weight: 600 }))
    y += 18
    for (const words of wrap(`${route.origin.city || route.origin.name} to ${route.destination.city || route.destination.name}`, 28, 2)) {
      lines.push(label(14, y, words, { size: 12, cls: "tm" }))
      y += 16
    }
  }
  lines.push(label(14, y, `${typeName(plane.type)}`, { size: 12, cls: "tm" }))
  y += 28
  const rows: [string, string][] = [
    ["ALTITUDE", start.isGround ? "ground" : `${grouped(Math.round(start.altitude / 25) * 25)} ft ${arrow(plane.rate)}`.trim()],
    ["SPEED", `${grouped(start.speed)} kt`],
    ["TRACK", `${String(Math.round(track) % 360).padStart(3, "0")}°`],
  ]
  for (const [name, value] of rows) {
    lines.push(label(14, y, name, { size: 12, cls: "tm", spacing: 0.8 }))
    lines.push(label(panel.vw - 14, y, value, { size: 15, cls: "tx", anchor: "end", weight: 600 }))
    y += 24
  }
  y += 10
  lines.push(label(14, y, `WITHIN ${range} NM · ${others.length} PLANES`, { size: 12, cls: "tm", spacing: 0.8 }))
  y += 22
  for (const each of others.slice(0, NEARBY_LISTED)) {
    lines.push(label(14, y, each.plane.callsign || each.plane.hex.toUpperCase(), { size: 12, cls: "tx mo" }))
    lines.push(label(112, y, `${each.plane.isGround ? "GND" : flightLevel(each.from[2]).replace(" ft", "")}${arrow(each.plane.rate)}`, { size: 12, cls: "tm mo", anchor: "end" }))
    lines.push(label(panel.vw - 14, y, `${whole(each.km / KM_PER_NM)} nm`, { size: 12, cls: "tm mo", anchor: "end" }))
    y += 19
  }
  y += 8
  for (const words of wrap(status.note, 28, 2)) {
    lines.push(label(14, y, words, { size: 12, cls: "tm" }))
    y += 17
  }
  lines.push(label(14, y + 4, data.status === "simulated" ? "simulated traffic" : "adsb.lol (ODbL)", { size: 12, cls: "tm" }))
  y += 14
  const left = nested(panel, card(panel, y + 6) + lines.join(""))
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${css}${css2}</style><rect width="100%" height="100%" class="pg"/>${anchor}${left}</svg>`
}

// A traffic plane's own trail: where it was at earlier loads, then now.
function trailOfPlane(plane: Plane, now: number): LatLon[] {
  const history = trailOf(plane.hex).filter(([, , ms]) => ms < now - 1000)
  return [...history.map(([lat, lon]) => ({ lat, lon })), predict(plane, now)]
}

// ---------- the sky: the Sun, the Moon and the light they give ----------

const daysOf = (ms: number) => ms / 86400000 + 2440587.5 - 2451545
// Low-precision Sun (to about a hundredth of a degree): right ascension and
// declination in radians.
export function sunEquatorial(ms: number): [number, number] {
  const days = daysOf(ms)
  const anomaly = (357.529 + 0.98560028 * days) * RAD
  const mean = 280.459 + 0.98564736 * days
  const longitude = (mean + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD
  const tilt = (23.439 - 0.00000036 * days) * RAD
  return [Math.atan2(Math.cos(tilt) * Math.sin(longitude), Math.cos(longitude)), Math.asin(Math.sin(tilt) * Math.sin(longitude))]
}
// Low-precision Moon (to about a degree), and its ecliptic longitude.
function moonEquatorial(ms: number): [number, number, number] {
  const days = daysOf(ms)
  const mean = (218.316 + 13.176396 * days) * RAD
  const anomaly = (134.963 + 13.064993 * days) * RAD
  const node = (93.272 + 13.22935 * days) * RAD
  const longitude = mean + 6.289 * RAD * Math.sin(anomaly)
  const latitude = 5.128 * RAD * Math.sin(node)
  const tilt = 23.439 * RAD
  const ra = Math.atan2(Math.sin(longitude) * Math.cos(tilt) - Math.tan(latitude) * Math.sin(tilt), Math.cos(longitude))
  const dec = Math.asin(Math.sin(latitude) * Math.cos(tilt) + Math.cos(latitude) * Math.sin(tilt) * Math.sin(longitude))
  return [ra, dec, longitude]
}
// Altitude and azimuth (from north, through east) in degrees, over a place.
export function skyPosition(ra: number, dec: number, ms: number, place: LatLon): [number, number] {
  const sidereal = ((280.46061837 + 360.98564736629 * daysOf(ms) + place.lon) % 360) * RAD
  const hour = sidereal - ra
  const lat = place.lat * RAD
  const altitude = Math.asin(clamp(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(hour), -1, 1))
  const azimuth = Math.atan2(-Math.cos(dec) * Math.sin(hour), Math.cos(lat) * Math.sin(dec) - Math.sin(lat) * Math.cos(dec) * Math.cos(hour))
  return [altitude / RAD, ((azimuth / RAD) + 360) % 360]
}
export const sunAt = (ms: number, place: LatLon): [number, number] => {
  const [ra, dec] = sunEquatorial(ms)
  return skyPosition(ra, dec, ms, place)
}
// The Moon's altitude, azimuth, lit share (0 to 1) and whether it is waxing.
export function moonAt(ms: number, place: LatLon): { altitude: number; azimuth: number; lit: number; isWaxing: boolean } {
  const [ra, dec, longitude] = moonEquatorial(ms)
  const [altitude, azimuth] = skyPosition(ra, dec, ms, place)
  const days = daysOf(ms)
  const anomaly = (357.529 + 0.98560028 * days) * RAD
  const sun = (280.459 + 0.98564736 * days + 1.915 * Math.sin(anomaly)) * RAD
  const elongation = longitude - sun
  return { altitude, azimuth, lit: (1 - Math.cos(elongation)) / 2, isWaxing: Math.sin(elongation) > 0 }
}

export type Light = { zenith: string; horizon: string; haze: string; sea: string; land: string; grass: string; asphalt: string; cloud: string; shade: string; lamps: number }
const LIGHTS: readonly [number, Light][] = [
  [-14, { zenith: "#050914", horizon: "#121c36", haze: "#18223c", sea: "#070d17", land: "#0d1117", grass: "#0c110d", asphalt: "#121418", cloud: "#262d3e", shade: "#171c28", lamps: 1 }],
  [-8, { zenith: "#111c3a", horizon: "#3e4a78", haze: "#4b5379", sea: "#162131", land: "#1f2328", grass: "#1f251e", asphalt: "#22252a", cloud: "#5e6480", shade: "#3a3f58", lamps: 1 }],
  [-2, { zenith: "#2c3f6b", horizon: "#e79a6d", haze: "#d9a487", sea: "#3b4858", land: "#4f4c45", grass: "#4f5339", asphalt: "#3a3a3e", cloud: "#e8b9a2", shade: "#8f7480", lamps: 0.6 }],
  [4, { zenith: "#4a76b5", horizon: "#f3d2a2", haze: "#f5dcc0", sea: "#57718a", land: "#7f8160", grass: "#868a55", asphalt: "#4b4a4c", cloud: "#fff1dc", shade: "#c9b29c", lamps: 0 }],
  [12, { zenith: "#3d7cc9", horizon: "#b9d7ee", haze: "#e4eef6", sea: "#4f7fa0", land: "#7d9468", grass: "#7f9a5c", asphalt: "#4a4f56", cloud: "#ffffff", shade: "#c9d3df", lamps: 0 }],
]
const hexOf = (color: string): [number, number, number] => [parseInt(color.slice(1, 3), 16), parseInt(color.slice(3, 5), 16), parseInt(color.slice(5, 7), 16)]
export function mix(a: string, b: string, share: number): string {
  const [ar, ag, ab] = hexOf(a)
  const [br, bg, bb] = hexOf(b)
  const part = (x: number, y: number) => Math.round(lerp(x, y, clamp(share, 0, 1))).toString(16).padStart(2, "0")
  return `#${part(ar, br)}${part(ag, bg)}${part(ab, bb)}`
}
// The colors of the world with the Sun this far above the horizon.
export function lightOf(sunAltitude: number): Light {
  const first = LIGHTS[0]
  const last = LIGHTS[LIGHTS.length - 1]
  if (first === undefined || last === undefined) throw new Error("no lights")
  if (sunAltitude <= first[0]) return first[1]
  if (sunAltitude >= last[0]) return last[1]
  for (let at = 1; at < LIGHTS.length; at++) {
    const [high, upper] = LIGHTS[at] ?? last
    const [low, lower] = LIGHTS[at - 1] ?? first
    if (sunAltitude > high) continue
    const share = (sunAltitude - low) / (high - low)
    const out = {} as Record<keyof Light, string | number>
    for (const key of Object.keys(upper) as (keyof Light)[]) {
      const a = lower[key]
      const b = upper[key]
      out[key] = typeof a === "number" && typeof b === "number" ? lerp(a, b, share) : mix(String(a), String(b), share)
    }
    return out as Light
  }
  return last[1]
}

// ---------- perspective ----------

// A camera at a height over flat ground that bends away with the Earth:
// heading in degrees, pitch nose up in degrees, focal length in viewBox units.
export type Camera = { heading: number; pitch: number; height: number; focal: number; near: number }
// A point east, north and up of the camera, in km, to the screen; undefined behind.
export function onScreen(camera: Camera, east: number, north: number, up: number): [number, number, number] | undefined {
  const sin = Math.sin(camera.heading * RAD)
  const cos = Math.cos(camera.heading * RAD)
  const depth = east * sin + north * cos
  const across = east * cos - north * sin
  const pitchSin = Math.sin(camera.pitch * RAD)
  const pitchCos = Math.cos(camera.pitch * RAD)
  const forward = depth * pitchCos + up * pitchSin
  const lifted = -depth * pitchSin + up * pitchCos
  // what the clipping kept is in front; only a point truly behind is refused
  if (forward < Math.min(camera.near, 0.02)) return undefined
  return [clamp((camera.focal * across) / forward, -5000, 5000), clamp((-camera.focal * lifted) / forward, -5000, 5000), forward]
}
export const groundUp = (camera: Camera, east: number, north: number) => -(camera.height + (east * east + north * north) / (2 * EARTH_KM))

// Sutherland-Hodgman: a polygon cut to the side of a line where `inside` holds.
export type Point2 = [number, number]
function clipBy(polygon: readonly Point2[], isInside: (point: Point2) => boolean, crossing: (a: Point2, b: Point2) => Point2): Point2[] {
  const out: Point2[] = []
  for (let at = 0; at < polygon.length; at++) {
    const current = polygon[at] ?? [0, 0]
    const previous = polygon[(at + polygon.length - 1) % polygon.length] ?? [0, 0]
    const isIn = isInside(current)
    const wasIn = isInside(previous)
    if (isIn) {
      if (!wasIn) out.push(crossing(previous, current))
      out.push(current)
    } else if (wasIn) out.push(crossing(previous, current))
  }
  return out
}
// A ground polygon cut to what a camera sees: ahead of its near plane and
// inside its horizon, both as seen from above.
export function clipToView(polygon: readonly Point2[], camera: Camera, horizon: number): Point2[] {
  const sin = Math.sin(camera.heading * RAD)
  const cos = Math.cos(camera.heading * RAD)
  const near = camera.near + 0.05
  const depth = ([east, north]: Point2) => east * sin + north * cos
  let out = clipBy(polygon, point => depth(point) >= near, (a, b) => {
    const share = (near - depth(a)) / (depth(b) - depth(a))
    return [lerp(a[0], b[0], share), lerp(a[1], b[1], share)]
  })
  // the horizon as a 24-sided ring
  for (let side = 0; side < 24 && out.length > 0; side++) {
    const angle = ((side + 0.5) / 24) * 2 * Math.PI
    const nx = Math.sin(angle)
    const ny = Math.cos(angle)
    const reach = horizon * Math.cos(Math.PI / 24)
    const along = ([east, north]: Point2) => east * nx + north * ny
    out = clipBy(out, point => along(point) <= reach, (a, b) => {
      const share = (reach - along(a)) / (along(b) - along(a))
      return [lerp(a[0], b[0], share), lerp(a[1], b[1], share)]
    })
  }
  return out
}
// The same polygon as `count` points spread along its edge, nearer edges more
// finely, starting at the point nearest `anchor`.
export function resample(polygon: readonly Point2[], count: number, anchor: Point2): Point2[] {
  if (polygon.length === 0) return []
  let start = 0
  let best = Infinity
  polygon.forEach(([x, y], at) => {
    const distance = Math.hypot(x - anchor[0], y - anchor[1])
    if (distance < best) {
      best = distance
      start = at
    }
  })
  const ring = [...polygon.slice(start), ...polygon.slice(0, start), polygon[start] ?? [0, 0]]
  const weights: number[] = [0]
  for (let at = 1; at < ring.length; at++) {
    const [ax, ay] = ring[at - 1] ?? [0, 0]
    const [bx, by] = ring[at] ?? [0, 0]
    const reach = Math.max(2, Math.hypot((ax + bx) / 2, (ay + by) / 2))
    weights.push((weights[at - 1] ?? 0) + Math.hypot(bx - ax, by - ay) / reach)
  }
  const total = weights[weights.length - 1] ?? 0
  const out: Point2[] = []
  let segment = 1
  for (let index = 0; index < count; index++) {
    const target = (total * index) / count
    while (segment < ring.length - 1 && (weights[segment] ?? 0) < target) segment++
    const from = weights[segment - 1] ?? 0
    const to = weights[segment] ?? 0
    const share = to === from ? 0 : (target - from) / (to - from)
    const [ax, ay] = ring[segment - 1] ?? [0, 0]
    const [bx, by] = ring[segment] ?? [0, 0]
    out.push([lerp(ax, bx, share), lerp(ay, by, share)])
  }
  return out
}
export const perimeterOf = (polygon: readonly Point2[]) => polygon.reduce((sum, [x, y], at) => {
  const [nx, ny] = polygon[(at + 1) % polygon.length] ?? [x, y]
  return sum + Math.hypot(nx - x, ny - y) / Math.max(2, Math.hypot(x, y))
}, 0)

// A small fixed hash of numbers, 0 to 1.
export function noise(...values: number[]): number {
  let hash = 0x811c9dc5
  for (const value of values) hash = Math.imul(hash ^ (Math.round(value) | 0), 0x01000193) >>> 0
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d) >>> 0
  return (hash >>> 8) / 16777216
}

// ---------- the cockpit ----------

// The cockpit view is hooks/air-cockpit.ts: renderCockpit, its weather, its
// towns and its flight deck.

// Whether a point is inside a land outline (even-odd).
export function insideRing(ring: Ring, point: LatLon): boolean {
  let inside = false
  const points = ring.points
  for (let at = 0, last = points.length - 2; at + 1 < points.length; last = at, at += 2) {
    const x1 = points[at] ?? 0
    const y1 = points[at + 1] ?? 0
    const x2 = points[last] ?? 0
    const y2 = points[last + 1] ?? 0
    if (y1 > point.lat !== y2 > point.lat && point.lon < ((x2 - x1) * (point.lat - y1)) / (y2 - y1) + x1) inside = !inside
  }
  return inside
}

// ---------- the tower ----------

const TOWER_FOCAL = 800 / Math.tan(40 * RAD)
const TOWER_HEIGHT = 0.1
const SPAN_KM = 0.036
const HEAVY_SPAN_KM = 0.064

// Where the tower stands and which way the cab looks. It stands at the
// airport's reference point, moved half a kilometre aside if that point is on
// a runway, and looks at the touchdown zone of the runway in use (the one
// planes are landing on now), else at the middle of the longest runway.
export function towerSpot(airport: Airport, landing?: string): { at: LatLon; heading: number } {
  const longest = [...airport.runways].sort((a, b) => b.length - a.length)[0]
  if (longest === undefined) return { at: airport, heading: 0 }
  let at: LatLon = airport
  for (const runway of airport.runways) {
    const course = bearingOf(runway.a, runway.b)
    const [east, north] = localKm(runway.a, at)
    const along = east * Math.sin(course * RAD) + north * Math.cos(course * RAD)
    const across = east * Math.cos(course * RAD) - north * Math.sin(course * RAD)
    if (Math.abs(across) < 0.25 && along > -0.2 && along < distanceKm(runway.a, runway.b) + 0.2) at = travel(at, course + (across >= 0 ? 90 : -90), 0.5 - Math.abs(across))
  }
  const end = landing === undefined ? undefined : airport.runways.flatMap(runway => [[runway.a, runway.b] as const, [runway.b, runway.a] as const]).find(([from]) => from.ident === landing)
  const target = end === undefined ? travel(longest.a, bearingOf(longest.a, longest.b), distanceKm(longest.a, longest.b) / 2) : travel(end[0], bearingOf(end[0], end[1]), Math.min(0.6, distanceKm(end[0], end[1]) / 3))
  return { at, heading: bearingOf(at, target) }
}

// The cab's window, in the right gutter under the display, in its own units:
// 186 across, so 12 units read as 12 px in a 1440 by 900 window, and the
// horizon 46% down. It looks at the runway in use where planes land: turned
// to the middle of the bearings of the approach 1.2 km out, the threshold
// and the touchdown zone, and zoomed to hold them, from 6 to 10 degrees
// either side, about as close as the cab's old wide view was (a plane
// further out on final comes in from the frame's side). With nothing
// landing it holds the longest runway's middle.
const CAB: Panel = { x: 79, y: 24, width: 13, height: 36, vw: 186, vh: 234 }
const CAB_HORIZON = 0.46
// Under it, the inset: binoculars on the landing, zoomed to INSET_HALF degrees
// either side, following the next plane to land (on final or in its landing
// roll) across the drawing's span so it stays big in the middle; with none,
// resting on the touchdown zone of the runway in use.
const INSET: Panel = { x: 79, y: 61, width: 13, height: 25, vw: 186, vh: 163 }
const INSET_HALF = 2.4
// so a 36 m wingspan is about a third of it, where the plane is on average
const INSET_SPAN_KM = 0.1
// the most the binoculars pan, in their own units, inside the screen's ±5000 clamp
const INSET_PAN = 4000
// how far out on final they take up the plane they follow
const INSET_ENTRY_KM = 2.5
// the moments over the span the binoculars keep up at
const INSET_KEYS = 16
export function towerAim(airport: Airport, at: LatLon, landing?: string): { heading: number; half: number } {
  const longest = [...airport.runways].sort((a, b) => b.length - a.length)[0]
  if (longest === undefined) return { heading: 0, half: 20 }
  const end = landing === undefined ? undefined : airport.runways.flatMap(runway => [[runway.a, runway.b] as const, [runway.b, runway.a] as const]).find(([from]) => from.ident === landing)
  const points: LatLon[] = []
  if (end === undefined) {
    const course = bearingOf(longest.a, longest.b)
    const length = distanceKm(longest.a, longest.b)
    points.push(travel(longest.a, course, length * 0.3), travel(longest.a, course, length * 0.7))
  } else {
    const course = bearingOf(end[0], end[1])
    const length = distanceKm(end[0], end[1])
    points.push(travel(end[0], course + 180, 1.2), end[0], travel(end[0], course, Math.min(0.6, length / 3)))
  }
  const first = bearingOf(at, points[0] ?? longest.a)
  const turns = points.map(point => angleDiff(bearingOf(at, point), first))
  const low = Math.min(...turns)
  const high = Math.max(...turns)
  return { heading: (first + (low + high) / 2 + 360) % 360, half: clamp((high - low) / 2 + 2, 6, 10) }
}

// What a plane near the airport is doing, for its strip.
export type Strip = { plane: Plane; isArrival: boolean; words: string; other: string; km: number }
export function stripsOf(airport: Airport, planes: readonly Plane[], routes: Readonly<Record<string, Route>>, now: number): { arrivals: Strip[]; departures: Strip[] } {
  const arrivals: Strip[] = []
  const departures: Strip[] = []
  const isHere = (code: string) => code === airport.code || (airport.iata !== "" && code === airport.iata)
  for (const plane of planes) {
    if (plane.callsign === "") continue
    const fix = predict(plane, now, airport)
    const km = distanceKm(airport, fix)
    const above = fix.altitude - airport.elevation
    const route = routes[plane.callsign]
    const final = approachOf({ ...plane, ...fix }, airport)
    // what the plane is doing comes first: the route database has some
    // routes the wrong way round (a flight landing here listed as leaving)
    let isArrival: boolean | undefined
    if (final !== undefined || (!fix.isGround && plane.rate < -300 && above < 6000 && km < 30)) isArrival = true
    else if (!fix.isGround && plane.rate > 300 && above < 10000 && km < 30) isArrival = false
    else if (fix.isGround && fix.speed >= 50) isArrival = fix.phase === "landing"
    else if (route !== undefined && isHere(route.destination.code)) isArrival = true
    else if (route !== undefined && isHere(route.origin.code)) isArrival = false
    if (isArrival === undefined) continue
    const runway = final === undefined ? undefined : final.end.ident
    const words = fix.isGround
      ? fix.phase === "landing"
        ? "LANDING ROLL"
        : fix.phase === "takeoff"
          ? "TAKEOFF ROLL"
          : fix.speed > 2
            ? "TAXI"
            : isArrival
              ? "ON STAND"
              : "AT GATE"
      : runway !== undefined
        ? `FINAL ${runway} · ${fixed(final?.along ?? 0)} nm`
        : above < 150
          ? isArrival
            ? "SHORT FINAL"
            : "AIRBORNE"
          : `${isArrival ? "IN" : "OUT"} ${grouped(Math.round(above / 100) * 100)} ft ${arrow(plane.rate)}`.trim()
    // the other end of the route, when the route has this airport at one end
    const other = route === undefined ? "" : isHere(route.origin.code) ? portName(route.destination) : isHere(route.destination.code) ? portName(route.origin) : ""
    ;(isArrival ? arrivals : departures).push({ plane, isArrival, words, other, km })
  }
  arrivals.sort((a, b) => a.km - b.km)
  departures.sort((a, b) => Number(b.plane.isGround) - Number(a.plane.isGround) || a.km - b.km)
  return { arrivals, departures }
}

// The runways in use: the ends planes are landing on or rolling down now.
function activeRunways(airport: Airport, planes: readonly Plane[], now: number): string[] {
  const used = new Set<string>()
  for (const plane of planes) {
    const fix = predict(plane, now, airport)
    const final = approachOf({ ...plane, ...fix }, airport)
    if (final !== undefined) used.add(final.end.ident)
  }
  return [...used].sort()
}

// The view from the cab across the airfield, the cab's frame, its console
// with a radar scope in the left gutter and the strip bay in the right.
export function renderTower(data: AirData, air: AirWorld, context: Context): string {
  const { now } = context
  const { airport, planes, routes } = towerTraffic(data, air, context)
  if (airport === undefined) return emptyMap(context.look, "No airport near here.")
  const seconds = spanOf(data, now) / 1000
  const inUse = activeRunways(airport, planes, now)
  const { at: tower } = towerSpot(airport, inUse[0])
  // the cab's window looks along the runway in use and its approach
  const { heading, half } = towerAim(airport, tower, inUse[0])
  const [sunAltitude] = sunAt(now, airport)
  const light = lightOf(sunAltitude)
  // the flight chosen with /themes plane is ringed, and said where it is when the cab cannot see it
  const chosen = airSettingsOf(context.settings).plane
  const drawn = new Set<string>()
  let keyframes = ""
  // One window of the cab: a camera at the tower turned to `heading` and
  // zoomed to `half` degrees either side, drawn into `panel` with its horizon
  // `horizonShare` of the way down; or, given where a plane will be at each
  // key (`follow`), panning to keep it in the middle. `name` keeps the
  // window's keyframes and ids apart from the other's; the inset tags none of
  // its planes, the one it follows being big enough to read.
  // the moments a window's planes are worked out at: seven over the span, the binoculars' more, so they keep up
  const timesOf = (count: number) => Array.from({ length: count }, (_, index) => now + (seconds * 1000 * index) / (count - 1))
  const lookOut = (panel: Panel, heading: number, half: number, horizonShare: number, name: string, isInset: boolean, follow?: readonly (LatLon & { altitude: number })[], caption = ""): Piece => {
  // how far across a thing may be and still be drawn: the frame, and as far as the binoculars pan
  const reach = panel.vw + (follow === undefined ? 0 : INSET_PAN + 300)
  const keys = follow !== undefined && follow.length > 1 ? follow.length : 7
  const times = timesOf(keys)
  const focal = panel.vw / 2 / Math.tan(half * RAD)
  // how much larger the window draws a thing than a 1600 unit wide view did
  const zoom = focal / TOWER_FOCAL
  const camera: Camera = { heading, pitch: 0, height: TOWER_HEIGHT, focal, near: 0.03 }
  const ground = (point: LatLon): Point2 => localKm(tower, point)
  const project = ([east, north]: Point2, up = groundUp(camera, east, north)): [number, number, number] | undefined => onScreen(camera, east, north, up)
  // the binoculars cut the ground to their own wedge first: far round to the
  // side a corner would land past the screen's clamp and bend its shape
  const turns = (follow ?? []).map(fix => Math.abs(angleDiff(bearingOf(tower, fix), heading)))
  const wedge = Math.min(Math.atan(4500 / focal) / RAD, Math.max(0, ...turns) + half + 2) * RAD
  const side = (bearing: number): Point2 => [Math.sin(bearing), Math.cos(bearing)]
  const across = (edge: Point2, [east, north]: Point2) => edge[0] * north - edge[1] * east
  const crossing = (edge: Point2) => (a: Point2, b: Point2): Point2 => {
    const share = across(edge, a) / (across(edge, a) - across(edge, b))
    return [lerp(a[0], b[0], share), lerp(a[1], b[1], share)]
  }
  const polygon = (corners: readonly Point2[]): string => {
    let cut = clipToView(corners, camera, 40)
    if (isInset) {
      const leftEdge = side(heading * RAD - wedge)
      const rightEdge = side(heading * RAD + wedge)
      cut = clipBy(cut, point => across(leftEdge, point) <= 0, crossing(leftEdge))
      cut = clipBy(cut, point => across(rightEdge, point) >= 0, crossing(rightEdge))
    }
    if (cut.length < 3) return ""
    const screen = cut.map(point => project(point)).filter((spot): spot is [number, number, number] => spot !== undefined)
    return screen.length < 3 ? "" : `M${screen.map(([x, y]) => `${fixed(x)} ${fixed(y)}`).join(" ")}Z`
  }
  const quad = (from: Point2, to: Point2, width: number): string => {
    const dx = to[0] - from[0]
    const dy = to[1] - from[1]
    const length = Math.hypot(dx, dy) || 1
    const nx = (-dy / length) * (width / 2)
    const ny = (dx / length) * (width / 2)
    return polygon([
      [from[0] + nx, from[1] + ny],
      [to[0] + nx, to[1] + ny],
      [to[0] - nx, to[1] - ny],
      [from[0] - nx, from[1] - ny],
    ])
  }
  const along = (from: Point2, to: Point2, share: number): Point2 => [lerp(from[0], to[0], share), lerp(from[1], to[1], share)]
  const offset = (point: Point2, from: Point2, to: Point2, km: number): Point2 => {
    const dx = to[0] - from[0]
    const dy = to[1] - from[1]
    const length = Math.hypot(dx, dy) || 1
    return [point[0] + (-dy / length) * km, point[1] + (dx / length) * km]
  }

  // water and land round the field from the map, the field itself always land
  let water = ""
  let land = ""
  const disk: Point2[] = Array.from({ length: 48 }, (_, index) => [Math.sin((index / 48) * 2 * Math.PI) * 30, Math.cos((index / 48) * 2 * Math.PI) * 30])
  water = polygon(disk)
  for (const ring of air.land) {
    if (ring.east < tower.lon - 0.6 || ring.west > tower.lon + 0.6 || ring.north < tower.lat - 0.4 || ring.south > tower.lat + 0.4) continue
    const points: Point2[] = []
    for (let at = 0; at + 1 < ring.points.length; at += 2) points.push(ground({ lon: ring.points[at] ?? 0, lat: ring.points[at + 1] ?? 0 }))
    land += polygon(points)
  }
  // the field: every runway end and the tower, with a margin
  const fieldPoints: Point2[] = [[0, 0], ...airport.runways.flatMap(runway => [ground(runway.a), ground(runway.b)])]
  const hull = convexHull(fieldPoints)
  const middle: Point2 = [hull.reduce((sum, [x]) => sum + x, 0) / Math.max(1, hull.length), hull.reduce((sum, [, y]) => sum + y, 0) / Math.max(1, hull.length)]
  const field = polygon(hull.map(([x, y]): Point2 => {
    const dx = x - middle[0]
    const dy = y - middle[1]
    const length = Math.hypot(dx, dy) || 1
    return [x + (dx / length) * 0.7, y + (dy / length) * 0.7]
  }))

  // runways, their markings, the taxiways beside them and the apron by the tower
  let runways = ""
  let markings = ""
  let taxiways = ""
  let centrelines = ""
  let lamps = ""
  const lampsOn = light.lamps > 0.05
  for (const runway of airport.runways) {
    const a = ground(runway.a)
    const b = ground(runway.b)
    const width = runway.width / 3280.84
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    runways += quad(a, b, width)
    // the centreline as dashes of 36 m every 60 m
    for (let metres = 120; metres < length * 1000 - 120; metres += 60 * Math.max(1, Math.round(length / 3))) centrelines += quad(along(a, b, metres / 1000 / length), along(a, b, (metres + 36) / 1000 / length), 0.0012 * Math.max(1, Math.round(length / 3)))
    // the piano keys at each end
    for (const [end, other] of [
      [a, b],
      [b, a],
    ] as const) {
      for (let bar = -3; bar <= 3; bar++) {
        if (bar === 0) continue
        const start = offset(along(end, other, 0.008 / length), end, other, (bar * width) / 8)
        const stop = offset(along(end, other, 0.05 / length), end, other, (bar * width) / 8)
        markings += quad(start, stop, width / 14)
      }
      if (lampsOn) {
        // the approach lights reaching out from the threshold
        for (let step = 1; step <= 8; step++) {
          const spot = project(along(end, other, (-0.06 * step) / length))
          if (spot !== undefined && Math.abs(spot[0]) < reach) lamps += `<circle cx="${fixed(spot[0])}" cy="${fixed(spot[1])}" r="${fixed(clamp((focal * 0.006) / spot[2], 0.5, 2.4))}" fill="#fff3c4"/>`
        }
      }
    }
    // the parallel taxiway on the tower's side and its links to the runway
    const across = (tower: Point2) => (b[0] - a[0]) * (tower[1] - a[1]) - (b[1] - a[1]) * (tower[0] - a[0])
    const side = across([0, 0]) > 0 ? 1 : -1
    const taxiStart = offset(along(a, b, 0.03), a, b, side * 0.19)
    const taxiEnd = offset(along(a, b, 0.97), a, b, side * 0.19)
    taxiways += quad(taxiStart, taxiEnd, 0.023)
    const links = Math.max(2, Math.round(length / 0.9))
    for (let link = 0; link <= links; link++) {
      const share = 0.03 + (0.94 * link) / links
      taxiways += quad(offset(along(a, b, share), a, b, (side * width) / 2), offset(along(a, b, share), a, b, side * 0.19), 0.023)
    }
    const line = [taxiStart, taxiEnd].map(point => project(point))
    if (line[0] !== undefined && line[1] !== undefined) centrelines += `<path d="M${fixed(line[0][0])} ${fixed(line[0][1])}L${fixed(line[1][0])} ${fixed(line[1][1])}" class="ty"/>`
    if (lampsOn) {
      // the edge lights, one every 120 m along each side
      for (let metres = 0; metres <= length * 1000; metres += 120) {
        for (const edge of [-1, 1]) {
          const spot = project(offset(along(a, b, metres / 1000 / length), a, b, (edge * width) / 2))
          if (spot === undefined || Math.abs(spot[0]) > reach) continue
          lamps += `<circle cx="${fixed(spot[0])}" cy="${fixed(spot[1])}" r="${fixed(clamp((focal * 0.005) / spot[2], 0.45, 2))}" fill="#fff6d8"/>`
        }
      }
    }
  }
  // the apron in front of the tower, with its stand lines
  const toField: Point2 = [Math.sin(heading * RAD), Math.cos(heading * RAD)]
  const sideways: Point2 = [toField[1], -toField[0]]
  const spotAt = (ahead: number, aside: number): Point2 => [toField[0] * ahead + sideways[0] * aside, toField[1] * ahead + sideways[1] * aside]
  const apron = polygon([spotAt(0.24, -0.45), spotAt(0.24, 0.45), spotAt(0.36, 0.45), spotAt(0.36, -0.45)])
  for (let stand = -3; stand <= 3; stand++) {
    const from = project(spotAt(0.25, stand * 0.12))
    const to = project(spotAt(0.33, stand * 0.12))
    if (from !== undefined && to !== undefined) centrelines += `<path d="M${fixed(from[0])} ${fixed(from[1])}L${fixed(to[0])} ${fixed(to[1])}" class="ty"/>`
  }

  // a low skyline on the horizon, the same each time for the airport
  let skyline = ""
  const horizonY = camera.focal * Math.tan((Math.acos(EARTH_KM / (EARTH_KM + camera.height)) / RAD + camera.pitch) * RAD)
  for (let x = -1300; x < 1300; x += 14 + noise(x, airport.lat) * 20) {
    if (Math.abs(x * zoom) > reach) continue
    const tall = (2 + noise(x, airport.lon) ** 3 * 22) * zoom
    skyline += `M${fixed(x * zoom)} ${fixed(horizonY + 1)}V${fixed(horizonY - tall)}h${fixed((10 + noise(x, 3) * 18) * zoom)}V${fixed(horizonY + 1)}`
  }

  // the planes: each moved on near the airport, drawn side on when crossing
  // the view, nose or tail on when coming or going
  let craft = ""
  let tags = ""
  const tagged: [number, number, number, number][] = []
  const shownPlanes = [...planes].filter(plane => plane.isGround || plane.altitude - airport.elevation < 9000).sort((a, b) => distanceKm(tower, b) - distanceKm(tower, a)).slice(-40)
  shownPlanes.forEach((plane, index) => {
    const frames = times.map(ms => {
      const fix = predict(plane, ms, airport)
      const spot = ground(fix)
      const up = kmOfFeet(Math.max(0, fix.altitude - airport.elevation)) + (fix.isGround ? 0.002 : 0) + groundUp(camera, spot[0], spot[1])
      const screen = project(spot, up)
      return { fix, screen }
    })
    const first = frames[0]
    if (first === undefined || frames.every(frame => frame.screen === undefined || Math.abs(frame.screen[0]) > reach)) return
    const span = plane.category === "A5" || WIDE.test(plane.type) ? HEAVY_SPAN_KM : SPAN_KM
    const sight = bearingOf(tower, first.fix)
    const relative = angleDiff(first.fix.track, sight) * RAD
    const isSide = Math.abs(Math.sin(relative)) > 0.45
    const later = frames.find(frame => frame.screen !== undefined && first.screen !== undefined && Math.abs(frame.screen[0] - first.screen[0]) > 0.5)
    const isRight = later?.screen !== undefined && first.screen !== undefined ? later.screen[0] > first.screen[0] : Math.sin(relative) > 0
    const isComing = Math.cos(relative) < 0
    // no smaller than a tenth of the symbol (10 units, 15 px a wingspan in a
    // 2200 px window) within 8 km, so a plane in the window reads as one
    // and in the binoculars no wider than about three quarters of them, as one rolls out past the tower
    const scaleOf = (screen: [number, number, number] | undefined) => (screen === undefined ? 0.01 : Math.min(isInset ? 1.4 : Infinity, Math.max(screen[2] < 8 ? 0.1 : 0.05, (focal * span) / screen[2] / 100)))
    const look = (frame: (typeof frames)[number]) => {
      const scale = scaleOf(frame.screen)
      const x = frame.screen?.[0] ?? 0
      const y = frame.screen?.[1] ?? 0
      const visible = frame.screen !== undefined && Math.abs(x) < reach ? 1 : 0
      return { x, y, scale, visible }
    }
    const shownFrames = frames.map(look)
    const start = shownFrames[0] ?? { x: 0, y: 0, scale: 0.05, visible: 0 }
    const flip = isSide && !isRight ? -1 : 1
    const transform = (frame: typeof start) => `translate(${fixed(frame.x)}px,${fixed(frame.y)}px) scale(${fixed(flip * frame.scale, 3)},${fixed(frame.scale, 3)})`
    const moves = shownFrames.some(frame => Math.abs(frame.x - start.x) > 0.3 || Math.abs(frame.y - start.y) > 0.3)
    if (moves) keyframes += `@keyframes ${name}v${index}{${shownFrames.map((frame, key) => `${whole((key / (keys - 1)) * 100)}%{transform:${transform(frame)};opacity:${frame.visible}}`).join("")}}.${name}v${index}{animation:${name}v${index} ${whole(seconds)}s linear forwards}`
    const isLit = !first.fix.isGround && (lampsOn || first.fix.phase === "final")
    const body = isSide ? SIDE_VIEW : isComing ? FRONT_VIEW : BACK_VIEW
    const glow = isLit ? `<circle cx="${isSide ? 46 : 0}" cy="-4" r="${fixed(clamp(6 / start.scale, 8, 60))}" fill="url(#ll)"/>` : ""
    if (shownFrames.some(frame => frame.visible === 1) && plane.callsign !== "") drawn.add(plane.callsign)
    const ring = chosen !== undefined && plane.callsign === chosen ? `<circle cy="-6" r="${fixed(Math.max(70, 10 / start.scale))}" class="kc" stroke-width="${fixed(2.2 / start.scale)}"/>` : ""
    craft += `<g${moves ? ` class="${name}v${index}"` : ""} transform="translate(${fixed(start.x)} ${fixed(start.y)}) scale(${fixed(flip * start.scale, 3)} ${fixed(start.scale, 3)})" opacity="${start.visible}">${!isInset && start.scale < 0.1 && !first.fix.isGround ? `<circle r="${fixed(1.6 / start.scale)}" class="dt"/>` : body}${glow}${ring}</g>`
    // a tag with its callsign over each plane flying or rolling in the window,
    // the nearest first, kept inside the frame and off the tags before it
    // a plane just past the frame's edge, on its way in, keeps its tag
    const isFramed = (frame: typeof start) => frame.visible === 1 && Math.abs(frame.x) < panel.vw / 2 + 8
    if (isInset || plane.callsign === "" || (first.fix.isGround && first.fix.speed < 30) || !isFramed(start) || tagged.length >= 6) return
    const wide = plane.callsign.length * 7.3 + 4
    const tagAt = (frame: typeof start) => ({ x: clamp(frame.x, -panel.vw / 2 + wide / 2 + 3, panel.vw / 2 - wide / 2 - 3), y: frame.y - 36 * frame.scale - 5 })
    const at = tagAt(start)
    const box: [number, number, number, number] = [at.x - wide / 2, at.y - 12, at.x + wide / 2, at.y + 3]
    if (tagged.some(other => box[0] < other[2] && other[0] < box[2] && box[1] < other[3] && other[1] < box[3])) return
    tagged.push(box)
    if (moves) keyframes += `@keyframes u${index}{${shownFrames.map((frame, key) => `${whole((key / (keys - 1)) * 100)}%{transform:translate(${fixed(tagAt(frame).x)}px,${fixed(tagAt(frame).y)}px);opacity:${isFramed(frame) ? 1 : 0}}`).join("")}}.u${index}{animation:u${index} ${whole(seconds)}s linear forwards}`
    tags += `<g${moves ? ` class="u${index}"` : ""} transform="translate(${fixed(at.x)} ${fixed(at.y)})">${label(0, 0, plane.callsign, { size: 12, cls: "mo cg", anchor: "middle" })}</g>`
  })

  // the window's frame in its own units, the horizon `horizonShare` of the
  // way down, or what it follows in the centre
  const centre = follow === undefined ? undefined : project(ground(follow[0] ?? tower), kmOfFeet(Math.max(0, (follow[0]?.altitude ?? airport.elevation) - airport.elevation)) + groundUp(camera, ...ground(follow[0] ?? tower)))
  const top = centre === undefined ? horizonY - horizonShare * panel.vh : centre[1] - panel.vh / 2
  const left = centre === undefined ? -panel.vw / 2 : centre[0] - panel.vw / 2
  const pane = `x="${fixed(left)}" y="${fixed(top)}" width="${panel.vw}" height="${panel.vh}" rx="10"`
  const haze = Math.max(0.4, zoom)
  // the binoculars' pan: what they follow kept in the centre at each key
  let pan = ""
  if (centre !== undefined && follow !== undefined) {
    const spots = follow.map(fix => project(ground(fix), kmOfFeet(Math.max(0, fix.altitude - airport.elevation)) + groundUp(camera, ...ground(fix))))
    let last = centre
    const shifts = spots.map(spot => {
      if (spot !== undefined) last = spot
      return [centre[0] - last[0], centre[1] - last[1]] as const
    })
    if (shifts.some(([x, y]) => Math.abs(x) > 0.3 || Math.abs(y) > 0.3)) {
      keyframes += `@keyframes ${name}p{${shifts.map(([x, y], key) => `${whole((key / (shifts.length - 1)) * 100)}%{transform:translate(${fixed(x)}px,${fixed(y)}px)}`).join("")}}.${name}p{animation:${name}p ${whole(seconds)}s linear forwards}`
      pan = ` class="${name}p"`
    }
  }
  const body =
    `<linearGradient id="${name}s" x1="0" x2="0" gradientUnits="userSpaceOnUse" y1="${fixed(horizonY - 0.46 * panel.vh)}" y2="${fixed(horizonY)}"><stop offset="0" stop-color="${light.zenith}"/><stop offset=".75" stop-color="${light.horizon}"/><stop offset="1" stop-color="${light.haze}"/></linearGradient>` +
    `<clipPath id="${name}w"><rect ${pane}/></clipPath><g clip-path="url(#${name}w)"><g${pan}>` +
    `<rect x="-6000" y="-3000" width="12000" height="${fixed(3000 + horizonY + 1)}" fill="url(#${name}s)"/>` +
    `<rect x="-6000" y="${fixed(horizonY)}" width="12000" height="3000" class="gs"/>` +
    `<path class="wt" d="${water}"/><path class="gs" d="${land}"/><path class="gs" d="${field}"/>` +
    `<path class="sl" d="${skyline}"/><rect x="-6000" y="${fixed(horizonY - 26 * haze)}" width="12000" height="${fixed(44 * haze)}" fill="url(#th)"/>` +
    `<path class="ab" d="${apron}"/><path class="tw" d="${taxiways}"/><path class="rn" d="${runways}"/><path class="mk" d="${markings}"/><g class="mk">${centrelines}</g>` +
    lamps +
    craft +
    `</g>` +
    tags +
    `</g>` +
    // its caption in its top corner, over the frame
    (caption === "" ? "" : `<g transform="translate(${fixed(left)} ${fixed(top)})"><rect x="4" y="4" width="${fixed(Math.min(178, caption.length * 7.4 + 16))}" height="19" rx="5" fill="#0b0e12" fill-opacity=".85"/>${label(12, 18, caption, { size: 12, cls: "mo", fill: "#f1f5f9" })}</g>`) +
    `<rect ${pane} class="cf"/>`
  return { vw: panel.vw, vh: panel.vh, viewBox: `${fixed(left)} ${fixed(top)} ${panel.vw} ${panel.vh}`, body }
}

  const cab = lookOut(CAB, heading, half, CAB_HORIZON, "", false)
  // the binoculars: on a plane on final, the nearest still 1.5 nm out (so its
  // approach fills the span), else the nearest, else one in its landing roll;
  // with none, on the touchdown zone
  const arrivals = planes
    .map(plane => {
      const fix = predict(plane, now, airport)
      return { plane, fix, final: fix.isGround ? undefined : approachOf({ ...plane, ...fix }, airport) }
    })
    .filter(({ fix, final }) => final !== undefined || fix.phase === "landing")
    .sort((a, b) => (a.final?.along ?? 0) - (b.final?.along ?? 0))
  const landing = arrivals.find(each => (each.final?.along ?? 0) >= 1.5) ?? arrivals.find(each => each.final !== undefined) ?? arrivals[0]
  const end = airport.runways.flatMap(runway => [[runway.a, runway.b] as const, [runway.b, runway.a] as const]).find(([from]) => from.ident === inUse[0]) ?? (airport.runways[0] === undefined ? undefined : ([airport.runways[0].a, airport.runways[0].b] as const))
  const touchdown = end === undefined ? undefined : { ...travel(end[0], bearingOf(end[0], end[1]), Math.min(0.6, distanceKm(end[0], end[1]) / 3)), altitude: airport.elevation }
  // Followed over the last INSET_ENTRY_KM of its final, so the binoculars
  // stay zoomed in: until it gets there they wait where it will come in,
  // and once it is down they hold where it touched, so it rolls out of the
  // frame rather than swing it round. One already rolling is held where it is.
  const flown = landing === undefined ? [] : timesOf(INSET_KEYS).map(ms => predict(landing.plane, ms, airport))
  const final = landing?.final
  const entry = final === undefined ? undefined : { ...travel(final.end, final.heading + 180, INSET_ENTRY_KM), altitude: airport.elevation + (INSET_ENTRY_KM * 1000 * Math.tan(3 * RAD)) / 0.3048 }
  const down = flown.findIndex(fix => fix.isGround)
  const followed =
    landing === undefined
      ? touchdown === undefined
        ? undefined
        : [touchdown]
      : final === undefined || entry === undefined
        ? flown.slice(0, 1)
        : flown.map((fix, key) => (down >= 0 && key >= down ? (flown[down] ?? fix) : distanceKm(fix, final.end) > INSET_ENTRY_KM ? entry : fix))
  // zoomed so the frame is INSET_SPAN_KM across at the mean of the plane's distances over the span
  const near = followed === undefined || landing === undefined ? undefined : Math.sqrt(distanceKm(tower, followed[0] ?? tower) * distanceKm(tower, followed[followed.length - 1] ?? tower))
  // and no closer than keeps the whole of its path within INSET_PAN of the middle
  const sweep = followed === undefined ? 0 : Math.min(80, Math.max(0, ...followed.map(fix => Math.abs(angleDiff(bearingOf(tower, fix), bearingOf(tower, followed[0] ?? tower))))))
  const widest = Math.atan(((INSET.vw / 2) * Math.tan(sweep * RAD)) / INSET_PAN) / RAD
  const zoomed = near === undefined ? INSET_HALF : clamp(Math.max(widest, Math.atan(INSET_SPAN_KM / 2 / Math.max(0.3, near)) / RAD), 0.3, INSET_HALF)
  const caption = landing === undefined ? (inUse[0] === undefined ? "touchdown zone" : `touchdown ${inUse[0]}`) : `${landing.plane.callsign || "landing"} · ${landing.fix.isGround ? "landing roll" : "final"}`
  const inset = followed === undefined ? undefined : lookOut(INSET, bearingOf(tower, followed[0] ?? tower), zoomed, 0.3, "i", true, followed, caption)

  const css =
    FONTS +
    `.gs{fill:${light.grass}}.wt{fill:${light.sea}}.rn{fill:${light.asphalt}}.tw{fill:${mix(light.asphalt, light.grass, 0.25)}}.mk{fill:${mix("#f4f4f0", light.asphalt, light.lamps * 0.6)}}.ty{stroke:#e0b43a;stroke-width:1;stroke-opacity:${fixed(0.8 - light.lamps * 0.4, 2)}}` +
    `.ab{fill:${mix(mix(light.asphalt, "#b9bec4", 0.55), "#2c2820", light.lamps * 0.85)}}.sl{fill:${mix(light.haze, light.grass, 0.55)}}.pb{fill:${mix("#e8ecef", light.asphalt, light.lamps * 0.75)};stroke:${mix("#2a2f36", "#000000", light.lamps)};stroke-width:2.4}.pw{fill:${mix("#b8c0c8", light.asphalt, light.lamps * 0.75)}}.dt{fill:${mix("#2a2f36", "#fff6d8", light.lamps)}}` +
    keyframes +
    towerConsoleCss +
    `.kc{fill:none;stroke:#f5b041}.cf{fill:none;stroke:#2b3036;stroke-width:3}.cg{fill:#f1f5f9;stroke:#0b0e12;stroke-width:3px;stroke-linejoin:round;paint-order:stroke}` +
    REDUCED
  const defs =
    `<linearGradient id="th" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${light.haze}" stop-opacity="0"/><stop offset=".55" stop-color="${light.haze}" stop-opacity=".8"/><stop offset="1" stop-color="${light.haze}" stop-opacity="0"/></linearGradient>` +
    `<radialGradient id="ll"><stop offset="0" stop-color="#ffffff" stop-opacity="1"/><stop offset=".18" stop-color="#fff6d8" stop-opacity=".7"/><stop offset="1" stop-color="#fff6d8" stop-opacity="0"/></radialGradient>` +
    `<clipPath id="rc"><circle cx="100" cy="128" r="92"/></clipPath>`
  const strips = stripsOf(airport, planes, routes, now)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${css}</style><defs>${defs}</defs>` +
    towerFrame() +
    // the display, the note on the chosen flight when the cab cannot see it, the
    // cab's window and the binoculars, one block in the right gutter; the
    // radar over the strips, one in the left
    stacked(79, 13, [towerHeader(data, airport, inUse, now), ...(chosen === undefined || drawn.has(chosen) ? [] : [chosenNote(whereIs(chosen, airport, now, planes))]), cab, ...(inset === undefined ? [] : [inset])]) +
    stacked(11, 14, [radarScope(airport, planes, now, seconds), stripBay(strips, chosen)], 12) +
    `</svg>`
  )
}

export const WIDE = /^(A3[3-5]\d|A38\d|B74\d|B76\d|B77\w|B78\d|MD11)$/
// The planes in the cab's view, 100 units a wingspan, wheels at 0 (the
// spotter's camera draws them too, hooks/air-spotter.ts).
export const SIDE_VIEW =
  `<path class="pb" d="M-50-10C-46-14-30-15 20-15C36-15 46-13 52-8C54-6 53-3 49-2L-44-2C-48-3-50-6-50-10Z"/>` +
  `<path class="pb" d="M-48-11L-44-34L-36-34L-28-13Z"/><path class="pw" d="M-6-7L16-7L10-1L-12-1Z"/><path class="pw" d="M46-11L49-11L49-9L46-9Z"/><path class="pw" d="M-2 0H2V3H-2ZM34 0H38V3H34Z"/>`
export const FRONT_VIEW =
  `<path class="pb" d="M-50-9L-8-12L8-12L50-9L50-7L8-6L-8-6L-50-7Z"/><circle class="pb" cx="0" cy="-10" r="7"/>` +
  `<circle class="pw" cx="-17" cy="-5" r="4.5"/><circle class="pw" cx="17" cy="-5" r="4.5"/><path class="pb" d="M-1.5-16L0-31L1.5-16Z"/><path class="pw" d="M-2-1H2V2H-2Z"/>`
export const BACK_VIEW =
  `<path class="pb" d="M-50-9L-8-12L8-12L50-9L50-7L8-6L-8-6L-50-7Z"/><circle class="pb" cx="0" cy="-10" r="6"/>` +
  `<path class="pb" d="M-15-15L15-15L15-13L-15-13Z"/><path class="pb" d="M-2-14L0-34L2-14Z"/><circle class="pw" cx="-17" cy="-5" r="4"/><circle class="pw" cx="17" cy="-5" r="4"/>`

// The hull of a few points, for the field's outline.
export function convexHull(points: readonly Point2[]): Point2[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (sorted.length < 3) return sorted
  const turn = (o: Point2, a: Point2, b: Point2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: Point2[] = []
  for (const point of sorted) {
    while (lower.length >= 2 && turn(lower[lower.length - 2] ?? point, lower[lower.length - 1] ?? point, point) <= 0) lower.pop()
    lower.push(point)
  }
  const upper: Point2[] = []
  for (const point of [...sorted].reverse()) {
    while (upper.length >= 2 && turn(upper[upper.length - 2] ?? point, upper[upper.length - 1] ?? point, point) <= 0) upper.pop()
    upper.push(point)
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)]
}

// The cab round its window: the console's dark, the whole window over, so
// nothing but the window and the gutters' displays is the view.
function towerFrame(): string {
  return (
    `<defs><linearGradient id="cn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1c2127"/><stop offset="1" stop-color="#0d1013"/></linearGradient></defs>` +
    `<rect width="100%" height="100%" fill="url(#cn)"/>`
  )
}

const towerConsoleCss = `@keyframes sw{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}.sw{transform-origin:100px 128px;animation:sw 6s linear infinite}.rs{fill:none;stroke:#2f6b4f;stroke-width:1}.rb{fill:#7dffb0}.rg2{fill:#3f8f63}.rr{stroke:#3a7a58;stroke-width:2;stroke-linecap:round}`
// The radar over the strips in the left gutter; the display over the cab's
// window in the right.
const SCOPE: Panel = { x: 11, y: 9, width: 14, height: 37, vw: 200, vh: 222 }
const STRIPS: Panel = { x: 11, y: 49, width: 14, height: 37, vw: 186, vh: 222 }
const HEADER: Panel = { x: 79, y: 9, width: 13, height: 14, vw: 186, vh: 116 }

// The radar scope set in the console: 15 nm round the field, north up, the
// runways to scale, every plane a blip with its tag, a sweep going round.
function radarScope(airport: Airport, planes: readonly Plane[], now: number, seconds: number): Piece {
  const radius = 92
  const perNm = radius / 15
  const at = (point: LatLon): Point2 => {
    const [east, north] = localKm(airport, point)
    return [100 + (east / KM_PER_NM) * perNm, 128 - (north / KM_PER_NM) * perNm]
  }
  let runways = ""
  for (const runway of airport.runways) {
    const [ax, ay] = at(runway.a)
    const [bx, by] = at(runway.b)
    runways += `<path d="M${fixed(ax)} ${fixed(ay)}L${fixed(bx)} ${fixed(by)}" class="rr"/>`
  }
  let blips = ""
  let css = ""
  // the planes in the air first, then at most a dozen on the ground
  const inRange = [...planes].map(plane => ({ plane, km: distanceKm(airport, plane) })).filter(each => each.km < 15 * KM_PER_NM * 1.1).sort((a, b) => a.km - b.km)
  const near = [...inRange.filter(each => !each.plane.isGround).slice(0, 24), ...inRange.filter(each => each.plane.isGround).slice(0, 12)]
  // each tag beside its blip, right or left, wherever it overlaps no other
  const tagged: [number, number, number, number][] = []
  near.forEach((each, index) => {
    const from = at(predict(each.plane, now, airport))
    const to = at(predict(each.plane, now + seconds * 1000, airport))
    const moves = Math.hypot(to[0] - from[0], to[1] - from[1]) > 0.3
    if (moves) css += `@keyframes b${index}{from{transform:translate(${fixed(from[0])}px,${fixed(from[1])}px)}to{transform:translate(${fixed(to[0])}px,${fixed(to[1])}px)}}.b${index}{animation:b${index} ${whole(seconds)}s linear forwards}`
    const wide = Math.max(each.plane.callsign.length, 4) * 7.3
    const boxOf = (side: "start" | "end"): [number, number, number, number] => (side === "start" ? [from[0] + 4, from[1] - 15, from[0] + 6 + wide, from[1] + 12] : [from[0] - 6 - wide, from[1] - 15, from[0] - 4, from[1] + 12])
    const fits = (box: [number, number, number, number]) => box[0] >= 6 && box[2] <= 194 && box[1] >= 30 && box[3] <= 218 && tagged.every(other => box[2] < other[0] || box[0] > other[2] || box[3] < other[1] || box[1] > other[3])
    const side = !each.plane.isGround && each.plane.callsign !== "" && tagged.length < 6 ? (["start", "end"] as const).find(option => fits(boxOf(option))) : undefined
    if (side !== undefined) tagged.push(boxOf(side))
    const dx = side === "end" ? -6 : 6
    const tag = side !== undefined ? label(dx, -4, each.plane.callsign, { size: 12, cls: "mo", fill: "#a8f5c8", anchor: side }) + label(dx, 9, String(Math.max(0, Math.round((each.plane.altitude - airport.elevation) / 100))).padStart(3, "0") + arrow(each.plane.rate), { size: 12, cls: "mo", fill: "#6fbf92", anchor: side }) : ""
    blips += `<g${moves ? ` class="b${index}"` : ""} transform="translate(${fixed(from[0])} ${fixed(from[1])})"><rect x="-2.5" y="-2.5" width="5" height="5" class="${each.plane.isGround ? "rg2" : "rb"}"/>${tag}</g>`
  })
  const body =
    `<style>${css}</style><rect x="0" y="0" width="200" height="222" rx="10" fill="#07110c"/><rect x="0.5" y="0.5" width="199" height="221" rx="10" fill="none" stroke="#24382d"/>` +
    label(12, 20, `RADAR · ${airport.iata || airport.code} · 15 NM`, { size: 12, cls: "mo", fill: "#6fbf92" }) +
    `<circle cx="100" cy="128" r="${radius}" fill="#0a1a12"/><circle cx="100" cy="128" r="${fixed(radius / 3)}" class="rs"/><circle cx="100" cy="128" r="${fixed((radius * 2) / 3)}" class="rs"/><circle cx="100" cy="128" r="${radius}" class="rs"/>` +
    `<g clip-path="url(#rc)">${runways}<g class="sw"><path d="M100 128L100 36" stroke="#5fd09a" stroke-opacity=".8" stroke-width="1.5"/><path d="M100 128L92 36.4" stroke="#5fd09a" stroke-opacity=".35"/><path d="M100 128L84 37.4" stroke="#5fd09a" stroke-opacity=".15"/></g>${blips}</g>`
  return { vw: SCOPE.vw, vh: SCOPE.vh, body }
}

// The strips the bay shows: the nearest arrivals and departures, three of
// each when both have them, arrivals first. The pickers' "On screen now"
// lists the same (hooks/now.ts).
// The bay's six strips: arrivals first, at least three departures when there
// are; the chosen flight's strip always among them, in its own half.
export function bayRows(strips: { arrivals: readonly Strip[]; departures: readonly Strip[] }, chosen?: string): Strip[] {
  const most = 6
  const arrivals = strips.arrivals.slice(0, Math.max(most - Math.min(3, strips.departures.length), 3))
  const departures = strips.departures.slice(0, most - arrivals.length)
  const rows = [...arrivals, ...departures]
  const own = chosen === undefined || rows.some(row => row.plane.callsign === chosen) ? undefined : [...strips.arrivals, ...strips.departures].find(row => row.plane.callsign === chosen)
  if (own === undefined) return rows
  const half = own.isArrival ? arrivals : departures
  if (half.length > 0) half[half.length - 1] = own
  else if (own.isArrival) arrivals.splice(Math.max(0, arrivals.length - 1), 1, own)
  else departures.splice(Math.max(0, departures.length - 1), 1, own)
  return [...arrivals, ...departures].slice(0, most)
}

// The planes the tower shows at a moment: the simulated flow when there is no
// live traffic, and the airport they are round.
export function towerTraffic(data: AirData, air: AirWorld, context: Context): { airport?: Airport; planes: readonly Plane[]; routes: Readonly<Record<string, Route>> } {
  const airport = (data.airport === undefined ? undefined : air.byCode.get(data.airport)) ?? towerOf(air, airSettingsOf(context.settings), context.place)
  if (airport === undefined) return { planes: [], routes: {} }
  return data.status === "simulated" ? { airport, planes: simulatedTower(airport, context.now), routes: {} } : { airport, planes: data.traffic, routes: data.routes }
}

// The strip bay, the chosen flight's strip outlined and marked ●.
function stripBay(strips: { arrivals: Strip[]; departures: Strip[] }, chosen?: string): Piece {
  const rows = bayRows(strips, chosen)
  let body = `<rect x="0" y="0" width="186" height="222" rx="10" fill="#15191e"/>` + label(10, 16, `ARR ${strips.arrivals.length} · DEP ${strips.departures.length}`, { size: 12, cls: "mo", fill: "#c7cfd8", spacing: 0.6 })
  rows.forEach((strip, index) => {
    const y = 23 + index * 33
    const paper = strip.isArrival ? "#efe2c4" : "#d5e8dc"
    const band = strip.isArrival ? "#c98a1c" : "#2f8f66"
    body +=
      `<rect x="6" y="${y}" width="174" height="30" rx="3" fill="${paper}"/><rect x="6" y="${y}" width="6" height="30" rx="2" fill="${band}"/>` +
      label(17, y + 13, strip.plane.callsign.slice(0, 8), { size: 13, cls: "mo", fill: "#1c1f24", weight: 700 }) +
      (strip.other === "" ? "" : label(124, y + 13, `${strip.isArrival ? "fr" : "to"} ${strip.other}`, { size: 12, cls: "mo", fill: "#3b4048", anchor: "end" })) +
      label(176, y + 13, strip.plane.type.slice(0, 4) || "—", { size: 12, cls: "mo", fill: "#3b4048", anchor: "end" }) +
      label(17, y + 26, strip.words.slice(0, 21), { size: 12, cls: "mo", fill: "#3b4048" }) +
      (strip.plane.callsign === chosen ? `<rect x="5" y="${y - 1}" width="176" height="32" rx="4" fill="none" stroke="#f5b041" stroke-width="2.5"/>` + label(176, y + 26, "●", { size: 12, fill: "#b9770e", anchor: "end" }) : "")
  })
  if (rows.length === 0) body += label(93, 110, "no traffic now", { size: 12, cls: "mo", fill: "#8a939d", anchor: "middle" })
  return { vw: STRIPS.vw, vh: STRIPS.vh, body }
}

// Under the display, where the chosen flight is when the cab cannot see it.
const NOTE: Panel = { x: 79, y: 25, width: 13, height: 6, vw: 186, vh: 52 }
function chosenNote(words: string): Piece {
  const lines = wrap(words, 26, 2)
  const body = `<rect x="0" y="0" width="186" height="${lines.length > 1 ? 52 : 32}" rx="8" fill="#0b0e12" fill-opacity=".9"/>` + lines.map((line, index) => label(12, 21 + index * 18, line, { size: 12, fill: "#f5b041" })).join("")
  return { vw: NOTE.vw, vh: lines.length > 1 ? 52 : 32, body }
}

// The display hung over the right gutter: the field, the time, the runways in use.
function towerHeader(data: AirData, airport: Airport, runways: readonly string[], now: number): Piece {
  const status = statusWords(data, now)
  const body =
    `<rect x="0" y="0" width="186" height="116" rx="8" fill="#0b0e12" fill-opacity=".9"/><rect x="0.5" y="0.5" width="185" height="115" rx="8" fill="none" stroke="#2b3340"/>` +
    label(12, 30, airport.iata || airport.code, { size: 24, weight: 700, fill: "#f1f5f9" }) +
    label(174, 30, "TOWER", { size: 12, fill: "#9aa5b4", anchor: "end", spacing: 1.2 }) +
    label(12, 50, `${(airport.city || airport.name).slice(0, 16)} · ${utcClock(now)}`, { size: 12, fill: "#cbd5e1" }) +
    label(12, 70, runways.length === 0 ? `${airport.runways.length} runways` : `landing ${runways.join(" ")}`.slice(0, 26), { size: 12, fill: "#cbd5e1" }) +
    label(12, 92, status.mark, { size: 12, weight: 600, fill: "#f5b041", spacing: 1 }) +
    label(12, 108, (status.note === "" ? "adsb.lol (ODbL)" : status.note).slice(0, 27), { size: 12, fill: "#9aa5b4" })
  return { vw: HEADER.vw, vh: HEADER.vh, body }
}

// ---------- the five views ----------

export function renderAir(view: AirView, data: AirData, air: AirWorld, context: Context): string {
  if (view === "path") return renderPath(data, air, context)
  if (view === "map") return renderFollow(data, air, context)
  if (view === "cockpit") return renderCockpit(data, air, context)
  if (view === "spotter") return renderSpotter(data, air, context)
  return renderTower(data, air, context)
}

// The window a view asks for: the maps follow the look; the cockpit, the
// tower and the spotter are light while the Sun is up where they are, dark
// from dusk.
export function airWindow(view: AirView, data: AirData, air: AirWorld, context: Context): "light" | "dark" | undefined {
  if (view === "path" || view === "map") return undefined
  const now = context.now
  let where: LatLon | undefined
  if (view === "cockpit") where = shownFlight(data, air, context.place, now).plane
  else if (view === "spotter") where = spotterAirport(data, air, context)
  else where = (data.airport === undefined ? undefined : air.byCode.get(data.airport)) ?? towerOf(air, airSettingsOf(context.settings), context.place)
  if (where === undefined) return undefined
  return sunAt(now, where)[0] > -4 ? "light" : "dark"
}
