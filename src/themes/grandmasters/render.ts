import { round } from "./model"
import { ARMS, layer, UNIT, type Pose } from "./geometry"
import { idOf } from "./pieces"
import { HEIGHT, type Kind, type Shape, type Side, type Stay, type Timeline } from "./timeline"

// The timeline written out as elements and CSS keyframes. Every moment is
// snapped to a grid of hundredths of a percent of the loop, so things that
// change together change on the same frame.

// `duration` is the loop's length and its delay for an animation shorthand:
// every animation of a game waits on the scene's --at, so the runtime can
// start a drawing part way into its game (hooks/grandmasters.ts) by setting
// it negative, as the sports scenes do.
export type Clock = { length: number; duration: string; at: (t: number) => string; snap: (t: number) => number }

export function clock(length: number): Clock {
  const snap = (t: number) => Math.round((t / length) * 10000)
  return { length, duration: `${round(length)}s var(--at)`, snap, at: t => String(snap(t) / 100) }
}

// Short names for keyframes, one counter per prefix.
export function namer(): (prefix: string) => string {
  const counts = new Map<string, number>()
  return prefix => {
    const n = counts.get(prefix) ?? 0
    counts.set(prefix, n + 1)
    return prefix + n.toString(36)
  }
}

// Keyframes from [time, declarations], merged where two fall on one frame
// (the later wins). A stepped track also drops a frame that changes nothing;
// a smooth one keeps it, since it marks where a hold ends.
export function frames(name: string, list: readonly (readonly [number, string])[], c: Clock, stepped = true): string {
  const by = new Map<number, string>()
  for (const [t, body] of list) by.set(c.snap(t), body)
  const sorted = [...by.entries()].sort((a, b) => a[0] - b[0])
  const kept = sorted.filter(([, body], i) => !stepped || i === 0 || body !== sorted[i - 1]?.[1])
  return `@keyframes ${name}{${kept.map(([k, body]) => `${k / 100}%{${body}}`).join("")}}`
}

const HIDDEN = "4e3px"
const px = (x: number) => `${round(UNIT * x)}px`

// ---------- Standing pieces ----------

// The stays of one shape on one layer, shared out among as few elements as
// can hold them: an element takes the next stay once its last has ended.
function share(stays: readonly Stay[], c: Clock): Stay[][] {
  const sorted = [...stays].filter(s => c.snap(s.b) > c.snap(s.a)).sort((a, b) => a.a - b.a)
  const elements: Stay[][] = []
  for (const stay of sorted) {
    const free = elements.find(list => c.snap(list[list.length - 1]?.b ?? 0) <= c.snap(stay.a))
    if (free) free.push(stay)
    else elements.push([stay])
  }
  return elements
}

export function standing(tl: Timeline, c: Clock, name: (p: string) => string): { svg: string; css: string } {
  const layers = new Map<number, Stay[]>()
  for (const s of tl.stays) {
    const list = layers.get(s.z) ?? []
    list.push(s)
    layers.set(s.z, list)
  }
  let svg = ""
  // Off the board unless an element's own style or keyframes place it.
  let css = `.st use{translate:${HIDDEN};animation:${c.duration} step-end infinite}`
  for (const z of [...layers.keys()].sort((a, b) => b - a)) {
    const l = layer(z)
    const byShape = new Map<Shape, Stay[]>()
    for (const s of layers.get(z) ?? []) {
      const list = byShape.get(s.shape) ?? []
      list.push(s)
      byShape.set(s.shape, list)
    }
    let inner = ""
    for (const [shape, list] of byShape) {
      for (const element of share(list, c)) {
        const id = name("a")
        const changes: [number, string][] = []
        element.forEach((s, i) => {
          if (c.snap(s.a) > 0) changes.push([s.a, `translate:${px(s.x)}`])
          const next = element[i + 1]
          if (!(next && c.snap(next.a) === c.snap(s.b)) && c.snap(s.b) < 10000) changes.push([s.b, `translate:${HIDDEN}`])
        })
        // Where this element stands at a moment, or off the board.
        const state = (t: number) => {
          const k = c.snap(t)
          const stay = element.find(s => c.snap(s.a) <= k && k < c.snap(s.b))
          return stay ? px(stay.x) : HIDDEN
        }
        // The plain style is the reduced-motion still; the keyframes name the
        // loop's opening frame whenever it differs.
        const base = state(tl.still)
        if (state(0) !== base) changes.unshift([0, `translate:${state(0)}`])
        css += frames(id, changes, c)
        inner += `<use href="#S${idOf(shape)}" style="${base === HIDDEN ? "" : `translate:${base};`}animation-name:${id}"/>`
      }
    }
    svg += `<g class="k${Math.floor(z)}" transform="translate(${round(l.x)} ${round(l.y)}) scale(${Math.round(l.scale * 1000) / 1000})">${inner}</g>`
  }
  return { svg: `<g class="st">${svg}</g>`, css }
}

// ---------- Taken pieces gliding off ----------

export function gliding(tl: Timeline, c: Clock, name: (p: string) => string): { svg: string; css: string } {
  const step = c.length / 10000
  const byShape = new Map<Shape, Timeline["glides"]>()
  for (const g of tl.glides) {
    const list = byShape.get(g.shape) ?? []
    list.push(g)
    byShape.set(g.shape, list)
  }
  let svg = ""
  let css = `.gl{opacity:0;animation:${c.duration} linear infinite}`
  const at = (p: readonly [number, number, number]) => `translate:${round(p[0])}px ${round(p[1])}px;scale:${Math.round(p[2] * 1000) / 1000}`
  for (const [shape, list] of byShape) {
    const sorted = [...list].sort((a, b) => a.a - b.a)
    const elements: (typeof sorted)[] = []
    for (const g of sorted) {
      const free = elements.find(e => (e[e.length - 1]?.b ?? 0) + 3 * step < g.a)
      if (free) free.push(g)
      else elements.push([g])
    }
    for (const element of elements) {
      const id = name("g")
      const list: [number, string][] = []
      for (const g of element) {
        list.push([g.a - step, `${at(g.from)};opacity:0`], [g.a, `${at(g.from)};opacity:1`], [(g.a + g.b) / 2, at(g.mid)], [g.b, `${at(g.to)};opacity:1`], [g.b + step, "opacity:0"])
      }
      css += frames(id, list, c, false)
      svg += `<use href="#B${idOf(shape)}" class="gl" style="animation-name:${id}"/>`
    }
  }
  return { svg, css }
}

// ---------- The arms ----------

// The lean of one player's body and the three turning groups of the arm,
// and the held piece's scale, as CSS. Class names are the side's letter and
// the joint: l (lean), u (upper arm), f (forearm), h (hand), p (the held
// piece's scale).
export function joints(side: Side, tl: Timeline, c: Clock): string {
  const s = side === "near" ? "N" : "F"
  const keys = tl.keys[side]
  const rest = tl.rest[side]
  const lean = ARMS[side].lean
  // Tenths of a degree at the shoulder and elbow keep the fingertips within a
  // fraction of a unit; the hand only turns the held piece, so whole degrees.
  const value = (pose: Pose, joint: keyof Pose) => round(joint === "hand" ? Math.round(pose[joint]) : Math.round(pose[joint] * 10) / 10)
  const body = (pose: Pose, joint: keyof Pose) =>
    joint === "lean" ? `translate:${round(Math.round(lean[0] * pose.lean))}px ${round(Math.round(lean[1] * pose.lean))}px` : `rotate:${value(pose, joint)}deg`
  let css = ""
  for (const joint of ["lean", "upper", "fore", "hand"] as const) {
    const cls = `${s}${joint.charAt(0)}`
    const list: [number, string][] = []
    keys.forEach((k, i) => {
      const before = keys[i - 1]
      const after = keys[i + 1]
      const v = body(k.pose, joint)
      if (before && after && body(before.pose, joint) === v && body(after.pose, joint) === v) return
      list.push([k.t, v])
    })
    css += `.${cls}{${body(rest, joint)};animation:${cls} ${c.duration} ease-in-out infinite}` + frames(cls, list, c, false)
  }
  // The held piece grows or shrinks with the depth it is carried through.
  const carries = tl.carries[side]
  const scales: [number, string][] = []
  for (const k of carries) scales.push([k.a, `scale:${Math.round(k.s0 * 1000) / 1000}`], [k.b, `scale:${Math.round(k.s1 * 1000) / 1000}`])
  css += `.${s}p{scale:${Math.round((carries[0]?.s0 ?? 1) * 1000) / 1000};animation:${s}p ${c.duration} linear infinite}` + frames(`${s}p`, scales, c, false)
  return css
}

// The pieces a hand can hold, each shown only while it is held.
export function held(side: Side, tl: Timeline, c: Clock, name: (p: string) => string): { svg: string; css: string } {
  const byShape = new Map<Shape, [number, number][]>()
  for (const k of tl.carries[side]) {
    const list = byShape.get(k.shape) ?? []
    list.push([k.a, k.b])
    byShape.set(k.shape, list)
  }
  let svg = ""
  let css = `.hp{opacity:0;animation:${c.duration} step-end infinite}`
  for (const [shape, list] of byShape) {
    const id = name("h")
    const changes: [number, string][] = []
    for (const [a, b] of list) changes.push([a, "opacity:1"], [b, "opacity:0"])
    css += frames(id, changes, c)
    svg += `<use href="#B${idOf(shape)}" y="${HEIGHT[shape.charAt(1) as Kind]}" class="hp" style="animation-name:${id}"/>`
  }
  return { svg, css }
}

// After each game the board is cleared and set up again: the last position
// lifts away, then the pieces come down rank by rank, each player's home
// ranks first. The loop opens on a set board, so the last clearing sets the
// first game out again and the end meets the start.
const ORDER = [0, 7, 1, 6, 2, 5, 3, 4]
export function resets(tl: Timeline, c: Clock, clear: number): string {
  const step = c.length / 10000
  const away = "opacity:0;translate:0 -26px"
  const here = "opacity:1;translate:0 0"
  const fd: [number, string][] = [[0, "opacity:1"]]
  for (const t of tl.switches) fd.push([t - clear, "opacity:1;translate:0 0"], [t - step, "opacity:0;translate:0 -18px"], [t, "opacity:0;translate:0 0"], [t + step, "opacity:1"])
  let css = `.fd{animation:fd ${c.duration} linear infinite}` + frames("fd", fd, c, false)
  ORDER.forEach((rank, order) => {
    const list: [number, string][] = [[0, here]]
    for (const s of tl.switches) {
      const land = s + 0.5 + order * 0.32
      list.push([s - step, here], [s, away], [land - 0.45, away], [land, here])
    }
    css += `.k${rank}{animation:k${rank} ${c.duration} ease-out infinite}` + frames(`k${rank}`, list, c, false)
  })
  return css
}

