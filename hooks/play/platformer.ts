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

// The platformer backdrops (src/themes/platformer.ts), played. A hero in a
// teal knit cap, red scarf and yellow coat runs a side-scrolling level the
// person steers: gaps, pipes, stairs over pits, gem blocks to knock coins
// from, cloud platforms, beetles and slimes to stomp, and a flag at the end.
// Levels come from a seed and get harder; three lives, coins and stomps score.
// Both looks draw in half-cell "▀" pixels, a tile four pixels across, in the
// backdrop's own palette: "pixel" with its textured tiles and dithered sky,
// "flat" with plain fills and a smooth sky.
//
// A terminal sends no key-up, so a direction press keeps the hero running a
// moment and its repeats keep him going; a jump press is a hop, and another
// press while he rises carries him to full height. Coyote time lets a jump
// leave a ledge just after he runs off it, and a press just before he lands
// jumps as he lands.

export type Variant = "pixel" | "flat"
const VARIANTS: readonly Variant[] = ["pixel", "flat"]
const NAMES: Record<Variant, string> = { pixel: "Pixel platformer", flat: "Flat platformer" }

const MIN_COLUMNS = 24
const MIN_ROWS = 10
const MAX_COLUMNS = 120
const MAX_ROWS = 40

const TICK_MS = 33
const DT = TICK_MS / 1000

// The level in tiles: twelve rows, the ground's top at row ten. A tile is
// four pixels, so the hero (0.75 by 1.25 tiles, as in the backdrop) is three
// pixels by five.
const ROWS = 12
const GROUND = 10
const T = 4
const EPS = 0.001

// Speeds in tiles a second. A tap jump rises about 2.6 tiles and a full one
// about 3.7; a full jump at a run carries about five tiles.
const MOVE = { run: 6.5, accel: 42, air: 30, stop: 38, gravity: 64, low: 26, leap: 15, tap: 0.1, hold: 0.3, coyote: 0.1, buffer: 0.12, bounce: 11, fall: 20, width: 0.75, height: 1.25, press: 0.45, repeat: 0.16 }
const FOE = { width: 1, height: 0.75 }
const LIVES = 3
// What a frame's tree may come to before it is drawn coarser (the bound is
// 100,000 characters).
const BUDGET = 90000

// ---------- State ----------

export type Coin = { x: number; y: number; taken: boolean }
export type Foe = { kind: "beetle" | "slime"; x: number; y: number; vx: number; vy: number; dir: number; homeX: number; homeY: number; awake: boolean; grounded: boolean; dead: number; timer: number }
export type Level = {
  n: number
  length: number
  // One string per row, a character per column: "." air, "g" ground, "b"
  // brick, "q" gem block, "u" used block, "s" stone, "p" and "P" the two
  // halves of a pipe, "c" a cloud (stood on from above only).
  tiles: string[]
  coins: Coin[]
  foes: Foe[]
  flag: number
  check: number
  speed: number
}
export type Hero = {
  x: number
  y: number
  vx: number
  vy: number
  face: number
  grounded: boolean
  // Seconds since he last stood on something, for coyote time.
  air: number
  jumped: boolean
  // Game times: when the jump stops being held, when it took off, when the
  // jump key was last pressed, and until when the direction key holds.
  held: number
  lift: number
  buffer: number
  dir: number
  until: number
  walk: number
}
export type Pop = { x: number; y: number; t: number }
export type Phase = "ready" | "play" | "dead" | "clear" | "won" | "over"
export type Game = {
  level: Level
  hero: Hero
  time: number
  phase: Phase
  timer: number
  score: number
  coins: number
  lives: number
  combo: number
  passed: boolean
  cam: number
  rise: number
  pops: Pop[]
  // The first life of the run: its banner says how to play.
  isFirst: boolean
  bonus: number
}
export type State = {
  variant: Variant
  ask: number
  seed: number
  dark: boolean
  w: number
  h: number
  paused: boolean
  best: Record<Variant, number>
  game: Game
  n: number
}

type Surface = ClientSurface<State>

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

function seeded(seed: number): () => number {
  let value = seed | 0
  return () => {
    let t = (value = (value + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// A steady pseudo-random number for a place, so specks and stars stay put.
function hash(a: number, b: number): number {
  let t = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)
  t = Math.imul(t ^ (t >>> 13), 1274126177)
  return (t ^ (t >>> 16)) >>> 0
}

// ---------- The level ----------

function makeLevel(seed: number, n: number): Level {
  const rnd = seeded(seed + n * 7919)
  const length = Math.min(230, 76 + n * 16)
  const grid = Array.from({ length: ROWS }, () => new Array<string>(length).fill("."))
  const set = (col: number, row: number, ch: string) => {
    const line = grid[row]
    if (line && col >= 0 && col < length) line[col] = ch
  }
  const ground = (from: number, to: number, top = GROUND) => {
    for (let col = from; col <= to; col++) for (let row = top; row < ROWS; row++) set(col, row, "g")
  }
  const pipe = (col: number, height: number) => {
    for (let row = GROUND - height; row < GROUND; row++) {
      set(col, row, "p")
      set(col + 1, row, "P")
    }
  }
  const stone = (col: number, height: number) => {
    for (let row = GROUND - height; row < GROUND; row++) set(col, row, "s")
  }
  const coins: Coin[] = []
  const coin = (x: number, y: number) => coins.push({ x, y, taken: false })
  const foes: Foe[] = []
  const foe = (kind: Foe["kind"], x: number, y = GROUND) => foes.push({ kind, x, y, vx: 0, vy: 0, dir: -1, homeX: x, homeY: y, awake: false, grounded: true, dead: -1, timer: 0.8 })
  const pick = (low: number, high: number) => low + Math.floor(rnd() * (high - low + 1))

  // Each section starts and ends on the ground at row ten, with two tiles of
  // it before any gap, so every section can follow every other.
  const run = (col: number) => {
    const width = pick(5, 8)
    ground(col, col + width - 1)
    if (rnd() < 0.6) for (let k = 1; k < width - 1; k++) coin(col + k + 0.5, GROUND - 0.7)
    return col + width
  }
  const gap = (col: number) => {
    const wide = 2 + pick(0, Math.min(2, Math.floor(n / 2)))
    ground(col, col + 1)
    const far = col + 2 + wide
    ground(far, far + 2)
    if (rnd() < 0.7) {
      const middle = col + 2 + wide / 2
      coin(middle - 0.9, GROUND - 2)
      coin(middle, GROUND - 2.6)
      coin(middle + 0.9, GROUND - 2)
    }
    return far + 3
  }
  // A row of bricks three tiles up: a tap jump bumps it, a full one lands on it.
  const ledge = (col: number) => {
    const width = 10
    ground(col, col + width - 1)
    const size = pick(3, 5)
    const from = col + 3
    const row = GROUND - 3
    for (let k = 0; k < size; k++) set(from + k, row, "b")
    set(from + pick(0, size - 1), row, "q")
    if (size >= 4 && rnd() < 0.5) set(from + pick(0, size - 1), row, "q")
    for (let k = 0; k < size; k++) if (rnd() < 0.7) coin(from + k + 0.5, row - 0.7)
    if (n >= 2 && rnd() < 0.5) foe("beetle", col + width - 2)
    return col + width
  }
  const pipes = (col: number) => {
    const width = 11
    ground(col, col + width - 1)
    const first = n >= 2 && rnd() < 0.5 ? 3 : 2
    pipe(col + 2, first)
    const second = rnd() < 0.6
    if (second) pipe(col + 7, n >= 3 && rnd() < 0.6 ? 3 : 2)
    if (n >= 1 && second && rnd() < 0.75) foe("beetle", col + 5)
    coin(col + 3, GROUND - first - 0.8)
    return col + width
  }
  // Stone steps up and down, from the third level with a pit at the top.
  const stairs = (col: number) => {
    const tall = n >= 2 ? 3 : 2
    const pit = n >= 3 && rnd() < 0.5 ? 2 : 0
    let x = col
    ground(x, x)
    x++
    for (let height = 1; height <= tall; height++) {
      ground(x, x)
      stone(x, height)
      x++
    }
    ground(x, x)
    stone(x, tall)
    x++
    x += pit
    for (let height = tall; height >= 1; height--) {
      ground(x, x)
      stone(x, height)
      x++
    }
    ground(x, x + 1)
    if (rnd() < 0.6) coin(col + tall + 1.5, GROUND - tall - 1.4)
    return x + 2
  }
  const beetles = (col: number) => {
    const count = Math.min(3, 1 + (n >= 3 ? 1 : 0) + (rnd() < n * 0.12 ? 1 : 0))
    // Far enough apart to land between them, near enough to chain stomps.
    const width = 8 + Math.ceil(count * 2.5)
    ground(col, col + width - 1)
    for (let k = 0; k < count; k++) foe("beetle", col + 5 + k * 2.4)
    if (rnd() < 0.5) for (let k = 2; k < 5; k++) coin(col + k + 0.5, GROUND - 0.7)
    return col + width
  }
  const slime = (col: number) => {
    ground(col, col + 9)
    foe("slime", col + 6)
    coin(col + 3.5, GROUND - 0.7)
    return col + 10
  }
  // A wide gap with a cloud to hop across on.
  const clouds = (col: number) => {
    const wide = pick(5, 6)
    ground(col, col + 1)
    const start = col + 2 + Math.floor((wide - 2) / 2)
    set(start, GROUND - 2, "c")
    set(start + 1, GROUND - 2, "c")
    coin(start + 1, GROUND - 3.8)
    const far = col + 2 + wide
    ground(far, far + 2)
    return far + 3
  }
  const hill = (col: number) => {
    const width = pick(9, 12)
    ground(col, col + width - 1)
    const rise = n >= 2 && rnd() < 0.5 ? 2 : 1
    ground(col + 2, col + width - 3, GROUND - rise)
    if (n >= 1 && rnd() < 0.5) foe("beetle", col + width - 5, GROUND - rise)
    for (let k = 3; k < width - 4; k += 2) coin(col + k + 0.5, GROUND - rise - 0.7)
    return col + width
  }
  // A pit six wide with two bricks in the middle of it.
  const float = (col: number) => {
    ground(col, col + 1)
    set(col + 4, GROUND - 1, "b")
    set(col + 5, GROUND - 1, "b")
    coin(col + 5, GROUND - 2.4)
    ground(col + 8, col + 10)
    return col + 11
  }

  const kinds: [string, number, (col: number) => number][] = [
    ["run", 1.5, run],
    ["gap", 2 + n * 0.3, gap],
    ["ledge", 2, ledge],
    ["pipes", 2, pipes],
    ["stairs", 1.2, stairs],
    ["beetles", 1.4 + n * 0.3, beetles],
    ["slime", n >= 2 ? 1 + n * 0.1 : 0, slime],
    ["clouds", n >= 2 ? 1 : 0, clouds],
    ["hill", 1, hill],
    ["float", n >= 3 ? 1 : 0, float],
  ]
  ground(0, 7)
  let col = run(8)
  let last = "run"
  let check = 0
  while (col < length - 24) {
    if (check === 0 && col >= length / 2) check = col
    const choices = kinds.filter(([kind, weight]) => weight > 0 && (kind !== last || kind === "run"))
    const total = choices.reduce((sum, [, weight]) => sum + weight, 0)
    let roll = rnd() * total
    let chosen = choices[0]
    for (const choice of choices) {
      roll -= choice[1]
      if (roll <= 0) {
        chosen = choice
        break
      }
    }
    if (chosen === undefined) break
    col = chosen[2](col)
    last = chosen[0]
  }
  ground(col, length - 1)
  return { n, length, tiles: grid.map(row => row.join("")), coins, foes, flag: length - 5, check, speed: Math.min(2.8, 1.2 + n * 0.15) }
}

const tileAt = (level: Level, col: number, row: number): string => (row < 0 || row >= ROWS || col < 0 || col >= level.length ? "." : (level.tiles[row]?.[col] ?? "."))
const isSolid = (ch: string) => ch !== "." && ch !== "c"
const isFloor = (ch: string) => ch !== "."

function setTile(level: Level, col: number, row: number, ch: string): void {
  const line = level.tiles[row]
  if (line === undefined || col < 0 || col >= line.length) return
  level.tiles[row] = line.slice(0, col) + ch + line.slice(col + 1)
}

// ---------- Motion against the tiles ----------

type Body = { x: number; y: number; vx: number; vy: number }

// Moves a body (x its left edge, y its feet) one tick, across then down, in
// steps short enough that nothing tunnels through a tile. A cloud holds what
// lands on it from above and lets anything rise through it.
function moveBody(level: Level, body: Body, width: number, height: number): { hitX: boolean; landed: boolean; bumped: [number, number] | undefined } {
  let hitX = false
  let landed = false
  let bumped: [number, number] | undefined
  const steps = Math.max(1, Math.ceil((Math.max(Math.abs(body.vx), Math.abs(body.vy)) * DT) / 0.3))
  const dt = DT / steps
  for (let i = 0; i < steps; i++) {
    let nx = body.x + body.vx * dt
    const top = Math.floor(body.y - height + EPS)
    const bottom = Math.floor(body.y - EPS)
    if (body.vx > 0) {
      const col = Math.floor(nx + width - EPS)
      for (let row = top; row <= bottom; row++) {
        if (isSolid(tileAt(level, col, row))) {
          nx = col - width
          body.vx = 0
          hitX = true
          break
        }
      }
    } else if (body.vx < 0) {
      const col = Math.floor(nx + EPS)
      for (let row = top; row <= bottom; row++) {
        if (isSolid(tileAt(level, col, row))) {
          nx = col + 1
          body.vx = 0
          hitX = true
          break
        }
      }
    }
    // The level's two ends are walls.
    if (nx < 0 || nx > level.length - width) {
      nx = clamp(nx, 0, level.length - width)
      body.vx = 0
      hitX = true
    }
    body.x = nx
    let ny = body.y + body.vy * dt
    const left = Math.floor(body.x + EPS)
    const right = Math.floor(body.x + width - EPS)
    if (body.vy >= 0) {
      const row = Math.floor(ny)
      if (body.y <= row + 0.05) {
        for (let col = left; col <= right; col++) {
          if (isFloor(tileAt(level, col, row))) {
            ny = row
            body.vy = 0
            landed = true
            break
          }
        }
      }
    } else {
      const row = Math.floor(ny - height)
      const middle = Math.floor(body.x + width / 2)
      for (const col of [middle, left, right]) {
        if (isSolid(tileAt(level, col, row))) {
          ny = row + 1 + height
          body.vy = 0
          bumped ??= [col, row]
          break
        }
      }
    }
    body.y = ny
  }
  return { hitX, landed, bumped }
}

// ---------- The game ----------

function newHero(x: number, y = GROUND): Hero {
  return { x, y, vx: 0, vy: 0, face: 1, grounded: true, air: 0, jumped: false, held: -1, lift: -9, buffer: -9, dir: 0, until: -1, walk: 0 }
}

function newGame(seed: number, n: number): Game {
  const level = makeLevel(seed, n)
  return { level, hero: newHero(2), time: 0, phase: "ready", timer: 0, score: 0, coins: 0, lives: LIVES, combo: 0, passed: false, cam: 0, rise: 0, pops: [], isFirst: true, bonus: 0 }
}

function follow(g: Game, viewWide: number, isSnap: boolean): void {
  const center = g.hero.x + MOVE.width / 2
  if (isSnap) g.cam = center - viewWide * 0.4
  else if (center - g.cam > viewWide * 0.5) g.cam = center - viewWide * 0.5
  else if (center - g.cam < viewWide * 0.3) g.cam = center - viewWide * 0.3
  g.cam = clamp(g.cam, 0, Math.max(0, g.level.length - viewWide))
}

function respawn(g: Game, viewWide: number): void {
  const at = g.passed && g.level.check > 0 ? g.level.check + 0.1 : 2
  g.hero = newHero(at)
  g.pops = []
  g.combo = 0
  for (const foe of g.level.foes) {
    if (foe.dead >= 0) continue
    foe.x = foe.homeX
    foe.y = foe.homeY
    foe.vx = 0
    foe.vy = 0
    foe.dir = -1
    foe.awake = false
    foe.grounded = true
    foe.timer = 0.8
  }
  follow(g, viewWide, true)
}

function nextLevel(st: State, g: Game, viewWide: number): void {
  g.level = makeLevel(st.seed, g.level.n + 1)
  g.passed = false
  g.rise = 0
  g.bonus = 0
  respawn(g, viewWide)
  g.phase = "play"
}

function gain(st: State, g: Game, points: number, isCoin: boolean): void {
  g.score += points
  if (isCoin) {
    g.coins++
    if (g.coins % 50 === 0) g.lives++
  }
  st.best[st.variant] = Math.max(st.best[st.variant], g.score)
}

function die(g: Game, isPopped: boolean): void {
  g.phase = "dead"
  g.timer = 1.1
  g.hero.vx = 0
  g.hero.vy = isPopped ? -13 : 0
}

function takeoff(g: Game): void {
  const hero = g.hero
  hero.vy = -MOVE.leap
  hero.held = g.time + MOVE.tap
  hero.lift = g.time
  hero.grounded = false
  hero.jumped = true
  hero.buffer = -9
}

// One tick of play.
function step(st: State, g: Game): void {
  const viewWide = st.w / T
  g.time += DT
  const hero = g.hero
  const level = g.level
  for (const pop of g.pops) pop.t += DT
  g.pops = g.pops.filter(pop => pop.t < 0.4)
  if (g.phase === "dead") {
    hero.vy = Math.min(MOVE.fall, hero.vy + MOVE.gravity * DT)
    hero.y += hero.vy * DT
    g.timer -= DT
    if (g.timer <= 0) {
      g.lives--
      g.isFirst = false
      if (g.lives <= 0) g.phase = "over"
      else {
        respawn(g, viewWide)
        g.phase = "ready"
      }
    }
    return
  }
  if (g.phase === "clear") {
    g.timer -= DT
    g.rise = Math.min(1, g.rise + DT / 0.9)
    hero.vx = 0
    hero.vy = Math.min(MOVE.fall, hero.vy + MOVE.gravity * DT)
    hero.grounded = moveBody(level, hero, MOVE.width, MOVE.height).landed
    if (g.timer <= 0) g.phase = "won"
    return
  }
  if (g.phase !== "play") return

  // Run: toward the held direction, braking without one.
  const dir = g.time < hero.until ? hero.dir : 0
  const target = dir * MOVE.run
  const accel = hero.grounded ? (dir === 0 ? MOVE.stop : MOVE.accel) : MOVE.air
  if (hero.vx < target) hero.vx = Math.min(target, hero.vx + accel * DT)
  else if (hero.vx > target) hero.vx = Math.max(target, hero.vx - accel * DT)
  if (dir !== 0) hero.face = dir

  // Jump: a press a moment before landing counts, and so does leaving a
  // ledge a moment ago.
  if (g.time - hero.buffer <= MOVE.buffer && !hero.jumped && (hero.grounded || hero.air <= MOVE.coyote)) takeoff(g)
  const gravity = g.time < hero.held && hero.vy < 0 ? MOVE.low : MOVE.gravity
  hero.vy = Math.min(MOVE.fall, hero.vy + gravity * DT)

  const previous = hero.y
  const result = moveBody(level, hero, MOVE.width, MOVE.height)
  hero.grounded = result.landed
  if (hero.grounded) {
    hero.air = 0
    hero.jumped = false
    g.combo = 0
  } else hero.air += DT
  hero.walk += Math.abs(hero.vx) * DT
  if (result.bumped) {
    hero.held = -1
    const [col, row] = result.bumped
    if (tileAt(level, col, row) === "q") {
      setTile(level, col, row, "u")
      g.pops.push({ x: col + 0.5, y: row - 0.2, t: 0 })
      gain(st, g, 10, true)
    }
  }

  for (const coin of level.coins) {
    if (coin.taken) continue
    if (hero.x + MOVE.width > coin.x - 0.35 && hero.x < coin.x + 0.35 && hero.y > coin.y - 0.4 && hero.y - MOVE.height < coin.y + 0.4) {
      coin.taken = true
      gain(st, g, 10, true)
    }
  }

  for (const foe of level.foes) {
    stepFoe(level, foe, hero, viewWide)
    if (foe.dead >= 0 || g.phase !== "play") continue
    const overlaps = hero.x + MOVE.width - 0.08 > foe.x + 0.06 && hero.x + 0.08 < foe.x + FOE.width - 0.06 && hero.y > foe.y - FOE.height && hero.y - MOVE.height < foe.y
    if (!overlaps) continue
    if (hero.vy > 0 && previous <= foe.y - FOE.height + 0.45) {
      // A stomp: the foe flattens and he bounces, higher with another press.
      foe.dead = 0
      hero.vy = -MOVE.bounce
      hero.y = foe.y - FOE.height
      hero.grounded = false
      hero.jumped = true
      hero.lift = g.time
      hero.held = g.time + 0.05
      gain(st, g, 50 * 2 ** Math.min(4, g.combo), false)
      g.combo++
    } else die(g, true)
  }
  // A flattened foe lies a moment, then is gone.
  level.foes = level.foes.filter(foe => foe.dead < 0.5)
  if (g.phase !== "play") return

  if (hero.y - MOVE.height > ROWS) {
    die(g, false)
    return
  }
  if (!g.passed && level.check > 0 && hero.x >= level.check) g.passed = true
  if (hero.x + MOVE.width / 2 >= level.flag + 0.3) {
    g.phase = "clear"
    g.timer = 1.4
    g.bonus = 200 + 50 * level.n
    gain(st, g, g.bonus, false)
  }
  follow(g, viewWide, false)
}

function stepFoe(level: Level, foe: Foe, hero: Hero, viewWide: number): void {
  if (foe.dead >= 0) {
    foe.dead += DT
    return
  }
  // Foes wait off screen, so each meets the hero where the level put it.
  if (!foe.awake) {
    if (Math.abs(foe.x - hero.x) < viewWide / 2 + 3) foe.awake = true
    else return
  }
  if (foe.kind === "beetle") {
    foe.vx = foe.dir * level.speed
    if (foe.grounded) {
      const ahead = foe.dir > 0 ? Math.floor(foe.x + FOE.width + 0.05) : Math.floor(foe.x - 0.05)
      if (!isFloor(tileAt(level, ahead, Math.round(foe.y)))) {
        foe.dir = -foe.dir
        foe.vx = -foe.vx
      }
    }
  } else if (foe.grounded) {
    foe.vx = 0
    foe.timer -= DT
    if (foe.timer <= 0) {
      foe.timer = 1.1 - Math.min(0.5, level.n * 0.05)
      foe.vy = -12
      const toward = hero.x < foe.x ? -1.6 : 1.6
      const lands = Math.floor(foe.x + FOE.width / 2 + toward * 0.45)
      foe.vx = isFloor(tileAt(level, lands, Math.round(foe.y))) ? toward : 0
    }
  }
  foe.vy = Math.min(MOVE.fall, foe.vy + MOVE.gravity * DT)
  const result = moveBody(level, foe, FOE.width, FOE.height)
  if (result.hitX && foe.kind === "beetle") foe.dir = -foe.dir
  foe.grounded = result.landed
  if (foe.y > ROWS + 2) foe.dead = 9
}

// ---------- Input ----------

const LEFT = new Set(["left", "a", "h"])
const RIGHT = new Set(["right", "d", "l"])
const JUMP = new Set([" ", "space", "up", "w", "k"])
const STOP = new Set(["down", "s", "j"])

function moveKey(g: Game, dir: number): void {
  const hero = g.hero
  // A press while the same direction still holds is a key repeat: it keeps
  // him going a short while, so he stops soon after the key comes up.
  const isRepeat = hero.dir === dir && g.time < hero.until
  hero.dir = dir
  hero.until = isRepeat ? Math.max(hero.until, g.time + MOVE.repeat) : g.time + MOVE.press
}

function jumpKey(g: Game): void {
  const hero = g.hero
  if (!hero.grounded && hero.jumped && hero.vy < 0 && g.time - hero.lift < MOVE.hold) {
    hero.held = hero.lift + MOVE.hold
    return
  }
  hero.buffer = g.time
}

function onKey(st: State, e: ClientKeyEvent): boolean {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const g = st.game
  const viewWide = st.w / T
  // Too small a pane draws no level, so it takes no keys.
  if (st.w < MIN_COLUMNS || st.h < MIN_ROWS) return false
  if (key === "r") {
    st.seed++
    st.game = newGame(st.seed, 1)
    follow(st.game, viewWide, true)
    st.paused = false
    return true
  }
  if (key === "p") {
    if (g.phase !== "play" && g.phase !== "clear" && g.phase !== "dead") return false
    st.paused = !st.paused
    return true
  }
  if (st.paused) return false
  const dir = LEFT.has(key) ? -1 : RIGHT.has(key) ? 1 : 0
  const isJump = JUMP.has(key)
  const isStop = STOP.has(key)
  if (dir === 0 && !isJump && !isStop && key !== "return") return false
  if (g.phase === "over" || g.phase === "dead" || g.phase === "clear") return false
  if (g.phase === "won") nextLevel(st, g, viewWide)
  if (g.phase === "ready") g.phase = "play"
  if (dir !== 0) moveKey(g, dir)
  if (isStop) {
    g.hero.dir = 0
    g.hero.until = -1
  }
  if (isJump) jumpKey(g)
  return true
}

// ---------- Drawing in cells (from play-client.ts) ----------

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

// Each cell a "▀": its ink the upper pixel, its ground the lower. Coarse, a
// cell takes its lower pixel alone, which keeps a busy frame in bounds.
function blit(c: Canvas, p: Pixels, top: number, isCoarse: boolean): void {
  for (let row = 0; row * 2 < p.h; row++) {
    for (let x = 0; x < p.w; x++) {
      const upper = p.color[row * 2 * p.w + x] ?? ""
      const lower = p.color[(row * 2 + 1) * p.w + x] ?? upper
      if (isCoarse || upper === lower) put(c, x, top + row, " ", "", lower)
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

// One Text per row, one span per run of cells that look alike. Gives up
// (undefined) once the tree passes `budget` characters.
function render(surface: Surface, c: Canvas, ground: string, budget: number): RenderElement | undefined {
  if (desktops.has(surface)) return boxes(surface, c, ground, budget)
  const { Box, Text } = surface.elements
  const rows: RenderElement[] = []
  let size = 0
  for (let y = 0; y < c.h; y++) {
    const spans: RenderElement[] = []
    let text = ""
    let fg = ""
    let bg = ""
    let bold = false
    const flush = () => {
      if (text === "") return
      spans.push(Text({ ...(fg === "" ? {} : { color: fg }), backgroundColor: bg, ...(bold ? { bold: true } : {}), children: text }))
      size += 80 + text.length * 3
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
    if (size > budget) return undefined
    rows.push(Text({ mono: true, wrap: "clip", children: spans }))
  }
  return Box({ flexDirection: "column", backgroundColor: ground, children: rows })
}

// ---------- The palettes ----------

// The backdrop's pixel palette, light then dark, by the key its sprites use.
const PIXEL: Record<string, readonly [string, string]> = {
  k: ["#2a2036", "#140e1d"],
  w: ["#ffffff", "#f2f0ff"],
  p: ["#f7eed8", "#e9dfc6"],
  c: ["#25a593", "#2bb3a0"],
  s: ["#f6c59d", "#eab48a"],
  h: ["#6b3f27", "#5e3722"],
  r: ["#e6483c", "#e2493e"],
  y: ["#f6bb33", "#eeb02c"],
  z: ["#c8891d", "#b77b18"],
  n: ["#3b4c8e", "#4255a0"],
  o: ["#2b376a", "#303d78"],
  v: ["#7b50d2", "#8a62e0"],
  u: ["#ad8df2", "#b79bf6"],
  e: ["#2c2046", "#21183a"],
  g: ["#45c995", "#3fbf8c"],
  j: ["#a8f2d4", "#9be6c8"],
  i: ["#238a68", "#207d5e"],
  a: ["#f7c432", "#f5c02c"],
  l: ["#fff1a6", "#fff0a0"],
  x: ["#c3841a", "#b87a14"],
  G: ["#5cc24c", "#2f8a45"],
  H: ["#a8e86a", "#4fae5c"],
  J: ["#3a9238", "#22693a"],
  D: ["#c9874c", "#6e4a39"],
  E: ["#a8683a", "#5a3b2e"],
  F: ["#7c4628", "#3f2920"],
  B: ["#d2623c", "#97452d"],
  C: ["#f2946a", "#b95f40"],
  M: ["#88371f", "#5a2617"],
  R: ["#ffe38a", "#f4d27a"],
  S: ["#b4781a", "#8f5c14"],
  T: ["#fff7d6", "#fff0c4"],
  U: ["#a2805e", "#6f5846"],
  V: ["#c9a882", "#8c735c"],
  W: ["#6a4e36", "#46352a"],
  K: ["#aeb0c2", "#6e7088"],
  L: ["#d9dae6", "#9496ac"],
  N: ["#73758c", "#484a5e"],
  O: ["#da8d4a", "#b16c34"],
  P: ["#f9c48e", "#d99a60"],
  Y: ["#9c5a2a", "#7a421e"],
  Z: ["#5c2f14", "#3d1e0c"],
  "0": ["#ffffff", "#5b6394"],
  "1": ["#d3ecfa", "#454c7a"],
  "9": ["#e8e8f0", "#c9c9d8"],
  "!": ["#9a9aae", "#7c7c92"],
  "#": ["#f2c040", "#e8b434"],
  $: ["#ee5562", "#e04c5a"],
  "%": ["#a8e0ff", "#283464"],
  "&": ["#c4ecff", "#323c70"],
  "*": ["#92d6ff", "#1b2350"],
  "+": ["#a6dcb4", "#28365e"],
  ",": ["#7cc58e", "#233f4f"],
  "/": ["#ffffff", "#fff6d0"],
  "^": ["#fff0a0", "#f2efdc"],
}

// The flat scene's own colors, day by light and dusk by dark; anything it
// does not name comes from the pixel palette, as in the backdrop.
const FLAT: Record<string, readonly [string, string]> = {
  sky0: ["#86c8ee", "#0f1638"],
  sky1: ["#e3f4fb", "#3a336c"],
  cl: ["#ffffff", "#47517f"],
  h1: ["#c3e6cb", "#2a3c66"],
  h2: ["#98d5a7", "#22485b"],
  h3: ["#82c894", "#1d3e51"],
  gr: ["#6cc35a", "#3a9a5c"],
  gd: ["#4fa547", "#2b7a4b"],
  dt: ["#d39762", "#614838"],
  dp: ["#b97d4f", "#4d392d"],
  pit: ["#5a3f33", "#1b1420"],
  br: ["#d9714a", "#9a4d35"],
  bl: ["#f09a72", "#b56445"],
  bm: ["#a9503a", "#6d3424"],
  gb: ["#f5b93a", "#d9a032"],
  gh: ["#ffe08a", "#f3d27a"],
  gs: ["#c98a20", "#a06c16"],
  sp: ["#ffffff", "#fff6dc"],
  ub: ["#b59c80", "#7a6852"],
  ud: ["#8f785f", "#5a4a3a"],
  st: ["#b9bdcc", "#6d7188"],
  sl: ["#dcdfe8", "#8d91a8"],
  sd: ["#8e92a6", "#51546b"],
  cp: ["#d98c4f", "#b8723c"],
  ch: ["#f7c391", "#dc9a60"],
  cd: ["#a9612f", "#80461f"],
  pole: ["#eceef4", "#cfd2de"],
  wood: ["#a3653a", "#7d4a28"],
  sun: ["#ffefa8", "#f2ecd8"],
  hud: ["#1d2838", "#0a0e1c"],
}

function paletteOf(flat: boolean, dark: boolean): (key: string) => string {
  const side = dark ? 1 : 0
  const cache = new Map<string, string>()
  return key => {
    let hex = cache.get(key)
    if (hex === undefined) {
      hex = ((flat ? FLAT[key] : undefined) ?? PIXEL[key] ?? FLAT[key] ?? ["#ff00ff", "#ff00ff"])[side]
      cache.set(key, hex)
    }
    return hex
  }
}

function mix(a: string, b: string, share: number): string {
  const channel = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)
  let out = "#"
  for (let i = 0; i < 3; i++) out += Math.round(channel(a, i) + (channel(b, i) - channel(a, i)) * share).toString(16).padStart(2, "0")
  return out
}

// ---------- The cast, in pixels ----------

// The hero side on, facing right, three pixels by five: pom-pom and cap,
// face with an eye, scarf, coat shaded at his back, and his legs.
const HERO_TOP = [
  ["p", "c", "c"],
  ["h", "s", "k"],
  ["r", "r", "r"],
  ["z", "y", "y"],
]
const LEGS = { stand: ["n", ".", "o"], apart: ["n", ".", "n"], together: [".", "n", "."], tuck: ["n", "n", "."] }
const BEETLE = [
  [".", "v", "u", "."],
  ["v", "w", "w", "v"],
]
const SLIME = [
  [".", "j", "g", "."],
  ["g", "k", "k", "g"],
  ["i", "i", "i", "i"],
]

// ---------- Drawing the level ----------

const UI = { ink: "#f4f1ea", dim: "#b9bfd0" }

function drawPlatformer(c: Canvas, st: State, top: number, rows: number, isCoarse: boolean): void {
  const g = st.game
  const flat = st.variant === "flat"
  const color = paletteOf(flat, st.dark)
  const pw = c.w
  const ph = rows * 2
  const p = pixels(pw, ph, color(flat ? "sky1" : "&"))
  const hero = g.hero
  const level = g.level
  const tall = ROWS * T
  const lift = ph >= tall ? ph - tall : 0
  const camY = ph >= tall ? 0 : clamp(hero.y - 1 - (ph / T) * 0.55, 0, ROWS - ph / T)
  const sx = (wx: number) => Math.round((wx - g.cam) * T)
  const sy = (wy: number) => Math.round((wy - camY) * T) + lift
  const horizon = sy(GROUND)
  const dot = (x: number, y: number, key: string) => plot(p, x, y, color(key))

  // The sky: dithered bands in pixel, a smooth fall of color in flat.
  for (let y = 0; y < Math.min(ph, horizon + 2); y++) {
    const share = horizon <= 0 ? 1 : y / horizon
    if (flat) {
      const tone = mix(color("sky0"), color("sky1"), Math.min(1, Math.round(share * 7) / 7))
      for (let x = 0; x < pw; x++) plot(p, x, y, tone)
      continue
    }
    for (let x = 0; x < pw; x++) {
      const checker = ((x >> 1) + y) % 2 === 0
      const key = share < 0.42 ? "*" : share < 0.48 ? (checker ? "*" : "%") : share < 0.72 ? "%" : share < 0.78 ? (checker ? "%" : "&") : "&"
      dot(x, y, key)
    }
  }
  // Stars at night, and the sun (or the moon) in a corner.
  if (st.dark) {
    for (let y = 0; y < horizon * 0.5; y++) for (let x = 0; x < pw; x++) if (hash(x + Math.floor(g.cam * T * 0.1), y) % 53 === 0) dot(x, y, "/")
  }
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (dx * dx + dy * dy <= 5) dot(pw - 8 + dx, 4 + dy, flat ? "sun" : "^")

  // Clouds drift past slowly, and two ranges of hills behind the level.
  const drift = g.cam * T * 0.3
  for (let i = Math.floor(drift / 47) - 1; i <= Math.floor((drift + pw) / 47) + 1; i++) {
    const left = i * 47 - drift + (hash(i, 3) % 20)
    const height = 4 + (hash(i, 7) % 3) * 3
    if (height + 4 > horizon - 12) continue
    for (let dx = 0; dx < 11; dx++) {
      const bump = dx > 2 && dx < 8 ? 1 : 0
      for (let dy = -bump; dy < 2; dy++) dot(left + dx, height + dy, flat ? "cl" : dy === 1 ? "1" : "0")
    }
  }
  const hills = (share: number, period: number, bumps: readonly (readonly [number, number, number])[], key: string, isStepped: boolean) => {
    const scale = clamp(horizon / 34, 0.4, 1.4)
    for (let x = 0; x < pw; x++) {
      const world = (((x + g.cam * T * share) % period) + period) % period
      let rise = 0
      for (const [center, radius, height] of bumps) {
        for (const shift of [-period, 0, period]) {
          const along = (world - center - shift) / radius
          if (Math.abs(along) < 1) rise = Math.max(rise, height * Math.sqrt(1 - along * along))
        }
      }
      rise *= scale
      if (isStepped) rise = Math.round(rise / 2) * 2
      for (let y = Math.round(horizon - rise); y < horizon + 2; y++) dot(x, y, key)
    }
  }
  hills(0.25, 170, [[20, 34, 13], [80, 44, 18], [140, 30, 10]], flat ? "h1" : "+", !flat)
  hills(0.5, 130, [[35, 26, 8], [95, 32, 11]], flat ? "h2" : ",", !flat)
  if (flat) hills(0.5, 130, [[60, 16, 4]], "h3", false)

  // Gaps fall away into the dark.
  const first = Math.floor(g.cam) - 1
  const last = Math.ceil(g.cam + pw / T) + 1
  for (let col = first; col <= last; col++) {
    if (col < 0 || col >= level.length || tileAt(level, col, ROWS - 1) !== ".") continue
    for (let y = horizon + 2; y < ph; y++) for (let x = sx(col); x < sx(col + 1); x++) dot(x, y, flat ? "pit" : "F")
  }

  for (let col = first; col <= last; col++) {
    for (let row = 0; row < ROWS; row++) {
      const ch = tileAt(level, col, row)
      if (ch === ".") continue
      const left = sx(col)
      const up = sy(row)
      for (let ly = 0; ly < T; ly++) {
        for (let lx = 0; lx < T; lx++) {
          const key = tilePixel(level, ch, col, row, lx, ly, flat, g.time)
          if (key !== "") dot(left + lx, up + ly, key)
        }
      }
    }
  }

  // The checkpoint post, grey until he passes it, and the flag at the end,
  // its pennant rising when he gets there.
  if (level.check > 0) {
    const x = sx(level.check + 0.5)
    for (let y = horizon - 9; y < horizon; y++) dot(x, y, flat ? "wood" : "W")
    const pennant = g.passed ? (flat ? "gr" : "G") : flat ? "st" : "!"
    for (const [dx, dy] of [[1, -9], [2, -9], [1, -8]] as const) dot(x + dx, horizon + dy, pennant)
  }
  const pole = sx(level.flag + 0.5)
  const poleTop = Math.max(2, horizon - 7 * T)
  for (let y = poleTop; y < horizon; y++) {
    dot(pole, y, flat ? "pole" : "9")
    if (!flat) dot(pole + 1, y, "!")
  }
  for (let dx = -1; dx <= 1; dx++) dot(pole + dx, poleTop - 1, "#")
  dot(pole, poleTop - 2, "#")
  const flagY = Math.round(horizon - 5 - g.rise * (horizon - 5 - (poleTop + 1)))
  for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3 - dy; dx++) dot(pole + (flat ? 1 : 2) + dx, flagY + dy, "$")

  for (const coin of level.coins) {
    if (!coin.taken) drawCoin(dot, sx(coin.x) - 1, sy(coin.y) - 1, Math.floor(g.time * 6 + coin.x * 1.7) % 4)
  }
  for (const pop of g.pops) drawCoin(dot, sx(pop.x) - 1, sy(pop.y - pop.t * 5) - 1, Math.floor(pop.t * 14) % 4)

  for (const foe of level.foes) {
    const left = sx(foe.x)
    const bottom = sy(foe.y)
    if (foe.dead >= 0) {
      for (let dx = 0; dx < 4; dx++) dot(left + dx, bottom - 1, foe.kind === "beetle" ? "v" : "g")
      continue
    }
    if (foe.kind === "beetle") {
      BEETLE.forEach((line, dy) => line.forEach((key, dx) => key !== "." && dot(left + dx, bottom - 3 + dy, key)))
      const legs = Math.floor(g.time * 6 + foe.homeX) % 2 === 0 ? [0, 3] : [1, 2]
      for (const dx of legs) dot(left + dx, bottom - 1, "e")
    } else {
      // Squat just before a hop.
      const isSquat = foe.grounded && foe.timer < 0.25
      SLIME.forEach((line, dy) => line.forEach((key, dx) => key !== "." && (dy > 0 || !isSquat) && dot(left + dx, bottom - 3 + dy, key)))
    }
  }

  drawHero(dot, sx(hero.x), sy(hero.y), hero, g.phase === "dead")
  blit(c, p, top, isCoarse)
}

function drawCoin(dot: (x: number, y: number, key: string) => void, x: number, y: number, frame: number): void {
  if (frame === 2) {
    for (let dy = 0; dy < 3; dy++) dot(x + 1, y + dy, "x")
    return
  }
  const face = [
    ["l", "a"],
    ["a", "a"],
    ["a", "x"],
  ]
  face.forEach((line, dy) => line.forEach((key, dx) => dot(x + dx, y + dy, key)))
}

function drawHero(dot: (x: number, y: number, key: string) => void, left: number, bottom: number, hero: Hero, isDown: boolean): void {
  const legs = !hero.grounded ? LEGS.tuck : Math.abs(hero.vx) < 0.5 ? LEGS.stand : Math.floor(hero.walk * 2.2) % 2 === 0 ? LEGS.apart : LEGS.together
  const sprite = [...HERO_TOP, legs]
  sprite.forEach((line, dy) => {
    line.forEach((key, dx) => {
      if (key === ".") return
      const x = hero.face < 0 ? left + 2 - dx : left + dx
      // Knocked out, he tumbles upside down.
      const y = isDown ? bottom - 1 - dy : bottom - 5 + dy
      dot(x, y, key)
    })
  })
}

// The pixel at (lx, ly) of a tile, by its kind and its neighbours; "" leaves
// what is behind it.
function tilePixel(level: Level, ch: string, col: number, row: number, lx: number, ly: number, flat: boolean, time: number): string {
  const speck = hash(col * 4 + lx, row * 4 + ly)
  if (ch === "g") {
    const isTop = tileAt(level, col, row - 1) !== "g"
    if (flat) {
      if (isTop && ly === 0) return "gr"
      if (isTop && ly === 1) return (col * 4 + lx) % 4 < 2 ? "gr" : "gd"
      return speck % 11 === 0 ? "dp" : "dt"
    }
    if (isTop && ly === 0) return (col * 4 + lx) % 3 === 0 ? "H" : "G"
    if (isTop && ly === 1) return hash(col * 4 + lx, 1) % 3 === 0 ? "J" : "G"
    return speck % 9 === 0 ? "E" : speck % 13 === 0 ? "F" : "D"
  }
  if (ch === "b") {
    if (flat) return lx === 3 || ly === 3 ? "bm" : ly === 0 ? "bl" : "br"
    if (ly === 0) return "C"
    if (ly === 3) return "M"
    return lx === (row % 2 === 0 ? 0 : 2) ? "M" : "B"
  }
  if (ch === "q") {
    const isGlint = (time * 1.5 + col * 0.37) % 2 < 0.25
    if (flat) {
      if (ly === 0) return "gh"
      if (ly === 3 || lx === 3) return "gs"
      return lx === 1 && ly === 1 ? "sp" : "gb"
    }
    if (lx === 0 || ly === 0) return "R"
    if (lx === 3 || ly === 3) return "S"
    if (lx === 1 && ly === 1) return isGlint ? "w" : "T"
    return lx === 2 && ly === 2 ? "R" : "T"
  }
  if (ch === "u") {
    if (flat) return lx === 3 || ly === 3 ? "ud" : "ub"
    return lx === 0 || ly === 0 ? "V" : lx === 3 || ly === 3 ? "W" : "U"
  }
  if (ch === "s") {
    if (flat) return ly === 0 ? "sl" : lx === 3 || ly === 3 ? "sd" : "st"
    return lx === 0 || ly === 0 ? "L" : lx === 3 || ly === 3 ? "N" : "K"
  }
  if (ch === "p" || ch === "P") {
    const across = (ch === "p" ? 0 : 4) + lx
    const isLip = !"pP".includes(tileAt(level, col, row - 1)) && ly < 2
    const lip = flat ? ["cd", "ch", "ch", "cp", "cp", "cp", "cd", "cd"] : ["Z", "P", "P", "O", "O", "Y", "Y", "Z"]
    const body = flat ? ["", "cd", "ch", "cp", "cp", "cp", "cd", ""] : ["", "Z", "P", "O", "O", "Y", "Z", ""]
    return (isLip ? lip : body)[across] ?? ""
  }
  if (ch === "c") {
    if (ly === 3) return ""
    const isEnd = (lx === 0 && tileAt(level, col - 1, row) !== "c") || (lx === 3 && tileAt(level, col + 1, row) !== "c")
    if (isEnd && ly !== 1) return ""
    return flat ? (ly === 2 ? "h1" : "cl") : ly === 2 ? "1" : "0"
  }
  return ""
}

// ---------- The frame ----------

// The keys, longest first: the bottom row shows the first that fits.
const HINTS = ["←→ or A D run · space ↑ W jump, again mid-air goes higher · p pause · r new", "←→ AD run · space ↑ W jump (again: higher) · p · r", "←→ run · space jump · p · r"]

function bannerOf(st: State): string | undefined {
  const g = st.game
  if (st.paused) return "paused · p resumes"
  if (g.phase === "ready") return g.isFirst ? `level ${g.level.n} · ←→ run, space jumps · a key starts` : `${g.lives} ${g.lives === 1 ? "life" : "lives"} left · a key goes on`
  if (g.phase === "won") return `level ${g.level.n} clear · +${g.bonus} · a key starts level ${g.level.n + 1}`
  if (g.phase === "over") return `game over · ${g.score} points · r plays again`
  return undefined
}

function frame(st: State, isCoarse: boolean): Canvas {
  const hud = paletteOf(true, st.dark)("hud")
  const c = canvas(st.w, st.h, hud)
  if (st.w < MIN_COLUMNS || st.h < MIN_ROWS) {
    smallNote("Make the pane a little bigger to play.", st.w, st.h).forEach((line, y) => write(c, 0, y, line, UI.ink))
    return c
  }
  const g = st.game
  const name = NAMES[st.variant]
  write(c, 1, 0, name, UI.ink, hud, true)
  const parts = [`level ${g.level.n}`, `lives ${g.lives}`, `${g.coins} coins`, `${g.score}`, `best ${st.best[st.variant]}`]
  while (parts.length > 0 && name.length + 3 + parts.join("  ").length > st.w) parts.shift()
  const said = parts.join("  ")
  write(c, st.w - said.length - 1, 0, said, UI.dim, hud)
  const rows = st.h - 2
  drawPlatformer(c, st, 1, rows, isCoarse)
  const text = bannerOf(st)
  if (text !== undefined) banner(c, 1, rows, text)
  const hint = HINTS.find(each => each.length <= st.w) ?? HINTS[HINTS.length - 1] ?? ""
  write(c, 0, st.h - 1, hint.slice(0, st.w), UI.dim, hud)
  return c
}

function draw(surface: Surface, st: State): RenderElement {
  const hud = paletteOf(true, st.dark)("hud")
  // A busy frame in full pixels could pass the tree's bound; drawn coarse,
  // each cell keeps its lower pixel.
  return render(surface, frame(st, false), hud, BUDGET) ?? render(surface, frame(st, true), hud, Infinity) ?? surface.elements.Text({ children: "" })
}

// ---------- The clock ----------

const isMoving = (st: State) => st.game.phase === "play" || st.game.phase === "dead" || st.game.phase === "clear"

function cadence(st: State, surface: Surface): number {
  if (!surface.isWindowFocused || st.paused || st.w < MIN_COLUMNS || st.h < MIN_ROWS) return 0
  return isMoving(st) ? TICK_MS : 0
}

const clocks = new WeakMap<object, { ms: number; stop: () => void }>()

function sync(surface: Surface, st: State): void {
  const ms = cadence(st, surface)
  const running = clocks.get(surface)
  if (running?.ms === ms) return
  running?.stop()
  clocks.delete(surface)
  if (ms > 0) clocks.set(surface, { ms, stop: surface.every(ms, () => act(surface, s => tick(s, surface))) })
}

function tick(st: State, surface: Surface): boolean {
  if (!surface.isWindowFocused || st.paused || !isMoving(st)) return false
  step(st, st.game)
  return true
}

// Applies a change and draws it; the state is copied first if the surface
// handed it over frozen.
function act(surface: Surface, change: (st: State) => boolean): void {
  const current = surface.state
  if (current === undefined) return
  const st: State = Object.isFrozen(current) ? (JSON.parse(JSON.stringify(current)) as State) : current
  if (!change(st)) return
  const next = { ...st, n: st.n + 1 }
  surface.setState(next)
  sync(surface, next)
}

// ---------- The module ----------

type Asked = { variant: Variant; ask: number; seed: number | undefined; dark: boolean }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { game?: unknown; scene?: unknown; ask?: unknown; seed?: unknown; dark?: unknown }) : {}
  const fromScene: Variant = typeof p.scene === "string" && p.scene.endsWith("flat") ? "flat" : "pixel"
  const variant = VARIANTS.find(each => each === p.game) ?? fromScene
  return { variant, ask: typeof p.ask === "number" ? p.ask : 0, seed: typeof p.seed === "number" ? p.seed : undefined, dark: p.dark === true }
}

function regionOf(props: JsonValue, surface: Surface): [number, number] {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 72
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 24
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

const Platformer: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let st = surface.state
  if (st === undefined) {
    const seed = asked.seed ?? freshSeed()
    st = { variant: asked.variant, ask: asked.ask, seed, dark: asked.dark, w, h, paused: false, best: { pixel: 0, flat: 0 }, game: newGame(seed, 1), n: 0 }
    follow(st.game, w / T, true)
    surface.onKey(e => act(surface, s => onKey(s, e)))
    surface.setState(st)
  } else if (asked.ask !== st.ask || asked.variant !== st.variant || w !== st.w || h !== st.h || asked.dark !== st.dark) {
    // Play pressed again starts over; a new size or look keeps the run, as
    // the level is laid out in tiles, not in cells.
    const next = JSON.parse(JSON.stringify(st)) as State
    if (asked.ask !== next.ask || asked.variant !== next.variant) {
      next.ask = asked.ask
      next.variant = asked.variant
      next.seed++
      next.game = newGame(next.seed, 1)
      next.paused = false
    }
    next.w = w
    next.h = h
    next.dark = asked.dark
    follow(next.game, w / T, true)
    next.n++
    st = next
    surface.setState(st)
  }
  sync(surface, st)
  return draw(surface, st)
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

export default Platformer
