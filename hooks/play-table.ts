// The scenes that are games (src/PLAY-CONTRACT.md): each backdrop scene id,
// the game it plays and that game's title. It imports nothing, so src/build.mjs
// reads it too, to tag the playable scenes in the catalog; hooks/play.tsx
// routes a scene to its game by it.

export type PlayModule =
  | "./play-client.ts"
  | "./play/chess.ts"
  | "./play/checkers.ts"
  | "./play/puzzles.ts"
  | "./play/platformer.ts"
  | "./play/runners.ts"
  | "./play/dungeon.ts"
  | "./play/flight.ts"
  | "./play/cue.ts"
  | "./play/sports.ts"
  | "./play/life.ts"
  | "./play/swatch.ts"
  | "./play/woodturning.ts"
  | "./play/shops.ts"
  | "./play/liquids.ts"
  | "./play/elements.ts"
  | "./play/rocks.ts"
  | "./play/ledge.ts"
  | "./play/cards.ts"
  | "./play/classics.ts"

// A game as a module draws it: the game, the variant its props name, the file.
export type Playable = { game: string; variant: string; module: PlayModule }

// The contract's table, row by row: each backdrop scene id and the variant it
// plays. A key ending in "*" takes every id it begins.
export type PlayRow = { game: string; module: PlayModule; scenes: Readonly<Record<string, string>> }
export const PLAY_ROWS: readonly PlayRow[] = [
  { game: "snake", module: "./play-client.ts", scenes: { snake: "snake" } },
  { game: "rally", module: "./play-client.ts", scenes: { rally: "rally" } },
  { game: "bricks", module: "./play-client.ts", scenes: { bricks: "bricks" } },
  { game: "volley", module: "./play-client.ts", scenes: { volley: "volley" } },
  { game: "chess", module: "./play/chess.ts", scenes: { "board-chess-classics": "chess", "board-chess-engines": "chess", "lichess-tv": "chess", "gm-*": "chess" } },
  { game: "checkers", module: "./play/checkers.ts", scenes: { "board-checkers": "checkers" } },
  { game: "wells", module: "./play/puzzles.ts", scenes: { "puzzles-wells": "wells" } },
  { game: "mines", module: "./play/puzzles.ts", scenes: { "puzzles-mines": "mines" } },
  { game: "doubles", module: "./play/puzzles.ts", scenes: { "puzzles-doubles": "doubles" } },
  { game: "platformer", module: "./play/platformer.ts", scenes: { "platformer-pixel": "pixel", "platformer-flat": "flat" } },
  { game: "runners", module: "./play/runners.ts", scenes: { "runners-stack": "stack", "runners-collect": "collect", "runners-dodge": "dodge" } },
  { game: "dungeon", module: "./play/dungeon.ts", scenes: { "dungeon-crawl": "dungeon", "wfc-dungeon": "dungeon" } },
  { game: "maze", module: "./play/dungeon.ts", scenes: { "saver-maze": "maze" } },
  { game: "flight", module: "./play/flight.ts", scenes: { "flight-cockpit": "cockpit", "flight-chase": "chase", "flight-night": "night" } },
  { game: "cue", module: "./play/cue.ts", scenes: { "cue-pool": "pool", "cue-carrom": "carrom" } },
  {
    game: "sports",
    module: "./play/sports.ts",
    scenes: {
      football: "football",
      "football-classic": "football",
      soccer: "soccer",
      "soccer-classic": "soccer",
      basketball: "basketball",
      "basketball-classic": "basketball",
      baseball: "baseball",
      "baseball-classic": "baseball",
    },
  },
  { game: "life", module: "./play/life.ts", scenes: { "life-*": "life", "rule-30": "life", "rule-110": "rule", wireworld: "wireworld", "wireworld-quiet": "wireworld", "wireworld-counter": "wireworld", "wireworld-computer": "wireworld" } },
  { game: "automata", module: "./play/life.ts", scenes: { "brians-brain": "brain", "langtons-ant": "ant", "gray-scott": "reaction" } },
  { game: "sand", module: "./play/life.ts", scenes: { "sand-hourglass": "sand", "sand-elements": "sand", "sand-painting": "sand", "falling-sand": "sand", "falling-sand-night": "sand" } },
  { game: "lathe", module: "./play/woodturning.ts", scenes: { "satisfying-lathe": "lathe" } },
  { game: "shops", module: "./play/shops.ts", scenes: { "shops-pizza": "pizza", "shops-icecream": "icecream" } },
  { game: "liquids", module: "./play/liquids.ts", scenes: { "liquids-rack": "liquids" } },
  { game: "elements", module: "./play/elements.ts", scenes: { "sand-lab": "elements" } },
  { game: "rocks", module: "./play/rocks.ts", scenes: { "arcade-rocks": "rocks" } },
  { game: "ledge", module: "./play/ledge.ts", scenes: { "platformer-ledge": "ledge" } },
  // Game Night (src/themes/game-night.ts): the card games of hooks/play/cards.ts.
  { game: "holdem", module: "./play/cards.ts", scenes: { "game-night-poker": "holdem" } },
  { game: "blackjack", module: "./play/cards.ts", scenes: { "game-night-blackjack": "blackjack" } },
  { game: "solitaire", module: "./play/cards.ts", scenes: { "game-night-solitaire": "solitaire" } },
  { game: "teen-patti", module: "./play/cards.ts", scenes: { "game-night-teen-patti": "teen-patti" } },
  // Game Night's classics have no backdrop of their own: /play names them.
  { game: "four-in-a-row", module: "./play/classics.ts", scenes: {} },
  { game: "dots-and-boxes", module: "./play/classics.ts", scenes: {} },
  { game: "reversi", module: "./play/classics.ts", scenes: {} },
  { game: "ultimate-tic-tac-toe", module: "./play/classics.ts", scenes: {} },
  { game: "liars-die", module: "./play/classics.ts", scenes: {} },
  { game: "greed", module: "./play/classics.ts", scenes: {} },
]
// What the Play button says and /play answers, by variant.
export const PLAY_TITLES: Readonly<Record<string, string>> = {
  snake: "Snake",
  rally: "Rally",
  bricks: "Bricks",
  volley: "Volley",
  toys: "the toy box",
  chess: "Chess",
  checkers: "Checkers",
  wells: "Falling blocks",
  mines: "Minesweeper",
  doubles: "Doubles",
  pixel: "Pixel platformer",
  flat: "Flat platformer",
  stack: "Slab tower",
  collect: "Rail runner",
  dodge: "Coin dodger",
  dungeon: "Dungeon crawl",
  maze: "Maze",
  cockpit: "Flight",
  chase: "Flight",
  night: "Night flight",
  pool: "Pool",
  carrom: "Carrom",
  football: "Football",
  soccer: "Soccer",
  basketball: "Basketball",
  baseball: "Baseball",
  life: "Life",
  rule: "Rule 110",
  brain: "Brian's Brain",
  ant: "Langton's ant",
  reaction: "Reaction-diffusion",
  wireworld: "Wireworld",
  sand: "Falling sand",
  lathe: "Wood turning",
  pizza: "Pizza counter",
  icecream: "Ice cream parlour",
  liquids: "Liquid sort",
  elements: "Element lab",
  rocks: "Space Rocks",
  ledge: "Ledge",
  holdem: "Hold'em",
  blackjack: "Blackjack",
  "teen-patti": "Teen Patti",
  solitaire: "Solitaire",
  "four-in-a-row": "Four in a Row",
  "dots-and-boxes": "Dots and Boxes",
  reversi: "Reversi",
  "ultimate-tic-tac-toe": "Ultimate Tic-Tac-Toe",
  "liars-die": "Liar's Die",
  greed: "Greed",
}
export const titleOf = (variant: string): string => PLAY_TITLES[variant] ?? variant

export const playableOfRow = (row: PlayRow, variant: string): Playable => ({ game: row.game, variant, module: row.module })

// The game a backdrop scene id plays, or none: an exact id first, then a
// prefix row such as every gm-*.
export function playableOf(scene: string | undefined): Playable | undefined {
  if (scene === undefined) return undefined
  for (const row of PLAY_ROWS) {
    const variant = row.scenes[scene]
    if (variant !== undefined && !scene.endsWith("*")) return playableOfRow(row, variant)
  }
  for (const row of PLAY_ROWS) {
    for (const [key, variant] of Object.entries(row.scenes)) {
      if (key.endsWith("*") && scene.startsWith(key.slice(0, -1))) return playableOfRow(row, variant)
    }
  }
  return undefined
}
