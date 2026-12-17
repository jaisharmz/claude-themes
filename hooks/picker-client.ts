import type { ClientKeyEvent, ClientModule, ClientSurface, JsonValue, RenderElement } from "claude-code"

// The themes picker's columns, run here at the surface so the arrow keys work
// in the terminal and the desktop app alike: left and right move between
// columns, up and down move within one, Enter applies, and typing goes to a
// column's field (a filter, a search, a place, a callsign, an airport's code),
// where left and right move the caret and up or down leave it. Number keys
// pick within the focused column, and g flips the sport on show between its
// simulated game and the real one.
//
// The hooks module (picker.tsx) owns what the columns hold. This module keeps
// what the person is doing (the focused column, each column's choice, the text
// typed, the caret) and posts all of it after every key or press, so a post
// that a later one replaces within a frame loses nothing. The hooks module
// answers with the columns as they now stand.

type TextKind = "filter" | "search" | "place" | "find" | "callsign" | "code" | "words" | "area" | "city"
// Where a number is typed rather than picking a row: a place, a callsign, a
// code, words ("2018 game 8"), an area or a city.
const TYPED: ReadonlySet<string> = new Set(["place", "callsign", "code", "words", "area", "city"])
// dim: listed though nothing of it shows at this look; its note says why
// count: how many scenes the row leaves, drawn after its label
type Item = { key: string; label: string; count?: number; note?: string; swatch?: string; current?: true; dim?: true }
type Column = { id: string; title: string; text?: TextKind; message?: string; items: Item[]; chosen?: string }
// summary: the filters in force, which head the top line, and the count they leave, at its right
type Summary = { filters: string; count: string }
// game: what g does now, while a sport is on show ("simulated", "follow SF")
type Model = { seq: number; focus: number; inField: boolean; columns: Column[]; text: Record<string, string>; notice?: string; isTerminal: boolean; summary?: Summary; game?: string }

type State = {
  seq: number
  // the props last taken in, to see new ones
  model: Model
  focus: number
  inField: boolean
  chosen: Record<string, string>
  text: Record<string, string>
  caret: number
  n: number
}
type Surface = ClientSurface<State>

const EMPTY: Model = { seq: 0, focus: 0, inField: false, columns: [], text: {}, isTerminal: true }

function modelOf(props: JsonValue): Model {
  if (props === null || typeof props !== "object" || Array.isArray(props)) return EMPTY
  const p = props as Partial<Model>
  return { ...EMPTY, ...p, columns: Array.isArray(p.columns) ? p.columns : [], text: typeof p.text === "object" && p.text !== null ? p.text : {} }
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))

// The view as this module has it: the model with the choices made here since.
function chosenOf(s: State, column: Column): Item | undefined {
  const key = s.chosen[column.id] ?? column.chosen
  return column.items.find(item => item.key === key) ?? column.items[0]
}

// extra: Enter, a press, opening or leaving Find, → on a Find row (jump), or g.
function post(surface: Surface, s: State, extra: { enter?: true; press?: { column: string; key: string }; find?: boolean; jump?: string; game?: true } = {}): void {
  const next: State = { ...s, seq: s.seq + 1, n: s.n + 1 }
  surface.setState(next)
  surface.post({ seq: next.seq, focus: next.focus, inField: next.inField, chosen: next.chosen, text: next.text, ...extra })
}

// The rows a column shows, around its choice.
function windowOf(column: Column, at: number, rows: number): { start: number; items: Item[] } {
  const start = Math.max(0, Math.min(at - Math.floor(rows / 2), column.items.length - rows))
  return { start, items: column.items.slice(start, start + rows) }
}

const rowsFor = (surface: Surface, model: Model): number => Math.max(3, (surface.rows > 0 ? surface.rows : 24) - 5 - (model.notice === undefined ? 0 : 1))

function onKey(surface: Surface, e: ClientKeyEvent): void {
  const s = surface.state
  if (s === undefined) return
  const columns = s.model.columns
  const column = columns[s.focus]
  if (column === undefined) return
  const key = e.key === "space" ? " " : e.key
  const text = s.text[column.id] ?? ""
  const items = column.items
  const at = Math.max(0, items.indexOf(chosenOf(s, column) as Item))
  const choose = (index: number) => {
    const item = items[clamp(index, 0, items.length - 1)]
    if (item !== undefined) post(surface, { ...s, inField: false, chosen: { ...s.chosen, [column.id]: item.key } })
  }

  if (s.inField && column.text !== undefined) {
    // Backspace on Find's empty field leaves Find.
    if (column.text === "find" && text === "" && (key === "backspace" || key === "left")) return post(surface, { ...s, inField: false }, { find: false })
    if (key === "left") return surface.setState({ ...s, caret: clamp(s.caret - 1, 0, text.length), n: s.n + 1 })
    if (key === "right") return surface.setState({ ...s, caret: clamp(s.caret + 1, 0, text.length), n: s.n + 1 })
    if (key === "home") return surface.setState({ ...s, caret: 0, n: s.n + 1 })
    if (key === "end") return surface.setState({ ...s, caret: text.length, n: s.n + 1 })
    if (key === "up" || key === "down") return post(surface, { ...s, inField: false })
    if (key === "return") return post(surface, s, { enter: true })
    if (key === "backspace" || key === "delete") {
      const cut = key === "backspace" ? s.caret - 1 : s.caret
      if (cut < 0 || cut >= text.length) return
      return post(surface, { ...s, text: { ...s.text, [column.id]: text.slice(0, cut) + text.slice(cut + 1) }, caret: key === "backspace" ? cut : s.caret })
    }
    if (key.length === 1 && !e.ctrl && !e.meta) {
      return post(surface, { ...s, text: { ...s.text, [column.id]: text.slice(0, s.caret) + key + text.slice(s.caret) }, caret: s.caret + 1 })
    }
    return
  }

  // Find: ← goes back to the columns, → to the row's place in them.
  if (column.text === "find" && (key === "left" || (key === "backspace" && text === ""))) return post(surface, { ...s, inField: false }, { find: false })
  if (column.text === "find" && key === "right") {
    const item = chosenOf(s, column)
    return item === undefined ? undefined : post(surface, { ...s, inField: false }, { jump: item.key })
  }
  // "/" outside a field opens Find, over the whole catalog; in a column with
  // a field of its own (a team's filter, Kalshi's search) it goes to that field.
  if (key === "/" && !e.ctrl && !e.meta) return column.text === undefined ? post(surface, { ...s, inField: true, caret: 0 }, { find: true }) : post(surface, { ...s, inField: true, caret: text.length })
  // g flips the sport on show between its simulated game and the real one.
  if (key === "g" && !e.ctrl && !e.meta && column.text === undefined && s.model.game !== undefined) return post(surface, s, { game: true })
  if (key === "left" || (key === "backspace" && text === "")) return s.focus > 0 ? post(surface, { ...s, focus: s.focus - 1, inField: false }) : undefined
  if (key === "right") return s.focus < columns.length - 1 ? post(surface, { ...s, focus: s.focus + 1, inField: false }) : undefined
  if (key === "up") return at === 0 && column.text !== undefined ? post(surface, { ...s, inField: true, caret: text.length }) : choose(at - 1)
  if (key === "down") return choose(at + 1)
  if (key === "pageup") return choose(at - 10)
  if (key === "pagedown") return choose(at + 10)
  if (key === "home") return choose(0)
  if (key === "end") return choose(items.length - 1)
  if (key === "return") return post(surface, s, { enter: true })
  if (key === "backspace") return post(surface, { ...s, text: { ...s.text, [column.id]: text.slice(0, -1) } })
  // A number picks the row it labels, as a press does; in a place, a callsign
  // or a code it is typed.
  if (/^[0-9]$/.test(key) && (column.text === undefined || !TYPED.has(column.text))) {
    const { start, items: shown } = windowOf(column, at, rowsFor(surface, s.model))
    const item = shown[(Number(key) + 9) % 10]
    if (item !== undefined) post(surface, { ...s, inField: false, chosen: { ...s.chosen, [column.id]: item.key } }, { press: { column: column.id, key: item.key } })
    void start
    return
  }
  // Typing goes to the column's field.
  if (key.length === 1 && !e.ctrl && !e.meta && column.text !== undefined) {
    return post(surface, { ...s, inField: true, text: { ...s.text, [column.id]: text + key }, caret: text.length + 1 })
  }
}

function clip(text: string, width: number): string {
  return text.length <= width ? text : `${text.slice(0, Math.max(1, width - 1))}…`
}

function draw(surface: Surface, s: State): RenderElement {
  const { Box, Button, Text } = surface.elements
  const model = s.model
  const columns = model.columns
  const room = surface.columns > 0 ? surface.columns : 100
  const rows = rowsFor(surface, model)
  const focus = clamp(s.focus, 0, Math.max(0, columns.length - 1))

  // Each column as wide as its words, within bounds; as many as fit, the
  // focused one always, then those to its right, then to its left.
  // A row is its number, its mark, the swatch, the label and " ›".
  const labelOf = (item: Item): string => (item.count === undefined ? item.label : `${item.label} ${item.count}`)
  const widths = columns.map(column => clamp(Math.max(column.title.length, ...column.items.map(item => labelOf(item).length + (item.swatch === undefined ? 0 : 2))) + 6, 12, column.text === "find" ? 60 : 36))
  let first = focus
  let last = focus
  let used = widths[focus] ?? 0
  for (let grew = true; grew; ) {
    grew = false
    if (last + 1 < columns.length && used + (widths[last + 1] ?? 0) + 1 <= room) {
      last++
      used += (widths[last] ?? 0) + 1
      grew = true
    }
    if (first > 0 && used + (widths[first - 1] ?? 0) + 1 <= room) {
      first--
      used += (widths[first] ?? 0) + 1
      grew = true
    }
  }

  // The top line: the filters in force where the first column's choice
  // would be, the choices after it, and on the right what they leave.
  const crumbs: RenderElement[] = []
  let said = 0
  const say = (children: string, style: { bold?: true; dimColor?: true }) => {
    said += children.length
    crumbs.push(Text({ ...style, children }))
  }
  if (first > 0) say("‹ ", { dimColor: true })
  columns.forEach((column, index) => {
    const label = index === 0 && model.summary !== undefined ? model.summary.filters : (chosenOf(s, column)?.label ?? column.title)
    say(`${index === 0 ? "" : " › "}${clip(label, index === 0 ? 40 : 28)}`, index === focus ? { bold: true } : { dimColor: true })
  })
  const count = model.summary?.count ?? ""
  if (count !== "" && said + 1 + count.length <= room) say(`${" ".repeat(room - said - count.length)}${count}`, { dimColor: true })

  const shown = columns.slice(first, last + 1).map((column, offset) => {
    const index = first + offset
    const isFocused = index === focus
    const width = widths[index] ?? 20
    const current = chosenOf(s, column)
    const at = current === undefined ? 0 : column.items.indexOf(current)
    const { start, items } = windowOf(column, at, rows)
    const lines: RenderElement[] = [Text({ ...(isFocused ? { bold: true } : { dimColor: true }), children: clip(column.title, width - 1) })]
    if (column.text !== undefined) {
      const text = s.text[column.id] ?? ""
      const isEditing = isFocused && s.inField
      const placeholder =
        column.text === "filter" ? "type to filter"
        : column.text === "search" ? "type to search"
        : column.text === "find" ? "type words to find"
        : column.text === "callsign" ? "type a callsign"
        : column.text === "code" ? "type an airport code"
        : column.text === "words" ? "type words to narrow"
        : column.text === "area" ? "an airport, city or country"
        : column.text === "city" ? "type a city"
        : "latitude longitude"
      lines.push(
        text === "" && !isEditing
          ? Text({ dimColor: true, children: clip(`⌕ ${placeholder}`, width - 1) })
          : Text({ ...(isEditing ? { inverse: true } : {}), children: clip(`⌕ ${isEditing ? `${text.slice(0, s.caret)}▏${text.slice(s.caret)}` : text}`, width - 1) }),
      )
    }
    if (column.message !== undefined) lines.push(Text({ dimColor: true, children: clip(column.message, width - 1) }))
    if (start > 0) lines.push(Text({ dimColor: true, children: `  ↑ ${start} more` }))
    items.forEach((item, row) => {
      const isChosen = item === current
      const number = isFocused && row < 10 ? `${(row + 1) % 10}` : " "
      const words = clip(labelOf(item), width - 4 - (item.swatch === undefined ? 0 : 2) - (isChosen && index < columns.length - 1 ? 2 : 0))
      lines.push(
        Button({
          key: item.key,
          onPress: () => {
            const state = surface.state
            if (state !== undefined) post(surface, { ...state, focus: index, inField: false, chosen: { ...state.chosen, [column.id]: item.key } }, { press: { column: column.id, key: item.key } })
          },
          children: [
            Text({ dimColor: true, children: number }),
            Text({
              ...(isChosen && isFocused && !s.inField ? { inverse: true } : {}),
              ...(isChosen ? { bold: true } : {}),
              ...(item.dim === true && !(isChosen && isFocused) ? { dimColor: true } : {}),
              children: [item.current === true ? "●" : " ", ...(item.swatch === undefined ? [] : [Text({ color: item.swatch, children: "■ " })]), words, isChosen && index < columns.length - 1 ? " ›" : ""],
            }),
          ],
        }),
      )
    })
    if (start + items.length < column.items.length) lines.push(Text({ dimColor: true, children: `  ↓ ${column.items.length - start - items.length} more` }))
    if (isFocused && current?.note !== undefined) lines.push(Text({ dimColor: true, children: clip(current.note, width - 1) }))
    return Box({ key: `column-${column.id}`, flexDirection: "column", width, marginRight: 1, children: lines })
  })

  return Box({
    flexDirection: "column",
    children: [
      Text({ children: crumbs }),
      ...(model.notice === undefined ? [] : [Text({ color: "warning", children: model.notice })]),
      Box({ flexDirection: "row", children: shown }),
      Text({ dimColor: true, children: model.columns[0]?.text === "find" ? (s.inField ? "type words  ↓ the matches  Enter apply  ← back to the columns" : "↑↓ choose  Enter apply  → its place  ← back to the columns") : s.inField ? "←→ move in the text  ↑↓ leave it  Enter search or apply" : `←→ columns  ↑↓ choose  ${columns[focus]?.id.startsWith("game-") === true ? "Enter switches" : "Enter apply"}  / find  1-9 pick${model.game === undefined ? "" : `  g ${model.game}`}` }),
    ],
  })
}

const Picker: ClientModule<JsonValue, State> = (props, surface) => {
  const model = modelOf(props)
  let s = surface.state
  if (s === undefined) {
    s = { seq: model.seq, model, focus: model.focus, inField: model.inField, chosen: {}, text: { ...model.text }, caret: (model.text[model.columns[model.focus]?.id ?? ""] ?? "").length, n: 0 }
    surface.onKey(e => onKey(surface, e))
    surface.setState(s)
  } else if (s.model !== model && JSON.stringify(s.model) !== JSON.stringify(model)) {
    // New columns from the hooks module. Once it has taken in everything posted
    // here, its view is the view; until then, the choices made here stay.
    const isCaughtUp = model.seq >= s.seq
    const next: State = isCaughtUp
      ? { ...s, model, focus: model.focus, inField: model.inField, chosen: {}, text: { ...model.text }, caret: Math.min(s.caret, (model.text[model.columns[model.focus]?.id ?? ""] ?? "").length), n: s.n + 1 }
      : { ...s, model, n: s.n + 1 }
    s = next
    surface.setState(s)
  }
  return draw(surface, s)
}

export default Picker
