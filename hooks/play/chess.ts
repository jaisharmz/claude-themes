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

// Chess against an engine of its own, drawn in text cells. The rules are
// whole (castling, en passant, promotion with a choice, check, mate,
// stalemate, the fifty-move rule, threefold repetition and bare kings), and
// the engine is an alpha-beta search over material and piece-square tables,
// with a capture search at the leaves, deepened one ply at a time.
//
// A surface module runs on the drawing thread, so the search is cut into
// slices of a few milliseconds, one a tick. A slice that runs out unwinds and
// the next starts the same depth again: everything the last one finished is
// in the transposition table, so it walks straight back to where it stopped.
// The engine plays the best move of the deepest depth it finished, after two
// seconds at most.
//
// The board borrows the colours of the backdrop the person came from
// (props.scene), and the game picks up from the position that backdrop shows
// when the pane hands one in (props.start, from hooks/play/start.ts). The
// person plays the side to move there.

// ---------- The rules ----------

export const PAWN = 1
export const KNIGHT = 2
export const BISHOP = 3
export const ROOK = 4
export const QUEEN = 5
export const KING = 6

export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

// A move is one number: from and to (0x88 squares), the piece promoted to,
// and what kind of move it is.
const CAPTURE = 1
const PASSANT = 2
const CASTLE = 4
const DOUBLE = 8

const encode = (from: number, to: number, promotion: number, flags: number) => from | (to << 7) | (promotion << 14) | (flags << 17)
export const fromOf = (move: number): number => move & 127
export const toOf = (move: number): number => (move >> 7) & 127
export const promotionOf = (move: number): number => (move >> 14) & 7
const flagsOf = (move: number) => move >>> 17

const KNIGHT_STEPS = [33, 31, 18, 14, -33, -31, -18, -14]
const KING_STEPS = [1, -1, 16, -16, 15, 17, -15, -17]
const DIAGONALS = [15, 17, -15, -17]
const LINES = [1, -1, 16, -16]

// The castling rights a square keeps when a piece leaves it or lands on it:
// 1 White short, 2 White long, 4 Black short, 8 Black long.
const KEEP = new Int8Array(128).fill(15)
KEEP[0] = 13
KEEP[4] = 12
KEEP[7] = 14
KEEP[112] = 7
KEEP[116] = 3
KEEP[119] = 11

const FILES = "abcdefgh"
const LETTERS = ["", "", "N", "B", "R", "Q", "K"]
const FEN_LETTERS = " pnbrqk"

export const nameOf = (square: number): string => `${FILES.charAt(square & 7)}${(square >> 4) + 1}`
// The person's squares are 0 (a1) to 63 (h8); the engine's are 0x88.
export const to88 = (square: number): number => ((square >> 3) << 4) | (square & 7)
export const to64 = (square: number): number => ((square >> 4) << 3) | (square & 7)

// Zobrist keys in two 32-bit halves, from a fixed seed so a key means the
// same position in every run.
function mulberry(seed: number): () => number {
  let state = seed | 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), state | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return (t ^ (t >>> 14)) | 0
  }
}
const keyRandom = mulberry(1851)
const PIECE_HI = Int32Array.from({ length: 13 * 128 }, () => keyRandom())
const PIECE_LO = Int32Array.from({ length: 13 * 128 }, () => keyRandom())
const RIGHTS_HI = Int32Array.from({ length: 16 }, () => keyRandom())
const RIGHTS_LO = Int32Array.from({ length: 16 }, () => keyRandom())
const PASSANT_HI = Int32Array.from({ length: 8 }, () => keyRandom())
const PASSANT_LO = Int32Array.from({ length: 8 }, () => keyRandom())
const SIDE_HI = keyRandom()
const SIDE_LO = keyRandom()
const pieceKey = (piece: number, square: number) => (piece + 6) * 128 + square

// Plies one game and its search can hold.
const STACK = 2048

export class Position {
  board = new Int8Array(128)
  turn = 1
  castling = 0
  passant = -1
  halfmove = 0
  fullmove = 1
  // The kings' squares, White's then Black's.
  kings = new Int32Array(2)
  hi = 0
  lo = 0
  // Moves made since the position was read, and what each one undoes to.
  ply = 0
  history = new Int32Array(STACK)
  takenStack = new Int8Array(STACK)
  rightsStack = new Int8Array(STACK)
  passantStack = new Int16Array(STACK)
  clockStack = new Int16Array(STACK)
  hiStack = new Int32Array(STACK)
  loStack = new Int32Array(STACK)

  static fromFen(fen: string): Position {
    const position = new Position()
    const [placement = "", side = "w", rights = "-", passant = "-", halfmove = "0", fullmove = "1"] = fen.trim().split(/\s+/)
    const rows = placement.split("/")
    if (rows.length !== 8) throw new Error(`not a FEN: ${fen}`)
    rows.forEach((row, index) => {
      const rank = 7 - index
      let file = 0
      for (const letter of row) {
        if (/[1-8]/.test(letter)) {
          file += Number(letter)
          continue
        }
        const type = FEN_LETTERS.indexOf(letter.toLowerCase())
        if (type <= 0 || file > 7) throw new Error(`not a FEN: ${fen}`)
        const piece = letter === letter.toUpperCase() ? type : -type
        position.board[rank * 16 + file] = piece
        if (type === KING) position.kings[piece > 0 ? 0 : 1] = rank * 16 + file
        file++
      }
      if (file !== 8) throw new Error(`not a FEN: ${fen}`)
    })
    if (side !== "w" && side !== "b") throw new Error(`not a FEN: ${fen}`)
    position.turn = side === "w" ? 1 : -1
    let castling = 0
    if (rights.includes("K") && position.board[4] === KING && position.board[7] === ROOK) castling |= 1
    if (rights.includes("Q") && position.board[4] === KING && position.board[0] === ROOK) castling |= 2
    if (rights.includes("k") && position.board[116] === -KING && position.board[119] === -ROOK) castling |= 4
    if (rights.includes("q") && position.board[116] === -KING && position.board[112] === -ROOK) castling |= 8
    position.castling = castling
    position.passant = /^[a-h][36]$/.test(passant) ? (Number(passant.charAt(1)) - 1) * 16 + FILES.indexOf(passant.charAt(0)) : -1
    position.halfmove = Math.max(0, Number(halfmove) || 0)
    position.fullmove = Math.max(1, Number(fullmove) || 1)
    if (position.board.filter(piece => piece === KING).length !== 1 || position.board.filter(piece => piece === -KING).length !== 1) throw new Error(`not a FEN: ${fen}`)
    position.rehash()
    return position
  }

  static start(): Position {
    return Position.fromFen(START_FEN)
  }

  clone(): Position {
    const copy = new Position()
    copy.board.set(this.board)
    copy.turn = this.turn
    copy.castling = this.castling
    copy.passant = this.passant
    copy.halfmove = this.halfmove
    copy.fullmove = this.fullmove
    copy.kings.set(this.kings)
    copy.hi = this.hi
    copy.lo = this.lo
    copy.ply = this.ply
    copy.history.set(this.history)
    copy.takenStack.set(this.takenStack)
    copy.rightsStack.set(this.rightsStack)
    copy.passantStack.set(this.passantStack)
    copy.clockStack.set(this.clockStack)
    copy.hiStack.set(this.hiStack)
    copy.loStack.set(this.loStack)
    return copy
  }

  private rehash(): void {
    let hi = 0
    let lo = 0
    for (let square = 0; square < 128; square++) {
      if (square & 0x88) {
        square += 7
        continue
      }
      const piece = this.board[square] ?? 0
      if (piece === 0) continue
      hi ^= PIECE_HI[pieceKey(piece, square)] ?? 0
      lo ^= PIECE_LO[pieceKey(piece, square)] ?? 0
    }
    hi ^= RIGHTS_HI[this.castling] ?? 0
    lo ^= RIGHTS_LO[this.castling] ?? 0
    if (this.passant >= 0) {
      hi ^= PASSANT_HI[this.passant & 7] ?? 0
      lo ^= PASSANT_LO[this.passant & 7] ?? 0
    }
    if (this.turn < 0) {
      hi ^= SIDE_HI
      lo ^= SIDE_LO
    }
    this.hi = hi
    this.lo = lo
  }

  // The position as one number of 53 bits, for the transposition table.
  key(): number {
    return (this.hi & 0x1fffff) * 4294967296 + (this.lo >>> 0)
  }

  fen(): string {
    const rows: string[] = []
    for (let rank = 7; rank >= 0; rank--) {
      let row = ""
      let empty = 0
      for (let file = 0; file < 8; file++) {
        const piece = this.board[rank * 16 + file] ?? 0
        if (piece === 0) {
          empty++
          continue
        }
        if (empty > 0) row += String(empty)
        empty = 0
        const letter = FEN_LETTERS.charAt(Math.abs(piece))
        row += piece > 0 ? letter.toUpperCase() : letter
      }
      if (empty > 0) row += String(empty)
      rows.push(row)
    }
    const rights = `${this.castling & 1 ? "K" : ""}${this.castling & 2 ? "Q" : ""}${this.castling & 4 ? "k" : ""}${this.castling & 8 ? "q" : ""}` || "-"
    return `${rows.join("/")} ${this.turn > 0 ? "w" : "b"} ${rights} ${this.passant >= 0 ? nameOf(this.passant) : "-"} ${this.halfmove} ${this.fullmove}`
  }

  attacked(square: number, by: number): boolean {
    const board = this.board
    const pawn = PAWN * by
    let from = square - 16 * by - 1
    if (!(from & 0x88) && board[from] === pawn) return true
    from = square - 16 * by + 1
    if (!(from & 0x88) && board[from] === pawn) return true
    const knight = KNIGHT * by
    const king = KING * by
    for (let i = 0; i < 8; i++) {
      from = square + (KNIGHT_STEPS[i] ?? 0)
      if (!(from & 0x88) && board[from] === knight) return true
      from = square + (KING_STEPS[i] ?? 0)
      if (!(from & 0x88) && board[from] === king) return true
    }
    const bishop = BISHOP * by
    const rook = ROOK * by
    const queen = QUEEN * by
    for (let i = 0; i < 4; i++) {
      const ray = DIAGONALS[i] ?? 0
      from = square + ray
      while (!(from & 0x88)) {
        const piece = board[from] ?? 0
        if (piece !== 0) {
          if (piece === bishop || piece === queen) return true
          break
        }
        from += ray
      }
      const line = LINES[i] ?? 0
      from = square + line
      while (!(from & 0x88)) {
        const piece = board[from] ?? 0
        if (piece !== 0) {
          if (piece === rook || piece === queen) return true
          break
        }
        from += line
      }
    }
    return false
  }

  inCheck(): boolean {
    return this.attacked(this.kings[this.turn > 0 ? 0 : 1] ?? 0, -this.turn)
  }

  // After make(): whether the side that moved left its own king safe.
  isLegal(): boolean {
    return !this.attacked(this.kings[this.turn > 0 ? 1 : 0] ?? 0, this.turn)
  }

  // Every move by the rules of how pieces move, into `out` from `at`; with
  // `captures`, only captures and promotions to a queen. Returns how many.
  generate(out: Int32Array, at: number, captures: boolean): number {
    const board = this.board
    const turn = this.turn
    let n = at
    for (let square = 0; square < 128; square++) {
      if (square & 0x88) {
        square += 7
        continue
      }
      const piece = (board[square] ?? 0) * turn
      if (piece <= 0) continue
      if (piece === PAWN) {
        const step = 16 * turn
        const one = square + step
        const rank = one >> 4
        const last = rank === 7 || rank === 0
        if (board[one] === 0) {
          if (last) {
            out[n++] = encode(square, one, QUEEN, 0)
            if (!captures) {
              out[n++] = encode(square, one, ROOK, 0)
              out[n++] = encode(square, one, BISHOP, 0)
              out[n++] = encode(square, one, KNIGHT, 0)
            }
          } else if (!captures) {
            out[n++] = encode(square, one, 0, 0)
            const home = turn > 0 ? square >> 4 === 1 : square >> 4 === 6
            if (home && board[one + step] === 0) out[n++] = encode(square, one + step, 0, DOUBLE)
          }
        }
        for (let side = -1; side <= 1; side += 2) {
          const to = one + side
          if (to & 0x88) continue
          if ((board[to] ?? 0) * turn < 0) {
            if (last) {
              out[n++] = encode(square, to, QUEEN, CAPTURE)
              if (!captures) {
                out[n++] = encode(square, to, ROOK, CAPTURE)
                out[n++] = encode(square, to, BISHOP, CAPTURE)
                out[n++] = encode(square, to, KNIGHT, CAPTURE)
              }
            } else out[n++] = encode(square, to, 0, CAPTURE)
          } else if (to === this.passant) out[n++] = encode(square, to, 0, CAPTURE | PASSANT)
        }
        continue
      }
      if (piece === KNIGHT || piece === KING) {
        const steps = piece === KNIGHT ? KNIGHT_STEPS : KING_STEPS
        for (let i = 0; i < 8; i++) {
          const to = square + (steps[i] ?? 0)
          if (to & 0x88) continue
          const target = (board[to] ?? 0) * turn
          if (target > 0) continue
          if (target < 0) out[n++] = encode(square, to, 0, CAPTURE)
          else if (!captures) out[n++] = encode(square, to, 0, 0)
        }
        if (piece === KING && !captures) n = this.castles(out, n, square)
        continue
      }
      const rays = piece === BISHOP ? DIAGONALS : piece === ROOK ? LINES : KING_STEPS
      for (let i = 0; i < rays.length; i++) {
        const ray = rays[i] ?? 0
        let to = square + ray
        while (!(to & 0x88)) {
          const target = (board[to] ?? 0) * turn
          if (target > 0) break
          if (target < 0) {
            out[n++] = encode(square, to, 0, CAPTURE)
            break
          }
          if (!captures) out[n++] = encode(square, to, 0, 0)
          to += ray
        }
      }
    }
    return n - at
  }

  // The king may not castle out of, through or into check.
  private castles(out: Int32Array, n: number, square: number): number {
    const board = this.board
    if (this.turn > 0 && square === 4) {
      if (this.castling & 1 && board[5] === 0 && board[6] === 0 && board[7] === ROOK && !this.attacked(4, -1) && !this.attacked(5, -1) && !this.attacked(6, -1)) out[n++] = encode(4, 6, 0, CASTLE)
      if (this.castling & 2 && board[3] === 0 && board[2] === 0 && board[1] === 0 && board[0] === ROOK && !this.attacked(4, -1) && !this.attacked(3, -1) && !this.attacked(2, -1)) out[n++] = encode(4, 2, 0, CASTLE)
    }
    if (this.turn < 0 && square === 116) {
      if (this.castling & 4 && board[117] === 0 && board[118] === 0 && board[119] === -ROOK && !this.attacked(116, 1) && !this.attacked(117, 1) && !this.attacked(118, 1)) out[n++] = encode(116, 118, 0, CASTLE)
      if (this.castling & 8 && board[115] === 0 && board[114] === 0 && board[113] === 0 && board[112] === -ROOK && !this.attacked(116, 1) && !this.attacked(115, 1) && !this.attacked(114, 1)) out[n++] = encode(116, 114, 0, CASTLE)
    }
    return n
  }

  private toggle(piece: number, square: number): void {
    const index = pieceKey(piece, square)
    this.hi ^= PIECE_HI[index] ?? 0
    this.lo ^= PIECE_LO[index] ?? 0
  }

  make(move: number): void {
    const board = this.board
    const from = fromOf(move)
    const to = toOf(move)
    const flags = flagsOf(move)
    const promotion = promotionOf(move)
    const turn = this.turn
    const piece = board[from] ?? 0
    const at = flags & PASSANT ? to - 16 * turn : to
    const taken = board[at] ?? 0
    const ply = this.ply
    this.history[ply] = move
    this.takenStack[ply] = taken
    this.rightsStack[ply] = this.castling
    this.passantStack[ply] = this.passant
    this.clockStack[ply] = this.halfmove
    this.hiStack[ply] = this.hi
    this.loStack[ply] = this.lo
    this.ply = ply + 1

    this.toggle(piece, from)
    if (taken !== 0) {
      this.toggle(taken, at)
      board[at] = 0
    }
    const landed = promotion ? promotion * turn : piece
    this.toggle(landed, to)
    board[to] = landed
    board[from] = 0
    if (flags & CASTLE) {
      const rookFrom = to > from ? from + 3 : from - 4
      const rookTo = to > from ? from + 1 : from - 1
      const rook = board[rookFrom] ?? 0
      this.toggle(rook, rookFrom)
      this.toggle(rook, rookTo)
      board[rookTo] = rook
      board[rookFrom] = 0
    }
    if (piece === KING * turn) this.kings[turn > 0 ? 0 : 1] = to

    this.hi ^= RIGHTS_HI[this.castling] ?? 0
    this.lo ^= RIGHTS_LO[this.castling] ?? 0
    this.castling &= (KEEP[from] ?? 15) & (KEEP[to] ?? 15)
    this.hi ^= RIGHTS_HI[this.castling] ?? 0
    this.lo ^= RIGHTS_LO[this.castling] ?? 0

    if (this.passant >= 0) {
      this.hi ^= PASSANT_HI[this.passant & 7] ?? 0
      this.lo ^= PASSANT_LO[this.passant & 7] ?? 0
    }
    this.passant = -1
    // A square to take en passant on only when a pawn stands ready to, so a
    // double step nobody can answer does not make the position a new one.
    if (flags & DOUBLE) {
      const enemy = -PAWN * turn
      if ((!((to - 1) & 0x88) && board[to - 1] === enemy) || (!((to + 1) & 0x88) && board[to + 1] === enemy)) {
        this.passant = from + 16 * turn
        this.hi ^= PASSANT_HI[this.passant & 7] ?? 0
        this.lo ^= PASSANT_LO[this.passant & 7] ?? 0
      }
    }
    this.halfmove = piece === PAWN * turn || taken !== 0 ? 0 : this.halfmove + 1
    if (turn < 0) this.fullmove++
    this.turn = -turn
    this.hi ^= SIDE_HI
    this.lo ^= SIDE_LO
  }

  unmake(): void {
    const ply = --this.ply
    const move = this.history[ply] ?? 0
    const board = this.board
    const from = fromOf(move)
    const to = toOf(move)
    const flags = flagsOf(move)
    const turn = -this.turn
    this.turn = turn
    if (turn < 0) this.fullmove--
    const piece = promotionOf(move) ? PAWN * turn : (board[to] ?? 0)
    board[from] = piece
    board[to] = 0
    board[flags & PASSANT ? to - 16 * turn : to] = this.takenStack[ply] ?? 0
    if (flags & CASTLE) {
      const rookFrom = to > from ? from + 3 : from - 4
      const rookTo = to > from ? from + 1 : from - 1
      board[rookFrom] = board[rookTo] ?? 0
      board[rookTo] = 0
    }
    if (piece === KING * turn) this.kings[turn > 0 ? 0 : 1] = from
    this.castling = this.rightsStack[ply] ?? 0
    this.passant = this.passantStack[ply] ?? -1
    this.halfmove = this.clockStack[ply] ?? 0
    this.hi = this.hiStack[ply] ?? 0
    this.lo = this.loStack[ply] ?? 0
  }

  legalMoves(): number[] {
    const list = new Int32Array(256)
    const count = this.generate(list, 0, false)
    const legal: number[] = []
    for (let i = 0; i < count; i++) {
      const move = list[i] ?? 0
      this.make(move)
      if (this.isLegal()) legal.push(move)
      this.unmake()
    }
    return legal
  }

  // How many times the position now has stood, this time included, since the
  // last capture or pawn move (only those positions can be the same).
  repetitions(): number {
    let count = 1
    for (let ply = this.ply - 2; ply >= 0 && ply >= this.ply - this.halfmove; ply -= 2) if (this.hiStack[ply] === this.hi && this.loStack[ply] === this.lo) count++
    return count
  }

  // Whether the position has stood before: the search scores that a draw.
  isRepeat(): boolean {
    for (let ply = this.ply - 4; ply >= 0 && ply >= this.ply - this.halfmove; ply -= 2) if (this.hiStack[ply] === this.hi && this.loStack[ply] === this.lo) return true
    return false
  }

  // Neither side can mate: bare kings, or a king and one minor piece.
  isBare(): boolean {
    let minors = 0
    for (let square = 0; square < 128; square++) {
      if (square & 0x88) {
        square += 7
        continue
      }
      const type = Math.abs(this.board[square] ?? 0)
      if (type === PAWN || type === ROOK || type === QUEEN) return false
      if (type === KNIGHT || type === BISHOP) minors++
    }
    return minors <= 1
  }

  uci(move: number): string {
    const promotion = promotionOf(move)
    return nameOf(fromOf(move)) + nameOf(toOf(move)) + (promotion ? FEN_LETTERS.charAt(promotion) : "")
  }

  moveOf(text: string, legal: readonly number[] = this.legalMoves()): number | undefined {
    const wanted = text.trim().toLowerCase()
    return legal.find(move => this.uci(move) === wanted)
  }

  san(move: number, legal: readonly number[] = this.legalMoves()): string {
    const from = fromOf(move)
    const to = toOf(move)
    const flags = flagsOf(move)
    const type = Math.abs(this.board[from] ?? 0)
    let text: string
    if (flags & CASTLE) text = to > from ? "O-O" : "O-O-O"
    else if (type === PAWN) {
      text = (flags & CAPTURE ? `${FILES.charAt(from & 7)}x` : "") + nameOf(to)
      const promotion = promotionOf(move)
      if (promotion) text += `=${LETTERS[promotion] ?? "Q"}`
    } else {
      text = LETTERS[type] ?? ""
      const rivals = legal.filter(other => other !== move && toOf(other) === to && Math.abs(this.board[fromOf(other)] ?? 0) === type)
      if (rivals.length > 0) {
        const sameFile = rivals.some(other => (fromOf(other) & 7) === (from & 7))
        const sameRank = rivals.some(other => fromOf(other) >> 4 === from >> 4)
        if (!sameFile) text += FILES.charAt(from & 7)
        else if (!sameRank) text += String((from >> 4) + 1)
        else text += nameOf(from)
      }
      text += (flags & CAPTURE ? "x" : "") + nameOf(to)
    }
    this.make(move)
    if (this.inCheck()) text += this.legalMoves().length === 0 ? "#" : "+"
    this.unmake()
    return text
  }

  // Leaf nodes counted to a depth, to check the move generator.
  perft(depth: number): number {
    if (depth === 0) return 1
    const list = new Int32Array(256)
    const count = this.generate(list, 0, false)
    let total = 0
    for (let i = 0; i < count; i++) {
      this.make(list[i] ?? 0)
      if (this.isLegal()) total += depth === 1 ? 1 : this.perft(depth - 1)
      this.unmake()
    }
    return total
  }
}

// How a game stands: still going, or over and why.
export type Outcome = { over: false } | { over: true; winner: number; why: "checkmate" | "stalemate" | "fifty" | "repetition" | "material" }

export function outcomeOf(position: Position, legal: readonly number[] = position.legalMoves()): Outcome {
  if (legal.length === 0) return position.inCheck() ? { over: true, winner: -position.turn, why: "checkmate" } : { over: true, winner: 0, why: "stalemate" }
  if (position.halfmove >= 100) return { over: true, winner: 0, why: "fifty" }
  if (position.repetitions() >= 3) return { over: true, winner: 0, why: "repetition" }
  if (position.isBare()) return { over: true, winner: 0, why: "material" }
  return { over: false }
}

// The position after playing UCI moves from a FEN; stops at the first move
// that is not legal.
export function replay(fen: string, moves: readonly string[]): Position {
  const position = Position.fromFen(fen)
  const list = new Int32Array(256)
  for (const text of moves) {
    const count = position.generate(list, 0, false)
    let found = false
    for (let i = 0; i < count && !found; i++) {
      const move = list[i] ?? 0
      if (position.uci(move) !== text) continue
      position.make(move)
      if (position.isLegal()) found = true
      else position.unmake()
    }
    if (!found) break
  }
  return position
}

// ---------- The engine ----------

// Piece-square tables, as White sees the board from rank 8 down to rank 1.
// The king's are two, for the middlegame and the endgame, mixed by how much
// material is left.
const TABLES: Record<number, readonly number[]> = {
  [PAWN]: [0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5, 10, 25, 25, 10, 5, 5, 0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0],
  [KNIGHT]: [-50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30, -30, 5, 15, 20, 20, 15, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50],
  [BISHOP]: [-20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 5, 5, 10, 10, 5, 5, -10, -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10, -10, -10, -10, -10, -20],
  [ROOK]: [0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 0, 0, 0, 5, 5, 0, 0, 0],
  [QUEEN]: [-20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10, -5, 0, 5, 5, 5, 5, 0, -5, 0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20],
  [KING]: [-30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -20, -30, -30, -40, -40, -30, -30, -20, -10, -20, -20, -20, -20, -20, -20, -10, 20, 20, 0, 0, 0, 0, 20, 20, 20, 30, 10, 0, 0, 10, 30, 20],
}
const KING_LATE = [-50, -40, -30, -20, -20, -30, -40, -50, -30, -20, -10, 0, 0, -10, -20, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -10, 30, 40, 40, 30, -10, -30, -30, -10, 30, 40, 40, 30, -10, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -30, 0, 0, 0, 0, -30, -30, -50, -30, -30, -30, -30, -30, -30, -50]
// A pawn grows in worth as it nears its last rank once the board empties.
const PAWN_LATE = [0, 0, 0, 0, 0, 0, 0, 0, 90, 90, 90, 90, 90, 90, 90, 90, 60, 60, 60, 60, 60, 60, 60, 60, 35, 35, 35, 35, 35, 35, 35, 35, 20, 20, 20, 20, 20, 20, 20, 20, 10, 10, 10, 10, 10, 10, 10, 10, 5, 5, 5, 5, 5, 5, 5, 5, 0, 0, 0, 0, 0, 0, 0, 0]
const WORTH = [0, 100, 320, 330, 500, 900, 0]
const WORTH_LATE = [0, 115, 300, 320, 520, 940, 0]
const PHASE = [0, 0, 1, 1, 2, 4, 0]

// Material and table together, by piece, side and 0x88 square.
const EARLY = new Int16Array(14 * 128)
const LATE = new Int16Array(14 * 128)
for (let type = PAWN; type <= KING; type++) {
  for (let square = 0; square < 128; square++) {
    if (square & 0x88) continue
    const rank = square >> 4
    const file = square & 7
    for (const side of [0, 1]) {
      const index = side === 0 ? (7 - rank) * 8 + file : rank * 8 + file
      const table = TABLES[type]?.[index] ?? 0
      EARLY[(type * 2 + side) * 128 + square] = table + (WORTH[type] ?? 0)
      LATE[(type * 2 + side) * 128 + square] = (type === KING ? (KING_LATE[index] ?? 0) : type === PAWN ? (PAWN_LATE[index] ?? 0) : table) + (WORTH_LATE[type] ?? 0)
    }
  }
}

const centre = (square: number) => Math.max(3 - (square & 7), (square & 7) - 4) + Math.max(3 - (square >> 4), (square >> 4) - 4)
const apart = (a: number, b: number) => Math.abs((a & 7) - (b & 7)) + Math.abs((a >> 4) - (b >> 4))

// The score for the side to move, in centipawns.
export function evaluate(position: Position): number {
  const board = position.board
  let early = 0
  let late = 0
  let phase = 0
  let whiteBishops = 0
  let blackBishops = 0
  let whiteWorth = 0
  let blackWorth = 0
  let whitePawns = 0
  let blackPawns = 0
  for (let square = 0; square < 128; square++) {
    if (square & 0x88) {
      square += 7
      continue
    }
    const piece = board[square] ?? 0
    if (piece === 0) continue
    if (piece > 0) {
      const index = piece * 2 * 128 + square
      early += EARLY[index] ?? 0
      late += LATE[index] ?? 0
      phase += PHASE[piece] ?? 0
      whiteWorth += WORTH[piece] ?? 0
      if (piece === BISHOP) whiteBishops++
      if (piece === PAWN) whitePawns++
    } else {
      const index = (-piece * 2 + 1) * 128 + square
      early -= EARLY[index] ?? 0
      late -= LATE[index] ?? 0
      phase += PHASE[-piece] ?? 0
      blackWorth += WORTH[-piece] ?? 0
      if (piece === -BISHOP) blackBishops++
      if (piece === -PAWN) blackPawns++
    }
  }
  if (phase > 24) phase = 24
  let score = Math.round((early * phase + late * (24 - phase)) / 24)
  if (whiteBishops >= 2) score += 30
  if (blackBishops >= 2) score -= 30
  // Mating a bare king: drive it to the edge and bring the other king up.
  if (phase <= 8) {
    const white = position.kings[0] ?? 0
    const black = position.kings[1] ?? 0
    if (whiteWorth - blackWorth >= 300 && blackPawns === 0) score += 10 * centre(black) + 4 * (14 - apart(white, black))
    if (blackWorth - whiteWorth >= 300 && whitePawns === 0) score -= 10 * centre(white) + 4 * (14 - apart(white, black))
  }
  return score * position.turn
}

const INFINITE = 1_000_000
const MATE = 100_000
const MATE_NEAR = MATE - 1000
const MAX_PLY = 96
const EXACT = 0
const LOWER = 1
const UPPER = 2

// Move lists and their ordering scores, one row of 256 for each ply.
const LIST = new Int32Array(256 * (MAX_PLY + 4))
const ORDER = new Int32Array(256 * (MAX_PLY + 4))

// The transposition table: buckets of two slots, one kept for the deeper
// search and one always replaced, in typed arrays so its size is fixed
// (4 MB). It is made on the first search, since the hooks side loads this
// file too, and emptied for each move.
type Table = { hi: Int32Array; lo: Int32Array; data: Float64Array }
const BUCKETS = 1 << 17
let shared: Table | undefined

function freshTable(): Table {
  if (shared === undefined) shared = { hi: new Int32Array(2 * BUCKETS), lo: new Int32Array(2 * BUCKETS), data: new Float64Array(2 * BUCKETS) }
  else shared.data.fill(0)
  return shared
}

// An entry packed into one number above zero: the move, how it was bounded,
// the depth and the score.
const pack = (depth: number, flag: number, score: number, move: number): number => ((move * 4 + flag) * 64 + depth) * 262144 + (score + 131072)
// A mate is stored as so many plies from the position, not from the root.
const toTable = (score: number, ply: number) => (score >= MATE_NEAR ? score + ply : score <= -MATE_NEAR ? score - ply : score)
const fromTable = (score: number, ply: number) => (score >= MATE_NEAR ? score - ply : score <= -MATE_NEAR ? score + ply : score)

function probe(table: Table, position: Position): number {
  const bucket = (position.lo & (BUCKETS - 1)) * 2
  if (table.hi[bucket] === position.hi && table.lo[bucket] === position.lo) return table.data[bucket] ?? 0
  if (table.hi[bucket + 1] === position.hi && table.lo[bucket + 1] === position.lo) return table.data[bucket + 1] ?? 0
  return 0
}

function store(table: Table, position: Position, depth: number, data: number): void {
  const bucket = (position.lo & (BUCKETS - 1)) * 2
  const held = table.data[bucket] ?? 0
  const same = table.hi[bucket] === position.hi && table.lo[bucket] === position.lo
  const slot = held === 0 || same || depth >= Math.floor(held / 262144) % 64 ? bucket : bucket + 1
  table.hi[slot] = position.hi
  table.lo[slot] = position.lo
  table.data[slot] = data
}

// What the last probe found, unpacked here so a probe allocates nothing.
let heldScore = 0
let heldDepth = 0
let heldFlag = 0
let heldMove = 0

function unpack(data: number, ply: number): void {
  heldScore = fromTable((data % 262144) - 131072, ply)
  const rest = Math.floor(data / 262144)
  heldDepth = rest % 64
  heldFlag = Math.floor(rest / 64) % 4
  heldMove = Math.floor(rest / 256)
}

const settles = (alpha: number, beta: number) => heldFlag === EXACT || (heldFlag === LOWER && heldScore >= beta) || (heldFlag === UPPER && heldScore <= alpha)

type Slice = { position: Position; table: Table; nodes: number; limit: number; until: number; stop: boolean }

const timer = (globalThis as { performance?: { now: () => number } }).performance
const now = (): number => (timer === undefined ? Date.now() : timer.now())

function checkTime(slice: Slice): void {
  if (slice.nodes >= slice.limit || now() >= slice.until) slice.stop = true
}

// Scores each move for the order it is tried in, best first: the table's
// move, captures by the victim's worth less the taker's, promotions, then
// quiet moves by how much their table squares improve. Nothing here learns
// during a search, so a slice that starts a depth again tries the same moves
// in the same order and meets what the last slice left in the table.
function rank(position: Position, at: number, count: number, best: number): void {
  const board = position.board
  const side = position.turn > 0 ? 0 : 1
  for (let i = at; i < at + count; i++) {
    const move = LIST[i] ?? 0
    if (move === best) {
      ORDER[i] = 3_000_000
      continue
    }
    const from = fromOf(move)
    const to = toOf(move)
    const type = Math.abs(board[from] ?? 0)
    const flags = flagsOf(move)
    let score = 0
    if (flags & CAPTURE) score = 1_000_000 + 16 * (flags & PASSANT ? 100 : (WORTH[Math.abs(board[to] ?? 0)] ?? 0)) - (WORTH[type] ?? 0) / 10
    const promotion = promotionOf(move)
    if (promotion) score += 900_000 + (WORTH[promotion] ?? 0)
    if (score === 0) score = (EARLY[(type * 2 + side) * 128 + to] ?? 0) - (EARLY[(type * 2 + side) * 128 + from] ?? 0) + (flags & CASTLE ? 60 : 0)
    ORDER[i] = score
  }
}

// The next best move from `i` on, swapped into place.
function next(at: number, i: number, count: number): number {
  let top = i
  for (let j = i + 1; j < at + count; j++) if ((ORDER[j] ?? 0) > (ORDER[top] ?? 0)) top = j
  if (top !== i) {
    const move = LIST[top] ?? 0
    const score = ORDER[top] ?? 0
    LIST[top] = LIST[i] ?? 0
    ORDER[top] = ORDER[i] ?? 0
    LIST[i] = move
    ORDER[i] = score
  }
  return LIST[i] ?? 0
}

function quiesce(slice: Slice, alpha: number, beta: number, ply: number): number {
  const position = slice.position
  if ((++slice.nodes & 255) === 0) checkTime(slice)
  if (slice.stop) return 0
  if (ply >= MAX_PLY) return evaluate(position)
  const check = position.inCheck()
  let best = -INFINITE
  if (!check) {
    const stand = evaluate(position)
    if (stand >= beta) return stand
    if (stand > alpha) alpha = stand
    best = stand
  }
  const at = ply * 256
  const count = position.generate(LIST, at, !check)
  rank(position, at, count, 0)
  let legal = 0
  for (let i = at; i < at + count; i++) {
    const move = next(at, i, count)
    position.make(move)
    if (!position.isLegal()) {
      position.unmake()
      continue
    }
    legal++
    const score = -quiesce(slice, -beta, -alpha, ply + 1)
    position.unmake()
    if (slice.stop) return 0
    if (score > best) {
      best = score
      if (score > alpha) {
        alpha = score
        if (alpha >= beta) return best
      }
    }
  }
  if (check && legal === 0) return -MATE + ply
  return best
}

function negamax(slice: Slice, depth: number, alpha: number, beta: number, ply: number): number {
  const position = slice.position
  if ((++slice.nodes & 255) === 0) checkTime(slice)
  if (slice.stop) return 0
  if (position.halfmove >= 100 || position.isRepeat()) return 0
  const check = position.inCheck()
  // A check is answered one ply deeper, so a mating net is seen through.
  if (check && ply < MAX_PLY - 8) depth++
  const entry = probe(slice.table, position)
  if (entry !== 0) unpack(entry, ply)
  if (depth <= 0) {
    // The capture search's answer is kept as well, so a slice that stops in
    // the middle of a depth finds every leaf the last one finished.
    if (entry !== 0 && settles(alpha, beta)) return heldScore
    const score = quiesce(slice, alpha, beta, ply)
    if (slice.stop) return 0
    store(slice.table, position, 0, pack(0, score >= beta ? LOWER : score > alpha ? EXACT : UPPER, toTable(score, ply), 0))
    return score
  }
  if (ply >= MAX_PLY - 4) return evaluate(position)
  let hinted = 0
  if (entry !== 0) {
    hinted = heldMove
    if (heldDepth >= depth && settles(alpha, beta)) return heldScore
  }
  const at = ply * 256
  const count = position.generate(LIST, at, false)
  rank(position, at, count, hinted)
  const floor = alpha
  let best = -INFINITE
  let bestMove = 0
  let legal = 0
  for (let i = at; i < at + count; i++) {
    const move = next(at, i, count)
    position.make(move)
    if (!position.isLegal()) {
      position.unmake()
      continue
    }
    legal++
    let score: number
    if (legal === 1) score = -negamax(slice, depth - 1, -beta, -alpha, ply + 1)
    else {
      score = -negamax(slice, depth - 1, -alpha - 1, -alpha, ply + 1)
      if (score > alpha && score < beta && !slice.stop) score = -negamax(slice, depth - 1, -beta, -alpha, ply + 1)
    }
    position.unmake()
    if (slice.stop) return 0
    if (score > best) {
      best = score
      bestMove = move
      if (score > alpha) {
        alpha = score
        if (alpha >= beta) break
      }
    }
  }
  if (legal === 0) return check ? -MATE + ply : 0
  const flag = best >= beta ? LOWER : best > floor ? EXACT : UPPER
  store(slice.table, position, depth, pack(Math.min(63, depth), flag, toTable(best, ply), bestMove))
  return best
}

// How hard each level tries: the deepest it goes, the most time it takes, and
// how far below the best a move may score and still be picked (those levels
// search every root move in full, so they can choose among near misses).
type Level = { depth: number; ms: number; margin: number; exact: boolean }
export const LEVELS: readonly Level[] = [
  { depth: 1, ms: 500, margin: 0, exact: false },
  { depth: 1, ms: 500, margin: 240, exact: true },
  { depth: 2, ms: 800, margin: 90, exact: true },
  { depth: 3, ms: 1200, margin: 25, exact: true },
  { depth: 5, ms: 1600, margin: 0, exact: false },
  { depth: 40, ms: 2000, margin: 0, exact: false },
]
const levelOf = (level: number): Level => LEVELS[Math.min(5, Math.max(1, Math.round(level)))] ?? { depth: 3, ms: 1200, margin: 25, exact: true }

// The clock: a tick every TICK_MS while the engine thinks, each a slice of
// at most SLICE_MS (or SLICE_NODES nodes, should the time not move), and a
// reply no sooner than FIRST_MS, so the person sees their own move land.
export const TICK_MS = 25
const SLICE_MS = 6
const SLICE_NODES = 40000
const FIRST_MS = 300

// The engine's work on one move, carried from tick to tick.
export type Job = {
  key: string
  position: Position
  level: number
  table: Table
  random: () => number
  // The root moves, best first after each finished depth, and their scores then.
  root: number[]
  scores: number[]
  // The depth under way, and how far through its root moves it is.
  depth: number
  index: number
  alpha: number
  partial: number[]
  partialBest: number
  partialScore: number
  // The deepest depth finished, and its best move and score.
  done: number
  best: number
  score: number
  elapsed: number
  nodes: number
  finished: boolean
}

export function newJob(position: Position, level: number, seed: number, key = ""): Job {
  const copy = position.clone()
  const legal = copy.legalMoves()
  // Captures and the tables' favourites first, so depth 1 starts well.
  const scored = legal.map(move => {
    LIST[0] = move
    rank(copy, 0, 1, 0)
    return [move, ORDER[0] ?? 0] as const
  })
  const root = scored.sort((a, b) => b[1] - a[1]).map(([move]) => move)
  const random = mulberry(seed ^ (copy.ply * 7919))
  return {
    key,
    position: copy,
    level,
    table: freshTable(),
    random: () => (random() >>> 0) / 4294967296,
    root,
    scores: root.map(() => 0),
    depth: 1,
    index: 0,
    alpha: -INFINITE,
    partial: [],
    partialBest: 0,
    partialScore: -INFINITE,
    done: 0,
    best: root[0] ?? 0,
    score: 0,
    elapsed: 0,
    nodes: 0,
    finished: root.length <= 1,
  }
}

// One depth over the root moves, carrying on from the last one the previous
// slice finished; false when this slice ran out first.
function searchRoot(job: Job, slice: Slice): boolean {
  const position = job.position
  const { exact, margin } = levelOf(job.level)
  for (; job.index < job.root.length; job.index++) {
    const move = job.root[job.index] ?? 0
    position.make(move)
    let score: number
    // A level that picks among near misses needs exact scores only for the
    // moves within its margin of the best; the rest may fail low.
    if (exact) score = -negamax(slice, job.depth - 1, -INFINITE, job.alpha <= -INFINITE ? INFINITE : -(job.alpha - margin - 1), 1)
    else if (job.index === 0) score = -negamax(slice, job.depth - 1, -INFINITE, -job.alpha, 1)
    else {
      score = -negamax(slice, job.depth - 1, -job.alpha - 1, -job.alpha, 1)
      if (score > job.alpha && !slice.stop) score = -negamax(slice, job.depth - 1, -INFINITE, -job.alpha, 1)
    }
    position.unmake()
    if (slice.stop) return false
    job.partial.push(score)
    if (score > job.partialScore) {
      job.partialScore = score
      job.partialBest = move
    }
    if (score > job.alpha) job.alpha = score
  }
  // The next depth tries the best first, then the rest as they scored.
  const ranked = job.root.map((move, i) => [move, job.partial[i] ?? -INFINITE] as const).sort((a, b) => b[1] - a[1])
  job.root = ranked.map(([move]) => move)
  job.scores = ranked.map(([, score]) => score)
  job.best = job.partialBest
  job.score = job.partialScore
  job.index = 0
  job.alpha = -INFINITE
  job.partial = []
  job.partialBest = 0
  job.partialScore = -INFINITE
  return true
}

// Works on the job for one slice: until `ms` have passed or `nodes` are
// searched, whichever comes first.
export function step(job: Job, ms: number, nodes: number): void {
  if (job.finished) return
  const level = levelOf(job.level)
  const slice: Slice = { position: job.position, table: job.table, nodes: 0, limit: nodes, until: now() + ms, stop: false }
  while (!job.finished) {
    if (!searchRoot(job, slice)) break
    job.done = job.depth
    // A depth that ends past half the time would not see the next one finish.
    if (job.depth >= level.depth || Math.abs(job.score) >= MATE_NEAR || job.elapsed >= level.ms * 0.45) job.finished = true
    else job.depth++
  }
  job.nodes += slice.nodes
}

// The move the job settles on: the best, or at the lower levels any move
// close enough to it, picked with a seeded coin.
export function chosen(job: Job): number {
  const level = levelOf(job.level)
  if (level.margin <= 0 || job.done === 0) return job.best
  let pick = job.best
  let top = -INFINITE
  job.root.forEach((move, i) => {
    const score = job.scores[i] ?? -INFINITE
    if (score < job.score - level.margin) return
    const value = score + job.random() * level.margin
    if (value > top) {
      top = value
      pick = move
    }
  })
  return pick
}

// One tick of the engine's clock on a job; true once it has its move.
export function advance(job: Job): boolean {
  const level = levelOf(job.level)
  job.elapsed += TICK_MS
  step(job, SLICE_MS, SLICE_NODES)
  // The level's time is a promise: a search that has not finished even one
  // depth by then (a machine under load) plays the best root move it has.
  if (job.elapsed >= level.ms) {
    if (job.done === 0 && job.partialBest !== 0) job.best = job.partialBest
    job.finished = true
  }
  return job.finished && job.elapsed >= FIRST_MS
}

// The engine's move from a position, searched in slices as the clock would
// run them: the UCI, the depth reached, and how long on the clock it took.
export function think(fen: string, level = 5, seed = 1, moves: readonly string[] = []): { move: string; depth: number; ms: number; score: number } {
  const position = replay(fen, moves)
  const job = newJob(position, level, seed)
  while (!advance(job)) continue
  return { move: position.uci(chosen(job)), depth: job.done, ms: job.elapsed, score: job.score }
}

// ---------- Colours ----------

type Look = { ground: string; bar: string; ink: string; dim: string; light: string; dark: string; white: string; black: string; mark: string; check: string; accent: string }

const hex = (color: string, at: number) => parseInt(color.slice(at, at + 2), 16)

function mix(from: string, to: string, share: number): string {
  const parts = [1, 3, 5].map(at => Math.round(hex(from, at) + (hex(to, at) - hex(from, at)) * share))
  return `#${parts.map(part => Math.min(255, Math.max(0, part)).toString(16).padStart(2, "0")).join("")}`
}

function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map(at => {
    const c = hex(color, at) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrast(a: string, b: string): number {
  const [high = 0, low = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high + 0.05) / (low + 0.05)
}

// The pieces stand on both colours of square, so a pale light square is
// toned toward the dark one (and a deep dark square toward the light) until
// both sides' pieces read on both, keeping the scene's hues.
function legible(look: Look): Look {
  let light = look.light
  let dark = look.dark
  for (let share = 0.05; share <= 0.6 && contrast(look.white, light) < 1.75; share += 0.05) light = mix(look.light, look.dark, share)
  for (let share = 0.05; share <= 0.4 && contrast(look.black, dark) < 1.9; share += 0.05) dark = mix(look.dark, look.light, share)
  return { ...look, light, dark }
}

type Board = Pick<Look, "light" | "dark" | "white" | "black" | "mark" | "check" | "accent">

// A scene drawn for one kind of window: its board and pieces keep their
// colours in the other kind, with the ground and words turned over.
function around(board: Board, ground: string, ink: string, dim: string, isDark: boolean, sceneIsDark: boolean): Look {
  let base = { ground, ink, dim }
  if (sceneIsDark && !isDark) base = { ground: mix(ink, "#ffffff", 0.75), ink: mix(ground, "#000000", 0.2), dim: mix(ground, "#ffffff", 0.4) }
  if (!sceneIsDark && isDark) base = { ground: mix(ink, "#000000", 0.55), ink: ground, dim: mix(ground, "#000000", 0.4) }
  return { ...board, ...base, bar: mix(base.ground, base.ink, 0.08) }
}

// Every scene the game can come from, in both kinds of window.
export function lookOf(scene: string, isDark: boolean): Look {
  // Warm paper by day and walnut by night, as the classics are drawn.
  if (scene === "board-chess-classics")
    return isDark
      ? { ground: "#1b1815", bar: "#26211d", ink: "#ece3d4", dim: "#a3968a", light: "#b09d82", dark: "#76614b", white: "#f7f2e8", black: "#2b241e", mark: "#e8c050", check: "#d2533c", accent: "#e8c050" }
      : { ground: "#efe9de", bar: "#e6dccb", ink: "#3a3029", dim: "#77685a", light: "#ebdfc6", dark: "#b7997a", white: "#fbf8f1", black: "#3d342c", mark: "#e2bd4f", check: "#d2533c", accent: "#8c7259" }
  // Slate, pale by day and night blue by night, as the engines are drawn.
  if (scene === "board-chess-engines")
    return isDark
      ? { ground: "#12161c", bar: "#1d232b", ink: "#d3dae2", dim: "#8c98a5", light: "#6d7c8a", dark: "#4a5764", white: "#eef1f4", black: "#161a20", mark: "#77c0d6", check: "#e25a4a", accent: "#77c0d6" }
      : { ground: "#e8ecf0", bar: "#dbe1e7", ink: "#1d242c", dim: "#5a6875", light: "#d5dde5", dark: "#9aa8b6", white: "#fbfcfd", black: "#283039", mark: "#3f9fc0", check: "#e25a4a", accent: "#3f9fc0" }
  if (scene === "lichess-tv")
    return isDark
      ? { ground: "#0e1116", bar: "#1a1f26", ink: "#e4e7eb", dim: "#8a929c", light: "#59636e", dark: "#38414b", white: "#f2efe8", black: "#15191e", mark: "#d9b54a", check: "#ef5a4c", accent: "#efa564" }
      : { ground: "#f2eee5", bar: "#e6e0d3", ink: "#2b3037", dim: "#7b828b", light: "#ebe4d3", dark: "#a7b48f", white: "#fbf9f3", black: "#30353d", mark: "#e3b94c", check: "#d4473c", accent: "#b5562f" }
  // The grandmasters' four looks, each drawn for one kind of window.
  if (scene.startsWith("gm-noir")) return around({ light: "#d8d1c0", dark: "#4a5584", white: "#fffaf0", black: "#0c0f1d", mark: "#f2c14e", check: "#d8332b", accent: "#d8332b" }, "#141a3a", "#efe7d6", "#a9b3d8", isDark, true)
  if (scene.startsWith("gm-explainer")) return around({ light: "#e3f4ff", dark: "#6a7cf0", white: "#ffffff", black: "#1a0f3d", mark: "#ffd36e", check: "#ff5fa2", accent: "#ffd36e" }, "#21185e", "#ffffff", "#9ff0ff", isDark, true)
  if (scene.startsWith("gm-painted")) return around({ light: "#d6bd8c", dark: "#7a4e2c", white: "#fbefd6", black: "#120f0d", mark: "#ffc977", check: "#d2533c", accent: "#e9b26a" }, "#0b1e20", "#f3dcb4", "#c9b38f", isDark, true)
  if (scene.startsWith("gm-cabin")) return around({ light: "#ecd9b0", dark: "#a3713f", white: "#fffaf0", black: "#3a2b21", mark: "#ffd98a", check: "#b2433f", accent: "#b2433f" }, "#efe6d6", "#3a2a20", "#7a5a44", isDark, false)
  return lookOf("board-chess-classics", isDark)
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
  let i = 0
  for (const ch of text) put(c, x + i++, y, ch, fg, bg, bold)
}

function fill(c: Canvas, x: number, y: number, w: number, h: number, bg: string): void {
  for (let row = y; row < y + h; row++) for (let column = x; column < x + w; column++) put(c, column, row, " ", "", bg, false)
}

// ---------- The desktop's cells ----------

// The desktop app paints a Text span's background only behind the font's
// glyphs, so rows of spans show thin seams, and a "▀" does not split a line
// in half. There a row is a row of Boxes, whose backgrounds fill exactly: a
// Box for each run of one background, its glyphs in a Text inside, and a row
// of two-pixel cells two half-height rows of Boxes. The terminal keeps its
// Text rows (render below).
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
    // not the row's commonest, so a thin line or a ball still shows.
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

// Solid glyphs for both sides, told apart by colour. The pawn asks for its
// text form, since some fonts would draw it as a picture.
export const GLYPHS = ["", "♟︎", "♞", "♝", "♜", "♛", "♚"]

// ---------- The game ----------

type Start = { fen: string; white?: string; black?: string; lastMove?: string }

type State = {
  ask: number
  // Counts games, so a search for a game since left is dropped.
  game: number
  w: number
  h: number
  // Where this game began, who played there, and the move that led to it.
  start: string
  white: string
  black: string
  before: string
  moves: string[]
  sans: string[]
  you: number
  level: number
  flip: boolean
  // A square, 0 (a1) to 63 (h8), shown once an arrow key is pressed.
  cursor: number
  keyed: boolean
  picked: number
  // A pawn waiting on its last rank for the person to choose its piece.
  promotion?: { from: number; to: number; choice: number }
  // The square a press went down on, and whether its piece was picked
  // already, for a drag or a second click that lets it go.
  down: number
  again: boolean
  paused: boolean
  seed: number
  // The engine's evaluation for the position after `ply` moves of game
  // `game`, from White's side: centipawns, or moves to a mate (+ White mates).
  score?: Score
  n: number
}

type Score = { game: number; ply: number; cp: number; mate: number }

type Surface = ClientSurface<State>

const MIN_COLUMNS = 18
const MIN_ROWS = 11
const MAX_COLUMNS = 160
const MAX_ROWS = 60
const PROMOTIONS = [QUEEN, ROOK, BISHOP, KNIGHT]
const PROMOTION_KEYS = "qrbn"

// The position each instance shows, kept between drawings and moved on by
// the moves played since, so a drawing never replays the whole game.
const positions = new WeakMap<object, { game: number; start: string; moves: string[]; position: Position }>()

function positionOf(surface: object, s: State): Position {
  const held = positions.get(surface)
  if (held !== undefined && held.game === s.game && held.start === s.start && held.moves.length <= s.moves.length && held.moves.every((move, i) => s.moves[i] === move)) {
    for (const text of s.moves.slice(held.moves.length)) {
      const move = held.position.moveOf(text)
      if (move === undefined) break
      held.position.make(move)
      held.moves.push(text)
    }
    if (held.moves.length === s.moves.length) return held.position
  }
  const position = replay(s.start, s.moves)
  positions.set(surface, { game: s.game, start: s.start, moves: [...s.moves], position })
  return position
}

const jobs = new WeakMap<object, Job>()
// The engine's coin among near-equal moves, its own for each game, so the
// same position in a new game can meet another reply.
export const gameSeed = (s: State): number => (s.seed ^ Math.imul(s.game + 1, 0x9e3779b1)) | 0
const jobKey = (surface: object, s: State) => `${s.game}/${s.moves.length}/${positionOf(surface, s).key()}`

const isEngineTurn = (position: Position, s: State, outcome: Outcome) => !outcome.over && position.turn !== s.you

function startOf(value: unknown): Start | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  if (typeof raw.fen !== "string") return undefined
  // A position already over has nothing to play; the game starts fresh.
  try {
    if (outcomeOf(Position.fromFen(raw.fen)).over) return undefined
  } catch {
    return undefined
  }
  return {
    fen: raw.fen,
    ...(typeof raw.white === "string" ? { white: raw.white } : {}),
    ...(typeof raw.black === "string" ? { black: raw.black } : {}),
    ...(typeof raw.lastMove === "string" ? { lastMove: raw.lastMove } : {}),
  }
}

function begin(s: State, start: Start | undefined): void {
  const position = Position.fromFen(start?.fen ?? START_FEN)
  s.game++
  s.start = position.fen()
  s.white = start?.white ?? ""
  s.black = start?.black ?? ""
  s.before = start?.lastMove ?? ""
  s.moves = []
  s.sans = []
  s.you = position.turn
  s.flip = false
  s.picked = -1
  s.down = -1
  s.again = false
  s.paused = false
  delete s.promotion
  // The cursor starts on the person's king's pawn.
  s.cursor = s.you > 0 ? 12 : 52
}

// The side at the bottom of the board: the person's, unless flipped.
const whiteBelow = (s: State) => s.you > 0 !== s.flip

// A square is 2k cells across and k down, about square on screen. Beside
// the board stands the evaluation bar, with a row above the board for its
// label; then the panel of names and moves. The board grows until the
// height or the width stops it.
type Layout = {
  k: number
  boardX: number
  boardY: number
  // The evaluation bar's column and width, and whether its label has a row.
  barX: number
  barW: number
  isLabelled: boolean
  // The panel beside the board, or with `isStacked` the region the players'
  // lines above and below the board start from and how wide they run.
  panelX: number
  panelW: number
  isStacked: boolean
}

// The narrowest the panel beside the board may be: a player's line by surname.
const PANEL_MIN = 20
const MOST_K = 7

function layoutOf(w: number, h: number): Layout | undefined {
  if (w < MIN_COLUMNS || h < MIN_ROWS) return undefined
  for (let k = MOST_K; k >= 1; k--) {
    const board = 16 * k
    // Beside: rank numbers, the board, the bar, the panel.
    for (const barW of [2, 1]) {
      const panelX = 2 + board + 1 + barW + 2
      if (h >= 8 * k + 4 && w - panelX - 1 >= PANEL_MIN) {
        return { k, boardX: 2, boardY: 2 + Math.floor((h - 4 - 8 * k) / 2), barX: 2 + board + 1, barW, isLabelled: true, panelX, panelW: w - panelX - 1, isStacked: false }
      }
    }
    // Tall and narrow: a player's line above the board and one below, as
    // broadcasts show them, and the moves under that.
    for (const barW of [2, 1]) {
      const span = 2 + board + 1 + barW
      if (h >= 8 * k + 5 && w - 1 >= span) {
        const left = Math.floor((w - span) / 2)
        return { k, boardX: left + 2, boardY: 2 + Math.floor((h - 5 - 8 * k) / 2), barX: left + 2 + board + 1, barW, isLabelled: true, panelX: left, panelW: w - left - 1, isStacked: true }
      }
    }
    // The board and a bar with no room for its label.
    const span = 2 + board + 2
    if (h >= 8 * k + 3 && w - 1 >= span) {
      const left = Math.floor((w - span) / 2)
      return { k, boardX: left + 2, boardY: 1 + Math.floor((h - 3 - 8 * k) / 2), barX: left + 2 + board + 1, barW: 1, isLabelled: false, panelX: w, panelW: 0, isStacked: false }
    }
  }
  return undefined
}

// The square under a cell of the region, or -1.
function squareAt(layout: Layout, s: State, x: number, y: number): number {
  const bx = x - layout.boardX
  const by = y - layout.boardY
  if (bx < 0 || by < 0 || bx >= 16 * layout.k || by >= 8 * layout.k) return -1
  const column = Math.floor(bx / (2 * layout.k))
  const row = Math.floor(by / layout.k)
  return whiteBelow(s) ? (7 - row) * 8 + column : row * 8 + (7 - column)
}

function screenOf(s: State, square: number): { column: number; row: number } {
  const file = square & 7
  const rank = square >> 3
  return whiteBelow(s) ? { column: file, row: 7 - rank } : { column: 7 - file, row: rank }
}

// Where a square's piece is drawn in the region, for the tests and the pane.
export function cellOf(w: number, h: number, square: number, whiteAtBottom = true): { x: number; y: number } | undefined {
  const layout = layoutOf(w, h)
  if (layout === undefined) return undefined
  const file = square & 7
  const rank = square >> 3
  const column = whiteAtBottom ? file : 7 - file
  const row = whiteAtBottom ? 7 - rank : rank
  return { x: layout.boardX + column * 2 * layout.k + layout.k - 1, y: layout.boardY + row * layout.k + (layout.k >> 1) }
}

// Where the evaluation bar is drawn in the region, for the tests.
export function barOf(w: number, h: number): { x: number; y: number; width: number; height: number } | undefined {
  const layout = layoutOf(w, h)
  return layout === undefined ? undefined : { x: layout.barX, y: layout.boardY, width: layout.barW, height: 8 * layout.k }
}

// The promotion choices, five cells each, across the board's middle.
function pickerOf(layout: Layout): { y: number; items: number[] } {
  const x = layout.boardX + Math.max(0, Math.floor((16 * layout.k - 20) / 2))
  return { y: layout.boardY + 4 * layout.k, items: PROMOTIONS.map((_, i) => x + i * 5) }
}

function outcomeText(outcome: Outcome, s: State): string {
  if (!outcome.over) return ""
  if (outcome.why === "checkmate") return outcome.winner === s.you ? "checkmate, you win" : "checkmate, the engine wins"
  if (outcome.why === "stalemate") return "stalemate, drawn"
  if (outcome.why === "fifty") return "fifty moves without a capture, drawn"
  if (outcome.why === "repetition") return "threefold repetition, drawn"
  return "too little material to mate, drawn"
}

const HINTS = [
  "click a piece, then a square · arrows+Enter · f flip · u undo · n new · 1-5 level",
  "click or arrows+Enter · f flip · u undo · n new · 1-5 level",
  "click · arrows+Enter · f u n · 1-5",
]

function squareNamed(name: string): number {
  const file = FILES.indexOf(name.charAt(0))
  const rank = Number(name.charAt(1)) - 1
  return file < 0 || !(rank >= 0 && rank < 8) ? -1 : rank * 8 + file
}

function draw(surface: Surface, s: State, look: Look): RenderElement {
  const c = canvas(s.w, s.h, look.ground)
  const layout = layoutOf(s.w, s.h)
  if (layout === undefined) {
    smallNote("Make the pane a little bigger to play chess.", s.w, s.h).forEach((line, y) => write(c, 0, y, line, look.ink))
    return render(surface, c, look.ground)
  }
  const position = positionOf(surface, s)
  const legal = position.legalMoves()
  const outcome = outcomeOf(position, legal)
  const { k, boardX, boardY } = layout

  // The bars: the game and its level on top, the keys below.
  fill(c, 0, 0, s.w, 1, look.bar)
  fill(c, 0, s.h - 1, s.w, 1, look.bar)
  write(c, 1, 0, "Chess", look.ink, look.bar, true)
  write(c, 7, 0, `level ${s.level}`, look.dim, look.bar)
  const status = s.paused ? "paused" : outcome.over ? outcomeText(outcome, s) : isEngineTurn(position, s, outcome) ? "thinking…" : position.inCheck() ? "your move, in check" : "your move"
  if (16 + status.length < s.w) write(c, s.w - status.length - 1, 0, status, outcome.over ? look.accent : look.ink, look.bar, outcome.over)
  const hint = s.promotion ? "q r b n, or ←→ and Enter, picks the piece" : (HINTS.find(each => each.length <= s.w - 2) ?? "")
  write(c, 1, s.h - 1, hint.slice(0, s.w - 2), look.dim, look.bar)

  // The squares: the last move tinted, a king in check reddened, the picked
  // piece marked, dots where it may go and a red tint where it may take.
  const last = s.moves[s.moves.length - 1] ?? s.before
  const lastFrom = last.length >= 4 ? squareNamed(last.slice(0, 2)) : -1
  const lastTo = last.length >= 4 ? squareNamed(last.slice(2, 4)) : -1
  const checked = position.inCheck() ? to64(position.kings[position.turn > 0 ? 0 : 1] ?? 0) : -1
  const targets = new Set<number>()
  if (s.picked >= 0) for (const move of legal) if (to64(fromOf(move)) === s.picked) targets.add(to64(toOf(move)))
  const showsCursor = s.keyed && !outcome.over
  for (let square = 0; square < 64; square++) {
    const { column, row } = screenOf(s, square)
    const x = boardX + column * 2 * k
    const y = boardY + row * k
    const isLight = ((square >> 3) + (square & 7)) % 2 === 1
    const base = isLight ? look.light : look.dark
    const away = luminance(base) > 0.3 ? "#000000" : "#ffffff"
    const piece = position.board[to88(square)] ?? 0
    let ground = base
    if (square === lastFrom || square === lastTo) ground = mix(base, look.mark, 0.45)
    if (square === checked) ground = mix(base, look.check, 0.7)
    if (square === s.picked) ground = mix(base, look.mark, 0.8)
    if (targets.has(square) && piece !== 0) ground = mix(base, look.check, 0.45)
    if (showsCursor && square === s.cursor) ground = mix(ground, away, 0.22)
    fill(c, x, y, 2 * k, k, ground)
    const gx = x + k - 1
    const gy = y + (k >> 1)
    // A highlight that would wash a piece out tints the square round it, not
    // the cell it stands in, which keeps the plain square: a white piece on
    // the cabin's gold last move would read at 1.5:1.
    const under = (ink: string) => (contrast(ink, ground) >= contrast(ink, base) ? ground : base)
    const promoted = position.turn > 0 ? look.white : look.black
    const ink = piece > 0 ? look.white : look.black
    if (s.promotion && square === s.promotion.to) put(c, gx, gy, GLYPHS[PROMOTIONS[s.promotion.choice] ?? QUEEN] ?? "", promoted, under(promoted), true)
    else if (piece !== 0 && !(s.promotion && square === s.promotion.from)) put(c, gx, gy, GLYPHS[Math.abs(piece)] ?? "?", ink, under(ink), true)
    else if (targets.has(square)) put(c, gx, gy, "•", mix(base, away, 0.45), ground, true)
    if (showsCursor && square === s.cursor && k >= 2) {
      const edge = mix(base, away, 0.65)
      put(c, x, y, "▛", edge)
      put(c, x + 2 * k - 1, y + k - 1, "▟", edge)
    }
  }

  // The coordinates, beside and below.
  for (let i = 0; i < 8; i++) {
    put(c, boardX - 2, boardY + i * k + (k >> 1), String(whiteBelow(s) ? 8 - i : i + 1), look.dim)
    put(c, boardX + i * 2 * k + k - 1, boardY + 8 * k, FILES.charAt(whiteBelow(s) ? i : 7 - i), look.dim)
  }

  // The evaluation bar and its label, then the players and the moves.
  const shown = scoreShown(s, position, outcome)
  drawBar(c, s, look, layout, shown)
  const label = labelPlace(s, layout, shown)
  if (label !== undefined) write(c, label.x, label.y, shown.label, look.ink)
  if (layout.isStacked) drawStacked(c, s, look, layout, position, outcome, label)
  else if (layout.panelW > 0) drawPanel(c, s, look, layout, position, outcome)

  // Over the board's middle: the promotion picker, or why play stopped.
  if (s.promotion) {
    const picker = pickerOf(layout)
    const choice = s.promotion.choice
    fill(c, boardX, picker.y, 16 * k, 1, look.bar)
    picker.items.forEach((x, i) => {
      const isOn = i === choice
      write(c, x, picker.y, ` ${GLYPHS[PROMOTIONS[i] ?? QUEEN] ?? ""} ${PROMOTION_KEYS.charAt(i)} `, isOn ? look.bar : look.ink, isOn ? look.ink : look.bar, true)
    })
  } else if (outcome.over || s.paused) {
    const line = ` ${s.paused ? "paused · p resumes" : `${outcomeText(outcome, s)} · n new · u undo`} `.slice(0, 16 * k)
    write(c, boardX + Math.max(0, Math.floor((16 * k - line.length) / 2)), boardY + 4 * k, line, look.bar, look.ink, true)
  }
  return render(surface, c, look.ground)
}

// ---------- The evaluation bar ----------

// White's share of the bar for a score in centipawns, on the curve the
// common bars use.
export const whiteShare = (cp: number) => 1 / (1 + Math.exp(-0.00368208 * cp))

type Shown = { share: number; label: string; whiteLeads: boolean }

// What the bar shows: the engine's last finished search on this position,
// or, until one has finished (the person has just moved, or taken back), a
// quick look at the material and squares, marked "~".
function scoreShown(s: State, position: Position, outcome: Outcome): Shown {
  if (outcome.over) {
    const winner = outcome.winner
    return { share: winner > 0 ? 1 : winner < 0 ? 0 : 0.5, label: winner > 0 ? "1-0" : winner < 0 ? "0-1" : "½-½", whiteLeads: winner >= 0 }
  }
  const held = s.score !== undefined && s.score.game === s.game && s.score.ply === s.moves.length ? s.score : undefined
  const quick = held === undefined ? "~" : ""
  const mate = held?.mate ?? 0
  if (mate !== 0) return { share: mate > 0 ? 1 : 0, label: `${quick}M${Math.abs(mate)}`, whiteLeads: mate > 0 }
  const cp = held?.cp ?? evaluate(position) * position.turn
  const pawns = Math.abs(cp) / 100
  const size = pawns < 9.95 ? pawns.toFixed(1) : String(Math.round(pawns))
  const sign = size === "0.0" ? "" : cp > 0 ? "+" : "−"
  return { share: whiteShare(cp), label: `${quick}${sign}${size}`, whiteLeads: cp >= 0 }
}

// A job's score as the bar keeps it, from White's side, for the position
// `ply` moves in: `after` is 1 once the engine has played the move it
// searched, which brings a mate a ply nearer.
function scoreOf(job: Job, game: number, ply: number, after: number): Score {
  const side = job.position.turn
  if (Math.abs(job.score) >= MATE_NEAR) {
    const plies = Math.max(1, MATE - Math.abs(job.score) - after)
    return { game, ply, cp: 0, mate: Math.ceil(plies / 2) * Math.sign(job.score) * side }
  }
  return { game, ply, cp: job.score * side, mate: 0 }
}

// The bar, two pixels to a cell: White's share fills from White's end, the
// bottom unless the board is flipped.
function drawBar(c: Canvas, s: State, look: Look, layout: Layout, shown: Shown): void {
  const rows = 8 * layout.k
  const pixels = rows * 2
  const white = Math.round(shown.share * pixels)
  const below = whiteBelow(s)
  // On a pale ground White's part is toned, so the bar keeps its length.
  const light = contrast(look.white, look.ground) < 1.25 ? mix(look.white, look.dim, 0.3) : look.white
  const isWhite = (pixel: number) => (below ? pixel >= pixels - white : pixel < white)
  for (let row = 0; row < rows; row++) {
    const upper = isWhite(2 * row) ? light : look.black
    const lower = isWhite(2 * row + 1) ? light : look.black
    for (let i = 0; i < layout.barW; i++) put(c, layout.barX + i, layout.boardY + row, upper === lower ? " " : "▀", upper === lower ? "" : upper, lower)
  }
}

// Where the label goes: at the leading side's end of the bar, in the row
// above the board or the row of file letters below it, clear of the letters.
function labelPlace(s: State, layout: Layout, shown: Shown): { x: number; y: number } | undefined {
  if (!layout.isLabelled) return undefined
  const atTop = shown.whiteLeads !== whiteBelow(s)
  const length = shown.label.length
  let x = layout.barX + layout.barW - length
  if (!atTop) x = Math.max(x, layout.boardX + 15 * layout.k + 1)
  x = Math.min(x, s.w - 1 - length)
  return { x, y: atTop ? layout.boardY - 1 : layout.boardY + 8 * layout.k }
}

// ---------- The players and the moves ----------

// A player's line in the room there is: the full name, then the surname,
// then a shorter word for who plays it, so no name is cut.
function playerLine(named: string, who: string, short: string, room: number): string {
  const surname = named.split(" ").filter(Boolean).pop() ?? ""
  const forms = named === "" ? [who, short] : [`${named} (${who})`, `${surname} (${who})`, `${surname} (${short})`, surname]
  return forms.find(each => each.length <= room) ?? (forms[forms.length - 1] ?? "").slice(0, Math.max(0, room))
}

function wrapWords(text: string, width: number): string[] {
  const lines: string[] = []
  let line = ""
  for (const word of text.split(" ")) {
    const next = line === "" ? word : `${line} ${word}`
    if (next.length <= width) line = next
    else {
      if (line !== "") lines.push(line)
      line = word.slice(0, Math.max(1, width))
    }
  }
  if (line !== "") lines.push(line)
  return lines
}

// One side's line: a dot when it is to move, its king, and who plays it.
function drawPlayer(c: Canvas, s: State, look: Look, position: Position, outcome: Outcome, side: number, x: number, y: number, room: number): void {
  if (room < 5) return
  const named = side > 0 ? s.white : s.black
  const isYou = side === s.you
  const isToMove = !outcome.over && position.turn === side
  put(c, x, y, isToMove ? "●" : " ", look.accent, undefined, true)
  put(c, x + 2, y, GLYPHS[KING] ?? "♚", side > 0 ? look.white : look.black, side > 0 ? look.dark : look.light, true)
  write(c, x + 4, y, playerLine(named, isYou ? "you" : `engine ${s.level}`, isYou ? "you" : "engine", room - 4), isToMove ? look.ink : look.dim, undefined, isToMove)
}

// The moves in pairs, numbered from where the game began.
function movePairs(s: State): string[] {
  const first = Position.fromFen(s.start)
  const pairs: string[] = []
  let number = first.fullmove
  let i = 0
  if (first.turn < 0 && s.sans.length > 0) {
    pairs.push(`${number}. …      ${s.sans[0] ?? ""}`)
    i = 1
    number++
  }
  for (; i < s.sans.length; i += 2) {
    pairs.push(`${number}. ${(s.sans[i] ?? "").padEnd(7)}${s.sans[i + 1] ?? ""}`)
    number++
  }
  return pairs
}

const noteOf = (s: State) => (s.before === "" ? "no moves yet" : "picked up from the backdrop")

// The panel beside the board: the names, who is to move, and the moves so
// far, as many as fit. A move list too wide for the panel goes, rather than
// cut; the note before the first move wraps.
function drawPanel(c: Canvas, s: State, look: Look, layout: Layout, position: Position, outcome: Outcome): void {
  const x = layout.panelX
  const w = layout.panelW
  let y = layout.boardY
  for (const side of [-1, 1]) {
    // Black's line on top when White is at the bottom, as the board stands.
    drawPlayer(c, s, look, position, outcome, whiteBelow(s) ? side : -side, x, y, w)
    y++
  }
  y++
  const rows = layout.boardY + 8 * layout.k - y
  if (rows <= 0) return
  const pairs = movePairs(s)
  if (pairs.length === 0) {
    // The note shows whole or not at all.
    const note = wrapWords(noteOf(s), w)
    if (note.length <= rows) note.forEach((line, i) => write(c, x, y + i, line, look.dim))
    return
  }
  const shown = pairs.slice(-rows).map(line => line.trimEnd())
  if (shown.some(line => line.length > w)) return
  shown.forEach((line, index) => write(c, x, y + index, line, index === shown.length - 1 ? look.ink : look.dim))
}

// A tall, narrow pane: the far side's player above the board, the near
// side's below it, then the latest moves run together as many rows as fit.
function drawStacked(c: Canvas, s: State, look: Look, layout: Layout, position: Position, outcome: Outcome, label: { x: number; y: number } | undefined): void {
  const x = layout.panelX
  const above = layout.boardY - 1
  const end = label !== undefined && label.y === above ? label.x - 1 : layout.barX + layout.barW
  drawPlayer(c, s, look, position, outcome, whiteBelow(s) ? -1 : 1, x, above, end - x)
  const below = layout.boardY + 8 * layout.k + 1
  drawPlayer(c, s, look, position, outcome, whiteBelow(s) ? 1 : -1, x, below, layout.panelW)
  const rows = c.h - 2 - below
  if (rows <= 0) return
  const pairs = movePairs(s).map(pair => pair.replace(/ +/g, " ").trim())
  const lines: string[] = []
  if (pairs.length === 0) {
    const note = wrapWords(noteOf(s), layout.panelW)
    if (note.length <= rows) lines.push(...note)
  }
  else {
    // Filled from the latest move back, so the newest are always shown.
    let line = ""
    for (let i = pairs.length - 1; i >= 0 && lines.length < rows; i--) {
      const pair = pairs[i] ?? ""
      const next = line === "" ? pair : `${pair}  ${line}`
      if (next.length <= layout.panelW) line = next
      else {
        if (line !== "") lines.unshift(line)
        line = pair.length <= layout.panelW ? pair : ""
      }
    }
    if (line !== "" && lines.length < rows) lines.unshift(line)
  }
  lines.slice(-rows).forEach((line, i) => write(c, x, below + 1 + i, line, look.dim))
}

// ---------- Input ----------

// Applies a change to the state and draws it; the state is copied first if
// the surface handed it over frozen.
function act(surface: Surface, change: (s: State) => boolean): void {
  const current = surface.state
  if (current === undefined) return
  const s: State = Object.isFrozen(current) ? (JSON.parse(JSON.stringify(current)) as State) : current
  if (!change(s)) return
  const next: State = { ...s, n: s.n + 1 }
  surface.setState(next)
  sync(surface, next)
}

function play(surface: object, s: State, move: number): void {
  const position = positionOf(surface, s)
  s.sans = [...s.sans, position.san(move)]
  s.moves = [...s.moves, position.uci(move)]
  s.picked = -1
  delete s.promotion
}

// A press on a square: pick a piece, move the picked one, or let it go.
function press(surface: object, s: State, square: number): boolean {
  const position = positionOf(surface, s)
  const legal = position.legalMoves()
  const outcome = outcomeOf(position, legal)
  if (outcome.over || isEngineTurn(position, s, outcome) || square < 0) return false
  s.cursor = square
  if (s.picked >= 0) {
    const moves = legal.filter(move => to64(fromOf(move)) === s.picked && to64(toOf(move)) === square)
    if (moves.length > 1) {
      s.promotion = { from: s.picked, to: square, choice: 0 }
      return true
    }
    const only = moves[0]
    if (only !== undefined) {
      play(surface, s, only)
      return true
    }
  }
  const piece = position.board[to88(square)] ?? 0
  if (piece * position.turn > 0 && legal.some(move => to64(fromOf(move)) === square)) {
    s.picked = square === s.picked ? -1 : square
    return true
  }
  if (s.picked >= 0) {
    s.picked = -1
    return true
  }
  return false
}

function promote(surface: object, s: State, choice: number): boolean {
  const promotion = s.promotion
  if (promotion === undefined) return false
  const position = positionOf(surface, s)
  const move = position.legalMoves().find(each => to64(fromOf(each)) === promotion.from && to64(toOf(each)) === promotion.to && promotionOf(each) === PROMOTIONS[choice])
  if (move === undefined) delete s.promotion
  else play(surface, s, move)
  return true
}

// Takes back to before the person's last move: that move and any reply.
function undo(s: State): boolean {
  const first = Position.fromFen(s.start).turn
  for (let i = s.moves.length - 1; i >= 0; i--) {
    if ((i % 2 === 0 ? first : -first) !== s.you) continue
    s.moves = s.moves.slice(0, i)
    s.sans = s.sans.slice(0, i)
    s.picked = -1
    delete s.promotion
    return true
  }
  return false
}

const ARROWS: Record<string, [number, number]> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0], w: [0, -1], s: [0, 1], a: [-1, 0], d: [1, 0] }

function onKey(surface: object, s: State, e: ClientKeyEvent): boolean {
  const key = e.key
  if (s.promotion) {
    const named = PROMOTION_KEYS.indexOf(key)
    if (named >= 0 && key.length === 1) return promote(surface, s, named)
    if (key === "left" || key === "right") {
      s.promotion.choice = (s.promotion.choice + (key === "left" ? 3 : 1)) % 4
      return true
    }
    if (key === "return" || key === " " || key === "space") return promote(surface, s, s.promotion.choice)
    if (key === "u" || key === "backspace") {
      delete s.promotion
      return true
    }
    return false
  }
  if (/^[1-5]$/.test(key)) {
    s.level = Number(key)
    return true
  }
  if (key === "f") {
    s.flip = !s.flip
    return true
  }
  if (key === "p") {
    s.paused = !s.paused
    return true
  }
  if (key === "n") {
    begin(s, undefined)
    return true
  }
  // Back to where this game began, the backdrop's position or the start.
  if (key === "r") {
    begin(s, { fen: s.start, white: s.white, black: s.black, lastMove: s.before })
    return true
  }
  if (key === "u") return undo(s)
  const arrow = ARROWS[key]
  if (arrow !== undefined) {
    if (!s.keyed) {
      s.keyed = true
      return true
    }
    const { column, row } = screenOf(s, s.cursor)
    const toColumn = Math.min(7, Math.max(0, column + arrow[0]))
    const toRow = Math.min(7, Math.max(0, row + arrow[1]))
    s.cursor = whiteBelow(s) ? (7 - toRow) * 8 + toColumn : toRow * 8 + (7 - toColumn)
    return true
  }
  if (key === "return" || key === " " || key === "space") {
    s.keyed = true
    return press(surface, s, s.cursor)
  }
  return false
}

function onPointer(surface: object, s: State, e: ClientPointerEvent): boolean {
  const layout = layoutOf(s.w, s.h)
  if (layout === undefined) return false
  if (e.type === "down") {
    if (s.promotion) {
      const picker = pickerOf(layout)
      const hit = e.y === picker.y ? picker.items.findIndex(x => e.x >= x && e.x < x + 5) : -1
      if (hit >= 0) return promote(surface, s, hit)
      delete s.promotion
      s.picked = -1
      return true
    }
    const square = squareAt(layout, s, e.x, e.y)
    const wasKeyed = s.keyed
    s.keyed = false
    s.down = square
    s.again = square >= 0 && square === s.picked
    if (s.again) return wasKeyed
    return press(surface, s, square) || wasKeyed
  }
  if (e.type === "up") {
    const square = squareAt(layout, s, e.x, e.y)
    const { down, again } = s
    s.down = -1
    s.again = false
    if (square < 0 || down < 0) return false
    // A second click on the picked piece lets it go.
    if (square === down) {
      if (!again) return false
      s.picked = -1
      return true
    }
    // A drag: down on a piece, up on another square, moves it there.
    if (s.picked !== down) return false
    return press(surface, s, square)
  }
  return false
}

// ---------- The clock ----------

const clocks = new WeakMap<object, () => void>()

// The clock runs only while the engine thinks, the window has the focus and
// the game is not paused.
function sync(surface: Surface, s: State): void {
  const position = positionOf(surface, s)
  const thinking = layoutOf(s.w, s.h) !== undefined && !s.paused && surface.isWindowFocused && isEngineTurn(position, s, outcomeOf(position))
  const running = clocks.get(surface)
  if (thinking && running === undefined) clocks.set(surface, surface.every(TICK_MS, () => engineTick(surface)))
  if (!thinking && running !== undefined) {
    running()
    clocks.delete(surface)
  }
}

function engineTick(surface: Surface): void {
  const s = surface.state
  if (s === undefined || s.paused || !surface.isWindowFocused) return
  const position = positionOf(surface, s)
  if (!isEngineTurn(position, s, outcomeOf(position))) return
  const key = jobKey(surface, s)
  let job = jobs.get(surface)
  if (job === undefined || job.key !== key) {
    job = newJob(position, s.level, gameSeed(s), key)
    jobs.set(surface, job)
  }
  job.level = s.level
  const depth = job.done
  const found = job
  if (!advance(job)) {
    // Each depth it finishes puts its score on the bar, the first one soon
    // after the person's move.
    if (job.done > depth) {
      act(surface, st => {
        if (jobKey(surface, st) !== key) return false
        st.score = scoreOf(found, st.game, st.moves.length, 0)
        return true
      })
    }
    return
  }
  const move = chosen(job)
  jobs.delete(surface)
  act(surface, st => {
    if (jobKey(surface, st) !== key) return false
    play(surface, st, move)
    if (found.done > 0) st.score = scoreOf(found, st.game, st.moves.length, 1)
    return true
  })
}

// ---------- The module ----------

type Props = { scene: string; ask: number; size: [number, number]; dark: boolean; start?: Start; seed?: number }

function propsOf(props: JsonValue): Props {
  const p = props !== null && typeof props === "object" && !Array.isArray(props) ? (props as Record<string, unknown>) : {}
  const size = Array.isArray(p.size) ? p.size : []
  const start = startOf(p.start)
  return {
    scene: typeof p.scene === "string" ? p.scene : "",
    ask: typeof p.ask === "number" ? p.ask : 0,
    size: [Number(size[0] ?? 0) || 72, Number(size[1] ?? 0) || 24],
    dark: p.dark !== false,
    ...(start === undefined ? {} : { start }),
    ...(typeof p.seed === "number" ? { seed: p.seed } : {}),
  }
}

function regionOf(props: Props, surface: Surface): [number, number] {
  const w = surface.columns > 0 ? surface.columns : props.size[0]
  const h = surface.rows > 0 ? surface.rows : props.size[1]
  return [Math.min(MAX_COLUMNS, Math.floor(w)), Math.min(MAX_ROWS, Math.floor(h))]
}

const Chess: ClientModule<JsonValue, State> = (raw, surface) => {
  onDesktop(surface, raw)
  const props = propsOf(raw)
  const [w, h] = regionOf(props, surface)
  const look = legible(lookOf(props.scene, props.dark))
  let s = surface.state
  if (s === undefined) {
    s = { ask: props.ask, game: 0, w, h, start: START_FEN, white: "", black: "", before: "", moves: [], sans: [], you: 1, level: 3, flip: false, cursor: 12, keyed: false, picked: -1, down: -1, again: false, paused: false, seed: props.seed ?? freshSeed(), n: 0 }
    begin(s, props.start)
    surface.onKey(e => act(surface, st => onKey(surface, st, e)))
    surface.onPointer(e => act(surface, st => onPointer(surface, st, e)))
    surface.setState(s)
  } else if (props.ask !== s.ask || w !== s.w || h !== s.h) {
    // Play pressed again starts over from the backdrop; a new size keeps the game.
    const next: State = Object.isFrozen(s) ? (JSON.parse(JSON.stringify(s)) as State) : { ...s }
    next.w = w
    next.h = h
    if (props.ask !== next.ask) {
      next.ask = props.ask
      begin(next, props.start)
    }
    next.n++
    s = next
    surface.setState(s)
  }
  sync(surface, s)
  return draw(surface, s, look)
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

export default Chess
