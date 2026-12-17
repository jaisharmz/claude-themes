import type { ClientKeyEvent, ClientModule, ClientSurface, JsonValue, RenderElement } from "claude-code"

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

// Space Rocks, the rock-field game of the arcade-rocks backdrop
// (src/themes/rocks.ts), played by hand in its palette, light or dark with
// the window.
//
// A small ship in open space turns, thrusts and coasts on its own momentum,
// and everything wraps round the edges. Shots break rocks into smaller ones,
// each by its material: stone splits in two, ice shatters into three fast
// shards, metal takes a dent before it splits, and a glowing rock leaves a
// pickup (a shield charge, a spread of three shots, or a spare ship). The
// shield holds a moment and recharges; the jump through hyperspace lands on
// the clearest spot it can find and then cools down. Each wave brings one
// more rock and a little more speed, metal joins from the second, and now
// and then a comet crosses.
//
// A terminal sends no key-up, so a turn or a thrust press acts a moment and
// its repeats keep it going, as the platformer's runs do.
//
// The rules are exported for the backdrop, which plays a whole game with them
// at build time, and for the tests. Drawn in text cells: a top row (the game,
// the score, the wave, the ships, the best), the field in half-cell pixels,
// and a row of keys. A clock runs only while the ship is in play.

// ---------- The rules ----------

export type Kind = "stone" | "ice" | "metal" | "glow"
export type Size = 1 | 2 | 3
export type PickupKind = "shield" | "spread" | "life"
export const KINDS: readonly Kind[] = ["stone", "ice", "metal", "glow"]

// Distances are in field units (a field is about 100 tall), times in seconds.
export const RADIUS: Readonly<Record<Size, number>> = { 1: 3, 2: 5.5, 3: 9 }
export const SPEED: Readonly<Record<Size, readonly [number, number]>> = { 1: [12, 19], 2: [8, 13], 3: [5, 8.5] }
export const RULES = {
  spin: 1.3,
  shipRadius: 3,
  nose: 4.6,
  turn: 4.2,
  thrust: 62,
  drag: 0.55,
  topSpeed: 50,
  shotSpeed: 85,
  shotLife: 0.8,
  shots: 4,
  spreadShots: 9,
  spread: 0.2,
  fireGap: 0.16,
  spreadTime: 8,
  shieldTime: 1.6,
  shieldCooldown: 9,
  hyperCooldown: 5,
  hyperGap: 0.35,
  lives: 3,
  lifeEvery: 3000,
  respawn: 1.6,
  safeTime: 2.2,
  waveGap: 2.2,
  pickupLife: 7,
  pickupRadius: 3.5,
  cometEvery: [24, 40] as const,
  cometSpeed: 40,
  cometRadius: 3.2,
  // A turn or a thrust press acts this long, and a repeat while it acts
  // keeps it going this long past the repeat.
  press: 0.16,
  thrustPress: 0.24,
  repeat: 0.11,
} as const

// Points for breaking a rock, by material and size: the small ones are worth
// more, and metal most, since it takes two shots.
export const POINTS: Readonly<Record<Kind, Readonly<Record<Size, number>>>> = {
  stone: { 3: 10, 2: 25, 1: 50 },
  ice: { 3: 15, 2: 30, 1: 40 },
  metal: { 3: 40, 2: 60, 1: 90 },
  glow: { 3: 30, 2: 45, 1: 70 },
}
export const DENT_POINTS = 5
export const COMET_POINTS = 150
// A cleared wave is worth this much for each wave so far.
export const WAVE_BONUS = 100

// What a rock breaks into: stone and metal split in two of the next size, ice
// shatters into three of the smallest, a glowing rock splits into plain
// stone. The smallest of any break to nothing.
export function piecesOf(kind: Kind, size: Size): { kind: Kind; size: Size; count: number } | undefined {
  if (size === 1) return undefined
  if (kind === "ice") return { kind: "ice", size: 1, count: 3 }
  return { kind: kind === "glow" ? "stone" : kind, size: (size - 1) as Size, count: 2 }
}
export const hitsOf = (kind: Kind) => (kind === "metal" ? 2 : 1)

// How many big rocks a wave starts with: one more each wave, as many as the
// field has room for.
export function waveCount(wave: number, w: number, h: number): number {
  const room = Math.max(2, Math.floor((w * h) / 1600))
  return Math.max(1, Math.min(2 + wave, room, 12))
}
export const waveSpeed = (wave: number) => Math.min(1.6, 1 + 0.07 * (Math.max(1, wave) - 1))

export function seeded(seed: number): () => number {
  let state = seed | 0
  return () => {
    let t = (state = (state + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// A rock's outline: each corner's distance as a share of its radius, the
// corners evenly round it. Four shapes of each material, the same in every
// game, so the backdrop draws the very rocks the game does.
export const SHAPES = 4
const outlines = new Map<string, readonly number[]>()
export function shapeOf(kind: Kind, shape: number): readonly number[] {
  const name = `${kind}${shape % SHAPES}`
  const known = outlines.get(name)
  if (known !== undefined) return known
  const rnd = seeded(KINDS.indexOf(kind) * 97 + (shape % SHAPES) * 13 + 5)
  const [count, low] = kind === "ice" ? [6, 0.66] : kind === "metal" ? [11, 0.86] : kind === "glow" ? [9, 0.8] : [9, 0.7]
  const made = Array.from({ length: count }, () => low + (1 - low) * rnd())
  outlines.set(name, made)
  return made
}

// The outline's distance from the middle at angle `theta` in the rock's own
// frame: on the straight edge between the two corners either side.
export function edgeAt(radii: readonly number[], theta: number): number {
  const n = radii.length
  const step = (2 * Math.PI) / n
  const a = ((theta % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
  const i = Math.floor(a / step) % n
  const r1 = radii[i] ?? 1
  const r2 = radii[(i + 1) % n] ?? 1
  const t1 = i * step
  return (r1 * r2 * Math.sin(step)) / (r1 * Math.sin(a - t1) + r2 * Math.sin(t1 + step - a))
}

export type Rock = { id: number; kind: Kind; size: Size; x: number; y: number; vx: number; vy: number; angle: number; spin: number; hp: number; shape: number }
export type Shot = { id: number; x: number; y: number; vx: number; vy: number; until: number }
export type Pickup = { id: number; kind: PickupKind; x: number; y: number; vx: number; vy: number; until: number }
export type Comet = { id: number; x: number; y: number; vx: number; vy: number }
// A puff where something broke, for the drawing: what broke and when.
export type Burst = { id: number; x: number; y: number; at: number; what: Kind | "ship" | "comet" | "dent" | "jump" }

export type Ship = {
  x: number
  y: number
  vx: number
  vy: number
  // Clockwise from straight up, in radians.
  angle: number
  alive: boolean
  // When a lost ship comes back, and until when a new one passes through rocks.
  respawnAt: number
  safeUntil: number
  shieldUntil: number
  shieldReady: number
  hyperReady: number
  // Mid-jump: when the ship comes out again, or -1.
  outAt: number
  fireReady: number
  spreadUntil: number
  // The press windows: which way it turns and until when, and until when it thrusts.
  turn: number
  turnUntil: number
  thrustUntil: number
  thrusting: boolean
}

export type Game = {
  w: number
  h: number
  time: number
  rng: number
  next: number
  ship: Ship
  rocks: Rock[]
  shots: Shot[]
  pickups: Pickup[]
  comet: Comet | null
  nextComet: number
  bursts: Burst[]
  score: number
  lives: number
  wave: number
  // When the next wave drifts in, or -1 while one is on; when the last was cleared.
  waveAt: number
  clearedAt: number
  over: boolean
  overAt: number
  nextLife: number
  deaths: number
  // How far in from the edges a jump may land: the backdrop keeps its ship
  // off the hidden margin round its screen.
  inset: number
}

// The game's own random numbers, kept in its state so a game is the same
// every time from its seed and its inputs.
export function random(g: { rng: number }): number {
  let t = (g.rng = (g.rng + 0x6d2b79f5) | 0)
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const between = (g: Game, low: number, high: number) => low + (high - low) * random(g)
export const wrap = (value: number, size: number) => ((value % size) + size) % size

// From a to b the short way round the field.
export function delta(g: { w: number; h: number }, ax: number, ay: number, bx: number, by: number): [number, number] {
  let dx = bx - ax
  let dy = by - ay
  dx -= g.w * Math.round(dx / g.w)
  dy -= g.h * Math.round(dy / g.h)
  return [dx, dy]
}

const distance = (g: Game, ax: number, ay: number, bx: number, by: number) => Math.hypot(...delta(g, ax, ay, bx, by))

export function newGame(w: number, h: number, seed: number, options: { lives?: number; firstWave?: number; inset?: number } = {}): Game {
  const g: Game = {
    w,
    h,
    time: 0,
    rng: seed | 0,
    next: 1,
    ship: freshShip(w, h, 0),
    rocks: [],
    shots: [],
    pickups: [],
    comet: null,
    nextComet: 0,
    bursts: [],
    score: 0,
    lives: options.lives ?? RULES.lives,
    wave: 0,
    waveAt: options.firstWave ?? 0,
    clearedAt: -1,
    over: false,
    overAt: -1,
    nextLife: RULES.lifeEvery,
    deaths: 0,
    inset: options.inset ?? 0,
  }
  g.ship.safeUntil = 0
  g.nextComet = between(g, RULES.cometEvery[0], RULES.cometEvery[1])
  if (g.waveAt <= 0) {
    g.wave = 1
    spawnWave(g)
    g.waveAt = -1
  }
  return g
}

function freshShip(w: number, h: number, time: number): Ship {
  return {
    x: w / 2,
    y: h / 2,
    vx: 0,
    vy: 0,
    angle: 0,
    alive: true,
    respawnAt: -1,
    safeUntil: time + RULES.safeTime,
    shieldUntil: 0,
    shieldReady: 0,
    hyperReady: 0,
    outAt: -1,
    fireReady: 0,
    spreadUntil: 0,
    turn: 0,
    turnUntil: 0,
    thrustUntil: 0,
    thrusting: false,
  }
}

// A new rock, `kind` and `size`, at a place and drifting at the wave's pace.
function rock(g: Game, kind: Kind, size: Size, x: number, y: number, heading: number, extra: [number, number] = [0, 0]): Rock {
  const [low, high] = SPEED[size]
  const speed = between(g, low, high) * waveSpeed(g.wave)
  return {
    id: g.next++,
    kind,
    size,
    x: wrap(x, g.w),
    y: wrap(y, g.h),
    vx: Math.sin(heading) * speed + extra[0],
    vy: -Math.cos(heading) * speed + extra[1],
    angle: random(g) * 2 * Math.PI,
    spin: (random(g) * 2 - 1) * RULES.spin,
    hp: hitsOf(kind),
    shape: Math.floor(random(g) * SHAPES),
  }
}

// The first wave shows each of its materials; later ones open with stone and,
// from the second, metal, then draw the rest by weight.
function materialFor(g: Game, index: number): Kind {
  if (g.wave <= 1) return (["stone", "ice", "glow"] as const)[index % 3] ?? "stone"
  if (index === 0) return "stone"
  if (index === 1) return "metal"
  const weights: [Kind, number][] = [
    ["stone", 3],
    ["ice", 1.4],
    ["glow", 1],
    ["metal", Math.min(3, g.wave - 1)],
  ]
  let pick = random(g) * weights.reduce((sum, [, weight]) => sum + weight, 0)
  for (const [kind, weight] of weights) {
    pick -= weight
    if (pick < 0) return kind
  }
  return "stone"
}

// A wave drifts in from the edges, never on top of the ship.
export function spawnWave(g: Game): void {
  const count = waveCount(g.wave, g.w, g.h)
  const r = RADIUS[3]
  for (let i = 0; i < count; i++) {
    let x = 0
    let y = 0
    for (let tries = 0; tries < 12; tries++) {
      const onSide = random(g) < g.h / (g.w + g.h)
      x = onSide ? between(g, -r, r) : random(g) * g.w
      y = onSide ? random(g) * g.h : between(g, -r, r)
      if (distance(g, x, y, g.ship.x, g.ship.y) > 28) break
    }
    g.rocks.push(rock(g, materialFor(g, i), 3, x, y, random(g) * 2 * Math.PI))
  }
}

// A comet from beyond one edge, through a point of the middle half of the
// field (or the one given), out past the far side.
export function launchComet(g: Game, target?: readonly [number, number]): Comet {
  const [tx, ty] = target ?? [g.w * between(g, 0.25, 0.75), g.h * between(g, 0.25, 0.75)]
  const side = Math.floor(random(g) * 4)
  const off = RULES.cometRadius + 10
  const along = random(g)
  const [x, y] = side === 0 ? [-off, g.h * along] : side === 1 ? [g.w + off, g.h * along] : side === 2 ? [g.w * along, -off] : [g.w * along, g.h + off]
  const length = Math.hypot(tx - x, ty - y) || 1
  const comet = { id: g.next++, x, y, vx: ((tx - x) / length) * RULES.cometSpeed, vy: ((ty - y) / length) * RULES.cometSpeed }
  g.comet = comet
  return comet
}

const noseOf = (ship: Ship): [number, number] => [ship.x + Math.sin(ship.angle) * RULES.nose, ship.y - Math.cos(ship.angle) * RULES.nose]
const isFlying = (ship: Ship) => ship.alive && ship.outAt < 0
export const isShielded = (g: Game) => isFlying(g.ship) && g.time < g.ship.shieldUntil

// ---------- Controls ----------

export type Input = { turn: number; thrust: boolean }

// What the press windows ask for now.
export function controlsOf(g: Game): Input {
  const ship = g.ship
  return { turn: g.time < ship.turnUntil ? ship.turn : 0, thrust: g.time < ship.thrustUntil }
}

export function pressTurn(g: Game, dir: -1 | 1): void {
  const ship = g.ship
  const isRepeat = ship.turn === dir && g.time < ship.turnUntil
  ship.turn = dir
  ship.turnUntil = isRepeat ? Math.max(ship.turnUntil, g.time + RULES.repeat) : g.time + RULES.press
}

export function pressThrust(g: Game): void {
  const ship = g.ship
  ship.thrustUntil = g.time < ship.thrustUntil ? Math.max(ship.thrustUntil, g.time + RULES.repeat) : g.time + RULES.thrustPress
}

// A shot from the nose, or three with a spread; never past the cap on shots
// in flight, and never faster than the gun recovers.
export function fire(g: Game): boolean {
  const ship = g.ship
  if (!isFlying(ship) || g.over || g.time < ship.fireReady) return false
  const isSpread = g.time < ship.spreadUntil
  const turns = isSpread ? [-RULES.spread, 0, RULES.spread] : [0]
  if (g.shots.length + turns.length > (isSpread ? RULES.spreadShots : RULES.shots)) return false
  const [nx, ny] = noseOf(ship)
  for (const turn of turns) {
    const a = ship.angle + turn
    g.shots.push({ id: g.next++, x: wrap(nx, g.w), y: wrap(ny, g.h), vx: ship.vx + Math.sin(a) * RULES.shotSpeed, vy: ship.vy - Math.cos(a) * RULES.shotSpeed, until: g.time + RULES.shotLife })
  }
  ship.fireReady = g.time + RULES.fireGap
  return true
}

export function raiseShield(g: Game): boolean {
  const ship = g.ship
  if (!isFlying(ship) || g.over || g.time < ship.shieldReady) return false
  ship.shieldUntil = g.time + RULES.shieldTime
  ship.shieldReady = g.time + RULES.shieldCooldown
  return true
}

// Into hyperspace: the ship is gone a moment, then comes out where the rocks
// are furthest.
export function hyperspace(g: Game): boolean {
  const ship = g.ship
  if (!isFlying(ship) || g.over || g.time < ship.hyperReady) return false
  g.bursts.push({ id: g.next++, x: ship.x, y: ship.y, at: g.time, what: "jump" })
  ship.outAt = g.time + RULES.hyperGap
  ship.hyperReady = g.time + RULES.hyperCooldown
  ship.thrusting = false
  return true
}

// How clear a spot is: the room to the nearest rock's edge, or the comet's.
export function clearance(g: Game, x: number, y: number): number {
  let room = Infinity
  for (const each of g.rocks) room = Math.min(room, distance(g, x, y, each.x, each.y) - RADIUS[each.size])
  if (g.comet !== null) room = Math.min(room, Math.hypot(g.comet.x - x, g.comet.y - y) - RULES.cometRadius)
  return room
}

function land(g: Game): void {
  const ship = g.ship
  let best: [number, number] = [ship.x, ship.y]
  let bestRoom = -Infinity
  for (let i = 0; i < 16; i++) {
    const x = g.inset + random(g) * (g.w - 2 * g.inset)
    const y = g.inset + random(g) * (g.h - 2 * g.inset)
    const room = clearance(g, x, y)
    if (room > bestRoom) {
      bestRoom = room
      best = [x, y]
    }
  }
  ship.x = best[0]
  ship.y = best[1]
  ship.vx = 0
  ship.vy = 0
  ship.outAt = -1
  ship.safeUntil = Math.max(ship.safeUntil, g.time + 0.4)
  g.bursts.push({ id: g.next++, x: ship.x, y: ship.y, at: g.time, what: "jump" })
}

// ---------- Breaking things ----------

function pickupAt(g: Game, x: number, y: number): void {
  const roll = random(g)
  const kind: PickupKind = roll < 0.45 ? "shield" : roll < 0.85 ? "spread" : "life"
  const heading = random(g) * 2 * Math.PI
  g.pickups.push({ id: g.next++, kind, x, y, vx: Math.sin(heading) * 4, vy: -Math.cos(heading) * 4, until: g.time + RULES.pickupLife })
}

// A rock broken: its points, its pieces flung apart round where it was, and
// a glowing rock's pickup.
export function breakRock(g: Game, target: Rock, push: readonly [number, number] = [0, 0]): Rock[] {
  g.rocks = g.rocks.filter(each => each.id !== target.id)
  g.score += POINTS[target.kind][target.size]
  g.bursts.push({ id: g.next++, x: target.x, y: target.y, at: g.time, what: target.kind })
  const pieces = piecesOf(target.kind, target.size)
  const made: Rock[] = []
  if (pieces !== undefined) {
    const start = random(g) * 2 * Math.PI
    for (let i = 0; i < pieces.count; i++) {
      const heading = start + (i * 2 * Math.PI) / pieces.count + between(g, -0.3, 0.3)
      const out = RADIUS[pieces.size] * 0.8
      const piece = rock(g, pieces.kind, pieces.size, target.x + Math.sin(heading) * out, target.y - Math.cos(heading) * out, heading, [target.vx * 0.5 + push[0] * 0.04, target.vy * 0.5 + push[1] * 0.04])
      made.push(piece)
      g.rocks.push(piece)
    }
  }
  if (target.kind === "glow") pickupAt(g, target.x, target.y)
  return made
}

// A shot lands: metal dents first and is knocked along; anything else breaks.
export function hitRock(g: Game, target: Rock, shot: { vx: number; vy: number }): Rock[] {
  if (target.hp > 1) {
    target.hp--
    target.vx += shot.vx * 0.05
    target.vy += shot.vy * 0.05
    g.score += DENT_POINTS
    g.bursts.push({ id: g.next++, x: target.x, y: target.y, at: g.time, what: "dent" })
    return []
  }
  return breakRock(g, target, [shot.vx, shot.vy])
}

function breakComet(g: Game): void {
  const comet = g.comet
  if (comet === null) return
  g.comet = null
  g.score += COMET_POINTS
  g.bursts.push({ id: g.next++, x: comet.x, y: comet.y, at: g.time, what: "comet" })
  pickupAt(g, wrap(comet.x, g.w), wrap(comet.y, g.h))
}

function lose(g: Game): void {
  const ship = g.ship
  ship.alive = false
  ship.thrusting = false
  ship.respawnAt = g.time + RULES.respawn
  g.lives = Math.max(0, g.lives - 1)
  g.deaths++
  g.bursts.push({ id: g.next++, x: ship.x, y: ship.y, at: g.time, what: "ship" })
  if (g.lives === 0) {
    g.over = true
    g.overAt = g.time
  }
}

// A rock that meets the shield bounces off it, as off a wall moving with the ship.
function bounce(g: Game, target: Rock, dx: number, dy: number): void {
  const ship = g.ship
  const gap = Math.hypot(dx, dy) || 1
  const nx = dx / gap
  const ny = dy / gap
  const along = (target.vx - ship.vx) * nx + (target.vy - ship.vy) * ny
  if (along < 0) {
    target.vx -= 2 * along * nx
    target.vy -= 2 * along * ny
  }
  const reach = RADIUS[target.size] + RULES.shipRadius + 0.2
  target.x = wrap(ship.x + nx * reach, g.w)
  target.y = wrap(ship.y + ny * reach, g.h)
}

function collide(g: Game): void {
  // Shots against rocks and the comet.
  for (const shot of [...g.shots]) {
    const struck = g.rocks.find(each => distance(g, shot.x, shot.y, each.x, each.y) < RADIUS[each.size] + 0.6)
    if (struck !== undefined) {
      g.shots = g.shots.filter(each => each.id !== shot.id)
      hitRock(g, struck, shot)
      continue
    }
    const comet = g.comet
    if (comet !== null && Math.hypot(comet.x - shot.x, comet.y - shot.y) < RULES.cometRadius + 1) {
      g.shots = g.shots.filter(each => each.id !== shot.id)
      breakComet(g)
    }
  }
  const ship = g.ship
  if (!isFlying(ship)) return
  const shielded = g.time < ship.shieldUntil
  const safe = g.time < ship.safeUntil
  for (const each of [...g.rocks]) {
    const [dx, dy] = delta(g, ship.x, ship.y, each.x, each.y)
    if (Math.hypot(dx, dy) >= RADIUS[each.size] + RULES.shipRadius) continue
    if (shielded || safe) bounce(g, each, dx, dy)
    else {
      lose(g)
      return
    }
  }
  const comet = g.comet
  if (comet !== null && Math.hypot(comet.x - ship.x, comet.y - ship.y) < RULES.cometRadius + RULES.shipRadius) {
    if (shielded) breakComet(g)
    else if (!safe) {
      lose(g)
      return
    }
  }
  for (const pickup of [...g.pickups]) {
    if (distance(g, ship.x, ship.y, pickup.x, pickup.y) >= RULES.pickupRadius + RULES.shipRadius) continue
    g.pickups = g.pickups.filter(each => each.id !== pickup.id)
    if (pickup.kind === "shield") {
      ship.shieldReady = g.time
      ship.shieldUntil = g.time + RULES.shieldTime
    } else if (pickup.kind === "spread") ship.spreadUntil = g.time + RULES.spreadTime
    else g.lives++
  }
}

// ---------- The step ----------

// The world `dt` seconds on, the ship steered by `input`.
export function step(g: Game, dt: number, input: Input = controlsOf(g)): void {
  g.time += dt
  const t = g.time
  const ship = g.ship
  if (ship.alive && ship.outAt >= 0 && t >= ship.outAt) land(g)
  if (isFlying(ship)) {
    ship.angle += input.turn * RULES.turn * dt
    ship.thrusting = input.thrust
    if (input.thrust) {
      ship.vx += Math.sin(ship.angle) * RULES.thrust * dt
      ship.vy -= Math.cos(ship.angle) * RULES.thrust * dt
    }
    const keep = Math.exp(-RULES.drag * dt)
    ship.vx *= keep
    ship.vy *= keep
    const speed = Math.hypot(ship.vx, ship.vy)
    if (speed > RULES.topSpeed) {
      ship.vx *= RULES.topSpeed / speed
      ship.vy *= RULES.topSpeed / speed
    }
    ship.x = wrap(ship.x + ship.vx * dt, g.w)
    ship.y = wrap(ship.y + ship.vy * dt, g.h)
  } else ship.thrusting = false
  if (!ship.alive && !g.over && t >= ship.respawnAt) {
    const kept = ship
    g.ship = { ...freshShip(g.w, g.h, t), shieldReady: kept.shieldReady, hyperReady: kept.hyperReady }
  }
  for (const each of g.rocks) {
    each.x = wrap(each.x + each.vx * dt, g.w)
    each.y = wrap(each.y + each.vy * dt, g.h)
    each.angle += each.spin * dt
  }
  for (const shot of g.shots) {
    shot.x = wrap(shot.x + shot.vx * dt, g.w)
    shot.y = wrap(shot.y + shot.vy * dt, g.h)
  }
  g.shots = g.shots.filter(shot => t < shot.until)
  for (const pickup of g.pickups) {
    pickup.x = wrap(pickup.x + pickup.vx * dt, g.w)
    pickup.y = wrap(pickup.y + pickup.vy * dt, g.h)
  }
  g.pickups = g.pickups.filter(pickup => t < pickup.until)
  if (g.comet === null && t >= g.nextComet && g.wave > 0 && !g.over) {
    launchComet(g)
    g.nextComet = t + between(g, RULES.cometEvery[0], RULES.cometEvery[1])
  }
  const comet = g.comet
  if (comet !== null) {
    comet.x += comet.vx * dt
    comet.y += comet.vy * dt
    const off = RULES.cometRadius + 12
    if (comet.x < -off || comet.y < -off || comet.x > g.w + off || comet.y > g.h + off) g.comet = null
  }
  collide(g)
  g.bursts = g.bursts.filter(burst => t - burst.at < 1)
  if (g.rocks.length === 0 && g.waveAt < 0 && !g.over) {
    g.waveAt = t + RULES.waveGap
    g.clearedAt = t
    g.score += WAVE_BONUS * g.wave
  }
  if (g.waveAt >= 0 && t >= g.waveAt && !g.over) {
    g.wave++
    g.waveAt = -1
    spawnWave(g)
  }
  while (g.score >= g.nextLife) {
    g.lives++
    g.nextLife += RULES.lifeEvery
  }
}

// ---------- Colours ----------

type Paint = { body: string; light: string; dark: string; mark: string }
export type Look = {
  ground: string
  frame: string
  ink: string
  dim: string
  strong: string
  star: string
  starDim: string
  ship: string
  canopy: string
  flame: string
  flameHot: string
  shot: string
  shield: string
  comet: string
  cometTail: string
  cometFade: string
  burst: string
  burstFade: string
  rocks: Readonly<Record<Kind, Paint>>
  pickups: Readonly<Record<PickupKind, string>>
}

// The backdrop's palette, light and dark: src/themes/rocks.ts draws with it too.
export const LIGHT: Look = {
  ground: "#eef2f7",
  frame: "#dfe5ee",
  ink: "#66728c",
  dim: "#a3adc0",
  strong: "#26304a",
  star: "#b4bfd2",
  starDim: "#d9e0ea",
  ship: "#e0503a",
  canopy: "#ffcf7a",
  flame: "#f39a2c",
  flameHot: "#ffd36b",
  shot: "#d9762b",
  shield: "#2f8fd0",
  comet: "#3a64a8",
  cometTail: "#8fb0de",
  cometFade: "#cbd9ee",
  burst: "#e39a3c",
  burstFade: "#e8cfa8",
  rocks: {
    stone: { body: "#9a8e7f", light: "#c4b9aa", dark: "#6e6357", mark: "#4a4239" },
    ice: { body: "#6fbfd9", light: "#bde9f5", dark: "#3e8fae", mark: "#f4ffff" },
    metal: { body: "#7b879b", light: "#b3bdcc", dark: "#4f596b", mark: "#2f3646" },
    glow: { body: "#e3892f", light: "#f8bd5e", dark: "#b05a1d", mark: "#fff3c4" },
  },
  pickups: { shield: "#2f8fd0", spread: "#c83fa6", life: "#3e9e4c" },
}

export const DARK: Look = {
  ground: "#0b1020",
  frame: "#161d33",
  ink: "#8792b0",
  dim: "#4f5a78",
  strong: "#e8edff",
  star: "#7f8bb0",
  starDim: "#2a3352",
  ship: "#ff7a59",
  canopy: "#ffe2a6",
  flame: "#ffb347",
  flameHot: "#fff1c2",
  shot: "#ffe08a",
  shield: "#76d0ff",
  comet: "#eaf4ff",
  cometTail: "#7fb2e8",
  cometFade: "#34507a",
  burst: "#ffd68a",
  burstFade: "#8a6a4a",
  rocks: {
    stone: { body: "#8b8072", light: "#b2a695", dark: "#5e554b", mark: "#3f3830" },
    ice: { body: "#86cfe6", light: "#d2f3fb", dark: "#4f9dbb", mark: "#eaffff" },
    metal: { body: "#7f8ca3", light: "#c0cad8", dark: "#525d72", mark: "#2c3242" },
    glow: { body: "#e0883a", light: "#ffc46b", dark: "#a8502a", mark: "#fff0b0" },
  },
  pickups: { shield: "#76d0ff", spread: "#ff7ad9", life: "#7fe08a" },
}

// The ship, pointing up, its middle at the origin: a dart with swept fins and
// a notch between them, in field units. The backdrop draws the same outline.
export const HULL: readonly (readonly [number, number])[] = [
  [0, -4.6],
  [1.7, -1.2],
  [3.4, 3.4],
  [1.2, 2.3],
  [0, 3],
  [-1.2, 2.3],
  [-3.4, 3.4],
  [-1.7, -1.2],
]
export const SHIELD_RADIUS = 6.2

// ---------- Play ----------

const MIN_COLUMNS = 30
const MIN_ROWS = 14
const MAX_COLUMNS = 120
const MAX_ROWS = 40
export const TICK = 33
const DT = TICK / 1000
// How long the field keeps moving after the last ship is lost, so its puff plays out.
const SETTLE = 1.2

type State = {
  ask: number
  seed: number
  w: number
  h: number
  game: Game
  // The best score this game has seen, and the last one sent to be kept.
  best: number
  posted: number
  postedAt: number
  started: boolean
  paused: boolean
  // Counts redraws, so every setState hands over a new object.
  n: number
}

type Surface = ClientSurface<State>

// Field units to pixels: a field about 100 units tall, never so small a scale
// that a shard vanishes.
export const scaleOf = (pixelRows: number) => Math.max(0.45, pixelRows / 100)
const fieldOf = (w: number, h: number) => {
  const pixelRows = 2 * (h - 2)
  const k = scaleOf(pixelRows)
  return { k, w: w / k, h: pixelRows / k }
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

// A grid of pixels two to a cell, drawn into the canvas from row `top`.
type Pixels = { w: number; h: number; color: string[] }

function pixels(w: number, h: number, bg: string): Pixels {
  return { w, h, color: new Array<string>(w * h).fill(bg) }
}

function plot(p: Pixels, x: number, y: number, color: string): void {
  const px = Math.floor(x)
  const py = Math.floor(y)
  if (color === "" || px < 0 || py < 0 || px >= p.w || py >= p.h) return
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

// ---------- The desktop's cells ----------

// The desktop app paints a Text span's background only behind the font's
// glyphs, so rows of spans show thin seams, and a "▀" does not split a line
// in half. There a row is a row of Boxes, whose backgrounds fill exactly: a
// Box for each run of one background, its glyphs in a Text inside, and a row
// of two-pixel cells two half-height rows of Boxes. The terminal keeps its
// Text rows (render below). From hooks/play/liquids.ts.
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
// The most runs of colour in one half row: past about 16 the desktop's Box
// renderer drops half rows (src/PLAY-CONTRACT.md). A crowded row folds its
// narrowest runs into their neighbours until it fits.
const MOST_RUNS = 16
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
// than the last one drawn, so a busy field costs two tries, not seven.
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
  // Runs of near colours from x0 to x1 (as wide as `least` at the narrowest,
  // and no more than `most` of them), each drawn by `make`.
  const runs = (x0: number, x1: number, colorAt: (x: number) => string, make: (from: number, to: number, color: string) => RenderElement, most = MOST_RUNS): RenderElement[] => {
    for (let least = step.least; ; least++) {
      const cuts: [number, number][] = []
      let start = x0
      for (let x = x0 + 1; x <= x1; x++) {
        if (x < x1 && (x - start < least || isNear(colorAt(x), colorAt(start), step.near))) continue
        cuts.push([start, x])
        start = x
      }
      if (cuts.length <= Math.max(1, most) || least >= x1 - x0) return cuts.map(([from, to]) => make(from, to, colorAt(from)))
    }
  }
  const halfRow = (x0: number, x1: number, colorAt: (x: number) => string, most = MOST_RUNS) => {
    size += 78
    nodes++
    return Box({
      flexDirection: "row",
      height: "50%",
      children: runs(
        x0,
        x1,
        colorAt,
        (from, to, color) => {
          size += 80
          nodes++
          return Box({ width: to - from, height: "100%", backgroundColor: color })
        },
        most,
      ),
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
    // not the row's commonest, so a shot or a shard still shows.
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
      // The row's runs are shared out among its stretches of pixels, after
      // a run for each stretch of glyphs.
      let stretches = 0
      let glyphs = 0
      for (let x = 0; x < c.w; x++) {
        if (x > 0 && kinds[x] === kinds[x - 1]) continue
        if (kinds[x]) glyphs++
        else stretches++
      }
      const share = Math.max(1, Math.floor((MOST_RUNS - glyphs) / Math.max(1, stretches)))
      let start = 0
      for (let x = 1; x <= c.w; x++) {
        if (x < c.w && kinds[x] === kinds[start]) continue
        if (kinds[start]) parts.push(...runs(start, x, k => groundOf(at + k), cells))
        else {
          size += 86
          nodes++
          parts.push(Box({ flexDirection: "column", width: x - start, height: 1, children: [halfRow(start, x, k => upperOf(at + k), share), halfRow(start, x, k => lowerOf(at + k), share)] }))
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

// ---------- Drawing the field ----------

const LIGHT_FROM = [-0.6, -0.8] as const

// Each place a thing `reach` pixels across shows on a field that wraps: its
// own, and its copies over any edge it overlaps.
function images(x: number, y: number, reach: number, w: number, h: number): [number, number][] {
  const xs = [x, ...(x < reach ? [x + w] : []), ...(x > w - reach ? [x - w] : [])]
  const ys = [y, ...(y < reach ? [y + h] : []), ...(y > h - reach ? [y - h] : [])]
  return xs.flatMap(each => ys.map(other => [each, other] as [number, number]))
}

function drawRock(p: Pixels, each: Rock, k: number, look: Look, time: number): void {
  const paint = look.rocks[each.kind]
  const r = RADIUS[each.size] * k
  const radii = shapeOf(each.kind, each.shape)
  const cos = Math.cos(-each.angle)
  const sin = Math.sin(-each.angle)
  // The glowing core breathes, slowly.
  const isBright = Math.floor(time * 1.6) % 2 === 0
  for (const [cx, cy] of images(each.x * k, each.y * k, r + 1, p.w, p.h)) {
    for (let py = Math.floor(cy - r - 1); py <= Math.ceil(cy + r + 1); py++) {
      for (let px = Math.floor(cx - r - 1); px <= Math.ceil(cx + r + 1); px++) {
        const dx = px + 0.5 - cx
        const dy = py + 0.5 - cy
        const d = Math.hypot(dx, dy)
        if (d > r + 0.5) continue
        const u = dx * cos - dy * sin
        const v = dx * sin + dy * cos
        const edge = r * edgeAt(radii, Math.atan2(v, u)) + 0.35
        if (d > edge) continue
        const q = d / edge
        const lit = d === 0 ? 0 : (dx * LIGHT_FROM[0] + dy * LIGHT_FROM[1]) / d
        let color = paint.body
        if (q > 0.45 && lit > 0.4) color = paint.light
        else if (q > 0.5 && lit < -0.45) color = paint.dark
        if (each.kind === "glow" && q < 0.42) color = isBright ? paint.mark : paint.light
        if (each.kind === "ice" && Math.abs(v - 0.5 * u) < 0.5 && q < 0.8 && r > 2) color = paint.mark
        if (each.kind === "metal" && each.hp < hitsOf("metal") && Math.abs(v + 0.6 * u - 0.1 * r) < 0.55 && q < 0.85) color = paint.mark
        plot(p, px, py, color)
      }
    }
  }
}

function insideHull(u: number, v: number): boolean {
  let inside = false
  for (let i = 0, j = HULL.length - 1; i < HULL.length; j = i++) {
    const [xi, yi] = HULL[i] ?? [0, 0]
    const [xj, yj] = HULL[j] ?? [0, 0]
    if (yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

function drawShip(p: Pixels, g: Game, k: number, look: Look): void {
  const ship = g.ship
  if (!isFlying(ship)) return
  const t = g.time
  const isSafe = t < ship.safeUntil && t >= ship.shieldUntil
  // Just landed or just back: the ship blinks while nothing can hit it.
  if (isSafe && Math.floor(t * 8) % 2 === 1) return
  const cos = Math.cos(ship.angle)
  const sin = Math.sin(ship.angle)
  const reach = 5.5 * k + 1
  for (const [cx, cy] of images(ship.x * k, ship.y * k, reach + SHIELD_RADIUS * k, p.w, p.h)) {
    for (let py = Math.floor(cy - reach); py <= Math.ceil(cy + reach); py++) {
      for (let px = Math.floor(cx - reach); px <= Math.ceil(cx + reach); px++) {
        // Back into the ship's own frame, in field units.
        const dx = (px + 0.5 - cx) / k
        const dy = (py + 0.5 - cy) / k
        const u = dx * cos + dy * sin
        const v = -dx * sin + dy * cos
        if (insideHull(u, v)) plot(p, px, py, Math.hypot(u, v + 1.3) < 1.25 ? look.canopy : look.ship)
        else if (ship.thrusting && Math.abs(u) < 0.9 && v > 3 && v < (Math.floor(t * 12) % 2 === 0 ? 6.4 : 5.2)) plot(p, px, py, v < 4.4 ? look.flameHot : look.flame)
      }
    }
    // The nose's own pixel, so the heading reads at any size.
    plot(p, cx + sin * 4.1 * k, cy - cos * 4.1 * k, look.ship)
    if (t < ship.shieldUntil && (ship.shieldUntil - t > 0.4 || Math.floor(t * 10) % 2 === 0)) {
      const ring = SHIELD_RADIUS * k
      for (let a = 0; a < 2 * Math.PI; a += 0.5 / Math.max(1, ring)) plot(p, cx + Math.cos(a) * ring, cy + Math.sin(a) * ring, look.shield)
    }
  }
}

function drawBurst(p: Pixels, burst: Burst, k: number, look: Look, time: number): void {
  const age = time - burst.at
  const isBig = burst.what === "ship" || burst.what === "comet"
  const life = isBig ? 0.9 : 0.5
  if (age < 0 || age >= life) return
  const count = isBig ? 10 : burst.what === "dent" ? 4 : 6
  const reach = (1.5 + (age / life) * (isBig ? 14 : 8)) * k
  const color = burst.what === "jump" ? look.shield : age < life / 2 ? look.burst : look.burstFade
  for (let i = 0; i < count; i++) {
    const a = (i / count) * 2 * Math.PI + burst.id
    plot(p, burst.x * k + Math.cos(a) * reach, burst.y * k + Math.sin(a) * reach, burst.what === "ship" && i % 2 === 0 ? look.ship : color)
  }
}

function drawPickup(p: Pixels, pickup: Pickup, k: number, look: Look, time: number): void {
  // In its last two seconds it blinks.
  if (pickup.until - time < 2 && Math.floor(time * 6) % 2 === 1) return
  const color = look.pickups[pickup.kind]
  const x = pickup.x * k
  const y = pickup.y * k
  const marks: [number, number][] =
    pickup.kind === "shield"
      ? [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]
      : pickup.kind === "spread"
        ? [[-1, 0], [0, -1], [1, 0], [0, 0]]
        : [[0, -1], [-1, 0], [0, 0], [1, 0], [0, 1]]
  for (const [dx, dy] of marks) plot(p, wrap(x + dx, p.w), wrap(y + dy, p.h), color)
}

function drawComet(p: Pixels, comet: Comet, k: number, look: Look): void {
  const speed = Math.hypot(comet.vx, comet.vy) || 1
  const ux = comet.vx / speed
  const uy = comet.vy / speed
  const x = comet.x * k
  const y = comet.y * k
  const tail = 12 * k + 3
  for (let s = tail; s > 0; s -= 0.5) {
    const color = s > tail * 0.6 ? look.cometFade : s > tail * 0.25 ? look.cometTail : look.comet
    plot(p, x - ux * s, y - uy * s, color)
  }
  for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) plot(p, x + dx - 0.5, y + dy - 0.5, look.comet)
}

// A few still stars, the same for a game's whole run.
function drawStars(p: Pixels, seed: number, look: Look): void {
  const rnd = seeded(seed ^ 0x5eed)
  const count = Math.floor((p.w * p.h) / 150)
  for (let i = 0; i < count; i++) plot(p, rnd() * p.w, rnd() * p.h, rnd() < 0.3 ? look.star : look.starDim)
}

function drawField(c: Canvas, s: State, look: Look): void {
  const g = s.game
  const { k } = fieldOf(s.w, s.h)
  const board = pixels(s.w, 2 * (s.h - 2), look.ground)
  drawStars(board, s.seed, look)
  for (const pickup of g.pickups) drawPickup(board, pickup, k, look, g.time)
  for (const each of g.rocks) drawRock(board, each, k, look, g.time)
  if (g.comet !== null) drawComet(board, g.comet, k, look)
  for (const shot of g.shots) plot(board, shot.x * k, shot.y * k, look.shot)
  for (const burst of g.bursts) drawBurst(board, burst, k, look, g.time)
  drawShip(board, g, k, look)
  blit(c, board, 1)
}

// A line across the field, for the wave and the like.
function banner(c: Canvas, row: number, text: string, look: Look): void {
  const line = ` ${text} `.slice(0, Math.max(0, c.w - 2))
  write(c, Math.max(0, Math.floor((c.w - line.length) / 2)), row, line, look.ground, look.strong, true)
}

const NAME = " Space Rocks "

// What the top row says on the right, longest first; the first that fits is drawn.
function status(s: State): string[] {
  const g = s.game
  const ships = g.lives <= 4 ? "▲".repeat(g.lives) : `▲×${g.lives}`
  return [
    `score ${g.score}  wave ${Math.max(1, g.wave)}  ${ships}  best ${s.best}`,
    `${g.score}  wave ${Math.max(1, g.wave)}  ${ships}  best ${s.best}`,
    `${g.score}  w${Math.max(1, g.wave)}  ${ships}`,
    `${g.score}`,
  ]
}

// The keys, longest first. The jump and the shield are drawn bright while
// ready and dim while they cool down.
type Hint = [text: string, ready?: "hyper" | "shield"][]
const HINTS: readonly Hint[] = [
  [["←→ turn  ↑ thrust  space fire  "], ["↓ jump", "hyper"], ["  "], ["e shield", "shield"], ["  p pause  r restart"]],
  [["←→ turn  ↑ thrust  space fire  "], ["↓ jump", "hyper"], ["  "], ["e shield", "shield"]],
  [["←→ ↑ space  "], ["↓ jump", "hyper"], ["  "], ["e shield", "shield"]],
  [["←→ ↑ space "], ["↓", "hyper"], [" "], ["e", "shield"]],
]

function draw(surface: Surface, s: State, dark: boolean): RenderElement {
  const look = dark ? DARK : LIGHT
  const c = canvas(s.w, s.h, look.ground)
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) {
    smallNote("Make the pane a little bigger to play.", s.w, s.h).forEach((line, y) => write(c, 0, y, line, look.ink))
    return render(surface, c, look.ground)
  }
  const g = s.game
  for (let x = 0; x < s.w; x++) {
    put(c, x, 0, " ", "", look.frame)
    put(c, x, s.h - 1, " ", "", look.frame)
  }
  drawField(c, s, look)
  write(c, 0, 0, NAME, look.ground, look.strong, true)
  const said = status(s).find(text => NAME.length + text.length + 2 <= s.w)
  if (said !== undefined) write(c, s.w - said.length - 1, 0, said, look.strong, look.frame)
  const middle = Math.floor((s.h - 1) / 2)
  if (!s.started) banner(c, middle, "press a key to launch", look)
  else if (g.over) banner(c, middle, s.best === g.score && g.score > 0 ? `game over · new best ${g.score} · r plays again` : `game over · ${g.score} · r plays again`, look)
  else if (s.paused) banner(c, middle, "paused · p plays on", look)
  else if (g.waveAt >= 0 && g.clearedAt >= 0) banner(c, middle, `wave ${g.wave} cleared · +${WAVE_BONUS * g.wave}`, look)
  else if (g.time - (g.clearedAt < 0 ? 0 : g.clearedAt + RULES.waveGap) < 1.4 && g.wave > 0) banner(c, middle, `wave ${g.wave}`, look)
  const ready = { hyper: g.time >= g.ship.hyperReady, shield: g.time >= g.ship.shieldReady }
  const hint = HINTS.find(parts => parts.reduce((sum, [text]) => sum + text.length, 0) <= s.w) ?? []
  let x = 0
  for (const [text, which] of hint) {
    write(c, x, s.h - 1, text, which === undefined ? look.ink : ready[which] ? look.strong : look.dim, look.frame, which !== undefined && ready[which])
    x += text.length
  }
  return render(surface, c, look.ground)
}

// ---------- The game ----------

function start(seed: number, w: number, h: number): Game {
  const field = fieldOf(w, h)
  return newGame(field.w, field.h, seed)
}

const LEFT_KEYS = new Set(["left", "a"])
const RIGHT_KEYS = new Set(["right", "d"])
const UP_KEYS = new Set(["up", "w"])
const DOWN_KEYS = new Set(["down", "s"])
const FIRE_KEYS = new Set([" ", "space"])
const GAME_KEYS = new Set([...LEFT_KEYS, ...RIGHT_KEYS, ...UP_KEYS, ...DOWN_KEYS, ...FIRE_KEYS, "e", "return", "enter"])

function onKey(surface: Surface, s: State, e: ClientKeyEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const g = s.game
  if (key === "r") {
    keepBest(surface, s, true)
    s.seed = (s.seed * 31 + 17) % 2 ** 31
    s.game = start(s.seed, s.w, s.h)
    s.started = true
    s.paused = false
    return true
  }
  if (key === "p") {
    if (!s.started || g.over) return false
    s.paused = !s.paused
    return true
  }
  if (g.over || s.paused || !GAME_KEYS.has(key)) return false
  s.started = true
  if (LEFT_KEYS.has(key)) pressTurn(g, -1)
  else if (RIGHT_KEYS.has(key)) pressTurn(g, 1)
  else if (UP_KEYS.has(key)) pressThrust(g)
  else if (DOWN_KEYS.has(key)) hyperspace(g)
  else if (FIRE_KEYS.has(key)) fire(g)
  else if (key === "e") raiseShield(g)
  return true
}

// The best score goes to the hooks module, which keeps it in the store for
// the next session: when the game ends, when it starts over, and every few
// seconds while a new best climbs.
function keepBest(surface: Surface, s: State, now: boolean): void {
  if (s.game.score > s.best) s.best = s.game.score
  if (s.best <= s.posted || (!now && s.game.time - s.postedAt < 3)) return
  s.posted = s.best
  s.postedAt = s.game.time
  surface.post({ rocks: { best: s.best } })
}

// ---------- The clock ----------

// How often the game ticks, or 0 when nothing in it moves by itself.
function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.w < MIN_COLUMNS || s.h < MIN_ROWS || !s.started || s.paused) return 0
  if (s.game.over && s.game.time - s.game.overAt > SETTLE) return 0
  return TICK
}

// Each instance's running clock: its interval and what stops it.
const clocks = new WeakMap<object, { ms: number; stop: () => void }>()

function sync(surface: Surface, s: State): void {
  const ms = cadence(s, surface)
  const running = clocks.get(surface)
  if (running?.ms === ms) return
  running?.stop()
  clocks.delete(surface)
  if (ms > 0) clocks.set(surface, { ms, stop: surface.every(ms, () => act(surface, st => tick(surface, st))) })
}

function tick(surface: Surface, s: State): boolean {
  if (!surface.isWindowFocused || !s.started || s.paused) return false
  const g = s.game
  if (g.over && g.time - g.overAt > SETTLE) return false
  step(g, DT)
  keepBest(surface, s, g.over)
  return true
}

// Applies a change to the state and draws it; the state is copied first if
// the surface handed it over frozen.
function act(surface: Surface, change: (s: State) => boolean): void {
  const current = surface.state
  if (current === undefined) return
  const s: State = Object.isFrozen(current) ? (JSON.parse(JSON.stringify(current)) as State) : current
  if (!change(s)) return
  const next = { ...s, n: s.n + 1 }
  surface.setState(next)
  sync(surface, next)
}

// ---------- The module ----------

type Asked = { ask: number; seed: number | undefined; dark: boolean; best: number }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { ask?: unknown; seed?: unknown; dark?: unknown; best?: unknown }) : {}
  // With no word on the window's look, the dark one.
  return {
    ask: typeof p.ask === "number" ? p.ask : 0,
    seed: typeof p.seed === "number" ? p.seed : undefined,
    dark: typeof p.dark === "boolean" ? p.dark : true,
    best: typeof p.best === "number" && Number.isFinite(p.best) && p.best > 0 ? Math.floor(p.best) : 0,
  }
}

function regionOf(props: JsonValue, surface: Surface): [number, number] {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 76
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 30
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

// A field resized mid-game: everything keeps its place as a share of the field.
function resize(g: Game, w: number, h: number): void {
  const field = fieldOf(w, h)
  const sx = field.w / g.w
  const sy = field.h / g.h
  const move = (each: { x: number; y: number }) => {
    each.x *= sx
    each.y *= sy
  }
  move(g.ship)
  g.rocks.forEach(move)
  g.shots.forEach(move)
  g.pickups.forEach(move)
  g.bursts.forEach(move)
  if (g.comet !== null) move(g.comet)
  g.w = field.w
  g.h = field.h
}

function fresh(asked: Asked, w: number, h: number): State {
  const seed = asked.seed ?? freshSeed()
  return { ask: asked.ask, seed, w, h, game: start(seed, w, h), best: asked.best, posted: asked.best, postedAt: 0, started: false, paused: false, n: 0 }
}

const SpaceRocks: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    s = fresh(asked, w, h)
    surface.onKey(e => act(surface, st => onKey(surface, st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || w !== s.w || h !== s.h || asked.best > s.best) {
    // Play pressed again: a new game. A new size keeps the game going; a
    // best kept from another session raises this one's.
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    if (asked.best > next.best) {
      next.best = asked.best
      next.posted = Math.max(next.posted, asked.best)
    }
    if (w !== next.w || h !== next.h) {
      next.w = w
      next.h = h
      resize(next.game, w, h)
    }
    if (asked.ask !== next.ask) {
      next.ask = asked.ask
      next.seed = asked.seed ?? (next.seed * 31 + 17) % 2 ** 31
      next.game = start(next.seed, w, h)
      next.started = false
      next.paused = false
    }
    next.n++
    s = next
    surface.setState(s)
  }
  sync(surface, s)
  return draw(surface, s, asked.dark)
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

export default SpaceRocks
