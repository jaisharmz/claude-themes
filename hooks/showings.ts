import * as catalog from "./catalog"
import type { Entry } from "./catalog"
import { FRESH } from "./fresh"
import { freshSeed } from "./seed"

// A scene that plays a game or a random process differs each time it is
// shown (src/themes/types.ts, vary). Two ways:
//
// - Prebuilt: SHOWINGS in hooks/catalog.ts lists the scene's variants, its
//   own file first. Each time the scene comes on show one is picked at random,
//   never the one it showed last, and it plays until another scene is shown.
// - Drawn (hooks/fresh.ts, the card tables): a new seed each time the scene
//   comes on show, and again at the end of each loop, so every loop is a new
//   game. The drawing starts at the moment its deal is at (the scene's --at).
//
// The name carries the variant or the seed (`_v<n>`, `_g<seed>`), so the app
// draws each one anew, and entryForScene still finds the scene by what comes
// before the underscore. A name with no tail is the scene's own file.
//
// A card table (a drawn scene with `play`) is one table played on across its
// showings: each showing is drawn from where the last one left the table, and
// only once a player holds every chip does the next start a new table. Where
// each table stands is kept in the store as well (readTables), so a reload, a
// restart, or a shuffle away and back picks it up; a showing still within its
// loop after a reload comes back as itself, the same deal at the same moment.

// The prebuilt variants (src/variants.mjs). Read off the module, so a build
// that wrote none leaves every scene to its own file rather than the mod
// failing to load.
type Variants = { files: readonly string[]; starts?: readonly (Record<string, unknown> | null)[] }
const SHOWINGS: Readonly<Record<string, Variants>> = (catalog as { SHOWINGS?: Record<string, Variants> }).SHOWINGS ?? {}

// The app drops a drawing past 131,072 characters once it has written it out
// again; a drawn one over this is replaced by the scene's own file.
export const DRAWN_LIMIT = 115_000
export const rewritten = (svg: string): number =>
  svg
    .replace(/<([a-zA-Z]+)([^<>]*?)\/>/g, "<$1$2></$1>")
    .replace(/#([0-9a-fA-F]{6})\b/g, (_, hex: string) => `rgb(${parseInt(hex.slice(0, 2), 16)}, ${parseInt(hex.slice(2, 4), 16)}, ${parseInt(hex.slice(4, 6), 16)})`).length

type Showing = { id: string; seed: number; since: number; variant: number }
let showing: Showing | undefined

// A card table's showings, by scene: the one on show (or last shown), what it
// was drawn from, and where it left the table once drawn.
type Table = { seed: number; since: number; start: unknown; end?: unknown }
const tables = new Map<string, Table>()
// The store the tables are kept in, as hooks/runtime.ts hands it over.
export type TableStore = { get: (key: string) => Promise<unknown>; set: (key: string, value: unknown) => Promise<unknown> }
const TABLES_STORE = "showings.tables"
let keeper: TableStore | undefined
let isTablesRead = false

// Reads the tables back from the store once a session; anything not shaped
// as a table's record is passed over, so that scene starts a new table.
export async function readTables(store: TableStore): Promise<void> {
  keeper = store
  if (isTablesRead) return
  isTablesRead = true
  try {
    const stored = await store.get(TABLES_STORE)
    if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return
    for (const [id, value] of Object.entries(stored as Record<string, unknown>)) {
      if (FRESH[id]?.play === undefined || tables.has(id) || value === null || typeof value !== "object") continue
      const { seed, since, start, end } = value as Partial<Table>
      if (typeof seed !== "number" || !Number.isFinite(seed) || typeof since !== "number" || !Number.isFinite(since)) continue
      tables.set(id, { seed, since, start, ...(end === undefined ? {} : { end }) })
    }
  } catch {
    // no store here: the tables last the session
  }
}

function keepTables(): void {
  void keeper?.set(TABLES_STORE, Object.fromEntries(tables)).catch(() => undefined)
}

// Forgets the tables, for tests that start from nothing.
export function forgetTables(): void {
  tables.clear()
  keeper = undefined
  isTablesRead = false
}

// Where the scene's table stands after its last showing: as that showing
// left it, or, if it was never drawn, where it started (a table moves on only
// by the showings drawn). A start that is not a whole table becomes a new one
// when it is drawn (hooks/fresh.ts's play).
function tableAfter(id: string): unknown {
  const last = tables.get(id)
  return last === undefined ? undefined : (last.end ?? last.start)
}

// A new showing of a card table: dealt from where the table stands.
function newTableShowing(id: string, seed: number, since: number): void {
  if (FRESH[id]?.play === undefined) return
  tables.set(id, { seed, since, start: tableAfter(id) })
  keepTables()
}
// The variant each prebuilt scene showed last, so the next showing differs.
const lastVariant = new Map<string, number>()

// CLAUDE_THEMES_VARY=off keeps every scene to its own file (hooks/runtime.ts
// reads it at a session's start); the tests that follow one game use it.
let isVarying = true
export function setVarying(on: boolean): void {
  isVarying = on
}

export const showsAnew = (entry: Entry): boolean => isVarying && (FRESH[entry.id] !== undefined || (SHOWINGS[entry.id]?.files.length ?? 0) > 1)

const variantsOf = (entry: Entry): number => SHOWINGS[entry.id]?.files.length ?? 1

// A prebuilt scene's variant for a seed: any but the one it showed last.
function variantFor(entry: Entry, seed: number): number {
  const count = variantsOf(entry)
  const last = lastVariant.get(entry.id)
  if (count <= 1) return 0
  if (last === undefined) return seed % count
  return (last + 1 + (seed % (count - 1))) % count
}

// The scene's showing at `now`: kept while it stays on show, new when it
// comes on show; a drawn scene's deal moves on at the end of each loop.
// `seed` is for tests, which want a known game.
export function showingOf(entry: Entry, now: number, seed?: number): Showing {
  const loop = (FRESH[entry.id]?.loop ?? 0) * 1000
  if (showing?.id !== entry.id) {
    // A card table's showing still within its loop (a reload, a quick look
    // away) comes back as itself.
    const kept = tables.get(entry.id)
    if (kept !== undefined && seed === undefined && loop > 0 && now >= kept.since && now - kept.since < loop) {
      showing = { id: entry.id, seed: kept.seed, since: kept.since, variant: 0 }
      return showing
    }
    const fresh = seed ?? freshSeed()
    showing = { id: entry.id, seed: fresh, since: now, variant: variantFor(entry, fresh) }
    lastVariant.set(entry.id, showing.variant)
    newTableShowing(entry.id, fresh, now)
  }
  if (loop > 0 && now - showing.since >= loop) {
    const loops = Math.floor((now - showing.since) / loop)
    showing = { ...showing, seed: seed ?? freshSeed(), since: showing.since + loops * loop }
    newTableShowing(entry.id, showing.seed, showing.since)
  }
  return showing
}

// The prebuilt variant on show of the scene `id`, if it is the one on show,
// and where Play picks up its game, for hooks/play/start.ts.
export function shownStart(id: string): Record<string, unknown> | undefined {
  if (showing?.id !== id) return undefined
  return SHOWINGS[id]?.starts?.[showing.variant] ?? undefined
}

// Forgets the showing, so the next look at any scene starts a new one.
export function endShowing(): void {
  showing = undefined
}

// The name the app is given for the scene now.
export function showingName(entry: Entry, now: number): string {
  const { seed, variant } = showingOf(entry, now)
  return FRESH[entry.id] !== undefined ? `${entry.scene}_g${seed.toString(36)}` : `${entry.scene}_v${variant}`
}

// Each drawn game, by its name: the last two kept, as the app may ask again.
const drawn = new Map<string, string>()
// The drawing as last served, with the moment it was served at, kept a few
// seconds: a drawing starts from the moment it is served, so an older string
// would start the deal in the wrong place.
let served: { name: string; svg: string; at: number } | undefined

function drawingOf(entry: Entry, name: string, seed: number): string | undefined {
  const held = drawn.get(name)
  if (held !== undefined) return held
  const fresh = FRESH[entry.id]
  if (fresh === undefined) return undefined
  let svg: string | undefined
  try {
    // A card table's showing deals from where it started, and keeps where it ends.
    const table = tables.get(entry.id)
    if (fresh.play !== undefined && table?.seed === seed) {
      const played = fresh.play(seed, table.start)
      svg = played.svg
      table.end = played.end
      keepTables()
    } else svg = fresh.draw(seed)
  } catch {
    svg = undefined
  }
  if (svg === undefined || rewritten(svg) >= DRAWN_LIMIT || !svg.includes(":root{--at:0s}")) return undefined
  drawn.set(name, svg)
  for (const key of [...drawn.keys()].slice(0, -2)) drawn.delete(key)
  return svg
}

// The drawing for a name the app asks for, or undefined for the scene's own
// file. `file` reads a file in scenes/.
export async function showingSource(entry: Entry, name: string, now: number, file: (name: string) => Promise<string>): Promise<string | undefined> {
  const tail = name.slice(entry.scene.length)
  const variant = /^_v(\d+)$/.exec(tail)
  if (variant !== null) {
    const chosen = SHOWINGS[entry.id]?.files[Number(variant[1])]
    return chosen === undefined ? undefined : file(chosen)
  }
  const seeded = /^_g([0-9a-z]+)$/.exec(tail)
  if (seeded === null) return undefined
  if (served?.name === name && now >= served.at && now - served.at < 5000) return served.svg
  const seed = parseInt(seeded[1] ?? "0", 36)
  const svg = drawingOf(entry, name, seed)
  if (svg === undefined) return undefined
  // How far into its loop this deal is, when it is the one on show.
  const into = showing?.id === entry.id && showing.seed === seed ? Math.max(0, (now - showing.since) / 1000) : 0
  const at = svg.replace(":root{--at:0s}", `:root{--at:${into > 0 ? -Math.round(into * 1000) / 1000 : 0}s}`)
  served = { name, svg: at, at: now }
  return at
}
