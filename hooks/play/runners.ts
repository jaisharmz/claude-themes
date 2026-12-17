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

// The runners backdrops (src/themes/runners.ts), played, each in its scene's
// palette and drawn in half-cell "▀" pixels.
//
// stack: a slab slides across over the tower and a press drops it; what
// hangs past the slab below is cut off and falls, the tower grows, the view
// rises, and the slabs speed up. A clean stop flashes a ring, and three in a
// row win back two pixels of width. A slab that misses ends the game.
//
// collect: a runner on a three-lane railway, seen from behind. Switch lanes,
// jump barriers and slide under bars to grab the coins; trains and barriers
// end the run. The track speeds up.
//
// dodge: the same railway, the other way round. Coins roll down the lanes and
// rain from the sky, and the run ends at the first one touched; each coin
// that goes by untouched counts.
//
// Every variant keeps its best score in the state.

export type Variant = "stack" | "collect" | "dodge"
const VARIANTS: readonly Variant[] = ["stack", "collect", "dodge"]
const NAMES: Record<Variant, string> = { stack: "Slab tower", collect: "Rail runner", dodge: "Coin dodger" }

const MIN_COLUMNS = 24
const MIN_ROWS = 10
// The whole play pane, at full detail. Wide costs little (more land at each
// side of a track whose width the height sets); tall costs a row of Boxes a
// row, and past 56 a wide board drew its trains big enough to push a frame
// past the engine's bounds.
const MAX_COLUMNS = 280
const MAX_ROWS = 56
// Sprite slots for the things on the track in view at once.
const THING_SLOTS = 16
// How old a posted run may be and still carry on by itself when it comes
// back; older, it comes back paused.
const RESUME_MS = 60_000
// How long after a run ends before a key runs the next one.
const AGAIN_MS = 700
const TICK_MS = 33
const DT = TICK_MS / 1000
const BUDGET = 90000

// ---------- State ----------

export type Slab = { x: number; width: number }
export type Piece = { x: number; y: number; width: number; vx: number; vy: number; level: number }
export type Stack = {
  // The board in pixels the tower was laid out for.
  pw: number
  ph: number
  base: Slab
  slabs: Slab[]
  slide: { x: number; width: number; dir: number }
  pieces: Piece[]
  // How far the view has risen, in pixels.
  cam: number
  phase: "ready" | "play" | "over"
  perfect: number
  flash: number
  // Drawn for each tower: the side its first slab comes from (1 the left,
  // -1 the right) and how fast its slabs start out, so no two towers open
  // the same way.
  first: number
  pace: number
}

export type Thing = {
  kind: "coin" | "train" | "low" | "high"
  lane: number
  // Where along the track it stands (a train's front), in lanes.
  at: number
  len: number
  // A coin's height above the rails, its fall, and how fast it rolls at the
  // runner on top of the track's own speed.
  h: number
  vy: number
  roll: number
  isRain: boolean
  livery: number
  done: boolean
  // Its number in the order it was laid, which keeps its sprite's slot on
  // the desktop while it is in view.
  id?: number
}
export type Rail = {
  things: Thing[]
  next: number
  travel: number
  speed: number
  lane: number
  x: number
  y: number
  vy: number
  slide: number
  stride: number
  phase: "ready" | "play" | "over"
  score: number
  why: string
  rng: number
  // How many things have been laid, for each one's id.
  made?: number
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
  stack?: Stack
  rail?: Rail
  n: number
  // Seconds of a count of three before a run brought back from a post goes
  // on, so it never jumps straight back to full speed.
  wait?: number
  // When the run was last posted, by the wall clock, so a new instance can
  // tell a quick re-create from a pane opened again after a while.
  savedAt?: number
  // When the last run ended, by the wall clock: a key in the moment after is
  // one held from the run, not a wish for the next.
  endedAt?: number
}

type Surface = ClientSurface<State>

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

function hash(a: number, b: number): number {
  let t = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)
  t = Math.imul(t ^ (t >>> 13), 1274126177)
  return (t ^ (t >>> 16)) >>> 0
}

// The rail's dice, seeded and kept in its state, so a run can be replayed.
function roll(r: Rail): number {
  let t = (r.rng = (r.rng + 0x6d2b79f5) | 0)
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

function mix(a: string, b: string, share: number): string {
  const channel = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)
  let out = "#"
  for (let i = 0; i < 3; i++) out += Math.round(channel(a, i) + (channel(b, i) - channel(a, i)) * share).toString(16).padStart(2, "0")
  return out
}

// The backdrop's color wheel for the slabs.
function hex(hue: number, saturation: number, lightness: number): string {
  const light = lightness / 100
  const reach = (saturation / 100) * Math.min(light, 1 - light)
  const channel = (offset: number) => {
    const turn = (offset + hue / 30) % 12
    const value = light - reach * Math.max(-1, Math.min(turn - 3, 9 - turn, 1))
    return Math.round(value * 255)
      .toString(16)
      .padStart(2, "0")
  }
  return `#${channel(0)}${channel(8)}${channel(4)}`
}

// ---------- Stack ----------

const THICK = 4
const FALL = 160

const pedestalTop = (s: Stack) => s.ph - 5
// A tower kept from before it had a pace starts at the old speed.
const slideSpeed = (s: Stack) => s.pw * Math.min(1.15, (0.5 + 0.035 * s.slabs.length) * (s.pace ?? 1))

function newStack(pw: number, ph: number, seed: number): Stack {
  const width = Math.max(8, Math.round(pw * 0.34))
  const dice = hash(seed, 7)
  const first = dice % 2 === 0 ? 1 : -1
  const pace = 0.85 + ((dice >>> 8) % 1000) / 1000 * 0.3
  const s: Stack = { pw, ph, base: { x: Math.round((pw - width) / 2), width }, slabs: [], slide: { x: 0, width, dir: 1 }, pieces: [], cam: 0, phase: "ready", perfect: 0, flash: 0, first, pace }
  enter(s)
  return s
}

// Slabs come in from the left and the right by turns, as the backdrop's do
// along its two axes, the first from the tower's own side.
function enter(s: Stack): void {
  const width = s.slide.width
  if (s.slabs.length % 2 === 0 ? (s.first ?? 1) === 1 : (s.first ?? 1) !== 1) {
    s.slide.x = -width * 0.3
    s.slide.dir = 1
  } else {
    s.slide.x = s.pw - width * 0.7
    s.slide.dir = -1
  }
}

// The tower laid out again for a board of another size: the slabs as wide
// across it as they were, on a pedestal at its foot, the view following the
// tower, so a resize never starts it over ("it just got reset").
function rescaleStack(s: Stack, pw: number, ph: number): void {
  const across = pw / s.pw
  const drop = ph - s.ph
  const scale = (slab: Slab) => {
    slab.x *= across
    slab.width *= across
  }
  scale(s.base)
  s.slabs.forEach(scale)
  scale(s.slide)
  for (const piece of s.pieces) {
    scale(piece)
    piece.vx *= across
    piece.y += drop
  }
  s.pw = pw
  s.ph = ph
  s.cam = camTarget(s)
}

// Where the view wants to be: the sliding slab well below the score.
const camTarget = (s: Stack) => Math.max(0, s.ph * 0.4 - (pedestalTop(s) - (s.slabs.length + 1) * THICK))

function drop(st: State, s: Stack): void {
  const below = s.slabs[s.slabs.length - 1] ?? s.base
  const slide = s.slide
  const level = s.slabs.length + 1
  const y = pedestalTop(s) - level * THICK
  const isExact = Math.abs(slide.x - below.x) < 0.75
  if (isExact) slide.x = below.x
  const left = Math.max(slide.x, below.x)
  const right = Math.min(slide.x + slide.width, below.x + below.width)
  const keep = right - left
  if (keep <= 0.5) {
    s.pieces.push({ x: slide.x, y, width: slide.width, vx: slide.dir * 10, vy: 0, level })
    s.phase = "over"
    st.endedAt = Date.now()
    return
  }
  let placed: Slab = { x: left, width: keep }
  if (isExact) {
    s.perfect++
    s.flash = 0.6
    // Three clean stops in a row win back a little width.
    if (s.perfect % 3 === 0) placed = { x: Math.max(0, left - 1), width: Math.min(s.base.width, keep + 2) }
  } else {
    s.perfect = 0
    // The overhang drops off the side it sticks out of.
    if (slide.x < below.x) s.pieces.push({ x: slide.x, y, width: below.x - slide.x, vx: -14, vy: 0, level })
    else s.pieces.push({ x: right, y, width: slide.x + slide.width - right, vx: 14, vy: 0, level })
  }
  s.slabs.push(placed)
  st.best.stack = Math.max(st.best.stack, s.slabs.length)
  s.slide = { x: 0, width: placed.width, dir: 1 }
  enter(s)
}

function stepStack(s: Stack): void {
  if (s.phase === "play") {
    const slide = s.slide
    slide.x += slide.dir * slideSpeed(s) * DT
    const low = -slide.width * 0.3
    const high = s.pw - slide.width * 0.7
    if (slide.x > high) {
      slide.x = 2 * high - slide.x
      slide.dir = -1
    } else if (slide.x < low) {
      slide.x = 2 * low - slide.x
      slide.dir = 1
    }
  }
  for (const piece of s.pieces) {
    piece.vy += FALL * DT
    piece.y += piece.vy * DT
    piece.x += piece.vx * DT
  }
  s.pieces = s.pieces.filter(piece => piece.y + s.cam < s.ph + 4)
  const target = camTarget(s)
  s.cam += (target - s.cam) * Math.min(1, DT * 8)
  if (Math.abs(target - s.cam) < 0.05) s.cam = target
  s.flash = Math.max(0, s.flash - DT)
}

function stackKey(st: State, s: Stack, key: string): boolean {
  if (key !== " " && key !== "space" && key !== "return" && key !== "down" && key !== "s" && key !== "j") return false
  if (s.phase === "over") return false
  if (s.phase === "ready") {
    s.phase = "play"
    return true
  }
  drop(st, s)
  return true
}

const SKY = { light: ["#f6f3fc", "#e7e2f5", "#d5cdec"], dark: ["#2c2f63", "#1b1f45", "#11142c"] }
const STACK = {
  light: { ground: "#eeeaf6", top: "#bbb3da", right: "#a49cc9", left: "#8e86b8", score: "#3b3470", ring: "#6a5cd6", glow: "#8e7cff" },
  dark: { ground: "#0f1220", top: "#2f3762", right: "#232a4d", left: "#1a2040", score: "#f4ecff", ring: "#fff6e0", glow: "#8e7cff" },
}

const slabColors = (level: number): [string, string, string] => {
  const hue = (196 + level * 12) % 360
  return [hex(hue, 58, 66), hex(hue, 52, 51), hex(hue, 50, 41)]
}

// A slab front on, with a corner of its other face showing: the top face
// light, the left face darker than the right, as the backdrop's iso slabs.
function slabPixels(p: Pixels, x: number, width: number, top: number, colors: readonly [string, string, string]): void {
  const left = Math.round(x)
  const right = Math.round(x + width)
  const split = Math.round(x + width * 0.45)
  for (let px = left; px < right; px++) {
    plot(p, px, top, colors[0])
    for (let dy = 1; dy < THICK; dy++) plot(p, px, top + dy, px < split ? colors[2] : colors[1])
  }
}

function drawStack(c: Canvas, st: State, s: Stack, top: number, board: Board, isCoarse: boolean): void {
  const tone = st.dark ? STACK.dark : STACK.light
  const sky = st.dark ? SKY.dark : SKY.light
  const { pw, ph } = board
  const p = pixels(pw, ph, tone.ground)
  // The sky in bands, a faint glow behind the tower.
  for (let y = 0; y < ph; y++) {
    const share = y / ph
    const band = share < 0.6 ? mix(sky[0] ?? "", sky[1] ?? "", Math.round((share / 0.6) * 6) / 6) : mix(sky[1] ?? "", sky[2] ?? "", Math.round(((share - 0.6) / 0.4) * 4) / 4)
    for (let x = 0; x < pw; x++) {
      const far = Math.hypot((x - pw / 2) / (pw * 0.5), (y - ph * 0.45) / (ph * 0.5))
      const glow = far < 0.45 ? 0.16 : far < 0.8 ? 0.08 : 0
      plot(p, x, y, glow > 0 ? mix(band, tone.glow, glow) : band)
    }
  }
  const at = (y: number) => Math.round(y + s.cam)
  // The pedestal runs below the board.
  const baseTop = at(pedestalTop(s))
  const base = s.base
  for (let x = Math.round(base.x); x < Math.round(base.x + base.width); x++) {
    plot(p, x, baseTop, tone.top)
    for (let y = baseTop + 1; y < ph; y++) plot(p, x, y, x < Math.round(base.x + base.width * 0.45) ? tone.left : tone.right)
  }
  s.slabs.forEach((slab, i) => slabPixels(p, slab.x, slab.width, at(pedestalTop(s) - (i + 1) * THICK), slabColors(i + 1)))
  // A clean stop: a ring round the slab just placed.
  const last = s.slabs[s.slabs.length - 1]
  if (s.flash > 0 && last !== undefined && Math.floor(s.flash * 10) % 2 === 0) {
    const y = at(pedestalTop(s) - s.slabs.length * THICK)
    const left = Math.round(last.x) - 1
    const right = Math.round(last.x + last.width)
    for (let x = left; x <= right; x++) plot(p, x, y - 1, tone.ring)
    for (let dy = 0; dy < THICK; dy++) {
      plot(p, left, y + dy, tone.ring)
      plot(p, right, y + dy, tone.ring)
    }
  }
  if (s.phase !== "over") slabPixels(p, s.slide.x, s.slide.width, at(pedestalTop(s) - (s.slabs.length + 1) * THICK), slabColors(s.slabs.length + 1))
  for (const piece of s.pieces) slabPixels(p, piece.x, piece.width, at(piece.y), slabColors(piece.level))
  // The height, large, over the top of the board.
  const scale = ph >= 30 ? 2 : 1
  const text = String(s.slabs.length)
  const across = text.length * 4 * scale - scale
  digits(p, Math.round((pw - across) / 2), 2, s.slabs.length, tone.score, scale)
  blit(c, p, top, board, isCoarse)
}

// ---------- The railway ----------

// Lengths in lanes, times in seconds, as in the backdrop. The runner is a
// lane tall; a jump clears about 1.15 lanes.
const RUN = { start: 7, gain: 0.11, top: { collect: 15, dodge: 16 }, jump: 6.6, gravity: 19, slide: 0.7, dive: 9, shift: 10, body: 1, low: 0.45, coin: 0.45, depth: 46, rain: 22, fall: 14 }

function newRail(seed: number): Rail {
  return { things: [], next: 14, travel: 0, speed: RUN.start, lane: 0, x: 0, y: 0, vy: 0, slide: 0, stride: 0, phase: "ready", score: 0, why: "", rng: seed | 0 }
}

function add(r: Rail, kind: Thing["kind"], lane: number, at: number, extra: Partial<Thing> = {}): void {
  r.made = (r.made ?? 0) + 1
  r.things.push({ kind, lane, at, len: 0, h: RUN.coin, vy: 0, roll: 0, isRain: false, livery: 0, done: false, id: r.made, ...extra })
}

const lanePick = (r: Rail, not: readonly number[] = []): number => {
  const free = [-1, 0, 1].filter(lane => !not.includes(lane))
  return free[Math.floor(roll(r) * free.length)] ?? 0
}

function weighted(r: Rail, choices: readonly (readonly [string, number])[]): string {
  const total = choices.reduce((sum, [, weight]) => sum + weight, 0)
  let left = roll(r) * total
  for (const [name, weight] of choices) {
    left -= weight
    if (left <= 0) return name
  }
  return choices[0]?.[0] ?? ""
}

// The next stretch of track for the collector: each leaves a lane free.
function spawnCollect(r: Rail): void {
  const at = r.next
  const busy = r.travel > 60
  const kind = weighted(r, [["line", 3], ["train", 2.5], ["pair", busy ? 1.6 : 0], ["low", 2], ["high", 2], ["slalom", 1.4]])
  let length = 8
  if (kind === "line") {
    const lane = lanePick(r)
    const count = 5 + Math.floor(roll(r) * 4)
    for (let i = 0; i < count; i++) add(r, "coin", lane, at + i * 1.6)
    length = count * 1.6
  } else if (kind === "train" || kind === "pair") {
    const first = lanePick(r)
    const len = 10 + Math.floor(roll(r) * 9)
    add(r, "train", first, at, { len, livery: Math.floor(roll(r) * 3) })
    const blocked = [first]
    if (kind === "pair") {
      const second = lanePick(r, blocked)
      blocked.push(second)
      add(r, "train", second, at + 2 + roll(r) * 3, { len, livery: Math.floor(roll(r) * 3) })
    }
    const free = lanePick(r, blocked)
    for (let k = 0; k < len; k += 1.8) add(r, "coin", free, at + k)
    length = len + 5
  } else if (kind === "low") {
    const lane = lanePick(r)
    add(r, "low", lane, at + 3)
    // An arc over the barrier, high enough that only a jump takes it.
    for (const [dz, h] of [[-1.2, 1.3], [0, 1.6], [1.2, 1.3]] as const) add(r, "coin", lane, at + 3 + dz, { h })
    if (r.travel > 120 && roll(r) < 0.5) add(r, "low", lanePick(r, [lane]), at + 3)
    length = 6
  } else if (kind === "high") {
    const lane = lanePick(r)
    add(r, "high", lane, at + 4)
    for (const dz of [-2, 0, 2]) add(r, "coin", lane, at + 4 + dz, { h: 0.25 })
    length = 7
  } else {
    let lane = lanePick(r)
    for (let i = 0; i < 5; i++) {
      add(r, "coin", lane, at + i * 5)
      lane = lane === 0 ? (roll(r) < 0.5 ? -1 : 1) : 0
    }
    length = 22
  }
  r.next = at + length + Math.max(7, r.speed * 0.9)
}

// The next stretch for the dodger: coins that roll at it, coins that rain,
// and walls of coins to jump.
function spawnDodge(r: Rail): void {
  const at = r.next
  const pace = 2 + r.speed * 0.25
  const kind = weighted(r, [["roll", 3], ["pair", r.travel > 40 ? 2 : 0.5], ["rain", 2], ["wall", r.travel > 60 ? 1.5 : 0], ["sweep", 1.2]])
  let length = 8
  if (kind === "roll" || kind === "pair") {
    const lane = lanePick(r)
    const count = 3 + Math.floor(roll(r) * 4)
    for (let i = 0; i < count; i++) add(r, "coin", lane, at + i * 1.4, { roll: pace })
    if (kind === "pair") {
      const other = lanePick(r, [lane])
      for (let i = 0; i < count; i++) add(r, "coin", other, at + 3 + i * 1.4, { roll: pace })
    }
    length = count * 1.4 + 3
  } else if (kind === "rain") {
    const count = 3 + Math.floor(roll(r) * 3)
    for (let i = 0; i < count; i++) add(r, "coin", lanePick(r), at + i * 3.2, { h: 8, isRain: true })
    length = count * 3.2
  } else if (kind === "wall") {
    for (const lane of [-1, 0, 1]) add(r, "coin", lane, at + 2)
    length = 4
  } else {
    // A diagonal of rolling coins, one lane after another.
    const order = roll(r) < 0.5 ? [-1, 0, 1] : [1, 0, -1]
    order.forEach((lane, i) => add(r, "coin", lane, at + i * 2.5, { roll: pace * 0.6 }))
    length = 8
  }
  r.next = at + length + Math.max(6, r.speed * 0.8)
}

function crash(st: State, r: Rail, why: string): void {
  st.endedAt = Date.now()
  r.phase = "over"
  r.why = why
  st.best[st.variant] = Math.max(st.best[st.variant], r.score)
}

function stepRail(st: State, r: Rail): void {
  const isDodge = st.variant === "dodge"
  const before = r.travel
  r.speed = Math.min(isDodge ? RUN.top.dodge : RUN.top.collect, r.speed + RUN.gain * DT)
  r.travel += r.speed * DT
  r.stride += r.speed * DT
  const reach = RUN.shift * DT
  r.x = Math.abs(r.lane - r.x) <= reach ? r.lane : r.x + Math.sign(r.lane - r.x) * reach
  if (r.y > 0 || r.vy > 0) {
    r.vy -= RUN.gravity * DT
    r.y += r.vy * DT
    if (r.y <= 0) {
      r.y = 0
      r.vy = 0
    }
  }
  r.slide = Math.max(0, r.slide - DT)
  while (r.next < r.travel + RUN.depth) (isDodge ? spawnDodge : spawnCollect)(r)

  const low = r.y
  const high = r.y + (r.slide > 0 ? RUN.low : RUN.body)
  for (const thing of r.things) {
    if (thing.done) continue
    const was = thing.at - before
    if (thing.roll > 0) thing.at -= thing.roll * DT
    if (thing.isRain && thing.h > RUN.coin && thing.at - r.travel < RUN.rain) {
      thing.vy -= RUN.fall * DT
      thing.h = Math.max(RUN.coin, thing.h + thing.vy * DT)
      if (thing.h === RUN.coin) thing.vy = 0
    }
    const z = thing.at - r.travel
    const isBeside = Math.abs(r.x - thing.lane) < 0.55
    // Swept, so a fast coin cannot skip the runner between two ticks.
    const isPassing = was >= -0.35 && z <= 0.35
    if (thing.kind === "coin") {
      if (isPassing && isBeside && high > thing.h - 0.2 && low < thing.h + 0.2) {
        thing.done = true
        if (isDodge) {
          crash(st, r, "touched a coin")
          return
        }
        r.score++
        st.best.collect = Math.max(st.best.collect, r.score)
      } else if (isDodge && z < -0.6) {
        thing.done = true
        r.score++
        st.best.dodge = Math.max(st.best.dodge, r.score)
      }
    } else if (thing.kind === "train") {
      if (isBeside && z <= 0.3 && z + thing.len >= -0.3) return crash(st, r, "ran into a train")
    } else if (thing.kind === "low") {
      if (isPassing && isBeside && low < 0.5) return crash(st, r, "tripped on a barrier")
    } else if (isPassing && isBeside && high > 0.6 && low < 0.95) return crash(st, r, "hit a bar")
  }
  r.things = r.things.filter(thing => thing.at + thing.len > r.travel - 4 && !(thing.kind === "coin" && thing.done))
}

function railKey(r: Rail, key: string): boolean {
  const isStart = r.phase === "ready"
  if (key === "left" || key === "a" || key === "h") r.lane = Math.max(-1, r.lane - 1)
  else if (key === "right" || key === "d" || key === "l") r.lane = Math.min(1, r.lane + 1)
  else if (key === "up" || key === "w" || key === "k" || key === " " || key === "space") {
    if (r.y === 0 && r.vy === 0) {
      r.vy = RUN.jump
      r.slide = 0
    }
  } else if (key === "down" || key === "s" || key === "j") {
    // In the air it dives, then slides on landing.
    if (r.y > 0) r.vy = -RUN.dive
    r.slide = RUN.slide
  } else if (!(isStart && key === "return")) return false
  if (isStart) r.phase = "play"
  return true
}

// The backdrop's day and night palettes for the railway.
type Palette = { ground: string; sky: [string, string, string]; skyline: string; land: string; bed: string; bedLine: string; sleeper: string; rail: string; post: string; liveries: [string, string, string, string][]; glass: string; light: string; gold: string; goldEdge: string; goldShine: string; hud: string; hudText: string; bar: [string, string] }
const DAY: Palette = {
  ground: "#e9e2d6",
  sky: ["#8ec6ea", "#c4e3f4", "#f3ead9"],
  skyline: "#b5c4cf",
  land: "#b9b08f",
  bed: "#8d8579",
  bedLine: "#756e64",
  sleeper: "#5e5042",
  rail: "#d9dde2",
  post: "#6c6a66",
  liveries: [
    ["#d65a3a", "#b0462c", "#e88a6c", "#f6efe2"],
    ["#2f8f8a", "#22706c", "#62b5ae", "#f6efe2"],
    ["#e2a72e", "#bd8a1e", "#f1c868", "#2e3d4f"],
  ],
  glass: "#2e3d4f",
  light: "#fff1c2",
  gold: "#f4c236",
  goldEdge: "#c98d12",
  goldShine: "#fff3b8",
  hud: "#1d2a36",
  hudText: "#fff7e4",
  bar: ["#d65a3a", "#f6efe2"],
}
const NIGHT: Palette = {
  ground: "#0d1220",
  sky: ["#070b1c", "#18204a", "#3a3a6a"],
  skyline: "#141a33",
  land: "#1c2232",
  bed: "#2d3140",
  bedLine: "#232634",
  sleeper: "#3f362f",
  rail: "#9aa6bf",
  post: "#3d4459",
  liveries: [
    ["#6f55c9", "#543fa0", "#8f7add", "#d9d2ff"],
    ["#21877d", "#186960", "#3eaa9e", "#c9fff6"],
    ["#b84c62", "#933a4e", "#d26b80", "#ffd9e0"],
  ],
  glass: "#0b1220",
  light: "#fff2b5",
  gold: "#ffd24a",
  goldEdge: "#d59a12",
  goldShine: "#fff6c8",
  hud: "#e9edf7",
  hudText: "#10162a",
  bar: ["#b84c62", "#d9d2ff"],
}

// The runner from behind, eight pixels by twelve: headband, hair, the
// backpack on a teal jacket, navy trousers, white shoes.
const RUNNER: Record<string, string> = { r: "#e8463c", h: "#2b1d16", s: "#c98d63", j: "#2a9d8f", o: "#f28c38", O: "#c46a22", n: "#2b3550", w: "#f4f1ea" }
const UPPER = ["..rrrr..", ".hhhhhh.", ".hhhhhh.", ".shhhhs.", "jjoooojj", "jjoOOojj", "sjoooojs", ".jjjjjj."]
const POSES: Record<string, string[]> = {
  runA: [...UPPER, "..nnnn..", "..n..n..", "..n..w..", "..w....."],
  runB: [...UPPER, "..nnnn..", "..n..n..", "..w..n..", ".....w.."],
  air: [...UPPER, "..nnnn..", ".nn..nn.", ".w....w.", "........"],
  slide: ["..rrrr..", ".hhhhhh.", "jjoooojj", "jjoOOojj", "sjjjjjjs", ".nnnnnn.", "ww....ww"],
}

// A grid of keys scaled to `wide` by `tall` pixels, its bottom middle at (x, bottom).
function sprite(p: Pixels, grid: readonly string[], x: number, bottom: number, wide: number, tall: number, colors: Record<string, string>): void {
  const rows = grid.length
  const columns = grid[0]?.length ?? 1
  const left = Math.round(x - wide / 2)
  const top = Math.round(bottom - tall)
  for (let ty = 0; ty < Math.round(tall); ty++) {
    const line = grid[Math.min(rows - 1, Math.floor((ty / tall) * rows))] ?? ""
    for (let tx = 0; tx < Math.round(wide); tx++) {
      const key = line[Math.min(columns - 1, Math.floor((tx / wide) * columns))] ?? "."
      const color = colors[key]
      if (color !== undefined) plot(p, left + tx, top + ty, color)
    }
  }
}

function disc(p: Pixels, cx: number, cy: number, radius: number, fill: string, edge: string, shine: string): void {
  if (radius < 0.8) {
    plot(p, cx, cy, fill)
    return
  }
  for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y++) {
    for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x++) {
      const dx = x + 0.5 - cx
      const dy = y + 0.5 - cy
      if (dx * dx + dy * dy > radius * radius) continue
      plot(p, x, y, dx + dy > radius * 0.55 ? edge : dx + dy < -radius * 0.7 ? shine : fill)
    }
  }
}

function box(p: Pixels, x0: number, y0: number, x1: number, y1: number, color: string): void {
  for (let y = Math.round(y0); y < Math.round(y1); y++) for (let x = Math.round(x0); x < Math.round(x1); x++) plot(p, x, y, color)
}

function drawRail(c: Canvas, st: State, r: Rail, top: number, board: Board, isCoarse: boolean, isLayered: boolean): void {
  const P = st.dark ? NIGHT : DAY
  const { pw, ph } = board
  const p = pixels(pw, ph, P.ground)
  // A level camera high behind the runner: a point `z` lanes ahead is drawn
  // scaled toward the vanishing point by D / (z + D).
  // An even horizon, so the sky and the skyline end on a cell's edge.
  const horizon = 2 * Math.round(ph * 0.15)
  const feet = ph - 3
  const span = feet - horizon
  const lane = Math.max(3, Math.min(pw * 0.17, span * 0.5))
  const D = 6
  const scaleAt = (z: number) => D / (z + D)
  const yAt = (z: number) => horizon + span * scaleAt(z)
  const xAt = (at: number, z: number) => pw / 2 + at * lane * scaleAt(z)

  // The sky, the skyline, the track and the posts change only at a cell's
  // edge, both its pixels one colour: on the desktop a row of them is then
  // one row of Boxes, not two half rows (the track alone was most of a
  // frame's Boxes, and too many for the engine at the largest board).
  for (let y = 0; y < horizon; y++) {
    const share = (y - (y % 2)) / Math.max(1, horizon)
    const tone = share < 0.6 ? mix(P.sky[0], P.sky[1], Math.round((share / 0.6) * 5) / 5) : mix(P.sky[1], P.sky[2], Math.round(((share - 0.6) / 0.4) * 3) / 3)
    for (let x = 0; x < pw; x++) plot(p, x, y, tone)
  }
  // A skyline of blocks along the horizon, wide enough that a row of it is a
  // few Boxes, however wide the board.
  const blockWidth = Math.max(8, Math.round(pw / 16))
  for (let x = 0; x < pw; x++) {
    const block = Math.floor(x / blockWidth)
    if (hash(block, 5) % 4 === 0) continue
    const height = 1 + (hash(block, 11) % Math.max(2, Math.round(horizon * 0.35)))
    for (let y = Math.max(0, horizon - height - ((horizon - height) % 2)); y < horizon; y++) plot(p, x, y, P.skyline)
  }
  // Ties across the whole bed, as the backdrop's, so a tie coming or going
  // recolours a row's Boxes rather than adding some.
  const zOf = (y: number) => (y <= horizon ? Infinity : (D * span) / (y - horizon) - D)
  for (let y = horizon; y < ph; y += 2) {
    const scale = (y + 1 - horizon) / span
    const near = zOf(y + 2)
    const far = zOf(y)
    // A tie shows in the row its middle is in, or in each row whose middle
    // it covers; past rows deeper than most of the gap between ties, where
    // they would only flicker, none.
    const first = Math.ceil((near + r.travel - 0.32) / 1.5) * 1.5 - r.travel
    const middle = (near + far) / 2
    const isSleeper = far - near < 0.9 && first <= far && ((first + 0.16 >= near && first + 0.16 < far) || (first <= middle && first + 0.32 >= middle))
    for (let x = 0; x < pw; x++) {
      const across = (x + 0.5 - pw / 2) / (lane * scale)
      const wide = Math.abs(across)
      let color = P.land
      if (wide < 1.5) {
        color = isSleeper ? P.sleeper : P.bed
        const off = across - Math.round(across)
        // Rails a cell apart near the horizon run together: plain ballast
        // there, rather than a Box for every cell of them.
        if (lane * scale >= 3 && Math.abs(Math.abs(off) - 0.3) * lane * scale < 0.5) color = P.rail
      } else if (wide < 1.62) color = P.bedLine
      plot(p, x, y, color)
      plot(p, x, y + 1, color)
    }
  }
  // Posts along both sides, every twelve lanes and no further than thirty:
  // each one moving restyles every row it stands in, and past thirty they
  // crowded the horizon a cell apart.
  // On the desktop each post is a sprite in a slot of its own, kept while it
  // is in view, so its moving restyles one Box rather than every row it
  // stands in; nothing on the track reaches out to the posts.
  const POST = 12
  const even = (y: number) => 2 * Math.round(y / 2)
  const posts: (Pixels | undefined)[] = []
  for (let k = Math.floor(r.travel / POST); k * POST < r.travel + 30; k++) {
    const z = k * POST - r.travel
    if (z < -0.5) continue
    const scale = scaleAt(z)
    ;[-1.9, 1.9].forEach((side, s) => {
      const post = layer(pw, ph)
      const x = xAt(side, z)
      box(post, x, even(yAt(z) - 1.1 * lane * scale), x + Math.max(1, 0.12 * lane * scale), even(yAt(z)), P.post)
      posts[(((k % 3) + 3) % 3) * 2 + s] = post
    })
  }

  // Everything on the track, far to near, with the runner in its place. On
  // the desktop the runner and each thing beyond it are sprites of their
  // own, and what is nearer than the runner goes on a layer above it. A
  // thing that anything nearer overlaps goes into the board instead, in
  // order, and so does the runner when what is nearer covers it, so nothing
  // is ever drawn over what is in front of it.
  const order = r.things.filter(thing => !thing.done && thing.at - r.travel > -1.2 && !(thing.isRain && thing.h >= 8)).sort((a, b) => b.at - a.at)
  let isRunnerDrawn = false
  const runnerLayer = layer(pw, ph)
  const late = layer(pw, ph)
  const beyond: { drawn: Pixels; id: number | undefined }[] = []
  let into = p
  const runner = () => {
    isRunnerDrawn = true
    const base = feet - r.y * lane
    box(runnerLayer, pw / 2 + r.x * lane - lane * 0.32, feet - 1, pw / 2 + r.x * lane + lane * 0.32, feet + 1, mix(P.bed, "#000000", 0.35))
    const pose = r.slide > 0 && r.y === 0 ? "slide" : r.y > 0 ? "air" : Math.floor(r.stride / 0.9) % 2 === 0 ? "runA" : "runB"
    const tall = pose === "slide" ? lane * 0.55 : lane
    sprite(runnerLayer, POSES[pose] ?? UPPER, pw / 2 + r.x * lane, base, Math.max(3, lane * 0.62), Math.max(4, tall), RUNNER)
    into = late
  }
  for (const thing of order) {
    const z = thing.at - r.travel
    if (!isRunnerDrawn && z + thing.len < 0.2) runner()
    // its own layer, or once the runner is drawn the layer above it
    if (!isRunnerDrawn) {
      into = layer(pw, ph)
      beyond.push({ drawn: into, id: thing.id })
    }
    const p = into
    const scale = scaleAt(z)
    const x = xAt(thing.lane, z)
    const ground = yAt(z)
    if (thing.kind === "coin") {
      if (thing.isRain && thing.h > RUN.coin) box(p, x - lane * 0.2 * scale, ground - 1, x + lane * 0.2 * scale, ground, mix(P.bed, "#000000", 0.35))
      disc(p, x, ground - thing.h * lane * scale, Math.max(0.5, 0.24 * lane * scale), P.gold, P.goldEdge, P.goldShine)
    } else if (thing.kind === "train") {
      const livery = P.liveries[thing.livery] ?? P.liveries[0] ?? ["#888888", "#777777", "#999999", "#eeeeee"]
      // Slices from its back to its front: the roof and the inner side show
      // where the slices behind peek out.
      for (let k = thing.len; k >= 0; k -= 0.5) {
        const zk = z + k
        if (zk < -1) continue
        const sk = scaleAt(zk)
        const xk = xAt(thing.lane, zk)
        const half = 0.42 * lane * sk
        const height = 1.3 * lane * sk
        box(p, xk - half, yAt(zk) - height, xk + half, yAt(zk), livery[1])
        box(p, xk - half, yAt(zk) - height, xk + half, yAt(zk) - height + 1, livery[2])
      }
      if (z > -0.5) {
        const half = 0.42 * lane * scale
        const height = 1.3 * lane * scale
        const y0 = ground - height
        box(p, x - half, y0, x + half, ground, livery[0])
        box(p, x - half * 0.7, y0 + height * 0.16, x + half * 0.7, y0 + height * 0.44, P.glass)
        box(p, x - half, y0 + height * 0.6, x + half, y0 + height * 0.6 + Math.max(1, height * 0.07), livery[3])
        if (height > 5) {
          plot(p, x - half * 0.6, ground - height * 0.18, P.light)
          plot(p, x + half * 0.6 - 1, ground - height * 0.18, P.light)
        }
      }
    } else {
      // A barrier: two posts and a striped bar, low to jump, high to slide under.
      const half = 0.45 * lane * scale
      const [from, to] = thing.kind === "low" ? [0.2, 0.5] : [0.6, 0.95]
      const width = Math.max(1, 0.08 * lane * scale)
      box(p, x - half, ground - to * lane * scale, x - half + width, ground, P.post)
      box(p, x + half - width, ground - to * lane * scale, x + half, ground, P.post)
      for (let bx = Math.round(x - half); bx < Math.round(x + half); bx++) {
        const stripe = Math.floor((bx - (x - half)) / Math.max(1, lane * scale * 0.18)) % 2 === 0 ? P.bar[0] : P.bar[1]
        for (let by = Math.round(ground - to * lane * scale); by < Math.round(ground - from * lane * scale); by++) plot(p, bx, by, stripe)
      }
    }
  }
  if (!isRunnerDrawn) runner()
  const isCovered = [...(late.marks?.keys() ?? [])].some(i => runnerLayer.marks?.has(i) === true)
  const isRunnerOver = isLayered && !isCovered
  // From the nearest out: what anything nearer overlaps goes into the board.
  const cover = new Set<number>([...(late.marks?.keys() ?? []), ...(runnerLayer.marks?.keys() ?? [])])
  const slots: (Pixels | undefined)[] = Array.from({ length: THING_SLOTS }, () => undefined)
  const inBoard: Pixels[] = []
  for (let k = beyond.length - 1; k >= 0; k--) {
    const each = beyond[k]
    if (each === undefined) continue
    const marks = [...(each.drawn.marks?.keys() ?? [])]
    const slot = each.id === undefined ? undefined : each.id % THING_SLOTS
    if (isLayered && slot !== undefined && slots[slot] === undefined && !marks.some(i => cover.has(i))) slots[slot] = each.drawn
    else inBoard.unshift(each.drawn)
    for (const i of marks) cover.add(i)
  }
  // Posts stand behind everything: one that anything touches goes into the
  // board first, under it all; only a post that nothing touches is a sprite.
  const postSlots = Array.from({ length: 6 }, (_, slot) => {
    const post = posts[slot]
    const isTouched = [...(post?.marks?.keys() ?? [])].some(i => cover.has(i))
    if (isLayered && !isTouched) return post
    composite(p, post)
    return undefined
  })
  for (const each of inBoard) composite(p, each)
  if (!isRunnerOver) composite(p, runnerLayer)
  composite(p, late)
  if (isLayered) c.sprites = { row: top, layers: [...postSlots, ...slots, isRunnerOver ? runnerLayer : undefined], scale: board.scale, left: board.left }

  // The count in a pill at the top left, as the backdrop's.
  const text = String(r.score)
  const wide = 9 + text.length * 4
  if (pw > wide + 4 && horizon > 8) {
    box(p, 2, 2, 2 + wide, 9, P.hud)
    disc(p, 5.5, 5.5, 2.2, P.gold, P.goldEdge, P.goldShine)
    if (st.variant === "dodge") for (let k = 0; k < 4; k++) plot(p, 4 + k, 7 - k, P.hudText)
    digits(p, 10, 3, r.score, P.hudText, 1)
  }
  if (c.sprites !== undefined) hide(p, c.sprites.layers, board.scale)
  blit(c, p, top, board, isCoarse)
}

// ---------- The board's size ----------

// A board past these is drawn at half the size with each pixel two cells
// wide and a whole row tall (still square), so a large pane is filled by a
// frame no heavier than a mid-sized one; the desktop restyles every Box of
// a frame thirty times a second, and a pane-sized board at full detail was
// half again as many.
const NATIVE_COLUMNS = 140
const NATIVE_ROWS = 42

type Board = { scale: number; pw: number; ph: number; left: number }

// The board's pixels for a pane of `w` by `h` cells (a row on top and one
// below are the game's own), and the columns left over at its left.
function boardOf(w: number, h: number): Board {
  const scale = w > NATIVE_COLUMNS || h > NATIVE_ROWS ? 2 : 1
  if (scale === 1) return { scale, pw: w, ph: (h - 2) * 2, left: 0 }
  const pw = Math.floor(w / 2)
  return { scale, pw, ph: h - 2, left: Math.floor((w - pw * 2) / 2) }
}

// ---------- Drawing in cells (from play-client.ts) ----------

// `sprites`: on the desktop, the moving things drawn over the board from its
// first row, each in a slot of its own, rather than into the cells.
type Canvas = { w: number; h: number; ch: string[]; fg: string[]; bg: string[]; bold: boolean[]; sprites?: { row: number; layers: (Pixels | undefined)[]; scale: number; left: number } }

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

// A panel across the middle of the board in the board's ink, with room
// above, below and between its lines, the first line bold: on a large pane
// a single line was easy to miss, and the game looked as if it had stopped.
function panel(c: Canvas, top: number, rows: number, lines: readonly string[], ink: string, ground: string): void {
  const wide = Math.min(c.w - 2, Math.max(Math.max(...lines.map(line => line.length)) + 10, Math.round(c.w * 0.4)))
  const room = rows >= lines.length * 2 + 3 ? 2 : 1
  const tall = Math.min(rows, lines.length * 2 - 1 + room * 2)
  const left = Math.max(0, Math.floor((c.w - wide) / 2))
  const first = top + Math.floor(rows / 2) - (lines.length - 1)
  const upper = first - room
  for (let y = upper; y < upper + tall; y++) write(c, left, y, " ".repeat(wide), ground, ink)
  lines.forEach((line, i) => {
    const said = line.slice(0, wide - 2)
    write(c, left + Math.floor((wide - said.length) / 2), first + i * 2, said, ground, ink, i === 0)
  })
}

// `marks` makes a layer: only the pixels drawn on it, for a moving thing the
// desktop lays over the board as one Box (see `sprites`).
type Pixels = { w: number; h: number; color: string[]; marks?: Map<number, string> }

const layer = (w: number, h: number): Pixels => ({ w, h, color: [], marks: new Map() })

function composite(p: Pixels, over: Pixels | undefined): void {
  if (over?.marks === undefined) return
  for (const [i, color] of over.marks) p.color[i] = color
}

function pixels(w: number, h: number, bg: string): Pixels {
  return { w, h, color: new Array<string>(w * h).fill(bg) }
}

function plot(p: Pixels, x: number, y: number, color: string): void {
  const px = Math.floor(x)
  const py = Math.floor(y)
  if (px < 0 || py < 0 || px >= p.w || py >= p.h) return
  if (p.marks !== undefined) p.marks.set(py * p.w + px, color)
  else p.color[py * p.w + px] = color
}

// Under a sprite's solid pixels the board is never seen, so a hidden cell
// takes its left neighbour's colours and the row's runs go straight across
// it: two trains beside the runner hid half the board's Boxes. The merged
// stretch moves with its sprite and restyles a few more Boxes a frame, which
// measured no slower than the Boxes it saves. A hidden stretch's first and
// last cells keep their own colours, in case a sprite's edge falls a
// fraction of a pixel off the cells'.
function hide(p: Pixels, layers: readonly (Pixels | undefined)[], scale: number): void {
  const covered = new Uint8Array(p.w * p.h)
  for (const each of layers) for (const i of each?.marks?.keys() ?? []) covered[i] = 1
  const tall = scale === 1 ? 2 : 1
  for (let row = 0; row * tall < p.h; row++) {
    const ys = tall === 2 && row * 2 + 1 < p.h ? [row * 2, row * 2 + 1] : [row * tall]
    const isHidden = (x: number) => ys.every(y => covered[y * p.w + x] === 1)
    for (let x = 1; x < p.w - 1; x++) {
      if (!isHidden(x - 1) || !isHidden(x) || !isHidden(x + 1)) continue
      for (const y of ys) p.color[y * p.w + x] = p.color[y * p.w + x - 1] ?? ""
    }
  }
}

function blit(c: Canvas, p: Pixels, top: number, board: Board, isCoarse: boolean): void {
  // Scaled, a pixel is two cells of one row: no half rows at all.
  if (board.scale === 2) {
    for (let y = 0; y < p.h; y++) {
      for (let x = 0; x < p.w; x++) {
        const color = p.color[y * p.w + x] ?? ""
        put(c, board.left + x * 2, top + y, " ", "", color)
        put(c, board.left + x * 2 + 1, top + y, " ", "", color)
      }
    }
    return
  }
  for (let row = 0; row * 2 < p.h; row++) {
    for (let x = 0; x < p.w; x++) {
      const upper = p.color[row * 2 * p.w + x] ?? ""
      const lower = p.color[(row * 2 + 1) * p.w + x] ?? upper
      if (isCoarse || upper === lower) put(c, x, top + row, " ", "", lower)
      else put(c, x, top + row, "▀", upper, lower)
    }
  }
}

// Three by five pixels per digit.
const DIGITS = ["111101101101111", "010110010010111", "111001111100111", "111001111001111", "101101111001001", "111100111001111", "111100111101111", "111001001001001", "111101111101111", "111101111001111"]

function digits(p: Pixels, x: number, y: number, value: number, color: string, scale: number): void {
  const text = String(value)
  for (let k = 0; k < text.length; k++) {
    const bits = DIGITS[Number(text[k])] ?? ""
    for (let i = 0; i < 15; i++) {
      if (bits[i] !== "1") continue
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) plot(p, x + (k * 4 + (i % 3)) * scale + dx, y + Math.floor(i / 3) * scale + dy, color)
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
type Kind = "glyph" | "flat" | "split"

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
  // The sprites over the board, one Box each in a slot that keeps its place
  // in the row's children, so a sprite moving restyles itself alone. Its
  // place and size are in whole cells only, and its pixel rows go inside it
  // as the board's own do: a row of cells whose halves match is one row of
  // Boxes, and one whose halves differ two "50%" rows, the only part of a
  // cell the desktop is known to draw. Rows of cells alike are one band.
  const spriteOf = (over: Pixels | undefined): RenderElement => {
    size += 60
    nodes++
    if (over?.marks === undefined || over.marks.size === 0) return Box({ position: "absolute", width: 0, height: 0 })
    let [left, right, upper, lower] = [over.w, 0, over.h, 0]
    for (const i of over.marks.keys()) {
      const x = i % over.w
      const y = Math.floor(i / over.w)
      left = Math.min(left, x)
      right = Math.max(right, x)
      upper = Math.min(upper, y)
      lower = Math.max(lower, y)
    }
    const width = right - left + 1
    // Scaled up, a pixel row is a row of cells of its own.
    const scale = c.sprites?.scale ?? 1
    const first = scale === 1 ? Math.floor(upper / 2) : upper
    const last = scale === 1 ? Math.floor(lower / 2) : lower
    type Run = { color: string; length: number }
    const runsAt = (y: number): Run[] => {
      const runs: Run[] = []
      for (let x = left; x <= right; x++) {
        const color = over.marks?.get(y * over.w + x) ?? ""
        const run = runs[runs.length - 1]
        if (run !== undefined && run.color === color) run.length++
        else runs.push({ color, length: 1 })
      }
      return runs
    }
    const keyOf = (runs: readonly Run[]) => runs.map(run => `${run.color}${run.length}`).join(",")
    // A pixel row past the board's edge is transparent, as is the half of a
    // first or last row of cells the sprite does not reach.
    const bands: { upper: Run[]; lower: Run[]; isSplit: boolean; key: string; tall: number }[] = []
    for (let row = first; row <= last; row++) {
      const top = runsAt(scale === 1 ? row * 2 : row)
      const bottom = scale === 1 ? runsAt(row * 2 + 1) : top
      const isSplit = keyOf(top) !== keyOf(bottom)
      const key = isSplit ? `${keyOf(top)}|${keyOf(bottom)}` : keyOf(top)
      const band = bands[bands.length - 1]
      // Only rows whose halves match stack into one taller band.
      if (band !== undefined && !band.isSplit && !isSplit && band.key === key) band.tall++
      else bands.push({ upper: top, lower: bottom, isSplit, key, tall: 1 })
    }
    const runBoxes = (runs: readonly Run[]) =>
      runs.map(run => {
        size += 50
        nodes++
        return Box({ width: run.length * scale, ...(run.color === "" ? {} : { backgroundColor: run.color }) })
      })
    // One run across the band is the band's own ground; else a row of runs.
    const strip = (runs: readonly Run[], height: number | string): RenderElement => {
      size += 50
      nodes++
      const solid = runs.length === 1 ? runs[0] : undefined
      if (solid !== undefined) return Box({ height, ...(solid.color === "" ? {} : { backgroundColor: solid.color }) })
      return Box({ flexDirection: "row", height, children: runBoxes(runs) })
    }
    const place = { position: "absolute" as const, top: first, left: (c.sprites?.left ?? 0) + left * scale, width: width * scale, height: last - first + 1 }
    const only = bands.length === 1 && bands[0]?.isSplit === false ? bands[0].upper : undefined
    if (only !== undefined && only.length === 1 && only[0]?.color !== "") return Box({ ...place, backgroundColor: only[0]?.color ?? "" })
    return Box({
      ...place,
      flexDirection: "column",
      children: bands.map(band => {
        if (!band.isSplit) return strip(band.upper, band.tall)
        size += 50
        nodes++
        return Box({ flexDirection: "column", height: 1, children: [strip(band.upper, "50%"), strip(band.lower, "50%")] })
      }),
    })
  }
  const sprites = c.sprites?.layers.map(spriteOf) ?? []
  const withSprites = (y: number, children: RenderElement[]): RenderElement[] => (y === c.sprites?.row ? [...children, ...sprites] : children)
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
      size += 66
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
      // A row stretches its Boxes to its own height, so a plain run needs none:
      // a sixth fewer characters on most of a frame's Boxes.
      if (!any) return Box({ width: to - from, backgroundColor: color })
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
    // Each cell a glyph, two pixels alike, or two that differ.
    const kinds: Kind[] = []
    let hasFlat = false
    if (isSplit && step.halves) {
      for (let x = 0; x < c.w; x++) {
        const i = at + x
        const kind: Kind = !isPixel(c.ch[i] ?? " ") ? "glyph" : upperOf(i) === lowerOf(i) ? "flat" : "split"
        kinds.push(kind)
        if (kind === "flat") hasFlat = true
      }
      // A blank beside a glyph on its ground goes with the glyph's cells.
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < c.w; k++) {
          const x = pass === 0 ? k : c.w - 1 - k
          const near = x + (pass === 0 ? -1 : 1)
          const i = at + x
          if (kinds[x] === "glyph" || near < 0 || near >= c.w || kinds[near] !== "glyph") continue
          if (upperOf(i) === lowerOf(i) && upperOf(i) === groundOf(at + near)) kinds[x] = "glyph"
        }
      }
    }
    // The cells from x0 to x1: the glyphs' runs as cells, pixels alike as
    // plain cells, and pixels that differ as two half-height rows, so a
    // runner or a coin on the track splits only its own cells, not the row.
    const partsOf = (x0: number, x1: number): RenderElement[] => {
      if (!isSplit || !step.halves) return runs(x0, x1, colorAt, cells)
      // A gap of one or two runs between cells that differ stays in their
      // half rows: there it costs a Box a half, apart a Box a run and a new
      // pair of half rows after it.
      for (let x = x0; x < x1; ) {
        let end = x + 1
        while (end < x1 && kinds[end] === kinds[x]) end++
        if (kinds[x] === "flat" && x > x0 && end < x1 && kinds[x - 1] === "split" && kinds[end] === "split") {
          let changes = 0
          for (let k = x + 1; k < end; k++) if (upperOf(at + k) !== upperOf(at + k - 1)) changes++
          if (changes < 2) kinds.fill("split", x, end)
        }
        x = end
      }
      const parts: RenderElement[] = []
      let start = x0
      for (let x = x0 + 1; x <= x1; x++) {
        if (x < x1 && kinds[x] === kinds[start]) continue
        if (kinds[start] === "glyph") parts.push(...runs(start, x, k => groundOf(at + k), cells))
        else if (kinds[start] === "flat") parts.push(...runs(start, x, k => upperOf(at + k), cells))
        else {
          size += 86
          nodes++
          parts.push(Box({ flexDirection: "column", width: x - start, height: 1, children: [halfRow(start, x, k => upperOf(at + k)), halfRow(start, x, k => lowerOf(at + k))] }))
        }
        start = x
      }
      return parts
    }
    if (isSplit && step.halves && !hasGlyph && !hasFlat) {
      rows.push(Box({ flexDirection: "column", height: 1, children: withSprites(y, [halfRow(0, c.w, x => upperOf(at + x)), halfRow(0, c.w, x => lowerOf(at + x))]) }))
    } else {
      rows.push(Box({ flexDirection: "row", height: 1, children: withSprites(y, partsOf(0, c.w)) }))
    }
    if (size > budget || nodes > BOX_NODES) return undefined
  }
  return Box({ flexDirection: "column", backgroundColor: ground, children: rows })
}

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

// ---------- The frame ----------

// The keys, longest first: the bottom row shows the first that fits.
const HINTS: Record<Variant, readonly string[]> = {
  stack: ["space, Enter, ↓ or a click drops the slab · r restarts · p pauses", "space or click drops · r · p", "space drops · r · p"],
  collect: ["←→ or A D switch lanes · ↑ W space jump · ↓ S slide · r restarts · p", "←→ lanes · ↑ jump · ↓ slide · r · p", "←→ ↑ ↓ · r · p"],
  dodge: ["←→ or A D switch lanes · ↑ W space jump · ↓ S slide · r restarts · p", "←→ lanes · ↑ jump · ↓ slide · r · p", "←→ ↑ ↓ · r · p"],
}

function chrome(st: State): { ground: string; ink: string; dim: string } {
  if (st.variant === "stack") return st.dark ? { ground: "#0f1220", ink: "#f4ecff", dim: "#9a96c0" } : { ground: "#eeeaf6", ink: "#3b3470", dim: "#6c6694" }
  return st.dark ? { ground: "#0d1220", ink: "#e9edf7", dim: "#8f9ab4" } : { ground: "#e9e2d6", ink: "#1d2a36", dim: "#5e5a52" }
}

function status(st: State): string[] {
  if (st.variant === "stack") return [`height ${st.stack?.slabs.length ?? 0}`, `best ${st.best.stack}`]
  const score = st.rail?.score ?? 0
  return [st.variant === "collect" ? `${score} coins` : `${score} dodged`, `best ${st.best[st.variant]}`]
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

// What the panel over the board says, a line at a time.
function bannerOf(st: State): readonly string[] | undefined {
  if (st.paused) return ["paused · p resumes"]
  if ((st.wait ?? 0) > 0) return [`on again in ${Math.ceil(st.wait ?? 0)}`]
  if (st.variant === "stack") {
    const s = st.stack
    if (s?.phase === "ready") return ["space, Enter or a click starts the slab"]
    if (s?.phase === "over") return [`Missed · a tower of ${s.slabs.length} · best ${st.best.stack}`, "any key or click to build again"]
    return undefined
  }
  const r = st.rail
  if (r?.phase === "ready") return st.variant === "collect" ? ["grab every coin", "←→ lanes, ↑ jump, ↓ slide · a key starts"] : ["touch no coin", "←→ lanes, ↑ jump · a key starts"]
  if (r?.phase === "over") return [`${capital(r.why)} · ${r.score} ${st.variant === "collect" ? "coins" : "dodged"} · best ${st.best[st.variant]}`, "any key or click to run again"]
  return undefined
}

function frame(st: State, isCoarse: boolean, isLayered = false): Canvas {
  const look = chrome(st)
  const c = canvas(st.w, st.h, look.ground)
  if (st.w < MIN_COLUMNS || st.h < MIN_ROWS) {
    smallNote("Make the pane a little bigger to play.", st.w, st.h).forEach((line, y) => write(c, 0, y, line, look.ink))
    return c
  }
  const name = NAMES[st.variant]
  write(c, 1, 0, name, look.ink, look.ground, true)
  const parts = status(st)
  while (parts.length > 0 && name.length + 3 + parts.join("  ").length > st.w) parts.pop()
  const said = parts.join("  ")
  write(c, st.w - said.length - 1, 0, said, look.ink, look.ground)
  const rows = st.h - 2
  const board = boardOf(st.w, st.h)
  if (st.variant === "stack" && st.stack) drawStack(c, st, st.stack, 1, board, isCoarse)
  else if (st.rail) drawRail(c, st, st.rail, 1, board, isCoarse, isLayered)
  const lines = bannerOf(st)
  if (lines !== undefined) panel(c, 1, rows, lines, look.ink, look.ground)
  const hints = HINTS[st.variant]
  const hint = hints.find(each => each.length <= st.w) ?? hints[hints.length - 1] ?? ""
  write(c, 0, st.h - 1, hint.slice(0, st.w), look.dim, look.ground)
  return c
}

function draw(surface: Surface, st: State): RenderElement {
  const ground = chrome(st).ground
  // On the desktop, while a run moves and no banner sits over the board, the
  // posts and the runner go over the board as sprites.
  const isLayered = desktops.has(surface) && st.variant !== "stack" && bannerOf(st) === undefined
  return render(surface, frame(st, false, isLayered), ground, BUDGET) ?? render(surface, frame(st, true), ground, Infinity) ?? surface.elements.Text({ children: "" })
}

// ---------- The clock ----------

function isMoving(st: State): boolean {
  if (st.variant === "stack") {
    const s = st.stack
    return s !== undefined && (s.phase === "play" || s.pieces.length > 0 || s.cam !== camTarget(s))
  }
  return st.rail?.phase === "play"
}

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
  if ((st.wait ?? 0) > 0) {
    st.wait = Math.max(0, (st.wait ?? 0) - DT)
    return true
  }
  if (st.variant === "stack" && st.stack) stepStack(st.stack)
  else if (st.rail) stepRail(st, st.rail)
  return true
}

function act(surface: Surface, change: (st: State) => boolean): void {
  const current = surface.state
  if (current === undefined) return
  const st: State = Object.isFrozen(current) ? (JSON.parse(JSON.stringify(current)) as State) : current
  if (!change(st)) return
  const next = { ...st, n: st.n + 1 }
  surface.setState(next)
  sync(surface, next)
  share(surface, next)
}

// The run and the best scores go to the hooks module, which keeps them for
// a reload of the mod or a reopened pane and hands them back as `saved` and
// `best`: a reload drops this instance and its state with it, and a run part
// way through came back as a new one. Sent at once when a run starts,
// pauses, resumes or ends, a slab lands, or a best rises outside a run;
// while one runs, at most every two and a half seconds, so a run sends
// nothing a frame.
type Shared = { variant: Variant; phase: string; paused: boolean; slabs: number; best: string; at: number }
const shared = new WeakMap<object, Shared>()
const SHARE_TICKS = Math.round(2500 / TICK_MS)

const sharedOf = (st: State): Shared => ({
  variant: st.variant,
  phase: st.rail?.phase ?? st.stack?.phase ?? "",
  paused: st.paused,
  slabs: st.stack?.slabs.length ?? 0,
  best: JSON.stringify(st.best),
  at: st.n,
})

function share(surface: Surface, st: State): void {
  const now = sharedOf(st)
  const last = shared.get(surface)
  const isTurn = last === undefined || last.variant !== now.variant || last.phase !== now.phase || last.paused !== now.paused || last.slabs !== now.slabs
  if (!isTurn && (isMoving(st) && !st.paused ? st.n - last.at < SHARE_TICKS : last.best === now.best)) return
  shared.set(surface, now)
  // Through JSON, so a game's missing half (no tower on the railway) is left
  // out rather than sent as undefined, which a Client's props refuse.
  surface.post({ runners: JSON.parse(JSON.stringify({ best: st.best, run: { ...st, n: 0, savedAt: Date.now() } })) as JsonValue })
}

// ---------- Input ----------

function fresh(st: State): void {
  st.seed = (st.seed + 1) | 0
  st.paused = false
  const board = boardOf(st.w, st.h)
  st.stack = st.variant === "stack" ? newStack(board.pw, board.ph, st.seed) : undefined
  st.rail = st.variant === "stack" ? undefined : newRail(st.seed)
}

function onKey(st: State, e: ClientKeyEvent): boolean {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  if (st.w < MIN_COLUMNS || st.h < MIN_ROWS) return false
  if (key === "r") {
    fresh(st)
    return true
  }
  if (key === "p") {
    if (!isMoving(st)) return false
    st.paused = !st.paused
    return true
  }
  if (st.paused) return false
  if (isOver(st)) return again(st)
  if (st.variant === "stack" && st.stack) return stackKey(st, st.stack, key)
  if (st.rail && st.rail.phase !== "over") return railKey(st.rail, key)
  return false
}

const isOver = (st: State) => (st.variant === "stack" ? st.stack?.phase === "over" : st.rail?.phase === "over")

// After a run ends, any key or a click runs the next one at once; one in the
// moment after the end is a key still held from the run, and does nothing.
function again(st: State): boolean {
  if (Date.now() - (st.endedAt ?? 0) < AGAIN_MS) return false
  fresh(st)
  if (st.stack) st.stack.phase = "play"
  if (st.rail) st.rail.phase = "play"
  return true
}

function onPointer(st: State, e: ClientPointerEvent): boolean {
  if (e.type !== "down" || st.paused || st.w < MIN_COLUMNS || st.h < MIN_ROWS) return false
  if (isOver(st)) return again(st)
  if (st.variant === "stack" && st.stack) return stackKey(st, st.stack, "space")
  const r = st.rail
  if (r === undefined || r.phase === "over") return false
  // A click left or right of the middle switches lanes; in the middle, jumps.
  const x = (e.fine?.x ?? e.x + 0.5) / st.w
  return railKey(r, x < 0.36 ? "left" : x > 0.64 ? "right" : "up")
}

// ---------- The module ----------

type Asked = { variant: Variant; ask: number; seed: number | undefined; dark: boolean; best: Record<Variant, number>; saved: JsonValue | undefined }

// Best scores handed back by the hooks module: whole and positive, or none.
function bestOf(value: unknown): Record<Variant, number> {
  const given = value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Partial<Record<Variant, unknown>>) : {}
  const one = (variant: Variant) => {
    const score = given[variant]
    return typeof score === "number" && Number.isFinite(score) && score > 0 ? Math.floor(score) : 0
  }
  return { stack: one("stack"), collect: one("collect"), dodge: one("dodge") }
}

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { game?: unknown; scene?: unknown; ask?: unknown; seed?: unknown; dark?: unknown; best?: unknown; saved?: JsonValue }) : {}
  const scene = typeof p.scene === "string" ? p.scene : ""
  const fromScene: Variant = scene.endsWith("collect") ? "collect" : scene.endsWith("dodge") ? "dodge" : "stack"
  const variant = VARIANTS.find(each => each === p.game) ?? fromScene
  return { variant, ask: typeof p.ask === "number" ? p.ask : 0, seed: typeof p.seed === "number" ? p.seed : undefined, dark: p.dark === true, best: bestOf(p.best), saved: p.saved }
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value)
const PHASES: readonly string[] = ["ready", "play", "over"]
const KINDS: readonly string[] = ["coin", "train", "low", "high"]

function isRail(value: unknown): value is Rail {
  if (!isRecord(value) || !Array.isArray(value.things) || !PHASES.includes(String(value.phase))) return false
  if (!["next", "travel", "speed", "lane", "x", "y", "vy", "slide", "stride", "score", "rng"].every(key => isNumber(value[key]))) return false
  return value.things.every(thing => isRecord(thing) && KINDS.includes(String(thing.kind)) && ["lane", "at", "len", "h", "vy", "roll", "livery"].every(key => isNumber(thing[key])))
}

function isStack(value: unknown): value is Stack {
  if (!isRecord(value) || !PHASES.includes(String(value.phase)) || !Array.isArray(value.slabs) || !Array.isArray(value.pieces)) return false
  const isSlab = (slab: unknown) => isRecord(slab) && isNumber(slab.x) && isNumber(slab.width)
  return ["pw", "ph", "cam", "perfect", "flash"].every(key => isNumber(value[key])) && isSlab(value.base) && isSlab(value.slide) && value.slabs.every(isSlab) && value.pieces.every(isSlab)
}

// A run saved by an earlier instance, as the hooks module hands it back:
// kept when it is whole and of the game asked for, paused if it was running,
// so a reload or a reopened pane goes on from it rather than starting over.
// One that had ended starts anew when Play is pressed again (a new count);
// a tower at another size is laid out again for it.
export function restored(asked: Asked, w: number, h: number): State | undefined {
  if (!isRecord(asked.saved) || asked.saved.variant !== asked.variant) return undefined
  const s = JSON.parse(JSON.stringify(asked.saved)) as State
  if (!isNumber(s.seed) || !isRecord(s.best)) return undefined
  const run = s.variant === "stack" ? s.stack : s.rail
  if (s.variant === "stack" ? !isStack(s.stack) : !isRail(s.rail)) return undefined
  const board = boardOf(w, h)
  if (s.stack !== undefined && (s.stack.pw !== board.pw || s.stack.ph !== board.ph) && w >= MIN_COLUMNS && h >= MIN_ROWS) rescaleStack(s.stack, board.pw, board.ph)
  if (run?.phase === "over" && s.ask !== asked.ask) return undefined
  if (s.variant === "stack") s.rail = undefined
  else s.stack = undefined
  for (const variant of VARIANTS) s.best[variant] = Math.max(isNumber(s.best[variant]) ? s.best[variant] : 0, asked.best[variant])
  s.w = w
  s.h = h
  s.ask = asked.ask
  s.dark = asked.dark
  s.n = 0
  // A run the desktop made again a moment ago (its frame redrawn, the mod's
  // code changed) carries on after a count of three; one from a pane opened
  // again after a while comes back paused, with "p resumes" on it.
  const gap = isNumber(s.savedAt) ? Date.now() - s.savedAt : Infinity
  const isRunning = run?.phase === "play" && s.paused !== true
  s.paused = (run?.phase === "play" && !(gap >= 0 && gap < RESUME_MS)) || (s.paused === true && run?.phase !== "over")
  s.wait = isRunning && !s.paused ? 3 : 0
  return s
}

function regionOf(props: JsonValue, surface: Surface): [number, number] {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 72
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 24
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

const Runners: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let st = surface.state
  if (st === undefined) {
    const seed = asked.seed ?? freshSeed()
    const kept = restored(asked, w, h)
    if (kept !== undefined) st = kept
    else {
      st = { variant: asked.variant, ask: asked.ask, seed: seed - 1, dark: asked.dark, w, h, paused: false, best: asked.best, n: 0 }
      fresh(st)
    }
    shared.set(surface, sharedOf(st))
    surface.onKey(e => act(surface, s => onKey(s, e)))
    surface.onPointer(e => act(surface, s => onPointer(s, e)))
    surface.setState(st)
  } else if (asked.ask !== st.ask || asked.variant !== st.variant || w !== st.w || h !== st.h || asked.dark !== st.dark) {
    // Play pressed again starts over. The railway is laid out in lanes and
    // keeps its run through a resize; the tower is laid out again for the
    // new size, its slabs kept.
    const next = JSON.parse(JSON.stringify(st)) as State
    const isNew = asked.ask !== next.ask || asked.variant !== next.variant
    const isResized = w !== next.w || h !== next.h
    next.ask = asked.ask
    next.variant = asked.variant
    next.w = w
    next.h = h
    next.dark = asked.dark
    if (isNew) fresh(next)
    else if (isResized && next.stack !== undefined && w >= MIN_COLUMNS && h >= MIN_ROWS) rescaleStack(next.stack, boardOf(w, h).pw, boardOf(w, h).ph)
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

export default Runners
