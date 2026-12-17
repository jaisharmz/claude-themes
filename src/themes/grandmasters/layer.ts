import { gaugeGame } from "./gauge"
import type { Seat } from "./geometry"
import { type ChessGame, type PlayerId, replay } from "./model"
import { clock, gliding, held, joints, namer, resets, standing } from "./render"
import { plateGame, type PlateMetrics } from "./score"
import { FADE, plan, type Timeline } from "./timeline"

// One game drawn into a Grandmasters scene: the pieces standing and gliding,
// what each hand holds, both arms' joints, the plate's names, event and
// moves, the bar's labels, and every keyframe of them, timed by timeline.ts.
// The scene's art (scenes.ts) holds the room, the players, the board, the
// plates' panels and the bar's case, with an empty slot for each of these;
// fill() writes a game into them. Pure, so the build draws each scene's first
// game with it and hooks/grandmasters.ts draws any other at run time.

// A game as the layer draws it: its moves, and the evaluation after each ply
// (White's centipawns, index 0 after the first move).
export type LayerGame = ChessGame & { cp: readonly number[] }

// The slots of a scene's art, by the name its marks carry.
export type Slot = "css" | "pieces" | "held near" | "held far" | "names" | "moves" | "labels"
export type Layer = { parts: Record<Slot, string>; length: number; tl: Timeline; first: number; landed: readonly number[]; switchAt: number; white: Seat }

// A game's own seed, so it is timed the same in every scene that plays it.
export function seedOf(id: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193)
  return h >>> 0
}

export function drawLayer(game: LayerGame, near: PlayerId, look: PlateMetrics): Layer {
  const white: Seat = game.white === near ? "near" : "far"
  const tl = plan([{ game, white }], seedOf(game.id))
  const c = clock(tl.length)
  const name = namer()
  const st = standing(tl, c, name)
  const gl = gliding(tl, c, name)
  const plate = plateGame(tl, c, look)
  const bar = gaugeGame(tl, c, game.cp)
  let css = st.css + gl.css + resets(tl, c, FADE) + plate.css + bar.css
  const hands: Record<Seat, string> = { near: "", far: "" }
  for (const side of ["near", "far"] as const) {
    const h = held(side, tl, c, name)
    css += h.css + joints(side, tl, c)
    hands[side] = h.svg
  }
  const span = tl.spans[0]
  return {
    parts: { css, pieces: st.svg + gl.svg, "held near": hands.near, "held far": hands.far, names: plate.names, moves: plate.rows, labels: bar.labels },
    length: tl.length,
    tl,
    first: span?.first ?? 0,
    landed: span?.landed ?? [],
    switchAt: tl.switches[0] ?? tl.length,
    white,
  }
}

const MARK = /<!--game ([a-z ]+)-->[\s\S]*?<!--game end-->/g
const CSS_MARK = /\/\*game css\*\/[\s\S]*?\/\*game end\*\//

// The art with a game in its slots, `delay` seconds into the game's loop
// (the scene's --at, which every game animation waits on).
export function fill(art: string, parts: Readonly<Record<Slot, string>>, delay = 0): string {
  const at = delay > 0 ? `:root{--at:${-Math.round(delay * 1000) / 1000}s}` : ""
  return art
    .replace(CSS_MARK, () => `/*game css*/${parts.css}${at}/*game end*/`)
    .replace(MARK, (whole, name: string) => (name in parts && name !== "css" ? `<!--game ${name}-->${parts[name as Slot]}<!--game end-->` : whole))
}

// The slots an art must carry, each once.
export function slotsOf(art: string): string[] {
  return [...(CSS_MARK.test(art) ? ["css"] : []), ...[...art.matchAll(MARK)].map(match => match[1] ?? "")]
}

// The ply on the board `t` seconds into a layer's loop: the window's first
// before the first move lands and once the board has been set out again,
// else the first plus the moves landed by then.
export function plyAt(layer: Pick<Layer, "first" | "landed" | "switchAt" | "length">, t: number): number {
  const into = ((t % layer.length) + layer.length) % layer.length
  if (into >= layer.switchAt) return layer.first
  return layer.first + layer.landed.filter(at => at <= into).length
}

// Every move of a game legal from the start, or the first that is not.
export function checkMoves(moves: readonly string[]): string | undefined {
  try {
    replay(moves)
    return undefined
  } catch (error) {
    return String(error)
  }
}
