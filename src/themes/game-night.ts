import { forgetOpponents, freshShoe, hiLo, shoeSize, tableMinimum, applyTeen, dealTeen, handOf, potOf, legalTeen, newTeen, nextTeenRound, teenBot, applyBet, applyShow, dealHoldem, holdemBot, legalBet, newTable, nextHand, placesAfter, potTotal, seatsFromButton, toCall, bettors, blackjackBot, blackjackBotBet, decide, newBlackjack, placeBet, canFinish, canMove, cardsAt, canDraw, describeThree, drawStock, evaluate, evaluateThree, faceOf, handTotal, hiLoTag, leaderOf, liveHand, makeRng, MINIMUM_BET, moveCards, newDeal, ordinal, standingsText, SUITS, describe, totalText } from "../../hooks/play/cards"
import type { BjAction, BjHand, Blackjack, Holdem, HoldemMove, Klondike, Rng, Teen, TeenMove } from "../../hooks/play/cards"
import { thin } from "./kit"
import type { Scene, Theme } from "./types"

// Game Night: four card tables, each in a tall panel in a gutter beside the
// chat, played by the same rules as the games their Play buttons open
// (hooks/play/cards.ts). The cards are real: the hands' names, the
// showdown's winner, the blackjack totals, the dealer's draws, the Hi-Lo count
// and the solitaire deal that comes out are all worked out by those rules.
//
// At the poker, blackjack and Teen Patti tables one seat is you: your cards
// land face up (in Teen Patti, once you see them) with their name or total
// under them. Every seat shows its chips, the leader's crown and what it has
// won or lost; each bet carries its amount and the pot is counted.
//
// Each of those three is a real table played on across showings (Dec 15: the
// person asked to play normally until one player is left, and to see normal
// hands, not open ones). Every hand is normal, each seat played by Play's own
// bot (yours too: the backdrop plays itself), the blinds, boot or minimum on
// Play's schedule. Only your cards are face up; a showdown turns over just the
// hands still in at the river or the show. A showing plays the whole hands
// that fit its loop and ends at the end of one, every stack showing; the next
// deals from where it stopped (hooks/showings.ts keeps the table, in the store
// too), and only when one player holds every chip does a showing end on the
// standings, with confetti if you won, and the next start "New game".
// Nothing steers who wins.
//
// Solitaire: the end of a won Klondike game. Every card is face up, so
// the rest go home one by one, then the cards cascade off the foundations in
// bouncing arcs, and the layout is dealt back.
//
// Each panel is a nested svg with percentage x and width, so it stays in its
// gutter at any window shape, and its own viewBox fitted with "meet". At the
// poker, blackjack and Teen Patti tables the left gutter shows the cards
// through a window on the felt, zoomed so they are about half again the size
// the whole table drew them (Dec 15: the games were too small), and the right
// gutter the result banners and the standings, and the nameplates in a column
// half again as large as at the table. The colours of the room, rail and
// baize switch with the window's look; the cards are the same in both.
// Without motion each rests at its best moment.
//
// Each loop deals new cards: the scene's own file is a new table's first
// showing from OWN_SEED, and hooks/showings.ts asks for a new seed at each
// loop, starting the drawing at the moment its deal is at (--at).

const STILL = "@media (prefers-reduced-motion: reduce){*{animation:none!important}}"
const VIEW = { width: 300, height: 760 }

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

function num(value: number, digits = 1): string {
  const scale = 10 ** digits
  const rounded = Math.round(value * scale) / scale
  return String(rounded === 0 ? 0 : rounded).replace(/^(-?)0\./, "$1.")
}

// ---------- Keyframes ----------

type Key = readonly [number, string]

// Keys at times in seconds, as percentages of the loop, kept inside 0 to 100
// (keyframes past 100% are dropped by the browser) and in time order.
function keyframes(name: string, keys: readonly Key[], loop: number): string {
  const sorted = keys
    .map(([time, css]) => [clamp(time, 0, loop), css] as const)
    .sort((a, b) => a[0] - b[0])
  const first = sorted[0]
  const last = sorted[sorted.length - 1]
  if (first && first[0] > 0) sorted.unshift([0, first[1]])
  if (last && last[0] < loop) sorted.push([loop, last[1]])
  const frames = new Map<string, string>()
  for (const [time, css] of sorted) frames.set(num((time / loop) * 100, 2), css)
  return `@keyframes ${name}{${[...frames].map(([at, css]) => `${at}%{${css}}`).join("")}}`
}

// A path through waypoints: [time, x, y], holding between them.
type Way = readonly [number, number, number]
const moveKeys = (ways: readonly Way[]): Key[] => ways.map(([time, x, y]) => [time, `transform:translate(${num(x)}px,${num(y)}px)`] as const)

// The value of a stepped track at a moment: the last key at or before it.
function stepAt<T>(keys: readonly (readonly [number, T])[], time: number): T {
  let value = keys[0]?.[1] as T
  for (const [at, each] of [...keys].sort((a, b) => a[0] - b[0])) if (at <= time) value = each
  return value
}

// Where a path stands at a moment, between its waypoints.
function wayAt(ways: readonly Way[], time: number): [number, number] {
  const sorted = [...ways].sort((a, b) => a[0] - b[0])
  let before = sorted[0] ?? [0, 0, 0]
  for (const way of sorted) {
    if (way[0] <= time) before = way
    else {
      const share = way[0] === before[0] ? 1 : (time - before[0]) / (way[0] - before[0])
      return [before[1] + (way[1] - before[1]) * share, before[2] + (way[2] - before[2]) * share]
    }
  }
  return [before[1], before[2]]
}

// ---------- The room and the panel ----------

// The panel in a gutter: a nested svg placed by the window, its drawing
// fitted whole inside it.
function panel(side: "left" | "right", body: string): string {
  const x = side === "left" ? "12%" : "79.5%"
  return `<svg x="${x}" width="12.5%" y="9%" height="77%" viewBox="0 0 ${VIEW.width} ${VIEW.height}" preserveAspectRatio="xMidYMid meet">${body}</svg>`
}

const LOOKS =
  ".ground{fill:#ece2d0}.veil{stop-color:#ece2d0}.rail{fill:#7a4b2a}.railhi{fill:#93603a}.felt{fill:#2f7a50}.line{stroke:#4f9a6e}.feltink{fill:#f4efdd}.feltdim{fill:#cfe5d6}.plate{fill:#3a2a1c}" +
  ".shade{fill:#000;opacity:.18}text{font-family:sans-serif;font-weight:700}.lens{stroke:#7a4b2a;stroke-opacity:.5}" +
  ".sk{font-size:12px;text-anchor:end;fill:#f4efdd}.sk.mine{fill:#2b2010}" +
  "@media (prefers-color-scheme: dark){.ground{fill:#17130f}.veil{stop-color:#17130f}.rail{fill:#4f321d}.railhi{fill:#654127}.felt{fill:#1f5a3b}.line{stroke:#33785a}.feltink{fill:#efe9d6}.feltdim{fill:#a9cbb5}.plate{fill:#261b12}.shade{opacity:.3}}"

// The window: the room in the light or dark look, the panel, and a soft band
// of the room over the chat's column only, so the words read.
// Every animation starts at --at, which the runtime sets to how far into its
// loop the deal on show is, so a drawing served mid-loop shows that moment.
const AT = ":root{--at:0s}"
const clocked = (css: string) => css.replace(/(\d)s (ease-in-out|linear|step-end) infinite/g, "$1s $2 var(--at) infinite")
const clockedDelays = (body: string) => body.replace(/animation-delay:(-?[\d.]+s)/g, "animation-delay:calc($1 + var(--at))")

// A card table split across the gutters: the window on the felt the left
// gutter shows, in the table's units (as wide as the gutter's 14% takes at
// half again the scale), and the words the right gutter shows.
type Split = { window: readonly [number, number, number, number]; words: string }

function frame(style: string, side: "left" | "right", body: string, split?: Split): string {
  const panels = split
    ? `<svg x="11%" width="14%" y="9%" height="77%" viewBox="${split.window.join(" ")}" preserveAspectRatio="xMidYMid meet">` +
      `<clipPath id="lens"><rect x="${split.window[0]}" y="${split.window[1]}" width="${split.window[2]}" height="${split.window[3]}" rx="16"/></clipPath>` +
      `<g clip-path="url(#lens)">${clockedDelays(body)}</g>` +
      `<rect class="lens" x="${split.window[0] + 1}" y="${split.window[1] + 1}" width="${split.window[2] - 2}" height="${split.window[3] - 2}" rx="15" fill="none" stroke-width="2"/></svg>` +
      (split.words ? panel("right", clockedDelays(split.words)) : "")
    : panel(side, clockedDelays(body))
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${AT}${clocked(style)}${LOOKS}${STILL}</style>` +
    `<rect class="ground" width="100%" height="100%"/>${panels}` +
    `<defs><linearGradient id="band" x2="1"><stop class="veil" offset=".24" stop-opacity="0"/><stop class="veil" offset=".28" stop-opacity=".4"/>` +
    `<stop class="veil" offset=".75" stop-opacity=".4"/><stop class="veil" offset=".79" stop-opacity="0"/></linearGradient></defs>` +
    `<rect width="100%" height="100%" fill="url(#band)"/></svg>`
  )
}

// A size for words that must fit `width`: the given size, or smaller for a
// long hand's name, which a new deal can bring.
function fitted(text: string, size: number, width: number): number {
  const most = Math.floor(width / (size * 0.56))
  return text.length <= most ? size : Math.floor(((size * most) / text.length) * 10) / 10
}

// ---------- Where everything rests, for the layout test ----------

// While a test asks (layoutOf), the drawings note each word, card and chip
// stack: where it rests, from when until when, and on which side (the felt
// the left gutter's window shows, or the words in the right gutter). Words
// must not overlap each other or rest on a card or chips, and nothing may
// cross its side's edge (tests/game-night-layout.test.ts). The same code that
// writes each thing notes it, so the test reads what is drawn.
export type Box = { what: string; kind: "text" | "solid"; side: "felt" | "words"; x: number; y: number; w: number; h: number; from: number; to: number }
let noted: Box[] | undefined

export function layoutOf<T>(draw: () => T): { result: T; boxes: Box[] } {
  noted = []
  try {
    const result = draw()
    return { result, boxes: noted }
  } finally {
    noted = undefined
  }
}

function note(box: Box): void {
  if (noted !== undefined && box.to > box.from && box.w > 0) noted.push(box)
}

// A bold sans-serif's widths, in ems: near enough to say whether words touch.
function textWidth(words: string, size: number): number {
  let ems = 0
  for (const character of words) {
    if (character === "♛") ems += 1
    else if (" ,.·:'".includes(character)) ems += 0.3
    else if (/[0-9]/.test(character)) ems += 0.56
    else if (/[A-Z]/.test(character)) ems += 0.72
    else if (/[mw]/.test(character)) ems += 0.9
    else if (/[ijlft]/.test(character)) ems += 0.33
    else ems += 0.6
  }
  return ems * size
}

// Notes words drawn at (x, y), the baseline, in `size`, anchored as SVG anchors them.
function noteWords(what: string, side: Box["side"], words: string, x: number, y: number, size: number, anchor: "start" | "middle" | "end", from: number, to: number): void {
  if (noted === undefined || words === "") return
  const w = textWidth(words, size)
  const left = anchor === "middle" ? x - w / 2 : anchor === "end" ? x - w : x
  note({ what: `${what}: ${words}`, kind: "text", side, x: left, y: y - size * 0.75, w, h: size * 0.95, from, to })
}

// Notes each value of a ticker for as long as it shows.
function noteTicker(what: string, side: Box["side"], keys: readonly (readonly [number, string])[], loop: number, at: (words: string) => readonly [number, number, number, "start" | "middle" | "end"]): void {
  if (noted === undefined) return
  const sorted = [...keys].sort((a, b) => a[0] - b[0])
  sorted.forEach(([from, words], index) => {
    const [x, y, size, anchor] = at(words)
    noteWords(what, side, words, x, y, size, anchor, from, sorted[index + 1]?.[0] ?? loop)
  })
}

// ---------- Cards and chips ----------

const RED = "#c42f3a"
const BLACK = "#1c1b20"
const CARD = "#fffdf6"

// A card face, w by h from its top left: rank and suit in two corners, the
// suit large in the middle. Hold'em counts ranks from the two; the others
// from the ace.
function cardFace(card: number, aceLow: boolean, w: number, h: number): string {
  const face = faceOf(card, aceLow)
  const suit = SUITS[face.suit] ?? ""
  const ink = face.suit === 1 || face.suit === 2 ? RED : BLACK
  const size = Math.round(w * 0.36)
  return (
    `<rect width="${w}" height="${h}" rx="${num(w * 0.1)}" fill="${CARD}" stroke="#0000002e"/>` +
    `<g fill="${ink}"><text x="${num(w * 0.08)}" y="${num(size * 1.02)}" font-size="${size}">${face.label}</text>` +
    `<text x="${num(w * 0.08)}" y="${num(size * 1.95)}" font-size="${num(size * 0.85)}">${suit}</text>` +
    `<text x="${num(w / 2)}" y="${num(h * 0.68)}" font-size="${num(w * 0.62)}" text-anchor="middle">${suit}</text>` +
    `<text x="${num(w * 0.92)}" y="${num(h - size * 0.3)}" font-size="${size}" text-anchor="end">${face.label}</text></g>`
  )
}

function cardBack(w: number, h: number): string {
  return (
    `<rect width="${w}" height="${h}" rx="${num(w * 0.1)}" fill="#2f5596" stroke="#0000002e"/>` +
    `<rect x="${num(w * 0.14)}" y="${num(w * 0.14)}" width="${num(w * 0.72)}" height="${num(h - w * 0.28)}" rx="${num(w * 0.06)}" fill="none" stroke="#7d9fdc" stroke-width="1.5"/>` +
    `<path d="M${num(w / 2)} ${num(h * 0.3)}l${num(w * 0.16)} ${num(h * 0.2)}l${num(-w * 0.16)} ${num(h * 0.2)}l${num(-w * 0.16)} ${num(-h * 0.2)}Z" fill="#7d9fdc"/>`
  )
}

// A chip seen from above: its colour, a ring of white inserts and a rim.
const CHIP_COLORS = ["#c8323e", "#2f5596", "#2e8b57", "#1c1b20"]
function chip(x: number, y: number, color: string, r = 8): string {
  return `<circle cx="${num(x)}" cy="${num(y)}" r="${r}" fill="${color}"/><circle cx="${num(x)}" cy="${num(y)}" r="${num(r * 0.72)}" fill="none" stroke="#fff" stroke-width="${num(r * 0.28)}" stroke-dasharray="${num(r * 0.55)} ${num(r * 0.58)}"/>`
}

// A short stack, drawn as chips stepping up a little.
function stack(x: number, y: number, color: string, count: number, r = 8): string {
  let out = ""
  for (let index = 0; index < count; index++) out += chip(x, y - index * 3, color, r)
  return out
}

// One card that moves, turns over and shows or hides: its group carries the
// position, an inner group the flip (a squeeze to nothing and back), and the
// face over the back shows or hides with a step at the flip's middle.
type Moving = { id: string; card: number; aceLow: boolean; w: number; h: number; ways: Way[]; flips: number[]; up: boolean; opacity?: [number, number][] }

function movingCard(each: Moving, loop: number, still: number): { style: string; body: string } {
  const { id, w, h } = each
  const flipKeys: Key[] = [[0, "transform:scaleX(1)"]]
  const faceKeys: [number, number][] = [[0, each.up ? 1 : 0]]
  let up = each.up
  for (const time of each.flips) {
    flipKeys.push([time, "transform:scaleX(1)"], [time + 0.18, "transform:scaleX(0)"], [time + 0.36, "transform:scaleX(1)"])
    up = !up
    faceKeys.push([time + 0.18, up ? 1 : 0])
  }
  let style = keyframes(`m${id}`, moveKeys(each.ways), loop) + `.m${id}{animation:m${id} ${loop}s ease-in-out infinite}`
  if (each.flips.length) {
    style += keyframes(`f${id}`, flipKeys, loop) + `.f${id}{transform-box:fill-box;transform-origin:50% 50%;animation:f${id} ${loop}s linear infinite}`
    style += keyframes(`u${id}`, faceKeys.map(([time, value]) => [time, `opacity:${value}`] as const), loop) + `.u${id}{animation:u${id} ${loop}s step-end infinite}`
  }
  if (each.opacity) style += keyframes(`o${id}`, each.opacity.map(([time, value]) => [time, `opacity:${value}`] as const), loop) + `.o${id}{animation:o${id} ${loop}s step-end infinite}`
  const [x, y] = wayAt(each.ways, still)
  const faceUp = stepAt(faceKeys, still)
  const shown = each.opacity ? stepAt(each.opacity, still) : 1
  // One animation per element: a class sets the whole shorthand, so the
  // showing, the moving and the flip each have their own group.
  const body =
    `<g class="o${id}" opacity="${shown}"><g class="m${id}" transform="translate(${num(x)} ${num(y)})">` +
    `<rect class="shade" x="1.5" y="2.5" width="${w}" height="${h}" rx="${num(w * 0.1)}"/>` +
    // A card that never turns over needs no back and no flip.
    (each.flips.length || !each.up ? `<g class="f${id}">${cardBack(w, h)}<g class="u${id}" opacity="${faceUp}">${cardFace(each.card, each.aceLow, w, h)}</g></g>` : cardFace(each.card, each.aceLow, w, h)) +
    `</g></g>`
  return { style, body }
}

// A thing that steps in and out of sight: its class, its keys and its look now.
function stepped(id: string, keys: readonly (readonly [number, number])[], loop: number, still: number): { style: string; opacity: number; className: string } {
  return {
    style: keyframes(`s${id}`, keys.map(([time, value]) => [time, `opacity:${value}`] as const), loop) + `.s${id}{animation:s${id} ${loop}s step-end infinite}`,
    opacity: stepAt(keys, still),
    className: `s${id}`,
  }
}

// Seats out of the game: [time, seat, place it finished in].
type Out = readonly [number, number, number]


// The end of a showing, as Play ends a table: a banner with the result, a
// summary and the standings, gold with confetti falling over the table only
// when you won it, shown from `from` until `until`.
function celebration(prefix: string, from: number, until: number, lines: readonly string[], loop: number, still: number, yours = true, top = 342): { style: string; body: string } {
  const show = stepped(`${prefix}cele`, [[0, 0], [from, 1], [until, 0]], loop, still)
  let style = show.style
  if (!yours) {
    const [title = "", ...rest] = lines
    noteWords("the end's headline", "words", title, 150, top + 20, fitted(title, 15, 256), "middle", from, until)
    rest.forEach((line, index) => noteWords("the end's words", "words", line, 150, top + 39 + index * 17, fitted(line, 11.5, 256), "middle", from, until))
    const plain =
      `<rect x="16" y="${top}" width="268" height="${30 + rest.length * 18}" rx="14" fill="#2a1f15" stroke="#e2b23e" stroke-width="1.5"/>` +
      `<text x="150" y="${top + 20}" font-size="${fitted(title, 15, 256)}" text-anchor="middle" fill="#ffd866">${title}</text>` +
      rest.map((line, index) => `<text x="150" y="${top + 39 + index * 17}" font-size="${fitted(line, 11.5, 256)}" text-anchor="middle" fill="#f4efdd">${line}</text>`).join("")
    return { style, body: `<g class="${show.className}" opacity="${show.opacity}">${plain}</g>` }
  }
  const colors = ["#e2b23e", "#c42f3a", "#3b66ad", "#7fd18b", "#f08bd0", "#fffdf6"]
  // Three falls, each piece taking one with its own sideways drift and a delay.
  for (let kind = 0; kind < 3; kind++) {
    const fall = 2.4 + kind * 0.7
    const drift = [-30, 24, -12][kind] ?? 0
    style +=
      keyframes(
        `${prefix}cf${kind}`,
        [
          [0, "transform:translate(0px,-40px) rotate(0deg)"],
          [from, "transform:translate(0px,-40px) rotate(0deg)"],
          [from + fall, `transform:translate(${drift}px,800px) rotate(${540 + kind * 180}deg)`],
          [loop, `transform:translate(${drift}px,800px) rotate(${540 + kind * 180}deg)`],
        ],
        loop,
      ) + `.${prefix}cf${kind}{transform-box:fill-box;transform-origin:50% 50%;animation:${prefix}cf${kind} ${loop}s linear infinite}`
  }
  let pieces = ""
  for (let piece = 0; piece < 21; piece++) {
    const x = 14 + ((piece * 53) % 272)
    const delay = num(((piece * 37) % 23) / 10, 1)
    pieces += `<g transform="translate(${x} 0)"><rect class="${prefix}cf${piece % 3}" style="animation-delay:${delay}s" x="-4" y="-40" width="${6 + (piece % 3) * 2}" height="${10 - (piece % 3) * 2}" rx="1.5" fill="${colors[piece % colors.length]}"/></g>`
  }
  const [title = "", ...rest] = lines
  noteWords("the end's headline", "words", title, 150, top + 20, fitted(title, 15, 256), "middle", from, until)
  rest.forEach((line, index) => noteWords("the end's words", "words", line, 150, top + 39 + index * 17, fitted(line, 11.5, 256), "middle", from, until))
  const banner =
    `<rect x="16" y="${top}" width="268" height="${30 + rest.length * 18}" rx="14" fill="#e2b23e"/>` +
    `<text x="150" y="${top + 20}" font-size="${fitted(title, 15, 256)}" text-anchor="middle" fill="#2b2010">${title}</text>` +
    rest.map((line, index) => `<text x="150" y="${top + 39 + index * 17}" font-size="${fitted(line, 11.5, 256)}" text-anchor="middle" fill="#2b2010">${line}</text>`).join("")
  return { style, body: `<g class="${show.className}" opacity="${show.opacity}">${banner}${pieces}</g>` }
}

// A label whose words change over the loop: one text per value, each shown
// while it holds. An empty value shows nothing.
function ticker(id: string, keys: readonly (readonly [number, string])[], loop: number, still: number, draw: (text: string) => string): { style: string; body: string } {
  // Several changes at one moment: the last one is what shows.
  const byTime = new Map<number, string>()
  for (const [time, text] of [...keys].sort((a, b) => a[0] - b[0])) byTime.set(time, text)
  const sorted = [...byTime]
  let style = ""
  let body = ""
  sorted.forEach(([from, text], index) => {
    if (text === "") return
    const until = sorted[index + 1]?.[0] ?? loop
    const keysOf: [number, number][] = from <= 0 ? [[0, 1], [until, 0]] : [[0, 0], [from, 1], [until, 0]]
    if (until >= loop) keysOf.splice(keysOf.length - 1, 1)
    const look = stepped(`${id}${index}`, keysOf, loop, still)
    style += look.style
    body += `<g class="${look.className}" opacity="${look.opacity}">${draw(text)}</g>`
  })
  return { style, body }
}

const STACK = 1000
const plural = (value: number) => value.toLocaleString("en-US")
const signedChips = (value: number) => (value > 0 ? `+${plural(value)}` : value < 0 ? `−${plural(-value)}` : "")

// Each seat's chips through the loop, from its bets and wins: [time, change].
// The stacks start every loop at a new game's 1,000 each.
function stacksOver(seats: number, moves: readonly (readonly [number, number, number])[], newGameAt: number): { at: number; stacks: number[] }[] {
  const timeline: { at: number; stacks: number[] }[] = [{ at: 0, stacks: new Array<number>(seats).fill(STACK) }]
  for (const [time, seat, change] of [...moves].sort((a, b) => a[0] - b[0])) {
    const last = timeline[timeline.length - 1] ?? { at: 0, stacks: [] }
    const stacks = last.stacks.slice()
    stacks[seat] = (stacks[seat] ?? 0) + change
    if (last.at === time) last.stacks = stacks
    else timeline.push({ at: time, stacks })
  }
  // The next game starts everyone on 1,000 again, as its label says.
  timeline.push({ at: newGameAt, stacks: new Array<number>(seats).fill(STACK) })
  return timeline
}

// The same, from the stacks the showing starts with, kept to the loop's end:
// a table played on across showings goes on from them at the next.
function stacksFrom(start: readonly number[], moves: readonly (readonly [number, number, number])[], end: number): { at: number; stacks: number[] }[] {
  const timeline = stacksOver(start.length, moves, end)
  const offset = start.map(stack => stack - STACK)
  const shifted = timeline.slice(0, -1).map(entry => ({ at: entry.at, stacks: entry.stacks.map((stack, seat) => stack + (offset[seat] ?? 0)) }))
  return [...shifted, { at: end, stacks: (shifted[shifted.length - 1] ?? { stacks: start.slice() }).stacks.slice() }]
}

// A seat's nameplate: its name (gold for you), the leader's crown, its stack
// and what it has won or lost since the deal began, each changing as the
// chips move.
function nameplates(prefix: string, names: readonly string[], places: readonly (readonly [number, number])[], timeline: readonly { at: number; stacks: number[] }[], loop: number, still: number, you: number, outs: readonly Out[] = [], scale = 1): { style: string; body: string } {
  const resetAt = timeline[timeline.length - 1]?.at ?? loop
  let style = ""
  let body = ""
  names.forEach((name, seat) => {
    const [x, y] = places[seat] ?? [0, 0]
    const mine = seat === you
    // each plate drawn about its own middle, so it can be drawn larger
    body += `<g transform="translate(${x} ${y})${scale === 1 ? "" : ` scale(${scale})`}">`
    body += `<rect x="-62" y="-13" width="124" height="26" rx="13" fill="${mine ? "#e2b23e" : "#2a1f15"}"/>`
    body += `<text x="-52" y="5" font-size="14" fill="${mine ? "#2b2010" : "#f4efdd"}">${name}</text>`
    // A seat that is out says where it finished until the next game begins.
    const times = [...new Set([...timeline.map(entry => entry.at), ...outs.filter(out => out[1] === seat).map(out => out[0])])].sort((a, b) => a - b)
    // The room the stack's words have, right of the name: the change goes
    // first, then the crown, rather than run into the name.
    const room = 54 - (-52 + textWidth(name, 14)) - 8
    const fit = (choices: readonly string[]) => choices.find(words => textWidth(words, 12) <= room) ?? choices[choices.length - 1] ?? ""
    const keys = times.map(time => {
      const stacks = [...timeline].reverse().find(entry => entry.at <= time)?.stacks ?? []
      const out = outs.find(each => each[1] === seat && each[0] <= time && time < resetAt)
      if (out) return [time, `out ${ordinal(out[2])}`] as const
      const stack = stacks[seat] ?? 0
      const lead = leaderOf(stacks) === seat ? "♛ " : ""
      const change = signedChips(stack - STACK)
      return [time, fit([`${lead}${plural(stack)}${change ? ` ${change}` : ""}`, `${lead}${plural(stack)}`, plural(stack)])] as const
    })
    // one value each time the words change, so a plate is not written over and over
    const changes = keys.filter((key, index) => index === 0 || key[1] !== keys[index - 1]?.[1])
    // the stack's words in a class, written once, for there are many of them
    const made = ticker(`${prefix}${seat}`, changes, loop, still, text => `<text class="${mine ? "sk mine" : "sk"}" x="54" y="5">${text}</text>`)
    style += made.style
    body += `${made.body}</g>`
    // the name and the stack's words, as they rest in the right gutter
    noteWords(`${name}'s name`, "words", name, x - 52 * scale, y + 5 * scale, 14 * scale, "start", 0, loop)
    noteTicker(`${name}'s stack`, "words", changes, loop, () => [x + 54 * scale, y + 5 * scale, 12 * scale, "end"])
  })
  return { style, body }
}

// The words at the middle of a table at the start of a loop.
// Words on a dark pill centred in the panel at `y`, the size shrunk for a
// long hand's name so the pill stays inside the panel.
// Notes each pill of a ticker drawn by pill(), for as long as it shows.
function notePills(what: string, keys: readonly (readonly [number, string])[], loop: number, y: number, size: number, room = 262): void {
  if (noted === undefined) return
  const sorted = [...keys].sort((a, b) => a[0] - b[0])
  sorted.forEach(([from, words], index) => {
    if (words === "") return
    const fit = pillSize(words, size, room)
    const wide = words.length * fit * 0.6 + 20
    note({ what: `${what}: ${words}`, kind: "text", side: "felt", x: 150 - wide / 2, y: y - 14, w: wide, h: 19, from, to: sorted[index + 1]?.[0] ?? loop })
  })
}

// The size a pill's words take so the pill, padding and all, fits `room`.
const pillSize = (text: string, size: number, room: number) => Math.min(size, Math.floor(((room - 20) / Math.max(1, text.length * 0.6)) * 10) / 10)

function pill(text: string, y: number, size: number, room = 262): string {
  const fit = pillSize(text, size, room)
  const wide = text.length * fit * 0.6 + 20
  return `<rect x="${num(150 - wide / 2)}" y="${y - 14}" width="${num(wide)}" height="19" rx="9.5" fill="#00000066"/><text x="150" y="${y}" font-size="${fit}" text-anchor="middle" fill="#ffd866">${text}</text>`
}


// ---------- New deals ----------

// A shuffled deck, 0 to 51 as hooks/play/cards.ts numbers the cards.
const shuffled = (rng: Rng): number[] => rng.shuffle(Array.from({ length: 52 }, (_, card) => card))

// The scenes' own files are a showing like any other, from this seed.
const OWN_SEED = 2026

// ---------- Hold'em ----------

// Four players, the deck in the middle, you at the bottom. Your cards are face
// up from the deal, and the name of your hand changes as each street turns
// over; how the table plays is below (Hold'em, hand by hand).
const POKER_LOOP = 64
const YOU = 2
const POKER = { names: ["Ada", "Bao", "YOU", "Dev"] }

// "Ada", "Ada and Bao", "Ada, Bao and Dev": who split a pot.
const together = (names: readonly string[]) => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`)

// The words of a settled pot: who takes it, or who splits it, with what.
function settledWords(names: readonly string[], you: number, winners: readonly number[], amount: number, hand: string): string {
  const sum = amount > 0 ? ` ${plural(amount)}` : ""
  if (winners.length === 1) return `${winners[0] === you ? "You win" : `${names[winners[0] ?? 0] ?? ""} wins`}${sum}: ${hand}`
  const order = [...winners].sort((a, b) => Number(b === you) - Number(a === you))
  return `${together(order.map(seat => (seat === you ? "You" : (names[seat] ?? ""))))} split${sum}: ${hand}`
}

const CARD_W = 40
const CARD_H = 56
const DECK = { x: 130, y: 232 }
// Each seat: its nameplate's middle, where its two cards lie, its chips' line, its hand's name.
// The side seats' cards sit a little in from the rail, inside the window the
// left gutter shows (POKER_WINDOW); the nameplates are drawn in the right one.
const SEATS = [
  { plate: [150, 96], cards: [106, 112], line: [150, 196], label: [150, 186] },
  { plate: [228, 432], cards: [174, 446], line: [234, 412], label: [216, 518] },
  { plate: [150, 664], cards: [106, 566], line: [150, 540], label: [150, 641] },
  { plate: [72, 432], cards: [38, 446], line: [66, 412], label: [80, 518] },
] as const
// Where a seat's words go: the top and bottom seats' centred, the side seats'
// from their own edge of the window inward and fitted to half of it, so a long
// "raises to 1,240, all in" never crosses the edge or meets the other side's.
const WORDS_AT = [
  { x: 150, anchor: "middle", room: 200 },
  { x: 258, anchor: "end", room: 104 },
  { x: 150, anchor: "middle", room: 200 },
  { x: 40, anchor: "start", room: 104 },
] as const
const POKER_WINDOW = [37, 104, 224, 560] as const
// The nameplates in the right gutter: a column, half again as large as at the
// table, above where the result banners come.
const PLATE_SCALE = 1.5
const plateColumn = (seats: number) => Array.from({ length: seats }, (_, seat) => [150, 130 + seat * 48] as const)
const BOARD_Y = 300
const boardX = (index: number) => 37 + index * 46
const POT = [150, 384] as const

// The scene's own file and its variants: a showing from a new table.
function pokerScene(seed?: number): string {
  return drawHoldem(seed ?? OWN_SEED).svg
}

// ---------- Hold'em, hand by hand ----------

// The backdrop's table is a real one, played on across showings: every hand
// normal, each seat by the same bot (holdemBot, yours too, since the backdrop
// plays itself), the blinds on Play's schedule. Only your cards are face up; a
// hand that reaches the river with two or more still in is shown down, just
// those hands. A showing plays the whole hands that fit in its loop and ends at
// the end of one, every stack showing; the next showing deals from where it
// stopped (hooks/showings.ts keeps the table between them), until one player
// holds every chip.

// What the next showing deals from: the stacks, the last hand's button and
// number (the blinds follow the hand), and each seat's finishing place.
export type HoldemTable = { kind: "holdem"; stacks: number[]; button: number; hand: number; places: number[] }

const HOLDEM_SEATS = 4
// The bots' Monte Carlo sample at the backdrop's table (Play's is 140).
const BACKDROP_SAMPLES = 40
// The moment a showing's last hand must end by; the rest of the loop holds it.
const HOLDEM_LAST = 61.5

// A table read back from the store, or undefined when it is not a whole one.
export function holdemTableOf(value: unknown): HoldemTable | undefined {
  if (value === null || typeof value !== "object") return undefined
  const table = value as Partial<HoldemTable>
  const counts = (list: unknown): list is number[] => Array.isArray(list) && list.length === HOLDEM_SEATS && list.every(each => typeof each === "number" && Number.isInteger(each) && each >= 0)
  if (table.kind !== "holdem" || !counts(table.stacks) || !counts(table.places)) return undefined
  if (typeof table.button !== "number" || typeof table.hand !== "number" || !Number.isInteger(table.hand) || table.hand < 0) return undefined
  if (table.stacks.reduce((a, b) => a + b, 0) !== STACK * HOLDEM_SEATS || table.stacks.filter(stack => stack > 0).length < 2) return undefined
  return { kind: "holdem", stacks: table.stacks.slice(), button: ((table.button % HOLDEM_SEATS) + HOLDEM_SEATS) % HOLDEM_SEATS, hand: table.hand, places: table.places.slice() }
}

const freshHoldem = (rng: Rng): HoldemTable => ({ kind: "holdem", stacks: fill4(STACK), button: rng.int(HOLDEM_SEATS), hand: 0, places: fill4(0) })
const fill4 = (value: number) => new Array<number>(HOLDEM_SEATS).fill(value)

// One hand as it was played: who did what and when, in seconds from its start.
export type HoldemPlay = {
  hand: number
  small: number
  big: number
  button: number
  holes: number[][]
  dealt: number[][]
  gone: number[]
  board: number[]
  boardAt: number[]
  acts: { at: number; seat: number; text: string }[]
  chips: { seat: number; from: number; to: number; amounts: [number, number][]; back?: boolean }[]
  stacks: { at: number; stacks: number[] }[]
  gathers: { at: number; pot: number }[]
  shows: { seat: number; at: number }[]
  yours: [number, string][]
  settle: number
  collect: number
  length: number
  pots: { amount: number; winners: number[]; description: string; returned?: boolean }[]
  before: number[]
  after: number[]
  places: number[]
}

// Plays one hand from `table` and says how it went.
function playHoldemHand(table: HoldemTable, rng: Rng): { play: HoldemPlay; next: HoldemTable } {
  const names = POKER.names
  const base = newTable(names, 0, table.stacks)
  let state: Holdem = nextHand({ ...base, stacks: table.stacks.slice(), button: table.button, hand: table.hand, bets: fill4(0), committed: fill4(0) })
  const before = table.stacks.slice()
  const ahead = state.stacks.map((stack, seat) => stack + (state.committed[seat] ?? 0))
  const acts: HoldemPlay["acts"] = []
  const chips: HoldemPlay["chips"] = []
  const gathers: HoldemPlay["gathers"] = []
  const shows: HoldemPlay["shows"] = []
  const yours: [number, string][] = []
  const gone = fill4(-1)
  // Each seat's chips at its line this street: since when, and the amount as it grows.
  const open = new Map<number, { from: number; amounts: [number, number][] }>()
  const stacks: HoldemPlay["stacks"] = []
  let t = 0
  // The blinds go in.
  for (const seat of [state.smallSeat, state.bigSeat]) {
    acts.push({ at: t, seat, text: state.said[seat] ?? "" })
    open.set(seat, { from: t, amounts: [[t, state.bets[seat] ?? 0]] })
  }
  stacks.push({ at: t, stacks: state.stacks.slice() })
  t += 0.6
  state = dealHoldem(state, rng)
  const order = seatsFromButton(state, seat => state.inHand[seat] ?? false)
  const dealt: number[][] = names.map(() => [])
  for (let round = 0; round < 2; round++) {
    order.forEach((seat, index) => {
      dealt[seat]?.push(t + (round * order.length + index) * 0.2)
    })
  }
  t += order.length * 0.4 + 0.3
  const holes = names.map((_, seat) => [state.holes[seat * 2] ?? -1, state.holes[seat * 2 + 1] ?? -1])
  const mine = holes[YOU] ?? []
  if ((state.inHand[YOU] ?? false) && (mine[0] ?? -1) >= 0) yours.push([t, liveHand(mine, [])])
  const boardAt: number[] = []
  // Bets still at the lines go into the pot.
  const gather = () => {
    if (!open.size) return
    for (const [seat, line] of open) chips.push({ seat, from: line.from, to: t, amounts: line.amounts })
    open.clear()
    // once settled the engine has emptied the bets: the pot is what was won
    const pot = potTotal(state) > 0 ? potTotal(state) : (state.lastHand?.pots ?? []).reduce((total, each) => total + each.amount, 0)
    gathers.push({ at: t, pot })
    t += 0.5
  }
  for (let guard = 0; guard < 200 && state.phase !== "done" && state.phase !== "over"; guard++) {
    if (state.phase === "betting") {
      const seat = state.toAct
      const chosen = holdemBot(state, seat, rng, BACKDROP_SAMPLES)
      const move: HoldemMove = legalBet(state, seat, chosen) ? chosen : toCall(state, seat) === 0 ? { type: "check" } : { type: "fold" }
      const had = state.bets[seat] ?? 0
      state = applyBet(state, seat, move)
      acts.push({ at: t, seat, text: move.type === "fold" ? "folds" : (state.said[seat] ?? "") })
      if (move.type === "fold") gone[seat] = t + 0.3
      // the chips at its line, and the stack it is left with, as they change
      const bet = state.bets[seat] ?? 0
      if (bet > had) {
        const line = open.get(seat)
        if (line === undefined) open.set(seat, { from: t, amounts: [[t, bet]] })
        else line.amounts.push([t, bet])
        stacks.push({ at: t, stacks: state.stacks.slice() })
      }
      t += 0.85
    } else if (state.phase === "street") {
      gather()
      const had = state.board.length
      state = dealHoldem(state, rng)
      for (let index = had; index < state.board.length; index++) boardAt[index] = t + (index - had) * 0.25
      t += (state.board.length - had) * 0.25 + 0.5
      if ((state.inHand[YOU] ?? false) && !(state.folded[YOU] ?? false)) yours.push([t, liveHand(mine, state.board)])
      // the words from the last street clear, a fold's stays
      for (const seat of order) if (!(state.folded[seat] ?? false)) acts.push({ at: t - 0.4, seat, text: "" })
    } else if (state.phase === "showdown") {
      gather()
      const seat = state.showQueue[0] ?? 0
      state = applyShow(state, seat)
      shows.push({ seat, at: t })
      t += 0.8
    } else break
  }
  gather()
  // An uncalled bet goes back to its bettor as the action closes, before the
  // pot is counted, as a dealer returns it: the pot shown is the pot won.
  const closing = gathers[gathers.length - 1]
  for (const pot of (state.lastHand?.pots ?? []).filter(each => each.returned)) {
    const seat = pot.winners[0] ?? 0
    if (closing === undefined) break
    closing.pot -= pot.amount
    const when = closing.at - 0.35
    const chip = chips.find(each => each.seat === seat && each.to === closing.at)
    if (chip !== undefined) {
      const called = Math.max(0, (chip.amounts[chip.amounts.length - 1]?.[1] ?? 0) - pot.amount)
      chip.amounts.push([when, called])
      // nothing of it called: the chips go back to the bettor, not to the pot
      if (called === 0) chip.back = true
    }
    // no bet comes after the street that closed, so this is the last change
    const before = stacks[stacks.length - 1]?.stacks ?? table.stacks
    stacks.push({ at: when, stacks: before.map((stack, each) => (each === seat ? stack + pot.amount : stack)) })
  }
  const settle = t
  t += 2.6
  const collect = t
  t += 0.9
  for (const seat of order) if (gone[seat] === -1) gone[seat] = collect
  const after = state.stacks.slice()
  const places = placesAfter(table.places, after.map(stack => stack === 0), ahead)
  const last = state.lastHand
  const play: HoldemPlay = {
    hand: state.hand,
    small: state.small,
    big: state.big,
    button: state.button,
    holes,
    dealt,
    gone,
    board: last?.board ?? state.board,
    boardAt,
    acts,
    chips,
    stacks,
    gathers,
    shows,
    yours,
    settle,
    collect,
    length: t,
    pots: last?.pots ?? [],
    before,
    after,
    places,
  }
  return { play, next: { kind: "holdem", stacks: after, button: state.button, hand: state.hand, places } }
}

// A showing of the table: the whole hands that fit, from `start` (a new
// table when there is none), and where the table stands after them.
export type HoldemShowing = { start: HoldemTable; fresh: boolean; hands: { at: number; play: HoldemPlay; after: HoldemTable }[]; end: HoldemTable; over: boolean }

export function playHoldemShowing(seed: number, start?: HoldemTable, most = 6): HoldemShowing {
  // the bots' reads start afresh each showing, so a showing redrawn (after a reload) plays the same
  forgetOpponents(POKER.names)
  const rng = makeRng(seed)
  const first = start ?? freshHoldem(rng)
  const hands: { at: number; play: HoldemPlay; after: HoldemTable }[] = []
  let table = first
  // A new table shows its "New game" label first.
  let time = start === undefined ? 3 : 1
  while (hands.length < most && table.stacks.filter(stack => stack > 0).length > 1) {
    const { play, next } = playHoldemHand(table, rng)
    if (hands.length > 0 && time + play.length > HOLDEM_LAST) break
    hands.push({ at: time, play, after: next })
    time += play.length + 0.6
    table = next
  }
  return { start: first, fresh: start === undefined, hands, end: table, over: table.stacks.filter(stack => stack > 0).length <= 1 }
}

// The same showing cut back to its first `count` hands.
const cutHoldem = (showing: HoldemShowing, count: number): HoldemShowing => {
  const hands = showing.hands.slice(0, count)
  const end = hands[hands.length - 1]?.after ?? showing.start
  return { ...showing, hands, end, over: end.stacks.filter(stack => stack > 0).length <= 1 }
}

// Where the dealer's button sits for each seat, and where a won pot comes to
// rest: beside the seat's cards, clear of its words.
const BUTTON_AT = [[88, 140], [160, 470], [88, 594], [140, 470]] as const
const WON_AT = [[236, 150], [214, 404], [236, 600], [86, 404]] as const

// A showing drawn: every card a seat is dealt in the showing is one element
// that comes and goes hand by hand, a face for each hand it shows; the chips,
// the pot and the words are one element each, changing as the hands go.
function holdemDrawing(showing: HoldemShowing): string {
  const loop = POKER_LOOP
  const hands = showing.hands
  const firstHand = hands[0]
  const still = Math.min(loop - 1, firstHand === undefined ? 1 : firstHand.at + firstHand.play.settle + 0.8)
  let style = ""
  let felt = ""
  let id = 0
  const next = () => (id++).toString(36)
  // A thing on the felt: a moving group, shown while `seen` says, with what it holds.
  const piece = (ways: Way[], seen: [number, number][], inner: string) => {
    const name = next()
    const look = stepped(`v${name}`, seen, loop, still)
    style += look.style + keyframes(`w${name}`, moveKeys(ways), loop) + `.w${name}{animation:w${name} ${loop}s ease-in-out infinite}`
    const [x, y] = wayAt(ways, still)
    return `<g class="${look.className}" opacity="${look.opacity}"><g class="w${name}" transform="translate(${num(x)} ${num(y)})">${inner}</g></g>`
  }
  // A face shown from `from` until `to`.
  const face = (card: number, from: number, to: number) => {
    const look = stepped(`f${next()}`, [[0, 0], [from, 1], [to, 0]], loop, still)
    style += look.style
    return `<g class="${look.className}" opacity="${look.opacity}">${cardFace(card, false, CARD_W, CARD_H)}</g>`
  }
  const shade = `<rect class="shade" x="1.5" y="2.5" width="${CARD_W}" height="${CARD_H}" rx="4"/>`
  // The hole cards, two places a seat.
  for (let seat = 0; seat < HOLDEM_SEATS; seat++) {
    const place = SEATS[seat] ?? SEATS[0]
    for (let index = 0; index < 2; index++) {
      const x = place.cards[0] + index * 44
      const y = place.cards[1]
      const ways: Way[] = [[0, DECK.x, DECK.y]]
      const seen: [number, number][] = [[0, 0]]
      let faces = ""
      for (const { at, play } of hands) {
        const dealt = play.dealt[seat]?.[index]
        if (dealt === undefined) continue
        const out = at + (play.gone[seat] ?? play.collect)
        ways.push([at + dealt, DECK.x, DECK.y], [at + dealt + 0.35, x, y], [out, x, y], [out + 0.4, DECK.x, DECK.y])
        seen.push([at + dealt, 1], [out + 0.4, 0])
        note({ what: `${POKER.names[seat]}'s card`, kind: "solid", side: "felt", x, y, w: CARD_W, h: CARD_H, from: at + dealt + 0.35, to: out })
        const card = play.holes[seat]?.[index] ?? 0
        const shown = play.shows.find(each => each.seat === seat)
        if (seat === YOU) faces += face(card, at + dealt + 0.35, out)
        else if (shown !== undefined) faces += face(card, at + shown.at, out)
      }
      if (seen.length > 1) felt += piece(ways, seen, `${shade}${cardBack(CARD_W, CARD_H)}${faces}`)
    }
  }
  // The board, five places.
  for (let index = 0; index < 5; index++) {
    const ways: Way[] = [[0, DECK.x, DECK.y]]
    const seen: [number, number][] = [[0, 0]]
    let faces = ""
    for (const { at, play } of hands) {
      const out = play.boardAt[index]
      const card = play.board[index]
      if (out === undefined || card === undefined) continue
      ways.push([at + out, DECK.x, DECK.y], [at + out + 0.35, boardX(index), BOARD_Y], [at + play.collect, boardX(index), BOARD_Y], [at + play.collect + 0.4, DECK.x, DECK.y])
      seen.push([at + out, 1], [at + play.collect + 0.4, 0])
      note({ what: "a board card", kind: "solid", side: "felt", x: boardX(index), y: BOARD_Y, w: CARD_W, h: CARD_H, from: at + out + 0.35, to: at + play.collect })
      faces += face(card, at + out + 0.35, at + play.collect)
    }
    if (seen.length > 1) felt += piece(ways, seen, `${shade}${faces}`)
  }
  // The chips each seat puts in, street by street, slid to its line with the
  // street's amount on them, and swept into the pot.
  for (let seat = 0; seat < HOLDEM_SEATS; seat++) {
    const place = SEATS[seat] ?? SEATS[0]
    const from = [place.cards[0] + 40, place.cards[1] + 20] as const
    const [lx, ly] = place.line
    const ways: Way[] = [[0, from[0], from[1]]]
    const seen: [number, number][] = [[0, 0]]
    const amounts: [number, string][] = [[0, ""]]
    for (const { at, play } of hands) {
      for (const chip of play.chips.filter(each => each.seat === seat)) {
        const [tx, ty] = chip.back ? from : POT
        ways.push([at + chip.from, from[0], from[1]], [at + chip.from + 0.4, lx, ly], [at + chip.to, lx, ly], [at + chip.to + 0.4, tx, ty])
        seen.push([at + chip.from, 1], [at + chip.to + 0.4, 0])
        for (const [when, amount] of chip.amounts) amounts.push([at + when, amount > 0 ? plural(amount) : ""])
        amounts.push([at + chip.to + 0.4, ""])
        note({ what: `${POKER.names[seat]}'s chips`, kind: "solid", side: "felt", x: lx - 8, y: ly - 14, w: 16, h: 22, from: at + chip.from + 0.4, to: at + chip.to })
        chip.amounts.forEach(([when, amount], index) => noteWords(`${POKER.names[seat]}'s bet`, "felt", amount > 0 ? plural(amount) : "", seat === 1 ? lx - 11 : lx + 11, ly + 4, 11, seat === 1 ? "end" : "start", at + Math.max(when, chip.from + 0.4), at + (chip.amounts[index + 1]?.[0] ?? chip.to)))
      }
    }
    if (seen.length > 1) {
      // beside the chips on the side toward the middle
      const inward = seat === 1 ? `x="-11" text-anchor="end"` : `x="11"`
      const amount = ticker(`a${seat}`, amounts, loop, still, words => `<text ${inward} y="4" font-size="11" fill="#f4efdd">${words}</text>`)
      style += amount.style
      felt += piece(ways, seen, `${stack(0, 0, CHIP_COLORS[seat] ?? "#c8323e", 3)}${amount.body}`)
    }
  }
  // The pot: it grows in the middle and slides to the winner.
  {
    const ways: Way[] = [[0, POT[0], POT[1]]]
    const seen: [number, number][] = [[0, 0]]
    const words: [number, string][] = [[0, ""]]
    for (const { at, play } of hands) {
      const first = play.gathers[0]
      if (first === undefined) continue
      const [wx, wy] = WON_AT[play.pots[0]?.winners[0] ?? 0] ?? WON_AT[0]
      ways.push([at + first.at, POT[0], POT[1]], [at + play.settle + 0.2, POT[0], POT[1]], [at + play.settle + 0.8, wx, wy], [at + play.collect, wx, wy], [at + play.collect + 0.01, POT[0], POT[1]])
      seen.push([at + first.at + 0.4, 1], [at + play.collect, 0])
      note({ what: "the pot", kind: "solid", side: "felt", x: POT[0] - 22, y: POT[1] - 26, w: 44, h: 34, from: at + first.at + 0.4, to: at + play.settle + 0.2 })
      note({ what: "the pot won", kind: "solid", side: "felt", x: wx - 22, y: wy - 26, w: 44, h: 34, from: at + play.settle + 0.8, to: at + play.collect })
      for (const gather of play.gathers) words.push([at + gather.at + 0.4, `Pot ${plural(gather.pot)}`])
      words.push([at + play.settle + 0.6, ""])
    }
    felt += piece(ways, seen, `${stack(-14, 0, CHIP_COLORS[0] ?? "", 4)}${stack(0, 0, CHIP_COLORS[1] ?? "", 5)}${stack(14, 0, CHIP_COLORS[2] ?? "", 4)}`)
    const count = ticker("pt", words, loop, still, text => `<text class="feltink" x="150" y="${POT[1] + 26}" font-size="13" text-anchor="middle">${text}</text>`)
    style += count.style
    felt += count.body
    noteTicker("the pot's count", "felt", words, loop, () => [150, POT[1] + 26, 13, "middle"])
  }
  // What each seat says it does, under its line; the names of hands shown down.
  for (let seat = 0; seat < HOLDEM_SEATS; seat++) {
    const place = SEATS[seat] ?? SEATS[0]
    const keys: [number, string][] = [[0, ""]]
    const named: [number, string][] = [[0, ""]]
    for (const { at, play } of hands) {
      for (const act of play.acts.filter(each => each.seat === seat)) keys.push([at + act.at, act.text])
      keys.push([at + play.settle, ""])
      const shown = play.shows.find(each => each.seat === seat)
      if (shown !== undefined && seat !== YOU) {
        // named as your own hand is, "Three kings" and not "Three of a kind"
        named.push([at + shown.at + 0.2, describe(evaluate([...(play.holes[seat] ?? []), ...play.board]))], [at + play.collect, ""])
      }
    }
    const at = WORDS_AT[seat] ?? WORDS_AT[0]
    const said = ticker(`s${seat}`, keys, loop, still, text => `<text class="feltdim" x="${at.x}" y="${place.line[1] + 24}" font-size="${fitted(text, 11.5, at.room)}" text-anchor="${at.anchor}">${text}</text>`)
    style += said.style
    felt += said.body
    noteTicker(`${POKER.names[seat]}'s words`, "felt", keys, loop, words => [at.x, place.line[1] + 24, fitted(words, 11.5, at.room), at.anchor])
    if (named.length > 1) {
      const label = ticker(`l${seat}`, named, loop, still, text => `<text class="feltink" x="${at.x}" y="${place.label[1]}" font-size="${fitted(text, 13, at.room)}" text-anchor="${at.anchor}">${text}</text>`)
      style += label.style
      felt += label.body
      noteTicker(`${POKER.names[seat]}'s hand`, "felt", named, loop, words => [at.x, place.label[1], fitted(words, 13, at.room), at.anchor])
    }
  }
  // Your hand, named as each street turns.
  {
    const keys: [number, string][] = [[0, ""]]
    for (const { at, play } of hands) {
      for (const [when, words] of play.yours) keys.push([at + when, words])
      keys.push([at + (play.gone[YOU] ?? play.collect), ""])
    }
    const yours = ticker("yh", keys, loop, still, text => pill(text, SEATS[YOU].label[1], 13, 190))
    style += yours.style
    felt += yours.body
    notePills("your hand", keys, loop, SEATS[YOU].label[1], 13, 190)
  }
  // The dealer's button, held at its seat through each hand and moved on between hands.
  {
    const ways: Way[] = hands.flatMap(({ at, play }) => {
      const [x, y] = BUTTON_AT[play.button] ?? BUTTON_AT[0]
      note({ what: "the dealer's button", kind: "solid", side: "felt", x: x - 11, y: y - 11, w: 22, h: 22, from: at, to: at + play.length })
      return [[at, x, y] as const, [at + play.length, x, y] as const]
    })
    if (ways.length) felt += piece(ways, [[0, 1]], `<circle r="11" fill="#fffdf6" stroke="#0000003a"/><text y="5" font-size="13" text-anchor="middle" fill="#1c1b20">D</text>`)
  }
  // The right gutter: the nameplates, each hand's result, and the end of the table.
  const timeline: { at: number; stacks: number[] }[] = [{ at: 0, stacks: showing.start.stacks.slice() }]
  const outs: Out[] = []
  showing.start.places.forEach((place, seat) => {
    if (place > 1) outs.push([0, seat, place])
  })
  let banners = ""
  for (const { at, play } of hands) {
    const settled = at + play.settle + 0.6
    // the stacks as each bet leaves them, then as the pot is won
    for (const step of play.stacks) timeline.push({ at: at + step.at, stacks: step.stacks.slice() })
    timeline.push({ at: settled, stacks: play.after.slice() })
    play.places.forEach((place, seat) => {
      if (place > 1 && !((play.before[seat] ?? 0) === 0)) outs.push([settled, seat, place])
    })
    const won = play.pots.filter(pot => !pot.returned)
    const main = won[0]
    if (main !== undefined) {
      const words = `${settledWords(POKER.names, YOU, main.winners, main.amount, main.description || "the rest folded")}${won.length > 1 ? " · and a side pot" : ""}`
      const look = stepped(`r${next()}`, [[0, 0], [at + play.settle, 1], [at + play.length, 0]], loop, still)
      style += look.style
      banners += `<g class="${look.className}" opacity="${look.opacity}"><rect x="12" y="364" width="276" height="26" rx="13" fill="#e2b23e"/><text x="150" y="382" font-size="${fitted(words, 12.5, 262)}" text-anchor="middle" fill="#2b2010">${words}</text></g>`
      noteWords("the result", "words", words, 150, 382, fitted(words, 12.5, 262), "middle", at + play.settle, at + play.length)
    }
  }
  timeline.push({ at: loop, stacks: showing.end.stacks.slice() })
  const plates = nameplates("n", POKER.names, plateColumn(HOLDEM_SEATS), timeline, loop, still, YOU, outs, PLATE_SCALE)
  style += plates.style
  // The hand and its blinds, under the nameplates.
  const blinds = ticker("bl", hands.length ? hands.map(({ at, play }) => [at, `Hand ${play.hand} · blinds ${play.small}/${play.big}`] as [number, string]) : [[0, ""]], loop, still, text => `<text x="150" y="319" font-size="14" text-anchor="middle" fill="#f4efdd">${text}</text>`)
  style += blinds.style
  noteTicker("the hand", "words", hands.map(({ at, play }) => [at, `Hand ${play.hand} · blinds ${play.small}/${play.big}`] as [number, string]), loop, () => [150, 319, 14, "middle"])
  // on a dark strip, as the nameplates are, so it reads on the room in either look
  blinds.body = `<rect x="40" y="302" width="220" height="24" rx="12" fill="#2a1f15"/>${blinds.body}`
  let ending = ""
  const lastHand = hands[hands.length - 1]
  if (showing.over && lastHand !== undefined) {
    const winner = showing.end.stacks.findIndex(stack => stack > 0)
    const places = showing.end.places.map((place, seat) => (seat === winner ? 1 : place))
    const knocked = places.filter(place => place > 1).length
    const headline = winner === YOU ? `You win the table! ${plural(showing.end.stacks[YOU] ?? 0)} chips` : `${POKER.names[winner] ?? ""} wins the table · you finished ${ordinal(places[YOU] || 2)}`
    const party = celebration("p", lastHand.at + lastHand.play.length, loop - 0.5, [headline, `${showing.end.hand} hands · ${knocked} knocked out`, standingsText(POKER.names, places, showing.end.stacks, winner)], loop, still, winner === YOU)
    style += party.style
    ending = party.body
  }
  // A new table says so before its first hand.
  if (showing.fresh) {
    const look = stepped("ng", [[0, 1], [firstHand?.at ?? 2, 0]], loop, still)
    style += look.style
    felt += `<g class="${look.className}" opacity="${look.opacity}"><rect x="60" y="395" width="180" height="24" rx="12" fill="#00000055"/><text x="150" y="412" font-size="13" text-anchor="middle" fill="#f4efdd">New game · 1,000 chips each</text></g>`
    note({ what: "New game", kind: "text", side: "felt", x: 60, y: 395, w: 180, h: 24, from: 0, to: firstHand?.at ?? 2 })
  }
  note({ what: "the deck", kind: "solid", side: "felt", x: DECK.x, y: DECK.y, w: CARD_W, h: CARD_H, from: 0, to: loop })
  const table =
    `<rect class="rail" x="10" y="58" width="280" height="644" rx="140"/><rect class="railhi" x="17" y="65" width="266" height="630" rx="133"/>` +
    `<rect class="felt" x="26" y="74" width="248" height="612" rx="124"/>` +
    `<rect class="line" x="52" y="150" width="196" height="460" rx="98" fill="none" stroke-width="2" stroke-dasharray="6 8"/>` +
    `<g transform="translate(${DECK.x} ${DECK.y})"><rect class="shade" x="3" y="4" width="${CARD_W}" height="${CARD_H}" rx="4"/>${cardBack(CARD_W, CARD_H)}</g>`
  return frame(style, "left", `${table}${felt}`, { window: POKER_WINDOW, words: `${plates.body}${blinds.body}${banners}${ending}` })
}

// A showing of the backdrop's table, drawn, and where the table stands after
// it: as many of the hands played as fit the size the app takes.
export function drawHoldem(seed: number, start?: HoldemTable): { svg: string; end: HoldemTable; over: boolean } {
  const played = playHoldemShowing(seed, start)
  for (let count = played.hands.length; count >= 1; count--) {
    const showing = cutHoldem(played, count)
    const svg = holdemDrawing(showing)
    if (count === 1 || svgSize(svg) < DRAWN_BUDGET) return { svg, end: showing.end, over: showing.over }
  }
  return { svg: holdemDrawing(played), end: played.end, over: played.over }
}

// The size the app counts once it writes a drawing out again (hooks/showings.ts's rewritten).
const svgSize = (svg: string): number =>
  svg.replace(/<([a-zA-Z]+)([^<>]*?)\/>/g, "<$1$2></$1>").replace(/#([0-9a-fA-F]{6})\b/g, (_, hex: string) => `rgb(${parseInt(hex.slice(0, 2), 16)}, ${parseInt(hex.slice(2, 4), 16)}, ${parseInt(hex.slice(4, 6), 16)})`).length
// Under hooks/showings.ts's DRAWN_LIMIT, with room to spare.
const DRAWN_BUDGET = 110_000


// ---------- Blackjack ----------

// You and Ada each play the house from a six-deck shoe, by the rules of
// hooks/play/cards.ts: the dealer peeks, stands on every 17 and pays 3 to 2.
// Each player bets the table minimum (twice it on a high count) and plays
// basic strategy, except that a pair plays as its total, since each seat has
// room for one hand. The table is a real one played on across showings, the
// minimum rising on Play's schedule (tableMinimum); a player who cannot meet
// it is out, and the last who can wins the table. Your total and the dealer's
// change as each card lands, and a Hi-Lo count follows every card that shows.
const BJ_LOOP = 44
const BJ_W = 34
const BJ_H = 48
const BJ_NAMES = ["YOU", "Ada"]
// The most rounds a showing plays; three fit its loop.
const BJ_ROUNDS = 3
// The shoe, the discards and your spot sit a little in from the rail, inside
// the window the left gutter shows (BJ_WINDOW); the nameplates and the end of
// a table are drawn in the right gutter.
const SHOE = { x: 222, y: 120 }
const DISCARD = { x: 44, y: 120 }
const BJ_WINDOW = [38, 108, 234, 586] as const

export type BjShown = { minimum: number; dealer: number[]; hands: BjHand[]; reshuffled: boolean }
export type BlackjackStory = { start: BlackjackTable; fresh: boolean; rounds: BjShown[]; stacks: number[]; outAfter: number[]; places: number[]; winner: number; over: boolean; end: BlackjackTable }

// What the next showing deals from: the stacks, the rounds played (the
// minimum follows them), the shoe as it stands, and each seat's place.
export type BlackjackTable = { kind: "blackjack"; stacks: number[]; round: number; shoe: number[]; places: number[] }

export function blackjackTableOf(value: unknown): BlackjackTable | undefined {
  if (value === null || typeof value !== "object") return undefined
  const table = value as Partial<BlackjackTable>
  const counts = (list: unknown, length: number, most: number): list is number[] => Array.isArray(list) && list.length === length && list.every(each => typeof each === "number" && Number.isInteger(each) && each >= 0 && each <= most)
  if (table.kind !== "blackjack" || !counts(table.stacks, BJ_NAMES.length, 1e9) || !counts(table.places, BJ_NAMES.length, BJ_NAMES.length) || !counts(table.shoe, 52, 6)) return undefined
  if (typeof table.round !== "number" || !Number.isInteger(table.round) || table.round < 0) return undefined
  if (table.stacks.filter(stack => stack >= tableMinimum(table.round ?? 0)).length < 2) return undefined
  return { kind: "blackjack", stacks: table.stacks.slice(), round: table.round, shoe: table.shoe.slice(), places: table.places.slice() }
}

// The bot's play with the split left out: the hand reads as already split, so
// a pair plays as its total.
const unsplit = (table: Blackjack, seat: number): BjAction => blackjackBot({ ...table, hands: table.hands.map((hand, index) => (index === table.active ? { ...hand, split: true } : hand)) }, seat)

export function blackjackStory(seed: number, start?: BlackjackTable): BlackjackStory {
  const rng = makeRng(seed)
  const first: BlackjackTable = start ?? { kind: "blackjack", stacks: BJ_NAMES.map(() => STACK), round: 0, shoe: freshShoe(), places: BJ_NAMES.map(() => 0) }
  let table: Blackjack = { ...newBlackjack(STACK, BJ_NAMES), stacks: first.stacks.slice(), round: first.round, shoe: first.shoe.slice() }
  const rounds: BjShown[] = []
  // The round after which each seat could not meet the next minimum (-1 while it can).
  const outAfter = BJ_NAMES.map(() => -1)
  for (let round = 0; round < BJ_ROUNDS; round++) {
    const minimum = tableMinimum(table.round)
    table = { ...table, minimum, phase: "bet", bets: BJ_NAMES.map(() => 0) }
    for (const seat of bettors(table)) {
      const stack = table.stacks[seat] ?? 0
      table = placeBet(table, seat, Math.max(minimum, Math.min(stack - (stack % MINIMUM_BET), blackjackBotBet(table, seat))), rng)
    }
    for (let guard = 0; guard < 40 && table.phase === "play"; guard++) {
      const seat = table.hands[table.active]?.seat ?? 0
      table = decide(table, seat, unsplit(table, seat), rng)
    }
    const settled = table.lastRound
    if (!settled) break
    rounds.push({ minimum, dealer: settled.dealer, hands: settled.hands, reshuffled: settled.reshuffled })
    const next = tableMinimum(table.round)
    table.stacks.forEach((stack, seat) => {
      if (stack < next && outAfter[seat] === -1) outAfter[seat] = round
    })
    if (table.stacks.filter(stack => stack >= next).length <= 1) break
  }
  const stacks = table.stacks.slice()
  const next = tableMinimum(table.round)
  const able = stacks.map((_, seat) => seat).filter(seat => (stacks[seat] ?? 0) >= next)
  const over = able.length <= 1
  // As Play decides it: the one who can still bet, else the most chips, else the house.
  const most = Math.max(...stacks)
  const winner = !over ? -1 : able.length === 1 ? (able[0] ?? -1) : stacks.filter(stack => stack === most).length === 1 ? stacks.indexOf(most) : -1
  const order = stacks.map((_, seat) => seat).sort((a, b) => Number(b === winner) - Number(a === winner) || (stacks[b] ?? 0) - (stacks[a] ?? 0) || a - b)
  // Still going, both can bet, so nobody has a place yet.
  const places = over ? stacks.map((_, seat) => order.indexOf(seat) + 1) : stacks.map(() => 0)
  const end: BlackjackTable = { kind: "blackjack", stacks, round: table.round, shoe: table.shoe.slice(), places }
  return { start: first, fresh: start === undefined, rounds, stacks, outAfter, places, winner, over, end }
}

function blackjackScene(seed?: number): string {
  return drawBlackjack(seed ?? OWN_SEED).svg
}

export function drawBlackjack(seed: number, start?: BlackjackTable): { svg: string; end: BlackjackTable; over: boolean } {
  const story = blackjackStory(seed, start)
  const loop = BJ_LOOP
  let style = ""
  let cards = ""
  const spots = [
    { x: 42, y: 540, label: 76, bet: 76 },
    { x: 160, y: 540, label: 190, bet: 194 },
  ] as const
  const tray = [150, 92] as const
  const rack = (x: number) => [x, 746] as const
  type Deal = { card: number; time: number; to: [number, number]; flip: boolean; flipAt?: number; sweep: number }
  type Bet = { color: string; spot: readonly [number, number]; from: readonly [number, number]; placed: number; end: readonly [number, number]; endAt: number; seat: number; paid?: boolean; amount: number; quiet?: boolean }
  const deals: Deal[] = []
  const bets: Bet[] = []
  const totals: [number, string][][] = [[[0, ""]], [[0, ""]], [[0, ""]]]
  const minimums: [number, string][] = []
  const roundStarts: number[] = []
  const outs: Out[] = []
  story.start.places.forEach((place, seat) => {
    if (place > 1) outs.push([0, seat, place])
  })
  let still = 0
  // A new table says so before its first round.
  let time = story.fresh ? 2.5 : 0.5
  story.rounds.forEach((round, number) => {
    const start = time
    minimums.push([start, `Round ${story.start.round + number + 1} · table minimum ${plural(round.minimum)}`])
    roundStarts.push(start)
    const peeked = round.dealer.length === 2 && handTotal(round.dealer).total === 21
    // The deal: each player's first card, the dealer's up card, the second
    // cards, then the hole card face down.
    let at = start + 0.9
    // When each card of this round shows, for the totals: a face-up card a
    // moment after it lands, the hole card when the dealer turns it.
    const cardShows = new Map<BjHand, number[]>()
    const dealerShows: number[] = []
    const seatCard = (hand: BjHand, index: number, when: number) => {
      const spot = spots[hand.seat] ?? spots[0]
      // a long hand's fan closes up so its last card stays in the seat's column, inside the window
      const room = hand.seat === 0 ? 80 : 76
      const step = Math.min(12, room / Math.max(1, hand.cards.length - 1))
      deals.push({ card: hand.cards[index] ?? 0, time: when, to: [spot.x + index * step, spot.y - index * 22], flip: true, sweep: 0 })
      cardShows.set(hand, [...(cardShows.get(hand) ?? []), when + 0.7])
    }
    const dealerAt = (index: number): [number, number] => {
      const step = round.dealer.length <= 4 ? 42 : Math.floor(134 / (round.dealer.length - 1))
      // below the shoe's box, so a fourth or fifth card clears it
      return [104 + index * step, 178]
    }
    for (const hand of round.hands) {
      seatCard(hand, 0, at)
      at += 0.4
    }
    deals.push({ card: round.dealer[0] ?? 0, time: at, to: dealerAt(0), flip: true, sweep: 0 })
    dealerShows.push(at + 0.7)
    at += 0.4
    for (const hand of round.hands) {
      seatCard(hand, 1, at)
      at += 0.4
    }
    const hole = { card: round.dealer[1] ?? 0, time: at, to: dealerAt(1), flip: false, flipAt: 0, sweep: 0 }
    deals.push(hole)
    let cursor = at + 0.7
    // Then each player's hits, or the one card of a double.
    const doubledAt = new Map<BjHand, number>()
    if (!peeked) {
      for (const hand of round.hands) {
        for (let index = 2; index < hand.cards.length; index++) {
          cursor += 0.9
          seatCard(hand, index, cursor)
          if (hand.doubled) doubledAt.set(hand, cursor - 0.3)
        }
      }
    }
    // The dealer turns the hole card and draws to 17.
    hole.flipAt = cursor + 0.6
    dealerShows.push(hole.flipAt + 0.2)
    cursor = hole.flipAt + 0.3
    for (let index = 2; index < round.dealer.length; index++) {
      cursor += 0.9
      deals.push({ card: round.dealer[index] ?? 0, time: cursor, to: dealerAt(index), flip: true, sweep: 0 })
      dealerShows.push(cursor + 0.7)
    }
    const settle = cursor + 1
    const home = settle + 1.8
    const sweep = home + 0.2
    for (let index = deals.length - 1; index >= 0 && (deals[index]?.sweep ?? 1) === 0; index--) {
      const deal = deals[index]
      if (deal) deal.sweep = sweep
    }
    // The still: the first round settled, lost chips in the tray, won ones paid.
    if (number === 0) still = settle + 1.1
    // Totals as players read them (soft while an ace counts 11), live with each
    // card, until the cards are swept.
    // At the settle the total gives way to the result, in the same pill.
    for (const hand of round.hands) {
      const keys = totals[hand.seat] ?? []
      ;(cardShows.get(hand) ?? []).forEach((when, index) => keys.push([when, totalText(hand.cards.slice(0, index + 1))]))
      keys.push([settle, hand.outcome === "blackjack" ? "BLACKJACK" : hand.outcome.toUpperCase()])
      keys.push([sweep + 0.5, ""])
    }
    const dealerKeys = totals[2] ?? []
    dealerShows.forEach((when, index) => dealerKeys.push([when, `Dealer ${totalText(round.dealer.slice(0, index + 1))}`]))
    dealerKeys.push([sweep + 0.5, ""])
    // Bets: a stack onto each circle, a second for a double; the dealer pays a
    // matching stack beside each winner and takes each loser's; then every
    // chip goes home.
    for (const hand of round.hands) {
      const spot = spots[hand.seat] ?? spots[0]
      const stake = hand.doubled ? hand.bet / 2 : hand.bet
      const lost = hand.payout === 0
      const end = lost ? tray : rack(spot.bet)
      const endAt = lost ? settle + 0.2 : home
      const color = CHIP_COLORS[(number + hand.seat) % CHIP_COLORS.length] ?? "#c8323e"
      bets.push({ color, spot: [spot.bet, 664], from: rack(spot.bet), placed: start + 0.3, end, endAt, seat: hand.seat, amount: stake })
      // a double's second stack beside the first, the same amount, so no second label
      const doubled = doubledAt.get(hand)
      if (doubled !== undefined) bets.push({ color, spot: [spot.bet - 20, 664], from: rack(spot.bet - 20), placed: doubled, end, endAt, seat: hand.seat, amount: stake, quiet: true })
      // the dealer's payment just above the bet, its amount on its own row
      if (hand.payout > hand.bet) bets.push({ color: CHIP_COLORS[2] ?? "", spot: [spot.bet, 636], from: tray, placed: settle, end: rack(spot.bet), endAt: home, seat: hand.seat, paid: true, amount: hand.payout - hand.bet })
    }
    // Who could not meet the next minimum is out once the chips are home.
    story.outAfter.forEach((after, seat) => {
      if (after === number && seat !== story.winner) outs.push([home + 0.6, seat, story.places[seat] || 2])
    })
    time = sweep + 1.2
  })
  // Each card's moment: it lands, turns over (the hole card when the dealer
  // plays), and is swept to the discard tray with the round.
  const shows = (deal: Deal) => (deal.flip ? deal.time + 0.5 : (deal.flipAt ?? 0)) + 0.2
  deals.forEach((deal, index) => {
    const ways: Way[] = [[0, SHOE.x, SHOE.y], [deal.time, SHOE.x, SHOE.y], [deal.time + 0.5, deal.to[0], deal.to[1]]]
    const out = deal.sweep + (index % 11) * 0.08
    ways.push([out, deal.to[0], deal.to[1]], [out + 0.6, DISCARD.x, DISCARD.y], [loop, DISCARD.x, DISCARD.y])
    const flips = [deal.flip ? deal.time + 0.5 : (deal.flipAt ?? 0), out + 0.6]
    note({ what: "a card", kind: "solid", side: "felt", x: deal.to[0], y: deal.to[1], w: BJ_W, h: BJ_H, from: deal.time + 0.5, to: out })
    const made = movingCard({ id: `j${index}`, card: deal.card, aceLow: true, w: BJ_W, h: BJ_H, ways, flips, up: false, opacity: [[0, 0], [deal.time, 1], [out + 0.65, 0]] }, loop, still)
    style += made.style
    cards += made.body
  })
  const pill = (x: number, y: number, fill: string) => (text: string) =>
    `<rect x="${num(x - text.length * 4 - 10)}" y="${y - 15}" width="${num(text.length * 8 + 20)}" height="20" rx="10" fill="#00000066"/><text x="${x}" y="${y}" font-size="14" text-anchor="middle" fill="${fill}">${text}</text>`
  // the pills' boxes, as pill() draws them
  const notePill = (what: string, keys: readonly (readonly [number, string])[], x: number, y: number) => {
    const sorted = [...keys].sort((a, b) => a[0] - b[0])
    sorted.forEach(([from, words], index) => {
      if (words !== "") note({ what: `${what}: ${words}`, kind: "text", side: "felt", x: x - words.length * 4 - 10, y: y - 15, w: words.length * 8 + 20, h: 20, from, to: sorted[index + 1]?.[0] ?? loop })
    })
  }
  notePill("your total", totals[0] ?? [], 88, 610)
  notePill("Ada's total", totals[1] ?? [], 210, 610)
  notePill("the dealer's total", totals[2] ?? [], 150, 250)
  noteTicker("the minimum", "felt", minimums, loop, () => [150, 364, 11, "middle"])
  const tickers = [
    ticker("yt", totals[0] ?? [], loop, still, pill(88, 610, "#ffd866")),
    ticker("at", totals[1] ?? [], loop, still, pill(210, 610, "#f4efdd")),
    ticker("dt", totals[2] ?? [], loop, still, pill(150, 250, "#f4efdd")),
    ticker("mn", minimums.length ? minimums : [[0, ""]], loop, still, text => `<text class="feltdim" x="150" y="364" font-size="11" text-anchor="middle">${text}</text>`),
  ]
  let words = ""
  // The Hi-Lo count: +1 for two to six, -1 for tens and aces, kept from the
  // shoe as the table left it, and again from nothing at a new shoe; the true
  // count is per deck left in it.
  const sign = (value: number) => (value > 0 ? `+${value}` : value < 0 ? `−${-value}` : "0")
  let runningCount = hiLo(story.start.shoe).running
  let left = shoeSize(story.start.shoe)
  const countKeys: [number, string][] = [[0, `Hi-Lo count ${sign(runningCount)} · true ${sign(hiLo(story.start.shoe).trueCount)}`]]
  const newShoes = story.rounds.map((round, number) => (round.reshuffled ? (roundStarts[number] ?? 0) : -1)).filter(when => when >= 0)
  const seen = [...deals.map(deal => [shows(deal), deal.card] as const), ...newShoes.map(when => [when, -1] as const)].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  for (const [when, card] of seen) {
    if (card < 0) {
      runningCount = 0
      left = 6 * 52
      countKeys.push([when, "Hi-Lo count 0 · true 0 · new shoe"])
      continue
    }
    runningCount += hiLoTag(card)
    left -= 1
    countKeys.push([when, `Hi-Lo count ${sign(runningCount)} · true ${sign(Math.trunc(runningCount / Math.max(0.5, left / 52)))}`])
  }
  tickers.push(ticker("hc", countKeys, loop, still, text => `<text class="feltink" x="150" y="346" font-size="12" text-anchor="middle">${text}</text>`))
  noteTicker("the count", "felt", countKeys, loop, () => [150, 346, 12, "middle"])
  for (const made of tickers) {
    style += made.style
    words += made.body
  }
  let chips = ""
  const moves: [number, number, number][] = []
  bets.forEach((bet, index) => {
    const ways: Way[] = [[0, bet.from[0], bet.from[1]], [bet.placed, bet.from[0], bet.from[1]], [bet.placed + 0.5, bet.spot[0], bet.spot[1]]]
    ways.push([bet.endAt, bet.spot[0], bet.spot[1]], [bet.endAt + 0.6, bet.end[0], bet.end[1]], [loop, bet.end[0], bet.end[1]])
    // A player's stack drops as a bet leaves it, and grows as its chips come home.
    if (!bet.paid) moves.push([bet.placed, bet.seat, -bet.amount])
    if (bet.end !== tray) moves.push([bet.endAt + 0.6, bet.seat, bet.amount])
    const id = `k${index}`
    note({ what: "chips", kind: "solid", side: "felt", x: bet.spot[0] - 8, y: bet.spot[1] - 14, w: 16, h: 22, from: bet.placed + 0.5, to: bet.endAt })
    if (!bet.quiet) noteWords("a bet", "felt", plural(bet.amount), bet.spot[0] + 12, bet.spot[1] + 4, 11, "start", bet.placed + 0.5, bet.endAt)
    const look = stepped(id, [[0, 0], [bet.placed, 1], [bet.endAt + 0.6, 0]], loop, still)
    style += look.style + keyframes(`m${id}`, moveKeys(ways), loop) + `.m${id}{animation:m${id} ${loop}s ease-in-out infinite}`
    const [x, y] = wayAt(ways, still)
    chips += `<g class="${look.className}" opacity="${look.opacity}"><g class="m${id}" transform="translate(${num(x)} ${num(y)})">${stack(0, 0, bet.color, bet.amount > 500 ? 6 : 3)}${bet.quiet ? "" : `<text x="12" y="4" font-size="11" fill="#f4efdd">${plural(bet.amount)}</text>`}</g></g>`
  })
  const plates = nameplates("n", BJ_NAMES, plateColumn(2), stacksFrom(story.start.stacks, moves, loop), loop, still, 0, outs, PLATE_SCALE)
  style += plates.style
  // The end of the table, as Play ends one: who won it and the standings,
  // confetti only when you won it. A showing mid-table just ends its round.
  let party = { style: "", body: "" }
  if (story.over) {
    const knocked = story.places.filter(place => place > 1).length
    const lines = [
      story.winner === 0 ? `You win the table! ${plural(story.stacks[0] ?? 0)} chips` : story.winner > 0 ? `Ada wins the table · you finished ${ordinal(story.places[0] || 2)}` : "The house wins the table",
      `${story.end.round} rounds · ${knocked} knocked out`,
      standingsText(BJ_NAMES, story.places, story.stacks, story.winner),
    ]
    // Over the Hi-Lo count and the minimum, below the table's printed rules.
    // to the loop's end: the next showing is a new table
    party = celebration("p", Math.min(time, loop - 4), loop - 0.3, lines, loop, still, story.winner === 0, 330)
    style += party.style
  }
  let fresh = { style: "", body: "" }
  if (story.fresh) {
    const look = stepped("ng", [[0, 1], [2.3, 0]], loop, still)
    fresh = { style: look.style, body: `<g class="${look.className}" opacity="${look.opacity}"><rect x="60" y="385" width="180" height="24" rx="12" fill="#00000055"/><text x="150" y="402" font-size="13" text-anchor="middle" fill="#f4efdd">New game · 1,000 chips each</text></g>` }
    note({ what: "New game", kind: "text", side: "felt", x: 60, y: 385, w: 180, h: 24, from: 0, to: 2.3 })
    style += fresh.style
  }
  let trayChips = ""
  for (let column = 0; column < 6; column++) trayChips += `<rect x="${102 + column * 16}" y="80" width="12" height="26" rx="3" fill="${CHIP_COLORS[column % 4]}"/>`
  // what stays put: the rules printed on the felt, the shoe, the discards and the dealer's tray
  noteWords("the rules", "felt", "BLACKJACK PAYS 3 TO 2", 150, 300, 15 * 1.1, "middle", 0, loop)
  noteWords("the rules", "felt", "Dealer stands on all 17s", 150, 322, 12, "middle", 0, loop)
  note({ what: "the shoe", kind: "solid", side: "felt", x: SHOE.x - 6, y: SHOE.y - 12, w: BJ_W + 16, h: BJ_H + 16, from: 0, to: loop })
  const table =
    `<path class="rail" d="M10 64H290V420A140 300 0 0 1 10 420Z"/><path class="railhi" d="M17 70H283V420A133 292 0 0 1 17 420Z"/>` +
    `<path class="felt" d="M26 78H274V420A124 282 0 0 1 26 420Z"/>` +
    `<rect x="96" y="76" width="108" height="34" rx="4" fill="#2a1f15"/>${trayChips}` +
    `<g transform="translate(${SHOE.x - 6} ${SHOE.y - 12})"><rect width="${BJ_W + 16}" height="${BJ_H + 16}" rx="6" fill="#2a1f15"/></g>` +
    `<g transform="translate(${SHOE.x} ${SHOE.y})">${cardBack(BJ_W, BJ_H)}</g>` +
    `<rect x="${DISCARD.x - 6}" y="${DISCARD.y - 8}" width="${BJ_W + 12}" height="${BJ_H + 16}" rx="6" fill="#2a1f15" opacity=".6"/>` +
    `<text class="feltdim" x="150" y="300" font-size="15" text-anchor="middle" letter-spacing="1">BLACKJACK PAYS 3 TO 2</text>` +
    `<text class="feltdim" x="150" y="322" font-size="12" text-anchor="middle">Dealer stands on all 17s</text>` +
    `<circle class="line" cx="87" cy="664" r="30" fill="none" stroke-width="2"/><circle class="line" cx="205" cy="664" r="30" fill="none" stroke-width="2"/>`
  const body = `${table}${chips}${cards}${words}${fresh.body}`
  return { svg: frame(style, "left", body, { window: BJ_WINDOW, words: `${plates.body}${party.body}` }), end: story.end, over: story.over }
}

export const playBlackjackShowing = (seed: number, start?: BlackjackTable): { hands: BjShown[]; end: BlackjackTable; over: boolean } => {
  const story = blackjackStory(seed, start)
  return { hands: story.rounds, end: story.end, over: story.over }
}

// ---------- Teen Patti ----------

// Three-card poker for play chips: a boot from everyone, blind and seen
// players (a blind bet is half a seen one), packs, sideshows and shows. You
// play the bottom seat: your cards turn over, named, once you see them. The
// table's convention: A-K-Q is the top sequence, A-2-3 the next.
const TEEN_LOOP = 64
const TEEN_W = 34
const TEEN_H = 48
const TEEN = { names: ["Ada", "Bao", "YOU", "Dev"] }
const TEEN_YOU = 2
// The side seats' three cards sit side by side inside the window the left
// gutter shows (as at the hold'em table); the nameplates are drawn in the right.
const TEEN_SEATS = [
  { plate: [150, 96], cards: [93, 116], word: [150, 182], status: [150, 196] },
  { plate: [228, 432], cards: [152, 446], word: [203, 512], status: [203, 526] },
  { plate: [150, 664], cards: [93, 572], word: [150, 638], status: [150, 548] },
  { plate: [72, 432], cards: [38, 446], word: [93, 512], status: [93, 526] },
] as const
const TEEN_DECK = { x: 133, y: 228 }
const TEEN_POT = [150, 372] as const

// The scene's own file and its variants: a showing from a new table.
function teenPattiScene(seed?: number): string {
  return drawTeen(seed ?? OWN_SEED).svg
}

// ---------- Teen Patti, round by round ----------

// As at the hold'em table: a real table played on across showings, every
// round normal, each seat by the same bot (teenBot), the boot doubling every
// five rounds as in Play. Your cards turn face up once you see them; a
// sideshow compares two hands in private and the lower packs; a show turns
// over only the hands still in. A showing plays the whole rounds that fit.
export type TeenTable = { kind: "teen"; coins: number[]; button: number; round: number; places: number[] }

const TEEN_SEATS_COUNT = 4
const TEEN_LAST = 61.5

export function teenTableOf(value: unknown): TeenTable | undefined {
  if (value === null || typeof value !== "object") return undefined
  const table = value as Partial<TeenTable>
  const counts = (list: unknown): list is number[] => Array.isArray(list) && list.length === TEEN_SEATS_COUNT && list.every(each => typeof each === "number" && Number.isInteger(each) && each >= 0)
  if (table.kind !== "teen" || !counts(table.coins) || !counts(table.places)) return undefined
  if (typeof table.button !== "number" || typeof table.round !== "number" || !Number.isInteger(table.round) || table.round < 0) return undefined
  if (table.coins.reduce((a, b) => a + b, 0) !== STACK * TEEN_SEATS_COUNT || table.coins.filter(coins => coins > 0).length < 2) return undefined
  return { kind: "teen", coins: table.coins.slice(), button: ((table.button % TEEN_SEATS_COUNT) + TEEN_SEATS_COUNT) % TEEN_SEATS_COUNT, round: table.round, places: table.places.slice() }
}

export type TeenPlay = {
  round: number
  boot: number
  button: number
  hands: number[][]
  dealt: number[][]
  gone: number[]
  seenAt: number
  acts: { at: number; seat: number; text: string }[]
  bets: { at: number; seat: number }[]
  shows: { seat: number; at: number }[]
  pots: { at: number; pot: number }[]
  stacks: { at: number; stacks: number[] }[]
  settle: number
  collect: number
  length: number
  pot: number
  winners: number[]
  description: string
  how: string
  before: number[]
  after: number[]
  places: number[]
}

function playTeenRound(table: TeenTable, rng: Rng): { play: TeenPlay; next: TeenTable } {
  const names = TEEN.names
  const base = newTeen(names, 0, table.coins, 0)
  let state: Teen = nextTeenRound({ ...base, coins: table.coins.slice(), button: table.button, round: table.round, committed: names.map(() => 0) })
  const before = table.coins.slice()
  const ahead = state.coins.map((coins, seat) => coins + (state.committed[seat] ?? 0))
  const acts: TeenPlay["acts"] = []
  const bets: TeenPlay["bets"] = []
  const shows: TeenPlay["shows"] = []
  const pots: TeenPlay["pots"] = []
  const stacks: TeenPlay["stacks"] = []
  const gone = names.map(() => -1)
  let t = 0
  // The boot from everyone still in.
  for (let seat = 0; seat < names.length; seat++) {
    if (!(state.inRound[seat] ?? false)) continue
    acts.push({ at: t, seat, text: state.said[seat] ?? "" })
    bets.push({ at: t, seat })
  }
  pots.push({ at: t + 0.5, pot: potOf(state) })
  stacks.push({ at: t, stacks: state.coins.slice() })
  t += 0.8
  state = dealTeen(state, rng)
  const order = seatsFromButton(state, seat => state.inRound[seat] ?? false)
  const dealt: number[][] = names.map(() => [])
  for (let card = 0; card < 3; card++) order.forEach((seat, index) => dealt[seat]?.push(t + (card * order.length + index) * 0.15))
  t += order.length * 0.45 + 0.3
  const hands = names.map((_, seat) => handOf(state, seat))
  let seenAt = -1
  for (let guard = 0; guard < 300 && state.phase !== "done" && state.phase !== "over"; guard++) {
    const seat = state.phase === "sideshow" ? state.asked : state.toAct
    if (seat < 0 || (state.phase !== "bet" && state.phase !== "sideshow")) break
    const chosen = teenBot(state, seat, rng, BACKDROP_SAMPLES)
    const move: TeenMove = legalTeen(state, seat, chosen) ? chosen : state.phase === "sideshow" ? { type: "answer", accept: false } : { type: "pack" }
    const paid = state.committed.slice()
    const packed = state.packed.slice()
    state = dealTeen(applyTeen(state, seat, move), rng)
    if (move.type === "see" && seat === TEEN_YOU) seenAt = t + 0.3
    state.said.forEach((text, each) => {
      if (each === seat || (text !== "" && (state.packed[each] ?? false) !== (packed[each] ?? false))) acts.push({ at: t, seat: each, text })
    })
    state.committed.forEach((amount, each) => {
      if (amount > (paid[each] ?? 0)) bets.push({ at: t, seat: each })
    })
    if (state.committed.some((amount, each) => amount > (paid[each] ?? 0))) stacks.push({ at: t, stacks: state.coins.slice() })
    state.packed.forEach((isPacked, each) => {
      if (isPacked && !(packed[each] ?? false)) gone[each] = t + 0.4
    })
    // once settled the engine has emptied the pot: it is what was won
    const pot = potOf(state) > 0 ? potOf(state) : (state.lastRound?.pot ?? 0)
    if (pot !== pots[pots.length - 1]?.pot) pots.push({ at: t + 0.5, pot })
    t += 0.85
    if (state.phase === "done" && state.lastRound?.how === "show") {
      for (const shown of state.showSeats.length ? state.showSeats : state.lastRound.winners) shows.push({ seat: shown, at: t })
      t += 1
    }
  }
  const settle = t
  t += 2.6
  const collect = t
  t += 0.9
  for (const seat of order) if (gone[seat] === -1) gone[seat] = collect
  const last = state.lastRound
  const after = state.coins.slice()
  const places = placesAfter(table.places, after.map(coins => coins === 0), ahead)
  const play: TeenPlay = {
    round: state.round,
    boot: state.boot,
    button: state.button,
    hands,
    dealt,
    gone,
    seenAt,
    acts,
    bets,
    shows,
    pots,
    stacks,
    settle,
    collect,
    length: t,
    pot: last?.pot ?? 0,
    winners: last?.winners ?? [],
    description: last?.description ?? "",
    how: last?.how ?? "",
    before,
    after,
    places,
  }
  return { play, next: { kind: "teen", coins: after, button: state.button, round: state.round, places } }
}

export type TeenShowing = { start: TeenTable; fresh: boolean; hands: { at: number; play: TeenPlay; after: TeenTable }[]; end: TeenTable; over: boolean }

export function playTeenShowing(seed: number, start?: TeenTable, most = 5): TeenShowing {
  const rng = makeRng(seed)
  const first = start ?? { kind: "teen", coins: TEEN.names.map(() => STACK), button: rng.int(TEEN_SEATS_COUNT), round: 0, places: TEEN.names.map(() => 0) }
  const hands: { at: number; play: TeenPlay; after: TeenTable }[] = []
  let table: TeenTable = first
  let time = start === undefined ? 3 : 1
  while (hands.length < most && table.coins.filter(coins => coins > 0).length > 1) {
    const { play, next } = playTeenRound(table, rng)
    if (hands.length > 0 && time + play.length > TEEN_LAST) break
    hands.push({ at: time, play, after: next })
    time += play.length + 0.6
    table = next
  }
  return { start: first, fresh: start === undefined, hands, end: table, over: table.coins.filter(coins => coins > 0).length <= 1 }
}

const cutTeen = (showing: TeenShowing, count: number): TeenShowing => {
  const hands = showing.hands.slice(0, count)
  const end = hands[hands.length - 1]?.after ?? showing.start
  return { ...showing, hands, end, over: end.coins.filter(coins => coins > 0).length <= 1 }
}

// The button left of the top and bottom seats' cards (a won pot rests right of them) and above the side seats', clear of their words.
const TEEN_BUTTON_AT = [[76, 140], [240, 430], [76, 596], [60, 430]] as const

function teenDrawing(showing: TeenShowing): string {
  const loop = TEEN_LOOP
  const hands = showing.hands
  const firstHand = hands[0]
  const still = Math.min(loop - 1, firstHand === undefined ? 1 : firstHand.at + firstHand.play.settle + 0.8)
  let style = ""
  let felt = ""
  let id = 0
  const next = () => (id++).toString(36)
  const piece = (ways: Way[], seen: [number, number][], inner: string) => {
    const name = next()
    const look = stepped(`v${name}`, seen, loop, still)
    style += look.style + keyframes(`w${name}`, moveKeys(ways), loop) + `.w${name}{animation:w${name} ${loop}s ease-in-out infinite}`
    const [x, y] = wayAt(ways, still)
    return `<g class="${look.className}" opacity="${look.opacity}"><g class="w${name}" transform="translate(${num(x)} ${num(y)})">${inner}</g></g>`
  }
  const face = (card: number, from: number, to: number) => {
    const look = stepped(`f${next()}`, [[0, 0], [from, 1], [to, 0]], loop, still)
    style += look.style
    return `<g class="${look.className}" opacity="${look.opacity}">${cardFace(card, false, TEEN_W, TEEN_H)}</g>`
  }
  const shade = `<rect class="shade" x="1.5" y="2.5" width="${TEEN_W}" height="${TEEN_H}" rx="3.4"/>`
  // Three card places a seat.
  for (let seat = 0; seat < TEEN_SEATS_COUNT; seat++) {
    const place = TEEN_SEATS[seat] ?? TEEN_SEATS[0]
    for (let index = 0; index < 3; index++) {
      const x = place.cards[0] + index * (TEEN_W + 2)
      const y = place.cards[1]
      const ways: Way[] = [[0, TEEN_DECK.x, TEEN_DECK.y]]
      const seen: [number, number][] = [[0, 0]]
      let faces = ""
      for (const { at, play } of hands) {
        const dealt = play.dealt[seat]?.[index]
        if (dealt === undefined) continue
        const out = at + (play.gone[seat] ?? play.collect)
        ways.push([at + dealt, TEEN_DECK.x, TEEN_DECK.y], [at + dealt + 0.35, x, y], [out, x, y], [out + 0.4, TEEN_DECK.x, TEEN_DECK.y])
        seen.push([at + dealt, 1], [out + 0.4, 0])
        note({ what: `${TEEN.names[seat]}'s card`, kind: "solid", side: "felt", x, y, w: TEEN_W, h: TEEN_H, from: at + dealt + 0.35, to: out })
        const card = play.hands[seat]?.[index] ?? 0
        const shown = play.shows.find(each => each.seat === seat)
        if (seat === TEEN_YOU && play.seenAt >= 0) faces += face(card, at + play.seenAt + index * 0.1, out)
        else if (shown !== undefined) faces += face(card, at + shown.at, out)
      }
      if (seen.length > 1) felt += piece(ways, seen, `${shade}${cardBack(TEEN_W, TEEN_H)}${faces}`)
    }
  }
  // Each seat's chips into the pot, bet by bet.
  for (let seat = 0; seat < TEEN_SEATS_COUNT; seat++) {
    const place = TEEN_SEATS[seat] ?? TEEN_SEATS[0]
    const from = [place.cards[0] + 56, place.cards[1] + 24] as const
    const ways: Way[] = [[0, from[0], from[1]]]
    const seen: [number, number][] = [[0, 0]]
    for (const { at, play } of hands) {
      for (const bet of play.bets.filter(each => each.seat === seat)) {
        ways.push([at + bet.at, from[0], from[1]], [at + bet.at + 0.5, TEEN_POT[0], TEEN_POT[1]], [at + bet.at + 0.55, from[0], from[1]])
        seen.push([at + bet.at, 1], [at + bet.at + 0.5, 0])
      }
    }
    if (seen.length > 1) felt += piece(ways, seen, stack(0, 0, CHIP_COLORS[seat] ?? "#c8323e", 2))
  }
  // The pot, and its slide to the winner.
  {
    const ways: Way[] = [[0, TEEN_POT[0], TEEN_POT[1]]]
    const seen: [number, number][] = [[0, 0]]
    const words: [number, string][] = [[0, ""]]
    for (const { at, play } of hands) {
      const [wx, wy] = TEEN_WON_AT[play.winners[0] ?? 0] ?? TEEN_WON_AT[0]
      ways.push([at + 0.6, TEEN_POT[0], TEEN_POT[1]], [at + play.settle + 0.2, TEEN_POT[0], TEEN_POT[1]], [at + play.settle + 0.8, wx, wy], [at + play.collect, wx, wy], [at + play.collect + 0.01, TEEN_POT[0], TEEN_POT[1]])
      seen.push([at + 0.6, 1], [at + play.collect, 0])
      note({ what: "the pot", kind: "solid", side: "felt", x: TEEN_POT[0] - 24, y: TEEN_POT[1] - 22, w: 48, h: 30, from: at + 0.6, to: at + play.settle + 0.2 })
      note({ what: "the pot won", kind: "solid", side: "felt", x: wx - 24, y: wy - 22, w: 48, h: 30, from: at + play.settle + 0.8, to: at + play.collect })
      // the pot's count as the bets come in
      for (const each of play.pots) words.push([at + each.at, `Pot ${plural(each.pot)}`])
      words.push([at + play.settle + 0.6, ""])
    }
    felt += piece(ways, seen, `${stack(-16, 0, CHIP_COLORS[0] ?? "", 4)}${stack(0, 0, CHIP_COLORS[1] ?? "", 5)}${stack(16, 0, CHIP_COLORS[2] ?? "", 4)}`)
    const count = ticker("pt", words, loop, still, text => `<text class="feltink" x="150" y="${TEEN_POT[1] + 28}" font-size="13" text-anchor="middle">${text}</text>`)
    style += count.style
    felt += count.body
    noteTicker("the pot's count", "felt", words, loop, () => [150, TEEN_POT[1] + 28, 13, "middle"])
  }
  // Words under each seat, the names of hands shown, and yours once seen.
  for (let seat = 0; seat < TEEN_SEATS_COUNT; seat++) {
    const place = TEEN_SEATS[seat] ?? TEEN_SEATS[0]
    const keys: [number, string][] = [[0, ""]]
    const named: [number, string][] = [[0, ""]]
    for (const { at, play } of hands) {
      for (const act of play.acts.filter(each => each.seat === seat)) keys.push([at + act.at, act.text])
      keys.push([at + play.settle, ""])
      const shown = play.shows.find(each => each.seat === seat)
      const yours = seat === TEEN_YOU && play.seenAt >= 0
      if (shown !== undefined || yours) named.push([at + (yours ? play.seenAt + 0.3 : (shown?.at ?? 0) + 0.2), describeThree(evaluateThree(play.hands[seat] ?? []))], [at + (play.gone[seat] ?? play.collect), ""])
    }
    // the side seats' words from their own edge inward, as at the hold'em table
    const at = WORDS_AT[seat] ?? WORDS_AT[0]
    const said = ticker(`s${seat}`, keys, loop, still, text => `<text class="feltdim" x="${at.x}" y="${place.status[1]}" font-size="${fitted(text, 11.5, at.room)}" text-anchor="${at.anchor}">${text}</text>`)
    style += said.style
    felt += said.body
    noteTicker(`${TEEN.names[seat]}'s words`, "felt", keys, loop, words => [at.x, place.status[1], fitted(words, 11.5, at.room), at.anchor])
    if (named.length > 1) {
      const label = ticker(`l${seat}`, named, loop, still, text => (seat === TEEN_YOU ? pill(text, place.word[1], 13, 190) : `<text class="feltink" x="${at.x}" y="${place.word[1]}" font-size="${fitted(text, 12, at.room)}" text-anchor="${at.anchor}">${text}</text>`))
      style += label.style
      felt += label.body
      if (seat === TEEN_YOU) notePills("your hand", named, loop, place.word[1], 13, 190)
      else noteTicker(`${TEEN.names[seat]}'s hand`, "felt", named, loop, words => [at.x, place.word[1], fitted(words, 12, at.room), at.anchor])
    }
  }
  // The dealer's button.
  {
    const ways: Way[] = hands.flatMap(({ at, play }) => {
      const [x, y] = TEEN_BUTTON_AT[play.button] ?? TEEN_BUTTON_AT[0]
      note({ what: "the dealer's button", kind: "solid", side: "felt", x: x - 11, y: y - 11, w: 22, h: 22, from: at, to: at + play.length })
      return [[at, x, y] as const, [at + play.length, x, y] as const]
    })
    if (ways.length) felt += piece(ways, [[0, 1]], `<circle r="11" fill="#fffdf6" stroke="#0000003a"/><text y="5" font-size="13" text-anchor="middle" fill="#1c1b20">D</text>`)
  }
  // The right gutter: nameplates, the round and its boot, each round's result, the end.
  const timeline: { at: number; stacks: number[] }[] = [{ at: 0, stacks: showing.start.coins.slice() }]
  const outs: Out[] = []
  showing.start.places.forEach((place, seat) => {
    if (place > 1) outs.push([0, seat, place])
  })
  let banners = ""
  for (const { at, play } of hands) {
    const settled = at + play.settle + 0.6
    // the coins as each bet leaves them, then as the pot is won
    for (const step of play.stacks) timeline.push({ at: at + step.at, stacks: step.stacks.slice() })
    timeline.push({ at: settled, stacks: play.after.slice() })
    play.places.forEach((place, seat) => {
      if (place > 1 && (play.before[seat] ?? 0) > 0) outs.push([settled, seat, place])
    })
    const words = settledWords(TEEN.names, TEEN_YOU, play.winners, play.pot, play.description || "the rest packed")
    const look = stepped(`r${next()}`, [[0, 0], [at + play.settle, 1], [at + play.length, 0]], loop, still)
    style += look.style
    banners += `<g class="${look.className}" opacity="${look.opacity}"><rect x="12" y="364" width="276" height="26" rx="13" fill="#e2b23e"/><text x="150" y="382" font-size="${fitted(words, 12.5, 262)}" text-anchor="middle" fill="#2b2010">${words}</text></g>`
    noteWords("the result", "words", words, 150, 382, fitted(words, 12.5, 262), "middle", at + play.settle, at + play.length)
  }
  timeline.push({ at: loop, stacks: showing.end.coins.slice() })
  const plates = nameplates("n", TEEN.names, plateColumn(TEEN_SEATS_COUNT), timeline, loop, still, TEEN_YOU, outs, PLATE_SCALE)
  style += plates.style
  const rounds = ticker("bo", hands.length ? hands.map(({ at, play }) => [at, `Round ${play.round} · boot ${play.boot}`] as [number, string]) : [[0, ""]], loop, still, text => `<text x="150" y="319" font-size="14" text-anchor="middle" fill="#f4efdd">${text}</text>`)
  style += rounds.style
  noteTicker("the round", "words", hands.map(({ at, play }) => [at, `Round ${play.round} · boot ${play.boot}`] as [number, string]), loop, () => [150, 319, 14, "middle"])
  rounds.body = `<rect x="40" y="302" width="220" height="24" rx="12" fill="#2a1f15"/>${rounds.body}`
  let ending = ""
  const lastHand = hands[hands.length - 1]
  if (showing.over && lastHand !== undefined) {
    const winner = showing.end.coins.findIndex(coins => coins > 0)
    const places = showing.end.places.map((place, seat) => (seat === winner ? 1 : place))
    const knocked = places.filter(place => place > 1).length
    const headline = winner === TEEN_YOU ? `You win the table! ${plural(showing.end.coins[TEEN_YOU] ?? 0)} chips` : `${TEEN.names[winner] ?? ""} wins the table · you finished ${ordinal(places[TEEN_YOU] || 2)}`
    const party = celebration("p", lastHand.at + lastHand.play.length, loop - 0.5, [headline, `${showing.end.round} rounds · ${knocked} knocked out`, standingsText(TEEN.names, places, showing.end.coins, winner)], loop, still, winner === TEEN_YOU)
    style += party.style
    ending = party.body
  }
  if (showing.fresh) {
    const look = stepped("ng", [[0, 1], [firstHand?.at ?? 2, 0]], loop, still)
    style += look.style
    felt += `<g class="${look.className}" opacity="${look.opacity}"><rect x="60" y="420" width="180" height="24" rx="12" fill="#00000055"/><text x="150" y="437" font-size="13" text-anchor="middle" fill="#f4efdd">New game · 1,000 chips each</text></g>`
    note({ what: "New game", kind: "text", side: "felt", x: 60, y: 420, w: 180, h: 24, from: 0, to: firstHand?.at ?? 2 })
  }
  // The table's rules, printed on the felt, and the deck.
  noteWords("the rules", "felt", "Trail › Pure sequence › Sequence", 150, 284, 10.5, "middle", 0, loop)
  noteWords("the rules", "felt", "› Color › Pair › High card", 150, 297, 10.5, "middle", 0, loop)
  noteWords("the rules", "felt", "A-K-Q tops, then A-2-3 · blind bets half", 150, 345, 10.5, "middle", 0, loop)
  note({ what: "the deck", kind: "solid", side: "felt", x: TEEN_DECK.x, y: TEEN_DECK.y, w: TEEN_W, h: TEEN_H, from: 0, to: loop })
  const rules =
    `<text class="feltdim" x="150" y="284" font-size="10.5" text-anchor="middle">Trail › Pure sequence › Sequence</text>` +
    `<text class="feltdim" x="150" y="297" font-size="10.5" text-anchor="middle">› Color › Pair › High card</text>` +
    `<text class="feltdim" x="150" y="345" font-size="10.5" text-anchor="middle">A-K-Q tops, then A-2-3 · blind bets half</text>`
  const table =
    `<rect class="rail" x="10" y="58" width="280" height="644" rx="140"/><rect class="railhi" x="17" y="65" width="266" height="630" rx="133"/>` +
    `<rect class="felt" x="26" y="74" width="248" height="612" rx="124"/>` +
    `<g transform="translate(${TEEN_DECK.x} ${TEEN_DECK.y})"><rect class="shade" x="3" y="4" width="${TEEN_W}" height="${TEEN_H}" rx="4"/>${cardBack(TEEN_W, TEEN_H)}</g>`
  return frame(style, "left", `${table}${rules}${felt}`, { window: POKER_WINDOW, words: `${plates.body}${rounds.body}${banners}${ending}` })
}

const TEEN_WON_AT = [[236, 150], [214, 410], [236, 600], [86, 410]] as const

export function drawTeen(seed: number, start?: TeenTable): { svg: string; end: TeenTable; over: boolean } {
  const played = playTeenShowing(seed, start)
  for (let count = played.hands.length; count >= 1; count--) {
    const showing = cutTeen(played, count)
    const svg = teenDrawing(showing)
    if (count === 1 || svgSize(svg) < DRAWN_BUDGET) return { svg, end: showing.end, over: showing.over }
  }
  return { svg: teenDrawing(played), end: played.end, over: played.over }
}

// ---------- Solitaire ----------

// The end of a real game: the first deal in the web version's numbering from
// `first` that the plain greedy player of its tests
// carries to a position where every card is face up and the stock and waste
// are empty, with at least thirty cards still out, so the rest plays itself.
export function endgame(first: number, count: number): { state: Klondike; deal: number } | undefined {
  const greedy = (state: Klondike): { next: Klondike; drew: boolean } | null => {
    const piles = state.tableau.map((_, index) => `t${index}`)
    for (const from of ["waste", ...piles]) if (canMove(state, from, 1, "f")) return { next: moveCards(state, from, 1, "f", 0), drew: false }
    for (const [index, pile] of state.tableau.entries()) {
      const bottom = cardsAt(state, `t${index}`, pile.up.length)?.[0] ?? 0
      if (!pile.up.length || (!pile.down.length && bottom % 13 === 12)) continue
      for (const to of piles) if (canMove(state, `t${index}`, pile.up.length, to)) return { next: moveCards(state, `t${index}`, pile.up.length, to, 0), drew: false }
    }
    for (const to of piles) if (canMove(state, "waste", 1, to)) return { next: moveCards(state, "waste", 1, to, 0), drew: false }
    return canDraw(state) ? { next: drawStock(state, 0), drew: true } : null
  }
  for (let seed = first; seed < first + count; seed++) {
    let state = newDeal(String(seed), 1)
    let idle = 0
    for (let steps = 0; !state.won && idle < 60 && steps < 3000 && !canFinish(state); steps++) {
      const step = greedy(state)
      if (!step) break
      state = step.next
      idle = step.drew ? idle + 1 : 0
    }
    const out = state.tableau.reduce((total, pile) => total + pile.up.length, 0)
    if (canFinish(state) && state.stock.length === 0 && state.waste.length === 0 && out >= 30) return { state, deal: seed }
  }
  return undefined
}

const SOL_LOOP = 34
const SOL_STILL = 0.5
const SOL_W = 36
const SOL_H = 50
const STEP_DOWN = 17
const pileX = (column: number) => 6 + column * 42
const TOP_Y = 24
const TABLE_Y = 96

// The first 240 deals with such an endgame whose finish fits the loop, found
// by searching from deal 1 (tests/showings.test.ts plays each one), so a new
// game takes a few milliseconds rather than a search.
export const ENDGAME_DEALS = [
  24, 60, 111, 213, 228, 241, 276, 283, 309, 312, 383, 388, 403, 532, 535, 547, 571, 573, 620, 681, 745, 777, 805, 825, 838, 844, 872, 918, 1059, 1171, 1190, 1200, 1257, 1275, 1369, 1390, 1462, 1504, 1631, 1647,
  1678, 1702, 1765, 1788, 1854, 1860, 1976, 1983, 1997, 2020, 2032, 2170, 2215, 2268, 2352, 2356, 2377, 2394, 2470, 2477, 2496, 2607, 2646, 2664, 2756, 2761, 2874, 2926, 2966, 3000, 3004, 3112, 3123, 3137, 3159, 3215,
  3223, 3259, 3295, 3349, 3359, 3440, 3534, 3563, 3624, 3636, 3680, 3704, 3711, 3777, 3786, 3813, 3899, 4022, 4083, 4148, 4182, 4336, 4350, 4410, 4435, 4439, 4446, 4494, 4498, 4515, 4707, 4722, 4737, 4740, 4769, 4919,
  5062, 5084, 5111, 5328, 5391, 5439, 5509, 5614, 5663, 5682, 5698, 5775, 5839, 5960, 5961, 5973, 5981, 6019, 6113, 6125, 6148, 6154, 6217, 6222, 6239, 6253, 6314, 6347, 6355, 6432, 6537, 6564, 6569, 6582, 6605, 6642,
  6665, 6787, 6795, 6818, 6821, 6917, 6954, 6993, 7072, 7114, 7144, 7177, 7201, 7207, 7252, 7257, 7318, 7353, 7380, 7381, 7386, 7388, 7465, 7565, 7662, 7758, 7796, 7800, 7817, 7823, 7856, 7883, 7884, 7906, 8058, 8103,
  8217, 8237, 8239, 8243, 8275, 8291, 8308, 8468, 8503, 8577, 8668, 8714, 8776, 8795, 8990, 8995, 9024, 9337, 9444, 9447, 9487, 9549, 9607, 9669, 9734, 9737, 9895, 10004, 10005, 10139, 10149, 10200, 10233, 10249,
  10259, 10276, 10283, 10291, 10319, 10439, 10565, 10591, 10598, 10609, 10647, 10655, 10701, 10733, 10911, 10940, 10966, 10977, 10996, 11048, 11049, 11090,
]

// The written scene is the first of them; a seed picks one.
function solitaireScene(seed?: number): string {
  const deal = seed === undefined ? 1 : (ENDGAME_DEALS[seed % ENDGAME_DEALS.length] ?? 1)
  const found = endgame(deal, 400)
  if (found === undefined) throw new Error("no endgame found")
  return solitaireOf(found.state)
}

// The solitaire table shows through a window two thirds its width and height,
// in the left gutter, so its cards are half again the size the whole table
// drew them (Dec 15: the games were too small), on a camera that follows the
// cards going home and the cascade.
const SOL_WINDOW = [0, 0, 224, 560] as const

// The camera, as the translate that puts what it looks at in the window: the
// middle of every card moving, held while it stays near the window's middle
// and eased after when it strays, kept to the table, and back where it began
// over the loop's last moments, so the loop joins.
function solitaireCamera(paths: readonly Way[][], loop: number): Way[] {
  const STEP = 0.1
  const [, , width, height] = SOL_WINDOW
  const half = [width / 2, height / 2] as const
  let focus: [number, number] = [VIEW.width / 2, 200]
  let held: [number, number] = [...focus]
  let looking: [number, number] = [...focus]
  // Every stretch where a card moves, swept in time order, so a new deal
  // still draws in a few milliseconds.
  type Stretch = { from: number; to: number; x0: number; y0: number; x1: number; y1: number }
  const stretches: Stretch[] = []
  for (const ways of paths) {
    const sorted = [...ways].sort((a, b) => a[0] - b[0])
    for (let index = 1; index < sorted.length; index++) {
      const [from, x0, y0] = sorted[index - 1] ?? [0, 0, 0]
      const [to, x1, y1] = sorted[index] ?? [0, 0, 0]
      if (to > from && Math.hypot(x1 - x0, y1 - y0) > 0.5) stretches.push({ from, to, x0, y0, x1, y1 })
    }
  }
  stretches.sort((a, b) => a.from - b.from)
  let next = 0
  let active: Stretch[] = []
  const out: Way[] = []
  for (let t = 0; t <= loop + 1e-9; t += STEP) {
    while (next < stretches.length && (stretches[next]?.from ?? Infinity) <= t) active.push(stretches[next++] as Stretch)
    active = active.filter(stretch => stretch.to > t)
    const moving: [number, number][] = active.map(({ from, to, x0, y0, x1, y1 }) => {
      const share = (t - from) / (to - from)
      return [x0 + (x1 - x0) * share, y0 + (y1 - y0) * share]
    })
    if (moving.length > 0) focus = [moving.reduce((sum, [x]) => sum + x, 0) / moving.length + SOL_W / 2, moving.reduce((sum, [, y]) => sum + y, 0) / moving.length + SOL_H / 2]
    held = [clamp(held[0], focus[0] - width * 0.2, focus[0] + width * 0.2), clamp(held[1], focus[1] - height * 0.22, focus[1] + height * 0.22)]
    const pull = 1 - Math.exp(-STEP / 0.8)
    looking = [looking[0] + (held[0] - looking[0]) * pull, looking[1] + (held[1] - looking[1]) * pull]
    out.push([t, half[0] - clamp(looking[0], half[0], VIEW.width - half[0]), half[1] - clamp(looking[1], half[1], VIEW.height - half[1])])
  }
  const first = out[0] ?? [0, 0, 0]
  const back = 1.5
  const joined = out.map(([t, x, y]): Way => {
    const share = clamp((t - (loop - back)) / back, 0, 1)
    const eased = share * share * (3 - 2 * share)
    return [t, x + (first[1] - x) * eased, y + (first[2] - y) * eased]
  })
  // only the corners and curves, to within a unit (kit.thin)
  return thin(joined, 2).map(([t, x, y]): Way => [t, x, y])
}

export function solitaireOf(start: Klondike): string {
  const loop = SOL_LOOP
  const still = SOL_STILL
  let style = ""
  // Where each tableau card starts, and when it goes home: always the first
  // pile, left to right, whose top card can go, a third of a second apart.
  const startAt = new Map<number, [number, number]>()
  start.tableau.forEach((pile, column) => pile.up.forEach((card, index) => startAt.set(card, [pileX(column), TABLE_Y + index * STEP_DOWN])))
  const homeTime = new Map<number, number>()
  const order: number[] = []
  let state: Klondike = start
  let time = 1.4
  for (let guard = 0; guard < 60 && !state.won; guard++) {
    const from = state.tableau.map((_, index) => `t${index}`).find(source => canMove(state, source, 1, "f"))
    if (!from) break
    const card = cardsAt(state, from, 1)?.[0] ?? 0
    homeTime.set(card, time)
    order.push(card)
    state = moveCards(state, from, 1, "f", 0)
    time += 0.32
  }
  const homeAt = (card: number): [number, number] => [pileX(3 + Math.floor(card / 13)), TOP_Y]
  // The cascade: the last twelve home, kings first, each launched from its
  // pile in turn, falling and bouncing off the bottom of the panel until it
  // leaves the panel's side, with four fading copies trailing it.
  const cascadeStart = time + 0.9
  const launched = order.slice(-12).reverse()
  const flights = new Map<number, Way[]>()
  launched.forEach((card, index) => {
    const [x0, y0] = homeAt(card)
    const leave = cascadeStart + index * 0.75
    const ways: Way[] = []
    let x = x0
    let y = y0
    const vx = -(70 + ((index * 37) % 50))
    let vy = -40 - ((index * 53) % 60)
    let t = 0
    for (; t < 6 && x > -SOL_W - 4; t += 0.05) {
      ways.push([leave + t, x, y])
      vy += 900 * 0.05
      x += vx * 0.05
      y += vy * 0.05
      if (y > VIEW.height - SOL_H - 10) {
        y = VIEW.height - SOL_H - 10
        vy = -Math.abs(vy) * 0.72
      }
    }
    ways.push([leave + t, x, y])
    flights.set(card, ways)
  })
  const flightEnd = (card: number) => {
    const ways = flights.get(card)
    return ways ? (ways[ways.length - 1]?.[0] ?? 0) : 0
  }
  const cascadeEnd = Math.max(...launched.map(flightEnd)) + 0.4
  // The deal back: every card that went home returns to where it began, the last one home first.
  const returnStart = cascadeEnd + 0.8
  const backTime = new Map(order.map((card, index) => [card, returnStart + (order.length - 1 - index) * 0.05]))
  // What shows: a card on a foundation is hidden while a higher card of its
  // suit lies on it, which keeps every pile showing its top card whatever
  // order the cards are drawn in. One leaving (flying off, or dealt back)
  // shows again the card under it.
  const sitting = (card: number, at: number) => {
    const home = homeTime.get(card)
    if (home === undefined || at < home + 0.3) return false
    const leaves = flights.has(card) ? (flights.get(card)?.[0]?.[0] ?? 0) : (backTime.get(card) ?? loop)
    return at < leaves
  }
  const visibleAt = (card: number, at: number): number => {
    const flight = flights.get(card)
    if (flight && at >= flightEnd(card) && at < returnStart) return 0
    if (!sitting(card, at)) return 1
    const suit = Math.floor(card / 13)
    return order.some(other => Math.floor(other / 13) === suit && other % 13 > card % 13 && sitting(other, at)) ? 0 : 1
  }
  const events = [...new Set([0, ...order.flatMap(card => [(homeTime.get(card) ?? 0) + 0.3, flights.get(card)?.[0]?.[0] ?? -1, flightEnd(card), backTime.get(card) ?? -1]), returnStart].filter(at => at >= 0))].sort((a, b) => a - b)
  // Drawn by where they start, top of the panel first, so each tableau card covers the one above it.
  const drawOrder = [...startAt.keys()].sort((a, b) => (startAt.get(a)?.[1] ?? 0) - (startAt.get(b)?.[1] ?? 0) || (startAt.get(a)?.[0] ?? 0) - (startAt.get(b)?.[0] ?? 0))
  let body = ""
  let defs = ""
  const trails: string[] = []
  const paths: Way[][] = []
  drawOrder.forEach(card => {
    const [sx, sy] = startAt.get(card) ?? [0, 0]
    const [hx, hy] = homeAt(card)
    const home = homeTime.get(card) ?? 0
    const back = backTime.get(card) ?? loop
    const ways: Way[] = [
      [0, sx, sy],
      [home, sx, sy],
      [home + 0.3, hx, hy],
    ]
    const flight = flights.get(card)
    if (flight) ways.push(...flight, [returnStart - 0.1, hx, hy])
    ways.push([back, hx, hy], [back + 0.7, sx, sy])
    paths.push(ways)
    const keys: [number, number][] = []
    for (const at of events) {
      const value = visibleAt(card, at)
      if (keys[keys.length - 1]?.[1] !== value) keys.push([at, value])
    }
    const id = `s${card}`
    const made = movingCard({ id, card, aceLow: true, w: SOL_W, h: SOL_H, ways, flips: [], up: true, opacity: keys }, loop, still)
    style += made.style
    body += made.body
    if (flight) {
      // The copies run the card's own tracks a little behind it, so they trail its flight.
      defs += `<g id="t${card}">${cardFace(card, true, SOL_W, SOL_H)}</g>`
      const [x, y] = wayAt(ways, still)
      const lag = (copy: number) => `animation-delay:${num(-(loop - copy * 0.06), 2)}s`
      const shown = stepAt(keys, still)
      for (let copy = 4; copy >= 1; copy--) trails.push(`<g class="o${id}" style="${lag(copy)}" opacity="${shown}"><use href="#t${card}" class="m${id}" style="${lag(copy)}" transform="translate(${num(x)} ${num(y)})" opacity="${num(0.55 - copy * 0.1)}"/></g>`)
    }
  })
  // Trails take their own opacity from the step track, so each sits in a group that dims it.
  const trailGroup = trails.length ? `<g opacity=".5">${trails.join("")}</g>` : ""
  // The foundations' first cards, already home when the scene begins, and the empty places.
  let base = ""
  for (let column = 0; column < 7; column++) {
    if (column === 2) continue
    base += `<rect x="${pileX(column)}" y="${TOP_Y}" width="${SOL_W}" height="${SOL_H}" rx="4" fill="#00000026" stroke="#ffffff33"/>`
    if (column >= 3) base += `<text class="feltdim" x="${pileX(column) + SOL_W / 2}" y="${TOP_Y + 33}" font-size="20" text-anchor="middle" opacity=".55">${SUITS[column - 3]}</text>`
  }
  base += `<circle cx="${pileX(0) + SOL_W / 2}" cy="${TOP_Y + SOL_H / 2}" r="9" fill="none" stroke="#ffffff55" stroke-width="2"/>`
  start.foundations.forEach((count, suit) => {
    if (count > 0) base += `<g transform="translate(${pileX(3 + suit)} ${TOP_Y})"><rect class="shade" x="1.5" y="2.5" width="${SOL_W}" height="${SOL_H}" rx="3.6"/>${cardFace(suit * 13 + count - 1, true, SOL_W, SOL_H)}</g>`
  })
  const won = stepped("won", [[0, 0], [cascadeStart - 0.5, 1], [cascadeEnd, 0]], loop, still)
  style += won.style
  // The banner stays in the middle of the window, over the camera.
  const banner = `<g class="${won.className}" opacity="${won.opacity}"><rect x="${SOL_WINDOW[2] / 2 - 104}" y="300" width="208" height="30" rx="15" fill="#e2b23e"/><text x="${SOL_WINDOW[2] / 2}" y="320" font-size="14" text-anchor="middle" fill="#2b2010">Solved in ${start.moves + order.length} moves</text></g>`
  const table = `<rect class="rail" x="0" y="0" width="300" height="760" rx="14"/><rect class="felt" x="8" y="8" width="284" height="744" rx="8"/>`
  if (returnStart + order.length * 0.05 + 0.8 > loop) throw new Error(`the solitaire loop is too short: ${returnStart + order.length * 0.05 + 0.8}s`)
  const camera = solitaireCamera(paths, loop)
  style += keyframes("solcam", camera.map(([t, x, y]) => [t, `transform:translate(${num(x, 0)}px,${num(y, 0)}px)`] as const), loop) + `.solcam{animation:solcam ${loop}s linear infinite}`
  const [restX, restY] = wayAt(camera, still)
  return frame(style, "left", `<defs>${defs}</defs><g class="solcam" transform="translate(${num(restX, 0)} ${num(restY, 0)})">${table}${base}${trailGroup}${body}</g>${banner}`, { window: SOL_WINDOW, words: "" })
}

// How long each table's loop is: a new deal is due at the end of each.
// The tables the backdrop plays on across showings, by scene: a showing drawn
// from where the table stands (hooks/showings.ts keeps it between showings),
// and where it leaves it. Anything that is not a whole table, a finished one
// included, starts a new table.
export const GAME_NIGHT_TABLES: Readonly<Record<string, (seed: number, start?: unknown) => { svg: string; end: unknown; over: boolean }>> = {
  "game-night-poker": (seed, start) => drawHoldem(seed, holdemTableOf(start)),
  "game-night-teen-patti": (seed, start) => drawTeen(seed, teenTableOf(start)),
  "game-night-blackjack": (seed, start) => drawBlackjack(seed, blackjackTableOf(start)),
}

// The window on the felt each table's left gutter shows, in the table's units.
export const GAME_NIGHT_WINDOWS: Readonly<Record<string, readonly [number, number, number, number]>> = { "game-night-poker": POKER_WINDOW, "game-night-teen-patti": POKER_WINDOW, "game-night-blackjack": BJ_WINDOW }

export const GAME_NIGHT_LOOPS: Readonly<Record<string, number>> = { "game-night-poker": POKER_LOOP, "game-night-blackjack": BJ_LOOP, "game-night-teen-patti": TEEN_LOOP, "game-night-solitaire": SOL_LOOP }

export const gameNight: Theme = {
  id: "game-night",
  name: "Game Night",
  glass: { blur: 0, opacity: 0.5 },
  problems: [],
  scenes: [
    {
      id: "game-night-poker",
      name: "Hold'em",
      blurb: "you and three players play a hand of hold'em to a showdown",
      alt: "A green felt poker table seen close in a tall panel left of the chat, the players' nameplates and the result in a panel right of it: your two cards land face up and their hand is named as the flop, turn and river turn over; chips slide to the line and into the pot with every stack counted, three hands are shown and the pot slides to the best of them, then the short stacks go all in until a player is out or one holds every chip; every loop deals new cards",
      busy: 3,
      build: pokerScene,
      vary: pokerScene,
    },
    {
      id: "game-night-blackjack",
      name: "Blackjack",
      blurb: "the dealer deals a round of blackjack from the shoe",
      alt: "A half-moon blackjack table seen close in a tall panel left of the chat, the players' nameplates and the end of the table in a panel right of it: cards slide out of the shoe to you, another player and the dealer; each hits, stands or doubles, the dealer turns the hole card, draws and pays or takes each bet, the minimum rising each round until a player is out, with live totals, stacks and a Hi-Lo count; every loop deals new cards",
      busy: 3,
      build: blackjackScene,
      vary: blackjackScene,
    },
    {
      id: "game-night-teen-patti",
      name: "Teen Patti",
      blurb: "a round of three-card poker: blind, seen, a sideshow and a show",
      alt: "A green felt table seen close in a tall panel left of the chat, the nameplates and the result in a panel right of it, where four players play a round of Teen Patti for play chips: a boot from each, blind and seen bets, one player packs, a sideshow, and a show the best hand wins, then the short stacks shown down until a player is out, each stack and the pot counted as the chips move; every loop deals new cards",
      busy: 3,
      build: teenPattiScene,
      vary: teenPattiScene,
    },
    {
      id: "game-night-solitaire",
      name: "Solitaire",
      blurb: "a game of Klondike plays itself out and cascades",
      alt: "A Klondike solitaire layout seen close in a tall panel left of the chat, the view following the cards: every card is face up, the cards go home to the foundations one by one, then cascade off them in bouncing arcs with trailing copies, and the layout is dealt back; every loop is another game",
      busy: 3,
      build: solitaireScene,
      vary: solitaireScene,
    },
  ] satisfies Scene[],
}
