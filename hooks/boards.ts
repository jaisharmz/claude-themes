import type { Entry } from "./catalog"
import type { NowSection } from "./now"

// The chess board scenes that play several games in one loop (Chess classics'
// six famous games, Chess engines' four): a menu picks the game to start on,
// saved as `chess.<scene id>`, the game's number from 1 (src/SETTINGS.md).
// Every animation in these scenes shares the one loop and starts at zero, so
// a negative animation-delay on them all starts the loop at the chosen game;
// the games then play on in turn. Each game's caption fades in on its own
// keyframes (`c<n>`), which say where in the loop the game starts, so nothing
// here depends on how the build timed them.
export const CHESS_PICKS: ReadonlySet<string> = new Set(["board-chess-classics", "board-chess-engines"])
export const isChessPick = (entry: Entry): boolean => CHESS_PICKS.has(entry.id)

export type ChessGame = { title: string; place: string; start: number }
export type ChessGames = { loop: number; games: ChessGame[] }

// The loop's length and each game's title, place and start in seconds, read
// off the scene's own drawing; undefined when it is not shaped that way.
export function chessGamesOf(svg: string): ChessGames | undefined {
  const loop = Number(/animation:none ([\d.]+)s/.exec(svg)?.[1])
  if (!Number.isFinite(loop) || loop <= 0) return undefined
  const games: ChessGame[] = []
  const captions = /animation-name:c(\d+);[^"]*"><text class="ink"[^>]*>([^<]*)<\/text><text class="soft"[^>]*>([^<]*)<\/text>/g
  for (const match of svg.matchAll(captions)) {
    const index = Number(match[1])
    const frames = new RegExp(`@keyframes c${index}\\{([^@]*?\\})\\}`).exec(svg)?.[1] ?? ""
    // the first moment past 0% where the caption is still hidden, just before it fades in
    const hidden = [...frames.matchAll(/([\d.,%]+)\{opacity:0\}/g)].flatMap(each => (each[1] ?? "").split(",").map(part => Number.parseFloat(part))).filter(at => at > 0 && at < 100).sort((a, b) => a - b)
    const start = index === 0 ? 0 : (hidden[0] ?? Number.NaN) / 100 * loop
    if (!Number.isFinite(start)) return undefined
    games[index] = { title: unescape(match[2] ?? ""), place: unescape(match[3] ?? ""), start }
  }
  return games.length === 0 || games.some(game => game === undefined) ? undefined : { loop, games }
}

const unescape = (text: string): string => text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim()

// The game chosen for a scene, a number from 1, or undefined for every game in turn.
export function chessChoiceOf(raw: Readonly<Record<string, unknown>>, id: string): number | undefined {
  const own = raw.chess
  const value = typeof own === "object" && own !== null && !Array.isArray(own) ? (own as Record<string, unknown>)[id] : undefined
  const number = typeof value === "string" ? Number(value) : value
  return typeof number === "number" && Number.isInteger(number) && number >= 1 && number <= 99 ? number : undefined
}

// What each session last saw chosen, and since when: a game chosen while the
// scene is watched starts then; one already chosen when a session first looks
// starts when the scene was last chosen, so the open chats show the same move.
const seen = new Map<string, { game: number; since: number }>()
function sinceOf(id: string, game: number, chosenAt: number, now: number): number {
  const held = seen.get(id)
  const since = held === undefined ? chosenAt : held.game !== game ? now : held.since
  seen.set(id, { game, since })
  return Math.max(since, chosenAt)
}

// The name the app is given while a game is chosen: the game and when it
// started, so choosing again (or another game) draws it anew.
export function chessName(entry: Entry, raw: Readonly<Record<string, unknown>>, chosenAt: number, now: number): string | undefined {
  if (!isChessPick(entry)) return undefined
  const game = chessChoiceOf(raw, entry.id)
  if (game === undefined) {
    seen.delete(entry.id)
    return undefined
  }
  return `${entry.scene}_c${game}-${sinceOf(entry.id, game, chosenAt, now).toString(36)}`
}

// The games each scene's drawing holds, read as it is served, for the menus'
// rows (hooks/now.ts).
const held = new Map<string, ChessGames>()
export const heldChess = (id: string): ChessGames | undefined => held.get(id)

// The drawing for a name: the scene's own file, started at the chosen game
// and as far into it as the time since it started.
export async function chessSource(entry: Entry, name: string, now: number, file: (name: string) => Promise<string>): Promise<string> {
  const svg = await file(entry.file)
  const games = held.get(entry.id) ?? chessGamesOf(svg)
  if (games !== undefined) held.set(entry.id, games)
  const tail = /_c(\d+)-([0-9a-z]+)$/.exec(name)
  const game = games?.games[Number(tail?.[1]) - 1]
  if (tail === null || games === undefined || game === undefined) return svg
  const into = (game.start + Math.max(0, (now - parseInt(tail[2] ?? "0", 36)) / 1000)) % games.loop
  return withStart(svg, into)
}

// Every animation of the scene started `seconds` into its loop.
export function withStart(svg: string, seconds: number): string {
  const delay = `.e,.s{animation-delay:-${Math.round(seconds * 1000) / 1000}s}`
  // before the reduced-motion rule, which stays last in the style
  const still = "@media (prefers-reduced-motion"
  return svg.includes(still) ? svg.replace(still, `${delay}${still}`) : svg.includes("</style>") ? svg.replace("</style>", `${delay}</style>`) : svg
}

// "On screen now" for these scenes: each game, the one chosen ●, else none;
// Enter starts the scene on it. A menu lists "Every game in turn" before them.
export function chessSections(entry: Entry, raw: Readonly<Record<string, unknown>>): { sections: NowSection[]; waiting?: string } {
  const games = held.get(entry.id)
  if (games === undefined) return { sections: [], waiting: "the scene's games have not been read yet" }
  const chosen = chessChoiceOf(raw, entry.id)
  const items = games.games.map((game, index) => ({
    id: `game:${index + 1}`,
    label: /^game \d+ of \d+$/i.test(game.place) ? `${game.place[0]?.toUpperCase()}${game.place.slice(1)}` : game.title,
    note: /^game \d+ of \d+$/i.test(game.place) ? game.title : game.place,
    ...(chosen === index + 1 ? { isShown: true as const } : {}),
    applies: entry.id,
    writes: { chess: { [entry.id]: index + 1 } },
  }))
  return { sections: [{ id: "game", title: "Games", note: `${games.games.length} games`, items }] }
}
