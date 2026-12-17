// Find My: around you. The people who share their location with the person,
// and their devices and AirTags, around them on a map, on a Mac only. The
// Themes Mac app (its FindMyReader) reads what the Find My
// app shows on screen through the macOS accessibility tree, the lists' words
// and the map pins' places, and writes it to .themes-findmy.json in the
// settings folder; it reads only while this scene asks, which the scene does
// by writing .themes-findmy-wanted.json at each load. Nothing here fetches
// anything or names a place to any service: positions come from Find My's
// own map (a pin's bearing from the person, and its distance), or failing
// that from the place's words matched against the offline places
// (hooks/earth-places.ts) and airports (scenes/air-data.json). The data
// stays in the settings folder, which is never shipped.
//
// Settings, `findmy` in .themes-settings.json: `people: "off"` hides the
// people (shown by default), `sharing: "show"` keeps them on screen while the
// screen is shared or recorded (hidden then by default), and `focus: <name>`
// centres the map on one of them.

import type { FeedContext } from "./feeds"
import { hashOf, isObject, num, str } from "./earth"
import type { LatLon } from "./earth"
import { airWorldOf, bearingOf, distanceKm, travel } from "./air"
import type { Airport } from "./air"
import { PLACES_FILE, loadedGazetteer, placeOf, plain } from "./earth-places"
import type { NowItem, NowSection } from "./now"

export const FINDMY_ID = "findmy"
export const FINDMY_FILE = ".themes-findmy.json"
export const WANTED_FILE = ".themes-findmy-wanted.json"
// A local file, so it is read often: a share that starts hides the people within seconds.
export const FINDMY_EVERY_MS = 5_000
// The app reads every three minutes while asked; a file older than this reads as stale.
export const STALE_MS = 12 * 60_000
// The wanted flag is written at most this often.
const WANTED_EVERY_MS = 60_000
export const MI_KM = 1.609344
// runtime.ts's HOME_PLACE: the generic place until /themes here sets one
const GENERIC_PLACE = { lat: 40.71, lon: -74.01 }

export type FindMyStatus = "located" | "with-you" | "no-location" | "address-unavailable" | "paused"
export type FindMyThing = {
  name: string
  status: FindMyStatus
  place?: string
  time?: string
  // minutes since Find My last located it, as its time said at the read
  age?: number
  paused?: true
  miles?: number
  milesHigh?: number
  battery?: string
  // from Find My's map: the true bearing from the person, and the distance measured on it
  bearing?: number
  mapMiles?: number
  cluster?: true
  // when it was last seen located, ISO, as far as the app has seen
  seen?: string
}
// The Themes app keeps the last good reading in the file whatever happens
// after it: `at` is when the people in it were read, `state` and `checked` say
// how Find My stood at the latest look (not open, no access, the screen locked).
export type FindMyFile = {
  at: number
  checked?: number
  // "other-tab": Find My shows Devices or Items, and the people stay as last read
  state: "ok" | "no-access" | "not-open" | "no-window" | "locked" | "failed" | "other-tab"
  capturing: boolean
  mePlace?: string
  heading: number
  pxPerMile?: number
  people: FindMyThing[]
  devices: FindMyThing[]
  items: FindMyThing[]
  devicesAt?: number
}
// What the scene draws from: the file, and how it stands.
export type FindMyData = {
  // "none": no file at all (the Themes app is not running, or has not read yet)
  status: "live" | "stale" | "none"
  file?: FindMyFile
  loadedAt: number
}

const STATES: readonly FindMyFile["state"][] = ["ok", "no-access", "not-open", "no-window", "locked", "failed", "other-tab"]
const STATUSES: readonly FindMyStatus[] = ["located", "with-you", "no-location", "address-unavailable", "paused"]
const timeOf = (value: unknown): number | undefined => {
  const at = typeof value === "string" ? Date.parse(value) : NaN
  return Number.isFinite(at) ? at : undefined
}

function thingOf(value: unknown): FindMyThing | undefined {
  if (!isObject(value)) return undefined
  const name = str(value.name)
  const status = STATUSES.find(each => each === value.status)
  if (name === "" || status === undefined) return undefined
  const place = str(value.place)
  const time = str(value.time)
  const battery = str(value.battery)
  const seen = str(value.seen)
  const age = num(value.age)
  const miles = num(value.miles)
  const high = num(value.milesHigh)
  const bearing = num(value.bearing)
  const map = num(value.mapMiles)
  return {
    name: name.slice(0, 80),
    status,
    ...(place === "" ? {} : { place: place.slice(0, 80) }),
    ...(time === "" ? {} : { time }),
    ...(age === undefined || age < 0 ? {} : { age }),
    ...(value.paused === true ? { paused: true as const } : {}),
    ...(miles === undefined || miles < 0 ? {} : { miles }),
    ...(high === undefined || high < 0 ? {} : { milesHigh: high }),
    ...(battery === "" ? {} : { battery }),
    ...(bearing === undefined ? {} : { bearing: ((bearing % 360) + 360) % 360 }),
    ...(map === undefined || map < 0 ? {} : { mapMiles: map }),
    ...(value.cluster === true ? { cluster: true as const } : {}),
    ...(timeOf(seen) === undefined ? {} : { seen }),
  }
}
const thingsOf = (value: unknown): FindMyThing[] => (Array.isArray(value) ? value.map(thingOf).filter((each): each is FindMyThing => each !== undefined).slice(0, 200) : [])

// The app's file, checked field by field; anything else in it is dropped.
export function parseFindMy(text: string | undefined): FindMyFile | undefined {
  if (text === undefined) return undefined
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isObject(raw)) return undefined
  const at = timeOf(raw.at)
  const state = STATES.find(each => each === raw.state)
  if (at === undefined || state === undefined) return undefined
  const map = isObject(raw.map) ? raw.map : {}
  const me = isObject(raw.me) ? str(raw.me.place) : ""
  const pxPerMile = num(map.pxPerMile)
  const devicesAt = timeOf(raw.devicesAt)
  const checked = timeOf(raw.checked)
  return {
    at,
    ...(checked === undefined ? {} : { checked }),
    state,
    capturing: raw.capturing === true,
    ...(me === "" ? {} : { mePlace: me }),
    heading: num(map.heading) ?? 0,
    ...(pxPerMile === undefined ? {} : { pxPerMile }),
    people: thingsOf(raw.people),
    devices: thingsOf(raw.devices),
    items: thingsOf(raw.items),
    ...(devicesAt === undefined ? {} : { devicesAt }),
  }
}

// The scene's own load: say it is on show (with the views it offers, which
// the Themes app lists), then read what the app wrote. A read that fails or
// finds half a file keeps what the last load had, so the scene never flashes
// "Open the Themes app" between two good reads.
let wanted: { at: number; views: string } | undefined
export function resetFindMy(): void {
  wanted = undefined
}
export async function loadFindMy(context: Pick<FeedContext, "now" | "shared" | "previous">, views: readonly Pick<FindMyView, "id" | "label">[] = []): Promise<FindMyData> {
  const { now, shared } = context
  if (shared === undefined) return { status: "none", loadedAt: now }
  const listed = JSON.stringify(views.map(view => ({ id: view.id, label: view.label })))
  if (wanted === undefined || now - wanted.at >= WANTED_EVERY_MS || wanted.views !== listed) {
    wanted = { at: now, views: listed }
    await shared.write(WANTED_FILE, `${JSON.stringify({ at: new Date(now).toISOString(), scene: FINDMY_ID, views: JSON.parse(listed) })}\n`).catch(() => undefined)
  }
  const before = (context.previous as FindMyData | undefined)?.file
  const read = parseFindMy(await shared.read(FINDMY_FILE).catch(() => undefined))
  const file = keptOf(before, read)
  if (file === undefined) return { status: "none", loadedAt: now }
  return { status: now - file.at > STALE_MS ? "stale" : "live", file, loadedAt: now }
}

// The map on show changes only for a newer reading with people in it: a file
// that cannot be read keeps the last one, and one that says only how Find My
// stands (not open, no access, the screen locked) keeps its people and takes
// the state. A reading of no one at all, when Find My was read, is a reading.
export function keptOf(before: FindMyFile | undefined, read: FindMyFile | undefined): FindMyFile | undefined {
  if (read === undefined) return before
  if (before === undefined || before.people.length === 0) return read
  if (read.people.length > 0 && read.at >= before.at) return read
  if (read.people.length === 0 && read.state === "ok" && read.at > before.at) return read
  return { ...before, state: read.state, capturing: read.capturing, ...(read.checked === undefined ? {} : { checked: read.checked }) }
}
// Whether there is a map to draw: a reading with people, or one of no one.
export const hasMap = (file: FindMyFile | undefined): file is FindMyFile => file !== undefined && (file.people.length > 0 || file.state === "ok")
// How Find My stands now, under a map from an earlier reading.
export function stateNote(file: FindMyFile | undefined): string | undefined {
  if (file === undefined) return undefined
  if (file.state === "no-access") return "Allow Accessibility for Themes"
  if (file.state === "not-open" || file.state === "no-window") return "Find My not open"
  if (file.state === "other-tab") return "Find My shows another list: choose People"
  if (file.state === "locked") return "Screen locked"
  if (file.state === "failed") return "Find My could not be read"
  return undefined
}

// ---------- the settings ----------

// things: the person's own devices and AirTags, off unless `things: "on"`,
// since the people are what the scene is for; view: a FindMyView's id.
export type FindMySettings = { people: boolean; things: boolean; hideWhileSharing: boolean; focus?: string; view?: string }
export function findMySettingsOf(settings: Readonly<Record<string, unknown>>): FindMySettings {
  const focus = str(settings.focus)
  const view = str(settings.view)
  return {
    people: settings.people !== "off" && settings.people !== false,
    things: settings.things === "on" || settings.things === true,
    hideWhileSharing: settings.sharing !== "show",
    ...(focus === "" ? {} : { focus }),
    ...(view === "" ? {} : { view }),
  }
}
// Whether everything personal is off the screen now: the screen is shared or recorded.
export const isHidden = (data: FindMyData | undefined, settings: FindMySettings): boolean => settings.hideWhileSharing && data?.file?.capturing === true

// ---------- placing ----------

export type Kind = "person" | "device" | "item"
export type Placed = {
  thing: FindMyThing
  kind: Kind
  // undefined: listed, not on the map
  at?: LatLon
  // from the person, in miles
  miles?: number
  bearing?: number
  // "map": Find My's own pin; "list": its distance, the direction from the place's words or a guess;
  // "place": the place's words alone; "centre": with the person
  how?: "map" | "list" | "place" | "centre"
  // placed only approximately: drawn and listed as "about"
  isAbout: boolean
}

export type Places = { gazetteer?: ReturnType<typeof loadedGazetteer>; airports?: readonly Airport[] }

// The places and airports, read once each while the scene is shown.
export async function placesOf(file: FeedContext["file"]): Promise<Places> {
  const out: Places = {}
  try {
    out.gazetteer = loadedGazetteer(await file(PLACES_FILE))
  } catch {
    // no places: positions come from Find My's map and distances alone
  }
  try {
    out.airports = airWorldOf(await file("air-data.json")).airports
  } catch {
    // no airports
  }
  return out
}

// A place's words as a point: a city, else an airport's town, else a state or a country.
export function pointOf(places: Places, words: string | undefined, near?: LatLon): { at: LatLon; precision: "city" | "town" | "state" | "country" } | undefined {
  if (words === undefined || words === "" || /^(home|with you|this mac|address unavailable)$/i.test(words.trim())) return undefined
  const gazetteer = places.gazetteer
  const matched = gazetteer === undefined ? undefined : placeOf(gazetteer, words, "")
  // placeOf spreads a city's matches into a cluster; here the point itself is wanted
  const exact = matched === undefined || gazetteer === undefined ? undefined : matched.precision === "city" ? gazetteer.cities.get(plain(matched.name))?.find(city => city.country === matched.country) : matched.precision === "country" ? gazetteer.byCode.get(matched.country) : undefined
  const found = matched === undefined ? undefined : { ...matched, ...(exact === undefined ? {} : { lat: exact.lat, lon: exact.lon }) }
  if (found !== undefined && found.precision === "city") return { at: { lat: found.lat, lon: found.lon }, precision: "city" }
  const town = plain(words.split(",")[0] ?? "")
  const ports = town === "" ? [] : (places.airports ?? []).filter(airport => plain(airport.city) === town)
  if (ports.length > 0) {
    const anchor = found ?? near
    const best = anchor === undefined ? ports[0] : [...ports].sort((a, b) => distanceKm(anchor, a) - distanceKm(anchor, b))[0]
    // an airport town far from the state or country the words name is another town of that name
    if (best !== undefined && (found === undefined || distanceKm(found, best) < (found.precision === "state" ? 900 : 2500))) return { at: { lat: best.lat, lon: best.lon }, precision: "town" }
  }
  if (found !== undefined) return { at: { lat: found.lat, lon: found.lon }, precision: found.precision === "state" ? "state" : "country" }
  return undefined
}

// Where the person is: the mod's place, unless Find My's "Me" names a town
// far from it (they are away) or the place is still the generic one.
export function centreOf(data: FindMyData | undefined, place: LatLon, places: Places): { at: LatLon; words: string } {
  const words = data?.file?.mePlace
  const found = pointOf(places, words, place)
  const isGeneric = Math.abs(place.lat - GENERIC_PLACE.lat) < 1e-6 && Math.abs(place.lon - GENERIC_PLACE.lon) < 1e-6
  if (found !== undefined && (found.precision === "city" || found.precision === "town") && (isGeneric || distanceKm(found.at, place) > 80)) return { at: found.at, words: words ?? "" }
  return { at: place, words: words ?? "" }
}

// The distance to trust: on the map, from the pin, unless far enough for the
// map's projection to bend it; else the list's.
export function milesOf(thing: FindMyThing): number | undefined {
  if (thing.status === "with-you") return 0
  if (thing.bearing !== undefined && thing.mapMiles !== undefined && (thing.miles === undefined || thing.miles < 100)) return thing.mapMiles
  return thing.miles ?? thing.mapMiles
}

export function placeThing(thing: FindMyThing, kind: Kind, centre: LatLon, places: Places): Placed {
  if (thing.status === "no-location") return { thing, kind, isAbout: false }
  const miles = milesOf(thing)
  if (thing.status === "with-you" || (miles !== undefined && miles < 0.02) || (miles === undefined && /^home$/i.test(thing.place ?? ""))) {
    return { thing, kind, at: centre, miles: miles ?? 0, how: "centre", isAbout: miles === undefined }
  }
  if (miles !== undefined && thing.bearing !== undefined) {
    return { thing, kind, at: travel(centre, thing.bearing, miles * MI_KM), miles, bearing: thing.bearing, how: "map", isAbout: thing.cluster === true || thing.milesHigh !== undefined }
  }
  const point = pointOf(places, thing.place, centre)
  if (miles !== undefined) {
    // the listed distance, in the direction of the place it names when that is
    // clearly elsewhere, else in a steady direction of its own
    const isElsewhere = point !== undefined && distanceKm(centre, point.at) > Math.max(5, miles * MI_KM * 0.25)
    const bearing = isElsewhere && point !== undefined ? bearingOf(centre, point.at) : ((hashOf(thing.name) % 3600) / 10)
    return { thing, kind, at: travel(centre, bearing, miles * MI_KM), miles, bearing, how: "list", isAbout: true }
  }
  if (point !== undefined) return { thing, kind, at: point.at, miles: distanceKm(centre, point.at) / MI_KM, bearing: bearingOf(centre, point.at), how: "place", isAbout: true }
  return { thing, kind, isAbout: false }
}

// ---------- views ----------

// Where the map looks: everyone near the person (the default, every person
// within NEARBY_KM of the place, fitted to the whole map), round the person
// (rings fitted to the people nearest them), everyone, one town, two towns
// together, or every town nearby. The
// towns are the person's own (Find My's "Me") and the big cities within
// NEAR_KM of them from the offline data: Natural Earth's cities by population,
// then the towns of the airports with scheduled flights. No name is typed in.
export type FindMyView = { id: string; label: string; kind: "nearby" | "around" | "everyone" | "city" | "pair" | "region"; middle?: LatLon; reach?: number }
export const NEAR_KM = 80
export const NEARBY_KM = 80
const TOWNS_MOST = 6
type Town = { name: string; at: LatLon; km: number }
export function townsOf(centre: LatLon, mePlace: string | undefined, places: Places): Town[] {
  const towns: Town[] = []
  const add = (town: Town) => {
    const key = plain(town.name)
    if (key === "" || towns.length >= TOWNS_MOST || towns.some(each => plain(each.name) === key || distanceKm(each.at, town.at) < 3)) return
    towns.push(town)
  }
  const own = (mePlace ?? "").split(",")[0]?.trim() ?? ""
  if (own !== "" && !/^(me|home|with you|this mac|address unavailable)$/i.test(own)) add({ name: own, at: centre, km: 4 })
  const seen = new Set<unknown>()
  const cities = [...(places.gazetteer?.cities.values() ?? [])].flat().filter(city => !seen.has(city) && seen.add(city) !== undefined && distanceKm(centre, city) <= NEAR_KM)
  for (const city of cities.sort((a, b) => b.population - a.population)) add({ name: city.name, at: { lat: city.lat, lon: city.lon }, km: Math.min(15, Math.max(4, 3 + 2.2 * Math.sqrt(city.population / 1e6))) })
  const ports = (places.airports ?? []).filter(airport => (airport.isLarge || airport.isScheduled) && airport.city !== "" && distanceKm(centre, airport) <= NEAR_KM)
  for (const airport of ports.sort((a, b) => Number(b.isLarge) - Number(a.isLarge) || distanceKm(centre, a) - distanceKm(centre, b))) add({ name: airport.city, at: { lat: airport.lat, lon: airport.lon }, km: 5 })
  return towns
}
const midpoint = (points: readonly LatLon[]): LatLon => ({ lat: points.reduce((sum, each) => sum + each.lat, 0) / Math.max(1, points.length), lon: points.reduce((sum, each) => sum + each.lon, 0) / Math.max(1, points.length) })
const keyOf = (name: string): string => plain(name).replace(/\s+/g, "-")
export function viewsOf(centre: LatLon, mePlace: string | undefined, places: Places): FindMyView[] {
  const towns = townsOf(centre, mePlace, places)
  const views: FindMyView[] = [
    { id: "nearby", label: "Nearby", kind: "nearby" },
    { id: "around", label: "Around you", kind: "around" },
    { id: "everyone", label: "Everyone", kind: "everyone" },
    ...towns.map(town => ({ id: `city:${keyOf(town.name)}`, label: town.name, kind: "city" as const, middle: town.at, reach: town.km / MI_KM })),
  ]
  // two towns framed together: the person's own with each of the two nearest, else the two nearest
  const [first, ...rest] = towns
  const pairs: [Town, Town][] = first === undefined ? [] : [...rest].sort((a, b) => distanceKm(first.at, a.at) - distanceKm(first.at, b.at)).slice(0, 2).map(other => [first, other])
  for (const [a, b] of pairs) {
    const middle = midpoint([a.at, b.at])
    views.push({ id: `pair:${keyOf(a.name)}+${keyOf(b.name)}`, label: `${a.name} and ${b.name}`, kind: "pair", middle, reach: (distanceKm(a.at, b.at) / 2 + Math.max(a.km, b.km)) / MI_KM })
  }
  if (towns.length >= 3) {
    const middle = midpoint(towns.map(town => town.at))
    views.push({ id: "region", label: "All nearby cities", kind: "region", middle, reach: Math.max(...towns.map(town => distanceKm(middle, town.at) + town.km)) / MI_KM })
  }
  return views
}

export type Scene = {
  centre: LatLon
  // the map's middle: the person, the view's, or the one in focus
  middle: LatLon
  // the outer ring in miles, when the view sets it ("around" fits the people)
  reach?: number
  view: FindMyView
  views: FindMyView[]
  focus?: Placed
  people: Placed[]
  devices: Placed[]
  items: Placed[]
}
// Everyone placed, nearest first, the unplaced after; the people only when
// shown, the devices and items only when asked for.
export function sceneOf(data: FindMyData | undefined, settings: FindMySettings, place: LatLon, places: Places): Scene {
  const file = data?.file
  const centre = centreOf(data, place, places).at
  const order = (list: Placed[]) => [...list].sort((a, b) => (a.miles ?? Infinity) - (b.miles ?? Infinity) || a.thing.name.localeCompare(b.thing.name))
  const hidden = isHidden(data, settings)
  const people = hidden || !settings.people ? [] : order((file?.people ?? []).map(thing => placeThing(thing, "person", centre, places)))
  const devices = hidden || !settings.things ? [] : order((file?.devices ?? []).map(thing => placeThing(thing, "device", centre, places)))
  const items = hidden || !settings.things ? [] : order((file?.items ?? []).map(thing => placeThing(thing, "item", centre, places)))
  const focus = settings.focus === undefined ? undefined : [...people, ...devices, ...items].find(each => each.thing.name === settings.focus && each.at !== undefined)
  const views = viewsOf(centre, file?.mePlace, places)
  const view = views.find(each => each.id === settings.view) ?? views[0] ?? { id: "nearby", label: "Nearby", kind: "nearby" as const }
  const middle = focus?.at ?? view.middle ?? centre
  return { centre, middle, ...(view.reach === undefined ? {} : { reach: view.reach }), view, views, ...(focus === undefined ? {} : { focus }), people, devices, items }
}

// ---------- words ----------

export function milesWords(miles: number | undefined, high?: number): string {
  if (miles === undefined) return ""
  if (high !== undefined) return `${fmt(miles)}–${fmt(high)} mi`
  if (miles < 0.02) return "here"
  return `${fmt(miles)} mi`
}
function fmt(miles: number): string {
  if (miles < 10) return String(Math.round(miles * 10) / 10)
  return String(Math.round(miles)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
}
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
export const compassOf = (bearing: number): string => COMPASS[Math.round((((bearing % 360) + 360) % 360) / 45) % 8] ?? "N"

// When it was last located, in words, at the moment drawn.
export function freshness(thing: FindMyThing, readAt: number, now: number): { words: string; minutes?: number } {
  const seen = timeOf(thing.seen)
  const minutes = seen !== undefined ? (now - seen) / 60_000 : thing.age !== undefined ? thing.age + (now - readAt) / 60_000 : undefined
  if (minutes === undefined) return { words: thing.paused === true ? "paused" : thing.time?.toLowerCase() ?? "" }
  const rounded = Math.max(0, Math.round(minutes))
  const words = rounded < 1 ? "now" : rounded < 60 ? `${rounded} min ago` : rounded < 48 * 60 ? `${Math.round(rounded / 60)} h ago` : `${Math.round(rounded / 1440)} days ago`
  // Find My pauses its updates in the background; the age since it last said where they were is what matters
  return { words, minutes }
}

export function noteOf(placed: Placed, readAt: number, now: number): string {
  const { thing } = placed
  if (thing.status === "no-location") return "no location found"
  if (placed.at === undefined) return thing.paused === true ? "paused, no place shown" : thing.place ?? ""
  const where = placed.how === "centre" ? (thing.status === "with-you" ? "with you" : "here") : `${placed.isAbout ? "about " : ""}${milesWords(placed.miles, placed.how === "map" ? undefined : thing.milesHigh)}${placed.bearing === undefined || placed.how === "list" ? "" : ` ${compassOf(placed.bearing)}`}`
  const when = freshness(thing, readAt, now).words
  return [where, thing.battery?.replace(/^Battery charge is (\d+) percent\.?$/i, "battery $1%"), when].filter((each): each is string => each !== undefined && each !== "").join(" · ")
}

// What the scene says in place of a map: only when there has never been a
// reading to draw. Any earlier reading is drawn instead, as of its time, with
// how Find My stands now in a line of its own (stateNote).
export function waitingWords(data: FindMyData | undefined, now: number): { title: string; lines: string[] } | undefined {
  const file = data?.file
  if (data !== undefined && data.status !== "none" && hasMap(file)) return undefined
  if (data === undefined || data.status === "none" || file === undefined) return { title: "Open the Themes app", lines: ["It reads Find My for this scene,", "on this Mac only."] }
  if (file.state === "no-access") return { title: "Allow Accessibility for Themes", lines: ["System Settings", "› Privacy & Security", "› Accessibility › Themes"] }
  if (file.state === "not-open" || file.state === "no-window") return { title: "Find My not open", lines: ["Open Find My on this Mac; Themes", "reads what its window shows."] }
  if (file.state === "failed") return { title: "Find My could not be read", lines: ["Themes tries again in a few minutes."] }
  if (file.state === "other-tab" && file.people.length === 0) return { title: "Find My shows another list", lines: ["Choose People in Find My;", "Themes reads that list."] }
  if (data.status === "stale" && file.people.length + file.devices.length + file.items.length === 0) return { title: "Find My not read lately", lines: [`Last read ${Math.round((now - file.at) / 60_000)} min ago.`] }
  return undefined
}

// ---------- On screen now ----------

// Where the map looks, one row a view; Enter writes it and shows the scene.
function viewSection(views: readonly FindMyView[], settings: FindMySettings): NowSection {
  const current = views.find(each => each.id === settings.view)?.id ?? "nearby"
  return {
    id: "view",
    title: "View",
    items: views.map(view => ({
      id: `view:${view.id}`,
      label: view.label,
      note: view.kind === "nearby" ? `everyone within ${Math.round(NEARBY_KM / MI_KM)} mi` : view.kind === "around" ? "rings round you" : view.kind === "everyone" ? "fits every person" : view.reach === undefined ? "" : `${milesWords(view.reach * 2)} across`,
      ...(view.id === current ? { isShown: true as const } : {}),
      applies: FINDMY_ID,
      writes: view.id === current ? {} : { findmy: { view: view.id === "nearby" ? null : view.id } },
    })),
  }
}

export function findmySections(data: FindMyData | undefined, raw: Readonly<Record<string, unknown>>, input: { now: number; place: LatLon; places?: Places }): { sections: NowSection[]; waiting?: string } {
  const settings = findMySettingsOf(isObject(raw.findmy) ? raw.findmy : {})
  const waiting = waitingWords(data, input.now)
  if (data?.file === undefined || waiting !== undefined) return { sections: [], waiting: waiting === undefined ? "Find My has not been read yet" : `${waiting.title}. ${waiting.lines.join(" ")}` }
  const scene = sceneOf(data, settings, input.place, input.places ?? {})
  if (isHidden(data, settings)) return { sections: [viewSection(scene.views, settings), { id: "findmy", title: "Find My", items: [], why: "hidden while the screen is shared or recorded (/themes findmy sharing show keeps it)" }] }
  const readAt = data.file.at
  const item = (section: string, placed: Placed): NowItem => {
    const isShown = settings.focus === placed.thing.name
    return {
      id: `${section}:${placed.thing.name}`,
      label: placed.thing.name,
      note: noteOf(placed, readAt, input.now),
      ...(isShown ? { isShown: true as const } : {}),
      applies: FINDMY_ID,
      writes: isShown || placed.at === undefined ? {} : { findmy: { focus: placed.thing.name } },
    }
  }
  const around: NowSection = {
    id: "around",
    title: "Centred on",
    items: [{ id: "around:you", label: "You", note: data.file.mePlace ?? "", ...(settings.focus === undefined || scene.focus === undefined ? { isShown: true as const } : {}), applies: FINDMY_ID, writes: settings.focus === undefined ? {} : { findmy: { focus: null } } }],
  }
  const people: NowSection = settings.people
    ? { id: "people", title: "People", items: scene.people.slice(0, 60).map(each => item("people", each)), ...(scene.people.length === 0 ? { why: "no one shares a location that Find My shows now" } : {}) }
    : { id: "people", title: "People", items: [], why: "people are hidden: /themes findmy people on shows them" }
  return {
    sections: [
      viewSection(scene.views, settings),
      around,
      people,
      ...(settings.things
        ? [
            { id: "devices", title: "Devices", items: scene.devices.slice(0, 30).map(each => item("devices", each)) },
            { id: "items", title: "Items", items: scene.items.slice(0, 30).map(each => item("items", each)) },
          ]
        : []),
    ],
  }
}

export const isFindMy = (kind: string | undefined): boolean => kind === FINDMY_ID
