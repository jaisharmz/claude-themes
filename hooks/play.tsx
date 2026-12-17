import type { EngineInterface, JsonValue, Register, UiOpenResult } from "claude-code"

import { ENTRIES } from "./catalog"
import type { Entry } from "./catalog"
import { startOf } from "./play/start"
import { PLAY_ROWS, playableOf, playableOfRow, titleOf } from "./play-table"
import type { PlayModule, Playable } from "./play-table"
import { cachedTeams, entryOf, looksOf, state } from "./runtime"
import { playButtonOf, windowOf } from "./settings"
import { RANDOM, findTeam, isReplay, kits, leagueOf, randomTeam, sportOf } from "./teams"
import type { Team } from "./teams"

// The person plays the backdrop's game themselves. A Play button above the
// prompt (while the backdrop is a game), a row in the desktop's right-click
// menu and one in the picker open the play pane on that game, and /play opens
// it too, on any game by name. Every game runs in a Client at the surface
// (play-client.ts for the arcade, play/<file>.ts for the rest), so a frame
// never goes through the engine; this module routes a scene to its game and
// draws the Client. Nothing here runs a game until the pane is open, and the
// games' clocks end when it closes.
const COMMAND = "play"
const PANE = "play"
const WATCH_EVERY_MS = 1000

// The size the pane asks for when it opens: tall enough for a Medium snake
// board in squares four cells wide, with its frame, top row and keys.
const OPEN_ROWS = 36
const OPEN_COLUMNS = 76

// The largest board the games draw, in cells. The arcade's games lay
// themselves out to any size, so they may take a whole window (/play full).
const MOST_COLUMNS = 120
const MOST_ROWS = 40
const ARCADE_COLUMNS = 160
const ARCADE_ROWS = 60
// The runners fill the whole pane on the desktop: their frames there are
// light enough to draw this large at full detail (hooks/play/runners.ts
// keeps the same bounds). A terminal's rows of text are heavier, and past
// the common bounds they drew a cell to a colour.
const RUNNERS_COLUMNS = 280
const RUNNERS_ROWS = 56

// The snake's last choices and best scores, as its Client posts them: kept
// here for the session and in the store for the next one.
const SNAKE_STORE = "play.snake"
// The game the pane plays, kept in the store: a reload of the mod starts its
// variables over, and without this the pane fell back to Snake mid-game.
const ASKED_STORE = "play.asked"
// Space Rocks' best score, as its Client posts it: kept for the session and
// in the store for the next one.
const ROCKS_STORE = "play.rocks"
// The runners' best scores, as their Client posts them: kept for the
// session and in the store for the next one.
const RUNNERS_STORE = "play.runners"
// The runners' run in play, as their Client last posted it, so a run part way
// through carries on, paused, after a reload or a reopen.
const RUNNERS_RUN_STORE = "play.runnersRun"
// Game Night's table in play: stacks, places and the blind level, so a game carries on.
const CARDS_STORE = "play.cards"
// The arcade as its Client last posted it: the game shown and each game's
// progress, so a rally part way through carries on after a reopen or a reload.
const ARCADE_STORE = "play.arcade"

// ---------- scenes to games (src/PLAY-CONTRACT.md) ----------

// The table lives in play-table.ts, which src/build.mjs reads too.
export type { PlayModule, Playable } from "./play-table"
export { playableOf, titleOf } from "./play-table"
const ROWS = PLAY_ROWS

// The toy box has no backdrop of its own; only /play toys opens it.
const TOYS: Playable = { game: "toys", variant: "toys", module: "./play-client.ts" }
const SNAKE: Playable = { game: "snake", variant: "snake", module: "./play-client.ts" }

const HOW: Readonly<Record<string, string>> = {
  snake: "arrows steer; the options screen picks the size, speed, fruit, mode and colours, Enter starts, and o opens it again",
  rally: "up and down or the mouse move your paddle",
  bricks: "left and right or the mouse move the paddle, space launches",
  toys: "drag a player or a ball, or Tab to pick one, arrows to carry it and Enter to drop it",
  volley: "aim with the mouse or left and right, click or space fires, down calls the balls back",
  wells: "left and right or the mouse move, up or z turns, down drops a row, space or a click drops it",
  mines: "click opens, right-click or f flags, 1 2 3 pick the size",
  doubles: "arrows or WASD slide every tile, a click slides toward that side, n deals a new board",
  pizza: "number keys or a click add dough, sauce, cheese and toppings, space bakes and takes it out, c cuts, Enter serves",
  icecream: "1 or 2 picks a cone or a cup, a flavour key starts a scoop and space lifts it, 8 9 0 add toppings, Enter serves",
  liquids: "click a tube, then another, to pour; arrows and Enter work too, u undoes, h hints, n deals the next level",
  elements: "number keys or the bottom row pick a material, click or drag paints, s places a circuit, z and x zoom, p pauses",
  rocks: "left and right or a and d turn, up or w thrusts, space fires, down or s jumps through hyperspace, e raises the shield",
  ledge: "left and right run, up jumps and jumps again in the air, hold up after that for the canopy, down drops through a ledge, z slides, x throws a star, m switches the scrolling",
  holdem: "left and right pick, up and down size the bet, Enter plays; f folds, c checks or calls, b bets, a goes all in, n deals the next hand",
  blackjack: "up and down set the bet, Enter deals; h hits, s stands, d doubles, x splits",
  "teen-patti": "s sees your cards, c chaal, d doubles, w calls a show, x asks a sideshow, f packs, y or n answers one",
  solitaire: "arrows move, space picks up and puts down, Enter sends a card home or draws, u undoes, 1 or 3 sets the draw",
  "four-in-a-row": "left and right or 1 to 7 pick a column, Enter drops; l changes the level",
  "dots-and-boxes": "arrows pick a line, Enter draws it; l changes the level",
  reversi: "arrows pick a square, Enter plays; l changes the level",
  "ultimate-tic-tac-toe": "arrows pick a square, Enter plays; l changes the level",
  "liars-die": "1 to 6 make a claim, a accepts, c challenges",
  greed: "1 to 9, or 0 for ten, pick the dice to roll",
}

// The scene a game named by /play stands for: the first one in the catalog
// that plays that variant.
const sceneFor = (variant: string): string => ENTRIES.find(entry => playableOf(entry.id)?.variant === variant)?.id ?? ""

// Every name /play takes, each to a game: the variants in the table and the
// old names exactly, and the game ids, which stand for the backdrop's variant
// when it plays that game and for the first variant otherwise.
type Named = Playable & { isVariant: boolean }
const NAMES: ReadonlyMap<string, Named> = (() => {
  const names = new Map<string, Named>()
  for (const row of ROWS) {
    for (const variant of new Set(Object.values(row.scenes))) if (!names.has(variant)) names.set(variant, { ...playableOfRow(row, variant), isVariant: true })
  }
  for (const row of ROWS) if (!names.has(row.game)) names.set(row.game, { ...playableOfRow(row, Object.values(row.scenes)[0] ?? row.game), isVariant: false })
  const old: readonly (readonly [string, Playable])[] = [
    ["pong", { ...SNAKE, game: "rally", variant: "rally" }],
    ["paddle", { ...SNAKE, game: "rally", variant: "rally" }],
    ["breakout", { ...SNAKE, game: "bricks", variant: "bricks" }],
    ["brick", { ...SNAKE, game: "bricks", variant: "bricks" }],
    ["toys", TOYS],
    ["swatch", { game: "swatch", variant: "swatch", module: "./play/swatch.ts" }],
    ["toy", TOYS],
    ["toybox", TOYS],
    ["box", TOYS],
  ]
  for (const [name, game] of old) names.set(name, { ...game, isVariant: true })
  return names
})()
export const PLAY_NAMES: readonly string[] = [...NAMES.keys()]

// The game the backdrop on show plays, if it is one.
export function backdropGame(): (Playable & { scene: string; title: string }) | undefined {
  const scene = state.applied
  const playable = playableOf(scene)
  return scene === undefined || playable === undefined ? undefined : { ...playable, scene, title: titleOf(playable.variant) }
}

// ---------- what a game is handed ----------

type Teams = { home: [string, string]; away: [string, string]; labels: [string, string] }

// The two sides a sports backdrop dresses now, worked out as runtime.ts's
// partsOf does: a followed game's own teams, else the chosen ones (a "random"
// one for this half hour), else the scene's own; and the kits they wear, so
// the game wears the backdrop's jerseys.
function teamsOf(entry: Entry, now: number): Teams | undefined {
  const own = entry.teams
  const sport = sportOf(entry.id)
  if (own === undefined || sport === undefined) return undefined
  const scene: Teams = { home: [own.home[0], own.home[1]], away: [own.away[0], own.away[1]], labels: [own.labels[0], own.labels[1]] }
  if (isReplay(entry.id)) return scene
  const pick = state.settings.teams[sport]
  const chosen = (side: "home" | "away", other?: string): Team | undefined => {
    const abbr = pick?.[side]
    if (abbr === undefined) return undefined
    const teams = cachedTeams(leagueOf(sport, pick, side))
    if (abbr.toLowerCase() === RANDOM) return teams === undefined ? undefined : randomTeam(teams, sport, side, now, other)
    return findTeam(teams, abbr) ?? { abbr, name: abbr, color: own[side][0], alt: own[side][1] }
  }
  const follows = entry.scoreboard === undefined ? undefined : state.settings.live[sport]
  const followedSide = follows === undefined ? undefined : pick?.home?.toLowerCase() === follows.toLowerCase() ? "home" : pick?.away?.toLowerCase() === follows.toLowerCase() ? "away" : undefined
  const league = follows === undefined ? undefined : leagueOf(sport, pick, followedSide)
  const board = league !== undefined && follows !== undefined && state.game?.key === `${league.path}|${follows.toLowerCase()}` ? state.game.board : undefined
  const real = (side: "home" | "away"): Team | undefined => {
    const one = board?.[side]
    if (one === undefined || league === undefined) return undefined
    return findTeam(cachedTeams(league), one.abbr) ?? { abbr: one.abbr, name: one.abbr, color: one.color, alt: one.alt }
  }
  const home = real("home") ?? chosen("home")
  const away = real("away") ?? chosen("away", home?.abbr)
  const worn = kits(home, away)
  return { home: worn.home ?? scene.home, away: worn.away ?? scene.away, labels: [home?.abbr ?? scene.labels[0], away?.abbr ?? scene.labels[1]] }
}

// The window's look as the runtime set it: the scheme the applied theme
// forces, else a one-way scene's own, else the look's. Under "system" a
// two-way scene follows the computer, which nothing can read; dark is the guess.
function isDark(): boolean {
  if (state.appliedOverride === "light" || state.appliedOverride === "dark") return state.appliedOverride === "dark"
  const entry = entryOf(state.applied)
  const looks = entry === undefined ? [] : looksOf(entry)
  if (looks.length === 1) return looks[0] === "dark"
  return windowOf(state.settings.look) !== "light"
}

// The game asked for last, and a count the Client compares: a new one means
// Play was pressed again, so the game starts over.
type Asked = Playable & { scene: string; start?: JsonValue; teams?: Teams }
let asked: Asked = { ...SNAKE, scene: "" }
let ask = 0
let isAskedRead = false

// Read once after a reload: the variant names the game, and the count keeps
// the Client from starting the game over.
async function restoreAsked($: EngineInterface): Promise<void> {
  if (isAskedRead) return
  isAskedRead = true
  try {
    const stored = await $.store.get(ASKED_STORE)
    if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return
    const { variant, scene, count } = stored as { variant?: unknown; scene?: unknown; count?: unknown }
    const named = typeof variant === "string" ? NAMES.get(variant) : undefined
    if (named === undefined) return
    asked = await askFor($, { game: named.game, variant: named.variant, module: named.module }, typeof scene === "string" ? scene : "")
    if (typeof count === "number" && Number.isFinite(count)) ask = Math.max(ask, Math.floor(count))
  } catch {
    // No store here: a reload falls back to the default game.
  }
}

function saveAsked($: EngineInterface): void {
  isAskedRead = true
  void $.store.set(ASKED_STORE, { variant: asked.variant, scene: asked.scene, count: ask }).catch(() => undefined)
}
// Whether the play pane is open, as this module saw it opened and closed;
// $.ui.panes() is asked first, since a reload loses this.
let isOpen = false

type SnakePrefs = { options: Record<string, string>; best: Record<string, number> }
let snakePrefs: SnakePrefs | undefined
let isSnakeRead = false

// What the Client posted or the store held, kept only as plain short
// strings and whole scores; the Client checks each value against its own
// choices when it reads them back.
function snakePrefsOf(value: unknown): SnakePrefs | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  const { options, best } = value as { options?: unknown; best?: unknown }
  const isRecord = (each: unknown): each is Record<string, unknown> => each !== null && typeof each === "object" && !Array.isArray(each)
  if (!isRecord(options)) return undefined
  const out: SnakePrefs = { options: {}, best: {} }
  for (const [key, each] of Object.entries(options).slice(0, 16)) if (typeof each === "string" && each.length <= 16) out.options[key] = each
  if (isRecord(best)) {
    for (const [key, each] of Object.entries(best).slice(0, 64)) if (key.length <= 24 && typeof each === "number" && Number.isFinite(each) && each > 0) out.best[key] = Math.floor(each)
  }
  return out
}

// The store is read once a session, the first time an arcade game opens,
// and again next time if it could not be read.
async function readSnakePrefs($: EngineInterface): Promise<void> {
  if (isSnakeRead) return
  try {
    const stored = snakePrefsOf(await $.store.get(SNAKE_STORE))
    isSnakeRead = true
    if (stored !== undefined) snakePrefs ??= stored
  } catch {
    // No store here: the choices last the session.
  }
}

// Space Rocks' best score: whole and positive, or none.
let rocksBest = 0
let isRocksRead = false
const rocksBestOf = (value: unknown): number => {
  const best = value !== null && typeof value === "object" && !Array.isArray(value) ? (value as { best?: unknown }).best : undefined
  return typeof best === "number" && Number.isFinite(best) && best > 0 ? Math.floor(best) : 0
}

// The card table last posted by hooks/play/cards.ts, handed back as `saved`.
// A reload of the mod drops the Client's own state with these variables, so
// the pane reads the store again as it draws (ui.render below); without that
// a table in play came back as a new one, everyone on 1,000.
let cardsSaved: JsonValue | undefined
let isCardsRead = false
async function readCardsSaved($: EngineInterface): Promise<void> {
  if (isCardsRead) return
  try {
    const value = await $.store.get(CARDS_STORE)
    // A table the Client posted while the store was read is newer: keep it.
    if (value !== undefined && value !== null) cardsSaved ??= value as JsonValue
    isCardsRead = true
  } catch {
    // No store here: the table lasts the session.
  }
}

// The arcade last posted by play-client.ts, handed back as `saved`, read
// again as the pane draws after a reload for the same reason as the table.
let arcadeSaved: JsonValue | undefined
let isArcadeRead = false
async function readArcadeSaved($: EngineInterface): Promise<void> {
  if (isArcadeRead) return
  try {
    const value = await $.store.get(ARCADE_STORE)
    // An arcade the Client posted while the store was read is newer: keep it.
    if (value !== undefined && value !== null) arcadeSaved ??= value as JsonValue
    isArcadeRead = true
  } catch {
    // No store here: the arcade lasts the session.
  }
}

async function readRocksBest($: EngineInterface): Promise<void> {
  if (isRocksRead) return
  try {
    rocksBest = Math.max(rocksBest, rocksBestOf(await $.store.get(ROCKS_STORE)))
    isRocksRead = true
  } catch {
    // No store here: the best lasts the session.
  }
}

const runnersBest: Record<string, number> = {}
let isRunnersRead = false
const runnersBestOf = (value: unknown): Record<string, number> => {
  const best = value !== null && typeof value === "object" && !Array.isArray(value) ? (value as { best?: unknown }).best : undefined
  const out: Record<string, number> = {}
  if (best === null || typeof best !== "object" || Array.isArray(best)) return out
  for (const variant of ["stack", "collect", "dodge"]) {
    const score = (best as Record<string, unknown>)[variant]
    if (typeof score === "number" && Number.isFinite(score) && score > 0) out[variant] = Math.floor(score)
  }
  return out
}
const mergeBest = (into: Record<string, number>, from: Record<string, number>) => {
  for (const [variant, score] of Object.entries(from)) into[variant] = Math.max(into[variant] ?? 0, score)
}
async function readRunnersBest($: EngineInterface): Promise<void> {
  if (isRunnersRead) return
  try {
    mergeBest(runnersBest, runnersBestOf(await $.store.get(RUNNERS_STORE)))
    isRunnersRead = true
  } catch {
    // No store here: the bests last the session.
  }
}

// The run last posted by hooks/play/runners.ts, handed back as `saved`, read
// again as the pane draws after a reload, as the card table is.
let runnersSaved: JsonValue | undefined
let isRunnersRunRead = false
// Whether the runners' Client has posted since it was handed its run: from
// then on it holds the run itself, so the run stays out of its props and a
// post every few seconds changes nothing it is drawn with. A new Play, or
// this module starting over after a reload, hands the run once more.
let isRunnersAnswered = false
async function readRunnersSaved($: EngineInterface): Promise<void> {
  if (isRunnersRunRead) return
  try {
    const value = await $.store.get(RUNNERS_RUN_STORE)
    // A run the Client posted while the store was read is newer: keep it.
    if (value !== undefined && value !== null) runnersSaved ??= value as JsonValue
    isRunnersRunRead = true
  } catch {
    // No store here: the run lasts the session.
  }
}

async function askFor($: EngineInterface, playable: Playable, scene: string): Promise<Asked> {
  const now = await $.clock.now()
  const entry = entryOf(scene)
  // A game picks up from the backdrop only while that backdrop is on show.
  const start = scene !== "" && scene === state.applied ? startOf(scene, now) : undefined
  const teams = entry === undefined ? undefined : teamsOf(entry, now)
  return { ...playable, scene, ...(start === undefined ? {} : { start }), ...(teams === undefined ? {} : { teams }) }
}

async function isPaneOpen($: EngineInterface): Promise<boolean> {
  try {
    const panes = await $.ui.panes()
    return Array.isArray(panes) ? panes.some(pane => pane.id === PANE) : isOpen
  } catch {
    return isOpen
  }
}

// The key each module's Client is drawn under: a new module is a new
// instance, so one game's state never reaches another's.
export const clientKeyOf = (module: PlayModule): string => (module === "./play-client.ts" ? "play" : `play-${module.slice("./play/".length, -".ts".length)}`)

// Opens the play pane on a game, focused so the keys go straight to it.
// `restart` starts the game over, as a press of Play does.
async function openOn($: EngineInterface, playable: Playable, scene: string, restart: boolean, isFull = false): Promise<UiOpenResult> {
  if (restart) {
    asked = await askFor($, playable, scene)
    ask++
    saveAsked($)
    isRunnersAnswered = false
  } else {
    await restoreAsked($)
  }
  if (asked.module === "./play-client.ts") {
    await readSnakePrefs($)
    await readArcadeSaved($)
  }
  if (asked.module === "./play/rocks.ts") await readRocksBest($)
  if (asked.module === "./play/cards.ts") await readCardsSaved($)
  if (asked.module === "./play/runners.ts") {
    await readRunnersBest($)
    await readRunnersSaved($)
  }
  const opened = await $.ui.open({ id: PANE, title: "Play", focus: true, rows: OPEN_ROWS, columns: OPEN_COLUMNS, ...(isFull ? { placement: "full" as const } : {}) })
  if (!opened.isPlaced) return opened
  isOpen = true
  // Draw again: the Client hears the game asked, and the band steps aside.
  $.ui.invalidate("ui.render")
  void $.ui.focus({ requestId: PANE, key: clientKeyOf(asked.module) }).catch(() => undefined)
  return opened
}

// Play the backdrop's game, from the start: the band, the right-click menu
// and the picker.
export async function playBackdrop($: EngineInterface): Promise<UiOpenResult | undefined> {
  const game = backdropGame()
  if (game === undefined) return undefined
  return openOn($, game, game.scene, true)
}

// What the band and the pane draw from, so a change of any of it (the
// shuffle moving the scene on, the look, the setting) draws them again.
const watchKey = (): string => `${backdropGame()?.scene ?? ""}|${isDark()}|${playButtonOf(state.settings)}`
let drawnKey: string | undefined
let watcher: ReturnType<EngineInterface["clock"]["every"]> | undefined

// The themes mod has one hooks module, register.tsx, which hands its `on` to
// this: `registerPlay(on)`. `register` lets this file stand alone too.
export const registerPlay = (on: Parameters<Register>[0]): void => {
  // A matcher that takes every session: register.tsx hooks session.start
  // with none, and the engine refuses two unmatched hooks on one event.
  on("session.start", { isInteractive: [true, false] }, async ($, e, next) => {
    try {
      await $.command.register({ name: COMMAND, description: "Play the backdrop's game yourself, or one by name: /play, /play <game>, /play full" })
    } catch (error) {
      $.ui.log(`/${COMMAND} is not available: ${String(error)}`, { to: "debug" })
    }
    // The shuffle and other sessions move the scene on from runtime.ts's
    // timer; this sees it and draws the band again, and does nothing else.
    watcher?.cancel()
    watcher = $.clock.every(WATCH_EVERY_MS, () => {
      if (drawnKey === undefined || watchKey() === drawnKey) return
      drawnKey = watchKey()
      $.ui.invalidate("ui.render")
    })
    return next(e)
  })

  on("command.run", { command: COMMAND }, async ($, e) => {
    // A reload starts this module's variables over: the game the pane is on
    // comes back first, so /play alone does not start it over.
    await restoreAsked($)
    const words = e.args.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const named = words.map(word => NAMES.get(word)).find(game => game !== undefined)
    const backdrop = backdropGame()
    // Nothing named, or the backdrop's own game by its id, plays the backdrop.
    const onBackdrop = backdrop !== undefined && (named === undefined || (named.game === backdrop.game && (named.variant === backdrop.variant || !named.isVariant)))
    // Nothing named and no game on the backdrop: the game asked for last,
    // the pane open or shut, rather than Snake. With the pane open on the
    // arcade and the backdrop's game one of the arcade's, the arcade keeps
    // the game the person switched to in it: /play is typed to get the keys
    // back, and "it always keeps switching back to the snake game".
    const isPaneShown = await isPaneOpen($)
    const isInArcade = isPaneShown && onBackdrop && backdrop.module === "./play-client.ts" && asked.module === "./play-client.ts"
    const keepsGame = named === undefined && (!onBackdrop || isInArcade)
    const playable = keepsGame ? asked : onBackdrop ? backdrop : (named ?? SNAKE)
    const scene = keepsGame ? asked.scene || sceneFor(asked.variant) : onBackdrop ? backdrop.scene : sceneFor(playable.variant)
    // /play alone with the pane already on that game only brings the keys back.
    const isSame = named === undefined && asked.variant === playable.variant && asked.scene === scene && isPaneShown
    const opened = await openOn($, playable, scene, !isSame, words.includes("full"))
    if (!opened.isPlaced) {
      return { text: `The play pane did not open: ${opened.reason}` }
    }
    const title = titleOf(playable.variant)
    const how = HOW[playable.variant]
    if (playable.module === "./play-client.ts") {
      return { text: `Playing ${title}: ${how ?? "the keys are on the bottom row"}. The top row switches games, p pauses, Esc gives the keys back to the prompt. In a terminal, click the board if the keys do not reach it.` }
    }
    return { text: `Playing ${title}: ${how ?? "the keys are on the board's bottom row"}, p pauses, r starts over, Esc gives the keys back to the prompt. In a terminal, click the board if the keys do not reach it.` }
  })

  // The arcade's Client posts its games, the one shown and where each one
  // is, with the snake's choices and best scores, when they change: kept for
  // the next time the pane opens, and stored for a reload and the next
  // session.
  on("ui.message", { requestId: PANE }, async ($, e, next) => {
    // Space Rocks posts its best score as it climbs and when a game ends.
    if (e.element === clientKeyOf("./play/rocks.ts")) {
      // Read the stored best first: after a reload a lower score must not replace it.
      await readRocksBest($)
      const best = rocksBestOf(e.data !== null && typeof e.data === "object" ? (e.data as { rocks?: unknown }).rocks : undefined)
      if (best > rocksBest) {
        rocksBest = best
        await $.store.set(ROCKS_STORE, { best }).catch(() => undefined)
      }
      return next(e)
    }
    // The runners post their run and their best scores, at most every few
    // seconds while a run goes on.
    if (e.element === clientKeyOf("./play/runners.ts")) {
      await readRunnersBest($)
      const runners = e.data !== null && typeof e.data === "object" ? (e.data as { runners?: unknown }).runners : undefined
      const posted = runnersBestOf(runners)
      if (Object.entries(posted).some(([variant, score]) => score > (runnersBest[variant] ?? 0))) {
        mergeBest(runnersBest, posted)
        await $.store.set(RUNNERS_STORE, { best: runnersBest }).catch(() => undefined)
      }
      const run = runners !== null && typeof runners === "object" ? (runners as { run?: unknown }).run : undefined
      if (run !== null && typeof run === "object" && !Array.isArray(run)) {
        runnersSaved = run as JsonValue
        isRunnersRunRead = true
        isRunnersAnswered = true
        await $.store.set(RUNNERS_RUN_STORE, runnersSaved).catch(() => undefined)
      }
      return next(e)
    }
    // The card games post their table whenever it changes.
    if (e.element === clientKeyOf("./play/cards.ts")) {
      const cards = e.data !== null && typeof e.data === "object" ? (e.data as { cards?: unknown }).cards : undefined
      if (cards !== undefined && cards !== null) {
        cardsSaved = cards as JsonValue
        await $.store.set(CARDS_STORE, cardsSaved).catch(() => undefined)
      }
      return next(e)
    }
    if (e.element !== clientKeyOf("./play-client.ts")) return next(e)
    const data = e.data !== null && typeof e.data === "object" && !Array.isArray(e.data) ? (e.data as { snake?: unknown; arcade?: unknown }) : {}
    // The arcade's games and where each one is, whenever they change.
    const arcade = data.arcade
    if (arcade !== null && typeof arcade === "object" && !Array.isArray(arcade)) {
      arcadeSaved = arcade as JsonValue
      await $.store.set(ARCADE_STORE, arcadeSaved).catch(() => undefined)
      // The game switched to in the arcade (its keys 1 to 5 or its top row)
      // is the game asked for from now on: the pane reopens on it, a reload
      // draws it, and /play alone comes back to it. The count stays, so the
      // Client does not start it over.
      await restoreAsked($)
      const shown = (arcade as { game?: unknown }).game
      const named = typeof shown === "string" ? NAMES.get(shown) : undefined
      if (named !== undefined && named.module === "./play-client.ts" && asked.module === "./play-client.ts" && named.variant !== asked.variant) {
        asked = { game: named.game, variant: named.variant, module: named.module, scene: sceneFor(named.variant) }
        saveAsked($)
      }
    }
    const prefs = snakePrefsOf(data.snake)
    // The choices ride on every post of the arcade; written only when they change.
    if (prefs === undefined || JSON.stringify(prefs) === JSON.stringify(snakePrefs)) return next(e)
    snakePrefs = prefs
    try {
      await $.store.set(SNAKE_STORE, prefs)
    } catch {
      // No store here: the choices last the session.
    }
    return next(e)
  })

  on("ui.close", { id: PANE }, async ($, e, next) => {
    const result = await next(e)
    isOpen = false
    $.ui.invalidate("ui.render")
    return result
  })

  // One row above the prompt, on the desktop while the backdrop is a game and
  // its pane is shut: a press opens the game, keys and all.
  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    drawnKey = watchKey()
    const game = backdropGame()
    if (e.surface !== "desktop" || e.props.hasSurvey || game === undefined || playButtonOf(state.settings) === "off" || (await isPaneOpen($))) {
      return next(e)
    }
    const { Box, Button } = $.ui.resolve(e)
    return (
      <Box>
        <Button key="play" label={`▶ Play ${game.title}`} onPress={() => playBackdrop($)} />
      </Box>
    )
  })

  on("ui.render", { component: "Pane", requestId: PANE }, async ($, e) => {
    await restoreAsked($)
    if (asked.module === "./play/cards.ts") await readCardsSaved($)
    // The same for the bests and choices the other Clients are handed.
    if (asked.module === "./play/runners.ts") {
      await readRunnersBest($)
      await readRunnersSaved($)
    }
    if (asked.module === "./play/rocks.ts") await readRocksBest($)
    if (asked.module === "./play-client.ts") {
      await readSnakePrefs($)
      await readArcadeSaved($)
    }
    drawnKey = watchKey()
    if (e.surface !== "terminal" && e.surface !== "desktop") {
      const { Text } = $.ui.resolve(e)
      return <Text dimColor>The games play in the terminal and the desktop app.</Text>
    }
    const { Box, Client } = $.ui.resolve(e)
    const isArcade = asked.module === "./play-client.ts"
    const isRunners = asked.module === "./play/runners.ts" && e.surface === "desktop"
    const columns = Math.max(1, Math.min(isArcade ? ARCADE_COLUMNS : isRunners ? RUNNERS_COLUMNS : MOST_COLUMNS, Math.floor(e.props.bodyColumns)))
    const rows = Math.max(1, Math.min(isArcade ? ARCADE_ROWS : isRunners ? RUNNERS_ROWS : MOST_ROWS, Math.floor(e.props.scroll.bodyRows)))
    const props = {
      game: asked.variant,
      scene: asked.scene,
      ask,
      size: [columns, rows],
      dark: isDark(),
      // Which app draws the cells: the desktop draws them as boxes (see
      // src/PLAY-CONTRACT.md, "Seen in the real app").
      surface: e.surface,
      ...(asked.start === undefined ? {} : { start: asked.start }),
      ...(asked.teams === undefined ? {} : { teams: asked.teams }),
      ...(isArcade && snakePrefs !== undefined ? { snake: snakePrefs } : {}),
      ...(isArcade && arcadeSaved !== undefined ? { saved: arcadeSaved } : {}),
      ...(asked.module === "./play/rocks.ts" && rocksBest > 0 ? { best: rocksBest } : {}),
      ...(asked.module === "./play/runners.ts" && Object.keys(runnersBest).length > 0 ? { best: runnersBest } : {}),
      ...(asked.module === "./play/runners.ts" && runnersSaved !== undefined && !isRunnersAnswered ? { saved: runnersSaved } : {}),
      ...(asked.module === "./play/cards.ts" && cardsSaved !== undefined ? { saved: cardsSaved } : {}),
    }
    const key = clientKeyOf(asked.module)
    // A literal path for each module: a variable one is refused at load.
    const client = (() => {
      switch (asked.module) {
        case "./play/chess.ts":
          return <Client key={key} module="./play/chess.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/checkers.ts":
          return <Client key={key} module="./play/checkers.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/puzzles.ts":
          return <Client key={key} module="./play/puzzles.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/platformer.ts":
          return <Client key={key} module="./play/platformer.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/runners.ts":
          return <Client key={key} module="./play/runners.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/dungeon.ts":
          return <Client key={key} module="./play/dungeon.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/flight.ts":
          return <Client key={key} module="./play/flight.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/cue.ts":
          return <Client key={key} module="./play/cue.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/sports.ts":
          return <Client key={key} module="./play/sports.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/life.ts":
          return <Client key={key} module="./play/life.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/swatch.ts":
          return <Client key={key} module="./play/swatch.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/woodturning.ts":
          return <Client key={key} module="./play/woodturning.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/shops.ts":
          return <Client key={key} module="./play/shops.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/liquids.ts":
          return <Client key={key} module="./play/liquids.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/elements.ts":
          return <Client key={key} module="./play/elements.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/rocks.ts":
          return <Client key={key} module="./play/rocks.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/ledge.ts":
          return <Client key={key} module="./play/ledge.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/cards.ts":
          return <Client key={key} module="./play/cards.ts" props={props} width={columns} height={rows} autoFocus />
        case "./play/classics.ts":
          return <Client key={key} module="./play/classics.ts" props={props} width={columns} height={rows} autoFocus />
        default:
          return <Client key={key} module="./play-client.ts" props={props} width={columns} height={rows} autoFocus />
      }
    })()

    // mono: on the desktop the games' rows of cells are drawn on the code
    // font's own cell, so rows meet with no gaps and a square of 2k by k
    // cells is square. Without it the desktop set each row as text, with
    // line spacing between rows, and a board drew as stripes.
    return <Box mono flexDirection="column">{client}</Box>
  })
}

export const register: Register = on => registerPlay(on)
