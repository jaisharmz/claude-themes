import { Position, fromOf, isCapture, isCastle, isEnPassant, letterOf, promotionOf, squareName, toOf } from "../../chess/chess"

// What a Grandmasters game is, and the rules that turn its moves into boards:
// pure, with no file reading, so the hooks draw a chosen game at run time
// with the same code the build uses (games.ts reads the build's games).

export type PlayerId = "magnus" | "fabi" | "hikaru" | "vishy" | "gukesh" | "ding" | "kasparov" | "judit" | "messi" | "ronaldo"
export type Result = "1-0" | "0-1" | "1/2-1/2"
export type ChessGame = { id: string; white: PlayerId; black: PlayerId; event: string; year: number; source: "real" | "engine"; moves: readonly string[]; result: Result; ending: string; show?: readonly [number, number] }
export type Piece = "" | "P" | "N" | "B" | "R" | "Q" | "K" | "p" | "n" | "b" | "r" | "q" | "k"
export type Move = { from: string; to: string; piece: Piece; captured?: Piece; capturedOn?: string; promotion?: Piece; rook?: { from: string; to: string }; check: boolean; san: string }

export const PLAYERS: Record<PlayerId, { name: string; short: string }> = {
  magnus: { name: "Magnus Carlsen", short: "Carlsen" },
  fabi: { name: "Fabiano Caruana", short: "Caruana" },
  hikaru: { name: "Hikaru Nakamura", short: "Nakamura" },
  vishy: { name: "Viswanathan Anand", short: "Anand" },
  gukesh: { name: "Gukesh Dommaraju", short: "Gukesh" },
  ding: { name: "Ding Liren", short: "Ding" },
  kasparov: { name: "Garry Kasparov", short: "Kasparov" },
  judit: { name: "Judit Polgár", short: "Polgár" },
  messi: { name: "Lionel Messi", short: "Messi" },
  ronaldo: { name: "Cristiano Ronaldo", short: "Ronaldo" },
}

export function round(value: number): string {
  return value.toFixed(2).replace(/\.?0+$/, "") || "0"
}

// The boards before and after every move. A board is eight rows, rank 8
// first, each row file a first, as White sees it: board[0][0] is a8 and
// board[7][7] is h1. Uppercase is White, lowercase Black, "" an empty square.
export function replay(moves: readonly string[]): { boards: Piece[][][]; moves: Move[] } {
  const position = Position.start()
  const boards: Piece[][][] = [position.rows() as Piece[][]]
  const played: Move[] = []
  moves.forEach((text, i) => {
    const legal = position.legalMoves()
    const move = position.fromUci(text, legal)
    if (move === undefined) throw new Error(`Move ${i + 1}, ${text}, is not legal after ${moves.slice(0, i).join(" ") || "the start"}`)
    const from = fromOf(move)
    const to = toOf(move)
    const side = position.turn
    const entry: Move = { from: squareName(from), to: squareName(to), piece: letterOf(position.board[from] ?? 0) as Piece, check: false, san: position.san(move, legal) }
    if (isCapture(move)) {
      const at = isEnPassant(move) ? to - 16 * side : to
      entry.captured = letterOf(position.board[at] ?? 0) as Piece
      entry.capturedOn = squareName(at)
    }
    const promotion = promotionOf(move)
    if (promotion) entry.promotion = letterOf(promotion * side) as Piece
    if (isCastle(move)) entry.rook = (to & 7) === 6 ? { from: squareName(to + 1), to: squareName(to - 1) } : { from: squareName(to - 2), to: squareName(to + 1) }
    position.make(move)
    entry.check = position.inCheck()
    played.push(entry)
    boards.push(position.rows() as Piece[][])
  })
  return { boards, moves: played }
}

// How a whole game ended, read from its last position and its result. A
// board that shows mate or stalemate must agree with the result.
export function endingOf(moves: readonly string[], result: Result): string {
  const position = Position.start()
  for (const text of moves) {
    const move = position.fromUci(text)
    if (move === undefined) throw new Error(`Illegal move ${text}`)
    position.make(move)
  }
  if (position.legalMoves().length === 0) {
    const mate = position.inCheck()
    const want = !mate ? "1/2-1/2" : position.turn > 0 ? "0-1" : "1-0"
    if (result !== want) throw new Error(`The board shows ${mate ? "mate" : "stalemate"} but the result is ${result}`)
    return mate ? "mate" : "stalemate"
  }
  if (result !== "1/2-1/2") return "resigns"
  if (position.repetitions() >= 3) return "draw by repetition"
  if (position.halfmove >= 100) return "draw by the fifty-move rule"
  if (position.insufficientMaterial()) return "draw by insufficient material"
  return "draw agreed"
}

// Every real game keeps all its moves. One longer than LONG plies also gets
// `show`, the half-open ply range worth animating: its last WINDOW plies or
// so, starting on a White move, so the finish is in it. A scene replays from
// the start and fast-forwards silently to show[0].
const LONG = 90
const WINDOW = 70
export const showOf = (plies: number): readonly [number, number] | undefined => (plies > LONG ? [Math.max(0, plies - WINDOW) & ~1, plies] : undefined)
