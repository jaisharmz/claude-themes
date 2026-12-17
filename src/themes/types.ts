import type { ThemeBackdropGlass, ThemeColors, ThemeSound } from "claude-code"

// A sports scene's team colors, as the exact hex strings its SVG uses for each
// side's primary and secondary, and its default three-letter names. The
// runtime swaps them for the teams the person picks (src/sports/CONTRACT.md).
export type TeamColors = {
  home: readonly [string, string]
  away: readonly [string, string]
  labels: readonly [string, string]
}

// A rectangle in a scene's viewBox units.
export type Box = { x: number; y: number; width: number; height: number }

// A sport's bare field, for drawing a real game's state on: a whole SVG with
// `<!--live-->` once before `</svg>`, and where things are on it.
export type SportField = { svg: string; geometry: Record<string, unknown> }

// One scene a theme can show. Its id is what /themes takes and what the
// choice is saved as, so it is unique across every theme.
export type Scene = {
  id: string
  name: string
  blurb: string
  alt: string
  // The window the scene is made for, where it has no palette to follow both.
  scheme?: "light" | "dark"
  // How busy it is, 1 (barely moves) to 5 (always something happening), for
  // the picker's "how busy" choice.
  busy?: 1 | 2 | 3 | 4 | 5
  // Sports: the colors and scoreboard the runtime can swap (src/sports/CONTRACT.md).
  teams?: TeamColors
  scoreboard?: Box
  // The situation bar's box, in the field svg's viewBox units (CONTRACT.md 6a).
  situation?: Box
  // The scene's SVG, built once by src/build.mjs into a file in scenes/.
  build: () => string
  // A scene that plays a game or a random process: another game of it, the
  // same for the same seed, and each passing the rules build()'s does.
  // src/build.mjs builds variants of it, or hooks/showings.ts draws one at
  // show time, so each showing differs (FRESH in hooks/fresh.ts says which).
  vary?: (seed: number) => string
  // Where Play picks up the game of the showing `vary` drew from `seed`, for
  // a scene whose Play starts from its backdrop's position (hooks/play/start.ts).
  startOf?: (seed: number) => Record<string, unknown>
}

// A theme: one palette and one sound, and the scenes drawn with them.
// `problems` is what makeColors reported; a line starting "Desktop won't
// paint" means the desktop app would ignore the palette.
export type Theme = {
  id: string
  name: string
  // The palette, or none to keep the app's own colors.
  colors?: ThemeColors
  // How the panels frost over the scenes. Blur costs the most to draw, so
  // keep it low.
  glass?: ThemeBackdropGlass
  sound?: ThemeSound
  problems: readonly string[]
  scenes: readonly Scene[]
}
