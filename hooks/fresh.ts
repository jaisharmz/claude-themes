import { GAME_NIGHT_LOOPS, GAME_NIGHT_TABLES, gameNight } from "../src/themes/game-night"

// The scenes drawn at show time instead of from prebuilt variants (src/build.mjs
// builds those for every other scene with a `vary`): each draws a new game
// from a seed in a few milliseconds, and `loop` is the seconds until its next
// deal is due, when hooks/showings.ts asks for another. Their sources ship with
// the mod for this (src/package.mjs). A card table also has `play`: a showing
// drawn from where the table stands, and where it leaves it, so the backdrop
// plays one table on across showings until a player holds every chip.
export type Fresh = { draw: (seed: number) => string; loop: number; play?: (seed: number, start?: unknown) => { svg: string; end: unknown; over: boolean } }

export const FRESH: Readonly<Record<string, Fresh>> = Object.fromEntries(
  gameNight.scenes.flatMap(scene => {
    const loop = GAME_NIGHT_LOOPS[scene.id]
    const play = GAME_NIGHT_TABLES[scene.id]
    return scene.vary === undefined || loop === undefined ? [] : [[scene.id, { draw: scene.vary, loop, ...(play === undefined ? {} : { play }) }] as const]
  }),
)
