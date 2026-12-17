// Find My: around you as a live feed (hooks/feeds.ts lists it). Its load is
// a read of the settings folder's own files, so it runs every few seconds:
// a share that starts hides the people at the next load. The drawing is made
// again only when what it shows changes, or once a minute for the ages.

import type { Feed, FeedContext } from "./feeds"
import { loadEarthWorld } from "./earth"
import type { EarthWorld } from "./earth"
import { FINDMY_EVERY_MS, FINDMY_ID, centreOf, loadFindMy, placesOf, viewsOf } from "./findmy"
import type { FindMyData, Places } from "./findmy"
import { renderFindMy } from "./findmy-draw"

let held: { places: Places; world?: EarthWorld } | undefined
let drawn: { key: string; svg: string } | undefined
let lastLoad: FindMyData | undefined

// The places last read, for "On screen now" (hooks/now.ts), which reads no file itself.
export const heldPlaces = (): Places => held?.places ?? {}

async function heldOf(file: FeedContext["file"]): Promise<NonNullable<typeof held>> {
  if (held !== undefined) return held
  const places = await placesOf(file)
  let world: EarthWorld | undefined
  try {
    world = await loadEarthWorld(file)
  } catch {
    // no land: the map is drawn on the sea alone
  }
  held = { places, ...(world === undefined ? {} : { world }) }
  return held
}

const findmy: Feed<FindMyData> = {
  kind: FINDMY_ID,
  settings: "findmy",
  usesPlace: true,
  every: FINDMY_EVERY_MS,
  // the views on offer go into the wanted file, for the Themes app's View row
  load: async (_get, context) => {
    const { places } = await heldOf(context.file)
    // The app's reading is the same whatever the place or the view: a change
    // of either loads with no `previous`, and a read that met the file half
    // written then drew no one, so the last load stands in for it.
    const previous = (context.previous as FindMyData | undefined) ?? lastLoad
    const data = await loadFindMy({ ...context, ...(previous === undefined ? {} : { previous }) }, viewsOf(centreOf(previous, context.place, places).at, previous?.file?.mePlace, places))
    lastLoad = data
    return data
  },
  render: async (data, context) => {
    const key = JSON.stringify([data.status, data.file?.at, data.file?.capturing, data.file?.state, context.look, context.settings, context.place, Math.floor(context.now / 60_000)])
    if (drawn?.key === key) return drawn.svg
    const { places, world } = await heldOf(context.file)
    const svg = renderFindMy({ data, settings: context.settings, place: context.place, places, ...(world === undefined ? {} : { world }), look: context.look, now: context.now })
    drawn = { key, svg }
    return svg
  },
}
export const FINDMY_FEED = findmy as unknown as Feed

// For tests: forget what was read and drawn.
export function resetFindMyFeed(): void {
  held = undefined
  drawn = undefined
  lastLoad = undefined
}
