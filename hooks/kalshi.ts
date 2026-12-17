// Kalshi backgrounds: a market's chance drawn as a chart, a board, a tape or,
// for a game, the field itself with the score on it. Display only: it reads
// Kalshi's public market data, needs no account, and never quotes, places or
// simulates a trade.
//
// The runtime hands in its own fetch as `get`, so this file imports nothing and
// has no network of its own. loadKalshi makes one to three requests a refresh;
// browseKalshi feeds the picker; renderKalshi is pure and returns one SVG.

export const KALSHI_API = "https://api.elections.kalshi.com/trade-api/v2"
// The search the site's own browse page uses. It is unauthenticated but not in
// the documented API, so browsing falls back to the plain events list if it
// stops answering.
export const KALSHI_SEARCH = "https://api.elections.kalshi.com/v1/search/series"

export type KalshiGet = (url: string) => Promise<string>
export type KalshiFormat = "chart" | "board" | "ticker" | "field"
export type KalshiMode = "system" | "light" | "dark"
export type KalshiRange = "day" | "week"
export type KalshiSport = "basketball" | "football" | "baseball" | "soccer" | "hockey"

export const KALSHI_FORMATS: readonly KalshiFormat[] = ["chart", "board", "ticker", "field"]
export const KALSHI_MODES: readonly KalshiMode[] = ["system", "light", "dark"]
// Kalshi's own categories (GET /search/tags_by_categories, Dec 2026).
export const KALSHI_CATEGORIES: readonly string[] = [
  "Politics", "Elections", "Economics", "Financials", "Crypto", "Companies", "Business", "Commodities",
  "Science and Technology", "Climate and Weather", "Health", "Entertainment", "Social", "Mentions", "Sports",
]

// Markets in turn move on this often, the same moment in every session.
export const KALSHI_TURN_MS = 3 * 60_000

// The events a turn goes through: today's games in their order; otherwise the
// most active of each category, one category at a time, so the next market is
// usually about something else (a search's games lead its list).
export function turnEvents(found: KalshiBrowse, turn: { category?: string; query?: string; games?: true }): string[] {
  const games = found.games.map(game => game.event).filter((event): event is string => event !== undefined)
  if (turn.games === true && turn.query === undefined) return [...new Set(games)]
  const lists = found.categories.map(category => [...category.events].sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0)).map(event => event.event))
  const mixed: string[] = []
  for (let i = 0; lists.some(list => i < list.length); i++) for (const list of lists) if (i < list.length) mixed.push(list[i] as string)
  return [...new Set([...(turn.query === undefined ? [] : games), ...mixed])]
}

// Where a turn of `count` markets stands at `now`: the one on show, from its
// start to the moment the next takes over, the same in every session.
export function turnSlot(now: number, count: number): KalshiTurnSlot {
  const step = Math.floor(now / KALSHI_TURN_MS)
  return { index: count > 0 ? step % count : 0, count, startMs: step * KALSHI_TURN_MS, endMs: (step + 1) * KALSHI_TURN_MS }
}

// The events to list beside the one on show, at most `most`: in a turn the
// ones that come after it, in order, round to the start; otherwise the
// order's first, without the one on show.
export function alsoEvents(order: readonly string[], shown: string | undefined, most: number, slot?: KalshiTurnSlot): string[] {
  const after = slot === undefined ? order : [...order.slice(slot.index + 1), ...order.slice(0, slot.index)]
  return after.filter(event => event !== shown).slice(0, most)
}

// What to show. chart and board take an event (or a market, whose event is
// looked up); ticker takes a list of markets, an event's outcomes or a
// category's trending markets; field takes a game, by its milestone id or by
// any of its events.
export type KalshiChoice = {
  format: KalshiFormat
  event?: string
  market?: string
  markets?: readonly string[]
  category?: string
  milestone?: string
  range?: KalshiRange
}

// One yes/no market. Prices are chances from 0 to 1.
export type KalshiOutcome = {
  ticker: string
  label: string
  question: string
  eventTitle?: string
  price: number
  // the last price a day ago
  previous?: number
  volume24h?: number
  closeMs?: number
  isSettled: boolean
  teamId?: string
}

export type KalshiPoint = readonly [number, number]
export type KalshiHistory = { ticker: string; points: readonly KalshiPoint[] }

export type KalshiPhase = "scheduled" | "live" | "final"
export type KalshiGameState = {
  phase: KalshiPhase
  home?: number
  away?: number
  // Q3, H2, P2, OT, 2H, TOP 9 ...
  period?: string
  clock?: string
  possession?: "home" | "away"
  winner?: "home" | "away" | "tie"
  // football: the ball's spot, on whose half and how many yards out
  ball?: { side: "home" | "away"; yard: number }
  down?: number
  toGo?: number
  goalToGo?: boolean
  // baseball
  inning?: number
  half?: "top" | "bottom"
  balls?: number
  strikes?: number
  outs?: number
  bases?: readonly [boolean, boolean, boolean]
  // soccer
  share?: { home: number; away: number }
  scorers?: { home: readonly string[]; away: readonly string[] }
  lastPlay?: string
}

export type KalshiSide = { name: string; code?: string; outcome?: KalshiOutcome }
export type KalshiGame = {
  milestone: string
  type: string
  sport?: KalshiSport
  league?: string
  title: string
  startMs?: number
  home: KalshiSide
  away: KalshiSide
  tie?: KalshiOutcome
  state: KalshiGameState
}

// Everything a format draws from. ok is false when the core request failed;
// problems says what did not load, and the drawing says so too.
export type KalshiData = {
  ok: boolean
  fetchedAt: number
  title: string
  subtitle?: string
  category?: string
  event?: string
  outcomes: readonly KalshiOutcome[]
  main?: string
  history?: readonly KalshiHistory[]
  range?: KalshiRange
  game?: KalshiGame
  // markets in turn: where the turn stands, when it goes through more than one
  turn?: KalshiTurnSlot
  // other markets, listed beside this one: in a turn the ones coming next
  also?: readonly KalshiAlso[]
  // in a turn, every market it goes through, in order, the one on show at
  // turn.index: what the pickers' "On screen now" lists (hooks/now.ts), priced
  // from the browse the order came from and, where listed, as `also` is
  queue?: readonly KalshiAlso[]
  requests: number
  problems: readonly string[]
}

// A turn through markets: the one on show is `index` of `count`, from
// `startMs` until `endMs`. `since` is when this market was first drawn: the
// countdown is timed from it, so later loads of the same market and prices
// draw the same text and the app is not asked to draw it again.
export type KalshiTurnSlot = { index: number; count: number; startMs: number; endMs: number; since?: number }

// Another market, for the list beside the one on show: its question, its
// likeliest outcome (when it has more than one) and that outcome's chance. A
// game known only by its milestone has no price; `note` says when it starts
// or that it is live. `isGame` marks a game's market, which a field can draw.
export type KalshiAlso = { event: string; question: string; lead?: string; price?: number; note?: string; isGame?: true }

export type KalshiListing = {
  event: string
  series?: string
  title: string
  subtitle?: string
  category: string
  volume?: number
  milestone?: string
  outcomes: readonly KalshiOutcome[]
}
export type KalshiGameListing = {
  milestone: string
  type: string
  sport?: KalshiSport
  league?: string
  title: string
  startMs?: number
  status?: string
  // the game's winner market, then every market about it
  event?: string
  events: readonly string[]
}
export type KalshiBrowseOptions = {
  query?: string
  category?: string
  // asks for today's games too; a sport narrows them
  games?: boolean
  sport?: KalshiSport | "all"
  limit?: number
  now?: number
}
export type KalshiBrowse = {
  categories: readonly { name: string; events: readonly KalshiListing[] }[]
  games: readonly KalshiGameListing[]
  requests: number
  problems: readonly string[]
}

// A field from the sports scenes (src/sports/CONTRACT.md section 4): a whole
// SVG with <!--live--> just before </svg>, and where things are on it.
export type KalshiFieldTemplate = {
  svg: string
  geometry: Record<string, unknown>
  scoreboard?: { x: number; y: number; width: number; height: number }
  // the sport scene's one look, when it has only one; read from the
  // template's own ground when left out
  scheme?: "light" | "dark"
}

// ---------- reading JSON that may be missing anything ----------

type Obj = Record<string, unknown>
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value)
const objOf = (value: unknown): Obj => (isObj(value) ? value : {})
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])
const textOf = (value: unknown): string | undefined => {
  if (typeof value === "string") return value.trim() === "" ? undefined : value.trim()
  return typeof value === "number" && Number.isFinite(value) ? String(value) : undefined
}
const numberOf = (value: unknown): number | undefined => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN
  return Number.isFinite(n) ? n : undefined
}
const msOf = (value: unknown): number | undefined => {
  const text = textOf(value)
  if (text === undefined) return undefined
  const ms = Date.parse(text)
  return Number.isFinite(ms) ? ms : undefined
}
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const enc = (value: string) => encodeURIComponent(value)

type Fetched = { value: Obj } | { problem: string }

function pathOf(url: string): string {
  return url.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/, "")
}

async function fetchJson(get: KalshiGet, url: string): Promise<Fetched> {
  let text: string
  try {
    text = await get(url)
  } catch (error) {
    return { problem: `${pathOf(url)}: ${String(error).slice(0, 120)}` }
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { problem: `${pathOf(url)}: the answer is not JSON` }
  }
  if (!isObj(value)) return { problem: `${pathOf(url)}: an unexpected answer` }
  if (value.error !== undefined) {
    const error = objOf(value.error)
    return { problem: `${pathOf(url)}: ${textOf(error.message) ?? textOf(error.code) ?? textOf(value.error) ?? "error"}` }
  }
  return { value }
}

// Counts the requests one load makes.
function counter(get: KalshiGet) {
  let count = 0
  return {
    fetch: (url: string) => {
      count++
      return fetchJson(get, url)
    },
    count: () => count,
  }
}

// The chance a market shows: the last trade, unless the book has moved away
// from it, then the middle of the book. A settled market is 0 or 1.
function chanceOf(bid: number | undefined, ask: number | undefined, last: number | undefined): number {
  const hasBook = bid !== undefined && ask !== undefined && ask > 0 && ask >= bid
  if (last !== undefined && last > 0 && (!hasBook || (last >= (bid ?? 0) && last <= (ask ?? 1)))) return last
  if (hasBook) return ((bid ?? 0) + (ask ?? 0)) / 2
  return last ?? bid ?? 0
}

function teamIdOf(strike: unknown): string | undefined {
  for (const [key, value] of Object.entries(objOf(strike))) {
    if (key.endsWith("_team") && typeof value === "string") return value
  }
  return undefined
}

// A market from the trade API (yes_sub_title) or from the search (yes_subtitle).
function outcomeOf(market: Obj, eventTitle?: string): KalshiOutcome | undefined {
  const ticker = textOf(market.ticker)
  if (ticker === undefined) return undefined
  const result = textOf(market.result)
  const status = textOf(market.status) ?? ""
  const isSettled = result === "yes" || result === "no" || status === "finalized" || status === "settled"
  const bid = numberOf(market.yes_bid_dollars)
  const ask = numberOf(market.yes_ask_dollars)
  const last = numberOf(market.last_price_dollars)
  const price = result === "yes" ? 1 : result === "no" ? 0 : chanceOf(bid, ask, last)
  const question = textOf(market.title) ?? eventTitle ?? ticker
  const label = textOf(market.yes_sub_title) ?? textOf(market.yes_subtitle) ?? question
  const outcome: KalshiOutcome = { ticker, label, question, price: clamp(price, 0, 1), isSettled }
  const previous = numberOf(market.previous_price_dollars)
  if (previous !== undefined && previous > 0) outcome.previous = clamp(previous, 0, 1)
  const volume = numberOf(market.volume_24h_fp) ?? numberOf(market.volume_24h)
  if (volume !== undefined) outcome.volume24h = volume
  const close = msOf(market.close_time) ?? msOf(market.close_ts)
  if (close !== undefined) outcome.closeMs = close
  if (eventTitle !== undefined) outcome.eventTitle = eventTitle
  const team = teamIdOf(market.custom_strike)
  if (team !== undefined) outcome.teamId = team
  return outcome
}

// The outcomes still trading, most likely first; settled ones only when nothing
// else is left.
export function rankOutcomes(outcomes: readonly KalshiOutcome[]): KalshiOutcome[] {
  const open = outcomes.filter(outcome => !outcome.isSettled)
  return [...(open.length > 0 ? open : outcomes)].sort((a, b) => b.price - a.price || a.label.localeCompare(b.label))
}

type EventRead = { title: string; subtitle?: string; category?: string; outcomes: KalshiOutcome[] }

async function readEvent(fetch: (url: string) => Promise<Fetched>, ticker: string): Promise<EventRead | { problem: string }> {
  const answer = await fetch(`${KALSHI_API}/events/${enc(ticker)}?with_nested_markets=true`)
  if ("problem" in answer) return answer
  const event = objOf(answer.value.event)
  const title = textOf(event.title) ?? ticker
  const markets = listOf(event.markets).length > 0 ? listOf(event.markets) : listOf(answer.value.markets)
  const outcomes = markets.map(market => outcomeOf(objOf(market), title)).filter((each): each is KalshiOutcome => each !== undefined)
  const read: EventRead = { title, outcomes }
  const subtitle = textOf(event.sub_title)
  if (subtitle !== undefined) read.subtitle = subtitle
  const category = textOf(event.category)
  if (category !== undefined) read.category = category
  return read
}

function emptyData(now: number, title: string, requests: number, problems: readonly string[]): KalshiData {
  return { ok: false, fetchedAt: now, title, outcomes: [], requests, problems }
}

// One market's hourly candles as [ms, chance], carried across the hours with no
// trade, from the range's start to now.
function historyOf(candles: readonly unknown[], start: number, now: number, current: KalshiOutcome | undefined): KalshiPoint[] {
  const points: KalshiPoint[] = []
  // A candle from before the range is not drawn; the last one sets where the
  // line starts.
  let before: number | undefined
  for (const raw of candles) {
    const candle = objOf(raw)
    const at = numberOf(candle.end_period_ts)
    if (at === undefined || at * 1000 > now) continue
    const price = objOf(candle.price)
    const bid = numberOf(objOf(candle.yes_bid).close_dollars)
    const ask = numberOf(objOf(candle.yes_ask).close_dollars)
    const close = numberOf(price.close_dollars)
    const carried = numberOf(price.previous_dollars)
    const value = close ?? carried ?? (bid !== undefined && ask !== undefined ? (bid + ask) / 2 : undefined)
    if (value === undefined) continue
    if (at * 1000 < start) {
      before = clamp(value, 0, 1)
      continue
    }
    if (points.length === 0) {
      const opening = before ?? (carried !== undefined && at * 1000 > start + 3600000 ? carried : undefined)
      if (opening !== undefined && at * 1000 > start) points.push([start, clamp(opening, 0, 1)])
    }
    points.push([at * 1000, clamp(value, 0, 1)])
  }
  if (points.length === 0 && before !== undefined) points.push([start, before])
  if (current !== undefined) {
    if (points.length === 0 && current.previous !== undefined && now - start <= 86400000 + 60000) points.push([start, current.previous])
    if (points.length === 0) points.push([start, current.price])
    points.push([now, current.price])
  }
  return points.sort((a, b) => a[0] - b[0])
}

// ---------- loading ----------

export async function loadKalshi(get: KalshiGet, choice: KalshiChoice, now: number = Date.now()): Promise<KalshiData> {
  if (choice.format === "field") return loadGame(get, choice, now)
  if (choice.format === "ticker") return loadTape(get, choice, now)
  return loadEvent(get, choice, now)
}

// chart and board: the event (one request, two if only a market was named),
// and for a chart one more for the price history of up to four outcomes.
async function loadEvent(get: KalshiGet, choice: KalshiChoice, now: number): Promise<KalshiData> {
  const { fetch, count } = counter(get)
  let eventTicker = choice.event
  if (eventTicker === undefined && choice.market !== undefined) {
    const answer = await fetch(`${KALSHI_API}/markets/${enc(choice.market)}`)
    if ("problem" in answer) return emptyData(now, choice.market, count(), [answer.problem])
    eventTicker = textOf(objOf(answer.value.market).event_ticker)
  }
  if (eventTicker === undefined) return emptyData(now, "Pick a Kalshi market", count(), ["no event or market chosen"])
  const event = await readEvent(fetch, eventTicker)
  if ("problem" in event) return emptyData(now, eventTicker, count(), [event.problem])

  const ranked = rankOutcomes(event.outcomes)
  const main = choice.market !== undefined && event.outcomes.some(outcome => outcome.ticker === choice.market) ? choice.market : ranked[0]?.ticker
  const data: KalshiData = { ok: true, fetchedAt: now, title: event.title, event: eventTicker, outcomes: event.outcomes, requests: 0, problems: [] }
  if (event.subtitle !== undefined) data.subtitle = event.subtitle
  if (event.category !== undefined) data.category = event.category
  if (main !== undefined) data.main = main

  if (choice.format === "chart" && main !== undefined) {
    const range = choice.range ?? "day"
    data.range = range
    const span = range === "week" ? 7 * 86400 : 86400
    const end = Math.floor(now / 1000)
    const lines = [main, ...ranked.map(outcome => outcome.ticker).filter(ticker => ticker !== main)].slice(0, 4)
    const answer = await fetch(`${KALSHI_API}/markets/candlesticks?market_tickers=${lines.map(enc).join(",")}&start_ts=${end - span}&end_ts=${end}&period_interval=60`)
    const byTicker = new Map<string, readonly unknown[]>()
    if ("problem" in answer) {
      data.problems = [answer.problem]
    } else {
      for (const raw of listOf(answer.value.markets)) {
        const market = objOf(raw)
        const ticker = textOf(market.market_ticker) ?? textOf(market.ticker)
        if (ticker !== undefined) byTicker.set(ticker, listOf(market.candlesticks))
      }
    }
    data.history = lines.map(ticker => ({
      ticker,
      points: historyOf(byTicker.get(ticker) ?? [], (end - span) * 1000, now, event.outcomes.find(outcome => outcome.ticker === ticker)),
    }))
  }
  data.requests = count()
  return data
}

// ticker: a list of markets (one request), an event's outcomes (one), or a
// category's trending markets (one, and one more only if the search fails).
async function loadTape(get: KalshiGet, choice: KalshiChoice, now: number): Promise<KalshiData> {
  const { fetch, count } = counter(get)
  const markets = (choice.markets ?? []).slice(0, 40)
  if (markets.length > 0) {
    const answer = await fetch(`${KALSHI_API}/markets?tickers=${markets.map(enc).join(",")}&limit=${markets.length}`)
    if ("problem" in answer) return emptyData(now, "Watchlist", count(), [answer.problem])
    const outcomes = listOf(answer.value.markets).map(market => outcomeOf(objOf(market))).filter((each): each is KalshiOutcome => each !== undefined)
    const order = new Map(markets.map((ticker, index) => [ticker, index]))
    outcomes.sort((a, b) => (order.get(a.ticker) ?? 0) - (order.get(b.ticker) ?? 0))
    return { ok: outcomes.length > 0, fetchedAt: now, title: "Watchlist", outcomes, requests: count(), problems: outcomes.length > 0 ? [] : ["none of those markets was found"] }
  }
  if (choice.event !== undefined) {
    const event = await readEvent(fetch, choice.event)
    if ("problem" in event) return emptyData(now, choice.event, count(), [event.problem])
    const data: KalshiData = { ok: true, fetchedAt: now, title: event.title, event: choice.event, outcomes: rankOutcomes(event.outcomes), requests: count(), problems: [] }
    if (event.category !== undefined) data.category = event.category
    return data
  }
  const category = choice.category
  const search = await fetch(searchUrl({ category, limit: 16 }))
  let outcomes: KalshiOutcome[] = []
  const problems: string[] = []
  if ("problem" in search) {
    problems.push(search.problem)
  } else {
    outcomes = listingsOf(search.value).map(listing => leadOf(listing)).filter((each): each is KalshiOutcome => each !== undefined)
  }
  if (outcomes.length === 0) {
    const answer = await fetch(`${KALSHI_API}/markets?status=open&limit=40&mve_filter=exclude`)
    if ("problem" in answer) {
      problems.push(answer.problem)
    } else {
      outcomes = listOf(answer.value.markets)
        .map(market => outcomeOf(objOf(market)))
        .filter((each): each is KalshiOutcome => each !== undefined)
        .sort((a, b) => (b.volume24h ?? 0) - (a.volume24h ?? 0))
        .slice(0, 16)
    }
  }
  const data: KalshiData = { ok: outcomes.length > 0, fetchedAt: now, title: "Trending", outcomes, requests: count(), problems }
  if (category !== undefined) data.category = category
  return data
}

// The outcome a listing leads with: its only market, or its likeliest.
function leadOf(listing: KalshiListing): KalshiOutcome | undefined {
  const lead = rankOutcomes(listing.outcomes)[0]
  if (lead === undefined) return undefined
  return listing.outcomes.length > 1 ? { ...lead, question: `${lead.label} · ${listing.title}` } : { ...lead, question: listing.title }
}

// ---------- games ----------

export function sportOf(type: string | undefined): KalshiSport | undefined {
  if (type === undefined) return undefined
  for (const sport of ["basketball", "football", "baseball", "soccer", "hockey"] as const) {
    if (type.startsWith(sport)) return sport
  }
  return undefined
}

// The milestone type to ask for when a picker narrows to one sport.
const SPORT_TYPES: Readonly<Record<KalshiSport, string>> = {
  basketball: "basketball_game",
  football: "football_game",
  baseball: "baseball_game",
  soccer: "soccer_tournament_multi_leg",
  hockey: "hockey_match",
}

const FINAL_WORDS = /^(finished|closed|final|complete|completed|played|ended|full-time|ft|after penalties|aet)/
const LIVE_WORDS = /^(live|inprogress|in_progress|in progress|halftime|half-time|ht)$|inning|quarter|period|half/

function phaseOf(details: Obj, fallback: string | undefined): KalshiPhase {
  const words = [details.widget_status, details.status, details.match_status, details.status_text].map(each => (textOf(each) ?? "").toLowerCase())
  if (words.some(word => FINAL_WORDS.test(word))) return "final"
  if (words.some(word => word !== "" && LIVE_WORDS.test(word))) return "live"
  const milestone = (fallback ?? "").toLowerCase()
  if (FINAL_WORDS.test(milestone)) return "final"
  return "scheduled"
}

function sideOf(value: unknown, homeId: string | undefined, awayId: string | undefined): "home" | "away" | undefined {
  const text = textOf(value)?.toLowerCase()
  if (text === undefined) return undefined
  if (text === "home" || (homeId !== undefined && text === homeId.toLowerCase())) return "home"
  if (text === "away" || (awayId !== undefined && text === awayId.toLowerCase())) return "away"
  return undefined
}

function ordinal(n: number): string {
  const tail = n % 100 >= 11 && n % 100 <= 13 ? "TH" : (["TH", "ST", "ND", "RD"][n % 10] ?? "TH")
  return `${n}${tail}`
}

function playOf(value: unknown): string | undefined {
  return textOf(value) ?? textOf(objOf(value).description)
}

// Live data, whatever the sport, as one shape. A game with no live data yet is
// scheduled, or final if its milestone says it ended.
function stateOf(sport: KalshiSport | undefined, live: Obj | undefined, milestoneStatus: string | undefined, homeId?: string, awayId?: string): KalshiGameState {
  const d = live ?? {}
  const state: KalshiGameState = { phase: live === undefined ? phaseOf({}, milestoneStatus) : phaseOf(d, milestoneStatus) }
  const home = numberOf(d.home_same_game_score) ?? numberOf(d.home_points) ?? numberOf(d.home_score) ?? numberOf(d.home_regulation_score)
  const away = numberOf(d.away_same_game_score) ?? numberOf(d.away_points) ?? numberOf(d.away_score) ?? numberOf(d.away_regulation_score)
  if (home !== undefined) state.home = home
  if (away !== undefined) state.away = away
  const possession = sideOf(d.possession, homeId, awayId) ?? sideOf(objOf(d.situation).possession_team_id, homeId, awayId)
  if (possession !== undefined) state.possession = possession
  const winner = textOf(d.winner)?.toLowerCase()
  const winnerSide = sideOf(winner, homeId, awayId)
  if (winnerSide !== undefined) state.winner = winnerSide
  else if (winner === "tie" || winner === "draw") state.winner = "tie"
  const play = playOf(d.last_play)
  if (play !== undefined) state.lastPlay = play

  if (sport === "basketball" || sport === "hockey") {
    const period = numberOf(d.period)
    const kind = textOf(d.period_type)?.toLowerCase()
    if (period !== undefined && period > 0) {
      if (sport === "hockey") state.period = period <= 3 ? `P${period}` : period === 4 ? "OT" : "SO"
      else if (kind === "half") state.period = period <= 2 ? `H${period}` : period === 3 ? "OT" : `${period - 2}OT`
      else state.period = period <= 4 ? `Q${period}` : period === 5 ? "OT" : `${period - 4}OT`
    }
    const clock = textOf(d.period_remaining_time) ?? textOf(d.clock)
    if (clock !== undefined) state.clock = clock.replace(/^0(\d:)/, "$1")
  }
  if (sport === "football") {
    const quarter = numberOf(d.quarter) ?? numberOf(d.period)
    if (quarter !== undefined && quarter > 0) state.period = quarter <= 4 ? `Q${quarter}` : "OT"
    const clock = textOf(d.clock)
    if (clock !== undefined) state.clock = clock.replace(/^0(\d:)/, "$1")
    const situation = objOf(d.situation)
    const down = numberOf(situation.down)
    const toGo = numberOf(situation.yfd)
    const yard = numberOf(situation.yardline)
    const side = sideOf(situation.side_team_id, homeId, awayId)
    if (down !== undefined && down >= 1 && down <= 4) state.down = down
    if (toGo !== undefined) state.toGo = toGo
    if (situation.goal_to_go === true) state.goalToGo = true
    if (yard !== undefined && side !== undefined) state.ball = { side, yard: clamp(yard > 50 ? 100 - yard : yard, 0, 50) }
  }
  if (sport === "baseball") {
    const inning = numberOf(d.inning)
    if (inning !== undefined && inning > 0) state.inning = inning
    const half = textOf(d.inning_half)?.toLowerCase()
    if (half === "0" || half === "top" || half === "t") state.half = "top"
    if (half === "1" || half === "bottom" || half === "bot" || half === "b") state.half = "bottom"
    if (state.inning !== undefined) state.period = `${state.half === "bottom" ? "BOT" : "TOP"} ${ordinal(state.inning)}`
    for (const key of ["balls", "strikes", "outs"] as const) {
      const value = numberOf(d[key])
      if (value !== undefined) state[key] = value
    }
    // [home, first, second, third], as the field geometry lists them; three
    // entries are first to third
    const bases = listOf(d.bases).map(each => each === true)
    const runners = bases.length >= 4 ? bases.slice(1, 4) : bases.slice(0, 3)
    if (runners.length === 3) state.bases = [runners[0] === true, runners[1] === true, runners[2] === true]
  }
  if (sport === "soccer") {
    const half = textOf(d.half)
    const time = textOf(d.time)
    if (half !== undefined) state.period = half.toUpperCase()
    if (time !== undefined && state.phase === "live") state.clock = time
    const homeShare = numberOf(objOf(d.home_stats).possession)
    const awayShare = numberOf(objOf(d.away_stats).possession)
    if (homeShare !== undefined && awayShare !== undefined && homeShare + awayShare > 0) state.share = { home: homeShare, away: awayShare }
    const goals = (events: unknown) =>
      listOf(events)
        .map(objOf)
        .filter(event => /goal|score/.test((textOf(event.event_type) ?? "").toLowerCase()))
        .map(event => `${(textOf(event.player) ?? "Goal").split(" ").slice(-1)[0] ?? "Goal"} ${textOf(event.time) ?? ""}`.trim())
    const scorers = { home: goals(d.home_significant_events), away: goals(d.away_significant_events) }
    if (scorers.home.length + scorers.away.length > 0) state.scorers = scorers
  }
  if (state.phase === "final" && state.winner === undefined && state.home !== undefined && state.away !== undefined) {
    state.winner = state.home > state.away ? "home" : state.away > state.home ? "away" : "tie"
  }
  return state
}

// The two teams' names in a title: "A at B" puts the away side first; "A vs B"
// puts home first for soccer and away first elsewhere, as Kalshi writes them.
function namesOf(title: string, sport: KalshiSport | undefined): { home?: string; away?: string } {
  const at = /^(.+?)\s+at\s+(.+)$/i.exec(title)
  if (at !== null) return { away: at[1] ?? "", home: at[2] ?? "" }
  const vs = /^(.+?)\s+(?:vs\.?|v\.?)\s+(.+)$/i.exec(title)
  if (vs === null) return {}
  return sport === "soccer" ? { home: vs[1] ?? "", away: vs[2] ?? "" } : { away: vs[1] ?? "", home: vs[2] ?? "" }
}

function codeOf(ticker: string): string {
  return ticker.split("-").slice(-1)[0] ?? ticker
}

// Which market is whose: by the team ids the milestone and the markets share,
// else by the order of the codes in the event's ticker, else by name.
function sidesOf(outcomes: readonly KalshiOutcome[], details: Obj, title: string, eventTicker: string | undefined, sport: KalshiSport | undefined) {
  const homeId = textOf(details.home_team_id) ?? textOf(details.home_competitor_id)
  const awayId = textOf(details.away_team_id) ?? textOf(details.away_competitor_id)
  const isTie = (outcome: KalshiOutcome) => /^(tie|draw)$/i.test(outcome.label) || /-(TIE|DRAW)$/.test(outcome.ticker)
  const tie = outcomes.find(isTie)
  const teams = outcomes.filter(outcome => !isTie(outcome))
  let home = teams.find(outcome => homeId !== undefined && outcome.teamId === homeId)
  let away = teams.find(outcome => awayId !== undefined && outcome.teamId === awayId)
  if ((home === undefined || away === undefined) && teams.length === 2) {
    const segment = (eventTicker ?? "").split("-").slice(-1)[0] ?? ""
    const [first, second] = [...teams].sort((a, b) => {
      const at = (o: KalshiOutcome) => {
        const index = segment.lastIndexOf(codeOf(o.ticker))
        return index < 0 ? 99 : index
      }
      return at(a) - at(b)
    })
    if (first !== undefined && second !== undefined) {
      if (sport === "soccer") [home, away] = [home ?? first, away ?? second]
      else [away, home] = [away ?? first, home ?? second]
    }
  }
  const names = namesOf(title, sport)
  const side = (outcome: KalshiOutcome | undefined, fallback: string | undefined, label: string): KalshiSide => {
    const result: KalshiSide = { name: outcome?.label ?? fallback ?? label }
    if (outcome !== undefined) {
      result.code = codeOf(outcome.ticker)
      result.outcome = outcome
    }
    return result
  }
  const sides: { home: KalshiSide; away: KalshiSide; tie?: KalshiOutcome; homeId?: string; awayId?: string } = {
    home: side(home, names.home, "Home"),
    away: side(away, names.away, "Away"),
  }
  if (tie !== undefined) sides.tie = tie
  if (homeId !== undefined) sides.homeId = homeId
  if (awayId !== undefined) sides.awayId = awayId
  return sides
}

// field: the game (one request), then its live state and its winner market
// side by side (two more).
async function loadGame(get: KalshiGet, choice: KalshiChoice, now: number): Promise<KalshiData> {
  const { fetch, count } = counter(get)
  let milestone: Obj | undefined
  if (choice.milestone !== undefined) {
    const answer = await fetch(`${KALSHI_API}/milestones/${enc(choice.milestone)}`)
    if ("problem" in answer) return emptyData(now, "Game", count(), [answer.problem])
    milestone = objOf(answer.value.milestone)
  } else if (choice.event !== undefined) {
    const answer = await fetch(`${KALSHI_API}/milestones?related_event_ticker=${enc(choice.event)}&limit=5`)
    if ("problem" in answer) return emptyData(now, choice.event, count(), [answer.problem])
    const found = listOf(answer.value.milestones).map(objOf)
    milestone = found.find(each => sportOf(textOf(each.type)) !== undefined) ?? found[0]
  }
  const id = textOf(milestone?.id)
  const type = textOf(milestone?.type)
  if (milestone === undefined || id === undefined || type === undefined) {
    return emptyData(now, choice.event ?? "Game", count(), ["no game found for that choice"])
  }
  const details = objOf(milestone.details)
  const sport = sportOf(type)
  const title = textOf(milestone.title) ?? id
  const eventTicker = textOf(details.main_game_event_ticker) ?? choice.event ?? textOf(listOf(milestone.primary_event_tickers)[0])
  const [live, event] = await Promise.all([
    fetch(`${KALSHI_API}/live_data/${enc(type)}/milestone/${enc(id)}`),
    eventTicker === undefined ? Promise.resolve(undefined) : readEvent(fetch, eventTicker),
  ])
  const problems: string[] = []
  // A 404 here is a game with no live data yet, not a failure.
  if ("problem" in live && !/not found/i.test(live.problem)) problems.push(live.problem)
  if (event !== undefined && "problem" in event) problems.push(event.problem)
  const outcomes = event !== undefined && !("problem" in event) ? event.outcomes : []
  const sides = sidesOf(outcomes, details, title, eventTicker, sport)
  const liveDetails = "problem" in live ? undefined : objOf(objOf(live.value.live_data).details)
  const state = stateOf(sport, liveDetails, textOf(details.status), sides.homeId, sides.awayId)
  if (state.phase !== "final" && outcomes.length > 0 && outcomes.every(outcome => outcome.isSettled)) state.phase = "final"
  const game: KalshiGame = { milestone: id, type, title, home: sides.home, away: sides.away, state }
  if (sport !== undefined) game.sport = sport
  const league = textOf(details.league) ?? textOf(details.tournament_name)
  if (league !== undefined) game.league = league
  const start = msOf(milestone.start_date)
  if (start !== undefined) game.startMs = start
  if (sides.tie !== undefined) game.tie = sides.tie
  const data: KalshiData = { ok: true, fetchedAt: now, title, category: "Sports", outcomes, game, requests: count(), problems }
  if (eventTicker !== undefined) data.event = eventTicker
  return data
}

// ---------- browsing, for the picker ----------

function searchUrl(options: { query?: string | undefined; category?: string | undefined; limit: number }): string {
  const params = [`page_size=${options.limit}`, "status=open"]
  if (options.query !== undefined && options.query.trim() !== "") params.unshift(`query=${enc(options.query.trim())}`)
  else params.unshift("order_by=trending")
  if (options.category !== undefined) params.push(`category=${enc(options.category)}`)
  return `${KALSHI_SEARCH}?${params.join("&")}`
}

function listingsOf(value: Obj): KalshiListing[] {
  const listings: KalshiListing[] = []
  for (const raw of listOf(value.current_page)) {
    const item = objOf(raw)
    const event = textOf(item.event_ticker)
    if (event === undefined) continue
    const title = textOf(item.event_title) ?? event
    const listing: KalshiListing = {
      event,
      title,
      category: textOf(item.category) ?? "Other",
      outcomes: listOf(item.markets).map(market => outcomeOf(objOf(market), title)).filter((each): each is KalshiOutcome => each !== undefined),
    }
    const series = textOf(item.series_ticker)
    if (series !== undefined) listing.series = series
    const subtitle = textOf(item.event_subtitle)
    if (subtitle !== undefined) listing.subtitle = subtitle
    const volume = numberOf(item.total_volume)
    if (volume !== undefined) listing.volume = volume
    const milestone = textOf(item.milestone_id)
    if (milestone !== undefined) listing.milestone = milestone
    listings.push(listing)
  }
  return listings
}

// Open events by category (one request: the site's trending search, or its
// text search; the plain events list if that fails), and with games asked for,
// today's games (one more).
export async function browseKalshi(get: KalshiGet, options: KalshiBrowseOptions = {}): Promise<KalshiBrowse> {
  const { fetch, count } = counter(get)
  const now = options.now ?? Date.now()
  const limit = clamp(Math.round(options.limit ?? 24), 1, 100)
  const query = options.query?.trim().toLowerCase() ?? ""
  const problems: string[] = []
  const wantsGames = options.games === true || options.sport !== undefined || options.category === "Sports"

  const sport = options.sport === "all" ? undefined : options.sport
  const gamesUrl = wantsGames
    ? `${KALSHI_API}/milestones?category=Sports&minimum_start_date=${enc(new Date(now - 6 * 3600000).toISOString().replace(/\.\d+Z$/, "Z"))}&limit=${sport === undefined ? 200 : 100}${sport === undefined ? "" : `&type=${SPORT_TYPES[sport]}`}`
    : undefined
  const [search, milestones] = await Promise.all([fetch(searchUrl({ query: options.query, category: options.category, limit })), gamesUrl === undefined ? Promise.resolve(undefined) : fetch(gamesUrl)])

  let listings: KalshiListing[] = []
  if ("problem" in search) problems.push(search.problem)
  else listings = listingsOf(search.value)
  if ("problem" in search) {
    const answer = await fetch(`${KALSHI_API}/events?status=open&limit=200`)
    if ("problem" in answer) {
      problems.push(answer.problem)
    } else {
      listings = listOf(answer.value.events)
        .map(objOf)
        .map(event => {
          const listing: KalshiListing = { event: textOf(event.event_ticker) ?? "", title: textOf(event.title) ?? "", category: textOf(event.category) ?? "Other", outcomes: [] }
          const subtitle = textOf(event.sub_title)
          if (subtitle !== undefined) listing.subtitle = subtitle
          const series = textOf(event.series_ticker)
          if (series !== undefined) listing.series = series
          return listing
        })
        .filter(listing => listing.event !== "")
        .filter(listing => options.category === undefined || listing.category === options.category)
        .filter(listing => query === "" || `${listing.title} ${listing.subtitle ?? ""}`.toLowerCase().includes(query))
        .slice(0, limit)
    }
  }
  const groups = new Map<string, KalshiListing[]>()
  for (const listing of listings) groups.set(listing.category, [...(groups.get(listing.category) ?? []), listing])
  const categories = [...groups].map(([name, events]) => ({ name, events }))

  const games: KalshiGameListing[] = []
  if (milestones !== undefined) {
    if ("problem" in milestones) problems.push(milestones.problem)
    else {
      for (const raw of listOf(milestones.value.milestones)) {
        const milestone = objOf(raw)
        const id = textOf(milestone.id)
        const type = textOf(milestone.type)
        const kind = sportOf(type)
        if (id === undefined || type === undefined || kind === undefined) continue
        if (sport !== undefined && kind !== sport) continue
        const start = msOf(milestone.start_date)
        if (start !== undefined && start > now + 30 * 3600000) continue
        const details = objOf(milestone.details)
        const title = textOf(milestone.title) ?? id
        if (query !== "" && !title.toLowerCase().includes(query)) continue
        const events = listOf(milestone.primary_event_tickers).map(textOf).filter((each): each is string => each !== undefined)
        const game: KalshiGameListing = { milestone: id, type, sport: kind, title, events }
        const league = textOf(details.league)
        if (league !== undefined) game.league = league
        if (start !== undefined) game.startMs = start
        const status = textOf(details.status)
        if (status !== undefined) game.status = status
        const main = textOf(details.main_game_event_ticker) ?? events[0]
        if (main !== undefined) game.event = main
        games.push(game)
      }
      const rank = (game: KalshiGameListing) => (/live|progress/.test(game.status ?? "") ? 0 : /closed|final|finished/.test(game.status ?? "") ? 2 : 1)
      games.sort((a, b) => rank(a) - rank(b) || (a.startMs ?? 0) - (b.startMs ?? 0))
    }
  }
  return { categories, games, requests: count(), problems }
}

// When a game the browse knows only by its milestone plays: "LIVE", "FINAL"
// or its start in the computer's own time.
function gameNote(game: KalshiGameListing): string | undefined {
  if (/live|progress/.test(game.status ?? "")) return "LIVE"
  if (/closed|final|finished/.test(game.status ?? "")) return "FINAL"
  if (game.startMs === undefined) return undefined
  const at = new Date(game.startMs)
  const hours = at.getHours()
  return `${hours % 12 === 0 ? 12 : hours % 12}:${String(at.getMinutes()).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`
}

// The rows to list for these events, from what a browse found: each event's
// question and its likeliest outcome, priced again now (one request for the
// three likeliest outcomes of each, so a lead that changed hands shows; the
// browse's own prices when that fails). A game the browse knows only by its
// milestone shows when it plays instead.
export async function loadAlso(get: KalshiGet, found: KalshiBrowse, events: readonly string[]): Promise<{ also: KalshiAlso[]; requests: number }> {
  const { fetch, count } = counter(get)
  const listings = new Map(found.categories.flatMap(category => category.events).map(listing => [listing.event, listing] as const))
  const tickers = events.flatMap(event => rankOutcomes(listings.get(event)?.outcomes ?? []).slice(0, 3).map(outcome => outcome.ticker))
  const fresh = new Map<string, KalshiOutcome>()
  if (tickers.length > 0) {
    const answer = await fetch(`${KALSHI_API}/markets?tickers=${tickers.map(enc).join(",")}&limit=${tickers.length}`)
    if (!("problem" in answer)) {
      for (const market of listOf(answer.value.markets)) {
        const outcome = outcomeOf(objOf(market))
        if (outcome !== undefined) fresh.set(outcome.ticker, outcome)
      }
    }
  }
  return { also: rowsOf(found, events, fresh), requests: count() }
}

// Every market of a turn, in order, as rows like the list's, priced from the
// browse alone: no request.
export const queueOf = (found: KalshiBrowse, events: readonly string[]): KalshiAlso[] => rowsOf(found, events, new Map())

function rowsOf(found: KalshiBrowse, events: readonly string[], fresh: ReadonlyMap<string, KalshiOutcome>): KalshiAlso[] {
  const listings = new Map(found.categories.flatMap(category => category.events).map(listing => [listing.event, listing] as const))
  const games = new Map(found.games.flatMap(game => [game.event, ...game.events].filter((each): each is string => each !== undefined).map(event => [event, game] as const)))
  const also: KalshiAlso[] = []
  for (const event of events) {
    const listing = listings.get(event)
    if (listing !== undefined) {
      const outcomes = listing.outcomes.map(outcome => {
        const now = fresh.get(outcome.ticker)
        return now === undefined ? outcome : { ...outcome, price: now.price, isSettled: now.isSettled }
      })
      const lead = rankOutcomes(outcomes)[0]
      const row: KalshiAlso = { event, question: listing.title }
      if (lead !== undefined) row.price = lead.price
      if (lead !== undefined && outcomes.length > 1) row.lead = lead.label
      if (listing.milestone !== undefined || games.has(event)) row.isGame = true
      also.push(row)
      continue
    }
    const game = games.get(event)
    if (game === undefined) continue
    const note = gameNote(game)
    also.push({ event, question: game.title, ...(note === undefined ? {} : { note }), isGame: true })
  }
  return also
}

// ---------- drawing ----------

type Palette = {
  bg: string
  panel: string
  grid: string
  dots: string
  ink: string
  dim: string
  faint: string
  accent: string
  up: string
  down: string
  s1: string
  s2: string
  s3: string
  line: string
  turf: string
}

// Paper and ink by day, a dark trading screen by night, one amber for the
// market on show.
const LIGHT: Palette = {
  bg: "#f2efe8",
  panel: "#faf8f3",
  grid: "#ddd7cb",
  dots: "#d3ccbe",
  ink: "#1b2028",
  dim: "#69707b",
  faint: "#a9a59c",
  accent: "#b45f00",
  up: "#1c8452",
  down: "#c0392b",
  s1: "#2f6fb0",
  s2: "#8a4fb8",
  s3: "#2c8c83",
  line: "#c8c0b0",
  turf: "#ebe6db",
}
const DARK: Palette = {
  bg: "#0b0e12",
  panel: "#10151b",
  grid: "#1a2129",
  dots: "#1b232c",
  ink: "#e5e8ec",
  dim: "#808a96",
  faint: "#3b4551",
  accent: "#ffb23e",
  up: "#45cf88",
  down: "#ff6b5e",
  s1: "#6aa8ff",
  s2: "#c590ff",
  s3: "#55d0c2",
  line: "#2a3542",
  turf: "#0f141a",
}

// The safe area (src/AGENT-RULES.md): the app's sidebar covers about the left
// 11% of the window, its panels the right 8%, its title bar and message box the
// top 9% and the bottom 14%. Whatever matters sits in the two gutters between
// that chrome and the chat; lines and fields may run across as scenery.
const SAFE = { top: 9, bottom: 86, left: { x: 11, width: 14 }, right: { x: 79, width: 13 } }
// Each gutter is drawn in three widths, each sized so the gutter shows it at
// about its own size at the narrowest window that uses it: under 1400 px the
// narrow one (a 1000 px window's right gutter is 130 px), to 1800 px the
// wide one, and the widest above. So no word is drawn under 12 px, and a slim
// gutter wraps to fewer characters a line instead.
const XWIDE = 214
const WIDE = 164
const NARROW = 118
const XWIDE_FROM = 1800
const NARROW_BELOW = 1400
// A gutter wide enough for a name and its value on one line, more rows and
// the moves beside the bars.
const roomy = (width: number) => width !== NARROW

type Type = { title: number; body: number; small: number; mid: number; big: number }
const typeFor = (width: number): Type =>
  width === XWIDE
    ? { title: 18, body: 14.5, small: 13, mid: 17, big: 52 }
    : width === WIDE
      ? { title: 16, body: 14, small: 13, mid: 16, big: 44 }
      : { title: 14.5, body: 14, small: 13.5, mid: 15, big: 34 }
// Characters of monospace type that fit a width, and of capitals spaced out
// by .kcap.
const fits = (width: number, size: number) => Math.max(4, Math.floor(width / (size * 0.6)))
const fitsCaps = (width: number, size: number) => Math.max(4, Math.floor(width / (size * 0.72)))

function colorRules(p: Palette): string {
  return (
    `.kbg{fill:${p.bg}}.kpanel{fill:${p.panel}}.kgrid{stroke:${p.grid}}.kdot{fill:${p.dots}}.kink{fill:${p.ink}}.kdim{fill:${p.dim}}.kfaint{fill:${p.faint}}` +
    `.kacc{fill:${p.accent}}.kaccs{stroke:${p.accent}}.kup{fill:${p.up}}.kdown{fill:${p.down}}.kline{stroke:${p.line}}.kturf{fill:${p.turf}}.kedge{stroke:${p.grid}}` +
    `.ks0{stroke:${p.accent}}.ks1{stroke:${p.s1}}.ks2{stroke:${p.s2}}.ks3{stroke:${p.s3}}.kf0{fill:${p.accent}}.kf1{fill:${p.s1}}.kf2{fill:${p.s2}}.kf3{fill:${p.s3}}` +
    `.kstopbg{stop-color:${p.bg}}.kstopacc{stop-color:${p.accent}}`
  )
}

function styleOf(mode: KalshiMode, extra: string): string {
  const colors = mode === "dark" ? colorRules(DARK) : mode === "light" ? colorRules(LIGHT) : `${colorRules(LIGHT)}@media (prefers-color-scheme: dark){${colorRules(DARK)}}`
  return (
    `text{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}.kb{font-weight:700}.km{font-weight:600}.kcap{letter-spacing:.12em}` +
    `.knone{fill:none}.kwide,.knarrow{display:none}@media (max-width:${XWIDE_FROM - 1}px){.kxwide{display:none}.kwide{display:inline}}` +
    `@media (max-width:${NARROW_BELOW - 1}px){.kwide{display:none}.knarrow{display:inline}}` +
    `.kpulse{animation:kpulse 3.2s ease-in-out infinite}@keyframes kpulse{0%,100%{opacity:1}50%{opacity:.45}}` +
    `.kring{opacity:0;transform-box:fill-box;transform-origin:center;animation:kring 3.6s ease-out infinite}@keyframes kring{0%{opacity:.5;transform:scale(1)}80%,100%{opacity:0;transform:scale(3.2)}}` +
    `.kgrow{transform-box:fill-box;transform-origin:left center;animation:kgrow 1.6s ease-out both}@keyframes kgrow{from{transform:scaleX(0)}to{transform:scaleX(1)}}` +
    // A turn's countdown: each minute's words show for their minute of the
    // turn, and the bar fills until the next market takes over.
    `.kstep{animation:kstep ${KALSHI_TURN_MS / 1000}s step-end infinite}@keyframes kstep{0%{opacity:1}${Math.round((60_000 / KALSHI_TURN_MS) * 100_000) / 1000}%{opacity:0}100%{opacity:0}}` +
    `.kturn{transform-box:fill-box;transform-origin:left center;animation:kturn ${KALSHI_TURN_MS / 1000}s linear infinite}@keyframes kturn{from{transform:scaleX(0)}to{transform:scaleX(1)}}` +
    colors +
    extra +
    // Without motion, the finished picture: full bars, a tape at rest, no
    // pulse, the countdown as it stood when drawn. Last, so it wins over a
    // format's own animations.
    `@media (prefers-reduced-motion: reduce){.kpulse,.kring,.kgrow,.ktape,.kstep,.kturn{animation:none}}`
  )
}

const fx = (value: number) => (Math.round(value * 10) / 10).toString()

function esc(text: string): string {
  return text.replace(/[\u0000-\u001f]/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

function cut(text: string, width: number): string {
  return text.length <= width ? text : `${text.slice(0, Math.max(1, width - 1)).trimEnd()}…`
}

// Words into at most `lines` lines of `width` characters, the last one cut
// with an ellipsis when the words run on.
// A number stays on the line of the name before it ("CRA 61", "Jan 1,
// 2029"), and a "·" ends its line rather than starts the next: each such
// pair is one word to wrap, unless together they are wider than a line.
const NUMBER = /^[−+\-<>]?[\d.,:]+([%'′°]|[A-Z]{1,3})?$/
function unitsOf(text: string, width: number): string[] {
  const units: string[] = []
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = units[units.length - 1]
    if (last !== undefined && (NUMBER.test(word) || word === "·") && !last.endsWith("·") && last.length + 1 + word.length <= width) units[units.length - 1] = `${last}\u00a0${word}`
    else units.push(word)
  }
  return units
}

function wrap(text: string, width: number, lines: number): string[] {
  return wrapUnits(unitsOf(text, width), width, lines).map(line => line.replace(/\u00a0/g, " "))
}

function wrapUnits(words: readonly string[], width: number, lines: number): string[] {
  const out: string[] = []
  let line = ""
  let index = 0
  for (; index < words.length; index++) {
    const word = words[index] ?? ""
    const next = line === "" ? word : `${line} ${word}`
    if (next.length <= width) {
      line = next
      continue
    }
    if (line !== "") out.push(line)
    if (out.length === lines) break
    line = cut(word, width)
  }
  if (out.length < lines && line !== "") {
    out.push(line)
    index = words.length
  }
  if (index < words.length && out.length > 0) out[out.length - 1] = cut(`${out[out.length - 1] ?? ""} ${words[index] ?? ""}`, width).replace(/…?$/, "…")
  return out
}

// Words into at most `lines` lines of `width` characters, cut cleanly: when
// they run on, the last line ends at a whole word with an ellipsis. Only a
// word wider than a line is cut inside.
function clip(text: string, width: number, lines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const out: string[] = []
  let line = ""
  let index = 0
  while (index < words.length && out.length < lines) {
    const word = words[index] ?? ""
    const next = line === "" ? word : `${line} ${word}`
    if (next.length <= width) {
      line = next
      index++
    } else if (line === "") {
      out.push(cut(word, width))
      index++
    } else {
      out.push(line)
      line = ""
    }
  }
  if (line !== "") out.push(line)
  if (index < words.length && out.length > 0) {
    let last = (out.pop() ?? "").replace(/…$/, "")
    while (last.length + 1 > width && last.includes(" ")) last = last.slice(0, last.lastIndexOf(" "))
    last = last.replace(/[\s·,:;–-]+$/, "")
    out.push(`${last.length + 1 > width ? last.slice(0, width - 1) : last}…`)
  }
  return out
}

function pct(p: number): string {
  if (p > 0 && p < 0.01) return "<1%"
  if (p < 1 && p > 0.99) return ">99%"
  return `${Math.round(p * 100)}%`
}

function compact(n: number): string {
  if (n >= 1e9) return `${fx(n / 1e9)}B`
  if (n >= 1e6) return `${fx(n / 1e6)}M`
  if (n >= 1e3) return `${fx(n / 1e3)}K`
  return String(Math.round(n))
}

type Pos = number | string
const at = (value: Pos) => (typeof value === "number" ? fx(value) : value)

function label(x: Pos, y: Pos, content: string, cls: string, size: number, anchor: "start" | "middle" | "end" = "start", more = ""): string {
  const a = anchor === "start" ? "" : ` text-anchor="${anchor}"`
  return `<text x="${at(x)}" y="${at(y)}" font-size="${fx(size)}" class="${cls}"${a}${more}>${esc(content)}</text>`
}

// The move under a big number, with its arrow: "+9 PTS · 24H", or "+9 PTS"
// where the gutter is too slim for the range as well.
function moveLine(change: number, range: string, y: number, width: number, size: number): string {
  const full = `${points(change)} PTS · ${range}`
  const words = size * 1.1 + full.length * size * 0.6 <= width ? full : `${points(change)} PTS`
  return arrow(size * 0.45, y - size * 0.35, change, size * 0.36) + label(size * 1.1, y, words, `${changeClass(change)} kb`, size)
}

// A small up or down triangle, or a dash for no change, centred on x, y.
function arrow(x: number, y: number, change: number, size: number): string {
  if (change > 0) return `<path class="kup" d="M${fx(x)} ${fx(y - size)}L${fx(x + size)} ${fx(y + size * 0.7)}L${fx(x - size)} ${fx(y + size * 0.7)}Z"/>`
  if (change < 0) return `<path class="kdown" d="M${fx(x)} ${fx(y + size)}L${fx(x + size)} ${fx(y - size * 0.7)}L${fx(x - size)} ${fx(y - size * 0.7)}Z"/>`
  return `<rect class="kdim" x="${fx(x - size)}" y="${fx(y - 1)}" width="${fx(size * 2)}" height="2"/>`
}

const changeClass = (change: number) => (change > 0 ? "kup" : change < 0 ? "kdown" : "kdim")
const points = (change: number) => `${change > 0 ? "+" : change < 0 ? "−" : ""}${Math.abs(change)}`
const changeOf = (outcome: KalshiOutcome) => (outcome.previous === undefined ? 0 : Math.round(outcome.price * 100) - Math.round(outcome.previous * 100))

// A column of the gutter, built for a width, and how tall it came out; `pad`
// is room kept around it, for a card drawn past its edges.
type Built = { svg: string; height: number; pad?: number }

// Room kept around a gutter's words, so nothing touches the gutter's edges.
const EDGE = 4
// A card reaches CARD past the words on every side, and the gutter keeps room
// for it, so the card stays inside the 11% and 25% lines.
const CARD = 10
const CARD_PAD = CARD + 2

// One gutter, in its three widths, each pinned to the gutter's top left corner and
// scaled to fit it whole. `top` and `bottom` narrow it, in percent of the
// window's height.
function gutter(side: "left" | "right", build: (width: number) => Built, top = SAFE.top, bottom = SAFE.bottom): string {
  const box = SAFE[side]
  return [XWIDE, WIDE, NARROW]
    .map(width => {
      const built = build(width)
      const pad = built.pad ?? EDGE
      const height = Math.max(40, Math.ceil(built.height))
      return (
        `<svg class="${width === XWIDE ? "kxwide" : width === WIDE ? "kwide" : "knarrow"}" x="${box.x}%" y="${top}%" width="${box.width}%" height="${bottom - top}%" ` +
        `viewBox="${-pad} ${-pad} ${width + pad * 2} ${height + pad * 2}" preserveAspectRatio="xMinYMin meet" overflow="visible">${built.svg}</svg>`
      )
    })
    .join("")
}

// Words wrapped to a width, each line a label, from y down a line at a time:
// the svg and the last line's baseline.
function wrapLines(words: string, y: number, chars: number, most: number, cls: string, size: number, step = 1.3): Built {
  let svg = ""
  let at = y
  wrap(words, chars, most).forEach((line, index) => {
    if (index > 0) at += size * step
    svg += label(0, at, line, cls, size)
  })
  return { svg, height: at }
}

// A name on the left and its value on the right: one line when both fit the
// width, else the value right under the name.
function pairRow(name: string, value: string, y: number, width: number, nameSize: number, valueSize: number, nameCls: string, valueCls: string): Built {
  const nameWidth = name.length * nameSize * (nameCls.includes("kcap") ? 0.72 : 0.6)
  const valueWidth = value.length * valueSize * 0.6
  const at = nameWidth + valueWidth + 8 <= width ? y : y + valueSize * 1.25
  return { svg: label(0, y, name, nameCls, nameSize) + label(width, at, value, valueCls, valueSize, "end"), height: at }
}

// A soft card behind a gutter's words, where a field may run under them.
function card(width: number, height: number): string {
  return (
    `<rect x="${-CARD}" y="${-CARD}" width="${width + CARD * 2}" height="${fx(height + CARD + 6)}" rx="10" class="kpanel" opacity=".9"/>` +
    `<rect x="${-CARD + 0.5}" y="${-CARD + 0.5}" width="${width + CARD * 2 - 1}" height="${fx(height + CARD + 5)}" rx="10" class="knone kedge"/>`
  )
}

// The opening: a whole-window ground with a faint dot grid. The closing: a soft
// band over the middle, where the chat's words sit, from the left gutter to
// `bandEnd` (the right gutter, or a field's strip where it begins further left).
function frame(mode: KalshiMode, extraStyle: string, body: string, bandEnd: number = SAFE.right.x): string {
  const bandStart = SAFE.left.x + SAFE.left.width
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" font-family="monospace"><style>${styleOf(mode, extraStyle)}</style>` +
    `<defs><pattern id="kx-dots" width="28" height="28" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.1" class="kdot"/></pattern>` +
    `<linearGradient id="kx-band" x1="0" y1="0" x2="1" y2="0"><stop offset="0" class="kstopbg" stop-opacity="0"/><stop offset=".12" class="kstopbg" stop-opacity=".5"/>` +
    `<stop offset=".88" class="kstopbg" stop-opacity=".5"/><stop offset="1" class="kstopbg" stop-opacity="0"/></linearGradient></defs>` +
    `<rect class="kbg" width="100%" height="100%"/><rect width="100%" height="100%" fill="url(#kx-dots)"/>` +
    body +
    `<rect x="${bandStart}%" y="0" width="${fx(bandEnd - bandStart)}%" height="100%" fill="url(#kx-band)"/></svg>`
  )
}

// Where a field template's strip begins, in percent of the window: the left
// edge of its field svg (`y="16%"`, src/sports/CONTRACT.md 1), which the
// runtime moves with the strip setting; the right gutter when it has none.
export function stripLeftOf(svg: string): number {
  const lefts = [...svg.matchAll(/<svg\b[^>]*>/g)].map(match => match[0]).filter(tag => /\sy="16%"/.test(tag)).map(tag => Number(/\sx="([\d.]+)%"/.exec(tag)?.[1]))
  const found = lefts.filter(Number.isFinite)
  return found.length === 0 ? SAFE.right.x : Math.min(SAFE.right.x, ...found)
}

// A league by its short name in a slim gutter: "Dominican Winter League
// (LIDOM)" is "LIDOM" there.
function leagueFor(league: string | undefined, width: number): string | undefined {
  return league === undefined || roomy(width) ? league : league.replace(/^.*\(([^)]+)\)\s*$/, "$1")
}

// The source line, the question and its subtitle, from y down; where they end.
function heading(data: KalshiData, width: number, extra?: string): Built {
  const type = typeFor(width)
  const parts = ["KALSHI", leagueFor(data.game?.league, width) ?? data.category, extra].filter((each): each is string => each !== undefined && each !== "")
  const source = wrapLines(parts.join(" · ").toUpperCase(), type.small, fitsCaps(width, type.small), 3, "kdim kcap", type.small)
  let svg = source.svg
  let y = source.height + type.title * 1.7
  const title = wrapLines(data.title, y, fits(width, type.title), roomy(width) ? 4 : 6, "kink km", type.title)
  svg += title.svg
  y = title.height
  if (data.subtitle !== undefined) {
    const subtitle = wrapLines(data.subtitle, y + type.small * 1.8, fits(width, type.small), 2, "kdim", type.small)
    svg += subtitle.svg
    y = subtitle.height
  }
  return { svg, height: y }
}

function noteLines(text: string | undefined, width: number, y: number): Built {
  if (text === undefined) return { svg: "", height: y }
  const type = typeFor(width)
  let svg = ""
  for (const line of wrap(text, fits(width, type.small), 4)) {
    y += type.small * 1.4
    svg += label(0, y, line, "kdim", type.small)
  }
  return { svg, height: y }
}

const problemText = (data: KalshiData, note?: string) => (data.problems[0] === undefined ? note : `Not loaded: ${data.problems[0]}`)

// ---------- other markets ----------

// A part of a column that gives way when the window is too wide for its
// height, and where it ends, in the column's units.
type Piece = { svg: string; bottom: number }
// A column whose lower parts give way rather than shrink: `svg` always shows,
// down to `height`, then each piece in turn while the column down to it fits
// the gutter whole at the gutter's own width. `card` puts a card behind it,
// as tall as what shows.
type Stack = { svg: string; height: number; pieces: readonly Piece[]; card?: boolean }

// One gutter whose words never shrink. Each width is a slice of a very tall
// view, so it scales by the gutter's width alone (as the other gutters do in
// the windows each width is made for), and its pieces hide, last first,
// where the window's width over its height leaves no room for them whole: a
// short wide window shows fewer rows, not smaller ones. `name` keeps its
// classes apart from another stack's. The svg, and the rules for the style.
function stack(side: "left" | "right", name: string, build: (width: number) => Stack, top = SAFE.top, bottom = SAFE.bottom): { svg: string; css: string } {
  const box = SAFE[side]
  let svg = ""
  let css = ""
  for (const width of [XWIDE, WIDE, NARROW]) {
    const built = build(width)
    const pad = built.card === true ? CARD_PAD : EDGE
    const span = width + pad * 2
    const tag = `k${name}${width === XWIDE ? "x" : width === WIDE ? "w" : "n"}`
    // a card reaches 6 below the words it is behind
    const foot = built.card === true ? 6 : 0
    // the widest window, for its height, that shows the column down to `end` whole, times 1000
    const widest = (end: number) => Math.floor(((bottom - top) * span * 1000) / (box.width * (end + foot + pad)))
    const end = built.pieces[built.pieces.length - 1]?.bottom ?? built.height
    let body =
      built.card === true
        ? `<rect x="${-CARD}" y="${-CARD}" width="${width + CARD * 2}" height="${fx(end + CARD + foot)}" rx="10" class="kpanel ${tag}c" opacity=".96"/>` +
          `<rect x="${-CARD + 0.5}" y="${-CARD + 0.5}" width="${width + CARD * 2 - 1}" height="${fx(end + CARD + foot - 1)}" rx="10" class="knone kedge ${tag}e"/>`
        : ""
    body += built.svg
    built.pieces.forEach((piece, index) => {
      body += `<g class="${tag}${index}">${piece.svg}</g>`
    })
    // The last piece's rule first: where several hold, the card takes the
    // height the last of them gives, the one that hides the most.
    for (let index = built.pieces.length - 1; index >= 0; index--) {
      const above = index === 0 ? built.height : (built.pieces[index - 1]?.bottom ?? built.height)
      const card = built.card === true ? `.${tag}c{height:${fx(above + CARD + foot)}px}.${tag}e{height:${fx(above + CARD + foot - 1)}px}` : ""
      css += `@media (min-aspect-ratio:${widest(built.pieces[index]?.bottom ?? end)}/1000){.${tag}${index}{display:none}${card}}`
    }
    svg +=
      `<svg class="${width === XWIDE ? "kxwide" : width === WIDE ? "kwide" : "knarrow"}" x="${box.x}%" y="${top}%" width="${box.width}%" height="${bottom - top}%" ` +
      `viewBox="${-pad} ${-pad} ${span} ${span * 20}" preserveAspectRatio="xMinYMin slice">${body}</svg>`
  }
  return { svg, css }
}

// Where a turn stands, from y down: "1 OF 40 · NEXT IN 3 MIN" where it fits
// on a line, else the count over the countdown; then a bar that fills until
// the next market takes over. The countdown is a line for each minute, each
// shown in its own minute of the turn (.kstep, timed by turnStyle); without
// motion the one for the moment it was drawn stays.
function turnLine(turn: KalshiTurnSlot, now: number, width: number, y: number, size: number, noun = "MARKET"): Built {
  const minutes = Math.ceil(KALSHI_TURN_MS / 60_000)
  const shown = clamp(Math.ceil((turn.endMs - now) / 60_000), 1, minutes)
  const count = `${turn.index + 1} OF ${turn.count}`
  const oneLine = `${count} · NEXT IN ${minutes} MIN`.length * size * 0.6 <= width
  let svg = ""
  let at = y
  if (!oneLine) {
    svg += label(0, at, `${noun} ${count}`.length * size * 0.6 <= width ? `${noun} ${count}` : count, "kdim", size)
    at += size * 1.35
  }
  for (let minute = minutes; minute >= 1; minute--) {
    svg += label(0, at, `${oneLine ? `${count} · ` : ""}NEXT IN ${minute} MIN`, `kink kstep kts${minute}`, size, "start", minute === shown ? "" : ` opacity="0"`)
  }
  at += size * 0.7
  const elapsed = clamp((now - turn.startMs) / KALSHI_TURN_MS, 0, 1)
  svg += `<rect x="0" y="${fx(at)}" width="${width}" height="3" rx="1.5" class="kfaint"/>`
  svg += `<rect x="0" y="${fx(at)}" width="${width}" height="3" rx="1.5" class="kacc kturn ktb" transform="scale(${Math.round(elapsed * 1000) / 1000} 1)"/>`
  return { svg, height: at + 3 }
}

// The countdown's timing for a drawing first made at `since`: each minute's
// line starts in step with the turn, and the bar where the turn stood then.
// The animations run on from there by themselves while the app keeps the
// drawing.
function turnStyle(data: KalshiData): string {
  const turn = data.turn
  if (turn === undefined) return ""
  const period = KALSHI_TURN_MS / 1000
  const elapsed = clamp(((turn.since ?? data.fetchedAt) - turn.startMs) / 1000, 0, period)
  let css = `.ktb{animation-delay:${fx(-elapsed)}s}`
  for (let minute = 1; minute <= Math.ceil(period / 60); minute++) {
    // its minute opens this many seconds into the turn
    const opens = period - minute * 60
    css += `.kts${minute}{animation-delay:${fx(-((((elapsed - opens) % period) + period) % period))}s}`
  }
  return css
}

// Whether a drawing lists other markets: it has some, or it is in a turn.
const isListed = (data: KalshiData) => (data.also?.length ?? 0) > 0 || data.turn !== undefined

// The list of other markets, from y down: its title and, in a turn, where the
// turn stands, which always show; then one piece a market, its question cut
// cleanly and its likeliest outcome's chance, which give way last first.
function alsoList(data: KalshiData, width: number, y: number): { svg: string; height: number; pieces: Piece[] } {
  const type = typeFor(width)
  let at = y + type.small
  let svg = label(0, at, "ALSO TRADING", "kdim kcap", type.small)
  if (data.turn !== undefined) {
    const line = turnLine(data.turn, data.turn.since ?? data.fetchedAt, width, at + type.small * 1.75, type.small)
    svg += line.svg
    at = line.height
  }
  const height = at
  const pieces: Piece[] = []
  at += type.small * 0.5
  for (const row of data.also ?? []) {
    let piece = `<line x1="0" x2="${width}" y1="${fx(at)}" y2="${fx(at)}" class="kgrid"/>`
    const value = row.price === undefined ? row.note : pct(row.price)
    const room = value === undefined ? 0 : value.length * type.body * 0.6 + 8
    // the chance sits on its outcome's line, else on the question's last
    const lines = clip(row.question, fits(row.lead === undefined ? width - room : width, type.small), roomy(width) ? 2 : 3)
    lines.forEach((line, index) => {
      at += type.small * (index === 0 ? 1.45 : 1.2)
      piece += label(0, at, line, "kink", type.small)
    })
    if (row.lead !== undefined) {
      at += type.small * 1.25
      piece += label(0, at, clip(row.lead, fits(width - room, type.small), 1)[0] ?? "", "kdim", type.small)
    }
    if (value !== undefined) piece += label(width, at, value, row.price === undefined ? "kdim kb" : "kacc kb", type.body, "end")
    at += type.small * 0.55
    pieces.push({ svg: piece, bottom: at })
  }
  return { svg, height, pieces }
}

// ---------- chart ----------

// The price lines run from the left gutter to the right one, under the
// gutters' words, in percent of the window.
const PLOT = { left: 11, right: 91, top: 50, bottom: 82 }

// A line's points inside the range, each at its own time: a point from before
// the start only sets the value the line starts from.
function inRange(points: readonly KalshiPoint[], start: number, end: number): KalshiPoint[] {
  let before: KalshiPoint | undefined
  const inside: KalshiPoint[] = []
  for (const point of [...points].sort((a, b) => a[0] - b[0])) {
    if (point[0] < start) before = point
    else if (point[0] <= end) inside.push(point)
  }
  const first = inside[0]
  if (before !== undefined && (first === undefined || first[0] > start)) inside.unshift([start, before[1]])
  return inside
}

function renderChart(data: KalshiData, mode: KalshiMode): string {
  const ranked = rankOutcomes(data.outcomes)
  const mainTicker = data.main ?? ranked[0]?.ticker
  const main = data.outcomes.find(outcome => outcome.ticker === mainTicker) ?? ranked[0]
  const range = data.range ?? "day"
  const end = data.fetchedAt
  const start = end - (range === "week" ? 7 : 1) * 86400000
  // The lines to draw: the history when there is one, else each outcome flat at
  // its price.
  const ranged = (data.history ?? []).map(each => ({ ticker: each.ticker, points: inRange(each.points, start, end) })).filter(each => each.points.length > 0)
  const histories: KalshiHistory[] =
    ranged.length > 0
      ? ranged
      : main === undefined
        ? []
        : [main, ...ranked.filter(each => each.ticker !== main.ticker).slice(0, 3)].map(outcome => ({ ticker: outcome.ticker, points: [[start, outcome.price], [end, outcome.price]] as const }))
  const isFlatOnly = !ranged.some(each => each.points.length > 1)

  const values = histories.flatMap(each => each.points.map(point => point[1]))
  let low = values.length > 0 ? Math.min(...values) : 0
  let high = values.length > 0 ? Math.max(...values) : 1
  const pad = Math.max(0.03, (high - low) * 0.12)
  low = Math.max(0, low - pad)
  high = Math.min(1, high + pad)
  if (high - low < 0.1) {
    const middle = clamp((high + low) / 2, 0.05, 0.95)
    low = middle - 0.05
    high = middle + 0.05
  }
  const frac = (t: number) => (clamp(t, start, end) - start) / Math.max(1, end - start)
  const yOf = (p: number) => 1000 - ((p - low) / (high - low)) * 1000
  const yPct = (p: number) => PLOT.top + ((PLOT.bottom - PLOT.top) * yOf(p)) / 1000

  // Gridlines every 5, 10 or 25 points, across the window, labelled in the
  // left gutter, or at the right gutter's edge when the other markets' card
  // sits over the plot's left end.
  const listed = isListed(data)
  const span = (high - low) * 100
  const step = span <= 20 ? 5 : span <= 50 ? 10 : 25
  let grid = ""
  for (let v = Math.ceil((low * 100) / step) * step; v <= high * 100 + 0.001; v += step) {
    const y = `${fx(yPct(v / 100))}%`
    grid += `<line x1="0" x2="100%" y1="${y}" y2="${y}" class="kgrid" stroke-width="1"/>` + label(`${listed ? SAFE.right.x : PLOT.left}%`, y, `${v}%`, "kdim", 12.5, "start", ` dx="2" dy="-5"`)
  }
  // Time: a faint line every 6 hours in a day, every day in a week; the
  // range's two ends are named in the gutters.
  const ticks = range === "week" ? [1, 2, 3, 4, 5, 6].map(d => d * 86400000) : [6, 12, 18].map(h => h * 3600000)
  for (const ago of ticks) {
    const x = `${fx(PLOT.left + (PLOT.right - PLOT.left) * frac(end - ago))}%`
    grid += `<line x1="${x}" x2="${x}" y1="${PLOT.top}%" y2="${PLOT.bottom}%" class="kgrid" stroke-width="1" stroke-dasharray="2 6"/>`
  }
  const axisY = `${PLOT.bottom + 2.6}%`
  // The range's start is under the other markets' card when there is one; the
  // heading names the range.
  if (!listed) grid += label(`${PLOT.left}%`, axisY, range === "week" ? "7 DAYS AGO" : "24 HOURS AGO", "kdim kcap", 12.5, "start", ` dx="2"`)
  grid += label(`${PLOT.right}%`, axisY, "NOW", "kdim kcap", 12.5, "end")

  // The lines, stretched to the window; strokes keep their width.
  let lines = ""
  for (let index = histories.length - 1; index >= 0; index--) {
    const history = histories[index]
    if (history === undefined) continue
    const d = history.points.map((point, i) => `${i === 0 ? "M" : "L"}${fx(frac(point[0]) * 1000)} ${fx(yOf(point[1]))}`).join("")
    if (index === 0) {
      lines += `<path d="${d}L${fx(frac(history.points[history.points.length - 1]?.[0] ?? end) * 1000)} 1000L${fx(frac(history.points[0]?.[0] ?? start) * 1000)} 1000Z" fill="url(#kx-area)"/>`
      lines += `<path d="${d}" class="knone ks0" stroke-width="2.6" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`
    } else {
      lines += `<path d="${d}" class="knone ks${index}" stroke-width="1.5" stroke-linejoin="round" stroke-opacity=".85" vector-effect="non-scaling-stroke"/>`
    }
  }
  const plot =
    `<svg x="${PLOT.left}%" y="${PLOT.top}%" width="${PLOT.right - PLOT.left}%" height="${PLOT.bottom - PLOT.top}%" viewBox="0 0 1000 1000" preserveAspectRatio="none" overflow="visible">` +
    `<defs><linearGradient id="kx-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="kstopacc" stop-opacity=".16"/><stop offset="1" class="kstopacc" stop-opacity="0"/></linearGradient></defs>${lines}</svg>`
  const lastMain = histories[0]?.points[histories[0].points.length - 1]?.[1] ?? main?.price
  const now =
    lastMain === undefined
      ? ""
      : `<circle cx="${PLOT.right}%" cy="${fx(yPct(lastMain))}%" r="4.5" class="kacc"/><circle cx="${PLOT.right}%" cy="${fx(yPct(lastMain))}%" r="4.5" class="kacc kring"/>`

  // Left: the question, then the chance on show and its move.
  const first = histories[0]?.points[0]?.[1]
  const base = main === undefined ? undefined : range === "day" ? (main.previous ?? first) : first
  const change = main === undefined || base === undefined ? 0 : Math.round(main.price * 100) - Math.round(base * 100)
  const left = (width: number): Built => {
    const type = typeFor(width)
    const head = heading(data, width, range === "week" ? "7D" : "24H")
    let svg = head.svg
    let y = head.height
    if (main !== undefined) {
      if (data.outcomes.length > 1) {
        y += type.body * 2.1
        for (const line of wrap(main.label.toUpperCase(), fitsCaps(width, type.body), 2)) {
          svg += label(0, y, line, "kink kcap km", type.body)
          y += type.body * 1.3
        }
        y -= type.body * 1.3
      }
      y += type.big * 1.02
      svg += label(0, y, pct(main.price), "kacc kb", type.big)
      y += type.mid * 1.6
      svg += moveLine(change, range === "week" ? "7D" : "24H", y, width, type.mid)
      if (main.volume24h !== undefined) {
        y += type.small * 1.8
        svg += label(0, y, `VOL 24H ${compact(main.volume24h)}`, "kdim kcap", type.small)
      }
    }
    const note = noteLines(problemText(data, isFlatOnly ? "No trades in this range yet" : undefined), width, y + 4)
    return { svg: svg + note.svg, height: note.height + 6 }
  }

  // Right: what each line is, and its chance now; for one line alone, its range.
  const right = (width: number): Built => {
    const type = typeFor(width)
    let svg = ""
    let y = type.small
    if (histories.length > 1) {
      svg += label(0, y, "ON THE CHART", "kdim kcap", type.small)
      histories.forEach((history, index) => {
        const outcome = data.outcomes.find(each => each.ticker === history.ticker)
        const value = history.points[history.points.length - 1]?.[1] ?? outcome?.price ?? 0
        y += type.mid * 2
        svg += `<line x1="0" x2="${fx(type.mid * 1.2)}" y1="${fx(y - type.mid * 0.35)}" y2="${fx(y - type.mid * 0.35)}" class="ks${index}" stroke-width="${index === 0 ? 3 : 2}" stroke-linecap="round"/>`
        svg += label(type.mid * 1.7, y, pct(value), `${index === 0 ? "kacc" : `kf${index}`} kb`, type.mid)
        for (const line of wrap(outcome?.label ?? history.ticker, fits(width, type.body), 2)) {
          y += type.body * 1.3
          svg += label(0, y, line, "kink", type.body)
        }
      })
    } else if (main !== undefined) {
      const seen = histories[0]?.points.map(point => point[1]) ?? [main.price]
      svg += label(0, y, range === "week" ? "THIS WEEK" : "TODAY", "kdim kcap", type.small)
      const rows = [
        ["HIGH", pct(Math.max(...seen))],
        ["LOW", pct(Math.min(...seen))],
        ...(main.volume24h === undefined ? [] : [["VOL 24H", compact(main.volume24h)]]),
        ...(main.closeMs === undefined ? [] : [["CLOSES", new Date(main.closeMs).toISOString().slice(0, 10)]]),
      ]
      for (const [name, value] of rows) {
        const row = pairRow(name ?? "", value ?? "", y + type.body * 1.9, width, type.small, type.body, "kdim kcap", "kink kb")
        svg += row.svg
        y = row.height
      }
    }
    return { svg, height: y + 6 }
  }
  // The words end above the plot, so none sits on its gridlines; the other
  // markets sit on a card over the plot's oldest stretch, under the question,
  // and over the range's start when the window has room for many.
  const words = gutter("left", left, SAFE.top, PLOT.top - 3) + gutter("right", right, SAFE.top, PLOT.top - 3)
  if (!listed) return frame(mode, "", grid + plot + now + words)
  const others = stack("left", "a", width => ({ ...alsoList(data, width, 0), card: true }), PLOT.top - 3, SAFE.bottom)
  return frame(mode, turnStyle(data) + others.css, grid + plot + now + words + others.svg)
}

// ---------- board ----------

function renderBoard(data: KalshiData, mode: KalshiMode, note?: string): string {
  const ranked = rankOutcomes(data.outcomes)
  const left = (width: number): Built => {
    const type = typeFor(width)
    const head = heading(data, width)
    let svg = head.svg
    let y = head.height + type.body * 1.6
    const rows = ranked.slice(0, roomy(width) ? 10 : 8)
    rows.forEach((outcome, index) => {
      const change = changeOf(outcome)
      // The move sits at the end of the label's first line, so the label
      // leaves room for it.
      const room = change !== 0 && roomy(width) ? width - (points(change).length + 1) * type.small * 0.6 : width
      const first = y + type.body * 1.5
      const name = wrapLines(outcome.label, first, fits(room, type.body), 2, index === 0 ? "kink km" : "kink", type.body, 1.2)
      svg += name.svg
      y = name.height + type.body * 0.75
      const bar = width - type.body * 3.2
      svg += `<rect x="0" y="${fx(y)}" width="${fx(bar)}" height="6" rx="3" class="knone kedge" stroke-width="1"/>`
      svg += `<rect x="0" y="${fx(y)}" width="${fx(Math.max(3, outcome.price * bar))}" height="6" rx="3" class="${index === 0 ? "kacc" : "kfaint"} kgrow kd${index}"/>`
      svg += label(width, y + 6, pct(outcome.price), index === 0 ? "kacc kb" : "kink kb", type.body, "end")
      if (change !== 0 && roomy(width)) svg += label(width, first, points(change), changeClass(change), type.small, "end")
      y += type.body * 0.6
    })
    if (ranked.length > rows.length) {
      y += type.small * 2
      svg += label(0, y, `+ ${ranked.length - rows.length} more`, "kdim", type.small)
    }
    if (rows.length === 0) {
      y += type.body * 2
      svg += label(0, y, "No outcomes to show", "kdim", type.body)
    }
    const noted = noteLines(problemText(data, note), width, y + 6)
    return { svg: svg + noted.svg, height: noted.height + 6 }
  }
  // Right: the likeliest outcome and the market's numbers, then what moved
  // most, each mover a piece that can give way.
  const likeliest = (width: number): { svg: string; height: number; pieces: Piece[] } => {
    const type = typeFor(width)
    const lead = ranked[0]
    if (lead === undefined) return { svg: "", height: 34, pieces: [] }
    let svg = label(0, type.small, "LIKELIEST", "kdim kcap", type.small)
    let y = type.small
    for (const line of wrap(lead.label, fits(width, type.mid), 3)) {
      y += type.mid * 1.45
      svg += label(0, y, line, "kink km", type.mid)
    }
    y += type.big * 1.02
    svg += label(0, y, pct(lead.price), "kacc kb", type.big)
    const change = changeOf(lead)
    y += type.mid * 1.6
    svg += moveLine(change, "24H", y, width, type.mid)
    const volume = data.outcomes.reduce((sum, outcome) => sum + (outcome.volume24h ?? 0), 0)
    const stats = [
      [ranked.length === 1 ? "OUTCOME" : "OUTCOMES", String(ranked.length)],
      ...(volume > 0 ? [["VOL 24H", compact(volume)]] : []),
      ...(lead.closeMs !== undefined ? [["CLOSES", new Date(lead.closeMs).toISOString().slice(0, 10)]] : []),
    ]
    y += type.small * 0.6
    for (const [name, value] of stats) {
      const row = pairRow(name ?? "", value ?? "", y + type.small * 1.7, width, type.small, type.small, "kdim kcap", "kink")
      svg += row.svg
      y = row.height
    }
    // What moved most in a day.
    const movers = ranked
      .map(outcome => ({ outcome, change: changeOf(outcome) }))
      .filter(each => each.change !== 0)
      .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
      .slice(0, 5)
    const height = y
    const pieces: Piece[] = []
    if (movers.length > 0) {
      y += type.small * 3.4
      let piece = label(0, y, "MOVES · 24H", "kdim kcap", type.small) + `<line x1="0" x2="${width}" y1="${fx(y + 7)}" y2="${fx(y + 7)}" class="kgrid"/>`
      y += 4
      for (const { outcome, change } of movers) {
        y += type.body * 1.75
        const name = wrapLines(outcome.label, y, fits(width - (points(change).length + 1) * type.body * 0.6, type.body), 2, "kink", type.body, 1.2)
        piece += name.svg + label(width, y, points(change), `${changeClass(change)} kb`, type.body, "end")
        y = name.height
        // room under the words, as the column keeps
        pieces.push({ svg: piece, bottom: y + 6 })
        piece = ""
      }
    }
    return { svg, height, pieces }
  }
  // The bars grow in one after another.
  const delays = ranked.slice(0, 10).map((_, index) => `.kd${index}{animation-delay:${fx(index * 0.08)}s}`).join("")
  if (!isListed(data)) {
    const right = (width: number): Built => {
      const parts = likeliest(width)
      return { svg: parts.svg + parts.pieces.map(piece => piece.svg).join(""), height: parts.pieces[parts.pieces.length - 1]?.bottom ?? parts.height + 6 }
    }
    return frame(mode, delays, gutter("left", left) + gutter("right", right))
  }
  // With other markets, they come under the numbers and the moves after
  // them, so the moves give way first.
  const right = stack("right", "b", width => {
    const parts = likeliest(width)
    const list = alsoList(data, width, parts.height + typeFor(width).small * 1.6)
    const shift = (list.pieces[list.pieces.length - 1]?.bottom ?? list.height) - parts.height
    const moves = parts.pieces.map(piece => ({ svg: `<g transform="translate(0 ${fx(shift)})">${piece.svg}</g>`, bottom: piece.bottom + shift }))
    return { svg: parts.svg + list.svg, height: list.height, pieces: [...list.pieces, ...moves] }
  })
  return frame(mode, delays + turnStyle(data) + right.css, gutter("left", left) + right.svg)
}

// ---------- ticker ----------

const TAPE_SPEED = 10

function renderTicker(data: KalshiData, mode: KalshiMode): string {
  const items = data.outcomes.filter(outcome => !outcome.isSettled).slice(0, 16)
  const shown = items.length > 0 ? items : data.outcomes.slice(0, 16)
  const oneEvent = data.event !== undefined
  const textFor = (outcome: KalshiOutcome) => (oneEvent ? outcome.label : outcome.question)

  // The tape across the window, just under the title bar and between the
  // sidebar and the side panels, so neither end runs under the app's chrome:
  // each piece of text held to a set width, so its length is known and the
  // loop closes exactly. It is scenery; the same markets stand still in the
  // gutters below.
  const charWidth = 0.6
  let unit = ""
  let x = 0
  for (const outcome of shown) {
    const change = changeOf(outcome)
    const words = cut(textFor(outcome).toUpperCase(), 52)
    const price = pct(outcome.price)
    const move = change === 0 ? "0" : points(change)
    unit += arrow(x + 7, 19, change, 4.5)
    x += 20
    unit += `<text x="${fx(x)}" y="24" font-size="13" class="kink" textLength="${fx(words.length * 13 * charWidth)}">${esc(words)}</text>`
    x += words.length * 13 * charWidth + 12
    unit += `<text x="${fx(x)}" y="24" font-size="14" class="kacc kb" textLength="${fx(price.length * 14 * charWidth)}">${esc(price)}</text>`
    x += price.length * 14 * charWidth + 8
    unit += `<text x="${fx(x)}" y="24" font-size="12" class="${changeClass(change)}" textLength="${fx(move.length * 12 * charWidth)}">${esc(move)}</text>`
    x += move.length * 12 * charWidth + 26
    unit += `<rect x="${fx(x - 14)}" y="12" width="1" height="16" class="kfaint"/>`
  }
  const unitWidth = Math.max(1, x)
  // Repeated until one pass is wider than any window, then drawn twice.
  const repeats = Math.max(1, Math.ceil(2800 / unitWidth))
  const passWidth = unitWidth * repeats
  let pass = ""
  for (let i = 0; i < repeats; i++) pass += `<g transform="translate(${fx(i * unitWidth)} 0)">${unit}</g>`
  const tape =
    shown.length === 0
      ? ""
      : `<svg x="${SAFE.left.x}%" y="${SAFE.top}%" width="${SAFE.right.x + SAFE.right.width - SAFE.left.x}%" height="36"><rect x="0" y="0" width="100%" height="36" class="kpanel" opacity=".92"/>` +
        `<line x1="0" x2="100%" y1=".5" y2=".5" class="kgrid"/><line x1="0" x2="100%" y1="35.5" y2="35.5" class="kgrid"/>` +
        `<g class="ktape">${pass}<g transform="translate(${fx(passWidth)} 0)">${pass}</g></g></svg>`
  const tapeStyle = `.ktape{animation:ktape ${fx(passWidth / TAPE_SPEED)}s linear infinite}@keyframes ktape{from{transform:translateX(0)}to{transform:translateX(-${fx(passWidth)}px)}}`

  // The markets, still, down both gutters: half on the left under the title,
  // half on the right.
  const half = Math.ceil(shown.length / 2)
  // Each market a piece, so a list in a stack can give way row by row.
  const rowPieces = (list: readonly KalshiOutcome[], width: number, top: number): Piece[] => {
    const type = typeFor(width)
    const pieces: Piece[] = []
    let y = top
    for (const outcome of list.slice(0, roomy(width) ? 8 : 6)) {
      const change = changeOf(outcome)
      let svg = ""
      for (const line of wrap(textFor(outcome), fits(width, type.body), 3)) {
        y += type.body * 1.3
        svg += label(0, y, line, "kink", type.body)
      }
      y += type.mid * 1.5
      svg += label(0, y, pct(outcome.price), "kacc kb", type.mid)
      svg += label(width, y, points(change), `${changeClass(change)} kb`, type.small, "end") + arrow(width - (points(change).length + 1) * type.small * 0.6 - 6, y - type.small * 0.35, change, type.small * 0.33)
      y += type.small
      svg += `<line x1="0" x2="${width}" y1="${fx(y)}" y2="${fx(y)}" class="kgrid"/>`
      y += type.small * 0.6
      pieces.push({ svg, bottom: y })
    }
    return pieces
  }
  const rowsOf = (list: readonly KalshiOutcome[], width: number, top: number): Built => {
    const pieces = rowPieces(list, width, top)
    return { svg: pieces.map(piece => piece.svg).join(""), height: pieces[pieces.length - 1]?.bottom ?? top }
  }
  const left = (width: number): Built => {
    const type = typeFor(width)
    const source = wrapLines(["KALSHI", data.category].filter(Boolean).join(" · ").toUpperCase(), type.small, fitsCaps(width, type.small), 2, "kdim kcap", type.small)
    let svg = source.svg
    let y = source.height
    for (const line of wrap(data.title.toUpperCase(), fitsCaps(width, type.body), 3)) {
      y += type.body * 1.45
      svg += label(0, y, line, "kink km kcap", type.body)
    }
    const rows = rowsOf(shown.slice(0, half), width, y + type.body * 0.6)
    svg += rows.svg
    y = rows.height
    if (shown.length === 0) {
      y += type.body * 2
      svg += label(0, y, "No markets to show", "kdim", type.body)
    }
    const noted = noteLines(problemText(data), width, y + 4)
    return { svg: svg + noted.svg, height: noted.height + 6 }
  }
  const right = (width: number): Built => {
    const type = typeFor(width)
    const head = wrapLines(`${shown.length} MARKET${shown.length === 1 ? "" : "S"} · 24H`, type.small, fitsCaps(width, type.small), 2, "kdim kcap", type.small)
    const rows = rowsOf(shown.slice(half), width, head.height + type.body * 1.45 + type.body * 0.6 - type.small)
    return { svg: head.svg + rows.svg, height: rows.height + 6 }
  }
  // The gutters start under the tape.
  const top = SAFE.top + 6
  if (!isListed(data)) return frame(mode, tapeStyle, tape + gutter("left", left, top) + gutter("right", right, top))
  // With other markets, they take the right gutter, and this market's rows
  // all go left, as many as the window has room for.
  const mine = stack(
    "left",
    "l",
    width => {
      const type = typeFor(width)
      const source = wrapLines(["KALSHI", data.category].filter(Boolean).join(" · ").toUpperCase(), type.small, fitsCaps(width, type.small), 2, "kdim kcap", type.small)
      let svg = source.svg
      let y = source.height
      for (const line of wrap(data.title.toUpperCase(), fitsCaps(width, type.body), 3)) {
        y += type.body * 1.45
        svg += label(0, y, line, "kink km kcap", type.body)
      }
      if (shown.length === 0) {
        y += type.body * 2
        svg += label(0, y, "No markets to show", "kdim", type.body)
      }
      const noted = noteLines(problemText(data), width, y + 4)
      return { svg: svg + noted.svg, height: noted.height, pieces: rowPieces(shown, width, noted.height + type.body * 0.6) }
    },
    top,
  )
  const others = stack("right", "r", width => alsoList(data, width, 0), top)
  return frame(mode, tapeStyle + turnStyle(data) + mine.css + others.css, tape + mine.svg + others.svg)
}

// ---------- field ----------

type Geometry = Record<string, unknown>

const pair = (value: unknown): [number, number] | undefined => {
  const list = listOf(value)
  const x = numberOf(list[0])
  const y = numberOf(list[1])
  return x === undefined || y === undefined ? undefined : [x, y]
}

// A small field, upright, for the right gutter: away defends the top end and
// home the bottom one, the live marks drawn on it. Units are the sport's own
// (feet, yards or metres).
type Small = { svg: string; width: number; height: number; pad: number }

function smallField(game: KalshiGame): Small | undefined {
  const state = game.state
  const isLive = state.phase === "live"
  const lines = (d: string, extra = "") => `<path class="knone kline" stroke-width="1.6" vector-effect="non-scaling-stroke" d="${d}"${extra}/>`
  const ball = (x: number, y: number, r: number) => `<circle cx="${fx(x)}" cy="${fx(y)}" r="${fx(r)}" class="kacc kpulse"/>`
  // An arrow of two chevrons at x, y pointing up (-1) or down (1).
  const chevrons = (x: number, y: number, dir: number, size: number) =>
    `<path class="knone kaccs" stroke-width="2.2" vector-effect="non-scaling-stroke" stroke-linecap="round" d="M${fx(x - size)} ${fx(y)}L${fx(x)} ${fx(y + dir * size)}L${fx(x + size)} ${fx(y)}M${fx(x - size)} ${fx(y + dir * size * 0.9)}L${fx(x)} ${fx(y + dir * size * 1.9)}L${fx(x + size)} ${fx(y + dir * size * 0.9)}"/>`
  if (game.sport === "basketball") {
    const w = 50
    const h = 94
    let d = `M0 0H${w}V${h}H0ZM0 ${h / 2}H${w}`
    let marks = ""
    for (const [base, dir] of [[0, 1], [h, -1]] as const) {
      const basket = base + dir * 5.25
      const corner = basket + dir * Math.sqrt(23.75 ** 2 - 22 ** 2)
      d += `M17 ${fx(base)}V${fx(base + dir * 19)}H33V${fx(base)}`
      d += `M3 ${fx(base)}V${fx(corner)}A23.75 23.75 0 0 ${dir === 1 ? 0 : 1} 47 ${fx(corner)}V${fx(base)}`
      d += `M22 ${fx(base + dir * 4)}H28`
      marks += `<circle cx="25" cy="${fx(base + dir * 19)}" r="6" class="knone kline" stroke-width="1.6" vector-effect="non-scaling-stroke"/><circle cx="25" cy="${fx(basket)}" r=".9" class="knone kline" stroke-width="1.6" vector-effect="non-scaling-stroke"/>`
    }
    let live = ""
    if (isLive && state.possession !== undefined) {
      // Away attacks the bottom basket, home the top one.
      const dir = state.possession === "away" ? 1 : -1
      const target = dir === 1 ? h - 5.25 : 5.25
      live = ball(25, target - dir * 15, 2.6) + chevrons(25, target - dir * 10, dir, 2.4)
    }
    return { svg: `<rect width="${w}" height="${h}" class="kturf"/>${lines(d)}<circle cx="25" cy="${h / 2}" r="6" class="knone kline" stroke-width="1.6" vector-effect="non-scaling-stroke"/>${marks}${live}`, width: w, height: h, pad: 2 }
  }
  if (game.sport === "football") {
    const w = 53.3
    const h = 120
    let d = `M0 0H${w}V${h}H0Z`
    for (let yard = 15; yard <= 105; yard += 5) d += `M0 ${yard}H${w}`
    let numbers = ""
    for (let yard = 20; yard <= 100; yard += 10) {
      const shown = yard <= 60 ? yard - 10 : 110 - yard
      numbers += label(7, yard + 1.6, String(shown), "kfaint", 4.6, "middle") + label(w - 7, yard + 1.6, String(shown), "kfaint", 4.6, "middle")
    }
    const zones = `<rect width="${w}" height="10" class="kf1" opacity=".12"/><rect y="110" width="${w}" height="10" class="kf0" opacity=".12"/>`
    const goals = `<path class="knone kline" stroke-width="3" vector-effect="non-scaling-stroke" d="M0 10H${w}M0 110H${w}"/>`
    let live = ""
    if (isLive && state.ball !== undefined) {
      const y = state.ball.side === "away" ? 10 + state.ball.yard : 110 - state.ball.yard
      const toward = state.possession === "home" ? -1 : 1
      live += `<path class="knone ks1" stroke-width="2.5" vector-effect="non-scaling-stroke" d="M0 ${fx(y)}H${w}"/>`
      if (state.toGo !== undefined && !state.goalToGo) live += `<path class="knone ks0" stroke-width="2.5" vector-effect="non-scaling-stroke" d="M0 ${fx(clamp(y + toward * state.toGo, 10, 110))}H${w}"/>`
      live += `<ellipse cx="${fx(w / 2)}" cy="${fx(y)}" rx="2" ry="3.4" class="kacc kpulse"/>`
    }
    return { svg: `<rect width="${w}" height="${h}" class="kturf"/>${zones}${lines(d)}${goals}${numbers}${live}`, width: w, height: h, pad: 2 }
  }
  if (game.sport === "soccer") {
    const w = 68
    const h = 105
    const cx = w / 2
    let d = `M0 0H${w}V${h}H0ZM0 ${h / 2}H${w}`
    for (const [base, dir] of [[0, 1], [h, -1]] as const) {
      d += `M${fx(cx - 20.16)} ${base}V${fx(base + dir * 16.5)}H${fx(cx + 20.16)}V${base}`
      d += `M${fx(cx - 9.16)} ${base}V${fx(base + dir * 5.5)}H${fx(cx + 9.16)}V${base}`
      d += `M${fx(cx - 7.31)} ${fx(base + dir * 16.5)}A9.15 9.15 0 0 ${dir === 1 ? 0 : 1} ${fx(cx + 7.31)} ${fx(base + dir * 16.5)}`
      d += `M${fx(cx - 3.66)} ${base}V${fx(base - dir * 2.2)}H${fx(cx + 3.66)}V${base}`
    }
    const live = isLive ? ball(cx, h / 2, 1.6) : `<circle cx="${cx}" cy="${h / 2}" r=".8" class="kfaint"/>`
    return { svg: `<rect width="${w}" height="${h}" class="kturf"/>${lines(d)}<circle cx="${cx}" cy="${h / 2}" r="9.15" class="knone kline" stroke-width="1.6" vector-effect="non-scaling-stroke"/>${live}`, width: w, height: h, pad: 3 }
  }
  if (game.sport === "hockey") {
    const w = 85
    const h = 200
    const cx = w / 2
    const inset = 28 - Math.sqrt(28 * 28 - (28 - 11) ** 2)
    let d = `M${fx(inset)} 11H${fx(w - inset)}M${fx(inset)} ${h - 11}H${fx(w - inset)}`
    let circles = `<circle cx="${cx}" cy="${h / 2}" r="15" class="knone kline" stroke-width="1.6" vector-effect="non-scaling-stroke"/>`
    for (const end of [31, h - 31]) {
      for (const dx of [-22, 22]) circles += `<circle cx="${cx + dx}" cy="${end}" r="15" class="knone kline" stroke-width="1.6" vector-effect="non-scaling-stroke"/>`
    }
    d += `M${fx(cx - 6)} 11A6 6 0 0 0 ${fx(cx + 6)} 11M${fx(cx - 6)} ${h - 11}A6 6 0 0 1 ${fx(cx + 6)} ${h - 11}`
    const blue = `<path class="knone ks1" stroke-opacity=".5" stroke-width="3" vector-effect="non-scaling-stroke" d="M0 75H${w}M0 ${h - 75}H${w}"/><path class="knone ks0" stroke-opacity=".45" stroke-width="3" vector-effect="non-scaling-stroke" d="M0 ${h / 2}H${w}"/>`
    const live = isLive ? ball(cx, h / 2, 2.4) : ""
    return {
      svg: `<rect width="${w}" height="${h}" rx="28" class="kturf"/><rect width="${w}" height="${h}" rx="28" class="knone kline" stroke-width="1.6" vector-effect="non-scaling-stroke"/>${lines(d)}${blue}${circles}${live}`,
      width: w,
      height: h,
      pad: 2,
    }
  }
  if (game.sport === "baseball") {
    // Home plate at the foot, 90 feet a side, the outfield toward the top.
    const s = 0.9
    const home: [number, number] = [100, 180]
    const run = 90 * s * Math.SQRT1_2
    const bases: [number, number][] = [[100 + run, 180 - run], [100, 180 - 2 * run], [100 - run, 180 - run]]
    const foul = 140 * Math.SQRT1_2
    const d = `M${100 - foul} ${fx(180 - foul)}L100 180L${100 + foul} ${fx(180 - foul)}Q100 ${fx(180 - foul - 150)} ${100 - foul} ${fx(180 - foul)}ZM100 180L${fx(bases[0]?.[0] ?? 0)} ${fx(bases[0]?.[1] ?? 0)}L${fx(bases[1]?.[0] ?? 0)} ${fx(bases[1]?.[1] ?? 0)}L${fx(bases[2]?.[0] ?? 0)} ${fx(bases[2]?.[1] ?? 0)}Z`
    let marks = `<circle cx="100" cy="${fx(180 - 60.5 * s)}" r="5" class="knone kline" stroke-width="1.6" vector-effect="non-scaling-stroke"/>`
    bases.forEach(([x, y], i) => {
      const taken = isLive && state.bases?.[i] === true
      marks += `<path class="${taken ? "kacc kpulse" : "kfaint"}" d="M${fx(x)} ${fx(y - (taken ? 9 : 5))}L${fx(x + (taken ? 9 : 5))} ${fx(y)}L${fx(x)} ${fx(y + (taken ? 9 : 5))}L${fx(x - (taken ? 9 : 5))} ${fx(y)}Z"/>`
    })
    marks += `<path class="kfaint" d="M${home[0] - 5} ${home[1] - 5}H${home[0] + 5}V${home[1]}L${home[0]} ${home[1] + 5}L${home[0] - 5} ${home[1]}Z"/>`
    // The outs, as three dots beside home.
    if (isLive && state.outs !== undefined) {
      for (let i = 0; i < 3; i++) marks += `<circle cx="${130 + i * 12}" cy="182" r="4" class="${i < state.outs ? "kacc" : "knone kedge"}" stroke-width="1.5"/>`
    }
    return { svg: `<path class="kturf" d="${d}"/>${lines(d)}${marks}`, width: 200, height: 190, pad: 4 }
  }
  return undefined
}

// The live marks on a field template from the sports scenes, placed by its
// geometry; the template keeps its own sideways layout, away at the left.
function markersOf(game: KalshiGame, geometry: Geometry): string {
  const state = game.state
  if (state.phase !== "live") return ""
  if (game.sport === "football") {
    const goals = listOf(geometry.goalLines).map(numberOf)
    const top = numberOf(geometry.top)
    const bottom = numberOf(geometry.bottom)
    const left = goals[0]
    const right = goals[1]
    if (left === undefined || right === undefined || top === undefined || bottom === undefined || state.ball === undefined) return ""
    const yard = (right - left) / 100
    const x = state.ball.side === "away" ? left + state.ball.yard * yard : right - state.ball.yard * yard
    const toward = state.possession === "home" ? -1 : 1
    let out = `<path class="knone ks1" stroke-width="4" d="M${fx(x)} ${fx(top)}V${fx(bottom)}"/>`
    if (state.toGo !== undefined && !state.goalToGo) out += `<path class="knone ks0" stroke-width="4" d="M${fx(clamp(x + toward * state.toGo * yard, left, right))} ${fx(top)}V${fx(bottom)}"/>`
    return out + `<ellipse cx="${fx(x)}" cy="${fx((top + bottom) / 2)}" rx="15" ry="9" class="kacc kpulse"/>`
  }
  if (game.sport === "basketball" && state.possession !== undefined) {
    const baskets = listOf(geometry.baskets).map(pair)
    const target = state.possession === "away" ? baskets[1] : baskets[0]
    if (target === undefined) return ""
    const toward = state.possession === "away" ? 1 : -1
    return `<circle cx="${fx(target[0] - toward * 150)}" cy="${fx(target[1])}" r="11" class="kacc kpulse"/>`
  }
  if (game.sport === "baseball" && state.bases !== undefined) {
    const bases = listOf(geometry.bases).map(pair)
    return state.bases
      .map((taken, i) => {
        const spot = bases[i + 1]
        return taken && spot !== undefined ? `<path class="kacc kpulse" d="M${fx(spot[0])} ${fx(spot[1] - 15)}L${fx(spot[0] + 15)} ${fx(spot[1])}L${fx(spot[0])} ${fx(spot[1] + 15)}L${fx(spot[0] - 15)} ${fx(spot[1])}Z"/>` : ""
      })
      .join("")
  }
  return ""
}

// Where the field's camera looks during a live game: the line of scrimmage, the
// basket or goal being attacked, the mound. Before kickoff or tip-off, after the
// final whistle, or with nobody in possession it looks at the middle, so both
// ends are as far into view as the camera's zoom allows: a bare field's own
// framing may rest on one end. Undefined keeps the scene's own framing.
function focusOf(game: KalshiGame, geometry: Geometry): [number, number] | undefined {
  const state = game.state
  const isLive = state.phase === "live"
  if (game.sport === "football") {
    const goals = listOf(geometry.goalLines).map(numberOf)
    const top = numberOf(geometry.top)
    const bottom = numberOf(geometry.bottom)
    const left = goals[0]
    const right = goals[1]
    if (left === undefined || right === undefined || top === undefined || bottom === undefined) return undefined
    if (!isLive || state.ball === undefined) return [(left + right) / 2, (top + bottom) / 2]
    const yard = (right - left) / 100
    return [state.ball.side === "away" ? left + state.ball.yard * yard : right - state.ball.yard * yard, (top + bottom) / 2]
  }
  if (game.sport === "baseball") return pair(geometry.mound)
  // away attacks the right end of the template, home the left
  const ends = listOf(game.sport === "basketball" ? geometry.baskets : geometry.goals).map(pair)
  const left = ends[0]
  const right = ends[1]
  if (left === undefined || right === undefined) return undefined
  if (!isLive || state.possession === undefined) return [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2]
  return state.possession === "away" ? right : left
}

// The sports scenes draw their field inside <g id="camera" transform="...">
// and say in geometry.camera where the view's centre is and how far a focus
// may go before the view would leave the field.
function aimCamera(svg: string, game: KalshiGame, geometry: Geometry): string {
  const camera = objOf(geometry.camera)
  const center = pair(camera.center)
  const min = pair(camera.min)
  const max = pair(camera.max)
  const focus = focusOf(game, geometry)
  if (center === undefined || min === undefined || max === undefined || focus === undefined) return svg
  const x = clamp(focus[0], min[0], max[0])
  const y = clamp(focus[1], min[1], max[1])
  return svg.replace(/<g id="camera" transform="[^"]*"/, `<g id="camera" transform="translate(${fx(center[0] - x)} ${fx(center[1] - y)})"`)
}

// Removes one element by its opening tag and everything to its matching close.
function removeElement(svg: string, opening: RegExp, tag: string): string {
  const found = opening.exec(svg)
  if (found === null) return svg
  const pattern = new RegExp(`<${tag}\\b|</${tag}>`, "g")
  pattern.lastIndex = found.index + found[0].length
  let depth = 1
  let match: RegExpExecArray | null
  while ((match = pattern.exec(svg)) !== null) {
    depth += match[0].startsWith("</") ? -1 : 1
    if (depth === 0) return svg.slice(0, found.index) + svg.slice(match.index + match[0].length)
  }
  return svg
}

// A template as scenery across the window, with the live marks at its
// <!--live--> mark. Its scoreboard group goes: the score is in the left gutter,
// where the sidebar cannot cover it.
function templateLayer(template: KalshiFieldTemplate, game: KalshiGame): string {
  const root = /<svg\b([^>]*)>/.exec(template.svg)
  const close = template.svg.lastIndexOf("</svg>")
  if (root === null || close < 0) return ""
  const attributes = root[1] ?? ""
  // A template with no viewBox lays itself out by window percentages (nested
  // svgs for the field and its board), so it keeps the window's own units.
  const viewBox = /viewBox="([^"]+)"/.exec(attributes)?.[1]
  const fit = /preserveAspectRatio="([^"]+)"/.exec(attributes)?.[1] ?? "xMidYMid meet"
  let inner = removeElement(template.svg.slice(root.index + root[0].length, close), /<g\b[^>]*\bid="scoreboard"[^>]*>/, "g")
  const markers = markersOf(game, template.geometry)
  inner = inner.includes("<!--live-->") ? inner.replace("<!--live-->", markers) : inner + markers
  inner = aimCamera(inner, game, template.geometry)
  if (viewBox === undefined) return `<svg x="0" y="0" width="100%" height="100%" overflow="visible">${inner}</svg>`
  return `<svg x="0" y="0" width="100%" height="100%" viewBox="${esc(viewBox)}" preserveAspectRatio="${esc(fit)}">${inner}</svg>`
}

function statusOf(game: KalshiGame, now: number): string {
  const state = game.state
  if (state.phase === "final") return state.period !== undefined && /OT|SO|ET|PEN/.test(state.period) ? `FINAL · ${state.period}` : "FINAL"
  if (state.phase === "live") {
    if (state.clock !== undefined && /^0?0:00$/.test(state.clock) && state.period !== undefined) return `END ${state.period}`
    return [state.period, state.clock].filter(Boolean).join(" · ") || "LIVE"
  }
  if (game.startMs === undefined) return "NOT STARTED"
  const minutes = Math.round((game.startMs - now) / 60000)
  if (minutes <= 0) return "STARTING"
  return minutes < 60 ? `STARTS IN ${minutes}M` : `STARTS IN ${Math.floor(minutes / 60)}H ${String(minutes % 60).padStart(2, "0")}M`
}

function codeFor(game: KalshiGame, which: "home" | "away"): string {
  return game[which].code ?? (which === "home" ? "HOME" : "AWAY")
}

// What the field adds in words: the down and distance, the count, the
// possession, the goals.
function detailsOf(game: KalshiGame): string[] {
  const state = game.state
  const out: string[] = []
  if (state.phase === "live") {
    if (game.sport === "football" && state.down !== undefined) {
      const spot = state.ball === undefined ? "" : ` · ${codeFor(game, state.ball.side)} ${state.ball.yard}`
      out.push(`${ordinal(state.down)} & ${state.goalToGo ? "GOAL" : (state.toGo ?? "?")}${spot}`)
    }
    if (game.sport === "baseball" && (state.balls !== undefined || state.outs !== undefined)) out.push(`${state.balls ?? 0}-${state.strikes ?? 0} · ${state.outs ?? 0} OUT`)
    if (state.possession !== undefined && game.sport !== "football") out.push(`${codeFor(game, state.possession)} BALL`)
    if (game.sport === "football" && state.possession !== undefined) out.push(`${codeFor(game, state.possession)} BALL`)
  }
  if (state.share !== undefined) out.push(`POSSESSION ${codeFor(game, "away")} ${Math.round(state.share.away)} · ${codeFor(game, "home")} ${Math.round(state.share.home)}`)
  for (const which of ["away", "home"] as const) {
    for (const goal of state.scorers?.[which] ?? []) out.push(`${codeFor(game, which)} ${goal}`)
  }
  return out
}

function renderField(data: KalshiData, mode: KalshiMode, template: KalshiFieldTemplate | undefined): string {
  const game = data.game
  if (game === undefined) return renderBoard(data, mode, "Not a game, so its outcomes are shown instead")
  const state = game.state

  // Left: the scoreboard, away over home.
  const left = (width: number): Built => {
    const type = typeFor(width)
    const source = wrapLines(["KALSHI", leagueFor(game.league, width)].filter(Boolean).join(" · ").toUpperCase(), type.small, fitsCaps(width, type.small), 3, "kdim kcap", type.small)
    let svg = source.svg
    const status = wrapLines(statusOf(game, data.fetchedAt), source.height + type.mid * 1.9, fits(width, type.mid), 2, state.phase === "live" ? "kacc kb" : "kink kb", type.mid, 1.2)
    svg += status.svg
    let y = status.height
    // In a turn through games, which one this is and when the next comes.
    if (data.turn !== undefined) {
      const turn = turnLine(data.turn, data.turn.since ?? data.fetchedAt, width, y + type.small * 1.9, type.small, "GAME")
      svg += turn.svg
      y = turn.height
    }
    for (const which of ["away", "home"] as const) {
      const side = game[which]
      const colorIndex = which === "away" ? 1 : 0
      y += type.small * 2.8
      svg += label(0, y, which === "away" ? "AWAY" : "HOME", "kdim kcap", type.small)
      if (state.possession === which && state.phase === "live") svg += `<circle cx="${fx(type.small * 5.2)}" cy="${fx(y - type.small * 0.36)}" r="${fx(type.small * 0.34)}" class="kacc kpulse"/>`
      for (const line of wrap(side.name, fits(width, type.title), 3)) {
        y += type.title * 1.3
        svg += label(0, y, line, "kink kb", type.title)
      }
      const score = state[which]
      const outcome = side.outcome
      y += type.big * 0.98
      // A final score is drawn in the winner's own color, as its bar is.
      if (score !== undefined) svg += label(0, y, String(score), state.phase === "final" && state.winner === which ? `kf${colorIndex} kb` : "kink kb", type.big)
      else if (outcome !== undefined) svg += label(0, y, pct(outcome.price), `kf${colorIndex} kb`, type.big)
      if (outcome !== undefined) {
        const bar = width - type.body * 3.3
        y += type.body * 0.9
        svg += `<rect x="0" y="${fx(y)}" width="${fx(bar)}" height="7" rx="3.5" class="knone kedge" stroke-width="1"/>`
        if (outcome.price >= 0.005) svg += `<rect x="0" y="${fx(y)}" width="${fx(Math.max(7, outcome.price * bar))}" height="7" rx="3.5" class="kf${colorIndex}"/>`
        svg += label(width, y + 7, pct(outcome.price), `kf${colorIndex} kb`, type.body, "end")
        y += 7
      }
    }
    if (game.tie !== undefined) {
      const bar = width - type.body * 3.3
      y += type.small * 2.4
      svg += label(0, y, "DRAW", "kdim kcap", type.small)
      y += type.small * 0.7
      svg += `<rect x="0" y="${fx(y)}" width="${fx(bar)}" height="5" rx="2.5" class="knone kedge" stroke-width="1"/>`
      if (game.tie.price >= 0.005) svg += `<rect x="0" y="${fx(y)}" width="${fx(Math.max(5, game.tie.price * bar))}" height="5" rx="2.5" class="kfaint"/>`
      svg += label(width, y + 5, pct(game.tie.price), "kdim kb", type.body, "end")
      y += 5
    }
    if (state.lastPlay !== undefined && state.phase === "live") {
      y += type.small * 0.6
      for (const line of wrap(state.lastPlay, fits(width, type.small), 2)) {
        y += type.small * 1.4
        svg += label(0, y, line, "kdim", type.small)
      }
    }
    const noted = noteLines(problemText(data), width, y + 4)
    y = noted.height + 4
    return { svg: card(width, y) + svg + noted.svg, height: y, pad: CARD_PAD }
  }

  // Right: the game on a small field, then what it adds in words. With a
  // sport's own field drawn in the right gutter, the words go under the
  // scoreboard on the left instead, and the small field is left out.
  const right = (width: number, withField = true): Built => {
    const type = typeFor(width)
    let svg = ""
    let y = type.small
    for (const line of wrap(game.title.toUpperCase(), fitsCaps(width, type.small), roomy(width) ? 3 : 4)) {
      svg += label(0, y, line, "kdim kcap", type.small)
      y += type.small * 1.4
    }
    const small = withField ? smallField(game) : undefined
    if (small !== undefined) {
      const tag = type.small * 1.5
      const box = { width, height: Math.min(width * 1.6, width === XWIDE ? 330 : width === WIDE ? 280 : 220) }
      const scale = Math.min(box.width / (small.width + small.pad * 2), (box.height - tag * 2) / (small.height + small.pad * 2))
      const drawnWidth = (small.width + small.pad * 2) * scale
      const drawnHeight = (small.height + small.pad * 2) * scale
      y += tag * 0.4
      svg += label(width / 2, y + tag * 0.6, codeFor(game, "away"), "kf1 kb", type.small, "middle")
      svg +=
        `<svg x="${fx((width - drawnWidth) / 2)}" y="${fx(y + tag)}" width="${fx(drawnWidth)}" height="${fx(drawnHeight)}" ` +
        `viewBox="${fx(-small.pad)} ${fx(-small.pad)} ${fx(small.width + small.pad * 2)} ${fx(small.height + small.pad * 2)}">${small.svg}</svg>`
      y += tag + drawnHeight + tag * 0.9
      svg += label(width / 2, y, codeFor(game, "home"), "kf0 kb", type.small, "middle")
    }
    // Each detail whole, wrapped where the gutter is slim.
    for (const line of detailsOf(game).slice(0, 7)) {
      const detail = wrapLines(line, y + type.body * 1.5, fits(width, type.body), 3, "kink", type.body, 1.2)
      svg += detail.svg
      y = detail.height
    }
    const away = game.away.outcome
    const home = game.home.outcome
    if (state.phase !== "final" && (away?.previous !== undefined || home?.previous !== undefined)) {
      y += type.small * 2.2
      svg += label(0, y, "A DAY AGO", "kdim kcap", type.small)
      y += type.body * 1.4
      const then = [away?.previous === undefined ? "" : `${codeFor(game, "away")} ${pct(away.previous)}`, home?.previous === undefined ? "" : `${codeFor(game, "home")} ${pct(home.previous)}`].filter(Boolean).join(" · ")
      const before = wrapLines(then, y, fits(width, type.body), 3, "kink", type.body, 1.2)
      svg += before.svg
      y = before.height
    }
    y += 6
    return { svg: card(width, y) + svg, height: y, pad: CARD_PAD }
  }
  if (template === undefined) return frame(mode, turnStyle(data), gutter("left", left) + gutter("right", right))
  const both = (width: number): Built => {
    const top = left(width)
    const gap = CARD * 2 + typeFor(width).small * 0.6
    const words = right(width, false)
    return { svg: top.svg + `<g transform="translate(0 ${fx(top.height + gap)})">${words.svg}</g>`, height: top.height + gap + words.height, pad: CARD_PAD }
  }
  // A field with one look of its own (a night game, a dark pitch) keeps it
  // whatever the app shows, so the words and cards take that look too.
  // The middle band stops where the field's strip begins, so a wider strip
  // is not washed over.
  return frame(templateLook(template) ?? mode, turnStyle(data), templateLayer(template, game) + gutter("left", both), stripLeftOf(template.svg))
}

// The one look a template is drawn in: its own `scheme`, else read from its
// ground, the first fill that covers the window. A template that answers
// prefers-color-scheme has both, and follows the app.
export function templateLook(template: KalshiFieldTemplate): "light" | "dark" | undefined {
  if (template.scheme !== undefined) return template.scheme
  if (template.svg.includes("prefers-color-scheme")) return undefined
  for (const match of template.svg.matchAll(/<rect\b[^>]*>/g)) {
    const tag = match[0]
    const width = /\swidth="([\d.]+)(%?)"/.exec(tag)
    const covers = width !== null && (width[2] === "%" ? Number(width[1]) >= 100 : Number(width[1]) >= 5000)
    const fill = /\sfill="#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})"/.exec(tag)?.[1]
    if (!covers || fill === undefined) continue
    const hex = fill.length === 3 ? [...fill].map(digit => digit + digit).join("") : fill
    const linear = (at: number) => {
      const value = parseInt(hex.slice(at, at + 2), 16) / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    }
    const luminance = 0.2126 * linear(0) + 0.7152 * linear(2) + 0.0722 * linear(4)
    return luminance < 0.12 ? "dark" : luminance > 0.3 ? "light" : undefined
  }
  return undefined
}

// One whole SVG for the backdrop. mode "system" follows the app's light and
// dark through prefers-color-scheme; "light" and "dark" hold one. A field
// template from the sports scenes, when given, runs across the window as
// scenery with the live marks at its <!--live--> mark; the score and a small
// field with the marks always sit in the gutters.
export function renderKalshi(data: KalshiData, format: KalshiFormat, mode: KalshiMode, template?: KalshiFieldTemplate): string {
  if (format === "field") return renderField(data, mode, template)
  if (format === "board") return renderBoard(data, mode)
  if (format === "ticker") return renderTicker(data, mode)
  return renderChart(data, mode)
}
