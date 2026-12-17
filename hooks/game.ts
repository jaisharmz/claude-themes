import type { EngineInterface } from "claude-code"

import { choose, entryOf, labelOf, saveSettings, state, teamsOf } from "./runtime"
import { RANDOM, SPORTS, findTeam, isReplay, isSport, leagueOf, sportOf } from "./teams"
import type { Sport } from "./teams"

// Which game a sport plays: /themes live, /themes game, and what the game
// switch does in the right-click menu and the pickers' g key. Its own module
// so hooks/register.tsx and hooks/picker.tsx call the same rules.

export async function liveCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const [sport, team] = words
  if (sport === undefined || !isSport(sport) || team === undefined) return `Say /themes live <sport> <team|off>, the sport one of ${SPORTS.join(", ")}.`
  if (team === "off") {
    await saveSettings($, { live: { [sport]: undefined } })
    return `${labelOf(sport)} plays its own game again.`
  }
  const league = leagueOf(sport, state.settings.teams[sport])
  const teams = await teamsOf($, league, true, true)
  const found = findTeam(teams, team)
  if (teams !== undefined && found === undefined) return `${league.name} has no team ${team.toUpperCase()}. Its teams: ${teams.map(each => each.abbr).join(", ")}.`
  const abbr = found?.abbr ?? team.toUpperCase()
  await saveSettings($, { live: { [sport]: abbr } })
  if (entryOf(sport) !== undefined && state.applied !== sport) await choose($, sport)
  const scene = entryOf(sport)
  if (scene?.scoreboard === undefined) return `Following ${found?.name ?? abbr}; the ${sport} scene shows the score once its build declares a scoreboard.`
  return `${labelOf(sport)} follows ${found?.name ?? abbr}'s real game: live today, else its latest final.`
}

// The real team a sport would follow (src/FULL-GAME-PLAN.md 5): the home team
// picked for it if it is a real one, else the away team; none when neither is.
export function realTeamOf(sport: Sport): string | undefined {
  const pick = state.settings.teams[sport]
  return [pick?.home, pick?.away].find(abbr => abbr !== undefined && abbr.toLowerCase() !== RANDOM)
}

// The sport on show, and whether it is its replay.
export function sportOnShow(): { sport: Sport; isReplay: boolean } | undefined {
  const id = state.applied ?? ""
  const sport = sportOf(id)
  return sport === undefined || entryOf(id) === undefined ? undefined : { sport, isReplay: isReplay(id) }
}

// What /themes game alone does now, in the words of the pickers' g hint:
// back to the simulated game, or follow the real team; none when no real
// team is picked.
export function gameHint(): string | undefined {
  const shown = sportOnShow()
  if (shown === undefined) return undefined
  if (shown.isReplay || state.settings.live[shown.sport] !== undefined) return "simulated"
  const real = realTeamOf(shown.sport)
  return real === undefined ? undefined : `follow ${real}`
}

// /themes game: the sport's own simulated game, a real team's (followed: live
// today, else between its games the simulated one plays on, marked SIM), or
// its famous replay. Alone it flips the sport on show between simulated and
// real: from the simulated game to the real one of its home team if that is a
// real team, else its away team; from the real one or the replay back to the
// simulated game.
export async function gameCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const named = words[0] !== undefined && isSport(words[0]) ? (words[0] as Sport) : undefined
  const sport = named ?? sportOnShow()?.sport
  const [mode, team] = named === undefined ? words : words.slice(1)
  if (sport === undefined) return `Show a sports scene first, or say /themes game <sport> [sim|follow <team>|replay], the sport one of ${SPORTS.join(", ")}.`
  const onShow = sportOnShow()
  const following = state.settings.live[sport]
  const flipped = onShow?.sport === sport && (onShow.isReplay || following !== undefined) ? "sim" : "follow"
  const wanted = mode ?? flipped
  if (wanted === "sim") {
    if (following !== undefined) await saveSettings($, { live: { [sport]: undefined } })
    if (state.applied !== sport && entryOf(sport) !== undefined) await choose($, sport)
    return `${labelOf(sport)}: the simulated game, marked SIM. /themes game switches to the real one.`
  }
  if (wanted === "follow") {
    const abbr = team ?? realTeamOf(sport)
    if (abbr === undefined) return `Pick a real team first, with /themes teams ${sport} <home> <away>, or say /themes game ${sport} follow <team>.`
    return liveCommand($, [sport, abbr])
  }
  if (wanted === "replay") {
    const replay = `${sport}-classic`
    if (entryOf(replay) === undefined) return `${labelOf(sport)} has no replay in this build.`
    await choose($, replay)
    return `${labelOf(replay)}, replayed and marked REPLAY. /themes game goes back to the simulated game.`
  }
  return "Say /themes game [sport] [sim|follow <team>|replay]; alone it flips the sport on show between simulated and real."
}
