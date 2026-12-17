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

// The Element lab backdrop (src/themes/elements.ts), played: a falling-element
// sandbox with heat, reactions and circuits, in the genre of the powder toys.
//
// Matter. Every pixel holds one material and a temperature. Powders (sand,
// salt) fall and pile; liquids (water, oil, acid, lava, and the salt water
// that salt makes) fall, spread and layer by weight; gases (steam, smoke,
// fire) rise; solids (stone, wood, metal, glass, ice) stay put. Heat flows
// between pixels that share a side, faster through metal than through air,
// and a difference too small to move a degree stays, so a world comes to
// rest. The reactions: water on lava makes stone and steam; fire burns wood
// and oil to smoke; water puts fire out; acid eats metal and stone and is
// used up; salt dissolves in water, and salt water freezes far colder than
// fresh; ice melts once warm; sand turns to glass when very hot; steam cools
// and rains back as water.
//
// Circuits. A spark runs along wire a pixel a tick, each pixel lit for a tick
// and resting for one after, as in Wireworld, but only between pixels that
// share a side. A battery sparks once a beat (BEAT ticks). Two semiconductors
// decide on the beat from the sides sparks reached them from since the last:
// - p-type takes sparks from wire and batteries and passes one on to n-type
//   when one or two sides sparked: beside a battery, with two inputs, it is a
//   NAND gate.
// - n-type takes sparks from p-type and passes one on to wire when exactly one
//   side sparked: three p-type inputs, one fed by a battery, make a NOR gate.
// A signal is a train of sparks, one a beat for on and none for off, and each
// gate answers at its next beat, so a circuit works whatever its wires'
// lengths. Lamps light, heaters heat and coolers cool for a few ticks after a
// spark, and pass sparks among their own kind. The stamps are gates and
// circuits made of these parts, each proved in tests/play-elements.test.ts.
//
// Only what can change is visited: matter in 8 by 8 chunks that changed last
// tick or touch one that did, and sparks from lists of the pixels lit,
// resting, counting or glowing. A world with nothing moving and no battery
// stops its clock until the next stroke.

type P2 = [number, number]
type State = { n: number }
type Surface = ClientSurface<State>

// The smallest region drawn as a board, and the largest a board uses.
const MIN_COLUMNS = 24
const MIN_ROWS = 8
const MAX_COLUMNS = 160
const MAX_ROWS = 60
const TICK_MS = 50

// A battery sparks every BEAT ticks; p-type decides a tick after, n-type two.
export const BEAT = 4
// Ticks a lamp, heater or cooler stays on after a spark: past a beat, so a
// steady train keeps it on.
export const GLOW = 6
export const AMBIENT = 20
const CHUNK = 8

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

// Seeded, so a test can replay a run; the seed lives in the world.
function randomOf(world: { seed: number }): () => number {
  return () => {
    let t = (world.seed = (world.seed + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ---------- Materials ----------

export const AIR = 0
export const SAND = 1
export const SALT = 2
export const WATER = 3
export const BRINE = 4
export const OIL = 5
export const ACID = 6
export const LAVA = 7
export const STONE = 8
export const WOOD = 9
export const METAL = 10
export const GLASS = 11
export const ICE = 12
export const STEAM = 13
export const SMOKE = 14
export const FIRE = 15
export const WIRE = 16
export const BATTERY = 17
export const PTYPE = 18
export const NTYPE = 19
export const LAMP = 20
export const HEATER = 21
export const COOLER = 22

const EMPTY = 0
const GAS = 1
const LIQUID = 2
const POWDER = 3
const SOLID = 4
const CIRCUIT = 5

// Each material: its name, its phase, its weight (what sinks through what),
// how well it carries heat (out of 8), and its temperature when painted.
type Matter = { name: string; phase: number; density: number; conduct: number; heat: number }
export const MATTER: readonly Matter[] = [
  { name: "erase", phase: EMPTY, density: 0, conduct: 2, heat: AMBIENT },
  { name: "sand", phase: POWDER, density: 9, conduct: 3, heat: AMBIENT },
  { name: "salt", phase: POWDER, density: 7, conduct: 3, heat: AMBIENT },
  { name: "water", phase: LIQUID, density: 4, conduct: 6, heat: AMBIENT },
  { name: "salt water", phase: LIQUID, density: 5, conduct: 6, heat: AMBIENT },
  { name: "oil", phase: LIQUID, density: 3, conduct: 3, heat: AMBIENT },
  { name: "acid", phase: LIQUID, density: 5, conduct: 5, heat: AMBIENT },
  { name: "lava", phase: LIQUID, density: 8, conduct: 6, heat: 1000 },
  { name: "stone", phase: SOLID, density: 99, conduct: 4, heat: AMBIENT },
  { name: "wood", phase: SOLID, density: 99, conduct: 2, heat: AMBIENT },
  { name: "metal", phase: SOLID, density: 99, conduct: 8, heat: AMBIENT },
  { name: "glass", phase: SOLID, density: 99, conduct: 3, heat: AMBIENT },
  { name: "ice", phase: SOLID, density: 99, conduct: 5, heat: -20 },
  { name: "steam", phase: GAS, density: 0, conduct: 2, heat: 120 },
  { name: "smoke", phase: GAS, density: 0, conduct: 2, heat: 60 },
  { name: "fire", phase: GAS, density: 0, conduct: 3, heat: 450 },
  { name: "wire", phase: CIRCUIT, density: 99, conduct: 8, heat: AMBIENT },
  { name: "battery", phase: CIRCUIT, density: 99, conduct: 6, heat: AMBIENT },
  { name: "p-type", phase: CIRCUIT, density: 99, conduct: 5, heat: AMBIENT },
  { name: "n-type", phase: CIRCUIT, density: 99, conduct: 5, heat: AMBIENT },
  { name: "lamp", phase: CIRCUIT, density: 99, conduct: 5, heat: AMBIENT },
  { name: "heater", phase: CIRCUIT, density: 99, conduct: 8, heat: AMBIENT },
  { name: "cooler", phase: CIRCUIT, density: 99, conduct: 8, heat: AMBIENT },
]
// Shorter names for a narrow hint row.
const SHORT: Readonly<Record<number, string>> = { [BATTERY]: "batt", [HEATER]: "heat", [COOLER]: "cool" }
const PHASE = Uint8Array.from(MATTER, each => each.phase)
const DENSITY = Uint8Array.from(MATTER, each => each.density)
const CONDUCT = Uint8Array.from(MATTER, each => each.conduct)
const START_HEAT = Int16Array.from(MATTER, each => each.heat)
// What acid eats: metal and stone, and the circuit parts, which are metal too.
const EATEN = Uint8Array.from(MATTER, (each, k) => (k === METAL || k === STONE || each.phase === CIRCUIT ? 1 : 0))

// The temperatures things change at.
const MELT = 2
const FREEZE = 0
const BRINE_FREEZE = -70
const BOIL = 100
const BRINE_BOIL = 105
const CONDENSE = 80
const GLASS_AT = 550
const WOOD_BURNS = 250
const OIL_BURNS = 200
const ACID_BOILS = 150
const FIRE_HEAT = 450
const LAVA_HEAT = 1000
// A powered heater climbs to HEATER_MOST and a cooler sinks to COOLER_LEAST,
// HEATER_STEP a tick; salt water's freezing point is below the coldest a
// cooler gets.
const HEATER_MOST = 1000
const COOLER_LEAST = -60
const HEATER_STEP = 60
// Solids this hot glow.
const GLOWS_AT = 350

// ---------- The world ----------

export type World = {
  w: number
  h: number
  seed: number
  tick: number
  kind: Uint8Array
  // a texture variant, and for fire whether it burns fuel (1) or floats (0)
  tint: Uint8Array
  heat: Int16Array
  // ticks left for fire and smoke
  life: Uint8Array
  // the tick a pixel last moved, so it moves once a tick
  moved: Uint8Array
  // a circuit pixel's spark: 0 resting, 1 lit, 2 just lit
  charge: Uint8Array
  // the sides a semiconductor was sparked from since its last beat
  sides: Uint8Array
  glow: Uint8Array
  // in the semiconductor list (1), the glowing list (2), lit this tick (4)
  listed: Uint8Array
  heads: number[]
  tails: number[]
  semis: number[]
  glowing: number[]
  batteries: number[]
  // chunks awake this tick, and chunks something changed in
  cw: number
  ch: number
  awake: Uint8Array
  stirred: Uint8Array
  // a circuit pixel changed by matter (acid), so the lists are made again
  isDirty: boolean
}

export function newWorld(w: number, h: number, seed = 1): World {
  const size = w * h
  const cw = Math.ceil(w / CHUNK)
  const ch = Math.ceil(h / CHUNK)
  return {
    w,
    h,
    seed,
    tick: 0,
    kind: new Uint8Array(size),
    tint: new Uint8Array(size),
    heat: new Int16Array(size).fill(AMBIENT),
    life: new Uint8Array(size),
    moved: new Uint8Array(size),
    charge: new Uint8Array(size),
    sides: new Uint8Array(size),
    glow: new Uint8Array(size),
    listed: new Uint8Array(size),
    heads: [],
    tails: [],
    semis: [],
    glowing: [],
    batteries: [],
    cw,
    ch,
    awake: new Uint8Array(cw * ch).fill(1),
    stirred: new Uint8Array(cw * ch),
    isDirty: false,
  }
}

const chunkOf = (world: World, i: number) => {
  const x = i % world.w
  return Math.floor((i - x) / world.w / CHUNK) * world.cw + Math.floor(x / CHUNK)
}

// Something changed in pixel i: its chunk and those round it run next tick.
function touch(world: World, i: number): void {
  world.stirred[chunkOf(world, i)] = 1
}

// An edit: the chunks round pixel (x, y) run from this tick on.
function wakeAt(world: World, x: number, y: number): void {
  const cx = Math.floor(x / CHUNK)
  const cy = Math.floor(y / CHUNK)
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = cx + dx
      const ny = cy + dy
      if (nx >= 0 && ny >= 0 && nx < world.cw && ny < world.ch) world.awake[ny * world.cw + nx] = 1
    }
  }
}

export function wakeAll(world: World): void {
  world.awake.fill(1)
}

// Ticks a new fire or smoke has to live.
function lifespan(rnd: () => number, k: number): number {
  if (k === FIRE) return 8 + Math.floor(rnd() * 14)
  if (k === SMOKE) return 40 + Math.floor(rnd() * 60)
  return 0
}

// Puts material k in pixel i afresh, with its own texture and lifespan, at
// `heat` or its own temperature. A circuit pixel's spark goes with it.
function put(world: World, i: number, k: number, rnd: () => number, heat?: number): void {
  const was = world.kind[i] ?? AIR
  world.kind[i] = k
  world.tint[i] = Math.floor(rnd() * 256)
  world.life[i] = lifespan(rnd, k)
  world.heat[i] = heat ?? START_HEAT[k] ?? AMBIENT
  if (PHASE[was] === CIRCUIT || PHASE[k] === CIRCUIT) {
    world.charge[i] = 0
    world.sides[i] = 0
    world.glow[i] = 0
    world.isDirty = true
  }
}

// Wood or oil catching: a fire that stays where its fuel was, longer for wood.
function ignite(world: World, i: number, fuel: number, rnd: () => number): void {
  put(world, i, FIRE, rnd, Math.max(world.heat[i] ?? AMBIENT, FIRE_HEAT))
  world.tint[i] = 1
  world.life[i] = fuel === WOOD ? 50 + Math.floor(rnd() * 50) : 16 + Math.floor(rnd() * 20)
}

// The circuit lists made again from the pixels, after an edit.
export function relist(world: World): void {
  const { kind, charge, sides, glow, listed } = world
  world.heads = []
  world.tails = []
  world.semis = []
  world.glowing = []
  world.batteries = []
  listed.fill(0)
  for (let i = 0; i < kind.length; i++) {
    const k = kind[i] ?? AIR
    if (PHASE[k] !== CIRCUIT) {
      charge[i] = 0
      sides[i] = 0
      glow[i] = 0
      continue
    }
    if (charge[i] === 1) world.heads.push(i)
    else if (charge[i] === 2) world.tails.push(i)
    if ((k === PTYPE || k === NTYPE) && sides[i] !== 0) {
      world.semis.push(i)
      listed[i] = (listed[i] ?? 0) | 1
    }
    if ((glow[i] ?? 0) > 0) {
      world.glowing.push(i)
      listed[i] = (listed[i] ?? 0) | 2
    }
    if (k === BATTERY) world.batteries.push(i)
  }
  world.isDirty = false
}

export function clearWorld(world: World): void {
  world.kind.fill(AIR)
  world.tint.fill(0)
  world.heat.fill(AMBIENT)
  world.life.fill(0)
  world.charge.fill(0)
  world.sides.fill(0)
  world.glow.fill(0)
  relist(world)
  wakeAll(world)
}

// Fills a rectangle (corners inclusive) with material k.
export function fillRect(world: World, x0: number, y0: number, x1: number, y1: number, k: number): void {
  const rnd = randomOf(world)
  for (let y = Math.max(0, Math.min(y0, y1)); y <= Math.min(world.h - 1, Math.max(y0, y1)); y++) {
    for (let x = Math.max(0, Math.min(x0, x1)); x <= Math.min(world.w - 1, Math.max(x0, x1)); x++) {
      put(world, y * world.w + x, k, rnd)
      wakeAt(world, x, y)
    }
  }
  if (world.isDirty) relist(world)
}

// A dab of the brush, a disc `radius` pixels out: solids, circuit parts and
// the eraser take any pixel; powders, liquids and gases only open ones; fire
// lights wood and oil. Answers whether a pixel changed.
export function paint(world: World, cx: number, cy: number, material: number, radius: number): boolean {
  const rnd = randomOf(world)
  const phase = PHASE[material] ?? EMPTY
  let changed = false
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy > radius * radius + radius) continue
      const x = cx + dx
      const y = cy + dy
      if (x < 0 || y < 0 || x >= world.w || y >= world.h) continue
      const i = y * world.w + x
      const here = world.kind[i] ?? AIR
      const isOpen = PHASE[here] === EMPTY || (PHASE[here] === GAS && here !== material)
      if (material === FIRE) {
        if (here === WOOD || here === OIL) ignite(world, i, here, rnd)
        else if (isOpen && here !== FIRE) put(world, i, FIRE, rnd)
        else continue
      } else if (material === AIR || phase === SOLID || phase === CIRCUIT) {
        if (here === material) continue
        put(world, i, material, rnd)
      } else if (isOpen) put(world, i, material, rnd)
      else continue
      wakeAt(world, x, y)
      changed = true
    }
  }
  if (world.isDirty) relist(world)
  return changed
}

// ---------- One tick ----------

const DX = [0, 1, 0, -1]
const DY = [-1, 0, 1, 0]

// Whether k can move into a pixel of t: empty or gas, or a lighter liquid.
const sinks = (k: number, t: number) => {
  const phase = PHASE[t]
  return phase === EMPTY || phase === GAS || (phase === LIQUID && (DENSITY[t] ?? 0) < (DENSITY[k] ?? 0))
}

// Heat first: each pixel trades with the one to its right and the one below
// in proportion to the poorer conductor of the two, a sixty-fourth a step,
// and a difference too small to move a whole degree stays. Lava and fire keep
// themselves hot; open air and gas lose heat to the room.
function heatTick(world: World): boolean {
  const { w, h, kind, heat, cw, awake } = world
  let changed = false
  const trade = (i: number, j: number) => {
    const difference = (heat[j] ?? 0) - (heat[i] ?? 0)
    if (difference > -8 && difference < 8) return
    const flow = Math.trunc((difference * Math.min(CONDUCT[kind[i] ?? 0] ?? 2, CONDUCT[kind[j] ?? 0] ?? 2)) / 64)
    if (flow === 0) return
    heat[i] = (heat[i] ?? 0) + flow
    heat[j] = (heat[j] ?? 0) - flow
    touch(world, i)
    touch(world, j)
    changed = true
  }
  for (let cy = 0; cy < world.ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      if (awake[cy * cw + cx] !== 1) continue
      const y1 = Math.min(h, (cy + 1) * CHUNK)
      const x1 = Math.min(w, (cx + 1) * CHUNK)
      for (let y = cy * CHUNK; y < y1; y++) {
        for (let x = cx * CHUNK; x < x1; x++) {
          const i = y * w + x
          const k = kind[i] ?? AIR
          const t = heat[i] ?? AMBIENT
          let to = t
          if (k === LAVA) to = Math.max(t, LAVA_HEAT)
          else if (k === FIRE) to = Math.max(t, FIRE_HEAT)
          else if (k === AIR) to = t + Math.trunc((AMBIENT - t) / 8)
          else if (PHASE[k] === GAS) to = t + Math.trunc((AMBIENT - t) / 32)
          if (to !== t) {
            heat[i] = to
            touch(world, i)
            changed = true
          }
          if (x + 1 < w) trade(i, i + 1)
          if (y + 1 < h) trade(i, i + w)
        }
      }
    }
  }
  return changed
}

// Matter: rows from the bottom up, each scanned the way that alternates by
// tick, so piles grow evenly; only chunks awake.
function matterTick(world: World, rnd: () => number): boolean {
  const { w, h, kind, tint, heat, life, moved, cw, awake } = world
  const now = (world.tick % 250) + 1
  let changed = false
  const swap = (i: number, j: number) => {
    const k = kind[i] ?? AIR
    const shade = tint[i] ?? 0
    const warm = heat[i] ?? AMBIENT
    const lives = life[i] ?? 0
    kind[i] = kind[j] ?? AIR
    tint[i] = tint[j] ?? 0
    heat[i] = heat[j] ?? AMBIENT
    life[i] = life[j] ?? 0
    kind[j] = k
    tint[j] = shade
    heat[j] = warm
    life[j] = lives
    moved[i] = now
    moved[j] = now
    touch(world, i)
    touch(world, j)
    changed = true
  }
  // Pixel i becomes k at its own heat, or at `warm`.
  const turn = (i: number, k: number, warm?: number) => {
    put(world, i, k, rnd, warm ?? heat[i] ?? AMBIENT)
    moved[i] = now
    touch(world, i)
    changed = true
  }
  const kindAt = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? STONE : (kind[y * w + x] ?? AIR))
  // Down, else down and aside if both pixels it passes are open to it.
  const fall = (i: number, x: number, y: number, k: number): boolean => {
    if (y + 1 >= h) return false
    const below = i + w
    const under = kind[below] ?? AIR
    if (sinks(k, under) && (PHASE[under] !== LIQUID || rnd() < 0.5)) {
      swap(i, below)
      return true
    }
    const side = rnd() < 0.5 ? -1 : 1
    for (const d of [side, -side]) {
      const nx = x + d
      if (nx < 0 || nx >= w) continue
      if (sinks(k, kind[i + d] ?? AIR) && sinks(k, kind[below + d] ?? AIR)) {
        swap(i, below + d)
        return true
      }
    }
    return false
  }
  // A liquid falls, else moves along its row toward the nearest place within
  // `reach` it can fall from, so it spreads until level and then rests.
  const flow = (i: number, x: number, y: number, k: number, reach: number) => {
    if (fall(i, x, y, k)) return
    if (y + 1 >= h) return
    let toward = 0
    let nearest = Infinity
    const side = rnd() < 0.5 ? -1 : 1
    for (const d of [side, -side]) {
      for (let r = 1; r <= reach && r < nearest; r++) {
        const nx = x + d * r
        if (nx < 0 || nx >= w) break
        const along = kind[i + d * r] ?? AIR
        if (PHASE[along] !== EMPTY && PHASE[along] !== GAS) break
        if (sinks(k, kind[i + d * r + w] ?? AIR)) {
          nearest = r
          toward = d
          break
        }
      }
    }
    if (toward !== 0) swap(i, i + toward)
  }
  // A gas rises through air, and bubbles up through liquid.
  const rise = (i: number, x: number, y: number, chance: number) => {
    if (y === 0 || rnd() > chance) return
    const up = i - w
    const over = kind[up] ?? AIR
    if (over === AIR || (PHASE[over] === LIQUID && rnd() < 0.3)) {
      swap(i, up)
      return
    }
    const side = rnd() < 0.5 ? -1 : 1
    for (const d of [side, -side]) {
      const nx = x + d
      if (nx >= 0 && nx < w && kind[up + d] === AIR) {
        swap(i, up + d)
        return
      }
    }
    if (rnd() < 0.3 && x + side >= 0 && x + side < w && kind[i + side] === AIR) swap(i, i + side)
  }
  for (let y = h - 1; y >= 0; y--) {
    const cy = Math.floor(y / CHUNK)
    const backward = ((world.tick + y) & 1) === 1
    for (let n = 0; n < cw; n++) {
      const cx = backward ? cw - 1 - n : n
      if (awake[cy * cw + cx] !== 1) continue
      for (let m = 0; m < CHUNK; m++) {
        const x = cx * CHUNK + (backward ? CHUNK - 1 - m : m)
        if (x >= w) continue
        const i = y * w + x
        const k = kind[i] ?? AIR
        if (k === AIR || moved[i] === now || PHASE[k] === CIRCUIT) continue
        const t = heat[i] ?? AMBIENT
        const d = Math.floor(rnd() * 4)
        const nx = x + (DX[d] ?? 0)
        const ny = y + (DY[d] ?? 0)
        const j = ny * w + nx
        const near = kindAt(nx, ny)
        if (k === SAND) {
          if (t > GLASS_AT) turn(i, GLASS)
          else fall(i, x, y, k)
        } else if (k === SALT) {
          // Salt dissolves in water, and melts ice that is not too cold.
          if (near === WATER && rnd() < 0.15) {
            turn(j, BRINE)
            turn(i, AIR)
          } else if (near === ICE && (heat[j] ?? 0) > BRINE_FREEZE && rnd() < 0.04) {
            turn(j, BRINE)
            turn(i, AIR)
          } else fall(i, x, y, k)
        } else if (k === WATER) {
          if (t < FREEZE) turn(i, ICE)
          else if (t > BOIL) turn(i, STEAM)
          else flow(i, x, y, k, 16)
        } else if (k === BRINE) {
          if (t < BRINE_FREEZE) turn(i, ICE)
          else if (t > BRINE_BOIL) turn(i, rnd() < 0.5 ? STEAM : SALT)
          else flow(i, x, y, k, 16)
        } else if (k === OIL) {
          if (t > OIL_BURNS) {
            ignite(world, i, OIL, rnd)
            touch(world, i)
            changed = true
          } else flow(i, x, y, k, 12)
        } else if (k === ACID) {
          // Acid eats what it touches and is used up doing it.
          if (t > ACID_BOILS) turn(i, SMOKE)
          else if (EATEN[near] === 1 && near !== AIR && nx >= 0 && ny >= 0 && nx < w && ny < h && rnd() < 0.12) {
            turn(j, AIR)
            turn(i, rnd() < 0.5 ? SMOKE : AIR)
          } else flow(i, x, y, k, 12)
        } else if (k === LAVA) {
          // Water on lava: the lava sets to stone and the water flashes to steam.
          let quenched = false
          for (let e = 0; e < 4 && !quenched; e++) {
            const ex = x + (DX[e] ?? 0)
            const ey = y + (DY[e] ?? 0)
            const there = kindAt(ex, ey)
            if (there === WATER || there === BRINE) {
              turn(i, STONE, 400)
              turn(ey * w + ex, STEAM, 130)
              quenched = true
            }
          }
          if (!quenched && rnd() < 0.3) flow(i, x, y, k, 2)
        } else if (k === WOOD) {
          if (t > WOOD_BURNS) {
            ignite(world, i, WOOD, rnd)
            touch(world, i)
            changed = true
          }
        } else if (k === ICE) {
          if (t > MELT) turn(i, WATER)
        } else if (k === STEAM) {
          if ((t < CONDENSE && rnd() < 0.06) || (y === 0 && rnd() < 0.02)) turn(i, WATER)
          else rise(i, x, y, 0.8)
        } else if (k === SMOKE) {
          const left = (life[i] ?? 0) - (y === 0 ? 4 : 1)
          if (left <= 0) turn(i, AIR)
          else {
            life[i] = left
            touch(world, i)
            changed = true
            rise(i, x, y, 0.6)
          }
        } else if (k === FIRE) {
          // Water puts it out, in a puff of steam.
          let doused = false
          for (let e = 0; e < 4 && !doused; e++) {
            const ex = x + (DX[e] ?? 0)
            const ey = y + (DY[e] ?? 0)
            const there = kindAt(ex, ey)
            if (there === WATER || there === BRINE) {
              turn(i, SMOKE)
              if (rnd() < 0.25) turn(ey * w + ex, STEAM, 120)
              doused = true
            } else if (there === WOOD && rnd() < 0.04) {
              ignite(world, ey * w + ex, WOOD, rnd)
              touch(world, ey * w + ex)
            } else if (there === OIL && rnd() < 0.25) {
              ignite(world, ey * w + ex, OIL, rnd)
              touch(world, ey * w + ex)
            }
          }
          if (doused) continue
          const isFuel = (tint[i] ?? 0) === 1
          const left = (life[i] ?? 0) - 1
          if (left <= 0) {
            turn(i, rnd() < (isFuel ? 0.7 : 0.4) ? SMOKE : AIR)
            continue
          }
          life[i] = left
          touch(world, i)
          changed = true
          if (!isFuel) rise(i, x, y, 0.7)
          else if (y > 0 && kind[i - w] === AIR && rnd() < 0.15) {
            // Flames lick up from what burns.
            put(world, i - w, FIRE, rnd)
            moved[i - w] = now
          }
        }
      }
    }
  }
  return changed
}

// The circuits, one tick: sparks spread from the lit pixels, lit pixels rest,
// batteries spark on the beat, and semiconductors decide on theirs.
function circuitTick(world: World): boolean {
  const { w, h, kind, charge, sides, glow, listed, heat } = world
  const next = world.tick + 1
  const beat = ((next % BEAT) + BEAT) % BEAT
  const born: number[] = []
  const light = (n: number) => {
    if (((listed[n] ?? 0) & 4) !== 0) return
    listed[n] = (listed[n] ?? 0) | 4
    born.push(n)
  }
  const mark = (n: number, side: number) => {
    sides[n] = (sides[n] ?? 0) | (1 << side)
    if (((listed[n] ?? 0) & 1) === 0) {
      listed[n] = (listed[n] ?? 0) | 1
      world.semis.push(n)
    }
  }
  for (const head of world.heads) {
    if (charge[head] !== 1) continue
    const source = kind[head] ?? AIR
    const hx = head % w
    const hy = (head - hx) / w
    for (let d = 0; d < 4; d++) {
      const nx = hx + (DX[d] ?? 0)
      const ny = hy + (DY[d] ?? 0)
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
      const n = ny * w + nx
      const k = kind[n] ?? AIR
      // The side of n the spark came from.
      const side = (d + 2) % 4
      if (k === WIRE) {
        if (charge[n] === 0 && (source === WIRE || source === BATTERY || source === NTYPE)) light(n)
      } else if (k === PTYPE) {
        if (source === WIRE || source === BATTERY) mark(n, side)
      } else if (k === NTYPE) {
        if (source === PTYPE) mark(n, side)
      } else if (k === LAMP || k === HEATER || k === COOLER) {
        if (charge[n] === 0 && (source === WIRE || source === BATTERY || source === NTYPE || source === k)) light(n)
      }
    }
  }
  let changed = world.tails.length > 0
  for (const tail of world.tails) if (charge[tail] === 2) charge[tail] = 0
  const tails: number[] = []
  for (const head of world.heads) {
    if (charge[head] !== 1) continue
    charge[head] = 2
    tails.push(head)
  }
  if (beat === 0) for (const battery of world.batteries) if (kind[battery] === BATTERY && charge[battery] === 0) light(battery)
  if (beat === 1 || beat === 2) {
    const kept: number[] = []
    for (const s of world.semis) {
      const k = kind[s] ?? AIR
      if (k !== PTYPE && k !== NTYPE) {
        sides[s] = 0
        listed[s] = (listed[s] ?? 0) & ~1
        continue
      }
      if ((k === PTYPE && beat !== 1) || (k === NTYPE && beat !== 2)) {
        kept.push(s)
        continue
      }
      const bits = sides[s] ?? 0
      const count = (bits & 1) + ((bits >> 1) & 1) + ((bits >> 2) & 1) + ((bits >> 3) & 1)
      sides[s] = 0
      listed[s] = (listed[s] ?? 0) & ~1
      if ((count === 1 || (k === PTYPE && count === 2)) && charge[s] === 0) light(s)
    }
    world.semis = kept
  }
  // Lamps, heaters and coolers glow down; heaters and coolers work while on.
  const glowing: number[] = []
  for (const g of world.glowing) {
    const k = kind[g] ?? AIR
    const left = (glow[g] ?? 0) - 1
    if ((k !== LAMP && k !== HEATER && k !== COOLER) || left <= 0) {
      glow[g] = 0
      listed[g] = (listed[g] ?? 0) & ~2
      changed = true
      continue
    }
    glow[g] = left
    glowing.push(g)
    if (k === HEATER || k === COOLER) {
      const t = heat[g] ?? AMBIENT
      const to = k === HEATER ? Math.min(HEATER_MOST, t + HEATER_STEP) : Math.max(COOLER_LEAST, t - HEATER_STEP)
      if (to !== t) {
        heat[g] = to
        touch(world, g)
      }
    }
  }
  for (const n of born) {
    charge[n] = 1
    listed[n] = (listed[n] ?? 0) & ~4
    const k = kind[n] ?? AIR
    if (k === LAMP || k === HEATER || k === COOLER) {
      if ((glow[n] ?? 0) === 0) changed = true
      glow[n] = GLOW
      if (((listed[n] ?? 0) & 2) === 0) {
        listed[n] = (listed[n] ?? 0) | 2
        glowing.push(n)
      }
    }
  }
  world.heads = born
  world.tails = tails
  world.glowing = glowing
  return changed || born.length > 0
}

// Whether anything will move without a stroke: matter awake, or a circuit
// with a spark, a count, a glow or a battery in it.
export function isLive(world: World): boolean {
  if (world.heads.length > 0 || world.tails.length > 0 || world.semis.length > 0 || world.glowing.length > 0 || world.batteries.length > 0) return true
  return world.awake.some(each => each === 1)
}

// One tick of everything. Answers whether a pixel changed.
export function step(world: World): boolean {
  const rnd = randomOf(world)
  let changed = false
  if (world.awake.some(each => each === 1)) {
    if (heatTick(world)) changed = true
    if (matterTick(world, rnd)) changed = true
    if (world.isDirty) relist(world)
  }
  if (circuitTick(world)) changed = true
  // What changed wakes its chunk and those round it, for the next tick.
  const { cw, ch, awake, stirred } = world
  awake.fill(0)
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      if (stirred[cy * cw + cx] !== 1) continue
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx
          const ny = cy + dy
          if (nx >= 0 && ny >= 0 && nx < cw && ny < ch) awake[ny * cw + nx] = 1
        }
      }
    }
  }
  stirred.fill(0)
  world.tick++
  return changed
}

// Ticks the circuits alone, as a stamp warms up on a bench of its own.
function circuitStep(world: World): void {
  circuitTick(world)
  world.stirred.fill(0)
  world.tick++
}

// ---------- Stamps ----------

// A stamp's art, a pixel a character: "#" wire, "B" battery, "P" p-type, "N"
// n-type, "L" lamp, "H" heater, "C" cooler, "." air. A lowercase letter is a
// named pixel: a pad (wire, or a battery when on) or a named lamp. Every stamp
// has a margin of air, so it never touches what it is put beside. `warm` is
// run on a bench before it is put down, so it arrives settled.
export type Stamp = {
  name: string
  short: string
  art: readonly string[]
  pads: Readonly<Record<string, { name: string; on: boolean }>>
  lamps: Readonly<Record<string, string>>
  warm: readonly { set?: Readonly<Record<string, boolean>>; ticks: number }[]
}

const ART: Readonly<Record<string, number>> = { ".": AIR, "#": WIRE, B: BATTERY, P: PTYPE, N: NTYPE, L: LAMP, H: HEATER, C: COOLER, M: METAL, S: STONE, G: GLASS }

export const STAMPS: readonly Stamp[] = [
  {
    // P beside its battery, inputs above and below: one or two sides lit
    // (the battery always) passes, all three do not.
    name: "NAND gate",
    short: "nand",
    art: ["........", "..a.....", "..#.....", ".BPN#qq.", "..#..qq.", "..b.....", "........"],
    pads: { a: { name: "A", on: true }, b: { name: "B", on: true } },
    lamps: { q: "out" },
    warm: [{ ticks: 24 }],
  },
  {
    // N fed by three p-type inputs, the left one from a battery: only the
    // battery's spark alone passes.
    name: "NOR gate",
    short: "nor",
    art: ["........", "...a....", "...#....", "...P....", ".BPN#qq.", "...P.qq.", "...#....", "...b....", "........"],
    pads: { a: { name: "A", on: false }, b: { name: "B", on: false } },
    lamps: { q: "out" },
    warm: [{ ticks: 24 }],
  },
  {
    // A NAND clock: one input tied to a battery, the other fed back from the
    // output round a loop of 16 wire pixels, so it turns over every five
    // beats. The wire stub on the right carries the clock out.
    name: "clock",
    short: "clock",
    art: [".............", "..B..........", ".BPN########.", "..#.....#qq..", "..#.....#qq..", "..#######....", "............."],
    pads: {},
    lamps: { q: "tick" },
    warm: [{ ticks: 4 }],
  },
  {
    // Two NOR gates, each fed back from the other: Q (top lamp) is NOR of R
    // and not-Q, not-Q (bottom lamp) is NOR of S and Q. It warms up reset.
    name: "SR latch",
    short: "latch",
    art: [
      "...............",
      ".......qqq.....",
      "..r##...#......",
      "....#.#####....",
      "....#.#...#....",
      "....P.#...P....",
      "..BPN##.##NPB..",
      "....P...#.P....",
      "....#...#.#....",
      "....#####.#....",
      "......#...##s..",
      ".....uuu.......",
      "...............",
    ],
    pads: { r: { name: "R", on: false }, s: { name: "S", on: false } },
    lamps: { q: "Q", u: "not Q" },
    warm: [{ set: { R: true }, ticks: 48 }, { set: { R: false }, ticks: 32 }],
  },
  {
    // A full adder of nine NAND gates: A XOR B from four, then that XOR C
    // from four more, and the carry from the first gate of each half. Pads
    // A, B and C sit inside it; the sum lamp is in the middle, the carry's at
    // the top right.
    name: "full adder",
    short: "adder",
    art: [
      "........................",
      "...................B....",
      ".##################PNyy.",
      ".#.................#.yy.",
      ".#.................#....",
      ".#..B..........B...#....",
      ".###PN###..####PN####...",
      ".#..#...#..#...#....#...",
      ".#..a...#..#...c....#...",
      ".#..#...#..#...#....#...",
      ".##NPB.BPN##..BP#####...",
      ".#..#...#..#...N....#...",
      ".#..b...#..#.x.#....#...",
      ".#..#...#..#.xNPB...#...",
      ".###PN###..#.x.#....#...",
      "....B......#...#....#...",
      "...........#...N....#...",
      "...........####P#####...",
      "...............B........",
      "........................",
    ],
    pads: { a: { name: "A", on: true }, b: { name: "B", on: false }, c: { name: "C", on: false } },
    lamps: { x: "sum", y: "carry" },
    warm: [{ ticks: 96 }],
  },
]

// A stamp read off its art: its size, each pixel's material with the pads
// as they start, where each pad is and each named lamp's pixels.
export type Plan = { size: P2; cells: number[]; pads: Record<string, P2>; lamps: Record<string, P2[]> }

export function planOf(stamp: Stamp): Plan {
  const w = Math.max(...stamp.art.map(row => row.length))
  const h = stamp.art.length
  const cells: number[] = []
  const pads: Record<string, P2> = {}
  const lamps: Record<string, P2[]> = {}
  stamp.art.forEach((row, y) => {
    for (let x = 0; x < w; x++) {
      const ch = row[x] ?? "."
      const pad = stamp.pads[ch]
      const lamp = stamp.lamps[ch]
      if (pad !== undefined) {
        pads[pad.name] = [x, y]
        cells.push(pad.on ? BATTERY : WIRE)
      } else if (lamp !== undefined) {
        ;(lamps[lamp] ??= []).push([x, y])
        cells.push(LAMP)
      } else cells.push(ART[ch] ?? AIR)
    }
  })
  return { size: [w, h], cells, pads, lamps }
}

// Turns a pad on (a battery) or off (bare wire).
export function setPad(world: World, x: number, y: number, isOn: boolean): void {
  if (x < 0 || y < 0 || x >= world.w || y >= world.h) return
  put(world, y * world.w + x, isOn ? BATTERY : WIRE, randomOf(world))
  wakeAt(world, x, y)
  relist(world)
}

// Where a stamp centred on (cx, cy) lands, kept inside the world, or nothing
// when it is bigger than the world.
export function stampOrigin(world: World, index: number, cx: number, cy: number): P2 | undefined {
  const stamp = STAMPS[index]
  if (stamp === undefined) return undefined
  const [sw, sh] = planOf(stamp).size
  if (sw > world.w || sh > world.h) return undefined
  return [clamp(cx - Math.floor(sw / 2), 0, world.w - sw), clamp(cy - Math.floor(sh / 2), 0, world.h - sh)]
}

// Puts stamp `index` down with its top left at (x0, y0), warmed up first on
// a bench kept in step with the world's beat. Answers whether it fit.
export function placeStamp(world: World, index: number, x0: number, y0: number): boolean {
  const stamp = STAMPS[index]
  if (stamp === undefined) return false
  const plan = planOf(stamp)
  const [sw, sh] = plan.size
  if (x0 < 0 || y0 < 0 || x0 + sw > world.w || y0 + sh > world.h) return false
  const total = stamp.warm.reduce((sum, each) => sum + each.ticks, 0)
  const bench = newWorld(sw, sh, world.seed)
  bench.tick = world.tick - total
  const rnd = randomOf(bench)
  plan.cells.forEach((k, i) => put(bench, i, k, rnd))
  relist(bench)
  for (const phase of stamp.warm) {
    for (const [name, isOn] of Object.entries(phase.set ?? {})) {
      const at = plan.pads[name]
      if (at !== undefined) setPad(bench, at[0], at[1], isOn)
    }
    for (let t = 0; t < phase.ticks; t++) circuitStep(bench)
  }
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y0 + y) * world.w + x0 + x
      const j = y * sw + x
      world.kind[i] = bench.kind[j] ?? AIR
      world.tint[i] = bench.tint[j] ?? 0
      world.heat[i] = AMBIENT
      world.life[i] = 0
      world.charge[i] = bench.charge[j] ?? 0
      world.sides[i] = bench.sides[j] ?? 0
      world.glow[i] = bench.glow[j] ?? 0
      wakeAt(world, x0 + x, y0 + y)
    }
  }
  relist(world)
  return true
}

// ---------- The starting lab ----------

// The lab of the backdrop: lava on a shelf pouring into a stone basin of
// water, a NAND clock blinking a lamp and powering a heater under a glass cup
// of ice, and sand and salt above a glass tank of water on the right.
export function seedLab(world: World): void {
  clearWorld(world)
  const { w, h } = world
  fillRect(world, 0, h - 2, w - 1, h - 1, STONE)
  // The basin, and the lava shelf over it.
  const basin = Math.max(8, Math.floor(w * 0.3))
  const basinTop = Math.floor(h * 0.55)
  fillRect(world, 1, basinTop, 1, h - 3, STONE)
  fillRect(world, basin, basinTop, basin, h - 3, STONE)
  fillRect(world, 2, Math.floor(h * 0.74), basin - 1, h - 3, WATER)
  const shelf = Math.floor(h * 0.3)
  fillRect(world, 1, shelf, basin - 4, shelf, STONE)
  fillRect(world, 1, shelf - 6, 1, shelf - 1, STONE)
  fillRect(world, 2, shelf - 4, Math.max(3, basin - 7), shelf - 1, LAVA)
  // The clock, its output wired round to a heater plate under the cup.
  const clock = planOf(STAMPS[2] as Stamp)
  const [cw, chh] = clock.size
  const ox = basin + 3
  const oy = Math.max(1, Math.floor(h * 0.1))
  const plate = h - 4
  const cup0 = ox + 2
  const cup1 = Math.min(w - 4, ox + 12)
  if (ox + cw + 4 < w && oy + chh + 10 < plate) {
    placeStamp(world, 2, ox, oy)
    const stubX = ox + cw - 2
    const stubY = oy + 2
    const lane = cup1 + 2
    fillRect(world, stubX, stubY, lane, stubY, WIRE)
    fillRect(world, lane, stubY, lane, plate, WIRE)
    fillRect(world, cup1 + 1, plate, lane, plate, WIRE)
    fillRect(world, cup0, plate, cup1, plate, HEATER)
    fillRect(world, cup0, plate - 9, cup0, plate - 1, GLASS)
    fillRect(world, cup1, plate - 9, cup1, plate - 1, GLASS)
    fillRect(world, cup0 + 1, plate - 6, cup1 - 1, plate - 1, ICE)
  }
  // Sand and salt over a glass tank of water.
  const tank0 = Math.floor(w * 0.74)
  const tank1 = w - 3
  if (tank1 - tank0 >= 8 && tank0 > cup1 + 4) {
    const tankTop = Math.floor(h * 0.6)
    fillRect(world, tank0, tankTop, tank0, h - 3, GLASS)
    fillRect(world, tank1, tankTop, tank1, h - 3, GLASS)
    fillRect(world, tank0 + 1, Math.floor(h * 0.75), tank1 - 1, h - 3, WATER)
    const middle = Math.floor((tank0 + tank1) / 2)
    paint(world, middle - 3, Math.floor(h * 0.25), SAND, 2)
    paint(world, middle + 3, Math.floor(h * 0.2), SALT, 2)
  }
  relist(world)
  wakeAll(world)
}

// ---------- Refitting a world to a new size ----------

// Copies the world into one of another size, centred across and standing on
// the floor.
function refit(world: World, w: number, h: number): World {
  const out = newWorld(w, h, world.seed)
  out.tick = world.tick
  const dx = Math.floor((w - world.w) / 2)
  const dy = h - world.h
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = x - dx
      const sy = y - dy
      if (sx < 0 || sy < 0 || sx >= world.w || sy >= world.h) continue
      const i = y * w + x
      const j = sy * world.w + sx
      out.kind[i] = world.kind[j] ?? AIR
      out.tint[i] = world.tint[j] ?? 0
      out.heat[i] = world.heat[j] ?? AMBIENT
      out.life[i] = world.life[j] ?? 0
      out.charge[i] = world.charge[j] ?? 0
      out.sides[i] = world.sides[j] ?? 0
      out.glow[i] = world.glow[j] ?? 0
    }
  }
  relist(out)
  return out
}

// ---------- Looks ----------

type Chrome = { ground: string; ink: string; bright: string; mark: string }
type Look = { key: string; inks: readonly string[]; chrome: Chrome }

// Each ink, light then dark: the board's ground, then the materials (a few
// grains for sand, lava and wood; liquids and stone flat, which reads better
// and draws in fewer runs), sparks, parts off and on, a glowing hot solid,
// and the cursor.
const INK_TABLE = {
  ground: ["#f4f1ea", "#15161b"],
  sand: ["#d6b062", "#d4b066"],
  sand2: ["#c9a253", "#c39f58"],
  sand3: ["#e2c27c", "#e3c681"],
  salt: ["#cfd0c8", "#e6e6e1"],
  water: ["#3f88d2", "#3d7dc9"],
  brine: ["#3fa0b4", "#4797ad"],
  oil: ["#7a5a2e", "#8a6a36"],
  acid: ["#8fcf2a", "#9be03a"],
  lava: ["#f2561d", "#ff5e1f"],
  lava2: ["#ff8a1f", "#ff9126"],
  lava3: ["#d93a12", "#e8400f"],
  stone: ["#8a8884", "#6c6a67"],
  wood: ["#8b5a2b", "#8f5e2e"],
  wood2: ["#7a4e24", "#7d5127"],
  metal: ["#98a4af", "#a5b1bc"],
  glass: ["#a8d4e0", "#6fa9b8"],
  ice: ["#9fd6f0", "#b9e6f8"],
  steam: ["#b6c3cd", "#8d99a3"],
  smoke: ["#8c8782", "#57524f"],
  ember: ["#d9361a", "#e0381a"],
  flame: ["#ff7a1a", "#ff7f1f"],
  blaze: ["#ffc23a", "#ffd447"],
  wire: ["#b8733a", "#c27d40"],
  spark: ["#f2b705", "#fff3a0"],
  tail: ["#e0542f", "#ff7043"],
  battery: ["#2f7d4f", "#3f9a63"],
  batteryOn: ["#4fc77b", "#8ff0b0"],
  ptype: ["#a050c0", "#b866d6"],
  ptypeOn: ["#d68cf0", "#f0b8ff"],
  ntype: ["#2f9aa6", "#3cb4c0"],
  ntypeOn: ["#74d6e0", "#a8f2fa"],
  lamp: ["#6b6440", "#4d4830"],
  lampOn: ["#ffd23a", "#ffe66b"],
  heater: ["#8a3b2a", "#8a3b2a"],
  heaterOn: ["#ff5a1f", "#ff6a2a"],
  cooler: ["#2c4f80", "#34578c"],
  coolerOn: ["#5ec8ff", "#8fdcff"],
  hot: ["#e0632a", "#ff6f33"],
  cursor: ["#d4007a", "#ff4fb0"],
} as const
type InkName = keyof typeof INK_TABLE
const INK_NAMES = Object.keys(INK_TABLE) as InkName[]
// Each ink's index in a look's list.
export const INK = Object.fromEntries(INK_NAMES.map((name, i) => [name, i])) as Record<InkName, number>

const LOOKS = {
  light: { key: "light", inks: INK_NAMES.map(name => INK_TABLE[name][0]), chrome: { ground: "#e9e4d8", ink: "#57524a", bright: "#2a2620", mark: "#a0522d" } },
  dark: { key: "dark", inks: INK_NAMES.map(name => INK_TABLE[name][1]), chrome: { ground: "#0e0f13", ink: "#a7a39a", bright: "#f1ede4", mark: "#f0a04b" } },
} as const

export const lookOf = (dark: boolean): Look => (dark ? LOOKS.dark : LOOKS.light)

// The ink a pixel is drawn in.
export function inkOf(world: World, i: number): number {
  const k = world.kind[i] ?? AIR
  const tint = world.tint[i] ?? 0
  const isHot = (world.heat[i] ?? 0) > GLOWS_AT
  const charge = world.charge[i] ?? 0
  const isOn = (world.glow[i] ?? 0) > 0
  switch (k) {
    case AIR:
      return INK.ground
    case SAND:
      return isHot ? INK.hot : INK.sand + (tint % 3)
    case SALT:
      return INK.salt
    case WATER:
      return INK.water
    case BRINE:
      return INK.brine
    case OIL:
      return INK.oil
    case ACID:
      return INK.acid
    case LAVA:
      return INK.lava + (tint % 3)
    case STONE:
      return isHot ? INK.hot : INK.stone
    case WOOD:
      return INK.wood + (tint % 2)
    case METAL:
      return isHot ? INK.hot : INK.metal
    case GLASS:
      return isHot ? INK.hot : INK.glass
    case ICE:
      return INK.ice
    case STEAM:
      return INK.steam
    case SMOKE:
      return INK.smoke
    case FIRE: {
      const life = world.life[i] ?? 0
      return life > 12 ? INK.blaze : life > 5 ? INK.flame : INK.ember
    }
    case WIRE:
      return charge === 1 ? INK.spark : charge === 2 ? INK.tail : INK.wire
    case BATTERY:
      return charge === 1 ? INK.batteryOn : INK.battery
    case PTYPE:
      return charge === 1 ? INK.ptypeOn : INK.ptype
    case NTYPE:
      return charge === 1 ? INK.ntypeOn : INK.ntype
    case LAMP:
      return isOn ? INK.lampOn : INK.lamp
    case HEATER:
      return isOn ? INK.heaterOn : INK.heater
    case COOLER:
      return isOn ? INK.coolerOn : INK.cooler
    default:
      return INK.ground
  }
}

// ---------- Tools ----------

// The palette's groups; the number keys pick within the one shown, 0 erases
// in any, and tab moves to the next.
type Group = { name: string; short: string; items: readonly number[]; isStamps: boolean }
export const GROUPS: readonly Group[] = [
  { name: "powders and liquids", short: "matter", items: [SAND, SALT, WATER, OIL, ACID, LAVA], isStamps: false },
  { name: "solids and gases", short: "solids", items: [STONE, WOOD, METAL, GLASS, ICE, FIRE, STEAM, SMOKE], isStamps: false },
  { name: "circuits", short: "circuits", items: [WIRE, BATTERY, PTYPE, NTYPE, LAMP, HEATER, COOLER], isStamps: false },
  { name: "stamps", short: "stamps", items: STAMPS.map((_, i) => i), isStamps: true },
]
const STAMP_GROUP = 3
const BRUSH_MAX = 8
export const ZOOM_MAX = 4

// ---------- The instance ----------

type Stroke = { mode: number; x: number; y: number }
type Zone = { from: number; to: number; pick: number }
// A pick on the hint row: an item of the group shown, the eraser, or the next group.
const PICK_ERASE = 100
const PICK_GROUP = 200

type Instance = {
  ask: number
  scene: string
  dark: boolean
  columns: number
  rows: number
  world: World
  group: number
  choice: number[]
  isErasing: boolean
  // brush radius for matter, and for circuit parts (one pixel at first)
  brush: [number, number]
  zoom: number
  cam: P2
  cursor: P2
  isCursorShown: boolean
  isRunning: boolean
  stroke: Stroke | undefined
  zones: Zone[]
  note: string
  clock: { ms: number; stop: () => void } | undefined
}

// What a stroke paints now: a material, or a stamp as -1 - its index.
function toolOf(inst: Instance): number {
  if (inst.isErasing) return AIR
  const group = GROUPS[inst.group]
  const item = group?.items[inst.choice[inst.group] ?? 0] ?? SAND
  return group?.isStamps ? -1 - item : item
}

const brushIndex = (inst: Instance) => (inst.group === 2 && !inst.isErasing ? 1 : 0)

function toolName(inst: Instance): string {
  const tool = toolOf(inst)
  if (tool < 0) return `stamp: ${STAMPS[-1 - tool]?.name ?? ""}`
  return `${MATTER[tool]?.name ?? ""} · brush ${inst.brush[brushIndex(inst)]}`
}

// The board's size in pixels at this zoom, and the camera kept on the world.
function viewOf(inst: Instance): P2 {
  return [Math.max(1, Math.floor(inst.columns / inst.zoom)), Math.max(1, Math.floor((2 * (inst.rows - 2)) / inst.zoom))]
}

function fitCamera(inst: Instance, focus: P2 | undefined): void {
  const [vw, vh] = viewOf(inst)
  const { w, h } = inst.world
  let [x, y] = inst.cam
  if (focus !== undefined) {
    if (focus[0] < x || focus[0] >= x + vw) x = focus[0] - Math.floor(vw / 2)
    if (focus[1] < y || focus[1] >= y + vh) y = focus[1] - Math.floor(vh / 2)
  }
  inst.cam = [clamp(x, 0, Math.max(0, w - vw)), clamp(y, 0, Math.max(0, h - vh))]
}

function zoomTo(inst: Instance, zoom: number): boolean {
  const next = clamp(zoom, 1, ZOOM_MAX)
  if (next === inst.zoom) return false
  inst.zoom = next
  const [vw, vh] = viewOf(inst)
  // Centred on the cursor.
  inst.cam = [inst.cursor[0] - Math.floor(vw / 2), inst.cursor[1] - Math.floor(vh / 2)]
  fitCamera(inst, undefined)
  return true
}

// ---------- Drawing ----------

type Canvas = { w: number; h: number; ch: string[]; fg: string[]; bg: string[]; bold: boolean[] }

function canvas(w: number, h: number, bg: string): Canvas {
  const size = w * h
  return { w, h, ch: new Array<string>(size).fill(" "), fg: new Array<string>(size).fill(""), bg: new Array<string>(size).fill(bg), bold: new Array<boolean>(size).fill(false) }
}

// A piece of the top or hint row: its text, how it stands out, and the pick
// a click on it makes.
type Piece = { text: string; tone?: "ink" | "bright" | "mark" | "on"; pick?: number }

const widthOf = (pieces: readonly Piece[]) => pieces.reduce((sum, piece) => sum + piece.text.length, 0)

// The first choice that fits, from the longest down.
function fitting(choices: readonly (readonly Piece[])[], width: number): readonly Piece[] {
  return choices.find(choice => widthOf(choice) <= width) ?? choices[choices.length - 1] ?? []
}

function writePieces(c: Canvas, y: number, pieces: readonly Piece[], chrome: Chrome, zones?: Zone[]): void {
  let x = 0
  for (const piece of pieces) {
    if (x >= c.w) break
    const text = piece.text.slice(0, c.w - x)
    if (text === "") continue
    const tone = piece.tone ?? "ink"
    const color = tone === "on" ? chrome.ground : tone === "bright" ? chrome.bright : tone === "mark" ? chrome.mark : chrome.ink
    const back = tone === "on" ? chrome.bright : chrome.ground
    for (let k = 0; k < text.length; k++) {
      const i = y * c.w + x + k
      c.ch[i] = text[k] ?? " "
      c.fg[i] = color
      c.bg[i] = back
      c.bold[i] = tone === "bright" || tone === "on"
    }
    if (piece.pick !== undefined && zones) zones.push({ from: x, to: x + text.length, pick: piece.pick })
    x += text.length
  }
}

// The top row's pieces: the status on the left, the keys that fit on the right.
function topPieces(left: readonly (readonly Piece[])[], right: readonly (readonly Piece[])[], width: number): Piece[] {
  const status = fitting(left, width)
  const room = width - widthOf(status) - 2
  const keys = right.find(choice => widthOf(choice) <= room) ?? []
  const pad = Math.max(0, width - widthOf(status) - widthOf(keys))
  return [...status, { text: " ".repeat(pad) }, ...keys]
}

function topOf(inst: Instance): { left: Piece[][]; right: Piece[][] } {
  const zoom = inst.zoom > 1 ? `  zoom ${inst.zoom}` : ""
  const status: Piece[] = inst.note !== "" ? [{ text: `  ${inst.note}`, tone: "mark" }] : [{ text: `  ${toolName(inst)}${zoom}` }]
  const paused: Piece[] = inst.isRunning ? [] : [{ text: "  paused", tone: "mark" }]
  return {
    left: [
      [{ text: " Element lab", tone: "bright" }, ...status, ...paused],
      [{ text: " Lab", tone: "bright" }, ...status, ...paused],
      [{ text: " Lab", tone: "bright" }, ...paused],
    ],
    right: [
      [{ text: `p ${inst.isRunning ? "pauses" : "runs"} · . steps · c clears · s stamps · z x zoom ` }],
      [{ text: `p ${inst.isRunning ? "pause" : "run"} · . step · c clear · s stamp · z x ` }],
      [{ text: "p · . · c · s · z x " }],
      [{ text: "p " }],
    ],
  }
}

function hintOf(inst: Instance): Piece[][] {
  const group = GROUPS[inst.group] ?? GROUPS[0]
  if (group === undefined) return [[]]
  const chosen = inst.choice[inst.group] ?? 0
  const items = (long: boolean): Piece[] =>
    group.items.flatMap((item, i): Piece[] => {
      const label = group.isStamps ? (long ? STAMPS[item]?.name : STAMPS[item]?.short) : long ? MATTER[item]?.name : (SHORT[item] ?? MATTER[item]?.name)
      return [{ text: `${i + 1} ${label ?? ""}`, tone: !inst.isErasing && i === chosen ? "on" : "ink", pick: i }, { text: " " }]
    })
  const erase: Piece[] = [{ text: "0 erase", tone: inst.isErasing ? "on" : "ink", pick: PICK_ERASE }, { text: " " }]
  const nextGroup = GROUPS[(inst.group + 1) % GROUPS.length]
  const more: Piece[] = [{ text: `· tab: ${nextGroup?.short ?? ""}`, pick: PICK_GROUP }]
  const brush = group.isStamps ? "click places" : "[ ] brush"
  return [
    [{ text: " " }, ...items(true), ...erase, ...more, { text: ` · ${brush} · right click erases` }],
    [{ text: " " }, ...items(true), ...erase, ...more, { text: ` · ${brush}` }],
    [{ text: " " }, ...items(true), ...erase, ...more],
    [{ text: " " }, ...items(true), ...more],
    [{ text: " " }, ...items(false), ...erase, ...more],
    [{ text: " " }, ...items(false), { text: "tab", pick: PICK_GROUP }],
    [...items(false)],
  ]
}

// The stamp the cursor would put down, as pixels: where it lands.
function ghostOf(inst: Instance): { origin: P2; plan: Plan } | undefined {
  const tool = toolOf(inst)
  if (tool >= 0 || !inst.isCursorShown) return undefined
  const index = -1 - tool
  const stamp = STAMPS[index]
  const origin = stampOrigin(inst.world, index, inst.cursor[0], inst.cursor[1])
  return stamp === undefined || origin === undefined ? undefined : { origin, plan: planOf(stamp) }
}

// The whole pane as cells: the top row, the board at its zoom, and the hint row.
function canvasOf(inst: Instance, look: Look): Canvas {
  const { columns, rows, world, zoom } = inst
  const c = canvas(columns, rows, look.chrome.ground)
  const top = topOf(inst)
  writePieces(c, 0, topPieces(top.left, top.right, columns), look.chrome)
  const boardRows = rows - 2
  const [camX, camY] = inst.cam
  const xs = Array.from({ length: columns }, (_, col) => camX + Math.floor(col / zoom))
  const ys = Array.from({ length: boardRows * 2 }, (_, row) => camY + Math.floor(row / zoom))
  // A stamp about to go down shows as the outline of its margin, which is
  // air, so the outline hides nothing it lands on or anything put down.
  const ghost = ghostOf(inst)
  const ghostAt = new Set<number>()
  if (ghost !== undefined) {
    const [sw, sh] = ghost.plan.size
    const [gx, gy] = ghost.origin
    for (let x = 0; x < sw; x++) for (const y of [0, sh - 1]) ghostAt.add((gy + y) * world.w + gx + x)
    for (let y = 0; y < sh; y++) for (const x of [0, sw - 1]) ghostAt.add((gy + y) * world.w + gx + x)
  }
  const cursorAt = inst.isCursorShown && ghost === undefined ? inst.cursor[1] * world.w + inst.cursor[0] : -1
  const inkAt = (x: number | undefined, y: number | undefined): string => {
    if (x === undefined || y === undefined || x < 0 || y < 0 || x >= world.w || y >= world.h) return look.inks[0] ?? "#000000"
    const i = y * world.w + x
    if (i === cursorAt || ghostAt.has(i)) return look.inks[INK.cursor] ?? "#ff00ff"
    return look.inks[inkOf(world, i)] ?? "#000000"
  }
  for (let row = 0; row < boardRows; row++) {
    for (let col = 0; col < columns; col++) {
      const a = inkAt(xs[col], ys[2 * row])
      const b = inkAt(xs[col], ys[2 * row + 1])
      const i = (row + 1) * columns + col
      c.ch[i] = a === b ? " " : "▀"
      c.fg[i] = a === b ? "" : a
      c.bg[i] = b
    }
  }
  inst.zones = []
  writePieces(c, rows - 1, fitting(hintOf(inst), columns), look.chrome, inst.zones)
  return c
}

// ---------- The cells as a tree ----------

// The engine unmounts a tree past 100,000 characters or 20,000 nodes. A frame
// near the bounds is drawn a step coarser: near colours merged, then each
// two-pixel cell one colour, then runs too narrow to see folded into their
// neighbour. Each step's estimate is a little over what the tree weighs.
const BUDGET = 90000
const NODES = 18000
type CoarseStep = { near: number; halves: boolean; least: number }
const STEPS: readonly CoarseStep[] = [
  { near: 0, halves: true, least: 1 },
  { near: 18, halves: true, least: 1 },
  { near: 18, halves: false, least: 1 },
  { near: 18, halves: false, least: 2 },
  { near: 48, halves: false, least: 3 },
  { near: 48, halves: false, least: 5 },
  { near: 96, halves: false, least: 8 },
]
const steps = new WeakMap<object, number>()

const shade = (color: string, at: number) => parseInt(color.slice(at, at + 2), 16)

function isNear(a: string, b: string, near: number): boolean {
  if (a === b) return true
  if (near <= 0 || a.length !== 7 || b.length !== 7) return false
  return Math.abs(shade(a, 1) - shade(b, 1)) <= near && Math.abs(shade(a, 3) - shade(b, 3)) <= near && Math.abs(shade(a, 5) - shade(b, 5)) <= near
}

// A cell is two pixels: "▀" its ink over its ground, "▄" its ground over its
// ink, "█" its ink twice, a space its ground twice. Anything else is a glyph.
const isPixel = (ch: string) => ch === " " || ch === "▀" || ch === "▄" || ch === "█"

// The canvas drawn by `make` at the finest step that fits, starting one finer
// than the step this surface last needed, so a busy board costs two tries.
function coarsest(surface: Surface, make: (step: CoarseStep) => RenderElement | undefined): RenderElement {
  const first = Math.max(0, (steps.get(surface) ?? 0) - 1)
  for (let at = first; at < STEPS.length; at++) {
    const tree = make(STEPS[at] ?? { near: 0, halves: true, least: 1 })
    if (tree !== undefined) {
      steps.set(surface, at)
      return tree
    }
  }
  return make({ near: 255, halves: false, least: 4096 }) ?? surface.elements.Box({})
}

// Runs of near colours along a row, at least `least` wide.
function runsOf(x0: number, x1: number, colorAt: (x: number) => string, step: CoarseStep): [number, number, string][] {
  const out: [number, number, string][] = []
  let start = x0
  for (let x = x0 + 1; x <= x1; x++) {
    if (x < x1 && (x - start < step.least || isNear(colorAt(x), colorAt(start), step.near))) continue
    out.push([start, x, colorAt(start)])
    start = x
  }
  return out
}

// The desktop paints a Text span's background only behind the font's glyphs,
// so rows of spans show thin seams, and a "▀" does not split a line in half
// (src/PLAY-CONTRACT.md, "Seen in the real app"). There a row is a row of
// Boxes: a Box for each run of one background, its glyphs in a Text inside,
// and a row of two-pixel cells two half-height rows of Boxes.
function boxTree(surface: Surface, c: Canvas, ground: string, step: CoarseStep, budget: number): RenderElement | undefined {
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
  const halfRow = (x0: number, x1: number, colorAt: (x: number) => string) => {
    size += 78
    nodes++
    return Box({
      flexDirection: "row",
      height: "50%",
      children: runsOf(x0, x1, colorAt, step).map(([from, to, color]) => {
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
    // not the row's commonest, so a thin line still shows.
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
    } else if (hasGlyph) {
      rows.push(Box({ flexDirection: "row", height: 1, children: runsOf(0, c.w, x => groundOf(at + x), { ...step, least: 1, near: 0 }).map(([from, to, color]) => cells(from, to, color)) }))
    } else {
      rows.push(Box({ flexDirection: "row", height: 1, children: runsOf(0, c.w, colorAt, step).map(([from, to, color]) => cells(from, to, color)) }))
    }
    if (size > budget || nodes > NODES) return undefined
  }
  return Box({ flexDirection: "column", backgroundColor: ground, children: rows })
}

// The terminal's rows: one Text a row, a span for each run of one ink over
// one ground, with "▀" for two pixels of different inks. Near inks merge at
// a coarse step, as on the desktop.
function textTree(surface: Surface, c: Canvas, ground: string, step: CoarseStep, budget: number): RenderElement | undefined {
  const { Box, Text } = surface.elements
  let size = 0
  let nodes = 0
  const rows: RenderElement[] = []
  for (let y = 0; y < c.h; y++) {
    const at = y * c.w
    let hasGlyph = false
    for (let x = 0; x < c.w; x++) if (!isPixel(c.ch[at + x] ?? " ")) hasGlyph = true
    const spans: RenderElement[] = []
    const span = (text: string, fg: string, bg: string, bold: boolean) => {
      size += 72 + text.length * 3
      nodes++
      spans.push(Text({ ...(fg === "" ? {} : { color: fg }), backgroundColor: bg, ...(bold ? { bold: true } : {}), children: text }))
    }
    if (hasGlyph) {
      let text = ""
      let fg = ""
      let bg = ""
      let bold = false
      for (let x = 0; x < c.w; x++) {
        const i = at + x
        const ch = c.ch[i] ?? " "
        const ink = ch === " " ? "" : c.fg[i] || ""
        const back = c.bg[i] || ground
        const weight = c.bold[i] ?? false
        const joins = text !== "" && back === bg && (ink === "" || fg === "" || (ink === fg && weight === bold))
        if (!joins) {
          if (text !== "") span(text, fg, bg, bold)
          text = ""
          fg = ink
          bg = back
          bold = weight
        } else if (fg === "" && ink !== "") {
          fg = ink
          bold = weight
        }
        text += ch
      }
      if (text !== "") span(text, fg, bg, bold)
    } else {
      const upper = (x: number) => {
        const i = at + x
        return c.ch[i] === "▀" ? c.fg[i] || ground : c.bg[i] || ground
      }
      const lower = (x: number) => c.bg[at + x] || ground
      // Two passes of runs: each run takes its first cell's two inks.
      const marks: [number, number, string, string][] = []
      let start = 0
      for (let x = 1; x <= c.w; x++) {
        const isSame = x < c.w && (x - start < step.least || (step.halves ? isNear(upper(x), upper(start), step.near) && isNear(lower(x), lower(start), step.near) : isNear(upper(x), upper(start), step.near)))
        if (isSame) continue
        const up = upper(start)
        marks.push([start, x, up, step.halves ? lower(start) : up])
        start = x
      }
      for (const [from, to, up, down] of marks) span((up === down ? " " : "▀").repeat(to - from), up === down ? "" : up, down, false)
    }
    size += 60
    nodes++
    rows.push(Text({ mono: true, wrap: "clip", children: spans }))
    if (size > budget || nodes > NODES) return undefined
  }
  return Box({ flexDirection: "column", backgroundColor: ground, children: rows })
}

// Whether the surface is the desktop app, which draws cells as Boxes.
const desktops = new WeakSet<object>()

function onDesktop(surface: object, props: JsonValue): void {
  const kind = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { surface?: unknown }).surface : undefined
  if (kind === "desktop") desktops.add(surface)
  else desktops.delete(surface)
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

function draw(surface: Surface, inst: Instance): RenderElement {
  const look = lookOf(inst.dark)
  const isDesktop = desktops.has(surface)
  let c: Canvas
  if (inst.columns < MIN_COLUMNS || inst.rows < MIN_ROWS) {
    c = canvas(Math.max(1, inst.columns), Math.max(1, inst.rows), look.chrome.ground)
    smallNote("Make the pane a little bigger to play.", c.w, c.h).forEach((line, y) => writePieces(c, y, [{ text: line }], look.chrome))
  } else c = canvasOf(inst, look)
  const ground = look.inks[0] ?? look.chrome.ground
  return coarsest(surface, step => (isDesktop ? boxTree(surface, c, ground, step, BUDGET) : textTree(surface, c, ground, step, BUDGET)))
}

// ---------- The clock ----------

const instances = new WeakMap<object, Instance>()

// How often the world ticks, or 0 when nothing in it moves by itself.
function cadence(inst: Instance, surface: Surface): number {
  if (!surface.isWindowFocused || !inst.isRunning || inst.columns < MIN_COLUMNS || inst.rows < MIN_ROWS) return 0
  return isLive(inst.world) ? TICK_MS : 0
}

function sync(surface: Surface, inst: Instance): void {
  const ms = cadence(inst, surface)
  if (inst.clock?.ms === ms) return
  inst.clock?.stop()
  inst.clock = ms > 0 ? { ms, stop: surface.every(ms, () => act(surface, tick)) } : undefined
}

function tick(inst: Instance, surface: Surface): boolean {
  if (!surface.isWindowFocused || !inst.isRunning) return false
  return step(inst.world)
}

// Applies a change and asks for the frame that shows it; then starts or
// stops the clock.
function act(surface: Surface, change: (inst: Instance, surface: Surface) => boolean): void {
  const inst = instances.get(surface)
  if (inst === undefined) return
  if (change(inst, surface)) surface.setState({ n: (surface.state?.n ?? 0) + 1 })
  sync(surface, inst)
}

// ---------- Input ----------

const ARROWS: Readonly<Record<string, P2>> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }

// Paints one dab, or puts the stamp down, at world pixel (x, y).
function apply(inst: Instance, mode: number, x: number, y: number): boolean {
  const { world } = inst
  if (mode < 0) {
    const index = -1 - mode
    const origin = stampOrigin(world, index, x, y)
    if (origin === undefined) {
      inst.note = `the ${STAMPS[index]?.name ?? "stamp"} needs a bigger pane`
      return true
    }
    return placeStamp(world, index, origin[0], origin[1])
  }
  const radius = PHASE[mode] === CIRCUIT ? inst.brush[1] : inst.brush[0]
  return paint(world, x, y, mode, radius)
}

// Paints along the line from the stroke's last pixel, so a quick drag
// leaves no gaps.
function paintLine(inst: Instance, stroke: Stroke, x: number, y: number): void {
  let [cx, cy] = [stroke.x, stroke.y]
  const dx = Math.abs(x - cx)
  const dy = -Math.abs(y - cy)
  const sx = cx < x ? 1 : -1
  const sy = cy < y ? 1 : -1
  let error = dx + dy
  for (let guard = 0; guard < 4096; guard++) {
    apply(inst, stroke.mode, cx, cy)
    if (cx === x && cy === y) break
    const twice = 2 * error
    if (twice >= dy) {
      error += dy
      cx += sx
    }
    if (twice <= dx) {
      error += dx
      cy += sy
    }
  }
  stroke.x = x
  stroke.y = y
}

// The world pixel under a pointer, under the top row, at this zoom.
function pixelOf(inst: Instance, e: ClientPointerEvent): P2 {
  const fx = e.fine ? e.fine.x : e.x + 0.5
  const fy = e.fine ? e.fine.y : e.y + 0.25
  const vx = Math.floor(fx)
  const vy = Math.floor((fy - 1) * 2)
  return [inst.cam[0] + Math.floor(vx / inst.zoom), inst.cam[1] + Math.floor(vy / inst.zoom)]
}

// The pick a number key or a click on the hint row makes.
function pick(inst: Instance, index: number): boolean {
  if (index === PICK_ERASE) {
    inst.isErasing = true
    return true
  }
  if (index === PICK_GROUP) {
    inst.group = (inst.group + 1) % GROUPS.length
    inst.isErasing = false
    return true
  }
  const group = GROUPS[inst.group]
  if (group === undefined || index < 0 || index >= group.items.length) return false
  inst.choice[inst.group] = index
  inst.isErasing = false
  return true
}

function onPointer(inst: Instance, e: ClientPointerEvent): boolean {
  if (inst.columns < MIN_COLUMNS || inst.rows < MIN_ROWS) return false
  const { world } = inst
  if (e.type === "down" && e.y === inst.rows - 1 && inst.stroke === undefined) {
    const zone = inst.zones.find(each => e.x >= each.from && e.x < each.to)
    return zone === undefined ? false : pick(inst, zone.pick)
  }
  if (e.type === "leave") {
    const was = inst.isCursorShown
    inst.isCursorShown = false
    return was
  }
  if (e.type === "enter") return false
  const [x, y] = pixelOf(inst, e)
  const isInside = e.y >= 1 && e.y < inst.rows - 1 && x >= 0 && y >= 0 && x < world.w && y < world.h
  const isMoved = !inst.isCursorShown || inst.cursor[0] !== x || inst.cursor[1] !== y
  if (isInside) inst.cursor = [x, y]
  if (e.type === "down") {
    if (!isInside) return false
    inst.note = ""
    let mode = e.button === "right" ? AIR : toolOf(inst)
    // The battery brush on a battery turns it back to wire: a pad's switch.
    if (mode === BATTERY && world.kind[y * world.w + x] === BATTERY) mode = WIRE
    inst.isCursorShown = mode < 0
    inst.stroke = { mode, x, y }
    apply(inst, mode, x, y)
    // A stamp is put down once, not dragged.
    if (mode < 0) inst.stroke = undefined
    return true
  }
  if (e.type === "up") {
    const had = inst.stroke !== undefined
    inst.stroke = undefined
    return had
  }
  if (inst.stroke !== undefined && e.button !== undefined) {
    paintLine(inst, inst.stroke, clamp(x, 0, world.w - 1), clamp(y, 0, world.h - 1))
    return true
  }
  inst.stroke = undefined
  if (!isInside) return false
  inst.isCursorShown = true
  return isMoved
}

function onKey(inst: Instance, e: ClientKeyEvent): boolean {
  if (inst.columns < MIN_COLUMNS || inst.rows < MIN_ROWS || e.ctrl || e.meta) return false
  const { world } = inst
  const key = e.key
  const arrow = ARROWS[key]
  if (arrow !== undefined) {
    const by = e.shift ? 4 : 1
    inst.cursor = [clamp(inst.cursor[0] + arrow[0] * by, 0, world.w - 1), clamp(inst.cursor[1] + arrow[1] * by, 0, world.h - 1)]
    inst.isCursorShown = true
    fitCamera(inst, inst.cursor)
    return true
  }
  inst.note = ""
  if (key === "p" || key === " " || key === "space") {
    inst.isRunning = !inst.isRunning
    if (inst.isRunning) wakeAll(world)
    return true
  }
  if (key === ".") {
    inst.isRunning = false
    step(world)
    return true
  }
  if (key === "return") {
    const [x, y] = inst.cursor
    let mode = toolOf(inst)
    if (mode === BATTERY && world.kind[y * world.w + x] === BATTERY) mode = WIRE
    apply(inst, mode, x, y)
    inst.isCursorShown = true
    return true
  }
  if (key === "tab") {
    inst.group = (inst.group + (e.shift ? GROUPS.length - 1 : 1)) % GROUPS.length
    inst.isErasing = false
    return true
  }
  if (key === "s") {
    if (inst.group === STAMP_GROUP && !inst.isErasing) inst.choice[STAMP_GROUP] = ((inst.choice[STAMP_GROUP] ?? 0) + 1) % STAMPS.length
    inst.group = STAMP_GROUP
    inst.isErasing = false
    return true
  }
  if (key === "0") return pick(inst, PICK_ERASE)
  if (key.length === 1 && key >= "1" && key <= "9") return pick(inst, Number(key) - 1)
  if (key === "[" || key === "]") {
    const at = brushIndex(inst)
    const was = inst.brush[at]
    inst.brush[at] = clamp(was + (key === "]" ? 1 : -1), 0, BRUSH_MAX)
    return inst.brush[at] !== was
  }
  if (key === "z" || key === "x") return zoomTo(inst, inst.zoom + (key === "z" ? 1 : -1))
  if (key === "c") {
    clearWorld(world)
    return true
  }
  if (key === "r") {
    seedLab(world)
    inst.isRunning = true
    return true
  }
  return false
}

// ---------- The module ----------

type Props = { scene: string; ask: number; dark: boolean; seed: number | undefined; size: P2 | undefined }

function propsOf(props: JsonValue): Props {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as Record<string, JsonValue | undefined>) : {}
  const size = Array.isArray(p.size) ? p.size : []
  const [w, h] = [Number(size[0] ?? 0), Number(size[1] ?? 0)]
  return {
    scene: typeof p.scene === "string" ? p.scene : "",
    ask: typeof p.ask === "number" ? p.ask : 0,
    dark: typeof p.dark === "boolean" ? p.dark : true,
    seed: typeof p.seed === "number" ? p.seed : undefined,
    size: w > 0 && h > 0 ? [w, h] : undefined,
  }
}

// The region this instance has: its laid-out size, or before the first
// layout the size the pane asked for.
function regionOf(p: Props, surface: Surface): P2 {
  const w = surface.columns > 0 ? surface.columns : (p.size?.[0] ?? 72)
  const h = surface.rows > 0 ? surface.rows : (p.size?.[1] ?? 24)
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

// The world fills the board at zoom 1; a deeper zoom shows part of it.
const worldSize = (columns: number, rows: number): P2 => [Math.max(1, columns), Math.max(2, 2 * (rows - 2))]

function instanceOf(p: Props, columns: number, rows: number, seed: number): Instance {
  const [w, h] = worldSize(columns, rows)
  const world = newWorld(w, h, seed)
  seedLab(world)
  return {
    ask: p.ask,
    scene: p.scene,
    dark: p.dark,
    columns,
    rows,
    world,
    group: 0,
    choice: GROUPS.map(() => 0),
    isErasing: false,
    brush: [2, 0],
    zoom: 1,
    cam: [0, 0],
    cursor: [Math.floor(w / 2), Math.floor(h / 2)],
    isCursorShown: false,
    isRunning: true,
    stroke: undefined,
    zones: [],
    note: "",
    clock: undefined,
  }
}

// Draws `world` as a pane of `columns` by `rows` would, by the same path as
// a frame: for the tests of a frame's bounds.
export function drawWorld(surface: Surface, world: World, columns: number, rows: number, dark: boolean, isDesktop: boolean): RenderElement {
  const inst = instanceOf({ scene: "", ask: 0, dark, seed: world.seed, size: [columns, rows] }, columns, rows, world.seed)
  inst.world = world
  if (isDesktop) desktops.add(surface)
  else desktops.delete(surface)
  return draw(surface, inst)
}

const Play: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const p = propsOf(props)
  const [columns, rows] = regionOf(p, surface)
  let inst = instances.get(surface)
  if (surface.state === undefined || inst === undefined) {
    inst?.clock?.stop()
    inst = instanceOf(p, columns, rows, p.seed ?? freshSeed())
    instances.set(surface, inst)
    if (surface.state === undefined) {
      surface.onKey(e => act(surface, each => onKey(each, e)))
      surface.onPointer(e => act(surface, each => onPointer(each, e)))
      surface.setState({ n: 0 })
    }
  } else if (p.ask !== inst.ask || p.scene !== inst.scene) {
    // Play pressed again: start over.
    inst.clock?.stop()
    inst = instanceOf(p, columns, rows, p.seed ?? inst.world.seed)
    instances.set(surface, inst)
  } else if (columns !== inst.columns || rows !== inst.rows) {
    inst.columns = columns
    inst.rows = rows
    const [w, h] = worldSize(columns, rows)
    inst.world = refit(inst.world, w, h)
    inst.cursor = [clamp(inst.cursor[0], 0, w - 1), clamp(inst.cursor[1], 0, h - 1)]
    fitCamera(inst, undefined)
  }
  inst.dark = p.dark
  sync(surface, inst)
  return draw(surface, inst)
}

export default Play
