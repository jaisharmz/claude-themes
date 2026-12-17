import type { EngineInterface, Register } from "claude-code"

import { ENTRIES } from "./catalog"
import { listingsOf, openPicker, parsePlace, randomFromSettings, registerPicker } from "./picker"
import { backdropGame, playBackdrop, registerPlay } from "./play"
import { formOf } from "./forms"
import {
  CHOICES,
  isChoice,
  DEFAULT_CHOICE,
  OFF,
  browse,
  feedData,
  busyDots,
  choose,
  entryForScene,
  entryOf,
  follow,
  isGameData,
  isKalshi,
  labelOf,
  listed,
  looksOf,
  noteDrawn,
  saveSettings,
  seasonOf,
  savePlace,
  sourceOf,
  start,
  state,
  storedChoice,
  storedPlace,
  teamsOf,
  tick,
} from "./runtime"
import { FORMATS, LENGTHS, LOOKS, STRIP_BOUNDS, STRIP_NAMES, STRIP_PRESETS, STRIP_TITLES, WITHINS, calloutsOf, clampStrip, lengthOf, playButtonOf, stripOf, stripPresetOf, stripRange } from "./settings"
import type { Look, Within } from "./settings"
import { statusOf, statusText, writeStatus } from "./status"
import { airCommand, planeCommand, towerCommand } from "./air-commands"
import { satellitesCommand } from "./satellite-commands"
import { gmCommand } from "./gm-command"
import { areaCommand } from "./air-area-commands"
import { netCommand } from "./net-commands"
import { findmyCommand } from "./findmy-commands"
import { gameCommand, liveCommand, realTeamOf, sportOnShow } from "./game"
import { LEAGUES, SPORTS, findTeam, isReplay, isSport, leagueOf } from "./teams"

// Switches between themes, every open chat at once. /themes opens a guided
// picker (appearance, type, the type's own choices, then the scene), /themes
// <name> picks directly, the subcommands set one choice each, and the desktop
// app's right-click menu has a row for the picker and one for the next scene.
// The state and the drawing are in runtime.ts, the picker in picker.tsx.
const COMMAND = "themes"
const FOLLOW_EVERY_MS = 1000

let follower: ReturnType<EngineInterface["clock"]["every"]> | undefined

const THEMES: readonly string[] = [...new Set(ENTRIES.map(entry => entry.theme))]

function listing(current: string): string {
  const lines = THEMES.flatMap(theme => {
    const by = ENTRIES.find(entry => entry.theme === theme)?.by ?? "you"
    return [
      `${theme} (${by === "you" ? "yours" : `by ${by}`})`,
      ...ENTRIES.filter(entry => entry.theme === theme).map(
        entry => `  ${entry.id === current ? "*" : " "} ${entry.id}: ${entry.blurb} ${busyDots(entry.busy)}${looksOf(entry).length === 1 ? ` ${looksOf(entry)[0]} only` : ""}`,
      ),
    ]
  })
  return (
    `${lines.join("\n")}\n  ${current === OFF ? "*" : " "} off\n` +
    "Switch with /themes <name>, or /themes alone for the picker. Set one choice with /themes look <system|light|dark>, busy <0-5>, type <name|all>, " +
    "teams <sport> <home> <away>, live <sport> <team|off>, kalshi <search words>, gm <pair> <search words> (replays a Grandmasters game), kalshi format <chart|board|ticker|field>, shuffle <minutes|off> [type|look|all], random [type|look|all], here <latitude> <longitude>, play <on|off> (the Play button above the prompt), callouts <on|off> (TOUCHDOWN! and the like over a sports field), holidays <in-season|off> (the holiday whose days are near shows in place of your choice), strip <narrow|wide|wider|widest> or strip <left> <right> (the sports strip's edges, in percent of the window), game [sport] [sim|follow <team>|replay] (alone, flips the sport on show between its simulated game and the real one), length <full|highlights> (a whole game, or its highlights), status (what the live scenes are doing), air <path|map|cockpit|tower|spotter|area> (an Air traffic view), airport <ICAO|IATA|auto> (the airport every Air traffic view looks over or lists first; tower is its old name), plane <callsign|auto> (the flight the views follow or ring), area <ICAO|IATA|city|country|auto> (the place the area view maps), net <off|light|full|test> (how the Network scene tests the line, or one test now), satellites <off|notable|all> (satellites over the Constellations and Planets charts) or satellites follow <NORAD number|name|off> (the one the Satellites chart turns toward)."
  )
}

async function teamsCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const [sport, home, away, leagueId] = words
  if (sport === undefined || !isSport(sport) || home === undefined || away === undefined) {
    return `Say /themes teams <sport> <home> <away>, the sport one of ${SPORTS.join(", ")} and the teams by ESPN's abbreviation (GS, LAL); soccer takes a league last (${LEAGUES.soccer.map(league => league.id).join(", ")}).`
  }
  const league = leagueId === undefined ? leagueOf(sport, state.settings.teams[sport]) : LEAGUES[sport].find(each => each.id === leagueId)
  if (league === undefined) return `No ${sport} league "${leagueId}". Pick one of ${LEAGUES[sport].map(each => each.id).join(", ")}.`
  const teams = await teamsOf($, league, true, true)
  const named = [home, away].map(abbr => findTeam(teams, abbr))
  if (teams !== undefined && named.some(team => team === undefined)) {
    return `${league.name} has no team ${named[0] === undefined ? home.toUpperCase() : away.toUpperCase()}. Its teams: ${teams.map(team => team.abbr).join(", ")}.`
  }
  const [homeTeam, awayTeam] = named
  const homeAbbr = homeTeam?.abbr ?? home.toUpperCase()
  const awayAbbr = awayTeam?.abbr ?? away.toUpperCase()
  await saveSettings($, { teams: { [sport]: { home: homeAbbr, away: awayAbbr, ...(leagueId === undefined ? {} : { league: league.id }) } } })
  if (entryOf(state.applied)?.id !== sport && entryOf(sport) !== undefined) await choose($, sport)
  const scene = entryOf(sport)
  return `${scene === undefined ? sport : labelOf(sport)}: ${homeTeam?.name ?? homeAbbr} at home, ${awayTeam?.name ?? awayAbbr} away.${scene?.teams === undefined ? " The scene takes team colors once its build declares them." : ""}`
}

// /themes live and /themes game are in hooks/game.ts, with the rules the
// right-click menu's game switch and the pickers' g key share.

// /themes length: a sports scene plays its whole game, every play in order,
// or its highlights. A replay is a famous stretch and always plays as one, and
// under shuffle the sports play their highlights so the shuffle keeps moving.
async function lengthCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const length = LENGTHS.find(each => each === words[0])
  if (length === undefined) return `Say /themes length <${LENGTHS.join("|")}>. The sports play ${lengthOf(state.settings, false) === "full" ? "their whole game" : "their highlights"}.`
  await saveSettings($, { sports: { length } })
  return length === "full" ? "The sports play the whole game, every play in order (their highlights under shuffle, and a replay always)." : "The sports play their highlights."
}

// The strip right of the chat that the sports scenes and Kalshi's field play
// in: a preset, or its two edges in percent of the window, held to the bounds.
async function stripCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const { left: least, right: most, width } = STRIP_BOUNDS
  const usage = `Say /themes strip <${STRIP_NAMES.join("|")}>, or /themes strip <left> <right> in percent of the window: left at least ${least}, right at most ${most}, at least ${width} wide.`
  const named = (strip: { left: number; right: number }) => {
    const preset = stripPresetOf(strip)
    return preset === undefined ? stripRange(strip) : `${STRIP_TITLES[preset]}, ${stripRange(strip)}`
  }
  if (words.length === 0) return `The sports strip is ${named(stripOf(state.settings))} of the window. ${usage}`
  const preset = STRIP_NAMES.find(name => name === words[0])
  if (preset !== undefined && words.length === 1) {
    await saveSettings($, { strip: STRIP_PRESETS[preset] })
    return `Sports strip: ${named(STRIP_PRESETS[preset])} of the window.`
  }
  const [left, right] = words.map(word => Number(word.replace(/%$/, "")))
  const strip = words.length === 2 ? clampStrip(left, right) : undefined
  if (strip === undefined || left === undefined || right === undefined) return usage
  await saveSettings($, { strip })
  const [low, high] = [left, right].sort((a, b) => a - b).map(value => Math.round(value * 10) / 10)
  const isHeld = low !== strip.left || high !== strip.right
  return `Sports strip: ${named(strip)} of the window.${isHeld ? ` Held to the bounds: left at least ${least}, right at most ${most}, at least ${width} wide.` : ""}`
}

// The last search's matches, for /themes kalshi pick <n>.
let lastSearch: { title: string; event: string; note?: string }[] = []

async function kalshiCommand($: EngineInterface, words: readonly string[], original: string): Promise<string> {
  const kalshi = ENTRIES.find(isKalshi)
  if (kalshi === undefined) return "There is no Kalshi scene in this build."
  const show = async (event: string | undefined, market?: string) => {
    await saveSettings($, { kalshi: { event, market } })
    if (state.applied !== kalshi.id) await choose($, kalshi.id)
  }
  if (words[0] === "format") {
    const format = FORMATS.find(each => each === words[1])
    if (format === undefined) return `Say /themes kalshi format <${FORMATS.join("|")}>.`
    const data = feedData("kalshi")
    if (format === "field" && data !== undefined && !isGameData(data)) {
      return "The field shows only a game's market. Pick one with /themes kalshi <team or game>, then ask for the field."
    }
    await saveSettings($, { kalshi: { format } })
    if (state.applied !== kalshi.id) await choose($, kalshi.id)
    return `Kalshi as a ${format}.`
  }
  if (words[0] === "pick") {
    const row = lastSearch[Number(words[1]) - 1]
    if (row === undefined) return lastSearch.length === 0 ? "Search first: /themes kalshi <words>." : `Pick 1 to ${lastSearch.length}.`
    await show(row.event)
    return `Kalshi: ${row.title}.`
  }
  const search = original.replace(/^kalshi\s*/i, "").trim()
  if (search === "") {
    const opened = await openPicker($, "kalshi")
    return opened.isPlaced ? "Type the market you want; the matches list as you type, with their prices." : "Say /themes kalshi <words> to search the markets."
  }
  // A ticker goes straight in: an event's has one dash, a market's two.
  if (/^[a-z0-9.]+(-[a-z0-9.]+)+$/i.test(search)) {
    const ticker = search.toUpperCase()
    if (ticker.split("-").length > 2) await show(undefined, ticker)
    else await show(ticker)
    return `Kalshi: ${ticker}.`
  }
  let items
  try {
    items = listingsOf(await browse($, { query: search, games: true }))
  } catch (error) {
    return `Kalshi did not answer: ${String(error)}`
  }
  if (items.length === 0) return `No open Kalshi market matches "${search}".`
  lastSearch = items.slice(0, 9)
  const rows = lastSearch.map((item, index) => `${index + 1}. ${item.title}${item.note === undefined ? "" : ` (${item.note})`}`)
  return `Kalshi markets matching "${search}":\n${rows.join("\n")}\nShow one with /themes kalshi pick <number>.`
}

export const register: Register = on => {
  // A "reloaded (" line logged through ui.log goes to the debug log, not the
  // transcript, since the person asked not to see those lines. The engine's
  // own "themes reloaded (7 hooks: ...)" line never passes through ui.log, so
  // this hook cannot move it, and it still shows in every session that
  // hot-reloads the mod.
  on("ui.log", async ($, e, next) => (/^(themes )?reloaded \(/.test(e.text) && e.to !== "debug" ? next({ ...e, to: "debug" }) : next(e)))
  registerPlay(on)
  registerPicker(on)

  on("session.start", async ($, e, next) => {
    try {
      await $.command.register({ name: COMMAND, description: "Pick a theme; /themes <name> to switch, /themes list for every scene and setting" })
    } catch (error) {
      $.ui.log(`/${COMMAND} is not available: ${String(error)}`)
    }

    await start($)
    follower?.cancel()
    follower = $.clock.every(FOLLOW_EVERY_MS, () => {
      tick($)
        .catch(error => $.ui.log(`themes: ${String(error)}`, { to: "debug" }))
        .finally(() => writeStatus($).catch(error => $.ui.log(`themes: status: ${String(error)}`, { to: "debug" })))
    })

    return next(e)
  })

  // The app opening or coming back to this session: catch up at once, and the
  // scene is on show again.
  on("session.attach", async ($, e, next) => {
    const result = await next(e)
    if (e.surface === "desktop" || e.surface === "mobile") state.isShown = true
    follow($, true).catch(error => $.ui.log(`themes: ${String(error)}`, { to: "debug" }))
    return result
  })

  // The last app window on this session gone: stop asking for live data.
  on("session.detach", async ($, e, next) => {
    const result = await next(e)
    if (e.surface === "desktop" || e.surface === "mobile") {
      const surfaces = await $.session.surfaces().catch(() => [])
      if (!surfaces.some(surface => surface === "desktop" || surface === "mobile")) state.isShown = false
    }
    return result
  })

  on("command.run", { command: COMMAND }, async ($, e) => {
    const original = e.args.trim()
    const words = original.toLowerCase().split(/\s+/).filter(Boolean)
    const [head, ...rest] = words
    const current = state.applied ?? (await storedChoice($))
    if (head === undefined) {
      const opened = await openPicker($)
      return { text: opened.isPlaced ? "Pick a theme: number keys pick, Esc or Backspace steps back." : listing(current) }
    }
    if (head === "list") return { text: listing(current) }
    if (head === "status") return { text: statusText(await statusOf($)) }
    if (head === "callouts") {
      const isOn = rest[0] === "on" ? true : rest[0] === "off" ? false : undefined
      if (isOn === undefined) return { text: `Say /themes callouts <on|off>. Callouts are ${calloutsOf(state.settings) ? "on" : "off"}.` }
      await saveSettings($, { callouts: isOn })
      return { text: isOn ? "Callouts on: the sports scenes call out their big plays, TOUCHDOWN! and GOAL! and the like, simulated and live." : "Callouts off: no exclamations over the sports fields." }
    }
    if (head === "holidays") {
      const mode = rest[0] === "in-season" || rest[0] === "off" ? rest[0] : undefined
      const season = seasonOf({ holidays: "in-season" }, await $.clock.now())
      const near = season === undefined ? "No holiday is near now." : `${season.type} is near now.`
      if (mode === undefined) return { text: `Say /themes holidays <in-season|off>. Holidays are ${state.settings.holidays === "in-season" ? "in season" : "off"}. ${near}` }
      await saveSettings($, { holidays: mode === "in-season" ? "in-season" : undefined })
      await follow($)
      return { text: mode === "in-season" ? `Holidays in season: from a week before a holiday to three days after it, its scene shows in place of yours, unless you pick another meanwhile. ${near}` : "Holidays off: your own choice shows all year." }
    }
    if (head === "strip") return { text: await stripCommand($, rest) }
    if (head === "here") {
      const place = parsePlace(rest.join(" "))
      if (place === undefined) {
        const now = await storedPlace($)
        return { text: `The sky is drawn for ${now.lat}, ${now.lon}. Move it with /themes here <latitude> <longitude>, west and south negative.` }
      }
      await savePlace($, place)
      return { text: `The sky is drawn for ${place.lat}, ${place.lon} now.` }
    }
    if (head === "look") {
      const look = LOOKS.find(each => each === rest[0]) as Look | undefined
      if (look === undefined) return { text: `Say /themes look <${LOOKS.join("|")}>. Now ${state.settings.look}.` }
      await saveSettings($, { look })
      const entry = entryOf(state.applied)
      const keeps = entry !== undefined && looksOf(entry).length === 1 && look !== "system" && look !== "all" && looksOf(entry)[0] !== look
      return { text: `Look: ${look}. ${listed({ ...state.settings, type: "", busy: 0 }).length} scenes show in it.${keeps ? ` ${labelOf(entry.id)} is made for ${looksOf(entry)[0]} and keeps it.` : ""}` }
    }
    if (head === "busy") {
      const busy = Number(rest[0])
      if (rest[0] === undefined || !Number.isInteger(busy) || busy < 0 || busy > 5) return { text: "Say /themes busy <0-5>: 0 for any, 1 barely moves, 5 always something happening." }
      await saveSettings($, { busy })
      return { text: `The pickers list ${busy === 0 ? "every busy level" : `scenes at busy ${busy}`}: ${listed(state.settings).length} of them.` }
    }
    if (head === "type") {
      const name = rest.join(" ")
      const type = name === "all" ? "" : THEMES.find(theme => theme.toLowerCase() === name)
      if (type === undefined) return { text: `Say /themes type <name|all>, the name one of: ${THEMES.join(", ")}.` }
      await saveSettings($, { type })
      return { text: `The pickers list ${type === "" ? "every type" : type}: ${listed(state.settings).length} scenes.` }
    }
    if (head === "shuffle") {
      const minutes = rest[0] === "off" ? 0 : Number(rest[0])
      const within = (WITHINS.find(each => each === rest[1]) ?? state.settings.shuffle.within) as Within
      if (rest[0] === undefined || !Number.isFinite(minutes) || minutes < 0) {
        const now = state.settings.shuffle
        return { text: `${now.every > 0 ? `Shuffling every ${now.every} minutes, from ${now.within}.` : "Shuffle is off."} Say /themes shuffle <minutes|off> [type|look|all].` }
      }
      await saveSettings($, { shuffle: minutes === 0 ? { every: undefined } : { every: minutes, within } })
      return { text: minutes === 0 ? "Shuffle is off." : `A new scene every ${minutes} minutes, from ${within === "type" ? (state.settings.type === "" ? "every type" : state.settings.type) : within === "look" ? `anything in the ${state.settings.look} look` : "anything"}.` }
    }
    if (head === "random") {
      const scope = (WITHINS.find(each => each === rest[0]) ?? "look") as Within
      const entry = randomFromSettings(scope)
      if (entry === undefined) return { text: "Nothing to pick from with these filters." }
      await choose($, entry.id)
      return { text: `${labelOf(entry.id)}, ${entry.blurb}.` }
    }
    if (head === "play") {
      const button = rest[0] === "on" || rest[0] === "band" ? "band" : rest[0] === "off" ? "off" : undefined
      if (button === undefined) return { text: `Say /themes play <on|off>. The Play button above the prompt is ${playButtonOf(state.settings) === "band" ? "on" : "off"}.` }
      await saveSettings($, { play: { button } })
      $.ui.invalidate("ui.render")
      return { text: button === "band" ? "A game backdrop shows a Play button above the prompt." : "No Play button above the prompt. The right-click menu, the picker and /play still play the backdrop's game." }
    }
    if (head === "teams") return { text: await teamsCommand($, rest) }
    if (head === "live") return { text: await liveCommand($, rest) }
    if (head === "game") return { text: await gameCommand($, rest) }
    if (head === "length") return { text: await lengthCommand($, rest) }
    if (head === "kalshi") return { text: await kalshiCommand($, rest, original) }
    if (head === "plane") return { text: await planeCommand($, rest) }
    if (head === "airport" || head === "tower") return { text: await towerCommand($, rest) }
    if (head === "air") return { text: await airCommand($, rest) }
    if (head === "satellites") return { text: await satellitesCommand($, rest) }
    if (head === "gm") return { text: await gmCommand($, rest) }
    if (head === "area") return { text: await areaCommand($, rest) }
    if (head === "net") return { text: await netCommand($, rest) }
    // /themes findmy alone shows the scene; with words, its settings
    if (head === "findmy" && rest.length > 0) return { text: await findmyCommand($, rest) }
    if (!isChoice(head)) return { text: `No theme named "${head}". Pick one of: ${CHOICES.join(", ")}.` }
    await choose($, head)
    const entry = entryOf(head)
    return { text: entry === undefined ? "Themes off. /themes turns one back on." : `${labelOf(head)}, ${entry.blurb}.` }
  })

  // Rows in the desktop app's right-click menu: open the picker, step to the
  // next scene (then off, then round again), and while the backdrop is a
  // game, play it.
  on("ui.render", { component: "ContextMenu" }, async ($, e, next) => {
    if (e.surface !== "desktop") {
      return next(e)
    }

    const { Box, Button, Text } = $.ui.resolve(e)
    const current = state.applied ?? (await storedChoice($))
    // a form of a scene with options steps on from its scene
    const following = CHOICES[(CHOICES.indexOf(formOf(current)?.of ?? current) + 1) % CHOICES.length] ?? DEFAULT_CHOICE
    const game = backdropGame()
    // While a sport is on show, one row switches between its simulated game
    // and the real one (src/FULL-GAME-PLAN.md 5).
    const shown = sportOnShow()
    const real = shown === undefined ? undefined : realTeamOf(shown.sport)
    const switchRow =
      shown === undefined
        ? undefined
        : shown.isReplay || state.settings.live[shown.sport] !== undefined
          ? { label: "Back to the simulated game", act: () => gameCommand($, [shown.sport, "sim"]) }
          : real !== undefined
            ? { label: `Switch to the real ${real} game`, act: () => gameCommand($, [shown.sport, "follow", real]) }
            : { label: "Follow a real team…", act: () => openPicker($) }

    return (
      <Box flexDirection="column">
        <Button key="themes-pick" onPress={() => openPicker($)}>
          Pick a theme… <Text dimColor>Now {labelOf(current)}</Text>
        </Button>
        <Button key="themes-next" onPress={() => choose($, following)}>
          {following === OFF ? "Turn the theme off" : `Next theme: ${labelOf(following)}`}
        </Button>
        {switchRow !== undefined && (
          <Button key="themes-game" onPress={() => void switchRow.act()}>
            {switchRow.label}
          </Button>
        )}
        {game !== undefined && (
          <Button key="themes-play" onPress={() => playBackdrop($)}>
            {`Play ${game.title}`} <Text dimColor>the backdrop's game</Text>
          </Button>
        )}
      </Box>
    )
  })

  // Drawn as an image, not in an interactive frame: a fresh frame paints white
  // until its document renders, and the scenes need no hover or clicks. Their
  // CSS animation runs in an image too.
  on("ui.render", { component: "Backdrop" }, async ($, e, next) => {
    const name = e.props.scene
    const entry = entryForScene(name)
    if (entry === undefined || (e.surface !== "desktop" && e.surface !== "mobile")) {
      return next(e)
    }

    // An app asking for the backdrop is the surest sign it is on show.
    await noteDrawn($)
    const { Svg } = $.ui.resolve(e)
    return <Svg source={await sourceOf($, entry, name)} alt={entry.alt} />
  })
}
