// The five Air traffic scenes as live feeds (hooks/feeds.ts lists them): one
// kind per view, so a switch between views loads what that view needs at
// once, all five sharing one request budget, route cache and followed plane
// (hooks/air.ts) and drawn by hooks/air-draw.ts (the spotter by
// hooks/air-spotter.ts).

import type { Feed } from "./feeds"
import { AIR_DATA_FILE, AIR_IDS, AIR_VIEWS, airWorldOf, loadedWorld, loadAir } from "./air"
import type { AirData, AirView } from "./air"
import { airWindow, renderAir } from "./air-draw"
import { AREA_FEED } from "./air-area"
import { loadCockpit, readCockpitFiles } from "./air-cockpit"
import { loadSpotter, readSpotterFiles } from "./air-spotter"

// The drawing's name changes with each load, the view and the look; it is
// drawn when the app shows it, so the planes start from where they are then.
function airFeed(view: AirView): Feed<AirData> {
  return {
    kind: AIR_IDS[view],
    settings: "air",
    usesPlace: true,
    every: data => data.nextMs,
    // the cockpit also asks Open-Meteo for the weather where the plane is,
    // and the spotter for the weather and the time at its field, and carries
    // its trails on from the last load
    load: (get, context) => (view === "cockpit" ? loadCockpit(get, context) : view === "spotter" ? loadSpotter(get, context) : loadAir(get, view, context)),
    key: (data, { look, place }) => `${view}|${data.fetchedAt}|${data.status}|${look}|${place.lat},${place.lon}`,
    render: async (data, context) => {
      // the cockpit's town lights and the ground's height near the plane
      // come from scenes/, read while it shows
      if (view === "cockpit") await readCockpitFiles(data, context)
      // the spotter's towns and the ground's height round its field
      if (view === "spotter") await readSpotterFiles(data, context)
      return renderAir(view, data, airWorldOf(await context.file(AIR_DATA_FILE)), context)
    },
    // the cockpit, the tower and the spotter take the window their sky is lit for
    window: (data, context) => {
      const world = loadedWorld()
      return world === undefined ? undefined : airWindow(view, data, world, context)
    },
  }
}

// and the sixth, the area view (hooks/air-area.ts), on the same budget
export const AIR_FEEDS: readonly Feed[] = [...AIR_VIEWS.map(view => airFeed(view) as unknown as Feed), AREA_FEED as unknown as Feed]
