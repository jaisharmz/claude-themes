// Real teams for the sports scenes: each league's list from ESPN, fetched only
// when a picker or a command needs it or a scene on show has no colors for its
// teams yet, then kept in `.themes-teams.json` beside the settings. A scene's
// own team colors and `{home}` / `{away}` names are swapped for the chosen
// teams' (src/sports/CONTRACT.md).

import type { TeamPick } from "./settings"

export type Sport = "football" | "basketball" | "baseball" | "soccer"
export const SPORTS: readonly Sport[] = ["football", "basketball", "baseball", "soccer"]
export const SPORT_NAMES: Readonly<Record<Sport, string>> = { football: "Football", basketball: "Basketball", baseball: "Baseball", soccer: "Soccer" }

// A league: ESPN's id and path, and for soccer the country (or competition
// group) it sits under in the picker.
export type League = { id: string; path: string; name: string; group?: string }

const soccer = (group: string, id: string, name: string): League => ({ id, path: `soccer/${id}`, name, group })

// ESPN's leagues; the first of each sport is the default.
export const LEAGUES: Readonly<Record<Sport, readonly League[]>> = {
  football: [{ id: "nfl", path: "football/nfl", name: "NFL" }],
  basketball: [{ id: "nba", path: "basketball/nba", name: "NBA" }],
  baseball: [{ id: "mlb", path: "baseball/mlb", name: "MLB" }],
  soccer: [
    soccer("England", "eng.1", "Premier League"),
    soccer("England", "eng.2", "Championship"),
    soccer("Spain", "esp.1", "LaLiga"),
    soccer("Spain", "esp.2", "LaLiga 2"),
    soccer("Germany", "ger.1", "Bundesliga"),
    soccer("Germany", "ger.2", "2. Bundesliga"),
    soccer("Italy", "ita.1", "Serie A"),
    soccer("Italy", "ita.2", "Serie B"),
    soccer("France", "fra.1", "Ligue 1"),
    soccer("France", "fra.2", "Ligue 2"),
    soccer("Netherlands", "ned.1", "Eredivisie"),
    soccer("Portugal", "por.1", "Primeira Liga"),
    soccer("Scotland", "sco.1", "Premiership"),
    soccer("Belgium", "bel.1", "Pro League"),
    soccer("Turkey", "tur.1", "Super Lig"),
    soccer("United States", "usa.1", "MLS"),
    soccer("United States", "usa.nwsl", "NWSL"),
    soccer("Mexico", "mex.1", "Liga MX"),
    soccer("Brazil", "bra.1", "Serie A"),
    soccer("Argentina", "arg.1", "Liga Profesional"),
    soccer("Europe", "uefa.champions", "Champions League"),
    soccer("Europe", "uefa.europa", "Europa League"),
    soccer("National teams", "fifa.world", "World Cup"),
    soccer("National teams", "uefa.euro", "European Championship"),
    soccer("National teams", "conmebol.america", "Copa America"),
    soccer("National teams", "concacaf.gold", "Gold Cup"),
    soccer("National teams", "fifa.wwc", "Women's World Cup"),
  ],
}

// A sport's leagues grouped as the picker shows them: soccer by country, the
// rest one group of one.
export function leagueGroups(sport: Sport): { name: string; leagues: League[] }[] {
  const groups = new Map<string, League[]>()
  for (const league of LEAGUES[sport]) groups.set(league.group ?? league.name, [...(groups.get(league.group ?? league.name) ?? []), league])
  return [...groups].map(([name, leagues]) => ({ name, leagues }))
}

export const isSport = (value: string): value is Sport => (SPORTS as readonly string[]).includes(value)

// The sport a scene shows, from its id: `basketball`, or `basketball-classic`
// for the famous replay.
export function sportOf(id: string): Sport | undefined {
  return SPORTS.find(sport => id === sport || id.startsWith(`${sport}-`))
}

export const isReplay = (id: string): boolean => sportOf(id) !== undefined && id.endsWith("-classic")

// The league of a sport, or of one side of it when that side has its own.
export function leagueOf(sport: Sport, pick: TeamPick | undefined, side?: "home" | "away"): League {
  const leagues = LEAGUES[sport]
  const id = (side === "home" ? pick?.homeLeague : side === "away" ? pick?.awayLeague : undefined) ?? pick?.league
  return leagues.find(league => league.id === id) ?? (leagues[0] as League)
}

export const groupsUrl = (league: League): string => `https://site.api.espn.com/apis/site/v2/sports/${league.path}/groups`

// A league's conferences and their divisions, by team abbreviation, where
// ESPN has them (the NFL, NBA and MLB).
export type Group = { name: string; short: string; divisions: { name: string; teams: string[] }[] }

export function parseGroups(source: string): Group[] {
  type Raw = { name?: string; abbreviation?: string; children?: Raw[]; teams?: { abbreviation?: string }[] }
  const data = JSON.parse(source) as { groups?: Raw[] }
  const abbrs = (raw: Raw | undefined) => (raw?.teams ?? []).map(team => team.abbreviation).filter((abbr): abbr is string => typeof abbr === "string")
  return (data.groups ?? [])
    .map(group => {
      const children = group.children ?? []
      const divisions = children.length > 0 ? children.map(child => ({ name: child.name ?? "", teams: abbrs(child) })) : [{ name: group.name ?? "", teams: abbrs(group) }]
      return { name: group.name ?? "", short: group.abbreviation ?? group.name ?? "", divisions: divisions.filter(division => division.teams.length > 0) }
    })
    .filter(group => group.divisions.length > 0)
}

export const teamsUrl = (league: League): string => `https://site.api.espn.com/apis/site/v2/sports/${league.path}/teams`

export type Team = { abbr: string; name: string; color: string; alt: string }

const hex = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined
  const digits = value.replace(/^#/, "").toLowerCase()
  return /^[0-9a-f]{6}$/.test(digits) ? `#${digits}` : undefined
}

// ESPN's list as name, abbreviation and the two colors, by name.
export function parseTeams(source: string): Team[] {
  const data = JSON.parse(source) as { sports?: { leagues?: { teams?: { team?: Record<string, unknown> }[] }[] }[] }
  const teams: Team[] = []
  for (const row of data.sports?.[0]?.leagues?.[0]?.teams ?? []) {
    const team = row.team
    const abbr = typeof team?.abbreviation === "string" ? team.abbreviation : undefined
    if (team === undefined || abbr === undefined || team.isActive === false) continue
    const color = hex(team.color) ?? "#777777"
    teams.push({ abbr, name: typeof team.displayName === "string" ? team.displayName : abbr, color, alt: hex(team.alternateColor) ?? color })
  }
  return teams.sort((a, b) => a.name.localeCompare(b.name))
}

export const findTeam = (teams: readonly Team[] | undefined, abbr: string | undefined): Team | undefined =>
  abbr === undefined ? undefined : teams?.find(team => team.abbr.toLowerCase() === abbr.toLowerCase())

export const RANDOM = "random"
// A "random" team stays the same for this long, the length of a game or so,
// and every session picks the same one from the clock.
export const RANDOM_TEAM_MS = 30 * 60_000

export function seeded(seed: string, size: number): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return size <= 0 ? 0 : (hash >>> 0) % size
}

// The team a "random" side shows now: one of the league's, the same in every
// session, changing every half hour, never the other side's.
export function randomTeam(teams: readonly Team[], sport: string, side: string, now: number, other?: string): Team | undefined {
  const pool = teams.filter(team => team.abbr !== other)
  return pool[seeded(`${Math.floor(now / RANDOM_TEAM_MS)}|${sport}|${side}`, pool.length)]
}

// The cache file: each league's list and when it was fetched.
export type TeamsCache = { leagues: Record<string, { at: number; teams: Team[]; groups?: Group[] }> }

export function cacheOf(source: string | undefined): TeamsCache {
  try {
    const data = JSON.parse(source ?? "") as Partial<TeamsCache>
    if (typeof data.leagues === "object" && data.leagues !== null) return { leagues: data.leagues }
  } catch {
    // none yet, or broken: start over
  }
  return { leagues: {} }
}

// A league's list is fetched again after a month.
export const TEAMS_LAST_MS = 30 * 24 * 60 * 60 * 1000

function rgb(color: string): [number, number, number] {
  const n = Number.parseInt(color.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

// How far apart two colors look, roughly: 0 the same, about 765 black to white.
export function distance(a: string, b: string): number {
  const [r1, g1, b1] = rgb(a)
  const [r2, g2, b2] = rgb(b)
  const mean = (r1 + r2) / 2
  const dr = r1 - r2
  const dg = g1 - g2
  const db = b1 - b2
  return Math.sqrt((2 + mean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - mean) / 256) * db * db)
}

const CLOSE = 150
const contrastOf = (color: string): string => {
  const [r, g, b] = rgb(color)
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#111111" : "#ffffff"
}

// The kits the two sides wear: a trim that reads on its jersey, and the away
// side in its second color when the two jerseys would look alike, as a real
// away kit does.
export function kits(home: Team | undefined, away: Team | undefined): { home?: [string, string]; away?: [string, string] } {
  const kit = (team: Team): [string, string] => [team.color, distance(team.color, team.alt) < CLOSE ? contrastOf(team.color) : team.alt]
  const homeKit = home === undefined ? undefined : kit(home)
  let awayKit = away === undefined ? undefined : kit(away)
  if (homeKit !== undefined && awayKit !== undefined && distance(homeKit[0], awayKit[0]) < CLOSE) {
    const [primary, trim] = awayKit
    awayKit = distance(trim, homeKit[0]) < CLOSE ? [contrastOf(homeKit[0]), primary] : [trim, primary]
  }
  return { ...(homeKit === undefined ? {} : { home: homeKit }), ...(awayKit === undefined ? {} : { away: awayKit }) }
}

export const escapeXml = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

export type SceneTeams = { home: readonly [string, string]; away: readonly [string, string]; labels: readonly [string, string] }

// Every use of the scene's own team colors becomes the chosen teams' (in one
// pass, so a new color that equals another side's old one is not swapped
// twice), and the `{home}` / `{away}` names their abbreviations, or the
// scene's own labels for a side with no team chosen.
export function swapTeams(svg: string, own: SceneTeams, home: Team | undefined, away: Team | undefined): string {
  const worn = kits(home, away)
  const swaps = new Map<string, string>()
  const add = (from: readonly [string, string], to: readonly [string, string] | undefined) => {
    if (to === undefined) return
    from.forEach((color, index) => {
      const key = color.toLowerCase()
      if (!swaps.has(key) && to[index] !== undefined) swaps.set(key, to[index] as string)
    })
  }
  add(own.home, worn.home)
  add(own.away, worn.away)
  let out = svg
  if (swaps.size > 0) {
    const pattern = new RegExp([...swaps.keys()].map(key => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi")
    out = out.replace(pattern, match => swaps.get(match.toLowerCase()) ?? match)
  }
  return out.split("{home}").join(escapeXml(home?.abbr ?? own.labels[0])).split("{away}").join(escapeXml(away?.abbr ?? own.labels[1]))
}
