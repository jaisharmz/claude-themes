// Shared drawing helpers for the scenes simulated at build time (automata.ts,
// arcade.ts). Everything here runs once, in src/build.mjs.

export type Cell = readonly [number, number]

export function round(value: number): string {
  return value.toFixed(2).replace(/\.?0+$/, "") || "0"
}

// Cells as one path of dots: zero-length strokes with square ends, a few
// characters each.
export function dots(cells: readonly Cell[]): string {
  return cells.map(([x, y]) => `M${x} ${y}h0`).join("")
}

// A band behind the chat column, solid across all of it (the app's text runs
// from about a quarter to four fifths of the width), so text reads over a busy
// scene. Drawn last.
export function band(color: string, strength: number): string {
  return (
    `<defs><linearGradient id="band" x1="0" y1="0" x2="1" y2="0">` +
    `<stop offset="0" stop-color="${color}" stop-opacity="0"/><stop offset="0.15" stop-color="${color}" stop-opacity="${strength}"/>` +
    `<stop offset="0.85" stop-color="${color}" stop-opacity="${strength}"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>` +
    `<rect x="6%" y="0" width="88%" height="100%" fill="url(#band)"/>`
  )
}

export function gridPattern(size: number, color: string): string {
  return `<defs><pattern id="grid" width="${size}" height="${size}" patternUnits="userSpaceOnUse"><path d="M${size} 0H0V${size}" fill="none" stroke="${color}" stroke-width="1"/></pattern></defs>`
}

export function svg(style: string, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice"><style>${style}</style>${body}</svg>`
}

// A track for one moving thing: positions sampled through one loop of `length`
// seconds, as CSS keyframes. Samples where it stands still are dropped, since
// the animation runs straight between the ones kept.
export function track(name: string, samples: readonly (readonly [number, number, number])[], length: number, unit = 1): string {
  const kept = samples.filter((sample, i) => {
    const before = samples[i - 1]
    const after = samples[i + 1]
    if (!before || !after) return true
    const still = (a: readonly number[], b: readonly number[]) => a[1] === b[1] && a[2] === b[2]
    return !(still(before, sample) && still(sample, after))
  })
  const frames = kept.map(([t, x, y]) => `${round((t / length) * 100)}%{transform:translate(${round(x * unit)}px,${round(y * unit)}px)}`)
  return `@keyframes ${name}{${frames.join("")}}`
}

// Fewer samples for a track: drops every sample that running straight between
// its kept neighbours would put within `tolerance` of where it was (Ramer,
// Douglas and Peucker, with time as the axis). A long simulation sampled
// finely keeps only the corners and curves, so its keyframes stay few.
export function thin(samples: readonly (readonly [number, number, number])[], tolerance = 0.75): (readonly [number, number, number])[] {
  if (samples.length <= 2) return [...samples]
  const keep = new Array<boolean>(samples.length).fill(false)
  keep[0] = true
  keep[samples.length - 1] = true
  const stack: [number, number][] = [[0, samples.length - 1]]
  while (stack.length > 0) {
    const [first, last] = stack.pop() ?? [0, 0]
    const a = samples[first]
    const b = samples[last]
    if (!a || !b) continue
    let worst = -1
    let worstAt = -1
    for (let i = first + 1; i < last; i++) {
      const s = samples[i]
      if (!s) continue
      const share = b[0] === a[0] ? 0 : (s[0] - a[0]) / (b[0] - a[0])
      const off = Math.max(Math.abs(a[1] + (b[1] - a[1]) * share - s[1]), Math.abs(a[2] + (b[2] - a[2]) * share - s[2]))
      if (off > worst) {
        worst = off
        worstAt = i
      }
    }
    if (worst > tolerance) {
      keep[worstAt] = true
      stack.push([first, worstAt], [worstAt, last])
    }
  }
  return samples.filter((_, i) => keep[i])
}
