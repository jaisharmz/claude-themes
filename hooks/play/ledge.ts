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

// Ledge, the person's own one-hit platformer, played in
// the play pane. Its core is ported from the Swift sources: LedgeCore's tuning,
// moves, world step and level generator, seven regular enemies and two bosses
// from LedgeEnemies with their attack patterns, and the shop of upgrades bought
// with coins and gems. One hit costs a life, and a level starts over when the
// lives run out. The story is cut down to a few lines between levels and a
// talk with whoever stands at a rest spot: the full director (myths, arcs,
// cutscenes) stays in the Swift game.
//
// The screen scrolls on its own and the hero keeps pace, as the Swift game
// does by default; m switches to running freely. A terminal sends no key-up,
// so a direction counts as held until its repeats stop, and the game learns
// the keyboard's repeat delay and rate as it goes, as ledge.py does. The
// canopy wants ↑ held after the double jump, which shows as repeats; a press
// of ↑ with no air jump left opens it too, for a keyboard that sends none.
//
// Drawn in half-cell pixels, four to a tile in a roomy pane and three in a
// small one, in Ledge's palette (LedgeArt): the meadow and the cliffs, by day
// in a light window and at dusk in a dark one. On the desktop the cells are
// Boxes (src/PLAY-CONTRACT.md, "Seen in the real app").

const MIN_COLUMNS = 40
const MIN_ROWS = 16
const MAX_COLUMNS = 120
const MAX_ROWS = 40
const TICK_MS = 33
export const DT = 1 / 60
export const LIVES = 5

// ---------- Tuning (LedgeCore Entities.swift and Books.swift's Feel) ----------

// Movement numbers in tiles and seconds. Shop upgrades change Stats, not these.
export const TUNING = {
  gravity: 62,
  jumpSpeed: 20.5,
  airJumpSpeed: 17.5,
  jumpCut: 0.5,
  maxFall: 26,
  fastFall: 18,
  groundAccel: 75,
  groundFriction: 85,
  airAccel: 48,
  airDrag: 6,
  coyote: 0.1,
  jumpBuffer: 0.12,
  springSpeed: 30,
  stompBounce: 15,
  slideSpeed: 15,
  slideDecel: 14,
  slideCooldown: 0.18,
  crawlSpeed: 5,
  projectileSpeed: 24,
  throwCooldown: 0.28,
  dropTime: 0.25,
  deathPause: 1.1,
  shieldInvuln: 1.4,
  crumbleDelay: 0.45,
  crumbleRespawn: 3,
  mantleReach: 0.8,
  wallRunSpeed: 10,
  wallRunTime: 0.45,
  standW: 0.7,
  standH: 1.45,
  slideW: 0.9,
  slideH: 0.7,
  scrollSpeed: 7,
  scrollReach: 5.5,
  backSpeed: 4.5,
} as const
const T = TUNING

export type Stats = {
  runSpeed: number
  airJumps: number
  parachuteFall: number
  parachuteDrift: number
  slideDuration: number
  maxAmmo: number
  ammoRegen: number
  pierce: number
  shields: number
  magnetRadius: number
  glideTime: number
}

export const baseStats = (): Stats => ({ runSpeed: 9.5, airJumps: 1, parachuteFall: 3.6, parachuteDrift: 7, slideDuration: 0.45, maxAmmo: 3, ammoRegen: 3, pierce: 0, shields: 0, magnetRadius: 0, glideTime: 2 })

// ---------- Numbers ----------

export type Rng = { seed: number }

// A 32-bit SplitMix kept as a plain number, so the whole state stays plain data.
export function random(holder: Rng): number {
  let z = (holder.seed = (holder.seed + 0x9e3779b9) | 0)
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b)
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35)
  return ((z ^ (z >>> 16)) >>> 0) / 4294967296
}
const between = (r: Rng, low: number, high: number) => low + random(r) * (high - low)
const intIn = (r: Rng, low: number, high: number) => low + Math.min(high - low, Math.floor(random(r) * (high - low + 1)))
const chance = (r: Rng, p: number) => random(r) < p
function pick<T>(r: Rng, list: readonly T[]): T {
  const value = list[Math.min(list.length - 1, Math.floor(random(r) * list.length))]
  if (value === undefined) throw new Error("pick from an empty list")
  return value
}
// Several numbers mixed into one sub-seed (a road's seed, a chapter, a level).
export function mix(...parts: number[]): number {
  let h = 0x5eed
  for (const part of parts) {
    h = Math.imul(h ^ (part | 0), 0x9e3779b1)
    h ^= h >>> 15
    h = Math.imul(h, 0x85ebca6b)
    h ^= h >>> 13
  }
  return h | 0
}
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const approach = (value: number, target: number, amount: number) => (value < target ? Math.min(value + amount, target) : Math.max(value - amount, target))

// ---------- The map (LedgeCore Tiles.swift) ----------

// One character per tile, row 0 at the bottom: "." empty, "#" rock, "=" a
// one-way ledge, "^" spikes, "T" a spring, "c" a crumbling floor, "g" a gate.
// Outside the map the sides are walls, the top is open sky and the bottom a pit.
export type TileMap = { w: number; h: number; t: string }
export const EMPTY = "."
export const ROCK = "#"
export const LEDGE = "="
export const SPIKE = "^"
export const SPRING = "T"
export const CRUMBLE = "c"
export const GATE = "g"

export function tileAt(m: TileMap, x: number, y: number): string {
  if (x < 0 || x >= m.w) return ROCK
  if (y < 0 || y >= m.h) return EMPTY
  return m.t[y * m.w + x] ?? EMPTY
}

export function isSolid(m: TileMap, x: number, y: number): boolean {
  const t = tileAt(m, x, y)
  return t === ROCK || t === SPRING || t === CRUMBLE || t === GATE
}

function setTiles(m: TileMap, changes: readonly (readonly [number, number, string])[]): void {
  if (changes.length === 0) return
  const cells = m.t.split("")
  for (const [x, y, ch] of changes) if (x >= 0 && x < m.w && y >= 0 && y < m.h) cells[y * m.w + x] = ch
  m.t = cells.join("")
}

// The height of the topmost rock-or-ledge surface at or below `fromY` in column x.
function surfaceBelow(m: TileMap, x: number, fromY: number): number | undefined {
  for (let y = Math.min(fromY, m.h - 1); y >= 0; y--) if (isSolid(m, x, y) || tileAt(m, x, y) === LEDGE) return y + 1
  return undefined
}

// ---------- Boxes and physics ----------

export type Rect = { minX: number; minY: number; maxX: number; maxY: number }
const rect = (x: number, y: number, w: number, h: number): Rect => ({ minX: x, minY: y, maxX: x + w, maxY: y + h })
// A box standing on (x, y), the middle of its bottom edge.
const standing = (x: number, y: number, w: number, h: number): Rect => ({ minX: x - w / 2, minY: y, maxX: x + w / 2, maxY: y + h })
const hits = (a: Rect, b: Rect) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY
const inset = (r: Rect, d: number): Rect => ({ minX: r.minX + d, minY: r.minY + d, maxX: r.maxX - d, maxY: r.maxY - d })
const centerX = (r: Rect) => (r.minX + r.maxX) / 2
const centerY = (r: Rect) => (r.minY + r.maxY) / 2
const contains = (r: Rect, x: number, y: number) => x >= r.minX && x <= r.maxX && y >= r.minY && y <= r.maxY

const EPS = 1e-6

// The integer cells a span [low, high) overlaps.
function span(low: number, high: number): [number, number] {
  const a = Math.floor(low)
  return [a, Math.max(a, Math.floor(high - EPS))]
}

export type Contact = { onGround: boolean; ceiling: boolean; wallLeft: boolean; wallRight: boolean; groundTile: string; gx: number; gy: number }

// Moves a box through the map, x then y, stopping at solid tiles. One-way
// ledges stop downward motion only when the box started above them.
export function move(box: Rect, vel: { x: number; y: number }, dt: number, m: TileMap, oneWay = true): Contact {
  const c: Contact = { onGround: false, ceiling: false, wallLeft: false, wallRight: false, groundTile: EMPTY, gx: 0, gy: 0 }
  const shift = (dx: number, dy: number) => {
    box.minX += dx
    box.maxX += dx
    box.minY += dy
    box.maxY += dy
  }
  const dx = vel.x * dt
  if (dx !== 0) {
    shift(dx, 0)
    const [r0, r1] = span(box.minY, box.maxY)
    if (dx > 0) {
      const col = Math.floor(box.maxX - EPS)
      for (let y = r0; y <= r1; y++) {
        if (!isSolid(m, col, y)) continue
        shift(col - box.maxX, 0)
        vel.x = 0
        c.wallRight = true
        break
      }
    } else {
      const col = Math.floor(box.minX)
      for (let y = r0; y <= r1; y++) {
        if (!isSolid(m, col, y)) continue
        shift(col + 1 - box.minX, 0)
        vel.x = 0
        c.wallLeft = true
        break
      }
    }
  }
  const bottomBefore = box.minY
  const dy = vel.y * dt
  shift(0, dy)
  const [c0, c1] = span(box.minX, box.maxX)
  if (dy < 0) {
    const row = Math.floor(box.minY)
    let hit = false
    for (let x = c0; x <= c1; x++) {
      const t = tileAt(m, x, row)
      if (isSolid(m, x, row) || (oneWay && t === LEDGE && bottomBefore >= row + 1 - 1e-4)) {
        if (!hit || t === SPRING) {
          c.groundTile = t
          c.gx = x
          c.gy = row
        }
        hit = true
      }
    }
    if (hit) {
      shift(0, row + 1 - box.minY)
      vel.y = 0
      c.onGround = true
    }
  } else if (dy > 0) {
    const row = Math.floor(box.maxY - EPS)
    for (let x = c0; x <= c1; x++) {
      if (!isSolid(m, x, row)) continue
      shift(0, row - box.maxY)
      vel.y = 0
      c.ceiling = true
      break
    }
  }
  return c
}

// True if the box overlaps no solid tile.
export function fits(box: Rect, m: TileMap): boolean {
  const [r0, r1] = span(box.minY, box.maxY)
  const [c0, c1] = span(box.minX, box.maxX)
  for (let y = r0; y <= r1; y++) for (let x = c0; x <= c1; x++) if (isSolid(m, x, y)) return false
  return true
}

// Spikes hurt only in the part that is drawn: the lower 0.6 of their cell.
function touchesSpike(box: Rect, m: TileMap): boolean {
  const [r0, r1] = span(box.minY, box.maxY)
  const [c0, c1] = span(box.minX, box.maxX)
  for (let y = r0; y <= r1; y++) {
    for (let x = c0; x <= c1; x++) if (tileAt(m, x, y) === SPIKE && hits(box, rect(x + 0.1, y, 0.8, 0.6))) return true
  }
  return false
}

function lineOfSight(ax: number, ay: number, bx: number, by: number, m: TileMap): boolean {
  const steps = Math.max(1, Math.floor(Math.hypot(bx - ax, by - ay) * 3))
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    if (isSolid(m, Math.floor(ax + (bx - ax) * t), Math.floor(ay + (by - ay) * t))) return false
  }
  return true
}

// ---------- The things in a world ----------

export type Anim = "idle" | "run" | "jump" | "fall" | "airJump" | "parachute" | "slide" | "crawl" | "throwing" | "dead" | "celebrate"

export type Player = {
  x: number
  y: number
  vx: number
  vy: number
  facing: number
  moveInput: number
  onGround: boolean
  sliding: boolean
  slideTime: number
  slideCooldown: number
  slideBuffer: number
  parachute: boolean
  // The canopy opened by a press of ↑ with no air jump left: it stays until
  // a landing or ↓ (a terminal's way of holding the key).
  latched: boolean
  glideLeft: number
  wallRun: number
  wallRunUsed: boolean
  airJumpsUsed: number
  coyote: number
  jumpBuffer: number
  jumpFromGround: boolean
  dropTimer: number
  ammo: number
  ammoTimer: number
  throwCooldown: number
  throwBuffer: number
  throwFlash: number
  invulnerable: number
  shields: number
  alive: boolean
  anim: Anim
  animTime: number
}

export function newPlayer(x: number, y: number, stats: Stats): Player {
  return {
    x,
    y,
    vx: 0,
    vy: 0,
    facing: 1,
    moveInput: 0,
    onGround: false,
    sliding: false,
    slideTime: 0,
    slideCooldown: 0,
    slideBuffer: 0,
    parachute: false,
    latched: false,
    glideLeft: stats.glideTime,
    wallRun: 0,
    wallRunUsed: false,
    airJumpsUsed: 0,
    coyote: 0,
    jumpBuffer: 0,
    jumpFromGround: false,
    dropTimer: 0,
    ammo: stats.maxAmmo,
    ammoTimer: 0,
    throwCooldown: 0,
    throwBuffer: 0,
    throwFlash: 0,
    invulnerable: 0,
    shields: stats.shields,
    alive: true,
    anim: "idle",
    animTime: 0,
  }
}

const sizeOf = (p: Player): [number, number] => (p.sliding ? [T.slideW, T.slideH] : [T.standW, T.standH])
export const playerBox = (p: Player): Rect => {
  const [w, h] = sizeOf(p)
  return standing(p.x, p.y, w, h)
}
// A slightly smaller box for getting hurt, so grazes are forgiven.
const hurtBox = (p: Player) => inset(playerBox(p), 0.12)

export type Hazard = {
  id: number
  kind: string
  x: number
  y: number
  vx: number
  vy: number
  w: number
  h: number
  gravity: number
  life: number
  age: number
  hitsTiles: boolean
  bounces: number
  destructible: boolean
  owner: number
  tint: number
  alive: boolean
}
const hazardBox = (h: Hazard) => rect(h.x - h.w / 2, h.y - h.h / 2, h.w, h.h)

// A warning drawn before an attack lands; the attacker spawns the real hazard.
export type Telegraph = { id: number; kind: "zone" | "line" | "mark"; area: Rect; duration: number; remaining: number; tint: number; owner: number }

export type Star = { id: number; x: number; y: number; vx: number; vy: number; life: number; pierceLeft: number; spin: number; alive: boolean; hitIds: number[] }
const starBox = (s: Star) => rect(s.x - 0.25, s.y - 0.25, 0.5, 0.5)

export type PickupKind = "coin" | "gem" | "ammo" | "shield"
export type Pickup = { id: number; kind: PickupKind; x: number; y: number; vx: number; vy: number; collected: boolean; dropped: boolean; age: number }

// Someone at a rest spot: one line, and a gift the first time.
export type Npc = { name: string; role: "guide" | "wanderer" | "merchant"; line: string; gift: "none" | "coins" | "shield"; cloth: number; accent: number; hat: "none" | "hood" | "brim" | "scarf"; x: number; y: number; talked: boolean }

export type Level = {
  title: string
  biome: string
  difficulty: number
  map: TileMap
  startX: number
  startY: number
  exit: Rect
  checkpoints: { x: number; y: number }[]
  enemies: { kind: string; x: number; y: number }[]
  pickups: { kind: PickupKind; x: number; y: number }[]
  npcs: Npc[]
  // Entering it closes the gates and wakes the boss.
  arena: Rect | null
  gateColumns: number[]
  gateRows: [number, number]
  bossKind: string | null
  bossX: number
  bossY: number
  seed: number
}

export type Event = { kind: string; x: number; y: number; id?: number; text?: string }

export type World = {
  level: Level
  map: TileMap
  stats: Stats
  player: Player
  enemies: Foe[]
  hazards: Hazard[]
  telegraphs: Telegraph[]
  stars: Star[]
  pickups: Pickup[]
  npcs: Npc[]
  state: "playing" | "dying" | "complete"
  time: number
  stateTime: number
  respawnX: number
  respawnY: number
  coins: number
  gems: number
  deaths: number
  kills: number
  bossId: number
  arenaClosed: boolean
  nearNpc: number
  // Runner mode: the world x of the screen's left edge, and how many tiles
  // the screen shows across.
  runner: boolean
  scrollX: number
  view: number
  // Set when ↓ is pressed beside someone; the game shows their line.
  talk: number
  nextId: number
  coinsAt: number
  gemsAt: number
  crumbling: Record<string, number>
  fallen: Record<string, number>
  spawns: { kind: string; x: number; y: number; id: number }[]
  events: Event[]
  rng: Rng
  // No respawn after this death: the lives are spent.
  final: boolean
  // Tests and the backdrop: nothing hurts the hero.
  god: boolean
}

// What the world reads each step: what is held, and what was pressed or let go.
export type Input = {
  left: boolean
  right: boolean
  // The run's strength before key repeat says a direction is held (ledge.py's walk).
  scale: number
  up: boolean
  // ↑ held for the canopy: confirmed by repeats, not just pressed.
  chute: boolean
  down: boolean
  pressUp: boolean
  releaseUp: boolean
  pressDown: boolean
  pressSlide: boolean
  pressThrow: boolean
}
export const NO_INPUT: Input = { left: false, right: false, scale: 1, up: false, chute: false, down: false, pressUp: false, releaseUp: false, pressDown: false, pressSlide: false, pressThrow: false }

// ---------- The world (LedgeCore World.swift) ----------

const newId = (w: World) => w.nextId++
const emit = (w: World, kind: string, x: number, y: number, extra: { id?: number; text?: string } = {}) => {
  w.events.push({ kind, x, y, ...extra })
}

export function newWorld(level: Level, stats: Stats = baseStats(), options: { runner?: boolean; view?: number } = {}): World {
  const w: World = {
    level,
    map: { ...level.map },
    stats,
    player: newPlayer(level.startX, level.startY, stats),
    enemies: [],
    hazards: [],
    telegraphs: [],
    stars: [],
    pickups: [],
    npcs: level.npcs.map(npc => ({ ...npc, talked: false })),
    state: "playing",
    time: 0,
    stateTime: 0,
    respawnX: level.startX,
    respawnY: level.startY,
    coins: 0,
    gems: 0,
    deaths: 0,
    kills: 0,
    bossId: -1,
    arenaClosed: false,
    nearNpc: -1,
    runner: options.runner ?? false,
    scrollX: 0,
    view: options.view ?? 30,
    talk: -1,
    nextId: 1,
    coinsAt: 0,
    gemsAt: 0,
    crumbling: {},
    fallen: {},
    spawns: [],
    events: [],
    rng: { seed: level.seed ^ 0xa11ce },
    final: false,
    god: false,
  }
  for (const each of level.enemies) {
    const id = newId(w)
    w.spawns.push({ kind: each.kind, x: each.x, y: each.y, id })
    w.enemies.push(makeFoe(each.kind, { id, x: each.x, y: each.y, seed: mix(level.seed, id), difficulty: level.difficulty }))
  }
  for (const each of level.pickups) w.pickups.push({ id: newId(w), kind: each.kind, x: each.x, y: each.y, vx: 0, vy: 0, collected: false, dropped: false, age: 0 })
  settle(w)
  w.scrollX = scrollOrigin(w, level.startX)
  startRunning(w)
  return w
}

// A hero placed on something knows it, so a first-frame ↑ is a ground jump.
function settle(w: World): void {
  const p = w.player
  const box = playerBox(p)
  p.onGround = !fits({ ...box, minY: box.minY - 0.05, maxY: box.maxY - 0.05 }, w.map)
  p.coyote = p.onGround ? T.coyote : 0
}

const scrollOrigin = (w: World, x: number) => Math.max(0, x - w.view * 0.3)

// Runner mode: begin already moving at the screen's pace, a third of the way
// across it, so the hero holds one spot on screen from the first frame.
function startRunning(w: World): void {
  if (!w.runner) return
  const p = w.player
  const x = w.scrollX + w.view / 3
  const [pw, ph] = sizeOf(p)
  if (x > p.x && fits(standing(x, p.y, pw, ph), w.map) && !fits(standing(x, p.y - 0.05, pw, ph), w.map)) p.x = x
  p.vx = T.scrollSpeed
}

export const bossOf = (w: World): Foe | undefined => (w.bossId < 0 ? undefined : w.enemies.find(e => e.id === w.bossId))
const bossAlive = (w: World) => bossOf(w)?.alive === true
export const exitOpen = (w: World) => w.level.bossKind === null || (w.bossId >= 0 && bossOf(w)?.alive === false)
// The screen scrolls on its own: runner mode, outside a boss fight, before the end.
export const scrolling = (w: World) => w.runner && !(w.arenaClosed && bossAlive(w)) && w.scrollX < w.map.w - w.view

function spawnHazard(w: World, h: Omit<Hazard, "id" | "age" | "alive">): number {
  const id = newId(w)
  w.hazards.push({ ...h, id, age: 0, alive: true })
  return id
}

function telegraph(w: World, kind: Telegraph["kind"], area: Rect, duration: number, tint: number, owner: number): void {
  w.telegraphs.push({ id: newId(w), kind, area, duration, remaining: duration, tint, owner })
}

// An enemy added mid-level, as a boss summons one.
function spawnEnemy(w: World, kind: string, x: number, y: number): Foe {
  const e = makeFoe(kind, { id: newId(w), x, y, seed: random(w.rng) * 4294967296, difficulty: w.level.difficulty })
  w.enemies.push(e)
  return e
}

function dropPickup(w: World, kind: PickupKind, x: number, y: number, spread: number): void {
  w.pickups.push({ id: newId(w), kind, x, y, vx: spread * 2.5, vy: 9 + Math.abs(spread), collected: false, dropped: true, age: 0 })
}

export function kill(w: World, e: Foe, anim = "die"): void {
  if (!e.alive) return
  e.alive = false
  setAnim(e, anim)
  w.kills += 1
  emit(w, "killed", e.x, e.y + e.h / 2, { id: e.id, text: e.kind })
  died(w, e)
  if (e.id === w.bossId) {
    emit(w, "bossDefeated", e.x, e.y, { id: e.id, text: e.name })
    emit(w, "shake", 0.8, 0)
    openGates(w)
    w.hazards = []
    w.telegraphs = []
    for (const other of w.enemies) {
      if (other.alive && other.id !== e.id) {
        other.alive = false
        setAnim(other, "die")
      }
    }
  }
}

export function stepWorld(w: World, input: Input, dt = DT): void {
  w.time += dt
  w.stateTime += dt
  if (w.state === "complete") return
  if (w.state === "dying") {
    stepWorldOnly(w, dt)
    if (w.stateTime > T.deathPause && !w.final) respawn(w)
    return
  }
  if (scrolling(w)) w.scrollX = Math.min(w.scrollX + T.scrollSpeed * dt, w.map.w - w.view)
  stepPlayer(w, input, dt)
  stepWorldOnly(w, dt)
  resolvePlayer(w)
}

function stepWorldOnly(w: World, dt: number): void {
  for (const e of w.enemies) {
    if (e.alive) {
      e.animTime += dt
      e.invulnerable = Math.max(0, e.invulnerable - dt)
      if (!e.isBoss || w.arenaClosed) updateFoe(w, e, dt)
      if (e.y < -4) e.alive = false
    } else e.deathAge += dt
  }
  w.enemies = w.enemies.filter(e => e.alive || e.deathAge <= 1.5 || e.id === w.bossId)

  for (const h of w.hazards) {
    h.age += dt
    h.vy -= h.gravity * dt
    const oldX = h.x
    const oldY = h.y
    h.x += h.vx * dt
    h.y += h.vy * dt
    if (h.hitsTiles && isSolid(w.map, Math.floor(h.x), Math.floor(h.y))) {
      if (h.bounces > 0) {
        h.bounces -= 1
        const hitX = isSolid(w.map, Math.floor(h.x), Math.floor(oldY))
        h.x = oldX
        h.y = oldY
        if (hitX) h.vx = -h.vx * 0.8
        else h.vy = -h.vy * 0.7
      } else h.alive = false
    }
    if (h.age >= h.life || h.y < -4) h.alive = false
  }
  w.hazards = w.hazards.filter(h => h.alive)

  for (const t of w.telegraphs) t.remaining -= dt
  w.telegraphs = w.telegraphs.filter(t => t.remaining > 0)

  for (const s of w.stars) {
    s.life -= dt
    s.spin += dt * 20
    s.x += s.vx * dt
    s.y += s.vy * dt
    if (isSolid(w.map, Math.floor(s.x), Math.floor(s.y)) || s.life <= 0) {
      s.alive = false
      emit(w, "starHit", s.x, s.y)
    }
    if (s.alive) {
      for (const e of w.enemies) {
        if (!e.alive || s.hitIds.includes(e.id) || !hits(foeBox(e), starBox(s))) continue
        s.hitIds.push(e.id)
        const used = shot(w, e, s)
        emit(w, "starHit", s.x, s.y)
        if (used) {
          if (s.pierceLeft > 0 && e.shootable) s.pierceLeft -= 1
          else {
            s.alive = false
            break
          }
        }
      }
    }
    if (s.alive) {
      for (const h of w.hazards) {
        if (!h.destructible || !hits(hazardBox(h), starBox(s))) continue
        h.alive = false
        s.alive = false
      }
    }
  }
  w.stars = w.stars.filter(s => s.alive)
  w.hazards = w.hazards.filter(h => h.alive)

  const p = w.player
  for (const item of w.pickups) {
    if (item.collected) continue
    item.age += dt
    if (item.dropped) {
      const box = rect(item.x - 0.2, item.y - 0.2, 0.4, 0.4)
      item.vy = Math.max(item.vy - T.gravity * dt, -20)
      const vel = { x: item.vx, y: item.vy }
      const c = move(box, vel, dt, w.map)
      item.vx = c.onGround ? vel.x * 0.85 : vel.x
      item.vy = vel.y
      item.x = centerX(box)
      item.y = centerY(box)
    }
    if (w.stats.magnetRadius > 0 && p.alive && item.kind !== "ammo") {
      const box = playerBox(p)
      const dx = centerX(box) - item.x
      const dy = centerY(box) - item.y
      const d = Math.hypot(dx, dy)
      if (d < w.stats.magnetRadius && d > 0) {
        const step = Math.min(d, 14 * dt)
        item.x += (dx / d) * step
        item.y += (dy / d) * step
      }
    }
  }

  // Crumbling floors fall a moment after being stood on, and come back later.
  const changes: [number, number, string][] = []
  for (const key of Object.keys(w.crumbling)) {
    const cell = Number(key)
    const left = (w.crumbling[key] ?? 0) - dt
    if (left <= 0) {
      delete w.crumbling[key]
      changes.push([cell % w.map.w, Math.floor(cell / w.map.w), EMPTY])
      w.fallen[key] = T.crumbleRespawn
      emit(w, "crumble", cell % w.map.w, Math.floor(cell / w.map.w))
    } else w.crumbling[key] = left
  }
  for (const key of Object.keys(w.fallen)) {
    const cell = Number(key)
    const left = (w.fallen[key] ?? 0) - dt
    if (left <= 0) {
      if (!hits(rect(cell % w.map.w, Math.floor(cell / w.map.w), 1, 1), playerBox(p))) {
        delete w.fallen[key]
        changes.push([cell % w.map.w, Math.floor(cell / w.map.w), CRUMBLE])
      }
    } else w.fallen[key] = left
  }
  setTiles(w.map, changes)
}

function stepPlayer(w: World, input: Input, dt: number): void {
  const p = w.player
  const s = w.stats
  const wasGround = p.onGround
  const fallSpeed = -p.vy
  p.animTime += dt
  p.dropTimer = Math.max(0, p.dropTimer - dt)
  p.slideCooldown = Math.max(0, p.slideCooldown - dt)
  p.throwCooldown = Math.max(0, p.throwCooldown - dt)
  p.throwFlash = Math.max(0, p.throwFlash - dt)
  p.invulnerable = Math.max(0, p.invulnerable - dt)
  p.coyote = p.onGround ? T.coyote : Math.max(0, p.coyote - dt)
  p.jumpBuffer = input.pressUp ? T.jumpBuffer : Math.max(0, p.jumpBuffer - dt)
  p.slideBuffer = input.pressSlide ? 0.1 : Math.max(0, p.slideBuffer - dt)
  p.throwBuffer = input.pressThrow ? 0.1 : Math.max(0, p.throwBuffer - dt)

  const canStand = fits(standing(p.x, p.y, T.standW, T.standH), w.map)
  let dir = 0
  if (input.left) dir -= 1
  if (input.right) dir += 1
  // Runner mode: the screen sets the base speed. No keys keeps pace with it;
  // forward runs ahead of it, back runs backward through the world.
  const runner = scrolling(w)
  const base = runner ? T.scrollSpeed : 0
  p.moveInput = dir

  // Talk beats dropping through a ledge.
  if (input.pressDown && p.onGround && w.nearNpc >= 0) {
    w.talk = w.nearNpc
  } else if (input.pressDown && p.onGround && !p.sliding) {
    const row = Math.floor(p.y - 0.05)
    const box = playerBox(p)
    const [c0, c1] = span(box.minX, box.maxX)
    let ledge = false
    let solid = false
    for (let x = c0; x <= c1; x++) {
      if (tileAt(w.map, x, row) === LEDGE) ledge = true
      if (isSolid(w.map, x, row)) solid = true
    }
    if (ledge && !solid) {
      p.dropTimer = T.dropTime
      p.onGround = false
      p.coyote = 0
    }
  } else if (input.pressDown && !p.onGround) {
    p.vy = Math.min(p.vy, -T.fastFall)
    p.parachute = false
    p.latched = false
  }

  // Slide (z): a burst along the ground with a low box; a crawl while
  // something is overhead.
  if (p.slideBuffer > 0 && p.onGround && !p.sliding && p.slideCooldown <= 0) {
    p.sliding = true
    p.slideTime = s.slideDuration
    if (dir !== 0) p.facing = dir
    p.vx = p.facing * Math.max(T.slideSpeed, Math.abs(p.vx))
    p.slideBuffer = 0
    emit(w, "slide", p.x, p.y)
  }
  if (p.sliding) {
    p.slideTime -= dt
    if (dir !== 0 && dir !== p.facing && p.slideTime < s.slideDuration * 0.5) p.facing = dir
    const cruise = p.slideTime > 0 ? Math.max(s.runSpeed, base + T.scrollReach) : Math.max(T.crawlSpeed, base)
    p.vx = approach(p.vx, p.facing * cruise, T.slideDecel * dt)
    if (p.slideTime <= 0) {
      if (canStand) {
        p.sliding = false
        p.slideCooldown = T.slideCooldown
      } else if (dir === 0) p.vx = approach(p.vx, 0, T.groundFriction * dt)
      else {
        p.facing = dir
        p.vx = dir * Math.max(T.crawlSpeed, base)
      }
    }
    if (!p.onGround && canStand && p.slideTime < s.slideDuration - 0.1) p.sliding = false
  } else if (runner) {
    p.facing = dir === 0 ? 1 : dir
    const reach = p.parachute ? Math.min(T.scrollReach, s.parachuteDrift) : T.scrollReach
    const back = p.parachute ? Math.min(T.backSpeed, s.parachuteDrift) : T.backSpeed
    const target = dir > 0 ? base + reach : dir < 0 ? -back : base
    p.vx = approach(p.vx, target, (p.onGround ? T.groundAccel : T.airAccel) * dt)
  } else if (dir !== 0) {
    p.facing = dir
    if (p.onGround && p.vx * dir < 0) p.vx = approach(p.vx, 0, T.groundFriction * dt)
    const cap = (p.parachute ? s.parachuteDrift : s.runSpeed) * input.scale
    p.vx = approach(p.vx, dir * cap, (p.onGround ? T.groundAccel : T.airAccel) * dt)
  } else {
    p.vx = approach(p.vx, 0, (p.onGround ? T.groundFriction : T.airDrag) * dt)
  }

  // Jump (↑), air jump (↑ again in the air), canopy (↑ held after an air jump).
  if (p.jumpBuffer > 0) {
    if (p.coyote > 0 && (!p.sliding || canStand)) {
      p.vy = T.jumpSpeed
      p.sliding = false
      p.coyote = 0
      p.jumpBuffer = 0
      p.jumpFromGround = true
      p.airJumpsUsed = 0
      p.onGround = false
      p.latched = false
      emit(w, "jump", p.x, p.y)
    } else if (!p.onGround && p.coyote <= 0 && p.airJumpsUsed < s.airJumps) {
      p.vy = T.airJumpSpeed
      p.airJumpsUsed += 1
      p.jumpBuffer = 0
      p.jumpFromGround = false
      if (p.parachute) p.parachute = false
      emit(w, "airJump", p.x, p.y)
    } else if (!p.onGround && p.airJumpsUsed >= 1) {
      // Added for keyboards that send no repeats: ↑ again with no air jump
      // left opens the canopy. The press stays buffered for a landing jump.
      p.latched = true
    }
  }
  if (input.releaseUp && p.vy > 0 && p.jumpFromGround) {
    p.vy *= T.jumpCut
    p.jumpFromGround = false
  }
  const wantChute = !p.onGround && (input.chute || p.latched) && p.airJumpsUsed >= 1 && p.vy <= 0 && !input.down && p.glideLeft > 0
  if (wantChute !== p.parachute) {
    p.parachute = wantChute
    emit(w, wantChute ? "chuteOpen" : "chuteClose", p.x, p.y)
  }
  if (p.parachute) {
    p.glideLeft -= dt
    p.vy = Math.max(p.vy - T.gravity * dt, -s.parachuteFall)
  } else p.vy = Math.max(p.vy - T.gravity * dt, -T.maxFall)

  const box = playerBox(p)
  const vel = { x: p.vx, y: p.vy }
  const pushing = dir !== 0 ? dir : runner ? 1 : 0
  const c = move(box, vel, dt, w.map, p.dropTimer <= 0)
  p.vx = vel.x
  p.vy = vel.y
  p.x = centerX(box)
  p.y = box.minY
  p.onGround = c.onGround
  const againstWall = (c.wallRight && pushing > 0) || (c.wallLeft && pushing < 0)
  if (againstWall) mantle(w, pushing)
  // Wall run: ↑ held against a wall in the air runs up it, once per jump.
  if (againstWall && !p.onGround && input.up && !p.wallRunUsed && !p.sliding) {
    p.wallRunUsed = true
    p.wallRun = T.wallRunTime
    p.parachute = false
  }
  if (p.wallRun > 0) {
    if (againstWall && input.up && !p.onGround) {
      p.wallRun -= dt
      p.vy = T.wallRunSpeed
    } else p.wallRun = 0
  }
  if (p.onGround) {
    p.wallRunUsed = false
    p.wallRun = 0
  }
  if (w.runner && !(w.arenaClosed && bossAlive(w))) {
    // The screen's edges: the left one pushes the hero along, and kills him
    // if a wall pins him against it.
    const [pw, ph] = sizeOf(p)
    const left = w.scrollX + 0.2
    const right = w.scrollX + w.view - 0.6
    if (p.x - pw / 2 < left) {
      if (fits(standing(left + pw / 2, p.y, pw, ph), w.map)) {
        p.x = left + pw / 2
        p.vx = Math.max(p.vx, base)
      } else {
        die(w, true)
        return
      }
    }
    if (p.x + pw / 2 > right) {
      p.x = right - pw / 2
      p.vx = Math.min(p.vx, base)
    }
  }
  if (c.onGround) {
    p.parachute = false
    p.latched = false
    p.glideLeft = s.glideTime
    p.airJumpsUsed = 0
    if (!wasGround) emit(w, "land", p.x, p.y, { text: String(Math.round(fallSpeed)) })
    if (c.groundTile === SPRING) {
      p.vy = T.springSpeed
      p.onGround = false
      p.sliding = false
      p.jumpFromGround = false
      emit(w, "spring", c.gx + 0.5, c.gy + 1)
    } else if (c.groundTile === CRUMBLE) {
      const key = String(c.gy * w.map.w + c.gx)
      if (w.crumbling[key] === undefined) w.crumbling[key] = T.crumbleDelay
    }
  }

  // Throw (x): a star the way the hero faces. Stars come back over time.
  p.ammoTimer += dt
  if (p.ammo < s.maxAmmo) {
    if (p.ammoTimer >= s.ammoRegen) {
      p.ammo += 1
      p.ammoTimer = 0
    }
  } else p.ammoTimer = 0
  if (p.throwBuffer > 0 && p.throwCooldown <= 0 && p.ammo > 0) {
    const [, ph] = sizeOf(p)
    const ox = p.x + p.facing * 0.4
    const oy = p.y + ph * 0.6
    w.stars.push({ id: newId(w), x: ox, y: oy, vx: p.facing * T.projectileSpeed + p.vx * 0.25, vy: 0, life: 1.3, pierceLeft: s.pierce, spin: 0, alive: true, hitIds: [] })
    p.ammo -= 1
    p.throwCooldown = T.throwCooldown
    p.throwBuffer = 0
    p.throwFlash = 0.18
    emit(w, "throw", ox, oy)
  }
  // The runner always faces right, as the Swift game's runner does.
  if (w.runner) p.facing = 1
  const anim = animOf(p)
  if (anim !== p.anim) p.animTime = 0
  p.anim = anim
}

// Climbs onto a wall whose top is just above the feet, if there is room.
function mantle(w: World, dir: number): void {
  const p = w.player
  if (!p.alive || p.sliding || p.vy >= 8) return
  const box = playerBox(p)
  const col = dir > 0 ? Math.floor(box.maxX + 0.05) : Math.floor(box.minX - 0.05)
  let top = Math.floor(p.y)
  while (isSolid(w.map, col, top) && top < w.map.h) top += 1
  const rise = top - p.y
  if (rise <= 0.05 || rise > T.mantleReach) return
  const x = dir > 0 ? col + T.standW / 2 + 0.05 : col + 1 - T.standW / 2 - 0.05
  const [pw, ph] = sizeOf(p)
  if (!fits(standing(x, top, T.standW, T.standH), w.map) || !fits(standing(p.x, top, pw, ph), w.map)) return
  p.x = x
  p.y = top
  p.vy = 0
  p.onGround = true
  p.airJumpsUsed = 0
  p.parachute = false
  p.latched = false
  emit(w, "land", p.x, p.y, { text: "4" })
}

function animOf(p: Player): Anim {
  if (p.sliding) return p.slideTime > 0 ? "slide" : "crawl"
  if (p.throwFlash > 0) return "throwing"
  if (p.parachute) return "parachute"
  if (!p.onGround) return p.vy > 0 ? (p.jumpFromGround || p.airJumpsUsed === 0 ? "jump" : "airJump") : "fall"
  if (Math.abs(p.vx) > 0.5) return "run"
  return "idle"
}

function resolvePlayer(w: World): void {
  const p = w.player
  if (!p.alive) return
  const hurt = hurtBox(p)
  const box = playerBox(p)

  if (touchesSpike(hurt, w.map) || p.y < -3) {
    die(w, p.y < -3)
    return
  }
  for (const e of w.enemies) {
    if (!e.alive || !e.harmful) continue
    const eb = foeBox(e)
    if (!hits(eb, box)) continue
    const falling = p.vy < 0
    const above = p.y > eb.minY + e.h * 0.55
    if (falling && above && stomped(w, e)) {
      p.vy = T.stompBounce
      p.airJumpsUsed = 0
      p.jumpFromGround = false
      emit(w, "shake", 0.15, 0)
    } else if (p.sliding && e.slideable && !e.isBoss && p.invulnerable <= 0) {
      // A slide takes the legs out from under it.
      const side = centerX(box) < e.x ? -1 : 1
      e.vx = -side * 7
      e.vy = 7
      kill(w, e, "knocked")
      emit(w, "shake", 0.2, 0)
    } else if (hits(eb, hurt)) {
      // Which side of the enemy the hero is on, against the way it faces. A
      // knock needs walking into it: drifting into it kills.
      const side = centerX(box) < e.x ? -1 : 1
      const fromFront = side === e.facing
      const sideOK = e.bump === "any" || (e.bump === "front" && fromFront) || (e.bump === "back" && !fromFront)
      if (sideOK && p.moveInput === -side && e.invulnerable <= 0 && p.invulnerable <= 0) {
        e.vx = -side * 6
        e.vy = 6
        kill(w, e, "knocked")
        emit(w, "shake", 0.2, 0)
        continue
      }
      die(w)
      if (!p.alive) return
    }
  }
  for (const h of w.hazards) {
    if (!hits(hazardBox(h), hurt)) continue
    die(w)
    if (!p.alive) return
  }

  for (const item of w.pickups) {
    if (item.collected) continue
    if (!hits(rect(item.x - 0.35, item.y - 0.35, 0.7, 0.7), box) || (item.dropped && item.age < 0.3)) continue
    item.collected = true
    if (item.kind === "coin") w.coins += 1
    else if (item.kind === "gem") w.gems += 1
    else if (item.kind === "ammo") p.ammo = Math.min(w.stats.maxAmmo, p.ammo + 2)
    else p.shields += 1
    emit(w, item.kind, item.x, item.y)
  }
  w.pickups = w.pickups.filter(item => !item.collected)

  // A flag counts once the hero passes its x, at any height.
  let flag: { x: number; y: number } | undefined
  for (const cp of w.level.checkpoints) if (cp.x > w.respawnX && p.x >= cp.x && (flag === undefined || cp.x > flag.x)) flag = cp
  if (flag !== undefined) {
    w.respawnX = flag.x
    w.respawnY = flag.y
    w.coinsAt = w.coins
    w.gemsAt = w.gems
    emit(w, "checkpoint", flag.x, flag.y)
  }

  w.nearNpc = -1
  w.npcs.forEach((npc, i) => {
    if (Math.abs(npc.x - p.x) < 1.6 && Math.abs(npc.y - p.y) < 1.5 && w.nearNpc < 0) w.nearNpc = i
  })

  const arena = w.level.arena
  if (arena !== null && !w.arenaClosed && w.bossId < 0 && w.level.bossKind !== null && p.x > arena.minX + 1.5 && p.x < arena.maxX - 1.5 && p.y >= arena.minY - 0.5 && p.y < arena.maxY) {
    w.arenaClosed = true
    const changes: [number, number, string][] = []
    for (const x of w.level.gateColumns) for (let y = w.level.gateRows[0]; y <= w.level.gateRows[1]; y++) changes.push([x, y, GATE])
    setTiles(w.map, changes)
    const boss = spawnEnemy(w, w.level.bossKind, w.level.bossX, w.level.bossY)
    boss.isBoss = true
    w.bossId = boss.id
    emit(w, "bossAwake", boss.x, boss.y, { id: boss.id, text: boss.kind })
  }

  if (exitOpen(w) && hits(w.level.exit, box)) {
    w.state = "complete"
    w.stateTime = 0
    p.anim = "celebrate"
    emit(w, "complete", p.x, p.y)
  }
}

function openGates(w: World): void {
  const changes: [number, number, string][] = []
  for (const x of w.level.gateColumns) for (let y = w.level.gateRows[0]; y <= w.level.gateRows[1]; y++) if (tileAt(w.map, x, y) === GATE) changes.push([x, y, EMPTY])
  setTiles(w.map, changes)
  emit(w, "gateOpened", 0, 0)
}

// One hit kills, unless a shield takes it.
export function die(w: World, force = false): void {
  const p = w.player
  if (!p.alive || w.state !== "playing" || w.god) return
  if (!force && p.invulnerable > 0) return
  if (!force && p.shields > 0) {
    p.shields -= 1
    p.invulnerable = T.shieldInvuln
    p.vy = Math.max(p.vy, 10)
    emit(w, "shieldBroke", p.x, p.y)
    return
  }
  p.alive = false
  p.anim = "dead"
  p.parachute = false
  w.state = "dying"
  w.stateTime = 0
  w.deaths += 1
  emit(w, "died", p.x, p.y + 0.7)
  emit(w, "shake", 0.5, 0)
}

function respawn(w: World): void {
  w.coins = w.coinsAt
  w.gems = w.gemsAt
  w.player = newPlayer(w.respawnX, w.respawnY, w.stats)
  w.player.invulnerable = 0.8
  settle(w)
  w.scrollX = scrollOrigin(w, w.respawnX)
  startRunning(w)
  w.hazards = []
  w.telegraphs = []
  w.stars = []
  // Living ordinary enemies go back to their posts; a boss fight starts over.
  for (const e of w.enemies) {
    if (!e.alive || e.isBoss) continue
    const home = w.spawns.find(each => each.id === e.id)
    if (home === undefined) continue
    e.x = home.x
    e.y = home.y
    e.vx = 0
    e.vy = 0
    playerRespawned(e)
  }
  const ids = new Set(w.spawns.map(each => each.id))
  w.enemies = w.enemies.filter(e => !(e.alive && !e.isBoss && !ids.has(e.id)))
  const boss = bossOf(w)
  if (boss !== undefined && boss.alive) {
    resetBoss(w, boss)
    if (w.level.arena === null || !contains(w.level.arena, w.respawnX, w.respawnY)) {
      // Respawned outside the arena: walking back in starts the fight over.
      w.enemies = w.enemies.filter(e => e.id !== boss.id)
      w.bossId = -1
      w.arenaClosed = false
      openGates(w)
    }
  }
  w.state = "playing"
  w.stateTime = 0
  emit(w, "respawn", w.respawnX, w.respawnY)
}

// ---------- Enemies (LedgeEnemies Foe.swift, Regulars.swift, Bosses.swift) ----------

// Heights a pattern is built around: the hero's hurt box spans 0.12 to 1.33
// standing and 0.12 to 0.58 sliding.
const TINT = { danger: 0xff3333, high: 0xffb020, low: 0xff4060, fall: 0xffe066, summon: 0xb070ff }

export type Arena = { left: number; right: number; ground: number; top: number; ledges: [number, number, number][] }

// Something a foe set going to happen later, so a hazard always lands after its warning.
type Pending = { at: number; act: "rock" | "sparks" | "warn" | "root" | "summon"; x: number; y: number; x1: number; y1: number; d: number; kind: string }

export type Foe = {
  id: number
  kind: string
  name: string
  primary: number
  accent: number
  x: number
  y: number
  vx: number
  vy: number
  w: number
  h: number
  facing: number
  health: number
  maxHealth: number
  isBoss: boolean
  phase: number
  stompable: boolean
  // Which side knocks it down when the hero runs into it.
  bump: "none" | "front" | "back" | "any"
  slideable: boolean
  shootable: boolean
  harmful: boolean
  usesGravity: boolean
  onGround: boolean
  alive: boolean
  visible: boolean
  deathAge: number
  invulnerable: number
  anim: string
  animTime: number
  homeX: number
  homeY: number
  rng: Rng
  tier: number
  difficulty: number
  state: string
  stateTime: number
  timer: number
  clock: number
  count: number
  restAnim: string
  pending: Pending[]
  // Each kind's own: a target, a run's length, a side of the arena, volleys.
  tx: number
  ty: number
  runLeft: number
  side: number
  volleys: number
  targets: { x: number; y: number }[]
  flag: boolean
  leapNext: boolean
  // A boss: when it can be hurt, whether it is underground, its phases.
  exposed: boolean
  hidden: boolean
  stompArmor: boolean
  thresholds: number[]
  arena: Arena | null
}

export const foeBox = (e: Foe): Rect => standing(e.x, e.y, e.w, e.h)
const foeCenter = (e: Foe) => ({ x: e.x, y: e.y + e.h / 2 })

type Kind = {
  id: string
  name: string
  tier: number
  boss: boolean
  biomes: readonly string[]
  flying: boolean
  primary: number
  accent: number
  w: number
  h: number
  health: number
  bump: Foe["bump"]
  blurb: string
}

// The roster this port carries: the core's walker (a crawler here, as in
// ledge.py) and six regulars, and two bosses. Colours are each one's
// EnemyVisual; sizes its hit box.
export const KINDS: readonly Kind[] = [
  { id: "crawler", name: "Crawler", tier: 1, boss: false, biomes: [], flying: false, primary: 0x8a4b5c, accent: 0xf2c14e, w: 0.9, h: 0.7, health: 1, bump: "front", blurb: "Walks. Turns at edges. Stomp it." },
  { id: "bumblet", name: "Bumblet", tier: 1, boss: false, biomes: ["meadow", "forest", "cliffs", "caves"], flying: false, primary: 0x9bd15a, accent: 0x3e6b2a, w: 0.9, h: 0.7, health: 1, bump: "front", blurb: "Hops in small regular arcs. Stomp it." },
  { id: "thornback", name: "Thornback", tier: 1, boss: false, biomes: ["meadow", "forest", "caves", "ruins", "foundry", "cliffs"], flying: false, primary: 0x8c5a3c, accent: 0xf1e3c8, w: 1, h: 0.75, health: 1, bump: "front", blurb: "A slow spined beetle. Never land on it: jump it or shoot it." },
  { id: "glowmoth", name: "Glowmoth", tier: 1, boss: false, biomes: [], flying: true, primary: 0xf6e27a, accent: 0x6b4e9b, w: 0.7, h: 0.6, health: 1, bump: "front", blurb: "A lantern moth that bobs on a sine and drifts toward you." },
  { id: "slinger", name: "Pebble Slinger", tier: 2, boss: false, biomes: ["meadow", "forest", "cliffs", "ruins"], flying: false, primary: 0xb5835a, accent: 0x5e7d3a, w: 0.7, h: 1.3, health: 1, bump: "front", blurb: "Lobs a pebble at the marked spot where you stand. Keep moving." },
  { id: "hedge_knight", name: "Hedge Knight", tier: 2, boss: false, biomes: ["forest", "ruins", "foundry", "meadow"], flying: false, primary: 0x4f6d46, accent: 0xc9a227, w: 0.8, h: 1.4, health: 1, bump: "back", blurb: "Its shield stops stars from the front, and it bashes when you close in." },
  { id: "ramhorn", name: "Ramhorn", tier: 3, boss: false, biomes: ["meadow", "cliffs", "sky", "forest"], flying: false, primary: 0xd9cbb0, accent: 0x6e4b2a, w: 1.3, h: 1.1, health: 2, bump: "back", blurb: "Paws the ground, then charges faster than you can run." },
  { id: "thistle_matron", name: "The Thistle Matron", tier: 2, boss: true, biomes: ["meadow", "forest"], flying: false, primary: 0x4e7a3a, accent: 0xd04f9a, w: 2.2, h: 3, health: 14, bump: "none", blurb: "A rooted giant flower: seed volleys, root waves, then she wilts." },
  { id: "shalebreaker", name: "Shalebreaker", tier: 3, boss: true, biomes: ["cliffs", "meadow"], flying: false, primary: 0x8a8f98, accent: 0xf2e9dc, w: 2.6, h: 2.2, health: 15, bump: "none", blurb: "Charges wall to wall and is stunned when it hits; later it leaps." },
]
const kindOf = (id: string): Kind => KINDS.find(each => each.id === id) ?? (KINDS[0] as Kind)
// Sliding into these does nothing: spines all round, or they fly over a slide.
const SLIDE_PROOF = new Set(["thornback", "glowmoth"])
const UNSEEN = new Set(["burrowed", "underground", "gone"])

// Regular enemies allowed at this difficulty in this biome.
export function pool(difficulty: number, biome: string): Kind[] {
  const most = 1 + Math.floor(difficulty / 2)
  const fit = KINDS.filter(each => !each.boss && each.tier <= most && (each.biomes.length === 0 || each.biomes.includes(biome)))
  return fit.length > 0 ? fit : KINDS.filter(each => !each.boss)
}

export function makeFoe(kind: string, spawn: { id: number; x: number; y: number; seed: number; difficulty: number }): Foe {
  const k = kindOf(kind)
  const e: Foe = {
    id: spawn.id,
    kind: k.id,
    name: k.name,
    primary: k.primary,
    accent: k.accent,
    x: spawn.x,
    y: spawn.y,
    vx: 0,
    vy: 0,
    w: k.w,
    h: k.h,
    facing: -1,
    health: k.health,
    maxHealth: k.health,
    isBoss: k.boss,
    phase: 0,
    stompable: true,
    bump: k.bump,
    slideable: !SLIDE_PROOF.has(k.id),
    shootable: true,
    harmful: true,
    usesGravity: true,
    onGround: false,
    alive: true,
    visible: true,
    deathAge: 0,
    invulnerable: 0,
    anim: "idle",
    animTime: 0,
    homeX: spawn.x,
    homeY: spawn.y,
    rng: { seed: spawn.seed | 0 },
    tier: k.boss ? 4 : k.tier,
    difficulty: spawn.difficulty,
    state: "idle",
    stateTime: 0,
    timer: 0,
    clock: 0,
    count: 0,
    restAnim: "idle",
    pending: [],
    tx: 0,
    ty: 0,
    runLeft: 0,
    side: 1,
    volleys: 0,
    targets: [],
    flag: false,
    leapNext: false,
    exposed: false,
    hidden: false,
    stompArmor: true,
    thresholds: [],
    arena: null,
  }
  if (k.boss) {
    const phases = 3
    for (let i = 1; i < phases; i++) e.thresholds.push(Math.floor((e.health * (phases - i)) / phases))
    go(e, "intro", "idle", 1.6)
  }
  if (k.id === "bumblet") go(e, "idle", undefined, between(e.rng, 0.2, 0.9))
  if (k.id === "thornback") {
    e.stompable = false
    go(e, "walk")
  }
  if (k.id === "glowmoth") {
    e.usesGravity = false
    e.count = (spawn.seed >>> 0) % 628
    go(e, "flutter")
  }
  if (k.id === "slinger") go(e, "idle", undefined, 1)
  if (k.id === "hedge_knight") go(e, "walk")
  if (k.id === "ramhorn") go(e, "graze", undefined, 1)
  if (k.id === "thistle_matron") e.stompArmor = false
  return e
}

// ----- The state machine and its helpers -----

function setAnim(e: Foe, anim: string): void {
  if (e.anim === anim) return
  e.anim = anim
  e.animTime = 0
}

function go(e: Foe, state: string, anim?: string, time = 0): void {
  e.state = state
  e.stateTime = 0
  e.timer = time
  e.restAnim = anim ?? state
  setAnim(e, e.restAnim)
}

// Change the animation without changing state.
function show(e: Foe, anim: string): void {
  e.restAnim = anim
  setAnim(e, anim)
}

function later(e: Foe, delay: number, act: Pending["act"], fields: Partial<Omit<Pending, "at" | "act">> = {}): void {
  e.pending.push({ at: e.clock + delay, act, x: 0, y: 0, x1: 0, y1: 0, d: 0, kind: "", ...fields })
}

// Seconds of warning before an attack: shorter for nastier enemies and harder
// levels, never under 0.4.
const react = (e: Foe, base: number) => Math.max(0.4, base - 0.04 * (e.tier - 1) - 0.012 * Math.max(0, e.difficulty - 1))

function fire(w: World, e: Foe, kind: string, x: number, y: number, vx: number, vy: number, size: number, options: Partial<Pick<Hazard, "gravity" | "life" | "bounces" | "destructible" | "hitsTiles" | "tint" | "h">> = {}): void {
  spawnHazard(w, { kind, x, y, vx, vy, w: size, h: options.h ?? size, gravity: options.gravity ?? 0, life: options.life ?? 4, hitsTiles: options.hitsTiles ?? true, bounces: options.bounces ?? 0, destructible: options.destructible ?? false, owner: e.id, tint: options.tint ?? TINT.danger })
}

const warn = (w: World, e: Foe, kind: Telegraph["kind"], area: Rect, duration: number, tint = TINT.danger) => telegraph(w, kind, area, Math.max(0.4, duration), tint, e.id)

// A reticle on the floor at x.
const mark = (w: World, e: Foe, x: number, y: number, duration: number, width = 1.2, tint = TINT.fall) => warn(w, e, "mark", rect(x - width / 2, y, width, 0.5), duration, tint)

// The launch velocity that carries a body from a to b in time t under gravity g.
const lob = (ax: number, ay: number, bx: number, by: number, t: number, g: number) => ({ x: (bx - ax) / t, y: (by - ay + 0.5 * g * t * t) / t })

const groundY = (w: World, x: number, fromY: number) => surfaceBelow(w.map, Math.floor(x), Math.floor(fromY + 0.01)) ?? 0

function physics(w: World, e: Foe, dt: number): Contact {
  if (e.usesGravity) e.vy = Math.max(e.vy - T.gravity * dt, -T.maxFall)
  const box = foeBox(e)
  const vel = { x: e.vx, y: e.vy }
  const c = move(box, vel, dt, w.map)
  e.vx = vel.x
  e.vy = vel.y
  e.x = centerX(box)
  e.y = box.minY
  e.onGround = c.onGround
  return c
}

const front = (e: Foe) => (e.facing > 0 ? e.x + e.w / 2 : e.x - e.w / 2)

function groundAhead(w: World, e: Foe): boolean {
  const x = e.facing > 0 ? e.x + e.w / 2 + 0.05 : e.x - e.w / 2 - 0.05
  const col = Math.floor(x)
  const row = Math.floor(e.y - 0.05)
  return isSolid(w.map, col, row) || tileAt(w.map, col, row) === LEDGE
}

const wallAhead = (w: World, e: Foe) => isSolid(w.map, Math.floor(e.facing > 0 ? e.x + e.w / 2 + 0.05 : e.x - e.w / 2 - 0.05), Math.floor(e.y + 0.5))
const hasFloor = (w: World, e: Foe, x: number) => isSolid(w.map, Math.floor(x), Math.floor(e.y - 0.05)) || tileAt(w.map, Math.floor(x), Math.floor(e.y - 0.05)) === LEDGE
const wallAt = (w: World, e: Foe, x: number) => isSolid(w.map, Math.floor(x), Math.floor(e.y + 0.5))

// Walks back and forth, turning at walls and edges.
function wander(w: World, e: Foe, dt: number, speed: number): void {
  if (e.onGround && (wallAhead(w, e) || !groundAhead(w, e))) e.facing = -e.facing
  e.vx = e.facing * speed
  physics(w, e, dt)
}

function hold(w: World, e: Foe, dt: number): void {
  e.vx = 0
  physics(w, e, dt)
}

// Walks one way, refusing to step off edges or into walls.
function walk(w: World, e: Foe, dt: number, dir: number, speed: number): boolean {
  e.facing = dir
  if (e.onGround && (wallAhead(w, e) || !groundAhead(w, e))) {
    hold(w, e, dt)
    return false
  }
  e.vx = dir * speed
  physics(w, e, dt)
  return true
}

function toPlayer(w: World, e: Foe): { x: number; y: number } {
  const box = playerBox(w.player)
  const c = foeCenter(e)
  return { x: centerX(box) - c.x, y: centerY(box) - c.y }
}
const distanceToPlayer = (w: World, e: Foe) => {
  const d = toPlayer(w, e)
  return Math.hypot(d.x, d.y)
}
const facePlayer = (w: World, e: Foe) => {
  e.facing = toPlayer(w, e).x >= 0 ? 1 : -1
}
function canSeePlayer(w: World, e: Foe, range: number): boolean {
  if (!w.player.alive || distanceToPlayer(w, e) > range) return false
  const box = playerBox(w.player)
  const c = foeCenter(e)
  return lineOfSight(c.x, c.y, centerX(box), centerY(box), w.map)
}
function playerInFront(w: World, e: Foe, range: number, height: number): boolean {
  const d = toPlayer(w, e)
  return w.player.alive && Math.abs(d.y) < height && d.x * e.facing > 0 && Math.abs(d.x) < range
}

// How far a body at height y can travel before a wall (and an edge, if it needs floor).
function runLength(w: World, x: number, y: number, dir: number, limit: number, needFloor = true): number {
  let d = 0
  while (d < limit) {
    const nx = x + dir * (d + 0.5)
    if (isSolid(w.map, Math.floor(nx), Math.floor(y + 0.5))) break
    if (needFloor) {
      const row = Math.floor(y - 0.05)
      if (!(isSolid(w.map, Math.floor(nx), row) || tileAt(w.map, Math.floor(nx), row) === LEDGE)) break
    }
    d += 0.5
  }
  return d
}

function keepInside(w: World, e: Foe): void {
  e.x = clamp(e.x, 1 + e.w / 2, w.map.w - 1 - e.w / 2)
  e.y = clamp(e.y, 0.5, w.map.h - e.h - 0.2)
}

// The room an enemy fights in: the boss arena when the level has one,
// otherwise the space around its post.
function arenaOf(w: World, homeX: number, homeY: number): Arena {
  const m = w.map
  let left: number
  let right: number
  let ground: number
  let top: number
  const a = w.level.arena
  if (a !== null) {
    left = a.minX
    right = a.maxX
    ground = a.minY
    top = Math.min(a.maxY, a.minY + 10)
  } else {
    ground = homeY
    left = Math.max(1, homeX - 16)
    right = Math.min(m.w - 1, homeX + 16)
    top = Math.min(m.h, ground + 10)
    let x = homeX
    while (x > left && !isSolid(m, Math.floor(x - 0.5), Math.floor(ground + 0.5))) x -= 0.5
    left = x
    x = homeX
    while (x < right && !isSolid(m, Math.floor(x + 0.5), Math.floor(ground + 0.5))) x += 0.5
    right = x
  }
  const ledges: [number, number, number][] = []
  for (let row = Math.floor(ground); row < Math.max(Math.floor(ground) + 1, Math.floor(top)); row++) {
    let run = -1
    for (let col = Math.floor(left); col <= Math.ceil(right); col++) {
      if (tileAt(m, col, row) === LEDGE) {
        if (run < 0) run = col
      } else if (run >= 0) {
        ledges.push([row + 1, run, col])
        run = -1
      }
    }
  }
  return { left, right, ground, top, ledges }
}

const clampArena = (a: Arena, x: number, margin = 1) => clamp(x, a.left + margin, a.right - margin)
const arenaMid = (a: Arena) => (a.left + a.right) / 2

function hurtFoe(w: World, e: Foe, amount: number): void {
  if (e.invulnerable > 0 || !e.alive) return
  e.health -= amount
  e.invulnerable = e.isBoss ? 0.35 : 0
  emit(w, "hurt", e.x, e.y + e.h / 2, { id: e.id })
  if (e.health <= 0) kill(w, e)
  else setAnim(e, "hurt")
}

// The hero landed on it: true if the stomp counted (the hero bounces).
function stomped(w: World, e: Foe): boolean {
  if (e.isBoss) {
    if (e.exposed) {
      // A bounce during the short invulnerability still bounces, but must not extend it.
      if (e.invulnerable <= 0) {
        hurtFoe(w, e, 2)
        e.invulnerable = 0.5
        checkPhase(w, e)
      }
      return true
    }
    if (e.stompArmor) {
      emit(w, "starBlocked", e.x, e.y + e.h)
      return true
    }
    return false
  }
  if (!e.stompable) return false
  hurtFoe(w, e, 1)
  return true
}

// A thrown star hit it: true if the star is used up.
function shot(w: World, e: Foe, s: Star): boolean {
  if (e.isBoss) {
    if (e.hidden) return false
    if (!e.exposed || e.invulnerable > 0) {
      emit(w, "starBlocked", s.x, s.y)
      return true
    }
    hurtFoe(w, e, 1)
    // Shorter than the throw cooldown, so a well-timed volley all lands.
    e.invulnerable = 0.22
    checkPhase(w, e)
    return true
  }
  // The hedge knight's shield turns stars from the front, except while it recovers.
  if (e.kind === "hedge_knight" && s.vx * e.facing < 0 && e.state !== "recover") {
    emit(w, "starBlocked", s.x, s.y)
    return true
  }
  if (!e.shootable) {
    emit(w, "starBlocked", s.x, s.y)
    return true
  }
  hurtFoe(w, e, 1)
  return true
}

// Its health ran out: it drops a few coins, a boss a pile with gems in it.
function died(w: World, e: Foe): void {
  const coins = e.isBoss ? 12 : 2
  for (let i = 0; i < coins; i++) dropPickup(w, e.isBoss && i % 4 === 0 ? "gem" : "coin", e.x, e.y + e.h / 2, (i - Math.floor(coins / 2)) * 0.8)
}

// The hero respawned; the world has already put this one back at its post.
function playerRespawned(e: Foe): void {
  e.vx = 0
  e.vy = 0
  e.phase = 0
  e.invulnerable = 0
  e.visible = true
  setAnim(e, "idle")
  e.pending = []
  e.harmful = true
  go(e, "idle", undefined, 1)
  if (e.kind === "thornback" || e.kind === "hedge_knight") go(e, "walk")
  if (e.kind === "glowmoth") go(e, "flutter")
  if (e.kind === "ramhorn") go(e, "graze", undefined, 1)
}

// The hero respawned inside a boss fight: the boss starts it over at full health.
function resetBoss(w: World, e: Foe): void {
  e.health = e.maxHealth
  e.phase = 0
  e.x = e.homeX
  e.y = e.homeY
  e.vx = 0
  e.vy = 0
  setAnim(e, "idle")
  e.pending = []
  e.count = 0
  go(e, "intro", "idle", 1.6)
  e.exposed = false
  e.hidden = false
  e.visible = true
  e.harmful = true
  e.shootable = true
  e.invulnerable = 0
  e.arena = arenaOf(w, e.homeX, e.homeY)
  beginBoss(w, e)
}

function checkPhase(w: World, e: Foe): void {
  if (!e.alive) return
  const phase = e.thresholds.filter(t => e.health <= t).length
  if (phase <= e.phase) return
  e.phase = phase
  emit(w, "bossPhase", e.x, e.y, { id: e.id })
  emit(w, "shake", 0.5, 0)
  e.exposed = false
  if (e.kind === "thistle_matron") {
    if (e.phase >= 2) {
      const a = e.arena ?? arenaOf(w, e.homeX, e.homeY)
      summon(w, e, "bumblet", [arenaMid(a) - 4, arenaMid(a) + 4], a.ground, react(e, 0.8))
    }
    go(e, "roar", undefined, 1.2)
  } else {
    e.flag = false
    go(e, "roar", undefined, 1.2)
  }
}

function summon(w: World, e: Foe, kind: string, xs: readonly number[], y: number, lead: number): void {
  for (const x of xs) {
    warn(w, e, "zone", rect(x - 0.6, y, 1.2, 1.4), lead, TINT.summon)
    later(e, lead, "summon", { x, y, kind })
  }
}

function runPending(w: World, e: Foe, p: Pending): void {
  const a = e.arena
  if (p.act === "rock" && a !== null) fire(w, e, "rock", p.x, a.top - 0.6, 0, -2, 0.8, { gravity: 30, life: 3, tint: 0xa08d72 })
  if (p.act === "sparks") for (const s of [-1, 1]) fire(w, e, "spark", p.x, p.y + 0.25, s * 3.5, 0, 0.4, { life: 0.9, tint: 0xff7ac0 })
  if (p.act === "warn") warn(w, e, "zone", { minX: p.x, minY: p.y, maxX: p.x1, maxY: p.y1 }, p.d)
  if (p.act === "root" && a !== null) fire(w, e, "root", p.x + 0.75, a.ground + 1.1, 0, 0, 1.3, { h: 2.2, life: 0.45, hitsTiles: false, tint: 0x6b8e23 })
  if (p.act === "summon") spawnEnemy(w, p.kind, p.x, p.y)
}

function updateFoe(w: World, e: Foe, dt: number): void {
  if (e.isBoss && e.arena === null) {
    e.arena = arenaOf(w, e.homeX, e.homeY)
    beginBoss(w, e)
  }
  e.clock += dt
  e.stateTime += dt
  e.timer -= dt
  // "hurt" is a short flash; windups are never hidden by it.
  if (e.anim === "hurt" && (e.restAnim.startsWith("windup") || e.animTime > 0.2)) {
    e.anim = e.restAnim
    e.animTime = 0
  }
  if (e.pending.length > 0) {
    const due = e.pending.filter(p => p.at <= e.clock)
    e.pending = e.pending.filter(p => p.at > e.clock)
    for (const p of due) if (e.alive) runPending(w, e, p)
  }
  THINK[e.kind]?.(w, e, dt)
  e.visible = !UNSEEN.has(e.anim)
}

// ----- The regulars -----

const THINK: Record<string, (w: World, e: Foe, dt: number) => void> = {
  // The core's walker: walks, turning at walls and edges.
  crawler(w, e, dt) {
    wander(w, e, dt, 2.5)
    setAnim(e, "walk")
  },

  // Hops in small, regular arcs: the plainest stomp in the game.
  bumblet(w, e, dt) {
    if (e.state === "crouch") {
      hold(w, e, dt)
      if (e.timer <= 0) {
        const ahead = e.x + e.facing * 1.3
        if (wallAt(w, e, ahead) || !hasFloor(w, e, ahead)) e.facing = -e.facing
        e.vx = e.facing * 3.2
        e.vy = 9.5
        go(e, "hop")
      }
    } else if (e.state === "hop") {
      const c = physics(w, e, dt)
      if (c.wallLeft || c.wallRight) e.vx = 0
      if (e.onGround && e.stateTime > 0.08) go(e, "land", undefined, 0.2)
    } else if (e.state === "land") {
      hold(w, e, dt)
      if (e.timer <= 0) go(e, "idle", undefined, 0.45)
    } else {
      hold(w, e, dt)
      if (e.timer <= 0) {
        if (distanceToPlayer(w, e) < 7) facePlayer(w, e)
        go(e, "crouch", "squash", 0.3)
      }
    }
  },

  // Spines flare as the hero comes near, to say "not from above".
  thornback(w, e, dt) {
    wander(w, e, dt, 1.6)
    show(e, distanceToPlayer(w, e) < 3.5 ? "bristle" : "walk")
  },

  // Bobs on a slow sine and drifts toward the hero.
  glowmoth(w, e, dt) {
    const d = toPlayer(w, e)
    let vx = 0
    if (w.player.alive && Math.abs(d.x) < 9 && Math.abs(d.y) < 6) vx = d.x > 0 ? 1.6 : -1.6
    const nx = clamp(e.x + vx * dt, e.homeX - 6, e.homeX + 6)
    e.facing = vx >= 0 ? 1 : -1
    const ny = e.homeY + Math.sin((e.clock * 2 * Math.PI) / 2.2 + e.count / 100) * 0.9
    e.vx = (nx - e.x) / dt
    e.vy = (ny - e.y) / dt
    const box = foeBox(e)
    const vel = { x: e.vx, y: e.vy }
    move(box, vel, dt, w.map, false)
    e.x = centerX(box)
    e.y = box.minY
    keepInside(w, e)
    show(e, vx === 0 ? "flutter" : "drift")
  },

  // Whirls a sling and lobs a pebble at where the hero stands; the spot is marked.
  slinger(w, e, dt) {
    if (e.state === "windup") {
      hold(w, e, dt)
      if (e.timer <= 0) {
        const hx = e.x + e.facing * 0.4
        const hy = e.y + e.h - 0.1
        const v = lob(hx, hy, e.tx, e.ty, 0.9, 30)
        fire(w, e, "pebble", hx, hy, v.x, v.y, 0.4, { gravity: 30, life: 2.5, destructible: true, tint: 0xc9b79c })
        go(e, "attack", undefined, 0.3)
      }
    } else if (e.state === "attack") {
      hold(w, e, dt)
      if (e.timer <= 0) go(e, "idle", undefined, 1.6)
    } else if (e.state === "walk") {
      if (!walk(w, e, dt, e.facing, 1.8) || e.timer <= 0) go(e, "idle", undefined, 0.8)
    } else {
      hold(w, e, dt)
      if (e.timer <= 0) {
        if (canSeePlayer(w, e, 11)) {
          facePlayer(w, e)
          const tx = e.x + clamp(w.player.x - e.x, -10, 10)
          e.tx = tx
          e.ty = groundY(w, tx, w.player.y + 0.5)
          const r = react(e, 0.75)
          mark(w, e, tx, e.ty, r + 0.9)
          go(e, "windup", undefined, r)
        } else if (chance(e.rng, 0.5)) {
          e.facing = chance(e.rng, 0.5) ? 1 : -1
          go(e, "walk", undefined, 0.6)
        } else e.timer = 0.5
      }
    }
  },

  // A tower shield that turns stars from the front, and a bash when the hero
  // is close. Stomp it or get behind it; the shield drops while it recovers.
  hedge_knight(w, e, dt) {
    if (e.state === "windup") {
      hold(w, e, dt)
      if (e.timer <= 0) go(e, "lunge", undefined, 0.38)
    } else if (e.state === "lunge") {
      e.vx = e.facing * 9
      const c = physics(w, e, dt)
      if (e.timer <= 0 || c.wallLeft || c.wallRight || !groundAhead(w, e)) go(e, "recover", undefined, 0.9)
    } else if (e.state === "recover") {
      hold(w, e, dt)
      if (e.timer <= 0) go(e, "walk", undefined, 1)
    } else {
      wander(w, e, dt, 2)
      show(e, "walk")
      if (e.timer <= 0 && playerInFront(w, e, 6, 1.5)) {
        const r = react(e, 0.6)
        const x1 = front(e) + e.facing * 3.4
        warn(w, e, "zone", { minX: Math.min(front(e), x1), minY: e.y, maxX: Math.max(front(e), x1), maxY: e.y + e.h }, r)
        go(e, "windup", "windup", r)
      }
    }
  },

  // Paws the ground, then charges faster than the hero can run.
  ramhorn(w, e, dt) {
    if (e.state === "windup") {
      hold(w, e, dt)
      if (e.timer <= 0) go(e, "charge")
    } else if (e.state === "charge") {
      e.vx = e.facing * 12
      const c = physics(w, e, dt)
      e.runLeft -= 12 * dt
      if (c.wallLeft || c.wallRight) {
        emit(w, "shake", 0.3, 0)
        go(e, "stunned", undefined, 1.2)
      } else if (e.runLeft <= 0 || !groundAhead(w, e)) go(e, "skid", undefined, 0.5)
    } else if (e.state === "stunned" || e.state === "skid") {
      hold(w, e, dt)
      if (e.timer <= 0) go(e, "graze", undefined, 1.5)
    } else {
      wander(w, e, dt, 1.2)
      show(e, "graze")
      const d = toPlayer(w, e)
      const box = playerBox(w.player)
      if (e.timer <= 0 && w.player.alive && Math.abs(d.x) < 12 && Math.abs(w.player.y - e.y) < 1.2 && lineOfSight(e.x, e.y + e.h / 2, centerX(box), centerY(box), w.map)) {
        facePlayer(w, e)
        e.runLeft = runLength(w, front(e), e.y, e.facing, 14)
        if (e.runLeft <= 1.5) {
          e.timer = 0.6
          return
        }
        const r = react(e, 0.7)
        const x1 = front(e) + e.facing * e.runLeft
        warn(w, e, "zone", { minX: Math.min(front(e), x1), minY: e.y, maxX: Math.max(front(e), x1), maxY: e.y + e.h }, r)
        go(e, "windup", "windup", r)
      }
    }
  },

  thistle_matron: matronThink,
  shalebreaker: shaleThink,
}

// ----- The bosses: each runs a fixed, learnable cycle and ends it in a
// window when it can be hurt. Stars do 1, stomps 2, inside a window. -----

function beginBoss(w: World, e: Foe): void {
  const a = e.arena ?? arenaOf(w, e.homeX, e.homeY)
  e.arena = a
  if (e.kind === "thistle_matron") {
    e.side = e.homeX > arenaMid(a) ? 1 : -1
    e.x = matronSpot(e, e.side)
    e.y = a.ground
    e.facing = -e.side
    e.volleys = 0
  } else {
    e.flag = false
    e.leapNext = false
  }
  go(e, "intro", "idle", 1.6)
}

// A column-shaped warning for something falling from the ceiling at x.
function warnColumn(w: World, e: Foe, x: number, duration: number): void {
  const a = e.arena
  if (a === null) return
  warn(w, e, "zone", rect(x - 0.5, a.ground, 1, a.top - a.ground), duration, TINT.fall)
}

// Rocks shaken loose from the ceiling, each marked first.
function dropRocks(w: World, e: Foe, xs: readonly number[], lead: number): void {
  for (const x of xs) {
    warnColumn(w, e, x, lead + 0.8)
    later(e, lead, "rock", { x })
  }
}

// n x positions inside [low, high], at least `gap` apart.
function spread(e: Foe, n: number, low: number, high: number, gap: number): number[] {
  const xs: number[] = []
  for (let tries = 0; xs.length < n && tries < 200; tries++) {
    const x = between(e.rng, low, Math.max(low + 0.1, high))
    if (xs.every(other => Math.abs(other - x) >= gap)) xs.push(x)
  }
  return xs
}

// A rooted giant flower. Lobs seed pods at marked spots, sends roots along
// the floor from phase 2, then wilts and can be hurt, then burrows to the
// arena's other end.
const matronSpot = (e: Foe, side: number) => {
  const a = e.arena
  if (a === null) return e.x
  return side > 0 ? a.right - 2.5 : a.left + 2.5
}

function matronThink(w: World, e: Foe, dt: number): void {
  hold(w, e, dt)
  const wilt = () => {
    e.exposed = true
    go(e, "wilt", undefined, [3.4, 3, 2.6][Math.min(e.phase, 2)] ?? 2.6)
  }
  const startSeeds = () => {
    const a = e.arena
    if (a === null) return
    const n = [3, 4, 5][Math.min(e.phase, 2)] ?? 5
    const px = w.player.x + between(e.rng, -1, 1)
    const r = react(e, 0.8)
    e.targets = []
    for (let i = 0; i < n; i++) {
      const x = clampArena(a, px + (i - (n - 1) / 2) * 3.2, 1.5)
      e.targets.push({ x, y: groundY(w, x, w.player.y + 0.5) })
    }
    for (const t of e.targets) {
      mark(w, e, t.x, t.y, r + 1.1, 1.3)
      if (e.phase >= 1 && t.y <= a.ground + 0.01) warn(w, e, "zone", rect(t.x - 3.3, t.y, 6.6, 0.5), r + 2, TINT.low)
    }
    go(e, "windup-seeds", undefined, r)
  }
  const throwSeeds = () => {
    const a = e.arena
    const fx = e.x
    const fy = e.y + e.h - 0.3
    for (const t of e.targets) {
      const v = lob(fx, fy, t.x, t.y, 1.1, 24)
      fire(w, e, "seed", fx, fy, v.x, v.y, 0.6, { gravity: 24, life: 1.12, destructible: true, tint: 0xd04f9a })
      if (e.phase >= 1 && a !== null && t.y <= a.ground + 0.01) later(e, 1.1, "sparks", { x: t.x, y: t.y })
    }
    e.volleys += 1
    go(e, "attack", undefined, 1)
  }
  // Roots burst column by column away from her; from phase 3 a second wave comes back.
  const startRoots = () => {
    const a = e.arena
    if (a === null) return
    const r = react(e, 0.8)
    const dir = -e.side
    const start = e.side > 0 ? e.x - e.w / 2 : e.x + e.w / 2
    const far = e.side > 0 ? a.left : a.right
    const cols = Math.max(1, Math.ceil(Math.abs(far - start) / 1.5))
    const waves: [number, boolean][] = [[0, true]]
    if (e.phase >= 2) waves.push([cols * 0.12 + 1, false])
    let end = 0
    for (const [delay, outward] of waves) {
      for (let i = 0; i < cols; i++) {
        const k = outward ? i : cols - 1 - i
        const x0 = dir > 0 ? start + k * 1.5 : start - (k + 1) * 1.5
        const t = delay + i * 0.12
        later(e, t, "warn", { x: x0, y: a.ground, x1: x0 + 1.5, y1: a.ground + 2.4, d: r })
        later(e, t + r, "root", { x: x0 })
        end = Math.max(end, t + r + 0.45)
      }
    }
    e.count = Math.floor((end - r) * 100)
    go(e, "windup-roots", undefined, r)
  }
  switch (e.state) {
    case "intro":
    case "roar":
      if (e.timer <= 0) {
        e.volleys = 0
        startSeeds()
      }
      break
    case "windup-seeds":
      if (e.timer <= 0) throwSeeds()
      break
    case "attack":
      if (e.timer <= 0) {
        if (e.volleys < 2) startSeeds()
        else if (e.phase >= 1) startRoots()
        else wilt()
      }
      break
    case "windup-roots":
      if (e.timer <= 0) go(e, "rooting", undefined, e.count === 0 ? 0.1 : e.count / 100)
      break
    case "rooting":
      if (e.timer <= 0) wilt()
      break
    case "wilt":
      if (e.timer <= 0) {
        e.exposed = false
        e.harmful = false
        e.hidden = true
        go(e, "burrow", undefined, 0.6)
      }
      break
    case "burrow":
      if (e.timer <= 0) {
        e.side = -e.side
        e.x = matronSpot(e, e.side)
        e.facing = -e.side
        const r = react(e, 0.85)
        warn(w, e, "zone", inset(foeBox(e), -0.2), r)
        go(e, "underground", undefined, r)
      }
      break
    case "underground":
      if (e.timer <= 0) {
        e.hidden = false
        e.harmful = true
        emit(w, "shake", 0.3, 0)
        go(e, "emerge", undefined, 0.6)
      }
      break
    case "emerge":
      if (e.timer <= 0) {
        e.volleys = 0
        startSeeds()
      }
      break
    default:
      break
  }
}

// A beast of stone: charges wall to wall and is stunned when it hits, shaking
// rocks loose; from phase 2 it leaps at the hero too, and in phase 3 it turns
// and charges again before the stun.
function shaleThink(w: World, e: Foe, dt: number): void {
  const a = e.arena
  if (a === null) return
  const startPaw = (quick: boolean) => {
    if (!quick) facePlayer(w, e)
    const len = runLength(w, front(e), e.y, e.facing, 40, false)
    const r = quick ? react(e, 0.65) : react(e, 0.95)
    const x1 = front(e) + e.facing * len
    warn(w, e, "zone", { minX: Math.min(front(e), x1), minY: a.ground, maxX: Math.max(front(e), x1), maxY: a.ground + 2.4 }, r)
    go(e, "windup-charge", undefined, r)
  }
  const startLeap = () => {
    e.tx = clampArena(a, w.player.x, e.w / 2 + 0.5)
    e.facing = e.tx >= e.x ? 1 : -1
    const r = react(e, 0.85)
    warn(w, e, "zone", rect(e.tx - 1.6, a.ground, 3.2, 2.4), r + 0.9)
    warn(w, e, "zone", rect(a.left, a.ground, a.right - a.left, 0.7), r + 1.5, TINT.low)
    go(e, "windup-leap", undefined, r)
  }
  const nextAttack = () => {
    if (e.phase >= 1 && e.leapNext) {
      e.leapNext = false
      startLeap()
    } else {
      e.leapNext = true
      startPaw(false)
    }
  }
  const impact = () => {
    emit(w, "shake", 0.6, 0)
    const n = e.phase === 0 ? 3 : 5
    const nearLeft = e.x < arenaMid(a)
    const low = nearLeft ? a.left + 1 : a.right - 13
    const high = nearLeft ? a.left + 13 : a.right - 1
    dropRocks(w, e, spread(e, n, low, high, 2.2), react(e, 0.8))
    if (e.phase >= 2 && !e.flag) {
      e.flag = true
      go(e, "turn", undefined, 0.35)
    } else {
      e.flag = false
      e.exposed = true
      go(e, "stunned", undefined, [2.8, 2.4, 2][Math.min(e.phase, 2)] ?? 2)
    }
  }
  switch (e.state) {
    case "intro":
    case "roar":
      hold(w, e, dt)
      if (e.timer <= 0) nextAttack()
      break
    case "windup-charge":
      hold(w, e, dt)
      if (e.timer <= 0) go(e, "charge")
      break
    case "charge": {
      e.vx = e.facing * 14
      const c = physics(w, e, dt)
      if (c.wallLeft || c.wallRight || e.x < a.left + e.w / 2 + 0.05 || e.x > a.right - e.w / 2 - 0.05) {
        e.x = clampArena(a, e.x, e.w / 2)
        impact()
      }
      break
    }
    case "turn":
      hold(w, e, dt)
      if (e.timer <= 0) {
        e.facing = -e.facing
        startPaw(true)
      }
      break
    case "stunned":
      hold(w, e, dt)
      if (e.timer <= 0) {
        e.exposed = false
        nextAttack()
      }
      break
    case "windup-leap":
      hold(w, e, dt)
      if (e.timer <= 0) {
        const v = lob(e.x, e.y, e.tx, a.ground, 0.9, T.gravity)
        e.vx = v.x
        e.vy = v.y
        go(e, "leap")
      }
      break
    case "leap":
      e.vy -= T.gravity * dt
      e.x += e.vx * dt
      e.y += e.vy * dt
      e.x = clampArena(a, e.x, e.w / 2 + 0.1)
      if (e.y <= a.ground && e.vy < 0) {
        e.y = a.ground
        e.vx = 0
        e.vy = 0
        emit(w, "shake", 0.5, 0)
        for (const s of [-1, 1]) fire(w, e, "shockwave", s < 0 ? e.x - e.w / 2 - 0.45 : e.x + e.w / 2 + 0.45, a.ground + 0.35, s * 8, 0, 0.8, { h: 0.7, life: 2.2, tint: 0xd9c7a7 })
        go(e, "recover", undefined, 0.7)
      }
      break
    case "recover":
      hold(w, e, dt)
      if (e.timer <= 0) startPaw(false)
      break
    default:
      hold(w, e, dt)
  }
}

// ---------- Levels (LedgeCore Level.swift) ----------

// A level is a run of chunks (gaps, slide tunnels, ledges, chasms that need
// the double jump or the canopy, springs, crumbling bridges, enemy stretches),
// with rest spots for someone to talk to, checkpoints, and a boss arena at the
// end when there is a boss. Every chunk is sized from the tuning, so it can
// always be crossed.
export type Plan = { title: string; seed: number; difficulty: number; length: number; bossKind: string | null; npcs: Npc[] }

export const LEVEL_HEIGHT = 24

export function generateLevel(plan: Plan, biome: string): Level {
  const r: Rng = { seed: plan.seed | 0 }
  const d = clamp(plan.difficulty, 1, 10)
  const arenaRoom = plan.bossKind === null ? 60 : 110
  const mw = Math.max(80, plan.length) + arenaRoom + 16
  const mh = LEVEL_HEIGHT
  const cells = new Array<string>(mw * mh).fill(EMPTY)
  const set = (x: number, y: number, ch: string) => {
    if (x >= 0 && x < mw && y >= 0 && y < mh) cells[y * mw + x] = ch
  }
  let x = 0
  // The ground's height: the hero stands at y = g.
  let g = 5
  const enemies: Level["enemies"] = []
  const pickups: Level["pickups"] = []
  const checkpoints: Level["checkpoints"] = []
  const npcs: Npc[] = []
  let lastCheckpoint = 0
  const kinds = pool(d, biome)

  const ground = (len: number, height?: number) => {
    const top = height ?? g
    for (let i = 0; i < len; i++) for (let y = 0; y < top; y++) set(x + i, y, ROCK)
    g = top
    x += len
  }
  const pit = (len: number, spikes: boolean) => {
    for (let i = 0; i < len; i++) {
      if (spikes) {
        set(x + i, 0, ROCK)
        set(x + i, 1, SPIKE)
      }
    }
    x += len
  }
  const coinLine = (x0: number, count: number, y: number) => {
    for (let i = 0; i < count; i++) pickups.push({ kind: "coin", x: x0 + i + 0.5, y })
  }
  // Coins along a jump's arc from (x0, y0).
  const coinArc = (x0: number, y0: number, width: number, peak: number) => {
    const n = Math.max(3, Math.floor(width / 1.5))
    for (let i = 0; i <= n; i++) {
      const t = i / n
      pickups.push({ kind: "coin", x: x0 + width * t, y: y0 + 0.6 + peak * 4 * t * (1 - t) })
    }
  }
  const enemy = (ex: number, flyingOK = true) => {
    const fit = kinds.filter(each => flyingOK || !each.flying)
    if (fit.length === 0) return
    const k = pick(r, fit)
    enemies.push({ kind: k.id, x: ex + 0.5, y: k.flying ? g + intIn(r, 3, 5) : g })
  }
  const checkpointIfDue = () => {
    if (x - lastCheckpoint < 55) return
    ground(2)
    checkpoints.push({ x: x - 1, y: g })
    lastCheckpoint = x
  }

  const flat = () => {
    const len = intIn(r, 6, 12)
    const x0 = x
    ground(len)
    if (chance(r, 0.6)) coinLine(x0 + 1, Math.min(5, len - 2), g + 0.6)
    if (chance(r, 0.25 + d * 0.05)) enemy(x0 + Math.floor(len / 2))
  }
  const gap = () => {
    const width = intIn(r, 2, Math.min(6, 2 + Math.floor(d / 2)))
    ground(2)
    const x0 = x
    pit(width, chance(r, 0.5))
    coinArc(x0 - 0.5, g, width + 1, 2.5)
    ground(3)
  }
  const step = () => {
    const up = chance(r, g < 9 ? 0.6 : 0.2) && g < 12
    const dh = intIn(r, 1, up ? 3 : 4)
    ground(3)
    g = up ? g + dh : Math.max(3, g - dh)
    ground(intIn(r, 4, 7))
    if (chance(r, 0.4)) pickups.push({ kind: "coin", x: x - 2, y: g + 0.6 })
  }
  const ledges = () => {
    const count = intIn(r, 2, 4)
    ground(2)
    const spikes = chance(r, 0.6)
    let ly = g
    for (let i = 0; i < count; i++) {
      pit(intIn(r, 2, 4), spikes)
      ly = clamp(ly + intIn(r, -1, 2), g, g + 4)
      const width = intIn(r, 3, 5)
      for (let j = 0; j < width; j++) {
        set(x + j, ly - 1, LEDGE)
        if (spikes) {
          set(x + j, 0, ROCK)
          set(x + j, 1, SPIKE)
        }
      }
      coinLine(x + 1, width - 2, ly + 0.6)
      if (i === count - 1 && chance(r, 0.3)) pickups.push({ kind: "ammo", x: x + 1.5, y: ly + 0.6 })
      x += width
    }
    pit(intIn(r, 2, 3), spikes)
    ground(3)
  }
  // A low ceiling passed only by sliding (z).
  const tunnel = () => {
    ground(3)
    const len = intIn(r, 4, 6 + Math.floor(d / 2))
    const x0 = x
    ground(len)
    for (let i = 0; i < len; i++) for (let y = g + 1; y <= Math.min(mh - 1, g + 4); y++) set(x0 + i, y, ROCK)
    coinLine(x0, len, g + 0.5)
    if (chance(r, 0.25)) pickups.push({ kind: "gem", x: x0 + Math.floor(len / 2) + 0.5, y: g + 0.5 })
    ground(3)
    if (d >= 4 && chance(r, 0.5)) enemy(x - 1, false)
  }
  // Wider than one jump: the double jump, and the canopy when it is wide and drops.
  const chasm = () => {
    ground(3)
    const width = intIn(r, 7, Math.min(14, 8 + Math.floor(d / 2)))
    const x0 = x
    const drop = width >= 11 ? intIn(r, 2, 4) : 0
    pit(width, true)
    if (width <= 8 && d <= 3) {
      // A resting ledge in the middle for early levels.
      const mid = x - Math.floor(width / 2) - 1
      for (let j = 0; j < 2; j++) set(mid + j, g - 1, LEDGE)
    }
    coinArc(x0, g, width, 4.5)
    g = Math.max(3, g - drop)
    ground(4)
    if (drop > 0) pickups.push({ kind: "coin", x: x - 2, y: g + 0.6 })
  }
  const spring = () => {
    ground(3)
    set(x - 2, g - 1, SPRING)
    const wall = intIn(r, 4, 6)
    const x0 = x
    ground(intIn(r, 5, 8), Math.min(16, g + wall))
    coinLine(x0 - 2, 1, g + 1.5)
    if (chance(r, 0.35)) pickups.push({ kind: "gem", x: x0 + 1.5, y: g + 0.6 })
    if (chance(r, 0.5) && x - x0 >= 7) enemy(x - 1, false)
  }
  const crumbleBridge = () => {
    ground(3)
    const width = intIn(r, 4, 7)
    for (let j = 0; j < width; j++) {
      set(x + j, g - 1, CRUMBLE)
      set(x + j, 0, ROCK)
      set(x + j, 1, SPIKE)
    }
    coinLine(x, width, g + 0.6)
    x += width
    ground(3)
  }
  const enemyRun = () => {
    const len = intIn(r, 10, 16)
    const x0 = x
    ground(len)
    const n = 1 + Math.min(2, Math.floor(d / 3))
    for (let i = 0; i < n; i++) enemy(x0 + 3 + Math.floor((i * (len - 4)) / Math.max(1, n)))
    if (chance(r, 0.5)) for (let j = 0; j < 3; j++) set(x0 + Math.floor(len / 2) - 1 + j, g + 2, LEDGE)
  }
  const rest = (npc: Npc) => {
    const x0 = x
    ground(10)
    npcs.push({ ...npc, x: x0 + 6.5, y: g })
    if (x - lastCheckpoint > 25) {
      checkpoints.push({ x: x0 + 2.5, y: g })
      lastCheckpoint = x0
    }
  }

  g = intIn(r, 4, 6)
  ground(12)
  const startX = 3.5
  const startY = g
  const restAt = plan.npcs.map((_, i) => 12 + Math.floor(((plan.length - 24) * (i + 1)) / (plan.npcs.length + 1)))
  let nextNpc = 0
  const weights: [number, number][] = [
    [2, 0],
    [2, 1],
    [1.5, 2],
    [1.5, 3],
    [Math.min(d, 6) * 0.3, 4],
    [0.6 + d * 0.12, 5],
    [1, 6],
    [d * 0.12, 7],
    [1 + d * 0.1, 8],
  ]
  const fifth = weights[5]
  if (d <= 1 && fifth !== undefined) fifth[0] = 0.3
  const weighted = () => {
    const total = weights.reduce((sum, [weight]) => sum + weight, 0)
    let left = random(r) * total
    for (const [weight, value] of weights) {
      left -= weight
      if (left <= 0) return value
    }
    return 8
  }
  let last = -1
  while (x < plan.length) {
    const npc = plan.npcs[nextNpc]
    if (npc !== undefined && x >= (restAt[nextNpc] ?? 0)) {
      rest(npc)
      nextNpc++
      continue
    }
    checkpointIfDue()
    let choice = weighted()
    if (choice === last) choice = weighted()
    last = choice
    ;[flat, gap, step, ledges, tunnel, chasm, spring, crumbleBridge, enemyRun][choice]?.()
  }
  for (; nextNpc < plan.npcs.length; nextNpc++) {
    const npc = plan.npcs[nextNpc]
    if (npc !== undefined) rest(npc)
  }

  let arena: Rect | null = null
  let gateColumns: number[] = []
  let gateRows: [number, number] = [0, 0]
  let bossX = 0
  let bossY = 0
  if (plan.bossKind !== null) {
    ground(4)
    checkpoints.push({ x: x - 2, y: g })
    ground(3)
    const arenaX = x
    const arenaW = 34
    g = Math.max(g, 4)
    ground(arenaW)
    // Walls with doorways that become gates once the fight starts.
    const wallTop = Math.min(mh - 1, g + 10)
    for (let y = g + 3; y <= wallTop; y++) {
      set(arenaX, y, ROCK)
      set(arenaX + arenaW - 1, y, ROCK)
    }
    for (let i = 0; i < arenaW; i++) set(arenaX + i, wallTop, ROCK)
    for (let j = 0; j < 6; j++) {
      set(arenaX + 5 + j, g + 4, LEDGE)
      set(arenaX + arenaW - 11 + j, g + 4, LEDGE)
      set(arenaX + Math.floor(arenaW / 2) - 3 + j, g + 7, LEDGE)
    }
    arena = rect(arenaX + 1, g, arenaW - 2, wallTop - g)
    gateColumns = [arenaX, arenaX + arenaW - 1]
    gateRows = [g, g + 2]
    bossX = arenaX + arenaW - 8
    bossY = g
    ground(6)
  } else ground(8)
  const exit = rect(x - 3, g, 1.2, 2)
  if (x < mw) ground(mw - x)
  return { title: plan.title, biome, difficulty: d, map: { w: mw, h: mh, t: cells.join("") }, startX, startY, exit, checkpoints, enemies, pickups, npcs, arena, gateColumns, gateRows, bossKind: plan.bossKind, bossX, bossY, seed: plan.seed }
}

// A flat walled room for one boss (Level.swift's arena), for tests.
export function arenaLevel(kind: string, width = 40): Level {
  const mh = LEVEL_HEIGHT
  const cells = new Array<string>(width * mh).fill(EMPTY)
  const set = (x: number, y: number, ch: string) => {
    cells[y * width + x] = ch
  }
  for (let x = 0; x < width; x++) for (let y = 0; y <= 2; y++) set(x, y, ROCK)
  for (let y = 0; y < mh; y++) {
    set(0, y, ROCK)
    set(width - 1, y, ROCK)
  }
  for (let x = 6; x <= 11; x++) set(x, 7, LEDGE)
  for (let x = width - 12; x <= width - 7; x++) set(x, 7, LEDGE)
  for (let x = Math.floor(width / 2) - 3; x <= Math.floor(width / 2) + 2; x++) set(x, 11, LEDGE)
  return { title: `Arena: ${kind}`, biome: "meadow", difficulty: 6, map: { w: width, h: mh, t: cells.join("") }, startX: 4, startY: 3, exit: rect(width - 3, 3, 1, 2), checkpoints: [], enemies: [], pickups: [], npcs: [], arena: rect(1, 3, width - 2, mh - 4), gateColumns: [], gateRows: [0, 0], bossKind: kind, bossX: width * 0.7, bossY: 3, seed: 7 }
}

// ---------- The road (LedgeStory, cut down) ----------

// The Swift game's director builds a myth, six chapters, recurring characters
// with arcs and cutscenes. Here a road is two chapters, the meadow and the
// cliffs, three levels each with a boss at the end, names from LedgeStory's
// biome table, one person at a rest spot in most levels, and a line or two
// between chapters.
type BiomeInfo = { features: readonly string[]; adjectives: readonly string[]; lair: string; palette: readonly number[] }
const BIOMES: Record<string, BiomeInfo> = {
  meadow: { features: ["Fold", "Downs", "Lea", "Common", "Hedgerow", "Pasture"], adjectives: ["Low", "Long", "Clover", "Thistle", "Windy", "Green"], lair: "Barrow", palette: [0x6a994e, 0xa7c957, 0xbc6c25] },
  cliffs: { features: ["Face", "Ledges", "Crag", "Chimney", "Overhang", "Saddle"], adjectives: ["Sheer", "Gull", "White", "Windward", "High", "Split"], lair: "Eyrie", palette: [0x457b9d, 0xe5e5e5, 0xa8dadc] },
}
const HOMES = ["Lowfold", "Merrow Green", "Wending", "Ashby", "Hob's End", "Tallow Lea"]
const SEATS = ["the High Ledge", "Gullcrown", "the White Saddle", "Cairnwatch"]
const KEYSTONES = ["lantern", "bell", "beacon"]
const FIRST = ["Wren", "Odile", "Bram", "Tamsin", "Hollis", "Maud", "Ivo", "Perrin", "Senna", "Corin", "Elva", "Rook"]
const ROOTS = ["Ash", "Thorn", "Cold", "Mill", "Lark", "Wether", "Bram", "Gorse"]
const TIPS = [
  "Low rock ahead. Z, and keep your head down: a slide goes where walking can't.",
  "Two taps of up and you're over most gaps. Hold the second, and the canopy opens.",
  "Stars come back if you wait. X throws one.",
  "Spines on the beetles here. Jump them or shoot them; never land on them.",
  "Pass a flag and the road remembers you.",
  "Down drops you through a ledge, and down in the air drops you fast.",
  "Run into a crawler's face on purpose and it goes over. Drift into it and you do.",
  "A spring under your feet goes higher than any jump.",
]

export type Chapter = { title: string; biome: string; summary: string; outro: string; boss: string; levels: Plan[] }
export type Road = { home: string; seat: string; keystone: string; premise: string; chapters: Chapter[]; ending: string }

export function roadOf(seed: number, lap = 0): Road {
  const r: Rng = { seed: mix(seed, 0xd1ec7, lap) }
  const home = pick(r, HOMES)
  const seat = pick(r, SEATS)
  const keystone = pick(r, KEYSTONES)
  const names = [...FIRST]
  const nameOf = () => {
    const i = intIn(r, 0, names.length - 1)
    const name = names[i] ?? "Wren"
    names.splice(i, 1)
    return name
  }
  const guide = nameOf()
  const setups: [string, string][] = [
    ["meadow", "thistle_matron"],
    ["cliffs", "shalebreaker"],
  ]
  const chapters: Chapter[] = setups.map(([biome, boss], c) => {
    const info = BIOMES[biome] ?? (BIOMES.meadow as BiomeInfo)
    const bossName = kindOf(boss).name
    const levels: Plan[] = []
    const used = new Set<string>()
    for (let l = 0; l < 3; l++) {
      const isBoss = l === 2
      let title = ""
      for (let tries = 0; tries < 20 && (title === "" || used.has(title)); tries++) {
        if (isBoss) title = `${bossName}${bossName.endsWith("s") ? "'" : "'s"} ${info.lair}`
        else if (chance(r, 0.5)) title = `${pick(r, ROOTS)}${pick(r, ["ley", "ford", "wick", "by"])} ${pick(r, info.features)}`
        else title = `The ${pick(r, info.adjectives)} ${pick(r, info.features)}`
      }
      used.add(title)
      const npcs: Npc[] = []
      const cloth = pick(r, info.palette)
      if (c === 0 && l === 0) npcs.push({ name: guide, role: "guide", line: `The ${keystone} on ${seat} went dark. Take this ward: it takes one hit for you. And come home after.`, gift: "shield", cloth: 0x3c6e71, accent: 0xf2c14e, hat: "scarf", x: 0, y: 0, talked: false })
      else if (!isBoss && chance(r, 0.65)) npcs.push({ name: nameOf(), role: "wanderer", line: pick(r, TIPS), gift: chance(r, 0.5) ? "coins" : "none", cloth, accent: pick(r, [0xf2c14e, 0xb7e4c7, 0xff9e00]), hat: pick(r, ["hood", "brim", "none"] as const), x: 0, y: 0, talked: false })
      const t = (c * 3 + l) / 5
      const length = isBoss ? clamp(Math.floor(150 + 50 * t) + intIn(r, -10, 10), 140, 220) : clamp(Math.floor(160 + 80 * t) + intIn(r, -15, 15), 140, 260)
      levels.push({ title, seed: mix(seed, lap, c, l), difficulty: Math.min(10, [1, 2, 3, 3, 4, 5][c * 3 + l] ?? 5) + lap * 2, length, bossKind: isBoss ? boss : null, npcs })
    }
    const title = c === 0 ? pick(r, [`Leaving ${home}`, `Out of ${home}`]) : pick(r, [`Up to ${capitalize(seat)}`, `The Road to ${capitalize(seat)}`])
    const summary = c === 0 ? `Leave ${home} and start the climb. ${bossName} waits at the end.` : `The road starts to cost something. ${capitalize(seat)} is close now, and ${bossName} is in the way.`
    const outro = c === 0 ? `${bossName} sinks back into the ground. The road goes on, up toward ${seat}.` : `${bossName} lies still on the rock. Above it the ${keystone} waits, cold.`
    return { title, biome, summary, outro, boss: bossName, levels }
  })
  const premise = `The ${keystone} on ${seat} has gone out. Somebody from ${home} has to climb up and light it.`
  const ending = `The ${keystone} burns again on ${seat}, and down in ${home} somebody sees it and laughs.`
  return { home, seat, keystone, premise, chapters, ending }
}
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

// What each boss says when the gates close.
const BOSS_LINES: Record<string, string> = {
  thistle_matron: "Nothing grows past my barrow, climber.",
  shalebreaker: "It lowers its horns and scrapes the rock.",
}

// ---------- The shop (LedgeCore Economy.swift) ----------

// Two currencies: coins (common, dropped by enemies) and gems (rare: hidden
// in tunnels and atop springs, dropped by bosses).
export type Item = { id: string; name: string; blurb: string; currency: "coins" | "gems"; prices: readonly number[] }
export const SHOP: readonly Item[] = [
  { id: "pouch", name: "Star pouch", blurb: "Carry one more throwing star.", currency: "coins", prices: [40, 90, 180] },
  { id: "hands", name: "Quick hands", blurb: "Stars come back faster.", currency: "coins", prices: [60, 140] },
  { id: "canopy", name: "Silk canopy", blurb: "The canopy falls slower and steers better.", currency: "coins", prices: [80, 160] },
  { id: "glide", name: "Oiled boots", blurb: "Slides go further.", currency: "coins", prices: [50, 120] },
  { id: "lodestone", name: "Lodestone", blurb: "Coins and gems drift toward you.", currency: "coins", prices: [70, 150] },
  { id: "sprint", name: "Wind sash", blurb: "Run a little faster.", currency: "coins", prices: [120] },
  { id: "wings", name: "Second wind", blurb: "A third jump in the air.", currency: "gems", prices: [4] },
  { id: "ward", name: "Ward charm", blurb: "Start every level with a shield that takes one hit.", currency: "gems", prices: [2, 5] },
  { id: "pierce", name: "Keen stars", blurb: "Stars pass through one enemy.", currency: "gems", prices: [3] },
]

function applyItem(s: Stats, id: string, level: number): void {
  const at = (list: readonly number[]) => list[Math.min(level, list.length - 1)] ?? 0
  if (id === "pouch") s.maxAmmo = 3 + level
  if (id === "hands") s.ammoRegen = at([3, 2.2, 1.5])
  if (id === "canopy") {
    s.parachuteFall = at([3.6, 2.6, 1.8])
    s.parachuteDrift = at([7, 8.5, 10])
    s.glideTime = at([2, 3.2, 4.5])
  }
  if (id === "glide") s.slideDuration = at([0.45, 0.6, 0.8])
  if (id === "lodestone") s.magnetRadius = at([0, 2.5, 4.5])
  if (id === "sprint") s.runSpeed = level > 0 ? 10.5 : 9.5
  if (id === "wings") s.airJumps = 1 + level
  if (id === "ward") s.shields = level
  if (id === "pierce") s.pierce = level
}

export function statsOf(upgrades: Readonly<Record<string, number>>): Stats {
  const s = baseStats()
  for (const item of SHOP) {
    const level = upgrades[item.id] ?? 0
    if (level > 0) applyItem(s, item.id, level)
  }
  return s
}

export type Wallet = { coins: number; gems: number }

// The price of an item's next level, or none when it is bought out.
export function priceOf(item: Item, upgrades: Readonly<Record<string, number>>): number | undefined {
  return item.prices[upgrades[item.id] ?? 0]
}

export function buy(wallet: Wallet, upgrades: Record<string, number>, id: string): boolean {
  const item = SHOP.find(each => each.id === id)
  if (item === undefined) return false
  const price = priceOf(item, upgrades)
  if (price === undefined || wallet[item.currency] < price) return false
  wallet[item.currency] -= price
  upgrades[id] = (upgrades[id] ?? 0) + 1
  return true
}

// ---------- Held keys (ledge.py's Keys) ----------

// A terminal sends a key-down, then the keyboard's auto-repeat, and no key-up.
// A direction counts as held until its repeats stop, and the repeat delay and
// rate are learned as the person plays. A press of ↑, z or x stops the arrow's
// repeat, so a running jump carries its direction on its own until it lands.
export const WALK_SCALE = 0.55

export type Keys = {
  delay: number
  rate: number
  dir: number
  until: number
  confirmed: boolean
  lastDir: number
  lastTime: number
  repeats: number
  sticky: number
  stickyScale: number
  stickyAir: boolean
  stickySince: number
  // ↑'s own: when it was last pressed, its repeats, and until when it holds.
  upLast: number
  upRepeats: number
  upUntil: number
  upConfirmed: boolean
  upWas: boolean
}

export const newKeys = (): Keys => ({ delay: 0.4, rate: 0.09, dir: 0, until: 0, confirmed: false, lastDir: 0, lastTime: -9, repeats: 0, sticky: 0, stickyScale: 1, stickyAir: false, stickySince: 0, upLast: -9, upRepeats: 0, upUntil: 0, upConfirmed: false, upWas: false })

export function pressDir(k: Keys, d: number, now: number): void {
  const gap = now - k.lastTime
  if (d === k.lastDir && gap < k.delay + 0.15) {
    // A repeat (or a fast re-tap): the key is held. Learn the timing as it goes.
    if (k.repeats === 0 && gap > 0.12 && gap < 0.9) k.delay = 0.5 * k.delay + 0.5 * gap
    else if (k.repeats > 0 && gap > 0.01 && gap < 0.2) k.rate = 0.6 * k.rate + 0.4 * gap
    k.repeats += 1
    k.confirmed = true
    k.until = now + k.rate * 1.4 + 0.03
  } else {
    k.repeats = 0
    k.confirmed = false
    k.until = now + k.delay + 0.06
  }
  k.dir = d
  k.lastDir = d
  k.lastTime = now
  if (k.sticky !== 0 && k.sticky !== d) k.sticky = 0
}

export function stopDir(k: Keys): void {
  k.dir = 0
  k.lastDir = 0
  k.sticky = 0
  k.until = 0
}

// Another key stopped the arrow's repeat: carry the arrow through the move.
export function interrupt(k: Keys, now: number): void {
  if (k.sticky !== 0) return
  if (k.dir !== 0 && now < k.until) {
    k.sticky = k.dir
    k.stickyScale = k.confirmed ? 1 : WALK_SCALE
    k.stickyAir = false
    k.stickySince = now
  }
}

export function readDir(k: Keys, now: number, grounded: boolean): [number, number] {
  if (k.sticky !== 0) {
    if (!grounded) k.stickyAir = true
    else if (k.stickyAir || now - k.stickySince > 0.4) {
      k.dir = k.sticky
      k.confirmed = k.stickyScale === 1
      k.until = now + 0.18
      k.lastDir = k.sticky
      k.lastTime = -9
      k.sticky = 0
    }
    if (k.sticky !== 0) return [k.sticky, k.stickyScale]
  }
  if (k.dir !== 0 && now < k.until) return [k.dir, k.confirmed ? 1 : WALK_SCALE]
  return [0, 1]
}

// ↑ pressed: true for a fresh press (a jump), false for a repeat (a hold).
// A repeat comes about the learned delay after the press, then at the rate;
// anything sooner or later is a new tap, so a quick double tap stays two jumps.
export function pressUp(k: Keys, now: number): boolean {
  const gap = now - k.upLast
  const isFirst = k.upRepeats === 0 && gap >= k.delay * 0.75 && gap <= k.delay + 0.12
  const isMore = k.upRepeats > 0 && gap <= k.rate * 2.5 + 0.03
  k.upLast = now
  if (isFirst || isMore) {
    if (isFirst && gap > 0.12 && gap < 0.9) k.delay = 0.5 * k.delay + 0.5 * gap
    else if (isMore && gap > 0.01 && gap < 0.2) k.rate = 0.6 * k.rate + 0.4 * gap
    k.upRepeats += 1
    k.upConfirmed = true
    k.upUntil = now + k.rate * 1.4 + 0.03
    return false
  }
  k.upRepeats = 0
  k.upConfirmed = false
  k.upUntil = now + k.delay + 0.06
  return true
}

export const upHeld = (k: Keys, now: number) => now < k.upUntil

// ---------- Can it be finished? (LedgeCheck Solver.swift) ----------

// A best-first search over inputs held for a few frames, through the real
// world step. Enemies are left out (they can be stomped, shot or dodged);
// spikes, pits and the shape of the level are what it tests.
const ACTIONS: readonly (readonly [number, number, boolean])[] = [
  [1, 0, false],
  [-1, 0, false],
  [0, 0, false],
  [1, 1, false],
  [-1, 1, false],
  [0, 1, false],
  [1, 2, false],
  [-1, 2, false],
  [0, 2, false],
  [1, 0, true],
  [-1, 0, true],
]
const HOLD = 6

export function solvable(original: Level, options: { runner?: boolean; view?: number; limit?: number } = {}): { ok: boolean; nodes: number; furthest: number } {
  const level: Level = { ...original, enemies: [], pickups: [], npcs: [], bossKind: null, arena: null }
  const w = newWorld(level, baseStats(), { runner: options.runner ?? false, view: options.view ?? 30 })
  const limit = options.limit ?? 200000
  const goalX = centerX(level.exit)
  const goalY = centerY(level.exit)
  type Node = { priority: number; order: number; player: Player; upHeld: boolean; scroll: number }
  const heap: Node[] = []
  const less = (a: Node, b: Node) => (a.priority === b.priority ? a.order < b.order : a.priority < b.priority)
  const push = (node: Node) => {
    heap.push(node)
    let i = heap.length - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      const a = heap[i] as Node
      const b = heap[parent] as Node
      if (!less(a, b)) break
      heap[i] = b
      heap[parent] = a
      i = parent
    }
  }
  const pop = (): Node | undefined => {
    const top = heap[0]
    const end = heap.pop()
    if (heap.length > 0 && end !== undefined) {
      heap[0] = end
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        const r = l + 1
        let m = i
        if (l < heap.length && less(heap[l] as Node, heap[m] as Node)) m = l
        if (r < heap.length && less(heap[r] as Node, heap[m] as Node)) m = r
        if (m === i) break
        const swap = heap[i] as Node
        heap[i] = heap[m] as Node
        heap[m] = swap
        i = m
      }
    }
    return top
  }
  const seen = new Set<string>()
  let order = 0
  let furthest = 0
  const tiles = w.map.t
  push({ priority: 0, order: 0, player: { ...w.player }, upHeld: false, scroll: w.scrollX })
  for (let node = pop(); node !== undefined; node = pop()) {
    for (const [dir, up, slide] of ACTIONS) {
      if (up === 2 && !node.upHeld) continue
      w.player = { ...node.player }
      w.scrollX = node.scroll
      w.state = "playing"
      w.stateTime = 0
      w.map.t = tiles
      w.crumbling = {}
      w.fallen = {}
      w.events = []
      let dead = false
      for (let f = 0; f < HOLD; f++) {
        const input: Input = {
          ...NO_INPUT,
          left: dir < 0,
          right: dir > 0,
          up: up !== 0,
          chute: up !== 0,
          pressUp: f === 0 && (up === 1 || (up === 2 && !node.upHeld)),
          releaseUp: f === 0 && up === 0 && node.upHeld,
          pressSlide: f === 0 && slide,
        }
        stepWorld(w, input)
        // The step may have finished the level; its type remembers the reset above.
        if ((w.state as World["state"]) === "complete") return { ok: true, nodes: order, furthest: goalX }
        if (!w.player.alive) {
          dead = true
          break
        }
      }
      w.events = []
      if (dead) continue
      const p = w.player
      furthest = Math.max(furthest, p.x)
      const key = [Math.floor(p.x * 2), Math.floor((p.x - w.scrollX) * 2), Math.floor(p.y * 2), Math.floor(p.vx / 3), Math.floor(p.vy / 4), p.onGround ? 1 : 0, p.airJumpsUsed, p.sliding ? 1 : 0, p.parachute ? 1 : 0, up !== 0 ? 1 : 0].join(",")
      if (seen.has(key)) continue
      seen.add(key)
      order += 1
      if (order > limit) return { ok: false, nodes: order, furthest }
      push({ priority: Math.abs(goalX - p.x) + 0.5 * Math.abs(goalY - p.y), order, player: { ...p }, upHeld: up !== 0, scroll: w.scrollX })
    }
  }
  return { ok: false, nodes: order, furthest }
}

// ---------- The game around the world ----------

type Mode = "title" | "card" | "play" | "shop" | "over" | "won"
type Ink = "gold" | "cream" | "mint" | "dim" | "red"
type Line = { text: string; ink: Ink }

export type State = {
  mode: Mode
  ask: number
  seed: number
  lap: number
  w: number
  h: number
  n: number
  paused: boolean
  runner: boolean
  wallet: Wallet
  upgrades: Record<string, number>
  chapter: number
  level: number
  lives: number
  world: World | null
  keys: Keys
  press: { up: boolean; down: boolean; slide: boolean; throwing: boolean }
  // The game's clock in seconds, what physics owes it, and the wall clock at the last tick.
  now: number
  debt: number
  wall: number
  cam: { x: number; y: number }
  shake: number
  cursor: number
  toast: { text: string; until: number } | null
  card: { lines: Line[]; then: "play" | "shop" | "lap" } | null
  sparks: { x: number; y: number; vx: number; vy: number; until: number; color: number }[]
  clearAt: number
  note: string
}

type Surface = ClientSurface<State>

export function newState(seed: number, ask: number, w: number, h: number): State {
  return {
    mode: "title",
    ask,
    seed,
    lap: 0,
    w,
    h,
    n: 0,
    paused: false,
    runner: true,
    wallet: { coins: 0, gems: 0 },
    upgrades: {},
    chapter: 0,
    level: 0,
    lives: LIVES,
    world: null,
    keys: newKeys(),
    press: { up: false, down: false, slide: false, throwing: false },
    now: 0,
    debt: 0,
    wall: 0,
    cam: { x: 0, y: 0 },
    shake: 0,
    cursor: 0,
    toast: null,
    card: null,
    sparks: [],
    clearAt: 0,
    note: "",
  }
}

// The pane's play area in pixels and tiles: four pixels a tile in a roomy
// pane, three in a small one.
export function geometry(w: number, h: number): { scale: number; vw: number; vh: number; view: number; viewH: number } {
  const scale = w >= 70 && h >= 28 ? 4 : 3
  const vw = w
  const vh = 2 * Math.max(0, h - 2)
  return { scale, vw, vh, view: vw / scale, viewH: vh / scale }
}

const chapterOf = (s: State): Chapter => {
  const road = roadOf(s.seed, s.lap)
  return road.chapters[s.chapter] ?? (road.chapters[0] as Chapter)
}

export function startLevel(s: State): void {
  const chapter = chapterOf(s)
  const plan = chapter.levels[s.level] ?? (chapter.levels[0] as Plan)
  const g = geometry(s.w, s.h)
  const w = newWorld(generateLevel(plan, chapter.biome), statsOf(s.upgrades), { runner: s.runner, view: g.view })
  s.world = w
  s.lives = LIVES
  s.mode = "play"
  s.paused = false
  s.card = null
  // The keyboard's timing carries over; what was held does not.
  s.keys = { ...newKeys(), delay: s.keys.delay, rate: s.keys.rate }
  s.press = { up: false, down: false, slide: false, throwing: false }
  s.debt = 0
  s.sparks = []
  s.cam = { x: w.runner ? w.scrollX : Math.max(0, w.player.x - g.view * 0.35), y: Math.max(0, w.player.y + 0.7 - g.viewH * 0.35) }
  s.toast = { text: `${s.chapter + 1}-${s.level + 1}  ${plan.title}`, until: s.now + 2.5 }
}

function chapterCard(s: State): void {
  const road = roadOf(s.seed, s.lap)
  const chapter = chapterOf(s)
  const lines: Line[] = [{ text: `Chapter ${s.chapter + 1} · ${chapter.title}`, ink: "gold" }, { text: "", ink: "dim" }]
  if (s.chapter === 0) lines.push({ text: road.premise, ink: "cream" }, { text: "", ink: "dim" })
  lines.push({ text: chapter.summary, ink: "cream" })
  s.card = { lines, then: "play" }
  s.mode = "card"
}

function finishLevel(s: State): void {
  const w = s.world
  if (w === null) return
  s.wallet.coins += w.coins
  s.wallet.gems += w.gems
  const chapter = chapterOf(s)
  const wasBoss = s.level === chapter.levels.length - 1
  s.level += 1
  if (wasBoss) {
    s.level = 0
    s.chapter += 1
    const road = roadOf(s.seed, s.lap)
    if (s.chapter >= road.chapters.length) {
      s.card = { lines: [{ text: chapter.outro, ink: "cream" }, { text: "", ink: "dim" }, { text: road.ending, ink: "gold" }, { text: "", ink: "dim" }, { text: "The road goes on, harder.", ink: "dim" }], then: "lap" }
      s.mode = "won"
      return
    }
    s.card = { lines: [{ text: chapter.outro, ink: "cream" }], then: "shop" }
    s.mode = "card"
    return
  }
  enterShop(s)
}

function enterShop(s: State): void {
  s.mode = "shop"
  s.card = null
  s.cursor = Math.min(s.cursor, SHOP.length - 1)
  s.note = "Coins for the common things, gems for the rare ones."
}

function leaveShop(s: State): void {
  if (s.level === 0) chapterCard(s)
  else startLevel(s)
}

function shopBuy(s: State, index: number): boolean {
  const item = SHOP[index]
  if (item === undefined) return false
  s.cursor = index
  const price = priceOf(item, s.upgrades)
  if (price === undefined) s.note = `${item.name} is bought out.`
  else if (buy(s.wallet, s.upgrades, item.id)) s.note = `${item.name}: ${item.blurb}`
  else s.note = `${item.name} costs ${price} ${item.currency}; you have ${s.wallet[item.currency]}.`
  return true
}

// After the cards: on to the shop, the level, or the next lap of the road.
function continueCard(s: State): void {
  const then = s.card?.then ?? "play"
  s.card = null
  if (then === "shop") enterShop(s)
  else if (then === "lap") {
    s.lap += 1
    s.chapter = 0
    s.level = 0
    chapterCard(s)
  } else startLevel(s)
}

function say(s: State, text: string, seconds: number): void {
  s.toast = { text, until: s.now + seconds }
}

function burst(s: State, x: number, y: number, color: number, count: number, speed: number, life: number): void {
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2
    s.sparks.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed * 0.7 + 2, until: s.now + life, color })
  }
}

// What the world did this step, for the lives, the words and the sparks.
function hear(s: State, w: World): void {
  for (const e of w.events) {
    if (e.kind === "coin") burst(s, e.x, e.y, 0xfff6c8, 2, 3, 0.25)
    else if (e.kind === "gem") burst(s, e.x, e.y, 0x8de8ff, 4, 4, 0.35)
    else if (e.kind === "shield") say(s, "A ward: it takes one hit for you.", 2)
    else if (e.kind === "died") {
      s.lives = Math.max(0, s.lives - 1)
      if (s.lives === 0) w.final = true
      burst(s, e.x, e.y, 0xef233c, 10, 8, 0.8)
      say(s, s.lives === 0 ? "Out of lives." : s.lives === 1 ? "One life left." : `${s.lives} lives left.`, 1.6)
    } else if (e.kind === "shieldBroke") {
      burst(s, e.x, e.y + 0.7, 0x7cf2c4, 8, 6, 0.4)
      say(s, "The ward takes the hit.", 1.4)
    } else if (e.kind === "checkpoint") say(s, "Flag: the road remembers you here.", 1.4)
    else if (e.kind === "bossAwake") {
      const kind = e.text ?? ""
      say(s, `${kindOf(kind).name}: ${BOSS_LINES[kind] ?? ""}`, 3)
    } else if (e.kind === "bossDefeated") {
      say(s, `${e.text ?? "The boss"} falls. The way out is open.`, 2.5)
      burst(s, e.x, e.y + 1.5, 0xffd27a, 16, 9, 1)
      // The screen scrolls on from where the fight left the camera.
      if (w.runner) w.scrollX = clamp(s.cam.x, 0, Math.max(0, w.map.w - w.view))
    } else if (e.kind === "killed") burst(s, e.x, e.y, 0xfff7e6, 5, 4, 0.3)
    else if (e.kind === "shake") s.shake = Math.max(s.shake, s.now + e.x * 0.5)
    else if (e.kind === "complete") {
      s.clearAt = s.now
      say(s, "Level clear!", 1.5)
    }
  }
  w.events = []
  if (w.talk >= 0) {
    const npc = w.npcs[w.talk]
    w.talk = -1
    if (npc !== undefined) {
      say(s, `${npc.name}: ${npc.line}`, 5)
      if (!npc.talked) {
        if (npc.gift === "coins") {
          w.coins += 10
          burst(s, npc.x, npc.y + 1.5, 0xffd34e, 6, 4, 0.5)
        } else if (npc.gift === "shield") w.player.shields += 1
      }
      npc.talked = true
    }
  }
}

// One physics step of the level, with what the keys say now.
export function stepGame(s: State): void {
  const w = s.world
  if (w === null) return
  const [dir, scale] = readDir(s.keys, s.now, w.player.onGround)
  const held = upHeld(s.keys, s.now)
  const input: Input = {
    left: dir < 0,
    right: dir > 0,
    scale,
    up: held,
    chute: held && s.keys.upConfirmed,
    down: false,
    pressUp: s.press.up,
    releaseUp: s.keys.upWas && !held,
    pressDown: s.press.down,
    pressSlide: s.press.slide,
    pressThrow: s.press.throwing,
  }
  s.keys.upWas = held
  s.press = { up: false, down: false, slide: false, throwing: false }
  stepWorld(w, input)
  hear(s, w)
  for (const spark of s.sparks) {
    spark.x += spark.vx * DT
    spark.y += spark.vy * DT
    spark.vy -= 20 * DT
  }
  s.sparks = s.sparks.filter(spark => spark.until > s.now)
  if (w.state === "complete" && s.now - s.clearAt > 1.2) finishLevel(s)
  else if (w.state === "dying" && w.final && w.stateTime > T.deathPause) s.mode = "over"
}

// The camera: the screen's own scroll in runner mode; in a boss fight the
// middle of the hero and the boss, as an arena is wider than a small pane;
// otherwise the hero inside a dead zone.
export function follow(s: State): void {
  const w = s.world
  if (w === null) return
  const g = geometry(s.w, s.h)
  const p = w.player
  const boss = bossOf(w)
  const fight = w.arenaClosed && boss !== undefined && boss.alive
  if (fight && boss !== undefined) {
    s.cam.x += ((p.x + boss.x) / 2 - g.view / 2 - s.cam.x) * 0.2
    s.cam.x = clamp(s.cam.x, p.x - g.view * 0.85, p.x - g.view * 0.15)
  } else if (w.runner) s.cam.x = w.scrollX
  else if (p.alive) {
    if (p.x - s.cam.x > g.view * 0.6) s.cam.x = p.x - g.view * 0.6
    if (p.x - s.cam.x < g.view * 0.35) s.cam.x = p.x - g.view * 0.35
  }
  s.cam.x = clamp(s.cam.x, 0, Math.max(0, w.map.w - g.view))
  if (p.alive) {
    const y = p.y + 0.7
    if (y - s.cam.y > g.viewH * 0.62) s.cam.y = y - g.viewH * 0.62
    if (y - s.cam.y < g.viewH * 0.3) s.cam.y = y - g.viewH * 0.3
  }
  s.cam.y = clamp(s.cam.y, 0, Math.max(0, w.map.h - g.viewH))
}

// ---------- Ledge's look (LedgeArt) ----------

// One ink outlines everything; the hero wears the Swift game's default look
// (skin, a dark coat, a red scarf); biomes are Biomes.swift's, with a dusk
// version of each for a dark window.
export const INK = 0x1c1626
export const UI = { panel: 0x1c1626, panel2: 0x2c2440, gold: 0xf2c14e, cream: 0xfff7e6, mint: 0x7cf2c4, dim: 0x9a8fb0, red: 0xef233c, coin: 0xffd34e, gem: 0x47c7e8, silver: 0xd7ddea }

export type Look = { skyTop: number; skyBottom: number; horizon: number; sun: number | null; moon: boolean; hillFar: number; hill: number; ground: number; deep: number; edge: number; cap: number; capDark: number; ledge: number; glow: number }

export const LOOKS: Record<string, { light: Look; dark: Look }> = {
  meadow: {
    light: { skyTop: 0x4e9bd8, skyBottom: 0xcfeff2, horizon: 0xfff1c9, sun: 0xfff4c2, moon: false, hillFar: 0x8dbfc2, hill: 0x5fa67e, ground: 0x8c5b3d, deep: 0x4a2c26, edge: 0xb27c52, cap: 0x6cc24a, capDark: 0x3e8a3b, ledge: 0xc98d4f, glow: 0x7ff0e0 },
    dark: { skyTop: 0x141b38, skyBottom: 0x3a3f72, horizon: 0x7a5e8c, sun: null, moon: true, hillFar: 0x2c3d5c, hill: 0x24483f, ground: 0x6b4632, deep: 0x3a2220, edge: 0x8e6446, cap: 0x4e9a3c, capDark: 0x2f6a30, ledge: 0xa8763f, glow: 0xffd27a },
  },
  cliffs: {
    light: { skyTop: 0x6e9fd0, skyBottom: 0xeaf2f8, horizon: 0xffe5d0, sun: 0xfff0e0, moon: false, hillFar: 0xb3c7da, hill: 0x7f98ae, ground: 0x7b838c, deep: 0x363b48, edge: 0xa8b1ba, cap: 0xf4f8fc, capDark: 0xb8cde0, ledge: 0x8e6c4b, glow: 0x7ff0e0 },
    dark: { skyTop: 0x101830, skyBottom: 0x30406a, horizon: 0x6a6a8e, sun: null, moon: true, hillFar: 0x2a3a58, hill: 0x3a4a66, ground: 0x5c626c, deep: 0x262a36, edge: 0x80888f, cap: 0xc8d4e4, capDark: 0x8ea2ba, ledge: 0x75583e, glow: 0xffd27a },
  },
}
export const lookOf = (biome: string, dark: boolean): Look => (LOOKS[biome] ?? (LOOKS.meadow as { light: Look; dark: Look }))[dark ? "dark" : "light"]

export function mixColor(a: number, b: number, t: number): number {
  const ch = (shift: number) => Math.round(((a >> shift) & 255) + (((b >> shift) & 255) - ((a >> shift) & 255)) * t)
  return (ch(16) << 16) | (ch(8) << 8) | ch(0)
}
const HEXES = new Map<number, string>()
export function hex(color: number): string {
  let text = HEXES.get(color)
  if (text === undefined) {
    text = `#${color.toString(16).padStart(6, "0")}`
    HEXES.set(color, text)
  }
  return text
}

// Pixel sprites, facing right, feet on the bottom row; `anchor` is the
// body's middle column. Letters are colours from the palette passed with them.
export type Sprite = { rows: readonly string[]; anchor: number }
export const HERO: Record<string, Sprite> = {
  idle: { rows: [".kkk", ".ssk", ".rrr", ".nnn", ".nnn", ".k.k"], anchor: 2 },
  runA: { rows: [".kkk", ".ssk", "rrrr", ".nnn", ".nnn", "k..k"], anchor: 2 },
  runB: { rows: [".kkk", ".ssk", "rrrr", ".nnn", ".nnn", "..k."], anchor: 2 },
  jump: { rows: [".kkk", ".ssk", ".rrr", "rnnn", ".nnn", ".kk."], anchor: 2 },
  fall: { rows: ["sk.ks", ".kkk", ".ssk", "rrrr", ".nnn", ".k.k"], anchor: 2 },
  flip: { rows: [".kk.", "rssk", "nnnk", ".nn."], anchor: 2 },
  slide: { rows: ["ks...", "rnnn.", ".nnkk"], anchor: 2 },
  throwing: { rows: [".kkk.", ".ssk.", ".rrr.", ".nnns", ".nnn.", ".k.k."], anchor: 2 },
  hang: { rows: ["s...s", "skkks", ".ssk.", ".rrr.", ".nnn.", ".k.k."], anchor: 2 },
  cheer: { rows: ["s...s", "skkks", ".ssk.", ".rrr.", ".nnn.", "k...k"], anchor: 2 },
}
// The canopy over the hero, centred on him: the accent with cream panels, on strings.
export const CANOPY: Sprite = { rows: [".rrrrr.", "rcrcrcr", "w.....w", ".w...w."], anchor: 3 }
export const HERO_COLORS: Record<string, number> = { k: INK, s: 0xe8b796, r: 0xef233c, n: 0x2b2d42, c: 0xfff7e6, w: 0xede6d6 }

export const FOES: Record<string, Record<string, Sprite>> = {
  crawler: { a: { rows: [".pp.", "pppa", "k.k."], anchor: 2 }, b: { rows: [".pp.", "pppa", ".k.k"], anchor: 2 } },
  bumblet: { a: { rows: [".pp.", "pkpk", "aaaa"], anchor: 2 }, squash: { rows: ["ppppp", "akpka"], anchor: 2 }, hop: { rows: [".pp.", "pkpk", "pppp", ".aa."], anchor: 2 } },
  thornback: { a: { rows: ["a.a.", "pppk", "k..k"], anchor: 2 }, b: { rows: [".a.a", "pppk", ".kk."], anchor: 2 }, bristle: { rows: ["aaaa", "pppk", "k..k"], anchor: 2 } },
  glowmoth: { a: { rows: ["a.a", ".p."], anchor: 1 }, b: { rows: [".p.", "a.a"], anchor: 1 } },
  slinger: { a: { rows: ["aaa", "ppk", "aaa", "aaa", "k.k"], anchor: 1 }, windup: { rows: ["..c", "aaa", "ppk", "aaa", "aaa", "k.k"], anchor: 1 } },
  hedge_knight: { a: { rows: [".pp.", ".pka", ".ppa", ".ppa", ".pp.", ".k.k"], anchor: 2 }, recover: { rows: [".pp.", ".pk.", ".pp.", ".ppa", ".ppa", ".k.k"], anchor: 2 } },
  ramhorn: { a: { rows: ["....a", "pppka", "ppppp", "k.k.k"], anchor: 2 }, b: { rows: ["....a", "pppka", "ppppp", ".k.k."], anchor: 2 } },
}

// Which frame each foe shows now.
export function foeFrame(e: Foe, time: number): Sprite | undefined {
  const frames = FOES[e.kind]
  if (frames === undefined) return undefined
  const step = Math.floor(time * 6 + e.id) % 2 === 0
  if (e.kind === "bumblet") return e.anim === "squash" ? frames.squash : e.anim === "hop" ? frames.hop : frames.a
  if (e.kind === "thornback") return e.anim === "bristle" ? frames.bristle : step ? frames.a : frames.b
  if (e.kind === "slinger") return e.state === "windup" ? frames.windup : frames.a
  if (e.kind === "hedge_knight") return e.state === "recover" ? frames.recover : frames.a
  if (e.kind === "glowmoth") return Math.floor(time * 8 + e.id) % 2 === 0 ? frames.a : frames.b
  return step || e.anim === "graze" ? frames.a : frames.b
}

// The hero's frame for his animation.
export function heroFrame(p: Player, time: number): Sprite {
  const pick = (name: string) => HERO[name] ?? (HERO.idle as Sprite)
  if (p.anim === "slide" || p.anim === "crawl") return pick("slide")
  if (p.anim === "throwing") return pick("throwing")
  if (p.anim === "parachute") return pick("hang")
  if (p.anim === "airJump") return pick("flip")
  if (p.anim === "jump") return pick("jump")
  if (p.anim === "fall") return pick("fall")
  if (p.anim === "celebrate") return pick("cheer")
  if (p.anim === "run") return Math.floor(time * 10) % 2 === 0 ? pick("runA") : pick("runB")
  return pick("idle")
}

// ---------- Pixels ----------

// A frame's pixels: colours as numbers, row 0 at the top. World y points up.
type Pixels = { w: number; h: number; px: number[]; scale: number; camPX: number; camPY: number }

function plot(b: Pixels, x: number, y: number, color: number): void {
  if (x < 0 || y < 0 || x >= b.w || y >= b.h) return
  b.px[y * b.w + x] = color
}
function fill(b: Pixels, x0: number, y0: number, x1: number, y1: number, color: number): void {
  for (let y = Math.max(0, y0); y < Math.min(b.h, y1); y++) for (let x = Math.max(0, x0); x < Math.min(b.w, x1); x++) b.px[y * b.w + x] = color
}
// The pixel column of world x, and the pixel row holding world y.
const colOf = (b: Pixels, x: number) => Math.floor(x * b.scale) - b.camPX
const rowOf = (b: Pixels, y: number) => b.h - 1 - (Math.floor(y * b.scale) - b.camPY)

// A sprite with its feet on world (x, y), mirrored when it faces left.
function drawSprite(b: Pixels, sprite: Sprite, x: number, y: number, facing: number, colors: Readonly<Record<string, number>>, tint?: (color: number) => number): void {
  const rows = b.scale === 3 && sprite.rows.length >= 6 ? sprite.rows.filter((_, i) => i !== 4) : sprite.rows
  const width = Math.max(...rows.map(row => row.length))
  const left = colOf(b, x) - (facing < 0 ? width - 1 - sprite.anchor : sprite.anchor)
  const top = rowOf(b, y) - rows.length + 1
  rows.forEach((row, ry) => {
    for (let rx = 0; rx < row.length; rx++) {
      const ch = row[facing < 0 ? row.length - 1 - rx : rx] ?? "."
      const color = colors[ch]
      if (ch === "." || color === undefined) continue
      plot(b, left + rx + (facing < 0 ? width - row.length : 0), top + ry, tint === undefined ? color : tint(color))
    }
  })
}

const hash = (x: number, y: number) => {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  return (h ^ (h >>> 13)) >>> 0
}

// The sky, the sun or moon, and two layers of hills that move slower than the world.
function drawSky(b: Pixels, look: Look, withSun = true): void {
  const cellRows = Math.ceil(b.h / 2)
  for (let r = 0; r < cellRows; r++) {
    // One colour per cell row, so the desktop draws the sky as few boxes.
    const t = r / Math.max(1, cellRows - 1)
    const color = t < 0.8 ? mixColor(look.skyTop, look.skyBottom, t / 0.8) : mixColor(look.skyBottom, look.horizon, (t - 0.8) / 0.2)
    fill(b, 0, r * 2, b.w, r * 2 + 2, color)
  }
  if (look.moon) {
    for (let y = 0; y < Math.floor(b.h * 0.45); y++) {
      for (let x = 0; x < b.w; x++) if (hash(x + Math.floor(b.camPX * 0.05), y) % 173 === 0) plot(b, x, y, hash(x, y) % 3 === 0 ? 0xe8e4f0 : 0x8a88b0)
    }
  }
  const sx = Math.floor(b.w * 0.78)
  const sy = Math.floor(b.h * 0.16)
  const disc = !withSun ? null : (look.sun ?? (look.moon ? 0xe8e4f0 : null))
  if (disc !== null) {
    for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) if (x * x + y * y <= 10) plot(b, sx + x, sy + y, disc)
    if (look.moon) for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) if ((x - 2) * (x - 2) + (y + 1) * (y + 1) <= 6) plot(b, sx + x, sy + y, mixColor(look.skyTop, look.skyBottom, 0.2))
  }
  const base = Math.round(b.h * 0.6 + b.camPY * 0.15)
  for (let x = 0; x < b.w; x++) {
    const far = (x + b.camPX * 0.15) / 21
    const near = (x + b.camPX * 0.35) / 13
    const farTop = Math.round(base - 9 - 5 * Math.sin(far) - 2 * Math.sin(far * 2.3 + 1))
    const nearTop = Math.round(base - 2 - 5 * Math.sin(near + 2) - 2 * Math.sin(near * 2.1))
    fill(b, x, farTop, x + 1, b.h, look.hillFar)
    fill(b, x, nearTop, x + 1, b.h, look.hill)
  }
}

function drawTiles(b: Pixels, w: World, look: Look, time: number): void {
  const m = w.map
  const p = b.scale
  const x0 = Math.floor(b.camPX / p) - 1
  const x1 = Math.ceil((b.camPX + b.w) / p) + 1
  const y0 = Math.floor(b.camPY / p) - 1
  const y1 = Math.ceil((b.camPY + b.h) / p) + 1
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const t = tileAt(m, tx, ty)
      if (t === EMPTY || tx < 0 || tx >= m.w || ty < 0) continue
      const left = tx * p - b.camPX
      const top = rowOf(b, ty) - (p - 1)
      if (t === ROCK) {
        let depth = 0
        while (depth < 3 && isSolid(m, tx, ty + depth + 1)) depth++
        const body = depth <= 1 ? look.ground : depth === 2 ? mixColor(look.ground, look.deep, 0.5) : look.deep
        fill(b, left, top, left + p, top + p, body)
        if (depth === 0) {
          fill(b, left, top, left + p, top + 1, look.cap)
          if (p >= 4) fill(b, left, top + 1, left + p, top + 2, look.capDark)
        }
      } else if (t === LEDGE) {
        fill(b, left, top, left + p, top + 1, look.ledge)
        fill(b, left, top + 1, left + p, top + 2, mixColor(look.ledge, INK, 0.35))
      } else if (t === SPIKE) {
        fill(b, left, top + p - 1, left + p, top + p, 0x4a4f5e)
        fill(b, left, top + p - 2, left + p, top + p - 1, 0xa3acbe)
        if (p >= 4) fill(b, left + 1, top + p - 3, left + 3, top + p - 2, 0xe5484d)
        else plot(b, left + 1, top + p - 3, 0xe5484d)
      } else if (t === SPRING) {
        fill(b, left, top, left + p, top + p, 0x4a5163)
        fill(b, left, top, left + p, top + 1, 0xe5484d)
        fill(b, left + 1, top + 1, left + p - 1, top + 2, 0xc9d1de)
      } else if (t === CRUMBLE) {
        const shaking = w.crumbling[String(ty * m.w + tx)] !== undefined && Math.floor(time * 20) % 2 === 0
        fill(b, left, top, left + p, top + p - 1, mixColor(look.ground, look.edge, 0.45))
        plot(b, left + (shaking ? 2 : 1), top + 1, look.deep)
      } else if (t === GATE) {
        fill(b, left, top, left + p, top + p, 0x4a5163)
        for (let i = 1; i < p; i += 2) fill(b, left + i, top, left + i + 1, top + p, 0x8a93a8)
      }
    }
  }
}

// Warnings blend their colour into what is under them, stronger as the attack nears.
function drawTelegraphs(b: Pixels, w: World, time: number): void {
  for (const t of w.telegraphs) {
    const progress = 1 - t.remaining / Math.max(t.duration, 0.0001)
    const flicker = progress > 0.75 && Math.floor(time * 16) % 2 === 0 ? 0.15 : 0
    const alpha = t.kind === "mark" ? 0.55 : t.kind === "line" ? 0.4 : 0.16 + 0.3 * progress + flicker
    const xa = colOf(b, t.area.minX)
    const xb = colOf(b, t.area.maxX)
    const ya = rowOf(b, t.area.maxY) + 1
    const yb = rowOf(b, t.area.minY) + 1
    for (let y = Math.max(0, ya); y < Math.min(b.h, yb); y++) {
      for (let x = Math.max(0, xa); x < Math.min(b.w, xb); x++) {
        const i = y * b.w + x
        b.px[i] = mixColor(b.px[i] ?? 0, t.tint, alpha)
      }
    }
  }
}

function drawBoss(b: Pixels, e: Foe, time: number): void {
  const box = foeBox(e)
  const x0 = colOf(b, box.minX)
  const x1 = colOf(b, box.maxX)
  const y0 = rowOf(b, box.maxY) + 1
  const y1 = rowOf(b, box.minY) + 1
  const wide = x1 - x0
  const tall = y1 - y0
  if (!e.visible || e.hidden) {
    // Underground: a mound of turned earth where it will come up.
    fill(b, x0 + 1, y1 - 2, x1 - 1, y1, 0x6b4226)
    fill(b, x0 + 2, y1 - 3, x1 - 2, y1 - 2, 0x8c5b3d)
    return
  }
  const windup = e.state.startsWith("windup")
  const pulse = windup ? 0.5 + 0.5 * Math.sin(time * 18) : 0
  const flash = e.anim === "hurt" && e.animTime < 0.12
  const body = flash ? 0xfff7e6 : mixColor(e.primary, e.accent, pulse * 0.45)
  const dots: [number, number, number][] = []
  const facingRight = e.facing > 0
  if (e.kind === "thistle_matron") {
    const wilted = e.state === "wilt"
    const headTop = y0 + (wilted ? Math.floor(tall * 0.25) : 0)
    const headH = Math.floor(tall * 0.45)
    const mid = Math.floor((x0 + x1) / 2)
    // The stem and two leaves.
    for (let y = headTop + headH - 1; y < y1; y++) for (let x = mid - 1; x <= mid; x++) dots.push([x, y, body])
    const leaf = y0 + Math.floor(tall * 0.62)
    for (let i = 0; i < 3; i++) {
      dots.push([mid - 2 - i, leaf - Math.floor(i / 2), body])
      dots.push([mid + 1 + i, leaf - Math.floor(i / 2), body])
    }
    // The flower head: petals in the accent round a cream face.
    const petal = flash ? 0xfff7e6 : wilted ? mixColor(e.accent, 0x8a8798, 0.5) : mixColor(e.accent, 0xffffff, pulse * 0.3)
    const cx = mid - 0.5
    const cy = headTop + headH / 2
    const rx = wide / 2
    const ry = headH / 2
    for (let y = headTop; y < headTop + headH; y++) {
      for (let x = x0; x < x1; x++) {
        const dx = (x + 0.5 - cx - 0.5) / rx
        const dy = (y + 0.5 - cy) / ry
        const d = dx * dx + dy * dy
        if (d <= 1) dots.push([x, y, d < 0.3 ? 0xfff1c9 : petal])
      }
    }
    dots.push([mid - 1, Math.floor(cy), INK], [mid + 1, Math.floor(cy), INK])
  } else {
    // Shalebreaker: a stone body low on its legs, the head forward with horns.
    const bodyTop = y0 + Math.floor(tall * 0.25)
    const legTop = y1 - Math.max(1, Math.floor(tall * 0.2))
    for (let y = bodyTop; y < legTop; y++) for (let x = x0 + 1; x < x1 - 1; x++) dots.push([x, y, body])
    const legs = Math.floor((time * (e.state === "charge" ? 10 : 2)) % 2)
    for (let y = legTop; y < y1; y++) {
      for (const lx of [x0 + 2, x0 + 4, x1 - 5, x1 - 3]) dots.push([lx + (y === y1 - 1 && legs === 1 ? 1 : 0), y, INK])
    }
    const headX = facingRight ? x1 - Math.floor(wide * 0.35) : x0
    const headW = Math.floor(wide * 0.35)
    for (let y = y0 + Math.floor(tall * 0.12); y < y0 + Math.floor(tall * 0.62); y++) for (let x = headX; x < headX + headW; x++) dots.push([x, y, mixColor(body, INK, 0.12)])
    const hornX = facingRight ? headX + headW - 1 : headX
    const out = facingRight ? 1 : -1
    dots.push([hornX, y0, e.accent], [hornX + out, y0, e.accent], [hornX + out, y0 + 1, e.accent], [hornX - out, y0 + 1, e.accent])
    const eyeX = facingRight ? headX + headW - 2 : headX + 1
    dots.push([eyeX, y0 + Math.floor(tall * 0.3), windup || e.state === "charge" ? 0xff3b3b : INK])
    if (e.state === "stunned") for (let i = 0; i < 3; i++) dots.push([Math.floor(x0 + wide / 2 + Math.cos(time * 6 + i * 2.1) * 3), y0 - 2 + (i % 2), 0xffe066])
  }
  // One ink outline round the whole body, as every Ledge character has.
  const at = new Set(dots.map(([x, y]) => y * 4096 + x))
  for (const [x, y] of dots) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (!at.has((y + dy) * 4096 + x + dx)) plot(b, x + dx, y + dy, INK)
  }
  for (const [x, y, color] of dots) plot(b, x, y, color)
}

function drawWorld(b: Pixels, s: State, w: World, look: Look): void {
  const time = w.time
  drawSky(b, look)
  drawTiles(b, w, look, time)
  // Flags: grey until passed, then lit.
  for (const cp of w.level.checkpoints) {
    const x = colOf(b, cp.x)
    const foot = rowOf(b, cp.y)
    const height = b.scale * 2
    fill(b, x, foot - height + 1, x + 1, foot + 1, 0xd9c9a8)
    const lit = w.respawnX >= cp.x
    fill(b, x + 1, foot - height + 1, x + 4, foot - height + 3, lit ? 0x3fbf8f : 0x8a8798)
  }
  // The way out: a stone arch, glowing once open.
  {
    const e = w.level.exit
    const xa = colOf(b, e.minX)
    const xb = colOf(b, e.maxX) + 1
    const ya = rowOf(b, e.maxY) + 1
    const yb = rowOf(b, e.minY) + 1
    fill(b, xa - 1, ya - 1, xb + 1, yb, mixColor(look.edge, 0xb8b2a6, 0.35))
    const open = exitOpen(w)
    fill(b, xa, ya, xb, yb, open ? look.glow : 0x14101c)
    if (open) {
      const shine = ya + ((yb - ya) - 1 - (Math.floor(time * 8) % Math.max(1, yb - ya)))
      fill(b, xa, shine, xb, shine + 1, 0xfff7e6)
    }
  }
  w.npcs.forEach((npc, i) => {
    const hat = npc.hat === "hood" ? mixColor(npc.cloth, INK, 0.3) : npc.hat === "brim" ? npc.accent : INK
    const facing = w.player.x < npc.x ? -1 : 1
    drawSprite(b, { rows: [".hhh", ".ssk", ".aaa", ".ccc", ".ccc", ".k.k"], anchor: 2 }, npc.x, npc.y, facing, { h: hat, s: 0xc69c72, k: INK, a: npc.accent, c: npc.cloth })
    if (w.nearNpc === i && Math.floor(time * 3) % 2 === 0) plot(b, colOf(b, npc.x), rowOf(b, npc.y + 2) - 1, UI.cream)
  })
  for (const item of w.pickups) {
    const x = colOf(b, item.x) - 1
    const y = rowOf(b, item.y) - 1
    if (item.kind === "coin") {
      if (Math.floor(time * 4 + item.id) % 4 === 3) fill(b, x + 1, y, x + 2, y + 2, UI.coin)
      else fill(b, x, y, x + 2, y + 2, UI.coin)
    } else if (item.kind === "gem") {
      fill(b, x, y, x + 2, y + 2, UI.gem)
      plot(b, x, y, 0x8de8ff)
      plot(b, x + 1, y + 1, 0x1e8fb8)
    } else if (item.kind === "ammo") {
      fill(b, x, y, x + 2, y + 2, 0x3fbf8f)
      plot(b, x + 1, y, 0xd8fff0)
    } else fill(b, x, y, x + 2, y + 2, UI.mint)
  }
  drawTelegraphs(b, w, time)
  for (const e of w.enemies) {
    if (!e.alive) {
      if (e.deathAge < 0.3) {
        const x = colOf(b, e.x)
        const y = rowOf(b, e.y + e.h / 2)
        const r = 1 + Math.floor(e.deathAge * 8)
        for (const [dx, dy] of [[-r, 0], [r, 0], [0, -r], [0, r]] as const) plot(b, x + dx, y + dy, UI.cream)
      }
      continue
    }
    if (e.isBoss) {
      drawBoss(b, e, time)
      // Off the screen: a mark on its edge at the boss's height, in its colour.
      const x = colOf(b, e.x)
      if (x < 0 || x >= b.w) {
        const y = clamp(rowOf(b, e.y + e.h / 2), 3, b.h - 4)
        const edge = x < 0 ? 0 : b.w - 1
        const inward = x < 0 ? 1 : -1
        for (let i = 0; i < 3; i++) for (let d = -i; d <= i; d++) plot(b, edge + inward * (2 - i), y + d, e.accent)
      }
      continue
    }
    const frame = foeFrame(e, time)
    if (frame === undefined) continue
    const windup = e.state.startsWith("windup") || e.anim === "windup"
    const flash = e.anim === "hurt" && e.animTime < 0.12
    const pulse = windup ? 0.5 + 0.5 * Math.sin(time * 18) : 0
    drawSprite(b, frame, e.x, e.y, e.facing, { p: e.primary, a: e.accent, k: INK, c: UI.cream }, color => (flash ? 0xfff7e6 : windup && color === e.primary ? mixColor(e.primary, e.accent, pulse * 0.6) : color))
  }
  for (const h of w.hazards) {
    const xa = colOf(b, h.x - h.w / 2)
    const xb = Math.max(xa + 1, colOf(b, h.x + h.w / 2))
    const ya = rowOf(b, h.y + h.h / 2) + 1
    const yb = Math.max(ya + 1, rowOf(b, h.y - h.h / 2) + 1)
    fill(b, xa, ya, xb, yb, h.tint)
    if (h.kind === "root") for (let y = ya; y < yb; y += 2) plot(b, xa + ((y >> 1) % 2), y, mixColor(h.tint, INK, 0.4))
    else plot(b, xa, ya, mixColor(h.tint, 0xffffff, 0.5))
  }
  for (const star of w.stars) {
    const x = colOf(b, star.x)
    const y = rowOf(b, star.y)
    const turn = Math.floor(star.spin) % 2 === 0
    plot(b, x, y, turn ? UI.silver : 0x9aa3b5)
    plot(b, x + 1, y, turn ? 0x9aa3b5 : UI.silver)
    plot(b, x, y - 1, turn ? 0x9aa3b5 : UI.silver)
    plot(b, x + 1, y - 1, turn ? UI.silver : 0x9aa3b5)
  }
  const p = w.player
  const blink = p.invulnerable > 0 && Math.floor(time * 12) % 2 === 0
  if (p.alive && !blink) {
    const frame = heroFrame(p, time)
    if (p.anim === "parachute") {
      const [, ph] = sizeOf(p)
      drawSprite(b, CANOPY, p.x, p.y + ph + (b.scale === 3 ? 1.6 : 1.5), p.facing, HERO_COLORS)
    }
    drawSprite(b, frame, p.x, p.y, p.facing, HERO_COLORS)
    if (p.shields > 0) plot(b, colOf(b, p.x), rowOf(b, p.y + T.standH) - 1, UI.mint)
  } else if (!p.alive && w.stateTime < 0.35) {
    drawSprite(b, HERO.flip ?? (HERO.idle as Sprite), p.x, p.y, p.facing, HERO_COLORS, color => (Math.floor(w.stateTime * 20) % 2 === 0 ? 0xfff7e6 : color))
  }
  for (const spark of s.sparks) plot(b, colOf(b, spark.x), rowOf(b, spark.y), spark.color)
}

// ---------- The frame ----------

const LOGO = ["#      #####  ####    ####   #####", "#      #      #   #  #       #    ", "#      ####   #   #  #  ###  #### ", "#      #      #   #  #    #  #    ", "#####  #####  ####    ####   #####"]

function inkOf(ink: Ink): string {
  return hex(ink === "gold" ? UI.gold : ink === "mint" ? UI.mint : ink === "red" ? UI.red : ink === "dim" ? UI.dim : UI.cream)
}

// Words wrapped to a width, never cut in two.
function wrap(text: string, width: number): string[] {
  if (text === "") return [""]
  const lines: string[] = []
  let line = ""
  for (const word of text.split(" ")) {
    const next = line === "" ? word : `${line} ${word}`
    if (next.length <= width) line = next
    else {
      if (line !== "") lines.push(line)
      line = word.slice(0, width)
    }
  }
  if (line !== "") lines.push(line)
  return lines
}

// A deep-night panel with a gold rule over it (UITheme's), its lines centred.
function panel(c: Canvas, lines: readonly Line[], width: number): void {
  const inner = Math.max(10, Math.min(width, c.w - 4))
  const wrapped: Line[] = lines.flatMap(line => wrap(line.text, inner).map(text => ({ text, ink: line.ink })))
  const height = Math.min(c.h - 2, wrapped.length + 2)
  const left = Math.floor((c.w - inner - 2) / 2)
  const top = Math.max(1, Math.floor((c.h - height) / 2))
  for (let y = top; y < top + height; y++) for (let x = left; x < left + inner + 2; x++) put(c, x, y, " ", "", hex(UI.panel))
  for (let x = left; x < left + inner + 2; x++) put(c, x, top, "▀", hex(UI.gold), hex(UI.panel))
  wrapped.slice(0, height - 2).forEach((line, i) => {
    write(c, left + 1 + Math.floor((inner - line.text.length) / 2), top + 1 + i, line.text, inkOf(line.ink), hex(UI.panel), line.ink === "gold")
  })
}

type Segment = [string, number]

function writeSegments(c: Canvas, x: number, y: number, segments: readonly Segment[]): void {
  let at = x
  for (const [text, color] of segments) {
    write(c, at, y, text, hex(color), hex(UI.panel))
    at += text.length
  }
}
const lengthOf = (segments: readonly Segment[]) => segments.reduce((sum, [text]) => sum + text.length, 0)

function topRow(c: Canvas, s: State): void {
  for (let x = 0; x < c.w; x++) put(c, x, 0, " ", "", hex(UI.panel))
  write(c, 0, 0, " LEDGE ", hex(UI.panel), hex(UI.gold), true)
  const w = s.world
  if (w === null || (s.mode !== "play" && s.mode !== "over")) return
  const p = w.player
  const full: Segment[] = [["● ", UI.coin], [`${w.coins + s.wallet.coins}  `, UI.cream], ["◆ ", UI.gem], [`${w.gems + s.wallet.gems}  `, UI.cream], ["★ ", UI.silver], [`${p.ammo}/${w.stats.maxAmmo}  `, UI.cream], ["♥ ", UI.red], [`${s.lives} `, UI.cream]]
  const short: Segment[] = [["●", UI.coin], [`${w.coins + s.wallet.coins} `, UI.cream], ["★", UI.silver], [`${p.ammo} `, UI.cream], ["♥", UI.red], [`${s.lives} `, UI.cream]]
  const right = [full, short].find(each => lengthOf(each) + 9 <= c.w) ?? []
  writeSegments(c, c.w - lengthOf(right), 0, right)
  const room = c.w - lengthOf(right) - 8
  const boss = bossOf(w)
  if (boss !== undefined && boss.alive && w.arenaClosed) {
    const bar = Math.max(4, Math.min(12, room - boss.name.length - 3))
    const name = boss.name.slice(0, Math.max(0, room - bar - 2))
    write(c, 8, 0, name, hex(UI.cream), hex(UI.panel))
    const filled = Math.ceil((Math.max(0, boss.health) / boss.maxHealth) * bar)
    for (let i = 0; i < bar; i++) put(c, 9 + name.length + i, 0, i < filled ? "█" : " ", hex(UI.red), hex(UI.panel2))
  } else {
    const title = `${s.chapter + 1}-${s.level + 1} ${w.level.title}`
    write(c, 8, 0, title.slice(0, Math.max(0, room)), hex(UI.dim), hex(UI.panel))
  }
}

const HINTS: Record<string, readonly string[]> = {
  play: ["←→ run  ↑ jump  ↑↑ double  hold ↑ canopy  ↓ drop/talk  z slide  x throw  m {mode}  p r", "←→ ↑ jump ↑↑ double (hold: canopy)  ↓ drop  z slide  x throw  m p r", "←→ ↑ ↑↑ ↓  z slide  x throw  p r", "←→ ↑ ↓ z x"],
  title: ["Enter or → starts   m: the screen {scroll}", "Enter or → starts", "Enter"],
  card: ["Enter goes on", "Enter"],
  shop: ["↑↓ choose  space buys  1-9 buy  Enter: on to the next level", "↑↓ space buys  Enter goes on", "Enter"],
  over: ["Enter or r: the level again", "Enter"],
  won: ["Enter: the road again, harder", "Enter"],
  paused: ["p goes on   r starts the level over", "p goes on"],
}

function bottomRow(c: Canvas, s: State): void {
  const y = c.h - 1
  for (let x = 0; x < c.w; x++) put(c, x, y, " ", "", hex(UI.panel))
  const key = s.paused && s.mode === "play" ? "paused" : s.mode
  const options = (HINTS[key] ?? []).map(text => text.replace("{mode}", s.runner ? "free run" : "runner").replace("{scroll}", s.runner ? "scrolls by itself (on)" : "follows you (free run)"))
  const said = options.find(text => text.length + 1 <= c.w) ?? ""
  write(c, 1, y, said, hex(UI.dim), hex(UI.panel))
}

function pixelsFor(s: State, cam: { x: number; y: number }): Pixels {
  const g = geometry(s.w, s.h)
  const shake = s.shake > s.now ? (Math.floor(s.now * 30) % 2 === 0 ? 1 : -1) : 0
  return { w: g.vw, h: g.vh, px: new Array<number>(g.vw * g.vh).fill(0), scale: g.scale, camPX: Math.round(cam.x * g.scale) + shake, camPY: Math.round(cam.y * g.scale) }
}

// The pixels into the canvas rows between the top and bottom rows, two to a cell.
function blit(c: Canvas, b: Pixels): void {
  for (let row = 0; row < b.h / 2; row++) {
    for (let x = 0; x < b.w; x++) {
      const up = b.px[row * 2 * b.w + x] ?? 0
      const down = b.px[(row * 2 + 1) * b.w + x] ?? 0
      if (up === down) put(c, x, row + 1, " ", "", hex(up))
      else put(c, x, row + 1, "▀", hex(up), hex(down))
    }
  }
}

// The title: the logo over a meadow, and the keys when nothing covers them.
function drawTitle(c: Canvas, s: State, dark: boolean, withWords: boolean): void {
  const look = lookOf("meadow", dark)
  const b = pixelsFor(s, { x: 0, y: 0 })
  drawSky(b, look, false)
  // A strip of grass and earth along the bottom, and the hero on it.
  const ground = b.h - 6
  fill(b, 0, ground, b.w, b.h, look.ground)
  fill(b, 0, ground, b.w, ground + 1, look.cap)
  fill(b, 0, ground + 1, b.w, ground + 2, look.capDark)
  const zoom = b.w >= 74 ? 2 : 1
  const logoW = (LOGO[0]?.length ?? 0) * zoom
  const left = Math.floor((b.w - logoW) / 2)
  const top = Math.max(2, Math.floor(b.h * 0.12))
  LOGO.forEach((line, y) => {
    for (let x = 0; x < line.length; x++) {
      if (line[x] !== "#") continue
      fill(b, left + x * zoom + 1, top + y * zoom + 1, left + (x + 1) * zoom + 1, top + (y + 1) * zoom + 1, INK)
      fill(b, left + x * zoom, top + y * zoom, left + (x + 1) * zoom, top + (y + 1) * zoom, UI.gold)
    }
  })
  const heroX = (b.w * 0.5) / b.scale
  drawSprite(b, HERO.idle ?? (HERO.jump as Sprite), heroX, (b.h - ground) / b.scale, 1, HERO_COLORS)
  blit(c, b)
  if (!withWords) return
  const lines: Line[] = [
    { text: "a one-hit platformer", ink: "cream" },
    { text: "", ink: "dim" },
    { text: "←→ run   ↑ jump   ↑ again in the air: double jump", ink: "cream" },
    { text: "hold ↑ after the double jump: the canopy", ink: "cream" },
    { text: "↓ drop through a ledge, or talk   z slide   x throw a star", ink: "cream" },
    { text: "", ink: "dim" },
    { text: `One hit costs a life; ${LIVES} a level. Coins and gems buy upgrades between levels.`, ink: "dim" },
  ]
  const logoRows = Math.ceil((top + LOGO.length * zoom + 2) / 2)
  const room = c.h - 2 - logoRows - 3
  const inner = Math.min(c.w - 4, 64)
  const wrapped = lines.flatMap(line => wrap(line.text, inner).map(text => ({ text, ink: line.ink }))).slice(0, Math.max(0, room))
  wrapped.forEach((line, i) => {
    if (line.text === "") return
    write(c, Math.floor((c.w - line.text.length) / 2), logoRows + 1 + i, line.text, inkOf(line.ink), hex(UI.panel))
  })
}

function drawShop(c: Canvas, s: State): void {
  const inner = Math.min(c.w - 4, 72)
  const left = Math.floor((c.w - inner - 2) / 2)
  for (let y = 1; y < c.h - 1; y++) for (let x = 0; x < c.w; x++) put(c, x, y, " ", "", hex(UI.panel))
  for (let x = left; x < left + inner + 2; x++) put(c, x, 1, "▀", hex(UI.gold), hex(UI.panel))
  write(c, left + 1, 2, "Between levels: the shop", hex(UI.gold), hex(UI.panel), true)
  const purse: Segment[] = [["● ", UI.coin], [`${s.wallet.coins}   `, UI.cream], ["◆ ", UI.gem], [`${s.wallet.gems}`, UI.cream]]
  writeSegments(c, left + inner + 1 - lengthOf(purse), 2, purse)
  const top = 4
  const room = c.h - 2 - top - 2
  const first = clamp(s.cursor - room + 1, 0, Math.max(0, SHOP.length - room))
  SHOP.slice(first, first + room).forEach((item, at) => {
    const i = first + at
    const y = top + at
    const level = s.upgrades[item.id] ?? 0
    const price = priceOf(item, s.upgrades)
    const isOn = i === s.cursor
    const ground = hex(isOn ? UI.panel2 : UI.panel)
    for (let x = left; x < left + inner + 2; x++) put(c, x, y, " ", "", ground)
    write(c, left + 1, y, `${i + 1} ${item.name}`, hex(isOn ? UI.gold : UI.cream), ground, isOn)
    const cost = price === undefined ? "bought out" : `${price} ${item.currency === "coins" ? "●" : "◆"}`
    const pips = `${"■".repeat(level)}${"□".repeat(item.prices.length - level)}`
    const blurbAt = left + 17
    const blurbRoom = inner - 17 - cost.length - pips.length - 3
    if (blurbRoom > 8) write(c, blurbAt, y, wrap(item.blurb, blurbRoom)[0] ?? "", hex(UI.dim), ground)
    write(c, left + inner - cost.length - pips.length, y, pips, hex(UI.mint), ground)
    write(c, left + inner + 1 - cost.length, y, cost, hex(price === undefined ? UI.dim : item.currency === "coins" ? UI.coin : UI.gem), ground)
  })
  wrap(s.note, inner).slice(0, 1).forEach(line => write(c, left + 1, c.h - 3, line, hex(UI.mint), hex(UI.panel)))
}

export function drawState(surface: Surface, s: State, dark: boolean): RenderElement {
  const c = canvas(s.w, s.h, hex(UI.panel))
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) {
    smallNote("Make the pane a little bigger to play.", s.w, s.h).forEach((line, y) => write(c, 0, y, line, hex(UI.cream)))
    return render(surface, c, hex(UI.panel))
  }
  const w = s.world
  if (s.mode === "title" || w === null) drawTitle(c, s, dark, s.mode === "title")
  else {
    const b = pixelsFor(s, s.cam)
    drawWorld(b, s, w, lookOf(w.level.biome, dark))
    blit(c, b)
  }
  if (s.mode === "card" || s.mode === "won") panel(c, [...(s.card?.lines ?? []), { text: "", ink: "dim" }, { text: "Enter goes on", ink: "dim" }], 56)
  if (s.mode === "shop") drawShop(c, s)
  if (s.mode === "over") panel(c, [{ text: "Out of lives", ink: "red" }, { text: "The level starts over from the top.", ink: "cream" }, { text: "", ink: "dim" }, { text: "Enter or r", ink: "dim" }], 40)
  if (s.mode === "play" && s.paused) panel(c, [{ text: "Paused", ink: "gold" }], 20)
  if (s.mode === "play" && s.toast !== null && s.toast.until > s.now) {
    const inner = Math.min(c.w - 4, 70)
    wrap(s.toast.text, inner)
      .slice(0, 2)
      .forEach((line, i) => {
        const text = ` ${line} `
        write(c, Math.floor((c.w - text.length) / 2), 2 + i, text, hex(UI.cream), hex(UI.panel))
      })
  }
  topRow(c, s)
  bottomRow(c, s)
  return render(surface, c, hex(UI.panel))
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

// ---------- Drawing in cells (copied from hooks/play/puzzles.ts) ----------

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

// ---------- The clock ----------

// How often the game ticks, or 0 when nothing in it moves by itself: the
// title, the cards, the shop and a pause wait for a key.
function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.paused || s.w < MIN_COLUMNS || s.h < MIN_ROWS) return 0
  return s.mode === "play" && s.world !== null ? TICK_MS : 0
}

// Each instance's running clock: its interval and what stops it.
const clocks = new WeakMap<object, { ms: number; stop: () => void }>()

function sync(surface: Surface, s: State): void {
  const ms = cadence(s, surface)
  const running = clocks.get(surface)
  if (running?.ms === ms) return
  running?.stop()
  clocks.delete(surface)
  if (ms > 0) clocks.set(surface, { ms, stop: surface.every(ms, () => act(surface, st => tick(st, surface))) })
}

// A tick runs the physics the wall clock owes, in fixed steps, as the Swift
// game does; a late tick catches up, but never by more than a tenth of a second.
function tick(s: State, surface: Surface): boolean {
  if (!surface.isWindowFocused || s.paused || s.mode !== "play" || s.world === null) return false
  const wall = Date.now()
  const elapsed = s.wall === 0 ? TICK_MS / 1000 : clamp((wall - s.wall) / 1000, TICK_MS / 1000, 0.1)
  s.wall = wall
  s.now += elapsed
  s.debt += elapsed
  for (let i = 0; s.debt >= DT && i < 6 && s.mode === "play"; i++) {
    stepGame(s)
    s.debt -= DT
  }
  if (s.debt >= DT) s.debt = 0
  follow(s)
  return true
}

// ---------- Input ----------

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

const LEFT = new Set(["left", "a", "h"])
const RIGHT = new Set(["right", "d", "l"])
const UP = new Set(["up", "w", "k", " ", "space"])
const DOWN = new Set(["down", "s", "j"])
const CONFIRM = new Set(["return", "enter", " ", "space"])

// When a key came, on the game's clock: between ticks, the time since the last one.
const keyTime = (s: State) => s.now + clamp((Date.now() - s.wall) / 1000, 0, 0.05)

function onKey(s: State, e: ClientKeyEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  if (s.mode === "title") {
    if (key === "m") {
      s.runner = !s.runner
      return true
    }
    if (CONFIRM.has(key) || RIGHT.has(key)) {
      chapterCard(s)
      return true
    }
    return false
  }
  if (s.mode === "card" || s.mode === "won") {
    if (!CONFIRM.has(key) && !RIGHT.has(key)) return false
    continueCard(s)
    return true
  }
  if (s.mode === "shop") {
    if (UP.has(key) && key !== " " && key !== "space") {
      s.cursor = (s.cursor + SHOP.length - 1) % SHOP.length
      return true
    }
    if (DOWN.has(key)) {
      s.cursor = (s.cursor + 1) % SHOP.length
      return true
    }
    if (key === " " || key === "space" || key === "b") return shopBuy(s, s.cursor)
    if (/^[1-9]$/.test(key)) return shopBuy(s, Number(key) - 1)
    if (key === "return" || key === "enter" || RIGHT.has(key)) {
      leaveShop(s)
      return true
    }
    return false
  }
  if (s.mode === "over") {
    if (!CONFIRM.has(key) && key !== "r") return false
    startLevel(s)
    return true
  }
  const w = s.world
  if (w === null) return false
  if (key === "p") {
    s.paused = !s.paused
    s.wall = 0
    return true
  }
  if (key === "r") {
    startLevel(s)
    return true
  }
  if (key === "m") {
    s.runner = !s.runner
    w.runner = s.runner
    if (s.runner) w.scrollX = clamp(s.cam.x, 0, Math.max(0, w.map.w - w.view))
    say(s, s.runner ? "Runner: the screen scrolls, keep up." : "Free run: the screen follows you.", 1.6)
    return true
  }
  if (s.paused || w.state !== "playing") return false
  const at = keyTime(s)
  if (LEFT.has(key)) pressDir(s.keys, -1, at)
  else if (RIGHT.has(key)) pressDir(s.keys, 1, at)
  else if (UP.has(key)) {
    if (pressUp(s.keys, at)) {
      s.press.up = true
      interrupt(s.keys, at)
    }
  } else if (DOWN.has(key)) {
    s.press.down = true
    stopDir(s.keys)
  } else if (key === "z") {
    s.press.slide = true
    interrupt(s.keys, at)
  } else if (key === "x") {
    s.press.throwing = true
    interrupt(s.keys, at)
  } else return false
  return true
}

// ---------- The module ----------

type Asked = { ask: number; seed: number | undefined; dark: boolean }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { ask?: unknown; seed?: unknown; dark?: unknown }) : {}
  // With no word on the window's look, the dark one.
  return { ask: typeof p.ask === "number" ? p.ask : 0, seed: typeof p.seed === "number" ? p.seed : undefined, dark: typeof p.dark === "boolean" ? p.dark : true }
}

function regionOf(props: JsonValue, surface: Surface): [number, number] {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 76
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 36
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

// A new size keeps the level and widens or narrows the screen's view of it.
function refit(s: State, w: number, h: number): void {
  s.w = w
  s.h = h
  const world = s.world
  if (world === null) return
  world.view = geometry(w, h).view
  follow(s)
}

const Ledge: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    s = newState(asked.seed ?? freshSeed(), asked.ask, w, h)
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || w !== s.w || h !== s.h) {
    // Play pressed again starts a new road from a new seed, as the other
    // games deal anew (the old seed laid the same road again); a new size
    // keeps the game.
    let next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    if (asked.ask !== next.ask) next = { ...newState(asked.seed ?? (next.seed * 31 + 17) % 2 ** 31, asked.ask, w, h), keys: { ...newKeys(), delay: next.keys.delay, rate: next.keys.rate }, n: next.n }
    else refit(next, w, h)
    next.n++
    s = next
    surface.setState(s)
  }
  sync(surface, s)
  return drawState(surface, s, asked.dark)
}

export default Ledge
