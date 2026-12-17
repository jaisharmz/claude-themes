import type { EngineInterface } from "claude-code"

import type { Entry } from "./catalog"
import { drawLayer, fill, plyAt } from "../src/themes/grandmasters/layer"
import type { Layer } from "../src/themes/grandmasters/layer"
import { PLAYERS } from "../src/themes/grandmasters/model"
import { INDEX_FILE, chessOf, findWords, matches, pairFile, rowOf, turnOrder } from "../src/themes/grandmasters/record"
import type { GmGame, GmIndex, GmPairFile, GmScene } from "../src/themes/grandmasters/record"

// The Grandmasters scenes replay any game between their two players. Each
// scene's file is its art with its first game drawn in (src/themes/grandmasters/
// scenes.ts); this draws the game on show into the same slots when the app
// asks for the backdrop (layer.ts), from the pair's games in
// scenes/grandmasters-<pair>.json. Nothing here is read until a Grandmasters
// scene is on show, and only the pair on show is kept.
//
// The game on show: the one chosen for the pair (`grandmasters.<pair>` in the
// settings, src/SETTINGS.md), played on a loop from when this session first
// saw it chosen; else the pair's games in turn (record.ts turnOrder: the famous
// ones first, then the newest), each played once, timed from when the scene was
// chosen, so every open chat shows the same game. A real game plays in the
// pair's own scene and an engine game in its engine one; a scene whose kind the
// chosen game is not plays its turn. The scene's name carries the game, so the
// app draws the next one at each change, and a drawing starts at the moment
// its game is at (the scene's --at).

export const isGrandmasters = (entry: Entry | undefined): boolean => entry?.id.startsWith("gm-") === true

// The settings' object of chosen games, by pair.
export const SETTING = "grandmasters"

const hash = (text: string): string => {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(36)
}

let index: GmIndex | undefined
let pair: GmPairFile | undefined
// Where a file's read failed, so a scene drawn from it is not asked again every second.
const failed = new Map<string, number>()
const RETRY_MS = 60_000

async function readJson<T>($: EngineInterface, file: string, now: number): Promise<T | undefined> {
  if (now - (failed.get(file) ?? Number.NEGATIVE_INFINITY) < RETRY_MS) return undefined
  try {
    return JSON.parse(await $.fs.read(`${$.plugin.root}/scenes/${file}`)) as T
  } catch (error) {
    failed.set(file, now)
    $.ui.log(`themes: ${file}: ${String(error)}`, { to: "debug" })
    return undefined
  }
}

// Which pair, seating, look and kind a scene is, and its pair's games, read
// the first time either is wanted.
export async function sceneOf($: EngineInterface, id: string, now: number): Promise<{ info: GmScene; games: readonly GmGame[] } | undefined> {
  index ??= await readJson<GmIndex>($, INDEX_FILE, now)
  const info = index?.scenes[id]
  if (info === undefined) return undefined
  if (pair?.pair !== info.pair) {
    const read = await readJson<GmPairFile>($, pairFile(info.pair), now)
    if (read === undefined) return undefined
    pair = read
  }
  return { info, games: pair.games }
}

// What is held now, without reading: for the list and for Play.
const heldScene = (id: string): { info: GmScene; games: readonly GmGame[] } | undefined => {
  const info = index?.scenes[id]
  return info !== undefined && pair?.pair === info.pair ? { info, games: pair.games } : undefined
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

// The game chosen for a pair, as the settings file says it.
export function chosenOf(raw: Readonly<Record<string, unknown>>, pairId: string): string | undefined {
  const own = raw[SETTING]
  const id = isObject(own) ? own[pairId] : undefined
  return typeof id === "string" && id.trim() !== "" ? id.trim() : undefined
}

// The game a scene shows at `now`: chosen, or the one the turn has reached.
// `since` is when its loop began; `key` names the drawing.
export type OnShow = { scene: string; info: GmScene; game: GmGame; since: number; isChosen: boolean; key: string; turn?: { index: number; count: number } }
export type Moment = { raw: Readonly<Record<string, unknown>>; now: number; anchor: number; settingsAt: number }

// When this session first saw each pair's chosen game, by "<pair>|<game>":
// the settings file's time then, which every session reads alike.
const chosenSince = new Map<string, number>()

export function onShowOf(scene: string, info: GmScene, games: readonly GmGame[], moment: Moment): OnShow | undefined {
  const chosen = chosenOf(moment.raw, info.pair)
  const picked = chosen === undefined ? undefined : games.find(game => game.id === chosen && game.kind === info.kind)
  if (picked !== undefined) {
    const key = `${info.pair}|${picked.id}`
    let since = chosenSince.get(key)
    if (since === undefined) {
      since = moment.settingsAt > 0 && moment.settingsAt <= moment.now ? moment.settingsAt : moment.now
      chosenSince.set(key, since)
    }
    return { scene, info, game: picked, since, isChosen: true, key: picked.id }
  }
  const order = turnOrder(games, info.kind, info.offset)
  const total = order.reduce((sum, game) => sum + game.s, 0)
  if (order.length === 0 || total <= 0) return undefined
  const elapsed = Math.max(0, (moment.now - moment.anchor) / 1000)
  const into = elapsed % total
  let before = 0
  for (const [at, game] of order.entries()) {
    if (into < before + game.s || at === order.length - 1) {
      const lap = Math.floor(elapsed / total)
      return { scene, info, game, since: moment.now - (into - before) * 1000, isChosen: false, key: `turn ${lap} ${at} ${game.id}`, turn: { index: at, count: order.length } }
    }
    before += game.s
  }
  return undefined
}

// The last game worked out for each drawing's name, so the drawing the app
// asks for is the game its name was made for.
const byName = new Map<string, OnShow>()
let last: OnShow | undefined

// The scene's name now: its file's, with the game on show. Until the files
// are read it is the file's own, which plays the scene's first game.
export async function gmName($: EngineInterface, entry: Entry, moment: Moment): Promise<string> {
  const found = await sceneOf($, entry.id, moment.now)
  const show = found === undefined ? undefined : onShowOf(entry.id, found.info, found.games, moment)
  if (show === undefined) return entry.scene
  const name = `${entry.scene}_${hash(show.key)}`
  if (!byName.has(name)) {
    byName.set(name, show)
    // Two names are enough: the one on show and the one before it.
    for (const old of [...byName.keys()].slice(0, -2)) byName.delete(old)
  }
  last = show
  return name
}

// Each drawing's layer, kept for the game on show only.
let layerHeld: { key: string; layer: Layer } | undefined
function layerOf(show: OnShow, look: GmIndex["looks"][string]): Layer {
  const key = `${show.scene}|${show.game.id}`
  if (layerHeld?.key !== key) layerHeld = { key, layer: drawLayer(chessOf(show.game), show.info.near, look) }
  return layerHeld.layer
}

let lastDrawing: { name: string; svg: string; at: number } | undefined

// The drawing for a name the app asks for: the scene's art with the game in
// its slots, started where its loop is now.
export async function gmSource($: EngineInterface, entry: Entry, name: string, moment: Moment, file: (name: string) => Promise<string>): Promise<string> {
  // The bare name is the file as built, its first game drawn in: what a
  // session shows before it has read the pair's games, or when it cannot.
  if (name === entry.scene) return file(entry.file)
  if (lastDrawing?.name === name && moment.now >= lastDrawing.at && moment.now - lastDrawing.at < 5000) return lastDrawing.svg
  const art = await file(entry.file)
  const found = await sceneOf($, entry.id, moment.now)
  const look = index?.looks[found?.info.style ?? ""]
  const show = byName.get(name) ?? (found === undefined ? undefined : onShowOf(entry.id, found.info, found.games, moment))
  if (show === undefined || look === undefined) return art
  try {
    const layer = layerOf(show, look)
    const svg = fill(art, layer.parts, Math.max(0, (moment.now - show.since) / 1000) % layer.length)
    last = show
    lastDrawing = { name, svg, at: moment.now }
    return svg
  } catch (error) {
    $.ui.log(`themes: ${entry.id}, ${show.game.id}: ${String(error)}`, { to: "debug" })
    return art
  }
}

// What Play picks up: the game on show and the ply on its board at `now`,
// with the players' names. Undefined until the scene's game is worked out.
export function gmStartOf(scene: string, now: number): { moves: string[]; ply: number; white: string; black: string } | undefined {
  const show = last
  const look = index?.looks[show?.info.style ?? ""]
  if (show === undefined || show.scene !== scene || look === undefined) return undefined
  const layer = layerOf(show, look)
  return { moves: show.game.moves.split(" "), ply: plyAt(layer, Math.max(0, (now - show.since) / 1000)), white: PLAYERS[show.game.w].name, black: PLAYERS[show.game.b].name }
}

// ---------- the list ----------

// A pair's games as the pickers list them (hooks/now.ts): newest first, the
// real ones then the engine's, each with the scene of this style that plays it.
export type GmListed = { id: string; kind: GmGame["kind"]; label: string; note: string; find: string }
export type GmNow = { pair: string; title: string; scenes: Partial<Record<GmGame["kind"], string>>; chosen?: string; shown?: string; turn?: { index: number; count: number }; games: GmListed[] }

let rowsHeld: { pair: string; rows: GmListed[] } | undefined
function rowsOf(pairId: string, games: readonly GmGame[]): GmListed[] {
  if (rowsHeld?.pair !== pairId) rowsHeld = { pair: pairId, rows: games.map(game => ({ id: game.id, kind: game.kind, ...rowOf(game) })) }
  return rowsHeld.rows
}

// The scenes of one style and pair, by kind.
function scenesOf(info: GmScene): Partial<Record<GmGame["kind"], string>> {
  const out: Partial<Record<GmGame["kind"], string>> = {}
  for (const [id, each] of Object.entries(index?.scenes ?? {})) if (each.pair === info.pair && each.style === info.style) out[each.kind] = id
  return out
}

export function gmNow(entry: Entry, raw: Readonly<Record<string, unknown>>): GmNow | undefined {
  const found = heldScene(entry.id)
  if (found === undefined) return undefined
  const { info, games } = found
  const names = info.pair.split("-").map(id => PLAYERS[id as keyof typeof PLAYERS]?.short ?? id)
  const chosen = chosenOf(raw, info.pair)
  const shown = last?.scene === entry.id ? last : undefined
  return {
    pair: info.pair,
    title: `${names.join(" v ")} games`,
    scenes: scenesOf(info),
    ...(chosen === undefined ? {} : { chosen }),
    ...(shown === undefined ? {} : { shown: shown.game.id }),
    ...(shown?.turn === undefined ? {} : { turn: shown.turn }),
    games: rowsOf(info.pair, games),
  }
}

// The pair's games that every search word finds (a year, an event, a round,
// an opening, a speed, a player), newest first.
export function searchGames(rows: readonly GmListed[], words: string): GmListed[] {
  const wanted = findWords(words).split(" ").filter(word => word !== "")
  return wanted.length === 0 ? [...rows] : rows.filter(row => matches(row.find, wanted))
}

// The pair a person names at the start of `words`: its id ("magnus-fabi"),
// or its players by any of their names, in either order ("carlsen caruana",
// "caruana v carlsen"), or one player who is in only one pair ("judit").
// `used` is how many words that took.
export function pairNamed(gm: GmIndex, words: readonly string[]): { pair: string; used: number } | undefined {
  const pairs = [...new Set(Object.values(gm.scenes).map(scene => scene.pair))]
  const players = Object.keys(PLAYERS) as (keyof typeof PLAYERS)[]
  const who = (word: string) => players.find(id => id === word || findWords(PLAYERS[id].name).split(" ").includes(word))
  const ids: string[] = []
  let used = 0
  for (const word of words.map(findWords)) {
    const parts = word.split(/[\s-]+/).filter(part => part !== "" && part !== "v" && part !== "vs")
    const found = parts.map(who)
    if (parts.length === 0 && ids.length === 1) {
      used++
      continue
    }
    if (parts.length === 0 || found.some(id => id === undefined)) break
    ids.push(...(found as string[]))
    used++
    if (ids.length >= 2) break
  }
  const [a, b] = ids
  if (a !== undefined && b !== undefined) {
    const both = pairs.find(each => each === `${a}-${b}` || each === `${b}-${a}`)
    return both === undefined ? undefined : { pair: both, used }
  }
  const alone = a === undefined ? [] : pairs.filter(each => each.split("-").includes(a))
  return alone.length === 1 && alone[0] !== undefined ? { pair: alone[0], used: 1 } : undefined
}

export async function loadedIndex($: EngineInterface, now: number): Promise<GmIndex | undefined> {
  index ??= await readJson<GmIndex>($, INDEX_FILE, now)
  return index
}

// For the tests: forget what was read and worked out.
export function resetGrandmasters(): void {
  index = undefined
  pair = undefined
  failed.clear()
  chosenSince.clear()
  byName.clear()
  last = undefined
  layerHeld = undefined
  lastDrawing = undefined
  rowsHeld = undefined
}
