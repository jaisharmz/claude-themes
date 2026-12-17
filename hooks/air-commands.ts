// The Air traffic commands, the same two choices every view's menu makes:
// /themes airport <ICAO|IATA|auto> (or /themes tower, its old name) the
// airport the tower and the spotter look over and whose flights the Plane
// list starts with; /themes plane <callsign|auto> the flight the path, map and
// cockpit follow, and the one the tower, the spotter and the area view ring;
// /themes air <path|map|cockpit|tower|spotter|area> switches to a view. The
// choices are kept in .themes-settings.json under "air" (src/SETTINGS.md), so
// pick, the Themes app and every open session follow them.

import type { EngineInterface } from "claude-code"

import { AIR_DATA_FILE, AIR_IDS, AIR_VIEWS, airSettingsOf, airWorldOf, airportOf, defaultTower } from "./air"
import type { AirData, AirView } from "./air"
import { choose, entryOf, feedData, saveSettings, state, storedPlace } from "./runtime"

const AUTO = new Set(["auto", "off", "default", "clear", "none"])
const VIEW_NAMES: Readonly<Record<AirView, string>> = { path: "Flight path", map: "Follow on the map", cockpit: "Cockpit", tower: "Tower", spotter: "Spotter" }
const isAirView = (word: string | undefined): word is AirView => AIR_VIEWS.some(view => view === word)

// The Air traffic view on show, if one is.
function shownView(): AirView | undefined {
  const id = entryOf(state.applied)?.id
  return AIR_VIEWS.find(view => AIR_IDS[view] === id)
}

const airSettings = () => airSettingsOf(typeof state.raw.air === "object" && state.raw.air !== null && !Array.isArray(state.raw.air) ? (state.raw.air as Record<string, unknown>) : {})

// The flight a view last loaded, from any of the three that follow one.
function lastFlight(): AirData | undefined {
  for (const view of ["map", "path", "cockpit"] as const) {
    const data = feedData(AIR_IDS[view]) as AirData | undefined
    if (data?.plane !== undefined) return data
  }
  return undefined
}

export async function planeCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const [word] = words
  if (word === undefined) {
    const chosen = airSettings().plane
    const data = lastFlight()
    const now = data?.plane === undefined ? "" : ` Last loaded: ${data.plane.callsign || data.plane.hex.toUpperCase()}${data.route === undefined ? "" : ` (${data.route.origin.iata || data.route.origin.code} to ${data.route.destination.iata || data.route.destination.code})`}${data.status === "live" ? "" : `, ${data.status}`}.`
    return `${chosen === undefined ? "Following the most interesting flight near here, picked again when it lands or flies away." : `Following ${chosen}.`}${now} Say /themes plane <callsign> (BAW117, UAL1) or /themes plane auto.`
  }
  if (AUTO.has(word)) {
    await saveSettings($, { feeds: { air: { plane: undefined } } })
    return "Air traffic follows the most interesting flight near here again."
  }
  const callsign = word.toUpperCase().replace(/\s+/g, "")
  if (!/^[A-Z0-9]{2,8}$/.test(callsign)) return `"${word}" is not a callsign: two to eight letters and digits, as the flight sends it (BAW117, UAL1, N123AB).`
  await saveSettings($, { feeds: { air: { plane: callsign } } })
  // the view on show keeps it: the path, map and cockpit follow it, the tower
  // and the spotter ring it and say where it is when it is out of sight, the
  // area view rings it; with no Air traffic view on show, the map follows it
  const view = shownView()
  if (view === "tower" || view === "spotter") return `Watching for ${callsign} on Air traffic: ${VIEW_NAMES[view]}. It is ringed when in sight, and the view says where it is when it is not.`
  if (entryOf(state.applied)?.id === AIR_IDS.area) return `${callsign} is ringed on Air traffic: Area whenever it is on the map.`
  if (view === undefined) await choose($, AIR_IDS.map)
  return `Following ${callsign} on Air traffic: ${VIEW_NAMES[view ?? "map"]}. It shows once adsb.lol hears it; until then, or if it is not flying now, a simulated flight stands in and says so.`
}

export async function towerCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const [word] = words
  const air = airWorldOf(await $.fs.read(`${$.plugin.root}/scenes/${AIR_DATA_FILE}`))
  const place = await storedPlace($)
  const named = (airport: { name: string; code: string; iata: string; runways: readonly unknown[] }) => `${airport.name} (${airport.code}${airport.iata === "" ? "" : ` · ${airport.iata}`}), ${airport.runways.length} runway${airport.runways.length === 1 ? "" : "s"}`
  if (word === undefined) {
    const chosen = airportOf(air, airSettings().tower)
    const airport = chosen ?? defaultTower(air, place)
    return `${chosen === undefined ? "Air traffic looks over the busiest field near here" : "Air traffic looks over"}: ${airport === undefined ? "none found" : named(airport)}. Say /themes airport <ICAO or IATA code> (KJFK, LHR) or /themes airport auto.`
  }
  if (AUTO.has(word)) {
    await saveSettings($, { feeds: { air: { tower: undefined } } })
    const airport = defaultTower(air, place)
    return `Air traffic looks over the busiest field near here: ${airport === undefined ? "none found" : named(airport)}.`
  }
  const airport = airportOf(air, word)
  if (airport === undefined) return `No airport "${word.toUpperCase()}" among the large and medium airports. Use its ICAO code (KJFK, EGLL) or IATA code (JFK, LHR).`
  await saveSettings($, { feeds: { air: { tower: airport.code } } })
  const bare = airport.runways.length === 0 ? " OurAirports lists no paved runway for it, so the view shows open ground." : ""
  // the tower and the spotter look over it; the path, map and cockpit stay,
  // their Plane list starting with its flights; anything else shows the tower
  const view = shownView()
  if (view === "path" || view === "map" || view === "cockpit") return `Airport: ${named(airport)}. ${VIEW_NAMES[view]}'s Plane list starts with its flights; /themes air tower or /themes air spotter looks over it.`
  if (view !== "tower" && view !== "spotter") await choose($, AIR_IDS.tower)
  return `${view === "spotter" ? "Spotter" : "Tower"}: ${named(airport)}.${bare}`
}

export async function airCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const [word] = words
  // the fifth view, every plane over one place (hooks/air-area.ts)
  if (word === "area") {
    await choose($, AIR_IDS.area)
    return "Air traffic: Area. Choose the place with /themes area <airport, city or country>."
  }
  if (!isAirView(word)) {
    const shown = shownView()
    const isArea = entryOf(state.applied)?.id === AIR_IDS.area
    const rows = [...AIR_VIEWS.map(view => `${view === shown ? "*" : " "} ${view}: ${VIEW_NAMES[view]}`), `${isArea ? "*" : " "} area: Area`]
    return `Air traffic views:\n${rows.join("\n")}\nSwitch with /themes air <${[...AIR_VIEWS, "area"].join("|")}>; choose the airport with /themes airport <code>, the flight with /themes plane <callsign> and the area view's place with /themes area <name>.`
  }
  await choose($, AIR_IDS[word])
  return `Air traffic: ${VIEW_NAMES[word]}.`
}
