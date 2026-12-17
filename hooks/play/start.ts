import type { JsonValue } from "claude-code"

import { gmStartOf } from "../grandmasters"
import type { LichessData } from "../lichess"
import { feedData } from "../runtime"
import { shownStart } from "../showings"
import { START_FEN, outcomeOf, replay } from "./chess"

// Where a game picks up from the backdrop it came from, handed to the game's
// Client as `props.start` by hooks/play.tsx. Undefined starts a game fresh.
//
// For chess it is { fen, white?, black?, lastMove? } (lastMove in UCI, such
// as "e2e4"), and for checkers { board, turn, lastMove? }: 64 letters from a1
// to h8 (r and b men, R and B kings, "." empty), "red" or "black" to move,
// and the last move's squares, 0 (a1) to 63 (h8). The person plays the side
// to move.
//
// What can be known from here, scene by scene:
//
// - lichess-tv is honest. Its drawing is made from a timeline of absolute
//   times (hooks/lichess.ts), so the moves on screen now are the beats whose
//   time has come; the game is read from the feed's last load
//   (hooks/runtime.ts, feedData). With no live game the Opera Game plays on a
//   loop set by the clock, and that loop is followed here the same way.
// - Every gm-* scene draws its game when the app asks for it, chosen or the
//   next in turn, started at the moment its loop is at (hooks/grandmasters.ts),
//   so the ply on its board now is known from the clock: that position, with
//   its players, is picked up. Before the scene has been worked out (no app
//   draws it yet), its first game half way through, from the table below.
// - The board-chess scenes and the checkers scene are prebuilt SVG files
//   animated by CSS alone. Their loop starts whenever the app loads the
//   picture and nothing reports how far it has run, so what is on screen
//   cannot be known here. These pick up from the scene's own first game (the
//   one the scene opens on, whose names its caption shows), half way through
//   the stretch of it the scene plays. The checkers scene plays other games
//   at each showing (hooks/showings.ts), and the build notes where each
//   showing's first game is half way through; the table below is for its own.
//
// A position that is already over (a mate on screen) backs up one move, so
// the person has something to play.
//
// The tables below were made by replaying each scene's games with the
// scene's own code (src/themes/grandmasters/games.ts and scenes.ts' choose,
// src/themes/board-games.ts' scores, engine seeds and checkers seeds). A
// change to which games a scene plays means making them again.

const POSITIONS: Record<string, readonly [string, string, string, string]> = {
  // World Championship 2018, game 8, ply 37 of the 0-75 shown
  "lichess-gnCbmvaX": ["1rbq1rk1/1p2b2p/pN1p4/P2Pnpp1/2P5/5B2/1P1B2PP/R2Q1RK1 b - - 0 19", "Fabiano Caruana", "Magnus Carlsen", "c2c4"],
  // engine game, ply 53 of the 16-90 shown
  "engine-magnus-fabi-1": ["1r1r4/pp3pk1/3p2pp/4p3/2P1P1nP/3PP1P1/PP1K4/3R1R2 b - - 0 27", "Magnus Carlsen", "Fabiano Caruana", "h2h4"],
  // Tal Memorial 2013, ply 57 of the 22-93 shown
  "lichess-Mf1ljSu5": ["1q3r1k/3nrp1p/b2N4/p1pPP3/Pp3Q2/1P6/6BP/2R1R2K b - - 0 29", "Magnus Carlsen", "Hikaru Nakamura", "f2f4"],
  // engine game, ply 30 of the 0-60 shown
  "engine-magnus-hikaru-1": ["r2q1k2/ppp2ppp/4b3/3p4/2PPn3/3QPN2/P4PPP/R4RK1 w - - 0 16", "Magnus Carlsen", "Hikaru Nakamura", "g8f8"],
  // World Championship 2013, game 9, ply 28 of the 0-56 shown
  "lichess-MXF8wCPS": ["r1bq1rk1/5ppp/5n2/pp1p4/2pP2P1/PnP1PPN1/R5BP/2BQ1RK1 w - - 0 15", "Viswanathan Anand", "Magnus Carlsen", "a7a5"],
  // engine game, ply 45 of the 8-83 shown
  "engine-magnus-vishy-1": ["r3r1k1/4bppp/p2p4/3Ppq2/4N1b1/2Q2N2/P4PPP/1RB1R1K1 b - - 4 23", "Magnus Carlsen", "Viswanathan Anand", "c7c3"],
  // World Championship 2024, game 1, ply 47 of the 10-84 shown
  "lichess-4a8tsIHQ": ["4k2r/1p1b1ppp/4p3/3pPPb1/1PrN2PP/p1Pq4/PnR2BB1/4QRK1 b k - 0 24", "Gukesh Dommaraju", "Ding Liren", "h2h4"],
  // engine game, ply 21 of the 0-43 shown
  "engine-gukesh-ding-1": ["rnb1k2r/ppp3pp/4pp2/3pN1q1/2PP3P/4PQ2/PP3PP1/R3KB1R b KQkq - 0 11", "Gukesh Dommaraju", "Ding Liren", "h2h4"],
  // Linares 1994, ply 57 of the 22-92 shown
  "lichess-teqYjeoe": ["2r1r2k/3nBpp1/pp1p3p/4pP2/Pq2n3/1N6/1PP1B1PP/3RRQ1K b - - 0 29", "Judit Polgár", "Garry Kasparov", "h4e7"],
  // engine game, ply 30 of the 0-61 shown
  "engine-kasparov-judit-1": ["1r1qk2r/p1pb1ppp/4p3/3nN3/1p1PP3/Q5P1/PP3PBP/R3K2R w KQk - 0 16", "Garry Kasparov", "Judit Polgár", "b5b4"],
  // engine game, ply 15 of the 0-31 shown
  "engine-messi-ronaldo-1": ["r1bqkb1r/1p1n1ppp/p3pn2/3p4/3NP3/2NB4/PPP1QPPP/R1B2RK1 b kq - 3 8", "Lionel Messi", "Cristiano Ronaldo", "d1e2"],
  // World Championship 2018, game 12, ply 31 of the 0-62 shown
  "lichess-oLo7q12t": ["r2qkb1r/1p3pp1/p2p2n1/3Ppb1p/1QP4P/2N1B3/PP3PP1/R3KB1R b KQkq - 1 16", "Fabiano Caruana", "Magnus Carlsen", "b5c3"],
  // engine game, ply 32 of the 0-64 shown
  "engine-fabi-magnus-2": ["r4rk1/pp2qpp1/2p4p/3p4/3P1Pnb/1QN1P1P1/PP2K2P/R4B1R w - - 0 17", "Fabiano Caruana", "Magnus Carlsen", "f6g4"],
  // Clutch Chess Champions Showdown 2025, ply 33 of the 0-67 shown
  "lichess-aRWPtH7a": ["r1b2rk1/6p1/p3pq1p/1pbp4/8/P1NP2B1/1P1Q1PPP/4RRK1 b - - 0 17", "Magnus Carlsen", "Hikaru Nakamura", "c2d3"],
  // engine game, ply 53 of the 16-90 shown
  "engine-hikaru-magnus-2": ["r5r1/p5p1/1p3nkp/3pQ3/3P4/8/PPP2PPP/3R2K1 b - - 6 27", "Hikaru Nakamura", "Magnus Carlsen", "e1d1"],
  // World Championship 2014, game 2, ply 34 of the 0-69 shown
  "lichess-SagdgFch": ["r1br1nk1/2q3pp/1pp2p2/p3p2Q/P3P2N/R6P/1PP2PP1/2B1R1K1 w - - 0 18", "Magnus Carlsen", "Viswanathan Anand", "f7f6"],
  // engine game, ply 35 of the 0-71 shown
  "engine-vishy-magnus-2": ["r2q1rk1/2p3pp/p3p3/4Q3/1pNpP3/3P4/PPP1nPPP/R4R1K b - - 2 18", "Viswanathan Anand", "Magnus Carlsen", "g1h1"],
  // World Championship 2024, game 3, ply 37 of the 0-74 shown
  "lichess-GNKGs8SP": ["r3kb2/pp1n1pn1/2p3p1/3p2Pr/3PP3/1PN2PB1/1PbN4/R3KBR1 b Qq - 0 19", "Gukesh Dommaraju", "Ding Liren", "e2e4"],
  // engine game, ply 53 of the 16-90 shown
  "engine-ding-gukesh-2": ["3rr1k1/p5b1/4p1qp/4B1p1/2pPR1P1/P1P5/2Q2P1P/2R3K1 b - - 1 27", "Ding Liren", "Gukesh Dommaraju", "a1c1"],
  // Eurotel Trophy, Prague 2002, ply 53 of the 16-90 shown
  "lichess-nNn0aBSw": ["2b3rk/5p1p/p7/3Bp3/RN2Pp2/2PKbP2/1P4qP/3Q4 b - - 3 27", "Judit Polgár", "Garry Kasparov", "a8d5"],
  // engine game, ply 24 of the 0-49 shown
  "engine-judit-kasparov-2": ["r1b1kb1r/1pq2ppp/p7/2pnpN2/4P3/3B4/PPP2PPP/R2Q1RK1 w kq - 0 13", "Judit Polgár", "Garry Kasparov", "f6d5"],
  // engine game, ply 36 of the 0-72 shown
  "engine-ronaldo-messi-2": ["2rk3r/pp1nbppp/1q2p3/3pP1B1/2pn3P/P4bP1/1PPN1PBR/1R1QK3 w - - 0 19", "Cristiano Ronaldo", "Lionel Messi", "g4f3"],
  // World Championship 2018, rapid tiebreak 1, ply 73 of the 38-109 shown
  "lichess-hPdDIe9q": ["8/2R3p1/p7/4kP1p/4P2P/r5P1/6K1/8 b - - 2 37", "Magnus Carlsen", "Fabiano Caruana", "c4c7"],
  // World Championship 2014, game 6, ply 37 of the 0-75 shown
  "lichess-Gf1tgtQw": ["5nrr/1bk2pp1/pp2p2p/2p1P2P/2P5/2PBB1R1/P4PP1/2K4R b - - 5 19", "Magnus Carlsen", "Viswanathan Anand", "f4e3"],
  // World Championship 2024, game 14, ply 81 of the 46-116 shown
  "lichess-b1p10T68": ["8/5p2/6bk/4r1pp/R7/5BP1/5P2/6K1 b - - 5 41", "Ding Liren", "Gukesh Dommaraju", "g2g1"],
  // Russia vs the Rest of the World 2002, ply 47 of the 10-84 shown
  "lichess-vBGaCkaS": ["r3kb2/ppp3pr/2p2pb1/4PN2/5BP1/6K1/PPPR1P2/R7 b - - 1 24", "Judit Polgár", "Garry Kasparov", "e3f4"],
  // engine game, ply 53 of the 16-90 shown
  "engine-messi-ronaldo-3": ["2b5/1pp3pk/r5np/p2B1p2/3N4/2P5/P2K2PP/1R6 b - - 2 27", "Lionel Messi", "Cristiano Ronaldo", "b3d5"],
  // World Championship 2018, rapid tiebreak 2, ply 28 of the 0-56 shown
  "lichess-oI7SdvND": ["rq2kb1r/1p1b1pp1/3p2n1/p2Pp2p/1QP4P/2N1B3/PP3PP1/R3KB1R w KQkq - 0 15", "Fabiano Caruana", "Magnus Carlsen", "a6a5"],
  // World Championship 2014, game 11, ply 51 of the 14-89 shown
  "lichess-0gMBjsOj": ["r2r1b2/2p2p2/2k1bNnp/p1pNP1p1/P1P3P1/2B2K1P/5P2/3RR3 b - - 2 26", "Magnus Carlsen", "Viswanathan Anand", "g3f3"],
  // engine game, ply 53 of the 16-90 shown
  "engine-ronaldo-messi-4": ["3r2k1/2pb2p1/p1B1p3/1pb2p1p/2n2P2/1pN1P1P1/1P5P/1RBR2K1 b - - 6 27", "Cristiano Ronaldo", "Lionel Messi", "g2c6"],
  // The Immortal Game, London, 1851, ply 22 of 45
  "immortal": ["rnb1kb1r/p2p1ppp/5n2/1p3Nq1/4PpP1/3P4/PPP4P/RNBQ1KR1 w kq - 0 12", "Adolf Anderssen", "Lionel Kieseritzky", "c6b5"],
  // the engines' game 1 (seed 34), ply 24 of 49
  "engine-34": ["r1q2rk1/pp3pp1/3bbn2/2nNp2p/2BpP3/P2P1N2/2P2PPP/R1BQ1RK1 w - - 6 13", "White engine", "Black engine", "d8c8"],
}

// Which game each scene opens with.
const SCENE_GAMES: Record<string, string> = {
  "gm-noir-magnus-fabi": "lichess-gnCbmvaX",
  "gm-noir-magnus-fabi-engine": "engine-magnus-fabi-1",
  "gm-noir-magnus-hikaru": "lichess-Mf1ljSu5",
  "gm-noir-magnus-hikaru-engine": "engine-magnus-hikaru-1",
  "gm-noir-magnus-vishy": "lichess-MXF8wCPS",
  "gm-noir-magnus-vishy-engine": "engine-magnus-vishy-1",
  "gm-noir-gukesh-ding": "lichess-4a8tsIHQ",
  "gm-noir-gukesh-ding-engine": "engine-gukesh-ding-1",
  "gm-noir-kasparov-judit": "lichess-teqYjeoe",
  "gm-noir-kasparov-judit-engine": "engine-kasparov-judit-1",
  "gm-noir-messi-ronaldo": "engine-messi-ronaldo-1",
  "gm-explainer-magnus-fabi": "lichess-oLo7q12t",
  "gm-explainer-magnus-fabi-engine": "engine-fabi-magnus-2",
  "gm-explainer-magnus-hikaru": "lichess-aRWPtH7a",
  "gm-explainer-magnus-hikaru-engine": "engine-hikaru-magnus-2",
  "gm-explainer-magnus-vishy": "lichess-SagdgFch",
  "gm-explainer-magnus-vishy-engine": "engine-vishy-magnus-2",
  "gm-explainer-gukesh-ding": "lichess-GNKGs8SP",
  "gm-explainer-gukesh-ding-engine": "engine-ding-gukesh-2",
  "gm-explainer-kasparov-judit": "lichess-nNn0aBSw",
  "gm-explainer-kasparov-judit-engine": "engine-judit-kasparov-2",
  "gm-explainer-messi-ronaldo": "engine-ronaldo-messi-2",
  "gm-painted-magnus-fabi": "lichess-hPdDIe9q",
  "gm-painted-magnus-fabi-engine": "engine-magnus-fabi-1",
  "gm-painted-magnus-hikaru": "lichess-Mf1ljSu5",
  "gm-painted-magnus-hikaru-engine": "engine-magnus-hikaru-1",
  "gm-painted-magnus-vishy": "lichess-Gf1tgtQw",
  "gm-painted-magnus-vishy-engine": "engine-magnus-vishy-1",
  "gm-painted-gukesh-ding": "lichess-b1p10T68",
  "gm-painted-gukesh-ding-engine": "engine-gukesh-ding-1",
  "gm-painted-kasparov-judit": "lichess-vBGaCkaS",
  "gm-painted-kasparov-judit-engine": "engine-kasparov-judit-1",
  "gm-painted-messi-ronaldo": "engine-messi-ronaldo-3",
  "gm-cabin-magnus-fabi": "lichess-oI7SdvND",
  "gm-cabin-magnus-fabi-engine": "engine-fabi-magnus-2",
  "gm-cabin-magnus-hikaru": "lichess-aRWPtH7a",
  "gm-cabin-magnus-hikaru-engine": "engine-hikaru-magnus-2",
  "gm-cabin-magnus-vishy": "lichess-0gMBjsOj",
  "gm-cabin-magnus-vishy-engine": "engine-vishy-magnus-2",
  "gm-cabin-gukesh-ding": "lichess-4a8tsIHQ",
  "gm-cabin-gukesh-ding-engine": "engine-ding-gukesh-2",
  "gm-cabin-kasparov-judit": "lichess-teqYjeoe",
  "gm-cabin-kasparov-judit-engine": "engine-judit-kasparov-2",
  "gm-cabin-messi-ronaldo": "engine-ronaldo-messi-4",
  "board-chess-classics": "immortal",
  "board-chess-engines": "engine-34",
}

// The checkers scene's game 1 (seed 4), ply 34 of 69: 64 squares a1 to h8.
const CHECKERS = { board: "r............r.rr..........r.r...........b.b.b.b......b..R......", turn: "black", lastMove: [6,13] } as const

type Chess = { fen: string; white?: string; black?: string; lastMove?: string }

// The Opera Game as lichess-tv plays it with no live game, and its loop's
// timing (hooks/lichess.ts: OPERA_START_MS, OPERA_BEAT_MS, OPERA_HOLD_MS,
// OPERA_RESET_MS, and the 800 ms rest after).
const OPERA = "e2e4 e7e5 g1f3 d7d6 d2d4 c8g4 d4e5 g4f3 d1f3 d6e5 f1c4 g8f6 f3b3 d8e7 b1c3 c7c6 c1g5 b7b5 c3b5 c6b5 c4b5 b8d7 e1c1 a8d8 d1d7 d8d7 h1d1 e7e6 b5d7 f6d7 b3b8 d7b8 d1d8".split(" ")
const OPERA_START_MS = 3_000
const OPERA_BEAT_MS = 2_600
const OPERA_HOLD_MS = 7_000
const OPERA_LOOP_MS = OPERA_START_MS + OPERA.length * OPERA_BEAT_MS + OPERA_HOLD_MS + 1_800 + 800

// The chess position after `count` of `moves`, backed up one move while it
// is already over.
function chessAfter(moves: readonly string[], count: number, white: string, black: string): Chess | undefined {
  for (let ply = Math.min(count, moves.length); ply >= 0; ply--) {
    const position = replay(START_FEN, moves.slice(0, ply))
    if (position.ply !== ply) continue
    if (outcomeOf(position).over) continue
    const lastMove = moves[ply - 1]
    return { fen: position.fen(), white, black, ...(lastMove === undefined ? {} : { lastMove }) }
  }
  return undefined
}

function operaAt(now: number): Chess | undefined {
  const t = ((now % OPERA_LOOP_MS) + OPERA_LOOP_MS) % OPERA_LOOP_MS
  // Between games the pieces go home: a fresh game.
  if (t >= OPERA_START_MS + OPERA.length * OPERA_BEAT_MS + OPERA_HOLD_MS) return undefined
  const played = Math.min(OPERA.length, Math.max(0, Math.floor((t - OPERA_START_MS) / OPERA_BEAT_MS) + 1))
  if (played === 0) return undefined
  return chessAfter(OPERA, played, "Paul Morphy", "Duke Karl & Count Isouard")
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

const playerName = (player: unknown): string => {
  if (!isObject(player) || typeof player.name !== "string") return ""
  const title = typeof player.title === "string" ? `${player.title} ` : ""
  const rating = typeof player.rating === "number" ? ` (${player.rating})` : ""
  return `${title}${player.name}${rating}`
}

// The live game at `now`: the last beat whose time has come, or before the
// first, the position it is about to glide to (or from, when not a jump).
function lichessAt(data: LichessData | undefined, now: number): Chess | undefined {
  if (!isObject(data)) return operaAt(now)
  const game = data.game
  if (data.ok !== true || !isObject(game) || !Array.isArray(game.plies) || !Array.isArray(data.timeline)) return operaAt(now)
  const first = data.timeline[0]
  if (first === undefined) return undefined
  let shown = first.jump === true ? first.ply : Math.max(0, first.ply - 1)
  for (const beat of data.timeline) if (beat.at <= now) shown = beat.ply
  const moves = game.plies.map(ply => ply.uci)
  return chessAfter(moves, shown, playerName(game.white), playerName(game.black))
}

// `live` is lichess-tv's feed data; left out, it is read from the runtime.
export const startOf = (scene: string, now: number, live?: unknown): JsonValue | undefined => {
  if (scene === "lichess-tv") return lichessAt((live ?? feedData("lichess")) as LichessData | undefined, now)
  // Another showing of the checkers scene plays other games: its own first one, half way (hooks/showings.ts).
  const varied = shownStart(scene)
  if (scene === "board-checkers") return isObject(varied) && typeof varied.board === "string" ? (varied as JsonValue) : { board: CHECKERS.board, turn: CHECKERS.turn, lastMove: [...CHECKERS.lastMove] }
  const shown = scene.startsWith("gm-") ? gmStartOf(scene, now) : undefined
  if (shown !== undefined) return chessAfter(shown.moves, shown.ply, shown.white, shown.black)
  const game = SCENE_GAMES[scene]
  const position = game === undefined ? undefined : POSITIONS[game]
  if (position === undefined) return undefined
  const [fen, white, black, lastMove] = position
  return { fen, white, black, lastMove }
}
