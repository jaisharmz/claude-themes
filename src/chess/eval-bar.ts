// The evaluation bar's scale, with no imports, so the hooks can draw a bar
// without loading the evaluations' cache (src/chess/evals.ts reads that).
//
// Evaluations are centipawns from White's side; a forced mate is
// ±(MATE - plies to mate), so a mate on the board is ±MATE. whiteShare(cp) is
// how much of the bar is White's, 0 to 1, on the curve Lichess draws its bar
// with.

export const MATE = 10000

// Lichess's cloud evaluation of the standard starting position (depth 75,
// Dec 12, 2026), for a bar before the first move.
export const START_CP = 19

export function whiteShare(cp: number): number {
  if (cp >= MATE - 1000) return 1
  if (cp <= -(MATE - 1000)) return 0
  return 1 / (1 + Math.exp(-0.00368208 * cp))
}
