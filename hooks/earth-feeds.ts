// The Live Earth scenes as live feeds (hooks/feeds.ts lists them), one kind
// each, all reading the `earth` object of .themes-settings.json, and what
// each lists under "On screen now" (hooks/now.ts asks earthSections). Each
// drawing is made when the app shows it, so the globe is where the Earth has
// turned to then and the activity replays from that moment.

import type { Feed, FeedContext } from "./feeds"
import { EARTH_IDS, isEarthKind, isObject, loadEarthWorld } from "./earth"
import type { EarthBase, EarthWorld, LatLon } from "./earth"
import { PLACES_FILE } from "./earth-places"
import { githubGlobe, githubSections, loadGithub } from "./earth-github"
import type { GithubData } from "./earth-github"
import { loadQuakes, quakesGlobe, quakesSections } from "./earth-quakes"
import type { QuakesData } from "./earth-quakes"
import { loadWiki, wikiGlobe, wikiSections } from "./earth-wiki"
import type { WikiData } from "./earth-wiki"
import { loadShips, shipsMap, shipsSections } from "./earth-ships"
import type { ShipsData } from "./earth-ships"
import { loadTrains, trainsMap, trainsSections } from "./earth-trains"
import type { TrainsData } from "./earth-trains"
import { launchesGlobe, launchesSections, loadLaunches } from "./earth-launches"
import type { LaunchesData } from "./earth-launches"
import type { NowSection } from "./now"

// The night side's lights: every city of a million or more.
let lights: { text: string; points: LatLon[] } | undefined
export function lightsOf(text: string): LatLon[] {
  if (lights?.text === text) return lights.points
  const raw = JSON.parse(text) as { cities?: [string, string, string, number, number, number][] }
  const points = (raw.cities ?? []).filter(city => city[5] >= 1_000_000).map(city => ({ lat: city[3], lon: city[4] }))
  lights = { text, points }
  return points
}

type Drawn = { world: EarthWorld; lights: readonly LatLon[] }
async function drawnWith(context: FeedContext): Promise<Drawn> {
  const world = await loadEarthWorld(context.file)
  let points: readonly LatLon[] = []
  try {
    points = lightsOf(await context.file(PLACES_FILE))
  } catch {
    // no lights: the night side is drawn without them
  }
  return { world, lights: points }
}

function earthFeed<Data extends EarthBase>(kind: string, load: Feed<Data>["load"], draw: (data: Data, drawn: Drawn, context: FeedContext) => string): Feed {
  const feed: Feed<Data> = {
    kind,
    settings: "earth",
    every: data => data.nextMs,
    load,
    key: (data, { look, settings }) => `${kind}|${data.fetchedAt}|${data.status}|${look}|${JSON.stringify(settings)}`,
    render: async (data, context) => draw(data, await drawnWith(context), context),
  }
  return feed as unknown as Feed
}

export const EARTH_FEEDS: readonly Feed[] = [
  earthFeed<GithubData>(EARTH_IDS.github, (get, context) => loadGithub(get, context), (data, drawn, context) => githubGlobe(data, drawn.world, { now: context.now, look: context.look, lights: drawn.lights })),
  earthFeed<QuakesData>(EARTH_IDS.quakes, (get, context) => loadQuakes(get, context), (data, drawn, context) => quakesGlobe(data, drawn.world, { now: context.now, look: context.look, settings: context.settings, lights: drawn.lights })),
  earthFeed<WikiData>(EARTH_IDS.wiki, (get, context) => loadWiki(get, context), (data, drawn, context) => wikiGlobe(data, drawn.world, { now: context.now, look: context.look, lights: drawn.lights })),
  earthFeed<ShipsData>(EARTH_IDS.ships, (get, context) => loadShips(get, context), (data, drawn, context) => shipsMap(data, drawn.world, context)),
  earthFeed<TrainsData>(EARTH_IDS.trains, (get, context) => loadTrains(get, context), (data, drawn, context) => trainsMap(data, drawn.world, context)),
  earthFeed<LaunchesData>(EARTH_IDS.launches, (get, context) => loadLaunches(get, context), (data, drawn, context) => launchesGlobe(data, drawn.world, { now: context.now, look: context.look, settings: context.settings, lights: drawn.lights })),
]

// What a Live Earth scene lists under "On screen now", from its last data.
export function earthSections(kind: string | undefined, input: { now: number; raw: Readonly<Record<string, unknown>>; feed: (kind: string) => unknown }): { sections: NowSection[]; waiting?: string } {
  if (!isEarthKind(kind) || kind === undefined) return { sections: [] }
  const raw = isObject(input.raw.earth) ? input.raw.earth : {}
  const data = input.feed(kind)
  if (kind === EARTH_IDS.github) return githubSections(data as GithubData | undefined, raw)
  if (kind === EARTH_IDS.quakes) return quakesSections(data as QuakesData | undefined, raw, input.now)
  if (kind === EARTH_IDS.wiki) return wikiSections(data as WikiData | undefined, raw)
  if (kind === EARTH_IDS.ships) return shipsSections(data as ShipsData | undefined, raw, input.now)
  if (kind === EARTH_IDS.trains) return trainsSections(data as TrainsData | undefined, raw)
  if (kind === EARTH_IDS.launches) return launchesSections(data as LaunchesData | undefined, raw, input.now)
  return { sections: [] }
}
export { isEarthKind }
