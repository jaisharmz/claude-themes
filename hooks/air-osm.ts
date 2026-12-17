// OpenStreetMap at the large airports, for the spotter (hooks/air-spotter.ts):
// taxiways with their names, aprons, terminals and hangars, gates and stands
// with their refs, and holding points. One file per airport,
// scenes/air-osm/<code>.json, made by src/air/prepare-osm.mjs from the
// Overpass API's answers that src/air/osm-fetch.mjs saved, and read only
// while that airport is shown. © OpenStreetMap contributors, under the Open
// Database License 1.0: the files are offered under the ODbL
// (scenes/air-osm/LICENSE.md, src/air/NOTICE.md), and every scene drawn from
// them says so.
//
// The answers are someone else's data: they are read as JSON and checked
// field by field, and nothing in them is ever run.

import type { LatLon } from "./air"

const RAD = Math.PI / 180
const EARTH_KM = 6371.0088
// Positions are whole units of 1/100,000 degree (about a metre), each
// shape's first point from the file's origin and the rest step by step.
const UNIT = 100_000

export type OsmLine = { name: string; isLane: boolean; points: LatLon[] }
export type OsmArea = { name: string; levels?: number; ring: LatLon[] }
export type OsmPoint = { ref: string; at: LatLon }
export type OsmField = { code: string; date: string; taxiways: OsmLine[]; aprons: OsmArea[]; terminals: OsmArea[]; hangars: OsmArea[]; gates: OsmPoint[]; stands: OsmPoint[]; holds: LatLon[] }

// ---------- preparing a file from an Overpass answer ----------

type Raw = Record<string, unknown>
const isObject = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value)
const finite = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined)
// a tag's text, trimmed and kept short, with nothing but plain characters
const tagOf = (tags: Raw, key: string, most = 40): string => {
  const value = tags[key]
  return typeof value === "string" ? value.replace(/[\u0000-\u001f<>&"]/g, "").trim().slice(0, most) : ""
}
const pointOf = (raw: unknown): LatLon | undefined => {
  if (!isObject(raw)) return undefined
  const lat = finite(raw.lat)
  const lon = finite(raw.lon)
  return lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180 ? undefined : { lat, lon }
}
// A way's or a relation member's geometry, at most 4,000 points.
const geometryOf = (raw: unknown): LatLon[] => (Array.isArray(raw) ? raw.slice(0, 4000).map(pointOf).filter((point): point is LatLon => point !== undefined) : [])

// Ramer-Douglas-Peucker on a flat map round the first point, in metres.
function simplified(points: readonly LatLon[], metres: number): LatLon[] {
  if (points.length < 3) return [...points]
  const origin = points[0] ?? { lat: 0, lon: 0 }
  const cos = Math.cos(origin.lat * RAD)
  const flat = points.map(point => [(point.lon - origin.lon) * RAD * EARTH_KM * 1000 * cos, (point.lat - origin.lat) * RAD * EARTH_KM * 1000] as const)
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length > 0) {
    const [first, last] = stack.pop() ?? [0, 0]
    const [ax, ay] = flat[first] ?? [0, 0]
    const [bx, by] = flat[last] ?? [0, 0]
    const length = Math.hypot(bx - ax, by - ay)
    let farthest = -1
    let most = 0
    for (let at = first + 1; at < last; at++) {
      const [px, py] = flat[at] ?? [0, 0]
      const distance = length === 0 ? Math.hypot(px - ax, py - ay) : Math.abs((by - ay) * px - (bx - ax) * py + bx * ay - by * ax) / length
      if (distance > most) {
        most = distance
        farthest = at
      }
    }
    if (farthest >= 0 && most > metres) {
      keep[farthest] = 1
      stack.push([first, farthest], [farthest, last])
    }
  }
  return points.filter((_, at) => keep[at] === 1)
}

type Sorted = { taxiways: OsmLine[]; aprons: OsmArea[]; terminals: OsmArea[]; hangars: OsmArea[]; gates: OsmPoint[]; stands: OsmPoint[]; holds: LatLon[] }

// The answer's elements sorted into what the spotter draws. Taxiways and
// taxilanes are lines; aprons, terminals (aeroway=terminal or
// building=terminal) and hangars areas, from closed ways or from a
// multipolygon's outer members; gates, stands (parking positions) and
// holding positions points, a way among them by its middle.
export function sortOsm(answer: unknown): Sorted {
  const out: Sorted = { taxiways: [], aprons: [], terminals: [], hangars: [], gates: [], stands: [], holds: [] }
  const elements = isObject(answer) && Array.isArray(answer.elements) ? answer.elements.slice(0, 60_000) : []
  const middleOf = (points: readonly LatLon[]): LatLon | undefined => (points.length === 0 ? undefined : { lat: points.reduce((sum, point) => sum + point.lat, 0) / points.length, lon: points.reduce((sum, point) => sum + point.lon, 0) / points.length })
  for (const element of elements) {
    if (!isObject(element) || !isObject(element.tags)) continue
    const tags = element.tags
    const aeroway = tagOf(tags, "aeroway")
    const isTerminal = aeroway === "terminal" || tagOf(tags, "building") === "terminal"
    const name = tagOf(tags, "ref") || tagOf(tags, "name")
    const levelsText = tagOf(tags, "building:levels", 6)
    const levels = /^\d{1,2}(\.\d+)?$/.test(levelsText) ? Number(levelsText) : undefined
    const type = element.type
    // the shapes an element has: a node's point, a way's line, a relation's outer rings
    const shapes: LatLon[][] = []
    if (type === "node") {
      const point = pointOf(element)
      if (point !== undefined) shapes.push([point])
    } else if (type === "way") shapes.push(geometryOf(element.geometry))
    else if (type === "relation" && Array.isArray(element.members)) {
      for (const member of element.members.slice(0, 200)) if (isObject(member) && member.type === "way" && (member.role === "outer" || member.role === "")) shapes.push(geometryOf(member.geometry))
    }
    for (const shape of shapes) {
      if (shape.length === 0) continue
      const area = (): OsmArea | undefined => (shape.length >= 4 ? { name: tagOf(tags, "name"), ...(levels === undefined ? {} : { levels }), ring: shape } : undefined)
      if (aeroway === "taxiway" || aeroway === "taxilane") {
        if (shape.length >= 2) out.taxiways.push({ name, isLane: aeroway === "taxilane", points: shape })
      } else if (aeroway === "apron") {
        const each = area()
        if (each !== undefined) out.aprons.push(each)
      } else if (isTerminal) {
        const each = area()
        if (each !== undefined) out.terminals.push(each)
      } else if (aeroway === "hangar") {
        const each = area()
        if (each !== undefined) out.hangars.push(each)
      } else if (aeroway === "gate" || aeroway === "parking_position") {
        const at = middleOf(shape)
        if (at !== undefined) (aeroway === "gate" ? out.gates : out.stands).push({ ref: name, at })
      } else if (aeroway === "holding_position") {
        const at = middleOf(shape)
        if (at !== undefined) out.holds.push(at)
      }
    }
  }
  return out
}

// The file's text for an airport, simplified until it is at most `most`
// characters: finer shapes first, then coarser, then without the stands, the
// taxilanes and the hangars, and last with only the longest taxiways.
export function prepareOsmField(answer: unknown, code: string, date: string, most = 40_000): string {
  const sorted = sortOsm(answer)
  const all = [...sorted.taxiways.flatMap(line => line.points), ...sorted.aprons.flatMap(area => area.ring), ...sorted.terminals.flatMap(area => area.ring), ...sorted.gates.map(point => point.at)]
  const origin = all.length === 0 ? { lat: 0, lon: 0 } : { lat: Math.round((all.reduce((sum, point) => sum + point.lat, 0) / all.length) * UNIT) / UNIT, lon: Math.round((all.reduce((sum, point) => sum + point.lon, 0) / all.length) * UNIT) / UNIT }
  const units = (point: LatLon): [number, number] => [Math.round((point.lat - origin.lat) * UNIT), Math.round((point.lon - origin.lon) * UNIT)]
  const steps = (points: readonly LatLon[]): number[] => {
    const out: number[] = []
    let previous: [number, number] = [0, 0]
    for (const point of points) {
      const here = units(point)
      if (out.length > 0 && here[0] === previous[0] && here[1] === previous[1]) continue
      out.push(here[0] - previous[0], here[1] - previous[1])
      previous = here
    }
    return out
  }
  let text = ""
  const tries: [number, boolean, boolean, boolean, number][] = [[1.5, true, true, true, 1], [3, true, true, true, 1], [6, true, true, true, 1], [10, true, true, true, 1], [10, false, true, true, 1], [10, false, false, true, 1], [16, false, false, false, 1], [30, false, false, false, 1]]
  for (let share = 0.7; share > 0.01; share *= 0.7) tries.push([30, false, false, false, share])
  const lengthOf = (points: readonly LatLon[]) => points.reduce((sum, point, index) => sum + (index === 0 ? 0 : Math.hypot(point.lat - (points[index - 1]?.lat ?? point.lat), (point.lon - (points[index - 1]?.lon ?? point.lon)) * Math.cos(point.lat * RAD))), 0)
  const byLength = [...sorted.taxiways].sort((a, b) => lengthOf(b.points) - lengthOf(a.points))
  for (const [metres, isStands, isLanes, isHangars, share] of tries) {
    const kept = byLength.slice(0, Math.max(1, Math.round(byLength.length * share)))
    const lines = sorted.taxiways.filter(line => (isLanes || !line.isLane) && (share === 1 || kept.includes(line))).map(line => ({ points: simplified(line.points, metres), line }))
    const file = {
      v: 1,
      code,
      date,
      unit: UNIT,
      at: [origin.lat, origin.lon],
      t: lines.filter(each => each.points.length >= 2).map(each => [each.line.name, each.line.isLane ? 1 : 0, ...steps(each.points)]),
      a: sorted.aprons.map(area => steps(simplified(area.ring, metres))).filter(ring => ring.length >= 6),
      b: sorted.terminals.map(area => [area.name, area.levels ?? 0, ...steps(simplified(area.ring, metres))]).filter(row => row.length >= 8),
      h: isHangars ? sorted.hangars.map(area => steps(simplified(area.ring, metres))).filter(ring => ring.length >= 6) : [],
      g: sorted.gates.map(point => [point.ref, ...units(point.at)]),
      s: isStands ? sorted.stands.map(point => [point.ref, ...units(point.at)]) : [],
      p: sorted.holds.map(units),
    }
    text = JSON.stringify(file)
    if (text.length <= most) break
  }
  return text
}

// ---------- reading a file ----------

const textOf = (value: unknown): string => (typeof value === "string" ? value.slice(0, 40) : "")
// A file's shapes back as places.
export function parseOsmField(text: string): OsmField | undefined {
  const raw = JSON.parse(text) as unknown
  if (!isObject(raw) || raw.v !== 1 || !Array.isArray(raw.at)) return undefined
  const unit = finite(raw.unit) ?? UNIT
  const origin = { lat: finite(raw.at[0]) ?? 0, lon: finite(raw.at[1]) ?? 0 }
  const place = (lat: number, lon: number): LatLon => ({ lat: origin.lat + lat / unit, lon: origin.lon + lon / unit })
  const walk = (numbers: readonly unknown[]): LatLon[] => {
    const out: LatLon[] = []
    let lat = 0
    let lon = 0
    for (let at = 0; at + 1 < numbers.length; at += 2) {
      lat += finite(numbers[at]) ?? 0
      lon += finite(numbers[at + 1]) ?? 0
      out.push(place(lat, lon))
    }
    return out
  }
  const rows = (key: string): unknown[][] => (Array.isArray(raw[key]) ? (raw[key] as unknown[]).filter((row): row is unknown[] => Array.isArray(row)) : [])
  const pointRow = (row: readonly unknown[]): OsmPoint => ({ ref: textOf(row[0]), at: place(finite(row[1]) ?? 0, finite(row[2]) ?? 0) })
  return {
    code: textOf(raw.code),
    date: textOf(raw.date),
    taxiways: rows("t").map(row => ({ name: textOf(row[0]), isLane: row[1] === 1, points: walk(row.slice(2)) })).filter(line => line.points.length >= 2),
    aprons: rows("a").map(row => ({ name: "", ring: walk(row) })).filter(area => area.ring.length >= 3),
    terminals: rows("b").map(row => ({ name: textOf(row[0]), ...((finite(row[1]) ?? 0) > 0 ? { levels: finite(row[1]) ?? 0 } : {}), ring: walk(row.slice(2)) })).filter(area => area.ring.length >= 3),
    hangars: rows("h").map(row => ({ name: "", ring: walk(row) })).filter(area => area.ring.length >= 3),
    gates: rows("g").map(pointRow),
    stands: rows("s").map(pointRow),
    holds: rows("p").map(row => place(finite(row[0]) ?? 0, finite(row[1]) ?? 0)),
  }
}

// The files read this session, by airport code; null for an airport with none.
const fields = new Map<string, OsmField | null>()
export const OSM_FOLDER = "air-osm"
export const osmFile = (code: string): string => `${OSM_FOLDER}/${code}.json`
export async function noteOsm(file: (name: string) => Promise<string>, code: string): Promise<void> {
  if (fields.has(code)) return
  try {
    fields.set(code, parseOsmField(await file(osmFile(code))) ?? null)
  } catch {
    // no file for this airport (OpenStreetMap has nothing there, or it was not fetched)
    fields.set(code, null)
  }
}
export const osmFieldOf = (code: string): OsmField | undefined => fields.get(code) ?? undefined
// Holds a field as if it had been read, or none; for tests.
export function holdOsm(code: string, field: OsmField | null): void {
  fields.set(code, field)
}
export function forgetOsm(): void {
  fields.clear()
}
