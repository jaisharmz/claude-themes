import type { ClientModule, JsonValue, RenderElement } from "claude-code"

// /play swatch: one pattern drawn five ways, to see on the real desktop which
// way of drawing a game's cells comes out clean (no seams between rows, square
// squares, no stray glyphs). A diagnostic, not a game; nothing here moves.
//
//   A  Text rows, spans with a background, "▀" half blocks (how games draw now)
//   B  Text rows, spaces with a background only (one colour per cell)
//   C  Box rows, a Box with a background per run (one colour per cell)
//   D  Box rows, a Box background with a "▀" in a Text on it (two per cell)
//   E  Text rows, "█" full blocks in the colour (one colour per cell)

const W = 16
const H = 6
const DARK = "#1f6b3a"
const LIGHT = "#3fa35f"
const LINE = "#f2f2f2"
const BALL = "#e8a33c"

// The pattern, two pixels per cell row: a checker of grass, a white line
// across, and a round ball near the middle.
function pixel(x: number, y: number): string {
  if (y === 5) return LINE
  const dx = x - 8
  const dy = (y - 7) / 1
  if (dx * dx + dy * dy <= 4) return BALL
  return (Math.floor(x / 2) + Math.floor(y / 2)) % 2 === 0 ? DARK : LIGHT
}
const upper = (x: number, row: number) => pixel(x, row * 2)
const lower = (x: number, row: number) => pixel(x, row * 2 + 1)

const Swatch: ClientModule<JsonValue, undefined> = (_props, surface) => {
  const { Box, Text } = surface.elements
  const title = (label: string) => Text({ bold: true, children: label })
  const block = (label: string, rows: RenderElement[]) => Box({ flexDirection: "column", marginRight: 2, children: [title(label), ...rows] })

  const rowsOf = (make: (row: number) => RenderElement) => Array.from({ length: H }, (_, row) => make(row))
  const a = rowsOf(row => Text({ children: Array.from({ length: W }, (_, x) => Text({ color: upper(x, row), backgroundColor: lower(x, row), children: "▀" })) }))
  const b = rowsOf(row => Text({ children: Array.from({ length: W }, (_, x) => Text({ backgroundColor: upper(x, row), children: " " })) }))
  const c = rowsOf(row => Box({ flexDirection: "row", height: 1, children: Array.from({ length: W }, (_, x) => Box({ width: 1, height: 1, backgroundColor: upper(x, row) })) }))
  const d = rowsOf(row => Box({ flexDirection: "row", height: 1, children: Array.from({ length: W }, (_, x) => Box({ width: 1, height: 1, backgroundColor: lower(x, row), children: Text({ color: upper(x, row), children: "▀" }) })) }))
  const e = rowsOf(row => Text({ children: Array.from({ length: W }, (_, x) => Text({ color: upper(x, row), children: "█" })) }))

  return Box({
    flexDirection: "column",
    children: [
      Text({ children: "Swatch: the same pattern drawn five ways. Which is clean?" }),
      Box({ flexDirection: "row", marginTop: 1, children: [block("A", a), block("B", b), block("C", c)] }),
      Box({ flexDirection: "row", marginTop: 1, children: [block("D", d), block("E", e)] }),
    ],
  })
}

export default Swatch
