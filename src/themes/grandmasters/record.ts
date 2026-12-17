import type { PlateMetrics } from "./score"
import type { PairId, TimeControl } from "./pairs"
import { type ChessGame, PLAYERS, type PlayerId, type Result, showOf } from "./model"

// The files the build writes for the hooks (scenes/grandmasters.json and
// scenes/grandmasters-<pair>.json), read only while a Grandmasters scene is
// on show, and the rules both sides share: the order a scene plays its games
// in when none is chosen, and how a game reads in a list.

// One game of a pair. `kind` says which of the pair's scenes plays it: the
// real games play in the pair's own scene, the engine games in its engine one.
export type GmGame = {
  id: string
  kind: "real" | "engine"
  w: PlayerId
  b: PlayerId
  // the plate's event line: a famous game's own words, else the event and round
  label: string
  event: string
  year: number
  date: string
  site?: string
  round?: string
  tc?: TimeControl
  eco?: string
  opening?: string
  result: Result
  ending: string
  // a famous game's place in the pair's list of them (games.ts REAL), which
  // the scenes open on
  famous?: number
  // the moves in UCI, space-separated, and the evaluation after each ply
  moves: string
  cp: number[]
  // the loop's length in seconds, in the scene that plays it
  s: number
}

export type GmPairFile = { v: 1; pair: PairId; games: GmGame[] }

export type GmScene = { pair: PairId; style: string; far: PlayerId; near: PlayerId; kind: GmGame["kind"]; offset: number }
export type GmIndex = { v: 1; looks: Record<string, PlateMetrics>; scenes: Record<string, GmScene> }

export const pairFile = (pair: string): string => `grandmasters-${pair}.json`
export const INDEX_FILE = "grandmasters.json"

// The games a scene plays in turn when none is chosen: the famous ones first,
// in their order, starting at the scene's offset (so each style opens on a
// different one), then the rest as the file lists them, newest first.
export function turnOrder<T extends Pick<GmGame, "kind" | "famous">>(games: readonly T[], kind: GmGame["kind"], offset: number): T[] {
  const own = games.filter(game => game.kind === kind)
  const famous = own.filter(game => game.famous !== undefined).sort((a, b) => (a.famous ?? 0) - (b.famous ?? 0))
  const rest = own.filter(game => game.famous === undefined)
  const lead = famous.length > 0 ? famous : rest
  const at = lead.length === 0 ? 0 : offset % lead.length
  const rotated = [...lead.slice(at), ...lead.slice(0, at)]
  return famous.length > 0 ? [...rotated, ...rest] : rotated
}

const SPEEDS: Partial<Record<TimeControl, string>> = { rapid: "rapid", blitz: "blitz", bullet: "bullet", armageddon: "armageddon", blindfold: "blindfold" }
const score = (result: Result): string => (result === "1/2-1/2" ? "½-½" : result)

// A game as a list shows it: its event and round as the plate has it, with
// the year, then the result, who had White, the opening and the speed when
// it was not classical.
export function rowOf(game: GmGame): { label: string; note: string; find: string } {
  const label = game.label
  const named = label.includes(String(game.year)) || game.kind === "engine" ? label : `${label}, ${game.year}`
  const white = PLAYERS[game.w].short
  const note = [score(game.result), `${white} White`, game.opening ?? "", game.tc === undefined ? "" : (SPEEDS[game.tc] ?? "")].filter(each => each !== "").join(" · ")
  const words = [named, game.event, game.round ?? "", game.date, game.site ?? "", game.opening ?? "", game.eco ?? "", game.tc ?? "", PLAYERS[game.w].name, PLAYERS[game.b].name, game.kind === "engine" ? "engine" : "real"]
  return { label: named, note, find: findWords(words.join(" ")) }
}

// Lower case, accents gone ("Grünfeld" is found by "grunfeld"), one space between words.
export const findWords = (text: string): string =>
  [...new Set(text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[^a-z0-9.]+/).filter(word => word !== "" && word !== "."))].join(" ")

// Whether every search word begins a word of the row, or is its year.
export function matches(find: string, words: readonly string[]): boolean {
  const own = find.split(" ")
  return words.every(word => own.some(each => each.startsWith(word)))
}

// A record as the layer draws it (layer.ts). An engine game's plate says
// only that the engines played it.
export function chessOf(game: Pick<GmGame, "id" | "w" | "b" | "kind" | "label" | "event" | "year" | "moves" | "result" | "ending" | "cp">): ChessGame & { cp: readonly number[] } {
  const moves = game.moves.split(" ")
  const show = showOf(moves.length)
  return { id: game.id, white: game.w, black: game.b, event: game.kind === "engine" ? game.event : game.label, year: game.year, source: game.kind, moves, result: game.result, ending: game.ending, cp: game.cp, ...(show === undefined ? {} : { show }) }
}
