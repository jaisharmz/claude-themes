// The settings every themes tool shares, `.themes-settings.json` in the
// settings folder, ~/.config/claude-themes (hooks/runtime.ts's sharedDir,
// src/SETTINGS.md): the look, the pickers' kind, type and busy
// filters, the shuffle, the sports' length, each sport's teams and live game, the Kalshi market and the Play
// button. Every key is optional, a broken file reads as none, and a write
// keeps every key it does not change, including ones this version does not
// know.

import { FORMS } from "./catalog"

// "all" lists every scene, each in its own window: a two-way one follows the
// computer as under "system", a one-way one keeps its own.
export type Look = "system" | "light" | "dark" | "all"
// The window a look draws two-way scenes for.
export type Window = "system" | "light" | "dark"
export const windowOf = (look: Look): Window => (look === "all" ? "system" : look)
export type Format = "chart" | "board" | "ticker" | "field"
// A team is ESPN's abbreviation, or "random" for a fresh one each game. A side
// may be in a league of its own (a cup tie across leagues); else `league`.
export type TeamPick = { home?: string; away?: string; league?: string; homeLeague?: string; awayLeague?: string }
export type Within = "type" | "look" | "all"
// busy: the one busy level the shuffle keeps to, saved with it ("All, in
// turn" at a busy level); absent for any. The picker's own busy never reaches it.
export type Shuffle = { every: number; within: Within; busy?: number }
// The kind of scene the pickers' first column shows: "" for every scene, else
// one of the tags src/build.mjs writes on each catalog entry.
export type Show = "" | "event" | "live" | "replay" | "playable"
// How much of a sports game plays: the whole game, or its highlights.
export type Length = "full" | "highlights"
// Markets in turn: every category, one category, a search or today's games,
// a different one every few minutes.
export type KalshiTurn = { category?: string; query?: string; games?: true }
// With no event, market or turn, the scene goes through every category's
// markets in turn, as if `turn` were {} (hooks/feeds.ts); a chosen event or
// market stays on show, and either way other markets are listed beside it.
export type KalshiPick = { event?: string; market?: string; format?: Format; turn?: KalshiTurn }
// The Play button above the prompt while the backdrop is a game: "band" shows
// it, "off" never does (the right-click menu and the picker keep their rows).
export type PlayButton = "band" | "off"
// The strip right of the chat the sports scenes play in, its left and right
// edges in percent of the window's width (src/sports/CONTRACT.md 1).
export type Strip = { left: number; right: number }

export type Settings = {
  look: Look
  // "" for every kind, else the tag the pickers list (src/SETTINGS.md)
  show: Show
  // "" for every type, else a theme name from the catalog
  type: string
  // 0 for any, else the one busy level the pickers list within a type
  busy: number
  teams: Readonly<Record<string, TeamPick>>
  // per sport, the team whose real game is followed
  live: Readonly<Record<string, string>>
  kalshi: KalshiPick
  // every 0 is off
  shuffle: Shuffle
  // present only when the file sets it; read it through playButtonOf
  play?: { button: PlayButton }
  // whether the sports scenes call out their big plays (TOUCHDOWN!, GOAL!),
  // simulated and live; present only when the file sets it, read it through
  // calloutsOf (on by default)
  callouts?: boolean
  // the sports strip's edges; present only when the file sets it, read it
  // through stripOf (79 to 92 by default)
  strip?: Strip
  // the sports scenes' own settings; present only when the file sets one,
  // read the length through lengthOf
  sports?: { length?: Length }
  // "in-season": the holiday whose days are near shows in place of the
  // choice (hooks/runtime.ts seasonalChoice); absent is off
  holidays?: "in-season"
}

// The types the holidays were filed under before Christmas gathered them
// (Dec 2026), read as Christmas, so a type saved then still lists its scenes.
const RENAMED_TYPES: Readonly<Record<string, string>> = { "Snow pines": "Christmas", "Pixel pines": "Christmas", "ASCII pines": "Christmas", Weather: "Christmas" }
export const typeNamed = (type: string): string => RENAMED_TYPES[type] ?? type

// The choices that are forms of a scene with options since Dec 2026 (the
// pines' pixel-friends, each gm- board, an Anthropic x-night): a saved one
// names that scene and the options it stands for, as a type's old name reads
// as Christmas. Its id still draws that form (hooks/forms.ts).
export function sceneNamed(id: string): { id: string; values: Readonly<Record<string, string>> } {
  const form = FORMS.find(each => each.id === id)
  return form === undefined ? { id, values: {} } : { id: form.of, values: form.values }
}

export const LOOKS: readonly Look[] = ["system", "light", "dark", "all"]
export const FORMATS: readonly Format[] = ["chart", "board", "ticker", "field"]
export const WITHINS: readonly Within[] = ["type", "look", "all"]
export const PLAY_BUTTONS: readonly PlayButton[] = ["band", "off"]
export const playButtonOf = (settings: Pick<Settings, "play">): PlayButton => settings.play?.button ?? "band"
export const calloutsOf = (settings: Pick<Settings, "callouts">): boolean => settings.callouts ?? true
export const SHOWS: readonly Show[] = ["", "event", "live", "replay", "playable"]
export const LENGTHS: readonly Length[] = ["full", "highlights"]
// A sports game's length: the one the file sets, else the whole game for a
// simulated one and the highlights for a replay. The scenes read it once
// their mechanism lands.
export const lengthOf = (settings: Pick<Settings, "sports">, isReplay: boolean): Length => settings.sports?.length ?? (isReplay ? "highlights" : "full")

// The strip's presets, narrowest first. Narrow is the default: measured safe
// with the sidebar open and the chat column at 26% to 78% of the window.
export type StripPreset = "narrow" | "wide" | "wider" | "widest"
export const STRIP_PRESETS: Readonly<Record<StripPreset, Strip>> = {
  narrow: { left: 79, right: 92 },
  wide: { left: 72, right: 94 },
  wider: { left: 64, right: 95 },
  widest: { left: 56, right: 96 },
}
export const STRIP_NAMES: readonly StripPreset[] = ["narrow", "wide", "wider", "widest"]
export const DEFAULT_STRIP: Strip = STRIP_PRESETS.narrow
// The left edge at least 30, the right at most 98, and at least 10 wide.
export const STRIP_BOUNDS = { left: 30, right: 98, width: 10 } as const
export const stripOf = (settings: Pick<Settings, "strip">): Strip => settings.strip ?? DEFAULT_STRIP
export const isDefaultStrip = (strip: Strip): boolean => strip.left === DEFAULT_STRIP.left && strip.right === DEFAULT_STRIP.right
export const stripPresetOf = (strip: Strip): StripPreset | undefined => STRIP_NAMES.find(name => STRIP_PRESETS[name].left === strip.left && STRIP_PRESETS[name].right === strip.right)
export const STRIP_TITLES: Readonly<Record<StripPreset, string>> = { narrow: "Narrow", wide: "Wide", wider: "Wider", widest: "Widest" }
export const stripRange = (strip: Strip): string => `${strip.left}% to ${strip.right}%`
// The preset after this strip, Narrow again after Widest; a strip set by
// number steps to the first preset wider than it.
export function nextStripPreset(strip: Strip): StripPreset {
  const at = stripPresetOf(strip)
  if (at !== undefined) return STRIP_NAMES[(STRIP_NAMES.indexOf(at) + 1) % STRIP_NAMES.length] ?? "narrow"
  return STRIP_NAMES.find(name => STRIP_PRESETS[name].right - STRIP_PRESETS[name].left > strip.right - strip.left) ?? "narrow"
}

// Two edges held to the bounds, to a tenth of a percent: in either order, the
// left edge first moved into [30, 88], then the right into [left + 10, 98].
// Undefined when either is not a number.
export function clampStrip(left: unknown, right: unknown): Strip | undefined {
  if (typeof left !== "number" || typeof right !== "number" || !Number.isFinite(left) || !Number.isFinite(right)) return undefined
  const tenth = (value: number) => Math.round(value * 10) / 10
  const [low, high] = left <= right ? [tenth(left), tenth(right)] : [tenth(right), tenth(left)]
  const { left: least, right: most, width } = STRIP_BOUNDS
  const edge = Math.min(Math.max(low, least), most - width)
  return { left: edge, right: Math.min(Math.max(high, tenth(edge + width)), most) }
}

type Raw = Record<string, unknown>

const isObject = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined)

// The file's text as an object, or nothing when it is missing or broken.
export function rawOf(source: string | undefined): Raw {
  if (source === undefined) return {}
  try {
    const value: unknown = JSON.parse(source)
    return isObject(value) ? value : {}
  } catch {
    return {}
  }
}

export function settingsOf(raw: Raw): Settings {
  const look = LOOKS.find(each => each === raw.look) ?? "system"
  const busy = typeof raw.busy === "number" && Number.isInteger(raw.busy) && raw.busy >= 0 && raw.busy <= 5 ? raw.busy : 0
  const teams: Record<string, TeamPick> = {}
  if (isObject(raw.teams)) {
    for (const [sport, pick] of Object.entries(raw.teams)) {
      if (!isObject(pick)) continue
      const one: TeamPick = {}
      for (const key of ["home", "away", "league", "homeLeague", "awayLeague"] as const) {
        const value = text(pick[key])
        if (value !== undefined) one[key] = value
      }
      teams[sport] = one
    }
  }
  const live: Record<string, string> = {}
  if (isObject(raw.live)) {
    for (const [sport, team] of Object.entries(raw.live)) {
      const abbr = text(team)
      if (abbr !== undefined) live[sport] = abbr
    }
  }
  const kalshi: KalshiPick = {}
  if (isObject(raw.kalshi)) {
    const event = text(raw.kalshi.event)
    const market = text(raw.kalshi.market)
    const chosen = raw.kalshi.format
    const format = FORMATS.find(each => each === chosen)
    if (event !== undefined) kalshi.event = event
    if (market !== undefined) kalshi.market = market
    if (format !== undefined) kalshi.format = format
    const turn = raw.kalshi.turn
    if (isObject(turn)) {
      const category = text(turn.category)
      const query = text(turn.query)
      kalshi.turn = { ...(category === undefined ? {} : { category }), ...(query === undefined ? {} : { query }), ...(turn.games === true ? { games: true as const } : {}) }
    }
  }
  const shuffle: Shuffle = { every: 0, within: "type" }
  if (isObject(raw.shuffle)) {
    const every = raw.shuffle.every
    if (typeof every === "number" && Number.isFinite(every) && every > 0) shuffle.every = every
    shuffle.within = WITHINS.find(each => each === (raw.shuffle as Raw).within) ?? "type"
    const level = raw.shuffle.busy
    if (typeof level === "number" && Number.isInteger(level) && level >= 1 && level <= 5) shuffle.busy = level
  }
  const length = isObject(raw.sports) ? LENGTHS.find(each => each === (raw.sports as Raw).length) : undefined
  const button = isObject(raw.play) ? PLAY_BUTTONS.find(each => each === (raw.play as Raw).button) : undefined
  // A strip written by hand is held to the same bounds as one set by command.
  const strip = isObject(raw.strip) ? clampStrip(raw.strip.left, raw.strip.right) : undefined
  return {
    look,
    show: SHOWS.find(each => each !== "" && each === raw.show) ?? "",
    type: typeNamed(text(raw.type) ?? ""),
    busy,
    teams,
    live,
    kalshi,
    shuffle,
    ...(button === undefined ? {} : { play: { button } }),
    ...(typeof raw.callouts === "boolean" ? { callouts: raw.callouts } : {}),
    ...(strip === undefined ? {} : { strip }),
    ...(length === undefined ? {} : { sports: { length } }),
    ...(raw.holidays === "in-season" ? { holidays: "in-season" as const } : {}),
  }
}

// A change to make: top-level keys replace, the per-sport and Kalshi objects
// merge one level down, and undefined removes a key.
export type Patch = {
  look?: Look
  // "" removes the key: every kind
  show?: Show
  type?: string
  busy?: number
  teams?: Record<string, TeamPick | undefined>
  live?: Record<string, string | undefined>
  kalshi?: { event?: string | undefined; market?: string | undefined; format?: Format | undefined; turn?: KalshiTurn | undefined }
  shuffle?: { every?: number | undefined; within?: Within | undefined; busy?: number | undefined }
  // merged one level down; undefined removes a key
  sports?: { length?: Length | undefined }
  play?: { button?: PlayButton | undefined }
  callouts?: boolean | undefined
  // "in-season", or undefined for off
  holidays?: "in-season" | undefined
  // replaces the whole strip; undefined goes back to the default
  strip?: Strip | undefined
  // another feed's own object (hooks/feeds.ts), merged one level down
  feeds?: Record<string, Record<string, unknown> | undefined>
}

function mergeInto(target: Raw, changes: Record<string, unknown>): Raw {
  const next: Raw = { ...target }
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  return next
}

export function patched(raw: Raw, patch: Patch): Raw {
  let next: Raw = { ...raw }
  for (const key of ["look", "type", "busy"] as const) {
    if (key in patch) next = mergeInto(next, { [key]: patch[key] })
  }
  if ("show" in patch) next = mergeInto(next, { show: patch.show === "" ? undefined : patch.show })
  if (patch.teams !== undefined) {
    const teams: Raw = isObject(next.teams) ? { ...next.teams } : {}
    for (const [sport, pick] of Object.entries(patch.teams)) {
      if (pick === undefined) {
        delete teams[sport]
        continue
      }
      teams[sport] = mergeInto(isObject(teams[sport]) ? teams[sport] : {}, pick)
    }
    next.teams = teams
  }
  if (patch.live !== undefined) next.live = mergeInto(isObject(next.live) ? next.live : {}, patch.live)
  if (patch.kalshi !== undefined) next.kalshi = mergeInto(isObject(next.kalshi) ? next.kalshi : {}, patch.kalshi)
  if (patch.shuffle !== undefined) next.shuffle = mergeInto(isObject(next.shuffle) ? next.shuffle : {}, patch.shuffle)
  if (patch.sports !== undefined) next.sports = mergeInto(isObject(next.sports) ? next.sports : {}, patch.sports)
  if (patch.play !== undefined) next.play = mergeInto(isObject(next.play) ? next.play : {}, patch.play)
  if ("callouts" in patch) next = mergeInto(next, { callouts: patch.callouts })
  if ("holidays" in patch) next = mergeInto(next, { holidays: patch.holidays })
  if ("strip" in patch) next = mergeInto(next, { strip: patch.strip === undefined ? undefined : { left: patch.strip.left, right: patch.strip.right } })
  for (const [key, value] of Object.entries(patch.feeds ?? {})) {
    if (value === undefined) delete next[key]
    else next[key] = mergeInto(isObject(next[key]) ? next[key] : {}, value)
  }
  return next
}

export const serialized = (raw: Raw): string => `${JSON.stringify(raw, null, 2)}\n`

// The sky charts' own object, `sky` in the file (hooks/satellites.ts), kept
// apart from Settings as the feeds' objects are and written through
// Patch.feeds. `satellites`: the satellites the Constellations and Planets
// charts draw over their own picture, none ("off", the default), the notable
// ones (the crewed stations, Hubble and the brightest) or all of them.
// `follow`: a satellite's NORAD catalog number, which the Satellites chart
// turns toward, names and times the next pass of.
export type SatelliteMode = "off" | "notable" | "all"
export const SATELLITE_MODES: readonly SatelliteMode[] = ["off", "notable", "all"]
export type SkySettings = { satellites: SatelliteMode; follow?: number }
export function skySettingsOf(raw: unknown): SkySettings {
  const sky = isObject(raw) ? raw : {}
  const satellites = SATELLITE_MODES.find(each => each === sky.satellites) ?? "off"
  const number = typeof sky.follow === "string" && /^\d{1,9}$/.test(sky.follow.trim()) ? Number(sky.follow) : sky.follow
  const follow = typeof number === "number" && Number.isInteger(number) && number > 0 && number < 1e9 ? number : undefined
  return { satellites, ...(follow === undefined ? {} : { follow }) }
}
