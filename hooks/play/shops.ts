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

// The two shops of the shops backdrop (src/themes/shops.ts), run by hand, in
// its palette, light or dark with the window.
//
// Pizza: dough, sauce, cheese and toppings by number keys or a click, then
// into the oven; take it out when the timer is in its golden band, cut it
// into the slices asked for, and serve it.
//
// Ice cream: a cone or a cup, then each flavour in the order asked (a key
// starts the scoop curling, space lifts it when the curl is in its band),
// then the toppings, and serve it.
//
// A day is eight customers. The orders grow harder through the day: more
// toppings, then exact amounts and bake times or more scoops, then several
// customers waiting at once. Each order is scored on accuracy, timing and
// speed (50, 30 and 20 points), pays its price and a tip by its score, and
// the day ends with a summary.
//
// Drawn in text cells: a top row (the shop, the day's takings), the tickets
// on the left, the bench in the middle, the ingredients on the right, and a
// hint row of keys. A clock runs only while the shop is open.

type GameId = "pizza" | "icecream"
const GAMES: readonly GameId[] = ["pizza", "icecream"]

const MIN_COLUMNS = 60
const MIN_ROWS = 18
const MAX_COLUMNS = 120
const MAX_ROWS = 40
const TICK = 100
// Customers in a day.
export const CUSTOMERS = 8
// Points for each part of an order.
export const ACCURACY = 50
export const TIMING = 30
export const SPEED = 20
// How far past its band a bake or a scoop is worth nothing.
const SPOIL_MS = 2500
const NEVER = 1e12

// ---------- Orders ----------

export type Topping = "pepperoni" | "mushroom" | "pepper" | "olive" | "onion" | "basil"
export type PizzaItem = "dough" | "sauce" | "cheese" | Topping
export const PIZZA_ITEMS: readonly PizzaItem[] = ["dough", "sauce", "cheese", "pepperoni", "mushroom", "pepper", "olive", "onion", "basil"]
const TOPPINGS: readonly Topping[] = ["pepperoni", "mushroom", "pepper", "olive", "onion", "basil"]

export type Flavour = "vanilla" | "chocolate" | "strawberry" | "mint" | "mango"
export type Extra = "sprinkles" | "sauce" | "cherry"
export type IceItem = "cone" | "cup" | Flavour | Extra
export const ICE_ITEMS: readonly IceItem[] = ["cone", "cup", "vanilla", "chocolate", "strawberry", "mint", "mango", "sprinkles", "sauce", "cherry"]
const FLAVOURS: readonly Flavour[] = ["vanilla", "chocolate", "strawberry", "mint", "mango"]
const EXTRAS: readonly Extra[] = ["sprinkles", "sauce", "cherry"]

// A pizza order: each topping and how many (0 is "some": any number is right),
// the bake in milliseconds and how far either side of it is still golden, and
// the slices.
export type PizzaOrder = { toppings: [Topping, number][]; bake: number; band: number; slices: number }
// An ice cream order: the holder, the scoops from the bottom up, the
// toppings, the curl that makes a perfect scoop (a share of a full one, low
// to high) and how long a full curl takes.
export type IceOrder = { holder: "cone" | "cup"; scoops: Flavour[]; extras: Extra[]; low: number; high: number; fill: number }

export type Customer = { id: number; name: string; look: number; arrived: number; patience: number; par: number; pizza?: PizzaOrder; ice?: IceOrder }

// What is on the bench. `added` keeps the order things went on, for undo.
export type PizzaBench = { added: PizzaItem[]; oven: "none" | "in" | "out"; baked: number; cuts: number }
export type Scoop = { flavour: Flavour; curl: number }
export type IceBench = { holder?: "cone" | "cup"; scoops: Scoop[]; extras: Extra[]; curling?: { flavour: Flavour; ms: number }; added: ("holder" | "scoop" | "extra")[] }

export type Result = { id: number; name: string; accuracy: number; timing: number; speed: number; total: number; tip: number; paid: number; left: boolean; notes: string[] }

export type Phase = "ready" | "open" | "closed"

export type State = {
  game: GameId
  ask: number
  seed: number
  w: number
  h: number
  phase: Phase
  paused: boolean
  day: number
  // Milliseconds the shop has been open, by the game's own clock.
  clock: number
  nextArrival: number
  arrivals: number
  waiting: Customer[]
  selected: number
  pizza: PizzaBench
  ice: IceBench
  results: Result[]
  // The day's takings in cents and its points.
  money: number
  points: number
  note: string
  // The best day's takings for each shop.
  best: { pizza: number; icecream: number }
  // Counts redraws, so every setState hands over a new object.
  n: number
}

type Surface = ClientSurface<State>

// ---------- Helpers ----------

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`

// Seeded, so a test can replay a day; the seed lives in the state.
function random(s: State): () => number {
  return () => {
    let t = (s.seed = (s.seed + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffle<T>(list: readonly T[], rnd: () => number): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const a = out[i] as T
    out[i] = out[j] as T
    out[j] = a
  }
  return out
}

function pick<T>(list: readonly T[], rnd: () => number): T {
  const value = list[Math.floor(rnd() * list.length)] ?? list[0]
  if (value === undefined) throw new Error("pick from an empty list")
  return value
}

// ---------- Making orders ----------

// The day in four stages of two customers each: one topping or scoop to
// start, then exact amounts or a second scoop, then bake times and three
// scoops, then three customers at once.
export const stageOf = (id: number) => (id < 2 ? 0 : id < 4 ? 1 : id < 6 ? 2 : 3)
const WAITING_AT_ONCE = [1, 1, 2, 3]
// How long after one customer the next walks in, or never while anyone waits.
const GAPS = [NEVER, NEVER, 14000, 5000]
const NAMES = ["Ada", "Bo", "Cy", "Dee", "Eli", "Fay", "Gus", "Hal", "Ivy", "Jo", "Kit", "Lu", "Max", "Nia", "Ola", "Pip", "Rae", "Sol", "Tam", "Uma", "Vic", "Wren", "Yan", "Zed"]

export function newPizzaOrder(id: number, rnd: () => number): PizzaOrder {
  const stage = stageOf(id)
  const kinds = [1, 2, 2 + (rnd() < 0.5 ? 1 : 0), 3][stage] ?? 1
  const toppings = shuffle(TOPPINGS, rnd)
    .slice(0, kinds)
    .map((kind): [Topping, number] => [kind, stage === 0 ? 0 : 2 + Math.floor(rnd() * 4)])
  const bake = stage < 2 ? 5000 : pick([4000, 5000, 7000], rnd)
  const band = [1000, 900, 700, 600][stage] ?? 600
  const slices = stage === 0 ? 4 : stage === 1 ? pick([4, 6], rnd) : stage === 2 ? pick([6, 8], rnd) : 8
  return { toppings, bake, band, slices }
}

export function newIceOrder(id: number, rnd: () => number): IceOrder {
  const stage = stageOf(id)
  const count = [1, 2, 3, 2 + Math.floor(rnd() * 3)][stage] ?? 1
  const scoops: Flavour[] = []
  for (let k = 0; k < count; k++) {
    // No two of a flavour touching, so the order of the scoops always shows.
    scoops.push(pick(FLAVOURS.filter(flavour => flavour !== scoops[k - 1]), rnd))
  }
  const extraCount = [0, 1, 2, 1 + Math.floor(rnd() * 3)][stage] ?? 0
  const extras = shuffle(EXTRAS, rnd).slice(0, extraCount)
  const [low, high] = [[0.65, 0.95], [0.68, 0.92], [0.72, 0.9], [0.74, 0.88]][stage] ?? [0.7, 0.9]
  return { holder: stage === 0 ? "cone" : pick(["cone", "cup"] as const, rnd), scoops, extras, low: low ?? 0.7, high: high ?? 0.9, fill: [1300, 1200, 1100, 1000][stage] ?? 1000 }
}

// The time an order should take for full speed points, and how long the
// customer waits before walking out.
function timesFor(id: number, pizza: PizzaOrder | undefined, ice: IceOrder | undefined): { par: number; patience: number } {
  const stage = stageOf(id)
  if (pizza) {
    const pieces = pizza.toppings.reduce((sum, [, count]) => sum + (count === 0 ? 3 : count), 0)
    const par = pizza.bake + 900 * (3 + pieces + pizza.slices / 2) + 4000
    return { par, patience: par + 26000 - 3000 * stage + (stage === 3 ? 12000 : 0) }
  }
  if (ice) {
    const par = 3000 + ice.scoops.length * (ice.fill + 1300) + 1000 * ice.extras.length
    return { par, patience: par + 18000 - 2000 * stage + (stage === 3 ? 9000 : 0) }
  }
  return { par: 10000, patience: 30000 }
}

function newCustomer(s: State, rnd: () => number): Customer {
  const id = s.arrivals
  const pizza = s.game === "pizza" ? newPizzaOrder(id, rnd) : undefined
  const ice = s.game === "icecream" ? newIceOrder(id, rnd) : undefined
  const { par, patience } = timesFor(id, pizza, ice)
  const customer: Customer = { id, name: pick(NAMES, rnd), look: Math.floor(rnd() * GUEST_COLORS.length), arrived: s.clock, patience, par }
  if (pizza) customer.pizza = pizza
  if (ice) customer.ice = ice
  return customer
}

// ---------- Scoring ----------

export type BakeWord = "raw" | "under-done" | "golden" | "over-done" | "burnt"
export type Marks = { accuracy: number; timing: number; notes: string[] }

// How a bake of `baked` milliseconds came out against the order's.
export function bakeOf(order: PizzaOrder, baked: number): { points: number; word: BakeWord } {
  const off = baked - order.bake
  if (Math.abs(off) <= order.band) return { points: TIMING, word: "golden" }
  const past = Math.abs(off) - order.band
  const points = Math.round(TIMING * Math.max(0, 1 - past / SPOIL_MS))
  if (off < 0) return { points, word: past >= SPOIL_MS ? "raw" : "under-done" }
  return { points, word: past >= SPOIL_MS ? "burnt" : "over-done" }
}

export const countOf = (bench: PizzaBench, item: PizzaItem) => bench.added.filter(each => each === item).length

export function scorePizza(order: PizzaOrder, bench: PizzaBench): Marks {
  if (!bench.added.includes("dough")) return { accuracy: 0, timing: 0, notes: ["no pizza"] }
  const notes: string[] = []
  let accuracy = ACCURACY
  if (!bench.added.includes("sauce")) {
    accuracy -= 10
    notes.push("no sauce")
  }
  if (!bench.added.includes("cheese")) {
    accuracy -= 10
    notes.push("no cheese")
  }
  for (const [kind, want] of order.toppings) {
    const made = countOf(bench, kind)
    if (made === 0) {
      accuracy -= 12
      notes.push(`no ${kind}`)
    } else if (want > 0 && made !== want) {
      accuracy -= Math.min(12, 4 * Math.abs(made - want))
      notes.push(`${kind} ${made}, not ${want}`)
    }
  }
  for (const kind of TOPPINGS) {
    const made = countOf(bench, kind)
    if (made === 0 || order.toppings.some(([wanted]) => wanted === kind)) continue
    accuracy -= Math.min(12, 4 * made)
    notes.push(`${kind} not asked`)
  }
  const slices = bench.cuts === 0 ? 1 : bench.cuts * 2
  if (slices !== order.slices) {
    accuracy -= 8
    notes.push(bench.cuts === 0 ? "not cut" : `${slices} slices, not ${order.slices}`)
  }
  let timing = 0
  if (bench.oven === "none") notes.push("never baked")
  else {
    const bake = bakeOf(order, bench.baked)
    timing = bake.points
    // A burnt pizza is the wrong pizza as well as a late one.
    if (bake.word === "burnt") accuracy -= 10
    if (bake.word !== "golden") notes.push(bake.word)
  }
  return { accuracy: Math.max(0, accuracy), timing, notes }
}

// How good a scoop is, 0 to 1, by how far it curled.
export function scoopQuality(order: IceOrder, curl: number): number {
  if (curl >= order.low && curl <= order.high) return 1
  if (curl < order.low) return Math.max(0, 1 - (order.low - curl) / 0.5)
  return Math.max(0, 1 - (curl - order.high) / 0.4)
}

export function scoreIce(order: IceOrder, bench: IceBench): Marks {
  if (bench.holder === undefined && bench.scoops.length === 0) return { accuracy: 0, timing: 0, notes: ["nothing served"] }
  const notes: string[] = []
  let accuracy = ACCURACY
  if (bench.holder === undefined) {
    accuracy -= 15
    notes.push(`no ${order.holder}`)
  } else if (bench.holder !== order.holder) {
    accuracy -= 10
    notes.push(`a ${bench.holder}, not a ${order.holder}`)
  }
  const made = bench.scoops.map(scoop => scoop.flavour)
  let wrong = 0
  for (let i = 0; i < Math.max(made.length, order.scoops.length); i++) if (made[i] !== order.scoops[i]) wrong++
  accuracy -= 8 * wrong
  if (wrong > 0) {
    const sameScoops = made.length === order.scoops.length && [...made].sort().join() === [...order.scoops].sort().join()
    notes.push(made.length !== order.scoops.length ? `${made.length} scoops, not ${order.scoops.length}` : sameScoops ? "scoops out of order" : `${wrong} wrong scoop${wrong === 1 ? "" : "s"}`)
  }
  for (const extra of order.extras) {
    if (bench.extras.includes(extra)) continue
    accuracy -= 6
    notes.push(`no ${extra}`)
  }
  for (const extra of bench.extras) {
    if (order.extras.includes(extra)) continue
    accuracy -= 6
    notes.push(`${extra} not asked`)
  }
  const qualities = bench.scoops.map(scoop => scoopQuality(order, scoop.curl))
  const timing = qualities.length === 0 ? 0 : Math.round((TIMING * qualities.reduce((sum, q) => sum + q, 0)) / qualities.length)
  if (bench.scoops.some(scoop => scoop.curl < order.low)) notes.push("a small scoop")
  if (bench.scoops.some(scoop => scoop.curl > order.high)) notes.push("an overfull scoop")
  return { accuracy: Math.max(0, accuracy), timing, notes }
}

// Full points within the order's par, none by the time the customer would
// have walked out.
export function speedOf(elapsed: number, par: number, patience: number): number {
  if (elapsed <= par) return SPEED
  return Math.round(SPEED * Math.max(0, 1 - (elapsed - par) / Math.max(1, patience - par)))
}

export const tipFor = (total: number) => (total >= 95 ? 500 : total >= 85 ? 300 : total >= 70 ? 200 : total >= 50 ? 100 : 0)

export function priceOf(customer: Customer): number {
  if (customer.pizza) return 800 + 100 * customer.pizza.toppings.length
  if (customer.ice) return 300 + 100 * (customer.ice.scoops.length - 1) + 50 * customer.ice.extras.length
  return 0
}

export type DaySummary = { served: number; left: number; perfect: number; average: number; tips: number; takings: number; points: number; best: Result | undefined }

export function summarize(results: readonly Result[]): DaySummary {
  const served = results.filter(result => !result.left)
  const points = results.reduce((sum, result) => sum + result.total, 0)
  return {
    served: served.length,
    left: results.length - served.length,
    perfect: served.filter(result => result.total === ACCURACY + TIMING + SPEED).length,
    average: results.length === 0 ? 0 : Math.round(points / results.length),
    tips: served.reduce((sum, result) => sum + result.tip, 0),
    takings: served.reduce((sum, result) => sum + result.paid, 0),
    points,
    best: served.reduce<Result | undefined>((best, result) => (best === undefined || result.total > best.total ? result : best), undefined),
  }
}

// ---------- The day ----------

const emptyPizza = (): PizzaBench => ({ added: [], oven: "none", baked: 0, cuts: 0 })
const emptyIce = (): IceBench => ({ scoops: [], extras: [], added: [] })

function openDay(s: State): void {
  s.phase = "ready"
  s.paused = false
  s.clock = 0
  s.nextArrival = 0
  s.arrivals = 0
  s.waiting = []
  s.selected = 0
  s.pizza = emptyPizza()
  s.ice = emptyIce()
  s.results = []
  s.money = 0
  s.points = 0
  s.note = ""
}

// Lets customers in: while there are more to come today, the time has come
// and the counter has room for them.
function arrive(s: State, rnd: () => number): boolean {
  let changed = false
  while (s.arrivals < CUSTOMERS && s.clock >= s.nextArrival && s.waiting.length < (WAITING_AT_ONCE[stageOf(s.arrivals)] ?? 1)) {
    const customer = newCustomer(s, rnd)
    s.waiting.push(customer)
    s.arrivals++
    s.nextArrival = s.clock + (GAPS[stageOf(s.arrivals)] ?? NEVER)
    if (s.waiting.length === 1) s.selected = 0
    s.note = s.waiting.length > 1 ? `${customer.name} joins the line` : `${customer.name} walks in`
    changed = true
  }
  return changed
}

// The counter emptied: the next customer is not far behind.
function cleared(s: State): void {
  if (s.waiting.length === 0) s.nextArrival = Math.min(s.nextArrival, s.clock + 1500)
  s.selected = clamp(s.selected, 0, Math.max(0, s.waiting.length - 1))
  if (s.arrivals >= CUSTOMERS && s.waiting.length === 0) closeDay(s)
}

// Read through a call, since serving or a walkout can close the day.
const isClosed = (s: State) => s.phase === "closed"

function closeDay(s: State): void {
  s.phase = "closed"
  s.best[s.game] = Math.max(s.best[s.game], s.money)
  s.note = `day ${s.day} closed`
}

function record(s: State, customer: Customer, result: Result): void {
  s.results.push(result)
  s.money += result.paid
  s.points += result.total
  s.waiting = s.waiting.filter(each => each.id !== customer.id)
  cleared(s)
}

function serve(s: State): boolean {
  const customer = s.waiting[s.selected]
  if (customer === undefined) {
    s.note = "nobody is waiting yet"
    return true
  }
  let marks: Marks
  if (customer.pizza) {
    if (!s.pizza.added.includes("dough")) {
      s.note = "nothing to serve yet: 1 is dough"
      return true
    }
    if (s.pizza.oven === "in") {
      s.note = "take it out of the oven first"
      return true
    }
    marks = scorePizza(customer.pizza, s.pizza)
  } else if (customer.ice) {
    if (s.ice.curling) {
      s.note = "lift the scoop first: space"
      return true
    }
    if (s.ice.holder === undefined && s.ice.scoops.length === 0) {
      s.note = "nothing to serve yet: 1 cone, 2 cup"
      return true
    }
    marks = scoreIce(customer.ice, s.ice)
  } else return false
  const speed = speedOf(s.clock - customer.arrived, customer.par, customer.patience)
  const total = marks.accuracy + marks.timing + speed
  const tip = tipFor(total)
  const paid = priceOf(customer) + tip
  record(s, customer, { id: customer.id, name: customer.name, accuracy: marks.accuracy, timing: marks.timing, speed, total, tip, paid, left: false, notes: marks.notes })
  s.pizza = emptyPizza()
  s.ice = emptyIce()
  if (!isClosed(s)) s.note = `${customer.name}: ${total} points, ${tip > 0 ? `tip ${dollars(tip)}` : "no tip"}`
  return true
}

// ---------- The bench ----------

function addPizza(s: State, item: PizzaItem): boolean {
  const bench = s.pizza
  if (bench.oven !== "none") {
    s.note = "it is baked: serve it, or x bins it"
    return true
  }
  if (item === "dough") {
    s.note = bench.added.includes("dough") ? "the dough is down" : "dough stretched"
    if (!bench.added.includes("dough")) bench.added.push("dough")
    return true
  }
  if (!bench.added.includes("dough")) {
    s.note = "dough first: 1"
    return true
  }
  if ((item === "sauce" || item === "cheese") && bench.added.includes(item)) {
    s.note = item === "sauce" ? "it is sauced" : "the cheese is on"
    return true
  }
  if (bench.added.length >= 19) {
    s.note = "no room for more"
    return true
  }
  bench.added.push(item)
  s.note = item === "sauce" || item === "cheese" ? `${item} on` : `${item} ${countOf(bench, item)}`
  return true
}

function addIce(s: State, item: IceItem): boolean {
  const bench = s.ice
  if (bench.curling) {
    // The flavour's own key lifts its scoop, as space does.
    if (item === bench.curling.flavour) return lift(s)
    s.note = "lift this scoop first: space"
    return true
  }
  if (item === "cone" || item === "cup") {
    if (bench.holder === item) s.note = `it is in a ${item}`
    else if (bench.holder !== undefined && bench.added.length > 1) s.note = `already in a ${bench.holder}`
    else {
      if (bench.holder === undefined) bench.added.push("holder")
      bench.holder = item
      s.note = `a ${item}`
    }
    return true
  }
  if (bench.holder === undefined) {
    s.note = "a cone or a cup first: 1 or 2"
    return true
  }
  if (FLAVOURS.includes(item as Flavour)) {
    if (bench.scoops.length >= 4) {
      s.note = "four scoops is the most it holds"
      return true
    }
    bench.curling = { flavour: item as Flavour, ms: 0 }
    s.note = `curling ${item}: space lifts it`
    return true
  }
  const extra = item as Extra
  if (bench.extras.includes(extra)) {
    s.note = `the ${extra} is on`
    return true
  }
  bench.extras.push(extra)
  bench.added.push("extra")
  s.note = `${extra} on`
  return true
}

function lift(s: State): boolean {
  const order = s.waiting[s.selected]?.ice
  const curling = s.ice.curling
  if (curling === undefined) return false
  const fill = order?.fill ?? 1200
  const curl = Math.round((curling.ms / fill) * 100) / 100
  s.ice.scoops.push({ flavour: curling.flavour, curl })
  s.ice.added.push("scoop")
  s.ice.curling = undefined
  const quality = order ? scoopQuality(order, curl) : 1
  s.note = quality >= 1 ? `a round ${curling.flavour} scoop` : order && curl < order.low ? "a small scoop" : "an overfull scoop"
  return true
}

function undo(s: State): boolean {
  if (s.game === "pizza") {
    const bench = s.pizza
    if (bench.oven !== "none") {
      s.note = "it is baked: x bins it"
      return true
    }
    const last = bench.added.pop()
    s.note = last === undefined ? "the bench is empty" : `took off the ${last}`
    return true
  }
  const bench = s.ice
  if (bench.curling) {
    s.note = "dropped the scoop back"
    bench.curling = undefined
    return true
  }
  const last = bench.added.pop()
  if (last === "extra") s.note = `took off the ${bench.extras.pop() ?? "topping"}`
  else if (last === "scoop") s.note = `took off the ${bench.scoops.pop()?.flavour ?? "scoop"}`
  else if (last === "holder") {
    s.note = `put back the ${bench.holder ?? "cone"}`
    bench.holder = undefined
  } else s.note = "the bench is empty"
  return true
}

function bin(s: State): boolean {
  s.pizza = emptyPizza()
  s.ice = emptyIce()
  s.note = "binned it; start again"
  return true
}

function oven(s: State): boolean {
  const bench = s.pizza
  if (bench.oven === "in") {
    bench.oven = "out"
    const order = s.waiting[s.selected]?.pizza
    s.note = order ? `out after ${(bench.baked / 1000).toFixed(1)}s: ${bakeOf(order, bench.baked).word}` : `out after ${(bench.baked / 1000).toFixed(1)}s`
    return true
  }
  if (bench.oven === "out") {
    s.note = "it is baked: c cuts it, return serves it"
    return true
  }
  if (!bench.added.includes("dough")) {
    s.note = "nothing to bake yet: 1 is dough"
    return true
  }
  bench.oven = "in"
  bench.baked = 0
  s.note = "in the oven: space takes it out"
  return true
}

function cut(s: State): boolean {
  const bench = s.pizza
  if (bench.oven !== "out") {
    s.note = bench.oven === "in" ? "it is still in the oven" : "bake it first: space"
    return true
  }
  bench.cuts = bench.cuts >= 6 ? 1 : bench.cuts + 1
  s.note = `${bench.cuts * 2} slices`
  return true
}

function select(s: State, step: number): boolean {
  if (s.waiting.length < 2) return false
  s.selected = (s.selected + step + s.waiting.length) % s.waiting.length
  s.note = `making ${s.waiting[s.selected]?.name ?? ""}'s order`
  return true
}

// ---------- The clock ----------

function tick(s: State, surface: Surface): boolean {
  if (!surface.isWindowFocused || s.paused || s.phase !== "open") return false
  s.clock += TICK
  const rnd = random(s)
  if (s.pizza.oven === "in") {
    s.pizza.baked += TICK
    // Left in long past burnt, it comes out by itself, charred.
    const order = s.waiting[s.selected]?.pizza
    if (s.pizza.baked >= (order ? order.bake + order.band : 6000) + 2 * SPOIL_MS) {
      s.pizza.oven = "out"
      s.note = "smoke! it came out charred"
    }
  }
  const curling = s.ice.curling
  if (curling) {
    curling.ms += TICK
    const fill = s.waiting[s.selected]?.ice?.fill ?? 1200
    if (curling.ms >= fill * 1.5) lift(s)
  }
  for (const customer of [...s.waiting]) {
    if (s.clock - customer.arrived < customer.patience) continue
    record(s, customer, { id: customer.id, name: customer.name, accuracy: 0, timing: 0, speed: 0, total: 0, tip: 0, paid: 0, left: true, notes: ["walked out"] })
    if (!isClosed(s)) s.note = `${customer.name} gave up and left`
  }
  if (!isClosed(s)) arrive(s, rnd)
  return true
}

// How often the game ticks, or 0 when nothing in it moves by itself.
function cadence(s: State, surface: Surface): number {
  if (!surface.isWindowFocused || s.paused || s.phase !== "open" || s.w < MIN_COLUMNS || s.h < MIN_ROWS) return 0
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
  if (ms > 0) clocks.set(surface, { ms, stop: surface.every(ms, () => act(surface, st => tick(st, surface))) })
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

// ---------- Input ----------

const LEFT_KEYS = new Set(["left", "up", "["])
const RIGHT_KEYS = new Set(["right", "down", "]", "tab"])
const SPACE_KEYS = new Set([" ", "space"])

function openShop(s: State): boolean {
  s.phase = "open"
  s.nextArrival = 0
  arrive(s, random(s))
  return true
}

// The item a number key names: 1 to 9, then 0 for the tenth.
function itemKey(key: string): number {
  if (!/^[0-9]$/.test(key)) return -1
  return key === "0" ? 9 : Number(key) - 1
}

function onKey(s: State, e: ClientKeyEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) return false
  const key = e.key.toLowerCase()
  if (key === "r") {
    openDay(s)
    s.note = "the day starts over: any key opens"
    return true
  }
  if (s.phase === "ready") return openShop(s)
  if (s.phase === "closed") {
    if (key !== "return" && !SPACE_KEYS.has(key)) return false
    s.day++
    openDay(s)
    return openShop(s)
  }
  if (key === "p") {
    s.paused = !s.paused
    s.note = s.paused ? "paused: p goes on" : "open again"
    return true
  }
  if (s.paused) return false
  if (LEFT_KEYS.has(key)) return select(s, -1)
  if (RIGHT_KEYS.has(key)) return select(s, 1)
  if (key === "backspace" || key === "delete" || key === "u") return undo(s)
  if (key === "x") return bin(s)
  const index = itemKey(key)
  if (s.game === "pizza") {
    if (index >= 0) {
      const item = PIZZA_ITEMS[index]
      return item === undefined ? false : addPizza(s, item)
    }
    if (SPACE_KEYS.has(key) || key === "b") return oven(s)
    if (key === "c") return cut(s)
    if (key === "return") return serve(s)
    return false
  }
  if (index >= 0) {
    const item = ICE_ITEMS[index]
    return item === undefined ? false : addIce(s, item)
  }
  if (SPACE_KEYS.has(key)) return s.ice.curling ? lift(s) : false
  if (key === "return") return s.ice.curling ? lift(s) : serve(s)
  return false
}

function onPointer(s: State, e: ClientPointerEvent): boolean {
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS || e.type !== "down") return false
  if (s.phase === "ready") return openShop(s)
  if (s.phase === "closed") {
    s.day++
    openDay(s)
    return openShop(s)
  }
  if (s.paused) return false
  const place = layoutOf(s)
  // A ticket picks whose order is on the bench.
  if (e.x < place.benchX) {
    const at = ticketsAt(s, place).findIndex(ticket => e.y >= ticket.top && e.y < ticket.top + ticket.rows)
    if (at < 0 || at === s.selected) return false
    s.selected = at
    s.note = `making ${s.waiting[at]?.name ?? ""}'s order`
    return true
  }
  // An ingredient in the list on the right.
  if (e.x >= place.paletteX) {
    const index = e.y - PALETTE_TOP
    if (s.game === "pizza") {
      const item = PIZZA_ITEMS[index]
      return item === undefined ? false : addPizza(s, item)
    }
    const item = ICE_ITEMS[index]
    return item === undefined ? false : addIce(s, item)
  }
  // The buttons under the bench.
  if (e.y === s.h - 3) {
    const button = buttonsOf(s, place).find(each => e.x >= each.x && e.x < each.x + each.text.length)
    return button === undefined ? false : button.press(s)
  }
  // The bench itself does the next thing that needs doing.
  if (s.game === "pizza") return s.pizza.oven === "in" ? oven(s) : s.pizza.oven === "out" ? cut(s) : false
  return s.ice.curling ? lift(s) : false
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

function fill(c: Canvas, x: number, y: number, w: number, h: number, bg: string): void {
  for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) put(c, col, row, " ", "", bg)
}

// A grid of pixels two to a cell, drawn into the canvas at (left, top).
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

function disc(p: Pixels, cx: number, cy: number, r: number, color: string): void {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r) plot(p, x, y, color)
    }
  }
}

function blit(c: Canvas, p: Pixels, left: number, top: number): void {
  for (let row = 0; row * 2 < p.h; row++) {
    for (let x = 0; x < p.w; x++) {
      const upper = p.color[row * 2 * p.w + x] ?? ""
      const lower = p.color[(row * 2 + 1) * p.w + x] ?? upper
      if (upper === lower) put(c, left + x, top + row, " ", "", upper)
      else put(c, left + x, top + row, "▀", upper, lower)
    }
  }
}

// ---------- The desktop's cells ----------

// The desktop app paints a Text span's background only behind the font's
// glyphs, so rows of spans show thin seams, and a "▀" does not split a line
// in half. There a row is a row of Boxes, whose backgrounds fill exactly: a
// Box for each run of one background, its glyphs in a Text inside, and a row
// of two-pixel cells two half-height rows of Boxes. The terminal keeps its
// Text rows (render below). Copied from hooks/play/puzzles.ts.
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

// ---------- The backdrop's palette ----------

// From src/themes/shops.ts: the wall, the niche, the counter, the tickets'
// paper and the oven, each in its light and dark look. The food keeps its
// own colours either way, as in the backdrop.
type Look = {
  ground: string
  panel: string
  bench: string
  paper: string
  paperInk: string
  ink: string
  strong: string
  faint: string
  accent: string
  onAccent: string
  good: string
  warn: string
  bad: string
  wood: string
  steel: string
}

const PIZZA_LIGHT: Look = { ground: "#f6eee3", panel: "#efe2d0", bench: "#f2eae0", paper: "#fffaf2", paperInk: "#5e5248", ink: "#7a6b5e", strong: "#3e352d", faint: "#d8c8b2", accent: "#d9573f", onAccent: "#fffaf2", good: "#5e9a4c", warn: "#d9962f", bad: "#c4492f", wood: "#dcaa6e", steel: "#a7aeb4" }
const PIZZA_DARK: Look = { ground: "#1f1b1e", panel: "#29222a", bench: "#3c3438", paper: "#e6ddcc", paperInk: "#4b4037", ink: "#b9ab9c", strong: "#f1e8da", faint: "#4f454c", accent: "#e8735a", onAccent: "#1f1b1e", good: "#7fb069", warn: "#e2a640", bad: "#e06a4f", wood: "#a8743f", steel: "#5b636b" }
const ICE_LIGHT: Look = { ground: "#fdf2f1", panel: "#f8e6e4", bench: "#e3f1ee", paper: "#fffaf3", paperInk: "#7a5361", ink: "#8a6672", strong: "#4a2f3a", faint: "#ecd3d9", accent: "#f08ba3", onAccent: "#ffffff", good: "#4f9a6c", warn: "#d9962f", bad: "#d9455f", wood: "#c9a27a", steel: "#c9ced3" }
const ICE_DARK: Look = { ground: "#1e1b24", panel: "#26222e", bench: "#2d3b3d", paper: "#2b2732", paperInk: "#eadfe6", ink: "#bfaab6", strong: "#f4e8ee", faint: "#463d4b", accent: "#e07a95", onAccent: "#1e1b24", good: "#7fc29a", warn: "#e2a640", bad: "#f07088", wood: "#5c4332", steel: "#56606a" }

const lookOf = (game: GameId, dark: boolean): Look => (game === "pizza" ? (dark ? PIZZA_DARK : PIZZA_LIGHT) : dark ? ICE_DARK : ICE_LIGHT)

const ITEM_COLORS: Readonly<Record<string, string>> = {
  dough: "#f2dfb6",
  sauce: "#cf4b35",
  cheese: "#f6dc7c",
  pepperoni: "#a3311f",
  mushroom: "#d9c4a6",
  pepper: "#4d9a3f",
  olive: "#2f2a2b",
  onion: "#c9a3d6",
  basil: "#2f7d33",
  cone: "#e2a85c",
  cup: "#f08ba3",
  vanilla: "#f6e4b0",
  chocolate: "#7c4b30",
  strawberry: "#f3a3b6",
  mint: "#b9e6cb",
  mango: "#f6b552",
  sprinkles: "#5bb0e6",
  cherry: "#d9283f",
}
// The ice cream's chocolate sauce, kept apart from the pizza's tomato.
const ICE_SAUCE = "#5a301b"
const colorOf = (game: GameId, item: string) => (game === "icecream" && item === "sauce" ? ICE_SAUCE : ITEM_COLORS[item] ?? "#999999")
const GUEST_COLORS = ["#3f9d97", "#e8735a", "#6aa7d8", "#9b7bd1", "#e2a640", "#7fb59b"]

// ---------- Layout ----------

const PALETTE_TOP = 2
type Place = { ticketW: number; benchX: number; benchW: number; paletteX: number; paletteW: number }

function layoutOf(s: State): Place {
  const ticketW = s.w >= 90 ? 26 : 20
  const paletteW = s.w >= 90 ? 24 : 19
  return { ticketW, benchX: ticketW, benchW: s.w - ticketW - paletteW, paletteX: s.w - paletteW, paletteW }
}

// What a ticket says, line by line, under the customer's name.
function ticketLines(customer: Customer): string[] {
  if (customer.pizza) {
    const order = customer.pizza
    return [...order.toppings.map(([kind, count]) => (count === 0 ? `${kind}, some` : `${kind} ×${count}`)), `bake ${order.bake / 1000}s · ${order.slices} slices`]
  }
  if (customer.ice) {
    const order = customer.ice
    return [`in a ${order.holder}`, ...order.scoops.map((flavour, k) => `${k + 1} ${flavour}`), ...(order.extras.length ? [`+ ${order.extras.join(", ")}`] : [])]
  }
  return []
}

type Ticket = { customer: Customer; top: number; rows: number; lines: string[] }

// The tickets that fit down the left column, in the order the customers came.
function ticketsAt(s: State, place: Place): Ticket[] {
  const out: Ticket[] = []
  let top = 2
  for (const customer of s.waiting) {
    const lines = ticketLines(customer).map(line => line.slice(0, place.ticketW - 3))
    const rows = lines.length + 2
    if (top + rows > s.h - 1) break
    out.push({ customer, top, rows, lines })
    top += rows + 1
  }
  return out
}

type Button = { x: number; text: string; press: (s: State) => boolean }

function buttonsOf(s: State, place: Place): Button[] {
  const list: [string, (st: State) => boolean][] =
    s.game === "pizza"
      ? [[s.pizza.oven === "in" ? " take out " : " bake ", oven], [" cut ", cut], [" serve ", serve], [" bin ", bin]]
      : [[" lift ", lift], [" serve ", serve], [" undo ", undo], [" bin ", bin]]
  const out: Button[] = []
  let x = place.benchX + 1
  for (const [text, press] of list) {
    if (x + text.length > place.benchX + place.benchW) break
    out.push({ x, text, press })
    x += text.length + 1
  }
  return out
}

// ---------- Drawing ----------

const NAMES_OF: Record<GameId, string> = { pizza: " Pizza counter ", icecream: " Ice cream parlour " }
// The keys, longest first; the first that fits is drawn.
const HINTS: Record<GameId, readonly string[]> = {
  pizza: ["1-9 add · ⌫ undo · space bake/take out · c cut · ⏎ serve · x bin · ←→ ticket · p · r", "1-9 add · space oven · c cut · ⏎ serve · x bin · ←→", "1-9 · space · c · ⏎"],
  icecream: ["1 cone 2 cup · 3-7 scoop, space lifts · 8 9 0 toppings · ⏎ serve · ⌫ undo · x bin · ←→ · p · r", "1 2 holder · 3-7 scoop · space lift · 8 9 0 · ⏎ serve", "1-0 · space · ⏎"],
}

function topRow(c: Canvas, s: State, look: Look): void {
  const name = NAMES_OF[s.game]
  write(c, 0, 0, name, look.onAccent, look.accent, true)
  const served = s.results.length
  const said = [
    `day ${s.day} · customer ${Math.min(CUSTOMERS, served + 1)} of ${CUSTOMERS} · ${dollars(s.money)} · ${s.points} points`,
    `day ${s.day} · ${served}/${CUSTOMERS} · ${dollars(s.money)}`,
    `${dollars(s.money)}`,
  ].find(text => name.length + text.length + 2 <= s.w)
  if (said !== undefined) write(c, s.w - said.length - 1, 0, said, look.strong, look.panel, true)
}

function drawTickets(c: Canvas, s: State, look: Look, place: Place): void {
  fill(c, 0, 1, place.ticketW, s.h - 2, look.panel)
  write(c, 1, 1, s.waiting.length === 0 ? "no orders" : s.waiting.length === 1 ? "the order" : `${s.waiting.length} orders`, look.ink, look.panel, true)
  const tickets = ticketsAt(s, place)
  tickets.forEach((ticket, index) => {
    const isOn = index === s.selected
    const width = place.ticketW - 2
    fill(c, 1, ticket.top, width, ticket.rows, look.paper)
    // The one being made has an accent edge.
    for (let row = 0; row < ticket.rows; row++) put(c, 0, ticket.top + row, isOn ? "▌" : " ", look.accent, look.panel)
    const guest = GUEST_COLORS[ticket.customer.look] ?? look.accent
    put(c, 2, ticket.top, "●", guest, look.paper)
    write(c, 4, ticket.top, ticket.customer.name, look.paperInk, look.paper, isOn)
    // Patience, as a bar that empties and reddens.
    const left = clamp(1 - (s.clock - ticket.customer.arrived) / ticket.customer.patience, 0, 1)
    const barW = Math.max(3, Math.min(8, width - ticket.customer.name.length - 6))
    const filled = Math.round(left * barW)
    const color = left > 0.5 ? look.good : left > 0.25 ? look.warn : look.bad
    for (let k = 0; k < barW; k++) put(c, width - barW + k, ticket.top, k < filled ? "■" : "·", k < filled ? color : look.faint, look.paper)
    ticket.lines.forEach((line, k) => write(c, 2, ticket.top + 1 + k, line, look.paperInk, look.paper))
  })
  const hidden = s.waiting.length - tickets.length
  if (hidden > 0) write(c, 1, s.h - 2, `+${hidden} more waiting`, look.ink, look.panel)
}

function drawPalette(c: Canvas, s: State, look: Look, place: Place): void {
  const x = place.paletteX
  fill(c, x, 1, place.paletteW, s.h - 2, look.panel)
  write(c, x + 1, 1, s.game === "pizza" ? "ingredients" : "the counter", look.ink, look.panel, true)
  const items: readonly string[] = s.game === "pizza" ? PIZZA_ITEMS : ICE_ITEMS
  items.forEach((item, k) => {
    const y = PALETTE_TOP + k
    if (y >= s.h - 1) return
    const key = k === 9 ? "0" : String(k + 1)
    write(c, x + 1, y, key, look.strong, look.panel, true)
    put(c, x + 3, y, " ", "", colorOf(s.game, item))
    put(c, x + 4, y, " ", "", colorOf(s.game, item))
    write(c, x + 6, y, item.slice(0, place.paletteW - 9), look.ink, look.panel)
    const count = s.game === "pizza" ? countOf(s.pizza, item as PizzaItem) : item === "cone" || item === "cup" ? (s.ice.holder === item ? 1 : 0) : FLAVOURS.includes(item as Flavour) ? s.ice.scoops.filter(scoop => scoop.flavour === item).length : s.ice.extras.includes(item as Extra) ? 1 : 0
    if (count > 0) {
      const said = count === 1 && (s.game === "icecream" || item === "dough" || item === "sauce" || item === "cheese") ? "✓" : `×${count}`
      write(c, x + place.paletteW - said.length - 1, y, said, look.good, look.panel, true)
    }
  })
  // The last order's marks, under the list.
  const last = s.results[s.results.length - 1]
  const top = PALETTE_TOP + items.length + 1
  if (last === undefined || top + 3 >= s.h - 1) return
  const lines: [string, string, boolean][] = [
    [last.left ? `${last.name} walked out` : `${last.name}: ${last.total} points`, last.left ? look.bad : look.strong, true],
    [last.left ? "no sale" : `accuracy ${last.accuracy}/${ACCURACY}`, look.ink, false],
    [last.left ? "" : `timing ${last.timing}/${TIMING}`, look.ink, false],
    [last.left ? "" : `speed ${last.speed}/${SPEED}`, look.ink, false],
    [last.left ? "" : `+${dollars(last.paid)}${last.tip > 0 ? `, tip ${dollars(last.tip)}` : ""}`, look.good, false],
    ...last.notes.slice(0, 3).map((note): [string, string, boolean] => [note, look.bad, false]),
  ]
  lines.forEach(([text, color, bold], k) => {
    if (top + k < s.h - 1) write(c, x + 1, top + k, text.slice(0, place.paletteW - 2), color, look.panel, bold)
  })
}

// Where the n-th topping goes: a sunflower of spots within the cheese.
function spot(index: number, r: number): [number, number] {
  const reach = 0.7 * r * Math.sqrt((index + 0.5) / 16)
  const angle = index * 2.39996 + 0.5
  return [Math.cos(angle) * reach, Math.sin(angle) * reach]
}

const CRUST: Record<BakeWord | "dough", string> = { dough: "#f2dfb6", raw: "#f2dfb6", "under-done": "#ead09a", golden: "#dca25a", "over-done": "#b8743a", burnt: "#4f3324" }
const MELT: Record<BakeWord, string> = { raw: "#f6e7a8", "under-done": "#f6df8a", golden: "#f2c45f", "over-done": "#d9963f", burnt: "#5e4029" }

function drawPizza(c: Canvas, s: State, look: Look, place: Place): void {
  const rows = s.h - 6
  const p = pixels(place.benchW, rows * 2, look.bench)
  const cx = place.benchW / 2
  const cy = rows
  const bench = s.pizza
  // In the oven it sits a little smaller, so the oven's walls fit round it.
  const r = Math.max(4, Math.min(place.benchW / 2 - 3, rows - 2) - (bench.oven === "in" ? 3 : 0))
  const order = s.waiting[s.selected]?.pizza
  const word: BakeWord | "dough" = bench.oven === "none" ? "dough" : order ? bakeOf(order, bench.baked).word : "golden"
  if (bench.oven === "in") {
    // The oven: a steel box round the pizza with a glow along its floor.
    for (let y = Math.floor(cy - r - 2); y <= Math.ceil(cy + r + 2); y++) {
      for (let x = Math.floor(cx - r - 3); x <= Math.ceil(cx + r + 3); x++) {
        const edge = y === Math.floor(cy - r - 2) || y === Math.ceil(cy + r + 2) || x === Math.floor(cx - r - 3) || x === Math.ceil(cx + r + 3)
        plot(p, x, y, edge ? look.steel : y > cy + r * 0.6 ? "#7a3418" : "#2a1f1c")
      }
    }
  } else disc(p, cx, cy, r + 1.5, look.wood)
  if (bench.added.includes("dough")) {
    disc(p, cx, cy, r, CRUST[word])
    if (bench.added.includes("sauce")) disc(p, cx, cy, r * 0.84, "#cf4b35")
    if (bench.added.includes("cheese")) {
      if (word === "dough") {
        // Grated cheese, unmelted: pale flecks over the sauce.
        for (let y = Math.floor(cy - r); y <= cy + r; y++) {
          for (let x = Math.floor(cx - r); x <= cx + r; x++) {
            if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > (r * 0.8) ** 2) continue
            if (fleck(x, y) % 7 < 4) plot(p, x, y, "#f8e7a4")
          }
        }
      } else {
        disc(p, cx, cy, r * 0.8, MELT[word])
        for (const [dx, dy] of [[-0.4, -0.2], [0.3, 0.35], [0.45, -0.3], [-0.2, 0.45]] as const) plot(p, cx + dx * r, cy + dy * r, word === "burnt" ? "#2a1a12" : "#d38b3c")
      }
    }
    let index = 0
    for (const item of bench.added) {
      if (!TOPPINGS.includes(item as Topping)) continue
      const [dx, dy] = spot(index++, r)
      piece(p, item as Topping, cx + dx, cy + dy, word === "burnt")
    }
    // The cuts, evenly spread for however many there are.
    for (let k = 0; k < bench.cuts; k++) {
      const angle = (k * Math.PI) / bench.cuts + Math.PI / 8
      for (let t = -r; t <= r; t += 0.5) plot(p, cx + Math.cos(angle) * t, cy + Math.sin(angle) * t, "#7a4622")
    }
  }
  blit(c, p, place.benchX, 1)
  if (!bench.added.includes("dough")) centered(c, place, 1 + Math.floor(rows / 2), "press 1 for dough", look.ink, look.wood)
}

// A scatter that looks random and is the same every frame.
function fleck(x: number, y: number): number {
  const h = Math.imul(x + 101, 374761393) ^ Math.imul(y + 37, 668265263)
  return (Math.imul(h ^ (h >>> 13), 1274126177) >>> 0) % 1000
}

function piece(p: Pixels, kind: Topping, x: number, y: number, isBurnt: boolean): void {
  const color = isBurnt ? "#2a1a12" : colorOf("pizza", kind)
  if (kind === "pepperoni") {
    disc(p, x, y, 1.6, color)
    return
  }
  if (kind === "olive") {
    for (const [dx, dy] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] as const) plot(p, x + dx, y + dy, color)
    return
  }
  if (kind === "mushroom") {
    for (const [dx, dy] of [[-1, 0], [0, 0], [1, 0], [0, 1], [0, -1]] as const) plot(p, x + dx, y + dy, dx === 0 && dy === 1 ? "#b89b7a" : color)
    return
  }
  if (kind === "basil") {
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, -1]] as const) plot(p, x + dx, y + dy, color)
    return
  }
  // Pepper rings and onion: a little arc.
  for (const [dx, dy] of [[-1, 0], [0, -1], [1, 0]] as const) plot(p, x + dx, y + dy, color)
}

function drawIce(c: Canvas, s: State, look: Look, place: Place): void {
  const rows = s.h - 6
  const p = pixels(place.benchW, rows * 2, look.bench)
  const bench = s.ice
  // The scoops as big as the tallest stack this order needs allows: the
  // holder, each scoop, and a cherry on top.
  const most = Math.max(1, bench.scoops.length + (bench.curling ? 1 : 0), s.waiting[s.selected]?.ice?.scoops.length ?? 1)
  const r = clamp(Math.floor(Math.min(place.benchW / 7, (rows * 2 - 2) / (2.6 + 1.45 * (most - 1) + 2.6))), 3, 14)
  const cx = place.benchW / 2 - r
  const floor = rows * 2 - 1
  // The stand, then the holder on it.
  for (let x = Math.floor(cx - r); x <= cx + r; x++) plot(p, x, floor, look.wood)
  const holderH = bench.holder === "cup" ? Math.round(r * 1.8) : Math.round(r * 2.6)
  const rim = floor - 1 - holderH
  if (bench.holder === "cone") {
    for (let y = rim; y < floor; y++) {
      const half = r * (1 - (y - rim) / holderH)
      for (let x = Math.floor(cx - half); x <= cx + half; x++) plot(p, x, y, (Math.floor(x) + y) % 3 === 0 ? "#c4853d" : "#e2a85c")
    }
  } else if (bench.holder === "cup") {
    for (let y = rim; y < floor; y++) {
      const half = r * 1.1 - (r * 0.3 * (y - rim)) / holderH
      for (let x = Math.floor(cx - half); x <= cx + half; x++) plot(p, x, y, Math.floor(x - cx) % 3 === 0 ? "#f08ba3" : "#fff6f0")
    }
  }
  const middleOf = (k: number) => rim - r * 0.5 - k * r * 1.45
  bench.scoops.forEach((scoop, k) => disc(p, cx, middleOf(k), r, colorOf("icecream", scoop.flavour)))
  const top = bench.scoops.length - 1
  if (top >= 0) {
    const ty = middleOf(top)
    if (bench.extras.includes("sauce")) {
      for (let x = Math.floor(cx - r + 1); x <= cx + r - 1; x++) plot(p, x, ty - r * 0.55 + Math.abs(Math.sin(x)) * 1.5, ICE_SAUCE)
      plot(p, cx - r * 0.6, ty, ICE_SAUCE)
      plot(p, cx + r * 0.5, ty + 1, ICE_SAUCE)
    }
    if (bench.extras.includes("sprinkles")) {
      const colors = ["#e85d75", "#5bb0e6", "#f5c542", "#7ac06d", "#b38be0"]
      for (let k = 0; k < 7; k++) plot(p, cx + Math.cos(0.4 + k * 0.4) * r * 0.65, ty - Math.sin(0.4 + k * 0.4) * r * 0.6, colors[k % colors.length] ?? "#ffffff")
    }
    if (bench.extras.includes("cherry")) {
      disc(p, cx, ty - r - 1, Math.max(1.2, r / 3), "#d9283f")
      plot(p, cx + 1, ty - r - 1 - Math.max(2, r / 2.5), "#5b7d2f")
    }
  } else if (bench.holder !== undefined) {
    // Toppings with no scoop under them sit on the rim.
    bench.extras.forEach((extra, k) => plot(p, cx - 2 + k * 2, rim - 1, colorOf("icecream", extra)))
  }
  // The scoop curling beside the stack, growing with the curl, its handle
  // up and to the right.
  const curling = bench.curling
  if (curling) {
    const fillMs = s.waiting[s.selected]?.ice?.fill ?? 1200
    const curl = curling.ms / fillMs
    const x = cx + r * 3.2
    const y = Math.max(r * 1.5, middleOf(bench.scoops.length))
    disc(p, x, y, Math.max(1, r * clamp(curl, 0.15, 1.4)), colorOf("icecream", curling.flavour))
    for (let k = 0; k < r * 1.5; k++) plot(p, x + r * 0.6 + k * 0.7, y + r * 0.6 + k * 0.5, look.steel)
  }
  blit(c, p, place.benchX, 1)
  if (bench.holder === undefined && bench.scoops.length === 0) centered(c, place, 1 + Math.floor(rows / 2), "1 cone or 2 cup", look.ink, look.bench)
}

function centered(c: Canvas, place: Place, y: number, text: string, color: string, bg: string): void {
  const line = ` ${text} `.slice(0, place.benchW)
  write(c, place.benchX + Math.max(0, Math.floor((place.benchW - line.length) / 2)), y, line, color, bg, true)
}

// The gauge under the bench: the oven's timer for a pizza, the curl for a
// scoop, its golden band marked, and where it stands now.
function drawGauge(c: Canvas, s: State, look: Look, place: Place): void {
  const y = s.h - 4
  fill(c, place.benchX, y, place.benchW, 3, look.panel)
  const label = s.game === "pizza" ? "oven" : "curl"
  write(c, place.benchX + 1, y, label, look.ink, look.panel, true)
  const x0 = place.benchX + label.length + 2
  const width = Math.max(4, place.benchW - label.length - 9)
  let low = 0
  let high = 0
  let span = 1
  let now: number | undefined
  let reading = ""
  if (s.game === "pizza") {
    const order = s.waiting[s.selected]?.pizza
    const bake = order?.bake ?? 5000
    const band = order?.band ?? 1000
    low = bake - band
    high = bake + band
    span = high + SPOIL_MS + 1000
    if (s.pizza.oven !== "none") {
      now = s.pizza.baked
      reading = `${(s.pizza.baked / 1000).toFixed(1)}s`
    } else reading = `${bake / 1000}s`
  } else {
    const order = s.waiting[s.selected]?.ice
    low = order?.low ?? 0.7
    high = order?.high ?? 0.9
    span = 1.5
    const fillMs = order?.fill ?? 1200
    if (s.ice.curling) now = s.ice.curling.ms / fillMs
    else if (s.ice.scoops.length > 0) now = s.ice.scoops[s.ice.scoops.length - 1]?.curl
    reading = now === undefined ? "" : `${Math.round(now * 100)}%`
  }
  for (let k = 0; k < width; k++) {
    const from = (k * span) / width
    const to = ((k + 1) * span) / width
    const color = to <= low ? look.faint : from >= high + (s.game === "pizza" ? SPOIL_MS : 0.4) ? look.bad : from >= high ? look.warn : look.good
    const isNow = now !== undefined && now >= from && (now < to || (k === width - 1 && now >= to))
    put(c, x0 + k, y, isNow ? "◆" : " ", look.strong, color, true)
  }
  write(c, x0 + width + 1, y, reading, look.strong, look.panel, true)
  for (const button of buttonsOf(s, place)) write(c, button.x, y + 1, button.text, look.onAccent, look.accent, true)
  write(c, place.benchX + 1, y + 2, s.note.slice(0, place.benchW - 2), look.strong, look.panel)
}

function drawSummary(c: Canvas, s: State, look: Look, place: Place): void {
  const day = summarize(s.results)
  const lines: [string, string, boolean][] = [
    [`Day ${s.day} closed`, look.strong, true],
    ["", look.ink, false],
    [`served ${day.served} of ${CUSTOMERS}${day.left > 0 ? `, ${day.left} walked out` : ""}`, look.ink, false],
    [`perfect orders ${day.perfect}`, look.ink, false],
    [`average score ${day.average}`, look.ink, false],
    [`tips ${dollars(day.tips)}`, look.ink, false],
    [`takings ${dollars(day.takings)}`, look.strong, true],
    [`best day ${dollars(s.best[s.game])}`, look.good, false],
    ...(day.best ? [[`best order: ${day.best.name}, ${day.best.total}`, look.ink, false] as [string, string, boolean]] : []),
    ["", look.ink, false],
    ["return opens the next day", look.accent, true],
  ]
  const width = Math.min(place.benchW - 2, Math.max(...lines.map(([text]) => text.length)) + 4)
  const left = place.benchX + Math.floor((place.benchW - width) / 2)
  const top = 1 + Math.max(0, Math.floor((s.h - 6 - lines.length - 2) / 2))
  fill(c, left, top, width, lines.length + 2, look.paper)
  lines.forEach(([text, color, bold], k) => write(c, left + 2, top + 1 + k, text.slice(0, width - 3), color === look.ink ? look.paperInk : color, look.paper, bold))
}

function draw(surface: Surface, s: State, dark: boolean): RenderElement {
  const look = lookOf(s.game, dark)
  const c = canvas(s.w, s.h, look.ground)
  if (s.w < MIN_COLUMNS || s.h < MIN_ROWS) {
    smallNote("Make the pane a little bigger to play.", s.w, s.h).forEach((line, y) => write(c, 0, y, line, look.ink))
    return render(surface, c, look.ground)
  }
  const place = layoutOf(s)
  for (let x = 0; x < s.w; x++) {
    put(c, x, 0, " ", "", look.panel)
    put(c, x, s.h - 1, " ", "", look.panel)
  }
  topRow(c, s, look)
  drawTickets(c, s, look, place)
  drawPalette(c, s, look, place)
  if (s.game === "pizza") drawPizza(c, s, look, place)
  else drawIce(c, s, look, place)
  drawGauge(c, s, look, place)
  if (s.phase === "ready") centered(c, place, Math.floor(s.h / 2) - 2, `Day ${s.day}: any key opens the shop`, look.onAccent, look.accent)
  if (s.phase === "closed") drawSummary(c, s, look, place)
  if (s.paused) centered(c, place, Math.floor(s.h / 2) - 2, "paused: p goes on", look.onAccent, look.accent)
  const hints = HINTS[s.game]
  write(c, 0, s.h - 1, (hints.find(hint => hint.length <= s.w) ?? hints[hints.length - 1] ?? "").slice(0, s.w), look.ink, look.panel)
  return render(surface, c, look.ground)
}

// ---------- The module ----------

type Asked = { game: GameId; ask: number; seed: number | undefined; dark: boolean }

function propsOf(props: JsonValue): Asked {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { game?: unknown; ask?: unknown; seed?: unknown; dark?: unknown }) : {}
  const game = GAMES.find(each => each === p.game) ?? "pizza"
  // With no word on the window's look, the dark one.
  return { game, ask: typeof p.ask === "number" ? p.ask : 0, seed: typeof p.seed === "number" ? p.seed : undefined, dark: typeof p.dark === "boolean" ? p.dark : true }
}

function regionOf(props: JsonValue, surface: Surface): [number, number] {
  const size = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as { size?: unknown }).size : undefined
  const asked = Array.isArray(size) ? size : []
  const w = surface.columns > 0 ? surface.columns : Number(asked[0] ?? 0) || 80
  const h = surface.rows > 0 ? surface.rows : Number(asked[1] ?? 0) || 24
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

function newState(asked: Asked, w: number, h: number): State {
  const s: State = {
    game: asked.game,
    ask: asked.ask,
    seed: asked.seed ?? freshSeed(),
    w,
    h,
    phase: "ready",
    paused: false,
    day: 1,
    clock: 0,
    nextArrival: 0,
    arrivals: 0,
    waiting: [],
    selected: 0,
    pizza: emptyPizza(),
    ice: emptyIce(),
    results: [],
    money: 0,
    points: 0,
    note: "",
    best: { pizza: 0, icecream: 0 },
    n: 0,
  }
  openDay(s)
  return s
}

const Shops: ClientModule<JsonValue, State> = (props, surface) => {
  onDesktop(surface, props)
  const asked = propsOf(props)
  const [w, h] = regionOf(props, surface)
  let s = surface.state
  if (s === undefined) {
    s = newState(asked, w, h)
    surface.onKey(e => act(surface, st => onKey(st, e)))
    surface.onPointer(e => act(surface, st => onPointer(st, e)))
    surface.setState(s)
  } else if (asked.ask !== s.ask || asked.game !== s.game || w !== s.w || h !== s.h) {
    // Play pressed again or another shop: a new day; a new size: the same
    // day, drawn to fit.
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    next.w = w
    next.h = h
    if (asked.ask !== next.ask || asked.game !== next.game) {
      next.ask = asked.ask
      next.game = asked.game
      next.day = 1
      openDay(next)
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

export default Shops
