import { readPgn, sanToUci } from "../../chess/chess"
import type { PlayerId } from "./model"

// The games between each drawn pair, read from players' PGN files (pgnmentor.com's
// player files, src/chess/pgn/NOTICE.md): every game whose two players are
// both one pair's, at any time control, with its event, site, date, round,
// result and time control, and its opening where the ECO code names one.
// Pure: it takes the files' text, so a test can hand in a small fixture.

// The pairs drawn, as the scenes' ids name them (src/themes/grandmasters/scenes.ts).
export const PAIRS = ["magnus-fabi", "magnus-hikaru", "magnus-vishy", "gukesh-ding", "kasparov-judit", "messi-ronaldo"] as const
export type PairId = (typeof PAIRS)[number]

export const pairOfPlayers = (a: PlayerId, b: PlayerId): PairId | undefined => PAIRS.find(pair => pair === `${a}-${b}` || pair === `${b}-${a}`)

// A PGN name as one of the drawn players. The files spell a player several
// ways ("Carlsen,M", "Carlsen,Magnus"); a consultation game ("A:B") or a game
// against a computer ("Anand,V / FRITZ7") is no one's, and namesakes
// (Anand,Vignesh; Kasparov,Georgy; Polgar, Zsuzsa) are left out.
const NAMES: readonly (readonly [RegExp, PlayerId])[] = [
  [/^Carlsen,\s*M(agnus)?$/, "magnus"],
  [/^Caruana,\s*F(abiano)?$/, "fabi"],
  [/^Nakamura,\s*Hi?(karu)?$/, "hikaru"],
  [/^Anand,\s*V(iswanathan)?$/, "vishy"],
  [/^Gukesh,?\s*D\.?$/, "gukesh"],
  [/^Ding,?\s*L(iren)?$/, "ding"],
  [/^Kasparov,\s*G(ar+y|\.)?$/, "kasparov"],
  [/^Polgar,\s*Ju(dit)?$/, "judit"],
]
export function playerOf(name: string): PlayerId | undefined {
  const trimmed = name.trim()
  return NAMES.find(([pattern]) => pattern.test(trimmed))?.[1]
}

export type TimeControl = "classical" | "rapid" | "blitz" | "bullet" | "armageddon" | "blindfold"

// The files carry no TimeControl tag, so the event's name says it: "Rapid",
// "Blitz", "Bullet", an armageddon, a blindfold game, a clock written out
// ("5m+2spm"), or an event known to be played fast: chess.com's Titled
// Tuesday and 3+0 Thursday and its Speed Chess are blitz; the online tours
// (Champions Chess Tour, Carlsen's tour, Clutch Chess, the Global Chess
// League) and a few over-the-board events (Eurotel Prague 2002, Russia v the
// World 2002, Geneva 1996, Cap d'Agde, Mainz) are rapid. Anything else is
// classical. A tiebreak at a classical event names its speed ("WCh Rapid TB").
const RAPID_EVENTS =
  /rapid|\brpd\b|carlsen tour|carlsen inv|lindores|ftx crypto|airthings|chessable|nic classic|meltwater|skilling|\bcct\b|aimchess|julius baer|opera euro|goldmoney|esports|\bai cup|chess\.com classic|clutch chess|global chess league|\bgcl\b|charity cup|legends of chess|casablanca|pro league|arctic stars|champions showdown|eurotel|rus vs\.? row|geneve credit suisse|trophee ccas|^chess classic|botvinnik memorial/
export function timeControlOf(event: string, round = ""): TimeControl {
  const text = `${event} ${round}`.toLowerCase()
  if (/armageddon/.test(text)) return "armageddon"
  const clock = /(\d+)m\+\d+spm/.exec(text)
  if (clock !== null) return Number(clock[1]) < 3 ? "bullet" : Number(clock[1]) < 10 ? "blitz" : "rapid"
  if (/bullet/.test(text)) return "bullet"
  if (/blitz|\bbl\b|titled tue|3-0 thu|speed ?chess|\bspeed\b/.test(text)) return "blitz"
  if (/blind/.test(text)) return "blindfold"
  if (RAPID_EVENTS.test(text)) return "rapid"
  return "classical"
}

// One game between a pair, as the build keeps it.
export type PairGame = {
  white: PlayerId
  black: PlayerId
  event: string
  site: string
  date: string
  round: string
  result: "1-0" | "0-1" | "1/2-1/2"
  tc: TimeControl
  eco?: string
  // the moves from the standard start, in UCI
  moves: string[]
}

// The games of a PGN file, one text each.
export function splitPgn(text: string): string[] {
  const games: string[] = []
  let current: string[] = []
  let inMoves = false
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const isTag = /^\s*\[\w+\s+"/.test(line)
    if (isTag && inMoves) {
      games.push(current.join("\n"))
      current = []
      inMoves = false
    }
    if (!isTag && line.trim() !== "") inMoves = true
    current.push(line)
  }
  if (current.some(line => line.trim() !== "")) games.push(current.join("\n"))
  return games
}

// What reading the files came to: the games kept, by pair, newest first,
// each once; and what was left out, counted by reason.
export type Extracted = { games: Record<PairId, PairGame[]>; skipped: Record<string, number> }

export function extractPairs(files: readonly string[]): Extracted {
  const games = Object.fromEntries(PAIRS.map(pair => [pair, [] as PairGame[]])) as Record<PairId, PairGame[]>
  const skipped: Record<string, number> = {}
  const skip = (why: string) => (skipped[why] = (skipped[why] ?? 0) + 1)
  const seen = new Set<string>()
  for (const file of files) {
    for (const text of splitPgn(file)) {
      const { tags, sans } = readPgn(text)
      const white = playerOf(tags.White ?? "")
      const black = playerOf(tags.Black ?? "")
      if (white === undefined || black === undefined) continue
      const pair = pairOfPlayers(white, black)
      if (pair === undefined) continue
      const result = tags.Result
      if (result !== "1-0" && result !== "0-1" && result !== "1/2-1/2") {
        skip("no result")
        continue
      }
      // A game from another start (Chess960, a set position) has no standard moves.
      if (tags.SetUp === "1" || tags.FEN !== undefined) {
        skip("not from the standard start")
        continue
      }
      let moves: string[]
      try {
        moves = sanToUci(sans)
      } catch {
        skip("a move that is not legal from the standard start")
        continue
      }
      if (moves.length < 2) {
        skip("fewer than two moves")
        continue
      }
      const date = (tags.Date ?? "").replace(/\?+/g, "??")
      // Both players' files hold the game, sometimes under other spellings.
      const key = `${white}|${black}|${date.slice(0, 7)}|${moves.join(" ")}`
      if (seen.has(key)) continue
      seen.add(key)
      const event = (tags.Event ?? "").trim()
      const round = (tags.Round ?? "").trim().replace(/^[?-]+$/, "")
      const eco = /^[A-E]\d\d$/.test(tags.ECO ?? "") ? tags.ECO : undefined
      games[pair].push({ white, black, event, site: (tags.Site ?? "").trim().replace(/^\?+$/, ""), date, round, result, tc: timeControlOf(event, round), ...(eco === undefined ? {} : { eco }), moves })
    }
  }
  for (const pair of PAIRS) games[pair].sort((a, b) => b.date.localeCompare(a.date) || roundOrder(b.round) - roundOrder(a.round))
  return { games, skipped }
}

// "8", "1.2", "2.10": later rounds sort later.
const roundOrder = (round: string): number => round.split(".").reduce((sum, part, i) => sum + (Number(part) || 0) / 100 ** i, 0)

// ---------- openings ----------

// The opening an ECO code names, at the level of detail the codes carry
// (Encyclopaedia of Chess Openings, the volumes A to E). The first range
// that holds the code wins, so a narrow one comes before the wide one round it.
const OPENINGS: readonly (readonly [string, string, string])[] = [
  ["A00", "A00", "Irregular opening"],
  ["A01", "A01", "Nimzo-Larsen Attack"],
  ["A02", "A03", "Bird's Opening"],
  ["A07", "A08", "King's Indian Attack"],
  ["A04", "A09", "Réti Opening"],
  ["A10", "A39", "English Opening"],
  ["A40", "A41", "Queen's Pawn Game"],
  ["A42", "A42", "Modern Defence"],
  ["A43", "A44", "Old Benoni"],
  ["A45", "A46", "Queen's Pawn Game"],
  ["A47", "A47", "Queen's Indian Defence"],
  ["A48", "A48", "London System"],
  ["A49", "A50", "Queen's Pawn Game"],
  ["A51", "A52", "Budapest Gambit"],
  ["A53", "A55", "Old Indian Defence"],
  ["A56", "A56", "Benoni Defence"],
  ["A57", "A59", "Benko Gambit"],
  ["A60", "A79", "Modern Benoni"],
  ["A80", "A99", "Dutch Defence"],
  ["B00", "B00", "King's Pawn Opening"],
  ["B01", "B01", "Scandinavian Defence"],
  ["B02", "B05", "Alekhine's Defence"],
  ["B06", "B06", "Modern Defence"],
  ["B07", "B09", "Pirc Defence"],
  ["B10", "B19", "Caro-Kann Defence"],
  ["B22", "B22", "Sicilian, Alapin"],
  ["B23", "B26", "Sicilian, Closed"],
  ["B30", "B31", "Sicilian, Rossolimo"],
  ["B32", "B32", "Sicilian, Kalashnikov"],
  ["B33", "B33", "Sicilian, Sveshnikov"],
  ["B34", "B39", "Sicilian, Accelerated Dragon"],
  ["B41", "B43", "Sicilian, Kan"],
  ["B44", "B49", "Sicilian, Taimanov"],
  ["B51", "B52", "Sicilian, Moscow"],
  ["B56", "B59", "Sicilian, Classical"],
  ["B60", "B69", "Sicilian, Richter-Rauzer"],
  ["B70", "B79", "Sicilian, Dragon"],
  ["B80", "B89", "Sicilian, Scheveningen"],
  ["B90", "B99", "Sicilian, Najdorf"],
  ["B20", "B99", "Sicilian Defence"],
  ["C15", "C19", "French, Winawer"],
  ["C03", "C09", "French, Tarrasch"],
  ["C02", "C02", "French, Advance"],
  ["C00", "C19", "French Defence"],
  ["C21", "C22", "Centre Game"],
  ["C23", "C24", "Bishop's Opening"],
  ["C25", "C29", "Vienna Game"],
  ["C30", "C39", "King's Gambit"],
  ["C41", "C41", "Philidor Defence"],
  ["C42", "C43", "Petrov's Defence"],
  ["C45", "C45", "Scotch Game"],
  ["C46", "C46", "Three Knights Game"],
  ["C47", "C49", "Four Knights Game"],
  ["C51", "C52", "Evans Gambit"],
  ["C50", "C54", "Italian Game"],
  ["C55", "C59", "Two Knights Defence"],
  ["C65", "C67", "Ruy Lopez, Berlin"],
  ["C68", "C69", "Ruy Lopez, Exchange"],
  ["C80", "C83", "Ruy Lopez, Open"],
  ["C89", "C89", "Ruy Lopez, Marshall"],
  ["C84", "C99", "Ruy Lopez, Closed"],
  ["C60", "C99", "Ruy Lopez"],
  ["C20", "C99", "King's Pawn Game"],
  ["D07", "D07", "Chigorin Defence"],
  ["D08", "D09", "Albin Countergambit"],
  ["D00", "D06", "Queen's Pawn Game"],
  ["D10", "D19", "Slav Defence"],
  ["D20", "D29", "Queen's Gambit Accepted"],
  ["D32", "D34", "Queen's Gambit Declined, Tarrasch"],
  ["D43", "D49", "Semi-Slav Defence"],
  ["D30", "D69", "Queen's Gambit Declined"],
  ["D70", "D79", "Neo-Grünfeld Defence"],
  ["D80", "D99", "Grünfeld Defence"],
  ["E01", "E09", "Catalan Opening"],
  ["E11", "E11", "Bogo-Indian Defence"],
  ["E12", "E19", "Queen's Indian Defence"],
  ["E20", "E59", "Nimzo-Indian Defence"],
  ["E60", "E99", "King's Indian Defence"],
  ["E00", "E10", "Queen's Pawn Game"],
]
export function openingOf(eco: string | undefined): string | undefined {
  if (eco === undefined || !/^[A-E]\d\d$/.test(eco)) return undefined
  return OPENINGS.find(([low, high]) => eco >= low && eco <= high)?.[2]
}

// ---------- how a game's event reads ----------

// The event and round as a plate and a list say them: the files' short forms
// spelled out ("Tal Mem" is the Tal Memorial), a world championship match's
// round as its game ("WCh 2024", round "11.1": "World Championship 2024,
// game 11"), and its tiebreaks after the year ("WCh Rapid TB 2018", round 1:
// "World Championship 2018, rapid tiebreak 1"), as the famous games are named.
export function labelOf(event: string, round: string | undefined): string {
  const named = event.replace(/\bMem\b/, "Memorial").replace(/\bBl\b/, "Blitz")
  const match = /^WCh(?: (Rapid|Blitz))?( TB)? (\d{4})$/.exec(named) ?? /^(World (?:Rapid|Blitz))( TB) (\d{4})$/.exec(named)
  const game = round === undefined ? undefined : /^(\d+)(?:\.1)?$/.exec(round)?.[1]
  if (match !== null && game !== undefined) {
    const [, speed, tiebreak, year] = match
    const head = speed?.startsWith("World") ? `${speed} ${year}` : `World Championship ${year}`
    const kind = tiebreak === undefined ? "game" : speed === undefined || speed.startsWith("World") ? "tiebreak" : `${speed.toLowerCase()} tiebreak`
    return `${head}, ${kind} ${game}`
  }
  const spelled = named.replace(/^WCh\b/, "World Championship")
  return round ? `${spelled}, round ${round}` : spelled
}
