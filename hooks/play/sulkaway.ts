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

// Sulkaway, the first-person bubble game of the Sulkaway backdrop
// (src/themes/sulkaway.ts). You walk a small bright world (a toy house, a
// garden, a castle in the clouds) carrying a bubble wand. Grumpy dust bunnies,
// ink blots and sulky clouds wander about; a bubble wraps one, it cheers up and
// floats away in a pop of sparkles. A level is done when every critter is
// cheered and, where there is one, the rubber duck is found; its time earns up
// to three stars against the level's par. Keys open the coloured doors, soap
// bottles refill the wand, and the wand blows three kinds of bubble: a big slow
// one that cheers even a cloud at once, a quick one, and one that bounces off
// the walls.
//
// The view is a grid raycaster: one ray a column, stepped cell by cell (DDA),
// walls in soft pastels with simple patterns that fade toward the sky with
// distance, the floor and the ceiling or sky in gradients, and the critters,
// bubbles and pickups as billboards drawn far to near, each column clipped by
// the distance to its wall. Drawn in half-cell pixels: "▀" in the terminal,
// half-height Boxes on the desktop. A desktop row may carry only about 16
// colour runs (src/PLAY-CONTRACT.md) and a frame only so many characters, so
// each row's runs are merged, the least visible first, until both fit.
//
// A terminal sends no key-up, so a press moves or turns a short way and the
// key's repeats keep it going. A clock runs only while the level is played
// or its finish is being celebrated, in a focused window.

// ---------- Numbers and colours ----------

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

export const rgb = (color: string): number => parseInt(color.slice(1, 7), 16)

const hexes = new Map<number, string>()
export function hexOf(color: number): string {
  let out = hexes.get(color)
  if (out === undefined) {
    out = `#${color.toString(16).padStart(6, "0")}`
    hexes.set(color, out)
  }
  return out
}

export function mix(a: number, b: number, t: number): number {
  const ar = a >> 16
  const ag = (a >> 8) & 255
  const ab = a & 255
  const r = Math.round(ar + ((b >> 16) - ar) * t)
  const g = Math.round(ag + (((b >> 8) & 255) - ag) * t)
  const bl = Math.round(ab + ((b & 255) - ab) * t)
  return (r << 16) | (g << 8) | bl
}

function shade(a: number, k: number): number {
  const r = Math.min(255, Math.round((a >> 16) * k))
  const g = Math.min(255, Math.round(((a >> 8) & 255) * k))
  const b = Math.min(255, Math.round((a & 255) * k))
  return (r << 16) | (g << 8) | b
}

export function colorDistance(a: number, b: number): number {
  return Math.abs((a >> 16) - (b >> 16)) + Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)) + Math.abs((a & 255) - (b & 255))
}

// A small seeded generator whose whole state is one number, so the world
// stays plain data.
function next(world: { rng: number }): number {
  world.rng = (world.rng + 0x6d2b79f5) >>> 0
  let t = world.rng
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

// ---------- The world's things ----------

export type CritterKind = "bunny" | "blot" | "cloud"
export type BubbleKind = "big" | "quick" | "bouncy"
export const BUBBLE_KINDS: readonly BubbleKind[] = ["big", "quick", "bouncy"]

type BubbleSpec = { speed: number; r: number; life: number; bounces: number; puffs: number; cost: number; wait: number; color: string }
export const BUBBLES: Readonly<Record<BubbleKind, BubbleSpec>> = {
  big: { speed: 2.1, r: 0.4, life: 3.6, bounces: 0, puffs: 2, cost: 3, wait: 0.55, color: "#ff8fc4" },
  quick: { speed: 6.5, r: 0.15, life: 1.5, bounces: 0, puffs: 1, cost: 1, wait: 0.18, color: "#4fd2e6" },
  bouncy: { speed: 4.2, r: 0.23, life: 3.2, bounces: 3, puffs: 1, cost: 2, wait: 0.32, color: "#ffbf3a" },
}

// How each critter wanders: its speed, its size in the world (radius and
// height, and how high it floats), how many puffs of bubble cheer it, and how
// near the player it starts to shy away.
type CritterSpec = { speed: number; r: number; height: number; lift: number; puffs: number; shy: number; name: string }
export const CRITTERS: Readonly<Record<CritterKind, CritterSpec>> = {
  bunny: { speed: 0.7, r: 0.26, height: 0.42, lift: 0, puffs: 1, shy: 2.2, name: "dust bunny" },
  blot: { speed: 1.05, r: 0.24, height: 0.36, lift: 0, puffs: 1, shy: 3, name: "ink blot" },
  cloud: { speed: 0.45, r: 0.3, height: 0.34, lift: 0.46, puffs: 2, shy: 0, name: "sulky cloud" },
}

export const DOOR_NAMES = ["pink", "mint", "sky"] as const
// The door letters on a map and the keys that open them, by colour.
const DOOR_LETTERS = "PMS"
const KEY_LETTERS = "pms"
const WALL_LETTERS = "#=%*"
const CRITTER_LETTERS: Readonly<Record<string, CritterKind>> = { b: "bunny", i: "blot", c: "cloud" }

// ---------- The looks ----------

export type WallStyle = "paper" | "stripes" | "blocks" | "window" | "hedge" | "fence" | "brick" | "flowers" | "cloud" | "stone" | "rainbow" | "star"
export type WallLook = { style: WallStyle; base: string; alt: string; trim: string }
export type Look = {
  // The top of the sky or the ceiling, and the haze at the horizon that
  // everything fades toward with distance.
  sky: string
  haze: string
  // Indoors, the ceiling's near colour; outdoors there is sky instead.
  ceiling: string
  floor: string
  // The rows of words: their ground, ink, a softer ink, and the card a
  // message sits on.
  ground: string
  ink: string
  soft: string
  card: string
  cardInk: string
  mark: string
  walls: Readonly<Record<string, WallLook>>
  doors: readonly [string, string, string]
}

export type LevelSpec = { name: string; par: number; facing: number; outdoor: boolean; map: readonly string[]; light: Look; dark: Look; goal: string }

const DOORS_LIGHT = ["#ff8fb8", "#5fd3a4", "#7cbcff"] as const
const DOORS_DARK = ["#d86f98", "#3fa784", "#5a91d6"] as const

const TOY_HOUSE: LevelSpec = {
  name: "Toy house",
  par: 60,
  facing: 0.45,
  outdoor: false,
  goal: "cheer every critter and find the duck",
  map: [
    "#####*####*####",
    "#@.....#......#",
    "#......#..b...#",
    "#..o.......%..#",
    "#......#......*",
    "#......#.b..p.#",
    "###P#####=====#",
    "#.............#",
    "#..%%....i....#",
    "*..%%......D..#",
    "#.......o.....#",
    "###############",
  ],
  light: {
    sky: "#efe7fb",
    haze: "#fbe6ee",
    ceiling: "#ece4fa",
    floor: "#e9b47e",
    ground: "#fff4ee",
    ink: "#6b4a5e",
    soft: "#b8909f",
    card: "#fffaf5",
    cardInk: "#6b4a5e",
    mark: "#7a4f6c",
    walls: {
      "#": { style: "paper", base: "#f6b6c9", alt: "#fde3eb", trim: "#fff1dc" },
      "=": { style: "stripes", base: "#bfe6d3", alt: "#a3d8bf", trim: "#fff1dc" },
      "%": { style: "blocks", base: "#ffd36e", alt: "#8fd0ff", trim: "#ff9fb4" },
      "*": { style: "window", base: "#f6b6c9", alt: "#bfe6ff", trim: "#ffffff" },
    },
    doors: DOORS_LIGHT,
  },
  dark: {
    sky: "#2b2240",
    haze: "#2f2544",
    ceiling: "#3a3560",
    floor: "#7d5440",
    ground: "#1f1a2b",
    ink: "#f3dbe6",
    soft: "#9a8098",
    card: "#2f2540",
    cardInk: "#f6e3ec",
    mark: "#ffe9f2",
    walls: {
      "#": { style: "paper", base: "#a8667f", alt: "#bd8096", trim: "#5d4766" },
      "=": { style: "stripes", base: "#4f8a78", alt: "#5f9c88", trim: "#5d4766" },
      "%": { style: "blocks", base: "#c89a3c", alt: "#4f86b8", trim: "#c0607a" },
      "*": { style: "window", base: "#a8667f", alt: "#26305e", trim: "#e9d9c4" },
    },
    doors: DOORS_DARK,
  },
}

const GARDEN: LevelSpec = {
  name: "Garden",
  par: 100,
  facing: 0,
  outdoor: true,
  goal: "cheer every critter in the garden",
  map: [
    "##################",
    "#@...#.....#.....#",
    "#....#..i..#..c..#",
    "#..o.............#",
    "#....#.....#.%%..#",
    "#....#.....#.%%..#",
    "###M###=====..m..#",
    "#........#.......#",
    "#..b.....*...i...#",
    "#....o...#.......#",
    "#..i.....#....c..#",
    "##################",
  ],
  light: {
    sky: "#8fcfff",
    haze: "#e3f4ff",
    ceiling: "#8fcfff",
    floor: "#a9de8e",
    ground: "#f1faee",
    ink: "#3f6a4a",
    soft: "#8fb59a",
    card: "#fbfff8",
    cardInk: "#3f6a4a",
    mark: "#ffffff",
    walls: {
      "#": { style: "hedge", base: "#4f9e5e", alt: "#438f52", trim: "#7cc585" },
      "=": { style: "fence", base: "#fbf6ea", alt: "#e2d6bf", trim: "#bfe3b5" },
      "%": { style: "brick", base: "#e69a7c", alt: "#f6d4c2", trim: "#c97d62" },
      "*": { style: "flowers", base: "#4f9e5e", alt: "#ff9ec4", trim: "#ffe066" },
    },
    doors: DOORS_LIGHT,
  },
  dark: {
    sky: "#1d2550",
    haze: "#47457a",
    ceiling: "#1d2550",
    floor: "#41715a",
    ground: "#161b33",
    ink: "#dcefe2",
    soft: "#7d9a8a",
    card: "#222a48",
    cardInk: "#e6f4ea",
    mark: "#fff6d8",
    walls: {
      "#": { style: "hedge", base: "#245a3c", alt: "#1e4c32", trim: "#3a7a55" },
      "=": { style: "fence", base: "#b9b3c9", alt: "#9a93ad", trim: "#35614b" },
      "%": { style: "brick", base: "#9c5f52", alt: "#b57f6f", trim: "#7f4a40" },
      "*": { style: "flowers", base: "#245a3c", alt: "#e07aa6", trim: "#e8cf5a" },
    },
    doors: DOORS_DARK,
  },
}

const CLOUD_CASTLE: LevelSpec = {
  name: "Cloud castle",
  par: 120,
  facing: 0,
  outdoor: true,
  goal: "cheer every critter and find the duck",
  map: [
    "###################",
    "#@..#.......#.....#",
    "#...=..c....=..i..#",
    "#...=...s...S.....#",
    "#...=...%...=..c..#",
    "#...#.......#..D..#",
    "##.####P###########",
    "#.......#.........#",
    "#..i...........c..#",
    "#.......#....p....#",
    "#...o...*.....o...#",
    "###################",
  ],
  light: {
    sky: "#b9a6ff",
    haze: "#ffe6f4",
    ceiling: "#b9a6ff",
    floor: "#ffffff",
    ground: "#f8f2ff",
    ink: "#5f4b8b",
    soft: "#a796c9",
    card: "#fffcff",
    cardInk: "#5f4b8b",
    mark: "#6a54a0",
    walls: {
      "#": { style: "cloud", base: "#ece3ff", alt: "#d3c4f8", trim: "#ffffff" },
      "=": { style: "stone", base: "#cdb9f2", alt: "#b7a0e6", trim: "#e3d6fa" },
      "%": { style: "rainbow", base: "#ffb3c7", alt: "#a9dcff", trim: "#fff3a3" },
      "*": { style: "star", base: "#cdb9f2", alt: "#ffd95e", trim: "#8f77d6" },
    },
    doors: DOORS_LIGHT,
  },
  dark: {
    sky: "#15123a",
    haze: "#3b2c6b",
    ceiling: "#15123a",
    floor: "#6f63a8",
    ground: "#120f2c",
    ink: "#e6defc",
    soft: "#8d82b8",
    card: "#221c48",
    cardInk: "#efe9ff",
    mark: "#fff4c4",
    walls: {
      "#": { style: "cloud", base: "#8f88c9", alt: "#7b73b8", trim: "#a39cd8" },
      "=": { style: "stone", base: "#5d4c93", alt: "#4f3f84", trim: "#7363aa" },
      "%": { style: "rainbow", base: "#c47a90", alt: "#6f98c0", trim: "#c8bd6e" },
      "*": { style: "star", base: "#5d4c93", alt: "#f2cf5c", trim: "#2a2160" },
    },
    doors: DOORS_DARK,
  },
}

export const LEVELS: readonly LevelSpec[] = [TOY_HOUSE, GARDEN, CLOUD_CASTLE]

const RAINBOW_LIGHT = ["#ffb3c7", "#ffd59e", "#fff3a3", "#bdf2b5", "#a9dcff", "#d4b8ff"].map(rgb)
const RAINBOW_DARK = ["#c47a90", "#c49a6a", "#c8bd6e", "#7fae7a", "#6f98c0", "#9479c4"].map(rgb)

// ---------- The critters, drawn ----------

// Each picture a list of rows, a letter a pixel, "." clear; the letters'
// colours beside it. The faces are the critters' own, light or dark.
export type Picture = { rows: readonly string[]; colors: Readonly<Record<string, string>> }

const BUNNY_COLORS = { f: "#cdc3da", s: "#b3a7c6", e: "#cdc3da", i: "#f6b3c6", k: "#4a3c5a", w: "#ffffff", c: "#ff9fba" }
const BLOT_COLORS = { o: "#4b50ad", d: "#383c8c", K: "#1f1f45", W: "#ffffff", m: "#ffc2d6", c: "#ff8fb8" }
const CLOUD_GRUMPY_COLORS = { c: "#c5cce4", s: "#a8b1d3", K: "#4f567a", W: "#ffffff", r: "#6fb3ff" }
const CLOUD_HAPPY_COLORS = { c: "#ffffff", s: "#e6e4fb", K: "#5f5a86", W: "#ffffff", r: "#6fb3ff", p: "#ffadc8" }

export const PICTURES: Readonly<Record<string, Picture>> = {
  bunnyGrumpy: {
    rows: [".ee....ee.", ".ei....ie.", ".ei....ie.", "..ffffff..", ".ffffffff.", "fkffffffkf", "ffkkffkkff", "ffwkffkwff", "ffffffffff", "fffkkkkfff", "ffkffffkff", ".ffssffss."],
    colors: BUNNY_COLORS,
  },
  bunnyHappy: {
    rows: [".ee....ee.", ".ei....ie.", ".ei....ie.", "..ffffff..", ".ffffffff.", "ffffffffff", "ffkffffkff", "fkfkffkfkf", "fcffffffcf", "ffkffffkff", "fffkkkkfff", ".ffssffss."],
    colors: BUNNY_COLORS,
  },
  blotGrumpy: {
    rows: ["...o...o...", "..ooo.ooo..", ".ooooooooo.", "oKoooooooKo", "ooKKoooKKoo", "ooWKoooKWoo", "ooooooooooo", "ooodmmmdooo", "oodmooomdoo", ".oo.ooo.oo.", "..o..d..o.."],
    colors: BLOT_COLORS,
  },
  blotHappy: {
    rows: ["...o...o...", "..ooo.ooo..", ".ooooooooo.", "ooooooooooo", "ooKoooooKoo", "oKoKoooKoKo", "ocoooooooco", "oomooooomoo", "ooommmmmooo", ".oo.ooo.oo.", "..o..d..o.."],
    colors: BLOT_COLORS,
  },
  cloudGrumpy: {
    rows: ["....cccc......", "..cccccccccc..", ".cccccccccccc.", "cccKccccccKccc", "ccccKKccKKcccc", "ccccWKccKWcccc", "cccccccccccccc", ".ccccKKKKcccc.", "..ccKccccKcc..", "..ssssssssss..", "...r...r...r.."],
    colors: CLOUD_GRUMPY_COLORS,
  },
  cloudHappy: {
    rows: ["....cccc......", "..cccccccccc..", ".cccccccccccc.", "cccccccccccccc", "cccKccccccKccc", "ccKcKccccKcKcc", "ccpccccccccpcc", ".ccKccccccKcc.", "..ccKKKKKKcc..", "..ssssssssss..", ".............."],
    colors: CLOUD_HAPPY_COLORS,
  },
  key: { rows: [".kkk.", "k...k", "k...k", ".kkk.", "..k..", "..kk.", "..k..", "..kk.", "..k.."], colors: { k: "#ffffff" } },
  soap: { rows: ["..cc..", "..cc..", ".cccc.", "gggggg", "gwgggg", "gwgggg", "gggggg", "gggggg", ".gggg."], colors: { c: "#ff9fc4", g: "#7fe0ea", w: "#ffffff" } },
  duck: { rows: ["...yyy...", "..yyyyy..", "..yykyyoo", "..yyyyyoo", "y..yyyy..", "yyyyyyyyy", "yyyyyyyyy", ".yyyyyyy."], colors: { y: "#ffd84a", k: "#3b2f2f", o: "#ff9a3c" } },
}

// The pictures as colour numbers, worked out once.
type Compiled = { w: number; h: number; px: Int32Array }
const compiled = new Map<string, Compiled>()
function compile(name: string, tint?: number): Compiled {
  const key = tint === undefined ? name : `${name}:${tint}`
  const known = compiled.get(key)
  if (known !== undefined) return known
  const picture = PICTURES[name] ?? { rows: ["."], colors: {} }
  const w = picture.rows[0]?.length ?? 1
  const h = picture.rows.length
  const px = new Int32Array(w * h).fill(-1)
  for (let y = 0; y < h; y++) {
    const row = picture.rows[y] ?? ""
    for (let x = 0; x < w; x++) {
      const letter = row[x] ?? "."
      const color = picture.colors[letter]
      if (letter === "." || color === undefined) continue
      // A key wears its door's colour; its white is where the tint goes.
      px[y * w + x] = tint !== undefined && color === "#ffffff" ? tint : rgb(color)
    }
  }
  const out = { w, h, px }
  compiled.set(key, out)
  return out
}

// ---------- The world ----------

export type Mood = "grumpy" | "wrapped" | "happy" | "gone"
export type Critter = { kind: CritterKind; x: number; y: number; heading: number; puffs: number; mood: Mood; t: number; z: number; turn: number; hop: number; flash: number }
export type Bubble = { kind: BubbleKind; x: number; y: number; vx: number; vy: number; r: number; life: number; bounces: number; puffs: number; age: number }
export type Pickup = { kind: "key" | "soap" | "duck"; color: number; x: number; y: number; taken: boolean }
export type Door = { x: number; y: number; color: number; open: number; opening: boolean }
export type Spark = { x: number; y: number; z: number; vx: number; vy: number; vz: number; t: number; color: number }
// A held direction: which way, until when it holds, and when it was pressed.
export type Hold = { dir: number; until: number; last: number }
export type Phase = "ready" | "play" | "paused" | "won"

export type World = {
  level: number
  // The map's rows with the things lifted off it: walls, doors and floor.
  grid: string[]
  x: number
  y: number
  angle: number
  speed: number
  side: number
  spin: number
  move: Hold
  strafe: Hold
  turn: Hold
  soap: number
  regen: number
  kind: BubbleKind
  wait: number
  // Seconds since the wand last blew, for its puff.
  blown: number
  keys: number[]
  hasDuck: boolean
  foundDuck: boolean
  critters: Critter[]
  bubbles: Bubble[]
  pickups: Pickup[]
  doors: Door[]
  sparks: Spark[]
  cheered: number
  total: number
  // Seconds played on the level's clock, and the world's own time.
  clock: number
  time: number
  phase: Phase
  note: string
  noteUntil: number
  party: number
  bump: number
  walk: number
  rng: number
}

export const SOAP_MOST = 12
const SOAP_START = 8
const SOAP_REFILL = 6
// Below this the wand slowly makes its own soap, so no level can be lost.
const SOAP_TRICKLE = 3
const TRICKLE_EVERY = 2.5
const PLAYER_RADIUS = 0.2
const MOVE_SPEED = 2.8
const STRAFE_SPEED = 2.3
const TURN_SPEED = 2.4
// A first press holds this long; each repeat of the key holds a little more.
const MOVE_PRESS = 0.3
const TURN_PRESS = 0.16
const REPEAT = 0.15
const REPEAT_GAP = 0.6
const DOOR_SECONDS = 0.7
const WRAP_SECONDS = 1.2
const HAPPY_SECONDS = 1.8
const PARTY_SECONDS = 1.6
const NOTE_SECONDS = 2.6
const MOUSE_TURN = 3.6

const holdOf = (): Hold => ({ dir: 0, until: 0, last: -9 })

// A world from a map and its spec: walls, doors and floor stay in the grid,
// everything else becomes a thing on its cell's middle.
export function worldOf(spec: Pick<LevelSpec, "map" | "facing">, level: number, seed: number): World {
  const world: World = {
    level,
    grid: [],
    x: 1.5,
    y: 1.5,
    angle: spec.facing,
    speed: 0,
    side: 0,
    spin: 0,
    move: holdOf(),
    strafe: holdOf(),
    turn: holdOf(),
    soap: SOAP_START,
    regen: 0,
    kind: "quick",
    wait: 0,
    blown: 9,
    keys: [],
    hasDuck: false,
    foundDuck: false,
    critters: [],
    bubbles: [],
    pickups: [],
    doors: [],
    sparks: [],
    cheered: 0,
    total: 0,
    clock: 0,
    time: 0,
    phase: "ready",
    note: "",
    noteUntil: 0,
    party: 0,
    bump: 0,
    walk: 0,
    rng: seed >>> 0,
  }
  spec.map.forEach((row, y) => {
    let kept = ""
    for (let x = 0; x < row.length; x++) {
      const letter = row[x] ?? "#"
      const cx = x + 0.5
      const cy = y + 0.5
      if (WALL_LETTERS.includes(letter)) kept += letter
      else if (DOOR_LETTERS.includes(letter)) {
        kept += letter
        world.doors.push({ x, y, color: DOOR_LETTERS.indexOf(letter), open: 0, opening: false })
      } else {
        kept += "."
        const critter = CRITTER_LETTERS[letter]
        if (letter === "@") {
          world.x = cx
          world.y = cy
        } else if (critter !== undefined) {
          const spec = CRITTERS[critter]
          world.critters.push({ kind: critter, x: cx, y: cy, heading: next(world) * Math.PI * 2, puffs: spec.puffs, mood: "grumpy", t: 0, z: spec.lift, turn: 1 + next(world) * 2, hop: next(world) * 6, flash: 0 })
        } else if (KEY_LETTERS.includes(letter)) world.pickups.push({ kind: "key", color: KEY_LETTERS.indexOf(letter), x: cx, y: cy, taken: false })
        else if (letter === "o") world.pickups.push({ kind: "soap", color: 0, x: cx, y: cy, taken: false })
        else if (letter === "D") {
          world.pickups.push({ kind: "duck", color: 0, x: cx, y: cy, taken: false })
          world.hasDuck = true
        }
      }
    }
    world.grid.push(kept)
  })
  world.total = world.critters.length
  return world
}

export const newWorld = (level: number, seed: number): World => worldOf(LEVELS[level] ?? TOY_HOUSE, level, seed)

const cellAt = (grid: readonly string[], x: number, y: number): string => {
  if (y < 0 || y >= grid.length) return "#"
  const row = grid[y] ?? ""
  return x < 0 || x >= row.length ? "#" : (row[x] ?? "#")
}

const doorAt = (world: World, x: number, y: number): Door | undefined => world.doors.find(door => door.x === x && door.y === y)

// A door's plane: across the cell at its middle, square to the way through.
// "x" is the plane x = middle (walls above and below it), "y" the plane
// y = middle (walls left and right).
function doorAxis(grid: readonly string[], x: number, y: number): "x" | "y" {
  const isWall = (cell: string) => WALL_LETTERS.includes(cell)
  return isWall(cellAt(grid, x - 1, y)) && isWall(cellAt(grid, x + 1, y)) ? "y" : "x"
}

// What stops the player and the bubbles: a wall, or a door not yet open.
function blockerAt(world: World, x: number, y: number): "wall" | Door | undefined {
  const cx = Math.floor(x)
  const cy = Math.floor(y)
  const cell = cellAt(world.grid, cx, cy)
  if (WALL_LETTERS.includes(cell)) return "wall"
  if (DOOR_LETTERS.includes(cell)) {
    const door = doorAt(world, cx, cy)
    if (door === undefined || door.open < 0.9) return door ?? "wall"
  }
  return undefined
}

// ---------- The raycaster ----------

export type Hit = { dist: number; cell: string; side: 0 | 1; u: number; mapX: number; mapY: number }
type MapLike = { grid: readonly string[]; doors: readonly Door[] }

// One ray from (x, y) along (dx, dy), stepped cell by cell (DDA). `dist` is
// the ray's parameter at the hit, which for a camera ray (dir plus a share of
// the plane) is the distance straight ahead, so walls come out unbent. A door
// is a plane across its cell's middle that slides aside as it opens; a ray
// through the open part goes on. `u` runs 0 to 1 across the face hit.
export function castRay(world: MapLike, x: number, y: number, dx: number, dy: number, most = 48): Hit | undefined {
  let mapX = Math.floor(x)
  let mapY = Math.floor(y)
  const deltaX = dx === 0 ? Infinity : Math.abs(1 / dx)
  const deltaY = dy === 0 ? Infinity : Math.abs(1 / dy)
  const stepX = dx < 0 ? -1 : 1
  const stepY = dy < 0 ? -1 : 1
  let sideX = dx === 0 ? Infinity : dx < 0 ? (x - mapX) * deltaX : (mapX + 1 - x) * deltaX
  let sideY = dy === 0 ? Infinity : dy < 0 ? (y - mapY) * deltaY : (mapY + 1 - y) * deltaY
  for (let guard = 0; guard < 256; guard++) {
    let t: number
    let side: 0 | 1
    if (sideX < sideY) {
      t = sideX
      sideX += deltaX
      mapX += stepX
      side = 0
    } else {
      t = sideY
      sideY += deltaY
      mapY += stepY
      side = 1
    }
    if (t > most) return undefined
    const cell = cellAt(world.grid, mapX, mapY)
    if (WALL_LETTERS.includes(cell)) {
      const along = side === 0 ? y + t * dy : x + t * dx
      let u = along - Math.floor(along)
      // Every face reads left to right as it is looked at.
      if ((side === 0 && dx < 0) || (side === 1 && dy > 0)) u = 1 - u
      return { dist: t, cell, side, u, mapX, mapY }
    }
    if (DOOR_LETTERS.includes(cell)) {
      const door = world.doors.find(each => each.x === mapX && each.y === mapY)
      const open = door?.open ?? 0
      const axis = doorAxis(world.grid, mapX, mapY)
      const leave = Math.min(sideX, sideY)
      const along = axis === "x" ? dx : dy
      if (along === 0) continue
      const td = axis === "x" ? (mapX + 0.5 - x) / dx : (mapY + 0.5 - y) / dy
      if (td < t || td > leave) continue
      const at = axis === "x" ? y + td * dy : x + td * dx
      const u = at - Math.floor(at)
      if (u >= open) return { dist: td, cell, side: axis === "x" ? 0 : 1, u: u - open, mapX, mapY }
    }
  }
  return undefined
}

// ---------- Playing ----------

function say(world: World, text: string): void {
  world.note = text
  world.noteUntil = world.time + NOTE_SECONDS
}

function burst(world: World, x: number, y: number, z: number, count: number, colors: readonly string[]): void {
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + next(world) * 0.6
    const speed = 0.5 + next(world) * 0.7
    world.sparks.push({ x, y, z, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, vz: 0.3 + next(world) * 0.6, t: 0, color: rgb(colors[i % colors.length] ?? "#ffffff") })
  }
}

const SPARK_COLORS = ["#ffd84a", "#ff9fc4", "#8fe3ff", "#ffffff", "#b9f18c"]

// A key held: it carries on while the key repeats, and a first press holds
// only a moment, so a tap is a short step or a small turn.
function press(world: World, hold: Hold, dir: number, first: number): void {
  const isRepeat = hold.dir === dir && world.time - hold.last < REPEAT_GAP
  hold.dir = dir
  hold.until = isRepeat ? Math.max(hold.until, world.time + REPEAT) : world.time + first
  hold.last = world.time
}

// Blows a bubble of the wand's kind, if the soap and the wand are ready.
export function blow(world: World): boolean {
  if (world.phase !== "play") return false
  const spec = BUBBLES[world.kind]
  if (world.wait > 0) return false
  if (world.soap < spec.cost) {
    say(world, world.soap === 0 ? "Out of soap: find a bottle, or wait for the wand to make some" : `Not enough soap for a ${world.kind} bubble`)
    return false
  }
  world.soap -= spec.cost
  world.wait = spec.wait
  world.blown = 0
  const dirX = Math.cos(world.angle)
  const dirY = Math.sin(world.angle)
  // From the wand, a little right of the middle.
  const x = world.x + dirX * 0.3 - dirY * 0.06
  const y = world.y + dirY * 0.3 + dirX * 0.06
  world.bubbles.push({ kind: world.kind, x, y, vx: dirX * spec.speed, vy: dirY * spec.speed, r: spec.r, life: spec.life, bounces: spec.bounces, puffs: spec.puffs, age: 0 })
  return true
}

function tryDoor(world: World, door: Door): void {
  if (door.opening) return
  const name = DOOR_NAMES[door.color] ?? "pink"
  if (world.keys.includes(door.color)) {
    door.opening = true
    say(world, `The ${name} door slides open`)
  } else if (world.note.indexOf(name) < 0 || world.time > world.noteUntil - 1) say(world, `This door needs the ${name} key`)
}

// Moves a body of radius r by (dx, dy), each axis on its own so it slides
// along walls; answers the door it bumped, if any.
function slide(world: World, body: { x: number; y: number }, dx: number, dy: number, r: number): Door | undefined {
  let bumped: Door | undefined
  const clear = (x: number, y: number) => {
    for (const [ox, oy] of [[-r, -r], [r, -r], [-r, r], [r, r]] as const) {
      const blocker = blockerAt(world, x + ox, y + oy)
      if (blocker === undefined) continue
      if (blocker !== "wall") bumped = blocker
      return false
    }
    return true
  }
  if (dx !== 0 && clear(body.x + dx, body.y)) body.x += dx
  if (dy !== 0 && clear(body.x, body.y + dy)) body.y += dy
  return bumped
}

function heldDir(world: World, hold: Hold): number {
  return world.time < hold.until ? hold.dir : 0
}

function moveCritter(world: World, critter: Critter, dt: number): void {
  const spec = CRITTERS[critter.kind]
  critter.hop += dt * (critter.kind === "bunny" ? 7 : 3)
  critter.flash = Math.max(0, critter.flash - dt)
  const awayX = critter.x - world.x
  const awayY = critter.y - world.y
  const near = Math.hypot(awayX, awayY)
  let speed = spec.speed
  critter.turn -= dt
  if (spec.shy > 0 && near < spec.shy) {
    // Shy of the wand: off the other way, wobbling.
    const away = Math.atan2(awayY, awayX)
    critter.heading = away + Math.sin(critter.hop * 0.7) * 0.6
    speed *= critter.kind === "blot" ? 1.6 : 1.2
  } else if (critter.turn <= 0) {
    critter.heading = next(world) * Math.PI * 2
    critter.turn = 1.5 + next(world) * 2
  }
  const dx = Math.cos(critter.heading) * speed * dt
  const dy = Math.sin(critter.heading) * speed * dt
  const x = critter.x
  const y = critter.y
  slide(world, critter, dx, dy, spec.r * 0.8)
  // Stuck against a wall: pick a fresh way soon.
  if (Math.abs(critter.x - x - dx) + Math.abs(critter.y - y - dy) > 1e-6) critter.turn = Math.min(critter.turn, 0.15)
  if (critter.turn <= 0 && near >= spec.shy) {
    critter.heading = next(world) * Math.PI * 2
    critter.turn = 1 + next(world) * 2
  }
  const lift = critter.kind === "bunny" ? Math.abs(Math.sin(critter.hop)) * 0.07 : critter.kind === "cloud" ? Math.sin(critter.hop) * 0.04 : 0
  critter.z = spec.lift + lift
  // A grumpy bump knocks a little soap out of the wand.
  if (near < spec.r + PLAYER_RADIUS + 0.05 && world.bump <= 0) {
    world.bump = 1.2
    if (world.soap > 0) world.soap--
    const push = 0.3 / Math.max(near, 0.01)
    slide(world, world, -awayX * push, -awayY * push, PLAYER_RADIUS)
    say(world, `Harrumph! A ${spec.name} bumped your wand`)
  }
}

function cheer(world: World, critter: Critter, puffs: number): void {
  critter.puffs -= puffs
  if (critter.puffs > 0) {
    critter.flash = 0.5
    say(world, `The ${CRITTERS[critter.kind].name} softens: one more bubble`)
    return
  }
  critter.mood = "wrapped"
  critter.t = 0
}

// One step of the world, dt seconds long.
export function step(world: World, dt: number): void {
  if (world.phase === "won") {
    world.time += dt
    world.party = Math.max(0, world.party - dt)
    stepSparks(world, dt)
    for (const critter of world.critters) if (critter.mood === "happy") floatAway(critter, dt)
    return
  }
  if (world.phase !== "play") return
  world.time += dt
  world.clock += dt
  world.wait = Math.max(0, world.wait - dt)
  world.blown += dt
  world.bump = Math.max(0, world.bump - dt)
  // The player: speeds ease toward what the held keys ask.
  const ease = Math.min(1, dt * 12)
  world.speed += (heldDir(world, world.move) * MOVE_SPEED - world.speed) * ease
  world.side += (heldDir(world, world.strafe) * STRAFE_SPEED - world.side) * ease
  world.spin += (heldDir(world, world.turn) * TURN_SPEED - world.spin) * Math.min(1, dt * 16)
  world.angle += world.spin * dt
  const dirX = Math.cos(world.angle)
  const dirY = Math.sin(world.angle)
  const dx = (dirX * world.speed - dirY * world.side) * dt
  const dy = (dirY * world.speed + dirX * world.side) * dt
  if (dx !== 0 || dy !== 0) {
    const bumped = slide(world, world, dx, dy, PLAYER_RADIUS)
    if (bumped !== undefined) tryDoor(world, bumped)
    world.walk += Math.hypot(dx, dy) * 5
  }
  for (const door of world.doors) if (door.opening) door.open = Math.min(1, door.open + dt / DOOR_SECONDS)
  // Things picked up by walking over them.
  for (const pickup of world.pickups) {
    if (pickup.taken || Math.hypot(pickup.x - world.x, pickup.y - world.y) > 0.45) continue
    pickup.taken = true
    if (pickup.kind === "key") {
      world.keys.push(pickup.color)
      say(world, `Got the ${DOOR_NAMES[pickup.color] ?? "pink"} key`)
    } else if (pickup.kind === "soap") {
      world.soap = Math.min(SOAP_MOST, world.soap + SOAP_REFILL)
      say(world, "Soap! The wand is topped up")
    } else {
      world.foundDuck = true
      say(world, world.cheered < world.total ? "Found the rubber duck! Now cheer the rest" : "Found the rubber duck!")
    }
    burst(world, pickup.x, pickup.y, 0.25, 6, SPARK_COLORS)
  }
  // The wand makes a little soap of its own when nearly dry.
  if (world.soap < SOAP_TRICKLE) {
    world.regen += dt
    if (world.regen >= TRICKLE_EVERY) {
      world.regen = 0
      world.soap++
    }
  } else world.regen = 0
  for (const critter of world.critters) {
    if (critter.mood === "grumpy") moveCritter(world, critter, dt)
    else if (critter.mood === "wrapped") {
      critter.t += dt
      critter.z = CRITTERS[critter.kind].lift + Math.min(1, critter.t / WRAP_SECONDS) * 0.22 + Math.sin(critter.t * 9) * 0.015
      if (critter.t >= WRAP_SECONDS) {
        critter.mood = "happy"
        critter.t = 0
        world.cheered++
        burst(world, critter.x, critter.y, critter.z + CRITTERS[critter.kind].height / 2, 10, SPARK_COLORS)
        const left = world.total - world.cheered
        say(world, left > 0 ? `Cheered a ${CRITTERS[critter.kind].name}! ${left} to go` : "Every critter is cheery!")
      }
    } else if (critter.mood === "happy") floatAway(critter, dt)
  }
  stepBubbles(world, dt)
  stepSparks(world, dt)
  if (world.cheered >= world.total && (!world.hasDuck || world.foundDuck) && !world.critters.some(each => each.mood === "wrapped")) {
    world.phase = "won"
    world.party = PARTY_SECONDS
    world.speed = 0
    world.side = 0
    world.spin = 0
  }
}

function floatAway(critter: Critter, dt: number): void {
  critter.t += dt
  critter.z += dt * 0.55
  critter.hop += dt * 5
  if (critter.t >= HAPPY_SECONDS) critter.mood = "gone"
}

function stepBubbles(world: World, dt: number): void {
  const kept: Bubble[] = []
  for (const bubble of world.bubbles) {
    bubble.age += dt
    if (bubble.kind === "big") {
      bubble.vx *= 1 - 0.25 * dt
      bubble.vy *= 1 - 0.25 * dt
    }
    let popped = bubble.age >= bubble.life
    if (!popped) {
      const nx = bubble.x + bubble.vx * dt
      const ny = bubble.y + bubble.vy * dt
      const r = bubble.r * 0.6
      const hitX = blockerAt(world, nx + Math.sign(bubble.vx) * r, bubble.y) !== undefined
      const hitY = blockerAt(world, bubble.x, ny + Math.sign(bubble.vy) * r) !== undefined
      if (hitX || hitY) {
        if (bubble.bounces > 0) {
          bubble.bounces--
          if (hitX) bubble.vx = -bubble.vx
          if (hitY) bubble.vy = -bubble.vy
        } else popped = true
      } else {
        bubble.x = nx
        bubble.y = ny
      }
    }
    if (!popped) {
      for (const critter of world.critters) {
        if (critter.mood !== "grumpy") continue
        if (Math.hypot(critter.x - bubble.x, critter.y - bubble.y) > bubble.r + CRITTERS[critter.kind].r) continue
        cheer(world, critter, bubble.puffs)
        popped = true
        break
      }
    }
    if (popped) burst(world, bubble.x, bubble.y, bubbleZ(bubble), 4, [BUBBLES[bubble.kind].color, "#ffffff"])
    else kept.push(bubble)
  }
  world.bubbles = kept
}

function stepSparks(world: World, dt: number): void {
  world.sparks = world.sparks.filter(spark => {
    spark.t += dt
    spark.x += spark.vx * dt
    spark.y += spark.vy * dt
    spark.z += spark.vz * dt
    spark.vz -= dt * 0.8
    spark.vx *= 1 - dt * 1.5
    spark.vy *= 1 - dt * 1.5
    return spark.t < 0.9
  })
}

const bubbleZ = (bubble: Bubble) => (bubble.kind === "bouncy" ? 0.16 + Math.abs(Math.sin(bubble.age * 6)) * 0.3 : bubble.kind === "big" ? 0.42 + Math.sin(bubble.age * 3) * 0.03 : 0.4)

// Stars for a time against the level's par.
export const starsOf = (time: number, par: number): 1 | 2 | 3 => (time <= par ? 3 : time <= par * 1.6 ? 2 : 1)

// ---------- The view ----------

export type View = { w: number; h: number; color: Int32Array; weight: Uint8Array; depth: Float64Array; horizon: number; focal: number }

// How far the haze has come at a distance, 0 to nearly 1.
const fogOf = (d: number) => clamp(1 - Math.exp(-Math.max(0, d - 0.6) * 0.2), 0, 0.88)

type Wall = { style: WallStyle; base: number; alt: number; trim: number }
const walls = new WeakMap<WallLook, Wall>()
function wallOf(look: WallLook): Wall {
  let out = walls.get(look)
  if (out === undefined) {
    out = { style: look.style, base: rgb(look.base), alt: rgb(look.alt), trim: rgb(look.trim) }
    walls.set(look, out)
  }
  return out
}

const frac = (value: number) => value - Math.floor(value)
// A steady scatter of points for leaves and flowers.
const scatter = (x: number, y: number) => frac(Math.sin(x * 127.1 + y * 311.7) * 43758.5453)

// The colour of a wall at (u, v) on its face, v from its top. A coarse face
// keeps only what runs across a whole row (bands, rails, panels), so the
// desktop's rows stay within their runs.
function texel(wall: Wall, u: number, v: number, fine: boolean, dark: boolean): number {
  const wainscot = (inner: number) => (v > 0.68 ? wall.trim : v > 0.64 ? shade(wall.trim, 0.86) : inner)
  switch (wall.style) {
    case "paper": {
      // A frieze under the cornice, then dotted paper above the wainscot.
      if (v < 0.05) return wall.trim
      if (v < 0.1) return wall.alt
      if (!fine || v > 0.64) return wainscot(wall.base)
      const gy = v * 5
      const gx = u * 4 + (Math.floor(gy) % 2) * 0.5
      const ox = frac(gx) - 0.5
      const oy = frac(gy) - 0.5
      return wainscot(ox * ox + oy * oy < 0.05 ? wall.alt : wall.base)
    }
    case "stripes":
      if (v < 0.05) return wall.trim
      return wainscot(fine && Math.floor(u * 6) % 2 === 1 ? wall.alt : wall.base)
    case "blocks": {
      const corner = (u < 0.5 ? 0 : 1) + (v < 0.5 ? 0 : 2)
      const color = [wall.base, wall.alt, wall.trim, dark ? 0x6e9e4f : 0xb6ec8c][corner] ?? wall.base
      return fine && (frac(u * 2) < 0.06 || frac(v * 2) < 0.06) ? shade(color, 0.85) : color
    }
    case "window": {
      const inside = u > 0.2 && u < 0.8 && v > 0.16 && v < 0.56
      if (!inside) return v > 0.64 ? wainscot(wall.base) : wall.base
      const isFrame = u < 0.26 || u > 0.74 || v < 0.22 || v > 0.5 || Math.abs(u - 0.5) < 0.03 || Math.abs(v - 0.36) < 0.025
      if (isFrame) return wall.trim
      if (fine) {
        const cx = (u - 0.4) / 0.12
        const cy = (v - 0.3) / 0.05
        if (cx * cx + cy * cy < 1) return dark ? 0xfff2b0 : 0xffffff
      }
      return wall.alt
    }
    case "hedge":
    case "flowers": {
      if (v < 0.07) return wall.trim
      // Shade where the hedge meets the lawn.
      if (v > 0.88) return shade(wall.base, 0.82)
      if (wall.style === "flowers") {
        if (fine) {
          const s = scatter(Math.floor(u * 7), Math.floor(v * 9))
          if (s > 0.86) return s > 0.93 ? wall.trim : wall.alt
        } else if (v > 0.4 && v < 0.5) return wall.alt
      }
      return fine && scatter(Math.floor(u * 9), Math.floor(v * 11)) > 0.6 ? wall.alt : wall.base
    }
    case "fence": {
      if ((v > 0.28 && v < 0.36) || (v > 0.66 && v < 0.74)) return wall.alt
      if (fine && frac(u * 5) < 0.18) return wall.trim
      return v < 0.06 ? shade(wall.base, 0.92) : wall.base
    }
    case "brick": {
      if (v > 0.92) return wall.trim
      const row = v * 6
      if (frac(row) < 0.12) return wall.alt
      if (fine && frac(u * 3 + (Math.floor(row) % 2) * 0.5) < 0.06) return wall.alt
      return wall.base
    }
    case "cloud": {
      if (v < 0.05) return wall.trim
      if (v > 0.78 - 0.06 * Math.abs(Math.sin(u * Math.PI * 3))) return wall.alt
      // A soft band through the middle, and here and there a twinkle.
      if (v > 0.4 && v < 0.46) return mix(wall.base, wall.alt, 0.5)
      if (fine && scatter(Math.floor(u * 6), Math.floor(v * 6)) > 0.88) {
        const ox = Math.abs(frac(u * 6) - 0.5)
        const oy = Math.abs(frac(v * 6) - 0.5)
        if ((ox < 0.07 && oy < 0.3) || (oy < 0.07 && ox < 0.3)) return wall.trim
      }
      return wall.base
    }
    case "stone": {
      const row = v * 4
      if (frac(row) < 0.07) return wall.alt
      if (fine && frac(u * 2 + (Math.floor(row) % 2) * 0.5) < 0.05) return wall.alt
      return wall.base
    }
    case "rainbow": {
      const bands = dark ? RAINBOW_DARK : RAINBOW_LIGHT
      return bands[clamp(Math.floor(v * bands.length), 0, bands.length - 1)] ?? wall.base
    }
    case "star": {
      const ox = u - 0.5
      const oy = v - 0.42
      const r = Math.hypot(ox, oy)
      if (r < 0.27) {
        const a = Math.atan2(oy, ox) + Math.PI / 2
        const reach = 0.21 * (0.45 + 0.55 * ((Math.cos(5 * a) + 1) / 2) ** 2)
        return r < reach ? wall.alt : wall.trim
      }
      if (frac(v * 4) < 0.07) return shade(wall.base, 0.9)
      return wall.base
    }
  }
}

function doorTexel(color: number, u: number, v: number, fine: boolean): number {
  if (v < 0.04) return shade(color, 0.8)
  if (Math.abs(u - 0.8) < 0.07 && Math.abs(v - 0.52) < 0.045) return 0xffd166
  const inPanel = u > 0.16 && u < 0.84 && ((v > 0.1 && v < 0.44) || (v > 0.58 && v < 0.9))
  if (inPanel) return mix(color, 0xffffff, fine ? 0.34 : 0.3)
  return color
}

// A thing to draw as a billboard: where it stands, how high it floats and
// how tall it is in the world, and how it draws.
type Billboard = { x: number; y: number; z: number; height: number; draw: "picture" | "bubble" | "spark"; picture?: string; tint?: number; ring?: number; flash?: number; weight: number }

function billboards(world: World, dark: boolean): Billboard[] {
  const out: Billboard[] = []
  const doors = dark ? DOORS_DARK : DOORS_LIGHT
  for (const critter of world.critters) {
    if (critter.mood === "gone") continue
    const spec = CRITTERS[critter.kind]
    const face = critter.mood === "grumpy" ? "Grumpy" : "Happy"
    out.push({ x: critter.x, y: critter.y, z: critter.z, height: spec.height, draw: "picture", picture: `${critter.kind}${face}`, flash: critter.flash, weight: 7 })
    if (critter.mood === "wrapped") out.push({ x: critter.x, y: critter.y, z: critter.z - spec.height * 0.15, height: spec.height * 1.3, draw: "bubble", ring: rgb(BUBBLES.big.color), weight: 7 })
  }
  for (const pickup of world.pickups) {
    if (pickup.taken) continue
    const bob = Math.sin(world.time * 3 + pickup.x) * 0.03
    if (pickup.kind === "key") out.push({ x: pickup.x, y: pickup.y, z: 0.12 + bob, height: 0.3, draw: "picture", picture: "key", tint: rgb(doors[pickup.color] ?? DOORS_LIGHT[0]), weight: 6 })
    else if (pickup.kind === "soap") out.push({ x: pickup.x, y: pickup.y, z: 0, height: 0.32, draw: "picture", picture: "soap", weight: 6 })
    else out.push({ x: pickup.x, y: pickup.y, z: 0.02 + bob, height: 0.28, draw: "picture", picture: "duck", weight: 6 })
  }
  for (const bubble of world.bubbles) out.push({ x: bubble.x, y: bubble.y, z: bubbleZ(bubble) - bubble.r, height: bubble.r * 2, draw: "bubble", ring: rgb(BUBBLES[bubble.kind].color), weight: 6 })
  for (const spark of world.sparks) out.push({ x: spark.x, y: spark.y, z: spark.z, height: 0.07 * (1 - spark.t), draw: "spark", tint: spark.color, weight: 5 })
  return out
}

// Draws the world as seen from the player into a w by h grid of pixels.
// `fine` keeps the walls' small patterns; `steps` is how many shades of haze
// there are, fewer on the desktop so neighbouring columns share colours.
export function renderView(world: World, w: number, h: number, dark: boolean, fine: boolean, steps = 12, isStill = false): View {
  const spec = LEVELS[world.level] ?? TOY_HOUSE
  const look = dark ? spec.dark : spec.light
  const color = new Int32Array(w * h)
  const weight = new Uint8Array(w * h).fill(1)
  const depth = new Float64Array(w).fill(Infinity)
  const horizon = h / 2
  // The plane's half-width: square pixels, about 64 degrees across at the
  // pane's usual shape, wider for a wide pane.
  const plane = clamp(w / (2 * h * 0.9), 0.5, 1)
  const focal = w / (2 * plane)
  const haze = rgb(look.haze)
  const fog = (d: number) => Math.round(fogOf(d) * steps) / steps
  const dirX = Math.cos(world.angle)
  const dirY = Math.sin(world.angle)
  const planeX = -dirY * plane
  const planeY = dirX * plane

  // The rows above and below the walls, a colour for each cell row so the
  // two pixels of a cell agree.
  const rowColor = new Int32Array(h)
  const sky = rgb(look.sky)
  const ceiling = rgb(look.ceiling)
  const floor = rgb(look.floor)
  for (let y = 0; y < h; y++) {
    const middle = (y - (y % 2)) + 1
    const off = Math.abs(middle - horizon) + 0.5
    const far = (0.5 * focal) / off
    if (middle < horizon) rowColor[y] = spec.outdoor ? mix(sky, haze, Math.round((middle / horizon) ** 1.6 * steps) / steps) : mix(ceiling, haze, fog(far))
    else rowColor[y] = mix(floor, haze, fog(far))
  }
  const doors = (dark ? DOORS_DARK : DOORS_LIGHT).map(rgb)
  const sideShade = dark ? 0.84 : 0.9
  for (let x = 0; x < w; x++) {
    const camera = (2 * (x + 0.5)) / w - 1
    const rayX = dirX + planeX * camera
    const rayY = dirY + planeY * camera
    const hit = castRay(world, world.x, world.y, rayX, rayY)
    const dist = hit === undefined ? 64 : Math.max(0.05, hit.dist)
    depth[x] = dist
    const tall = focal / dist
    const top = horizon - tall / 2
    const bottom = horizon + tall / 2
    const amount = fog(dist)
    const wall = hit === undefined ? undefined : DOOR_LETTERS.includes(hit.cell) ? undefined : wallOf(look.walls[hit.cell] ?? look.walls["#"] ?? { style: "paper", base: "#f6b6c9", alt: "#fde3eb", trim: "#fff1dc" })
    const doorColor = hit !== undefined && DOOR_LETTERS.includes(hit.cell) ? (doors[DOOR_LETTERS.indexOf(hit.cell)] ?? 0xff8fb8) : 0
    for (let y = 0; y < h; y++) {
      const at = y * w + x
      const cy = y + 0.5
      if (hit === undefined || cy < top || cy >= bottom) {
        color[at] = rowColor[y] ?? 0
        continue
      }
      const v = (cy - top) / tall
      let c = wall !== undefined ? texel(wall, hit.u, v, fine, dark) : doorTexel(doorColor, hit.u, v, fine)
      if (hit.side === 1) c = shade(c, sideShade)
      color[at] = mix(c, haze, amount)
    }
  }
  if (spec.outdoor) skyClouds(world, color, weight, depth, w, h, horizon, plane, dark)

  // The billboards, far to near, each column clipped by its wall.
  const things = billboards(world, dark)
    .map(thing => {
      const dx = thing.x - world.x
      const dy = thing.y - world.y
      return { thing, ahead: dx * dirX + dy * dirY, across: (dx * -dirY + dy * dirX) / plane }
    })
    .filter(each => each.ahead > 0.12)
    .sort((a, b) => b.ahead - a.ahead)
  for (const { thing, ahead, across } of things) {
    const centerX = (w / 2) * (1 + across / ahead)
    const scale = focal / ahead
    const base = horizon + (0.5 - thing.z) * scale
    const tall = thing.height * scale
    const amount = fog(ahead) * 0.8
    if (thing.draw === "picture") {
      const picture = compile(thing.picture ?? "duck", thing.tint)
      const wide = (tall * picture.w) / picture.h
      const left = centerX - wide / 2
      const top = base - tall
      const x0 = Math.max(0, Math.floor(left))
      const x1 = Math.min(w, Math.ceil(left + wide))
      const y0 = Math.max(0, Math.floor(top))
      const y1 = Math.min(h, Math.ceil(base))
      const flash = (thing.flash ?? 0) > 0 && Math.floor((thing.flash ?? 0) * 12) % 2 === 0
      for (let x = x0; x < x1; x++) {
        if ((depth[x] ?? 0) <= ahead) continue
        const px = Math.floor(((x + 0.5 - left) / wide) * picture.w)
        if (px < 0 || px >= picture.w) continue
        for (let y = y0; y < y1; y++) {
          const py = Math.floor(((y + 0.5 - top) / tall) * picture.h)
          if (py < 0 || py >= picture.h) continue
          const c = picture.px[py * picture.w + px] ?? -1
          if (c < 0) continue
          color[y * w + x] = mix(flash ? mix(c, 0xffffff, 0.5) : c, haze, amount)
          weight[y * w + x] = thing.weight
        }
      }
    } else if (thing.draw === "bubble") {
      const radius = tall / 2
      const cy = base - radius
      const ring = thing.ring ?? 0x8fe3ff
      const thick = Math.max(0.9, radius * 0.18)
      const x0 = Math.max(0, Math.floor(centerX - radius))
      const x1 = Math.min(w, Math.ceil(centerX + radius))
      const y0 = Math.max(0, Math.floor(cy - radius))
      const y1 = Math.min(h, Math.ceil(cy + radius))
      for (let x = x0; x < x1; x++) {
        if ((depth[x] ?? 0) <= ahead) continue
        for (let y = y0; y < y1; y++) {
          const ox = x + 0.5 - centerX
          const oy = y + 0.5 - cy
          const r = Math.hypot(ox, oy)
          if (r > radius) continue
          // A glint at the upper left, the ring, and a faint film inside.
          const gx = ox / radius + 0.42
          const gy = oy / radius + 0.42
          const at = y * w + x
          if (gx * gx + gy * gy < 0.045) color[at] = 0xffffff
          else if (r > radius - thick) color[at] = mix(ring, haze, amount)
          else if (fine && radius > 3) color[at] = mix(color[at] ?? 0, 0xffffff, 0.18)
          else continue
          weight[at] = thing.weight
        }
      }
    } else {
      const size = Math.max(0.5, tall)
      const cx = Math.floor(centerX)
      const cy = Math.floor(base)
      if (cx < 0 || cx >= w || (depth[cx] ?? 0) <= ahead) continue
      const arm = Math.round(size)
      for (let k = -arm; k <= arm; k++) {
        for (const [x, y] of [[cx + k, cy], [cx, cy + k]] as const) {
          if (x < 0 || y < 0 || x >= w || y >= h) continue
          color[y * w + x] = thing.tint ?? 0xffffff
          weight[y * w + x] = thing.weight
        }
      }
    }
  }
  drawWand(world, look, color, weight, w, h, isStill)
  // A small crosshair, in the middle.
  const cx = Math.floor(w / 2)
  const cy = Math.floor(horizon)
  const mark = rgb(look.mark)
  for (const [x, y] of [[cx, cy], [cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]] as const) {
    if (x < 0 || y < 0 || x >= w || y >= h) continue
    color[y * w + x] = mark
    weight[y * w + x] = 12
  }
  return { w, h, color, weight, depth, horizon, focal }
}

// Two puffy clouds far off in an outdoor sky, fixed to the compass so they
// drift across as the view turns.
function skyClouds(world: World, color: Int32Array, weight: Uint8Array, depth: Float64Array, w: number, h: number, horizon: number, plane: number, dark: boolean): void {
  const puff = dark ? 0x5a5a92 : 0xffffff
  const clouds = [
    [0.6, 0.22, 0.2],
    [2.6, 0.3, 0.16],
    [4.4, 0.18, 0.24],
  ] as const
  for (let x = 0; x < w; x++) {
    const camera = (2 * (x + 0.5)) / w - 1
    const heading = world.angle + Math.atan(camera * plane)
    for (const [at, high, wide] of clouds) {
      let off = (heading - at) % (Math.PI * 2)
      if (off > Math.PI) off -= Math.PI * 2
      if (off < -Math.PI) off += Math.PI * 2
      const share = off / wide
      if (Math.abs(share) >= 1) continue
      const middle = horizon * high
      const half = horizon * 0.07 * (1 - share * share) ** 0.5
      for (let y = Math.max(0, Math.floor(middle - half)); y < Math.min(h, Math.ceil(middle + half * 0.6)); y++) {
        if ((depth[x] ?? 0) < 40 && y >= horizon - (0.5 * (w / (2 * plane))) / (depth[x] ?? 1)) continue
        color[y * w + x] = puff
        weight[y * w + x] = 1
      }
    }
  }
}

// The wand at the bottom right: a wooden stick and a ring in the bubble's
// colour, which fills with soap film as it blows.
function drawWand(world: World, look: Look, color: Int32Array, weight: Uint8Array, w: number, h: number, isStill: boolean): void {
  const radius = Math.max(2, Math.round(h * 0.09))
  const bob = isStill || Math.abs(world.speed) + Math.abs(world.side) < 0.2 ? 0 : Math.round(Math.sin(world.walk) * 0.8)
  const puff = world.blown < 0.25
  const cx = Math.round(w / 2 + Math.max(radius * 2.2, w * 0.14))
  const cy = Math.round(h - radius * 2.3 + bob - (puff ? 1 : 0))
  const ring = rgb(BUBBLES[world.kind].color)
  const stick = look === LEVELS[world.level]?.dark ? 0xd2c2f7 : 0xa58bd8
  const thick = Math.max(1, radius * 0.32)
  const set = (x: number, y: number, c: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return
    color[y * w + x] = c
    weight[y * w + x] = 5
  }
  // The stick, from under the ring down off the bottom edge.
  const fromX = cx + radius * 0.35
  const fromY = cy + radius
  const toX = cx + radius * 1.7
  const toY = h + 1
  const steps = Math.ceil(Math.hypot(toX - fromX, toY - fromY) * 2)
  for (let i = 0; i <= steps; i++) {
    const sx = fromX + ((toX - fromX) * i) / steps
    const sy = fromY + ((toY - fromY) * i) / steps
    for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) if (Math.hypot(ox, oy) <= thick * 0.75) set(Math.round(sx + ox), Math.round(sy + oy), stick)
  }
  for (let y = cy - radius - 1; y <= cy + radius + 1; y++) {
    for (let x = cx - radius - 1; x <= cx + radius + 1; x++) {
      const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy)
      if (r <= radius && r > radius - thick) set(x, y, ring)
      else if (r <= radius - thick && puff) set(x, y, mix(ring, 0xffffff, 0.6))
    }
  }
}

// ---------- Frames: cells, then rows of runs ----------

// A frame of cells: a top row of words, the view in half-cell pixels, the
// bottom row of keys. A cell with a character is a word cell; "" is a pixel
// cell, its two pixels in the view.
type Cells = { w: number; h: number; ch: string[]; fg: number[]; bg: number[]; bold: boolean[] }

function cellsOf(w: number, h: number, ground: number): Cells {
  const size = w * h
  const ch = new Array<string>(size).fill("")
  const bg = new Array<number>(size).fill(ground)
  for (let x = 0; x < w; x++) {
    ch[x] = " "
    ch[(h - 1) * w + x] = " "
  }
  return { w, h, ch, fg: new Array<number>(size).fill(-1), bg, bold: new Array<boolean>(size).fill(false) }
}

function write(c: Cells, x: number, y: number, text: string, fg: number, bg?: number, bold = false): void {
  for (let i = 0; i < text.length; i++) {
    const at = x + i
    if (at < 0 || at >= c.w || y < 0 || y >= c.h) continue
    const k = y * c.w + at
    c.ch[k] = text[i] ?? " "
    c.fg[k] = fg
    if (bg !== undefined) c.bg[k] = bg
    c.bold[k] = bold
  }
}

// A run of cells: its two pixels' colours and how much it matters.
export type Run = { from: number; to: number; up: number; down: number; weight: number }

// Merges runs until there are at most `most`: each time the one whose loss
// shows least (its width times its weight times how far its colours are
// from a neighbour's) joins that neighbour.
export function limitRuns(runs: Run[], most: number): Run[] {
  const out: Run[] = []
  for (const run of runs) {
    const last = out[out.length - 1]
    if (last !== undefined && last.up === run.up && last.down === run.down) {
      last.to = run.to
      last.weight = Math.max(last.weight, run.weight)
    } else out.push({ ...run })
  }
  while (out.length > Math.max(1, most)) {
    let best = 0
    let into = 1
    let cost = Infinity
    for (let i = 0; i < out.length; i++) {
      const run = out[i] as Run
      const size = (run.to - run.from) * run.weight
      for (const j of [i - 1, i + 1]) {
        const other = out[j]
        if (other === undefined) continue
        const each = size * (colorDistance(run.up, other.up) + colorDistance(run.down, other.down) + 1)
        if (each < cost) {
          cost = each
          best = i
          into = j
        }
      }
    }
    const run = out[best] as Run
    const other = out[into] as Run
    other.from = Math.min(other.from, run.from)
    other.to = Math.max(other.to, run.to)
    out.splice(best, 1)
    // The neighbour may now match the one beyond it.
    const at = into > best ? into - 1 : into
    for (const j of [at - 1, at + 1]) {
      const here = out[at]
      const beyond = out[j]
      if (here === undefined || beyond === undefined || here.up !== beyond.up || here.down !== beyond.down) continue
      here.from = Math.min(here.from, beyond.from)
      here.to = Math.max(here.to, beyond.to)
      here.weight = Math.max(here.weight, beyond.weight)
      out.splice(j, 1)
      break
    }
  }
  return out
}

function pixelRuns(view: View, row: number, x0: number, x1: number): Run[] {
  const runs: Run[] = []
  const w = view.w
  for (let x = x0; x < x1; x++) {
    const up = view.color[2 * row * w + x] ?? 0
    const down = view.color[(2 * row + 1) * w + x] ?? up
    const weight = Math.max(view.weight[2 * row * w + x] ?? 1, view.weight[(2 * row + 1) * w + x] ?? 1)
    runs.push({ from: x, to: x + 1, up, down, weight })
  }
  return runs
}

// The spans of a row's word cells from x0 to x1: one per run of one ink and
// weight, a space joining whatever is beside it.
function spansOf(c: Cells, y: number, x0: number, x1: number): { text: string; ink: number; bold: boolean }[] {
  const spans: { text: string; ink: number; bold: boolean }[] = []
  for (let x = x0; x < x1; x++) {
    const k = y * c.w + x
    const ch = c.ch[k] || " "
    const ink = c.fg[k] ?? -1
    const bold = c.bold[k] ?? false
    const last = spans[spans.length - 1]
    if (last !== undefined && (ch === " " || last.ink === -1 || (last.ink === ink && last.bold === bold))) {
      if (last.ink === -1 && ch !== " ") {
        last.ink = ink
        last.bold = bold
      }
      last.text += ch
    } else spans.push({ text: ch, ink: ch === " " ? -1 : ink, bold })
  }
  return spans
}

// Pieces of a row: word cells and pixel cells, each a stretch of one kind.
function piecesOf(c: Cells, y: number): { from: number; to: number; words: boolean }[] {
  const out: { from: number; to: number; words: boolean }[] = []
  for (let x = 0; x < c.w; x++) {
    const words = (c.ch[y * c.w + x] ?? "") !== ""
    const last = out[out.length - 1]
    if (last !== undefined && last.words === words) last.to = x + 1
    else out.push({ from: x, to: x + 1, words })
  }
  return out
}

// A row's runs shared out: the word stretches take one per run of ground,
// and the pixel stretches split the rest by their widths.
function sharesOf(c: Cells, y: number, pieces: readonly { from: number; to: number; words: boolean }[], most: number): number[] {
  let words = 0
  let wide = 0
  for (const piece of pieces) {
    if (!piece.words) {
      wide += piece.to - piece.from
      continue
    }
    for (let x = piece.from; x < piece.to; x++) if (x === piece.from || c.bg[y * c.w + x] !== c.bg[y * c.w + x - 1]) words++
  }
  const left = Math.max(pieces.filter(piece => !piece.words).length, most - words)
  return pieces.map(piece => (piece.words ? 0 : Math.max(1, Math.floor((left * (piece.to - piece.from)) / Math.max(1, wide)))))
}

// The engine unmounts a tree past 100,000 characters or 20,000 nodes.
const BUDGET = 92000
const MOST_NODES = 18000
// Runs a desktop half row may hold, and coarser limits for a frame that
// would not fit; the terminal's rows may hold more.
export const DESKTOP_RUNS = 15
const DESKTOP_STEPS = [15, 12, 10, 8, 6, 4]
const TERMINAL_STEPS = [40, 32, 26, 20, 15, 10, 6]

type Built = { tree: RenderElement; nodes: number }

function boxesOf(surface: Surface, c: Cells, view: View, most: number): Built {
  const { Box, Text } = surface.elements
  let nodes = 1
  const rows: RenderElement[] = []
  const box = (props: Record<string, unknown>) => {
    nodes++
    return Box(props)
  }
  for (let y = 0; y < c.h; y++) {
    const parts: RenderElement[] = []
    const pieces = piecesOf(c, y)
    const shares = sharesOf(c, y, pieces, most)
    pieces.forEach((piece, index) => {
      if (piece.words) {
        // A word stretch: one Box per run of ground, its words in a Text.
        let from = piece.from
        for (let x = piece.from + 1; x <= piece.to; x++) {
          if (x < piece.to && c.bg[y * c.w + x] === c.bg[y * c.w + from]) continue
          const spans = spansOf(c, y, from, x)
          const styled = (span: { ink: number; bold: boolean }) => ({ ...(span.ink < 0 ? {} : { color: hexOf(span.ink) }), ...(span.bold ? { bold: true } : {}) })
          const only = spans.length === 1 ? spans[0] : undefined
          nodes++
          const text =
            only !== undefined
              ? Text({ ...styled(only), wrap: "clip", children: only.text })
              : Text({
                  wrap: "clip",
                  children: spans.map(span => {
                    nodes++
                    return Text({ ...styled(span), children: span.text })
                  }),
                })
          parts.push(box({ width: x - from, height: 1, backgroundColor: hexOf(c.bg[y * c.w + from] ?? 0), children: text }))
          from = x
        }
        return
      }
      const runs = limitRuns(pixelRuns(view, y - 1, piece.from, piece.to), shares[index] ?? 1)
      // Runs whose two pixels match are one full-height Box; a stretch of
      // split runs is a column of two half-height rows.
      for (let i = 0; i < runs.length; ) {
        const run = runs[i] as Run
        if (run.up === run.down) {
          parts.push(box({ width: run.to - run.from, height: 1, backgroundColor: hexOf(run.up) }))
          i++
          continue
        }
        let j = i
        while (j < runs.length && (runs[j] as Run).up !== (runs[j] as Run).down) j++
        const split = runs.slice(i, j)
        const half = (pick: (run: Run) => number) => {
          const cells: RenderElement[] = []
          let start = 0
          for (let k = 1; k <= split.length; k++) {
            if (k < split.length && pick(split[k] as Run) === pick(split[start] as Run)) continue
            const first = split[start] as Run
            const last = split[k - 1] as Run
            cells.push(box({ width: last.to - first.from, height: "100%", backgroundColor: hexOf(pick(first)) }))
            start = k
          }
          return box({ flexDirection: "row", height: "50%", children: cells })
        }
        const first = split[0] as Run
        const last = split[split.length - 1] as Run
        parts.push(box({ flexDirection: "column", width: last.to - first.from, height: 1, children: [half(run => run.up), half(run => run.down)] }))
        i = j
      }
    })
    rows.push(box({ flexDirection: "row", height: 1, children: parts }))
  }
  return { tree: Box({ flexDirection: "column", backgroundColor: hexOf(c.bg[0] ?? 0), children: rows }), nodes }
}

function textsOf(surface: Surface, c: Cells, view: View, most: number): Built {
  const { Box, Text } = surface.elements
  let nodes = 1
  const rows: RenderElement[] = []
  for (let y = 0; y < c.h; y++) {
    const spans: { text: string; fg: number; bg: number; bold: boolean }[] = []
    const add = (text: string, fg: number, bg: number, bold: boolean) => {
      const last = spans[spans.length - 1]
      const isBlank = text.trim() === ""
      if (last !== undefined && last.bg === bg && last.bold === bold && (isBlank || last.fg === fg || last.fg < 0)) {
        if (!isBlank && last.fg < 0) last.fg = fg
        last.text += text
      } else spans.push({ text, fg: isBlank ? -1 : fg, bg, bold })
    }
    const pieces = piecesOf(c, y)
    const shares = sharesOf(c, y, pieces, most)
    for (const [index, piece] of pieces.entries()) {
      if (piece.words) {
        for (let x = piece.from; x < piece.to; x++) {
          const k = y * c.w + x
          add(c.ch[k] || " ", c.fg[k] ?? -1, c.bg[k] ?? 0, c.bold[k] ?? false)
        }
        continue
      }
      for (const run of limitRuns(pixelRuns(view, y - 1, piece.from, piece.to), shares[index] ?? 1)) {
        const width = run.to - run.from
        if (run.up === run.down) add(" ".repeat(width), -1, run.up, false)
        else add("▀".repeat(width), run.up, run.down, false)
      }
    }
    rows.push(
      Text({
        mono: true,
        wrap: "clip",
        children: spans.map(span => {
          nodes++
          return Text({ ...(span.fg < 0 ? {} : { color: hexOf(span.fg) }), backgroundColor: hexOf(span.bg), ...(span.bold ? { bold: true } : {}), children: span.text })
        }),
      }),
    )
    nodes++
  }
  return { tree: Box({ flexDirection: "column", backgroundColor: hexOf(c.bg[0] ?? 0), children: rows }), nodes }
}

// The frame within the engine's bounds: each try a step coarser than the
// last, starting one finer than the step the previous frame needed.
const lastSteps = new WeakMap<object, number>()
function fit(surface: Surface, c: Cells, view: View, isDesktop: boolean): RenderElement {
  const steps = isDesktop ? DESKTOP_STEPS : TERMINAL_STEPS
  const first = Math.max(0, (lastSteps.get(surface) ?? 0) - 1)
  let built: Built | undefined
  for (let i = first; i < steps.length; i++) {
    const most = steps[i] ?? 4
    built = isDesktop ? boxesOf(surface, c, view, most) : textsOf(surface, c, view, most)
    if (built.nodes <= MOST_NODES && JSON.stringify(built.tree).length <= BUDGET) {
      lastSteps.set(surface, i)
      return built.tree
    }
  }
  lastSteps.set(surface, steps.length - 1)
  return built?.tree ?? surface.elements.Box({})
}

// ---------- Drawing a frame ----------

const MIN_COLUMNS = 24
const MIN_ROWS = 10
const MAX_COLUMNS = 120
const MAX_ROWS = 40
export const TICK = 40

const clockText = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`
const starText = (stars: number) => "★".repeat(stars) + "☆".repeat(3 - stars)

type Piece = { text: string; ink: number; bold?: boolean }

// Pieces laid left to right with a gap, the first ones kept when the row is
// too narrow for all of them.
function lay(c: Cells, y: number, pieces: readonly Piece[], gap = 2): void {
  let x = 1
  for (const piece of pieces) {
    if (x + piece.text.length > c.w - 1) break
    write(c, x, y, piece.text, piece.ink, undefined, piece.bold ?? false)
    x += piece.text.length + gap
  }
}

function card(c: Cells, lines: readonly Piece[][], look: Look): void {
  const inner = Math.min(c.w - 4, Math.max(...lines.map(line => line.reduce((sum, piece) => sum + piece.text.length, 0))))
  const width = Math.min(c.w - 2, inner + 4)
  const height = lines.length + 2
  const left = Math.floor((c.w - width) / 2)
  const top = Math.max(1, Math.floor((c.h - height) / 2))
  const ground = rgb(look.card)
  for (let y = top; y < Math.min(c.h - 1, top + height); y++) write(c, left, y, " ".repeat(width), rgb(look.cardInk), ground)
  lines.forEach((line, i) => {
    const length = line.reduce((sum, piece) => sum + piece.text.length, 0)
    let x = left + Math.max(2, Math.floor((width - length) / 2))
    for (const piece of line) {
      const text = piece.text.slice(0, Math.max(0, left + width - 1 - x))
      write(c, x, top + 1 + i, text, piece.ink, ground, piece.bold ?? false)
      x += text.length
    }
  })
}

const HINTS = ["w/s move", "a/d strafe", "←→ q/e turn", "space blow", "1 2 3 bubble", "p pause", "r restart", "n next"]

function frame(surface: Surface, s: State, dark: boolean): RenderElement {
  const isDesktop = desktops.has(surface)
  const world = s.world
  const spec = LEVELS[world.level] ?? TOY_HOUSE
  const look = dark ? spec.dark : spec.light
  const ground = rgb(look.ground)
  const ink = rgb(look.ink)
  const soft = rgb(look.soft)
  const c = cellsOf(s.w, s.h, ground)
  const view = renderView(world, s.w, 2 * (s.h - 2), dark, !isDesktop, isDesktop ? 7 : 12, surface.isMotionReduced)

  // The top row: the game, the level, the critters cheered, the soap, the
  // bubble, the keys, the duck and the clock.
  const pieces: Piece[] = [{ text: "Sulkaway", ink, bold: true }, { text: spec.name, ink: soft }, { text: `♥ ${world.cheered}/${world.total}`, ink: rgb("#ff7fae"), bold: true }]
  pieces.push({ text: `soap ${"●".repeat(Math.ceil(world.soap / 2))}${"○".repeat(Math.ceil((SOAP_MOST - world.soap) / 2))}`, ink: rgb(dark ? "#7fe0ea" : "#2bb3c8") })
  pieces.push({ text: `${BUBBLE_KINDS.indexOf(world.kind) + 1} ${world.kind}`, ink: rgb(BUBBLES[world.kind].color), bold: true })
  pieces.push({ text: clockText(world.clock), ink })
  if (world.keys.length > 0) pieces.push({ text: world.keys.map(() => "■").join(""), ink: rgb((dark ? DOORS_DARK : DOORS_LIGHT)[world.keys[world.keys.length - 1] ?? 0] ?? "#ff8fb8") })
  if (world.hasDuck) pieces.push({ text: world.foundDuck ? "duck ✓" : "duck ?", ink: rgb("#e0a800") })
  const best = s.best[String(world.level)]
  if (best !== undefined) pieces.push({ text: `best ${clockText(best.time)} ${starText(best.stars)}`, ink: soft })
  lay(c, 0, pieces)

  // The bottom row: what just happened, else the keys.
  if (world.note !== "" && world.time < world.noteUntil) lay(c, s.h - 1, [{ text: world.note, ink, bold: true }])
  else lay(c, s.h - 1, HINTS.map(text => ({ text, ink: soft })))

  const accent = rgb(dark ? "#ff9fc4" : "#e0558c")
  if (world.phase === "ready") {
    card(c, [[{ text: `Sulkaway · ${spec.name}`, ink: accent, bold: true }], [{ text: spec.goal, ink: rgb(look.cardInk) }], [{ text: "space blows bubbles · press a key to start", ink: rgb(look.soft) }]], look)
  } else if (world.phase === "paused") {
    card(c, [[{ text: "Paused", ink: accent, bold: true }], [{ text: "p or space to carry on", ink: rgb(look.soft) }]], look)
  } else if (world.phase === "won" && world.party <= 0.8) {
    const stars = starsOf(world.clock, spec.par)
    const isLast = world.level >= LEVELS.length - 1
    card(
      c,
      [
        [{ text: `${spec.name}: everyone is cheery!`, ink: accent, bold: true }],
        [{ text: `${clockText(world.clock)}  `, ink: rgb(look.cardInk) }, { text: starText(stars), ink: rgb("#f0b400"), bold: true }, { text: `  par ${clockText(spec.par)}`, ink: rgb(look.soft) }],
        [{ text: isLast ? "n or space: start again from the toy house" : `n or space: on to the ${(LEVELS[world.level + 1] ?? TOY_HOUSE).name.toLowerCase()}`, ink: rgb(look.soft) }],
      ],
      look,
    )
  }
  return fit(surface, c, view, isDesktop)
}

// ---------- The module ----------

type State = {
  ask: number
  seed: number
  w: number
  h: number
  world: World
  // The best time and stars on each level, by its index.
  best: Record<string, { time: number; stars: number }>
  // The pointer's last column, to turn the view by how far it moves.
  pointer: number | null
  n: number
}

type Surface = ClientSurface<State>

const desktops = new WeakSet<object>()
function onDesktop(surface: object, props: JsonValue): void {
  const kind = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { surface?: unknown }).surface : undefined
  if (kind === "desktop") desktops.add(surface)
  else desktops.delete(surface)
}

function startLevel(s: State, level: number): void {
  const index = ((level % LEVELS.length) + LEVELS.length) % LEVELS.length
  const kind = s.world.kind
  s.seed = (s.seed * 31 + 17) % 2 ** 31
  s.world = newWorld(index, s.seed)
  s.world.kind = kind
}

function finish(s: State): void {
  const world = s.world
  const spec = LEVELS[world.level] ?? TOY_HOUSE
  const stars = starsOf(world.clock, spec.par)
  const key = String(world.level)
  const was = s.best[key]
  if (was === undefined || stars > was.stars || (stars === was.stars && world.clock < was.time)) s.best[key] = { time: Math.round(world.clock * 10) / 10, stars }
}

const ACTIONS: Readonly<Record<string, readonly ["move" | "strafe" | "turn", number]>> = {
  w: ["move", 1],
  up: ["move", 1],
  s: ["move", -1],
  down: ["move", -1],
  a: ["strafe", -1],
  d: ["strafe", 1],
  left: ["turn", -1],
  q: ["turn", -1],
  right: ["turn", 1],
  e: ["turn", 1],
}
const BLOW_KEYS = new Set([" ", "space"])
const GO_KEYS = new Set([" ", "space", "return", "enter"])

function onKey(s: State, e: ClientKeyEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const world = s.world
  if (key === "r") {
    startLevel(s, world.level)
    return true
  }
  if (key === "n") {
    startLevel(s, world.level + 1)
    return true
  }
  if (key === "1" || key === "2" || key === "3") {
    world.kind = BUBBLE_KINDS[Number(key) - 1] ?? "quick"
    say(world, `${world.kind[0]?.toUpperCase() ?? ""}${world.kind.slice(1)} bubbles: ${BUBBLES[world.kind].cost} soap each`)
    return true
  }
  if (world.phase === "won") {
    if (!GO_KEYS.has(key)) return false
    startLevel(s, world.level + 1)
    return true
  }
  if (key === "p") {
    if (world.phase === "play") world.phase = "paused"
    else if (world.phase === "paused") world.phase = "play"
    else return false
    return true
  }
  if (world.phase === "paused") {
    if (!GO_KEYS.has(key)) return false
    world.phase = "play"
    return true
  }
  const action = ACTIONS[key]
  const isBlow = BLOW_KEYS.has(key)
  if (action === undefined && !isBlow && !(world.phase === "ready" && GO_KEYS.has(key))) return false
  if (world.phase === "ready") world.phase = "play"
  if (isBlow) blow(world)
  else if (action !== undefined) {
    const [what, dir] = action
    press(world, world[what], dir, what === "turn" ? TURN_PRESS : MOVE_PRESS)
  }
  return true
}

function onPointer(s: State, e: ClientPointerEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  const world = s.world
  const x = e.fine?.x ?? e.x + 0.5
  if (e.type === "enter" || e.type === "leave") {
    s.pointer = e.type === "enter" ? x : null
    return false
  }
  if (e.type === "move") {
    const was = s.pointer
    s.pointer = x
    if (world.phase !== "play" || was === null) return false
    const turn = ((x - was) / Math.max(1, s.w)) * MOUSE_TURN
    if (turn === 0) return false
    world.angle += turn
    return true
  }
  if (e.type !== "down") return false
  s.pointer = x
  if (world.phase === "won") {
    startLevel(s, world.level + 1)
    return true
  }
  if (world.phase === "paused" || world.phase === "ready") {
    world.phase = "play"
    return true
  }
  if (e.button === "right") {
    world.kind = BUBBLE_KINDS[(BUBBLE_KINDS.indexOf(world.kind) + 1) % BUBBLE_KINDS.length] ?? "quick"
    say(world, `${world.kind} bubbles`)
    return true
  }
  return blow(world) || true
}

function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.w < MIN_COLUMNS || s.h < MIN_ROWS) return 0
  return s.world.phase === "play" || (s.world.phase === "won" && s.world.party > 0) ? TICK : 0
}

const clocks = new WeakMap<object, { ms: number; stop: () => void }>()

function sync(surface: Surface, s: State): void {
  const ms = cadence(s, surface)
  const running = clocks.get(surface)
  if (running?.ms === ms) return
  running?.stop()
  clocks.delete(surface)
  if (ms > 0) clocks.set(surface, { ms, stop: surface.every(ms, () => act(surface, tick)) })
}

function tick(s: State): boolean {
  const was = s.world.phase
  step(s.world, TICK / 1000)
  if (was === "play" && s.world.phase === "won") finish(s)
  return true
}

// Applies a change and draws it; a state handed over frozen is copied first.
function act(surface: Surface, change: (s: State) => boolean): void {
  const current = surface.state
  if (current === undefined) return
  const s: State = Object.isFrozen(current) ? (JSON.parse(JSON.stringify(current)) as State) : current
  if (!change(s)) return
  const nextState = { ...s, n: s.n + 1 }
  surface.setState(nextState)
  sync(surface, nextState)
}

type Asked = { ask: number; seed: number | undefined; dark: boolean; level: number | undefined }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { ask?: unknown; seed?: unknown; dark?: unknown; level?: unknown }) : {}
  return {
    ask: typeof p.ask === "number" ? p.ask : 0,
    seed: typeof p.seed === "number" ? p.seed : undefined,
    dark: typeof p.dark === "boolean" ? p.dark : true,
    level: typeof p.level === "number" ? p.level : undefined,
  }
}

function regionOf(props: JsonValue, surface: Surface): [number, number] {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 76
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 30
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

function fresh(asked: Asked, w: number, h: number): State {
  const seed = asked.seed ?? freshSeed()
  const level = clamp(Math.floor((asked.level ?? 1) - 1), 0, LEVELS.length - 1)
  return { ask: asked.ask, seed, w, h, world: newWorld(level, seed), best: {}, pointer: null, n: 0 }
}

const Sulkaway: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    s = fresh(asked, w, h)
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.onPointer(e => act(surface, st => onPointer(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || w !== s.w || h !== s.h) {
    // Play pressed again: the first level, dealt afresh. A new size keeps
    // the game where it is.
    const nextState: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    nextState.w = w
    nextState.h = h
    if (asked.ask !== nextState.ask) {
      nextState.ask = asked.ask
      nextState.seed = asked.seed ?? (nextState.seed * 31 + 17) % 2 ** 31
      nextState.world = newWorld(clamp(Math.floor((asked.level ?? 1) - 1), 0, LEVELS.length - 1), nextState.seed)
    }
    nextState.n++
    s = nextState
    surface.setState(s)
  }
  sync(surface, s)
  if (w < MIN_COLUMNS || h < MIN_ROWS) return small(surface, w, h, asked.dark)
  return frame(surface, s, asked.dark)
}

// A pane too small to play in says so in whole words.
function small(surface: Surface, w: number, h: number, dark: boolean): RenderElement {
  const { Box, Text } = surface.elements
  const look = dark ? TOY_HOUSE.dark : TOY_HOUSE.light
  const lines: string[] = []
  for (const said of ["Make the pane a little bigger to play.", "Too small"]) {
    lines.length = 0
    let line = ""
    for (const word of said.split(" ")) {
      const nextLine = line === "" ? word : `${line} ${word}`
      if (nextLine.length <= w) line = nextLine
      else {
        if (line !== "") lines.push(line)
        line = word
      }
    }
    if (line !== "") lines.push(line)
    if (lines.length <= h && lines.every(each => each.length <= w)) break
    lines.length = 0
  }
  const rows: RenderElement[] = []
  for (let y = 0; y < h; y++) rows.push(Text({ mono: true, wrap: "clip", color: look.ink, backgroundColor: look.ground, children: (lines[y] ?? "").padEnd(Math.max(0, w)) }))
  return Box({ flexDirection: "column", backgroundColor: look.ground, children: rows })
}

export default Sulkaway
