// The seed helper every game module carries a copy of (hooks/play/*.ts, where
// a surface module imports nothing), for the hooks module's own picks: a new
// showing of a scene (hooks/showings.ts) and /themes random.
//
// A seed for a game nobody asked to repeat: the system's random bytes, the
// clock, Math.random and a count, mixed, so a runtime whose Math.random
// repeats still deals a new game. tests/play-seeds.test.ts checks that every
// copy matches this one.
let freshCount = 0
export function freshSeed(): number {
  const bytes = new Uint32Array(1)
  try {
    crypto.getRandomValues(bytes)
  } catch {
    // no system randomness here: the clock, Math.random and the count still differ
  }
  freshCount = (freshCount + 1) | 0
  let mixed = (bytes[0] ?? 0) ^ Math.imul(Date.now() | 0, 0x9e3779b1) ^ ((Math.random() * 2 ** 32) | 0) ^ Math.imul(freshCount, 0x85ebca6b)
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x85ebca6b)
  mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35)
  return ((mixed ^ (mixed >>> 16)) >>> 0) % 2 ** 31
}
