import type { ClientKeyEvent, ClientModule, ClientPointerEvent, ClientSurface, JsonValue, RenderElement } from "claude-code"

// ---------- A fresh seed ----------

// A seed for a game nobody asked to repeat: the system's random bytes, the
// clock, Math.random and a count, mixed, so a runtime whose Math.random
// repeats still deals a new game. Every game module carries this same copy,
// since a surface module imports nothing (tests/play-seeds.test.ts checks
// that they match).
let freshCount = 0
export function freshSeed(): number {
  const bytes = new Uint32Array(1)
  try {
    crypto.getRandomValues(bytes)
  } catch {
    // no system randomness here: the clock, Math.random and the count still differ
  }
  freshCount = (freshCount + 1) | 0
  let mixed = (bytes[0] ?? 0) ^ Math.imul(Date.now() | 0, 0x9e3779b1) ^ ((Math.random() * 2 ** 32) | 0) ^ Math.imul(freshCount, 0x85ebca6b)
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x85ebca6b)
  mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35)
  return ((mixed ^ (mixed >>> 16)) >>> 0) % 2 ** 31
}

// The sports backdrops made playable, each drawn from above as its backdrop
// is (the same turf, court and park colours, the same jerseys) in half-cell
// "▀" pixels. Each sport is a whole game against the computer first, "Play a
// game" on the menu that m opens; the menu's other row is the sport's drill.
//
// The games (each written out where it starts below):
//
// - football: eight a side, downs and distance, three-minute quarters. Call
//   a play and run it (the arrows steer the runner; a receiver's number, a
//   click or space throws), punt or kick on fourth down, try after a score;
//   on defense, call the coverage and the blitz and play the safety.
// - soccer: six a side, two halves of two minutes. The person plays the man
//   nearest the ball: arrows run, space passes or tackles, s shoots.
// - basketball: three on three at one basket, a fourteen-second shot clock.
//   Arrows move, space jumps and shoots on the drill's meter, d drives, a
//   passes; on defense the nearest defender is the person's.
// - baseball: three innings. Bat on the drill's timing and send the runners;
//   then pitch, choosing the pitch and a spot in or out of the zone.
//
// The drills:
//
// - football: field goals. Aim against the wind with the arrows, and stop the
//   power meter with space; every kick made moves the ball back four yards.
// - soccer: a penalty shootout. Pick a corner, stop the meter, and the keeper
//   guesses; then keep goal against the other side, diving with the arrows.
// - basketball: five spots round the arc, three balls each, the last one
//   worth two. Space starts the jump; space again at the top lets it go.
// - baseball: a home-run derby. Pitches come at three speeds and three
//   locations; space swings, and ten swings that are not home runs end it.
//
// Each side wears the backdrop's own jersey colours, `props.teams` when the
// Play button hands them over. The clock runs only while something moves or
// a meter runs; a game waiting for the person has none.

type Sport = "football" | "soccer" | "basketball" | "baseball"
const SPORTS: readonly Sport[] = ["football", "soccer", "basketball", "baseball"]

const MIN_COLUMNS = 24
const MIN_ROWS = 10
const MAX_COLUMNS = 120
const MAX_ROWS = 40
const TICK = 33

type P2 = [number, number]
type Kit = [string, string]
export type Teams = { home: Kit; away: Kit; labels: [string, string] }

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const ease = (share: number) => share * share * (3 - 2 * share)

function random(s: { seed: number }): () => number {
  return () => {
    let t = (s.seed = (s.seed + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// A needle that rises from 0 to 1 in `period` ms and falls back, over and over.
export const swingAt = (start: number, t: number, period: number) => {
  const u = (Math.max(0, t - start) / period) % 2
  return u <= 1 ? u : 2 - u
}

// The backdrops' own colours for each side, from src/themes/<sport>.ts.
export const DEFAULT_TEAMS: Readonly<Record<Sport, Teams>> = {
  football: { home: ["#3f7fe0", "#f4f6f8"], away: ["#e2553f", "#ffe8c2"], labels: ["HOM", "AWY"] },
  soccer: { home: ["#d8463b", "#f3ece0"], away: ["#3a80e2", "#e2eaf6"], labels: ["RED", "BLU"] },
  basketball: { home: ["#f6f3ec", "#c23b2a"], away: ["#1b2d5c", "#9fc2ea"], labels: ["HOM", "AWY"] },
  baseball: { home: ["#2257c9", "#f2b632"], away: ["#c8323a", "#1b2a4a"], labels: ["HOM", "AWY"] },
}

const isHex = (value: unknown): value is string => typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value)
const kitOf = (value: unknown, fallback: Kit): Kit => (Array.isArray(value) && isHex(value[0]) && isHex(value[1]) ? [value[0].toLowerCase(), value[1].toLowerCase()] : fallback)
const labelOf = (value: unknown, fallback: string) => (typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, 4).toUpperCase() : fallback)

export function teamsOf(value: unknown, sport: Sport): Teams {
  const fallback = DEFAULT_TEAMS[sport]
  if (value === null || typeof value !== "object" || Array.isArray(value)) return fallback
  const v = value as { home?: unknown; away?: unknown; labels?: unknown }
  const labels = Array.isArray(v.labels) ? v.labels : []
  return { home: kitOf(v.home, fallback.home), away: kitOf(v.away, fallback.away), labels: [labelOf(labels[0], fallback.labels[0]), labelOf(labels[1], fallback.labels[1])] }
}

// ---------- Football: field goals ----------

// Yards: half the spread of the uprights, the crossbar's height, how far each
// mph of crosswind carries the ball per yard it flies.
export const POSTS = 3.08
export const BAR = 3.33
const WIND_DRIFT = 0.006
export const KICK_SWING = 1100
const FIRST_KICK = 27
const KICK_STEP = 4
const LONGEST = 63
const KICK_MISSES = 3

export type Kick = { good: boolean; reason: string; range: number; side: number; height: number }

// How far a kick carries at a power from 0 to 1: a mis-hit still goes 22.
export const kickRange = (power: number) => 22 + 48 * clamp(power, 0, 1)
export const windDrift = (wind: number, distance: number) => wind * WIND_DRIFT * distance
// The ball's height, in yards, `along` yards into a kick that carries `range`:
// a forty-degree launch, whose peak is a fifth of its range.
const kickHeight = (along: number, range: number) => (along >= range ? 0 : 4 * range * 0.21 * (along / range) * (1 - along / range))

// A kick from `distance` yards: it is good if it is over the bar when it
// reaches the posts and between the uprights, aim plus what the wind did.
export function kick(distance: number, power: number, aim: number, wind: number): Kick {
  const range = kickRange(power)
  const side = aim + windDrift(wind, distance)
  const height = kickHeight(distance, range)
  if (height < BAR) return { good: false, reason: "short", range, side, height }
  if (side < -POSTS) return { good: false, reason: "wide left", range, side, height }
  if (side > POSTS) return { good: false, reason: "wide right", range, side, height }
  return { good: true, reason: "good", range, side, height }
}

// The least power that clears the bar from `distance`, for the meter's mark.
function powerToClear(distance: number): number {
  for (let p = 0; p <= 1; p += 0.01) if (kickHeight(distance, kickRange(p)) >= BAR) return p
  return 1
}

type Football = {
  phase: "aim" | "meter" | "flight" | "result" | "over"
  distance: number
  wind: number
  aim: number
  meter: number
  at: number
  kick: Kick | null
  power: number
  made: number
  misses: number
  longest: number
}

function newFootball(rnd: () => number): Football {
  return { phase: "aim", distance: FIRST_KICK, wind: Math.round((rnd() - 0.5) * 12), aim: 0, meter: 0, at: 0, kick: null, power: 0, made: 0, misses: 0, longest: 0 }
}

const FLIGHT = (distance: number) => 1200 + distance * 9
const RESULT_HOLD = 1300

function footballPress(s: State, f: Football): boolean {
  if (f.phase === "aim") {
    f.phase = "meter"
    f.meter = s.t
    return true
  }
  if (f.phase === "meter") {
    f.power = swingAt(f.meter, s.t, KICK_SWING)
    f.kick = kick(f.distance, f.power, f.aim, f.wind)
    f.phase = "flight"
    f.at = s.t
    return true
  }
  return false
}

function footballTick(s: State, f: Football, rnd: () => number): boolean {
  if (f.phase === "meter") return true
  if (f.phase === "flight" && s.t - f.at >= FLIGHT(f.distance)) {
    f.phase = "result"
    f.at = s.t
    if (f.kick?.good) {
      f.made++
      f.longest = Math.max(f.longest, f.distance)
      s.best.football = Math.max(s.best.football, f.made)
    } else f.misses++
    return true
  }
  if (f.phase === "result" && s.t - f.at >= RESULT_HOLD) {
    if (f.misses >= KICK_MISSES) {
      f.phase = "over"
      return true
    }
    if (f.kick?.good) f.distance = Math.min(LONGEST, f.distance + KICK_STEP)
    f.wind = Math.round((rnd() - 0.5) * 2 * Math.min(16, 4 + f.made * 2))
    f.aim = 0
    f.kick = null
    f.phase = "aim"
    return true
  }
  return f.phase === "flight"
}

function footballKey(s: State, f: Football, key: string): boolean {
  if (isPress(key)) return footballPress(s, f)
  if (f.phase !== "aim") return false
  const step = key === "left" || key === "a" ? -0.5 : key === "right" || key === "d" ? 0.5 : 0
  if (step === 0) return false
  f.aim = clamp(f.aim + step, -14, 14)
  return true
}

// ---------- Soccer: a penalty shootout ----------

// The goal, in metres: half its width; a kick's target is a column (left,
// middle, right) and a row (low, high).
const GOAL = 3.66
export const SHOT_SWING = 1000
const ROUNDS = 5

export type Zone = "weak" | "good" | "perfect" | "over"
export const zoneOf = (power: number): Zone => (power < 0.45 ? "weak" : power < 0.8 ? "good" : power < 0.93 ? "perfect" : "over")
export type Penalty = "goal" | "saved" | "over" | "wide"

// A penalty: hit too hard it goes over (high) or wide (low); too soft the
// keeper gathers it wherever it goes; otherwise it is a goal unless the
// keeper went the right way, and a perfect strike into a top corner beats
// even a keeper who did.
export function penalty(column: number, row: number, power: number, keeper: number): Penalty {
  const zone = zoneOf(power)
  if (zone === "over") return row === 1 ? "over" : "wide"
  if (zone === "weak") return "saved"
  if (keeper !== column) return "goal"
  if (zone === "perfect" && row === 1 && column !== 0) return "goal"
  return "saved"
}

type Soccer = {
  phase: "aim" | "meter" | "shot" | "runup" | "result" | "over"
  // Who kicks: 0 the person's side, 1 the other.
  side: number
  kicks: [Penalty[], Penalty[]]
  column: number
  row: number
  meter: number
  power: number
  // The other side's keeper's guess at the person's kick.
  keeper: number
  // Where the person's keeper dived (-9 not yet) and when.
  dive: number
  diveAt: number
  // The corner the person last picked, kept for their next kick.
  pick: P2
  at: number
  strikeAt: number
  outcome: Penalty | null
  winner: number
  won: number
}

function newSoccer(won: number): Soccer {
  return { phase: "aim", side: 0, kicks: [[], []], column: -1, row: 1, meter: 0, power: 0, keeper: 0, dive: -9, diveAt: -1, pick: [-1, 1], at: 0, strikeAt: 0, outcome: null, winner: -1, won }
}

const goals = (list: readonly Penalty[]) => list.filter(each => each === "goal").length

// Whether the shootout is settled: one side ahead by more than the other can
// still score in its five, or ahead after an equal number past five.
export function shootoutWinner(kicks: readonly [readonly Penalty[], readonly Penalty[]]): number {
  const [a, b] = kicks
  const ga = goals(a)
  const gb = goals(b)
  if (a.length <= ROUNDS && b.length <= ROUNDS) {
    const leftA = ROUNDS - a.length
    const leftB = ROUNDS - b.length
    if (ga > gb + leftB) return 0
    if (gb > ga + leftA) return 1
    return -1
  }
  if (a.length === b.length && ga !== gb) return ga > gb ? 0 : 1
  return -1
}

const KICK_RUN = 320
const RUNUP = 1000
const BALL_TIME = (zone: Zone) => (zone === "weak" ? 760 : 460)

function soccerPress(s: State, g: Soccer, rnd: () => number): boolean {
  if (g.phase === "aim" && g.side === 0) {
    g.phase = "meter"
    g.meter = s.t
    return true
  }
  if (g.phase === "meter") {
    g.power = swingAt(g.meter, s.t, SHOT_SWING)
    g.pick = [g.column, g.row]
    const guess = rnd()
    g.keeper = guess < 0.4 ? -1 : guess < 0.6 ? 0 : 1
    g.outcome = penalty(g.column, g.row, g.power, g.keeper)
    g.phase = "shot"
    g.at = s.t
    g.strikeAt = s.t + KICK_RUN
    return true
  }
  if (g.phase === "runup" && g.dive === -9) return soccerDive(s, g, 0, rnd)
  return false
}

// The person's keeper goes; diving before the strike lets the kicker read it
// and, half the time, go the other way.
function soccerDive(s: State, g: Soccer, column: number, rnd: () => number): boolean {
  if (g.phase !== "runup" || g.dive !== -9) return false
  g.dive = column
  g.diveAt = s.t
  if (s.t < g.strikeAt && column === g.column && rnd() < 0.5) {
    const others = [-1, 0, 1].filter(each => each !== column)
    g.column = others[Math.floor(rnd() * others.length)] ?? 0
  }
  return true
}

function theirKick(s: State, g: Soccer, rnd: () => number): void {
  g.side = 1
  g.phase = "runup"
  g.at = s.t
  g.strikeAt = s.t + RUNUP
  const c = rnd()
  g.column = c < 0.36 ? -1 : c < 0.64 ? 0 : 1
  g.row = rnd() < 0.5 ? 0 : 1
  const q = rnd()
  g.power = q < 0.12 ? 0.3 : q < 0.7 ? 0.62 : q < 0.9 ? 0.86 : 0.97
  g.dive = -9
  g.diveAt = -1
  g.outcome = null
}

function soccerTick(s: State, g: Soccer, rnd: () => number): boolean {
  if (g.phase === "meter") return true
  const flight = BALL_TIME(zoneOf(g.power))
  if (g.phase === "shot" && s.t >= g.strikeAt + flight) {
    finishKick(s, g, g.outcome ?? "saved")
    return true
  }
  if (g.phase === "runup" && s.t >= g.strikeAt + flight) {
    // A keeper who never moved stayed in the middle.
    const keeper = g.dive === -9 ? 0 : g.dive
    finishKick(s, g, penalty(g.column, g.row, g.power, keeper))
    return true
  }
  if (g.phase === "result" && s.t - g.at >= RESULT_HOLD) {
    const winner = shootoutWinner(g.kicks)
    if (winner >= 0) {
      g.phase = "over"
      g.winner = winner
      if (winner === 0) {
        g.won++
        s.best.soccer = Math.max(s.best.soccer, g.won)
      }
      return true
    }
    if (g.kicks[0].length > g.kicks[1].length) theirKick(s, g, rnd)
    else {
      g.side = 0
      g.phase = "aim"
      g.outcome = null
      g.dive = -9
      g.column = g.pick[0]
      g.row = g.pick[1]
    }
    return true
  }
  return g.phase === "shot" || g.phase === "runup"
}

function finishKick(s: State, g: Soccer, outcome: Penalty): void {
  g.outcome = outcome
  g.kicks[g.side]?.push(outcome)
  g.phase = "result"
  g.at = s.t
}

function soccerKey(s: State, g: Soccer, key: string, rnd: () => number): boolean {
  if (isPress(key)) return soccerPress(s, g, rnd)
  const dir = key === "left" || key === "a" ? -1 : key === "right" || key === "d" ? 1 : key === "up" || key === "w" ? 2 : key === "down" || key === "s" ? -2 : 0
  if (dir === 0) return false
  if (g.phase === "runup") return soccerDive(s, g, dir === 2 || dir === -2 ? 0 : dir, rnd)
  if (g.phase !== "aim" || g.side !== 0) return false
  if (dir === 2) g.row = 1
  else if (dir === -2) g.row = 0
  else g.column = clamp(g.column + dir, -1, 1)
  return true
}

// ---------- Basketball: shooting round the arc ----------

const SPOTS = 5
const BALLS = 3
// The degrees round from straight out of each spot, and the jump's rise in
// ms at each: the wings are quickest.
const SPOT_ANGLES = [-80, -45, 0, 45, 80]
export const RISE = [860, 800, 760, 800, 860]
const SHOT_FLIGHT = 880
export const moneyRise = (spot: number) => Math.round((RISE[spot] ?? 800) * 0.9)

export type Shot = { made: boolean; label: string }

// Where the release lands on the jump's meter, from 0 (the floor) to 1 (the
// top): too early falls short, the green band at the top goes in clean, and
// held to the top it is long.
export function shotResult(value: number): Shot {
  if (value < 0.6) return { made: false, label: "air ball" }
  if (value < 0.8) return { made: false, label: "front rim" }
  if (value < 0.86) return { made: true, label: "in off the rim" }
  if (value <= 0.96) return { made: true, label: "swish" }
  return { made: false, label: "off the back rim" }
}

type Basketball = {
  phase: "set" | "rise" | "flight" | "result" | "over"
  spot: number
  ball: number
  rise: number
  value: number
  at: number
  shot: Shot | null
  points: number
  results: boolean[]
}

const newBasketball = (): Basketball => ({ phase: "set", spot: 0, ball: 0, rise: 0, value: 0, at: 0, shot: null, points: 0, results: [] })
const riseOf = (b: Basketball) => (b.ball === BALLS - 1 ? moneyRise(b.spot) : (RISE[b.spot] ?? 800))

function release(s: State, b: Basketball): void {
  b.value = clamp((s.t - b.rise) / riseOf(b), 0, 1)
  b.shot = shotResult(b.value)
  b.phase = "flight"
  b.at = s.t
}

function basketballPress(s: State, b: Basketball): boolean {
  if (b.phase === "set") {
    b.phase = "rise"
    b.rise = s.t
    return true
  }
  if (b.phase === "rise") {
    release(s, b)
    return true
  }
  return false
}

function basketballTick(s: State, b: Basketball): boolean {
  // Held past the top of the jump, the ball goes anyway, late.
  if (b.phase === "rise") {
    if (s.t - b.rise >= riseOf(b) * 1.15) release(s, b)
    return true
  }
  if (b.phase === "flight" && s.t - b.at >= SHOT_FLIGHT) {
    b.phase = "result"
    b.at = s.t
    const made = b.shot?.made ?? false
    b.results.push(made)
    if (made) b.points += b.ball === BALLS - 1 ? 2 : 1
    s.best.basketball = Math.max(s.best.basketball, b.points)
    return true
  }
  if (b.phase === "result" && s.t - b.at >= RESULT_HOLD) {
    b.ball++
    if (b.ball >= BALLS) {
      b.ball = 0
      b.spot++
    }
    b.shot = null
    b.phase = b.spot >= SPOTS ? "over" : "set"
    return true
  }
  return b.phase === "flight"
}

// ---------- Baseball: a home-run derby ----------

export type Pitch = "fastball" | "changeup" | "curve"
// Ms from the release to the moment a middle pitch is met, and its speed.
export const PITCHES: Readonly<Record<Pitch, { ms: number; mph: number }>> = { fastball: { ms: 560, mph: 95 }, changeup: { ms: 800, mph: 83 }, curve: { ms: 720, mph: 78 } }
const PITCH_KINDS: readonly Pitch[] = ["fastball", "changeup", "curve"]
// An inside pitch is met this much earlier, out in front; an outside one later.
export const LANE_SHIFT = 45
const LANE_NAMES = ["inside", "middle", "away"]
export const idealSwing = (kind: Pitch, lane: number) => PITCHES[kind].ms + lane * LANE_SHIFT
const OUTS = 10
const WINDUP = 700

export type Hit = { kind: "homer" | "fly out" | "foul" | "grounder" | "miss"; distance: number; spray: number }

// The fence, in feet, at a spray angle from dead centre.
export const fenceAt = (spray: number) => 330 + 70 * (1 - Math.min(1, (spray / (Math.PI / 4)) ** 2))

// A swing `error` ms from the moment the pitch should be met: square on, a
// home run; a little off, a fly ball caught short of the fence; more, a foul
// or a grounder; far off, nothing. Early pulls it to left, late pushes it right.
export function swing(error: number): Hit {
  const off = Math.abs(error)
  const spray = clamp(error / 160, -0.68, 0.68)
  if (off <= 35) return { kind: "homer", distance: 402 + (35 - off) * 1.7, spray }
  if (off <= 75) return { kind: "fly out", distance: 260 + (75 - off) * 1.4, spray }
  if (off <= 120) return { kind: "foul", distance: 180, spray: Math.sign(error || 1) * 0.98 }
  if (off <= 170) return { kind: "grounder", distance: 95, spray: clamp(error / 260, -0.7, 0.7) }
  return { kind: "miss", distance: 0, spray: 0 }
}

type Baseball = {
  phase: "ready" | "windup" | "pitch" | "hit" | "result" | "over"
  at: number
  kind: Pitch
  lane: number
  // A curve starts toward one lane and breaks into this one.
  from: number
  release: number
  swungAt: number
  hit: Hit | null
  homers: number
  outs: number
  longest: number
  note: string
}

const newBaseball = (): Baseball => ({ phase: "ready", at: 0, kind: "fastball", lane: 0, from: 0, release: 0, swungAt: -1, hit: null, homers: 0, outs: 0, longest: 0, note: "" })

function nextPitch(s: State, g: Baseball, rnd: () => number): void {
  g.kind = PITCH_KINDS[Math.floor(rnd() * PITCH_KINDS.length)] ?? "fastball"
  g.lane = Math.floor(rnd() * 3) - 1
  g.from = g.kind === "curve" ? clamp(g.lane + (rnd() < 0.5 ? -1 : 1), -1, 1) : g.lane
  g.phase = "windup"
  g.at = s.t
  g.swungAt = -1
  g.hit = null
}

function baseballPress(s: State, g: Baseball, rnd: () => number): boolean {
  if (g.phase === "ready") {
    nextPitch(s, g, rnd)
    return true
  }
  if (g.phase !== "pitch" || g.swungAt >= 0) return false
  g.swungAt = s.t
  const hit = swing(s.t - g.release - idealSwing(g.kind, g.lane))
  g.hit = hit
  if (hit.kind === "miss") return true
  g.phase = "hit"
  g.at = s.t
  return true
}

const HIT_TIME: Record<Hit["kind"], number> = { homer: 2300, "fly out": 2100, foul: 1300, grounder: 1000, miss: 0 }

function baseballTick(s: State, g: Baseball, rnd: () => number): boolean {
  if (g.phase === "windup" && s.t - g.at >= WINDUP) {
    g.phase = "pitch"
    g.release = s.t
    return true
  }
  if (g.phase === "pitch") {
    // Past the mitt: a swing and a miss is an out, a pitch let go by is not.
    if (s.t - g.release >= PITCHES[g.kind].ms + 260) {
      if (g.swungAt >= 0) {
        g.outs++
        g.note = "swing and a miss"
      } else g.note = "taken"
      g.phase = "result"
      g.at = s.t
    }
    return true
  }
  if (g.phase === "hit" && g.hit !== null && s.t - g.at >= HIT_TIME[g.hit.kind]) {
    const hit = g.hit
    if (hit.kind === "homer") {
      g.homers++
      g.longest = Math.max(g.longest, Math.round(hit.distance))
      s.best.baseball = Math.max(s.best.baseball, g.homers)
      g.note = `home run, ${Math.round(hit.distance)} ft`
    } else {
      g.outs++
      g.note = hit.kind === "foul" ? "foul ball" : hit.kind
    }
    g.phase = "result"
    g.at = s.t
    return true
  }
  if (g.phase === "result" && s.t - g.at >= 900) {
    if (g.outs >= OUTS) g.phase = "over"
    else nextPitch(s, g, rnd)
    return true
  }
  return g.phase === "hit" || g.phase === "windup" || g.phase === "result"
}

// ---------- The games: what they share ----------

// A whole game a sport against the computer, "Play a game" on the menu (m),
// the drill above its other row. Each game counts in its sport's own units
// (yards, metres, feet) and seconds, and steps once a tick.
type Mode = "game" | "drill"

const DT = TICK / 1000
// Where a game draws its players' rings: yellow round the one the person
// steers, white round whoever else has the ball.
const RING = "#ffe14a"
const HOLDER = "#f4f4f0"

type Mover = { x: number; y: number; vx: number; vy: number }

const gap = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)

// Turns a mover's velocity toward (wx, wy), by at most `accel` a second, and moves him.
function drive(m: Mover, wx: number, wy: number, accel: number): void {
  const dx = wx - m.vx
  const dy = wy - m.vy
  const d = Math.hypot(dx, dy)
  const most = accel * DT
  if (d <= most) {
    m.vx = wx
    m.vy = wy
  } else {
    m.vx += (dx / d) * most
    m.vy += (dy / d) * most
  }
  m.x += m.vx * DT
  m.y += m.vy * DT
}

// Runs a mover to (tx, ty) at `speed`, easing in over the last stretch.
function seek(m: Mover, tx: number, ty: number, speed: number, accel = speed * 5): void {
  const dx = tx - m.x
  const dy = ty - m.y
  const d = Math.hypot(dx, dy)
  if (d < 0.05) return drive(m, 0, 0, accel)
  const v = Math.min(speed, d * 4)
  drive(m, (dx / d) * v, (dy / d) * v, accel)
}

const coast = (m: Mover) => drive(m, 0, 0, 12)

function addScore(score: [number, number], team: number, points: number): void {
  if (team === 0) score[0] += points
  else score[1] += points
}

// The arrows as a stick. A key gives no word when it is let go, only presses
// that repeat while it is held, so the last arrow pressed holds for a moment
// after its last press; a second arrow pressed just after the first makes a
// diagonal, which either one's repeats then keep.
type Pad = { x: number; y: number; at: number }
const PAD_HOLD = 450
const PAD_JOIN = 180
const newPad = (): Pad => ({ x: 0, y: 0, at: -99999 })

// Screen directions: x right, y down the screen.
function arrowOf(key: string): P2 | undefined {
  if (key === "left") return [-1, 0]
  if (key === "right") return [1, 0]
  if (key === "up") return [0, -1]
  if (key === "down") return [0, 1]
  return undefined
}

function padPress(pad: Pad, [dx, dy]: P2, t: number): void {
  const live = t - pad.at < PAD_HOLD
  const diagonal = pad.x !== 0 && pad.y !== 0
  if (live && diagonal && ((dx !== 0 && dx === pad.x) || (dy !== 0 && dy === pad.y))) {
    pad.at = t
    return
  }
  const join = t - pad.at < PAD_JOIN
  pad.x = dx !== 0 ? dx : join ? pad.x : 0
  pad.y = dy !== 0 ? dy : join ? pad.y : 0
  pad.at = t
}

const padLive = (pad: Pad, t: number) => t - pad.at < PAD_HOLD && (pad.x !== 0 || pad.y !== 0)

// The stick's direction on the screen, a unit vector, or none.
function padDir(pad: Pad, t: number): P2 {
  if (!padLive(pad, t)) return [0, 0]
  const d = Math.hypot(pad.x, pad.y)
  return [pad.x / d, pad.y / d]
}

const isDigit = (key: string) => key.length === 1 && key >= "1" && key <= "9"

// Words drawn over the board after its pixels, in cells: a receiver's number,
// a yard line's.
type Label = { x: number; y: number; text: string; color: string; bg?: string; bold?: boolean }

// A menu over the board: a title row and its choices, one picked.
type Panel = { title: string; rows: string[]; pick: number; off?: boolean[] }
const PANEL = { ground: "#0b1210", ink: "#dfe6df", title: "#ffe14a", pick: "#ffe14a", pickInk: "#111111", off: "#6f7a72" }

// Where a panel sits: centred, above the hint row.
function panelBox(w: number, h: number, panel: Panel): { x: number; y: number; w: number } {
  const widest = Math.max(panel.title.length, ...panel.rows.map(row => row.length + 2))
  const width = Math.min(w - 2, widest + 4)
  return { x: Math.max(0, Math.floor((w - width) / 2)), y: Math.max(1, h - 2 - panel.rows.length), w: width }
}

// A line cut to `width` at a word, never inside one.
function fitWords(text: string, width: number): string {
  if (text.length <= width) return text
  let out = ""
  for (const word of text.split(" ")) {
    const next = out === "" ? word : `${out} ${word}`
    if (next.length > width) break
    out = next
  }
  return out
}

function drawPanel(c: Canvas, panel: Panel): void {
  const box = panelBox(c.w, c.h, panel)
  const room = box.w - 2
  const row = (y: number, text: string, ink: string, ground: string, bold: boolean) => write(c, box.x, y, ` ${fitWords(text, room).padEnd(room)} `, ink, ground, bold)
  row(box.y, panel.title, PANEL.title, PANEL.ground, true)
  panel.rows.forEach((text, i) => {
    const picked = i === panel.pick
    const off = panel.off?.[i] === true
    row(box.y + 1 + i, `${picked ? "▸" : " "} ${text}`, picked ? PANEL.pickInk : off ? PANEL.off : PANEL.ink, picked ? PANEL.pick : PANEL.ground, picked)
  })
}

// The row of a panel a click landed on, or -1.
function panelRow(w: number, h: number, panel: Panel, x: number, y: number): number {
  const box = panelBox(w, h, panel)
  if (x < box.x || x >= box.x + box.w) return -1
  const i = y - box.y - 1
  return i >= 0 && i < panel.rows.length ? i : -1
}

// A ring round a player drawn from above (three pixels across), so the eye
// finds him among the rest.
function ring(p: Pixels, x: number, y: number, color: string): void {
  const cx = Math.round(x)
  const cy = Math.round(y)
  for (let k = -1; k <= 1; k++) {
    plot(p, cx + k, cy - 2, color)
    plot(p, cx + k, cy + 2, color)
    plot(p, cx - 2, cy + k, color)
    plot(p, cx + 2, cy + k, color)
  }
}

const clockText = (seconds: number) => {
  const whole = Math.max(0, Math.ceil(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`
}

// A bell curve from three draws, about -1 to 1.
const bell = (rnd: () => number) => (rnd() + rnd() + rnd() - 1.5) / 1.5

// ---------- Football: the game ----------

// Eight a side on the whole field, from above, the person's side attacking up
// the screen. On offense the person calls a play and runs it: a run, where the
// arrows steer the back; a pass, where a receiver's number (or a click on him)
// throws to him; or play action. Fourth down offers a punt, a field goal on the
// kicking meter or going for it, and a touchdown brings the try. On defense
// the person calls the coverage and the blitz and plays the safety, ringed;
// the computer calls its plays by down and distance. The clock runs while the
// ball is live, and between plays while it stayed in bounds.

const FIELD_HALF = 53.33 / 2
export const QUARTER = 180
const RUNOFF = 20
const DEAD_HOLD = 1600
const HANDOFF = 450
export const CALLS = ["run left", "run right", "short pass", "deep pass", "play action"] as const
export type Call = (typeof CALLS)[number]
const CALL_NAMES = ["Run left", "Run right", "Short pass", "Deep pass", "Play action"]
export const COVERS = ["man", "zone", "deep"] as const
export type Cover = (typeof COVERS)[number]
const COVER_NAMES = ["Man", "Zone", "Deep zone"]
const isRunCall = (call: Call) => call === "run left" || call === "run right"
const XP_DISTANCE = 20
const LONGEST_TRY = 62

type Role = "ol" | "qb" | "rb" | "wr" | "te" | "dl" | "lb" | "cb" | "s"
type Job = "block" | "route" | "run" | "fake" | "rush" | "man" | "zone" | "pass"
type Man = Mover & { team: number; role: Role; job: Job; route: P2[]; leg: number; mark: number; stun: number; shed: number; zone: P2 }

// Where each man lines up: yards across from the ball, and yards behind the
// line (the offense) or past it (the defense).
const OFFENSE_SET: readonly [Role, number, number][] = [
  ["ol", 0, -0.8],
  ["ol", -2.1, -0.9],
  ["ol", 2.1, -0.9],
  ["qb", 0, -3.5],
  ["rb", 0, -6.5],
  ["wr", -13, -1],
  ["te", 5.2, -1.2],
  ["wr", 14, -1],
]
const DEFENSE_SET: readonly [Role, number, number][] = [
  ["dl", -2.4, 1],
  ["dl", 0.3, 1],
  ["dl", 2.6, 1],
  ["lb", -4.5, 4.5],
  ["lb", 4.2, 4.5],
  ["cb", -13, 6.5],
  ["cb", 14, 6.5],
  ["s", 0, 12],
]
// Yards a second.
const SPEED: Record<Role, number> = { ol: 4.4, qb: 5.6, rb: 7.3, wr: 6.9, te: 6.3, dl: 5.5, lb: 6.1, cb: 6.9, s: 6.6 }
// Who a pass can go to, by the number pressed: the split end, the tight end,
// the flanker, and the back when he runs a route.
export const RECEIVERS = [5, 6, 7, 4] as const
// Routes as turns from where the receiver lines up: yards toward his own
// sideline (minus is inside) and yards downfield.
const ROUTE_PLANS: Record<string, P2[]> = {
  slant: [[0, 2], [-5, 7], [-11, 13]],
  out: [[0, 5], [3, 5.5], [10, 5.5]],
  curl: [[0, 8], [-1, 6.5]],
  flat: [[3, 0.5], [10, 2]],
  go: [[0, 6], [1.5, 44]],
  post: [[0, 10], [-9, 32]],
  seam: [[0.5, 34]],
  drag: [[-3, 3], [-24, 4.5]],
  comeback: [[0, 14], [2.5, 11.5]],
}
// Each call's jobs for the split end, the tight end, the flanker and the back.
const PLAYBOOK: Record<Call, [string, string, string, string]> = {
  "run left": ["block", "block", "block", "run"],
  "run right": ["block", "block", "block", "run"],
  "short pass": ["slant", "out", "curl", "flat"],
  "deep pass": ["go", "seam", "post", "block"],
  "play action": ["post", "drag", "comeback", "fake"],
}

type Throw = { fromX: number; fromY: number; toX: number; toY: number; at: number; ms: number; target: number; deep: boolean; live: boolean }

export type FootballGame = {
  phase: "call" | "live" | "dead" | "kick" | "over"
  menu: "play" | "fourth" | "try" | "defense"
  pick: number
  offense: number
  score: [number, number]
  quarter: number
  clock: number
  down: number
  toGo: number
  // The line of scrimmage, yards from the person's goal line, and where
  // across the field the ball sits.
  spot: number
  ballX: number
  isTry: boolean
  call: Call
  cover: Cover
  blitz: boolean
  men: Man[]
  holder: number
  ball: Throw
  snapAt: number
  control: number
  // The person's runner's way, degrees off straight upfield, and whether he
  // is easing up to let his blockers lead.
  heading: number
  slow: boolean
  steered: boolean
  pad: Pad
  crossed: boolean
  turned: boolean
  juke: number
  how: string
  aiHeading: number
  aiAt: number
  news: string
  at: number
  kicker: Football | null
  kickFor: "fg" | "xp"
  wind: number
}

const windOf = (rnd: () => number) => Math.round((rnd() - 0.5) * 16)

function newFootballGame(rnd: () => number, setup: unknown): FootballGame {
  const g: FootballGame = {
    phase: "call",
    menu: "play",
    pick: 0,
    offense: 0,
    score: [0, 0],
    quarter: 1,
    clock: QUARTER,
    down: 1,
    toGo: 10,
    spot: 25,
    ballX: 0,
    isTry: false,
    call: "run left",
    cover: "man",
    blitz: false,
    men: [],
    holder: 0,
    ball: { fromX: 0, fromY: 0, toX: 0, toY: 0, at: 0, ms: 0, target: -1, deep: false, live: false },
    snapAt: 0,
    control: -1,
    heading: 0,
    slow: false,
    steered: false,
    pad: newPad(),
    crossed: false,
    turned: false,
    juke: -99999,
    how: "run",
    aiHeading: 0,
    aiAt: 0,
    news: "",
    at: 0,
    kicker: null,
    kickFor: "fg",
    wind: windOf(rnd),
  }
  // A test sets the scene: a down, a spot, a score, the clock.
  if (setup !== null && typeof setup === "object" && !Array.isArray(setup)) {
    const v = setup as Record<string, unknown>
    const num = (key: string, low: number, high: number) => (typeof v[key] === "number" ? clamp(v[key] as number, low, high) : undefined)
    g.offense = num("offense", 0, 1) ?? g.offense
    g.spot = num("spot", 1, 99) ?? g.spot
    g.down = num("down", 1, 4) ?? g.down
    g.toGo = num("toGo", 1, 99) ?? g.toGo
    g.quarter = num("quarter", 1, 4) ?? g.quarter
    g.clock = num("clock", 1, QUARTER) ?? g.clock
    g.wind = num("wind", -20, 20) ?? g.wind
    if (Array.isArray(v.score)) g.score = [Number(v.score[0]) || 0, Number(v.score[1]) || 0]
  }
  ready(g)
  return g
}

const goalTo = (g: FootballGame) => (g.offense === 0 ? 100 - g.spot : g.spot)
const toGoFrom = (g: FootballGame) => Math.min(10, goalTo(g))
const hashOf = (x: number) => clamp(Math.round(x), -3, 3)
const fieldGoalDistance = (g: FootballGame) => goalTo(g) + 17

// The men in their places for the next snap.
function lineUp(g: FootballGame): void {
  const dir = g.offense === 0 ? 1 : -1
  const place = (team: number) => ([role, ox, oy]: readonly [Role, number, number]): Man => {
    const x = clamp(g.ballX + ox, -FIELD_HALF + 1, FIELD_HALF - 1)
    const y = g.spot + dir * oy
    return { x, y, vx: 0, vy: 0, team, role, job: "block", route: [], leg: 0, mark: -1, stun: 0, shed: 0, zone: [x, y] }
  }
  g.men = [...OFFENSE_SET.map(place(g.offense)), ...DEFENSE_SET.map(place(1 - g.offense))]
  g.holder = 0
  g.ball.live = false
  g.control = -1
}

// The call phase: the person's menu for the next snap.
function ready(g: FootballGame): void {
  lineUp(g)
  g.phase = "call"
  g.menu = g.offense === 1 ? "defense" : g.isTry ? "try" : g.down === 4 ? "fourth" : "play"
  g.pick = 0
  if (g.offense === 1) g.control = 15
}

function receive(g: FootballGame, team: number, spot?: number): void {
  g.offense = team
  g.spot = spot ?? (team === 0 ? 25 : 75)
  g.down = 1
  g.toGo = 10
  g.isTry = false
  g.ballX = 0
}

// After a score, the scoring side kicks off and the ball comes out to the 25.
function kickoff(g: FootballGame, kicking: number): void {
  receive(g, 1 - kicking)
  g.news += " · touchback"
}

function hold(s: State, g: FootballGame): void {
  g.phase = "dead"
  g.at = s.t
  lineUp(g)
}

const teamName = (s: State, team: number) => s.teams.labels[team === 0 ? 0 : 1]

// Where the ball sits as the bar says it: "HOM 35", "50", "AWY 20".
function yardLine(s: State, spot: number): string {
  const yard = clamp(Math.round(spot), 1, 99)
  if (yard === 50) return "50"
  return yard < 50 ? `${teamName(s, 0)} ${yard}` : `${teamName(s, 1)} ${100 - yard}`
}

const ORDINALS = ["", "1ST", "2ND", "3RD", "4TH"]

// The situation bar: "2ND & 7 · AWY 35".
export function situation(s: State, g: FootballGame): string {
  if (g.isTry) return `TRY · ${yardLine(s, g.spot)}`
  const distance = g.toGo >= goalTo(g) ? "GOAL" : String(g.toGo)
  return `${ORDINALS[g.down] ?? ""} & ${distance} · ${yardLine(s, g.spot)}`
}

function footballPanel(s: State, g: FootballGame): Panel | undefined {
  if (g.phase !== "call") return undefined
  const bar = situation(s, g)
  if (g.menu === "play") return { title: `${bar} · call the play`, rows: CALL_NAMES.map((name, i) => `${i + 1} ${name}`), pick: g.pick }
  if (g.menu === "fourth") {
    const distance = fieldGoalDistance(g)
    const far = distance > LONGEST_TRY
    return { title: `${bar} · fourth down`, rows: ["1 Go for it", "2 Punt", far ? "3 Field goal: too far" : `3 Field goal, ${distance} yd`], pick: g.pick, off: [false, false, far] }
  }
  if (g.menu === "try") return { title: `${teamName(s, 0)} scored · the try`, rows: ["1 Kick the extra point", "2 Go for two"], pick: g.pick }
  return { title: `${bar} · ${teamName(s, 1)} ball · call the defense`, rows: [...COVER_NAMES.map((name, i) => `${i + 1} ${name}`), `b Blitz: ${g.blitz ? "on" : "off"}`], pick: g.pick }
}

// The person's choice on a call menu.
function footballChoose(s: State, g: FootballGame, row: number, rnd: () => number): boolean {
  if (g.phase !== "call") return false
  if (g.menu === "play") {
    const call = CALLS[row]
    if (call === undefined) return false
    g.call = call
    snap(s, g, rnd)
    return true
  }
  if (g.menu === "fourth") {
    if (row === 0) {
      g.menu = "play"
      g.pick = 0
      return true
    }
    if (row === 1) {
      punt(s, g, rnd)
      return true
    }
    if (row === 2 && fieldGoalDistance(g) <= LONGEST_TRY) {
      startKick(s, g, "fg", fieldGoalDistance(g))
      return true
    }
    return false
  }
  if (g.menu === "try") {
    if (row === 0) startKick(s, g, "xp", XP_DISTANCE)
    else if (row === 1) {
      g.menu = "play"
      g.pick = 0
    } else return false
    return true
  }
  if (row === 3) {
    g.blitz = !g.blitz
    g.pick = 3
    return true
  }
  const cover = COVERS[row]
  if (cover === undefined) return false
  g.cover = cover
  snap(s, g, rnd)
  return true
}

function startKick(s: State, g: FootballGame, kind: "fg" | "xp", distance: number): void {
  g.kickFor = kind
  g.kicker = { phase: "aim", distance, wind: g.wind, aim: 0, meter: 0, at: s.t, kick: null, power: 0, made: 0, misses: 0, longest: 0 }
  g.phase = "kick"
  g.news = ""
}

// The kick's flight and its call, then the game goes on.
function kickTick(s: State, g: FootballGame): boolean {
  const f = g.kicker
  if (f === null) return false
  if (f.phase === "meter") return true
  if (f.phase === "flight" && s.t - f.at >= FLIGHT(f.distance)) {
    f.phase = "result"
    f.at = s.t
    const good = f.kick?.good ?? false
    g.news = good ? `it's good from ${f.distance}` : `no good: ${f.kick?.reason ?? "short"}`
    return true
  }
  if (f.phase === "result" && s.t - f.at >= RESULT_HOLD) {
    const good = f.kick?.good ?? false
    g.kicker = null
    if (g.kickFor === "xp") {
      if (good) g.score[0] += 1
      g.news = good ? "extra point is good" : "extra point: no good"
      kickoff(g, 0)
    } else if (good) {
      g.score[0] += 3
      g.news = `field goal from ${f.distance}: good`
      kickoff(g, 0)
      g.clock = Math.max(0, g.clock - 5)
    } else {
      g.news = `field goal from ${f.distance}: no good`
      receive(g, 1, Math.min(80, g.spot - 7))
      g.clock = Math.max(0, g.clock - 5)
    }
    hold(s, g)
    return true
  }
  return f.phase === "flight"
}

function punt(s: State, g: FootballGame, rnd: () => number): void {
  const kicking = g.offense
  const dir = kicking === 0 ? 1 : -1
  const gross = Math.round(38 + rnd() * 12)
  const land = g.spot + dir * gross
  let spot: number
  let how: string
  if (kicking === 0 ? land >= 100 : land <= 0) {
    spot = kicking === 0 ? 80 : 20
    how = "touchback"
  } else {
    const back = Math.round(rnd() * 9)
    spot = clamp(land - dir * back, 1, 99)
    how = back > 0 ? `returned ${back}` : "fair catch"
  }
  receive(g, 1 - kicking, spot)
  g.news = `${teamName(s, kicking)} punt, ${gross} yards · ${how}`
  g.clock = Math.max(0, g.clock - 6)
  hold(s, g)
}

// The computer's fourth downs and tries: a kick, a punt, or (false) a play.
function aiSpecial(s: State, g: FootballGame, rnd: () => number): boolean {
  const them = teamName(s, 1)
  if (g.isTry) {
    const good = rnd() < 0.94
    if (good) g.score[1] += 1
    g.news = good ? `${them} extra point is good` : `${them} extra point: no good`
    kickoff(g, 1)
    hold(s, g)
    return true
  }
  if (g.down !== 4) return false
  const distance = fieldGoalDistance(g)
  const behind = g.score[0] - g.score[1]
  const late = g.quarter === 4 && g.clock < 100
  if (late && behind > 3) return false
  if (distance <= 52) {
    const good = rnd() < clamp(1.05 - (distance - 18) * 0.016, 0.35, 0.97)
    if (good) {
      g.score[1] += 3
      g.news = `${them} field goal from ${distance}: good`
      kickoff(g, 1)
    } else {
      g.news = `${them} field goal from ${distance}: no good`
      receive(g, 0, Math.max(20, g.spot + 7))
    }
    g.clock = Math.max(0, g.clock - 5)
    hold(s, g)
    return true
  }
  if (g.toGo <= 2 && goalTo(g) <= 50) return false
  if (late && behind > 0) return false
  punt(s, g, rnd)
  return true
}

// The computer's play, by down and distance.
function aiCall(g: FootballGame, rnd: () => number): Call {
  const r = rnd()
  const run: Call = rnd() < 0.5 ? "run left" : "run right"
  if (g.isTry || g.toGo <= 3) return r < 0.55 ? run : r < 0.82 ? "short pass" : "play action"
  if (g.toGo >= 8) return r < 0.22 ? run : r < 0.6 ? "short pass" : r < 0.88 ? "deep pass" : "play action"
  return r < 0.45 ? run : r < 0.75 ? "short pass" : r < 0.9 ? "play action" : "deep pass"
}

// The computer's defense against the person's offense.
function aiDefense(g: FootballGame, rnd: () => number): { cover: Cover; blitz: boolean } {
  const r = rnd()
  const cover: Cover = g.toGo >= 8 ? (r < 0.3 ? "man" : r < 0.7 ? "zone" : "deep") : g.toGo <= 3 ? (r < 0.6 ? "man" : "zone") : r < 0.45 ? "man" : r < 0.85 ? "zone" : "deep"
  return { cover, blitz: rnd() < (g.down === 3 ? 0.4 : 0.22) }
}

function snap(s: State, g: FootballGame, rnd: () => number): void {
  if (g.offense === 1) g.call = aiCall(g, rnd)
  else {
    const d = aiDefense(g, rnd)
    g.cover = d.cover
    g.blitz = d.blitz
  }
  const dir = g.offense === 0 ? 1 : -1
  const los = g.spot
  const run = isRunCall(g.call)
  const plan = PLAYBOOK[g.call]
  const men = g.men
  RECEIVERS.forEach((index, k) => {
    const m = men[index]
    const name = plan[k] ?? "block"
    if (m === undefined) return
    const side = index === 4 ? 1 : m.x >= g.ballX ? 1 : -1
    const steps = ROUTE_PLANS[name]
    if (steps !== undefined) {
      m.job = "route"
      m.route = steps.map(([ox, oy]): P2 => [clamp(m.x + side * ox, -FIELD_HALF + 1, FIELD_HALF - 1), m.y + dir * oy])
    } else m.job = name === "run" ? "run" : name === "fake" ? "fake" : "block"
    m.leg = 0
  })
  // The line blocks the three rushers in front of it; on a run the tight end
  // takes the linebacker on his side and each receiver his corner.
  ;[9, 8, 10].forEach((rusher, k) => {
    const blocker = men[k]
    if (blocker !== undefined) blocker.mark = rusher
  })
  const te = men[6]
  for (const [index, defender] of [[5, 13], [6, (te?.x ?? 0) >= g.ballX ? 12 : 11], [7, 14]] as const) {
    const m = men[index]
    if (m !== undefined && m.job === "block") m.mark = defender
  }
  const qb = men[3]
  if (qb !== undefined) qb.job = "pass"
  // The defense: three rushers, a linebacker who blitzes or drops, and the
  // coverage behind them.
  const deep = (yards: number) => los + dir * yards
  const jobs: Record<number, [Job, number, P2]> =
    g.cover === "man"
      ? { 11: ["man", 6, [0, 0]], 12: ["man", 4, [0, 0]], 13: ["man", 5, [0, 0]], 14: ["man", 7, [0, 0]], 15: ["zone", -1, [0, deep(17)]] }
      : g.cover === "zone"
        ? { 11: ["zone", -1, [g.ballX - 6, deep(6)]], 12: ["zone", -1, [g.ballX + 6, deep(6)]], 13: ["zone", -1, [-15, deep(15)]], 14: ["zone", -1, [15, deep(15)]], 15: ["zone", -1, [0, deep(19)]] }
        : { 11: ["zone", -1, [g.ballX - 7, deep(11)]], 12: ["zone", -1, [g.ballX + 7, deep(11)]], 13: ["zone", -1, [-13, deep(17)]], 14: ["zone", -1, [13, deep(17)]], 15: ["zone", -1, [0, deep(25)]] }
  men.forEach((m, i) => {
    if (m.role === "dl") {
      m.job = "rush"
      m.shed = s.t + (run ? 1200 + rnd() * 1300 : 1700 + rnd() * 1800)
      return
    }
    const job = jobs[i]
    if (job === undefined) return
    m.job = job[0]
    m.mark = job[1]
    m.zone = job[2]
  })
  const blitzer = men[11]
  if (g.blitz && blitzer !== undefined) blitzer.job = "rush"
  g.holder = 3
  g.snapAt = s.t
  g.phase = "live"
  g.crossed = false
  g.turned = false
  g.ball.live = false
  g.how = run ? "run" : "pass"
  g.heading = g.call === "run left" ? -45 : g.call === "run right" ? 45 : 0
  g.slow = false
  g.steered = false
  g.pad = newPad()
  g.news = ""
  g.control = g.offense === 0 ? (run ? 4 : 3) : 15
}

// How open a man is: yards to the nearest opponent standing.
function openness(s: State, g: FootballGame, i: number): number {
  const m = g.men[i]
  if (m === undefined) return 0
  let near = 99
  g.men.forEach(o => {
    if (o.team !== m.team && s.t >= o.stun) near = Math.min(near, gap(o, m))
  })
  return near
}

const eligible = (g: FootballGame) => RECEIVERS.filter(i => g.men[i]?.job === "route")

// A pass is still on: the quarterback has it behind the line on a pass play.
const canThrow = (g: FootballGame) => g.phase === "live" && g.holder === 3 && !g.crossed && !g.turned && !g.ball.live && !isRunCall(g.call)

function throwTo(s: State, g: FootballGame, i: number, rnd: () => number): boolean {
  const r = g.men[i]
  const qb = g.men[3]
  if (!canThrow(g) || r === undefined || qb === undefined || r.job !== "route") return false
  const far = gap(qb, r)
  const deep = g.call === "deep pass" || far > 18
  const speed = deep ? 19 : 23
  let ms = far / speed
  let ax = r.x + r.vx * ms
  let ay = r.y + r.vy * ms
  ms = Math.hypot(ax - qb.x, ay - qb.y) / speed
  ax = r.x + r.vx * ms
  ay = r.y + r.vy * ms
  const rushed = g.men.some(o => o.team !== qb.team && gap(o, qb) < 2.5)
  const miss = (deep ? 0.045 : 0.025) * far * (rushed ? 2 : 1)
  ax = clamp(ax + bell(rnd) * miss, -FIELD_HALF - 1, FIELD_HALF + 1)
  ay += bell(rnd) * miss
  g.ball = { fromX: qb.x, fromY: qb.y, toX: ax, toY: ay, at: s.t, ms: Math.max(200, ms * 1000), target: i, deep, live: true }
  g.holder = -1
  // The receiver goes to meet it.
  r.route = [[ax, ay]]
  r.leg = 0
  if (g.offense === 0) g.control = i
  return true
}

// The ball comes down: a catch, a pick, or nothing.
function arrive(s: State, g: FootballGame, rnd: () => number): void {
  const b = g.ball
  b.live = false
  const r = g.men[b.target]
  const spot = { x: b.toX, y: b.toY }
  let near = -1
  let close = 99
  g.men.forEach((o, j) => {
    if (r === undefined || o.team === r.team || s.t < o.stun) return
    const d = gap(o, spot)
    if (d < close) {
      close = d
      near = j
    }
  })
  const reach = r === undefined ? 99 : gap(r, spot)
  const deep = b.deep ? 0.12 : 0
  let catches: number
  let picks: number
  if (reach > 2.2) {
    catches = 0
    picks = close < 1.4 ? 0.3 : 0
  } else if (close >= 3) {
    catches = 0.93 - deep
    picks = 0
  } else if (close >= 1.5) {
    catches = 0.64 - deep * 1.5
    picks = 0.07
  } else {
    catches = 0.34 - deep
    picks = 0.2 + deep
  }
  const roll = rnd()
  const picker = g.men[near]
  if (roll < picks && picker !== undefined) {
    picker.x = spot.x
    picker.y = spot.y
    g.holder = near
    g.turned = true
    g.how = "return"
    g.news = "intercepted!"
    g.control = picker.team === 0 ? near : g.control === 15 ? -1 : g.control
    g.heading = 0
    g.slow = false
    return
  }
  if (roll < picks + catches && r !== undefined) {
    r.x = spot.x
    r.y = spot.y
    g.holder = b.target
    g.how = "pass"
    if (r.team === 0) {
      g.control = b.target
      g.heading = 0
      g.slow = false
    }
    return
  }
  g.holder = -1
  endPlay(s, g, "incomplete")
}

// The computer's quarterback: he waits for his drop, then throws to the first
// man open, sooner with a rusher on him, and throws it away when he must.
function aiPasser(s: State, g: FootballGame, rnd: () => number): void {
  const since = s.t - g.snapAt
  const ready = g.call === "short pass" ? 1100 : g.call === "deep pass" ? 1900 : 2300
  if (since < ready) return
  const qb = g.men[3]
  if (qb === undefined) return
  const dir = g.offense === 0 ? 1 : -1
  const rushed = g.men.some(o => o.team !== qb.team && s.t >= o.stun && gap(o, qb) < 2.2)
  let best = -1
  let value = -99
  let room = 0
  for (const i of eligible(g)) {
    const m = g.men[i]
    if (m === undefined) continue
    const open = openness(s, g, i)
    const depth = (m.y - g.spot) * dir
    const v = Math.min(open, 8) + depth * (g.call === "deep pass" ? 0.12 : 0.04)
    if (v > value) {
      value = v
      best = i
      room = open
    }
  }
  if (best < 0) return
  if (room >= 2.6 && rnd() < 0.35) throwTo(s, g, best, rnd)
  else if (since > 3300 || rushed) {
    if (room < 1.1 && rnd() < 0.45) {
      g.news = "thrown away"
      g.holder = -1
      endPlay(s, g, "incomplete")
    } else throwTo(s, g, best, rnd)
  }
}

// The way with the most room for a runner of the computer's: a little
// upfield, away from tacklers, inside the lines.
function bestHeading(s: State, g: FootballGame, m: Man, rnd: () => number): number {
  const fwd = m.team === 0 ? 1 : -1
  let best = 0
  let score = -99
  for (const h of [-90, -60, -30, 0, 30, 60, 90]) {
    const r = (h * Math.PI) / 180
    const px = m.x + Math.sin(r) * 4
    const py = m.y + Math.cos(r) * 4 * fwd
    let near = 8
    for (const o of g.men) if (o.team !== m.team && s.t >= o.stun) near = Math.min(near, Math.hypot(o.x - px, o.y - py))
    const edge = Math.abs(px) > FIELD_HALF - 2 ? -4 : 0
    const value = Math.cos(r) * 3 + Math.min(near, 5) * 0.6 + edge + rnd() * 0.3
    if (value > score) {
      score = value
      best = h
    }
  }
  return best
}

function carrierMove(s: State, g: FootballGame, m: Man, i: number, rnd: () => number): void {
  const fwd = m.team === 0 ? 1 : -1
  const speed = SPEED[m.role]
  const run = isRunCall(g.call)
  // A passer in the pocket: he drops back, and the person can move him.
  if (i === 3 && !g.crossed && !g.turned && !run) {
    const drop = g.call === "short pass" ? 5 : 7
    if (i === g.control && padLive(g.pad, s.t)) {
      const [px, py] = padDir(g.pad, s.t)
      drive(m, px * 5.2, -py * 5.2, 30)
    } else if (s.t - g.snapAt < 900) seek(m, g.ballX, g.spot - fwd * drop, 5)
    else coast(m)
    if ((m.y - g.spot) * fwd > 0.6) {
      g.crossed = true
      g.heading = 0
      g.how = "scramble"
    }
    return
  }
  // The quarterback before the handoff.
  if (i === 3 && run) return seek(m, g.ballX, g.spot - fwd * 3.5, 3)
  if (i === g.control) {
    if (!g.steered && i === 4 && run && s.t - g.snapAt > HANDOFF + 500) g.heading = 0
    const h = (g.heading * Math.PI) / 180
    const v = speed * (g.slow ? 0.5 : 1)
    drive(m, Math.sin(h) * v, Math.cos(h) * v * fwd, 18)
    return
  }
  if (s.t - g.aiAt >= 150) {
    g.aiAt = s.t
    g.aiHeading = bestHeading(s, g, m, rnd)
  }
  const h = (g.aiHeading * Math.PI) / 180
  drive(m, Math.sin(h) * speed, Math.cos(h) * speed * fwd, 16)
}

// Whether a defender is held up by a block: a blocker on him and his block
// not yet shed. Each man is held once a play, for a moment.
function isHeld(s: State, g: FootballGame, m: Man, running: boolean, rnd: () => number): boolean {
  const since = s.t - g.snapAt
  const blocker = g.men.some((o, j) => {
    if (o.team === m.team || j === g.holder || gap(o, m) > 1.3) return false
    return o.role === "ol" || o.job === "block" || (o.job === "fake" && since > 800) || running || g.turned
  })
  if (!blocker) return false
  if (m.shed === 0) m.shed = s.t + 700 + rnd() * 900
  return s.t < m.shed
}

// The ball carrier and every man round him, one tick.
function footballLive(s: State, g: FootballGame, rnd: () => number): void {
  g.clock = Math.max(0, g.clock - DT)
  const since = s.t - g.snapAt
  const run = isRunCall(g.call)
  const men = g.men
  if (run && g.holder === 3 && since >= HANDOFF) g.holder = 4
  if (g.ball.live && s.t - g.ball.at >= g.ball.ms) {
    arrive(s, g, rnd)
    if (g.phase !== "live") return
  }
  if (g.offense === 1 && canThrow(g)) {
    aiPasser(s, g, rnd)
    if (g.phase !== "live") return
  }
  const qb = men[3]
  const carrier = men[g.holder]
  // Someone running with it, not a passer in the pocket.
  const running = carrier !== undefined && !canThrow(g) && !(run && g.holder === 3)
  const attackers = carrier?.team ?? g.offense
  const dir = attackers === 0 ? 1 : -1
  const focus: { x: number; y: number } = carrier ?? (g.ball.live ? { x: g.ball.toX, y: g.ball.toY } : (qb ?? { x: 0, y: g.spot }))
  const runner = run && g.holder === 3 ? men[4] : carrier
  men.forEach((m, i) => {
    if (s.t < m.stun) return coast(m)
    const speed = SPEED[m.role]
    if (i === g.holder) return carrierMove(s, g, m, i, rnd)
    if (m.team === attackers) {
      // The offense: routes, blocks, the fake.
      if (m.job === "route" && !running) {
        const leg = m.route[m.leg]
        if (leg === undefined) return coast(m)
        seek(m, leg[0], leg[1], speed, 30)
        if (Math.hypot(leg[0] - m.x, leg[1] - m.y) < 0.8 && m.leg < m.route.length - 1) m.leg++
        return
      }
      if (m.job === "run" && g.holder === 3) return seek(m, g.ballX + (g.call === "run left" ? -0.7 : 0.7), g.spot - dir * 3.6, speed, 30)
      if (m.job === "fake" && since < 800) return seek(m, g.ballX + 0.8, g.spot - dir * 1.5, speed)
      if (m.role === "qb") return coast(m)
      const own = m.role !== "ol" && m.job === "block" ? men[m.mark] : undefined
      if (own !== undefined && own.team !== m.team && s.t < own.stun + 1 && gap(own, focus) < 12 && gap(own, m) < 9) {
        const d = Math.max(0.01, gap(own, focus))
        return seek(m, own.x + ((focus.x - own.x) / d) * 0.9, own.y + ((focus.y - own.y) / d) * 0.9, speed)
      }
      // A blocker: in front of the nearest man coming for the ball.
      let target: Man | undefined
      let close = m.role === "ol" && !running ? 5 : 9
      men.forEach((o, j) => {
        if (o.team === m.team || s.t < o.stun) return
        const marked = m.role === "ol" && !running && m.mark === j && o.shed > s.t
        const d = gap(o, focus) + gap(o, m) * 0.5 - (marked ? 4 : 0)
        if (d < close) {
          close = d
          target = o
        }
      })
      if (target === undefined) return m.role === "ol" ? coast(m) : seek(m, focus.x, focus.y + dir * 4, speed * 0.8)
      const d = Math.max(0.01, gap(target, focus))
      return seek(m, target.x + ((focus.x - target.x) / d) * 0.9, target.y + ((focus.y - target.y) / d) * 0.9, speed)
    }
    // The defense.
    const held = isHeld(s, g, m, running, rnd)
    const pace = speed * (held ? 0.15 : 1)
    // On a run the line drives its men away from the side it goes to.
    if (held && run && m.role === "dl" && !g.turned) return seek(m, m.x + (g.call === "run right" ? -1.6 : 1.6), m.y + dir * 1.2, 1.4)
    if (i === g.control && padLive(g.pad, s.t)) {
      const [px, py] = padDir(g.pad, s.t)
      return drive(m, px * pace, -py * pace, 30)
    }
    if (g.ball.live) {
      const landing = { x: g.ball.toX, y: g.ball.toY }
      if (m.job === "rush" && qb !== undefined) return seek(m, qb.x, qb.y, pace)
      if (gap(m, landing) < 12 || m.mark === g.ball.target) return seek(m, landing.x, landing.y, pace, 30)
      return seek(m, m.zone[0], m.zone[1], pace * 0.6)
    }
    if ((running || (run && since > (m.role === "dl" ? 250 : 450))) && runner !== undefined) {
      const d = gap(m, runner)
      const lead = Math.min(0.8, d / speed)
      return seek(m, runner.x + runner.vx * lead, runner.y + runner.vy * lead, pace, 30)
    }
    if (g.call === "play action" && since < 900 && (m.role === "lb" || m.role === "s")) return seek(m, m.x, g.spot + dir * 1.5, pace)
    if (m.job === "rush" && qb !== undefined) return seek(m, qb.x, qb.y, pace)
    if (m.job === "man") {
      const r = men[m.mark]
      if (r === undefined || r.job !== "route") return seek(m, qb?.x ?? 0, g.spot + dir * 4, pace)
      return seek(m, r.x, r.y + dir * 1.0, pace, 14)
    }
    // A zone: its spot, shaded toward the nearest receiver in it.
    let near: Man | undefined
    let close = 7
    for (const k of RECEIVERS) {
      const r = men[k]
      if (r === undefined || r.job !== "route") continue
      const d = Math.hypot(r.x - m.zone[0], r.y - m.zone[1])
      if (d < close) {
        close = d
        near = r
      }
    }
    if (near === undefined) return seek(m, m.zone[0], m.zone[1], pace)
    const tx = m.zone[0] + (near.x - m.zone[0]) * 0.65
    let ty = m.zone[1] + (near.y - m.zone[1]) * 0.65
    if (m.role === "cb" || m.role === "s") ty = dir > 0 ? Math.max(ty, near.y + 1.5) : Math.min(ty, near.y - 1.5)
    return seek(m, tx, ty, pace)
  })
  footballContacts(s, g, rnd)
}

// Tackles, sacks, the sideline and the goal line.
function footballContacts(s: State, g: FootballGame, rnd: () => number): void {
  const c = g.men[g.holder]
  if (c === undefined || g.phase !== "live") return
  if (Math.abs(c.x) > FIELD_HALF) return endPlay(s, g, "out")
  if (c.team === 0 ? c.y >= 100 : c.y <= 0) return endPlay(s, g, "touchdown")
  const passer = canThrow(g)
  for (const o of g.men) {
    if (o.team === c.team || s.t < o.stun || gap(o, c) > 0.95) continue
    // A man held up by a block cannot make the tackle.
    if (s.t < o.shed && g.men.some((b, j) => b.team !== o.team && j !== g.holder && gap(b, o) < 1.3)) continue
    const juked = s.t - g.juke < 450
    if (rnd() < (passer ? 0.1 : 0.13 + (juked ? 0.3 : 0))) {
      o.stun = s.t + 900
      continue
    }
    const inOwnEnd = c.team === 0 ? c.y < 0 : c.y > 100
    return endPlay(s, g, passer ? "sack" : inOwnEnd ? (g.turned ? "touchback" : "safety") : "tackle")
  }
}

const yards = (n: number) => `${n} yard${n === 1 ? "" : "s"}`

// The play is over: the score, the downs and the clock move on at once, and
// the news holds a moment before the next call.
function endPlay(s: State, g: FootballGame, kind: string): void {
  const c = g.men[g.holder]
  const team = c?.team ?? g.offense
  const odir = g.offense === 0 ? 1 : -1
  g.phase = "dead"
  g.at = s.t
  g.ball.live = false
  if (kind === "touchdown") {
    if (g.isTry) {
      addScore(g.score, team, 2)
      g.news = "two-point try is good"
      kickoff(g, team)
      return
    }
    addScore(g.score, team, 6)
    g.news = team === 0 ? "TOUCHDOWN!" : `${teamName(s, team)} touchdown`
    g.isTry = true
    g.offense = team
    g.spot = team === 0 ? 97 : 3
    g.ballX = 0
    g.down = 1
    g.toGo = 3
    return
  }
  if (g.isTry) {
    if (g.news === "") g.news = "the try fails"
    else g.news += " · the try fails"
    kickoff(g, g.offense)
    return
  }
  if (kind === "safety") {
    addScore(g.score, 1 - team, 2)
    g.news = "SAFETY"
    receive(g, 1 - team, team === 0 ? 65 : 35)
    return
  }
  const y = c?.y ?? g.spot
  if (g.turned || kind === "touchback") {
    const spot = kind === "touchback" ? (team === 0 ? 20 : 80) : clamp(Math.round(y), 1, 99)
    receive(g, team, spot)
    g.ballX = hashOf(c?.x ?? 0)
    g.news = `intercepted · ${teamName(s, team)} ball`
    return
  }
  const spot = kind === "incomplete" ? g.spot : clamp(Math.round(y), 1, 99)
  const gain = (spot - g.spot) * odir
  if (kind === "incomplete") {
    if (g.news === "") g.news = "incomplete"
  } else {
    const who = kind === "sack" ? "sacked" : g.how === "pass" ? "pass complete" : g.how
    g.news = gain > 0 ? `${who}, ${yards(gain)}` : gain === 0 ? `${who}, no gain` : `${who}, loss of ${-gain}`
    if (kind === "out") g.news += " · out of bounds"
  }
  g.spot = spot
  if (c !== undefined && kind !== "incomplete") g.ballX = hashOf(c.x)
  if (gain >= g.toGo) {
    g.down = 1
    g.toGo = toGoFrom(g)
    g.news += " · first down"
  } else if (g.down >= 4) {
    g.offense = 1 - g.offense
    g.down = 1
    g.toGo = toGoFrom(g)
    g.news += " · turnover on downs"
  } else {
    g.down++
    g.toGo -= gain
  }
  // The clock keeps running between plays after a tackle in bounds.
  if (kind === "tackle" || kind === "sack") g.clock = Math.max(0, g.clock - RUNOFF)
}

const ORDINAL_WORDS = ["first", "second", "third", "fourth"]

// After the news: the next quarter, the half, the end, the computer's kicks,
// or the next call.
function nextSnap(s: State, g: FootballGame, rnd: () => number): void {
  if (!g.isTry && g.clock <= 0) {
    if (g.quarter >= 4) {
      g.phase = "over"
      const [a, b] = g.score
      g.news = a === b ? `final: a tie, ${a} all` : `final: ${teamName(s, a > b ? 0 : 1)} win ${Math.max(a, b)} to ${Math.min(a, b)}`
      return
    }
    g.quarter++
    g.clock = QUARTER
    g.wind = windOf(rnd)
    if (g.quarter === 3) {
      receive(g, 1)
      g.news = `halftime · ${teamName(s, 1)} receive`
    } else g.news = `end of the ${ORDINAL_WORDS[g.quarter - 2] ?? ""} quarter`
    hold(s, g)
    return
  }
  if (g.offense === 1 && aiSpecial(s, g, rnd)) return
  g.news = ""
  ready(g)
}

function footballGameTick(s: State, g: FootballGame, rnd: () => number): boolean {
  if (g.phase === "live") {
    footballLive(s, g, rnd)
    return true
  }
  if (g.phase === "dead") {
    if (s.t - g.at >= DEAD_HOLD) nextSnap(s, g, rnd)
    return true
  }
  if (g.phase === "kick") return kickTick(s, g)
  return false
}

const footballMoving = (g: FootballGame) => g.phase === "live" || g.phase === "dead" || (g.phase === "kick" && g.kicker !== null && g.kicker.phase !== "aim")

function footballGameKey(s: State, g: FootballGame, key: string, rnd: () => number): boolean {
  if (g.phase === "kick" && g.kicker !== null) {
    if (g.kicker.phase === "result") return false
    return footballKey(s, g.kicker, key)
  }
  if (g.phase === "call") {
    const panel = footballPanel(s, g)
    if (panel === undefined) return false
    if (key === "b" && g.menu === "defense") return footballChoose(s, g, 3, rnd)
    if (isDigit(key)) return footballChoose(s, g, Number(key) - 1, rnd)
    if (key === "up" || key === "down") {
      g.pick = (g.pick + (key === "up" ? -1 : 1) + panel.rows.length) % panel.rows.length
      return true
    }
    if (isPress(key)) return footballChoose(s, g, g.pick, rnd)
    return false
  }
  if (g.phase !== "live") return false
  const arrow = arrowOf(key)
  // Passing: a receiver's number, or space for the most open one.
  if (canThrow(g) && g.offense === 0) {
    if (isDigit(key)) {
      const index = RECEIVERS[Number(key) - 1]
      return index !== undefined && throwTo(s, g, index, rnd)
    }
    if (isPress(key)) {
      let best = -1
      let room = -1
      for (const i of eligible(g)) {
        const open = openness(s, g, i)
        if (open > room) {
          room = open
          best = i
        }
      }
      return best >= 0 && throwTo(s, g, best, rnd)
    }
    if (arrow !== undefined) {
      padPress(g.pad, arrow, s.t)
      return true
    }
    return false
  }
  const c = g.men[g.holder]
  // Running: the arrows cut, space jukes.
  if (c !== undefined && g.holder === g.control && c.team === 0) {
    g.steered = true
    if (key === "left") g.heading = Math.max(-90, g.heading - 45)
    else if (key === "right") g.heading = Math.min(90, g.heading + 45)
    else if (key === "up") g.heading = 0
    else if (key === "down") {
      g.slow = !g.slow
      return true
    } else if (isPress(key)) {
      if (s.t - g.juke < 1400) return false
      g.juke = s.t
      let near: Man | undefined
      let close = 2.6
      for (const o of g.men) {
        if (o.team === c.team) continue
        const d = gap(o, c)
        if (d < close) {
          close = d
          near = o
        }
      }
      if (near !== undefined && rnd() < 0.65) near.stun = s.t + 800
      return true
    } else return false
    g.slow = false
    return true
  }
  // On defense: the arrows move the safety.
  if (arrow !== undefined && g.control >= 0) {
    padPress(g.pad, arrow, s.t)
    return true
  }
  return false
}

// The camera: the ball near the middle, the field ahead of it in view.
type Cam = { k: number; cx: number; cy: number }

function footballCam(g: FootballGame, pw: number, ph: number, t: number): Cam {
  const k = clamp(Math.min(pw / 40, ph / 30), 1.4, 3.2)
  const halfW = pw / 2 / k
  const halfH = ph / 2 / k
  const holder = g.men[g.holder]
  let focus: P2 = [g.ballX, g.spot]
  let ahead = g.offense === 0 ? 8 : -8
  if (g.phase === "live" || g.phase === "dead") {
    if (holder !== undefined) {
      focus = [holder.x, holder.y]
      ahead = (holder.team === 0 ? 1 : -1) * 4
    } else if (g.ball.live) {
      const u = clamp((t - g.ball.at) / g.ball.ms, 0, 1)
      focus = [g.ball.fromX + (g.ball.toX - g.ball.fromX) * u, g.ball.fromY + (g.ball.toY - g.ball.fromY) * u]
      ahead = 0
    }
  }
  const reach = FIELD_HALF + 4
  const cx = halfW >= reach ? 0 : clamp(focus[0], -reach + halfW, reach - halfW)
  const cy = clamp(focus[1] + ahead, -13 + halfH, 113 - halfH)
  return { k, cx, cy }
}

function drawFootballGame(p: Pixels, s: State, g: FootballGame, labels: Label[]): void {
  if (g.phase === "kick" && g.kicker !== null) return drawFootball(p, s, g.kicker)
  const cam = footballCam(g, p.w, p.h, s.t)
  const { k } = cam
  const X = (x: number) => p.w / 2 + (x - cam.cx) * k
  const Y = (y: number) => p.h / 2 - (y - cam.cy) * k
  // The field: mown in five-yard bands, lined every five, hashed every yard.
  const paint = 0.55 / k
  for (let py = 0; py < p.h; py++) {
    const wy = cam.cy - (py + 0.5 - p.h / 2) / k
    const yard = (((wy % 5) + 5) % 5)
    const isLine = (wy >= -paint && wy <= 100 + paint && (yard < paint || yard > 5 - paint)) || Math.abs(wy + 10) < paint || Math.abs(wy - 110) < paint
    const isHash = k >= 2.4 && wy > 0 && wy < 100 && (((wy % 1) + 1) % 1) < paint * 1.5
    for (let px = 0; px < p.w; px++) {
      const wx = cam.cx + (px + 0.5 - p.w / 2) / k
      const ax = Math.abs(wx)
      let color: string
      if (ax > FIELD_HALF + 5 || wy < -15 || wy > 115) color = TURF.far
      else if (ax > FIELD_HALF + paint || wy < -10 - paint || wy > 110 + paint) color = TURF.sideline
      else if (Math.abs(ax - FIELD_HALF) < paint) color = PAINT
      else if (wy < 0 || wy > 100) color = isLine ? PAINT : TURF.endZone
      else if (isLine || (isHash && Math.abs(ax - POSTS) < paint)) color = PAINT
      else color = Math.floor(wy / 5) % 2 === 0 ? TURF.field : TURF.mow
      p.color[py * p.w + px] = color
    }
  }
  // The yard numbers by each sideline at every ten.
  for (let line = 10; line <= 90; line += 10) {
    const py = Y(line)
    if (py < 0 || py >= p.h) continue
    const text = String(line <= 50 ? line : 100 - line)
    for (const side of [-1, 1]) {
      const px = Math.round(X(side * (FIELD_HALF - 6))) - 1
      const row = 2 + Math.floor(py / 2)
      if (px >= 0 && px + text.length < p.w && row < 1 + p.h / 2) labels.push({ x: px, y: row, text, color: PAINT })
    }
  }
  // The line of scrimmage, blue, and the line to gain, yellow.
  if (g.phase === "call" || g.phase === "live") {
    const odir = g.offense === 0 ? 1 : -1
    const across = (y: number, color: string) => rect(p, X(-FIELD_HALF), Math.round(Y(y)), X(FIELD_HALF), Math.round(Y(y)) + 1, color)
    across(g.spot, "#5a9cf8")
    if (!g.isTry && g.toGo < goalTo(g)) across(g.spot + odir * g.toGo, MARK_LINE)
  }
  const looks = [s.teams.home, s.teams.away].map((kit): Figure => ({ head: kit[0], side: kit[1], body: kit[0], legs: TURF.pants }))
  g.men.forEach(m => figure(p, X(m.x), Y(m.y), looks[m.team] ?? looks[0] ?? { head: "", side: "", body: "", legs: "" }, m.team === 0))
  const holder = g.men[g.holder]
  const controlled = g.men[g.control]
  if (holder !== undefined && g.holder !== g.control) ring(p, X(holder.x), Y(holder.y), HOLDER)
  if (controlled !== undefined && g.phase !== "over") ring(p, X(controlled.x), Y(controlled.y), RING)
  // The ball: in the carrier's arm, or in the air over its shadow.
  if (holder !== undefined) {
    plot(p, X(holder.x) + 1.5, Y(holder.y) - 0.5, FOOTBALL)
  } else if (g.ball.live) {
    const b = g.ball
    const u = clamp((s.t - b.at) / b.ms, 0, 1)
    const x = b.fromX + (b.toX - b.fromX) * u
    const y = b.fromY + (b.toY - b.fromY) * u
    const z = 4 * (b.deep ? 9 : 4) * u * (1 - u)
    plot(p, X(x), Y(y), TURF.shadow)
    plot(p, X(x), Y(y) - z * LIFT * k, FOOTBALL)
  }
  // The receivers' numbers while the person can throw, coloured by how open.
  if (g.offense === 0 && canThrow(g)) {
    RECEIVERS.forEach((index, n) => {
      const r = g.men[index]
      if (r === undefined || r.job !== "route") return
      const open = openness(s, g, index)
      const px = Math.round(X(r.x)) + 2
      const py = Y(r.y)
      if (px < 0 || px >= p.w || py < 0 || py >= p.h) return
      labels.push({ x: px, y: 1 + Math.floor(py / 2), text: String(n + 1), color: open >= 3 ? "#5ee08a" : open >= 1.5 ? "#ffcc4d" : "#ff6b5b", bg: "#0b1210", bold: true })
    })
  }
}

const MARK_LINE = "#f0b429"
const FOOTBALL = "#b7652c"

// ---------- Soccer: the game ----------

// Six a side on a small pitch from above, the person's side attacking to the
// right. The person plays whichever of theirs is nearest the ball, ringed: the
// arrows run, space passes (or, without the ball, tackles) and s shoots. The
// computer's side presses the ball, passes out of trouble and shoots when it
// is close. Two halves of two minutes, shown as the match's minutes.

export const PITCH_L = 60
export const PITCH_W = 36
const MID_Y = PITCH_W / 2
const GOAL_HALF = 3
export const SOCCER_HALF = 120000
const SOCCER_HOLD = 1800
const RESTART_HOLD = 700

type Footballer = Mover & { team: number; keeper: boolean; stun: number; face: P2 }
type SoccerShot = { team: number; cross: number; saved: boolean }
type SoccerBall = Mover & { holder: number; last: number; kickAt: number; target: number; tried: number; shot: SoccerShot | null }

export type SoccerGame = {
  phase: "kickoff" | "play" | "goal" | "restart" | "half" | "over"
  men: Footballer[]
  ball: SoccerBall
  score: [number, number]
  elapsed: number
  half: number
  control: number
  pad: Pad
  at: number
  news: string
  kicking: number
  tackleAt: number
  aiTackleAt: number
  think: number
}

// The person's side attacks +x. Its places for a kickoff, and in the shape as
// play moves: the keeper, two at the back, two in midfield, one up front.
const SOCCER_SHAPE: readonly P2[] = [[2, 18], [14, 11], [14, 25], [25, 8], [25, 28], [35, 18]]
const SOCCER_KICKOFF: readonly P2[] = [[2, 18], [12, 11], [12, 25], [22, 8], [22, 28], [28.6, 18]]

function newSoccerGame(setup: unknown): SoccerGame {
  const men: Footballer[] = []
  for (let i = 0; i < 12; i++) men.push({ x: 0, y: 0, vx: 0, vy: 0, team: i < 6 ? 0 : 1, keeper: i % 6 === 0, stun: 0, face: [i < 6 ? 1 : -1, 0] })
  const g: SoccerGame = {
    phase: "kickoff",
    men,
    ball: { x: PITCH_L / 2, y: MID_Y, vx: 0, vy: 0, holder: 5, last: 5, kickAt: 0, target: -1, tried: 0, shot: null },
    score: [0, 0],
    elapsed: 0,
    half: 1,
    control: 5,
    pad: newPad(),
    at: 0,
    news: "",
    kicking: 0,
    tackleAt: -99999,
    aiTackleAt: -99999,
    think: 0,
  }
  if (setup !== null && typeof setup === "object" && !Array.isArray(setup)) {
    const v = setup as Record<string, unknown>
    if (Array.isArray(v.score)) g.score = [Number(v.score[0]) || 0, Number(v.score[1]) || 0]
    if (typeof v.elapsed === "number") g.elapsed = clamp(v.elapsed, 0, 2 * SOCCER_HALF - 1)
    if (g.elapsed >= SOCCER_HALF) g.half = 2
  }
  soccerLineUp(g, 0, 0)
  // A test sets the ball at a player's feet somewhere on the pitch.
  if (setup !== null && typeof setup === "object" && !Array.isArray(setup)) {
    const v = setup as Record<string, unknown>
    const at = v.ball
    if (Array.isArray(at) && typeof at[0] === "number" && typeof at[1] === "number") {
      const holder = typeof v.holder === "number" ? clamp(Math.round(v.holder), 0, 11) : 5
      const m = g.men[holder]
      if (m !== undefined) {
        m.x = at[0]
        m.y = at[1]
        g.ball.holder = holder
        g.ball.x = at[0]
        g.ball.y = at[1]
        g.phase = "play"
        if (m.team === 0) g.control = holder
      }
    }
  }
  return g
}

function soccerLineUp(g: SoccerGame, kicking: number, t: number): void {
  g.men.forEach((m, i) => {
    const team = i < 6 ? 0 : 1
    const spot = SOCCER_KICKOFF[i % 6] ?? [20, 18]
    let x = spot[0]
    if (i % 6 === 5 && team !== kicking) x = 24.5
    m.x = team === 0 ? x : PITCH_L - x
    m.y = spot[1]
    m.vx = 0
    m.vy = 0
    m.stun = 0
    m.face = [team === 0 ? 1 : -1, 0]
  })
  const kicker = g.men[kicking === 0 ? 5 : 11]
  if (kicker !== undefined) {
    kicker.x = PITCH_L / 2 + (kicking === 0 ? -0.7 : 0.7)
    kicker.y = MID_Y
  }
  const b = g.ball
  b.x = PITCH_L / 2
  b.y = MID_Y
  b.vx = 0
  b.vy = 0
  b.holder = kicking === 0 ? 5 : 11
  b.last = b.holder
  b.target = -1
  b.shot = null
  g.kicking = kicking
  g.phase = "kickoff"
  g.at = t
  g.control = 5
  g.pad = newPad()
}

const soccerGoalX = (team: number) => (team === 0 ? PITCH_L : 0)

function nearestOf(g: SoccerGame, team: number, to: { x: number; y: number }, keepers = false): number[] {
  const out: number[] = []
  g.men.forEach((m, i) => {
    if (m.team === team && (keepers || !m.keeper)) out.push(i)
  })
  return out.sort((a, b) => gap(g.men[a] ?? to, to) - gap(g.men[b] ?? to, to))
}

// Metres from a pass line to the nearest opponent, and how open a man is.
function laneRoom(g: SoccerGame, from: Footballer, to: Footballer): number {
  let room = 99
  const dx = to.x - from.x
  const dy = to.y - from.y
  const length = Math.max(0.01, dx * dx + dy * dy)
  for (const o of g.men) {
    if (o.team === from.team) continue
    const u = clamp(((o.x - from.x) * dx + (o.y - from.y) * dy) / length, 0, 1)
    room = Math.min(room, Math.hypot(from.x + dx * u - o.x, from.y + dy * u - o.y))
  }
  return room
}

// Metres from the line to the middle of the goal to the nearest outfield opponent.
function shotLane(g: SoccerGame, m: Footballer, goalX: number): number {
  let room = 99
  const dx = goalX - m.x
  const dy = MID_Y - m.y
  const length = Math.max(0.01, dx * dx + dy * dy)
  for (const o of g.men) {
    if (o.team === m.team || o.keeper) continue
    const u = clamp(((o.x - m.x) * dx + (o.y - m.y) * dy) / length, 0, 1)
    room = Math.min(room, Math.hypot(m.x + dx * u - o.x, m.y + dy * u - o.y))
  }
  return room
}

function soccerRoom(g: SoccerGame, m: Footballer): number {
  let room = 99
  for (const o of g.men) if (o.team !== m.team) room = Math.min(room, gap(o, m))
  return room
}

function soccerKick(s: State, g: SoccerGame, from: number, to: number): boolean {
  const m = g.men[from]
  const r = g.men[to]
  const b = g.ball
  if (m === undefined || r === undefined || from === to) return false
  const d = gap(m, r)
  const speed = clamp(8 + d * 0.45, 9, 18)
  const lead = (d / speed) * 0.8
  const tx = r.x + r.vx * lead
  const ty = r.y + r.vy * lead
  const dd = Math.max(0.01, Math.hypot(tx - b.x, ty - b.y))
  b.vx = ((tx - b.x) / dd) * speed
  b.vy = ((ty - b.y) / dd) * speed
  b.holder = -1
  b.target = to
  b.last = from
  b.kickAt = s.t
  b.tried = 0
  b.shot = null
  return true
}

// The best pass from a man: open, up the pitch, a clear lane; the person's
// also leans the way he faces.
function soccerPassTarget(g: SoccerGame, from: number, facing: boolean): number {
  const m = g.men[from]
  if (m === undefined) return -1
  const forward = m.team === 0 ? 1 : -1
  let best = -1
  let score = -99
  g.men.forEach((r, i) => {
    if (i === from || r.team !== m.team || (r.keeper && !facing)) return
    const d = gap(m, r)
    if (d < 3) return
    const lane = laneRoom(g, m, r)
    const aim = facing ? (((r.x - m.x) * m.face[0] + (r.y - m.y) * m.face[1]) / d) * 3 : 0
    const value = Math.min(soccerRoom(g, r), 8) * 0.5 + (r.x - m.x) * forward * 0.12 - d * 0.05 - (lane < 1.6 ? 4 : 0) + aim - (r.keeper ? 3 : 0)
    if (value > score) {
      score = value
      best = i
    }
  })
  return best
}

function soccerShoot(s: State, g: SoccerGame, i: number, rnd: () => number): boolean {
  const m = g.men[i]
  const b = g.ball
  if (m === undefined || b.holder !== i) return false
  const goalX = soccerGoalX(m.team)
  const keeper = g.men[m.team === 0 ? 6 : 0]
  const far = Math.hypot(goalX - m.x, MID_Y - m.y)
  const aim = (keeper?.y ?? MID_Y) < MID_Y ? MID_Y + 2.2 : MID_Y - 2.2
  const pressed = soccerRoom(g, m) < 2 ? 1 : 0
  const cross = aim + bell(rnd) * (0.6 + far * 0.075 + pressed * 0.9)
  const dx = goalX - b.x
  const dy = cross - b.y
  const d = Math.max(0.01, Math.hypot(dx, dy))
  const speed = 20
  b.vx = (dx / d) * speed
  b.vy = (dy / d) * speed
  const time = Math.abs(dx) / Math.max(0.01, Math.abs(b.vx))
  const reach = Math.abs((keeper?.y ?? MID_Y) - cross) - 1.3
  const onTarget = Math.abs(cross - MID_Y) <= GOAL_HALF
  // A keeper who can get there saves the long ones more often than the close.
  b.shot = { team: m.team, cross, saved: onTarget && reach <= 5.5 * time * 0.85 && rnd() < clamp(0.3 + far * 0.03, 0.35, 0.85) }
  b.holder = -1
  b.last = i
  b.kickAt = s.t
  b.target = -1
  b.tried = 0
  return true
}

function soccerTackle(s: State, g: SoccerGame, rnd: () => number): boolean {
  const me = g.men[g.control]
  const holder = g.men[g.ball.holder]
  if (me === undefined || s.t - g.tackleAt < 500 || s.t < me.stun) return false
  g.tackleAt = s.t
  if (holder === undefined || holder.team === me.team || gap(me, holder) > 1.9) {
    me.stun = s.t + 250
    return true
  }
  if (rnd() < (holder.keeper ? 0.15 : 0.55)) {
    g.ball.holder = g.control
    holder.stun = s.t + 600
    g.news = "won it"
  } else me.stun = s.t + 500
  return true
}

// The man the person plays: whoever has it, whoever a pass is going to, else
// the nearest to the ball, held unless another is clearly nearer.
function soccerControl(g: SoccerGame): void {
  const b = g.ball
  const holder = g.men[b.holder]
  if (holder !== undefined && holder.team === 0 && !holder.keeper) {
    g.control = b.holder
    return
  }
  const meant = g.men[b.target]
  if (b.holder < 0 && meant !== undefined && meant.team === 0 && !meant.keeper) {
    g.control = b.target
    return
  }
  const nearest = nearestOf(g, 0, b)[0] ?? 5
  const current = g.men[g.control]
  const best = g.men[nearest]
  if (current === undefined || best === undefined || current.keeper || current.team !== 0 || gap(current, b) - gap(best, b) > 1.5) g.control = nearest
}

function keeperMove(g: SoccerGame, m: Footballer): void {
  const b = g.ball
  const goalX = m.team === 0 ? 0 : PITCH_L
  const lineX = m.team === 0 ? 1.2 : PITCH_L - 1.2
  if (b.shot !== null && b.shot.team !== m.team) return seek(m, lineX, b.shot.saved ? b.shot.cross : b.shot.cross + (b.shot.cross > m.y ? -1.6 : 1.6), 5.5, 40)
  if (b.holder < 0 && Math.abs(b.x - goalX) < 7 && Math.abs(b.y - MID_Y) < 8) return seek(m, b.x, b.y, 5.5)
  seek(m, lineX, MID_Y + clamp((b.y - MID_Y) * 0.4, -2.6, 2.6), 4)
}

// The computer's man on the ball: shoots in range, passes out of trouble,
// otherwise runs at goal round whoever is nearest.
function aiDribble(s: State, g: SoccerGame, m: Footballer, i: number, rnd: () => number): void {
  if (m.keeper) {
    coast(m)
    if (s.t - g.ball.kickAt > 900 && s.t - g.think > 300) {
      g.think = s.t
      soccerKick(s, g, i, soccerPassTarget(g, i, false))
    }
    return
  }
  const goalX = soccerGoalX(m.team)
  const toGoal = Math.hypot(goalX - m.x, MID_Y - m.y)
  let near: Footballer | undefined
  let close = 99
  for (const o of g.men) {
    if (o.team !== m.team && gap(o, m) < close) {
      close = gap(o, m)
      near = o
    }
  }
  if (s.t - g.think >= 320) {
    g.think = s.t
    const clear = shotLane(g, m, goalX) > 1.4
    if (toGoal < 15 && clear && Math.abs(m.y - MID_Y) < 11 && rnd() < (toGoal < 9 ? 0.45 : 0.16)) {
      soccerShoot(s, g, i, rnd)
      return
    }
    if ((close < 3 && rnd() < 0.55) || rnd() < 0.06) {
      const to = soccerPassTarget(g, i, false)
      if (to >= 0) {
        soccerKick(s, g, i, to)
        return
      }
    }
  }
  let wx = goalX - m.x
  let wy = MID_Y - m.y
  let d = Math.max(0.01, Math.hypot(wx, wy))
  wx /= d
  wy /= d
  if (near !== undefined && close < 5) {
    const w = ((5 - close) / 5) * 1.3
    wx += ((m.x - near.x) / Math.max(0.01, close)) * w
    wy += ((m.y - near.y) / Math.max(0.01, close)) * w
    d = Math.max(0.01, Math.hypot(wx, wy))
    wx /= d
    wy /= d
  }
  drive(m, wx * 5, wy * 5, 20)
}

function soccerAI(s: State, g: SoccerGame, m: Footballer, i: number, rnd: () => number): void {
  const b = g.ball
  if (i === b.holder) return aiDribble(s, g, m, i, rnd)
  if (m.keeper) return keeperMove(g, m)
  // A pass coming to him: he meets it.
  if (b.target === i && b.holder < 0) return seek(m, b.x + b.vx * 0.25, b.y + b.vy * 0.25, 6)
  const holder = g.men[b.holder]
  const ours = holder !== undefined && holder.team === m.team
  if (!ours) {
    const chasers = nearestOf(g, m.team, b)
    if (chasers[0] === i && m.team === 1) return seek(m, b.x + b.vx * 0.3, b.y + b.vy * 0.3, 5.6)
    if (chasers[1] === i && holder !== undefined) {
      const own = { x: soccerGoalX(1 - m.team), y: MID_Y }
      const d = Math.max(0.01, gap(holder, own))
      return seek(m, holder.x + ((own.x - holder.x) / d) * 4, holder.y + ((own.y - holder.y) / d) * 4, 5.4)
    }
  }
  const base = SOCCER_SHAPE[i % 6] ?? [20, 18]
  const forward = m.team === 0 ? 1 : -1
  const ownGoal = soccerGoalX(1 - m.team)
  if (!ours && (i % 6 === 1 || i % 6 === 2) && Math.abs(b.x - ownGoal) < PITCH_L / 2) {
    let mark: Footballer | undefined
    let close = 12
    for (const o of g.men) {
      if (o.team === m.team || o.keeper || g.men[b.holder] === o) continue
      const d = gap(o, m)
      if (d < close) {
        close = d
        mark = o
      }
    }
    if (mark !== undefined) return seek(m, mark.x + (ownGoal > mark.x ? 1.5 : -1.5), mark.y + (MID_Y - mark.y) * 0.15, 5.4)
  }
  let tx = (m.team === 0 ? base[0] : PITCH_L - base[0]) + (b.x - PITCH_L / 2) * 0.55
  if (ours) tx += forward * 5
  const ty = base[1] + (b.y - MID_Y) * 0.35
  seek(m, clamp(tx, 3, PITCH_L - 3), clamp(ty, 2, PITCH_W - 2), 5.2)
}

// The ball out of play: a throw-in, a corner, a goal kick, or a goal.
function soccerRestart(s: State, g: SoccerGame, team: number, x: number, y: number, keeper: boolean, news: string): void {
  const taker = keeper ? (team === 0 ? 0 : 6) : (nearestOf(g, team, { x, y })[0] ?? (team === 0 ? 5 : 11))
  const m = g.men[taker]
  if (m === undefined) return
  m.x = x
  m.y = y
  m.vx = 0
  m.vy = 0
  const b = g.ball
  b.holder = taker
  b.last = taker
  b.x = x
  b.y = y
  b.vx = 0
  b.vy = 0
  b.target = -1
  b.shot = null
  b.kickAt = s.t
  for (const o of g.men) {
    const d = gap(o, m)
    if (o.team === team || d >= 4) continue
    o.x = m.x + ((o.x - m.x) / Math.max(0.01, d)) * 4
    o.y = clamp(m.y + ((o.y - m.y) / Math.max(0.01, d)) * 4, 0.5, PITCH_W - 0.5)
  }
  g.phase = "restart"
  g.at = s.t
  g.news = news
}

function soccerOut(s: State, g: SoccerGame): void {
  const b = g.ball
  const lastTeam = g.men[b.last]?.team ?? 0
  if (b.y < 0 || b.y > PITCH_W) return soccerRestart(s, g, 1 - lastTeam, clamp(b.x, 1, PITCH_L - 1), b.y < 0 ? 0.3 : PITCH_W - 0.3, false, "throw-in")
  if (b.x >= 0 && b.x <= PITCH_L) return
  const defending = b.x > PITCH_L ? 1 : 0
  if (Math.abs(b.y - MID_Y) <= GOAL_HALF) {
    const scorer = 1 - defending
    addScore(g.score, scorer, 1)
    g.phase = "goal"
    g.at = s.t
    g.kicking = defending
    g.news = `GOAL! ${s.teams.labels[0]} ${g.score[0]} – ${g.score[1]} ${s.teams.labels[1]}`
    b.vx *= 0.2
    b.vy *= 0.2
    b.shot = null
    return
  }
  if (lastTeam === defending) return soccerRestart(s, g, 1 - defending, defending === 1 ? PITCH_L - 0.5 : 0.5, b.y < MID_Y ? 0.5 : PITCH_W - 0.5, false, "corner")
  soccerRestart(s, g, defending, defending === 1 ? PITCH_L - 4 : 4, MID_Y, true, "goal kick")
}

function soccerGameTick(s: State, g: SoccerGame, rnd: () => number): boolean {
  if (g.phase === "goal" || g.phase === "half") {
    if (s.t - g.at >= SOCCER_HOLD) soccerLineUp(g, g.kicking, s.t)
    return true
  }
  if (g.phase === "restart") {
    if (s.t - g.at >= RESTART_HOLD) g.phase = "play"
    return true
  }
  if (g.phase === "kickoff") {
    if (g.kicking === 1 && s.t - g.at >= 900) {
      g.phase = "play"
      soccerKick(s, g, 11, soccerPassTarget(g, 11, false))
    }
    return g.kicking === 1
  }
  if (g.phase !== "play") return false
  g.elapsed += TICK
  if (g.half === 1 && g.elapsed >= SOCCER_HALF) {
    g.half = 2
    g.phase = "half"
    g.at = s.t
    g.kicking = 1
    g.news = "half time"
    return true
  }
  if (g.elapsed >= 2 * SOCCER_HALF) {
    g.phase = "over"
    const [a, b] = g.score
    g.news = a === b ? `full time: ${a}–${b}, a draw` : `full time: ${s.teams.labels[a > b ? 0 : 1]} win ${Math.max(a, b)}–${Math.min(a, b)}`
    return true
  }
  soccerControl(g)
  const b = g.ball
  g.men.forEach((m, i) => {
    if (s.t < m.stun) coast(m)
    else if (i === g.control) {
      // A pass to him: he goes to meet it unless the arrows say otherwise.
      const meant = b.target === i && b.holder < 0
      if (meant && !(padLive(g.pad, s.t) && g.pad.at > b.kickAt)) seek(m, b.x + b.vx * 0.25, b.y + b.vy * 0.25, 6.3)
      else {
        const [px, py] = padDir(g.pad, s.t)
        const speed = b.holder === i ? 5.6 : 6.3
        drive(m, px * speed, py * speed, 40)
      }
    } else soccerAI(s, g, m, i, rnd)
    const v = Math.hypot(m.vx, m.vy)
    if (v > 0.5) m.face = [m.vx / v, m.vy / v]
    m.x = clamp(m.x, -1, PITCH_L + 1)
    m.y = clamp(m.y, -1, PITCH_W + 1)
  })
  // The ball: at the holder's feet, or rolling and slowing.
  const holder = g.men[b.holder]
  if (holder !== undefined) {
    b.x = holder.x + holder.face[0] * 0.7
    b.y = holder.y + holder.face[1] * 0.7
    b.vx = holder.vx
    b.vy = holder.vy
    b.last = b.holder
  } else {
    const speed = Math.hypot(b.vx, b.vy)
    const slower = Math.max(0, speed - 4.5 * DT)
    if (speed > 0) {
      b.vx *= slower / speed
      b.vy *= slower / speed
    }
    b.x += b.vx * DT
    b.y += b.vy * DT
    // A shot the keeper reaches is his.
    const shot = b.shot
    const keeper = shot === null ? undefined : g.men[shot.team === 0 ? 6 : 0]
    if (shot !== null && keeper !== undefined && shot.saved && Math.abs(b.x - keeper.x) < 1) {
      keeper.x = b.x
      keeper.y = b.y
      b.holder = shot.team === 0 ? 6 : 0
      b.kickAt = s.t
      b.shot = null
      b.target = -1
      g.news = "saved!"
      g.at = s.t
    }
  }
  // A loose ball goes to the first man to it; a hard one he may not hold.
  if (b.holder < 0) {
    let take = -1
    let close = 99
    const fast = Math.hypot(b.vx, b.vy) > 7
    g.men.forEach((m, i) => {
      if (s.t < m.stun || (i === b.last && s.t - b.kickAt < 300)) return
      if (m.keeper && b.shot !== null && b.shot.team !== m.team) return
      const d = gap(m, b)
      if (d > (m.keeper ? 1.6 : b.target === i ? 1.7 : 1.1)) return
      if (fast && b.target !== i) {
        const bit = 1 << i
        if ((b.tried & bit) !== 0) return
        b.tried |= bit
        if (rnd() > (b.shot !== null ? 0.25 : 0.4)) return
      }
      if (d < close) {
        close = d
        take = i
      }
    })
    if (take >= 0) {
      b.holder = take
      b.target = -1
      b.shot = null
      b.vx = 0
      b.vy = 0
      b.kickAt = s.t
    }
  } else {
    // The computer's tackles, and the person's teammates' now and then.
    const h = g.men[b.holder]
    if (h !== undefined && !h.keeper && s.t - g.aiTackleAt > 1200) {
      for (let j = 0; j < g.men.length; j++) {
        const o = g.men[j]
        if (o === undefined || o.team === h.team || o.keeper || j === g.control || s.t < o.stun || gap(o, h) > 1.2) continue
        g.aiTackleAt = s.t
        if (rnd() < (o.team === 1 ? 0.24 : 0.22)) {
          b.holder = j
          h.stun = s.t + 600
        } else o.stun = s.t + 400
        break
      }
    }
  }
  soccerOut(s, g)
  return true
}

const soccerMoving = (g: SoccerGame) => g.phase === "play" || g.phase === "goal" || g.phase === "half" || g.phase === "restart" || (g.phase === "kickoff" && g.kicking === 1)

function soccerGameKey(s: State, g: SoccerGame, key: string, rnd: () => number): boolean {
  if (g.phase === "over" || g.phase === "goal" || g.phase === "half" || g.phase === "restart") return false
  const arrow = arrowOf(key)
  if (g.phase === "kickoff") {
    if (g.kicking !== 0 || (arrow === undefined && !isPress(key) && key !== "s")) return false
    g.phase = "play"
  }
  if (arrow !== undefined) {
    padPress(g.pad, arrow, s.t)
    return true
  }
  const mine = g.ball.holder === g.control
  if (isPress(key)) {
    if (mine) return soccerKick(s, g, g.control, soccerPassTarget(g, g.control, true))
    return soccerTackle(s, g, rnd)
  }
  if (key === "s" && mine) return soccerShoot(s, g, g.control, rnd)
  if (key === "t" && !mine) return soccerTackle(s, g, rnd)
  return false
}

function soccerCam(g: SoccerGame, pw: number, ph: number): Cam {
  const k = Math.max(1.05, Math.min(pw / (PITCH_L + 4), ph / (PITCH_W + 4)))
  const halfW = pw / 2 / k
  const halfH = ph / 2 / k
  const cx = halfW * 2 >= PITCH_L + 4 ? PITCH_L / 2 : clamp(g.ball.x, halfW - 2, PITCH_L + 2 - halfW)
  const cy = halfH * 2 >= PITCH_W + 4 ? MID_Y : clamp(g.ball.y, halfH - 2, PITCH_W + 2 - halfH)
  return { k, cx: Math.round(cx * 4) / 4, cy: Math.round(cy * 4) / 4 }
}

// The pitch from above: mown bands, the lines, the boxes, the circle, the
// goals and their nets.
function soccerField(p: Pixels, look: PitchLook, cam: Cam): void {
  const { k } = cam
  const paint = 0.55 / k
  const near = (value: number, target: number) => Math.abs(value - target) < paint
  for (let py = 0; py < p.h; py++) {
    const wy = cam.cy + (py + 0.5 - p.h / 2) / k
    const ay = Math.abs(wy - MID_Y)
    for (let px = 0; px < p.w; px++) {
      const wx = cam.cx + (px + 0.5 - p.w / 2) / k
      const inside = wx >= 0 && wx <= PITCH_L && wy >= 0 && wy <= PITCH_W
      let color = inside ? (Math.floor(wy / 4) % 2 === 0 ? look.field : look.stripe) : look.grass
      const ex = Math.min(wx, PITCH_L - wx)
      if (ex < 0 && ex > -1.6 && ay <= GOAL_HALF) color = (px + py) % 2 === 0 ? NET : look.grass
      const isLine =
        ((near(wy, 0) || near(wy, PITCH_W)) && wx >= -paint && wx <= PITCH_L + paint) ||
        (near(ex, 0) && wy >= 0 && wy <= PITCH_W) ||
        (near(wx, PITCH_L / 2) && inside) ||
        near(Math.hypot(wx - PITCH_L / 2, wy - MID_Y), 5) ||
        (near(ex, 10) && ay <= 10) ||
        (near(ay, 10) && ex >= 0 && ex <= 10) ||
        (near(ex, 4) && ay <= 5) ||
        (near(ay, 5) && ex >= 0 && ex <= 4) ||
        (near(ay, GOAL_HALF) && ex <= 0 && ex >= -1.6) ||
        (near(ex, -1.6) && ay <= GOAL_HALF)
      if (isLine) color = LINE
      p.color[py * p.w + px] = color
    }
  }
}

function drawSoccerGame(p: Pixels, s: State, g: SoccerGame): void {
  const look = SOCCER_LOOKS[s.scene] ?? SOCCER_LOOKS.soccer ?? { grass: "#173b1e", field: "#22552a", stripe: "#26602f", keepers: ["#f0c93b", "#ad7bef"] }
  const cam = soccerCam(g, p.w, p.h)
  const X = (x: number) => p.w / 2 + (x - cam.cx) * cam.k
  const Y = (y: number) => p.h / 2 + (y - cam.cy) * cam.k
  still(p, `soccer game ${s.scene} ${p.w} ${p.h} ${cam.k.toFixed(3)} ${cam.cx} ${cam.cy}`, q => soccerField(q, look, cam))
  for (const at of [7, PITCH_L / 2, PITCH_L - 7]) plot(p, X(at), Y(MID_Y), LINE)
  const kits = [s.teams.home, s.teams.away]
  g.men.forEach(m => {
    const kit = kits[m.team] ?? s.teams.home
    const look2: Figure = { head: HAIR, side: m.keeper ? "#eef6f0" : kit[1], body: m.keeper ? (m.team === 0 ? look.keepers[0] : look.keepers[1]) : kit[0], legs: "#111315" }
    figure(p, X(m.x), Y(m.y), look2, true)
  })
  const b = g.ball
  const holder = g.men[b.holder]
  const controlled = g.men[g.control]
  if (holder !== undefined && b.holder !== g.control) ring(p, X(holder.x), Y(holder.y), HOLDER)
  if (controlled !== undefined && g.phase !== "over") ring(p, X(controlled.x), Y(controlled.y), RING)
  plot(p, X(b.x) + 0.6, Y(b.y) + 0.6, "#14361a")
  plot(p, X(b.x), Y(b.y), "#f8f8f2")
}

// ---------- Basketball: the game ----------

// Three on three at one basket, from above. On offense the person has the
// ball, ringed: the arrows move, space jumps and space again lets the shot go
// on the drill's meter, d drives at the rim, and a passes (1 or 2, or a click,
// to one teammate). On defense the person plays whichever defender is nearest
// the ball: space reaches for a steal, or for a block on a shooter. A basket
// or a defensive rebound sends the ball to the other side at the top. A
// fourteen-second shot clock and two halves of two minutes.

const HOOP: P2 = [0, 5.25]
export const SHOT_CLOCK = 14
export const BASKETBALL_HALF = 120
const HOOP_HOLD = 1300
const SPOTS_START: readonly P2[] = [[0, 28], [-15, 19], [15, 19]]
const SPOTS_MORE: readonly P2[] = [[-21, 5], [21, 5], [-8, 17], [8, 17], [0, 27], [-15, 19], [15, 19], [-5, 9], [5, 9]]

type Hooper = Mover & { team: number; stun: number; spot: P2; spotAt: number }
type HoopBall = { fromX: number; fromY: number; toX: number; toY: number; at: number; ms: number; kind: "held" | "pass" | "shot" | "loose"; target: number; made: boolean; points: number; label: string; team: number }

export type BasketballGame = {
  phase: "check" | "live" | "made" | "half" | "over"
  men: Hooper[]
  offense: number
  holder: number
  ball: HoopBall
  score: [number, number]
  clock: number
  shotClock: number
  half: number
  control: number
  pad: Pad
  rise: number
  riseMs: number
  value: number
  shownAt: number
  driveUntil: number
  next: number
  at: number
  news: string
  newsAt: number
  think: number
}

function newBasketballGame(setup: unknown): BasketballGame {
  const men: Hooper[] = []
  for (let i = 0; i < 6; i++) men.push({ x: 0, y: 0, vx: 0, vy: 0, team: i < 3 ? 0 : 1, stun: 0, spot: [0, 20], spotAt: 0 })
  const g: BasketballGame = {
    phase: "check",
    men,
    offense: 0,
    holder: 0,
    ball: { fromX: 0, fromY: 0, toX: 0, toY: 0, at: 0, ms: 0, kind: "held", target: -1, made: false, points: 2, label: "", team: 0 },
    score: [0, 0],
    clock: BASKETBALL_HALF,
    shotClock: SHOT_CLOCK,
    half: 1,
    control: 0,
    pad: newPad(),
    rise: -1,
    riseMs: 800,
    value: 0,
    shownAt: -99999,
    driveUntil: 0,
    next: 0,
    at: 0,
    news: "",
    newsAt: -99999,
    think: 0,
  }
  let team = 0
  let at: P2 | undefined
  if (setup !== null && typeof setup === "object" && !Array.isArray(setup)) {
    const v = setup as Record<string, unknown>
    if (Array.isArray(v.score)) g.score = [Number(v.score[0]) || 0, Number(v.score[1]) || 0]
    if (typeof v.clock === "number") g.clock = clamp(v.clock, 1, BASKETBALL_HALF)
    if (v.offense === 1) team = 1
    if (Array.isArray(v.at) && typeof v.at[0] === "number" && typeof v.at[1] === "number") at = [v.at[0], v.at[1]]
  }
  hoopCheck(g, team, 0)
  // A test sets the ball handler somewhere on the floor, the defense back.
  if (at !== undefined) {
    const m = g.men[g.holder]
    if (m !== undefined) {
      m.x = at[0]
      m.y = at[1]
      g.men.forEach(o => {
        if (o.team !== m.team) o.y = Math.max(o.y, at[1] + 12)
      })
    }
  }
  return g
}

// Check ball: the offense at its spots, the handler at the top, each man
// guarded.
function hoopCheck(g: BasketballGame, team: number, t: number): void {
  g.offense = team
  g.men.forEach((m, i) => {
    const spot = SPOTS_START[i % 3] ?? [0, 28]
    if (m.team === team) {
      m.x = spot[0]
      m.y = spot[1]
    } else {
      const d = Math.max(0.01, Math.hypot(spot[0] - HOOP[0], spot[1] - HOOP[1]))
      m.x = spot[0] + ((HOOP[0] - spot[0]) / d) * 4
      m.y = spot[1] + ((HOOP[1] - spot[1]) / d) * 4
    }
    m.vx = 0
    m.vy = 0
    m.stun = 0
    m.spot = [spot[0], spot[1]]
    m.spotAt = t
  })
  g.holder = team === 0 ? 0 : 3
  g.ball.kind = "held"
  g.ball.target = -1
  g.shotClock = SHOT_CLOCK
  g.rise = -1
  g.driveUntil = 0
  g.phase = "check"
  g.at = t
  g.control = 0
  g.pad = newPad()
}

const hoopGap = (m: { x: number; y: number }) => Math.hypot(m.x - HOOP[0], m.y - HOOP[1])
export const isThree = (x: number, y: number) => (Math.abs(x) > 22 && y < 14.2) || Math.hypot(x - HOOP[0], y - HOOP[1]) > 23.75
const guardOf = (i: number) => (i < 3 ? i + 3 : i - 3)

function hoopRoom(g: BasketballGame, m: Hooper): number {
  let room = 99
  for (const o of g.men) if (o.team !== m.team && o.stun <= 0) room = Math.min(room, gap(o, m))
  return room
}

function hoopNews(s: State, g: BasketballGame, text: string): void {
  g.news = text
  g.newsAt = s.t
}

// A turnover or a defensive board: a moment, then check ball the other way.
function hoopChange(s: State, g: BasketballGame, team: number, text: string): void {
  hoopNews(s, g, text)
  g.next = team
  g.phase = "made"
  g.at = s.t
  g.holder = -1
  g.rise = -1
}

function hoopShot(s: State, g: BasketballGame, i: number, good: boolean, label: string, rnd: () => number): void {
  const m = g.men[i]
  if (m === undefined) return
  const d = hoopGap(m)
  const three = isThree(m.x, m.y)
  const contest = hoopRoom(g, m)
  const base = d < 7 ? 0.9 : d < 16 ? 0.84 : three ? 0.74 : 0.79
  const penalty = contest < 3 ? 0.3 : contest < 5.5 ? 0.14 : 0
  const made = rnd() < (good ? base - penalty : 0.06)
  g.ball = {
    fromX: m.x,
    fromY: m.y,
    toX: HOOP[0],
    toY: HOOP[1],
    at: s.t,
    ms: 600 + d * 14,
    kind: "shot",
    target: -1,
    made,
    points: three ? 3 : 2,
    label: made ? (good ? label : "lucky bounce") : good ? (contest < 3 ? "contested, off the rim" : "rims out") : label,
    team: m.team,
  }
  g.holder = -1
  g.rise = -1
  g.driveUntil = 0
}

function hoopPass(s: State, g: BasketballGame, to: number, rnd: () => number): boolean {
  const from = g.men[g.holder]
  const r = g.men[to]
  if (from === undefined || r === undefined || to === g.holder || r.team !== from.team || g.rise >= 0) return false
  const d = gap(from, r)
  // A defender in the lane may pick it off.
  let thief = -1
  g.men.forEach((o, j) => {
    if (o.team === from.team || s.t < o.stun) return
    const dx = r.x - from.x
    const dy = r.y - from.y
    const u = clamp(((o.x - from.x) * dx + (o.y - from.y) * dy) / Math.max(0.01, dx * dx + dy * dy), 0.15, 0.9)
    if (Math.hypot(from.x + dx * u - o.x, from.y + dy * u - o.y) < 2 && rnd() < 0.3) thief = j
  })
  g.ball = { fromX: from.x, fromY: from.y, toX: r.x, toY: r.y, at: s.t, ms: Math.max(180, (d / 40) * 1000), kind: "pass", target: thief >= 0 ? thief : to, made: false, points: 2, label: "", team: from.team }
  g.holder = -1
  g.driveUntil = 0
  return true
}

function bestTeammate(g: BasketballGame, i: number): number {
  const m = g.men[i]
  let best = -1
  let room = -1
  g.men.forEach((r, j) => {
    if (m === undefined || j === i || r.team !== m.team) return
    const open = hoopRoom(g, r) - hoopGap(r) * 0.05
    if (open > room) {
      room = open
      best = j
    }
  })
  return best
}

// The person's two teammates, by the number pressed.
const teammates = (g: BasketballGame) => g.men.map((m, i) => i).filter(i => i !== g.holder && g.men[i]?.team === 0)

function hoopRelease(s: State, g: BasketballGame, rnd: () => number): void {
  const value = clamp((s.t - g.rise) / g.riseMs, 0, 1)
  const timing = shotResult(value)
  g.value = value
  g.shownAt = s.t
  hoopShot(s, g, g.holder, timing.made, timing.label, rnd)
}

function hoopEnd(s: State, g: BasketballGame): boolean {
  if (g.clock > 0) return false
  if (g.half === 1) {
    g.half = 2
    g.clock = BASKETBALL_HALF
    hoopChange(s, g, 1, "end of the half")
    g.phase = "half"
    return true
  }
  g.phase = "over"
  const [a, b] = g.score
  g.news = a === b ? `final: ${a} all` : `final: ${s.teams.labels[a > b ? 0 : 1]} win ${Math.max(a, b)} to ${Math.min(a, b)}`
  g.newsAt = s.t
  return true
}

function basketballGameTick(s: State, g: BasketballGame, rnd: () => number): boolean {
  if (g.phase === "made" || g.phase === "half") {
    if (s.t - g.at >= HOOP_HOLD) hoopCheck(g, g.next, s.t)
    return true
  }
  if (g.phase === "check") {
    if (g.offense === 1 && s.t - g.at >= 900) g.phase = "live"
    return g.offense === 1
  }
  if (g.phase !== "live") return false
  const b = g.ball
  const inAir = b.kind === "shot" || b.kind === "pass"
  g.clock = Math.max(0, g.clock - DT)
  if (!inAir) g.shotClock = Math.max(0, g.shotClock - DT)
  if (!inAir && hoopEnd(s, g)) return true
  if (!inAir && g.shotClock <= 0 && b.kind === "held") {
    hoopChange(s, g, 1 - g.offense, "shot clock violation")
    return true
  }
  // The ball in the air comes down.
  if (inAir && s.t - b.at >= b.ms) {
    if (b.kind === "pass") {
      const r = g.men[b.target]
      g.holder = b.target
      b.kind = "held"
      if (r !== undefined && r.team !== g.offense) {
        hoopChange(s, g, r.team, "picked off")
        return true
      }
    } else if (b.made) {
      addScore(g.score, b.team, b.points)
      hoopNews(s, g, `${b.label} · ${b.points}`)
      g.next = 1 - b.team
      g.phase = "made"
      g.at = s.t
      return true
    } else {
      // Off the rim, out toward the floor.
      const a = rnd() * Math.PI
      const r = 5 + rnd() * 7
      g.ball = { fromX: HOOP[0], fromY: HOOP[1], toX: HOOP[0] + Math.cos(a) * r, toY: HOOP[1] + Math.sin(a) * r, at: s.t, ms: 500, kind: "loose", target: -1, made: false, points: 2, label: b.label, team: b.team }
      hoopNews(s, g, b.label)
    }
  }
  // The person's man on defense: the defender nearest the ball.
  const ballAt = hoopBallAt(g, s.t)
  if (g.offense === 1) {
    let best = g.control
    let close = 99
    g.men.forEach((m, i) => {
      if (m.team === 0 && gap(m, ballAt) < close) {
        close = gap(m, ballAt)
        best = i
      }
    })
    const current = g.men[g.control]
    if (current === undefined || current.team !== 0 || gap(current, ballAt) - close > 2.5) g.control = best
  } else if (g.holder >= 0 && g.men[g.holder]?.team === 0) g.control = g.holder
  else if (b.kind === "pass" && g.men[b.target]?.team === 0) g.control = b.target
  // Everyone moves.
  g.men.forEach((m, i) => {
    if (s.t < m.stun) return coast(m)
    if (i === g.holder) return hoopHandler(s, g, m, i, rnd)
    if (b.kind === "loose") {
      const near = nearestHooper(g, m.team, { x: b.toX, y: b.toY })
      if (near === i || gap(m, { x: b.toX, y: b.toY }) < 8) return seek(m, b.toX, b.toY, 13)
    }
    if (i === g.control && padLive(g.pad, s.t)) {
      const [px, py] = padDir(g.pad, s.t)
      return drive(m, px * 13, py * 13, 60)
    }
    if (m.team !== g.offense) {
      // Defense: between his man and the rim, tighter on the ball.
      const man = g.men[guardOf(i)]
      if (man === undefined) return coast(m)
      const onBall = guardOf(i) === g.holder
      const d = Math.max(0.01, hoopGap(man))
      const slow = onBall && s.t < g.driveUntil && s.t > g.driveUntil - 700 ? 0.55 : 1
      return seek(m, man.x + ((HOOP[0] - man.x) / d) * (onBall ? 3 : 5.5), man.y + ((HOOP[1] - man.y) / d) * (onBall ? 3 : 5.5), 12.5 * slow, 60)
    }
    // Offense without the ball: to a spot, a new one now and then, a cut.
    if (s.t - m.spotAt > 2600 + rnd() * 1800) {
      m.spotAt = s.t
      m.spot = [...(SPOTS_MORE[Math.floor(rnd() * SPOTS_MORE.length)] ?? [0, 27])] as P2
    }
    seek(m, m.spot[0], m.spot[1], 11, 50)
  })
  for (const m of g.men) {
    m.x = clamp(m.x, -24.5, 24.5)
    m.y = clamp(m.y, 0.5, 46)
  }
  // A loose ball on the floor goes to the first man to it.
  if (b.kind === "loose" && s.t - b.at >= b.ms * 0.7) {
    let take = -1
    let close = 2.2
    g.men.forEach((m, i) => {
      const d = gap(m, { x: b.toX, y: b.toY }) - (m.team !== g.offense ? 0.6 : 0)
      if (d < close && s.t >= m.stun) {
        close = d
        take = i
      }
    })
    const taker = g.men[take]
    if (taker !== undefined) {
      if (taker.team === g.offense) {
        g.holder = take
        b.kind = "held"
        g.shotClock = SHOT_CLOCK
        hoopNews(s, g, "offensive rebound")
      } else hoopChange(s, g, taker.team, `rebound · ${s.teams.labels[taker.team === 0 ? 0 : 1]} ball`)
    }
  }
  // The computer's hands on the person's dribble.
  const h = g.men[g.holder]
  if (h !== undefined && h.team === 0 && g.rise < 0) {
    const guard = g.men[guardOf(g.holder)]
    if (guard !== undefined && s.t >= guard.stun && gap(guard, h) < 2.2 && rnd() < 0.004) hoopChange(s, g, 1, "stolen")
  }
  return true
}

function nearestHooper(g: BasketballGame, team: number, to: { x: number; y: number }): number {
  let best = -1
  let close = 99
  g.men.forEach((m, i) => {
    if (m.team === team && gap(m, to) < close) {
      close = gap(m, to)
      best = i
    }
  })
  return best
}

// Where the ball is now: in hand, or along its flight.
function hoopBallAt(g: BasketballGame, t: number): { x: number; y: number; z: number } {
  const h = g.men[g.holder]
  const b = g.ball
  if (h !== undefined && b.kind === "held") return { x: h.x + 1.2, y: h.y, z: 3 }
  const u = clamp((t - b.at) / Math.max(1, b.ms), 0, 1)
  const x = b.fromX + (b.toX - b.fromX) * u
  const y = b.fromY + (b.toY - b.fromY) * u
  const z = b.kind === "shot" ? 8 + 2 * u + 4 * 9 * u * (1 - u) : b.kind === "pass" ? 5 : Math.max(0, 10 * (1 - u))
  return { x, y, z }
}

// The man with the ball: the person's (the arrows, the drive, the jump) or the
// computer's (it shoots open looks and layups, drives past a beaten man,
// passes out of pressure).
function hoopHandler(s: State, g: BasketballGame, m: Hooper, i: number, rnd: () => number): void {
  if (g.rise >= 0) {
    coast(m)
    if (m.team === 0 && s.t - g.rise >= g.riseMs * 1.15) hoopRelease(s, g, rnd)
    if (m.team === 1 && s.t - g.rise >= g.riseMs) hoopShot(s, g, i, rnd() < 0.8, rnd() < 0.5 ? "swish" : "in off the rim", rnd)
    return
  }
  const driving = s.t < g.driveUntil
  if (driving && hoopGap(m) < 6.5) {
    hoopShot(s, g, i, true, "layup", rnd)
    return
  }
  if (m.team === 0) {
    const [px, py] = padDir(g.pad, s.t)
    if (driving) {
      const d = Math.max(0.01, hoopGap(m))
      return drive(m, ((HOOP[0] - m.x) / d) * 18 + px * 5, ((HOOP[1] - m.y) / d) * 18 + py * 5, 80)
    }
    return drive(m, px * 12, py * 12, 60)
  }
  const d = hoopGap(m)
  const contest = hoopRoom(g, m)
  if (s.t - g.think >= 300 && !driving) {
    g.think = s.t
    if (g.shotClock < 2.5 || (contest > 6 && d < 25 && rnd() < 0.5) || (contest > 4 && d < 16 && rnd() < 0.3)) {
      g.rise = s.t
      g.riseMs = 650
      return coast(m)
    }
    if (contest < 3.5 && rnd() < 0.45) {
      const to = bestTeammate(g, i)
      if (to >= 0 && hoopPass(s, g, to, rnd)) return
    }
    const guard = g.men[guardOf(i)]
    if ((guard !== undefined && hoopGap(guard) > d + 1) || rnd() < 0.12) g.driveUntil = s.t + 900
  }
  if (s.t < g.driveUntil) {
    const dd = Math.max(0.01, d)
    return drive(m, ((HOOP[0] - m.x) / dd) * 17, ((HOOP[1] - m.y) / dd) * 17, 80)
  }
  if (s.t - m.spotAt > 2200) {
    m.spotAt = s.t
    m.spot = [...(SPOTS_MORE[Math.floor(rnd() * SPOTS_MORE.length)] ?? [0, 27])] as P2
  }
  seek(m, m.spot[0], m.spot[1], 10, 40)
}

const basketballMoving = (g: BasketballGame) => g.phase === "live" || g.phase === "made" || g.phase === "half" || (g.phase === "check" && g.offense === 1)

function basketballGameKey(s: State, g: BasketballGame, key: string, rnd: () => number): boolean {
  if (g.phase === "made" || g.phase === "half" || g.phase === "over") return false
  const arrow = arrowOf(key)
  if (g.phase === "check") {
    if (g.offense !== 0 || (arrow === undefined && !isPress(key) && key !== "a" && key !== "d" && !isDigit(key))) return false
    g.phase = "live"
    if (isPress(key)) return true
  }
  if (arrow !== undefined) {
    padPress(g.pad, arrow, s.t)
    return true
  }
  const me = g.men[g.control]
  if (me === undefined) return false
  if (g.offense === 0 && g.holder === g.control) {
    if (isPress(key)) {
      if (g.rise < 0) {
        g.rise = s.t
        g.riseMs = Math.round(700 + hoopGap(me) * 8)
        g.driveUntil = 0
      } else hoopRelease(s, g, rnd)
      return true
    }
    if (g.rise >= 0) return false
    if (key === "d") {
      g.driveUntil = s.t + 1000
      return true
    }
    if (key === "a") return hoopPass(s, g, bestTeammate(g, g.holder), rnd)
    if (isDigit(key)) {
      const to = teammates(g)[Number(key) - 1]
      return to !== undefined && hoopPass(s, g, to, rnd)
    }
    return false
  }
  // Defense: a block on a rising shooter, else a reach for the ball.
  if (g.offense === 1 && isPress(key) && s.t >= me.stun) {
    const h = g.men[g.holder]
    if (h === undefined) return false
    if (g.rise >= 0 && gap(me, h) < 4.5) {
      if (rnd() < 0.35) {
        const a = rnd() * Math.PI
        g.ball = { fromX: h.x, fromY: h.y, toX: clamp(h.x + Math.cos(a) * 8, -23, 23), toY: clamp(h.y + Math.sin(a) * 8, 1, 40), at: s.t, ms: 500, kind: "loose", target: -1, made: false, points: 2, label: "", team: 1 }
        g.holder = -1
        g.rise = -1
        hoopNews(s, g, "blocked!")
      } else me.stun = s.t + 400
      return true
    }
    if (gap(me, h) < 3) {
      if (rnd() < 0.28) hoopChange(s, g, 0, "stolen!")
      else me.stun = s.t + 500
      return true
    }
    me.stun = s.t + 200
    return true
  }
  return false
}

function drawBasketballGame(p: Pixels, s: State, g: BasketballGame, labels: Label[]): void {
  const top = -3
  const k = Math.min(p.h / 40, p.w / 52)
  const cx = p.w / 2
  const X = (x: number) => cx + x * k
  const Y = (y: number) => (y - top) * k
  still(p, `basketball game ${p.w} ${p.h}`, q => basketballCourt(q, k, top, cx))
  const kits = [s.teams.home, s.teams.away]
  g.men.forEach(m => {
    const kit = kits[m.team] ?? s.teams.home
    figure(p, X(m.x), Y(m.y), { head: COURT.hair, side: COURT.skin, body: kit[0], legs: kit[1] }, true)
  })
  const holder = g.men[g.holder]
  const controlled = g.men[g.control]
  if (holder !== undefined && g.holder !== g.control) ring(p, X(holder.x), Y(holder.y), COURT_HOLDER)
  if (controlled !== undefined && g.phase !== "over") ring(p, X(controlled.x), Y(controlled.y), COURT_RING)
  // The ball: dribbled at the handler's side, or along its flight over its
  // shadow, larger the higher it is.
  const ball = hoopBallAt(g, s.t)
  const bounce = holder !== undefined && g.ball.kind === "held" && g.rise < 0 ? Math.floor(s.t / 180) % 2 : 0
  const bx = X(ball.x)
  const by = Y(ball.y) + bounce
  if (holder === undefined) plot(p, bx + ball.z * 0.12, by + ball.z * 0.12, COURT.shadow)
  disc(p, bx, by - (holder === undefined ? ball.z * 0.15 : 0), Math.max(0.6, (0.6 + ball.z * 0.02) * k), COURT.ball)
  // The jump meter while the person shoots.
  if (g.rise >= 0 && holder?.team === 0) meter(p, p.w - 4, Math.round(p.h * 0.15), Math.round(p.h * 0.9), JUMP_BANDS, clamp((s.t - g.rise) / g.riseMs, 0, 1))
  else if (s.t - g.shownAt < 900) meter(p, p.w - 4, Math.round(p.h * 0.15), Math.round(p.h * 0.9), JUMP_BANDS, g.value)
  // The teammates' numbers while the person has the ball.
  if (g.phase === "live" && g.holder === g.control && g.offense === 0 && g.rise < 0) {
    teammates(g).forEach((i, n) => {
      const m = g.men[i]
      if (m === undefined) return
      const px = Math.round(X(m.x)) + 2
      const py = Y(m.y)
      if (px >= 0 && px < p.w && py >= 0 && py < p.h) labels.push({ x: px, y: 1 + Math.floor(py / 2), text: String(n + 1), color: "#ffffff", bg: "#1b1f2a", bold: true })
    })
  }
}

// ---------- Baseball: the game ----------

// Three innings. The person bats first: space swings on the drill's timing
// (early pulls it, late pushes it, and a pitch outside the box is hard to
// square up), and on a hit → sends every runner for an extra base. Then the
// person pitches: 1, 2 or 3 picks the pitch, the arrows a spot in or out of
// the zone, space throws, and the computer's hitter, who sits on the speed he
// saw last, swings or takes.

export const INNINGS = 3
const MOST_INNINGS = 9
const RESULT_TIME = 1100
const SWITCH_TIME = 1600

export type PlayKind = "single" | "double" | "triple" | "homer" | "fly out" | "line out" | "pop out" | "ground out" | "foul" | "miss"
export type BattedBall = { kind: PlayKind; distance: number; spray: number; apex: number; ms: number }

// A swing `error` ms from the moment it should meet the ball, at a pitch high
// (row -1), at the belt (0) or low (1): square on, hard contact and extra
// bases; a little off, a single or a fly out; more, a grounder or a pop-up;
// then a foul; then nothing.
export function contact(error: number, row: number, rnd: () => number): BattedBall {
  const off = Math.abs(error)
  const spray = clamp(error / 160, -0.7, 0.7)
  const r = rnd()
  const lift = row < 0 ? 0.1 : row > 0 ? -0.1 : 0
  // Even a ball hit square is caught now and then.
  let kind: PlayKind
  if (off <= 20) kind = r < 0.28 + lift ? "homer" : r < 0.32 + lift ? "triple" : r < 0.5 ? "double" : r < 0.72 ? "single" : r < 0.85 ? "line out" : "fly out"
  else if (off <= 45) kind = r < 0.03 ? "homer" : r < 0.11 ? "double" : r < 0.35 ? "single" : r < 0.7 + lift ? "fly out" : r < 0.82 ? "line out" : "ground out"
  else if (off <= 80) kind = r < 0.14 ? "single" : r < 0.32 + lift ? "pop out" : r < 0.48 + lift ? "fly out" : "ground out"
  else if (off <= 120) kind = "foul"
  else kind = "miss"
  // Feet, the peak's height and the ms it takes.
  const shape: Record<PlayKind, [number, number, number]> = {
    homer: [400 + (20 - Math.min(20, off)) * 2, 120, 2300],
    triple: [345, 60, 2100],
    double: [305, 55, 1900],
    single: [off <= 45 ? 210 : 140, off <= 45 ? 30 : 3, 1500],
    "fly out": [300, 100, 2100],
    "line out": [190, 25, 1100],
    "pop out": [110, 110, 1900],
    "ground out": [100, 2, 1000],
    foul: [180, 60, 1300],
    miss: [0, 0, 0],
  }
  const [distance, apex, ms] = shape[kind]
  const way = kind === "foul" ? Math.sign(error || 1) * 0.98 : kind === "double" || kind === "triple" ? clamp(spray * 1.4 + (spray >= 0 ? 0.2 : -0.2), -0.7, 0.7) : spray
  return { kind, distance, spray: way, apex, ms }
}

export type Bases = [boolean, boolean, boolean]

// Every runner and the batter `n` bases on: who scores, who stands where.
export function advance(bases: Bases, n: number, batter: boolean): { bases: Bases; runs: number } {
  const next: Bases = [false, false, false]
  let runs = 0
  const move = (from: number) => {
    const to = from + n
    if (to >= 4) runs++
    else next[to - 1] = true
  }
  for (let base = 3; base >= 1; base--) if (bases[base - 1]) move(base)
  if (batter) move(0)
  return { bases: next, runs }
}

// A walk: only the runners forced along move.
export function walk(bases: Bases): { bases: Bases; runs: number } {
  const [a, b, c] = bases
  if (!a) return { bases: [true, b, c], runs: 0 }
  if (!b) return { bases: [true, true, c], runs: 0 }
  if (!c) return { bases: [true, true, true], runs: 0 }
  return { bases: [true, true, true], runs: 1 }
}

// What a ball in play does: the bases after it, the runs, the outs, and each
// runner's way round (from base, to base) for the drawing.
type Outcome = { bases: Bases; runs: number; outs: number; note: string; paths: P2[] }

export type BaseballGame = {
  phase: "ready" | "aim" | "windup" | "pitch" | "hit" | "result" | "switch" | "over"
  // 0 while the person bats, 1 while the computer does.
  half: number
  inning: number
  outs: number
  balls: number
  strikes: number
  bases: Bases
  score: [number, number]
  kind: Pitch
  col: number
  row: number
  from: number
  choice: Pitch
  aim: P2
  release: number
  swungAt: number
  at: number
  hit: BattedBall | null
  send: boolean
  roll: number
  pending: Outcome | null
  aiSwing: number
  expect: Pitch
  note: string
  // The at-bat is over: the next pitch is a new batter's.
  fresh: boolean
}

function newBaseballGame(setup: unknown): BaseballGame {
  const g: BaseballGame = {
    phase: "ready",
    half: 0,
    inning: 1,
    outs: 0,
    balls: 0,
    strikes: 0,
    bases: [false, false, false],
    score: [0, 0],
    kind: "fastball",
    col: 0,
    row: 0,
    from: 0,
    choice: "fastball",
    aim: [0, 0],
    release: 0,
    swungAt: -1,
    at: 0,
    hit: null,
    send: false,
    roll: 0,
    pending: null,
    aiSwing: -1,
    expect: "fastball",
    note: "",
    fresh: true,
  }
  if (setup !== null && typeof setup === "object" && !Array.isArray(setup)) {
    const v = setup as Record<string, unknown>
    if (v.half === 1) {
      g.half = 1
      g.phase = "aim"
    }
    if (typeof v.inning === "number") g.inning = clamp(Math.round(v.inning), 1, MOST_INNINGS)
    if (typeof v.outs === "number") g.outs = clamp(Math.round(v.outs), 0, 2)
    if (Array.isArray(v.bases)) g.bases = [v.bases[0] === true || v.bases[0] === 1, v.bases[1] === true || v.bases[1] === 1, v.bases[2] === true || v.bases[2] === 1]
    if (Array.isArray(v.score)) g.score = [Number(v.score[0]) || 0, Number(v.score[1]) || 0]
  }
  return g
}

const inZone = (col: number, row: number) => Math.abs(col) <= 1 && Math.abs(row) <= 1
const laneOf = (col: number) => clamp(col, -1, 1)

// The computer's pitch: mostly fastballs, strikes when behind in the count,
// wider when ahead.
function aiPitch(g: BaseballGame, rnd: () => number): void {
  const r = rnd()
  g.kind = g.balls === 3 ? "fastball" : r < 0.5 ? "fastball" : r < 0.75 ? "changeup" : "curve"
  const strike = g.balls === 3 ? 0.85 : g.strikes === 2 && g.balls === 0 ? 0.35 : 0.6
  if (rnd() < strike) {
    g.col = Math.floor(rnd() * 3) - 1
    g.row = Math.floor(rnd() * 3) - 1
  } else if (rnd() < 0.5) {
    g.col = rnd() < 0.5 ? -2 : 2
    g.row = Math.floor(rnd() * 3) - 1
  } else {
    g.col = Math.floor(rnd() * 3) - 1
    g.row = rnd() < 0.5 ? -2 : 2
  }
}

function startPitch(s: State, g: BaseballGame, rnd: () => number): void {
  if (g.half === 0) aiPitch(g, rnd)
  else {
    g.kind = g.choice
    g.col = g.aim[0]
    g.row = g.aim[1]
    // Not every pitch goes where it was meant to.
    const miss = g.kind === "fastball" ? 0.18 : g.kind === "changeup" ? 0.24 : 0.3
    if (rnd() < miss) {
      if (rnd() < 0.5) g.col = clamp(g.col + (rnd() < 0.5 ? -1 : 1), -2, 2)
      else g.row = clamp(g.row + (rnd() < 0.5 ? -1 : 1), -2, 2)
    }
  }
  g.from = g.kind === "curve" ? clamp(g.col + (rnd() < 0.5 ? -1 : 1), -2, 2) : g.col
  if (g.fresh) {
    g.balls = 0
    g.strikes = 0
    g.fresh = false
  }
  g.phase = "windup"
  g.at = s.t
  g.swungAt = -1
  g.hit = null
  g.send = false
  g.pending = null
  g.aiSwing = -1
  g.note = ""
}

// The computer at the plate: it swings at strikes, chases some, more with
// two strikes, and times its swing to the pitch it is sitting on.
function aiDecide(g: BaseballGame, rnd: () => number): void {
  const center = g.col === 0 && g.row === 0
  const two = g.strikes === 2 ? 0.12 : 0
  const chance = inZone(g.col, g.row) ? (center ? 0.85 : 0.68) + two : 0.25 + two * 1.5 - (g.balls === 3 ? 0.12 : 0)
  if (rnd() >= chance) {
    g.aiSwing = -1
    return
  }
  const lane = laneOf(g.col)
  const fooled = (idealSwing(g.expect, lane) - idealSwing(g.kind, lane)) * 0.6
  const spread = 70 + Math.abs(g.col) * 20 + Math.abs(g.row) * 20 + (g.kind === "curve" ? 30 : 0)
  g.aiSwing = Math.max(120, idealSwing(g.kind, lane) + fooled + bell(rnd) * spread)
}

// The swing meets the pitch, or misses it.
function batSwing(s: State, g: BaseballGame, error: number, rnd: () => number): void {
  const outside = !inZone(g.col, g.row)
  const hit = contact(error + (outside ? Math.sign(error || 1) * 55 : 0), clamp(g.row, -1, 1), rnd)
  g.swungAt = s.t
  if (hit.kind === "miss") return
  g.hit = hit
  g.phase = "hit"
  g.at = s.t
  g.roll = rnd()
  g.pending = hit.kind === "foul" ? null : outcomeOf(g, hit, false, rnd)
}

const HIT_NAMES: Partial<Record<PlayKind, string>> = { single: "single", double: "double", triple: "triple" }

function outcomeOf(g: BaseballGame, hit: BattedBall, send: boolean, rnd: () => number): Outcome {
  const bases = g.bases
  const paths = (n: number, batter: boolean): P2[] => {
    const out: P2[] = []
    for (let base = 3; base >= 1; base--) if (bases[base - 1]) out.push([base, Math.min(4, base + n)])
    if (batter) out.push([0, Math.min(4, n)])
    return out
  }
  if (hit.kind === "homer") {
    const r = advance(bases, 4, true)
    return { ...r, outs: 0, note: r.runs > 1 ? `home run, ${r.runs} score` : "home run", paths: paths(4, true) }
  }
  const n = hit.kind === "single" ? 1 : hit.kind === "double" ? 2 : hit.kind === "triple" ? 3 : 0
  if (n > 0) {
    const plain = advance(bases, n, true)
    const name = HIT_NAMES[hit.kind] ?? "hit"
    if (!send || n >= 3) return { ...plain, outs: 0, note: plain.runs > 0 ? `${name}, ${plain.runs} score` : name, paths: paths(n, true) }
    const extra = advance(bases, n + 1, true)
    const way = paths(n + 1, true)
    if (g.roll < (n === 1 ? 0.6 : 0.5)) return { ...extra, outs: 0, note: `${name}, and an extra base${extra.runs > 0 ? `, ${extra.runs} score` : ""}`, paths: way }
    // The throw beats the lead runner.
    const caught: Bases = [...extra.bases]
    let runs = extra.runs
    if (extra.runs > plain.runs) runs--
    else for (let base = 2; base >= 0; base--) if (caught[base]) {
      caught[base] = false
      break
    }
    const lead = way[0]
    if (lead !== undefined) lead[1] = lead[1] - 0.5
    return { bases: caught, runs, outs: 1, note: `${name}, but the lead runner is thrown out`, paths: way }
  }
  if (hit.kind === "fly out") {
    if (bases[2] && g.outs < 2 && hit.distance >= 280 && rnd() < 0.7) return { bases: [bases[0], bases[1], false], runs: 1, outs: 1, note: "sacrifice fly, a run scores", paths: [[3, 4]] }
    return { bases: [...bases], runs: 0, outs: 1, note: "fly out", paths: [[0, 0.5]] }
  }
  if (hit.kind === "ground out") {
    if (bases[0] && g.outs < 2 && rnd() < 0.45) {
      const rest = advance([false, bases[1], bases[2]], 1, false)
      return { bases: g.outs + 2 >= 3 ? [false, false, false] : rest.bases, runs: g.outs + 2 >= 3 ? 0 : rest.runs, outs: 2, note: "ground ball, double play", paths: [[1, 1.6], [0, 0.8]] }
    }
    const moved = advance(bases, 1, false)
    return { bases: g.outs + 1 >= 3 ? [...bases] : moved.bases, runs: g.outs + 1 >= 3 ? 0 : moved.runs, outs: 1, note: "ground out", paths: [[0, 0.9]] }
  }
  return { bases: [...bases], runs: 0, outs: 1, note: hit.kind, paths: [[0, 0.3]] }
}

function endAtBat(g: BaseballGame): void {
  g.fresh = true
  g.balls = 0
  g.strikes = 0
}

// A pitch gone by: a ball, a strike, a walk, a strikeout.
function pitchBy(s: State, g: BaseballGame): void {
  const bats = g.half === 0 ? 0 : 1
  if (g.swungAt >= 0 || inZone(g.col, g.row)) {
    g.strikes++
    g.note = g.swungAt >= 0 ? "swing and a miss" : "called strike"
    if (g.strikes >= 3) {
      g.outs++
      g.note = g.swungAt >= 0 ? "strikeout, swinging" : "strikeout, looking"
      endAtBat(g)
    }
  } else {
    g.balls++
    g.note = "ball"
    if (g.balls >= 4) {
      const r = walk(g.bases)
      g.bases = r.bases
      g.score[bats] += r.runs
      g.note = r.runs > 0 ? "a walk forces in a run" : "a walk"
      endAtBat(g)
    }
  }
  g.phase = "result"
  g.at = s.t
}

function baseballOver(s: State, g: BaseballGame): void {
  g.phase = "over"
  const [a, b] = g.score
  g.note = a === b ? `final: ${a} all` : `final: ${s.teams.labels[a > b ? 0 : 1]} win ${Math.max(a, b)} to ${Math.min(a, b)}`
}

function nextHalf(s: State, g: BaseballGame): void {
  if (g.half === 0) {
    if (g.inning >= INNINGS && g.score[1] > g.score[0]) return baseballOver(s, g)
    g.half = 1
  } else {
    if ((g.inning >= INNINGS && g.score[0] !== g.score[1]) || g.inning >= MOST_INNINGS) return baseballOver(s, g)
    g.half = 0
    g.inning++
  }
  g.outs = 0
  g.balls = 0
  g.strikes = 0
  g.bases = [false, false, false]
  g.fresh = true
  g.hit = null
  g.pending = null
  g.note = ""
  g.phase = g.half === 0 ? "ready" : "aim"
}

function baseballGameTick(s: State, g: BaseballGame, rnd: () => number): boolean {
  if (g.phase === "windup" && s.t - g.at >= WINDUP) {
    g.phase = "pitch"
    g.release = s.t
    if (g.half === 1) aiDecide(g, rnd)
    return true
  }
  if (g.phase === "pitch") {
    if (g.half === 1 && g.aiSwing >= 0 && g.swungAt < 0 && s.t - g.release >= g.aiSwing) batSwing(s, g, g.aiSwing - idealSwing(g.kind, laneOf(g.col)), rnd)
    if (g.phase === "pitch" && s.t - g.release >= PITCHES[g.kind].ms + 260) pitchBy(s, g)
    return true
  }
  if (g.phase === "hit" && g.hit !== null && s.t - g.at >= g.hit.ms) {
    const hit = g.hit
    const bats = g.half === 0 ? 0 : 1
    if (hit.kind === "foul") {
      if (g.strikes < 2) g.strikes++
      g.note = "foul ball"
    } else {
      const out = g.pending ?? outcomeOf(g, hit, false, rnd)
      g.bases = out.bases
      g.score[bats] += out.runs
      g.outs += out.outs
      g.note = out.note
      endAtBat(g)
    }
    g.phase = "result"
    g.at = s.t
    if (g.half === 1) g.expect = rnd() < 0.6 ? g.kind : "fastball"
    return true
  }
  if (g.phase === "result" && s.t - g.at >= RESULT_TIME) {
    if (g.half === 1 && g.hit === null) g.expect = rnd() < 0.6 ? g.kind : "fastball"
    // A walk-off ends it at once.
    if (g.half === 1 && g.inning >= INNINGS && g.score[1] > g.score[0]) {
      baseballOver(s, g)
      return true
    }
    if (g.outs >= 3) {
      g.phase = "switch"
      g.at = s.t
      g.note = "three outs · the side is retired"
      return true
    }
    g.hit = null
    if (g.half === 0) {
      if (g.fresh) g.phase = "ready"
      else startPitch(s, g, rnd)
    } else g.phase = "aim"
    return true
  }
  if (g.phase === "switch" && s.t - g.at >= SWITCH_TIME) {
    nextHalf(s, g)
    return true
  }
  return g.phase === "windup" || g.phase === "hit" || g.phase === "result" || g.phase === "switch"
}

const baseballMoving = (g: BaseballGame) => g.phase === "windup" || g.phase === "pitch" || g.phase === "hit" || g.phase === "result" || g.phase === "switch"

function baseballGameKey(s: State, g: BaseballGame, key: string, rnd: () => number): boolean {
  if (g.half === 0) {
    if (g.phase === "ready" && isPress(key)) {
      startPitch(s, g, rnd)
      return true
    }
    if (g.phase === "pitch" && isPress(key) && g.swungAt < 0) {
      batSwing(s, g, s.t - g.release - idealSwing(g.kind, laneOf(g.col)), rnd)
      return true
    }
    // On a hit, while the ball is still out there: send them.
    if (g.phase === "hit" && key === "right" && !g.send && g.hit !== null && HIT_NAMES[g.hit.kind] !== undefined && s.t - g.at < g.hit.ms * 0.7) {
      g.send = true
      g.pending = outcomeOf(g, g.hit, true, rnd)
      return true
    }
    return false
  }
  if (g.phase !== "aim") return false
  if (key === "1" || key === "2" || key === "3") {
    g.choice = PITCH_KINDS[Number(key) - 1] ?? "fastball"
    return true
  }
  const arrow = arrowOf(key)
  if (arrow !== undefined) {
    g.aim = [clamp(g.aim[0] + arrow[0], -2, 2), clamp(g.aim[1] + arrow[1], -2, 2)]
    return true
  }
  if (isPress(key)) {
    startPitch(s, g, rnd)
    return true
  }
  return false
}

// The camera: the pitch view, and out to the whole park for a ball in play.
function baseballGameCam(p: Pixels, g: BaseballGame, t: number): Camera {
  const pitchView: Camera = { k: p.h / 84, cx: 0, cy: 30 }
  const parkView: Camera = { k: p.h / 470, cx: 0, cy: 215 }
  const inPlay = g.hit !== null && g.hit.kind !== "foul" && g.hit.kind !== "miss"
  const since = t - g.at
  let share = 0
  if (inPlay && g.phase === "hit") share = ease(clamp(since / 450, 0, 1))
  else if (inPlay && g.phase === "result") share = 1 - ease(clamp((since - 300) / 400, 0, 1))
  share = Math.round(share * 12) / 12
  const fit = Math.min(1, p.w / (p.h * 1.1))
  return { k: pitchView.k * (1 - share) + parkView.k * share * fit, cx: 0, cy: pitchView.cy * (1 - share) + parkView.cy * share }
}

const BASE_POINTS: readonly P2[] = [[0, 0], [63.6, 63.6], [0, 127.3], [-63.6, 63.6], [0, 0]]
// Where a runner is `along` bases round from home.
function basePath(along: number): P2 {
  const i = clamp(Math.floor(along), 0, 3)
  const u = clamp(along - i, 0, 1)
  const a = BASE_POINTS[i] ?? [0, 0]
  const b = BASE_POINTS[i + 1] ?? [0, 0]
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]
}
const FIELDERS: readonly P2[] = [[55, 80], [32, 122], [-32, 122], [-55, 80], [-135, 255], [0, 305], [135, 255]]

function drawBaseballGame(p: Pixels, s: State, g: BaseballGame): void {
  const cam = baseballGameCam(p, g, s.t)
  const { k } = cam
  const X = (x: number) => p.w / 2 + (x - cam.cx) * k
  const Y = (y: number) => p.h / 2 - (y - cam.cy) * k
  still(p, `baseball ${p.w} ${p.h} ${k.toFixed(5)} ${cam.cy.toFixed(2)}`, q => baseballPark(q, cam))
  const bats = g.half === 0 ? 0 : 1
  const kits = [s.teams.home, s.teams.away]
  const look = (team: number): Figure => {
    const kit = kits[team] ?? s.teams.home
    const cloth = team === 0 ? PARK.home : PARK.away
    return { head: kit[0], side: kit[1], body: cloth, legs: cloth }
  }
  const batter = look(bats)
  const fielder = look(1 - bats)
  const umpire: Figure = { head: PARK.ump, side: PARK.ump, body: "#2a303d", legs: PARK.ump }
  const windup = g.phase === "windup" ? Math.sin(clamp((s.t - g.at) / WINDUP, 0, 1) * Math.PI) : 0
  const hit = g.hit
  const inPlay = hit !== null && hit.kind !== "foul" && hit.kind !== "miss"
  const u = hit === null ? 0 : g.phase === "result" ? 1 : g.phase === "hit" ? clamp((s.t - g.at) / Math.max(1, hit.ms), 0, 1) : 0
  const landing: P2 = hit === null ? [0, 0] : [Math.sin(hit.spray) * hit.distance, Math.cos(hit.spray) * hit.distance]
  // The fielders, the nearest one running to where the ball comes down.
  let chaser = -1
  let close = 1e9
  if (inPlay) FIELDERS.forEach((f, i) => {
    const d = Math.hypot(f[0] - landing[0], f[1] - landing[1])
    if (d < close) {
      close = d
      chaser = i
    }
  })
  FIELDERS.forEach((f, i) => {
    const run = i === chaser ? Math.min(1, u * 1.3) * Math.min(1, 90 / Math.max(1, close)) : 0
    figure(p, X(f[0] + (landing[0] - f[0]) * run), Y(f[1] + (landing[1] - f[1]) * run), fielder, false)
  })
  figure(p, X(0), Y(60.5 + windup * 2), fielder, false)
  figure(p, X(0), Y(-4), { ...fielder, side: PARK.ump }, true)
  figure(p, X(0), Y(-8), umpire, true)
  // The runners: on their bases, or round them while the ball is in play.
  const runners: P2[] = []
  if (g.pending !== null && g.phase === "hit") for (const [from, to] of g.pending.paths) runners.push(basePath(from + (to - from) * u))
  else g.bases.forEach((on, i) => on && runners.push(basePath(i + 1 + 0.06)))
  const batting = g.phase !== "hit" || g.pending === null
  for (const [x, y] of runners) figure(p, X(x), Y(y), batter, false)
  if (batting) figure(p, X(-4), Y(0.5), batter, false)
  if (g.phase !== "over" && g.phase !== "switch") {
    if (g.half === 0 && batting) ring(p, X(-4), Y(0.5), RING)
    if (g.half === 1) ring(p, X(0), Y(60.5 + windup * 2), RING)
  }
  // The bat, cocked, then round through the zone.
  if (batting) {
    const swung = g.swungAt >= 0 ? clamp((s.t - g.swungAt) / 140, 0, 1) : 0
    const angle = Math.PI * 0.75 - swung * Math.PI
    const length = Math.max(4, 3 * k)
    line(p, X(-3), Y(0.5), X(-3) + Math.cos(angle) * length, Y(0.5) + Math.sin(angle) * length, PARK.bat)
  }
  // The ball to the plate, a curve breaking late, or off the bat.
  if (g.phase === "pitch") {
    const t = (s.t - g.release) / PITCHES[g.kind].ms
    const y = 56 - (56 - 1.5) * t
    const turn = g.kind === "curve" ? clamp((t - 0.6) / 0.4, 0, 1) : 1
    const lane = (g.from + (g.col - g.from) * ease(turn)) * 0.8
    const x = lane * 1.6 * clamp(t, 0, 1.2)
    plot(p, X(x) + 0.5, Y(y) + 0.6, PARK.shadow)
    plot(p, X(x), Y(y) - (2 - g.row * 0.5) * k * 0.5, PARK.ball)
  } else if (hit !== null && (g.phase === "hit" || g.phase === "result")) {
    const d = hit.distance * u
    const x = Math.sin(hit.spray) * d
    const y = Math.cos(hit.spray) * d
    const z = 4 * hit.apex * u * (1 - u)
    plot(p, X(x), Y(y), PARK.shadow)
    disc(p, X(x), Y(y) - z * k * 0.5, z > 40 ? 0.9 : 0.5, PARK.ball)
  }
  // The strike zone as the catcher sees it, bottom left: the box, the spot
  // aimed at, where the pitch went.
  const cell = p.h >= 60 ? 3 : 2
  const zx = 2
  const zy = p.h - cell * 5 - 3
  rect(p, zx - 1, zy - 1, zx + cell * 5 + 1, zy + cell * 5 + 1, "#0d1012")
  for (let row = -2; row <= 2; row++) {
    for (let col = -2; col <= 2; col++) {
      const x0 = zx + (col + 2) * cell
      const y0 = zy + (row + 2) * cell
      rect(p, x0, y0, x0 + cell, y0 + cell, inZone(col, row) ? ((col + row) % 2 === 0 ? "#465063" : "#3d4657") : "#1d232d")
    }
  }
  const mark = (col: number, row: number, color: string) => rect(p, zx + (col + 2) * cell, zy + (row + 2) * cell, zx + (col + 3) * cell, zy + (row + 3) * cell, color)
  if (g.half === 1 && g.phase === "aim") mark(g.aim[0], g.aim[1], RING)
  if (g.phase === "pitch" || g.phase === "result" || g.phase === "hit") mark(g.col, g.row, "#ffffff")
  // The bases, top right: lit where a runner stands.
  const dx = p.w - 9
  const dy = 6
  rect(p, dx - 6, dy - 6, dx + 7, dy + 6, "#0d1012")
  const base = (x: number, y: number, on: boolean) => rect(p, x, y, x + 2, y + 2, on ? RING : "#5b6170")
  base(dx + 3, dy - 1, g.bases[0])
  base(dx - 1, dy - 5, g.bases[1])
  base(dx - 5, dy - 1, g.bases[2])
  rect(p, dx, dy + 3, dx + 1, dy + 4, PARK.base)
}

const COURT_RING = "#0a8fe8"
const COURT_HOLDER = "#1b1f2a"
const JUMP_BANDS: [number, number, string][] = [[0, 0.6, "#5a2e2e"], [0.6, 0.8, "#6a4a2e"], [0.8, 0.86, "#2f6a3f"], [0.86, 0.96, "#4fd67a"], [0.96, 1, "#6a4a2e"]]

// ---------- State ----------

type State = {
  sport: Sport
  scene: string
  ask: number
  seed: number
  w: number
  h: number
  dark: boolean
  paused: boolean
  t: number
  teams: Teams
  best: Record<Sport, number>
  football?: Football
  soccer?: Soccer
  basketball?: Basketball
  baseball?: Baseball
  // "Play a game" or the drill, and the menu that switches them (its row
  // picked, or -1 while it is shut).
  mode: Mode
  menu: number
  setup?: JsonValue
  footballGame?: FootballGame
  soccerGame?: SoccerGame
  basketballGame?: BasketballGame
  baseballGame?: BaseballGame
  n: number
}

type Surface = ClientSurface<State>

const isPress = (key: string) => key === " " || key === "space" || key === "return"

// A fresh game or drill of the sport, in the mode the person is in.
function start(s: State, rnd: () => number): void {
  if (s.mode === "game") {
    if (s.sport === "football") s.footballGame = newFootballGame(rnd, s.setup)
    if (s.sport === "soccer") s.soccerGame = newSoccerGame(s.setup)
    if (s.sport === "basketball") s.basketballGame = newBasketballGame(s.setup)
    if (s.sport === "baseball") s.baseballGame = newBaseballGame(s.setup)
    return
  }
  if (s.sport === "football") s.football = newFootball(rnd)
  if (s.sport === "soccer") s.soccer = newSoccer(s.soccer?.won ?? 0)
  if (s.sport === "basketball") s.basketball = newBasketball()
  if (s.sport === "baseball") s.baseball = newBaseball()
}

// The mode's game or drill, started if it never was; one left keeps its place.
function ensure(s: State, rnd: () => number): void {
  const has =
    s.mode === "game"
      ? { football: s.footballGame, soccer: s.soccerGame, basketball: s.basketballGame, baseball: s.baseballGame }[s.sport]
      : { football: s.football, soccer: s.soccer, basketball: s.basketball, baseball: s.baseball }[s.sport]
  if (has === undefined) start(s, rnd)
}

// ---------- Drawing in cells ----------

type Canvas = { w: number; h: number; ch: string[]; fg: string[]; bg: string[]; bold: boolean[] }

function canvas(w: number, h: number, bg: string): Canvas {
  const size = w * h
  return { w, h, ch: new Array<string>(size).fill(" "), fg: new Array<string>(size).fill(""), bg: new Array<string>(size).fill(bg), bold: new Array<boolean>(size).fill(false) }
}

function put(c: Canvas, x: number, y: number, ch: string, fg?: string, bg?: string, bold?: boolean): void {
  if (x < 0 || y < 0 || x >= c.w || y >= c.h) return
  const i = y * c.w + x
  c.ch[i] = ch
  if (fg !== undefined) c.fg[i] = fg
  if (bg !== undefined) c.bg[i] = bg
  if (bold !== undefined) c.bold[i] = bold
}

function write(c: Canvas, x: number, y: number, text: string, fg: string, bg?: string, bold?: boolean): void {
  for (let i = 0; i < text.length; i++) put(c, x + i, y, text[i] ?? " ", fg, bg, bold)
}

// A line of news across the board, light on dark, `row` cells down.
function banner(c: Canvas, row: number, text: string, light = false): void {
  const line = ` ${text} `.slice(0, Math.max(0, c.w - 2))
  write(c, Math.max(0, Math.floor((c.w - line.length) / 2)), row, line, light ? "#111111" : "#f4f4f0", light ? "#e8e8e8" : "#15191c", true)
}

type Pixels = { w: number; h: number; color: string[] }

function pixels(w: number, h: number, bg: string): Pixels {
  return { w, h, color: new Array<string>(w * h).fill(bg) }
}

function plot(p: Pixels, x: number, y: number, color: string): void {
  const px = Math.floor(x)
  const py = Math.floor(y)
  if (px < 0 || py < 0 || px >= p.w || py >= p.h) return
  p.color[py * p.w + px] = color
}

function blit(c: Canvas, p: Pixels, top: number): void {
  for (let row = 0; row * 2 < p.h; row++) {
    for (let x = 0; x < p.w; x++) {
      const upper = p.color[row * 2 * p.w + x] ?? ""
      const lower = p.color[(row * 2 + 1) * p.w + x] ?? upper
      if (upper === lower) put(c, x, top + row, " ", "", upper)
      else put(c, x, top + row, "▀", upper, lower)
    }
  }
}

// The still part of a picture (a field, a court, a park through one camera),
// drawn once for a size and copied at every frame, so a frame draws only what
// moves.
const stills = new Map<string, string[]>()

function still(p: Pixels, key: string, paint: (q: Pixels) => void): void {
  let colors = stills.get(key)
  if (colors === undefined) {
    const q = pixels(p.w, p.h, "#000000")
    paint(q)
    colors = q.color
    if (stills.size >= 24) stills.clear()
    stills.set(key, colors)
  }
  p.color = colors.slice()
}

function rect(p: Pixels, x0: number, y0: number, x1: number, y1: number, color: string): void {
  for (let y = Math.max(0, Math.round(y0)); y < Math.min(p.h, Math.round(y1)); y++) for (let x = Math.max(0, Math.round(x0)); x < Math.min(p.w, Math.round(x1)); x++) p.color[y * p.w + x] = color
}

function disc(p: Pixels, cx: number, cy: number, r: number, color: string): void {
  const reach = Math.max(0.75, r + 0.2)
  let drew = false
  for (let y = Math.floor(cy - reach); y <= Math.ceil(cy + reach); y++) {
    for (let x = Math.floor(cx - reach); x <= Math.ceil(cx + reach); x++) {
      const dx = x + 0.5 - cx
      const dy = y + 0.5 - cy
      if (dx * dx + dy * dy > reach * reach) continue
      plot(p, x, y, color)
      drew = true
    }
  }
  if (!drew) plot(p, cx, cy, color)
}

function line(p: Pixels, x0: number, y0: number, x1: number, y1: number, color: string, every = 1): void {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2))
  let last = ""
  let count = 0
  for (let k = 0; k <= steps; k++) {
    const x = Math.floor(x0 + ((x1 - x0) * k) / steps)
    const y = Math.floor(y0 + ((y1 - y0) * k) / steps)
    const key = `${x},${y}`
    if (key === last) continue
    last = key
    if (count++ % every === 0) plot(p, x, y, color)
  }
}

// ---------- The desktop's cells ----------

// The desktop app paints a Text span's background only behind the font's
// glyphs, so rows of spans show thin seams, and a "▀" does not split a line
// in half. There a row is a row of Boxes, whose backgrounds fill exactly: a
// Box for each run of one background, its glyphs in a Text inside, and a row
// of two-pixel cells two half-height rows of Boxes. The terminal keeps its
// Text rows (render below).
const desktops = new WeakSet<object>()

function onDesktop(surface: object, props: JsonValue): void {
  const kind = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { surface?: unknown }).surface : undefined
  if (kind === "desktop") desktops.add(surface)
  else desktops.delete(surface)
}

// The engine unmounts a tree past 100,000 characters or 20,000 nodes, and a
// Box costs more than a span. A frame near the bounds is drawn a step
// coarser: near colours merged, then each two-pixel cell one colour, then
// runs too narrow to see folded into their neighbour.
const BOX_BUDGET = 90000
const BOX_NODES = 18000
type BoxStep = { near: number; halves: boolean; least: number }
const BOX_STEPS: readonly BoxStep[] = [
  { near: 0, halves: true, least: 1 },
  { near: 18, halves: true, least: 1 },
  { near: 18, halves: false, least: 1 },
  { near: 18, halves: false, least: 2 },
  { near: 48, halves: false, least: 3 },
  { near: 48, halves: false, least: 5 },
  { near: 96, halves: false, least: 8 },
]
const boxSteps = new WeakMap<object, number>()

// The canvas as Boxes, within `budget` characters, or nothing when even the
// coarsest step would not fit a finite budget. A frame starts one step finer
// than the last one drawn, so a busy board costs two tries, not seven.
function boxes(surface: Surface, c: Canvas, ground: string, budget = Infinity): RenderElement | undefined {
  const most = Math.min(budget, BOX_BUDGET)
  const first = Math.max(0, (boxSteps.get(surface) ?? 0) - 1)
  for (let step = first; step < BOX_STEPS.length; step++) {
    const tree = boxTree(surface, c, ground, BOX_STEPS[step] ?? { near: 0, halves: true, least: 1 }, most)
    if (tree !== undefined) {
      boxSteps.set(surface, step)
      return tree
    }
  }
  return budget === Infinity ? boxTree(surface, c, ground, { near: 255, halves: false, least: c.w }, Infinity) : undefined
}

const shade = (color: string, at: number) => parseInt(color.slice(at, at + 2), 16)

function isNear(a: string, b: string, near: number): boolean {
  if (a === b) return true
  if (near <= 0 || a.length !== 7 || b.length !== 7) return false
  return Math.abs(shade(a, 1) - shade(b, 1)) <= near && Math.abs(shade(a, 3) - shade(b, 3)) <= near && Math.abs(shade(a, 5) - shade(b, 5)) <= near
}

// A cell is two pixels: "▀" its ink over its ground, "▄" its ground over its
// ink, "█" its ink twice, a space its ground twice. Anything else is a glyph.
const isPixel = (ch: string) => ch === " " || ch === "▀" || ch === "▄" || ch === "█"

function boxTree(surface: Surface, c: Canvas, ground: string, step: BoxStep, budget: number): RenderElement | undefined {
  const { Box, Text } = surface.elements
  let size = 0
  let nodes = 0
  const groundOf = (i: number) => c.bg[i] || ground
  const upperOf = (i: number) => {
    const ch = c.ch[i] ?? " "
    return ch === "▀" || ch === "█" ? c.fg[i] || ground : groundOf(i)
  }
  const lowerOf = (i: number) => {
    const ch = c.ch[i] ?? " "
    return ch === "▄" || ch === "█" ? c.fg[i] || ground : groundOf(i)
  }
  // Runs of near colours from x0 to x1 (as wide as `least` at the narrowest),
  // each drawn by `make`.
  const runs = (x0: number, x1: number, colorAt: (x: number) => string, make: (from: number, to: number, color: string) => RenderElement): RenderElement[] => {
    const out: RenderElement[] = []
    let start = x0
    for (let x = x0 + 1; x <= x1; x++) {
      if (x < x1 && (x - start < step.least || isNear(colorAt(x), colorAt(start), step.near))) continue
      out.push(make(start, x, colorAt(start)))
      start = x
    }
    return out
  }
  const halfRow = (x0: number, x1: number, colorAt: (x: number) => string) => {
    size += 78
    nodes++
    return Box({
      flexDirection: "row",
      height: "50%",
      children: runs(x0, x1, colorAt, (from, to, color) => {
        size += 80
        nodes++
        return Box({ width: to - from, height: "100%", backgroundColor: color })
      }),
    })
  }
  const rows: RenderElement[] = []
  for (let y = 0; y < c.h; y++) {
    const at = y * c.w
    let isSplit = false
    let hasGlyph = false
    const counts = new Map<string, number>()
    for (let x = 0; x < c.w; x++) {
      const i = at + x
      if (!isPixel(c.ch[i] ?? " ")) hasGlyph = true
      const up = upperOf(i)
      const down = lowerOf(i)
      if (up !== down) isSplit = true
      counts.set(up, (counts.get(up) ?? 0) + 1)
      counts.set(down, (counts.get(down) ?? 0) + 1)
    }
    // A cell of two colours drawn as one, at a coarse step: the one that is
    // not the row's commonest, so a thin line or a ball still shows.
    let common = ground
    let most = -1
    for (const [color, count] of counts) {
      if (count > most) {
        most = count
        common = color
      }
    }
    const colorAt = (x: number) => {
      const i = at + x
      if (!isPixel(c.ch[i] ?? " ")) return groundOf(i)
      const up = upperOf(i)
      return up === common ? lowerOf(i) : up
    }
    // A run of cells, its glyphs in a Text in spans of one ink and weight.
    const cells = (from: number, to: number, color: string): RenderElement => {
      size += 76
      nodes++
      const spans: { text: string; ink: string; bold: boolean }[] = []
      let any = false
      for (let x = from; x < to; x++) {
        const i = at + x
        const raw = c.ch[i] ?? " "
        const ch = isPixel(raw) ? " " : raw
        const last = spans[spans.length - 1]
        if (ch === " ") {
          if (last !== undefined) last.text += " "
          else spans.push({ text: " ", ink: "", bold: false })
          continue
        }
        any = true
        const ink = c.fg[i] || ""
        const bold = c.bold[i] ?? false
        if (last !== undefined && (last.ink === "" || (last.ink === ink && last.bold === bold))) {
          last.text += ch
          last.ink = ink
          last.bold = bold
        } else spans.push({ text: ch, ink, bold })
      }
      if (!any) return Box({ width: to - from, height: 1, backgroundColor: color })
      const styled = (span: { text: string; ink: string; bold: boolean }) => ({ ...(span.ink === "" ? {} : { color: span.ink }), ...(span.bold ? { bold: true } : {}) })
      const only = spans.length === 1 ? spans[0] : undefined
      // What a Text weighs serialized: its own props, then each span's.
      size += 70 + (to - from) * 2
      nodes++
      const text =
        only !== undefined
          ? Text({ ...styled(only), wrap: "clip", children: only.text })
          : Text({
              wrap: "clip",
              children: spans.map(span => {
                size += 56
                nodes++
                return Text({ ...styled(span), children: span.text })
              }),
            })
      return Box({ width: to - from, height: 1, backgroundColor: color, children: text })
    }
    size += 76
    nodes++
    if (isSplit && step.halves && !hasGlyph) {
      rows.push(Box({ flexDirection: "column", height: 1, children: [halfRow(0, c.w, x => upperOf(at + x)), halfRow(0, c.w, x => lowerOf(at + x))] }))
    } else if (isSplit && step.halves) {
      // A glyph over pixels: the glyphs' runs as cells, the pixels between
      // them as half-height rows.
      const kinds: boolean[] = []
      for (let x = 0; x < c.w; x++) kinds.push(!isPixel(c.ch[at + x] ?? " "))
      // A blank beside a glyph on its ground goes with the glyph's cells.
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < c.w; k++) {
          const x = pass === 0 ? k : c.w - 1 - k
          const near = x + (pass === 0 ? -1 : 1)
          const i = at + x
          if (kinds[x] || near < 0 || near >= c.w || !kinds[near]) continue
          if (upperOf(i) === lowerOf(i) && upperOf(i) === groundOf(at + near)) kinds[x] = true
        }
      }
      const parts: RenderElement[] = []
      let start = 0
      for (let x = 1; x <= c.w; x++) {
        if (x < c.w && kinds[x] === kinds[start]) continue
        if (kinds[start]) parts.push(...runs(start, x, k => groundOf(at + k), cells))
        else {
          size += 86
          nodes++
          parts.push(Box({ flexDirection: "column", width: x - start, height: 1, children: [halfRow(start, x, k => upperOf(at + k)), halfRow(start, x, k => lowerOf(at + k))] }))
        }
        start = x
      }
      rows.push(Box({ flexDirection: "row", height: 1, children: parts }))
    } else {
      rows.push(Box({ flexDirection: "row", height: 1, children: runs(0, c.w, colorAt, cells) }))
    }
    if (size > budget || nodes > BOX_NODES) return undefined
  }
  return Box({ flexDirection: "column", backgroundColor: ground, children: rows })
}

// One Text per row, one span per run of cells that look alike.
function render(surface: Surface, c: Canvas, ground: string): RenderElement {
  if (desktops.has(surface)) return boxes(surface, c, ground) ?? surface.elements.Box({})
  const { Box, Text } = surface.elements
  const rows: RenderElement[] = []
  for (let y = 0; y < c.h; y++) {
    const spans: RenderElement[] = []
    let text = ""
    let fg = ""
    let bg = ""
    let bold = false
    const flush = () => {
      if (text === "") return
      spans.push(Text({ ...(fg === "" ? {} : { color: fg }), backgroundColor: bg, ...(bold ? { bold: true } : {}), children: text }))
      text = ""
    }
    for (let x = 0; x < c.w; x++) {
      const i = y * c.w + x
      const ch = c.ch[i] ?? " "
      const cellFg = c.fg[i] ?? ""
      const cellBg = c.bg[i] ?? ground
      const cellBold = c.bold[i] ?? false
      const isBlank = ch === " "
      const joins = text !== "" && cellBg === bg && cellBold === bold && (isBlank || fg === "" || fg === cellFg)
      if (!joins) {
        flush()
        fg = isBlank ? "" : cellFg
        bg = cellBg
        bold = cellBold
      } else if (!isBlank && fg === "") {
        fg = cellFg
      }
      text += ch
    }
    flush()
    rows.push(Text({ mono: true, wrap: "clip", children: spans }))
  }
  return Box({ flexDirection: "column", backgroundColor: ground, children: rows })
}

// A player from above, three pixels across: the head (or helmet, or cap),
// the shoulders in the team's colours, and two legs. Facing up the screen the
// head leads.
type Figure = { head: string; side: string; body: string; legs: string }

function figure(p: Pixels, x: number, y: number, look: Figure, up: boolean): void {
  const cx = Math.round(x)
  const cy = Math.round(y)
  plot(p, cx, up ? cy - 1 : cy + 1, look.head)
  plot(p, cx - 1, cy, look.side)
  plot(p, cx, cy, look.body)
  plot(p, cx + 1, cy, look.side)
  plot(p, cx - 1, up ? cy + 1 : cy - 1, look.legs)
  plot(p, cx + 1, up ? cy + 1 : cy - 1, look.legs)
}

// A meter beside the board: a dark well, bands of colour for what each
// height means, and a white needle at `value`.
function meter(p: Pixels, x: number, top: number, bottom: number, bands: [number, number, string][], value: number | null): void {
  rect(p, x - 1, top - 1, x + 3, bottom + 1, "#0d1012")
  rect(p, x, top, x + 2, bottom, "#2c3238")
  const height = bottom - top
  for (const [from, to, color] of bands) rect(p, x, bottom - to * height, x + 2, bottom - from * height, color)
  if (value !== null) {
    const y = Math.round(bottom - clamp(value, 0, 1) * (height - 1) - 1)
    rect(p, x - 1, y, x + 3, y + 1, "#ffffff")
  }
}

// ---------- The looks, from src/themes/<sport>.ts ----------

const PAINT = "#e8efe4"
const TURF = { far: "#14261a", sideline: "#285a31", field: "#2f6b3a", mow: "#2b6335", endZone: "#245a30", posts: "#f2d04b", ball: "#8a4a23", shadow: "#1d4426", pants: "#c9d0d6" }

type PitchLook = { grass: string; field: string; stripe: string; keepers: Kit }
const SOCCER_LOOKS: Record<string, PitchLook> = {
  soccer: { grass: "#173b1e", field: "#22552a", stripe: "#26602f", keepers: ["#f0c93b", "#ad7bef"] },
  "soccer-classic": { grass: "#1a4723", field: "#286a31", stripe: "#2d7337", keepers: ["#d9e33a", "#ff8a3d"] },
}
const LINE = "#e4efe2"
const NET = "#b9c7b6"

const COURT = { stands: "#4a423b", floor: "#dba870", board: "#d4a067", paint: "#a8472f", line: "#fbf7ef", rim: "#e2571e", glass: "#eef1f4", frame: "#3d4250", ball: "#d9682a", shadow: "#9c6a38", skin: "#8d5a3b", hair: "#18120e" }

const PARK = { back: "#0e131c", stands: "#171e2a", foul: "#29602f", grass: "#2b6a35", mow: "#2e7038", track: "#7c5537", wall: "#d8b648", dirt: "#a87249", chalk: "#eeebe1", base: "#f4f2ea", ball: "#f8f6ee", shadow: "#1b3a22", bat: "#d9b47a", home: "#f3f0e9", away: "#a3a9b2", ump: "#1b202b" }

const SKIN = "#c18656"
const HAIR = "#2a1c14"

const menuLook = (dark: boolean) => (dark ? { ground: "#1b1d21", ink: "#c8c8c8", strong: "#f0f0f0", hint: "#7d8590" } : { ground: "#efebe4", ink: "#3b3b3b", strong: "#111111", hint: "#6b6f76" })

// ---------- Football: drawing ----------

// The field from behind the posts to a little behind the holder, posts at the
// top: yards to pixels, the field's middle at the board's.
type View = { k: number; top: number; cx: number }

function footballView(pw: number, ph: number, distance: number): View {
  const top = -9
  return { k: ph / (distance - top + 6), top, cx: pw / 2 }
}

const LIFT = 0.6

function drawFootball(p: Pixels, s: State, f: Football): void {
  const view = footballView(p.w, p.h, f.distance)
  const { k, top, cx } = view
  const X = (x: number) => cx + x * k
  const Y = (y: number) => (y - top) * k
  still(p, `football ${p.w} ${p.h} ${f.distance}`, q => footballField(q, view))
  footballPlay(p, s, f, view, X, Y)
}

// The field: turf mown in five-yard bands, the end zone, the lines and hash
// marks, and the posts raised up the screen by their height.
function footballField(p: Pixels, view: View): void {
  const { k, top, cx } = view
  const X = (x: number) => cx + x * k
  const Y = (y: number) => (y - top) * k
  const half = 53.33 / 2
  const paint = 0.5 / k
  for (let py = 0; py < p.h; py++) {
    const wy = (py + 0.5) / k + top
    for (let px = 0; px < p.w; px++) {
      const wx = (px + 0.5 - cx) / k
      const ax = Math.abs(wx)
      let color: string
      if (ax > half + 5 || wy < -6) color = TURF.far
      else if (ax > half || wy < 0) color = TURF.sideline
      else if (wy < 10) color = TURF.endZone
      else color = Math.floor((wy - 10) / 5) % 2 === 0 ? TURF.field : TURF.mow
      const onField = ax <= half + paint && wy >= -paint
      if (onField) {
        const yard = (((wy - 10) % 5) + 5) % 5
        if ((wy >= 10 - paint && (yard < paint || yard > 5 - paint)) || Math.abs(wy) < paint || Math.abs(ax - half) < paint) color = PAINT
        else if (k >= 1.2 && wy > 10 && Math.abs(ax - POSTS) < paint && (((wy % 1) + 1) % 1) < paint * 1.5) color = PAINT
      }
      p.color[py * p.w + px] = color
    }
  }
  const ground = Y(0)
  const bar = ground - BAR * LIFT * k
  line(p, X(0), ground, X(0), bar, TURF.posts)
  line(p, X(-POSTS), bar, X(POSTS), bar, TURF.posts)
  line(p, X(-POSTS), bar, X(-POSTS), bar - 10 * LIFT * k, TURF.posts)
  line(p, X(POSTS), bar, X(POSTS), bar - 10 * LIFT * k, TURF.posts)
}

function footballPlay(p: Pixels, s: State, f: Football, view: View, X: (x: number) => number, Y: (y: number) => number): void {
  const { k } = view
  const home = s.teams.home
  const away = s.teams.away
  const homeLook: Figure = { head: home[0], side: home[1], body: home[0], legs: TURF.pants }
  const awayLook: Figure = { head: away[0], side: away[1], body: away[0], legs: TURF.pants }
  // The line: blockers facing up, rushers facing them, as many as fit
  // without crowding each other.
  const scrimmage = f.distance - 7
  const gap = Math.max(1.4, 4.5 / k)
  const count = Math.min(3, Math.floor(14 / gap))
  const apart = Math.max(1.8, 2.2 / k)
  for (let i = -count; i <= count; i++) figure(p, X(i * gap), Y(scrimmage) + apart * k * 0.5 + 1, homeLook, true)
  for (let i = -count; i < count; i++) figure(p, X((i + 0.5) * gap), Y(scrimmage) - apart * k * 0.5 - 1, awayLook, false)
  // The holder kneels at the spot; the kicker stands back and runs in.
  const kicking = f.phase === "flight" || f.phase === "result"
  const runIn = f.phase === "meter" ? clamp((s.t - f.meter) / KICK_SWING, 0, 1) * 0.3 : kicking ? 1 : 0
  figure(p, X(-1.6), Y(f.distance + 0.2), homeLook, true)
  figure(p, X(-1.5 + runIn * 1.2), Y(f.distance + 3.2 - runIn * 2.6), homeLook, true)
  const bar = Y(0) - BAR * LIFT * k
  if (f.phase === "aim" || f.phase === "meter") {
    // Where the kick is aimed, at the posts, and a line of dots to it.
    line(p, X(0), Y(f.distance - 1), X(f.aim), bar + 1, "#9fc4a6", 3)
    plot(p, X(f.aim), bar - 1, "#ff6a5a")
    plot(p, X(f.aim), bar - 2, "#ff6a5a")
  }
  // The ball: on the tee until kicked, then along its flight, raised by its
  // height over its shadow.
  let along = 0
  let side = 0
  let height = 0
  if (kicking && f.kick !== null) {
    const kickNow = f.kick
    const end = kickNow.good ? f.distance + 8 : Math.min(kickNow.range, f.distance + 8)
    const share = f.phase === "result" ? 1 : clamp((s.t - f.at) / FLIGHT(f.distance), 0, 1)
    along = end * share
    const u = along / f.distance
    side = f.aim * u + windDrift(f.wind, f.distance) * u * u
    height = kickHeight(along, kickNow.range)
  }
  const bx = X(side)
  const by = Y(f.distance - along)
  plot(p, bx, by, TURF.shadow)
  plot(p, bx, by - height * LIFT * k, TURF.ball)
  if (k >= 1.6) plot(p, bx + 1, by - height * LIFT * k, TURF.ball)
  // The power meter at the right edge: red where the kick falls short, green
  // above, bright green at the top.
  const need = powerToClear(f.distance)
  meter(p, p.w - 4, Math.round(p.h * 0.15), Math.round(p.h * 0.9), [[0, need, "#6a2e2e"], [need, 0.9, "#2f6a3f"], [0.9, 1, "#4fd67a"]], f.phase === "meter" ? swingAt(f.meter, s.t, KICK_SWING) : f.phase === "aim" ? null : f.power)
}

// ---------- Soccer: drawing ----------

function drawSoccer(p: Pixels, s: State, g: Soccer): { inset: P2 } {
  const look = SOCCER_LOOKS[s.scene] ?? SOCCER_LOOKS.soccer ?? { grass: "#173b1e", field: "#22552a", stripe: "#26602f", keepers: ["#f0c93b", "#ad7bef"] }
  const top = -4.5
  const k = p.h / 26
  const cx = p.w / 2
  const X = (x: number) => cx + x * k
  const Y = (y: number) => (y - top) * k
  still(p, `soccer ${s.scene} ${p.w} ${p.h}`, q => soccerPitch(q, look, k, top, cx))
  soccerPlay(p, s, g, look, X, Y, k)
  return { inset: [1, p.h - 9] }
}

// The pitch: mown bands, the box, the six-yard box, the arc and the spot,
// and the goal from above, its net behind the line.
function soccerPitch(p: Pixels, look: PitchLook, k: number, top: number, cx: number): void {
  const X = (x: number) => cx + x * k
  const Y = (y: number) => (y - top) * k
  const paint = 0.55 / k
  for (let py = 0; py < p.h; py++) {
    const wy = (py + 0.5) / k + top
    for (let px = 0; px < p.w; px++) {
      const wx = (px + 0.5 - cx) / k
      const ax = Math.abs(wx)
      let color = wy < 0 ? look.grass : Math.floor(wy / 4) % 2 === 0 ? look.field : look.stripe
      if (wy < 0 && wy > -2 && ax < GOAL) color = py % 2 === 0 ? NET : look.grass
      const near = (value: number, target: number) => Math.abs(value - target) < paint
      const isLine =
        near(wy, 0) ||
        (near(wy, 16.5) && ax <= 20.16) ||
        (near(ax, 20.16) && wy >= 0 && wy <= 16.5) ||
        (near(wy, 5.5) && ax <= 9.16) ||
        (near(ax, 9.16) && wy >= 0 && wy <= 5.5) ||
        (wy > 16.5 && near(Math.hypot(wx, wy - 11), 9.15)) ||
        (wy < 0 && wy > -2 - paint && near(ax, GOAL)) ||
        (near(wy, -2) && ax <= GOAL)
      if (isLine) color = LINE
      p.color[py * p.w + px] = color
    }
  }
  plot(p, X(0), Y(11), LINE)
  // The goal from above: the crossbar over the line, the posts at its ends.
  line(p, X(-GOAL), Y(0), X(GOAL), Y(0), "#f6f7f2")
  rect(p, X(-GOAL) - 1, Y(0) - 1, X(-GOAL) + 1, Y(0) + 1, "#f6f7f2")
  rect(p, X(GOAL) - 1, Y(0) - 1, X(GOAL) + 1, Y(0) + 1, "#f6f7f2")
}

function soccerPlay(p: Pixels, s: State, g: Soccer, look: PitchLook, X: (x: number) => number, Y: (y: number) => number, k: number): void {
  const kicker = g.side === 0 ? s.teams.home : s.teams.away
  const keeperColor = look.keepers[g.side === 0 ? 1 : 0]
  const kickerLook: Figure = { head: HAIR, side: kicker[1], body: kicker[0], legs: "#111315" }
  // The kicker runs in from behind the spot and strikes.
  const strikeAt = g.strikeAt
  const runStart = g.phase === "runup" ? g.at : strikeAt - KICK_RUN
  const run = g.phase === "aim" || g.phase === "meter" ? 0 : clamp((s.t - runStart) / Math.max(1, strikeAt - runStart), 0, 1)
  const struck = (g.phase === "shot" || g.phase === "runup") && s.t >= strikeAt
  const done = g.phase === "result" || g.phase === "over"
  figure(p, X(-1.6 + run * 1.1), Y(14 - run * 2.4), kickerLook, true)
  // The ball: on the spot, then to its target; a save stops at the keeper.
  const zone = zoneOf(g.power)
  const flight = BALL_TIME(zone)
  const share = done ? 1 : struck ? clamp((s.t - strikeAt) / flight, 0, 1) : 0
  const outcome = g.outcome ?? (done ? "saved" : null)
  const keeperColumn = g.side === 0 ? g.keeper : g.dive === -9 ? 0 : g.dive
  const targetX = outcome === "wide" ? g.column * 5.2 + (g.column === 0 ? 4.6 : 0) : g.column * 2.6
  const end: P2 = outcome === "saved" && done ? [keeperColumn * 2.4, 0.6] : outcome === "over" ? [targetX, -3] : [targetX, outcome === "goal" ? -1.4 : 0]
  const bx = share * end[0]
  const by = 11 + share * (end[1] - 11)
  const lift = (outcome === "over" ? 3.2 : g.row === 1 ? 2.1 : 0.4) * share
  plot(p, X(bx) + 0.6, Y(by) + 0.6, "#14361a")
  plot(p, X(bx), Y(by) - lift * k * LIFT, "#f5f5f0")
  // The keeper on the line, diving across once the ball is struck (or when
  // the person dives).
  const diving = g.side === 0 ? struck || done : g.dive !== -9
  const diveFrom = g.side === 0 ? strikeAt : g.diveAt
  const reach = diving ? ease(clamp((s.t - diveFrom) / 320, 0, 1)) : 0
  const kx = keeperColumn * 2.5 * (done ? 1 : reach)
  const keeper: Figure = { head: HAIR, side: "#eef6f0", body: keeperColor, legs: "#111315" }
  figure(p, X(kx), Y(0.9), keeper, false)
  if (diving && keeperColumn !== 0) {
    plot(p, X(kx) + keeperColumn * 2, Y(0.9), keeperColor)
    plot(p, X(kx) + keeperColumn * 3, Y(0.9), "#eef6f0")
  }
  // The meter at the right edge, for the person's kicks.
  if (g.side === 0 && g.phase !== "aim") meter(p, p.w - 4, Math.round(p.h * 0.15), Math.round(p.h * 0.9), [[0, 0.45, "#6a2e2e"], [0.45, 0.8, "#2f6a3f"], [0.8, 0.93, "#4fd67a"], [0.93, 1, "#d9a33f"]], g.phase === "meter" ? swingAt(g.meter, s.t, SHOT_SWING) : g.power)
  else if (g.side === 0) meter(p, p.w - 4, Math.round(p.h * 0.15), Math.round(p.h * 0.9), [[0, 0.45, "#6a2e2e"], [0.45, 0.8, "#2f6a3f"], [0.8, 0.93, "#4fd67a"], [0.93, 1, "#d9a33f"]], null)
  // The goal mouth as the kicker sees it, bottom left: posts, bar, net, the
  // six targets and the chosen one; then the keeper's dive and the ball.
  const iw = 15
  const ih = 8
  const ix = 1
  const iy = p.h - ih - 1
  rect(p, ix - 1, iy - 1, ix + iw + 1, iy + ih + 1, "#0b130e")
  rect(p, ix + 1, iy + 1, ix + iw - 1, iy + ih, "#2a3a2e")
  rect(p, ix, iy, ix + iw, iy + 1, "#f6f7f2")
  rect(p, ix, iy, ix + 1, iy + ih, "#f6f7f2")
  rect(p, ix + iw - 1, iy, ix + iw, iy + ih, "#f6f7f2")
  const cellX = (column: number) => ix + 2 + (column + 1) * 4
  const cellY = (row: number) => iy + (row === 1 ? 2 : 5)
  if (g.side === 0 && (g.phase === "aim" || g.phase === "meter")) {
    rect(p, cellX(g.column), cellY(g.row), cellX(g.column) + 3, cellY(g.row) + 2, "#ffe066")
  }
  if (diving || done) {
    const column = keeperColumn
    rect(p, cellX(column), iy + 3, cellX(column) + 3, iy + ih - 1, keeperColor)
  }
  if (struck || done) {
    const bxInset = outcome === "wide" ? (g.column >= 0 ? ix + iw + 1 : ix - 2) : cellX(g.column) + 1
    const byInset = outcome === "over" ? iy - 1 : cellY(g.row) + 1
    plot(p, bxInset, byInset, "#ffffff")
  }
}

// ---------- Basketball: drawing ----------

function spotOf(spot: number): P2 {
  const angle = ((SPOT_ANGLES[spot] ?? 0) * Math.PI) / 180
  return [24.4 * Math.sin(angle), 5.25 + 24.4 * Math.cos(angle)]
}

function drawBasketball(p: Pixels, s: State, b: Basketball): void {
  const top = -3
  const k = p.h / 34
  const cx = p.w / 2
  const X = (x: number) => cx + x * k
  const Y = (y: number) => (y - top) * k
  still(p, `basketball ${p.w} ${p.h}`, q => basketballCourt(q, k, top, cx))
  basketballPlay(p, s, b, X, Y, k)
}

// The half court: the floor, the painted lane, the lines and arcs, the
// backboard on its arm and the rim.
function basketballCourt(p: Pixels, k: number, top: number, cx: number): void {
  const X = (x: number) => cx + x * k
  const Y = (y: number) => (y - top) * k
  const paint = 0.55 / k
  for (let py = 0; py < p.h; py++) {
    const wy = (py + 0.5) / k + top
    for (let px = 0; px < p.w; px++) {
      const wx = (px + 0.5 - cx) / k
      const ax = Math.abs(wx)
      let color = ax > 25 || wy < 0 ? COURT.stands : ax <= 8 && wy <= 19 ? COURT.paint : COURT.floor
      if (ax <= 25 + paint && wy >= -paint) {
        const near = (value: number, target: number) => Math.abs(value - target) < paint
        const toBasket = Math.hypot(wx, wy - 5.25)
        const isLine =
          near(wy, 0) ||
          near(ax, 25) ||
          (near(ax, 8) && wy <= 19) ||
          (near(wy, 19) && ax <= 8) ||
          (wy > 19 && near(Math.hypot(wx, wy - 19), 6)) ||
          (near(ax, 22) && wy <= 14.2) ||
          (wy > 14.2 && near(toBasket, 23.75)) ||
          (wy > 5.25 && near(toBasket, 4))
        if (isLine) color = COURT.line
      }
      p.color[py * p.w + px] = color
    }
  }
  // The backboard and its stanchion, then the rim and net.
  rect(p, X(-0.4), Y(-3), X(0.4) + 1, Y(4), COURT.frame)
  line(p, X(-3), Y(4), X(3), Y(4), COURT.glass)
  const rim = Math.max(1, 0.9 * k)
  disc(p, X(0), Y(5.25), rim, COURT.rim)
  if (rim >= 1.5) plot(p, X(0), Y(5.25), "#ffffff")
}

function basketballPlay(p: Pixels, s: State, b: Basketball, X: (x: number) => number, Y: (y: number) => number, k: number): void {
  // The shooter at the spot, facing the basket, rising as the jump does.
  const [sx, sy] = spotOf(Math.min(b.spot, SPOTS - 1))
  const home = s.teams.home
  const shooter: Figure = { head: COURT.hair, side: COURT.skin, body: home[0], legs: home[1] }
  const jump = b.phase === "rise" ? clamp((s.t - b.rise) / riseOf(b), 0, 1) : 0
  figure(p, X(sx), Y(sy) - jump * 1.5, shooter, true)
  // The ball: in the hands, then up and down to the rim, drawn larger the
  // higher it is over its shadow; through the net, or off the rim.
  // Held out in front, toward the basket, so it does not hide the shooter.
  const hands: P2 = [sx + (0 - sx) * 0.08, sy + (5.25 - sy) * 0.08]
  let ball: [number, number, number] = [hands[0], hands[1], 3 + jump * 3]
  if (b.phase === "flight" || b.phase === "result") {
    const u = b.phase === "result" ? 1 : clamp((s.t - b.at) / SHOT_FLIGHT, 0, 1)
    const shortBy = b.shot?.label === "air ball" ? 0.25 : b.shot?.label === "front rim" ? 0.04 : b.shot?.label === "off the back rim" ? -0.03 : 0
    const reach = 1 - shortBy
    const x = hands[0] + (0 - hands[0]) * u * reach
    const y = hands[1] + (5.25 - hands[1]) * u * reach
    const z = 8 + (10 - 8) * u + 4 * 9 * u * (1 - u)
    ball = [x, y, z]
    if (b.phase === "result") {
      const after = clamp((s.t - b.at) / 500, 0, 1)
      if (b.shot?.made) ball = [0, 5.25, 10 - 9 * after]
      else {
        const away = b.shot?.label === "air ball" ? 0 : sx >= 0 ? -1 : 1
        ball = [x + away * 6 * after, y + 5 * after, Math.max(0, 10 - 12 * after)]
      }
    }
  }
  const [bx, by, bz] = ball
  plot(p, X(bx) + bz * 0.12, Y(by) + bz * 0.12, COURT.shadow)
  disc(p, X(bx), Y(by), Math.max(0.6, (0.6 + bz * 0.03) * k), COURT.ball)
  if (b.phase === "result" && b.shot?.made && s.t - b.at < 500) plot(p, X(0), Y(5.25) + 1, "#ffffff")
  // The jump meter: short, front rim, the rim, the green band, long.
  meter(p, p.w - 4, Math.round(p.h * 0.15), Math.round(p.h * 0.9), [[0, 0.6, "#5a2e2e"], [0.6, 0.8, "#6a4a2e"], [0.8, 0.86, "#2f6a3f"], [0.86, 0.96, "#4fd67a"], [0.96, 1, "#6a4a2e"]], b.phase === "rise" ? jump : b.phase === "flight" || b.phase === "result" ? b.value : null)
}

// ---------- Baseball: drawing ----------

// Home plate at (0, 0), y out toward centre field. The camera is a centre
// and a scale, gliding from the pitch view to the whole park and back.
type Camera = { k: number; cx: number; cy: number }

function cameraOf(p: Pixels, g: Baseball, t: number): Camera {
  const pitchView: Camera = { k: p.h / 84, cx: 0, cy: 30 }
  const parkView: Camera = { k: p.h / 470, cx: 0, cy: 215 }
  const isFar = g.phase === "hit" || (g.phase === "result" && g.hit !== null && g.hit.kind !== "miss")
  const since = t - g.at
  let share = 0
  if (g.phase === "hit") share = ease(clamp(since / 450, 0, 1))
  else if (isFar) share = 1 - ease(clamp((since - 450) / 400, 0, 1))
  // In twelve steps, so each framing's park is drawn once and kept.
  share = Math.round(share * 12) / 12
  const fit = Math.min(1, p.w / (p.h * 1.1))
  const k = pitchView.k * (1 - share) + parkView.k * share * fit
  return { k, cx: 0, cy: pitchView.cy * (1 - share) + parkView.cy * share }
}

function drawBaseball(p: Pixels, s: State, g: Baseball): void {
  const cam = cameraOf(p, g, s.t)
  const { k } = cam
  const X = (x: number) => p.w / 2 + (x - cam.cx) * k
  const Y = (y: number) => p.h / 2 - (y - cam.cy) * k
  still(p, `baseball ${p.w} ${p.h} ${k.toFixed(5)} ${cam.cy.toFixed(2)}`, q => baseballPark(q, cam))
  baseballPlay(p, s, g, X, Y, k)
}

// The park through one camera: the outfield mown in bands, the warning track,
// the wall and the stands, foul ground, the infield dirt and grass, the
// mound, the chalk and the bases.
function baseballPark(p: Pixels, cam: Camera): void {
  const { k } = cam
  const X = (x: number) => p.w / 2 + (x - cam.cx) * k
  const Y = (y: number) => p.h / 2 - (y - cam.cy) * k
  const rubber: P2 = [0, 60.5]
  for (let py = 0; py < p.h; py++) {
    const wy = cam.cy - (py + 0.5 - p.h / 2) / k
    for (let px = 0; px < p.w; px++) {
      const wx = (px + 0.5 - p.w / 2) / k + cam.cx
      const r = Math.hypot(wx, wy)
      const spray = Math.atan2(wx, wy)
      const fair = wy >= 0 && Math.abs(spray) <= Math.PI / 4
      const fence = fenceAt(Math.min(Math.abs(spray), Math.PI / 4))
      let color: string
      if (r > fence + 8) color = r > fence + 60 ? PARK.back : PARK.stands
      else if (r > fence) color = PARK.wall
      else if (!fair) color = wy < -40 || r > fence ? PARK.back : PARK.foul
      else if (r > fence - 15) color = PARK.track
      else color = Math.floor(wy / 30) % 2 === 0 ? PARK.grass : PARK.mow
      // The infield: dirt within 95 feet of the rubber, the grass square
      // inside the bases, the mound and the circle round home.
      if (fair || r < 20) {
        if (Math.hypot(wx - rubber[0], wy - rubber[1]) < 95 && fair) color = PARK.dirt
        if (Math.abs(wx) + Math.abs(wy - 63.6) < 56) color = PARK.mow
        if (Math.hypot(wx - rubber[0], wy - rubber[1]) < 9) color = PARK.dirt
        if (r < 13) color = PARK.dirt
      }
      if (r < fence && wy >= 0 && Math.abs(Math.abs(wx) - wy) / Math.SQRT2 < 0.5 / k) color = PARK.chalk
      p.color[py * p.w + px] = color
    }
  }
  for (const base of [[63.6, 63.6], [0, 127.3], [-63.6, 63.6]] as const) plot(p, X(base[0]), Y(base[1]), PARK.base)
  plot(p, X(0), Y(0), PARK.base)
  plot(p, X(0), Y(60.5), PARK.base)
}

function baseballPlay(p: Pixels, s: State, g: Baseball, X: (x: number) => number, Y: (y: number) => number, k: number): void {
  // The pitcher on the mound in road grey, the batter beside the plate in
  // home white, the catcher and the umpire behind it.
  const home = s.teams.home
  const away = s.teams.away
  const pitcher: Figure = { head: away[0], side: away[1], body: PARK.away, legs: PARK.away }
  const batter: Figure = { head: home[0], side: home[1], body: PARK.home, legs: PARK.home }
  const catcher: Figure = { head: away[0], side: PARK.ump, body: PARK.away, legs: PARK.away }
  const umpire: Figure = { head: PARK.ump, side: PARK.ump, body: "#2a303d", legs: PARK.ump }
  const windup = g.phase === "windup" ? Math.sin(clamp((s.t - g.at) / WINDUP, 0, 1) * Math.PI) : 0
  figure(p, X(0), Y(60.5 + windup * 2), pitcher, false)
  figure(p, X(-4), Y(0.5), batter, false)
  figure(p, X(0), Y(-4), catcher, true)
  figure(p, X(0), Y(-8), umpire, true)
  // The bat, cocked back over the catcher, then swung round through the
  // zone toward first base (angles on the screen, y down).
  const swung = g.swungAt >= 0 ? clamp((s.t - g.swungAt) / 140, 0, 1) : 0
  const batAngle = Math.PI * 0.75 - swung * Math.PI
  const batLength = Math.max(4, 3 * k)
  const hx = X(-3)
  const hy = Y(0.5)
  line(p, hx, hy, hx + Math.cos(batAngle) * batLength, hy + Math.sin(batAngle) * batLength, PARK.bat)
  // The ball: to the plate along its lane (a curve breaking late), or off the
  // bat into the park, raised by its height over its shadow.
  if (g.phase === "pitch") {
    const ms = PITCHES[g.kind].ms
    const u = (s.t - g.release) / ms
    const y = 56 - (56 - 1.5) * u
    const breakShare = g.kind === "curve" ? clamp((u - 0.6) / 0.4, 0, 1) : 1
    const lane = g.from + (g.lane - g.from) * ease(breakShare)
    const x = lane * 1.6 * clamp(u, 0, 1.2)
    plot(p, X(x) + 0.5, Y(y) + 0.6, PARK.shadow)
    plot(p, X(x), Y(y) - 2 * k * 0.5, PARK.ball)
  } else if ((g.phase === "hit" || g.phase === "result") && g.hit !== null && g.hit.kind !== "miss") {
    const hit = g.hit
    const u = g.phase === "result" ? 1 : clamp((s.t - g.at) / HIT_TIME[hit.kind], 0, 1)
    const distance = hit.distance * u
    const x = Math.sin(hit.spray) * distance
    const y = Math.cos(hit.spray) * distance
    const apex = hit.kind === "homer" ? 120 : hit.kind === "fly out" ? 100 : hit.kind === "foul" ? 60 : 2
    const z = 4 * apex * u * (1 - u)
    plot(p, X(x), Y(y), PARK.shadow)
    disc(p, X(x), Y(y) - z * k * 0.5, z > 40 ? 0.9 : 0.5, PARK.ball)
  }
}

// ---------- The rows around the board ----------

const TITLES: Record<Sport, string> = { football: " Field goals ", soccer: " Penalties ", basketball: " Around the arc ", baseball: " Home-run derby " }

const arrow = (wind: number) => (wind === 0 ? "calm" : `${wind < 0 ? "←" : "→"}${Math.abs(wind)} mph`)
const marks = (list: readonly Penalty[]) => list.map(each => (each === "goal" ? "●" : "○")).join("")

function status(s: State): string {
  if (s.sport === "football" && s.football) {
    const f = s.football
    return `${f.distance} yd · wind ${arrow(f.wind)} · made ${f.made} (long ${f.longest}) · ${"✕".repeat(f.misses)}${"·".repeat(Math.max(0, KICK_MISSES - f.misses))}`
  }
  if (s.sport === "soccer" && s.soccer) {
    const g = s.soccer
    const [a, b] = s.teams.labels
    const tally = (list: readonly Penalty[]) => (list.length > 0 ? ` ${marks(list)}` : "")
    return `${a} ${goals(g.kicks[0])}${tally(g.kicks[0])} : ${goals(g.kicks[1])} ${b}${tally(g.kicks[1])} · kick ${Math.max(g.kicks[0].length, g.kicks[1].length) + (g.phase === "result" || g.phase === "over" ? 0 : g.side === 0 ? 1 : 0)}`
  }
  if (s.sport === "basketball" && s.basketball) {
    const b = s.basketball
    const spot = Math.min(b.spot, SPOTS - 1)
    return `spot ${spot + 1}/${SPOTS} · ball ${Math.min(b.ball + 1, BALLS)}${b.ball === BALLS - 1 ? " (money)" : ""} · ${b.points} pts`
  }
  if (s.sport === "baseball" && s.baseball) {
    const g = s.baseball
    // The radar gun's reading leads, once the ball is out of the hand.
    const pitch = g.phase === "pitch" || g.phase === "hit" || (g.phase === "result" && g.note !== "") ? `${g.kind} ${PITCHES[g.kind].mph} mph ${LANE_NAMES[g.lane + 1] ?? ""} · ` : ""
    return `${pitch}HR ${g.homers} · outs ${g.outs}/${OUTS} · long ${g.longest}`
  }
  return ""
}

// The hint row: whole items, dropped from the end until the rest fit, and
// never a word cut in two.
function fitHint(text: string, width: number): string {
  const items = text.split(" · ")
  while (items.length > 1 && items.join(" · ").length > width) items.pop()
  const line = items.join(" · ")
  if (line.length <= width) return line
  let out = ""
  for (const word of line.split(" ")) {
    const next = out === "" ? word : `${out} ${word}`
    if (next.length > width) break
    out = next
  }
  return out
}

function hint(s: State): string {
  if (s.sport === "football" && s.football) {
    const f = s.football
    if (f.phase === "over") return `${f.made} made, longest ${f.longest} · r kicks again`
    if (f.phase === "meter") return "space stops the meter at the top"
    if (f.phase === "aim") return "←→ aim into the wind · space starts the meter · m menu · r restarts · p pauses"
    return ""
  }
  if (s.sport === "soccer" && s.soccer) {
    const g = s.soccer
    if (g.phase === "aim") return "←→ ↑↓ pick a corner · space starts the meter · m menu · r restarts"
    if (g.phase === "meter") return "space strikes: the green band, not the top"
    if (g.phase === "runup") return "save it: ← → dive, ↑ or space stays"
    if (g.phase === "over") return "r for another shootout"
    return ""
  }
  if (s.sport === "basketball" && s.basketball) {
    const b = s.basketball
    if (b.phase === "set") return "space jumps · space again at the top of the jump shoots · m menu · r restarts"
    if (b.phase === "rise") return "let it go in the green"
    if (b.phase === "over") return `${b.points} points · r shoots again`
    return ""
  }
  if (s.sport === "baseball" && s.baseball) {
    const g = s.baseball
    if (g.phase === "ready") return "space for the first pitch · space swings · m menu · r restarts · p pauses"
    if (g.phase === "over") return `${g.homers} home runs · r for another round`
    return "space swings · early pulls it, late pushes it · swing early on inside pitches"
  }
  return ""
}

// The news of the moment, shown over the board.
function news(s: State): string {
  if (s.sport === "football" && s.football) {
    const f = s.football
    if (f.phase === "result" && f.kick) return f.kick.good ? `it's good from ${f.distance}` : `no good: ${f.kick.reason}`
    if (f.phase === "over") return `three misses · ${f.made} made, longest ${f.longest}`
  }
  if (s.sport === "soccer" && s.soccer) {
    const g = s.soccer
    const said: Record<Penalty, string> = { goal: "goal", saved: "saved", over: "over the bar", wide: "wide" }
    if (g.phase === "result" && g.outcome) return g.side === 0 ? said[g.outcome] : g.outcome === "goal" ? "they score" : `${said[g.outcome]}!`
    if (g.phase === "over") return g.winner === 0 ? `${s.teams.labels[0]} win the shootout` : `${s.teams.labels[1]} win the shootout`
    if (g.phase === "runup" && g.kicks[1].length === 0 && s.t - g.at < 700) return "your turn in goal"
  }
  if (s.sport === "basketball" && s.basketball) {
    const b = s.basketball
    if (b.phase === "result" && b.shot) return b.shot.made ? `${b.shot.label}${b.ball === BALLS - 1 ? ", money ball" : ""}` : b.shot.label
    if (b.phase === "over") return `${b.points} of 20 points`
  }
  if (s.sport === "baseball" && s.baseball) {
    const g = s.baseball
    if (g.phase === "result" && g.note !== "") return g.note
    if (g.phase === "over") return `${g.homers} home runs, longest ${g.longest} ft`
  }
  return ""
}

// ---------- The games' rows ----------

const GAME_TITLES: Record<Sport, string> = { football: " Football ", soccer: " Soccer ", basketball: " Basketball ", baseball: " Baseball " }
const DRILL_NAMES: Record<Sport, string> = { football: "Field goals", soccer: "Penalties", basketball: "Around the arc", baseball: "Home-run derby" }

// A piece of the scoreboard: words, after a chip of a team's colour.
type Seg = { text: string; chip?: string }

function gameSegments(s: State): Seg[] {
  const [a, b] = s.teams.labels
  const chips = (score: [number, number], ball = -1): Seg[] => [
    { text: `${a} ${score[0]}${ball === 0 ? " ●" : ""}`, chip: s.teams.home[0] },
    { text: `${b} ${score[1]}${ball === 1 ? " ●" : ""}`, chip: s.teams.away[0] },
  ]
  if (s.sport === "football" && s.footballGame) {
    const g = s.footballGame
    const over = g.phase === "over"
    return [...chips(g.score, over ? -1 : g.offense), { text: over ? "FINAL" : `Q${g.quarter} ${clockText(g.clock)}` }, ...(over ? [] : [{ text: situation(s, g) }])]
  }
  if (s.sport === "soccer" && s.soccerGame) {
    const g = s.soccerGame
    const minute = Math.min(90, Math.floor((g.elapsed / (2 * SOCCER_HALF)) * 90))
    return [...chips(g.score), { text: g.phase === "over" ? "FT" : g.phase === "half" ? "HT" : `${minute}'` }]
  }
  if (s.sport === "basketball" && s.basketballGame) {
    const g = s.basketballGame
    const over = g.phase === "over"
    return [...chips(g.score, over ? -1 : g.offense), { text: over ? "FINAL" : `${g.half === 1 ? "1ST" : "2ND"} ${clockText(g.clock)}` }, ...(over ? [] : [{ text: `shot ${Math.ceil(g.shotClock)}` }])]
  }
  if (s.sport === "baseball" && s.baseballGame) {
    const g = s.baseballGame
    if (g.phase === "over") return [...chips(g.score), { text: "FINAL" }]
    const on = ["1st", "2nd", "3rd"].filter((_, i) => g.bases[i])
    // The radar gun's reading while the ball is out of the hand, then the runners.
    const pitch = g.phase === "pitch" || g.phase === "hit" ? [{ text: `${g.kind} ${PITCHES[g.kind].mph} mph` }] : []
    return [...chips(g.score, g.half === 0 ? 0 : 1), { text: `${g.half === 0 ? "▲" : "▼"}${g.inning}` }, { text: `${g.outs} out` }, { text: `${g.balls}-${g.strikes}` }, ...pitch, { text: on.length > 0 ? `on ${on.join(", ")}` : "bases empty" }]
  }
  return []
}

// The scoreboard row: the title, then whole pieces while they fit.
function gameTop(c: Canvas, s: State, look: { ground: string; ink: string; strong: string }): void {
  const title = GAME_TITLES[s.sport]
  write(c, 0, 0, title, look.ground, look.strong, true)
  let x = title.length + 1
  for (const seg of gameSegments(s)) {
    const width = (seg.chip === undefined ? 0 : 2) + seg.text.length
    if (x + width > s.w) break
    if (seg.chip !== undefined) {
      put(c, x, 0, " ", "", seg.chip)
      x += 2
    }
    write(c, x, 0, seg.text, look.ink)
    x += seg.text.length + 3
  }
}

function gameHint(s: State): string {
  if (s.sport === "football" && s.footballGame) {
    const g = s.footballGame
    if (g.phase === "over") return "r plays again · m menu"
    if (g.phase === "kick" && g.kicker !== null) return g.kicker.phase === "meter" ? "space stops the meter at the top" : g.kicker.phase === "aim" ? "←→ aim into the wind · space starts the meter · m menu" : ""
    if (g.phase === "call") {
      if (g.menu === "play") return "1-5 call the play · ↑↓ and space work too · m menu · r restarts · p pauses"
      if (g.menu === "fourth") return "1 go for it · 2 punt · 3 field goal · m menu · p pauses"
      if (g.menu === "try") return "1 kick the extra point · 2 go for two · m menu"
      return "1-3 call the coverage · b blitz on or off · m menu · p pauses"
    }
    if (g.phase === "live") {
      if (g.offense === 0 && canThrow(g)) return "1-4 or a click throws to him · space throws to the open man · arrows move the passer"
      const c = g.men[g.holder]
      if (c !== undefined && c.team === 0 && g.holder === g.control) return "←→ cut · ↑ straight ahead · ↓ eases up · space jukes"
      if (g.offense === 0 && isRunCall(g.call) && g.holder === 3) return "the handoff, then ←→ cut · ↑ straight ahead · space jukes"
      if (g.offense === 1) return "arrows move your safety, ringed · p pauses"
      return "the ball is in the air"
    }
    return "m menu · p pauses"
  }
  if (s.sport === "soccer" && s.soccerGame) {
    const g = s.soccerGame
    if (g.phase === "over") return "r plays again · m menu"
    if (g.phase === "kickoff" && g.kicking === 0) return "arrows or space kick off · s shoots · m menu · p pauses"
    if (g.ball.holder === g.control) return "arrows dribble · space passes · s shoots · m menu · p pauses"
    return "arrows run · space tackles · the ringed man is yours · m menu · p pauses"
  }
  if (s.sport === "basketball" && s.basketballGame) {
    const g = s.basketballGame
    if (g.phase === "over") return "r plays again · m menu"
    if (g.phase === "check" && g.offense === 0) return "any key checks the ball in · arrows move · space shoots · d drives · a passes"
    if (g.rise >= 0 && g.offense === 0) return "space lets it go in the green"
    if (g.offense === 0) return "arrows move · space jumps, space again shoots · d drives · a or 1-2 passes · m menu"
    return "arrows guard · space steals, or blocks a shooter · the ringed man is yours · m menu"
  }
  if (s.sport === "baseball" && s.baseballGame) {
    const g = s.baseballGame
    if (g.phase === "over") return "r plays again · m menu"
    if (g.half === 1) return g.phase === "aim" ? "1 fastball · 2 changeup · 3 curve · arrows aim · space pitches · m menu" : "the batter is up · m menu · p pauses"
    if (g.phase === "ready") return "space calls for the pitch · space swings · → sends runners on a hit · m menu"
    if (g.phase === "hit" && g.hit !== null && HIT_NAMES[g.hit.kind] !== undefined && !g.send) return "→ sends the runners for an extra base"
    return "space swings · early pulls it, late pushes it · let the ones outside the box go"
  }
  return ""
}

function gameNews(s: State): string {
  if (s.sport === "football" && s.footballGame) {
    const g = s.footballGame
    if (g.phase === "dead" || g.phase === "over" || (g.phase === "kick" && g.kicker?.phase === "result")) return g.news
  }
  if (s.sport === "soccer" && s.soccerGame) {
    const g = s.soccerGame
    if (g.phase === "goal" || g.phase === "half" || g.phase === "restart" || g.phase === "over") return g.news
    if (g.phase === "kickoff" && g.kicking === 0 && g.elapsed === 0 && g.score[0] + g.score[1] === 0) return "kick off when you are ready"
  }
  if (s.sport === "basketball" && s.basketballGame) {
    const g = s.basketballGame
    if (g.phase === "made" || g.phase === "half" || g.phase === "over" || s.t - g.newsAt < 1200) return g.news
  }
  if (s.sport === "baseball" && s.baseballGame) {
    const g = s.baseballGame
    if (g.phase === "result" || g.phase === "switch" || g.phase === "over") return g.note
  }
  return ""
}

function gamePanel(s: State): Panel | undefined {
  if (s.sport === "football" && s.footballGame) return footballPanel(s, s.footballGame)
  return undefined
}

const modePanel = (s: State): Panel => ({ title: GAME_TITLES[s.sport].trim(), rows: ["Play a game", `${DRILL_NAMES[s.sport]}, the drill`], pick: s.menu })

function draw(surface: Surface, s: State): RenderElement {
  const look = menuLook(s.dark)
  const c = canvas(s.w, s.h, look.ground)
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) {
    smallNote("Make the pane a little bigger to play.", s.w, s.h).forEach((line, y) => write(c, 0, y, line, look.ink))
    return render(surface, c, look.ground)
  }
  const pw = s.w
  const ph = (s.h - 2) * 2
  const p = pixels(pw, ph, look.ground)
  const labels: Label[] = []
  const game = s.mode === "game"
  let ground = look.ground
  if (s.sport === "football") {
    if (game && s.footballGame) drawFootballGame(p, s, s.footballGame, labels)
    else if (!game && s.football) drawFootball(p, s, s.football)
    ground = TURF.far
  } else if (s.sport === "soccer") {
    if (game && s.soccerGame) drawSoccerGame(p, s, s.soccerGame)
    else if (!game && s.soccer) drawSoccer(p, s, s.soccer)
    ground = (SOCCER_LOOKS[s.scene] ?? SOCCER_LOOKS.soccer)?.grass ?? look.ground
  } else if (s.sport === "basketball") {
    if (game && s.basketballGame) drawBasketballGame(p, s, s.basketballGame, labels)
    else if (!game && s.basketball) drawBasketball(p, s, s.basketball)
    ground = COURT.stands
  } else if (s.sport === "baseball") {
    if (game && s.baseballGame) drawBaseballGame(p, s, s.baseballGame)
    else if (!game && s.baseball) drawBaseball(p, s, s.baseball)
    ground = PARK.back
  }
  blit(c, p, 1)
  for (const label of labels) if (label.y >= 1 && label.y < s.h - 1) write(c, label.x, label.y, label.text, label.color, label.bg, label.bold)
  if (game) gameTop(c, s, look)
  else {
    const title = TITLES[s.sport]
    write(c, 0, 0, title, look.ground, look.strong, true)
    const best = ` best ${s.best[s.sport]} `
    const room = s.w - title.length - best.length - 1
    write(c, title.length + 1, 0, status(s).slice(0, Math.max(0, room)), look.ink)
    if (title.length + best.length < s.w) write(c, s.w - best.length, 0, best, look.ink)
  }
  let hintText = game ? gameHint(s) : hint(s)
  if (s.paused) banner(c, Math.floor(s.h / 2), "paused · p resumes", true)
  else if (s.menu >= 0) {
    drawPanel(c, modePanel(s))
    hintText = "↑↓ choose · space picks · m closes"
  } else {
    const said = game ? gameNews(s) : news(s)
    if (said !== "") banner(c, 2, said)
    const panel = game ? gamePanel(s) : undefined
    if (panel !== undefined) drawPanel(c, panel)
  }
  write(c, 0, s.h - 1, fitHint(hintText, s.w), look.hint, look.ground)
  return render(surface, c, ground)
}

// ---------- The clock ----------

function isMoving(s: State): boolean {
  if (s.menu >= 0) return false
  if (s.mode === "game") {
    if (s.sport === "football" && s.footballGame) return footballMoving(s.footballGame)
    if (s.sport === "soccer" && s.soccerGame) return soccerMoving(s.soccerGame)
    if (s.sport === "basketball" && s.basketballGame) return basketballMoving(s.basketballGame)
    if (s.sport === "baseball" && s.baseballGame) return baseballMoving(s.baseballGame)
    return false
  }
  if (s.sport === "football" && s.football) return s.football.phase !== "aim" && s.football.phase !== "over"
  if (s.sport === "soccer" && s.soccer) return s.soccer.phase !== "aim" && s.soccer.phase !== "over"
  if (s.sport === "basketball" && s.basketball) return s.basketball.phase !== "set" && s.basketball.phase !== "over"
  if (s.sport === "baseball" && s.baseball) return s.baseball.phase !== "ready" && s.baseball.phase !== "over"
  return false
}

function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.paused || s.w < MIN_COLUMNS || s.h < MIN_ROWS) return 0
  return isMoving(s) ? TICK : 0
}

const clocks = new WeakMap<object, { ms: number; stop: () => void }>()

function sync(surface: Surface, s: State): void {
  const ms = cadence(s, surface)
  const running = clocks.get(surface)
  if (running?.ms === ms) return
  running?.stop()
  clocks.delete(surface)
  if (ms > 0) clocks.set(surface, { ms, stop: surface.every(ms, () => act(surface, st => tick(st, surface))) })
}

function tick(s: State, surface: Surface): boolean {
  if (!surface.isWindowFocused || s.paused) return false
  if (s.menu >= 0) return false
  s.t += TICK
  const rnd = random(s)
  if (s.mode === "game") {
    if (s.sport === "football" && s.footballGame) return footballGameTick(s, s.footballGame, rnd) || true
    if (s.sport === "soccer" && s.soccerGame) return soccerGameTick(s, s.soccerGame, rnd) || true
    if (s.sport === "basketball" && s.basketballGame) return basketballGameTick(s, s.basketballGame, rnd) || true
    if (s.sport === "baseball" && s.baseballGame) return baseballGameTick(s, s.baseballGame, rnd) || true
    return false
  }
  if (s.sport === "football" && s.football) return footballTick(s, s.football, rnd) || true
  if (s.sport === "soccer" && s.soccer) return soccerTick(s, s.soccer, rnd) || true
  if (s.sport === "basketball" && s.basketball) return basketballTick(s, s.basketball) || true
  if (s.sport === "baseball" && s.baseball) return baseballTick(s, s.baseball, rnd) || true
  return false
}

// ---------- Input ----------

function act(surface: Surface, change: (s: State) => boolean): void {
  const current = surface.state
  if (current === undefined) return
  const s: State = Object.isFrozen(current) ? (JSON.parse(JSON.stringify(current)) as State) : current
  if (!change(s)) return
  const next = { ...s, n: s.n + 1 }
  surface.setState(next)
  sync(surface, next)
}

function onKey(s: State, e: ClientKeyEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  const rnd = random(s)
  if (e.key === "p") {
    s.paused = !s.paused
    return true
  }
  if (e.key === "r") {
    s.paused = false
    start(s, rnd)
    return true
  }
  // The menu: m opens and shuts it; on it the arrows choose and space picks.
  if (e.key === "m") {
    s.menu = s.menu >= 0 ? -1 : s.mode === "game" ? 0 : 1
    s.paused = false
    return true
  }
  if (s.menu >= 0) {
    if (e.key === "up" || e.key === "down") {
      s.menu = 1 - s.menu
      return true
    }
    if (isPress(e.key) || e.key === "1" || e.key === "2") return chooseMode(s, e.key === "1" ? 0 : e.key === "2" ? 1 : s.menu, rnd)
    return false
  }
  if (s.paused) return false
  if (s.mode === "game") {
    if (s.sport === "football" && s.footballGame) return footballGameKey(s, s.footballGame, e.key, rnd)
    if (s.sport === "soccer" && s.soccerGame) return soccerGameKey(s, s.soccerGame, e.key, rnd)
    if (s.sport === "basketball" && s.basketballGame) return basketballGameKey(s, s.basketballGame, e.key, rnd)
    if (s.sport === "baseball" && s.baseballGame) return baseballGameKey(s, s.baseballGame, e.key, rnd)
    return false
  }
  if (s.sport === "football" && s.football) return footballKey(s, s.football, e.key)
  if (s.sport === "soccer" && s.soccer) return soccerKey(s, s.soccer, e.key, rnd)
  if (s.sport === "basketball" && s.basketball) return isPress(e.key) && basketballPress(s, s.basketball)
  if (s.sport === "baseball" && s.baseball) return isPress(e.key) && baseballPress(s, s.baseball, rnd)
  return false
}

// A click is the game's one button; in football it also aims at the posts
// where it lands, and in the soccer goal mouth it picks the corner.
function onPointer(s: State, e: ClientPointerEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS || s.paused || e.type !== "down") return false
  const rnd = random(s)
  const px = e.fine?.x ?? e.x + 0.5
  const py = ((e.fine?.y ?? e.y + 0.5) - 1) * 2
  const ph = (s.h - 2) * 2
  if (s.menu >= 0) {
    const row = panelRow(s.w, s.h, modePanel(s), e.x, e.y)
    return row >= 0 && chooseMode(s, row, rnd)
  }
  if (s.mode === "game") return gamePointer(s, e, px, py, ph, rnd)
  if (s.sport === "football" && s.football) {
    const f = s.football
    if (f.phase === "aim" && px < s.w - 6) {
      const view = footballView(s.w, ph, f.distance)
      f.aim = clamp(Math.round(((px - view.cx) / view.k) * 2) / 2, -14, 14)
      return true
    }
    return footballPress(s, f)
  }
  if (s.sport === "soccer" && s.soccer) {
    const g = s.soccer
    const ix = 1
    const iy = ph - 9
    if (g.phase === "aim" && g.side === 0 && px >= ix && px < ix + 15 && py >= iy && py < iy + 8) {
      g.column = clamp(Math.floor((px - ix - 2) / 4) - 1, -1, 1)
      g.row = py - iy < 4 ? 1 : 0
      return true
    }
    if (g.phase === "runup") return soccerDive(s, g, px < s.w / 3 ? -1 : px > (s.w * 2) / 3 ? 1 : 0, rnd)
    return soccerPress(s, g, rnd)
  }
  if (s.sport === "basketball" && s.basketball) return basketballPress(s, s.basketball)
  if (s.sport === "baseball" && s.baseball) return baseballPress(s, s.baseball, rnd)
  return false
}

function chooseMode(s: State, row: number, rnd: () => number): boolean {
  s.mode = row === 0 ? "game" : "drill"
  s.menu = -1
  ensure(s, rnd)
  return true
}

// A click in a game: a row of the call menu, a receiver to throw to, a
// teammate to pass to, a spot in the strike zone; or the game's one button.
function gamePointer(s: State, e: ClientPointerEvent, px: number, py: number, ph: number, rnd: () => number): boolean {
  if (s.sport === "football" && s.footballGame) {
    const g = s.footballGame
    if (g.phase === "kick" && g.kicker !== null) {
      const f = g.kicker
      if (f.phase === "aim" && px < s.w - 6) {
        const view = footballView(s.w, ph, f.distance)
        f.aim = clamp(Math.round(((px - view.cx) / view.k) * 2) / 2, -14, 14)
        return true
      }
      return f.phase === "aim" || f.phase === "meter" ? footballPress(s, f) : false
    }
    const panel = footballPanel(s, g)
    if (panel !== undefined) {
      const row = panelRow(s.w, s.h, panel, e.x, e.y)
      if (row < 0) return false
      g.pick = row
      return footballChoose(s, g, row, rnd)
    }
    if (g.offense === 0 && canThrow(g)) {
      const cam = footballCam(g, s.w, ph, s.t)
      const wx = cam.cx + (px - s.w / 2) / cam.k
      const wy = cam.cy - (py - ph / 2) / cam.k
      let best = -1
      let close = 4
      for (const i of eligible(g)) {
        const r = g.men[i]
        if (r === undefined) continue
        const d = Math.hypot(r.x - wx, r.y - wy)
        if (d < close) {
          close = d
          best = i
        }
      }
      return best >= 0 && throwTo(s, g, best, rnd)
    }
    return false
  }
  if (s.sport === "soccer" && s.soccerGame) {
    const g = s.soccerGame
    if (g.ball.holder !== g.control || (g.phase !== "play" && !(g.phase === "kickoff" && g.kicking === 0))) return false
    const cam = soccerCam(g, s.w, ph)
    const spot = { x: cam.cx + (px - s.w / 2) / cam.k, y: cam.cy + (py - ph / 2) / cam.k }
    const to = nearestOf(g, 0, spot).find(i => i !== g.control)
    if (to === undefined) return false
    g.phase = "play"
    return soccerKick(s, g, g.control, to)
  }
  if (s.sport === "basketball" && s.basketballGame) {
    const g = s.basketballGame
    if (g.offense !== 0 || g.holder !== g.control || g.rise >= 0 || (g.phase !== "live" && g.phase !== "check")) return false
    const k = Math.min(ph / 40, s.w / 52)
    const spot = { x: (px - s.w / 2) / k, y: py / k - 3 }
    let best = -1
    let close = 6
    for (const i of teammates(g)) {
      const m = g.men[i]
      if (m !== undefined && gap(m, spot) < close) {
        close = gap(m, spot)
        best = i
      }
    }
    if (best < 0) return false
    g.phase = "live"
    return hoopPass(s, g, best, rnd)
  }
  if (s.sport === "baseball" && s.baseballGame) {
    const g = s.baseballGame
    const cell = ph >= 60 ? 3 : 2
    const zx = 2
    const zy = ph - cell * 5 - 3
    if (g.half === 1 && g.phase === "aim" && px >= zx && px < zx + cell * 5 && py >= zy && py < zy + cell * 5) {
      g.aim = [Math.floor((px - zx) / cell) - 2, Math.floor((py - zy) / cell) - 2]
      return true
    }
    return baseballGameKey(s, g, " ", rnd)
  }
  return false
}

// ---------- The module ----------

const SCENE_SPORT: Record<string, Sport> = { football: "football", "football-classic": "football", soccer: "soccer", "soccer-classic": "soccer", basketball: "basketball", "basketball-classic": "basketball", baseball: "baseball", "baseball-classic": "baseball" }

// `start` is a test's: a game set up part way (a down and a spot, runners on).
type Props = { sport: Sport; scene: string; ask: number; seed: number | undefined; dark: boolean; teams: Teams; setup: JsonValue | undefined }

function propsOf(props: JsonValue): Props {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { game?: unknown; scene?: unknown; ask?: unknown; seed?: unknown; dark?: unknown; teams?: unknown; start?: JsonValue }) : {}
  const scene = typeof p.scene === "string" ? p.scene : ""
  const sport = SPORTS.find(each => each === p.game) ?? SCENE_SPORT[scene] ?? "football"
  return { sport, scene: scene === "" ? sport : scene, ask: typeof p.ask === "number" ? p.ask : 0, seed: typeof p.seed === "number" ? p.seed : undefined, dark: p.dark !== false, teams: teamsOf(p.teams, sport), setup: p.start }
}

function regionOf(props: JsonValue, surface: Surface): P2 {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 60
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 20
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

const sameTeams = (a: Teams, b: Teams) => JSON.stringify(a) === JSON.stringify(b)

const Sports: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    s = { sport: asked.sport, scene: asked.scene, ask: asked.ask, seed: asked.seed ?? freshSeed(), w, h, dark: asked.dark, paused: false, t: 0, teams: asked.teams, best: { football: 0, soccer: 0, basketball: 0, baseball: 0 }, mode: "game", menu: -1, ...(asked.setup === undefined ? {} : { setup: asked.setup }), n: 0 }
    start(s, random(s))
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.onPointer(e => act(surface, st => onPointer(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || asked.sport !== s.sport || asked.scene !== s.scene || w !== s.w || h !== s.h || asked.dark !== s.dark || !sameTeams(asked.teams, s.teams)) {
    // Play pressed again or another sport: a fresh game. A new size, look or
    // set of colours keeps the game going, drawn anew.
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    next.w = w
    next.h = h
    next.dark = asked.dark
    next.teams = asked.teams
    if (asked.ask !== next.ask || asked.sport !== next.sport || asked.scene !== next.scene) {
      next.ask = asked.ask
      next.sport = asked.sport
      next.scene = asked.scene
      next.paused = false
      next.menu = -1
      if (asked.setup === undefined) delete next.setup
      else next.setup = asked.setup
      start(next, random(next))
    }
    next.n++
    s = next
    surface.setState(s)
  }
  sync(surface, s)
  return draw(surface, s)
}

// What a pane too small to play in says: the words wrapped to its width, or
// "Too small" when they would not fit its rows; never a word cut in two.
function smallNote(text: string, w: number, h: number): string[] {
  for (const said of [text, "Too small"]) {
    const lines: string[] = []
    let line = ""
    for (const word of said.split(" ")) {
      const next = line === "" ? word : `${line} ${word}`
      if (next.length <= w) line = next
      else {
        if (line !== "") lines.push(line)
        line = word
      }
    }
    if (line !== "") lines.push(line)
    if (lines.length <= h && lines.every(each => each.length <= w)) return lines
  }
  return []
}

export default Sports
