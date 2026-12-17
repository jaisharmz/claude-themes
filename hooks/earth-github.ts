// Live Earth: GitHub. Public activity (pushes, pull requests, stars, forks)
// from GitHub's public events API, on the globe where the people behind it
// say they are.
//
// Events carry no place, so each is placed by the public profile location of
// its repository's owner and of the account that acted, looked up sparingly
// (three accounts a load at most) and kept for three days; the words are read
// on this machine against Natural Earth's places (hooks/earth-places.ts) and
// only the city or country is shown, never the profile's own words or the
// account's name. An event with both ends placed is an arc from the one who
// acted to the owner; with one end, a dot; with neither, it runs down the
// side stream with its repository and kind.
//
// Unauthenticated, GitHub allows 60 requests an hour per address. The scene
// keeps to 50: the events once every five minutes (the feed is cached that
// long anyway), and the rest for profile lookups, two polls always held back.
// A 403 or 429 pauses it for an hour. GitHub says its public feed is not
// real time and can run from 30 seconds to hours behind, so each event
// shows its own time.

import type { Get } from "./feeds"
import { EARTH_IDS, agoWords, shortAgo, ask, budget, failureWords, isObject, mayAsk, resetBudget, seeded, str, unitOf, usedOf, waitOf } from "./earth"
import type { Context, EarthBase, EarthWorld, LatLon } from "./earth"
import { PLACES_FILE, loadedGazetteer, placeOf } from "./earth-places"
import type { Placed } from "./earth-places"
import { renderGlobe, statusLine } from "./earth-draw"
import type { GlobeArc, GlobeMark, Row } from "./earth-draw"
import type { NowItem, NowSection } from "./now"

export const GITHUB_API = "https://api.github.com"
export const eventsUrl = (repo?: string): string => (repo === undefined ? `${GITHUB_API}/events?per_page=100` : `${GITHUB_API}/repos/${repo}/events?per_page=100`)
export const accountUrl = (login: string): string => `${GITHUB_API}/users/${encodeURIComponent(login)}`
export const repoUrl = (repo: string): string => `${GITHUB_API}/repos/${repo}`

export type GitKind = "push" | "pr" | "star" | "fork" | "issue" | "create" | "release" | "other"
export type GitEvent = { id: string; kind: GitKind; action: string; actor: string; owner: string; repo: string; at: number }
export type GitShown = GitEvent & { from?: Placed; to?: Placed; shownAt: number }
export type GithubData = EarthBase & {
  // the repository followed, or none for all public events
  repo?: string
  // events with a place, newest last, the last six hours
  placed: GitShown[]
  // events with none, newest first
  stream: GitShown[]
  // this load: how many events were new, how many of them were placed
  fresh: number
  freshPlaced: number
  lookups: number
  // the requests GitHub has had from the scene in the last hour
  perHour: number
  languages: Readonly<Record<string, string>>
}

export const GITHUB_EVERY_MS = 6 * 60_000
export const GITHUB_HOURLY = 50
export const LOOKUPS_MOST = 4
const PLACE_KEEP_MS = 3 * 86_400_000
const NOWHERE_KEEP_MS = 86_400_000
const PLACED_KEEP_MS = 6 * 3600_000

// ---------- what GitHub answers ----------

const KINDS: Readonly<Record<string, GitKind>> = {
  PushEvent: "push",
  PullRequestEvent: "pr",
  WatchEvent: "star",
  ForkEvent: "fork",
  IssuesEvent: "issue",
  IssueCommentEvent: "issue",
  PullRequestReviewEvent: "pr",
  PullRequestReviewCommentEvent: "pr",
  CreateEvent: "create",
  ReleaseEvent: "release",
}
export const KIND_WORDS: Readonly<Record<GitKind, string>> = { push: "push", pr: "pull request", star: "star", fork: "fork", issue: "issue", create: "new branch", release: "release", other: "other" }
// The colors on the globe: push blue, pull request violet, star amber, fork teal, the rest grey.
export const KIND_COLORS: Readonly<Record<GitKind, number>> = { push: 0, pr: 1, star: 2, fork: 3, issue: 4, create: 4, release: 6, other: 4 }

export function parseEvents(text: string): GitEvent[] {
  const raw = JSON.parse(text) as unknown
  if (!Array.isArray(raw)) throw new Error("GitHub's events were not a list")
  const out: GitEvent[] = []
  for (const each of raw) {
    if (!isObject(each)) continue
    const id = str(each.id)
    const actor = isObject(each.actor) ? str(each.actor.login) : ""
    const repo = isObject(each.repo) ? str(each.repo.name) : ""
    const at = Date.parse(str(each.created_at))
    if (id === "" || actor === "" || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isFinite(at)) continue
    const payload = isObject(each.payload) ? each.payload : {}
    const kind = KINDS[str(each.type)] ?? "other"
    let action = str(payload.action)
    if (kind === "pr" && action === "closed" && isObject(payload.pull_request) && payload.pull_request.merged === true) action = "merged"
    if (kind === "create") action = str(payload.ref_type) || "branch"
    out.push({ id, kind: kind === "create" && action === "repository" ? "create" : kind, action, actor, owner: repo.split("/")[0] ?? "", repo, at })
  }
  return out
}
// An account's public profile: its location's words, and whether it is an organization.
export function parseAccount(text: string): { location: string; isOrganization: boolean } {
  const raw = JSON.parse(text) as unknown
  if (!isObject(raw)) throw new Error("GitHub's account was not an object")
  return { location: str(raw.location), isOrganization: str(raw.type) === "Organization" }
}
export const parseLanguage = (text: string): string => {
  const raw = JSON.parse(text) as unknown
  return isObject(raw) ? str(raw.language) : ""
}
export const repoOf = (value: unknown): string | undefined => {
  const words = str(value)
  return /^[\w.-]+\/[\w.-]+$/.test(words) ? words : undefined
}

// ---------- what the scene keeps between loads ----------

const GITHUB = budget("GitHub", GITHUB_HOURLY, 3600_000)
const places = new Map<string, { place?: Placed; at: number }>()
const languages = new Map<string, string>()
const seen = new Set<string>()
let placed: GitShown[] = []
let stream: GitShown[] = []
let mode = ""

export function resetGithub(): void {
  resetBudget(GITHUB)
  places.clear()
  languages.clear()
  seen.clear()
  placed = []
  stream = []
  mode = ""
}
export const githubBudget = GITHUB
// Holds a place as if a lookup had found it, for tests.
export function noteAccountPlace(login: string, place: Placed | undefined, now: number): void {
  places.set(login.toLowerCase(), { ...(place === undefined ? {} : { place }), at: now })
}
const placeFor = (login: string, now: number): { place?: Placed } | undefined => {
  const held = places.get(login.toLowerCase())
  if (held === undefined) return undefined
  const keep = held.place === undefined ? NOWHERE_KEEP_MS : PLACE_KEEP_MS
  return now - held.at <= keep ? held : undefined
}

// The accounts worth looking up: owners before the ones acting on them (an
// owner places every event on its repositories), the most active first.
export function lookupOrder(events: readonly GitEvent[], isKnown: (login: string) => boolean, isFollowing: boolean): string[] {
  const score = new Map<string, number>()
  for (const event of events) {
    const add = (login: string, weight: number) => {
      if (!isKnown(login)) score.set(login, (score.get(login) ?? 0) + weight)
    }
    if (isFollowing) add(event.actor, 2)
    else {
      add(event.owner, 3)
      if (event.actor.toLowerCase() !== event.owner.toLowerCase()) add(event.actor, event.kind === "pr" || event.kind === "fork" || event.kind === "star" ? 2 : 1)
    }
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([login]) => login)
}

async function lookUp(get: Get, login: string, now: number, gazetteer: ReturnType<typeof loadedGazetteer>): Promise<void> {
  const account = parseAccount(await ask(get, GITHUB, accountUrl(login), now, { pauseMs: 3600_000, reserve: 2 }))
  const place = account.location === "" ? undefined : placeOf(gazetteer, account.location, login)
  places.set(login.toLowerCase(), { ...(place === undefined ? {} : { place }), at: now })
}

export async function loadGithub(get: Get, context: Context): Promise<GithubData> {
  const { now } = context
  const repo = repoOf(context.settings.repo)
  const key = repo ?? ""
  if (key !== mode) {
    // a new repository followed, or all again: start the globe over
    seen.clear()
    placed = []
    stream = []
    mode = key
  }
  const previous = context.previous as GithubData | undefined
  const before = usedOf(GITHUB, now)
  const done = (rest: Pick<GithubData, "status" | "note" | "fresh" | "freshPlaced" | "lookups">): GithubData => ({
    ...rest,
    ...(repo === undefined ? {} : { repo }),
    fetchedAt: now,
    nextMs: Math.max(GITHUB_EVERY_MS, waitOf(GITHUB, now)),
    requests: usedOf(GITHUB, now) - before,
    placed: placed.filter(each => now - each.at <= PLACED_KEEP_MS || now - each.shownAt <= PLACED_KEEP_MS),
    stream,
    perHour: usedOf(GITHUB, now),
    languages: Object.fromEntries(languages),
  })
  // Kept from the last answer, or simulated; asked again in ten minutes at
  // the soonest, so a GitHub that is down is not asked every few minutes.
  const held = (why: string): GithubData => {
    const kept = placed.length + stream.length > 0 && previous !== undefined && previous.status !== "simulated"
    const data = kept ? done({ status: "stale", note: why, fresh: 0, freshPlaced: 0, lookups: 0 }) : { ...simulatedGithub(now, repo), note: why }
    return { ...data, nextMs: Math.max(10 * 60_000, waitOf(GITHUB, now)) }
  }
  if (!mayAsk(GITHUB, now)) return held(failureWords("GitHub", new Error(now < GITHUB.pausedUntil ? "slow down" : "budget is spent")))
  let events: GitEvent[]
  try {
    events = parseEvents(await ask(get, GITHUB, eventsUrl(repo), now, { pauseMs: 3600_000 }))
  } catch (error) {
    return held(failureWords("GitHub", error))
  }
  const fresh = events.filter(event => !seen.has(event.id)).sort((a, b) => a.at - b.at)
  for (const event of fresh) seen.add(event.id)
  if (seen.size > 4000) for (const id of [...seen].slice(0, 2000)) seen.delete(id)

  // Profile lookups, within the hour's budget and two polls held back.
  const gazetteer = loadedGazetteer(await context.file(PLACES_FILE))
  const isKnown = (login: string) => placeFor(login, now) !== undefined
  let lookups = 0
  const waiting = [...fresh, ...stream]
  for (const login of lookupOrder(waiting, isKnown, repo !== undefined)) {
    if (lookups >= LOOKUPS_MOST || !mayAsk(GITHUB, now, 2)) break
    try {
      await lookUp(get, login, now, gazetteer)
      lookups++
    } catch {
      break
    }
  }
  // the owner of a followed repository, and its language, once
  if (repo !== undefined && lookups < LOOKUPS_MOST && mayAsk(GITHUB, now, 2)) {
    const owner = repo.split("/")[0] ?? ""
    try {
      if (!isKnown(owner)) {
        await lookUp(get, owner, now, gazetteer)
        lookups++
      } else if (!languages.has(repo)) {
        languages.set(repo, parseLanguage(await ask(get, GITHUB, repoUrl(repo), now, { pauseMs: 3600_000, reserve: 2 })))
        lookups++
      }
    } catch {
      // the lookup waits for the next load
    }
  }
  // A spare lookup tells the side stream's newest repository's language.
  if (repo === undefined && lookups < LOOKUPS_MOST && mayAsk(GITHUB, now, 2)) {
    const next = stream.find(each => !languages.has(each.repo))
    if (next !== undefined)
      try {
        languages.set(next.repo, parseLanguage(await ask(get, GITHUB, repoUrl(next.repo), now, { pauseMs: 3600_000, reserve: 2 })))
        lookups++
      } catch {
        // the language waits
      }
  }

  // Each new event arrives during the next five minutes, in the order it
  // happened; one waiting in the stream whose account was just placed moves
  // onto the globe.
  const shown = (event: GitEvent, shownAt: number): GitShown => {
    const from = placeFor(event.actor, now)?.place
    const to = placeFor(event.owner, now)?.place
    return { ...event, ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }), shownAt }
  }
  const arriving = fresh.map((event, index) => shown(event, now + ((index + 0.5) / Math.max(1, fresh.length)) * GITHUB_EVERY_MS))
  const moved = stream.map(each => shown(each, each.shownAt)).filter(each => each.from !== undefined || each.to !== undefined)
  const movedIds = new Set(moved.map(each => each.id))
  const isPlaced = (each: GitShown) => each.from !== undefined || each.to !== undefined
  placed = [...placed, ...moved.map(each => ({ ...each, shownAt: now + 2000 + unitOf(each.id) * 20_000 })), ...arriving.filter(isPlaced)]
    .filter(each => now - each.shownAt <= PLACED_KEEP_MS)
    .sort((a, b) => a.shownAt - b.shownAt)
    .slice(-260)
  stream = [...arriving.filter(each => !isPlaced(each)).reverse(), ...stream.filter(each => !movedIds.has(each.id))].slice(0, 60)
  return done({ status: "live", note: "", fresh: fresh.length, freshPlaced: arriving.filter(isPlaced).length, lookups })
}

// ---------- the simulation ----------

// When GitHub does not answer: made-up repositories at the busiest places
// for code, an event every 18 seconds, from the clock so every session
// agrees, and marked as simulated everywhere it shows.
const HUBS: readonly [string, number, number, string][] = [
  ["San Francisco", 37.77, -122.42, "US"], ["Seattle", 47.61, -122.33, "US"], ["New York", 40.71, -74.0, "US"], ["Austin", 30.27, -97.74, "US"], ["Toronto", 43.65, -79.38, "CA"],
  ["São Paulo", -23.55, -46.63, "BR"], ["London", 51.51, -0.13, "GB"], ["Berlin", 52.52, 13.4, "DE"], ["Paris", 48.86, 2.35, "FR"], ["Amsterdam", 52.37, 4.9, "NL"],
  ["Stockholm", 59.33, 18.07, "SE"], ["Warsaw", 52.23, 21.01, "PL"], ["Lagos", 6.52, 3.38, "NG"], ["Nairobi", -1.29, 36.82, "KE"], ["Bengaluru", 12.97, 77.59, "IN"],
  ["Hyderabad", 17.39, 78.49, "IN"], ["Shanghai", 31.23, 121.47, "CN"], ["Beijing", 39.9, 116.4, "CN"], ["Shenzhen", 22.54, 114.06, "CN"], ["Tokyo", 35.68, 139.69, "JP"],
  ["Seoul", 37.57, 126.98, "KR"], ["Singapore", 1.35, 103.82, "SG"], ["Ho Chi Minh City", 10.82, 106.63, "VN"], ["Sydney", -33.87, 151.21, "AU"], ["Tel Aviv", 32.09, 34.78, "IL"],
]
const SIM_WORDS = ["atlas", "ember", "harbor", "lumen", "orbit", "quill", "relay", "sprout", "tidal", "vertex", "willow", "zephyr"]
const SIM_KINDS: readonly GitKind[] = ["push", "push", "push", "push", "pr", "pr", "star", "star", "fork", "issue"]
export const SIM_EVERY_MS = 40_000
export function simulatedEvent(slot: number): GitShown {
  const random = seeded(`github-${slot}`)
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T
  const toHub = pick(HUBS)
  const fromHub = random() < 0.35 ? pick(HUBS) : toHub
  const place = (hub: (typeof HUBS)[number]): Placed => ({ lat: hub[1] + (random() - 0.5) * 0.6, lon: hub[2] + (random() - 0.5) * 0.6, name: hub[0], precision: "city", country: hub[3] })
  const kind = pick(SIM_KINDS)
  const repo = `example/${pick(SIM_WORDS)}-${pick(SIM_WORDS)}`
  const at = slot * SIM_EVERY_MS
  const isPlaced = random() < 0.55
  const to = place(toHub)
  const from = fromHub === toHub ? undefined : place(fromHub)
  return { id: `sim-${slot}`, kind, action: kind === "pr" ? "opened" : "", actor: "example", owner: "example", repo, at, shownAt: at, ...(isPlaced ? { to, ...(from === undefined ? {} : { from }) } : {}) }
}
export function simulatedGithub(now: number, repo?: string): GithubData {
  const last = Math.floor(now / SIM_EVERY_MS)
  const shown: GitShown[] = []
  // the last hour and a half, and the next ten minutes arriving
  for (let slot = last - 135; slot <= last + 15; slot++) shown.push(simulatedEvent(slot))
  const isPlaced = (each: GitShown) => each.from !== undefined || each.to !== undefined
  return {
    status: "simulated",
    note: "",
    ...(repo === undefined ? {} : { repo }),
    fetchedAt: now,
    nextMs: 2 * 60_000,
    requests: 0,
    placed: shown.filter(isPlaced),
    stream: shown.filter(each => !isPlaced(each) && each.at <= now).reverse().slice(0, 30),
    fresh: 0,
    freshPlaced: 0,
    lookups: 0,
    perHour: usedOf(GITHUB, now),
    languages: {},
  }
}

// ---------- the drawing ----------

const placeWords = (each: GitShown): string => {
  if (each.from !== undefined && each.to !== undefined && each.from.name !== each.to.name) return `${each.from.name} → ${each.to.name}`
  return (each.to ?? each.from)?.name ?? ""
}
const kindWords = (each: GitEvent): string => (each.kind === "pr" && (each.action === "merged" || each.action === "closed") ? `${each.action} PR` : KIND_WORDS[each.kind])

export function githubGlobe(data: GithubData, world: EarthWorld, context: Pick<Context, "now" | "look"> & { lights?: readonly LatLon[] }): string {
  const { now } = context
  const span = Math.min(12 * 60_000, Math.max(60_000, data.fetchedAt + data.nextMs + 60_000 - now))
  const isSimulated = data.status === "simulated"
  const recent = data.placed.filter(each => each.shownAt <= now + span)
  const marks: GlobeMark[] = []
  const arcs: GlobeArc[] = []
  // the newest forty arcs; older events rest as dots alone
  const arcFrom = Math.max(0, recent.filter(each => each.from !== undefined && each.to !== undefined && each.from.name !== each.to.name).length - 40)
  let arcIndex = 0
  for (const each of recent) {
    const age = Math.max(0, now - each.shownAt)
    const opacity = Math.max(0.25, 1 - age / PLACED_KEEP_MS)
    const color = KIND_COLORS[each.kind]
    const end = each.to ?? each.from
    if (end === undefined) continue
    marks.push({ at: end, time: each.shownAt, size: 2.1, ring: 9, color, opacity })
    if (each.from !== undefined && each.to !== undefined && each.from.name !== each.to.name) {
      if (arcIndex++ >= arcFrom) arcs.push({ from: each.from, to: each.to, time: each.shownAt, color })
      marks.push({ at: each.from, time: each.shownAt, size: 1.4, ring: 5, color, opacity })
    }
  }
  const newest = [...recent].filter(each => each.shownAt <= now).pop() ?? recent[0]
  const leftRows: Row[] = [...recent].filter(each => each.shownAt <= now + 30_000).reverse().slice(0, 12).map(each => ({ text: each.repo, note: `${kindWords(each)} · ${placeWords(each)}`, color: KIND_COLORS[each.kind] }))
  const rightRows: Row[] = data.stream.slice(0, 14).map(each => {
    const language = data.languages[each.repo]
    return { text: each.repo, note: [kindWords(each), shortAgo(now - each.at), language === undefined || language === "" ? "" : language].filter(word => word !== "").join(" · "), color: KIND_COLORS[each.kind] }
  })
  const title = data.repo === undefined ? "GITHUB" : "GITHUB · FOLLOWING"
  const notes = isSimulated
    ? [data.note === "" ? "no live data" : data.note, "made-up repositories stand", "in until GitHub answers"]
    : [
        data.repo === undefined ? "Public events, placed by" : data.repo,
        data.repo === undefined ? "owners' profile locations" : "placed by authors' profiles",
        data.status === "stale" ? data.note : `${data.placed.length} placed, ${data.stream.length} not · ${data.perHour}/60`,
      ]
  return renderGlobe(
    {
      title,
      status: data.status,
      statusText: statusLine(data.status, data.fetchedAt, now),
      notes,
      callout:
        newest === undefined
          ? { title: "ON THE GLOBE", lines: ["Nothing placed yet", "the first lookups are on their way"] }
          : { title: data.repo === undefined ? "NEWEST PLACED" : "NEWEST HERE", lines: [newest.repo, `${kindWords(newest)} · ${placeWords(newest)}`, `${agoWords(now - newest.at)}${isSimulated ? " · simulated" : ", as GitHub's feed gave it"}`], color: KIND_COLORS[newest.kind] },
      marks,
      arcs,
      left: { title: "On the globe", rows: leftRows, empty: "No event placed yet: most accounts set no location, and each lookup costs one of GitHub's 60 an hour." },
      right: { title: "Not placed", rows: rightRows, empty: "Every event this load was placed.", ...(isSimulated ? {} : { foot: `${LOOKUPS_MOST} profile lookups a load, each kept 3 days` }) },
      ...(context.lights === undefined ? {} : { lights: context.lights }),
      start: now,
      span,
    },
    world,
    context.look,
  )
}

// ---------- On screen now ----------

export function githubSections(data: GithubData | undefined, raw: Readonly<Record<string, unknown>>): { sections: NowSection[]; waiting?: string } {
  if (data === undefined) return { sections: [], waiting: "GitHub has not answered yet" }
  const followed = repoOf(raw.repo)
  const applies = EARTH_IDS.github
  const sections: NowSection[] = [
    {
      id: "following",
      title: "Following",
      items: [
        { id: "following:all", label: "All public events", note: "every repository, placed where it can be", ...(followed === undefined ? { isShown: true as const } : {}), applies, writes: followed === undefined ? {} : { earth: { repo: null } } },
        ...(followed === undefined ? [] : [{ id: `following:${followed}`, label: followed, note: "this repository's events", isShown: true as const, applies, writes: {} }]),
      ],
    },
  ]
  if (data.status === "simulated") return { sections: [...sections, { id: "repos", title: "Repositories on screen", items: [], why: "simulated repositories stand in, so there is nothing real to follow" }] }
  const items: NowItem[] = []
  const listed = new Set<string>()
  for (const each of [...[...data.placed].reverse(), ...data.stream]) {
    if (listed.has(each.repo) || items.length >= 24) continue
    listed.add(each.repo)
    const language = data.languages[each.repo] ?? ""
    items.push({
      id: `repos:${each.repo}`,
      label: each.repo,
      note: [kindWords(each), placeWords(each), language].filter(word => word !== "").join(" · "),
      ...(followed === each.repo ? { isShown: true as const } : {}),
      applies,
      writes: followed === each.repo ? {} : { earth: { repo: each.repo } },
      find: [each.repo.replace("/", " "), language, placeWords(each)].join(" ").toLowerCase().trim(),
    })
  }
  sections.push({ id: "repos", title: "Repositories on screen", items, ...(items.length === 0 ? { why: "no events have come yet" } : {}) })
  return { sections }
}
