// Where things are: a camera over the near player's shoulder, the board's
// squares as each game's seating puts them, and the two arms that reach them.
//
// The whole game is drawn in the window's left gutter, a tall strip, so the
// players sit one behind the other: the near player in the foreground seen
// from behind, the far one across the board facing us. The camera looks
// straight down the ranks (shifted sideways, not turned), so a square's depth
// is its rank alone: every piece on one rank stands at one height on the
// screen and one size, and only its file moves it sideways. The pieces are
// drawn in eight layers, one per rank, far to near, and a piece that changes
// rank changes layer, which keeps every overlap the right way round.

export type Point = readonly [number, number]

// The strip's own units.
export const WIDTH = 420
export const HEIGHT = 960
// The trunk's lid runs 11 units past the strip's left edge, and the pieces
// parked at its right end about 6 past the right, so the game's box takes
// them in: it starts at 12% of the window, clear of the sidebar, and is
// STRIP_SHARE% of the window wide (scenes.ts places it).
export const MARGIN = { left: 12, right: 8 }
export const STRIP_SHARE = 13

export const PITCH = (40 * Math.PI) / 180
const DISTANCE = 24 // squares from the camera to the middle of the board
const SHIFT = 0.9 // squares the camera sits right of the board's middle
const CENTRE: Point = [212, 548]
const NEAR = 37 // units per square at the near edge
const FOCAL = NEAR * (DISTANCE - 4 * Math.cos(PITCH))

// Piece drawings use this many units to a square, at the near edge's size.
export const UNIT = 40

// x across the files from the board's left edge, z along the ranks from the
// near edge, y up from the board, all in squares. The board's middle lands on
// CENTRE.
export function project(x: number, y: number, z: number): { x: number; y: number; depth: number } {
  const away = z - 4
  const depth = DISTANCE + away * Math.cos(PITCH) - y * Math.sin(PITCH)
  return {
    x: CENTRE[0] + (FOCAL * (x - 4 - SHIFT)) / depth + (FOCAL * SHIFT) / DISTANCE,
    y: CENTRE[1] - (FOCAL * (y * Math.cos(PITCH) + away * Math.sin(PITCH))) / depth,
    depth,
  }
}

export function onBoard(x: number, z: number, height = 0): Point {
  const p = project(x, height, z)
  return [p.x, p.y]
}

// A layer: everything standing at depth z, drawn as translate(x0, y) scale(s),
// inside which a square's centre sits at (UNIT * x, 0), x counted from the
// board's left edge.
export type Layer = { x: number; y: number; scale: number }
export function layer(z: number): Layer {
  const p = project(0, 0, z)
  return { x: p.x, y: p.y, scale: FOCAL / (p.depth * UNIT) }
}

export function inLayer(x: number, z: number, lx: number, ly: number): Point {
  const l = layer(z)
  return [l.x + l.scale * (UNIT * x + lx), l.y + l.scale * ly]
}

// ---------- Seating ----------

// Which player has White: the near one (in the foreground) or the far one.
export type Seat = "near" | "far"
const FILES = "abcdefgh"
export function squareAt(square: string, white: Seat): { x: number; z: number } {
  const file = FILES.indexOf(square.charAt(0))
  const rank = Number(square.charAt(1)) - 1
  return white === "near" ? { x: file + 0.5, z: rank + 0.5 } : { x: 7.5 - file, z: 7.5 - rank }
}

// ---------- The arms ----------

export type Arm = {
  shoulder: Point
  upper: number
  fore: number
  // The fingertips from the wrist, in the hand's own frame, which keeps one
  // angle so a held piece stays upright.
  grip: Point
  // Which side of the line from shoulder to hand the elbow falls: 1 turns the
  // upper arm clockwise of it.
  elbow: 1 | -1
  // Where the fingertips rest between moves.
  rest: Point
  // How far the whole player leans toward the board at most, body and arm
  // together: the far player toward the camera, the near one away from it.
  lean: Point
}

export const ARMS: Record<Seat, Arm> = {
  far: { shoulder: [114, 244], upper: 160, fore: 154, grip: [6, 64], elbow: 1, rest: [56, 580], lean: [60, 128] },
  near: { shoulder: [-4, 884], upper: 240, fore: 230, grip: [-40, -56], elbow: -1, rest: [-40, 1150], lean: [40, -96] },
}

const degrees = (r: number) => (r * 180) / Math.PI

// A pose: how far the player leans (0 to 1 of the arm's lean), then the
// angles each group turns by: the upper arm, the forearm relative to it, and
// the hand relative to the forearm.
export type Pose = { lean: number; upper: number; fore: number; hand: number }

// Leans no further than it takes to bring the wrist within a comfortable
// stretch, then bends the arm to put the fingertips on `tip`.
export function reach(arm: Arm, tip: Point, still = false): Pose {
  const wrist: Point = [tip[0] - arm.grip[0], tip[1] - arm.grip[1]]
  const span = arm.upper + arm.fore
  let lean = 0
  const shoulderAt = (k: number): Point => [arm.shoulder[0] + arm.lean[0] * k, arm.shoulder[1] + arm.lean[1] * k]
  const gap = (k: number) => Math.hypot(wrist[0] - shoulderAt(k)[0], wrist[1] - shoulderAt(k)[1])
  if (!still) while (lean < 1 && gap(lean) > span * 0.88) lean = Math.min(1, lean + 0.05)
  const [sx, sy] = shoulderAt(lean)
  const dx = wrist[0] - sx
  const dy = wrist[1] - sy
  const d = Math.hypot(dx, dy)
  if (d > span * 0.995) throw new Error(`out of reach: ${tip.map(Math.round).join(",")} is ${Math.round(d)} from the shoulder, arm ${span}`)
  const toward = Math.atan2(dy, dx)
  const bend = Math.acos(Math.min(1, Math.max(-1, (arm.upper ** 2 + d * d - arm.fore ** 2) / (2 * arm.upper * d))))
  const upperWorld = toward + arm.elbow * bend
  const elbow: Point = [sx + arm.upper * Math.cos(upperWorld), sy + arm.upper * Math.sin(upperWorld)]
  const foreWorld = Math.atan2(wrist[1] - elbow[1], wrist[0] - elbow[0])
  return { lean, upper: degrees(upperWorld), fore: degrees(foreWorld - upperWorld), hand: -degrees(foreWorld) }
}
