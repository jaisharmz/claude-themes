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

// The cue games of the cue-pool and cue-carrom backdrops, made playable:
// eight-ball and carrom, drawn as the backdrop draws them (the teal cloth and
// walnut rail, the powdered board with its baselines) in half-cell "▀" pixels.
//
// Both run on one small physics step: bodies slow at a steady rate, as a ball
// rolling on cloth or a coin sliding on powder does; they meet elastically,
// bounce off cushions that lose a little, and drop once their middle is over a
// hole. The person shoots with the mouse (press, drag back, let go: the stick
// is pulled back along the drag and the shot goes the other way) or with the
// keys (the arrows aim, space charges the power). The second player is the
// computer, which aims by the ghost ball as the backdrop's players do, or a
// second person at the same keys (m switches).
//
// The clock runs only while a shot rolls, the power charges or the computer
// lines a shot up; a table waiting for the person has none.

type Variant = "pool" | "carrom"
const VARIANTS: readonly Variant[] = ["pool", "carrom"]

const MIN_COLUMNS = 24
const MIN_ROWS = 10
const MAX_COLUMNS = 120
const MAX_ROWS = 40
const TICK = 33
const DT = TICK / 1000

type P2 = [number, number]

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

// Seeded, so a test can replay a game; the seed lives in the state.
function random(s: { seed: number }): () => number {
  return () => {
    let t = (s.seed = (s.seed + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ---------- Physics ----------

// A ball, coin or striker, in table units and units a second.
export type Body = { id: number; x: number; y: number; vx: number; vy: number; r: number; m: number; on: boolean }
// A cushion's nose: a stretch of the line x = at (or y = at), facing into the
// table along `normal`.
type Rail = { horizontal: boolean; at: number; from: number; to: number; normal: 1 | -1 }
type Point = { x: number; y: number }
type Hole = { x: number; y: number; r: number }
export type Table = {
  w: number
  h: number
  rails: Rail[]
  // The points where a cushion ends at a pocket's mouth; a ball can catch one.
  jaws: Point[]
  holes: Hole[]
  // Whether a ball past the table's edge has gone down a pocket (pool, whose
  // pockets are cut into the cushions) rather than hit a wall.
  open: boolean
  // Friction: units a second lost every second, steadily (decel) and in
  // proportion to the speed (drag), so a hard shot slows quickly at first, as
  // a sliding ball does, and a soft one rolls on. Then what a cushion, another
  // body and a jaw give back.
  decel: number
  drag: number
  rail: number
  bounce: number
  jaw: number
}
// What a shot did: the first body the shooter's touched, and what dropped.
export type Shot = { first: number; drops: number[] }

const STOP = 0.4

const isRolling = (b: Body) => b.on && (b.vx !== 0 || b.vy !== 0)
export const anyRolling = (bodies: readonly Body[]) => bodies.some(isRolling)

function dropped(b: Body, table: Table): boolean {
  for (const hole of table.holes) if (Math.hypot(b.x - hole.x, b.y - hole.y) < hole.r) return true
  return table.open && (b.x < 0 || b.y < 0 || b.x > table.w || b.y > table.h)
}

function offRail(b: Body, rail: Rail, restitution: number): void {
  const along = rail.horizontal ? b.x : b.y
  if (along < rail.from || along > rail.to) return
  const depth = ((rail.horizontal ? b.y : b.x) - rail.at) * rail.normal
  // Only a ball touching the nose from the table's side: one that went into a
  // pocket's mouth and came back level with the line is left to the jaws.
  if (depth >= b.r || depth < -b.r * 0.5) return
  if (rail.horizontal) {
    b.y = rail.at + rail.normal * b.r
    if (b.vy * rail.normal < 0) b.vy = -b.vy * restitution
  } else {
    b.x = rail.at + rail.normal * b.r
    if (b.vx * rail.normal < 0) b.vx = -b.vx * restitution
  }
}

function offPoint(b: Body, p: Point, restitution: number): void {
  const dx = b.x - p.x
  const dy = b.y - p.y
  const d2 = dx * dx + dy * dy
  if (d2 >= b.r * b.r) return
  const d = Math.sqrt(d2) || 1e-6
  const nx = dx / d
  const ny = dy / d
  const into = b.vx * nx + b.vy * ny
  if (into < 0) {
    b.vx -= (1 + restitution) * into * nx
    b.vy -= (1 + restitution) * into * ny
  }
  b.x = p.x + nx * b.r
  b.y = p.y + ny * b.r
}

function substep(bodies: Body[], table: Table, h: number, shooter: number, shot: Shot): void {
  for (const b of bodies) {
    if (!isRolling(b)) continue
    const speed = Math.hypot(b.vx, b.vy)
    const slower = speed - (table.decel + table.drag * speed) * h
    if (slower <= STOP) {
      b.vx = 0
      b.vy = 0
      continue
    }
    b.vx *= slower / speed
    b.vy *= slower / speed
    b.x += b.vx * h
    b.y += b.vy * h
    if (dropped(b, table)) {
      b.on = false
      b.vx = 0
      b.vy = 0
      shot.drops.push(b.id)
      continue
    }
    for (const rail of table.rails) offRail(b, rail, table.rail)
    for (const jaw of table.jaws) offPoint(b, jaw, table.jaw)
  }
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i]
    if (a === undefined || !a.on) continue
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j]
      if (b === undefined || !b.on || (!isRolling(a) && !isRolling(b))) continue
      const dx = b.x - a.x
      const dy = b.y - a.y
      const reach = a.r + b.r
      const d2 = dx * dx + dy * dy
      if (d2 >= reach * reach) continue
      const d = Math.sqrt(d2) || 1e-6
      const nx = dx / d
      const ny = dy / d
      const wa = 1 / a.m
      const wb = 1 / b.m
      const closing = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny
      if (closing > 0) {
        // Frictionless contact: only the velocity along the line of centres
        // changes hands, so momentum is kept and a little energy lost.
        const impulse = ((1 + table.bounce) * closing) / (wa + wb)
        a.vx -= impulse * wa * nx
        a.vy -= impulse * wa * ny
        b.vx += impulse * wb * nx
        b.vy += impulse * wb * ny
        if (shot.first < 0 && (a.id === shooter || b.id === shooter)) shot.first = a.id === shooter ? b.id : a.id
      }
      const push = (reach - d) / (wa + wb)
      a.x -= nx * push * wa
      a.y -= ny * push * wa
      b.x += nx * push * wb
      b.y += ny * push * wb
    }
  }
}

// Moves every body on by dt seconds, in steps short enough that nothing goes
// through anything. Answers whether anything is still moving.
export function step(bodies: Body[], table: Table, dt: number, shooter: number, shot: Shot): boolean {
  let fastest = 0
  let smallest = Infinity
  for (const b of bodies) {
    if (!b.on) continue
    fastest = Math.max(fastest, Math.hypot(b.vx, b.vy))
    smallest = Math.min(smallest, b.r)
  }
  if (fastest === 0) return false
  const count = clamp(Math.ceil((fastest * dt) / (smallest * 0.4)), 1, 80)
  for (let k = 0; k < count; k++) substep(bodies, table, dt / count, shooter, shot)
  return anyRolling(bodies)
}

export function strike(b: Body, angle: number, speed: number): void {
  b.vx = Math.cos(angle) * speed
  b.vy = Math.sin(angle) * speed
}

// How far a body sent along `angle` goes before it meets another body or a
// cushion line, and which body it meets (-1 for a cushion).
function rayHit(bodies: readonly Body[], from: Body, angle: number, table: Table): { t: number; ball: number } {
  const dx = Math.cos(angle)
  const dy = Math.sin(angle)
  let best = 1e9
  let ball = -1
  for (const b of bodies) {
    if (!b.on || b.id === from.id) continue
    const reach = from.r + b.r
    const fx = b.x - from.x
    const fy = b.y - from.y
    const along = fx * dx + fy * dy
    if (along <= 0) continue
    const off = fx * fx + fy * fy - along * along
    if (off > reach * reach) continue
    const t = along - Math.sqrt(reach * reach - off)
    if (t < best) {
      best = Math.max(0, t)
      ball = b.id
    }
  }
  const walls = [dx > 1e-9 ? (table.w - from.r - from.x) / dx : 1e9, dx < -1e-9 ? (from.r - from.x) / dx : 1e9, dy > 1e-9 ? (table.h - from.r - from.y) / dy : 1e9, dy < -1e-9 ? (from.r - from.y) / dy : 1e9]
  const wall = Math.max(0, Math.min(...walls))
  if (wall < best) return { t: wall, ball: -1 }
  return { t: best, ball }
}

// How far p lies from the segment a to b.
function offSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const span = dx * dx + dy * dy
  const share = span < 1e-12 ? 0 : clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / span, 0, 1)
  return Math.hypot(p.x - a.x - dx * share, p.y - a.y - dy * share)
}

const isClear = (bodies: readonly Body[], a: Point, b: Point, gap: number, skip: readonly number[]) => bodies.every(body => !body.on || skip.includes(body.id) || offSegment(body, a, b) > gap)

// A pot by the ghost ball: where the shooter must be when it meets the target
// to send it at the goal, how full the hit is and how far everything goes.
type Aim = { target: number; angle: number; cut: number; travel: number; reach: number; ease: number }

function ghostAim(bodies: readonly Body[], shooter: Body, target: Body, goal: Point, jaws: readonly Point[]): Aim | undefined {
  const dx = goal.x - target.x
  const dy = goal.y - target.y
  const reach = Math.hypot(dx, dy)
  if (reach < 1e-6) return undefined
  const touch = shooter.r + target.r
  const ghost = { x: target.x - (dx / reach) * touch, y: target.y - (dy / reach) * touch }
  const travel = Math.hypot(ghost.x - shooter.x, ghost.y - shooter.y)
  if (travel < 1e-6) return undefined
  const cut = ((ghost.x - shooter.x) * dx + (ghost.y - shooter.y) * dy) / (travel * reach)
  if (cut < 0.3) return undefined
  if (!isClear(bodies, shooter, ghost, touch * 0.98, [shooter.id, target.id])) return undefined
  if (!isClear(bodies, target, goal, target.r * 2, [shooter.id, target.id])) return undefined
  if (jaws.some(jaw => offSegment(jaw, target, goal) < target.r * 1.05)) return undefined
  return { target: target.id, angle: Math.atan2(ghost.y - shooter.y, ghost.x - shooter.x), cut, travel, reach, ease: (cut * cut) / (1 + travel / 60 + reach / 50) }
}

// How far a body goes while friction slows it from v0 to v1.
function distanceBetween(v0: number, v1: number, table: Table): number {
  const a = table.decel
  const b = table.drag
  if (b < 1e-9) return (v0 * v0 - v1 * v1) / (2 * a)
  return (v0 - v1) / b - (a / (b * b)) * Math.log((a + b * v0) / (a + b * v1))
}

// The speed that carries a body `distance` and leaves it going at `end`.
function speedToCover(distance: number, end: number, table: Table): number {
  let low = end
  let high = end + 4000
  for (let k = 0; k < 40; k++) {
    const middle = (low + high) / 2
    if (distanceBetween(middle, end, table) < distance) low = middle
    else high = middle
  }
  return high
}

// The speed a shot needs for the target to reach its goal with some to spare,
// after the shooter has run to it: what the shooter hands on at the contact
// follows from the masses and the restitution.
function speedFor(aim: Aim, shooter: Body, target: Body, table: Table): number {
  const share = ((1 + table.bounce) * shooter.m) / (shooter.m + target.m)
  const atContact = speedToCover(aim.reach + 6, 0, table) / (share * Math.max(0.35, aim.cut))
  return speedToCover(aim.travel, atContact, table) * 1.08
}

// ---------- The power: dragged, or charged with space ----------

// A press of space starts the meter, which rises to full in SWING ms and
// falls again. A second press shoots at the power it showed; holding space
// (the keyboard's repeats, closer than HOLD_GAP apart) keeps it charging, and
// letting go (no repeat for RELEASE_GAP) shoots. A press is held back for
// HOLD_GAP to see whether repeats follow it, and shoots at the power of its
// own moment.
export const SWING = 1300
export const HOLD_GAP = 150
const RELEASE_GAP = 230

type Charge = { start: number; last: number; held: boolean; pending: number; pendingPower: number }

export const meterAt = (start: number, t: number) => {
  const u = (Math.max(0, t - start) / SWING) % 2
  return u <= 1 ? u : 2 - u
}

function pressSpace(charge: Charge | null, t: number): Charge {
  if (charge === null) return { start: t, last: t, held: false, pending: -1, pendingPower: 0 }
  const gap = t - charge.last
  charge.last = t
  if (charge.pending >= 0) {
    if (gap < HOLD_GAP) {
      charge.held = true
      charge.pending = -1
    }
    return charge
  }
  if (charge.held) return charge
  if (gap < HOLD_GAP) {
    charge.held = true
    return charge
  }
  charge.pending = t
  charge.pendingPower = meterAt(charge.start, t)
  return charge
}

// The power to shoot at now, or -1 while the charge goes on.
function chargeDue(charge: Charge, t: number): number {
  if (charge.pending >= 0 && t - charge.pending >= HOLD_GAP) return charge.pendingPower
  if (charge.held && t - charge.last >= RELEASE_GAP) return meterAt(charge.start, charge.last)
  return -1
}

// ---------- Eight-ball ----------

// The cloth inside the cushions' noses, two units long to one across, the
// balls a little larger than true so they read in cells. Corner pockets open
// CORNER from each corner along both cushions, side pockets SIDE either side
// of the middle.
export const L = 100
export const W = 50
export const BALL = 1.6
const CORNER = 4.6
const SIDE = 2.6
const POOL_MIN = 10
const POOL_MAX = 380
const HEAD: Point = { x: L / 4, y: W / 2 }
const FOOT: Point = { x: (L * 3) / 4, y: W / 2 }

export const POOL_TABLE: Table = {
  w: L,
  h: W,
  rails: [
    { horizontal: true, at: 0, from: CORNER, to: L / 2 - SIDE, normal: 1 },
    { horizontal: true, at: 0, from: L / 2 + SIDE, to: L - CORNER, normal: 1 },
    { horizontal: true, at: W, from: CORNER, to: L / 2 - SIDE, normal: -1 },
    { horizontal: true, at: W, from: L / 2 + SIDE, to: L - CORNER, normal: -1 },
    { horizontal: false, at: 0, from: CORNER, to: W - CORNER, normal: 1 },
    { horizontal: false, at: L, from: CORNER, to: W - CORNER, normal: -1 },
  ],
  jaws: [
    { x: CORNER, y: 0 },
    { x: L / 2 - SIDE, y: 0 },
    { x: L / 2 + SIDE, y: 0 },
    { x: L - CORNER, y: 0 },
    { x: CORNER, y: W },
    { x: L / 2 - SIDE, y: W },
    { x: L / 2 + SIDE, y: W },
    { x: L - CORNER, y: W },
    { x: 0, y: CORNER },
    { x: 0, y: W - CORNER },
    { x: L, y: CORNER },
    { x: L, y: W - CORNER },
  ],
  holes: [
    { x: 0, y: 0, r: 2.8 },
    { x: L, y: 0, r: 2.8 },
    { x: 0, y: W, r: 2.8 },
    { x: L, y: W, r: 2.8 },
    { x: L / 2, y: -0.5, r: 2.4 },
    { x: L / 2, y: W + 0.5, r: 2.4 },
  ],
  open: true,
  decel: 15,
  drag: 1.2,
  rail: 0.75,
  bounce: 0.95,
  jaw: 0.5,
}

// Where a player aims to send a ball into each pocket: a little inside its
// hole, between its jaws.
const POOL_GOALS: Point[] = [
  { x: 1.2, y: 1.2 },
  { x: L - 1.2, y: 1.2 },
  { x: 1.2, y: W - 1.2 },
  { x: L - 1.2, y: W - 1.2 },
  { x: L / 2, y: 0.2 },
  { x: L / 2, y: W - 0.2 },
]

export type Group = "solid" | "stripe"
export const groupOf = (id: number): Group | null => (id >= 1 && id <= 7 ? "solid" : id >= 9 && id <= 15 ? "stripe" : null)
const otherGroup = (group: Group): Group => (group === "solid" ? "stripe" : "solid")

// The rack, apex first, the apex on the foot spot and the triangle pointing
// at the cue ball: the eight in the middle of the third row.
const RACK = [[1], [11, 3], [14, 8, 6], [2, 13, 7, 10], [5, 12, 15, 4, 9]]

const ballAt = (id: number, x: number, y: number): Body => ({ id, x, y, vx: 0, vy: 0, r: BALL, m: 1, on: true })

export function rack(rnd: () => number): Body[] {
  const balls: Body[] = Array.from({ length: 16 }, (_, id) => ballAt(id, HEAD.x, HEAD.y))
  const gap = BALL + 0.02
  RACK.forEach((row, k) =>
    row.forEach((id, j) => {
      const b = balls[id]
      if (b === undefined) return
      b.x = FOOT.x + k * Math.sqrt(3) * gap + (rnd() - 0.5) * 0.04
      b.y = FOOT.y + (j - k / 2) * 2 * gap + (rnd() - 0.5) * 0.04
    }),
  )
  return balls
}

// The balls a player may hit first: any but the eight while the table is open,
// then their own group, then the eight.
export function legalTargets(on: readonly number[], group: Group | null): number[] {
  const objects = on.filter(id => id > 0)
  if (group === null) return objects.filter(id => id !== 8)
  const own = objects.filter(id => groupOf(id) === group)
  return own.length > 0 ? own : objects.filter(id => id === 8)
}

export type Verdict = { foul: boolean; again: boolean; groups: [Group | null, Group | null]; over: boolean; winner: number; respot: boolean; reason: string }

// The rules of a shot. A foul (the cue ball down, nothing hit, or the wrong
// ball hit first) gives the other player the cue ball in hand. Potting one of
// your own keeps the table; the first ball potted on an open table after the
// break decides the groups. The eight wins the game when it was yours to play
// and loses it otherwise, but on the break it is spotted again.
export function referee(on: readonly number[], shot: Shot, player: number, groups: readonly [Group | null, Group | null], opening: boolean): Verdict {
  const legal = legalTargets(on, groups[player] ?? null)
  const scratch = shot.drops.includes(0)
  const missed = shot.first < 0
  const wrong = !missed && !opening && !legal.includes(shot.first)
  const foul = scratch || missed || wrong
  const reason = scratch ? "scratch" : missed ? "no ball hit" : wrong ? "wrong ball first" : ""
  const next: [Group | null, Group | null] = [groups[0] ?? null, groups[1] ?? null]
  if (shot.drops.includes(8) && !opening) {
    const won = !foul && legal.includes(8)
    return { foul, again: false, groups: next, over: true, winner: won ? player : 1 - player, respot: false, reason: won ? "the eight" : foul ? `${reason} on the eight` : "the eight too soon" }
  }
  const objects = shot.drops.filter(id => id !== 0 && id !== 8)
  if (next[player] === null && !opening && !foul && objects[0] !== undefined) {
    const first = groupOf(objects[0]) ?? "solid"
    next[player] = first
    next[1 - player] = otherGroup(first)
  }
  const group = next[player]
  const own = group === null ? (opening ? objects : []) : objects.filter(id => groupOf(id) === group)
  return { foul, again: !foul && own.length > 0, groups: next, over: false, winner: -1, respot: shot.drops.includes(8), reason }
}

const isFree = (bodies: readonly Body[], x: number, y: number, r: number, skip: number) => bodies.every(b => !b.on || b.id === skip || Math.hypot(b.x - x, b.y - y) > b.r + r + 0.15)

// The cue ball in hand: the nearest free spot to where it was asked for,
// behind the head string after a scratch on the break.
function placeCueBall(bodies: readonly Body[], x: number, y: number, behindHead: boolean): P2 {
  const right = behindHead ? HEAD.x : L - BALL - 0.5
  const want: P2 = [clamp(x, BALL + 0.5, right), clamp(y, BALL + 0.5, W - BALL - 0.5)]
  if (isFree(bodies, want[0], want[1], BALL, 0)) return want
  for (let ring = 1; ring < 40; ring++) {
    for (let k = 0; k < ring * 8; k++) {
      const angle = (k / (ring * 8)) * Math.PI * 2
      const px = clamp(want[0] + Math.cos(angle) * ring * 0.8, BALL + 0.5, right)
      const py = clamp(want[1] + Math.sin(angle) * ring * 0.8, BALL + 0.5, W - BALL - 0.5)
      if (isFree(bodies, px, py, BALL, 0)) return [px, py]
    }
  }
  return want
}

// The eight back on the foot spot, or the nearest free point behind it.
function respotEight(bodies: Body[]): void {
  const eight = bodies[8]
  if (eight === undefined) return
  for (let x = FOOT.x; x < L - BALL; x += 0.5) {
    if (isFree(bodies, x, FOOT.y, BALL, 8)) {
      Object.assign(eight, { x, y: FOOT.y, vx: 0, vy: 0, on: true })
      return
    }
  }
  Object.assign(eight, { x: FOOT.x, y: FOOT.y, vx: 0, vy: 0, on: true })
}

export const poolSpeed = (power: number) => POOL_MIN + (POOL_MAX - POOL_MIN) * power

// The computer's shot: the easiest pot by the ghost ball into any pocket, at
// the strength it needs, a hair off as a person's is; with none on, a firm
// hit on the nearest ball it may play.
export function poolPlan(bodies: readonly Body[], group: Group | null, rnd: () => number): { angle: number; power: number } {
  const cue = bodies[0]
  if (cue === undefined) return { angle: 0, power: 0.5 }
  const on = bodies.filter(b => b.on).map(b => b.id)
  let best: Aim | undefined
  for (const id of legalTargets(on, group)) {
    const target = bodies[id]
    if (target === undefined) continue
    for (const goal of POOL_GOALS) {
      const aim = ghostAim(bodies, cue, target, goal, POOL_TABLE.jaws)
      if (aim !== undefined && (best === undefined || aim.ease > best.ease)) best = aim
    }
  }
  const wobble = (rnd() + rnd() - 1) * 0.5
  if (best !== undefined) {
    const target = bodies[best.target] ?? cue
    const speed = speedFor(best, cue, target, POOL_TABLE)
    return { angle: best.angle + wobble * 0.012 * (1 + best.travel / 50), power: clamp((speed - POOL_MIN) / (POOL_MAX - POOL_MIN), 0.12, 1) }
  }
  const targets = legalTargets(on, group)
    .map(id => bodies[id])
    .filter((b): b is Body => b !== undefined)
    .sort((a, b) => Math.hypot(a.x - cue.x, a.y - cue.y) - Math.hypot(b.x - cue.x, b.y - cue.y))
  const near = targets[0]
  if (near === undefined) return { angle: 0, power: 0.5 }
  return { angle: Math.atan2(near.y - cue.y, near.x - cue.x) + wobble * 0.02, power: 0.55 }
}

// Where the computer puts the cue ball in hand: the spot with the easiest pot.
function poolPlace(bodies: Body[], group: Group | null, behindHead: boolean): P2 {
  const cue = bodies[0]
  if (cue === undefined) return [HEAD.x, HEAD.y]
  const on = bodies.filter(b => b.on && b.id > 0).map(b => b.id)
  let best: P2 = placeCueBall(bodies, HEAD.x, HEAD.y, behindHead)
  let bestEase = -1
  const right = behindHead ? HEAD.x : L - 4
  for (let x = 4; x <= right; x += 8) {
    for (let y = 4; y <= W - 4; y += 7) {
      if (!isFree(bodies, x, y, BALL, 0)) continue
      const probe: Body = { ...cue, x, y, on: true }
      for (const id of legalTargets(on, group)) {
        const target = bodies[id]
        if (target === undefined) continue
        for (const goal of POOL_GOALS) {
          const aim = ghostAim(bodies, probe, target, goal, POOL_TABLE.jaws)
          if (aim !== undefined && aim.ease > bestEase) {
            bestEase = aim.ease
            best = [x, y]
          }
        }
      }
    }
  }
  return best
}

// ---------- Carrom ----------

// A board a hundred units square: the coins, the heavier striker, the four
// holes, and each player's baseline, which the striker's middle sits on.
export const Z = 100
const COIN = 2.15
const STRIKER = 2.78
const HOLE = 3.0
const BASE = 15.9
const REACH = 28.4
export const QUEEN = 19
const CARROM_MIN = 40
const CARROM_MAX = 470
const COIN_MASS = 1
const STRIKER_MASS = 2.7

export const CARROM_TABLE: Table = {
  w: Z,
  h: Z,
  rails: [
    { horizontal: true, at: 0, from: 0, to: Z, normal: 1 },
    { horizontal: true, at: Z, from: 0, to: Z, normal: -1 },
    { horizontal: false, at: 0, from: 0, to: Z, normal: 1 },
    { horizontal: false, at: Z, from: 0, to: Z, normal: -1 },
  ],
  jaws: [],
  holes: [
    { x: HOLE, y: HOLE, r: HOLE },
    { x: Z - HOLE, y: HOLE, r: HOLE },
    { x: HOLE, y: Z - HOLE, r: HOLE },
    { x: Z - HOLE, y: Z - HOLE, r: HOLE },
  ],
  open: false,
  decel: 150,
  drag: 0.6,
  rail: 0.7,
  bounce: 0.85,
  jaw: 0,
}
const CARROM_GOALS: Point[] = CARROM_TABLE.holes.map(hole => ({ x: hole.x, y: hole.y }))

// White is the first player's, at the bottom shooting up; black the second's.
export const colorOf = (id: number) => (id >= 1 && id <= 9 ? 0 : id >= 10 && id <= 18 ? 1 : -1)
const baseY = (player: number) => (player === 0 ? Z - BASE : BASE)
const forward = (player: number) => (player === 0 ? -1 : 1)

// The opening pattern: the queen in the middle, six coins round her, twelve
// round them, white and black alternating so each colour points both ways.
export function carromSetup(): Body[] {
  const middle = Z / 2
  const gap = 2 * COIN + 0.05
  const whites: Point[] = []
  const blacks: Point[] = []
  const at = (distance: number, degrees: number): Point => ({ x: middle + distance * Math.cos((degrees * Math.PI) / 180), y: middle + distance * Math.sin((degrees * Math.PI) / 180) })
  for (let k = 0; k < 6; k++) {
    ;(k % 2 ? blacks : whites).push(at(gap, 90 + 60 * k))
    ;(k % 2 ? whites : blacks).push(at(2 * gap, 90 + 60 * k))
    ;(k % 2 ? blacks : whites).push(at(gap * Math.sqrt(3), 120 + 60 * k))
  }
  const coin = (id: number, p: Point): Body => ({ id, x: p.x, y: p.y, vx: 0, vy: 0, r: COIN, m: COIN_MASS, on: true })
  return [
    { id: 0, x: middle, y: baseY(0), vx: 0, vy: 0, r: STRIKER, m: STRIKER_MASS, on: true },
    ...whites.map((p, i) => coin(i + 1, p)),
    ...blacks.map((p, i) => coin(i + 10, p)),
    coin(QUEEN, { x: middle, y: middle }),
  ]
}

// Somewhere free near the middle, for the queen or a coin put back.
function centreSpot(bodies: readonly Body[], skip: number): Point {
  const middle = Z / 2
  for (let ring = 0; ring < 14; ring++) {
    const count = Math.max(1, ring * 6)
    for (let k = 0; k < count; k++) {
      const angle = (2 * Math.PI * k) / count
      const x = middle + ring * COIN * Math.cos(angle)
      const y = middle + ring * COIN * Math.sin(angle)
      if (isFree(bodies, x, y, COIN, skip)) return { x, y }
    }
  }
  return { x: middle, y: middle }
}

function returnToCentre(bodies: Body[], id: number): void {
  const b = bodies[id]
  if (b === undefined) return
  b.on = false
  const spot = centreSpot(bodies, id)
  Object.assign(b, { x: spot.x, y: spot.y, vx: 0, vy: 0, on: true })
}

// The striker's place on a baseline nearest x that touches no coin.
function strikerSpot(bodies: readonly Body[], player: number, x: number): number {
  const y = baseY(player)
  const low = Z / 2 - REACH
  const high = Z / 2 + REACH
  const want = clamp(x, low, high)
  for (let d = 0; d <= 2 * REACH; d += 0.5) {
    for (const sign of [1, -1]) {
      const at = want + sign * d
      if (at < low || at > high) continue
      if (isFree(bodies, at, y, STRIKER, 0)) return at
    }
  }
  return want
}

// Who is waiting to cover the queen, or whether she is still on the board or
// done with.
export type Queen = "board" | "pending0" | "pending1" | "covered"
export type CarromVerdict = { foul: boolean; again: boolean; queen: Queen; back: number[]; over: boolean; winner: number; reason: string }

// The rules of a stroke. The striker in a hole is a foul and puts one of the
// player's pocketed coins back in the middle. Pocketing one of your own keeps
// the turn. The queen counts only once covered by one of your own on the same
// stroke or the next, and goes back to the middle if it is not. The board is
// won by pocketing your last coin once the queen is covered; a last coin
// before then goes back.
export function carromReferee(on: readonly number[], pocketed: readonly number[], shot: Shot, player: number, queen: Queen): CarromVerdict {
  const drops = shot.drops
  const foul = drops.includes(0)
  const mine = drops.filter(id => colorOf(id) === player)
  const back: number[] = []
  let next: Queen = queen
  const pending: Queen = player === 0 ? "pending0" : "pending1"
  let fresh = false
  if (queen === pending) {
    if (mine.length > 0 && !foul) next = "covered"
    else {
      next = "board"
      back.push(QUEEN)
    }
  }
  if (drops.includes(QUEEN)) {
    if (foul) {
      next = "board"
      back.push(QUEEN)
    } else if (mine.length > 0) next = "covered"
    else {
      next = pending
      fresh = true
    }
  }
  if (foul) {
    const own = [...pocketed, ...drops].filter(id => colorOf(id) === player && !back.includes(id))
    const last = own[own.length - 1]
    if (last !== undefined) back.push(last)
  }
  const left = (color: number) => on.filter(id => colorOf(id) === color && !drops.includes(id)).length + back.filter(id => colorOf(id) === color).length
  for (const color of [player, 1 - player]) {
    if (left(color) > 0) continue
    if (next === "covered") return { foul, again: false, queen: next, back, over: true, winner: color, reason: color === player ? "last coin" : "the other side's last coin" }
    const last = drops.filter(id => colorOf(id) === color).pop()
    if (last !== undefined) back.push(last)
  }
  const reason = foul ? "the striker went in" : back.includes(QUEEN) ? "the queen goes back" : fresh ? "cover the queen" : ""
  return { foul, again: !foul && (mine.length > 0 || fresh), queen: next, back, over: false, winner: -1, reason }
}

const carromSpeed = (power: number) => CARROM_MIN + (CARROM_MAX - CARROM_MIN) * power

// The coins a player goes for: their own and the queen while she is on.
function carromTargets(bodies: readonly Body[], player: number, queen: Queen): number[] {
  const own = bodies.filter(b => b.on && colorOf(b.id) === player).map(b => b.id)
  const pending = queen === (player === 0 ? "pending0" : "pending1")
  if (pending || !(bodies[QUEEN]?.on ?? false)) return own
  return own.length <= 1 ? [QUEEN] : [...own, QUEEN]
}

// The computer's stroke: the easiest cut from anywhere on its baseline.
export function carromPlan(bodies: readonly Body[], player: number, queen: Queen, rnd: () => number): { x: number; angle: number; power: number } {
  const striker = bodies[0]
  if (striker === undefined) return { x: Z / 2, angle: forward(player) * (Math.PI / 2), power: 0.5 }
  let best: { aim: Aim; x: number } | undefined
  for (let k = 0; k <= 14; k++) {
    const x = Z / 2 - REACH + (2 * REACH * k) / 14
    if (!isFree(bodies, x, baseY(player), STRIKER, 0)) continue
    const probe: Body = { ...striker, x, y: baseY(player), on: true }
    for (const id of carromTargets(bodies, player, queen)) {
      const target = bodies[id]
      if (target === undefined) continue
      for (const goal of CARROM_GOALS) {
        const aim = ghostAim(bodies, probe, target, goal, [])
        // forwardAim would turn anything flatter than this, and miss.
        if (aim === undefined || Math.sin(aim.angle) * forward(player) < 0.15) continue
        if (best === undefined || aim.ease > best.aim.ease) best = { aim, x }
      }
    }
  }
  const wobble = (rnd() + rnd() - 1) * 0.5
  if (best !== undefined) {
    const target = bodies[best.aim.target] ?? striker
    const speed = speedFor(best.aim, striker, target, CARROM_TABLE)
    const pot = { x: best.x, angle: best.aim.angle + wobble * 0.03, power: clamp((speed - CARROM_MIN) / (CARROM_MAX - CARROM_MIN), 0.1, 1) }
    // A pot that would leave every coin where it is (a graze that misses)
    // gives way to a stroke that plays one.
    if (tryStroke(bodies, player, pot).moved > 1.5) return pot
  }
  return carromNudge(bodies, player, queen, striker, rnd)
}

// The share of a full stroke's speed a coin hit head-on leaves with.
const HEAD_ON = ((1 + CARROM_TABLE.bounce) * STRIKER_MASS) / (STRIKER_MASS + COIN_MASS)

type Stroke = { x: number; angle: number; power: number }

// A stroke played out on a copy of the board: how far the coin that moved
// most went (a pocketed one counts as far), and whether the striker went in.
function tryStroke(bodies: readonly Body[], player: number, stroke: Stroke): { moved: number; foul: boolean } {
  const copy = bodies.map(b => ({ ...b }))
  const striker = copy[0]
  if (striker === undefined) return { moved: 0, foul: false }
  Object.assign(striker, { x: stroke.x, y: baseY(player), on: true })
  strike(striker, forwardAim(stroke.angle, player), carromSpeed(stroke.power))
  const shot: Shot = { first: -1, drops: [] }
  for (let k = 0; k < 400 && step(copy, CARROM_TABLE, DT, 0, shot); k++);
  let moved = 0
  for (const b of bodies) {
    const after = copy[b.id]
    if (b.id === 0 || !b.on || after === undefined) continue
    moved = Math.max(moved, after.on ? Math.hypot(after.x - b.x, after.y - b.y) : Z)
  }
  return { moved, foul: shot.drops.includes(0) }
}

// With no clean pot, the computer still plays a coin: straight at the nearest
// one it can reach from its baseline, its own (or the queen) before the
// other side's, hard enough to carry that coin a good way on. A coin it
// cannot reach straight (behind the baseline, or past its ends) it banks off
// the far cushion. A coin against the cushion it would be driven into goes
// nowhere, so each stroke is played out first on a copy of the board, and
// the first that moves a coin without the striker going in is taken.
function carromNudge(bodies: readonly Body[], player: number, queen: Queen, striker: Body, rnd: () => number): Stroke {
  const own = carromTargets(bodies, player, queen)
  const coins = bodies.filter(b => b.on && b.id !== 0)
  const y = baseY(player)
  // The nearest spot on the baseline for each coin a straight stroke strikes.
  const byCoin = new Map<number, Stroke & { travel: number; rank: number }>()
  for (let k = 0; k <= 28; k++) {
    const x = Z / 2 - REACH + (2 * REACH * k) / 28
    if (!isFree(bodies, x, y, STRIKER, 0)) continue
    const probe: Body = { ...striker, x, y, on: true }
    for (const coin of coins) {
      const angle = Math.atan2(coin.y - y, coin.x - x)
      // forwardAim would turn anything flatter than this.
      if (Math.sin(angle) * forward(player) < 0.15) continue
      const hit = rayHit(bodies, probe, angle, CARROM_TABLE)
      if (hit.ball <= 0) continue
      const was = byCoin.get(hit.ball)
      if (was !== undefined && was.travel <= hit.t) continue
      const atContact = speedToCover(30, 0, CARROM_TABLE) / HEAD_ON
      const speed = speedToCover(hit.t, atContact, CARROM_TABLE) * 1.1
      // A touch of wobble, so a board that comes round again is not played the same way.
      const power = clamp((speed - CARROM_MIN) / (CARROM_MAX - CARROM_MIN), 0.3, 1)
      byCoin.set(hit.ball, { x, angle: angle + (rnd() - 0.5) * 0.04, power, travel: hit.t, rank: own.includes(hit.ball) ? 0 : 1 })
    }
  }
  const straight = [...byCoin.values()].sort((a, b) => a.travel - b.travel)
  // Banks: the striker aimed at a coin's reflection in the far cushion, a
  // little to either side, so it comes back onto the coin's flank. For the
  // coins no straight stroke reaches: behind the baseline, or past its ends.
  const far = forward(player) > 0 ? Z - STRIKER : STRIKER
  const banks = (mine: boolean): Stroke[] =>
    coins
      .filter(coin => own.includes(coin.id) === mine && !byCoin.has(coin.id))
      .slice(0, 2)
      .flatMap(coin =>
        [2.5, -2.5, 4.5, -4.5].map(off => {
          const x = strikerSpot(bodies, player, coin.x - off * 2)
          return { x, angle: Math.atan2(2 * far - coin.y - y, coin.x + off - x), power: 0.95 }
        }),
      )
  const plays: Stroke[] = [...straight.filter(play => play.rank === 0).slice(0, 6), ...banks(true), ...straight.filter(play => play.rank === 1).slice(0, 4), ...banks(false).slice(0, 4)]
  let moving: Stroke | undefined
  for (const play of plays) {
    const out = tryStroke(bodies, player, play)
    if (out.moved > 1.5 && !out.foul) return play
    if (out.moved > 1.5) moving ??= play
  }
  return moving ?? plays[0] ?? { x: Z / 2, angle: forward(player) * (Math.PI / 2), power: 0.6 }
}

// A stroke from the baseline goes forward: the aim is kept within the half
// of the board ahead of the player.
function forwardAim(angle: number, player: number): number {
  const ahead = forward(player) * (Math.PI / 2)
  const off = clamp(Math.atan2(Math.sin(angle - ahead), Math.cos(angle - ahead)), -1.45, 1.45)
  return ahead + off
}

// ---------- Game state ----------

type Phase = "aim" | "place" | "roll" | "think" | "over"

// A drag: where it was pressed, and where the pointer is, in table units.
type Drag = { x: number; y: number; px: number; py: number; moved: boolean }
// The computer lining a shot up: its aim swings from `from` to `to`.
type Think = { start: number; from: number; to: number; power: number }

type Common = {
  bodies: Body[]
  phase: Phase
  turn: number
  aim: number
  power: number
  charge: Charge | null
  drag: Drag | null
  think: Think | null
  shot: Shot
  // The ids on the table when the shot was played.
  before: number[]
  breaker: number
  message: string
  winner: number
}
type Pool = Common & { groups: [Group | null, Group | null]; opening: boolean; behindHead: boolean }
type Carrom = Common & { queen: Queen; pocketed: number[]; opening: boolean }
type Game = Pool | Carrom

type State = {
  game: Variant
  ask: number
  seed: number
  w: number
  h: number
  dark: boolean
  paused: boolean
  // Milliseconds of play, moved on by the clock.
  t: number
  cpu: boolean
  wins: { pool: [number, number]; carrom: [number, number] }
  pool?: Pool
  carrom?: Carrom
  n: number
}

type Surface = ClientSurface<State>

const isComputer = (s: State, turn: number) => s.cpu && turn === 1
const nameOf = (s: State, turn: number) => (s.cpu ? (turn === 0 ? "you" : "cpu") : `player ${turn + 1}`)

const groupOrNull = (value: unknown): Group | null => (value === "solid" || value === "stripe" ? value : null)

// `start` may set the balls down where a test or a backdrop's moment wants
// them: `{ balls: [[id, x, y], ...] }` in table units, the others off.
function startBalls(start: JsonValue | undefined, count: number): [number, number, number][] | undefined {
  if (start === null || start === undefined || typeof start !== "object" || Array.isArray(start)) return undefined
  const list = (start as { balls?: unknown }).balls
  if (!Array.isArray(list)) return undefined
  const out: [number, number, number][] = []
  for (const entry of list) {
    if (!Array.isArray(entry)) continue
    const [id, x, y] = entry as unknown[]
    if (typeof id === "number" && typeof x === "number" && typeof y === "number" && id >= 0 && id < count) out.push([id, x, y])
  }
  return out.length > 0 ? out : undefined
}

function newPool(rnd: () => number, breaker: number, start?: JsonValue): Pool {
  const p: Pool = { bodies: rack(rnd), phase: "aim", turn: breaker, aim: 0, power: 0, charge: null, drag: null, think: null, shot: { first: -1, drops: [] }, before: [], breaker, message: "", winner: -1, groups: [null, null], opening: true, behindHead: false }
  const placed = startBalls(start, 16)
  if (placed !== undefined) {
    for (const b of p.bodies) b.on = false
    for (const [id, x, y] of placed) {
      const b = p.bodies[id]
      if (b !== undefined) Object.assign(b, { x, y, on: true })
    }
    p.opening = false
    const groups = (start as { groups?: unknown }).groups
    if (Array.isArray(groups)) p.groups = [groupOrNull(groups[0]), groupOrNull(groups[1])]
  }
  return p
}

function newCarrom(breaker: number, start?: JsonValue): Carrom {
  const c: Carrom = { bodies: carromSetup(), phase: "aim", turn: breaker, aim: forward(breaker) * (Math.PI / 2), power: 0, charge: null, drag: null, think: null, shot: { first: -1, drops: [] }, before: [], breaker, message: "", winner: -1, queen: "board", pocketed: [], opening: true }
  const placed = startBalls(start, 20)
  if (placed !== undefined) {
    for (const b of c.bodies) b.on = b.id === 0
    for (const [id, x, y] of placed) {
      const b = c.bodies[id]
      if (b !== undefined) Object.assign(b, { x, y, on: true })
    }
    c.opening = false
    // A board set down without the queen has her done with.
    if (!placed.some(([id]) => id === QUEEN)) c.queen = "covered"
  }
  setStriker(c, c.bodies[0]?.x ?? Z / 2)
  return c
}

function setStriker(c: Carrom, x: number): void {
  const striker = c.bodies[0]
  if (striker === undefined) return
  striker.on = false
  Object.assign(striker, { x: strikerSpot(c.bodies, c.turn, x), y: baseY(c.turn), vx: 0, vy: 0, on: true })
}

// A turn begins: the computer starts lining up, a person starts aiming.
function beginTurn(s: State, g: Game, rnd: () => number): void {
  g.charge = null
  g.drag = null
  g.power = 0
  g.think = null
  if (!isComputer(s, g.turn)) return
  let to: number
  let power: number
  if (s.game === "pool") {
    const p = g as Pool
    const cue = p.bodies[0]
    if (p.phase === "place" && cue !== undefined) {
      const [x, y] = poolPlace(p.bodies, p.groups[p.turn] ?? null, p.behindHead)
      Object.assign(cue, { x, y, on: true, vx: 0, vy: 0 })
    }
    if (p.opening && cue !== undefined) {
      const apex = p.bodies[1] ?? cue
      to = Math.atan2(apex.y - cue.y, apex.x - cue.x) + (rnd() - 0.5) * 0.01
      power = 0.95
    } else ({ angle: to, power } = poolPlan(p.bodies, p.groups[p.turn] ?? null, rnd))
  } else {
    const c = g as Carrom
    const plan = carromPlan(c.bodies, c.turn, c.queen, rnd)
    setStriker(c, plan.x)
    to = forwardAim(plan.angle, c.turn)
    power = c.opening ? 0.9 : plan.power
  }
  g.phase = "think"
  g.think = { start: s.t, from: g.aim, to, power }
}

function shoot(s: State, g: Game, power: number): void {
  const shooter = g.bodies[0]
  if (shooter === undefined) return
  g.before = g.bodies.filter(b => b.on).map(b => b.id)
  g.shot = { first: -1, drops: [] }
  g.power = power
  g.charge = null
  g.drag = null
  g.think = null
  g.message = ""
  strike(shooter, g.aim, s.game === "pool" ? poolSpeed(power) : carromSpeed(power))
  g.phase = "roll"
}

function settlePool(s: State, p: Pool, rnd: () => number): void {
  const verdict = referee(p.before, p.shot, p.turn, p.groups, p.opening)
  if (verdict.over) {
    p.phase = "over"
    p.winner = verdict.winner
    s.wins.pool[verdict.winner] = (s.wins.pool[verdict.winner] ?? 0) + 1
    const who = nameOf(s, verdict.winner)
    p.message = `${who} ${who === "you" ? "win" : "wins"}: ${verdict.reason}`
    return
  }
  const wasOpening = p.opening
  p.opening = false
  p.groups = verdict.groups
  if (verdict.respot) respotEight(p.bodies)
  if (!verdict.again) p.turn = 1 - p.turn
  const cue = p.bodies[0]
  if (verdict.foul && cue !== undefined) {
    p.behindHead = wasOpening && p.shot.drops.includes(0)
    cue.on = false
    const [x, y] = placeCueBall(p.bodies, cue.x, cue.y, p.behindHead)
    Object.assign(cue, { x, y, vx: 0, vy: 0, on: true })
    p.phase = "place"
    p.message = `${verdict.reason}: ball in hand for ${nameOf(s, p.turn)}`
  } else {
    p.phase = "aim"
    p.behindHead = false
    const potted = p.shot.drops.filter(id => id > 0).length
    p.message = verdict.again ? `${potted} down, ${nameOf(s, p.turn)} again` : `${nameOf(s, p.turn)} to shoot`
  }
  beginTurn(s, p, rnd)
}

function settleCarrom(s: State, c: Carrom, rnd: () => number): void {
  const verdict = carromReferee(c.before, c.pocketed, c.shot, c.turn, c.queen)
  c.opening = false
  c.queen = verdict.queen
  for (const id of c.shot.drops) if (id !== 0 && !c.pocketed.includes(id)) c.pocketed.push(id)
  for (const id of verdict.back) {
    c.pocketed = c.pocketed.filter(each => each !== id)
    if (id !== 0) returnToCentre(c.bodies, id)
  }
  if (verdict.over) {
    c.phase = "over"
    c.winner = verdict.winner
    s.wins.carrom[verdict.winner] = (s.wins.carrom[verdict.winner] ?? 0) + 1
    const who = nameOf(s, verdict.winner)
    c.message = `${who} ${who === "you" ? "win" : "wins"} the board`
    return
  }
  if (!verdict.again) c.turn = 1 - c.turn
  setStriker(c, Z / 2)
  c.aim = forward(c.turn) * (Math.PI / 2)
  c.phase = "aim"
  c.message = verdict.reason !== "" ? `${verdict.reason}, ${nameOf(s, c.turn)} to play` : `${nameOf(s, c.turn)} to play`
  beginTurn(s, c, rnd)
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

function banner(c: Canvas, top: number, rows: number, text: string): void {
  const line = ` ${text} `.slice(0, Math.max(0, c.w - 2))
  write(c, Math.max(0, Math.floor((c.w - line.length) / 2)), top + Math.floor(rows / 2), line, "#111111", "#e8e8e8", true)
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

// The still part of a picture (the table, the board), drawn once for a size
// and a look and copied at every frame, so a frame draws only what moves.
const stills = new Map<string, string[]>()

function still(key: string, w: number, h: number, ground: string, paint: (p: Pixels) => void): Pixels {
  let colors = stills.get(key)
  if (colors === undefined) {
    const p = pixels(w, h, ground)
    paint(p)
    colors = p.color
    if (stills.size >= 16) stills.clear()
    stills.set(key, colors)
  }
  return { w, h, color: colors.slice() }
}

function rect(p: Pixels, x0: number, y0: number, x1: number, y1: number, color: string): void {
  for (let y = Math.max(0, Math.round(y0)); y < Math.min(p.h, Math.round(y1)); y++) for (let x = Math.max(0, Math.round(x0)); x < Math.min(p.w, Math.round(x1)); x++) p.color[y * p.w + x] = color
}

// A filled circle by pixel centres, never less than the pixel it sits in.
function disc(p: Pixels, cx: number, cy: number, r: number, color: string, pick?: (dx: number, dy: number) => string): void {
  const reach = Math.max(0.75, r + 0.2)
  let drew = false
  for (let y = Math.floor(cy - reach); y <= Math.ceil(cy + reach); y++) {
    for (let x = Math.floor(cx - reach); x <= Math.ceil(cx + reach); x++) {
      const dx = x + 0.5 - cx
      const dy = y + 0.5 - cy
      if (dx * dx + dy * dy > reach * reach) continue
      plot(p, x, y, pick?.(dx, dy) ?? color)
      drew = true
    }
  }
  if (!drew) plot(p, cx, cy, pick?.(0, 0) ?? color)
}

// A ball or coin: below a pixel and a quarter of radius, always the two by
// two block nearest its middle, so every ball reads the same size as it rolls;
// larger, a disc.
function blob(p: Pixels, cx: number, cy: number, r: number, color: string, pick?: (dx: number, dy: number) => string): void {
  if (r >= 1.25) {
    disc(p, cx, cy, r, color, pick)
    return
  }
  const x0 = Math.round(cx - 1)
  const y0 = Math.round(cy - 1)
  for (let y = y0; y < y0 + 2; y++) for (let x = x0; x < x0 + 2; x++) plot(p, x, y, pick?.(x + 0.5 - cx, y - y0 - 0.5) ?? color)
}

function ring(p: Pixels, cx: number, cy: number, r: number, color: string): void {
  for (let y = Math.floor(cy - r - 1); y <= Math.ceil(cy + r + 1); y++) {
    for (let x = Math.floor(cx - r - 1); x <= Math.ceil(cx + r + 1); x++) {
      if (Math.abs(Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - r) < 0.5) plot(p, x, y, color)
    }
  }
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

// One Text per row, one span per run of cells that look alike: a space joins
// any run on its ground, whatever that run's ink.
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

// ---------- The look, from src/themes/cue-games.ts ----------

const POOL_ROOM = { light: "#e4dfd5", dark: "#101518" }
const FELT = "#1e5c59"
const CUSHION = "#174a48"
const RAIL = "#4b3021"
const RAIL_EDGE = "#2a1a11"
const HOLE_INK = "#07090a"
const IVORY = "#f1e9d6"
export const CUE_BALL = "#f7f3ea"
const INK = "#15161a"
const SIGHT = "#d8ccb2"
const SPOT = "#3f7a74"
export const BALL_COLORS = ["#e3b23c", "#3a66bd", "#cd4535", "#7650ab", "#df7c33", "#2d8a57", "#8b3232"]
const BUTTS = ["#8a3a2c", "#2f557f"]
const SHAFT = "#dcc79e"
const TIP = "#5f84ad"
const GUIDE = "#d8ccb2"

const CARROM_ROOM = { light: "#e8e0d1", dark: "#18140f" }
const BOARD = "#ead5aa"
const BOARD_SHADE = "#c9b183"
const FRAME = "#5a3923"
const FRAME_EDGE = "#3b2414"
const LINE_INK = "#3a2a1e"
const MARK = "#b8392c"
const CARROM_HOLE = "#1d140e"
export const COINS: [string, string][] = [
  ["#f1e6cb", "#cdb68a"],
  ["#2b2421", "#54463f"],
  ["#c4382c", "#e8806c"],
]
export const STRIKER_FACE = "#f4f1ea"
const STRIKER_RING = "#2f5f96"
const SKINS = ["#e3b58c", "#a96f49"]

const menuLook = (dark: boolean) => (dark ? { ground: "#1b1d21", ink: "#c8c8c8", strong: "#f0f0f0", hint: "#7d8590" } : { ground: "#efebe4", ink: "#3b3b3b", strong: "#111111", hint: "#6b6f76" })

// Where the cloth or the board sits in the board's pixels, and how many
// pixels to a unit. The power bar takes the lowest pixels.
type Layout = { pw: number; ph: number; ox: number; oy: number; s: number; edge: number }

export function poolLayout(w: number, h: number): Layout {
  const pw = w
  const ph = (h - 2) * 2
  const edge = pw >= 80 && ph >= 40 ? 3 : 2
  const s = Math.min((pw - 2 * edge - 2) / L, (ph - 2 * edge - 3) / W)
  return { pw, ph, ox: Math.round((pw - L * s) / 2), oy: Math.round((ph - 3 - W * s) / 2), s, edge }
}

export function carromLayout(w: number, h: number): Layout {
  const pw = w
  const ph = (h - 2) * 2
  const edge = ph >= 40 ? 3 : 2
  const s = Math.min((pw - 2 * edge - 12) / Z, (ph - 2 * edge - 3) / Z)
  return { pw, ph, ox: Math.round((pw - Z * s) / 2), oy: Math.round((ph - 3 - Z * s) / 2), s, edge }
}

const toPixel = (layout: Layout, x: number, y: number): P2 => [layout.ox + x * layout.s, layout.oy + y * layout.s]
const toTable = (layout: Layout, px: number, py: number): P2 => [(px - layout.ox) / layout.s, (py - layout.oy) / layout.s]

export function ballColor(id: number): string {
  if (id === 0) return CUE_BALL
  if (id === 8) return INK
  return BALL_COLORS[id <= 7 ? id - 1 : id - 9] ?? IVORY
}

function drawPoolBall(p: Pixels, layout: Layout, b: Body): void {
  const [cx, cy] = toPixel(layout, b.x, b.y)
  const r = b.r * layout.s
  const color = ballColor(b.id)
  const isStripe = b.id >= 9
  blob(p, cx, cy, r, color, (dx, dy) => {
    // Small, a stripe shows as white above its color; larger, as a band.
    if (isStripe && (r < 1.6 ? dy < 0 : Math.abs(dy) > r * 0.5)) return IVORY
    if (b.id === 8 && dx < 0 && dy < 0) return "#4a4c53"
    return color
  })
}

// The aim line: dots to where the shooter meets a ball or a cushion, then the
// way the ball it meets will go, or the way it comes off the cushion.
function drawGuide(p: Pixels, layout: Layout, bodies: readonly Body[], shooter: Body, angle: number, table: Table): void {
  const hit = rayHit(bodies, shooter, angle, table)
  const dx = Math.cos(angle)
  const dy = Math.sin(angle)
  const gx = shooter.x + dx * hit.t
  const gy = shooter.y + dy * hit.t
  const [ax, ay] = toPixel(layout, shooter.x + dx * shooter.r * 1.6, shooter.y + dy * shooter.r * 1.6)
  const [bx, by] = toPixel(layout, gx, gy)
  if (hit.t > shooter.r * 1.6) line(p, ax, ay, bx, by, GUIDE, 2)
  if (hit.ball >= 0) {
    const target = bodies[hit.ball]
    if (target === undefined) return
    const nx = target.x - gx
    const ny = target.y - gy
    const length = Math.hypot(nx, ny) || 1
    const [tx, ty] = toPixel(layout, target.x, target.y)
    const [ex, ey] = toPixel(layout, target.x + (nx / length) * 12, target.y + (ny / length) * 12)
    line(p, tx + (ex - tx) * 0.25, ty + (ey - ty) * 0.25, ex, ey, GUIDE, 2)
    ring(p, bx, by, Math.max(0.8, shooter.r * layout.s), GUIDE)
  } else {
    const flipX = gx <= shooter.r + 0.01 || gx >= table.w - shooter.r - 0.01 ? -1 : 1
    const flipY = gy <= shooter.r + 0.01 || gy >= table.h - shooter.r - 0.01 ? -1 : 1
    const [ex, ey] = toPixel(layout, gx + dx * flipX * 8, gy + dy * flipY * 8)
    line(p, bx, by, ex, ey, GUIDE, 2)
  }
}

// The cue, drawn back from the ball along the aim, pulled further the harder
// the shot.
function drawStick(p: Pixels, layout: Layout, cue: Body, angle: number, power: number, butt: string): void {
  const back = angle + Math.PI
  const dx = Math.cos(back)
  const dy = Math.sin(back)
  const from = cue.r + 1.2 + power * 10
  const length = 46
  const steps = Math.ceil(length * layout.s * 2)
  for (let k = 0; k <= steps; k++) {
    const along = from + (length * k) / steps
    const [x, y] = toPixel(layout, cue.x + dx * along, cue.y + dy * along)
    plot(p, x, y, k < 2 ? TIP : k / steps < 0.62 ? SHAFT : butt)
  }
}

function drawPower(p: Pixels, layout: Layout, power: number, color: string): void {
  const y = layout.ph - 2
  const left = layout.ox
  const width = Math.max(4, Math.round(layout.pw - 2 * layout.ox))
  rect(p, left, y, left + width, y + 1, "#2c3238")
  rect(p, left, y, left + Math.round(width * clamp(power, 0, 1)), y + 1, color)
}

// What the power bar shows: the drag's, the charging meter's or the computer's.
function currentPower(s: State, g: Common): number {
  if (g.drag !== null) return g.power
  if (g.charge !== null) return g.charge.pending >= 0 ? g.charge.pendingPower : meterAt(g.charge.start, s.t)
  if (g.think !== null) return g.think.power * clamp((s.t - g.think.start - THINK_AIM) / (THINK_SHOOT - THINK_AIM), 0, 1)
  return 0
}

// The computer swings its aim round, draws the cue back, and shoots.
const THINK_AIM = 650
const THINK_SHOOT = 1100

function drawPool(c: Canvas, s: State, p: Pool, top: number): string {
  const room = s.dark ? POOL_ROOM.dark : POOL_ROOM.light
  const layout = poolLayout(s.w, s.h)
  const { ox, oy, s: k } = layout
  const fh = W * k
  const px = still(`pool ${s.w} ${s.h} ${room}`, layout.pw, layout.ph, room, q => poolTable(q, layout))
  if (p.phase === "place" && p.behindHead) line(px, ox + HEAD.x * k, oy + 1, ox + HEAD.x * k, oy + fh - 1, SPOT, 2)
  const cue = p.bodies[0]
  const aiming = (p.phase === "aim" || p.phase === "think") && cue !== undefined && cue.on
  if (aiming && cue !== undefined) drawGuide(px, layout, p.bodies, cue, p.aim, POOL_TABLE)
  for (const b of p.bodies) if (b.on) drawPoolBall(px, layout, b)
  const power = currentPower(s, p)
  if (aiming && cue !== undefined) drawStick(px, layout, cue, p.aim, power, BUTTS[p.turn] ?? SHAFT)
  if (power > 0 || p.phase === "roll") drawPower(px, layout, p.phase === "roll" ? p.power : power, BUTTS[p.turn] ?? SHAFT)
  blit(c, px, top)
  return room
}

// The table: the rail and its edge, the cushions, the cloth, the sights, the
// pockets and the two spots.
function poolTable(px: Pixels, layout: Layout): void {
  const { ox, oy, s: k, edge } = layout
  const fw = L * k
  const fh = W * k
  rect(px, ox - edge, oy - edge, ox + fw + edge, oy + fh + edge, RAIL_EDGE)
  rect(px, ox - edge + 1, oy - edge + 1, ox + fw + edge - 1, oy + fh + edge - 1, RAIL)
  rect(px, ox, oy, ox + fw, oy + fh, CUSHION)
  rect(px, ox + 1, oy + 1, ox + fw - 1, oy + fh - 1, FELT)
  // The sights: diamonds on the rail at every eighth of the length and
  // quarter of the width.
  for (let i = 1; i < 8; i++) {
    if (i === 4) continue
    plot(px, ox + (fw * i) / 8, oy - edge + 1, SIGHT)
    plot(px, ox + (fw * i) / 8, oy + fh + edge - 2, SIGHT)
  }
  for (let i = 1; i < 4; i++) {
    plot(px, ox - edge + 1, oy + (fh * i) / 4, SIGHT)
    plot(px, ox + fw + edge - 2, oy + (fh * i) / 4, SIGHT)
  }
  for (const hole of POOL_TABLE.holes) {
    const [hx, hy] = toPixel(layout, hole.x, hole.y)
    disc(px, hx, hy, Math.max(1.1, hole.r * k * 0.85), HOLE_INK)
  }
  for (const spot of [HEAD, FOOT]) plot(px, ox + spot.x * k, oy + spot.y * k, SPOT)
}

function drawCarrom(c: Canvas, s: State, g: Carrom, top: number): string {
  const room = s.dark ? CARROM_ROOM.dark : CARROM_ROOM.light
  const layout = carromLayout(s.w, s.h)
  const px = still(`carrom ${s.w} ${s.h} ${room}`, layout.pw, layout.ph, room, q => carromBoard(q, layout))
  drawCarromPieces(px, layout, s, g)
  blit(c, px, top)
  return room
}

// The board: the frame, the plywood, a baseline on every side with a red
// circle at each end, the circles in the middle, the arrows from the corners
// and the four holes.
function carromBoard(px: Pixels, layout: Layout): void {
  const { ox, oy, s: k, edge } = layout
  const size = Z * k
  rect(px, ox - edge, oy - edge, ox + size + edge, oy + size + edge, FRAME_EDGE)
  rect(px, ox - edge + 1, oy - edge + 1, ox + size + edge - 1, oy + size + edge - 1, FRAME)
  rect(px, ox, oy, ox + size, oy + size, BOARD)
  const X = (u: number) => ox + u * k
  const Y = (u: number) => oy + u * k
  const half = 31.8
  for (const near of [BASE, Z - BASE]) {
    line(px, X(Z / 2 - half), Y(near), X(Z / 2 + half), Y(near), LINE_INK)
    line(px, X(near), Y(Z / 2 - half), X(near), Y(Z / 2 + half), LINE_INK)
    for (const along of [Z / 2 - half, Z / 2 + half]) {
      disc(px, X(along), Y(near), Math.max(0.6, COIN * k * 0.8), MARK)
      disc(px, X(near), Y(along), Math.max(0.6, COIN * k * 0.8), MARK)
    }
  }
  ring(px, X(Z / 2), Y(Z / 2), 11.5 * k, LINE_INK)
  if (k >= 0.6) ring(px, X(Z / 2), Y(Z / 2), 10.7 * k, MARK)
  for (const [cx, cy] of [[0, 0], [Z, 0], [0, Z], [Z, Z]] as const) {
    const dx = Math.sign(Z / 2 - cx)
    const dy = Math.sign(Z / 2 - cy)
    line(px, X(cx + dx * 10), Y(cy + dy * 10), X(cx + dx * 33), Y(cy + dy * 33), LINE_INK, k >= 0.6 ? 1 : 2)
  }
  for (const hole of CARROM_TABLE.holes) disc(px, X(hole.x), Y(hole.y), Math.max(1, hole.r * k), CARROM_HOLE)
}

function drawCarromPieces(px: Pixels, layout: Layout, s: State, g: Carrom): void {
  const { ox, oy, s: k, edge } = layout
  const size = Z * k
  // Pocketed coins, stacked beside the board on each owner's side: white's
  // at the bottom right, black's at the top left.
  for (const owner of [0, 1]) {
    const ids = g.pocketed.filter(id => id !== QUEEN && colorOf(id) === owner)
    const x = owner === 0 ? ox + size + edge + 2 : ox - edge - 4
    // The tray is board-coloured, so white coins and black both show.
    if (ids.length > 0 && x >= 1 && x + 3 < layout.pw) rect(px, x - 1, owner === 0 ? oy + size - ids.length * 2 - 1 : oy - 1, x + 3, owner === 0 ? oy + size + 1 : oy + ids.length * 2, BOARD_SHADE)
    ids.forEach((id, i) => {
      const y = owner === 0 ? oy + size - 1 - i * 2 : oy + i * 2
      if (x >= 0 && x + 1 < layout.pw) rect(px, x, y, x + 2, y + 1, COINS[colorOf(id)]?.[0] ?? BOARD)
    })
  }
  const striker = g.bodies[0]
  const aiming = (g.phase === "aim" || g.phase === "think") && striker !== undefined && striker.on
  if (aiming && striker !== undefined) drawGuide(px, layout, g.bodies, striker, g.aim, CARROM_TABLE)
  for (const b of g.bodies) {
    if (!b.on) continue
    const [cx, cy] = toPixel(layout, b.x, b.y)
    blob(px, cx + 0.6, cy + 0.8, b.r * k, BOARD_SHADE)
  }
  for (const b of g.bodies) {
    if (!b.on) continue
    const [cx, cy] = toPixel(layout, b.x, b.y)
    const r = b.r * k
    if (b.id === 0) {
      disc(px, cx, cy, r, STRIKER_FACE)
      if (r >= 1.2) plot(px, cx, cy, STRIKER_RING)
      continue
    }
    const [fill, rim] = COINS[b.id === QUEEN ? 2 : colorOf(b.id)] ?? ["#ffffff", "#cccccc"]
    blob(px, cx, cy, r, fill, (dx, dy) => (r >= 1.8 && Math.hypot(dx, dy) > r - 0.6 ? rim : fill))
  }
  const power = currentPower(s, g)
  if (aiming && striker !== undefined) {
    // The flicking finger, behind the striker along the aim, in the player's skin.
    const back = g.aim + Math.PI
    const reachBack = striker.r + 1.5 + power * 6
    const [fx, fy] = toPixel(layout, striker.x + Math.cos(back) * reachBack, striker.y + Math.sin(back) * reachBack)
    const [gx, gy] = toPixel(layout, striker.x + Math.cos(back) * (reachBack + 7), striker.y + Math.sin(back) * (reachBack + 7))
    line(px, fx, fy, gx, gy, SKINS[g.turn] ?? "#e3b58c")
  }
  if (power > 0 || g.phase === "roll") drawPower(px, layout, g.phase === "roll" ? g.power : power, SKINS[g.turn] ?? MARK)
}

// ---------- The rows around the board ----------

function poolStatus(s: State, p: Pool): string {
  const short = (turn: number) => (s.cpu ? (turn === 0 ? "you" : "cpu") : `p${turn + 1}`)
  const left = (turn: number) => {
    const group = p.groups[turn]
    if (group === null || group === undefined) return "open"
    const count = p.bodies.filter(b => b.on && groupOf(b.id) === group).length
    return `${group}s ${count}`
  }
  const turn = p.phase === "over" ? "" : ` · ${short(p.turn)} to ${p.phase === "place" ? "place" : "shoot"}`
  return `${short(0)} ${left(0)} · ${short(1)} ${left(1)}${turn}`
}

function carromStatus(s: State, g: Carrom): string {
  const short = (turn: number) => (s.cpu ? (turn === 0 ? "you" : "cpu") : `p${turn + 1}`)
  const left = (color: number) => g.bodies.filter(b => b.on && colorOf(b.id) === color).length
  const queen = g.queen === "covered" ? "queen done" : g.queen === "board" ? "queen on" : "queen to cover"
  const turn = g.phase === "over" ? "" : ` · ${short(g.turn)} to play`
  return `${short(0)} white ${left(0)} · ${short(1)} black ${left(1)} · ${queen}${turn}`
}

const HINTS: Record<Variant, Record<"aim" | "place" | "wait" | "over", string>> = {
  pool: {
    aim: "drag back from the cue ball · ←→ aim · space power · m 2p/cpu · r rack",
    place: "ball in hand: drag it or use the arrows · space sets it down",
    wait: "the computer is shooting · m to take over · r new rack · p pause",
    over: "r for a new rack · m 2p/cpu",
  },
  carrom: {
    aim: "drag back from the striker · ←→ slide · ↑↓ aim · space power · m 2p/cpu",
    place: "",
    wait: "the computer is playing · m to take over · r new board · p pause",
    over: "r for a new board · m 2p/cpu",
  },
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

function hintOf(s: State, g: Common): string {
  const set = HINTS[s.game]
  if (g.phase === "over") return set.over
  if (g.phase === "place") return set.place
  if (g.phase === "think" || (g.phase === "roll" && isComputer(s, g.turn))) return set.wait
  return set.aim
}

function draw(surface: Surface, s: State): RenderElement {
  const look = menuLook(s.dark)
  const c = canvas(s.w, s.h, look.ground)
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) {
    smallNote("Make the pane a little bigger to play.", s.w, s.h).forEach((line, y) => write(c, 0, y, line, look.ink))
    return render(surface, c, look.ground)
  }
  const g = s.game === "pool" ? s.pool : s.carrom
  if (g === undefined) return render(surface, c, look.ground)
  const top = 1
  const ground = s.game === "pool" && s.pool ? drawPool(c, s, s.pool, top) : s.carrom ? drawCarrom(c, s, s.carrom, top) : look.ground
  const title = s.game === "pool" ? " Pool " : " Carrom "
  write(c, 0, 0, title, look.ground, look.strong, true)
  const wins = s.game === "pool" ? s.wins.pool : s.wins.carrom
  const right = ` wins ${wins[0]}-${wins[1]} `
  const status = s.game === "pool" && s.pool ? poolStatus(s, s.pool) : s.carrom ? carromStatus(s, s.carrom) : ""
  const room = s.w - title.length - right.length - 1
  write(c, title.length + 1, 0, status.slice(0, Math.max(0, room)), look.ink)
  if (title.length + right.length < s.w) write(c, s.w - right.length, 0, right, look.ink)
  const rows = s.h - 2
  if (s.paused) banner(c, top, rows, "paused · p resumes")
  else if (g.phase === "over") banner(c, top, rows, `${g.message} · r plays again`)
  const said = g.phase === "over" || g.message === "" ? hintOf(s, g) : `${g.message} · ${hintOf(s, g)}`
  write(c, 0, s.h - 1, fitHint(said, s.w), look.hint, look.ground)
  return render(surface, c, ground)
}

// ---------- The clock ----------

function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.paused || s.w < MIN_COLUMNS || s.h < MIN_ROWS) return 0
  const g = s.game === "pool" ? s.pool : s.carrom
  if (g === undefined) return 0
  if (g.phase === "roll" || g.phase === "think" || g.charge !== null) return TICK
  return 0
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
  const g = s.game === "pool" ? s.pool : s.carrom
  if (g === undefined) return false
  s.t += TICK
  const rnd = random(s)
  if (g.phase === "roll") {
    const table = s.game === "pool" ? POOL_TABLE : CARROM_TABLE
    if (!step(g.bodies, table, DT, 0, g.shot)) {
      if (s.game === "pool" && s.pool) settlePool(s, s.pool, rnd)
      else if (s.carrom) settleCarrom(s, s.carrom, rnd)
    }
    return true
  }
  if (g.phase === "think" && g.think !== null) {
    const think = g.think
    const share = clamp((s.t - think.start) / THINK_AIM, 0, 1)
    const turn = Math.atan2(Math.sin(think.to - think.from), Math.cos(think.to - think.from))
    g.aim = think.from + turn * share * share * (3 - 2 * share)
    if (s.t - think.start >= THINK_SHOOT) {
      g.aim = think.to
      shoot(s, g, think.power)
    }
    return true
  }
  if (g.charge !== null) {
    const due = chargeDue(g.charge, s.t)
    if (due >= 0) shoot(s, g, Math.max(0.02, due))
    return true
  }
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

// A new rack or board, the other player breaking.
function again(s: State, rnd: () => number): void {
  if (s.game === "pool") {
    s.pool = newPool(rnd, s.pool === undefined ? 0 : 1 - s.pool.breaker)
    beginTurn(s, s.pool, rnd)
  } else {
    s.carrom = newCarrom(s.carrom === undefined ? 0 : 1 - s.carrom.breaker)
    beginTurn(s, s.carrom, rnd)
  }
}

const isSpace = (key: string) => key === " " || key === "space" || key === "return"
const AIM_STEP = (2 * Math.PI) / 180
const FINE_STEP = (0.4 * Math.PI) / 180

function onKey(s: State, e: ClientKeyEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  const rnd = random(s)
  const g = s.game === "pool" ? s.pool : s.carrom
  if (g === undefined) return false
  if (e.key === "p") {
    s.paused = !s.paused
    return true
  }
  if (e.key === "r") {
    s.paused = false
    again(s, rnd)
    return true
  }
  if (e.key === "m") {
    s.cpu = !s.cpu
    if (g.phase === "think" && !isComputer(s, g.turn)) {
      g.phase = "aim"
      g.think = null
    } else if ((g.phase === "aim" || g.phase === "place") && isComputer(s, g.turn)) beginTurn(s, g, rnd)
    return true
  }
  if (s.paused || g.phase === "roll" || g.phase === "think" || g.phase === "over") return false
  if (s.game === "pool" && s.pool) return poolKey(s, s.pool, e.key)
  if (s.carrom) return carromKey(s, s.carrom, e.key)
  return false
}

function poolKey(s: State, p: Pool, key: string): boolean {
  const cue = p.bodies[0]
  if (cue === undefined) return false
  if (p.phase === "place") {
    const moves: Record<string, P2> = { left: [-1.5, 0], right: [1.5, 0], up: [0, -1.5], down: [0, 1.5], a: [-1.5, 0], d: [1.5, 0], w: [0, -1.5], s: [0, 1.5] }
    const move = moves[key]
    if (move !== undefined) {
      const [x, y] = placeCueBall(p.bodies, cue.x + move[0], cue.y + move[1], p.behindHead)
      cue.x = x
      cue.y = y
      return true
    }
    if (isSpace(key)) {
      p.phase = "aim"
      return true
    }
    return false
  }
  return aimKey(s, p, key, false)
}

function carromKey(s: State, g: Carrom, key: string): boolean {
  const striker = g.bodies[0]
  if (striker === undefined) return false
  if (g.charge === null) {
    const slide = key === "left" || key === "a" ? -1.2 : key === "right" || key === "d" ? 1.2 : 0
    if (slide !== 0) {
      // The striker slides as its player sees it: the far player's left is
      // the screen's right.
      setStriker(g, striker.x + slide * (g.turn === 0 ? 1 : -1))
      return true
    }
  }
  return aimKey(s, g, key, true)
}

// The keys every table shares: turning the aim, and space for the power.
function aimKey(s: State, g: Game, key: string, isCarrom: boolean): boolean {
  if (isSpace(key)) {
    g.charge = pressSpace(g.charge, s.t)
    return true
  }
  if (g.charge !== null) return false
  const turns: Record<string, number> = isCarrom ? { up: -AIM_STEP, down: AIM_STEP, w: -AIM_STEP, s: AIM_STEP } : { left: -AIM_STEP, right: AIM_STEP, a: -AIM_STEP, d: AIM_STEP, up: -FINE_STEP, down: FINE_STEP, w: -FINE_STEP, s: FINE_STEP }
  const turn = turns[key]
  if (turn === undefined) return false
  g.aim += turn
  if (isCarrom) g.aim = forwardAim(g.aim, g.turn)
  return true
}

// A press, drag and let-go: the shot goes the other way from the drag, as
// hard as the drag is long (DRAG_FULL units for full power). A click with no
// drag aims at the point clicked.
export const DRAG_FULL = 34

function onPointer(s: State, e: ClientPointerEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS || s.paused) return false
  const g = s.game === "pool" ? s.pool : s.carrom
  if (g === undefined || g.phase === "roll" || g.phase === "think" || g.phase === "over") return false
  if (e.type !== "down" && e.type !== "move" && e.type !== "up") return false
  if (e.type === "move" && e.button === undefined && g.drag === null && g.phase !== "place") return false
  if (e.type === "move" && e.button === undefined && g.phase === "place") return false
  const layout = s.game === "pool" ? poolLayout(s.w, s.h) : carromLayout(s.w, s.h)
  const pxX = e.fine?.x ?? e.x + 0.5
  const pxY = ((e.fine?.y ?? e.y + 0.5) - 1) * 2
  const [x, y] = toTable(layout, pxX, pxY)
  const shooter = g.bodies[0]
  if (shooter === undefined) return false
  if (s.game === "pool" && s.pool && g.phase === "place") {
    const p = s.pool
    shooter.on = false
    const [cx, cy] = placeCueBall(p.bodies, x, y, p.behindHead)
    Object.assign(shooter, { x: cx, y: cy, on: true })
    if (e.type === "up") p.phase = "aim"
    return true
  }
  if (s.game === "carrom" && s.carrom && e.type === "down") {
    // A press on the baseline away from the striker slides it there.
    const c = s.carrom
    if (Math.abs(y - baseY(c.turn)) < 5 && Math.abs(x - shooter.x) > shooter.r * 1.8) {
      setStriker(c, x)
      g.drag = null
      return true
    }
  }
  if (e.type === "down") {
    g.charge = null
    g.drag = { x, y, px: x, py: y, moved: false }
    g.power = 0
    return true
  }
  const drag = g.drag
  if (drag === null) return false
  drag.px = x
  drag.py = y
  const dx = drag.x - x
  const dy = drag.y - y
  const length = Math.hypot(dx, dy)
  if (length > 1.2) drag.moved = true
  if (drag.moved && length > 0.01) {
    g.aim = Math.atan2(dy, dx)
    if (s.game === "carrom") g.aim = forwardAim(g.aim, g.turn)
    g.power = clamp(length / DRAG_FULL, 0, 1)
  }
  if (e.type === "up") {
    g.drag = null
    if (!drag.moved) {
      g.aim = Math.atan2(y - shooter.y, x - shooter.x)
      if (s.game === "carrom") g.aim = forwardAim(g.aim, g.turn)
      g.power = 0
      return true
    }
    if (g.power >= 0.03) shoot(s, g, g.power)
    else g.power = 0
  }
  return true
}

// ---------- The module ----------

type Props = { game: Variant; ask: number; seed: number | undefined; dark: boolean; start: JsonValue | undefined; cpu: boolean }

function propsOf(props: JsonValue): Props {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { game?: unknown; ask?: unknown; seed?: unknown; dark?: unknown; start?: JsonValue; scene?: unknown; players?: unknown }) : {}
  const game = VARIANTS.find(each => each === p.game) ?? (p.scene === "cue-carrom" ? "carrom" : "pool")
  return { game, ask: typeof p.ask === "number" ? p.ask : 0, seed: typeof p.seed === "number" ? p.seed : undefined, dark: p.dark !== false, start: p.start, cpu: p.players !== 2 }
}

function regionOf(props: JsonValue, surface: Surface): P2 {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 60
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 20
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

function startGame(s: State, start: JsonValue | undefined): void {
  const rnd = random(s)
  if (s.game === "pool") {
    s.pool = newPool(rnd, 0, start)
    beginTurn(s, s.pool, rnd)
  } else {
    s.carrom = newCarrom(0, start)
    beginTurn(s, s.carrom, rnd)
  }
}

const Cue: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    s = { game: asked.game, ask: asked.ask, seed: asked.seed ?? freshSeed(), w, h, dark: asked.dark, paused: false, t: 0, cpu: asked.cpu, wins: { pool: [0, 0], carrom: [0, 0] }, n: 0 }
    startGame(s, asked.start)
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.onPointer(e => act(surface, st => onPointer(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || asked.game !== s.game || w !== s.w || h !== s.h || asked.dark !== s.dark) {
    // Play pressed again, another table, a new size or a new look: a new
    // state, drawn now. The tables are laid out from the size at every draw,
    // so a resize keeps the game going.
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    next.w = w
    next.h = h
    next.dark = asked.dark
    if (asked.ask !== next.ask || asked.game !== next.game) {
      next.ask = asked.ask
      next.game = asked.game
      next.paused = false
      startGame(next, asked.start)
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

export default Cue
