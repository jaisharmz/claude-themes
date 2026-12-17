// Find My's commands: /themes findmy people on|off shows or hides the people
// (shown by default), /themes findmy things on|off adds the person's own
// devices and AirTags (off by default), /themes findmy view <name> chooses
// where the map looks (the views come from the place and the offline
// cities), /themes findmy sharing hide|show says whether they leave
// the screen while it is shared or recorded (hide by default), /themes
// findmy focus <name>|off centres the map on one of them, and /themes
// findmy status says where the reading stands. /themes findmy alone shows the
// scene, as any scene's name does.

import type { EngineInterface } from "claude-code"

import { FINDMY_FILE, FINDMY_ID, centreOf, findMySettingsOf, parseFindMy, placesOf, viewsOf, waitingWords } from "./findmy"
import type { FindMyData, Places } from "./findmy"
import { heldPlaces } from "./findmy-feed"
import { plain } from "./earth-places"
import { feedData, saveSettings, sharedFiles, state, storedPlace } from "./runtime"

const own = (): Readonly<Record<string, unknown>> => (typeof state.raw.findmy === "object" && state.raw.findmy !== null && !Array.isArray(state.raw.findmy) ? (state.raw.findmy as Record<string, unknown>) : {})
const shown = (): string => (state.applied === FINDMY_ID ? "" : ` /themes ${FINDMY_ID} shows the scene.`)

export async function findmyCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const [word, ...rest] = words
  const settings = findMySettingsOf(own())
  if (word === "people") {
    const value = rest[0] === "on" ? "on" : rest[0] === "off" ? "off" : undefined
    if (value === undefined) return `Say /themes findmy people <on|off>. People are ${settings.people ? "shown" : "hidden"}.`
    await saveSettings($, { feeds: { findmy: { people: value === "off" ? "off" : undefined } } })
    return value === "off" ? `People hidden: Find My shows only your devices and items.${shown()}` : `People shown, nearest first.${shown()}`
  }
  if (word === "things") {
    const value = rest[0] === "on" ? "on" : rest[0] === "off" ? "off" : undefined
    if (value === undefined) return `Say /themes findmy things <on|off>. Your devices and AirTags are ${settings.things ? "shown" : "not shown"}.`
    await saveSettings($, { feeds: { findmy: { things: value === "on" ? "on" : undefined } } })
    return value === "on"
      ? `Your devices and AirTags show beside the people. Themes reads Find My's Devices and Items tabs every 15 minutes for them, while Find My is in the background.${shown()}`
      : `People only. Themes no longer opens Find My's Devices or Items tabs.${shown()}`
  }
  if (word === "view") {
    const data = feedData(FINDMY_ID) as FindMyData | undefined
    let places: Places = heldPlaces()
    if (places.gazetteer === undefined) places = await placesOf(name => $.fs.read(`${$.plugin.root}/scenes/${name}`))
    const views = viewsOf(centreOf(data, await storedPlace($), places).at, data?.file?.mePlace, places)
    const name = plain(rest.join(" "))
    const found = name === "" ? undefined : views.find(view => plain(view.label) === name || view.id === rest.join(" ")) ?? views.find(view => plain(view.label).startsWith(name))
    if (found === undefined) return `Say /themes findmy view <name>, the name one of: ${views.map(view => view.label).join(", ")}.`
    await saveSettings($, { feeds: { findmy: { view: found.id === "nearby" ? undefined : found.id } } })
    return `Find My: ${found.label}.${shown()}`
  }
  if (word === "sharing") {
    const value = rest[0] === "hide" || rest[0] === "on" ? "hide" : rest[0] === "show" || rest[0] === "off" ? "show" : undefined
    if (value === undefined) return `Say /themes findmy sharing <hide|show>. Now: ${settings.hideWhileSharing ? "hidden" : "kept on screen"} while the screen is shared or recorded.`
    await saveSettings($, { feeds: { findmy: { sharing: value === "show" ? "show" : undefined } } })
    return value === "hide"
      ? "While the screen is shared or recorded (macOS's recording indicator is on), Find My shows no one, no place and no device."
      : "Find My stays on screen while the screen is shared or recorded."
  }
  if (word === "focus") {
    const name = rest.join(" ").trim()
    if (name === "" || name === "off" || name === "me" || name === "you") {
      await saveSettings($, { feeds: { findmy: { focus: undefined } } })
      return `The map is centred on you.${shown()}`
    }
    const data = feedData(FINDMY_ID) as FindMyData | undefined
    const file = data?.file ?? parseFindMy(await sharedFiles($).read(FINDMY_FILE).catch(() => undefined))
    const all = [...(file?.people ?? []), ...(file?.devices ?? []), ...(file?.items ?? [])]
    const found = all.find(each => each.name.toLowerCase() === name.toLowerCase()) ?? all.find(each => each.name.toLowerCase().startsWith(name.toLowerCase()))
    if (found === undefined) return `No one named "${name}" in what Find My shows. /themes picks from the scene's "On screen now".`
    await saveSettings($, { feeds: { findmy: { focus: found.name } } })
    return `The map is centred on ${found.name}.${shown()}`
  }
  if (word === "status" || word === undefined) {
    const data = feedData(FINDMY_ID) as FindMyData | undefined
    const file = data?.file ?? parseFindMy(await sharedFiles($).read(FINDMY_FILE).catch(() => undefined))
    const now = await $.clock.now()
    const waiting = waitingWords(file === undefined ? undefined : { status: "live", file, loadedAt: now }, now)
    const read = file === undefined ? "Not read yet: the Themes app reads Find My while this scene is on show." : `Last read ${Math.max(0, Math.round((now - file.at) / 60_000))} min ago: ${file.people.length} people, ${file.devices.length} devices, ${file.items.length} items.`
    return `${waiting === undefined ? read : `${waiting.title}. ${waiting.lines.join(" ")}`} People ${settings.people ? "shown" : "hidden"}; devices and items ${settings.things ? "shown" : "off"}; ${settings.hideWhileSharing ? "hidden" : "kept"} while sharing; view ${settings.view ?? "nearby"}; centred on ${settings.focus ?? "you"}.${shown()}`
  }
  return "Say /themes findmy people <on|off>, /themes findmy things <on|off>, /themes findmy view <name>, /themes findmy sharing <hide|show>, /themes findmy focus <name|off>, or /themes findmy status."
}
