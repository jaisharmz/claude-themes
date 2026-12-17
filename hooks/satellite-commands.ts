// /themes satellites: whether the Constellations and Planets charts draw the
// satellites over their own picture (`sky.satellites`, off, notable or all),
// and which satellite the Satellites chart follows (`sky.follow`, a NORAD
// catalog number). hooks/satellites.ts draws them; register.tsx dispatches here.

import type { EngineInterface } from "claude-code"

import { choose, entryOf, feedData, labelOf, saveSettings, state } from "./runtime"
import { HUBBLE, ISS, SATELLITES_ID } from "./satellites"
import type { SatelliteData } from "./satellites"
import { SATELLITE_MODES, skySettingsOf } from "./settings"
import type { SatelliteMode } from "./settings"

const CHARTS = ["sky-constellations", "sky-planets"]
// The names people use for the famous ones, before the loaded list is searched.
const KNOWN: Readonly<Record<string, number>> = { iss: ISS, station: ISS, zarya: ISS, hubble: HUBBLE, hst: HUBBLE, tiangong: 48274, css: 48274, tianhe: 48274 }

const MODE_WORDS: Readonly<Record<SatelliteMode, string>> = {
  off: "none",
  notable: "the notable ones (the crewed stations, Hubble and the brightest), faintly",
  all: "all of them, faintly (the stations, Hubble, the brightest, a sample of Starlink, GPS, Galileo and the geostationary belt)",
}

export async function satellitesCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const sky = skySettingsOf(state.raw.sky)
  const charts = CHARTS.filter(id => entryOf(id) !== undefined).map(labelOf).join(" and ")
  const usage = "Say /themes satellites <off|notable|all>, or /themes satellites follow <NORAD number|ISS|Hubble|name|off>."
  const [head, ...rest] = words
  if (head === undefined) {
    const followed = sky.follow === undefined ? "" : ` ${labelOf(SATELLITES_ID)} follows ${nameOf(sky.follow) ?? `satellite ${sky.follow}`}.`
    return `Satellites over ${charts}: ${MODE_WORDS[sky.satellites]}.${followed} ${usage}`
  }
  const mode = SATELLITE_MODES.find(each => each === head)
  if (mode !== undefined) {
    await saveSettings($, { feeds: { sky: { satellites: mode === "off" ? undefined : mode } } })
    // Turning them on shows a chart they are drawn on, unless one is on show.
    if (mode !== "off" && !CHARTS.includes(state.applied ?? "") && state.applied !== SATELLITES_ID && entryOf(CHARTS[0]) !== undefined) await choose($, CHARTS[0] ?? "")
    return mode === "off" ? `No satellites over ${charts}. ${labelOf(SATELLITES_ID)} still shows them.` : `Satellites over ${charts}: ${MODE_WORDS[mode]}.`
  }
  if (head === "follow") {
    const wanted = rest.join(" ").trim()
    if (wanted === "") return sky.follow === undefined ? `${labelOf(SATELLITES_ID)} follows no satellite. ${usage}` : `${labelOf(SATELLITES_ID)} follows ${nameOf(sky.follow) ?? `satellite ${sky.follow}`}.`
    if (["off", "none", "auto", "stop"].includes(wanted)) {
      await saveSettings($, { feeds: { sky: { follow: undefined } } })
      return `${labelOf(SATELLITES_ID)} looks straight up again and times the ISS's passes.`
    }
    const id = /^\d{1,9}$/.test(wanted) ? Number(wanted) : (KNOWN[wanted] ?? findByName(wanted))
    if (id === undefined) return `No satellite named "${wanted}" among those loaded. Use its NORAD catalog number (25544 for the ISS), or a name from ${labelOf(SATELLITES_ID)}'s list.`
    await saveSettings($, { feeds: { sky: { follow: id } } })
    if (state.applied !== SATELLITES_ID && entryOf(SATELLITES_ID) !== undefined) await choose($, SATELLITES_ID)
    return `${labelOf(SATELLITES_ID)} follows ${nameOf(id) ?? `satellite ${id}`} (${id}): the dome turns toward it while it is up, and the card times its next pass.`
  }
  return usage
}

const elements = () => (feedData("satellites") as SatelliteData | undefined)?.elements ?? []
const FAMOUS: Readonly<Record<number, string>> = { [ISS]: "ISS", [HUBBLE]: "Hubble", 48274: "Tiangong" }
const nameOf = (id: number): string | undefined => elements().find(each => each.id === id)?.name ?? FAMOUS[id]
// A name among the loaded satellites: the whole name, else one that begins with it.
function findByName(wanted: string): number | undefined {
  const list = elements()
  const low = wanted.toLowerCase()
  return (list.find(each => each.name.toLowerCase() === low) ?? list.find(each => each.name.toLowerCase().startsWith(low)))?.id
}
