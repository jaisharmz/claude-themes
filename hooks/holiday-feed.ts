// The holiday scenes drawn for the day (hooks/feeds.ts lists the feed): the
// New Year's Eve countdown and the Hanukkah menorah. Each draws from its one
// prebuilt variant in scenes/ (src/themes/new-year.ts, hanukkah.ts) and
// changes a few marks in it for the moment; nothing is fetched. The drawing
// is made when the app draws it, so a countdown opened at 11:58 PM starts at
// 00:02:00 to go.

import { VARIANTS } from "./catalog"
import type { Feed } from "./feeds"
import { dayNumber, hanukkahNight, localDay, localStart } from "../src/themes/holidays"

const DAY_MS = 86_400_000

// The countdown's face at a moment: waiting (the year to come and the days
// to Dec 31), counting (on Dec 31, `since` seconds after 00:00:01, when the
// clock shows 23:59:59), or the new year (Jan 1 and 2).
export type NewYearFace = { face: "wait" | "count" | "new"; year: number; days: number; since: number }
export function newYearFace(now: number): NewYearFace {
  const today = localDay(now)
  if (today.month === 12 && today.day === 31) return { face: "count", year: today.year + 1, days: 0, since: Math.max(0, (now - localStart(today)) / 1000 - 1) }
  if (today.month === 1 && today.day <= 2) return { face: "new", year: today.year, days: 0, since: 0 }
  return { face: "wait", year: today.year + 1, days: dayNumber({ year: today.year, month: 12, day: 31 }) - dayNumber(today), since: 0 }
}

// The variant's marks set for a face: the root's class, every year, the days
// left and --t, which puts each of the clock's digits where it stands.
export function newYearSvg(svg: string, face: NewYearFace): string {
  const days = face.days === 1 ? "1 DAY TO GO" : `${face.days} DAYS TO GO`
  return svg
    .replace('class="ny-wait"', `class="ny-${face.face}"`)
    .replace(/<tspan class="yr">\d+<\/tspan>/g, `<tspan class="yr">${face.year}</tspan>`)
    .replace(/<tspan class="days">[^<]*<\/tspan>/, `<tspan class="days">${days}</tspan>`)
    .replace(":root{--t:0s}", `:root{--t:${face.face === "count" ? -Math.round(face.since * 1000) / 1000 : 0}s}`)
}

// The menorah on a night: the candles not yet added, from the left, taken
// away. Outside the eight nights every candle is lit.
export function menorahSvg(svg: string, night: number): string {
  if (night < 1 || night >= 8) return svg
  const gone = Array.from({ length: 8 - night }, (_, k) => `.c${k + 1}`).join(",")
  return svg.replace("</svg>", `<style>${gone}{display:none}</style></svg>`)
}

// What a holiday scene shows at a moment, as a key: its drawing changes only
// when this does.
export function holidayKey(id: string, now: number): string {
  if (id.startsWith("newyear-")) {
    const face = newYearFace(now)
    return `${face.face}|${face.year}|${face.days}`
  }
  if (id.startsWith("hanukkah-")) return `night ${hanukkahNight(now)}`
  return ""
}

// The next moment a holiday scene may change: local midnight, or five in
// the evening when a Hanukkah night begins.
export function nextChange(now: number): number {
  const today = localDay(now)
  const evening = localStart(today, 17)
  const midnight = localStart({ ...today }) + DAY_MS
  return now < evening ? evening : midnight
}

const variantOf = (id: string): string | undefined => Object.values(VARIANTS).find(variant => variant.of === id)?.file

export const HOLIDAY_FEED: Feed<{ at: number }> = {
  kind: "holiday",
  every: (_data, now) => Math.max(1000, Math.min(nextChange(now) - now + 500, 3_600_000)),
  load: async (_get, { now }) => ({ at: now }),
  key: (_data, { entry, now }) => holidayKey(entry.id, now),
  render: async (_data, { entry, now, file }) => {
    const name = variantOf(entry.id)
    if (name === undefined) throw new Error(`no drawing for ${entry.id}`)
    const svg = await file(name)
    if (entry.id.startsWith("newyear-")) return newYearSvg(svg, newYearFace(now))
    if (entry.id.startsWith("hanukkah-")) return menorahSvg(svg, hanukkahNight(now))
    return svg
  },
}

export const HOLIDAY_FEEDS: readonly Feed[] = [HOLIDAY_FEED as unknown as Feed]
