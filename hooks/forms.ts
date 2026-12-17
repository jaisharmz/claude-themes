import { ENTRIES, FORMS } from "./catalog"
import type { Entry, Form, Option } from "./catalog"

// Scenes with options (src/SETTINGS.md, "Scenes with options"): what were
// several choices are one scene, and its other drawings its forms. The
// Christmas pines take a Style (Painted is the scene itself; Pixel, ASCII and
// Live weather are forms), Grandmasters a Style and Players (every board is a
// form; the game is the pair's own setting), and Anthropic's day scenes follow
// the window, with a Window option: Follow (the scene), Light (a -day form)
// and Dark (the night twin), each form keeping its window.
//
// The scene drawn for a choice: a form's own id, saved before the merge or by
// a shuffle, draws that form; the scene's id draws the form its saved options
// name, and an option set to All, in turn ("turn") moves to the next form at
// each slot of the shuffle's pace (15 minutes when it is off), from when the
// scene was chosen, so every open chat shows the same one.

export const TURN = "turn"
export const TURN_MINUTES = 15

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

export const formOf = (id: string | undefined): Form | undefined => (id === undefined ? undefined : FORMS.find(form => form.id === id))
export const formsOf = (scene: string): readonly Form[] => FORMS.filter(form => form.of === scene)
export const sceneWithOptions = (id: string | undefined): Entry | undefined => ENTRIES.find(entry => entry.id === id && entry.options !== undefined && entry.options.length > 0)

// Where an option is saved: Grandmasters keeps its own object
// (grandmasters.style, grandmasters.players, beside each pair's game); any
// other scene's under the option's plural, by scene (styles.friends).
export function storeOf(scene: string, option: Option): [string, string] {
  return scene === "grandmasters" ? ["grandmasters", option.key] : [`${option.key}s`, scene]
}

// A scene's options as the settings file holds them: each a value of the
// option, "turn", or its default when absent or unknown.
export function savedValues(scene: Entry, raw: Readonly<Record<string, unknown>>): Record<string, string> {
  const values: Record<string, string> = {}
  for (const option of scene.options ?? []) {
    const [object, key] = storeOf(scene.id, option)
    const own = isObject(raw[object]) ? (raw[object] as Record<string, unknown>)[key] : undefined
    values[option.key] = typeof own === "string" && (own === TURN || option.values.some(value => value.id === own)) ? own : option.default
  }
  return values
}

// The values a scene's own drawing stands for: its options' defaults, when
// none is All, in turn (the pines' Painted); else it is no form of itself.
function ownValues(scene: Entry): Record<string, string> | undefined {
  const options = scene.options ?? []
  if (options.length === 0 || options.some(option => option.default === TURN)) return undefined
  return Object.fromEntries(options.map(option => [option.key, option.default]))
}

// The drawings a scene with options can show: itself where it stands for its
// defaults, then its forms, each with its values.
export function drawingsOf(scene: Entry): { entry: Entry; values: Readonly<Record<string, string>> }[] {
  const own = ownValues(scene)
  return [...(own === undefined ? [] : [{ entry: scene, values: own }]), ...formsOf(scene.id).map(form => ({ entry: form as Entry, values: form.values }))]
}

// The windows a drawing shows in, as the runtime's looksOf reads them.
function looksOf(entry: Entry): readonly ("light" | "dark")[] {
  if (entry.looks !== undefined) return entry.looks
  if (entry.scheme !== undefined) return [entry.scheme]
  const inputs = (entry.colors as { inputs?: Record<string, unknown> } | undefined)?.inputs
  const modes = inputs === undefined ? [] : (["light", "dark"] as const).filter(mode => mode in inputs)
  return modes.length === 1 ? modes : ["light", "dark"]
}
export const fitsLook = (entry: Entry, look: string): boolean => (look === "all" ? true : look === "system" ? looksOf(entry).length === 2 && entry.oneWay !== true : looksOf(entry).includes(look as "light" | "dark"))

// A Grandmasters pair's game, as its own setting chooses the kind: an engine
// game, or Engine, plays in the pair's engine drawing, anything else in its own.
export function kindFor(raw: Readonly<Record<string, unknown>>, pair: string): "real" | "engine" {
  const own = isObject(raw.grandmasters) ? raw.grandmasters[pair] : undefined
  return typeof own === "string" && own.startsWith("engine") ? "engine" : "real"
}

// The drawings a scene's values leave, at the look: those that show there,
// else all of them; a pair's drawings of the kind its game asks for, where it
// has one.
export function drawingsFor(scene: Entry, values: Readonly<Record<string, string>>, raw: Readonly<Record<string, unknown>>, look: string): Entry[] {
  const matching = drawingsOf(scene).filter(each => (scene.options ?? []).every(option => values[option.key] === TURN || each.values[option.key] === values[option.key]))
  const ofKind = matching.filter(each => {
    const pair = each.values.players
    if (pair === undefined || each.values.kind === undefined) return true
    const wanted = kindFor(raw, pair)
    return each.values.kind === wanted || !matching.some(other => other.values.players === pair && other.values.kind === wanted)
  })
  const shown = ofKind.filter(each => fitsLook(each.entry, look))
  return (shown.length > 0 ? shown : ofKind).map(each => each.entry)
}

// The id of what a choice draws now. `anchor` is when the scene was chosen and
// `every` the shuffle's pace in minutes (0 when off).
export function drawnFor(choice: string, raw: Readonly<Record<string, unknown>>, look: string, now: number, anchor: number, every: number): string {
  if (formOf(choice) !== undefined) return choice
  const scene = sceneWithOptions(choice)
  if (scene === undefined) return choice
  const list = drawingsFor(scene, savedValues(scene, raw), raw, look)
  if (list.length === 0) return choice
  const slot = Math.floor(Math.max(0, now - anchor) / ((every > 0 ? every : TURN_MINUTES) * 60_000))
  return (list[slot % list.length] as Entry).id
}

// The scene a drawing belongs to: a form's scene, else itself.
export const sceneOfDrawing = (id: string | undefined): string | undefined => formOf(id)?.of ?? id
