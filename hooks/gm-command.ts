import type { EngineInterface } from "claude-code"

import { SETTING, chosenOf, gmNow, loadedIndex, pairNamed, sceneOf, searchGames } from "./grandmasters"
import type { GmListed } from "./grandmasters"
import { choose, entryOf, saveSettings, state } from "./runtime"

// /themes gm <pair> <search words>: replays a game between a Grandmasters
// pair, found by its year, event, round, opening, speed or a player
// ("/themes gm carlsen caruana 2018 game 8", "/themes gm judit 2002"). It
// chooses the newest game that matches for the pair (`grandmasters.<pair>`)
// and shows the pair in the style on show (Noir from any other scene).
// "/themes gm <pair>" lists the newest games; "/themes gm <pair> turn" goes
// back to every game in turn; a game's id chooses it exactly.

const SHOWN = 8
const MORE = 5

export async function gmCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const now = await $.clock.now()
  const index = await loadedIndex($, now)
  if (index === undefined) return "The Grandmasters games are not in this build of the themes."
  const pairs = [...new Set(Object.values(index.scenes).map(scene => scene.pair))]
  const usage = `Say /themes gm <pair> <search words>, the pair one of ${pairs.join(", ")} (or its players' names), the words a year, an event, a round, an opening or a speed; /themes gm <pair> turn plays every game in turn.`
  if (words.length === 0) return usage
  const named = pairNamed(index, words)
  if (named === undefined) return `No pair named "${words.slice(0, 2).join(" ")}". ${usage}`
  const rest = words.slice(named.used)
  // The pair in the style on show, else Noir.
  const applied = entryOf(state.applied)
  const style = (applied === undefined ? undefined : index.scenes[applied.id]?.style) ?? "noir"
  const ids = Object.entries(index.scenes).filter(([, scene]) => scene.pair === named.pair && scene.style === style)
  const sceneFor = (kind: GmListed["kind"]) => ids.find(([, scene]) => scene.kind === kind)?.[0]
  const home = sceneFor("real") ?? sceneFor("engine")
  if (home === undefined) return `No scene draws ${named.pair}.`
  if ((await sceneOf($, home, now)) === undefined) return `The games of ${named.pair} could not be read.`
  // the board is a form of the one Grandmasters scene (hooks/forms.ts)
  const entry = entryOf(home)
  const list = entry === undefined ? undefined : gmNow(entry, state.raw)
  if (list === undefined) return `The games of ${named.pair} could not be read.`
  const title = list.title.replace(/ games$/, "")
  const line = (row: GmListed, n?: number) => `${n === undefined ? "" : `${n}. `}${row.label} (${row.note}; ${row.id})`
  const show = async (scene: string) => {
    if (state.applied !== scene) await choose($, scene)
  }
  if (rest.length === 0) {
    const chosen = list.games.find(row => row.id === chosenOf(state.raw, named.pair))
    return [
      `${title}: ${list.games.length} games, ${chosen === undefined ? "every one in turn" : `${chosen.label} chosen`}. The newest:`,
      ...list.games.slice(0, SHOWN).map((row, at) => line(row, at + 1)),
      `Say /themes gm ${named.pair} <search words> to replay one.`,
    ].join("\n")
  }
  if (rest.length === 1 && ["turn", "all", "off", "every"].includes(rest[0] ?? "")) {
    await saveSettings($, { feeds: { [SETTING]: { [named.pair]: undefined } } })
    await show(home)
    return `${title}: every game in turn, the famous ones first, then the newest.`
  }
  const exact = list.games.find(row => row.id.toLowerCase() === rest.join(" "))
  const found = exact === undefined ? searchGames(list.games, rest.join(" ")) : [exact]
  const picked = found[0]
  if (picked === undefined) return `No ${title} game matches "${rest.join(" ")}". Say /themes gm ${named.pair} to see the newest.`
  await saveSettings($, { feeds: { [SETTING]: { [named.pair]: picked.id } } })
  await show(sceneFor(picked.kind) ?? home)
  const others = found.slice(1, 1 + MORE)
  return [
    `${title}: ${picked.label}, ${picked.note}.`,
    ...(others.length === 0 ? [] : [`${found.length - 1} more match; choose one by its id with /themes gm ${named.pair} <id>:`, ...others.map((row, at) => line(row, at + 2))]),
  ].join("\n")
}
