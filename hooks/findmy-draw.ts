// Find My: around you, drawn (hooks/findmy.ts has the model). A map, north
// up, over the whole of the window the chat leaves visible: each person a dot
// where they are, with their name, distance and how fresh it is; a bubble with
// a count where too many stand together to name; anyone beyond the map a mark
// on its edge pointing their way, counted at the top. Rings round the person
// are a scale and nothing more. The view (hooks/findmy.ts viewsOf) sets where
// the map looks: fitted views are scaled to the map and set as far right as
// they go, so their people sit in or near the right gutter; "Around you" keeps
// its rings in the gutter. The land is the offline Natural Earth coast. The
// left gutter lists the people, those in view first; the person's own devices
// and AirTags, when asked for, are a quieter group with a card of their own.
// Nothing moves but one slow ring round the person.

import type { FeedContext } from "./feeds"
import { RAD } from "./earth"
import type { EarthWorld, LatLon } from "./earth"
import { bearingOf, distanceKm } from "./air"
import { BAND, REDUCED, fit, fixed, listCard, nested, palette, simplify, text, widthOf, wrapTo } from "./earth-draw"
import type { Panel, Row } from "./earth-draw"
import { hashOf } from "./earth"
import { MI_KM, NEARBY_KM, findMySettingsOf, freshness, isHidden, milesWords, noteOf, sceneOf, stateNote, waitingWords } from "./findmy"
import type { FindMyData, Kind, Placed, Places } from "./findmy"

type Look = FeedContext["look"]

// The map's panel fills the right gutter (src/AGENT-RULES.md); its land
// reaches past it to the window's edges. The disk's middle and radius, in its units.
export const MAP: Panel = { x: 79, y: 9, width: 13, height: 77, vw: 186, vh: 640 }
export const LIST: Panel = { x: 11, y: 9, width: 14, height: 77, vw: 200, vh: 640 }
const CX = 93
const CY = 134
const DISK = 88
// How far the land is drawn, in the panel's units: past every edge of the window.
const BOX = { left: -1800, top: -320, right: 480, bottom: 1040 }
// The map people are drawn on, in the panel's units: from just right of the
// left gutter's list to the right gutter's edge, from under the title bar to
// above the message box, at every window shape src/AGENT-RULES.md names
// (the panel's scale is set by the gutter's width).
export const FRAME = { left: -760, top: -40, right: 182, bottom: 600 }
const FRAME_Y = (FRAME.top + FRAME.bottom) / 2
// dots closer than this, in units, are one crowd; a crowd of CROWD_MOST or more is a bubble
const CROWD_UNITS = 10
const CROWD_MOST = 4
const LABELS_MOST = 16
const HEAD = 96

const NICE = [0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.75, 1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000, 2500, 3000]
// The outer ring, in miles: round enough to read, wide enough for the people
// near the middle, without one far straggler shrinking everyone else to a dot.
export function reachOf(miles: readonly number[]): number {
  const far = [...miles].filter(each => Number.isFinite(each) && each > 0.02).sort((a, b) => a - b)
  let reach = 1
  if (far.length > 0) {
    const near = far.filter(each => each <= 30)
    if (near.length === 0) reach = (far[0] ?? 1) * 1.25
    else {
      const most = near[near.length - 1] ?? 1
      const p75 = near[Math.floor((near.length - 1) * 0.75)] ?? most
      reach = (near.length >= 4 && most > 3 * p75 ? p75 * 1.25 : most * 1.12)
    }
  }
  return niceUp(reach)
}
export const niceUp = (miles: number): number => NICE.find(each => each >= miles) ?? 3000

const short = (name: string): string => {
  if (name.startsWith("+")) return name
  const words = name.split(/\s+/).filter(Boolean)
  return words.length > 1 && !/[’']s\b/.test(name) ? `${words[0]} ${(words[words.length - 1] ?? "").charAt(0)}.` : name
}
// The marks' colors (hooks/earth-draw.ts): blue for the person, as Find My draws them, amber for items and grey
// for devices, so the people take the rest.
const PERSON_COLORS = [1, 3, 5, 6, 7]
export const colorOf = (placed: Placed): number => (placed.kind === "device" ? 4 : placed.kind === "item" ? 2 : PERSON_COLORS[hashOf(placed.thing.name) % PERSON_COLORS.length] ?? 0)
// Fresher is bolder; a position of unknown age (Find My paused) sits between.
function opacityOf(placed: Placed, readAt: number, now: number): number {
  const minutes = freshness(placed.thing, readAt, now).minutes
  if (minutes === undefined) return 0.7
  return minutes <= 15 ? 1 : minutes <= 60 ? 0.8 : minutes <= 360 ? 0.6 : 0.45
}

type Box = [number, number, number, number]
const overlaps = (a: Box, b: Box): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]

const FONTS =
  "text{font-family:ui-sans-serif,system-ui,-apple-system,Helvetica,Arial,sans-serif;font-size:13px}" +
  ".th{font-size:15px;font-weight:700;letter-spacing:.09em}.ts{font-size:12px;font-weight:600;letter-spacing:.05em}.tb{font-size:13px}.tn{font-size:12px}.tl{font-size:11px;font-weight:600}.tq{font-size:15px;font-weight:700}.tz{font-size:10px}.tk{font-size:10px;font-weight:600}.ty{font-size:9px}.b6{font-weight:600}"
const OWN =
  ".rg{fill:none;stroke-width:.9;stroke-dasharray:3 3}.lb{fill-opacity:.82}.lf{stroke:none}.dk{fill-opacity:.5}.me{stroke-width:1.6}.ab{fill:none;stroke-width:1;stroke-dasharray:2 2}.hl{fill:none;stroke-width:1.4}" +
  ".pu{fill:none;stroke-width:1.3;opacity:.35;transform-box:fill-box;transform-origin:center;animation:fp 4.8s ease-out infinite}@keyframes fp{0%{transform:scale(.3);opacity:.7}100%{transform:scale(1);opacity:0}}" +
  ".sc{opacity:.55}.kc.pu,.kc.ab,.kc.hl{fill:none}.bb{stroke-width:1.2;fill-opacity:.95}"

const pathOf = (points: readonly [number, number][]): string => (points.length < 3 ? "" : `M${points.map(([x, y]) => `${fixed(x, 0)} ${fixed(y, 0)}`).join(" ")}Z`)

// Sutherland-Hodgman against the land's box, as the follow map does.
function clip(points: readonly [number, number][], box: typeof BOX): [number, number][] {
  const at = (a: [number, number], b: [number, number], share: number): [number, number] => [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share]
  const edges: { inside: (p: [number, number]) => boolean; cross: (a: [number, number], b: [number, number]) => [number, number] }[] = [
    { inside: p => p[0] >= box.left, cross: (a, b) => at(a, b, (box.left - a[0]) / (b[0] - a[0])) },
    { inside: p => p[0] <= box.right, cross: (a, b) => at(a, b, (box.right - a[0]) / (b[0] - a[0])) },
    { inside: p => p[1] >= box.top, cross: (a, b) => at(a, b, (box.top - a[1]) / (b[1] - a[1])) },
    { inside: p => p[1] <= box.bottom, cross: (a, b) => at(a, b, (box.bottom - a[1]) / (b[1] - a[1])) },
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

export type DrawInput = {
  data: FindMyData | undefined
  settings: Readonly<Record<string, unknown>>
  place: LatLon
  places: Places
  world?: EarthWorld
  look: Look
  now: number
}

// Where the map looks and at what scale: a point on the ground, the panel point it sits at, and units a mile.
export type Camera = { middle: LatLon; x: number; y: number; perMile: number }
// East and north of an origin, in miles, as an azimuthal map draws them: true distance and direction at any range.
export function eastNorth(origin: LatLon, point: LatLon): [number, number] {
  const miles = distanceKm(origin, point) / MI_KM
  if (miles < 1e-9) return [0, 0]
  const bearing = bearingOf(origin, point) * RAD
  return [miles * Math.sin(bearing), miles * Math.cos(bearing)]
}
// A box round the points (and the guess), scaled to fill the map and set against its right edge.
export function fitted(guess: LatLon, points: readonly LatLon[], leastHalf: number): Camera {
  let west = 0
  let east = 0
  let south = 0
  let north = 0
  for (const point of points) {
    const [e, n] = eastNorth(guess, point)
    west = Math.min(west, e)
    east = Math.max(east, e)
    south = Math.min(south, n)
    north = Math.max(north, n)
  }
  const halfWide = Math.max(leastHalf, (east - west) / 2)
  const halfTall = Math.max(leastHalf, (north - south) / 2)
  const [middleEast, middleNorth] = [(east + west) / 2, (north + south) / 2]
  const perMile = 0.88 * Math.min((FRAME.right - FRAME.left) / (2 * halfWide), (FRAME.bottom - FRAME.top) / (2 * halfTall))
  // the map stays drawn round the guess, where the box was measured (an azimuthal map bends away from its
  // middle), and the guess moves so the box's middle sits where it should
  return { middle: guess, x: FRAME.right - 14 - halfWide * perMile - middleEast * perMile, y: FRAME_Y + middleNorth * perMile, perMile }
}
const NICE_DOWN = (miles: number): number => [...NICE].reverse().find(each => each <= miles) ?? NICE[0] ?? 0.1

export function renderFindMy(input: DrawInput): string {
  const { data, now } = input
  const settings = findMySettingsOf(input.settings)
  const hidden = isHidden(data, settings)
  const scene = sceneOf(data, settings, input.place, input.places)
  const file = data?.file
  const readAt = file?.at ?? now
  const placedPeople = scene.people.filter(each => each.at !== undefined)
  const onMap = [...scene.people, ...scene.devices, ...scene.items].filter(each => each.at !== undefined)

  // ---- the camera, from the view
  const view = scene.view
  let camera: Camera
  let rings: number
  if (view.kind === "around") {
    const reach = reachOf((scene.people.length > 0 ? scene.people : onMap).map(each => (each.at === undefined ? Infinity : distanceKm(scene.middle, each.at) / MI_KM)))
    camera = { middle: scene.middle, x: CX, y: CY, perMile: DISK / reach }
    rings = reach
  } else {
    const within = view.kind === "nearby" ? placedPeople.filter(each => distanceKm(scene.centre, each.at ?? scene.centre) <= NEARBY_KM) : placedPeople
    camera =
      view.middle !== undefined && view.reach !== undefined
        ? fitted(view.middle, [], view.reach)
        : fitted(scene.centre, [scene.centre, ...within.map(each => each.at ?? scene.centre)], 0.6)
    if (scene.focus?.at !== undefined) camera = { ...camera, middle: scene.focus.at }
    rings = NICE_DOWN(DISK / camera.perMile)
  }
  const { perMile } = camera
  const toUnits = (point: LatLon): [number, number] => {
    const [east, north] = eastNorth(camera.middle, point)
    return [camera.x + east * perMile, camera.y - north * perMile]
  }
  const inFrame = ([x, y]: [number, number]): boolean => x >= FRAME.left + 6 && x <= FRAME.right - 6 && y >= FRAME.top + 6 && y <= FRAME.bottom - 6

  // ---- the land, as scenery out to the window's edges
  const reachMiles = Math.max(...[BOX.left, BOX.right].flatMap(x => [BOX.top, BOX.bottom].map(y => Math.hypot(x - camera.x, y - camera.y)))) / perMile
  const reachDeg = (reachMiles * MI_KM) / 111
  let land = ""
  for (const ring of input.world?.air.land ?? []) {
    if (reachDeg < 60) {
      if (ring.north < camera.middle.lat - reachDeg || ring.south > camera.middle.lat + reachDeg) continue
      const lonReach = reachDeg / Math.max(0.2, Math.cos(camera.middle.lat * RAD))
      if (lonReach < 180 && (ring.east < camera.middle.lon - lonReach || ring.west > camera.middle.lon + lonReach)) continue
    }
    const points: [number, number][] = []
    for (let at = 0; at + 1 < ring.points.length; at += 2) points.push(toUnits({ lon: ring.points[at] ?? 0, lat: ring.points[at + 1] ?? 0 }))
    const cut = clip(points, BOX)
    if (cut.length < 3) continue
    const thin = simplify([...cut, cut[0] ?? [0, 0]], 0.9)
    if (thin.length < 4) continue
    land += pathOf(thin.slice(0, -1))
  }

  // ---- the person, the crowds and everyone else
  // the gutter's head (the view's name, how many are farther away) is never covered
  const taken: Box[] = [[0, -40, MAP.vw, 36]]
  const free = (box: Box) => box[0] >= FRAME.left && box[2] <= FRAME.right && box[1] >= FRAME.top && box[3] <= FRAME.bottom && !taken.some(other => overlaps(box, other))
  const meUnits = toUnits(scene.centre)
  const meInside = inFrame(meUnits)
  // the edge of the map where a line from its middle toward a point leaves it
  const edgeOf = ([x, y]: [number, number]): { at: [number, number]; angle: number } => {
    const dx = x - camera.x
    const dy = y - camera.y
    const inset = 8
    const ts = [dx > 0 ? (FRAME.right - inset - camera.x) / dx : dx < 0 ? (FRAME.left + inset - camera.x) / dx : Infinity, dy > 0 ? (FRAME.bottom - inset - camera.y) / dy : dy < 0 ? (FRAME.top + inset - camera.y) / dy : Infinity]
    const t = Math.max(0, Math.min(...ts))
    return { at: [camera.x + dx * t, camera.y + dy * t], angle: (Math.atan2(dx, -dy) / RAD + 360) % 360 }
  }
  const meAt: [number, number] = meInside ? meUnits : edgeOf(meUnits).at
  const me = `<circle class="kc k0 pu" cx="${fixed(meAt[0])}" cy="${fixed(meAt[1])}" r="18"/><circle class="pg" cx="${fixed(meAt[0])}" cy="${fixed(meAt[1])}" r="7.4"/><circle class="kc k0 me" cx="${fixed(meAt[0])}" cy="${fixed(meAt[1])}" r="5.2"/>`
  taken.push([meAt[0] - 8, meAt[1] - 8, meAt[0] + 8, meAt[1] + 8])

  // the rings: a scale round the person, nothing more
  let disk = ""
  if (meInside) {
    const [rx, ry] = meAt
    const outer = rings * perMile
    disk += `<circle class="ru rg" cx="${fixed(rx)}" cy="${fixed(ry)}" r="${fixed(outer)}"/><circle class="ru rg" cx="${fixed(rx)}" cy="${fixed(ry)}" r="${fixed(outer / 2)}"/>`
    disk += `<path class="ru" stroke-width=".8" d="M${fixed(rx)} ${fixed(ry - outer - 4)}V${fixed(ry - outer + 4)}"/>` + text(rx, ry - outer - 7, "N", { cls: "tz tm", anchor: "middle" })
    disk += text(rx + 3, ry - outer + 10, milesWords(rings), { cls: "tz tm" }) + text(rx + 3, ry - outer / 2 + 10, milesWords(rings / 2), { cls: "tz tm" })
  }

  const freshMinutes = (placed: Placed): number => freshness(placed.thing, readAt, now).minutes ?? 24 * 60
  const priority = (a: Placed, b: Placed): number => {
    const focus = (each: Placed) => (scene.focus?.thing.name === each.thing.name ? 0 : 1)
    return focus(a) - focus(b) || (a.miles ?? Infinity) - (b.miles ?? Infinity) || freshMinutes(a) - freshMinutes(b)
  }
  type Dot = { placed: Placed; x: number; y: number }
  const dots: Dot[] = []
  let farther = 0
  let edges = ""
  for (const placed of [...scene.people].sort(priority)) {
    if (placed.at === undefined) continue
    let [x, y] = toUnits(placed.at)
    // with the person: beside the person's own mark, not on it
    if (placed.how === "centre" && meInside) {
      const turn = ((hashOf(placed.thing.name) % 360) * Math.PI) / 180
      x = meAt[0] + Math.cos(turn) * 10
      y = meAt[1] + Math.sin(turn) * 10
    }
    if (inFrame([x, y])) {
      dots.push({ placed, x, y })
      continue
    }
    farther++
    const edge = edgeOf([x, y])
    edges += `<path class="kc k${colorOf(placed)}" opacity="${fixed(opacityOf(placed, readAt, now), 2)}" transform="translate(${fixed(edge.at[0])} ${fixed(edge.at[1])}) rotate(${fixed(edge.angle, 0)})" d="M0-6 3 2.6 0 .8-3 2.6Z"/>`
  }
  // crowds: each dot joins the first crowd it stands within CROWD_UNITS of, in priority order; the one in focus stands alone
  const crowds: { x: number; y: number; members: Dot[] }[] = []
  for (const dot of dots) {
    const isFocus = scene.focus?.thing.name === dot.placed.thing.name
    const crowd = isFocus ? undefined : crowds.find(each => each.members[0]?.placed.thing.name !== scene.focus?.thing.name && Math.hypot(each.x - dot.x, each.y - dot.y) < CROWD_UNITS)
    if (crowd === undefined) crowds.push({ x: dot.x, y: dot.y, members: [dot] })
    else crowd.members.push(dot)
  }
  let marks = ""
  let bubbles = ""
  const single: Dot[] = []
  for (const crowd of crowds) {
    if (crowd.members.length < CROWD_MOST) {
      single.push(...crowd.members)
      continue
    }
    let x = crowd.members.reduce((sum, each) => sum + each.x, 0) / crowd.members.length
    let y = crowd.members.reduce((sum, each) => sum + each.y, 0) / crowd.members.length
    // never under the person's own mark
    if (Math.hypot(x - meAt[0], y - meAt[1]) < 12) y = meAt[1] - 18
    const r = 7 + Math.min(7, 2 * Math.log2(crowd.members.length))
    x = Math.min(FRAME.right - r, Math.max(FRAME.left + r, x))
    bubbles += `<circle class="cd ru bb" cx="${fixed(x)}" cy="${fixed(y)}" r="${fixed(r)}"/>` + text(x, y + 3.5, String(crowd.members.length), { cls: "tk tx", anchor: "middle" })
    taken.push([x - r, y - r, x + r, y + r])
  }
  for (const { placed, x, y } of single) {
    const color = colorOf(placed)
    const opacity = opacityOf(placed, readAt, now)
    const fade = opacity < 1 ? ` opacity="${fixed(opacity, 2)}"` : ""
    marks += `<g class="mk"${fade}><circle class="kc k${color}" cx="${fixed(x)}" cy="${fixed(y)}" r="4.2"/>${placed.isAbout ? `<circle class="kc k${color} ab" cx="${fixed(x)}" cy="${fixed(y)}" r="7.5"/>` : ""}</g>`
    if (scene.focus?.thing.name === placed.thing.name) {
      marks += `<circle class="kc k${color} hl" cx="${fixed(x)}" cy="${fixed(y)}" r="10"/>`
      taken.push([x - 10, y - 10, x + 10, y + 10])
    }
  }
  // the person's own devices and AirTags, when asked for: quieter marks, never labelled on the map
  for (const placed of [...scene.devices, ...scene.items]) {
    if (placed.at === undefined) continue
    let [x, y] = toUnits(placed.at)
    if (placed.how === "centre" && meInside) {
      const turn = ((hashOf(placed.thing.name) % 360) * Math.PI) / 180
      x = meAt[0] + Math.cos(turn) * 10
      y = meAt[1] + Math.sin(turn) * 10
    }
    if (!inFrame([x, y])) continue
    marks +=
      placed.kind === "device"
        ? `<rect class="kc k${colorOf(placed)} sc" x="${fixed(x - 2.6)}" y="${fixed(y - 2.6)}" width="5.2" height="5.2" rx="1"/>`
        : `<path class="kc k${colorOf(placed)} sc" d="M${fixed(x)} ${fixed(y - 3.4)}l3.4 3.4-3.4 3.4-3.4-3.4Z"/>`
  }
  // A label sits on a small card of its own beside its dot, over other dots if it must (they are all in the
  // list), never over another label, a bubble or the person's own mark; the rest drop, lowest priority first.
  let labels = ""
  const label = (x: number, y: number, words: string, note: string): boolean => {
    const width = Math.max(widthOf(words, 10), widthOf(note, 9)) + 4
    const tall = note === "" ? 13 : 23
    const tries: [number, number][] = [[x + 7, y - 2], [x - 7 - width, y - 2], [x + 7, y - 14], [x - 7 - width, y - 14], [x + 7, y + 10], [x - 7 - width, y + 10], [x - width / 2, y - 12 - tall + 10], [x - width / 2, y + 17]]
    for (const [left, base] of tries) {
      const box: Box = [left - 2, base - 10, left + width, base - 10 + tall]
      if (!free(box)) continue
      taken.push(box)
      labels +=
        `<rect class="cd lb" x="${fixed(box[0])}" y="${fixed(box[1])}" width="${fixed(box[2] - box[0])}" height="${tall}" rx="3"/>` +
        text(left, base, words, { cls: "tk tx" }) +
        (note === "" ? "" : text(left, base + 10, note, { cls: "ty tm" }))
      return true
    }
    return false
  }
  let labelled = 0
  for (const { placed, x, y } of single) {
    if (labelled >= LABELS_MOST) break
    // short for the map: "4 min", "2 h"; the list says it in full
    const fresh = freshness(placed.thing, readAt, now).words.replace(/ ago\b/, "")
    const note = [placed.how === "centre" ? "with you" : `${placed.isAbout ? "about " : ""}${milesWords(placed.miles)}`, fresh].filter(word => word !== "").join(" · ")
    if (label(x, y, fit(short(placed.thing.name), 80, 10), fit(note, 120, 9))) labelled++
  }

  // ---- the places round about, faint: towns and airports, clear of the marks
  let scenery = ""
  const spots: { at: LatLon; words: string; weight: number }[] = []
  for (const list of input.places.gazetteer?.cities.values() ?? []) for (const city of list.slice(0, 1)) spots.push({ at: city, words: city.name, weight: city.population })
  for (const airport of input.places.airports ?? []) if (airport.isLarge || airport.isScheduled) spots.push({ at: airport, words: airport.iata || airport.code, weight: airport.isLarge ? 500_000 : 50_000 })
  const sceneryTaken: Box[] = [...taken]
  for (const { spot, xy: [x, y] } of spots
    .map(spot => ({ spot, xy: toUnits(spot.at) }))
    .filter(({ xy: [x, y] }) => x > BOX.left && x < BOX.right && y > BOX.top && y < BOX.bottom)
    .sort((a, b) => b.spot.weight - a.spot.weight)
    .slice(0, 60)) {
    const box: Box = [x - 3, y - 10, x + 6 + widthOf(spot.words, 11), y + 4]
    if (sceneryTaken.some(other => overlaps(box, other)) || dots.some(dot => Math.hypot(dot.x - x, dot.y - y) < 12)) continue
    sceneryTaken.push(box)
    scenery += `<circle class="tm" cx="${fixed(x)}" cy="${fixed(y)}" r="2"/>${text(x + 5, y + 4, spot.words, { cls: "tl tm" })}`
  }

  // ---- what the scene says instead, when there is no one to draw
  const waiting = waitingWords(data, now)
  let callout = ""
  const message = hidden
    ? { title: "Hidden while the screen is shared", lines: ["/themes findmy sharing show keeps", "Find My on screen while sharing."] }
    : waiting
  if (message !== undefined) {
    const lines = message.lines.flatMap(line => wrapTo(line, DISK * 2 - 8, 11, 2))
    const titleLines = wrapTo(message.title, DISK * 2 - 8, 15, 2)
    const top = CY - 8 - (titleLines.length - 1) * 9 - lines.length * 7
    callout =
      `<circle class="cd" cx="${CX}" cy="${CY}" r="${DISK - 1}"/>` +
      titleLines.map((line, at) => text(CX, top + at * 18, line, { cls: "tq tx", anchor: "middle" })).join("") +
      lines.map((line, at) => text(CX, top + titleLines.length * 18 + 4 + at * 14, line, { cls: "tn tm", anchor: "middle" })).join("")
  }
  const showMarks = message === undefined

  // ---- the cards
  const minutesSince = Math.max(0, Math.round((now - readAt) / 60_000))
  const since = minutesSince < 1 ? "JUST NOW" : `${minutesSince} MIN AGO`
  // a map is always of a reading: live while it is recent, as of its time once it is old
  const status = hidden
    ? { words: "◐ HIDDEN WHILE SHARING", cls: "ts tm" }
    : waiting !== undefined
      ? { words: file?.state === "no-access" ? "○ NEEDS ACCESSIBILITY" : file?.state === "not-open" || file?.state === "no-window" ? "○ FIND MY NOT OPEN" : "○ NOT READ YET", cls: "ts tm" }
      : data?.status === "stale"
        ? { words: `◐ AS OF ${since}`, cls: "ts tm" }
        : { words: `● READ ${since}`, cls: "ts ac" }
  const notes: string[] = []
  const standing = stateNote(file)
  // how Find My stands now comes first, in the accent, on up to two lines
  const standingLines = !hidden && waiting === undefined && standing !== undefined ? wrapTo(standing, LIST.vw, 12.5, 2) : []
  notes.push(...standingLines)
  if (!hidden && waiting === undefined && file !== undefined) {
    if (scene.focus !== undefined) notes.push(`Centred on ${scene.focus.thing.name}`)
    else if (view.kind === "around" && file.mePlace !== undefined) notes.push(`Around you, ${file.mePlace}`)
    else notes.push(`View: ${view.label}`)
    if (!settings.people) notes.push("People hidden: /themes findmy people on")
    if ([...scene.people, ...scene.devices].some(each => each.isAbout && each.at !== undefined)) notes.push("◌ about: from a place name")
  }
  if (notes.length === 0) notes.push("From Find My on this Mac")
  const headLines = [{ text: status.words, cls: status.cls }, ...notes.slice(0, 3).map(each => ({ text: each, cls: notes.indexOf(each) < standingLines.length ? "tn ac" : "tn tm" }))]
  let head = `<rect class="cd" x="-8" y="-6" width="${LIST.vw + 16}" height="${HEAD}" rx="9"/>` + text(0, 15, "FIND MY", { cls: "th tx" })
  headLines.forEach((line, at) => {
    head += text(0, 33 + at * 16, fit(line.text, LIST.vw, 12.5), { cls: line.cls })
  })
  const rowOf = (placed: Placed): Row => ({ text: placed.thing.name, note: noteOf(placed, readAt, now), color: colorOf(placed) })
  // the people on the map first, each group nearest to the person first
  const inView = new Set(dots.map(dot => dot.placed.thing.name))
  const peopleRows = hidden || waiting !== undefined ? [] : [...scene.people.filter(each => inView.has(each.thing.name)), ...scene.people.filter(each => !inView.has(each.thing.name))].map(rowOf)
  const listTop = HEAD + 10
  const list =
    `<rect class="cd" x="-8" y="${listTop - 6}" width="${LIST.vw + 16}" height="${LIST.vh - listTop + 6}" rx="9"/>` +
    `<g transform="translate(0 ${listTop})">${listCard({ title: settings.people ? "People, nearest first" : "People", rows: peopleRows, empty: hidden ? "Hidden while the screen is shared." : !settings.people ? "Hidden. /themes findmy people on shows them." : waiting !== undefined ? waiting.title : "No one shares a location Find My shows now.", ...(scene.people.length > 0 ? { foot: `${inView.size} of ${scene.people.length} in view` } : {}) }, LIST.vw, LIST.vh - listTop - 8)}</g>`
  const thingRows = hidden || waiting !== undefined ? [] : [...scene.devices, ...scene.items].map(rowOf)
  const cardTop = CY + DISK + 34
  const things =
    thingRows.length === 0
      ? ""
      : `<rect class="cd" x="-8" y="${cardTop - 6}" width="${MAP.vw + 16}" height="${MAP.vh - cardTop + 6}" rx="9"/>` +
        `<g transform="translate(0 ${cardTop})">${listCard({ title: "Devices and items", rows: thingRows }, MAP.vw, MAP.vh - cardTop - 8)}</g>`
  const top =
    text(0, 15, fit(view.label.toUpperCase(), scene.focus === undefined ? MAP.vw : 96, 12), { cls: "ts tm" }) +
    (scene.focus === undefined ? "" : text(MAP.vw, 15, fit(short(scene.focus.thing.name), 100, 12), { cls: "ts tx", anchor: "end" })) +
    (showMarks && farther > 0 ? text(0, 30, `${farther} farther away`, { cls: "tz tm" }) : "")

  const css = FONTS + palette(input.look) + OWN + REDUCED
  const mapPanel = `<svg x="${MAP.x}%" y="${MAP.y}%" width="${MAP.width}%" height="${MAP.height}%" viewBox="0 0 ${MAP.vw} ${MAP.vh}" preserveAspectRatio="xMidYMin meet" overflow="visible">`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${css}</style>` +
    `<rect class="ms" x="-3000" y="-3000" width="9000" height="9000"/>` +
    `${mapPanel}<path class="ml lf" d="${land}"/><g class="sc">${scenery}</g></svg>` +
    BAND +
    `${mapPanel}${top}${showMarks ? disk + edges + marks + bubbles + me + labels : ""}${callout}${things}</svg>` +
    nested(LIST, head + list) +
    `</svg>`
  )
}
