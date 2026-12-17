// Live Earth: rocket launches. The next launches and the last twenty from
// The Space Devs' Launch Library 2, each at its pad: the next one called out
// with its countdown and pulsing, the ones flown in the last week resting as
// dots, green for a success and red for a failure.
//
// Launch Library's free tier allows 15 requests an hour per address without
// a key, and asks that its answers be cached: the scene asks for the coming
// launches once an hour and the past ones every six hours (at most 8 an
// hour, pausing an hour after a 429), and draws again every ten minutes from
// what it holds so the countdown stays near.

import type { Get } from "./feeds"
import { EARTH_IDS, agoWords, shortAgo, ask, budget, failureWords, isObject, mayAsk, num, resetBudget, str, usedOf } from "./earth"
import type { Context, EarthBase, EarthWorld, LatLon } from "./earth"
import { renderGlobe, statusLine } from "./earth-draw"
import type { GlobeMark, Row } from "./earth-draw"
import type { NowItem, NowSection } from "./now"

export const LL2 = "https://ll.thespacedevs.com/2.3.0/launches"
export const UPCOMING_URL = `${LL2}/upcoming/?limit=12&mode=normal`
export const PREVIOUS_URL = `${LL2}/previous/?limit=20&mode=normal`

export type Launch = LatLon & { id: string; name: string; net: number; status: string; provider: string; pad: string; site: string; orbit: string; isLive: boolean }
export type LaunchesData = EarthBase & { upcoming: Launch[]; previous: Launch[]; upcomingAt: number; previousAt: number }

export function parseLaunches(text: string): Launch[] {
  const raw = JSON.parse(text) as unknown
  if (!isObject(raw) || !Array.isArray(raw.results)) throw new Error("Launch Library's answer had no results")
  const out: Launch[] = []
  for (const each of raw.results) {
    if (!isObject(each) || !isObject(each.pad)) continue
    const lat = num(Number(each.pad.latitude))
    const lon = num(Number(each.pad.longitude))
    const net = Date.parse(str(each.net))
    if (lat === undefined || lon === undefined || !Number.isFinite(net)) continue
    const status = isObject(each.status) ? str(each.status.abbrev) : ""
    const location = isObject(each.pad.location) ? str(each.pad.location.name) : ""
    const mission = isObject(each.mission) ? each.mission : {}
    const orbit = isObject(mission.orbit) ? str(mission.orbit.abbrev) : ""
    out.push({
      id: str(each.id),
      name: str(each.name),
      net,
      status,
      provider: isObject(each.launch_service_provider) ? str(each.launch_service_provider.name) : "",
      pad: str(each.pad.name),
      site: location.split(",")[0]?.trim() ?? "",
      orbit,
      isLive: each.webcast_live === true,
      lat,
      lon,
    })
  }
  return out
}

const LIBRARY = budget("Launch Library", 8, 3600_000)
export const launchesBudget = LIBRARY
export const resetLaunches = (): void => resetBudget(LIBRARY)
export const LAUNCHES_DRAW_MS = 10 * 60_000
const UPCOMING_EVERY = 3600_000
const PREVIOUS_EVERY = 6 * 3600_000

export async function loadLaunches(get: Get, context: Context): Promise<LaunchesData> {
  const { now } = context
  const previous = context.previous as LaunchesData | undefined
  const before = usedOf(LIBRARY, now)
  let upcoming = previous?.status === "simulated" ? [] : (previous?.upcoming ?? [])
  let past = previous?.status === "simulated" ? [] : (previous?.previous ?? [])
  let upcomingAt = previous?.status === "simulated" ? 0 : (previous?.upcomingAt ?? 0)
  let previousAt = previous?.status === "simulated" ? 0 : (previous?.previousAt ?? 0)
  let problem = ""
  // the next launch's time has passed: ask again soon for what happened
  const isDue = (upcoming[0]?.net ?? Infinity) < now - 30 * 60_000
  try {
    if ((now - upcomingAt > UPCOMING_EVERY || (isDue && now - upcomingAt > 20 * 60_000)) && mayAsk(LIBRARY, now)) {
      upcoming = parseLaunches(await ask(get, LIBRARY, UPCOMING_URL, now, { pauseMs: 3600_000 }))
      upcomingAt = now
    }
    if ((now - previousAt > PREVIOUS_EVERY || (isDue && now - previousAt > 20 * 60_000)) && mayAsk(LIBRARY, now)) {
      past = parseLaunches(await ask(get, LIBRARY, PREVIOUS_URL, now, { pauseMs: 3600_000 }))
      previousAt = now
    }
  } catch (error) {
    problem = failureWords("Launch Library", error)
  }
  // drawn again every ten minutes from what is held, every minute in the
  // last hour before a launch; a load that asks nothing costs nothing
  const untilNext = (upcoming[0]?.net ?? Infinity) - now
  const nextMs = untilNext > 0 && untilNext < 3600_000 ? 60_000 : LAUNCHES_DRAW_MS
  if (upcoming.length === 0 && past.length === 0) return { ...simulatedLaunches(now), note: problem || "Launch Library has not answered", nextMs: Math.max(nextMs, 15 * 60_000) }
  const isStale = problem !== "" || now - upcomingAt > 3 * UPCOMING_EVERY
  return { status: isStale ? "stale" : "live", note: problem, fetchedAt: now, nextMs, requests: usedOf(LIBRARY, now) - before, upcoming, previous: past, upcomingAt, previousAt }
}

// ---------- the simulation ----------

// Real pads with made-up launches, one every nine hours or so.
const PADS: readonly [string, number, number][] = [
  ["Cape Canaveral", 28.562, -80.577], ["Vandenberg", 34.632, -120.611], ["Kourou", 5.236, -52.775], ["Baikonur", 45.996, 63.564], ["Jiuquan", 40.958, 100.291],
  ["Wenchang", 19.614, 110.951], ["Mahia", -39.262, 177.864], ["Tanegashima", 30.4, 130.97], ["Sriharikota", 13.72, 80.23], ["Plesetsk", 62.927, 40.575],
]
export function simulatedLaunches(now: number): LaunchesData {
  const slot = Math.floor(now / (9 * 3600_000))
  const make = (at: number): Launch => {
    const [site, lat, lon] = PADS[((at % PADS.length) + PADS.length) % PADS.length] ?? PADS[0] ?? ["", 0, 0]
    const net = at * 9 * 3600_000 + 4 * 3600_000
    return { id: `sim-${at}`, name: "Simulated launch", net, status: net < now ? "Success" : "Go", provider: "simulated", pad: site, site, orbit: "LEO", isLive: false, lat, lon }
  }
  const upcoming = Array.from({ length: 6 }, (_, at) => make(slot + at)).filter(launch => launch.net > now)
  const past = Array.from({ length: 12 }, (_, at) => make(slot - at)).filter(launch => launch.net <= now)
  return { status: "simulated", note: "", fetchedAt: now, nextMs: LAUNCHES_DRAW_MS, requests: 0, upcoming, previous: past, upcomingAt: now, previousAt: now }
}

// ---------- the drawing ----------

export function countdown(ms: number): string {
  const minutes = Math.round(Math.abs(ms) / 60_000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const words = days > 0 ? `${days} d ${hours} h` : hours > 0 ? `${hours} h ${String(minutes % 60).padStart(2, "0")} min` : `${minutes} min`
  return ms >= 0 ? `T−${words}` : `T+${words}`
}
export const launchOf = (value: unknown): string | undefined => {
  const words = str(value)
  return /^[\w-]{4,64}$/.test(words) ? words : undefined
}
const isSuccess = (launch: Launch) => /success/i.test(launch.status)
const isFailure = (launch: Launch) => /fail/i.test(launch.status)
const rocketOf = (launch: Launch) => launch.name.split("|")[0]?.trim() ?? launch.name
const missionOf = (launch: Launch) => launch.name.split("|")[1]?.trim() ?? ""

export function launchesGlobe(data: LaunchesData, world: EarthWorld, context: Pick<Context, "now" | "look" | "settings"> & { lights?: readonly LatLon[] }): string {
  const { now } = context
  const chosen = launchOf(context.settings.launch)
  const ahead = data.upcoming.filter(launch => launch.net > now - 3600_000)
  const shown = [...ahead, ...data.previous].find(launch => launch.id === chosen) ?? ahead[0]
  const week = data.previous.filter(launch => now - launch.net <= 7 * 86_400_000)
  const marks: GlobeMark[] = [
    ...data.previous.map(launch => ({ at: launch, time: launch.net, size: 2.2, ring: 9, color: isFailure(launch) ? 5 : isSuccess(launch) ? 6 : 4, opacity: Math.max(0.35, 1 - (now - launch.net) / (30 * 86_400_000)), ...(launch.id === shown?.id ? { isHeld: true } : {}) })),
    ...ahead.map((launch, index) => ({ at: launch, time: 0, size: index === 0 ? 3.2 : 2.3, ring: index === 0 ? 13 : 8, color: 2, ...(index === 0 ? { repeat: true } : {}), ...(launch.id === shown?.id ? { isHeld: true } : {}) })),
  ]
  const nextRows: Row[] = ahead.slice(0, 9).map(launch => ({ text: missionOf(launch) || rocketOf(launch), note: `${countdown(launch.net - now)} · ${rocketOf(launch)} · ${launch.site}`, color: 2, ...(launch.id === shown?.id ? { isStrong: true } : {}) }))
  const pastRows: Row[] = data.previous.slice(0, 10).map(launch => ({ text: missionOf(launch) || rocketOf(launch), note: `${shortAgo(now - launch.net)} · ${rocketOf(launch)} · ${launch.site}`, color: isFailure(launch) ? 5 : isSuccess(launch) ? 6 : 4 }))
  const isSimulated = data.status === "simulated"
  return renderGlobe(
    {
      title: "ROCKET LAUNCHES",
      status: data.status,
      statusText: statusLine(data.status, data.upcomingAt, now),
      notes: isSimulated
        ? [data.note === "" ? "no live data" : data.note, "made-up launches stand in", "at real launch sites"]
        : ["Launch Library, asked hourly", `${ahead.length} coming, ${week.length} flown this week`, data.note !== "" ? data.note : "amber coming, green flown"],
      callout:
        shown === undefined
          ? { title: "NEXT LAUNCH", lines: ["None scheduled"] }
          : {
              title: shown.net > now ? (chosen === shown.id ? "CHOSEN" : "NEXT LAUNCH") : "LAUNCHED",
              lines: [countdown(shown.net - now), `${missionOf(shown) || shown.name}`, `${rocketOf(shown)} · ${shown.site}${shown.status === "" ? "" : ` · ${shown.status}`}${isSimulated ? " · simulated" : ""}`],
              color: 2,
            },
      marks,
      arcs: [],
      left: { title: "Coming up", rows: nextRows, empty: "No launches scheduled." },
      right: { title: "Flown lately", rows: pastRows, empty: "No launches yet." },
      ...(context.lights === undefined ? {} : { lights: context.lights }),
      start: now,
      span: data.nextMs,
    },
    world,
    context.look,
  )
}

// ---------- On screen now ----------

export function launchesSections(data: LaunchesData | undefined, raw: Readonly<Record<string, unknown>>, now: number): { sections: NowSection[]; waiting?: string } {
  if (data === undefined) return { sections: [], waiting: "Launch Library has not answered yet" }
  if (data.status === "simulated") return { sections: [{ id: "launch", title: "Launches", items: [], why: "simulated launches stand in, so there is nothing real to choose" }] }
  const chosen = launchOf(raw.launch)
  const applies = EARTH_IDS.launches
  const item = (section: string, launch: Launch, note: string): NowItem => ({
    id: `${section}:${launch.id}`,
    label: launch.name,
    note,
    ...(chosen === launch.id ? { isShown: true as const } : {}),
    applies,
    writes: chosen === launch.id ? {} : { earth: { launch: launch.id } },
    find: `${launch.name} ${launch.provider} ${launch.site} ${launch.orbit}`.toLowerCase(),
  })
  return {
    sections: [
      { id: "launch", title: "Called out", items: [{ id: "launch:next", label: "The next launch, by itself", note: "moves on after each launch", ...(chosen === undefined ? { isShown: true as const } : {}), applies, writes: chosen === undefined ? {} : { earth: { launch: null } } }] },
      { id: "upcoming", title: "Coming up", items: data.upcoming.filter(launch => launch.net > now - 3600_000).slice(0, 12).map(launch => item("upcoming", launch, `${launch.site} · ${countdown(launch.net - now)}`)) },
      { id: "previous", title: "Flown lately", items: data.previous.slice(0, 12).map(launch => item("previous", launch, `${launch.site} · ${launch.status} · ${agoWords(now - launch.net)}`)) },
    ],
  }
}
