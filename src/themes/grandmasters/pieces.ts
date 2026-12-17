import { PITCH } from "./geometry"
import type { Kind, Shape } from "./timeline"

// Staunton pieces as turned shapes seen from the camera's height: each part
// of a piece is a half profile spun round its axis, drawn as its silhouette
// with an elliptical foot and, where it is flat, an elliptical top face. The
// parts stack from the base up, so each one covers the far half of the face
// below it, as it would. Units are the layers' (a square is 40), the base at
// the origin, the piece standing up into negative y.

const SQUASH = Math.sin(PITCH)

// One decimal is plenty at these sizes.
const round = (value: number) => String(Math.round(value * 10) / 10)

type Part = { profile: readonly (readonly [number, number])[]; top?: boolean }

// A closed silhouette of one turned part: up the right side through the
// profile, over the top (an elliptical arc where it is flat), down the left,
// and round the near half of the foot.
function lathe(part: Part): string {
  const pts = part.profile
  const first = pts[0] ?? [0, 0]
  const last = pts[pts.length - 1] ?? [0, 0]
  const side = (list: readonly (readonly [number, number])[], sign: number) => {
    let d = ""
    for (let i = 1; i < list.length; i++) {
      const p0 = list[i - 2] ?? list[i - 1] ?? [0, 0]
      const p1 = list[i - 1] ?? [0, 0]
      const p2 = list[i] ?? [0, 0]
      const p3 = list[i + 1] ?? p2
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
      d += `C${round(sign * (c1[0] ?? 0))} ${round(c1[1] ?? 0)} ${round(sign * (c2[0] ?? 0))} ${round(c2[1] ?? 0)} ${round(sign * p2[0])} ${round(p2[1])}`
    }
    return d
  }
  const reversed = [...pts].reverse()
  let d = `M${round(first[0])} ${round(first[1])}` + side(pts, 1)
  if (last[0] > 0.01) d += `A${round(last[0])} ${round(last[0] * SQUASH)} 0 0 0 ${round(-last[0])} ${round(last[1])}`
  d += side(reversed, -1)
  d += `A${round(first[0])} ${round(first[0] * SQUASH)} 0 0 0 ${round(first[0])} ${round(first[1])}Z`
  return d
}

function face(r: number, y: number): string {
  return `M${round(-r)} ${round(y)}a${round(r)} ${round(r * SQUASH)} 0 1 0 ${round(2 * r)} 0a${round(r)} ${round(r * SQUASH)} 0 1 0 ${round(-2 * r)} 0Z`
}

const BASE = (r: number): Part => ({ profile: [[r, 0], [r, -2.6], [r - 1.2, -5], [r - 2.6, -6.2]], top: true })

const PARTS: Record<Kind, Part[]> = {
  P: [BASE(14.5), { profile: [[8.6, -6.2], [6, -11], [4.8, -16.5], [5.6, -20]] }, { profile: [[9, -20], [9.2, -21.4], [8.6, -22.8]], top: true }],
  R: [BASE(15), { profile: [[11, -6.2], [9.6, -13], [9, -22], [10, -28], [12.4, -30.6]] }, { profile: [[12.6, -30.6], [12.8, -36], [12.8, -41]], top: true }],
  N: [BASE(15), { profile: [[11.6, -6.2], [11.8, -8], [11.2, -9.6]], top: true }],
  B: [BASE(14.5), { profile: [[9, -6.2], [6, -14], [4.8, -22], [5.6, -26]] }, { profile: [[9.6, -26], [9.8, -27.4], [9.2, -28.8]], top: true }, { profile: [[5.8, -28.8], [8.4, -33], [9, -38], [7.4, -43], [4, -46.6], [0, -48.2]] }],
  Q: [BASE(15.5), { profile: [[10.6, -6.2], [7.2, -16], [5.6, -29], [6.2, -38]] }, { profile: [[10, -38], [10.2, -39.5], [9.6, -41]], top: true }, { profile: [[6.8, -41], [8.6, -46], [10.8, -52]], top: true }],
  K: [BASE(16), { profile: [[11.2, -6.2], [7.6, -17], [6, -32], [6.6, -41]] }, { profile: [[10.6, -41], [10.8, -42.6], [10.2, -44]], top: true }, { profile: [[7.4, -44], [9.6, -50], [11, -55]], top: true }, { profile: [[9.6, -55], [8, -58], [4, -60], [0, -60.6]] }],
}

// The details that are not turned: the pawn's ball, the knight's head, the
// bishop's ball and slit, the queen's coronet and ball, the king's cross, the
// rook's battlements.
type Extra = { body: string; dark?: string; light?: string }
function extras(kind: Kind): Extra {
  switch (kind) {
    case "P":
      return { body: "M0 -37.2a8.3 8.3 0 1 0 0.01 0Z", light: "M-3.4 -32.6a3 2.4 -30 1 0 0.01 0Z" }
    case "R": {
      // Four merlons along the near rim, the notches between them dark.
      let notches = ""
      for (const x of [-7, 0, 7]) notches += `M${x - 1.6} -41.2v4.6h3.2v-4.6Z`
      return { body: "", dark: `${face(9.2, -41)}${notches}` }
    }
    case "N":
      return {
        body: "M-11 -9.4C-13.6 -19 -12.4 -31 -5.6 -40L-5.2 -47.6L-1 -43.4C1 -44.6 3.4 -44.2 5.4 -42.4C10 -39 14 -35 17.4 -30.4C18.6 -28.4 17.4 -25.6 14.4 -25.8C11 -26.2 7.6 -25.8 4.4 -24.2C6 -19.6 9.6 -15 11.2 -9.4Z",
        dark: "M4.6 -37.4a1.5 1.3 0 1 0 0.01 0ZM14.2 -28.6a1 .9 0 1 0 0.01 0Z",
        light: "M-6.8 -38C-9.6 -31 -10.2 -22 -8.4 -13.4L-6.4 -13.6C-7.8 -22 -7.2 -30.6 -4.8 -37.2Z",
      }
    case "B":
      return { body: "M0 -53.2a2.9 2.9 0 1 0 0.01 0Z", dark: "M2.2 -43.6L6.6 -36.4L5.2 -35.6L1 -42.8Z" }
    case "Q": {
      // The coronet: points round the rim, then the ball.
      let crown = "M-11.2 -52"
      const points = 7
      for (let i = 0; i <= points; i++) {
        const a = Math.PI * (i / points)
        const x = -Math.cos(a) * 11.2
        const y = -52 + Math.sin(a) * 11.2 * SQUASH * 0.7
        crown += `L${round(x)} ${round(y - 4.2)}`
        if (i < points) {
          const b = Math.PI * ((i + 0.5) / points)
          crown += `L${round(-Math.cos(b) * 10)} ${round(-52 + Math.sin(b) * 10 * SQUASH * 0.7)}`
        }
      }
      crown += "L11.2 -52Z"
      return { body: `${crown}M0 -61.4a4.2 4.2 0 1 0 0.01 0Z` }
    }
    case "K":
      return { body: "M-1.7 -69.4h3.4v3.6h3.4v3.2h-3.4v2.4h-3.4v-2.4h-3.4v-3.2h3.4Z" }
  }
}

// A style's look for the pieces: the fill of each side's body (usually a
// gradient across it), its top faces, its shadow and its marks.
export type PieceLook = {
  white: { body: string; face: string; dark: string; light: string }
  black: { body: string; face: string; dark: string; light: string }
  // Drawn under each standing piece: the shadow it casts on the board.
  shadow: string
  // An outline round each piece, or "" for none.
  edge: string
}

// The shapes as defs. Each kind is drawn once, its parts painted through CSS
// variables (--b body, --f top faces, --d dark marks, --l light marks), so
// one drawing serves both colors: B<id> is a held piece, which casts no
// shadow while it is in the air, S<id> a standing one with its shadow.
export function pieceDefs(shapes: readonly Shape[], look: PieceLook): string {
  const kinds = new Set(shapes.map(shape => shape.charAt(1) as Kind))
  let out = ""
  for (const kind of kinds) {
    const extra = extras(kind)
    let body = ""
    for (const part of PARTS[kind]) {
      body += `<path d="${lathe(part)}" class="qb"/>`
      const last = part.profile[part.profile.length - 1]
      if (part.top && last) body += `<path d="${face(last[0] * 0.98, last[1])}" class="qf"/>`
    }
    if (extra.body) body += `<path d="${extra.body}" class="qb"/>`
    if (extra.dark) body += `<path d="${extra.dark}" class="qd"/>`
    if (extra.light) body += `<path d="${extra.light}" class="ql"/>`
    out += `<g id="G${kind}">${body}</g>`
  }
  for (const shape of shapes) {
    const color = shape.charAt(0)
    const kind = shape.charAt(1)
    const flip = shape.endsWith("<") ? ` transform="scale(-1 1)"` : ""
    const id = idOf(shape)
    out += `<g id="B${id}" class="c${color}"><use href="#G${kind}"${flip}/></g><g id="S${id}">${look.shadow}<use href="#B${id}"/></g>`
  }
  return out
}

// The paint for both colors, as CSS: the parts read the variables each color
// sets on its group.
export function pieceStyle(look: PieceLook): string {
  const vars = (c: PieceLook["white"]) => `--b:${c.body};--f:${c.face};--d:${c.dark};--l:${c.light}`
  return `.cw{${vars(look.white)}}.cb{${vars(look.black)}}.qb{fill:var(--b)${look.edge}}.qf{fill:var(--f)}.qd{fill:var(--d)}.ql{fill:var(--l)}`
}

// A shape's id in defs: "wN>" cannot be one.
export function idOf(shape: Shape): string {
  return shape.replace(">", "r").replace("<", "l")
}
