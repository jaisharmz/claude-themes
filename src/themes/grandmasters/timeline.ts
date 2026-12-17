import { type ChessGame, type Move, type Piece, replay } from "./model"
import { ARMS, inLayer, layer, reach, squareAt, type Point, type Pose, type Seat } from "./geometry"

// One loop of a scene, timed once: when each hand reaches, lifts, carries and
// sets down, where every piece stands between moves, where taken pieces glide,
// and when each line of the score appears.
//
// The loop opens on the first game's pieces already set out, and ends with
// them coming down again once the last game has lifted away, so the end meets
// the start. A reduced-motion still shows the first game's final position
// with the moves that reached it.

export type Side = Seat
export type Kind = "P" | "N" | "B" | "R" | "Q" | "K"
export type Color = "w" | "b"
// A shape is a piece as drawn: color, kind, and for a knight the way it faces.
export type Shape = `${Color}${Kind}${"" | ">" | "<"}`

// How tall each piece is drawn, in layer units (a square is 40).
export const HEIGHT: Record<Kind, number> = { P: 37, N: 47, B: 53, R: 41, Q: 61, K: 69 }

// A piece resting on rank layer z, at file position x, from a to b seconds.
export type Stay = { shape: Shape; z: number; x: number; a: number; b: number }
// A taken piece gliding off the board to its spot beside it.
export type Glide = { shape: Shape; from: Point3; mid: Point3; to: Point3; a: number; b: number }
// Screen x, y and scale.
export type Point3 = readonly [number, number, number]
export type Key = { t: number; pose: Pose }
// A piece held in a hand from a to b, at scale s0 when lifted and s1 when set.
export type Carry = { shape: Shape; a: number; b: number; s0: number; s1: number }
export type Line = { number: number; white?: string; black?: string; tw: number; tb?: number; result?: boolean }
// A game's stretch of the loop. `first` is the ply its board opens on, and
// landed[i] the moment ply first + i is set down (the evaluation bar moves then).
export type Span = { a: number; b: number; game: ChessGame; white: Seat; lines: Line[]; first: number; landed: number[] }

export type Timeline = {
  length: number
  stays: Stay[]
  glides: Glide[]
  keys: Record<Side, Key[]>
  carries: Record<Side, Carry[]>
  rest: Record<Side, Pose>
  spans: Span[]
  // The moments every piece fades out and back in: after each game, the last
  // one setting up the first game again.
  switches: number[]
  // The moment the scene rests on without animation: the first game over,
  // its result written, the hands at rest.
  still: number
}

export const FADE = 1.1
export const LONGEST = 74
const OPEN = 2.4
const CLOSE = 6.5
// The first move's wait when the loop opens on a set board, and the time the
// first game's pieces take to come down again at the end.
const FIRST = 0.4
const SETUP = 3.2
// Lines of the score in view at once (score.ts draws them).
export const ROWS = 10

function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

const kindOf = (piece: Piece): Kind => piece.toUpperCase() as Kind
const colorOf = (piece: Piece): Color => (piece === piece.toUpperCase() ? "w" : "b")

function shapeOf(piece: Piece, white: Seat): Shape {
  const color = colorOf(piece)
  const kind = kindOf(piece)
  if (kind !== "N") return `${color}${kind}`
  // A knight looks toward the other side: the near player's away to the
  // right, the far player's back to the left.
  const near = (color === "w") === (white === "near")
  return `${color}N${near ? ">" : "<"}`
}

// The top of a piece of height h on (x, z).
function topOf(x: number, z: number, h: number): Point {
  return inLayer(x, z, 0, -h)
}

// Spots for taken pieces: rows on the lid right of the board, the near
// player's in the near half and the far player's in the far half, in the rank
// layers so they overlap right. The left of the lid stays clear for the far
// player's resting hand.
function takenSpot(side: Side, count: number): { x: number; z: number } {
  const column = Math.floor(count / 4)
  const row = count % 4
  return { x: 8.6 + column * 0.5, z: side === "near" ? 0.5 + row : 7.5 - row }
}

export type SceneGame = { game: ChessGame; white: Seat }

export function plan(games: readonly SceneGame[], seed: number): Timeline {
  const random = seeded(seed)
  const stays: Stay[] = []
  const glides: Glide[] = []
  const keys: Record<Side, Key[]> = { near: [], far: [] }
  const carries: Record<Side, Carry[]> = { near: [], far: [] }
  const rest: Record<Side, Pose> = { near: reach(ARMS.near, ARMS.near.rest, true), far: reach(ARMS.far, ARMS.far.rest, true) }
  const spans: Span[] = []
  const switches: number[] = []
  const opening: Stay[] = []
  let still = 0
  let t = 0
  games.forEach(({ game, white: whiteSeat }, index) => {
    const played = replay(game.moves)
    // A long game shows its last stretch, set up from the position it starts at.
    // A game longer than a scene can afford shows its last LONGEST moves.
    const [shown, end] = game.show ?? [0, played.moves.length]
    const first = end - shown > LONGEST ? (end - LONGEST) & ~1 : shown
    const moves = played.moves.slice(first, end)
    const start = t
    // Every piece on its square, keyed by square name. Rows run from rank 8.
    const board = new Map<string, { shape: Shape; since: number }>()
    const setup = played.boards[first] ?? []
    setup.forEach((row, r) =>
      row.forEach((piece, f) => {
        if (piece) board.set(`${"abcdefgh".charAt(f)}${8 - r}`, { shape: shapeOf(piece, whiteSeat), since: t })
      }),
    )
    if (index === 0)
      for (const [square, piece] of board) {
        const { x, z } = squareAt(square, whiteSeat)
        opening.push({ shape: piece.shape, z, x, a: 0, b: 0 })
      }
    const leave = (square: string, at: number) => {
      const here = board.get(square)
      if (!here) throw new Error(`${game.id}: no piece on ${square}`)
      const { x, z } = squareAt(square, whiteSeat)
      stays.push({ shape: here.shape, z, x, a: here.since, b: at })
      board.delete(square)
      return here.shape
    }
    const taken: Record<Side, number> = { near: 0, far: 0 }
    const parked: Stay[] = []
    t += index === 0 ? FIRST : FADE + OPEN
    let lastSet = t
    const free: Record<Side, number> = { near: t, far: t }
    const lines: Line[] = []
    const landings: number[] = []
    // A game joined part way lists the moves that reached its first position,
    // so the score agrees with the board from the start. The window opens on
    // a White move, so these lines are whole.
    for (let ply = Math.max(0, first - 2 * ROWS); ply + 1 < first; ply += 2) {
      const white = played.moves[ply]?.san ?? ""
      const black = played.moves[ply + 1]?.san ?? ""
      lines.push({ number: ply / 2 + 1, white, black, tw: start, tb: start })
    }
    moves.forEach((move: Move, ply: number) => {
      const white = (first + ply) % 2 === 0
      const side: Side = white ? whiteSeat : whiteSeat === "near" ? "far" : "near"
      const last = ply === moves.length - 1
      const recapture = ply > 0 && move.captured && moves[ply - 1]?.to === move.to
      let think = 1.5 + 1.7 * random()
      if (first + ply < 10) think *= 0.55
      if (move.captured) think += recapture ? -0.4 : 0.9
      if (move.check) think += 1.1
      if (move.rook) think += 0.5
      if (move.promotion) think += 1.6
      if (last) think += 2.2
      const begin = Math.max(lastSet + think, free[side])
      const at = (square: string) => squareAt(square, whiteSeat)
      const src = at(move.from)
      const dst = at(move.to)
      const kind = kindOf(move.piece)
      const mover: Color = white ? "w" : "b"
      const height = HEIGHT[kind]
      const arm = ARMS[side]
      const here = arm.rest
      let clock = begin
      let tip = here
      keys[side].push({ t: clock, pose: rest[side] })
      // One carry: reach the piece, lift it, carry it over in an arc, set it.
      const carry = (from: { x: number; z: number }, to: { x: number; z: number }, h: number, shape: Shape, after?: (overhead: number) => void) => {
        const grip = topOf(from.x, from.z, h)
        const set = topOf(to.x, to.z, h)
        clock += 0.45 + Math.hypot(grip[0] - tip[0], grip[1] - tip[1]) / 1300
        keys[side].push({ t: clock, pose: reach(arm, grip) })
        const lifted = clock
        const distance = Math.hypot(set[0] - grip[0], set[1] - grip[1])
        const half = 0.3 + distance / 1700
        const lift = 30 + Math.min(26, distance * 0.12)
        const mid = topOf((from.x + to.x) / 2, (from.z + to.z) / 2, h + lift)
        clock += half
        keys[side].push({ t: clock, pose: reach(arm, mid) })
        const overhead = clock
        clock += half
        keys[side].push({ t: clock, pose: reach(arm, set) })
        carries[side].push({ shape, a: lifted, b: clock, s0: layer(from.z).scale, s1: layer(to.z).scale })
        tip = set
        after?.(overhead)
        return { lifted, set: clock }
      }
      const shape = leave(move.from, 0)
      // leave() closed the stay at 0; carry() decides when it really lifts.
      const closed = stays.at(-1)
      let landed = 0
      const result = carry(src, dst, height, shape, overhead => {
        if (!move.captured) return
        const on = move.capturedOn ?? move.to
        const victim = leave(on, overhead + 0.05)
        const from = at(on)
        const spot = takenSpot(side, taken[side]++)
        const a = overhead - 0.05
        const b = a + 0.85
        const lift = HEIGHT[kindOf(move.captured)] * 0.9 + 18
        const p0 = inLayer(from.x, from.z, 0, 0)
        const pm = inLayer((from.x + spot.x) / 2, (from.z + spot.z) / 2, 0, -lift)
        const p1 = inLayer(spot.x, spot.z, 0, 0)
        glides.push({ shape: victim, from: [p0[0], p0[1], layer(from.z).scale], mid: [pm[0], pm[1], layer((from.z + spot.z) / 2).scale], to: [p1[0], p1[1], layer(spot.z).scale], a, b })
        parked.push({ shape: victim, z: spot.z, x: spot.x, a: b, b: 0 })
      })
      if (closed) closed.b = result.lifted
      landed = result.set
      const promoted = move.promotion ? ((mover === "w" ? move.promotion.toUpperCase() : move.promotion.toLowerCase()) as Piece) : undefined
      board.set(move.to, { shape: promoted ? shapeOf(promoted, whiteSeat) : shape, since: landed })
      if (move.rook) {
        const rookShape = leave(move.rook.from, 0)
        const rookStay = stays.at(-1)
        const r = carry(at(move.rook.from), at(move.rook.to), HEIGHT.R, rookShape)
        if (rookStay) rookStay.b = r.lifted
        landed = r.set
        board.set(move.rook.to, { shape: rookShape, since: landed })
      }
      // Back to where the hand rests.
      clock += 0.65 + Math.hypot(tip[0] - here[0], tip[1] - here[1]) / 1100
      keys[side].push({ t: clock, pose: rest[side] })
      free[side] = clock + 0.2
      lastSet = landed
      landings.push(landed)
      const number = Math.floor((first + ply) / 2) + 1
      if (white) lines.push({ number, white: move.san, tw: landed })
      else {
        const line = lines.at(-1)
        if (line && line.number === number && !line.black) {
          line.black = move.san
          line.tb = landed
        } else lines.push({ number, black: move.san, tw: landed, tb: landed })
      }
    })
    const done = Math.max(free.near, free.far, lastSet + 1.2)
    lines.push({ number: 0, tw: lastSet + 1.6, result: true })
    if (index === 0) still = done + CLOSE / 2
    t = done + CLOSE
    // The last position lifts away over FADE; the board is cleared at the switch.
    t += FADE
    for (const [square, piece] of board) {
      const { x, z } = squareAt(square, whiteSeat)
      stays.push({ shape: piece.shape, z, x, a: piece.since, b: t })
    }
    for (const p of parked) stays.push({ ...p, b: t })
    spans.push({ a: start, b: t, game, white: whiteSeat, lines, first, landed: landings })
    switches.push(t)
  })
  // The first game's pieces come down again, so the loop ends on the board it opened on.
  const again = t
  t += SETUP
  for (const piece of opening) stays.push({ ...piece, a: again, b: t })
  return { length: t, stays, glides, keys, carries, rest, spans, switches, still }
}
