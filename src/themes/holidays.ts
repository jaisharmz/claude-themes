// Every holiday's days, for any year, and which one is in season on a day.
// Read by the build (the holiday types' order), by hooks/runtime.ts (the
// "in-season" setting, src/SETTINGS.md) and by hooks/holiday-feed.ts (the
// countdown on New Year's Eve and the candles of each night of Hanukkah).
// No imports, so the runtime can load it on its own.
//
// The fixed days are plain dates. The rest are worked out, not looked up:
// Thanksgiving and Easter by their rules; Diwali, Holi and the Lunar New Year
// from the Moon's phases and the Sun's longitude (Meeus, Astronomical
// Algorithms, chapters 25 and 49, good to a minute or so); Hanukkah from the
// fixed Hebrew calendar (Reingold and Dershowitz, Calendrical Calculations);
// and Eid al-Fitr from the arithmetic Hijri calendar moved to the new moon.
// tests/holidays.test.ts checks each against the dates it really fell on.

// A day of the year: month 1 to 12.
export type Day = { year: number; month: number; day: number }
// The days a holiday is kept, first to last, and its main day.
export type Span = { first: Day; last: Day; main: Day }

export type HolidayId =
  | "christmas"
  | "new-year"
  | "lunar-new-year"
  | "valentines"
  | "holi"
  | "easter"
  | "eid-al-fitr"
  | "fourth-of-july"
  | "halloween"
  | "dia-de-muertos"
  | "diwali"
  | "thanksgiving"
  | "hanukkah"

// name: as the person would say it; type: the catalog type that draws it, for
// the ones with scenes (src/themes/holiday-scenes.ts).
export type Holiday = { id: HolidayId; name: string; type?: string; spanOf: (year: number) => Span }

// ---------- days as numbers ----------

const DAY_MS = 86_400_000
// Days since 1970-01-01, the calendar's own, with no time zone.
export const dayNumber = ({ year, month, day }: Day): number => Math.round(Date.UTC(year, month - 1, day) / DAY_MS)
export function dayOf(number: number): Day {
  const date = new Date(number * DAY_MS)
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }
}
const plus = (day: Day, days: number): Day => dayOf(dayNumber(day) + days)
const on = (year: number, month: number, day: number): Day => ({ year, month, day })
// The day a moment falls on, on this machine's clock.
export const localDay = (ms: number): Day => {
  const date = new Date(ms)
  return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() }
}
// A day's start on this machine's clock, in ms.
export const localStart = ({ year, month, day }: Day, hour = 0): number => new Date(year, month - 1, day, hour).getTime()
// The day a moment falls on in a fixed time zone, `hours` ahead of UTC.
const zonedDay = (ms: number, hours: number): Day => dayOf(Math.floor((ms + hours * 3_600_000) / DAY_MS))
export const formatDay = ({ year, month, day }: Day): string => `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`

// ---------- the Sun and the Moon ----------

const RADIAN = Math.PI / 180
const sin = (degrees: number): number => Math.sin(degrees * RADIAN)
const mod = (value: number, by: number): number => ((value % by) + by) % by
const julianOf = (ms: number): number => ms / DAY_MS + 2440587.5
const msOf = (julian: number): number => (julian - 2440587.5) * DAY_MS
// Dynamical time runs about 70 s ahead of the clock in these years.
const DELTA_T_MS = 70_000

// The Sun's apparent longitude, in degrees (Meeus 25, low accuracy, about
// 0.01 degree).
export function sunLongitude(ms: number): number {
  const t = (julianOf(ms + DELTA_T_MS) - 2451545) / 36525
  const mean = 280.46646 + 36000.76983 * t + 0.0003032 * t * t
  const anomaly = 357.52911 + 35999.05029 * t - 0.0001537 * t * t
  const center = (1.914602 - 0.004817 * t - 0.000014 * t * t) * sin(anomaly) + (0.019993 - 0.000101 * t) * sin(2 * anomaly) + 0.000289 * sin(3 * anomaly)
  const node = 125.04 - 1934.136 * t
  return mod(mean + center - 0.00569 - 0.00478 * sin(node), 360)
}

// The Lahiri ayanamsa, which the Indian calendars measure the Sun from.
const ayanamsa = (ms: number): number => 23.857 + 0.013969 * ((julianOf(ms) - 2451545) / 365.25)
const siderealSun = (ms: number): number => mod(sunLongitude(ms) - ayanamsa(ms), 360)

// When a longitude reaches `degrees`, searched between two moments a little
// less than a year apart.
function reaches(longitude: (ms: number) => number, degrees: number, from: number, to: number): number {
  const ahead = (ms: number) => mod(longitude(ms) - degrees + 180, 360) - 180
  let low = from
  let high = to
  // walk to the bracket first: the longitude grows about a degree a day
  for (let ms = from; ms < to; ms += 5 * DAY_MS) {
    if (ahead(ms) < 0 && ahead(ms + 5 * DAY_MS) >= 0) {
      low = ms
      high = ms + 5 * DAY_MS
      break
    }
  }
  for (let step = 0; step < 50; step++) {
    const middle = (low + high) / 2
    if (ahead(middle) < 0) low = middle
    else high = middle
  }
  return (low + high) / 2
}

// The new moon (phase 0) or full moon (phase 0.5) of lunation k, counted from
// the new moon of Jan 6, 2000 (Meeus 49, its periodic terms; the planetary
// ones, under half a minute, are left out).
export function moonPhase(k: number, phase: 0 | 0.5): number {
  const n = Math.round(k) + phase
  const t = n / 1236.85
  const jde = 2451550.09766 + 29.530588861 * n + 0.00015437 * t * t - 0.00000015 * t ** 3 + 0.00000000073 * t ** 4
  const e = 1 - 0.002516 * t - 0.0000074 * t * t
  const m = 2.5534 + 29.1053567 * n - 0.0000014 * t * t - 0.00000011 * t ** 3
  const mp = 201.5643 + 385.81693528 * n + 0.0107582 * t * t + 0.00001238 * t ** 3 - 0.000000058 * t ** 4
  const f = 160.7108 + 390.67050284 * n - 0.0016118 * t * t - 0.00000227 * t ** 3 + 0.000000011 * t ** 4
  const node = 124.7746 - 1.56375588 * n + 0.0020672 * t * t + 0.00000215 * t ** 3
  const first = phase === 0 ? [-0.4072, 0.17241, 0.01608, 0.01039, 0.00739, -0.00514, 0.00208] : [-0.40614, 0.17302, 0.01614, 0.01043, 0.00734, -0.00515, 0.00209]
  const [a = 0, b = 0, c = 0, d = 0, g = 0, h = 0, i = 0] = first
  const correction =
    a * sin(mp) +
    b * e * sin(m) +
    c * sin(2 * mp) +
    d * sin(2 * f) +
    g * e * sin(mp - m) +
    h * e * sin(mp + m) +
    i * e * e * sin(2 * m) -
    0.00111 * sin(mp - 2 * f) -
    0.00057 * sin(mp + 2 * f) +
    0.00056 * e * sin(2 * mp + m) -
    0.00042 * sin(3 * mp) +
    0.00042 * e * sin(m + 2 * f) +
    0.00038 * e * sin(m - 2 * f) -
    0.00024 * e * sin(2 * mp - m) -
    0.00017 * sin(node) -
    0.00007 * sin(mp + 2 * m) +
    0.00004 * sin(2 * mp - 2 * f) +
    0.00004 * sin(3 * m) +
    0.00003 * sin(mp + m - 2 * f) +
    0.00003 * sin(2 * mp + 2 * f) -
    0.00003 * sin(mp + m + 2 * f) +
    0.00003 * sin(mp - m + 2 * f) -
    0.00002 * sin(mp - m - 2 * f) -
    0.00002 * sin(3 * mp + m) +
    0.00002 * sin(4 * mp)
  return msOf(jde + correction) - DELTA_T_MS
}

// The first new or full moon after a moment, and the last one before it.
function moonAfter(ms: number, phase: 0 | 0.5): number {
  let k = Math.floor((julianOf(ms) - 2451550.09766) / 29.530588861) - 1
  while (moonPhase(k, phase) <= ms) k++
  return moonPhase(k, phase)
}
function moonBefore(ms: number, phase: 0 | 0.5): number {
  let k = Math.ceil((julianOf(ms) - 2451550.09766) / 29.530588861) + 1
  while (moonPhase(k, phase) > ms) k--
  return moonPhase(k, phase)
}

// ---------- the worked-out holidays ----------

const IST = 5.5
const CHINA = 8
const MECCA = 3

// Diwali, Lakshmi Puja: the new moon that ends the lunar month in which the
// Sun enters sidereal Libra (Tula, about Oct 17), kept on the evening the new
// moon's last lunar day covers. That is the Indian day of the new moon less
// 19.5 hours: a new moon in the late evening keeps its own day, any earlier
// one the day before.
export function diwali(year: number): Day {
  const tula = reaches(siderealSun, 180, Date.UTC(year, 8, 20), Date.UTC(year, 10, 20))
  return zonedDay(moonAfter(tula, 0) - 19.5 * 3_600_000, IST)
}

// Holi: the day after Holika Dahan, the full moon of the lunar month in which
// the Sun enters sidereal Pisces (Mina, about Mar 14).
export function holi(year: number): Day {
  const mina = reaches(siderealSun, 330, Date.UTC(year, 1, 15), Date.UTC(year, 3, 15))
  const full = moonAfter(moonBefore(mina, 0), 0.5)
  return plus(zonedDay(full - 17 * 3_600_000, IST), 1)
}

// The Lunar New Year: the first day of the first month of the Chinese
// calendar, by China's clock. The month holding the winter solstice is the
// eleventh; a year of thirteen months from it to the next eleventh has a leap
// month, the first month with no major solar term (a multiple of 30 degrees
// of the Sun's longitude), and when that falls before the new year (a leap
// eleventh or twelfth) the new year is a month later.
export function lunarNewYear(year: number): Day {
  const solsticeBefore = reaches(sunLongitude, 270, Date.UTC(year - 1, 11, 1), Date.UTC(year - 1, 11, 31))
  const solsticeAfter = reaches(sunLongitude, 270, Date.UTC(year, 11, 1), Date.UTC(year, 11, 31))
  const chinaDay = (ms: number) => dayNumber(zonedDay(ms, CHINA))
  // the new moon whose China day is on or before a moment's China day
  const monthOf = (ms: number) => {
    let moon = moonBefore(ms + DAY_MS, 0)
    while (chinaDay(moon) > chinaDay(ms)) moon = moonBefore(moon - DAY_MS, 0)
    return moon
  }
  const starts: number[] = [monthOf(solsticeBefore)]
  const last = chinaDay(monthOf(solsticeAfter))
  while (chinaDay(starts[starts.length - 1] ?? 0) < last) starts.push(moonAfter((starts[starts.length - 1] ?? 0) + DAY_MS, 0))
  const days = starts.map(chinaDay)
  let leap = -1
  if (days.length === 14) {
    for (let index = 1; index < days.length - 1; index++) {
      const from = days[index] ?? 0
      const to = days[index + 1] ?? 0
      // the next major term from the start of the month's first day
      const begin = from * DAY_MS - CHINA * 3_600_000
      const degrees = Math.ceil(sunLongitude(begin) / 30) * 30
      const term = chinaDay(reaches(sunLongitude, mod(degrees, 360), begin - 2 * DAY_MS, begin + 40 * DAY_MS))
      if (!(term >= from && term < to)) {
        leap = index
        break
      }
    }
  }
  return dayOf(days[leap === 1 || leap === 2 ? 3 : 2] ?? 0)
}

// Easter Sunday, by the Gregorian rule (the anonymous algorithm in Meeus 8).
export function easter(year: number): Day {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  return on(year, month, ((h + l - 7 * m + 114) % 31) + 1)
}

// Thanksgiving in the United States: the fourth Thursday of November.
export function thanksgiving(year: number): Day {
  const weekday = new Date(Date.UTC(year, 10, 1)).getUTCDay()
  return on(year, 11, 1 + ((4 - weekday + 7) % 7) + 21)
}

// The fixed Hebrew calendar (Reingold and Dershowitz): days from the epoch to
// each year's first of Tishrei, with its postponements.
const HEBREW_EPOCH = -1373427
// Rata Die (day 1 is Jan 1 of year 1) less days since 1970.
const RATA_DIE_1970 = 719163
function elapsedDays(year: number): number {
  const months = Math.floor((235 * year - 234) / 19)
  const parts = 12084 + 13753 * months
  const day = 29 * months + Math.floor(parts / 25920)
  return mod(3 * (day + 1), 7) < 3 ? day + 1 : day
}
function hebrewNewYear(year: number): number {
  const [before, now, after] = [elapsedDays(year - 1), elapsedDays(year), elapsedDays(year + 1)]
  const correction = after - now === 356 ? 2 : now - before === 382 ? 1 : 0
  return HEBREW_EPOCH + now + correction - RATA_DIE_1970
}
// The first day of Hanukkah, the 25th of Kislev, in a Gregorian year's
// December or late November. Its first candle is lit the evening before.
export function hanukkah(year: number): Day {
  const hebrew = year + 3761
  const start = hebrewNewYear(hebrew)
  const length = hebrewNewYear(hebrew + 1) - start
  // Heshvan has 30 days in a long year (355 or 385), else 29
  const heshvan = length % 10 === 5 ? 30 : 29
  return dayOf(start + 30 + heshvan + 24)
}
// Which night of Hanukkah it is at a moment, 1 to 8, from the evening each
// candle is lit (at `evening` o'clock) to the next evening; 0 outside them.
export function hanukkahNight(ms: number, evening = 17): number {
  const today = localDay(ms)
  const sinceEvening = ms >= localStart(today, evening) ? 0 : -1
  const day = dayNumber(today) + sinceEvening
  for (const year of [today.year - 1, today.year]) {
    const eve = dayNumber(hanukkah(year)) - 1
    if (day >= eve && day < eve + 8) return day - eve + 1
  }
  return 0
}

// Eid al-Fitr, the first of Shawwal: the arithmetic Hijri calendar finds the
// month, then the new moon fixes it, by Mecca's clock: the next day when the
// moon is new before mid-afternoon, else the day after that.
const HIJRI_EPOCH = 227015 - RATA_DIE_1970
const hijriDay = (year: number, month: number, day: number): number =>
  day + 29 * (month - 1) + Math.floor((6 * month - 1) / 11) + (year - 1) * 354 + Math.floor((3 + 11 * year) / 30) + HIJRI_EPOCH - 1
export function eidAlFitr(year: number): Day {
  const guess = Math.floor(((year - 622) * 33) / 32)
  const found = [guess - 1, guess, guess + 1, guess + 2].map(hijri => hijriDay(hijri, 10, 1)).find(day => dayOf(day).year === year) ?? hijriDay(guess, 10, 1)
  // the new moon nearest the evening before the arithmetic first of Shawwal
  const middle = (found - 1.5) * DAY_MS
  const [before, after] = [moonBefore(middle, 0), moonAfter(middle, 0)]
  const moon = middle - before < after - middle ? before : after
  const hour = mod((moon / 3_600_000 + MECCA), 24)
  return plus(zonedDay(moon, MECCA), hour < 15 ? 1 : 2)
}

// ---------- the list ----------

const single = (day: Day): Span => ({ first: day, last: day, main: day })

export const HOLIDAYS: readonly Holiday[] = [
  { id: "christmas", name: "Christmas", type: "Christmas", spanOf: year => ({ first: on(year, 12, 24), last: on(year, 12, 25), main: on(year, 12, 25) }) },
  { id: "new-year", name: "New Year's Eve", type: "New Year's Eve", spanOf: year => ({ first: on(year, 12, 31), last: on(year + 1, 1, 1), main: on(year, 12, 31) }) },
  // the new year to the Lantern Festival, its fifteenth day
  { id: "lunar-new-year", name: "Lunar New Year", type: "Lunar New Year", spanOf: year => ({ first: lunarNewYear(year), last: plus(lunarNewYear(year), 14), main: lunarNewYear(year) }) },
  { id: "valentines", name: "Valentine's Day", spanOf: year => single(on(year, 2, 14)) },
  // Holika Dahan, then the colours
  { id: "holi", name: "Holi", spanOf: year => ({ first: plus(holi(year), -1), last: holi(year), main: holi(year) }) },
  { id: "easter", name: "Easter", spanOf: year => ({ first: plus(easter(year), -2), last: easter(year), main: easter(year) }) },
  { id: "eid-al-fitr", name: "Eid al-Fitr", spanOf: year => ({ first: eidAlFitr(year), last: plus(eidAlFitr(year), 2), main: eidAlFitr(year) }) },
  { id: "fourth-of-july", name: "the Fourth of July", spanOf: year => single(on(year, 7, 4)) },
  { id: "halloween", name: "Halloween", type: "Halloween", spanOf: year => single(on(year, 10, 31)) },
  { id: "dia-de-muertos", name: "Día de los Muertos", spanOf: year => ({ first: on(year, 11, 1), last: on(year, 11, 2), main: on(year, 11, 2) }) },
  // Dhanteras to Bhai Dooj, Lakshmi Puja in the middle
  { id: "diwali", name: "Diwali", type: "Diwali", spanOf: year => ({ first: plus(diwali(year), -2), last: plus(diwali(year), 2), main: diwali(year) }) },
  { id: "thanksgiving", name: "Thanksgiving", type: "Thanksgiving", spanOf: year => single(thanksgiving(year)) },
  // from the evening of the first candle to the eighth day
  { id: "hanukkah", name: "Hanukkah", type: "Hanukkah", spanOf: year => ({ first: plus(hanukkah(year), -1), last: plus(hanukkah(year), 7), main: hanukkah(year) }) },
]

export const holidayOf = (id: HolidayId): Holiday | undefined => HOLIDAYS.find(holiday => holiday.id === id)

// ---------- in season ----------

// A holiday is in season from a week before its first day to three days
// after its last.
export const SEASON_BEFORE = 7
export const SEASON_AFTER = 3

export type Season = { holiday: Holiday; span: Span; from: Day; to: Day }

// The holiday in season on a day, among those whose type is in `types` (all,
// when none is given): the nearest, a day inside its days counting as 0 and
// one after them a half more than one as far before, so an ending holiday
// gives way to a coming one; inside two at once, the one whose main day is
// nearer, then the one listed first.
// Each holiday's days, worked out once per year asked about: the runtime
// asks every second.
const spans = new Map<string, Span>()
export function spanOf(holiday: Holiday, year: number): Span {
  const key = `${holiday.id} ${year}`
  let span = spans.get(key)
  if (span === undefined) {
    span = holiday.spanOf(year)
    spans.set(key, span)
  }
  return span
}

export function inSeason(day: Day, types?: ReadonlySet<string>): Season | undefined {
  const today = dayNumber(day)
  let best: { season: Season; score: number } | undefined
  for (const holiday of HOLIDAYS) {
    if (types !== undefined && (holiday.type === undefined || !types.has(holiday.type))) continue
    for (const year of [day.year - 1, day.year, day.year + 1]) {
      const span = spanOf(holiday, year)
      const first = dayNumber(span.first)
      const last = dayNumber(span.last)
      if (today < first - SEASON_BEFORE || today > last + SEASON_AFTER) continue
      const score = today < first ? first - today : today > last ? today - last + 0.5 : Math.abs(today - dayNumber(span.main)) / 100
      if (best === undefined || score < best.score) best = { season: { holiday, span, from: dayOf(first - SEASON_BEFORE), to: dayOf(last + SEASON_AFTER) }, score }
    }
  }
  return best?.season
}
