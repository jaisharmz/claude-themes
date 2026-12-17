// Deep Space Network: NASA's three dish sites, Goldstone, Madrid and Canberra,
// each dish turned toward the spacecraft it is talking to right now, with the
// spacecraft's name, data rate and one-way light time, and pulses running out
// and back along each link at a pace set by that light time.
//
// The data is the feed behind NASA's DSN Now page (eyes.nasa.gov/dsn): public,
// keyless, refreshed by NASA every few seconds, and asked for with nothing about
// the person in it. The runtime hands in its own fetch as `get`, so this file
// has no network of its own. loadDsn makes two requests the first time (the feed
// and its config, which names the spacecraft and the dishes) and one after,
// when the config it returned is handed back. renderDsn is pure and returns
// one SVG.
//
// The picture: each site is a panel in a gutter beside the chat, its sky ruled
// by light time on a log scale (a light-second, minute, hour and day), each
// spacecraft marked at its own distance, and its dishes on the ground below,
// each one turned toward the spacecraft it is tracking. The title panel sits
// over Goldstone on the left, Madrid over Canberra on the right.

export const DSN_FEED = "https://eyes.nasa.gov/dsn/data/dsn.xml"
export const DSN_CONFIG = "https://eyes.nasa.gov/dsn/config.xml"
// How often to ask again. NASA's own page asks every five seconds; a backdrop
// needs far less, since a dish keeps its spacecraft for hours.
export const DSN_EVERY_MS = 2 * 60_000
// The config changes a few times a year, so a day is plenty.
export const DSN_CONFIG_EVERY_MS = 24 * 60 * 60_000

export type DsnGet = (url: string) => Promise<string>
export type DsnLook = "system" | "light" | "dark"
export const DSN_LOOKS: readonly DsnLook[] = ["system", "light", "dark"]

export type DsnDishInfo = { id: string; label: string; type: string }
export type DsnSiteInfo = { id: string; name: string; place: string; lat: number; lon: number; dishes: readonly DsnDishInfo[] }
// The config, kept and handed back so a refresh asks only for the feed.
export type DsnConfig = {
  fetchedAt: number
  sites: readonly DsnSiteInfo[]
  // the feed's spacecraft code, lowercased, to the name to show
  names: Readonly<Record<string, string>>
}

// One spacecraft a dish is pointed at.
export type DsnLink = {
  code: string
  name: string
  // one-way light time, seconds
  lightSeconds?: number
  rangeKm?: number
  up: boolean
  down: boolean
  // the fastest live downlink in bits a second, 0 for a carrier with no data
  rate?: number
}
export type DsnDish = {
  id: string
  label: string
  type: string
  azimuth?: number
  elevation?: number
  activity?: string
  links: readonly DsnLink[]
  isArray: boolean
}
export type DsnSite = {
  id: string
  name: string
  place: string
  lat: number
  lon: number
  // the site's offset from UTC now, from the feed
  utcOffsetMs?: number
  dishes: readonly DsnDish[]
}
// ok is false when the feed did not load; the drawing is then a still with a
// note. problems says what did not load.
export type DsnData = {
  ok: boolean
  fetchedAt: number
  // the feed's own timestamp
  feedAt?: number
  sites: readonly DsnSite[]
  config?: DsnConfig
  requests: number
  problems: readonly string[]
}

export type DsnLoadOptions = { config?: DsnConfig; now?: number }

// ---------- what NASA publishes about the sites ----------

// The three complexes and their dishes, as the config gives them (Dec 2026),
// for when the config does not load.
export const DSN_SITES: readonly DsnSiteInfo[] = [
  {
    id: "gdscc",
    name: "Goldstone",
    place: "California",
    lat: 35.2443523,
    lon: -116.8895382,
    dishes: ["DSS14:70M", "DSS23:34M", "DSS24:34M", "DSS25:34M", "DSS26:34M"].map(dishInfo),
  },
  {
    id: "mdscc",
    name: "Madrid",
    place: "Spain",
    lat: 40.2413554,
    lon: -4.2480085,
    dishes: ["DSS63:70M", "DSS65:34MHEF", "DSS53:34M", "DSS54:34M", "DSS55:34M", "DSS56:34M"].map(dishInfo),
  },
  {
    id: "cdscc",
    name: "Canberra",
    place: "Australia",
    lat: -35.2209189,
    lon: 148.9812673,
    dishes: ["DSS43:70M", "DSS34:34M", "DSS35:34M", "DSS36:34M"].map(dishInfo),
  },
]

function dishInfo(spec: string): DsnDishInfo {
  const [id = "", type = "34M"] = spec.split(":")
  return { id, label: id.replace(/^DSS(\d+)$/, "DSS $1"), type }
}

const PLACES: Readonly<Record<string, string>> = { gdscc: "California", mdscc: "Spain", cdscc: "Australia" }

// Short names for spacecraft whose names in the config run long, and for the
// common ones when the config is missing.
const SHORT: Readonly<Record<string, string>> = {
  ace: "ACE",
  agm1: "Griffin",
  apm1: "Peregrine",
  art2: "Artemis II",
  bepi: "BepiColombo",
  cgo: "Carruthers",
  ch2l: "Vikram",
  ch2o: "Chandrayaan-2",
  ch3: "Chandrayaan-3",
  cusp: "CuSP",
  dart: "DART",
  dsco: "DSCOVR",
  em1: "Artemis I",
  em2: "Artemis II",
  em3: "Artemis III",
  emm: "Hope",
  escb: "ESCAPADE Blue",
  escg: "ESCAPADE Gold",
  eurc: "Europa Clipper",
  gssr: "Solar System Radar",
  hst: "Hubble",
  jno: "Juno",
  jwst: "JWST",
  kplo: "Danuri",
  lro: "LRO",
  ltb: "Lunar Trailblazer",
  lucy: "Lucy",
  m20: "Perseverance",
  mex: "Mars Express",
  mgs: "Mars Global Surveyor",
  mms1: "MMS 1",
  mms2: "MMS 2",
  mms3: "MMS 3",
  mms4: "MMS 4",
  mom: "Mangalyaan",
  mro: "MRO",
  mros: "MRO",
  msl: "Curiosity",
  mvn: "MAVEN",
  nhpc: "New Horizons",
  orx: "OSIRIS-APEX",
  psyc: "Psyche",
  rst: "Roman",
  soho: "SOHO",
  spp: "Parker Solar Probe",
  sta: "STEREO A",
  stf: "Spitzer",
  swfo: "SWFO-L1",
  tess: "TESS",
  tgo: "ExoMars TGO",
  vgr1: "Voyager 1",
  vgr2: "Voyager 2",
  wind: "Wind",
  xmm: "XMM-Newton",
}
const LONGEST_NAME = 18

export function spacecraftName(code: string, names: Readonly<Record<string, string>> = {}): string {
  const key = code.toLowerCase()
  const short = SHORT[key]
  if (short !== undefined) return short
  const named = names[key]
  if (named !== undefined && named.length <= LONGEST_NAME) return named
  return code.toUpperCase()
}

// ---------- reading the XML ----------

type Tag = { name: string; attributes: Readonly<Record<string, string>>; isClosing: boolean; isEmpty: boolean }

function decoded(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, digits: string) => String.fromCharCode(Number(digits)))
    .replace(/&amp;/g, "&")
}

// Every tag in order. The feed and the config are flat and machine-written, so
// a tag reader is enough; there is no DOM in the runtime to lean on.
function tagsOf(xml: string): Tag[] {
  const tags: Tag[] = []
  for (const match of xml.matchAll(/<(\/?)([A-Za-z][\w:.-]*)((?:\s+[^\s=/>]+\s*=\s*"[^"]*")*)\s*(\/?)>/g)) {
    const attributes: Record<string, string> = {}
    for (const pair of (match[3] ?? "").matchAll(/([^\s=/>]+)\s*=\s*"([^"]*)"/g)) attributes[pair[1] ?? ""] = decoded(pair[2] ?? "")
    tags.push({ name: match[2] ?? "", attributes, isClosing: match[1] === "/", isEmpty: match[4] === "/" })
  }
  return tags
}

const numberOf = (value: string | undefined): number | undefined => {
  if (value === undefined || value.trim() === "") return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}
const textOf = (value: string | undefined): string | undefined => (value === undefined || value.trim() === "" ? undefined : value.trim())

export function parseConfig(xml: string, fetchedAt: number): DsnConfig | undefined {
  const sites: DsnSiteInfo[] = []
  const names: Record<string, string> = {}
  let site: { info: Omit<DsnSiteInfo, "dishes">; dishes: DsnDishInfo[] } | undefined
  const finish = () => {
    if (site !== undefined) sites.push({ ...site.info, dishes: site.dishes })
    site = undefined
  }
  for (const tag of tagsOf(xml)) {
    const a = tag.attributes
    if (tag.name === "site") {
      if (tag.isClosing) {
        finish()
        continue
      }
      finish()
      const id = textOf(a.name)
      const lat = numberOf(a.latitude)
      const lon = numberOf(a.longitude)
      if (id === undefined || lat === undefined || lon === undefined) continue
      const known = DSN_SITES.find(each => each.id === id)
      site = { info: { id, name: textOf(a.friendlyName) ?? known?.name ?? id, place: PLACES[id] ?? "", lat, lon }, dishes: [] }
      if (tag.isEmpty) finish()
    } else if (tag.name === "dish" && !tag.isClosing && site !== undefined) {
      const id = textOf(a.name)
      if (id !== undefined) site.dishes.push({ id, label: textOf(a.friendlyName) ?? id, type: textOf(a.type) ?? "34M" })
    } else if (tag.name === "spacecraft" && !tag.isClosing) {
      const code = textOf(a.name)
      const name = textOf(a.friendlyName)
      if (code !== undefined && name !== undefined) names[code.toLowerCase()] = name
    }
  }
  finish()
  return sites.length === 0 ? undefined : { fetchedAt, sites, names }
}

type FeedDish = { site: string; dish: DsnDish }
type FeedStation = { id: string; name?: string; utcOffsetMs?: number }

const NO_SPACECRAFT = new Set(["dsn", "test", "none", ""])

// The feed: a station element, then that station's dishes, each holding its
// signals and its targets; a timestamp at the end.
export function parseFeed(xml: string, names: Readonly<Record<string, string>>): { stations: FeedStation[]; dishes: FeedDish[]; feedAt?: number } | undefined {
  if (!/<dsn[\s>]/.test(xml)) return undefined
  const stations: FeedStation[] = []
  const dishes: FeedDish[] = []
  let station: FeedStation | undefined
  let open: { attributes: Readonly<Record<string, string>>; ups: Tag[]; downs: Tag[]; targets: Tag[] } | undefined
  const close = () => {
    if (open === undefined || station === undefined) {
      open = undefined
      return
    }
    const a = open.attributes
    const id = textOf(a.name) ?? ""
    const codes: string[] = []
    const add = (code: string | undefined) => {
      if (code !== undefined && !NO_SPACECRAFT.has(code.toLowerCase()) && !codes.some(each => each.toLowerCase() === code.toLowerCase())) codes.push(code)
    }
    for (const target of open.targets) if (target.attributes.id !== "99") add(textOf(target.attributes.name))
    for (const signal of [...open.ups, ...open.downs]) add(textOf(signal.attributes.spacecraft))
    const links = codes.map(code => {
      const mine = (tag: Tag) => (tag.attributes.spacecraft ?? "").toLowerCase() === code.toLowerCase()
      const isLive = (tag: Tag) => tag.attributes.active === "true"
      const target = open?.targets.find(each => (each.attributes.name ?? "").toLowerCase() === code.toLowerCase())
      const roundTrip = numberOf(target?.attributes.rtlt)
      const range = numberOf(target?.attributes.downlegRange) ?? numberOf(target?.attributes.uplegRange)
      const downs = (open?.downs ?? []).filter(each => mine(each) && isLive(each))
      const link: DsnLink = {
        code,
        name: spacecraftName(code, names),
        up: (open?.ups ?? []).some(each => mine(each) && isLive(each)),
        down: downs.length > 0,
      }
      if (roundTrip !== undefined && roundTrip > 0) link.lightSeconds = roundTrip / 2
      else if (range !== undefined && range > 0) link.lightSeconds = range / 299792.458
      if (range !== undefined && range > 0) link.rangeKm = range
      if (downs.length > 0) link.rate = Math.max(0, ...downs.map(each => (each.attributes.signalType === "carrier" ? 0 : numberOf(each.attributes.dataRate) ?? 0)))
      return link
    })
    const dish: DsnDish = { id, label: id.replace(/^DSS(\d+)$/, "DSS $1"), type: "34M", links, isArray: a.isArray === "true" }
    const azimuth = numberOf(a.azimuthAngle)
    const elevation = numberOf(a.elevationAngle)
    const activity = textOf(a.activity)
    if (azimuth !== undefined) dish.azimuth = azimuth
    if (elevation !== undefined) dish.elevation = elevation
    if (activity !== undefined) dish.activity = activity
    dishes.push({ site: station.id, dish })
    open = undefined
  }
  for (const tag of tagsOf(xml)) {
    const a = tag.attributes
    if (tag.name === "station" && !tag.isClosing) {
      close()
      const id = textOf(a.name)
      if (id === undefined) continue
      station = { id }
      const name = textOf(a.friendlyName)
      const offset = numberOf(a.timeZoneOffset)
      if (name !== undefined) station.name = name
      if (offset !== undefined) station.utcOffsetMs = offset
      stations.push(station)
    } else if (tag.name === "dish") {
      if (tag.isClosing) close()
      else {
        close()
        open = { attributes: a, ups: [], downs: [], targets: [] }
        if (tag.isEmpty) close()
      }
    } else if (open !== undefined && !tag.isClosing) {
      if (tag.name === "upSignal") open.ups.push(tag)
      else if (tag.name === "downSignal") open.downs.push(tag)
      else if (tag.name === "target") open.targets.push(tag)
    }
  }
  close()
  if (dishes.length === 0) return undefined
  const stamp = /<timestamp>\s*(\d+)\s*<\/timestamp>/.exec(xml)
  const feedAt = numberOf(stamp?.[1])
  return feedAt === undefined ? { stations, dishes } : { stations, dishes, feedAt }
}

// The sites as the config lists them, each dish as the feed reports it now;
// a dish the config lists and the feed leaves out is at rest.
function sitesOf(infos: readonly DsnSiteInfo[], feed: ReturnType<typeof parseFeed>): DsnSite[] {
  return DSN_SITES.map(fallback => {
    const info = infos.find(each => each.id === fallback.id) ?? fallback
    const station = feed?.stations.find(each => each.id === info.id)
    const reported = feed?.dishes.filter(each => each.site === info.id).map(each => each.dish) ?? []
    const listed: DsnDish[] = info.dishes.map(listing => {
      const live = reported.find(each => each.id === listing.id)
      return live === undefined ? { id: listing.id, label: listing.label, type: listing.type, links: [], isArray: false } : { ...live, label: listing.label, type: listing.type }
    })
    const extra = reported.filter(each => !info.dishes.some(listing => listing.id === each.id))
    const site: DsnSite = { id: info.id, name: info.name, place: info.place || fallback.place, lat: info.lat, lon: info.lon, dishes: [...listed, ...extra] }
    if (station?.utcOffsetMs !== undefined) site.utcOffsetMs = station.utcOffsetMs
    return site
  })
}

function pathOf(url: string): string {
  return url.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/, "")
}

// The feed is served with an hour's max-age, so the minute goes in the query:
// the cache hands back a fresh copy, and everyone asking in the same minute
// shares it. NASA's own page does the same every five seconds.
export const dsnFeedUrl = (now: number): string => `${DSN_FEED}?r=${Math.floor(now / 60_000)}`

// One refresh: the feed, and the config too unless a fresh one is handed in.
// Never throws; a failure is in ok and problems.
export async function loadDsn(get: DsnGet, options: DsnLoadOptions = {}): Promise<DsnData> {
  const now = options.now ?? Date.now()
  let requests = 0
  // Both asks go out at once; each keeps its own problem, so the list reads
  // feed first whichever answers first.
  const fetchText = async (url: string): Promise<{ text?: string; problem?: string }> => {
    requests++
    try {
      return { text: await get(url) }
    } catch (error) {
      return { problem: `${pathOf(url)}: ${String(error).slice(0, 120)}` }
    }
  }
  const isFresh = options.config !== undefined && now - options.config.fetchedAt < DSN_CONFIG_EVERY_MS
  const [feedAnswer, configAnswer] = await Promise.all([fetchText(dsnFeedUrl(now)), isFresh ? Promise.resolve<{ text?: string; problem?: string }>({}) : fetchText(DSN_CONFIG)])
  let config = isFresh ? options.config : undefined
  let configProblem = configAnswer.problem
  if (!isFresh && configAnswer.text !== undefined) {
    config = parseConfig(configAnswer.text, now)
    if (config === undefined) configProblem = `${pathOf(DSN_CONFIG)}: not the DSN config`
  }
  // A stale config beats none.
  config ??= options.config
  const feed = feedAnswer.text === undefined ? undefined : parseFeed(feedAnswer.text, config?.names ?? {})
  const feedProblem = feedAnswer.problem ?? (feed === undefined ? `${pathOf(DSN_FEED)}: not the DSN feed` : undefined)
  const problems = [feedProblem, configProblem].filter((each): each is string => each !== undefined)
  const data: DsnData = { ok: feed !== undefined, fetchedAt: now, sites: sitesOf(config?.sites ?? DSN_SITES, feed), requests, problems }
  if (feed?.feedAt !== undefined) data.feedAt = feed.feedAt
  if (config !== undefined) data.config = config
  return data
}

// ---------- words ----------

const fx = (value: number) => (Math.round(value * 10) / 10).toString()
const fx2 = (value: number) => (Math.round(value * 100) / 100).toString()

function esc(text: string): string {
  return text.replace(/[\u0000-\u001f]/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

function cut(text: string, length: number): string {
  return text.length <= length ? text : `${text.slice(0, length - 1).trimEnd()}…`
}

const significant = (value: number, digits: number): string => String(Number(value.toPrecision(digits)))

// 40 b/s, 6.4 kb/s, 357 kb/s, 2.97 Mb/s, 28 Mb/s
export function rateText(bitsPerSecond: number): string {
  if (bitsPerSecond >= 1e9) return `${significant(bitsPerSecond / 1e9, 3)} Gb/s`
  if (bitsPerSecond >= 1e6) return `${significant(bitsPerSecond / 1e6, 3)} Mb/s`
  if (bitsPerSecond >= 1e3) return `${significant(bitsPerSecond / 1e3, 3)} kb/s`
  return `${significant(bitsPerSecond, 3)} b/s`
}

// One-way light time: 0.54 s, 5.7 s, 28 s, 9.0 min, 12 min, 24.0 h, 2.1 d
export function lightText(seconds: number): string {
  if (seconds < 10) return `${significant(seconds, 2)} s`
  if (seconds < 59.5) return `${Math.round(seconds)} s`
  if (seconds < 600) return `${(seconds / 60).toFixed(1)} min`
  if (seconds < 3570) return `${Math.round(seconds / 60)} min`
  if (seconds < 172800) return `${(seconds / 3600).toFixed(1)} h`
  return `${(seconds / 86400).toFixed(1)} d`
}

function linkText(link: DsnLink): string {
  const rate = link.down ? (link.rate !== undefined && link.rate > 0 ? rateText(link.rate) : "carrier") : link.up ? "uplink" : "no signal"
  return `${rate} · ${link.lightSeconds === undefined ? "—" : lightText(link.lightSeconds)}`
}

function clock(ms: number): string {
  const at = new Date(ms)
  return `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

// ---------- the pace of a pulse ----------

// A pulse crosses its link in a time that grows with the real light time, but
// compressed, so the Moon's is not a flicker and Voyager's still creeps:
// 8 s times the light time to the 0.38 power, held between 6 s and 10 min.
// Rounded to two figures so a refresh rarely changes it, and a pulse keeps its
// place across redraws.
export function crossingSeconds(lightSeconds: number | undefined): number {
  const raw = 8 * Math.pow(Math.max(lightSeconds ?? 1, 0.01), 0.38)
  return Number(Math.min(600, Math.max(6, raw)).toPrecision(2))
}

// A stable fraction from a string, so each link's pulses sit out of step with
// the others' but always at the same place for the same moment.
function hashUnit(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return ((h >>> 0) % 100000) / 100000
}

// ---------- palettes ----------

type Palette = {
  top: string
  low: string
  star: string
  starOpacity: number
  ink: string
  dim: string
  rule: string
  dish: string
  dishLine: string
  ground: string
  horizon: string
  accent: string
}
// The night in navy with pale steel lines and one amber for the signals; the
// printed chart in navy ink on cream with terracotta, after the sky scenes.
const NIGHT: Palette = {
  top: "#03060d",
  low: "#0b1426",
  star: "#dfe6f5",
  starOpacity: 0.8,
  ink: "#e2e8f2",
  dim: "#8f9db2",
  rule: "#8fb0d6",
  dish: "#0d1628",
  dishLine: "#a7bad6",
  ground: "#050a14",
  horizon: "#3a4c69",
  accent: "#ffb45e",
}
const PAPER: Palette = {
  top: "#f3ecdb",
  low: "#e8dec6",
  star: "#8c734d",
  starOpacity: 0.45,
  ink: "#26304a",
  dim: "#524c3f",
  rule: "#8c734d",
  dish: "#f7f1e3",
  dishLine: "#3d4a6b",
  ground: "#ded2b4",
  horizon: "#8c734d",
  accent: "#bd542e",
}

function colorRules(p: Palette, motion: boolean): string {
  return (
    `.dt{stop-color:${p.top}}.dl{stop-color:${p.low}}.ds{stop-color:${p.low}}` +
    `.st{fill:none;stroke:${p.star};stroke-linecap:round;opacity:${p.starOpacity}}` +
    `.nm{fill:${p.ink}}.dm{fill:${p.dim}}.rl{stroke:${p.rule};stroke-opacity:.22}.rt{fill:${p.dim}}` +
    // A halo in the sky's color behind every word, so a beam or a rule
    // running under it never cuts through the letters.
    `.nm,.dm,.rt{stroke:${p === NIGHT ? "#08101e" : "#efe7d3"};stroke-width:3.2px;stroke-linejoin:round;paint-order:stroke}` +
    `.dh{fill:${p.dish};stroke:${p.dishLine}}.fd{fill:none;stroke:${p.dishLine}}.pd{fill:${p.dish};stroke:${p.dishLine}}` +
    `.gd{fill:${p.ground}}.hz{stroke:${p.horizon}}.hs{stop-color:${p.horizon}}` +
    `.bm{stroke:${p.accent};stroke-opacity:.34}.bi{stroke:${p.rule};stroke-opacity:.35}.ac{fill:${p.accent}}.ao{fill:none;stroke:${p.accent}}` +
    (motion && p === NIGHT ? ".t0{animation:tw 7s ease-in-out infinite alternate}.t1{animation:tw 9s ease-in-out infinite alternate}.t2{animation:tw 11s ease-in-out infinite alternate}" : "")
  )
}

// ---------- layout ----------

// The gutters beside the chat that the app's chrome leaves alone, in percent
// of the window: the sidebar covers the left 8 to 12% and panels open over the
// right, the title bar runs across the top and the message box sits at the
// bottom middle (src/AGENT-RULES.md).
const LEFT = { x: 11, width: 14 }
const RIGHT = { x: 79, width: 13 }
const TOP = { y: 9, height: 38 }
const BOTTOM = { y: 48, height: 38 }

// Each panel's own drawing space; it keeps its shape inside its box. Its
// shape is near the gutters' own, tall and narrow, so it is drawn at 0.8 to
// 1 of its size from a 1000 px window to a wide one, and its type stays
// 11 to 14 px tall at every size.
const W = 160
const H = 352
// Type sizes, in the panel's units: a spacecraft's name, its numbers, the
// ladder's rungs, a site's name and its place.
const NAME = 14.5
const DATA = 12.5
const RUNG = 11.5
// Rough widths of a character, as a share of the type size, to keep words
// apart and inside the panel.
const SANS = 0.54
const MONO = 0.6
// The light-time ladder: a quarter of a light-second at the bottom of the sky,
// a day and a third at the top, on a log scale.
const SKY_TOP = 22
const SKY_BOTTOM = 226
const NEAR = 0.25
const FAR = 1.2e5
const GROUND = 296
// In a left panel the marks stand at MARK_X on the inner side, toward the
// chat, the labels end at LABEL_X just outside them, the dishes stand under
// the marks between CLUSTER_FROM and CLUSTER_TO, and the rungs are named on
// the outer side. A right panel mirrors it.
const LABEL_X = 144
const MARK_X = 152
const CLUSTER_FROM = 72
const CLUSTER_TO = 154
const LABEL_GAP = 34

const RULES: readonly (readonly [number, string])[] = [
  [1, "1 light-second"],
  [60, "1 light-minute"],
  [3600, "1 light-hour"],
  [86400, "1 light-day"],
]

function ladderY(lightSeconds: number | undefined): number {
  if (lightSeconds === undefined) return SKY_BOTTOM
  const share = (Math.log10(Math.min(FAR, Math.max(NEAR, lightSeconds))) - Math.log10(NEAR)) / (Math.log10(FAR) - Math.log10(NEAR))
  return SKY_BOTTOM - share * (SKY_BOTTOM - SKY_TOP)
}

// Labels as near their own heights as they can be without touching: pushed
// apart top to bottom, then back up from the floor, then down from the ceiling.
export function spread(wanted: readonly number[], gap: number, top: number, bottom: number): number[] {
  const placed = [...wanted]
  for (let i = 1; i < placed.length; i++) placed[i] = Math.max(placed[i] ?? 0, (placed[i - 1] ?? 0) + gap)
  for (let i = placed.length - 1; i >= 0; i--) placed[i] = Math.min(placed[i] ?? 0, i === placed.length - 1 ? bottom : (placed[i + 1] ?? 0) - gap)
  for (let i = 0; i < placed.length; i++) placed[i] = Math.max(placed[i] ?? 0, i === 0 ? top : (placed[i - 1] ?? 0) + gap)
  return placed
}

// A dish in its own frame: the axis at the origin, looking up. A parabolic bowl
// with depth, the feed legs meeting at the subreflector, and a tapered
// pedestal standing to the ground.
function bowlPath(r: number): string {
  return `M${fx(-r)} ${fx(-0.42 * r)}Q0 ${fx(0.38 * r)} ${fx(r)} ${fx(-0.42 * r)}L${fx(0.9 * r)} ${fx(-0.5 * r)}Q0 ${fx(0.18 * r)} ${fx(-0.9 * r)} ${fx(-0.5 * r)}Z`
}
function feedPath(r: number): string {
  return `M${fx(-0.7 * r)} ${fx(-0.36 * r)}L0 ${fx(-1.04 * r)}L${fx(0.7 * r)} ${fx(-0.36 * r)}M${fx(-0.17 * r)} ${fx(-1.07 * r)}h${fx(0.34 * r)}`
}
function pedestalPath(r: number, height: number): string {
  return `M${fx(-0.16 * r)} 0L${fx(0.16 * r)} 0L${fx(0.4 * r)} ${fx(height)}L${fx(-0.4 * r)} ${fx(height)}Z`
}

type Slot = { x: number; base: number; scale: number; isBack: boolean }

// Where each dish of a site stands: the front row takes every other dish and
// the back row the rest, a little higher and smaller, so six fit in the space.
function slotsOf(count: number, side: "left" | "right"): Slot[] {
  const front = Math.ceil(count / 2)
  const back = count - front
  const width = CLUSTER_TO - CLUSTER_FROM
  const slots: Slot[] = []
  for (let i = 0; i < count; i++) {
    const isBack = i % 2 === 1
    const index = Math.floor(i / 2)
    const x = isBack ? CLUSTER_FROM + ((index + 1) * width) / (back + 1) : CLUSTER_FROM + ((index + 0.5) * width) / front
    slots.push({ x: side === "left" ? x : W - x, base: isBack ? GROUND - 9 : GROUND, scale: isBack ? 0.8 : 1, isBack })
  }
  return slots
}

type Pulse = { key: string; from: [number, number]; to: [number, number]; seconds: number; isDown: boolean }

// A panel in two layers: `under` the moving pulses (the ladder, the beams and
// the dishes) and `over` them (the words), so a pulse never crosses a label.
type Panel = { under: string; over: string; pulses: Pulse[]; shown: number }

// One site's panel: the ladder, the spacecraft at their light times, and the
// dishes turned toward them.
// follow: the spacecraft code the settings follow (dsn.follow), marked and always listed.
function sitePanel(site: DsnSite, side: "left" | "right", isLive: boolean, now: number, follow?: string): Panel {
  const mirror = (x: number) => (side === "left" ? x : W - x)
  const outer = side === "left" ? "start" : "end"
  const inner = side === "left" ? "end" : "start"

  // Each spacecraft once, with its own light time, its fastest downlink and
  // every dish on it.
  type Craft = { link: DsnLink; dishes: number[] }
  const crafts: Craft[] = []
  site.dishes.forEach((dish, dishIndex) => {
    for (const link of dish.links) {
      const known = crafts.find(each => each.link.code.toLowerCase() === link.code.toLowerCase())
      if (known === undefined) {
        crafts.push({ link: { ...link }, dishes: [dishIndex] })
        continue
      }
      known.dishes.push(dishIndex)
      const merged: DsnLink = { ...known.link, up: known.link.up || link.up, down: known.link.down || link.down }
      if (link.rate !== undefined) merged.rate = Math.max(known.link.rate ?? 0, link.rate)
      if (merged.lightSeconds === undefined && link.lightSeconds !== undefined) merged.lightSeconds = link.lightSeconds
      known.link = merged
    }
  })
  // Farthest first, as the ladder reads from the top.
  crafts.sort((a, b) => (b.link.lightSeconds ?? 0) - (a.link.lightSeconds ?? 0))
  const room = Math.floor((SKY_BOTTOM - SKY_TOP) / LABEL_GAP) + 1
  const isFollowed = (craft: Craft): boolean => follow !== undefined && craft.link.code.toLowerCase() === follow
  const shown = crafts.slice(0, room)
  // the followed spacecraft keeps its place on a crowded ladder
  const followed = crafts.findIndex(isFollowed)
  if (followed >= room && room > 0) shown.splice(room - 1, 1, crafts[followed] as Craft)
  shown.sort((a, b) => (b.link.lightSeconds ?? 0) - (a.link.lightSeconds ?? 0))
  const heights = spread(shown.map(craft => ladderY(craft.link.lightSeconds)), LABEL_GAP, SKY_TOP, SKY_BOTTOM)
  const marks = new Map<string, number>()
  shown.forEach((craft, index) => marks.set(craft.link.code.toLowerCase(), heights[index] ?? SKY_BOTTOM))

  // Each label: the name over its numbers, ending just outside its mark. Where
  // each reaches toward the outer edge, so the rungs' names can keep clear.
  let labels = ""
  const reach: { top: number; bottom: number; width: number }[] = []
  shown.forEach((craft, index) => {
    const y = heights[index] ?? SKY_BOTTOM
    const live = craft.link.up || craft.link.down
    const x = mirror(MARK_X)
    const name = cut(craft.link.name, Math.floor(LABEL_X / (NAME * SANS)))
    const numbers = linkText(craft.link)
    labels +=
      (live ? `<circle class="ac" cx="${fx(x)}" cy="${fx(y)}" r="6" opacity=".18"/><circle class="ac" cx="${fx(x)}" cy="${fx(y)}" r="2.6"/>` : `<circle class="ao" cx="${fx(x)}" cy="${fx(y)}" r="2.5" stroke-width="1.1"/>`) +
      (isFollowed(craft) ? `<circle class="ao" cx="${fx(x)}" cy="${fx(y)}" r="11" stroke-width="2"/>` : "") +
      `<text class="nm${isFollowed(craft) ? " strong" : ""}" x="${fx(mirror(LABEL_X))}" y="${fx(y + 5)}" font-size="${NAME}" text-anchor="${inner}">${esc(name)}</text>` +
      `<text class="dm mono" x="${fx(mirror(LABEL_X))}" y="${fx(y + 5 + DATA * 1.3)}" font-size="${DATA}" text-anchor="${inner}">${esc(numbers)}</text>`
    reach.push({ top: y + 5 - NAME * 0.8, bottom: y + 5 + DATA * 1.3 + 3, width: Math.max(name.length * NAME * SANS, numbers.length * DATA * MONO) })
  })
  if (isLive && crafts.length === 0) {
    labels += `<text class="dm" x="${fx(mirror(LABEL_X))}" y="${fx((SKY_TOP + SKY_BOTTOM) / 2)}" font-size="${DATA}" text-anchor="${inner}">no spacecraft now</text>`
  }
  if (crafts.length > shown.length) {
    labels += `<text class="dm mono" x="${fx(mirror(2))}" y="${fx(SKY_BOTTOM + LABEL_GAP)}" font-size="${DATA}" text-anchor="${outer}">+${crafts.length - shown.length} more</text>`
  }

  // The ladder: a faint rule at each light-second, minute, hour and day, run
  // to the marks, each named on the outer side.
  let svg = ""
  for (const [seconds, words] of RULES) {
    const y = ladderY(seconds)
    svg += `<path class="rl" d="M${fx(mirror(0))} ${fx(y)}H${fx(mirror(MARK_X + 6))}" stroke-width=".8"/>`
    // Over the line, or else under it, wherever no label reaches.
    const width = words.length * RUNG * SANS
    const isClear = (baseline: number) => reach.every(label => label.bottom + 3 < baseline - RUNG * 0.8 || label.top - 3 > baseline + 2 || LABEL_X - label.width > width + 6)
    const baseline = [y - 3.5, y + RUNG + 1.5].find(isClear)
    if (baseline !== undefined) svg += `<text class="rt" x="${fx(mirror(2))}" y="${fx(baseline)}" font-size="${RUNG}" text-anchor="${outer}">${words}</text>`
  }

  // The ground: a horizon fading out at the panel's sides and a low rise under
  // the dishes.
  const from = mirror(CLUSTER_FROM - 16)
  const to = mirror(Math.min(W, CLUSTER_TO + 6))
  const low = Math.min(from, to)
  const high = Math.max(from, to)
  svg +=
    `<path class="gd" d="M${fx(low)} ${GROUND}C${fx(low + 22)} ${GROUND - 9} ${fx(high - 22)} ${GROUND - 9} ${fx(high)} ${GROUND}Z"/>` +
    `<rect x="0" y="${GROUND - 0.5}" width="${W}" height="1" fill="url(#hz-${side})"/>`

  // The dishes, back row first. A dish on a spacecraft turns toward its mark;
  // one at rest keeps the angle the feed gives it, folded to east on the
  // right and west on the left.
  const slots = slotsOf(site.dishes.length, side)
  const pulses: Pulse[] = []
  let beams = ""
  let back = ""
  let front = ""
  site.dishes.forEach((dish, index) => {
    const slot = slots[index]
    if (slot === undefined) return
    const radius = (dish.type.startsWith("70") ? 16.5 : 12) * slot.scale
    const height = (dish.type.startsWith("70") ? 24 : 17) * slot.scale
    const axis: [number, number] = [slot.x, slot.base - height]
    const targets = dish.links.filter(link => marks.has(link.code.toLowerCase()))
    let tilt: number
    const first = targets[0]
    if (first !== undefined) {
      const dx = mirror(MARK_X) - axis[0]
      const dy = (marks.get(first.code.toLowerCase()) ?? SKY_BOTTOM) - axis[1]
      tilt = (Math.atan2(dx, -dy) * 180) / Math.PI
    } else if (isLive && dish.elevation !== undefined) {
      const away = 90 - Math.min(90, Math.max(0, dish.elevation))
      tilt = (dish.azimuth ?? 0) % 360 < 180 ? away : -away
    } else {
      tilt = 0
    }
    tilt = Math.max(-80, Math.min(80, tilt))
    const radians = (tilt * Math.PI) / 180
    const feed: [number, number] = [axis[0] + 1.04 * radius * Math.sin(radians), axis[1] - 1.04 * radius * Math.cos(radians)]
    for (const link of targets) {
      const mark: [number, number] = [mirror(MARK_X), marks.get(link.code.toLowerCase()) ?? SKY_BOTTOM]
      const live = link.up || link.down
      beams += `<path class="${live ? "bm" : "bi"}" d="M${fx(feed[0])} ${fx(feed[1])}L${fx(mark[0])} ${fx(mark[1])}" stroke-width=".8"${live ? "" : " stroke-dasharray=\"2 3\""}/>`
      const seconds = crossingSeconds(link.lightSeconds)
      if (link.up) pulses.push({ key: `${site.id}|${dish.id}|${link.code}|up`, from: feed, to: mark, seconds, isDown: false })
      if (link.down) pulses.push({ key: `${site.id}|${dish.id}|${link.code}|down`, from: feed, to: mark, seconds, isDown: true })
    }
    const isIdle = targets.length === 0
    const drawing =
      `<g transform="translate(${fx(axis[0])} ${fx(axis[1])})"${isIdle ? ` opacity="${slot.isBack ? ".5" : ".62"}"` : slot.isBack ? " opacity=\".85\"" : ""}>` +
      `<path class="pd" d="${pedestalPath(radius, height)}" stroke-width=".8"/>` +
      `<g transform="rotate(${fx(tilt)})"><path class="fd" d="${feedPath(radius)}" stroke-width=".7"/><path class="dh" d="${bowlPath(radius)}" stroke-width=".9"/></g></g>`
    if (slot.isBack) back += drawing
    else front += drawing
  })

  // The plaque under the ground: the site, its region and its time now.
  const plaqueX = fx(mirror(2))
  const local = site.utcOffsetMs === undefined || !isLive ? site.place : `${site.place} · ${clock(now + site.utcOffsetMs)}`
  const plaque =
    `<text class="nm caps strong" x="${plaqueX}" y="${GROUND + 24}" font-size="13" text-anchor="${outer}">${esc(site.name.toUpperCase())}</text>` +
    `<text class="dm mono" x="${plaqueX}" y="${GROUND + 42}" font-size="${DATA}" text-anchor="${outer}">${esc(local)}</text>`

  return { under: svg + beams + back + front, over: labels + plaque, pulses, shown: shown.length }
}

// Words into lines of at most `chars` characters, breaking between words.
function wrapped(text: string, chars: number): string[] {
  const out: string[] = []
  for (const word of text.split(" ")) {
    const last = out[out.length - 1]
    if (last !== undefined && last.length + 1 + word.length <= chars) out[out.length - 1] = `${last} ${word}`
    else out.push(word)
  }
  return out
}

// The title panel: what this is, when it is from, and how to read it.
function titlePanel(data: DsnData): string {
  let y = 0
  let svg = ""
  // Each line as written, wrapped further only where the panel is too narrow.
  const lines = (written: readonly string[], cls: string, size: number, gap = 0) => {
    y += gap
    const chars = Math.floor((W - 4) / (size * (cls.includes("mono") ? MONO : cls.includes("caps") ? SANS + 0.2 : SANS)))
    for (const line of written.flatMap(each => wrapped(each, chars))) {
      y += size * 1.3
      svg += `<text class="${cls}" x="2" y="${fx(y)}" font-size="${size}">${esc(line)}</text>`
    }
  }
  lines(["DEEP SPACE", "NETWORK"], "nm caps strong", 14, 4)
  if (!data.ok) {
    lines(["NASA DSN Now"], "dm mono", DATA, 4)
    lines(["The feed is not answering.", "The dishes are shown", "at rest until it does."], "dm", DATA, 12)
    return svg
  }
  const at = data.feedAt ?? data.fetchedAt
  const day = new Date(at)
  lines(["NASA DSN Now", `${MONTHS[day.getUTCMonth()]} ${day.getUTCDate()}, ${clock(at)} UTC`], "dm mono", DATA, 4)
  const crafts = new Map<string, DsnLink>()
  for (const site of data.sites) for (const dish of site.dishes) for (const link of dish.links) if (link.up || link.down) crafts.set(link.code.toLowerCase(), link)
  const farthest = [...crafts.values()].filter(link => link.lightSeconds !== undefined).sort((a, b) => (b.lightSeconds ?? 0) - (a.lightSeconds ?? 0))[0]
  lines([`${crafts.size} spacecraft`, "in contact"], "nm", NAME, 12)
  if (farthest?.lightSeconds !== undefined) {
    lines([`farthest: ${farthest.name}`], "nm", NAME)
    lines([`${lightText(farthest.lightSeconds)} of light away`], "dm mono", DATA)
  }
  lines(["beside each spacecraft:", "data rate · light time"], "dm", DATA, 12)
  lines(["height in the sky:", "light time"], "dm", DATA, 6)
  lines(["pulses run out and back", "slower the farther", "they go (scaled)"], "dm", DATA, 6)
  return svg
}

// The background stars, the same every time.
function starField(motion: boolean, now: number): string {
  let state = 0x2f6d1a9b
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
  const groups = ["", "", ""]
  for (let i = 0; i < 240; i++) {
    const x = Math.round(random() * 1600)
    const y = Math.round(random() * 1000)
    groups[i % 3] = `${groups[i % 3] ?? ""}M${x} ${y}h0`
  }
  const seconds = now / 1000
  return groups
    .map((d, i) => {
      const period = [7, 9, 11][i] ?? 7
      // Twinkling resumes where it was when the drawing is replaced.
      const delay = motion ? ` style="animation-delay:-${fx2(seconds % (period * 2))}s"` : ""
      return `<path class="st t${i}" stroke-width="${[1.3, 1.8, 2.4][i]}" d="${d}"${delay}/>`
    })
    .join("")
}

// Everything moving, as CSS: each pulse slides along its own link, fading in
// and out at the ends, and where it is depends only on the moment, so a new
// drawing picks up each pulse where the last one left it.
function pulseMarkup(pulses: readonly Pulse[], now: number, prefix: string): { svg: string; css: string } {
  let svg = ""
  let css = ""
  const seconds = now / 1000
  pulses.forEach((pulse, index) => {
    const dx = pulse.to[0] - pulse.from[0]
    const dy = pulse.to[1] - pulse.from[1]
    const length = Math.hypot(dx, dy)
    if (length < 4) return
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI
    // At rest (no motion) an outgoing pulse waits a third of the way out and
    // a returning one two thirds; the keyframes run from the link's end to end.
    const rest = pulse.isDown ? 0.66 : 0.34
    const name = `${prefix}${index}`
    css += `@keyframes ${name}{0%{transform:translateX(${fx(-rest * length)}px);opacity:0}7%{opacity:1}93%{opacity:1}100%{transform:translateX(${fx((1 - rest) * length)}px);opacity:0}}`
    const phase = (seconds + hashUnit(pulse.key) * pulse.seconds) % pulse.seconds
    svg +=
      `<g transform="translate(${fx(pulse.from[0])} ${fx(pulse.from[1])}) rotate(${fx(angle)})">` +
      `<g style="animation:${name} ${pulse.seconds}s linear -${fx2(phase)}s infinite${pulse.isDown ? " reverse" : ""}">` +
      `<circle class="ac" cx="${fx(rest * length)}" cy="0" r="4.6" opacity=".2"/><circle class="ac" cx="${fx(rest * length)}" cy="0" r="1.8"/></g></g>`
  })
  return { svg, css }
}

const nested = (box: { x: number; width: number }, row: { y: number; height: number }, align: string, body: string): string =>
  `<svg x="${box.x}%" y="${row.y}%" width="${box.width}%" height="${row.height}%" viewBox="0 0 ${W} ${H}" preserveAspectRatio="${align} meet">${body}</svg>`

// The whole backdrop. now is the moment the drawing will be shown; the pulses
// and the site clocks are set for it.
export function renderDsn(data: DsnData, look: DsnLook, now: number = data.fetchedAt, follow?: string): string {
  const motion = data.ok
  const byId = (id: string): DsnSite => data.sites.find(site => site.id === id) ?? sitesOf(DSN_SITES, undefined).find(site => site.id === id) ?? { id, name: id, place: "", lat: 0, lon: 0, dishes: [] }
  const panels = [
    { site: byId("gdscc"), side: "left" as const, box: LEFT, row: BOTTOM, prefix: "g" },
    { site: byId("mdscc"), side: "right" as const, box: RIGHT, row: TOP, prefix: "m" },
    { site: byId("cdscc"), side: "right" as const, box: RIGHT, row: BOTTOM, prefix: "c" },
  ]
  let body = ""
  let keyframes = ""
  for (const each of panels) {
    const panel = sitePanel(each.site, each.side, data.ok, now, follow?.toLowerCase())
    const moving = motion ? pulseMarkup(panel.pulses.slice(0, 16), now, each.prefix) : { svg: "", css: "" }
    keyframes += moving.css
    body += nested(each.box, each.row, "xMidYMax", panel.under + moving.svg + panel.over)
  }
  body += nested(LEFT, TOP, "xMidYMin", titlePanel(data))

  const colors = look === "dark" ? colorRules(NIGHT, motion) : look === "light" ? colorRules(PAPER, motion) : `${colorRules(PAPER, motion)}@media (prefers-color-scheme: dark){${colorRules(NIGHT, motion)}}`
  const style =
    "text{font-family:ui-sans-serif,system-ui,-apple-system,Helvetica,Arial,sans-serif}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}" +
    ".caps{letter-spacing:.16em}.strong{font-weight:600}" +
    "@keyframes tw{from{opacity:.25}to{opacity:.9}}" +
    colors +
    keyframes +
    // Without motion the pulses wait at their resting places and the stars
    // hold still.
    (motion ? "@media (prefers-reduced-motion: reduce){*{animation:none!important}}" : "")
  const fade = (side: string, x1: string, x2: string) =>
    `<linearGradient id="hz-${side}" x1="${x1}" y1="0" x2="${x2}" y2="0"><stop offset="0" class="hs" stop-opacity="0"/><stop offset=".25" class="hs" stop-opacity="1"/><stop offset="1" class="hs" stop-opacity="1"/></linearGradient>`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${style}</style>` +
    `<defs><linearGradient id="dsn-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="dt"/><stop offset="1" class="dl"/></linearGradient>` +
    // The horizon fades toward the window's edge on each side.
    fade("left", "0", "1") +
    fade("right", "1", "0") +
    `<linearGradient id="dsn-band" x1="0" y1="0" x2="1" y2="0"><stop offset="0" class="ds" stop-opacity="0"/><stop offset=".12" class="ds" stop-opacity=".55"/>` +
    `<stop offset=".88" class="ds" stop-opacity=".55"/><stop offset="1" class="ds" stop-opacity="0"/></linearGradient></defs>` +
    `<rect width="100%" height="100%" fill="url(#dsn-sky)"/>` +
    `<svg width="100%" height="100%" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">${starField(motion, now)}</svg>` +
    body +
    `<rect x="24%" y="0" width="56%" height="100%" fill="url(#dsn-band)"/></svg>`
  )
}
