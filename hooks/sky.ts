// The real sky over a place at a moment, drawn when a sky scene is shown: the
// stars to magnitude 4.8, the constellation figures and names, the planets
// Mercury to Saturn, the Moon in its phase and the Sun's light. Star positions,
// figures and planet elements come from d3-celestial (src/sky/NOTICE.md),
// prepared by src/build.mjs into scenes/sky-data.json and read only while a
// sky scene is on. The math is the standard low-precision kind: JPL's
// Keplerian elements for the planets, a short series for the Moon, mean
// sidereal time and no precession (J2000 positions are about a third of a
// degree off by now, far below what a backdrop shows).
//
// The sky turns while it is shown: a drawing knows where everything is at its
// start and at its end (`until`), and glides between the two with CSS, the
// stars and figures as paths that morph point by point. The next drawing starts
// where this one ends, so the turning never jumps. `now` puts the glide at the
// right point when a drawing is shown partway through its span.

export type SkyData = {
  // ra and dec in degrees, magnitude, and a tint from 0 (blue) to 3 (orange):
  // four numbers per star
  stars: readonly number[]
  // each figure line as ra, dec, ra, dec ...
  lines: readonly (readonly number[])[]
  // name, ra, dec and rank (1 the best known) of each constellation's label
  names: readonly (readonly [string, number, number, number])[]
  // a, e, i, L, W, N and their rates per century, by planet
  planets: Readonly<Record<string, readonly number[]>>
}

// constellations, planets: a round chart overhead; horizon: looking toward the
// equator over a treeline; daylight: the same view, lit as the sky is lit now;
// satellites: the round chart with what people have put up there as its
// subject (hooks/satellites.ts draws them, through `layer`).
export type SkyKind = "constellations" | "planets" | "horizon" | "daylight" | "satellites"

// dark: the night sky; light: a printed chart, ink on paper; system: whichever
// the computer shows. The daylight kind takes its light from the Sun instead.
export type SkyLook = "dark" | "light" | "system"

// Something drawn over a round chart by another module (the satellites): it is
// asked first where the dome should look, then for its cards, then, once the
// cards' places are known, for its drawing.
export type SkyLayerContext = { from: number; until: number; lat: number; lon: number; earth: readonly number[] }
export type SkyCard = (width: number) => { svg: string; height: number }
export type SkyLayerView = {
  project: Projection
  // the drawing's glide, in seconds, as every moving thing in it runs
  span: number
  elapsed: number
  // whether a box in the dome's units would sit under the chat or a
  // gutter's card at some window shape
  isBlocked: (box: Box) => boolean
  // at most this many of its things, the most important first, when the
  // whole drawing would otherwise be too long for the app
  limit?: number
}
export type SkyLayerDrawing = { svg: string; css: (isPaper: boolean) => string; shared: string; count: number }
export type SkyLayer = {
  // a point the dome is centred on instead of the zenith, with a name for the key
  center?: { alt: number; az: number; name: string }
  left?: SkyCard
  right?: SkyCard
  draw: (view: SkyLayerView) => SkyLayerDrawing
}

export type SkyOptions = { until?: number; now?: number; look?: SkyLook; layer?: (context: SkyLayerContext) => SkyLayer }

const RAD = Math.PI / 180
const OBLIQUITY = 23.43928 * RAD
const PLANETS: readonly (readonly [string, string, string, number])[] = [
  ["mer", "Mercury", "#cfc6b8", 3.2],
  ["ven", "Venus", "#fff6d6", 5.2],
  ["mar", "Mars", "#ff8a5c", 4],
  ["jup", "Jupiter", "#ffe9c2", 5],
  ["sat", "Saturn", "#f3d58f", 4.2],
]

// Two palettes, after Anthropic's star chart: the night in navy and pale blue,
// the printed chart in navy ink on cream with brass and terracotta.
type Palette = {
  page: string
  domeTop: string
  domeLow: string
  ring: string
  grid: string
  figure: string
  figureOpacity: number
  label: string
  mark: string
  planetLabel: string
  ecliptic: string
  tints: readonly [string, string, string, string]
  moonLit: string
  moonDark: string
  ground: string
  sun: string
  sunGlow: string
}
const NIGHT: Palette = {
  page: "#03050b",
  domeTop: "#04060e",
  domeLow: "#0c1428",
  ring: "#8fb0d6",
  grid: "#8fb0d6",
  figure: "#9eb5db",
  figureOpacity: 0.42,
  label: "#a9bed8",
  mark: "#c9d6e8",
  planetLabel: "#e8e2d0",
  ecliptic: "#e8c98a",
  tints: ["#cddcff", "#f4f6ff", "#fff0d4", "#ffd0a0"],
  moonLit: "#f2efe4",
  moonDark: "#2a3040",
  ground: "#05080c",
  sun: "#ffe2a0",
  sunGlow: "#ffd98a",
}
const PAPER: Palette = {
  page: "#ece2ca",
  domeTop: "#f7efdc",
  domeLow: "#ece0c4",
  ring: "#8c734d",
  grid: "#8c734d",
  figure: "#4d668f",
  figureOpacity: 0.62,
  label: "#3d4a6b",
  mark: "#8c734d",
  planetLabel: "#bd542e",
  ecliptic: "#bd542e",
  tints: ["#2c467a", "#212942", "#4a3726", "#7a3a20"],
  moonLit: "#fbf6e8",
  moonDark: "#b8ab8e",
  ground: "#3d4a6b",
  sun: "#bd542e",
  sunGlow: "#bd542e",
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
export const fixed = (value: number) => (Math.round(value * 10) / 10).toString()

// Mean sidereal time at a longitude, in radians.
export function siderealTime(ms: number, lon: number): number {
  const days = ms / 86400000 + 2440587.5 - 2451545
  const degrees = 280.46061837 + 360.98564736629 * days + lon
  return (((degrees % 360) + 360) % 360) * RAD
}

// Altitude and azimuth (from north through east), in radians.
export function horizontal(ra: number, dec: number, lst: number, lat: number): [number, number] {
  const hour = lst - ra
  const sinAlt = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(hour)
  const alt = Math.asin(clamp(sinAlt, -1, 1))
  const az = Math.atan2(-Math.cos(dec) * Math.sin(hour), Math.cos(lat) * Math.sin(dec) - Math.sin(lat) * Math.cos(dec) * Math.cos(hour))
  return [alt, az]
}

function equatorialOf(x: number, y: number, z: number): [number, number] {
  const ye = y * Math.cos(OBLIQUITY) - z * Math.sin(OBLIQUITY)
  const ze = y * Math.sin(OBLIQUITY) + z * Math.cos(OBLIQUITY)
  return [Math.atan2(ye, x), Math.atan2(ze, Math.hypot(x, ye))]
}

// A planet's heliocentric ecliptic position from its elements, centuries since J2000.
function heliocentric(elements: readonly number[], centuries: number): [number, number, number] {
  const at = (index: number) => (elements[index] ?? 0) + (elements[index + 6] ?? 0) * centuries
  const a = at(0)
  const e = at(1)
  const i = at(2) * RAD
  const longitude = at(3)
  const perihelion = at(4)
  const node = at(5)
  const meanAnomaly = (((longitude - perihelion) % 360) + 360) % 360 * RAD
  let eccentric = meanAnomaly + e * Math.sin(meanAnomaly)
  for (let step = 0; step < 8; step++) eccentric -= (eccentric - e * Math.sin(eccentric) - meanAnomaly) / (1 - e * Math.cos(eccentric))
  const x0 = a * (Math.cos(eccentric) - e)
  const y0 = a * Math.sqrt(1 - e * e) * Math.sin(eccentric)
  const w = (perihelion - node) * RAD
  const n = node * RAD
  return [
    (Math.cos(w) * Math.cos(n) - Math.sin(w) * Math.sin(n) * Math.cos(i)) * x0 + (-Math.sin(w) * Math.cos(n) - Math.cos(w) * Math.sin(n) * Math.cos(i)) * y0,
    (Math.cos(w) * Math.sin(n) + Math.sin(w) * Math.cos(n) * Math.cos(i)) * x0 + (-Math.sin(w) * Math.sin(n) + Math.cos(w) * Math.cos(n) * Math.cos(i)) * y0,
    Math.sin(w) * Math.sin(i) * x0 + Math.cos(w) * Math.sin(i) * y0,
  ]
}

// The Moon's ecliptic longitude and latitude, in degrees (good to a few tenths).
function moonEcliptic(centuries: number): [number, number] {
  const s = (a: number, b: number) => Math.sin((a + b * centuries) * RAD)
  const longitude =
    218.32 + 481267.881 * centuries + 6.29 * s(134.9, 477198.85) - 1.27 * s(259.2, -413335.38) + 0.66 * s(235.7, 890534.23) + 0.21 * s(269.9, 954397.7) - 0.19 * s(357.5, 35999.05) - 0.11 * s(186.6, 966404.05)
  const latitude = 5.13 * s(93.3, 483202.03) + 0.28 * s(228.2, 960400.87) - 0.28 * s(318.3, 6003.18) - 0.17 * s(217.6, -407332.2)
  return [longitude, latitude]
}

const centuriesAt = (ms: number) => (ms / 86400000 + 2440587.5 - 2451545) / 36525

// The Sun's right ascension and declination, radians, from the Earth's
// elements (SkyData's planets.ter).
export function sunPosition(earthElements: readonly number[], ms: number): [number, number] {
  const earth = heliocentric(earthElements, centuriesAt(ms))
  return equatorialOf(-earth[0], -earth[1], -earth[2])
}

// The Sun's altitude in degrees over a place: how lit the sky is, and, for the
// daylight scene, whether the app shows its light or its dark window.
export function sunAltitude(data: SkyData, ms: number, latDegrees: number, lonDegrees: number): number {
  const [ra, dec] = sunPosition(data.planets["ter"] ?? [], ms)
  return horizontal(ra, dec, siderealTime(ms, lonDegrees), latDegrees * RAD)[0] / RAD
}

export type Point = { x: number; y: number; alt: number }
export type Projection = (alt: number, az: number) => Point | undefined

// Overhead: the whole sky as a dome, zenith in the middle, north up and east
// to the left, as a chart held over your head reads. The dome is the
// subject, so it is big: a quarter of the window's width across (less where
// the band between the title bar and the message box, 9% to 86% of the
// height, is shorter), in a nested svg of its own whose middle is at 86% of
// the width, so it stays there at any window shape. Its zenith and most of
// its sky are right of the chat (which ends at 78%); only its low eastern rim
// reaches under the chat's right margin, and its western rim comes near the
// window's right edge. Its N and S sit just outside the ring inside
// DOME_BOX; the card's compass key carries E and W, which would fall under
// the chat and at the window's edge. The radius sets how big the drawing's
// fixed sizes (stars, lines, words) are against the dome: about 0.74 px a
// unit in a 2400 px window.
export const DOME = { x: 800, y: 500, radius: 400 }
const DOME_AT = { x: 73.5, width: 25 }
const DOME_BOX = `${DOME.x - DOME.radius - 3} ${DOME.y - DOME.radius - 24} ${2 * DOME.radius + 6} ${2 * DOME.radius + 50}`
// Where the chat ends (78% of the width) on the dome, in its units: words
// keep right of it. This is its place while the dome's width is the quarter
// of the window; a dome held smaller by a short window leaves more room.
const CHAT_EDGE = DOME.x - ((DOME_AT.x + DOME_AT.width / 2 - 78) / DOME_AT.width) * (2 * DOME.radius + 6)
// A dome's words come in two sets: in a window this wide or wider, at their
// own sizes; narrower, where the dome is under about 420 px across, fewer
// of them, this much larger.
const DOME_NARROW = 1700
// so a name is 12 px or more in a 1440 px window
const DOME_GROW = 1.8
const DOME_WORDS = [
  { grow: 1, set: "dw" },
  { grow: DOME_GROW, set: "dn" },
] as const
export function domeProjection(alt: number, az: number): Point | undefined {
  if (alt < -40 * RAD) return undefined
  const r = DOME.radius * Math.tan((Math.PI / 2 - alt) / 2)
  return { x: DOME.x - r * Math.sin(az), y: DOME.y - r * Math.cos(az), alt }
}

// The same chart turned so a point of the sky sits in the middle instead of
// the zenith: the sky tipped about the level line at right angles to the
// point's azimuth, which keeps up and down on the chart as they were near the
// middle. Points keep their own altitude, so what is below the real horizon
// can still be told apart.
function centredProjection(center: { alt: number; az: number }): Projection {
  const tilt = Math.PI / 2 - center.alt
  const sinTilt = Math.sin(tilt)
  const cosTilt = Math.cos(tilt)
  const sinAz = Math.sin(center.az)
  const cosAz = Math.cos(center.az)
  return (alt, az) => {
    const east = Math.cos(alt) * Math.sin(az)
    const north = Math.cos(alt) * Math.cos(az)
    const up = Math.sin(alt)
    const along = east * sinAz + north * cosAz
    const across = east * cosAz - north * sinAz
    const tippedAlong = along * cosTilt - up * sinTilt
    const tippedUp = along * sinTilt + up * cosTilt
    const point = domeProjection(Math.asin(clamp(tippedUp, -1, 1)), Math.atan2(across * cosAz + tippedAlong * sinAz, -across * sinAz + tippedAlong * cosAz))
    return point === undefined ? undefined : { ...point, alt }
  }
}

// Where the real horizon falls on a centred chart: a circle, since the
// projection keeps circles, through its nearest point (the centre's own
// altitude away) and its farthest (180 degrees less that), on the line
// toward the centre's azimuth.
function horizonCircle(center: { alt: number; az: number }): { x: number; y: number; r: number } {
  const near = DOME.radius * Math.tan(center.alt / 2)
  const far = DOME.radius / Math.tan(center.alt / 2)
  const offset = (near - far) / 2
  return { x: DOME.x - offset * Math.sin(center.az), y: DOME.y - offset * Math.cos(center.az), r: (near + far) / 2 }
}

// The views (horizon, daylight) look toward the equator out of two tall
// windows, one in each gutter between the app's chrome and the chat (src/
// AGENT-RULES.md), with only the page under the chat: the left one on the
// east side of the way the view faces and the right one on the west (the
// other way round south of the equator). Each is a nested svg pinned to its
// gutter by percentages, so it stays there at any window shape, held to the
// gutter's foot so the two horizons line up, and drawn at the same scale,
// about a pixel a unit in a 2200 px window. The right window runs the
// gutter's height, horizon to zenith; the left is shorter, under the list of
// what is up. Each is a stereographic camera tilted 45 degrees up.
type Pane = { side: "left" | "right"; x: number; width: number; units: number; top: number }
const PANES: readonly Pane[] = [
  { side: "left", x: 11, width: 14, units: 300, top: 300 },
  { side: "right", x: 79, width: 13, units: 280, top: 0 },
]
const PANE_TALL = 770
const PANE_HORIZON = 690
const PANE_TILT = 45 * RAD
// so the zenith is 30 units under a full window's top
const PANE_SCALE = (PANE_HORIZON - 30) / (4 * Math.tan(PANE_TILT / 2))
const PANE_MIDDLE = PANE_HORIZON - 2 * PANE_SCALE * Math.tan(PANE_TILT / 2)
// The list of what is up is drawn in the left window's own svg, over its
// frame, so the two keep together at any window shape; at 18 units its words
// read at 12 px in a 1440 by 900 window, where the window is drawn smallest.
const PANE_LIST = 18
// A window's words come in two sets, like the dome's: at their own sizes in
// a window this wide or wider, and narrower, fewer of them, this much larger.
const PANE_GROW = 1.5
function paneProjection(pane: Pane, az: number): Projection {
  const center = [Math.cos(PANE_TILT) * Math.sin(az), Math.cos(PANE_TILT) * Math.cos(az), Math.sin(PANE_TILT)]
  const right = [Math.cos(az), -Math.sin(az), 0]
  const up = [-Math.sin(PANE_TILT) * Math.sin(az), -Math.sin(PANE_TILT) * Math.cos(az), Math.cos(PANE_TILT)]
  return (alt, pointAz) => {
    const p = [Math.cos(alt) * Math.sin(pointAz), Math.cos(alt) * Math.cos(pointAz), Math.sin(alt)]
    const dot = (v: number[]) => (p[0] ?? 0) * (v[0] ?? 0) + (p[1] ?? 0) * (v[1] ?? 0) + (p[2] ?? 0) * (v[2] ?? 0)
    const cosine = dot(center)
    // behind the camera: nothing there reaches the frame
    if (cosine < 0) return undefined
    const k = 2 / (1 + cosine)
    return { x: pane.units / 2 + PANE_SCALE * k * dot(right), y: PANE_MIDDLE - PANE_SCALE * k * dot(up), alt }
  }
}

// Where the two windows look, each as an offset in degrees from the way the
// view faces toward its own side, chosen together: of the pairs of offsets
// from 10 to 120, those with the most in their frames, each target worth its
// weight by how far inside a frame it is, and once only if both show it.
// The pairs are blended by a soft maximum, sharp enough that a window does
// not settle between two groups it cannot hold both of. So the windows pan
// as the sky turns and what they follow rises and sets, and never jump
// between two drawings; with nothing up they rest at 45 degrees, southeast
// and southwest.
type Target = { alt: number; az: number; weight: number }
const smooth = (value: number, low: number, high: number) => {
  const share = clamp((value - low) / (high - low), 0, 1)
  return share * share * (3 - 2 * share)
}
const LOOKS = Array.from({ length: 45 }, (_, index) => 10 + index * 2.5)
function paneLooks(facing: number, targets: readonly Target[]): number[] {
  // how far inside each window's frame each target is, at each offset
  const inside = PANES.map(pane =>
    LOOKS.map(offset => {
      const project = paneProjection(pane, facing + (pane.side === "left" ? -1 : 1) * offset * RAD)
      return targets.map(target => {
        const point = project(target.alt, target.az)
        if (point === undefined) return 0
        const across = smooth(point.x, 10, 40) * (1 - smooth(point.x, pane.units - 40, pane.units - 10))
        const down = smooth(point.y, pane.top + 10, pane.top + 50) * (1 - smooth(point.y, PANE_HORIZON - 4, PANE_HORIZON + 12))
        return across * down
      })
    }),
  )
  const home = LOOKS.map(offset => 0.4 * Math.max(0, 1 - Math.abs(offset - 45) / 45))
  const pairs: { left: number; right: number; score: number }[] = []
  LOOKS.forEach((left, leftIndex) => {
    LOOKS.forEach((right, rightIndex) => {
      let score = (home[leftIndex] ?? 0) + (home[rightIndex] ?? 0)
      targets.forEach((target, targetIndex) => {
        const inLeft = inside[0]?.[leftIndex]?.[targetIndex] ?? 0
        const inRight = inside[1]?.[rightIndex]?.[targetIndex] ?? 0
        score += target.weight * (1 - (1 - inLeft) * (1 - inRight))
      })
      pairs.push({ left, right, score })
    })
  })
  const best = Math.max(...pairs.map(pair => pair.score))
  let left = 0
  let right = 0
  let total = 0
  for (const pair of pairs) {
    const weight = Math.exp(8 * (pair.score - best))
    left += pair.left * weight
    right += pair.right * weight
    total += weight
  }
  return [facing - (left / total) * RAD, facing + (right / total) * RAD]
}
// what a body is worth to a window choosing where to look
const WORTH: Readonly<Record<string, number>> = { sun: 2.5, moon: 2.5, ven: 2, jup: 2, mar: 1.5, sat: 1.5, mer: 1 }

// The sky's light by the Sun's altitude, blended between a few moments of the
// day: full day, the golden hour, sunset, the blue hour, dusk and full night.
const LIGHT: readonly (readonly [number, string, string, number])[] = [
  [-90, "#04060e", "#0c1428", 1],
  [-18, "#04060e", "#0c1428", 1],
  [-12, "#0b1430", "#22305a", 0.85],
  [-8, "#172645", "#5b4a6e", 0.6],
  [-4, "#2a3f6e", "#d98a5f", 0.35],
  [0, "#4a6fa5", "#e8b48a", 0.2],
  [8, "#3d73b5", "#a8cbe8", 0.1],
  [90, "#2f6cb8", "#9cc3e6", 0.08],
]
function mix(a: string, b: string, share: number): string {
  const channel = (hex: string, at: number) => parseInt(hex.slice(at, at + 2), 16)
  return `#${[1, 3, 5].map(at => Math.round(channel(a, at) + (channel(b, at) - channel(a, at)) * share).toString(16).padStart(2, "0")).join("")}`
}
// A chart in the dark look keeps the eye dark-adapted: by day or at dusk its
// sky is only tinted toward the real color, never lit. DIM is how much of
// the real color shows.
const DIM = 0.22
function dimmed(light: { top: string; low: string; stars: number }): { top: string; low: string; stars: number } {
  return { top: mix(NIGHT.domeTop, light.top, DIM), low: mix(NIGHT.domeLow, light.low, DIM), stars: light.stars }
}

function skyLight(sunAltDegrees: number): { top: string; low: string; stars: number } {
  for (let i = 1; i < LIGHT.length; i++) {
    const before = LIGHT[i - 1]
    const after = LIGHT[i]
    if (!before || !after || sunAltDegrees > after[0]) continue
    const share = clamp((sunAltDegrees - before[0]) / (after[0] - before[0]), 0, 1)
    return { top: mix(before[1], after[1], share), low: mix(before[2], after[2], share), stars: before[3] + (after[3] - before[3]) * share }
  }
  return { top: "#2f6cb8", low: "#9cc3e6", stars: 0.08 }
}

function moonShape(radius: number, lit: number): string {
  const terminator = Math.abs(1 - 2 * lit) * radius
  const r = fixed(radius)
  return lit < 0.5
    ? `M0 -${r}A${r} ${r} 0 0 1 0 ${r}A${fixed(terminator)} ${r} 0 0 0 0 -${r}Z`
    : `M0 -${r}A${r} ${r} 0 0 1 0 ${r}A${fixed(terminator)} ${r} 0 0 1 0 -${r}Z`
}

// Everything that moves, worked out for one moment.
type Moment = {
  place: (ra: number, dec: number) => Point | undefined
  project: Projection
  sunAlt: number
  sunAz: number
  sunLongitude: number
  earth: [number, number, number]
  lst: number
  lat: number
  centuries: number
}
function momentAt(ms: number, latDegrees: number, lonDegrees: number, project: Projection, data: SkyData): Moment {
  const lat = latDegrees * RAD
  const lst = siderealTime(ms, lonDegrees)
  const centuries = centuriesAt(ms)
  const earth = heliocentric(data.planets["ter"] ?? [], centuries)
  const [sunRa, sunDec] = equatorialOf(-earth[0], -earth[1], -earth[2])
  const [sunAlt, sunAz] = horizontal(sunRa, sunDec, lst, lat)
  return {
    place: (ra, dec) => {
      const [alt, az] = horizontal(ra * RAD, dec * RAD, lst, lat)
      return project(alt, az)
    },
    project,
    sunAlt,
    sunAz,
    sunLongitude: Math.atan2(-earth[1], -earth[0]) / RAD,
    earth,
    lst,
    lat,
    centuries,
  }
}

// The eight points of the compass, for an azimuth from north through east,
// and the sixteen, for the view's horizon.
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
const SIXTEEN = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
export const pointOf = (az: number) => COMPASS[Math.round(((((az / RAD) % 360) + 360) % 360) / 45) % 8] ?? "N"

// The gutters beside the chat that the app's chrome leaves alone, in percent
// of the window (src/AGENT-RULES.md). What must be read sits in one, pinned to
// its top on a soft card in the page's color, so it reads where the sky runs
// under it; built at two widths, the narrow one for windows under 1400 px so
// its type stays legible.
const GUTTERS = { left: { x: 11, width: 14 }, right: { x: 79, width: 13 } }
const GUTTER_WIDE = 190
const GUTTER_NARROW = 130
const GUTTER_PAD = 12
type Block = { side: "left" | "right"; build: (width: number) => { svg: string; height: number } }
function gutterBlock(side: "left" | "right", build: (width: number) => { svg: string; height: number }): string {
  const box = GUTTERS[side]
  const pad = GUTTER_PAD
  return (
    [
      [GUTTER_WIDE, "gw"],
      [GUTTER_NARROW, "gn"],
    ] as const
  )
    .map(([width, cls]) => {
      const built = build(width)
      const height = Math.ceil(built.height)
      return (
        `<svg class="${cls}" x="${box.x}%" y="9%" width="${box.width}%" height="77%" viewBox="${-pad} ${-pad} ${width + pad * 2} ${height + pad * 2}" ` +
        `preserveAspectRatio="${side === "left" ? "xMinYMin" : "xMaxYMin"} meet"><rect class="card" x="${-pad + 2}" y="${-pad + 2}" width="${width + pad * 2 - 4}" height="${height + pad * 2 - 4}" rx="10"/>${built.svg}</svg>`
      )
    })
    .join("")
}

export type Box = { left: number; top: number; right: number; bottom: number }
const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

// One row of a gutter's list: a dot, a name and a value at the right, the
// value on its own line where the gutter is too narrow for both.
export function listRow(dot: string, name: string, value: string, row: number, width: number): { svg: string; row: number } {
  const valueRow = 16 + (name.length + value.length) * 15 * 0.52 + 8 <= width ? row : row + 19
  return {
    svg: dot + `<text class="gb" x="16" y="${row}">${name}</text><text class="gb" x="${width}" y="${valueRow}" text-anchor="end">${value}</text>`,
    row: valueRow,
  }
}

// How long a drawing is once the app spells it out (each self-closing tag
// closed, each hex color as rgb()), the length its limit counts; and the most
// a sky with a layer may come to, under the 115,000 its scenes keep to.
export const rewrittenLength = (svg: string): number =>
  svg.length +
  [...svg.matchAll(/<([a-zA-Z]+)[^<>]*?\/>/g)].reduce((sum, match) => sum + (match[1]?.length ?? 0) + 2, 0) +
  [...svg.matchAll(/#([0-9a-fA-F]{6})\b/g)].reduce((sum, match) => {
    const hex = match[1] ?? "000000"
    return sum + `rgb(${parseInt(hex.slice(0, 2), 16)}, ${parseInt(hex.slice(2, 4), 16)}, ${parseInt(hex.slice(4, 6), 16)})`.length - 7
  }, 0)
const MOST = 112_000

export function renderSky(data: SkyData, ms: number, latDegrees: number, lonDegrees: number, kind: SkyKind, options: SkyOptions = {}): string {
  const facing = latDegrees >= 0 ? Math.PI : 0
  const isView = kind === "horizon" || kind === "daylight"
  const end = options.until !== undefined && options.until > ms ? options.until : undefined
  const span = end === undefined ? 0 : (end - ms) / 1000
  const elapsed = end === undefined ? 0 : clamp(((options.now ?? ms) - ms) / 1000, 0, span)
  // A layer over a round chart is asked first; only the satellites chart
  // lets one turn the dome toward a point (the satellite it follows).
  const layer = isView ? undefined : options.layer?.({ from: ms, until: end ?? ms, lat: latDegrees, lon: lonDegrees, earth: data.planets["ter"] ?? [] })
  const center = kind === "satellites" ? layer?.center : undefined
  // The dome's projection; a view's windows each have their own (PANES).
  const project: Projection = center !== undefined ? centredProjection(center) : domeProjection
  // The satellites chart keeps the brighter stars only, as scenery.
  const faintest = kind === "satellites" ? 4 : 99
  const from = momentAt(ms, latDegrees, lonDegrees, project, data)
  const to = end === undefined ? from : momentAt(end, latDegrees, lonDegrees, project, data)
  const look: SkyLook = kind === "daylight" ? "dark" : options.look ?? "dark"
  const palette = look === "light" ? PAPER : NIGHT

  // A glide from the first moment to the second: one keyframes rule per moving
  // thing, all on one clock, held at its end until the next drawing.
  let keyframes = ""
  let moving = 0
  const glide = (fromValue: string, toValue: string, property: string): string => {
    if (end === undefined || fromValue === toValue) return ""
    const name = `g${moving++}`
    keyframes += `@keyframes ${name}{from{${property}:${fromValue}}to{${property}:${toValue}}}`
    return name
  }
  // The glides run once, on the drawing's clock; `others` are animations of
  // their own (a star's twinkle) that run beside them.
  const animate = (names: readonly string[], others: readonly string[] = []) => {
    const all = [...names.filter(Boolean).map(name => `${name} ${fixed(span)}s linear -${fixed(elapsed)}s both`), ...others]
    return all.length === 0 ? "" : ` style="animation:${all.join(",")}"`
  }
  const pathGlide = (a: string, b: string) => glide(`path("${a}")`, `path("${b}")`, "d")
  const shift = (a: Point, b: Point) => glide("translate(0px,0px)", `translate(${fixed(b.x - a.x)}px,${fixed(b.y - a.y)}px)`, "transform")

  // The light: the Sun sets the sky's color, and how strongly the stars show.
  // Only the daylight kind is lit as the sky is; the charts take a dim tint.
  const lightFrom = kind === "daylight" ? skyLight(from.sunAlt / RAD) : dimmed(skyLight(from.sunAlt / RAD))
  const lightTo = kind === "daylight" ? skyLight(to.sunAlt / RAD) : dimmed(skyLight(to.sunAlt / RAD))
  const lit = look === "light" ? { top: palette.domeTop, low: palette.domeLow, stars: 1 } : lightFrom
  const starLight = look === "light" ? 1 : kind === "daylight" ? Math.min(lightFrom.stars, lightTo.stars) : Math.max(0.45, Math.min(lightFrom.stars, lightTo.stars))
  // Only a dark sky changes color with the Sun; paper stays paper.
  const topGlide = look === "dark" ? glide(lightFrom.top, lightTo.top, "stop-color") : ""
  const lowGlide = look === "dark" ? glide(lightFrom.low, lightTo.low, "stop-color") : ""

  // The planets, the Moon and the Sun at a moment, in the order they are
  // drawn; the charts of constellations and of satellites have none.
  type Body = { id: string; name: string; alt: number; az: number; longitude: number }
  const bodiesAt = (moment: Moment): Body[] => {
    if (kind === "constellations" || kind === "satellites") return []
    const found: Body[] = []
    for (const [id, name] of PLANETS) {
      const elements = data.planets[id]
      if (elements === undefined) continue
      const planet = heliocentric(elements, moment.centuries)
      const [ra, dec] = equatorialOf(planet[0] - moment.earth[0], planet[1] - moment.earth[1], planet[2] - moment.earth[2])
      const [alt, az] = horizontal(ra, dec, moment.lst, moment.lat)
      found.push({ id, name, alt, az, longitude: 0 })
    }
    const [longitude, latitude] = moonEcliptic(moment.centuries)
    const [ra, dec] = equatorialOf(Math.cos(latitude * RAD) * Math.cos(longitude * RAD), Math.cos(latitude * RAD) * Math.sin(longitude * RAD), Math.sin(latitude * RAD))
    const [alt, az] = horizontal(ra, dec, moment.lst, moment.lat)
    found.push({ id: "moon", name: "Moon", alt, az, longitude })
    found.push({ id: "sun", name: "Sun", alt: moment.sunAlt, az: moment.sunAz, longitude: moment.sunLongitude })
    return found
  }
  const bodiesFrom = bodiesAt(from)
  const bodiesTo = bodiesAt(to)
  // Those up now, for a list in a gutter where the chat cannot cover it.
  const upNow = bodiesFrom.filter(body => body.alt > 0).map(({ name, alt, az }) => ({ name, alt, az }))

  // A name beside a body is placed once everything is drawn (placeWords):
  // toward the middle where it fits, else the other way. Until then each
  // stands in the drawing as a marker.
  type Named = { name: string; rank: number; a: Point; b: Point }
  type Drawn = { stars: string; figures: string; named: Named[]; bodies: string; owners: number[] }
  const asked: { name: string; a: Point; b: Point; gap: number }[] = []
  const bodyLabel = (name: string, a: Point, b: Point, gap: number) => `\u0001${asked.push({ name, a, b, gap }) - 1}\u0001`

  // The sky between the drawing's two moments, each through the projection
  // it carries: the stars, the figures, the constellations' names to place
  // and the bodies. `keep` says whether a point is near enough the frame to
  // be worth drawing; a view's window draws its bodies a little larger.
  const drawSky = (a: Moment, b: Moment, keep: (point: Point, margin: number) => boolean, isPane: boolean): Drawn => {
    // Stars, grouped by size, tint and twinkle, one path of dots per group,
    // drawn at both moments with the same stars in the same order.
    const groups = new Map<string, [string, string]>()
    const stars = data.stars
    for (let i = 0; i + 3 < stars.length; i += 4) {
      const magnitude = stars[i + 2] ?? 6
      if (magnitude > faintest) continue
      const pointA = a.place(stars[i] ?? 0, stars[i + 1] ?? 0)
      const pointB = b.place(stars[i] ?? 0, stars[i + 1] ?? 0)
      if (!pointA || !pointB || (pointA.alt < -8 * RAD && pointB.alt < -8 * RAD) || (!keep(pointA, 8) && !keep(pointB, 8))) continue
      const size = magnitude < 0 ? 6.2 : magnitude < 1 ? 5 : magnitude < 2 ? 3.9 : magnitude < 3 ? 3 : magnitude < 4 ? 2.2 : 1.6
      const key = `${size}|${stars[i + 3] ?? 1}|${(i / 4) % 3}`
      const [pathA, pathB] = groups.get(key) ?? ["", ""]
      groups.set(key, [`${pathA}M${fixed(pointA.x)} ${fixed(pointA.y)}h0`, `${pathB}M${fixed(pointB.x)} ${fixed(pointB.y)}h0`])
    }
    const starPaths = [...groups]
      .map(([key, [pathA, pathB]]) => {
        const [size, tint, twinkle] = key.split("|")
        const beat = Number(twinkle)
        const twinkling = look === "light" ? [] : [`twinkle${beat} ${[7, 9, 11][beat]}s ease-in-out ${[0, -3, -6][beat]}s infinite alternate`]
        return `<path class="s c${tint}" stroke-width="${size}" d="${pathA}"${animate([pathGlide(pathA, pathB)], twinkling)}/>`
      })
      .join("")

    // The figures, broken wherever a point falls out of view at either moment.
    let figureA = ""
    let figureB = ""
    for (const line of data.lines) {
      let open = false
      for (let i = 0; i + 1 < line.length; i += 2) {
        const pointA = a.place(line[i] ?? 0, line[i + 1] ?? 0)
        const pointB = b.place(line[i] ?? 0, line[i + 1] ?? 0)
        if (!pointA || !pointB || pointA.alt < -25 * RAD || pointB.alt < -25 * RAD || (!keep(pointA, 160) && !keep(pointB, 160))) {
          open = false
          continue
        }
        figureA += `${open ? "L" : "M"}${fixed(pointA.x)} ${fixed(pointA.y)}`
        figureB += `${open ? "L" : "M"}${fixed(pointB.x)} ${fixed(pointB.y)}`
        open = true
      }
    }
    const figures = figureA === "" ? "" : `<path class="figure" d="${figureA}"${animate([pathGlide(figureA, figureB)])}/>`

    // The constellations' names, placed once the words are.
    const named: Named[] = []
    if (kind !== "planets" && kind !== "satellites") {
      for (const [name, ra, dec, rank] of data.names) {
        const pointA = a.place(ra, dec)
        const pointB = b.place(ra, dec)
        const shown = (p: Point | undefined) => p !== undefined && p.alt > 6 * RAD
        if (!pointA || !pointB || (!shown(pointA) && !shown(pointB)) || (!keep(pointA, 0) && !keep(pointB, 0))) continue
        named.push({ name, rank, a: pointA, b: pointB })
      }
    }

    // Planets, the Moon and the Sun, each with its name.
    const first = asked.length
    let bodies = ""
    const sun = bodiesFrom.find(body => body.id === "sun")
    bodiesFrom.forEach((body, index) => {
      const later = bodiesTo[index] ?? body
      const pointA = a.project(body.alt, body.az)
      const pointB = b.project(later.alt, later.az)
      if (!pointA || !pointB || (!keep(pointA, 40) && !keep(pointB, 40))) return
      if (body.id === "moon") {
        if (pointA.alt <= 0 && pointB.alt <= 0) return
        const elongation = ((((body.longitude - a.sunLongitude) % 360) + 360) % 360) * RAD
        const phase = (1 - Math.cos(elongation)) / 2
        // the lit side toward the Sun: on the dome straight at it, in a
        // window along the sky's own arc to it
        let toward = 0
        if (isPane) {
          const vector = (alt: number, az: number) => [Math.cos(alt) * Math.sin(az), Math.cos(alt) * Math.cos(az), Math.sin(alt)]
          const moon = vector(body.alt, body.az)
          const light = vector(sun?.alt ?? 0, sun?.az ?? 0)
          const along = moon.reduce((sum, value, axis) => sum + value * (light[axis] ?? 0), 0)
          const step = moon.map((value, axis) => value + 0.02 * ((light[axis] ?? 0) - along * value))
          const near = a.project(Math.asin(clamp((step[2] ?? 0) / Math.hypot(...step), -1, 1)), Math.atan2(step[0] ?? 0, step[1] ?? 0))
          if (near !== undefined) toward = Math.atan2(near.y - pointA.y, near.x - pointA.x) / RAD
        } else {
          const sunPoint = a.project(a.sunAlt, a.sunAz) ?? domeProjection(Math.max(a.sunAlt, -39 * RAD), a.sunAz)
          if (sunPoint) toward = Math.atan2(sunPoint.y - pointA.y, sunPoint.x - pointA.x) / RAD
        }
        const radius = isPane ? 14 : 13
        // By day the Moon's dark side is the sky's own blue, so only its lit
        // part shows, with a faint rim; at night the dark side is drawn.
        const unlit = a.sunAlt > 0 ? `<circle r="${radius}" class="md" opacity=".14"/><circle r="${radius}" class="mo"/>` : `<circle r="${radius}" class="md"/>`
        bodies +=
          `<g${animate([shift(pointA, pointB)])}><g transform="translate(${fixed(pointA.x)} ${fixed(pointA.y)}) rotate(${fixed(toward)})">` +
          `<circle r="${radius * 3}" class="mg" opacity="${fixed(0.05 + phase * 0.1)}"/>${unlit}` +
          `<path d="${moonShape(radius, phase)}" class="ml"/></g>` +
          `${bodyLabel("Moon", pointA, pointB, radius + 6)}</g>`
      } else if (body.id === "sun") {
        // The Sun while it is up: lit in the daylight view, a quiet disc on
        // the charts, so a dark look stays dark.
        if (pointA.alt <= -2 * RAD && pointB.alt <= -2 * RAD) return
        const at = `cx="${fixed(pointA.x)}" cy="${fixed(pointA.y)}"`
        const disc = isPane ? 12 : 10
        bodies +=
          kind === "daylight"
            ? `<g${animate([shift(pointA, pointB)])}><circle ${at} r="44" fill="#fff4d6" opacity=".16"/><circle ${at} r="26" fill="#ffe9b0" opacity=".32"/><circle ${at} r="15" fill="#fff8e6"/></g>`
            : `<g${animate([shift(pointA, pointB)])}><circle class="sunglow" ${at} r="${isPane ? 30 : 26}"/><circle class="sun" ${at} r="${disc}"/>` +
              `${bodyLabel("Sun", pointA, pointB, disc + 6)}</g>`
      } else {
        if (pointA.alt < 0 && pointB.alt < 0) return
        const size = PLANETS.find(each => each[0] === body.id)?.[3] ?? 4
        // Colored by class, so the system look's light and dark each get theirs.
        bodies +=
          `<g${animate([shift(pointA, pointB)])}><circle class="p${body.id}" cx="${fixed(pointA.x)}" cy="${fixed(pointA.y)}" r="${size * 2.4}" opacity=".16"/>` +
          `<circle class="p${body.id}" cx="${fixed(pointA.x)}" cy="${fixed(pointA.y)}" r="${size}"/>` +
          `${bodyLabel(body.name, pointA, pointB, size + 6)}</g>`
      }
    })
    const owners = Array.from({ length: asked.length - first }, (_, index) => first + index)
    return { stars: starPaths, figures, named, bodies, owners }
  }

  // Words, never over each other or a body: the bodies' names first, then the
  // constellations', best known and highest first. `fits` says where a word may
  // lie, at both of the drawing's moments. Each set is for a range of window
  // widths: the wide one at the words' own sizes (by rank), the narrow one
  // fewer and larger.
  type WordSet = { set: string; sizes: readonly number[]; planet: number }
  const both = (a: Box, b: Box): Box => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) })
  const classed = (base: string, extra: string) => (extra === "" ? base : `${base} ${extra}`)
  const placeWords = (drawn: Drawn, fits: (box: Box) => boolean, middle: number, sets: readonly WordSet[]) => {
    const bodyWords = new Map<number, string>()
    let labels = ""
    for (const { set, sizes, planet } of sets) {
      // the bodies themselves, so no name lies over another's disc
      const disc = (p: Point, r: number): Box => ({ left: p.x - r, top: p.y - r, right: p.x + r, bottom: p.y + r })
      const taken: { box: Box; owner?: number }[] = drawn.owners.map(owner => {
        const { a, b, gap } = asked[owner] ?? { a: { x: 0, y: 0, alt: 0 }, b: { x: 0, y: 0, alt: 0 }, gap: 0 }
        return { box: both(disc(a, gap - 5), disc(b, gap - 5)), owner }
      })
      // a body's name may pass over where its own disc was
      const isFree = (a: Box, b: Box, owner?: number) => {
        const box = both(a, b)
        return !taken.some(other => (owner === undefined || other.owner !== owner) && overlaps(other.box, box)) && fits(a) && fits(b)
      }
      for (const owner of drawn.owners) {
        const { name, a, b, gap } = asked[owner] ?? { name: "", a: { x: 0, y: 0, alt: 0 }, b: { x: 0, y: 0, alt: 0 }, gap: 0 }
        const width = name.length * planet * 0.66
        let word = ""
        // toward the middle first: -1 ends the name left of the body
        for (const side of a.x > middle ? [-1, 1] : [1, -1]) {
          const boxOf = (p: Point): Box => {
            const left = side < 0 ? p.x - gap - width : p.x + gap
            return { left, top: p.y + 4 - planet, right: left + width, bottom: p.y + 7 }
          }
          if (!isFree(boxOf(a), boxOf(b), owner)) continue
          taken.push({ box: both(boxOf(a), boxOf(b)) })
          word = `<text class="${classed("planet", set)}" x="${fixed(side < 0 ? a.x - gap : a.x + gap)}" y="${fixed(a.y + 4)}"${side < 0 ? ' text-anchor="end"' : ""}>${name}</text>`
          break
        }
        bodyWords.set(owner, (bodyWords.get(owner) ?? "") + word)
      }
      labels += [...drawn.named]
        .filter(each => (sizes[each.rank] ?? 0) > 0)
        .sort((x, y) => x.rank - y.rank || y.a.alt - x.a.alt)
        .map(each => {
          const size = sizes[each.rank] ?? 10
          const boxOf = (p: Point): Box => ({ left: p.x - 2, top: p.y - size, right: p.x + each.name.length * size * 0.86 + 2, bottom: p.y + 3 })
          if (!isFree(boxOf(each.a), boxOf(each.b))) return ""
          taken.push({ box: both(boxOf(each.a), boxOf(each.b)) })
          return `<text class="${classed(`r${each.rank}`, set)}" x="${fixed(each.a.x)}" y="${fixed(each.a.y)}"${animate([shift(each.a, each.b)])}>${each.name.toUpperCase()}</text>`
        })
        .join("")
    }
    return { bodyWords, labels }
  }
  const withWords = (bodies: string, bodyWords: ReadonlyMap<number, string>) => bodies.replace(/\u0001(\d+)\u0001/g, (_, index: string) => bodyWords.get(Number(index)) ?? "")

  // The left gutter's key to the dome: north at the top and east on the left,
  // as the chart reads held overhead.
  const compassKey = (width: number) => {
    const r = 30
    const cx = width / 2
    const cy = 12 + 30 + r
    const svg =
      `<text class="gh" x="0" y="12">LOOKING UP</text>` +
      `<circle class="key" cx="${fixed(cx)}" cy="${cy}" r="${r}"/><path class="key" d="M${fixed(cx - r)} ${cy}H${fixed(cx + r)}M${fixed(cx)} ${cy - r}V${cy + r}"/>` +
      `<text class="gm mark" x="${fixed(cx)}" y="${cy - r - 8}">N</text><text class="gm mark" x="${fixed(cx)}" y="${cy + r + 20}">S</text>` +
      `<text class="gm mark" x="${fixed(cx - r - 16)}" y="${cy + 6}">E</text><text class="gm mark" x="${fixed(cx + r + 16)}" y="${cy + 6}">W</text>`
    return { svg, height: cy + r + 26 }
  }
  // The list of what is up now, highest first, with where to look: the
  // compass point and the height above the horizon.
  const upList = (width: number) => {
    let svg = `<text class="gh" x="0" y="12">UP NOW</text>`
    let row = 12
    const shown = [...upNow].sort((a, b) => b.alt - a.alt).slice(0, 7)
    for (const body of shown) {
      const each = listRow(`<circle class="${body.name === "Sun" ? "sun gs" : "planet gd"}" cx="5" cy="${row + 22}" r="4"/>`, body.name, `${pointOf(body.az)} ${Math.round(body.alt / RAD)}°`, row + 27, width)
      svg += each.svg
      row = each.row
    }
    if (shown.length === 0) {
      row += 27
      svg += `<text class="gb" x="0" y="${row}" opacity=".7">No planets up</text>`
    }
    return { svg, height: row + 8 }
  }

  // The dome: the sky drawn once, through the dome's projection.
  const domeDrawn = isView ? undefined : drawSky(from, to, () => true, false)

  // The ecliptic, the Sun's road, which the planets keep near.
  let ecliptic = ""
  if (kind === "planets") {
    let pathA = ""
    let pathB = ""
    let open = false
    for (let degrees = 0; degrees <= 360; degrees += 4) {
      const [ra, dec] = equatorialOf(Math.cos(degrees * RAD), Math.sin(degrees * RAD), 0)
      const a = from.project(...horizontal(ra, dec, from.lst, from.lat))
      const b = to.project(...horizontal(ra, dec, to.lst, to.lat))
      if (!a || !b) {
        open = false
        continue
      }
      pathA += `${open ? "L" : "M"}${fixed(a.x)} ${fixed(a.y)}`
      pathB += `${open ? "L" : "M"}${fixed(b.x)} ${fixed(b.y)}`
      open = true
    }
    if (pathA !== "") ecliptic = `<path class="ecliptic" d="${pathA}"${animate([pathGlide(pathA, pathB)])}/>`
  }

  // The right gutter's list for the chart of constellations: the best known
  // ones nearest the zenith now, highest first.
  const overhead = (domeDrawn?.named ?? [])
    .filter(each => each.a.alt > 40 * RAD)
    .sort((a, b) => a.rank - b.rank || b.a.alt - a.a.alt)
    .slice(0, 5)
    .sort((a, b) => b.a.alt - a.a.alt)
  const overheadList = (width: number) => {
    let svg = `<text class="gh" x="0" y="12">OVERHEAD NOW</text>`
    let row = 12
    for (const each of overhead) {
      const azimuth = Math.atan2(-(each.a.x - DOME.x), -(each.a.y - DOME.y))
      const value = each.a.alt > 84 * RAD ? `${Math.round(each.a.alt / RAD)}°` : `${pointOf(azimuth)} ${Math.round(each.a.alt / RAD)}°`
      const line = listRow(`<circle class="key" cx="5" cy="${row + 22}" r="3.5"/>`, each.name, value, row + 27, width)
      svg += line.svg
      row = line.row
    }
    if (overhead.length === 0) {
      row += 27
      svg += `<text class="gb" x="0" y="${row}" opacity=".7">None high now</text>`
    }
    return { svg, height: row + 8 }
  }
  // A dome turned toward a point says where it looks, in place of the compass.
  const lookingKey = (width: number) => {
    if (center === undefined) return compassKey(width)
    const name = listRow("", center.name, "", 12 + 30, width)
    const toward = `${pointOf(center.az)}, ${Math.round(center.alt / RAD)}° up`
    return { svg: `<text class="gh" x="0" y="12">LOOKING AT</text>${name.svg.replace('x="16"', 'x="0"')}<text class="gb" x="0" y="${name.row + 24}">${toward}</text>`, height: name.row + 32 }
  }
  // Two cards' contents one under the other, in one card.
  const stacked = (first: SkyCard, second: SkyCard | undefined): SkyCard =>
    second === undefined
      ? first
      : width => {
          const top = first(width)
          const below = second(width)
          return { svg: `${top.svg}<g transform="translate(0 ${fixed(top.height + 22)})">${below.svg}</g>`, height: top.height + 22 + below.height }
        }
  // Every card sits in the left gutter: on a dome the dome holds the right
  // side; a view's list is drawn in its left window's svg (paneList).
  const blocks: Block[] =
    kind === "constellations"
      ? [{ side: "left", build: stacked(compassKey, overheadList) }]
      : kind === "planets"
        ? [{ side: "left", build: stacked(compassKey, upList) }]
        : kind === "satellites"
          ? [{ side: "left", build: stacked(stacked(lookingKey, layer?.left), layer?.right ?? upList) }]
          : []
  // The layer draws once the cards' places are known, so its names keep clear
  // of the chat. No card covers the dome, only the chat its eastern rim.
  const view: SkyLayerView = { project, span, elapsed, isBlocked: box => box.left < CHAT_EDGE + 2 }
  let drawing = layer?.draw(view)

  const colors = (p: Palette, starsShown: number) =>
    `.s{fill:none;stroke-linecap:round;opacity:${fixed(starsShown * 0.85)}}` +
    p.tints.map((tint, i) => `.c${i}{stroke:${tint}}`).join("") +
    `.figure{fill:none;stroke:${p.figure};stroke-width:${kind === "planets" || kind === "satellites" ? 0.9 : 1.3};stroke-linejoin:round;opacity:${kind === "planets" || kind === "satellites" ? fixed(p.figureOpacity * 0.5) : p.figureOpacity}}` +
    `text{font-family:sans-serif;fill:${p.label};letter-spacing:.14em}.planet{fill:${p.planetLabel}}.mark{fill:${p.mark}}.hm{fill:${p === PAPER ? p.page : p.mark}}` +
    `.ecliptic{fill:none;stroke:${p.ecliptic};stroke-width:1.2;stroke-dasharray:3 7;opacity:.5}` +
    `.page{fill:${p.page}}.ring{fill:none;stroke:${p.ring};stroke-opacity:.45;stroke-width:1.5}.grid{fill:none;stroke:${p.grid};stroke-opacity:.12}.ground{fill:${p.ground}}` +
    PLANETS.map(([id, , color]) => `.p${id}{fill:${p === PAPER ? p.planetLabel : color}}`).join("") +
    `.mo{fill:none;stroke:${p === PAPER ? p.ring : p.moonLit};stroke-width:1;opacity:.45}` +
    `.ml{fill:${p.moonLit};stroke:${p === PAPER ? p.ring : "none"};stroke-width:.8}.md{fill:${p.moonDark}}.mg{fill:${p.moonLit}}` +
    `.sun{fill:${p.sun}}.sunglow{fill:${p.sunGlow};opacity:${p === PAPER ? 0.18 : 0.12}}.card{fill:${p.page};opacity:.86}.key{fill:none;stroke:${p.ring};stroke-opacity:.5}` +
    `.top{stop-color:${look === "light" || p === PAPER ? PAPER.domeTop : lit.top}}.low{stop-color:${look === "light" || p === PAPER ? PAPER.domeLow : lit.low}}` +
    (center === undefined ? "" : `.gr{fill:${p.ground};opacity:${p === PAPER ? 0.16 : 0.82}}.hz{fill:none;stroke:${p.ring};stroke-opacity:.5;stroke-width:1.2}`) +
    (drawing?.css(p === PAPER) ?? "")
  const twinkles =
    `@keyframes twinkle0{from{opacity:${fixed(starLight * 0.6)}}to{opacity:${fixed(starLight)}}}` +
    `@keyframes twinkle1{from{opacity:${fixed(starLight * 0.65)}}to{opacity:${fixed(starLight)}}}` +
    `@keyframes twinkle2{from{opacity:${fixed(starLight * 0.7)}}to{opacity:${fixed(starLight)}}}`
  const stops = `<stop offset="0" class="top"${animate([topGlide])}/><stop offset="1" class="low"${animate([lowGlide])}/>`
  const styleOf = () =>
    (look === "system" ? `${colors(PAPER, 1)}@media (prefers-color-scheme: dark){${colors(NIGHT, starLight)}}` : colors(palette, starLight)) +
    // The names are quiet scenery; the gutters' cards carry what is read.
    (isView
      ? `.gh.pl{font-size:${PANE_LIST - 1}px}.gb.pl{font-size:${PANE_LIST}px}.r1{font-size:13px;opacity:.72}.r2{font-size:12px;opacity:.58}.planet{font-size:15px;letter-spacing:.06em;opacity:.92}.mark{font-size:15px;opacity:.75;letter-spacing:0;text-anchor:middle}`
      : `.r1{font-size:15px;opacity:.62}.r2{font-size:13px;opacity:.5}.planet{font-size:16px;letter-spacing:.06em;opacity:.9}.mark{font-size:18px;opacity:.75;letter-spacing:0;text-anchor:middle}`) +
    `.gh{font-size:14px;letter-spacing:.12em;opacity:.85}.gb{font-size:15px;letter-spacing:.04em}.gm{font-size:17px;letter-spacing:0;text-anchor:middle}` +
    `.gn{display:none}@media (max-width:1399px){.gw{display:none}.gn{display:inline}}` +
    // The daylight view's window is light while the Sun is less than 6
    // degrees down, so its list sits on a pale card in dark ink then.
    // The window's names are inked dark then too, to read on the lit sky.
    (kind === "daylight" && from.sunAlt > -6 * RAD ? `.card{fill:#eef3f9;opacity:.88}.gh,.gb,.gd{fill:#22314f}.gs{fill:#e09a2c}.planet,.r1,.r2{fill:#22314f}` : "") +
    (isView
      ? `.dn.r1{font-size:${fixed(13 * PANE_GROW)}px}.dn.planet{font-size:${fixed(15 * PANE_GROW)}px}.dn{display:none}@media (max-width:${DOME_NARROW - 1}px){.dw{display:none}.dn{display:inline}.hm{font-size:${fixed(15 * PANE_GROW)}px}}`
      : `.dn.r1{font-size:${fixed(15 * DOME_GROW)}px}.dn.planet{font-size:${fixed(16 * DOME_GROW)}px}.dn{display:none}@media (max-width:${DOME_NARROW - 1}px){.dw{display:none}.dn{display:inline}}`) +
    twinkles +
    keyframes +
    (drawing?.shared ?? "") +
    // Without motion the sky rests at the drawing's first moment.
    `@media (prefers-reduced-motion: reduce){*{animation:none!important}}`

  if (isView) {
    // What a window is worth pointing at, at a moment: the bodies by their
    // worth once they are up, and a little for each best-known constellation.
    const targetsAt = (moment: Moment, bodies: readonly Body[]): Target[] => [
      ...bodies.map(body => ({ alt: body.alt, az: body.az, weight: (WORTH[body.id] ?? 1) * smooth(body.alt / RAD, -1, 3) })),
      ...data.names
        .filter(each => each[3] === 1)
        .map(([, ra, dec]) => {
          const [alt, az] = horizontal(ra * RAD, dec * RAD, moment.lst, moment.lat)
          return { alt, az, weight: 0.15 * smooth(alt / RAD, 4, 10) }
        }),
    ]
    const targetsFrom = targetsAt(from, bodiesFrom)
    const targetsTo = end === undefined ? targetsFrom : targetsAt(to, bodiesTo)
    const sets: WordSet[] = [
      { set: "dw", sizes: [0, 13, 12, 0], planet: 15 },
      { set: "dn", sizes: [0, 13 * PANE_GROW, 0, 0], planet: 15 * PANE_GROW },
    ]
    const angleFrom = (a: number, b: number) => ((((a - b + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI
    // a pine's own size and whether it stands, from its place in the line
    const chance = (index: number, salt: number) => {
      let value = Math.imul(index + 1, 2654435761) ^ Math.imul(salt + 1, 40503)
      value = Math.imul(value ^ (value >>> 15), 2246822519)
      value ^= value >>> 13
      return (value >>> 0) / 4294967296
    }
    const looksFrom = paneLooks(facing, targetsFrom)
    const looksTo = end === undefined ? looksFrom : paneLooks(facing, targetsTo)
    // the list over the left window, in its units: highest first, with where to look
    const paneList = (width: number) => {
      const shown = [...upNow].sort((a, b) => b.alt - a.alt).slice(0, 7)
      let row = 26
      let svg = `<text class="gh pl" x="12" y="${row}">UP NOW</text>`
      for (const body of shown) {
        row += 32
        svg +=
          `<circle class="${body.name === "Sun" ? "sun gs" : "planet gd"}" cx="17" cy="${row - 6}" r="5"/>` +
          `<text class="gb pl" x="31" y="${row}">${body.name}</text><text class="gb pl" x="${width - 12}" y="${row}" text-anchor="end">${pointOf(body.az)} ${Math.round(body.alt / RAD)}°</text>`
      }
      if (shown.length === 0) {
        row += 32
        svg += `<text class="gb pl" x="12" y="${row}" opacity=".7">No planets up</text>`
      }
      return `<rect class="card" x="1" y="1" width="${width - 2}" height="${row + 14}" rx="10"/>${svg}`
    }
    const panes = PANES.map((pane, side) => {
      const lookA = looksFrom[side] ?? facing
      const lookB = looksTo[side] ?? lookA
      const projectA = paneProjection(pane, lookA)
      const projectB = paneProjection(pane, lookB)
      const a = momentAt(ms, latDegrees, lonDegrees, projectA, data)
      const b = end === undefined ? a : momentAt(end, latDegrees, lonDegrees, projectB, data)
      const keep = (p: Point, margin: number) => p.x >= -margin && p.x <= pane.units + margin && p.y >= pane.top - margin && p.y <= PANE_TALL + margin
      const drawn = drawSky(a, b, keep, true)
      // inside the window's frame, by a little
      const fits = (box: Box) => box.left >= 6 && box.right <= pane.units - 6 && box.top >= pane.top + 6 && box.bottom <= PANE_TALL - 6
      const placed = placeWords(drawn, fits, pane.units / 2, sets)
      // The ground: the horizon's own curve, filled, and a ragged line of
      // pines along it, each at its own bearing, so the two windows agree
      // and the line pans with a window.
      const groundOf = (projectAt: Projection, lookAt: number) => {
        const points: Point[] = []
        for (let degrees = -60; degrees <= 60; degrees += 4) {
          const point = projectAt(0, lookAt + degrees * RAD)
          if (point !== undefined) points.push(point)
        }
        const base = fixed(PANE_TALL + 40)
        return `M${fixed(points[0]?.x ?? 0)} ${base}${points.map(point => `L${fixed(point.x)} ${fixed(point.y)}`).join("")}L${fixed(points[points.length - 1]?.x ?? pane.units)} ${base}Z`
      }
      const groundA = groundOf(projectA, lookA)
      const groundB = groundOf(projectB, lookB)
      let pinesA = ""
      let pinesB = ""
      for (let index = 0; index < 240; index++) {
        const az = index * 1.5 * RAD
        if (Math.abs(angleFrom(az, lookA)) > 26 * RAD && Math.abs(angleFrom(az, lookB)) > 26 * RAD) continue
        if (chance(index, 1) > 0.55) continue
        const pointA = projectA(0, az)
        const pointB = projectB(0, az)
        if (pointA === undefined || pointB === undefined) continue
        const height = 12 + chance(index, 2) * 34
        const pine = (p: Point) => `M${fixed(p.x - height * 0.21)} ${fixed(p.y + 2)}L${fixed(p.x)} ${fixed(p.y - height)}L${fixed(p.x + height * 0.21)} ${fixed(p.y + 2)}Z`
        pinesA += pine(pointA)
        pinesB += pine(pointB)
      }
      // The horizon's compass points, of the sixteen, under it in the window.
      const letters = SIXTEEN.map((name, index) => {
        const pointA = projectA(0, index * 22.5 * RAD)
        const pointB = projectB(0, index * 22.5 * RAD)
        if (pointA === undefined || pointB === undefined || pointA.x < 22 || pointA.x > pane.units - 22) return ""
        return `<text class="mark hm" x="${fixed(pointA.x)}" y="${fixed(pointA.y + 26)}"${animate([shift(pointA, pointB)])}>${name}</text>`
      }).join("")
      const clip = `pane${pane.side}`
      const frame = `x="1" y="${pane.top + 1}" width="${pane.units - 2}" height="${PANE_TALL - pane.top - 2}" rx="12"`
      const svg =
        `<svg x="${pane.x}%" y="9%" width="${pane.width}%" height="77%" viewBox="0 0 ${pane.units} ${PANE_TALL}" preserveAspectRatio="xMidYMin meet">` +
        (pane.side === "left" ? paneList(pane.units) : "") +
        `<clipPath id="${clip}"><rect ${frame}/></clipPath><g clip-path="url(#${clip})">` +
        `<rect x="0" y="${pane.top}" width="${pane.units}" height="${PANE_TALL - pane.top}" fill="url(#sky)"/>` +
        `${drawn.figures}${drawn.stars}${placed.labels}${withWords(drawn.bodies, placed.bodyWords)}` +
        `<path class="ground" d="${groundA}"${animate([pathGlide(groundA, groundB)])}/><path class="ground" d="${pinesA}"${animate([pathGlide(pinesA, pinesB)])}/>${letters}</g>` +
        `<rect class="ring" ${frame}/></svg>`
      return svg
    })
    // The daylight view's page is the sky's own light, dimmed, so the room
    // the windows are in is as lit as the day outside; the other's, the look's.
    const wall = (light: { low: string }) => mix(light.low, "#0b1018", 0.55)
    const page =
      kind === "daylight"
        ? `<rect x="-3000" y="-3000" width="9000" height="9000" style="fill:${wall(lightFrom)}${end === undefined ? "" : `;animation:${glide(wall(lightFrom), wall(lightTo), "fill") || "none"} ${fixed(span)}s linear -${fixed(elapsed)}s both`}"/>`
        : `<rect class="page" x="-3000" y="-3000" width="9000" height="9000"/>`
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${styleOf()}</style>` +
      `<defs><linearGradient id="sky" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${PANE_HORIZON}">${stops}</linearGradient></defs>` +
      page +
      panes.join("") +
      blocks.map(block => gutterBlock(block.side, block.build)).join("") +
      `</svg>`
    )
  }

  // Words on the dome stay inside its ring, which clips what runs past it,
  // and right of the chat (a name left of it, when it cannot turn to the
  // zenith's side, is left out). The dome is small in a narrow window, so it
  // has a second set, fewer and larger, shown there.
  const drawn = domeDrawn ?? drawSky(from, to, () => true, false)
  const insideRing = (box: Box) =>
    [
      [box.left, box.top],
      [box.right, box.top],
      [box.left, box.bottom],
      [box.right, box.bottom],
    ].every(([x = 0, y = 0]) => Math.hypot(x - DOME.x, y - DOME.y) <= DOME.radius - 3) && box.left >= CHAT_EDGE + 2
  const placed = placeWords(
    drawn,
    insideRing,
    DOME.x,
    DOME_WORDS.map(({ grow, set }) => ({ set, sizes: grow === 1 ? [0, 15, 13, 0] : [0, 15 * grow, 0, 0], planet: 16 * grow })),
  )
  const bodies = withWords(drawn.bodies, placed.bodyWords)
  const labels = placed.labels

  // The dome held to the right, its N and S just outside the ring.
  const { x, y, radius } = DOME
  let cardinal = `<text class="mark" x="${x}" y="${y - radius - 8}">N</text><text class="mark" x="${x}" y="${y + radius + 21}">S</text>`
  let grid = `<circle class="grid" cx="${x}" cy="${y}" r="${fixed(radius * Math.tan(30 * RAD))}"/><circle class="grid" cx="${x}" cy="${y}" r="${fixed(radius * Math.tan(15 * RAD))}"/>`
  let ground = ""
  if (center !== undefined) {
    // Turned toward a point, the chart shows the real horizon as a circle and
    // the ground beyond it, with the compass points where they meet it.
    const horizon = horizonCircle(center)
    const circle = (cx: number, cy: number, r: number) => `M${fixed(cx - r)} ${fixed(cy)}a${fixed(r)} ${fixed(r)} 0 1 0 ${fixed(2 * r)} 0a${fixed(r)} ${fixed(r)} 0 1 0 ${fixed(-2 * r)} 0`
    ground = `<path class="gr" fill-rule="evenodd" d="${circle(x, y, radius)}${circle(horizon.x, horizon.y, horizon.r)}"/><circle class="hz" cx="${fixed(horizon.x)}" cy="${fixed(horizon.y)}" r="${fixed(horizon.r)}"/>`
    grid = ""
    cardinal = [0, 90, 180, 270]
      .map(degrees => {
        const point = project(0, degrees * RAD)
        if (point === undefined || Math.hypot(point.x - x, point.y - y) > radius - 18 || point.x - 30 < CHAT_EDGE) return ""
        const out = Math.atan2(point.y - horizon.y, point.x - horizon.x)
        return `<text class="mark" x="${fixed(point.x + Math.cos(out) * 20)}" y="${fixed(point.y + Math.sin(out) * 20 + 5)}">${pointOf(degrees * RAD)}</text>`
      })
      .join("")
  }
  const cardsSvg = blocks.map(block => gutterBlock(block.side, block.build)).join("")
  const page = () =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${styleOf()}</style>` +
    `<defs><radialGradient id="dome">${stops}</radialGradient>` +
    `<clipPath id="inside"><circle cx="${x}" cy="${y}" r="${radius}"/></clipPath></defs>` +
    `<rect class="page" x="-3000" y="-3000" width="9000" height="9000"/>` +
    `<svg x="${DOME_AT.x}%" y="9%" width="${DOME_AT.width}%" height="77%" viewBox="${DOME_BOX}" preserveAspectRatio="xMidYMid meet">` +
    `<circle cx="${x}" cy="${y}" r="${radius}" fill="url(#dome)"/>` +
    `<g clip-path="url(#inside)">${grid}` +
    `${ecliptic}${drawn.figures}${drawn.stars}${labels}${bodies}${ground}${drawing?.svg ?? ""}${center === undefined ? "" : cardinal}</g>` +
    `<circle class="ring" cx="${x}" cy="${y}" r="${radius}"/>${center === undefined ? cardinal : ""}</svg>` +
    cardsSvg +
    `</svg>`
  // A layer that would take the drawing past MOST, as the app spells it out,
  // draws fewer of its things, the least important first.
  let svg = page()
  for (let limit = drawing?.count ?? 0; layer !== undefined && limit > 0 && rewrittenLength(svg) > MOST; ) {
    limit = Math.floor(limit * 0.8)
    drawing = layer.draw({ ...view, limit })
    svg = page()
  }
  return svg
}
