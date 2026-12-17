// Chess rules for the scenes built at build time: a 0x88 board, legal moves
// (castling, en passant, promotion, check), SAN, and PGN reading. Everything
// here runs once, in src/build.mjs.
//
// A square is rank * 16 + file (a1 = 0, h1 = 7, a8 = 112), so `square & 0x88`
// is nonzero exactly when a step ran off the board. A piece is its type
// (PAWN to KING) times its color, 1 for White and -1 for Black.

export const PAWN = 1
export const KNIGHT = 2
export const BISHOP = 3
export const ROOK = 4
export const QUEEN = 5
export const KING = 6

// A move is one number: from, to, the promotion's type and these flags.
const CAPTURE = 1
const EN_PASSANT = 2
const CASTLE = 4
const DOUBLE = 8

const encode = (from: number, to: number, promotion: number, flags: number): number => from | (to << 7) | (promotion << 14) | (flags << 17)
export const fromOf = (move: number): number => move & 127
export const toOf = (move: number): number => (move >> 7) & 127
export const promotionOf = (move: number): number => (move >> 14) & 7
export const isCapture = (move: number): boolean => ((move >>> 17) & CAPTURE) !== 0
export const isEnPassant = (move: number): boolean => ((move >>> 17) & EN_PASSANT) !== 0
export const isCastle = (move: number): boolean => ((move >>> 17) & CASTLE) !== 0

const FILES = "abcdefgh"
const LETTERS = ["", "P", "N", "B", "R", "Q", "K"]

export function squareName(square: number): string {
  return `${FILES[square & 7] ?? "?"}${(square >> 4) + 1}`
}

export function squareOf(name: string): number {
  const file = name.charCodeAt(0) - 97
  const rank = name.charCodeAt(1) - 49
  if (name.length !== 2 || file < 0 || file > 7 || rank < 0 || rank > 7) throw new Error(`Not a square: ${name}`)
  return rank * 16 + file
}

// A piece as a letter: uppercase for White, lowercase for Black, "" for none.
export function letterOf(piece: number): string {
  const letter = LETTERS[piece > 0 ? piece : -piece] ?? ""
  return piece < 0 ? letter.toLowerCase() : letter
}

// The castling rook's squares for a king that lands on `to`.
function rookSquares(to: number): [number, number] {
  return (to & 7) === 6 ? [to + 1, to - 1] : [to - 2, to + 1]
}

// A seeded generator (mulberry32): the same seed gives the same numbers in [0, 1).
export function random(seed: number): () => number {
  let state = seed | 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Zobrist keys, two 32-bit halves, for spotting repeated positions.
const zobrist = random(0x5eed)
const word = (): number => (zobrist() * 4294967296) | 0
const PIECE_LO = Int32Array.from({ length: 13 * 128 }, word)
const PIECE_HI = Int32Array.from({ length: 13 * 128 }, word)
const CASTLING_LO = Int32Array.from({ length: 16 }, word)
const CASTLING_HI = Int32Array.from({ length: 16 }, word)
const PASSANT_LO = Int32Array.from({ length: 9 }, (_, i) => (i === 8 ? 0 : word()))
const PASSANT_HI = Int32Array.from({ length: 9 }, (_, i) => (i === 8 ? 0 : word()))
const SIDE_LO = word()
const SIDE_HI = word()

// Castling rights kept when a move touches a square: 1 White short, 2 White
// long, 4 Black short, 8 Black long.
const KEEP = new Int8Array(128).fill(15)
KEEP[0] = 15 & ~2
KEEP[7] = 15 & ~1
KEEP[4] = 15 & ~3
KEEP[112] = 15 & ~8
KEEP[119] = 15 & ~4
KEEP[116] = 15 & ~12

const KNIGHT_STEPS = [33, 31, 18, 14, -33, -31, -18, -14]
const KING_STEPS = [1, -1, 16, -16, 17, 15, -17, -15]
const BISHOP_STEPS = [17, 15, -17, -15]
const ROOK_STEPS = [1, -1, 16, -16]

export const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

export class Position {
  readonly board = new Int8Array(128)
  turn = 1
  castling = 0
  // The square a pawn just skipped, or -1.
  passant = -1
  halfmove = 0
  fullmove = 1
  // White's king square, then Black's.
  readonly kings = new Int32Array(2)
  // Every position's key since this object was made, the current one last.
  readonly keys: number[] = []
  private lo = 0
  private hi = 0
  // The en passant file as hashed: 8 when no capture is possible.
  private passantKey = 8
  private readonly undo: number[] = []

  static start(): Position {
    return Position.fromFen(START)
  }

  static fromFen(fen: string): Position {
    const position = new Position()
    const [placement = "", side = "w", castling = "-", passant = "-", halfmove = "0", fullmove = "1"] = fen.trim().split(/\s+/)
    const rows = placement.split("/")
    if (rows.length !== 8) throw new Error(`Bad FEN: ${fen}`)
    rows.forEach((row, i) => {
      let file = 0
      for (const char of row) {
        if (/\d/.test(char)) file += Number(char)
        else {
          const type = LETTERS.indexOf(char.toUpperCase())
          if (type <= 0 || file > 7) throw new Error(`Bad FEN: ${fen}`)
          const square = (7 - i) * 16 + file
          const piece = char === char.toUpperCase() ? type : -type
          position.board[square] = piece
          if (type === KING) position.kings[piece > 0 ? 0 : 1] = square
          file++
        }
      }
      if (file !== 8) throw new Error(`Bad FEN: ${fen}`)
    })
    position.turn = side === "b" ? -1 : 1
    position.castling = (castling.includes("K") ? 1 : 0) | (castling.includes("Q") ? 2 : 0) | (castling.includes("k") ? 4 : 0) | (castling.includes("q") ? 8 : 0)
    position.passant = passant === "-" ? -1 : squareOf(passant)
    position.halfmove = Number(halfmove)
    position.fullmove = Number(fullmove)
    position.passantKey = position.passant >= 0 && position.canTakePassant(position.passant - 16 * position.turn) ? position.passant & 7 : 8
    position.rehash()
    position.keys.push(position.key())
    return position
  }

  private rehash(): void {
    let lo = 0
    let hi = 0
    for (let square = 0; square < 128; square++) {
      if (square & 0x88) {
        square += 7
        continue
      }
      const piece = this.board[square] ?? 0
      if (piece === 0) continue
      lo ^= PIECE_LO[(piece + 6) * 128 + square] ?? 0
      hi ^= PIECE_HI[(piece + 6) * 128 + square] ?? 0
    }
    lo ^= (CASTLING_LO[this.castling] ?? 0) ^ (PASSANT_LO[this.passantKey] ?? 0)
    hi ^= (CASTLING_HI[this.castling] ?? 0) ^ (PASSANT_HI[this.passantKey] ?? 0)
    if (this.turn < 0) {
      lo ^= SIDE_LO
      hi ^= SIDE_HI
    }
    this.lo = lo
    this.hi = hi
  }

  // The position as one number, exact to 53 bits.
  key(): number {
    return (this.hi & 0x1fffff) * 4294967296 + (this.lo >>> 0)
  }

  // Whether the side to move has a pawn beside the pawn on `square` that just
  // moved two, so the en passant capture exists.
  private canTakePassant(square: number): boolean {
    const pawn = PAWN * this.turn
    return (!((square + 1) & 0x88) && this.board[square + 1] === pawn) || (!((square - 1) & 0x88) && this.board[square - 1] === pawn)
  }

  // Whether a piece of side `by` attacks `square`.
  attacked(square: number, by: number): boolean {
    const b = this.board
    if (by > 0) {
      if (!((square - 15) & 0x88) && b[square - 15] === PAWN) return true
      if (!((square - 17) & 0x88) && b[square - 17] === PAWN) return true
    } else {
      if (!((square + 15) & 0x88) && b[square + 15] === -PAWN) return true
      if (!((square + 17) & 0x88) && b[square + 17] === -PAWN) return true
    }
    const knight = KNIGHT * by
    for (const step of KNIGHT_STEPS) {
      const at = square + step
      if (!(at & 0x88) && b[at] === knight) return true
    }
    const king = KING * by
    for (const step of KING_STEPS) {
      const at = square + step
      if (!(at & 0x88) && b[at] === king) return true
    }
    const rook = ROOK * by
    const bishop = BISHOP * by
    const queen = QUEEN * by
    for (const step of ROOK_STEPS) {
      for (let at = square + step; !(at & 0x88); at += step) {
        const piece = b[at] ?? 0
        if (piece === 0) continue
        if (piece === rook || piece === queen) return true
        break
      }
    }
    for (const step of BISHOP_STEPS) {
      for (let at = square + step; !(at & 0x88); at += step) {
        const piece = b[at] ?? 0
        if (piece === 0) continue
        if (piece === bishop || piece === queen) return true
        break
      }
    }
    return false
  }

  inCheck(): boolean {
    return this.attacked(this.kings[this.turn > 0 ? 0 : 1] ?? 0, -this.turn)
  }

  // After make(): whether the side that just moved left its king attacked.
  illegal(): boolean {
    return this.attacked(this.kings[this.turn > 0 ? 1 : 0] ?? 0, this.turn)
  }

  // Pseudo-legal moves into `out`, returning how many. With `quiet` false,
  // only captures and promotions to a queen, for the engine's quiescence.
  generate(out: Int32Array, quiet: boolean): number {
    const b = this.board
    const side = this.turn
    let n = 0
    const promote = (from: number, to: number, flags: number): void => {
      out[n++] = encode(from, to, QUEEN, flags)
      if (!quiet) return
      out[n++] = encode(from, to, KNIGHT, flags)
      out[n++] = encode(from, to, ROOK, flags)
      out[n++] = encode(from, to, BISHOP, flags)
    }
    for (let from = 0; from < 128; from++) {
      if (from & 0x88) {
        from += 7
        continue
      }
      const piece = b[from] ?? 0
      if (piece === 0 || (piece > 0) !== (side > 0)) continue
      const type = piece * side
      if (type === PAWN) {
        const up = 16 * side
        const rank = from >> 4
        const promoting = rank === (side > 0 ? 6 : 1)
        const one = from + up
        if (b[one] === 0) {
          if (promoting) promote(from, one, 0)
          else if (quiet) {
            out[n++] = encode(from, one, 0, 0)
            if (rank === (side > 0 ? 1 : 6) && b[one + up] === 0) out[n++] = encode(from, one + up, 0, DOUBLE)
          }
        }
        for (let diagonal = up - 1; diagonal <= up + 1; diagonal += 2) {
          const to = from + diagonal
          if (to & 0x88) continue
          const target = b[to] ?? 0
          if (target * side < 0) {
            if (promoting) promote(from, to, CAPTURE)
            else out[n++] = encode(from, to, 0, CAPTURE)
          } else if (to === this.passant) out[n++] = encode(from, to, 0, CAPTURE | EN_PASSANT)
        }
      } else if (type === KNIGHT || type === KING) {
        const steps = type === KNIGHT ? KNIGHT_STEPS : KING_STEPS
        for (const step of steps) {
          const to = from + step
          if (to & 0x88) continue
          const target = b[to] ?? 0
          if (target === 0) {
            if (quiet) out[n++] = encode(from, to, 0, 0)
          } else if (target * side < 0) out[n++] = encode(from, to, 0, CAPTURE)
        }
        if (type === KING && quiet) n = this.castles(out, n, from)
      } else {
        const lines = type === BISHOP ? BISHOP_STEPS : type === ROOK ? ROOK_STEPS : KING_STEPS
        for (const step of lines) {
          for (let to = from + step; !(to & 0x88); to += step) {
            const target = b[to] ?? 0
            if (target === 0) {
              if (quiet) out[n++] = encode(from, to, 0, 0)
              continue
            }
            if (target * side < 0) out[n++] = encode(from, to, 0, CAPTURE)
            break
          }
        }
      }
    }
    return n
  }

  private castles(out: Int32Array, n: number, from: number): number {
    const b = this.board
    const side = this.turn
    const home = side > 0 ? 4 : 116
    if (from !== home) return n
    const short = side > 0 ? 1 : 4
    const long = side > 0 ? 2 : 8
    const rook = ROOK * side
    if (this.castling & short && b[home + 1] === 0 && b[home + 2] === 0 && b[home + 3] === rook) {
      if (!this.attacked(home, -side) && !this.attacked(home + 1, -side) && !this.attacked(home + 2, -side)) out[n++] = encode(home, home + 2, 0, CASTLE)
    }
    if (this.castling & long && b[home - 1] === 0 && b[home - 2] === 0 && b[home - 3] === 0 && b[home - 4] === rook) {
      if (!this.attacked(home, -side) && !this.attacked(home - 1, -side) && !this.attacked(home - 2, -side)) out[n++] = encode(home, home - 2, 0, CASTLE)
    }
    return n
  }

  make(move: number): void {
    const from = move & 127
    const to = (move >> 7) & 127
    const promotion = (move >> 14) & 7
    const flags = move >>> 17
    const b = this.board
    const side = this.turn
    const piece = b[from] ?? 0
    const takenAt = flags & EN_PASSANT ? to - 16 * side : to
    const taken = b[takenAt] ?? 0
    this.undo.push(move, taken, this.castling, this.passant, this.halfmove, this.lo, this.hi, this.passantKey)
    let lo = this.lo ^ (PIECE_LO[(piece + 6) * 128 + from] ?? 0)
    let hi = this.hi ^ (PIECE_HI[(piece + 6) * 128 + from] ?? 0)
    if (taken !== 0) {
      lo ^= PIECE_LO[(taken + 6) * 128 + takenAt] ?? 0
      hi ^= PIECE_HI[(taken + 6) * 128 + takenAt] ?? 0
      b[takenAt] = 0
    }
    const placed = promotion ? promotion * side : piece
    b[from] = 0
    b[to] = placed
    lo ^= PIECE_LO[(placed + 6) * 128 + to] ?? 0
    hi ^= PIECE_HI[(placed + 6) * 128 + to] ?? 0
    if (flags & CASTLE) {
      const [rookFrom, rookTo] = rookSquares(to)
      const rook = b[rookFrom] ?? 0
      b[rookFrom] = 0
      b[rookTo] = rook
      lo ^= (PIECE_LO[(rook + 6) * 128 + rookFrom] ?? 0) ^ (PIECE_LO[(rook + 6) * 128 + rookTo] ?? 0)
      hi ^= (PIECE_HI[(rook + 6) * 128 + rookFrom] ?? 0) ^ (PIECE_HI[(rook + 6) * 128 + rookTo] ?? 0)
    }
    if (piece === KING * side) this.kings[side > 0 ? 0 : 1] = to
    lo ^= CASTLING_LO[this.castling] ?? 0
    hi ^= CASTLING_HI[this.castling] ?? 0
    this.castling &= (KEEP[from] ?? 15) & (KEEP[to] ?? 15)
    lo ^= CASTLING_LO[this.castling] ?? 0
    hi ^= CASTLING_HI[this.castling] ?? 0
    lo ^= PASSANT_LO[this.passantKey] ?? 0
    hi ^= PASSANT_HI[this.passantKey] ?? 0
    this.turn = -side
    if (flags & DOUBLE) {
      this.passant = (from + to) >> 1
      this.passantKey = this.canTakePassant(to) ? to & 7 : 8
    } else {
      this.passant = -1
      this.passantKey = 8
    }
    lo ^= (PASSANT_LO[this.passantKey] ?? 0) ^ SIDE_LO
    hi ^= (PASSANT_HI[this.passantKey] ?? 0) ^ SIDE_HI
    this.halfmove = piece === PAWN * side || taken !== 0 ? 0 : this.halfmove + 1
    if (side < 0) this.fullmove++
    this.lo = lo
    this.hi = hi
    this.keys.push(this.key())
  }

  unmake(): void {
    const u = this.undo
    const at = u.length - 8
    if (at < 0) throw new Error("Nothing to unmake")
    const move = u[at] ?? 0
    const taken = u[at + 1] ?? 0
    this.castling = u[at + 2] ?? 0
    this.passant = u[at + 3] ?? -1
    this.halfmove = u[at + 4] ?? 0
    this.lo = u[at + 5] ?? 0
    this.hi = u[at + 6] ?? 0
    this.passantKey = u[at + 7] ?? 8
    u.length = at
    this.keys.pop()
    const from = move & 127
    const to = (move >> 7) & 127
    const promotion = (move >> 14) & 7
    const flags = move >>> 17
    const side = -this.turn
    this.turn = side
    if (side < 0) this.fullmove--
    const b = this.board
    const piece = promotion ? PAWN * side : (b[to] ?? 0)
    b[from] = piece
    if (flags & EN_PASSANT) {
      b[to] = 0
      b[to - 16 * side] = taken
    } else b[to] = taken
    if (flags & CASTLE) {
      const [rookFrom, rookTo] = rookSquares(to)
      b[rookFrom] = b[rookTo] ?? 0
      b[rookTo] = 0
    }
    if (piece === KING * side) this.kings[side > 0 ? 0 : 1] = from
  }

  legalMoves(): number[] {
    const buffer = new Int32Array(256)
    const n = this.generate(buffer, true)
    const legal: number[] = []
    for (let i = 0; i < n; i++) {
      const move = buffer[i] ?? 0
      this.make(move)
      if (!this.illegal()) legal.push(move)
      this.unmake()
    }
    return legal
  }

  // How many times the current position has stood on the board, counting now.
  repetitions(): number {
    const keys = this.keys
    const last = keys.length - 1
    const now = keys[last]
    let count = 1
    for (let i = last - 2; i >= 0 && i >= last - this.halfmove; i -= 2) if (keys[i] === now) count++
    return count
  }

  // Neither side can mate: bare kings, one minor piece, or bishops all on one color.
  insufficientMaterial(): boolean {
    let minors = 0
    let bishopColors = 0
    let knights = 0
    for (let square = 0; square < 128; square++) {
      if (square & 0x88) {
        square += 7
        continue
      }
      const type = Math.abs(this.board[square] ?? 0)
      if (type === 0 || type === KING) continue
      if (type === PAWN || type === ROOK || type === QUEEN) return false
      minors++
      if (type === KNIGHT) knights++
      else bishopColors |= ((square >> 4) + (square & 7)) % 2 === 0 ? 1 : 2
    }
    return minors <= 1 || (knights === 0 && bishopColors !== 3)
  }

  uci(move: number): string {
    const promotion = promotionOf(move)
    return squareName(fromOf(move)) + squareName(toOf(move)) + (promotion ? (LETTERS[promotion] ?? "").toLowerCase() : "")
  }

  // The legal move written `text` in UCI, or undefined.
  fromUci(text: string, legal: readonly number[] = this.legalMoves()): number | undefined {
    return legal.find(move => this.uci(move) === text)
  }

  san(move: number, legal: readonly number[] = this.legalMoves()): string {
    const from = fromOf(move)
    const to = toOf(move)
    const type = Math.abs(this.board[from] ?? 0)
    const promotion = promotionOf(move)
    let text: string
    if (isCastle(move)) text = (to & 7) === 6 ? "O-O" : "O-O-O"
    else if (type === PAWN) text = (isCapture(move) ? `${FILES[from & 7] ?? ""}x` : "") + squareName(to) + (promotion ? `=${LETTERS[promotion] ?? ""}` : "")
    else {
      const rivals = legal.filter(other => other !== move && toOf(other) === to && Math.abs(this.board[fromOf(other)] ?? 0) === type)
      let which = ""
      if (rivals.length > 0) {
        const name = squareName(from)
        if (!rivals.some(other => (fromOf(other) & 7) === (from & 7))) which = name[0] ?? ""
        else if (!rivals.some(other => fromOf(other) >> 4 === from >> 4)) which = name[1] ?? ""
        else which = name
      }
      text = (LETTERS[type] ?? "") + which + (isCapture(move) ? "x" : "") + squareName(to)
    }
    this.make(move)
    if (this.inCheck()) text += this.legalMoves().length === 0 ? "#" : "+"
    this.unmake()
    return text
  }

  // The legal move a SAN token names (annotations and check marks ignored).
  fromSan(token: string, legal: readonly number[] = this.legalMoves()): number {
    const text = token.replace(/[+#!?]+$/, "").replace(/0/g, "O")
    if (text === "O-O" || text === "O-O-O") {
      const file = text === "O-O" ? 6 : 2
      const found = legal.find(move => isCastle(move) && (toOf(move) & 7) === file)
      if (found === undefined) throw new Error(`Illegal castling: ${token}`)
      return found
    }
    const match = /^([NBRQK])?([a-h])?([1-8])?x?([a-h][1-8])(?:=?([NBRQ]))?$/.exec(text)
    if (!match) throw new Error(`Not a move: ${token}`)
    const [, letter, file, rank, target = "", promoted] = match
    const type = letter ? LETTERS.indexOf(letter) : PAWN
    const to = squareOf(target)
    const promotion = promoted ? LETTERS.indexOf(promoted) : 0
    const found = legal.filter(move => {
      const from = fromOf(move)
      if (toOf(move) !== to || Math.abs(this.board[from] ?? 0) !== type || promotionOf(move) !== promotion) return false
      if (file && FILES[from & 7] !== file) return false
      if (rank && String((from >> 4) + 1) !== rank) return false
      return true
    })
    if (found.length !== 1 || found[0] === undefined) throw new Error(`${found.length === 0 ? "Illegal" : "Ambiguous"} move: ${token}`)
    return found[0]
  }

  // The board as rows of letters, rank 8 first, file a first in each row.
  rows(): string[][] {
    const rows: string[][] = []
    for (let rank = 7; rank >= 0; rank--) {
      const row: string[] = []
      for (let file = 0; file < 8; file++) row.push(letterOf(this.board[rank * 16 + file] ?? 0))
      rows.push(row)
    }
    return rows
  }
}

// A PGN's tags and its moves as SAN, without comments, variations,
// annotations, move numbers or the result.
export function readPgn(text: string): { tags: Record<string, string>; sans: string[] } {
  const tags: Record<string, string> = {}
  for (const match of text.matchAll(/^\s*\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/gm)) tags[match[1] ?? ""] = (match[2] ?? "").replace(/\\(.)/g, "$1")
  let body = text.replace(/^\s*\[.*\]\s*$/gm, " ").replace(/\{[^}]*\}/g, " ").replace(/;[^\n]*/g, " ")
  for (let before = ""; before !== body; ) {
    before = body
    body = body.replace(/\([^()]*\)/g, " ")
  }
  const sans = body
    .replace(/\$\d+/g, " ")
    .split(/\s+/)
    .map(token => token.replace(/^\d+\.+/, ""))
    .filter(token => token !== "" && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(token))
  return { tags, sans }
}

// A game's SAN moves from the start, as UCI. Throws on the first illegal one.
export function sanToUci(sans: readonly string[]): string[] {
  const position = Position.start()
  return sans.map((san, i) => {
    let move: number
    try {
      move = position.fromSan(san)
    } catch (error) {
      throw new Error(`Move ${Math.floor(i / 2) + 1}${i % 2 ? "..." : "."} ${san}: ${(error as Error).message}`)
    }
    const text = position.uci(move)
    position.make(move)
    return text
  })
}
