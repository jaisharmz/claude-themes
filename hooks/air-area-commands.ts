// /themes area <ICAO|IATA|city|country|auto>: the place the Air traffic area
// view maps (hooks/air-area.ts), kept as `air.area` in .themes-settings.json
// with the last few chosen as `air.recent` (src/SETTINGS.md), so pick and
// every open session follow it. A word alone says what is mapped now.

import type { EngineInterface } from "claude-code"

import { AIR_DATA_FILE, airWorldOf } from "./air"
import { AREA_ID, AUTO_WORDS, PLACES_FILE, RECENT_MOST, areaFor, coverWords, findArea, placesOf, recentOf } from "./air-area"
import type { Area, AreaData } from "./air-area"
import { choose, entryOf, feedData, saveSettings, state, storedPlace } from "./runtime"

const airSettings = (): Record<string, unknown> => (typeof state.raw.air === "object" && state.raw.air !== null && !Array.isArray(state.raw.air) ? (state.raw.air as Record<string, unknown>) : {})

// The area in a sentence's words.
export function areaWords(area: Area): string {
  const cover = coverWords(area)
  if (area.kind === "airport") return `${area.detail[0] ?? area.title} (${area.codes}), ${cover}`
  if (area.kind === "city") return `${area.title}${area.detail[0] === undefined ? "" : `, ${area.detail[0]}`}, ${cover}`
  return `${area.title} (${area.codes}), ${cover}`
}

const HINT = "Say /themes area <airport, city or country> (KSFO, SFO, San Francisco, Japan, FR) or /themes area auto."

export async function areaCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const read = (name: string) => $.fs.read(`${$.plugin.root}/scenes/${name}`)
  const world = airWorldOf(await read(AIR_DATA_FILE))
  const places = placesOf(await read(PLACES_FILE))
  const place = await storedPlace($)
  const text = words.join(" ").trim()
  const isShown = entryOf(state.applied)?.id === AREA_ID
  if (text === "") {
    const { area, missing } = areaFor(airSettings(), world, places, place)
    const data = feedData(AREA_ID) as AreaData | undefined
    const last = data === undefined || data.area.id !== area.id ? "" : ` Last load: ${data.traffic.length} plane${data.traffic.length === 1 ? "" : "s"}${data.status === "live" ? "" : `, ${data.status}`}.`
    return `${missing === undefined ? "" : `No place "${missing}"; `}${area.isAuto ? "Area, the busiest airport near here" : "Area"}: ${areaWords(area)}.${last} ${HINT}`
  }
  if (AUTO_WORDS.has(text)) {
    await saveSettings($, { feeds: { air: { area: undefined } } })
    if (!isShown) await choose($, AREA_ID)
    const { area } = areaFor({}, world, places, place)
    return `Area, the busiest airport near here: ${areaWords(area)}.`
  }
  const area = findArea(text, world, places)
  if (area === undefined) return `No airport, city or country "${text}". Try an airport's code (KSFO, SFO), a city (San Francisco, or "Portland, US" for one of two) or a country (Japan, FR).`
  const recent = [area.id, ...recentOf(airSettings()).filter(id => id !== area.id)].slice(0, RECENT_MOST)
  await saveSettings($, { feeds: { air: { area: area.id, recent } } })
  if (!isShown) await choose($, AREA_ID)
  return `Area: ${areaWords(area)}.${area.kind === "country" && area.share < 0.97 ? " adsb.lol answers at most 250 nm round a point, so the map shows planes only inside those circles." : ""}`
}
