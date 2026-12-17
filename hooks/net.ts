// The Network scene: the person's own internet line, measured two ways and
// drawn as a dial in the left gutter and the last six hours in the right.
//
// Passive, always: every fetch the mod already makes (ESPN, Kalshi, adsb.lol,
// Open-Meteo, NASA, Lichess) goes through the runtime's getter, which hands
// its timing here (noteNet). That costs no request of its own. The host reads
// the whole answer before handing it over, so the first byte is not seen: a
// small answer's whole time stands for the host's latency, and a large one's
// throughput is estimated from its size over its time less that latency.
//
// Active, only while the Network scene is on show and `net.test` is not
// "off": a light test at most every TEST_EVERY_MS, against Cloudflare's
// public speed-test endpoints (speed.cloudflare.com/__down and /__up, the
// ones Cloudflare's own MIT-licensed client measures against). A few
// bytes=0 round trips for latency and jitter, then a 1 MB download, stepped
// up to 4 MB samples only when the line is fast, never past TEST_MOST_BYTES
// a test or DAY_MOST_BYTES a day. Upload only under "full". Each session
// claims a test in the shared file first, so open chats do not test twice.
//
// What is kept: per fetch, the host alone (never the address or its query),
// when, how long, the size on the wire and the status; per test, its times,
// sizes and results. No header is kept: Cloudflare's answers name the
// person's address, city and network (cf-meta-*), and none of it is read.
// The history is `.themes-net.json` in the settings folder, seven days of it.

import type { FeedContext, FeedLook, SharedFiles } from "./feeds"

export const NET_FILE = ".themes-net.json"
export const TEST_HOST = "speed.cloudflare.com"
export const DOWN_URL = `https://${TEST_HOST}/__down?bytes=`
export const UP_URL = `https://${TEST_HOST}/__up`

// The scene reads the history again every minute (no request), and runs a
// test when one is due.
export const NET_EVERY_MS = 60_000
export const TEST_EVERY_MS = 10 * 60_000
// A test moves at most this much, download and upload together; a request at
// most REQUEST_MOST_BYTES (the host takes 4 MiB a request); a day's tests at
// most DAY_MOST_BYTES, after which a test is the round trips alone.
export const TEST_MOST_BYTES = 10_000_000
export const FIRST_BYTES = 1_000_000
export const REQUEST_MOST_BYTES = 4_000_000
export const DAY_MOST_BYTES = 250_000_000
// Round trips a test makes; the first opens the connection and is left out.
export const PROBES = 5
// A sample whose transfer took this long is enough to stop stepping up; one
// under SHORTEST_MS is too short to time.
const ENOUGH_MS = 150
const SHORTEST_MS = 10
// Seven days, and at most so many entries, whichever is less.
export const KEEP_MS = 7 * 24 * 60 * 60_000
export const KEEP_SAMPLES = 4000
export const KEEP_TESTS = 1200
// Fetches noted and not yet saved; a session saves them at most every
// SAVE_EVERY_MS.
export const PENDING_MOST = 1000
export const SAVE_EVERY_MS = 5 * 60_000
// A claim with no test after it this long is a test still running.
const CLAIM_MS = 2 * 60_000
// The right gutter's span, and how old evidence may be to say offline.
export const HISTORY_MS = 6 * 60 * 60_000
const STALE_MS = 15 * 60_000
// An answer this small is latency; one this large is throughput too.
const SMALL_BYTES = 32 * 1024
const LARGE_BYTES = 128 * 1024

export type NetMode = "off" | "light" | "full"
export const NET_MODES: readonly NetMode[] = ["off", "light", "full"]
export const modeOf = (settings: Readonly<Record<string, unknown>>): NetMode => NET_MODES.find(mode => mode === settings.test) ?? "light"

// One fetch the mod made, as kept: no address, no header.
export type NetSample = { at: number; host: string; ms: number; bytes?: number; status?: number; failed?: true }
export type Transfer = { bytes: number; ms: number }
// One active test. `offline` when its round trips had no answer at all.
export type NetTest = {
  at: number
  by: "auto" | "asked"
  probes: number[]
  latencyMs?: number
  jitterMs?: number
  down: Transfer[]
  downMbps?: number
  up: Transfer[]
  upMbps?: number
  bytes: number
  failed?: string
  offline?: true
  note?: string
}
export type NetHistory = { v: 1; samples: NetSample[]; tests: NetTest[]; claim?: { at: number; id: string } }
export type NetData = { ok: boolean; now: number; mode: NetMode; history: NetHistory; note?: string }

// What the runtime's getter takes: a URL, and for the upload a POST body.
export type NetInit = { method?: string; body?: string }
export type NetGet = (url: string, init?: NetInit) => Promise<string>
// What the getter reports of each fetch.
export type FetchTiming = { url: string; at: number; end: number; status?: number; headers?: Readonly<Record<string, string>>; length?: number; error?: string }

// ---------- the passive record ----------

export const hostOf = (url: string): string => (url.replace(/^[a-z]+:\/\//i, "").split(/[/?#]/)[0] ?? "").replace(/^[^@]*@/, "").toLowerCase()

// The answer's size on the wire: its content-length, else the text's length
// when it came uncompressed; unknown for a compressed answer of no stated size.
function wireBytes(timing: FetchTiming): number | undefined {
  const stated = Number(timing.headers?.["content-length"])
  if (Number.isFinite(stated) && stated >= 0) return stated
  const encoding = (timing.headers?.["content-encoding"] ?? "identity").toLowerCase()
  return encoding === "identity" ? timing.length : undefined
}

function sampleOf(host: string, timing: FetchTiming): NetSample {
  const ms = round1(Math.max(0, timing.end - timing.at))
  if (timing.status === undefined) return { at: timing.at, host, ms, failed: true }
  const bytes = wireBytes(timing)
  return { at: timing.at, host, ms, status: timing.status, ...(bytes === undefined ? {} : { bytes }) }
}

const pending: NetSample[] = []
const timings = new Map<string, FetchTiming>()
let savedAt = Number.NEGATIVE_INFINITY
let saving: Promise<unknown> | undefined

// Every fetch's timing, from the getter. The test endpoint's own are held for
// the test that made them (takeTiming); the rest wait to be saved, and are
// saved at most every SAVE_EVERY_MS. It never rejects.
export function noteNet(timing: FetchTiming, files?: SharedFiles): Promise<void> {
  const host = hostOf(timing.url)
  if (host === TEST_HOST) {
    timings.delete(timing.url)
    timings.set(timing.url, timing)
    for (const key of [...timings.keys()].slice(0, Math.max(0, timings.size - 16))) timings.delete(key)
    return Promise.resolve()
  }
  pending.push(sampleOf(host, timing))
  if (pending.length > PENDING_MOST) pending.splice(0, pending.length - PENDING_MOST)
  if (files === undefined || saving !== undefined || timing.end - savedAt < SAVE_EVERY_MS) return Promise.resolve()
  savedAt = timing.end
  const save = saveNet(files, timing.end)
    .catch(() => undefined)
    .finally(() => {
      saving = undefined
    })
  saving = save
  return save.then(() => undefined)
}

// The timing of the latest fetch of exactly this address, taken once.
export function takeTiming(url: string): FetchTiming | undefined {
  const timing = timings.get(url)
  timings.delete(url)
  return timing
}

// What this session noted and has not saved, for the tests.
export const pendingSamples = (): readonly NetSample[] => pending
export function resetNet(): void {
  pending.splice(0)
  timings.clear()
  savedAt = Number.NEGATIVE_INFINITY
  saving = undefined
}

// ---------- the history file ----------

export const emptyHistory = (): NetHistory => ({ v: 1, samples: [], tests: [] })
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)
const optional = <T>(key: string, value: T | undefined): Record<string, T> => (value === undefined ? {} : { [key]: value })

function sampleFrom(raw: unknown): NetSample | undefined {
  if (!isObject(raw) || !finite(raw.at) || !finite(raw.ms) || typeof raw.host !== "string" || !/^[a-z0-9.-]{1,80}(:\d+)?$/.test(raw.host)) return undefined
  return { at: raw.at, host: raw.host, ms: raw.ms, ...optional("bytes", finite(raw.bytes) ? raw.bytes : undefined), ...optional("status", finite(raw.status) ? raw.status : undefined), ...(raw.failed === true ? { failed: true as const } : {}) }
}
const transfersFrom = (raw: unknown): Transfer[] => (Array.isArray(raw) ? raw.filter((each): each is Transfer => isObject(each) && finite(each.bytes) && finite(each.ms)).map(each => ({ bytes: each.bytes, ms: each.ms })) : [])
function testFrom(raw: unknown): NetTest | undefined {
  if (!isObject(raw) || !finite(raw.at)) return undefined
  const text = (value: unknown) => (typeof value === "string" ? value.slice(0, 200) : undefined)
  return {
    at: raw.at,
    by: raw.by === "asked" ? "asked" : "auto",
    probes: Array.isArray(raw.probes) ? raw.probes.filter(finite) : [],
    ...optional("latencyMs", finite(raw.latencyMs) ? raw.latencyMs : undefined),
    ...optional("jitterMs", finite(raw.jitterMs) ? raw.jitterMs : undefined),
    down: transfersFrom(raw.down),
    ...optional("downMbps", finite(raw.downMbps) ? raw.downMbps : undefined),
    up: transfersFrom(raw.up),
    ...optional("upMbps", finite(raw.upMbps) ? raw.upMbps : undefined),
    bytes: finite(raw.bytes) ? raw.bytes : 0,
    ...optional("failed", text(raw.failed)),
    ...(raw.offline === true ? { offline: true as const } : {}),
    ...optional("note", text(raw.note)),
  }
}

// The file as written, read defensively: anything malformed is left out.
export function historyOf(text: string | undefined): NetHistory {
  let raw: unknown
  try {
    raw = JSON.parse(text ?? "null")
  } catch {
    return emptyHistory()
  }
  if (!isObject(raw)) return emptyHistory()
  const samples = Array.isArray(raw.samples) ? raw.samples.map(sampleFrom).filter((each): each is NetSample => each !== undefined) : []
  const tests = Array.isArray(raw.tests) ? raw.tests.map(testFrom).filter((each): each is NetTest => each !== undefined) : []
  const claim = isObject(raw.claim) && finite(raw.claim.at) && typeof raw.claim.id === "string" ? { at: raw.claim.at, id: raw.claim.id } : undefined
  return { v: 1, samples, tests, ...(claim === undefined ? {} : { claim }) }
}

// Seven days at most, in time order, once each, and at most so many.
export function pruned(history: NetHistory, now: number): NetHistory {
  const inside = (at: number) => at >= now - KEEP_MS && at <= now + 60_000
  const seen = new Set<string>()
  const samples = history.samples
    .filter(each => inside(each.at))
    .sort((a, b) => a.at - b.at)
    .filter(each => {
      const key = `${each.at}|${each.host}|${each.ms}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(-KEEP_SAMPLES)
  const times = new Set<number>()
  const tests = history.tests
    .filter(each => inside(each.at))
    .sort((a, b) => a.at - b.at)
    .filter(each => (times.has(each.at) ? false : (times.add(each.at), true)))
    .slice(-KEEP_TESTS)
  const claim = history.claim !== undefined && now - history.claim.at < TEST_EVERY_MS ? history.claim : undefined
  return { v: 1, samples, tests, ...(claim === undefined ? {} : { claim }) }
}

const serialized = (history: NetHistory): string => `${JSON.stringify(history)}\n`

// The file with this session's noted fetches added, pruned, written back.
export async function saveNet(files: SharedFiles, now: number): Promise<NetHistory> {
  const taken = pending.splice(0)
  try {
    const history = historyOf(await files.read(NET_FILE))
    const merged = pruned({ ...history, samples: [...history.samples, ...taken] }, now)
    // written only when something was added or aged out
    const isSame = taken.length === 0 && merged.samples.length === history.samples.length && merged.tests.length === history.tests.length && merged.claim?.id === history.claim?.id
    if (!isSame) await files.write(NET_FILE, serialized(merged))
    return merged
  } catch (error) {
    pending.unshift(...taken)
    throw error
  }
}

// ---------- the budget ----------

// The next automatic test: TEST_EVERY_MS after the last test or claim.
export function nextTestAt(history: NetHistory): number {
  let last = history.claim?.at ?? Number.NEGATIVE_INFINITY
  for (const test of history.tests) last = Math.max(last, test.at)
  return last + TEST_EVERY_MS
}

function dayStart(now: number): number {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

// What the tests moved since local midnight, and how many there were.
export function dayOf(history: NetHistory, now: number): { bytes: number; tests: number } {
  const start = dayStart(now)
  const today = history.tests.filter(test => test.at >= start && test.at <= now + 60_000)
  return { bytes: today.reduce((sum, test) => sum + test.bytes, 0), tests: today.length }
}

const isInFlight = (history: NetHistory, now: number): boolean => history.claim !== undefined && now - history.claim.at < CLAIM_MS && !history.tests.some(test => test.at >= (history.claim?.at ?? 0))

// ---------- the active test ----------

const median = (values: readonly number[]): number | undefined => {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}
// Jitter as the mean step between consecutive round trips (RFC 3550's idea).
const jitterOf = (values: readonly number[]): number | undefined => {
  if (values.length < 2) return undefined
  let sum = 0
  for (let index = 1; index < values.length; index++) sum += Math.abs((values[index] ?? 0) - (values[index - 1] ?? 0))
  return sum / (values.length - 1)
}
const round1 = (value: number): number => Math.round(value * 10) / 10
const significant = (value: number, digits = 3): number => Number(value.toPrecision(digits))

// Megabits a second from bytes moved in a transfer of `ms` milliseconds.
export const mbpsOf = (bytes: number, ms: number): number => (bytes * 8) / (ms * 1000)

// A direction's rate: its largest sample, the one the latency throws least,
// its transfer the whole time less one round trip. A sample too short to time
// counts as SHORTEST_MS, which makes its rate a floor.
export function rateOf(transfers: readonly Transfer[], latencyMs: number): number | undefined {
  const largest = [...transfers].sort((a, b) => a.bytes - b.bytes || a.ms - b.ms).pop()
  if (largest === undefined) return undefined
  return significant(mbpsOf(largest.bytes, Math.max(SHORTEST_MS, largest.ms - latencyMs)))
}

type Answer = { ms: number; error?: string; isOffline?: boolean }

// One request through the getter, timed by the getter itself.
async function timed(get: NetGet, url: string, init?: NetInit): Promise<Answer> {
  try {
    await get(url, init)
  } catch {
    const timing = takeTiming(url)
    return timing?.status !== undefined ? { ms: 0, error: `the test endpoint answered ${timing.status}` } : { ms: 0, error: "no answer", isOffline: true }
  }
  const timing = takeTiming(url)
  return timing === undefined ? { ms: 0, error: "the request was not timed" } : { ms: Math.max(0, timing.end - timing.at) }
}

export type TestPlan = { now: number; mode: "light" | "full"; by: "auto" | "asked"; dayBytes: number }

// The round trips, the download stepped up while the line is fast, and the
// upload under "full". Never throws: what went wrong is in `failed`.
export async function runTest(get: NetGet, plan: TestPlan): Promise<NetTest> {
  const test: NetTest = { at: plan.now, by: plan.by, probes: [], down: [], up: [], bytes: 0 }
  for (let index = 0; index < PROBES; index++) {
    const answer = await timed(get, `${DOWN_URL}0`)
    if (answer.error !== undefined) {
      const kept = test.probes.length === 0 ? {} : { latencyMs: round1(median(test.probes) ?? 0) }
      return { ...test, ...kept, failed: answer.error, ...(answer.isOffline === true ? { offline: true as const } : {}) }
    }
    if (index > 0) test.probes.push(round1(answer.ms))
  }
  const latency = median(test.probes) ?? 0
  test.latencyMs = round1(latency)
  const jitter = jitterOf(test.probes)
  if (jitter !== undefined) test.jitterMs = round1(jitter)

  const dayRoom = DAY_MOST_BYTES - plan.dayBytes
  if (dayRoom < FIRST_BYTES) return { ...test, note: `today's ${DAY_MOST_BYTES / 1e6} MB of test data is used, so the round trips alone until midnight` }
  // Under "full" the download keeps half the test's bytes for the upload.
  const steps = async (direction: "down" | "up", room: number): Promise<void> => {
    let size = FIRST_BYTES
    let moved = 0
    while (moved + size <= room) {
      const answer = direction === "down" ? await timed(get, `${DOWN_URL}${size}`) : await timed(get, UP_URL, { method: "POST", body: "0".repeat(size) })
      if (answer.error !== undefined) {
        test.failed = `the ${size / 1e6} MB ${direction === "down" ? "download" : "upload"}: ${answer.error}`
        return
      }
      test[direction].push({ bytes: size, ms: round1(answer.ms) })
      moved += size
      test.bytes += size
      if (answer.ms - latency >= ENOUGH_MS) return
      const next = Math.min(REQUEST_MOST_BYTES, room - moved)
      if (next < size) return
      size = next
    }
  }
  await steps("down", Math.min(plan.mode === "full" ? TEST_MOST_BYTES / 2 : TEST_MOST_BYTES, dayRoom))
  const down = rateOf(test.down, latency)
  if (down !== undefined) test.downMbps = down
  if (plan.mode === "full" && test.failed === undefined) {
    await steps("up", Math.min(TEST_MOST_BYTES, dayRoom) - test.bytes)
    const up = rateOf(test.up, latency)
    if (up !== undefined) test.upMbps = up
  }
  return test
}

const claimId = (): string => Math.random().toString(36).slice(2, 10)

export type TestResult = { test?: NetTest; history: NetHistory; busy?: true }

// A test with its claim: the file says a test is on, the session reads it
// back to be sure it is its own, tests, and writes the result. An automatic
// one that another session ran meanwhile, or any one while another runs, is
// not run.
export async function testNow(get: NetGet, files: SharedFiles, options: { now: number; mode: NetMode; by: "auto" | "asked" }): Promise<TestResult> {
  const { now, by } = options
  const before = pruned(historyOf(await files.read(NET_FILE)), now)
  if (isInFlight(before, now)) return { history: before, busy: true }
  if (by === "auto" && (options.mode === "off" || now < nextTestAt(before))) return { history: before }
  const id = claimId()
  await files.write(NET_FILE, serialized({ ...before, claim: { at: now, id } }))
  const held = historyOf(await files.read(NET_FILE))
  if (held.claim?.id !== id) return { history: pruned(held, now), busy: true }
  const test = await runTest(get, { now, mode: options.mode === "full" ? "full" : "light", by, dayBytes: dayOf(held, now).bytes })
  const after = historyOf(await files.read(NET_FILE))
  const { claim: _, ...rest } = after
  const history = pruned({ ...rest, samples: [...after.samples, ...pending.splice(0)], tests: [...after.tests, test] }, now)
  await files.write(NET_FILE, serialized(history))
  return { test, history }
}

// The feed's load: the noted fetches saved, and a test when one is due.
export async function loadNet(get: NetGet, context: Pick<FeedContext, "now" | "settings" | "shared">): Promise<NetData> {
  const { now } = context
  const mode = modeOf(context.settings)
  const files = context.shared
  if (files === undefined) return { ok: false, now, mode, history: { v: 1, samples: [...pending], tests: [] }, note: "there is no settings folder to keep the history in" }
  try {
    let history = await saveNet(files, now)
    if (mode !== "off" && now >= nextTestAt(history) && !isInFlight(history, now)) history = (await testNow(get, files, { now, mode, by: "auto" })).history
    return { ok: true, now, mode, history }
  } catch (error) {
    return { ok: false, now, mode, history: emptyHistory(), note: String(error) }
  }
}

// ---------- what the scene shows ----------

// How many of a host's answers its row of lights shows.
export const LIGHTS = 6
export type HostLight = { host: string; name: string; lights: { ms: number; failed: boolean }[]; ms?: number }
export type NetView = {
  down?: { mbps: number; at: number; from: "test" | "fetches" }
  up?: { mbps: number; at: number }
  latency?: { ms: number; jitter?: number; at: number; from: "test" | "fetches" }
  offline?: { since: number }
  lastTest?: NetTest
  nextTestAt?: number
  busyTest: boolean
  day: { bytes: number; tests: number }
  hosts: HostLight[]
}

// A short name for a host: its second-level name ("espn", "kalshi", "adsb").
export function hostName(host: string): string {
  if (host === TEST_HOST) return "speed test"
  const parts = host.replace(/:\d+$/, "").split(".").filter(Boolean)
  const name = parts.length >= 3 && (parts[parts.length - 2] ?? "").length <= 3 && (parts[parts.length - 1] ?? "").length <= 2 ? parts[parts.length - 3] : parts.length >= 2 ? parts[parts.length - 2] : parts[0]
  return (name ?? host).slice(0, 10)
}

// The host's own latency: the median of its small answers' times.
function baselines(samples: readonly NetSample[]): Map<string, number> {
  const byHost = new Map<string, number[]>()
  for (const each of samples) {
    if (each.failed === true || (each.bytes !== undefined && each.bytes > SMALL_BYTES)) continue
    byHost.set(each.host, [...(byHost.get(each.host) ?? []), each.ms])
  }
  return new Map([...byHost].map(([host, times]) => [host, median(times) ?? 0]))
}

// The throughput one large answer shows: its size over its time less its
// host's latency, when that leaves a transfer long enough to time.
export function passiveRate(sample: NetSample, baseline: number | undefined): number | undefined {
  if (sample.failed === true || sample.bytes === undefined || sample.bytes < LARGE_BYTES || baseline === undefined) return undefined
  const transfer = sample.ms - baseline
  return transfer >= 2 * SHORTEST_MS ? significant(mbpsOf(sample.bytes, transfer)) : undefined
}

// Latency and jitter from the fetches of the last half hour: the median of
// small answers, and the mean step between one host's consecutive answers,
// so hosts' different distances are not counted as jitter.
export function passiveLatency(samples: readonly NetSample[], now: number, span = 30 * 60_000): { ms: number; jitter?: number; at: number } | undefined {
  const small = samples.filter(each => each.failed !== true && (each.bytes === undefined || each.bytes <= SMALL_BYTES) && each.at >= now - span && each.at <= now)
  const ms = median(small.map(each => each.ms))
  if (ms === undefined) return undefined
  const steps: number[] = []
  const last = new Map<string, number>()
  for (const each of small) {
    const before = last.get(each.host)
    if (before !== undefined) steps.push(Math.abs(each.ms - before))
    last.set(each.host, each.ms)
  }
  const at = Math.max(...small.map(each => each.at))
  return { ms: round1(ms), ...(steps.length === 0 ? {} : { jitter: round1(steps.reduce((sum, step) => sum + step, 0) / steps.length) }), at }
}

// Offline: the newest evidence, within STALE_MS, is a run of answers that did
// not come, from the test or from at least two hosts.
export function offlineOf(history: NetHistory, now: number): { since: number } | undefined {
  const events = [...history.tests.map(test => ({ at: test.at, failed: test.offline === true, host: TEST_HOST })), ...history.samples.map(each => ({ at: each.at, failed: each.failed === true, host: each.host }))].filter(each => each.at <= now).sort((a, b) => b.at - a.at)
  const run: typeof events = []
  for (const each of events) {
    if (!each.failed) break
    run.push(each)
  }
  const newest = run[0]
  const oldest = run[run.length - 1]
  if (newest === undefined || oldest === undefined || now - newest.at > STALE_MS) return undefined
  return run.some(each => each.host === TEST_HOST) || new Set(run.map(each => each.host)).size >= 2 ? { since: oldest.at } : undefined
}

export function netView(data: NetData, now: number): NetView {
  const { history } = data
  const tests = history.tests.filter(test => test.at <= now)
  const lastTest = tests[tests.length - 1]
  const lastDown = [...tests].reverse().find(test => test.downMbps !== undefined)
  const lastLatency = [...tests].reverse().find(test => test.latencyMs !== undefined)
  const lastUp = [...tests].reverse().find(test => test.upMbps !== undefined)
  const recent = history.samples.filter(each => each.at >= now - HISTORY_MS && each.at <= now)
  const base = baselines(recent)
  const rates = recent.filter(each => each.at >= now - 60 * 60_000).flatMap(each => {
    const mbps = passiveRate(each, base.get(each.host))
    return mbps === undefined ? [] : [{ mbps, at: each.at }]
  })
  const passiveDown = rates.length === 0 ? undefined : { mbps: significant(median(rates.map(each => each.mbps)) ?? 0), at: Math.max(...rates.map(each => each.at)) }
  const passive = passiveLatency(recent, now)
  const down =
    lastDown?.downMbps !== undefined && (passiveDown === undefined || lastDown.at >= passiveDown.at)
      ? { mbps: lastDown.downMbps, at: lastDown.at, from: "test" as const }
      : passiveDown === undefined
        ? undefined
        : { ...passiveDown, from: "fetches" as const }
  const latency =
    lastLatency?.latencyMs !== undefined && (passive === undefined || lastLatency.at >= passive.at)
      ? { ms: lastLatency.latencyMs, ...(lastLatency.jitterMs === undefined ? {} : { jitter: lastLatency.jitterMs }), at: lastLatency.at, from: "test" as const }
      : passive === undefined
        ? undefined
        : { ...passive, from: "fetches" as const }
  const offline = offlineOf(history, now)
  // The lights: the speed test's round trips, then each host heard lately,
  // the most recent first, each with its last LIGHTS answers.
  const hosts: HostLight[] = []
  const tested = tests.filter(test => test.at >= now - HISTORY_MS).slice(-LIGHTS)
  if (tested.length > 0) {
    const lights = tested.map(test => ({ ms: test.latencyMs ?? 0, failed: test.latencyMs === undefined }))
    const ms = median(tested.flatMap(test => (test.latencyMs === undefined ? [] : [test.latencyMs])))
    hosts.push({ host: TEST_HOST, name: hostName(TEST_HOST), lights, ...(ms === undefined ? {} : { ms: round1(ms) }) })
  }
  const heard = [...new Set([...recent].reverse().map(each => each.host))]
  for (const host of heard.slice(0, 5 - hosts.length)) {
    const answers = recent.filter(each => each.host === host).slice(-LIGHTS)
    const ms = median(answers.filter(each => each.failed !== true).map(each => each.ms))
    hosts.push({ host, name: hostName(host), lights: answers.map(each => ({ ms: each.ms, failed: each.failed === true })), ...(ms === undefined ? {} : { ms: round1(ms) }) })
  }
  return {
    ...(down === undefined ? {} : { down }),
    ...(lastUp?.upMbps === undefined ? {} : { up: { mbps: lastUp.upMbps, at: lastUp.at } }),
    ...(latency === undefined ? {} : { latency }),
    ...(offline === undefined ? {} : { offline }),
    ...(lastTest === undefined ? {} : { lastTest }),
    ...(data.mode === "off" ? {} : { nextTestAt: Math.max(now, nextTestAt(history)) }),
    busyTest: isInFlight(history, now),
    day: dayOf(history, now),
    hosts,
  }
}

// ---------- words ----------

const fx = (value: number): string => (Math.round(value * 10) / 10).toString()
const fx2 = (value: number): string => (Math.round(value * 100) / 100).toString()
const esc = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")

// 0.512, 4.27, 38.4, 212, 1,240
export function mbpsText(mbps: number): string {
  if (!Number.isFinite(mbps)) return "—"
  if (mbps >= 1000) return Math.round(mbps).toLocaleString("en-US")
  return String(significant(mbps))
}
export const msText = (ms: number): string => (!Number.isFinite(ms) ? "—" : ms >= 1000 ? `${fx(ms / 1000)} s` : ms < 10 ? `${fx(ms)} ms` : `${Math.round(ms)} ms`)
export function bytesText(bytes: number): string {
  if (bytes >= 1e9) return `${fx(bytes / 1e9)} GB`
  if (bytes >= 1e6) return `${fx(bytes / 1e6)} MB`
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} kB`
  return `${Math.round(bytes)} B`
}
export function clockText(ms: number): string {
  const at = new Date(ms)
  const hours = at.getHours()
  return `${hours % 12 === 0 ? 12 : hours % 12}:${String(at.getMinutes()).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`
}

// ---------- palettes ----------

type Palette = { top: string; low: string; ink: string; dim: string; rule: string; track: string; down: string; up: string; lat: string; good: string; fair: string; poor: string; wire: string; halo: string }
// Night in deep slate with a cyan line for download, violet for upload and
// amber for latency; the printed version in ink on cream, after the DSN scene.
const NIGHT: Palette = { top: "#060a10", low: "#0e1724", ink: "#e6edf3", dim: "#9aa8b6", rule: "#8fb0d6", track: "#1e2b3b", down: "#5cc8ff", up: "#c39bff", lat: "#ffcf70", good: "#5fd38d", fair: "#ffb45e", poor: "#ff6b6b", wire: "#26364a", halo: "#08101a" }
const PAPER: Palette = { top: "#f5f1e8", low: "#e9e2d1", ink: "#1f2a37", dim: "#4c5563", rule: "#6b7a8f", track: "#d8cfba", down: "#0a6ea8", up: "#7a3fb0", lat: "#9c5410", good: "#1f7a45", fair: "#a86400", poor: "#b3302a", wire: "#cdc2aa", halo: "#f2ede2" }

function colorRules(p: Palette): string {
  return (
    `.nt{stop-color:${p.top}}.nl{stop-color:${p.low}}` +
    `.ik{fill:${p.ink}}.dm{fill:${p.dim}}.rl{stroke:${p.rule};stroke-opacity:.25}.tk{stroke:${p.track}}` +
    `.ik,.dm,.dn,.up,.pr,.lt{stroke:${p.halo};stroke-width:3px;stroke-linejoin:round;paint-order:stroke}` +
    `.dn{fill:${p.down}}.dns{stroke:${p.down}}.up{fill:${p.up}}.ups{stroke:${p.up}}` +
    `.lt{fill:${p.lat}}.lts{stroke:${p.lat}}.ltb{fill:${p.lat};fill-opacity:.32}.es{fill:${p.down};fill-opacity:.7}` +
    `.gd{fill:${p.good}}.fr{fill:${p.fair}}.pr{fill:${p.poor}}.prs{stroke:${p.poor}}` +
    `.wr{stroke:${p.wire}}.pk{stroke:${p.down}}.pu{stroke:${p.up}}.pq{stroke:${p.dim};stroke-opacity:.5}.hb{fill:${p.halo}}`
  )
}

// ---------- layout ----------

// The gutters beside the chat that the app's chrome leaves alone, in percent
// of the window (src/AGENT-RULES.md): the dial in the left, the history in
// the right, each one tall panel.
const LEFT = { x: 11, width: 14 }
const RIGHT = { x: 79, width: 13 }
const ROW = { y: 9, height: 77 }
// Each panel's own drawing space, shaped near its gutter's at 1440 by 900, so
// that its smallest type (12.5) is drawn at 12.5 px or more there.
export const LEFT_W = 196
export const RIGHT_W = 180
export const PANEL_H = 620
export const SMALLEST = 12.5
// Rough widths of a character, as a share of the type size, for wrapping.
const SANS = 0.54

const nested = (box: { x: number; width: number }, width: number, body: string): string =>
  `<svg x="${box.x}%" y="${ROW.y}%" width="${box.width}%" height="${ROW.height}%" viewBox="0 0 ${width} ${PANEL_H}" preserveAspectRatio="xMidYMin meet">${body}</svg>`

const text = (cls: string, x: number, y: number, size: number, words: string, anchor: "start" | "middle" | "end" = "start"): string =>
  `<text class="${cls}" x="${fx(x)}" y="${fx(y)}" font-size="${size}"${anchor === "start" ? "" : ` text-anchor="${anchor}"`}>${esc(words)}</text>`

function wrapped(line: string, chars: number): string[] {
  const out: string[] = []
  let current = ""
  for (const word of line.split(" ")) {
    if (current !== "" && `${current} ${word}`.length > chars) {
      out.push(current)
      current = word
    } else current = current === "" ? word : `${current} ${word}`
  }
  if (current !== "") out.push(current)
  return out
}

// ---------- the dial ----------

// The dial reads 1 to 1000 Mbps on a log scale over 240 degrees.
const CX = 98
const CY = 158
const R = 76
const SWEEP = 240
const dialT = (mbps: number): number => Math.min(1, Math.max(0, Math.log10(Math.max(1, mbps)) / 3))
const angleOf = (t: number): number => -SWEEP / 2 + SWEEP * t
const pointAt = (degrees: number, radius: number): [number, number] => [CX + radius * Math.sin((degrees * Math.PI) / 180), CY - radius * Math.cos((degrees * Math.PI) / 180)]
function arc(from: number, to: number, radius: number): string {
  const [x0, y0] = pointAt(from, radius)
  const [x1, y1] = pointAt(to, radius)
  return `M${fx(x0)} ${fx(y0)}A${radius} ${radius} 0 ${to - from > 180 ? 1 : 0} 1 ${fx(x1)} ${fx(y1)}`
}

function dialPanel(view: NetView, data: NetData): string {
  let svg = text("ik caps strong", 4, 20, 14, "INTERNET SPEED") + text("dm", 4, 40, SMALLEST, "your line, measured")
  // the track, its ticks and the decades
  svg += `<path class="tk" d="${arc(-SWEEP / 2, SWEEP / 2, R)}" fill="none" stroke-width="9" stroke-linecap="round"/>`
  let ticks = ""
  for (const decade of [1, 10, 100]) {
    for (const step of [2, 5]) {
      const degrees = angleOf(dialT(decade * step))
      const [x0, y0] = pointAt(degrees, R + 7)
      const [x1, y1] = pointAt(degrees, R + 10)
      ticks += `M${fx(x0)} ${fx(y0)}L${fx(x1)} ${fx(y1)}`
    }
  }
  for (const [mbps, label] of [[1, "1"], [10, "10"], [100, "100"], [1000, "1000"]] as const) {
    const degrees = angleOf(dialT(mbps))
    const [x0, y0] = pointAt(degrees, R + 7)
    const [x1, y1] = pointAt(degrees, R + 14)
    ticks += `M${fx(x0)} ${fx(y0)}L${fx(x1)} ${fx(y1)}`
    const [lx, ly] = pointAt(degrees, R - 24)
    svg += text("dm mono", lx, ly + 4.5, SMALLEST, label, "middle")
  }
  svg += `<path class="rl" d="${ticks}" stroke-width="1.6" stroke-opacity=".6" fill="none"/>`
  svg += text("dm", CX, CY + 30, SMALLEST, "Mbps", "middle")
  const isOffline = view.offline !== undefined
  const down = view.down
  if (down !== undefined && !isOffline) {
    const degrees = angleOf(dialT(down.mbps))
    if (degrees > -SWEEP / 2 + 0.5) svg += `<path class="dns" d="${arc(-SWEEP / 2, degrees, R)}" fill="none" stroke-width="9" stroke-linecap="round"/>`
  }
  if (view.up !== undefined && !isOffline) {
    const [ux, uy] = pointAt(angleOf(dialT(view.up.mbps)), R)
    svg += `<circle class="up" cx="${fx(ux)}" cy="${fx(uy)}" r="5"/>`
  }
  // at rest the needle is shorter, clear of the dial's "1"
  const isResting = down === undefined || isOffline
  const [nx, ny] = pointAt(angleOf(isResting ? 0 : dialT(down.mbps)), isResting ? R - 36 : R - 12)
  svg += `<path class="${down === undefined || isOffline ? "pq" : "dns"}" d="M${CX} ${CY}L${fx(nx)} ${fx(ny)}" stroke-width="3.2" stroke-linecap="round"/>`
  svg += `<circle class="${down === undefined || isOffline ? "dm" : "dn"}" cx="${CX}" cy="${CY}" r="6"/><circle class="hb" cx="${CX}" cy="${CY}" r="2.4"/>`

  // the numbers under it
  let y = 252
  if (isOffline && view.offline !== undefined) {
    svg += text("pr strong", CX, y, 30, "OFFLINE", "middle")
    svg += text("dm", CX, (y += 24), SMALLEST, `no answer since ${clockText(view.offline.since)}`, "middle")
    svg += text("dm", CX, (y += 19), SMALLEST, "the history is kept", "middle")
    if (down !== undefined) svg += text("dm", CX, (y += 19), SMALLEST, `last: ${mbpsText(down.mbps)} Mbps, ${clockText(down.at)}`, "middle")
  } else if (down === undefined) {
    svg += text("ik strong", CX, y, 30, "—", "middle")
    for (const line of wrapped(data.mode === "off" ? "no download measured yet: tests are off" : "the first test runs in a moment", 27)) svg += text("dm", CX, (y += 20), SMALLEST, line, "middle")
  } else {
    svg += text("ik strong", CX, y, 38, mbpsText(down.mbps), "middle")
    svg += text("dm", CX, (y += 22), SMALLEST, down.from === "test" ? "Mbps download" : "Mbps, estimated", "middle")
    if (view.up !== undefined) svg += text("up", CX, (y += 22), 14, `↑ ${mbpsText(view.up.mbps)} Mbps upload`, "middle")
  }
  y = Math.max(y + 16, 318)
  svg += `<path class="rl" d="M14 ${y}H182" stroke-width="1"/>`
  svg += text("dm caps", CX, (y += 24), SMALLEST, "LATENCY", "middle")
  const latency = view.latency
  if (latency === undefined) svg += text("ik strong", CX, (y += 32), 26, "—", "middle")
  else {
    svg += text(isOffline ? "dm strong" : "lt strong", CX, (y += 32), 26, msText(latency.ms), "middle")
    svg += text("dm", CX, (y += 20), SMALLEST, latency.jitter === undefined ? "jitter not known yet" : `± ${msText(latency.jitter)} jitter`, "middle")
  }
  y += 14
  svg += `<path class="rl" d="M14 ${y}H182" stroke-width="1"/>`
  // where the numbers come from, and when the next test is
  const lines: [string, string][] = []
  const at = down?.at ?? latency?.at
  const from = down?.from ?? latency?.from
  if (at !== undefined) lines.push(["dm", `${from === "test" ? "speed test" : "from the mod's fetches"}, ${clockText(at)}`])
  if (data.mode === "off") lines.push(["dm", "tests off: /themes net light"])
  else if (view.busyTest) lines.push(["dm", "a test is running"])
  else if (view.nextTestAt !== undefined) lines.push(["dm", `${data.mode === "full" ? "next, with upload:" : "next test"} ${clockText(view.nextTestAt)}`])
  for (const [cls, line] of lines) for (const part of wrapped(line, 27)) svg += text(cls, CX, (y += 20), SMALLEST, part, "middle")
  svg += text("dm caps", CX, (y += 28), SMALLEST, "TEST DATA TODAY", "middle")
  svg += text("ik", CX, (y += 20), 14, view.day.tests === 0 ? "none yet" : `${bytesText(view.day.bytes)} in ${view.day.tests} test${view.day.tests === 1 ? "" : "s"}`, "middle")
  svg += text("dm", CX, (y += 19), SMALLEST, `at most ${TEST_MOST_BYTES / 1e6} MB a test`, "middle")
  if (data.note !== undefined && !data.ok) for (const part of wrapped(data.note, 27).slice(0, 2)) svg += text("pr", CX, (y += 19), SMALLEST, part, "middle")
  if (view.lastTest?.note !== undefined) for (const part of wrapped(view.lastTest.note, 27).slice(0, 3)) svg += text("dm", CX, (y += 19), SMALLEST, part, "middle")
  return svg
}

// ---------- the history ----------

// The plots run from X0 to X1; their scales sit right of them, to EDGE, where
// no bar or line reaches.
const X0 = 8
const X1 = 146
const EDGE = 172
const BARS = { top: 72, bottom: 212 }
const LAT = { top: 262, bottom: 362 }

function historyPanel(view: NetView, data: NetData, now: number): string {
  const start = now - HISTORY_MS
  const xOf = (at: number) => X0 + ((X1 - X0) * (at - start)) / HISTORY_MS
  const tests = data.history.tests.filter(test => test.at >= start && test.at <= now)
  const samples = data.history.samples.filter(each => each.at >= start && each.at <= now)
  let svg = text("ik caps strong", X0, 20, 13, "LAST 6 HOURS")
  const hasUp = tests.some(test => test.upMbps !== undefined)
  svg += `<rect class="dn" x="${X0}" y="32" width="9" height="9" rx="1.5" stroke-width="0"/>` + text("dm", X0 + 14, 41, SMALLEST, "download")
  svg += hasUp ? `<rect class="up" x="${X0 + 82}" y="32" width="9" height="9" rx="1.5"/>${text("dm", X0 + 96, 41, SMALLEST, "upload")}` : `<circle class="es" cx="${X0 + 86.5}" cy="36.5" r="2.4"/>${text("dm", X0 + 94, 41, SMALLEST, "estimated")}`
  // throughput, log scale, a bar per test, a ring per large answer
  const yOf = (mbps: number) => BARS.bottom - ((BARS.bottom - BARS.top) * dialT(mbps))
  let grid = ""
  for (const [mbps, label] of [[1, "1"], [10, "10"], [100, "100"], [1000, "1k"]] as const) {
    const y = yOf(mbps)
    grid += `M${X0} ${fx(y)}H${X1}`
    svg += text("dm mono", EDGE, y + 4.5, SMALLEST, label, "end")
  }
  svg += text("dm", EDGE, BARS.top - 12, SMALLEST, "Mbps", "end")
  svg += `<path class="rl" d="${grid}" stroke-width="1"/>`
  let downBars = ""
  let upBars = ""
  let failed = ""
  for (const test of tests) {
    const x = xOf(test.at)
    if (test.downMbps !== undefined) downBars += `M${fx(x - 1)} ${BARS.bottom}V${fx(Math.min(BARS.bottom - 2, yOf(test.downMbps)))}`
    if (test.upMbps !== undefined) upBars += `M${fx(x + 1.2)} ${BARS.bottom}V${fx(Math.min(BARS.bottom - 2, yOf(test.upMbps)))}`
    if (test.downMbps === undefined && test.failed !== undefined) failed += `M${fx(x)} ${BARS.bottom - 7}v7`
  }
  if (downBars !== "") svg += `<path class="dns" d="${downBars}" stroke-width="2"/>`
  if (upBars !== "") svg += `<path class="ups" d="${upBars}" stroke-width="2"/>`
  if (failed !== "") svg += `<path class="prs" d="${failed}" stroke-width="2.4"/>`
  const base = baselines(samples)
  let rings = ""
  for (const each of samples) {
    const mbps = passiveRate(each, base.get(each.host))
    if (mbps !== undefined) rings += `<circle cx="${fx(xOf(each.at))}" cy="${fx(yOf(mbps))}" r="1.5"/>`
  }
  if (rings !== "") svg += `<g class="es">${rings}</g>`

  // latency, a line with its jitter as a band
  svg += text("dm caps", X0, LAT.top - 22, SMALLEST, "LATENCY")
  svg += `<rect class="ltb" x="${X0 + 74}" y="${LAT.top - 31}" width="12" height="9" rx="1.5"/>` + text("dm", X0 + 90, LAT.top - 22, SMALLEST, "± jitter")
  type Point = { at: number; ms: number; jitter: number }
  const points: Point[] = tests.flatMap(test => (test.latencyMs === undefined ? [] : [{ at: test.at, ms: test.latencyMs, jitter: test.jitterMs ?? 0 }]))
  // ten-minute stretches of fetches with no test in them
  for (let slot = start; slot < now; slot += 10 * 60_000) {
    if (points.some(point => point.at >= slot && point.at < slot + 10 * 60_000)) continue
    const found = passiveLatency(samples, slot + 10 * 60_000, 10 * 60_000)
    if (found !== undefined) points.push({ at: found.at, ms: found.ms, jitter: found.jitter ?? 0 })
  }
  points.sort((a, b) => a.at - b.at)
  const top = Math.max(50, ...points.map(point => point.ms + point.jitter))
  const scale = [50, 100, 200, 500, 1000, 2000, 5000].find(each => each >= top) ?? 5000
  const lyOf = (ms: number) => LAT.bottom - ((LAT.bottom - LAT.top) * Math.min(ms, scale)) / scale
  svg += `<path class="rl" d="M${X0} ${LAT.top}H${X1}M${X0} ${fx(lyOf(scale / 2))}H${X1}M${X0} ${LAT.bottom}H${X1}" stroke-width="1"/>`
  svg += text("dm", EDGE, LAT.top - 12, SMALLEST, "ms", "end")
  for (const value of [scale, scale / 2, 0]) svg += text("dm mono", EDGE, lyOf(value) + 4.5, SMALLEST, scale >= 1000 && value > 0 ? `${value / 1000}s` : String(value), "end")
  // runs broken where nothing was measured for half an hour
  const runs: Point[][] = []
  for (const point of points) {
    const run = runs[runs.length - 1]
    const last = run?.[run.length - 1]
    if (run === undefined || last === undefined || point.at - last.at > 30 * 60_000) runs.push([point])
    else run.push(point)
  }
  for (const run of runs) {
    const first = run[0]
    if (first === undefined) continue
    if (run.length === 1) {
      svg += `<circle class="lt" cx="${fx(xOf(first.at))}" cy="${fx(lyOf(first.ms))}" r="2.4" stroke-width="0"/>`
      continue
    }
    const upper = run.map(point => `${fx(xOf(point.at))} ${fx(lyOf(point.ms + point.jitter))}`)
    const lower = [...run].reverse().map(point => `${fx(xOf(point.at))} ${fx(lyOf(Math.max(0, point.ms - point.jitter)))}`)
    svg += `<path class="ltb" d="M${upper.join("L")}L${lower.join("L")}Z"/>`
    svg += `<path class="lts" d="M${run.map(point => `${fx(xOf(point.at))} ${fx(lyOf(point.ms))}`).join("L")}" fill="none" stroke-width="2" stroke-linejoin="round"/>`
  }
  svg += text("dm mono", X0, LAT.bottom + 20, SMALLEST, "−6 h") + text("dm mono", (X0 + X1) / 2, LAT.bottom + 20, SMALLEST, "−3 h", "middle") + text("dm mono", X1, LAT.bottom + 20, SMALLEST, "now", "end")

  // the lights: each host's last answers, newest on the right
  let y = LAT.bottom + 54
  svg += text("dm caps", X0, y, SMALLEST, "ANSWER TIMES")
  if (view.hosts.length === 0) {
    for (const line of wrapped(data.mode === "off" ? "nothing heard yet: no live scene has fetched, and tests are off" : "nothing heard yet", 24)) svg += text("dm", X0, (y += 19), SMALLEST, line)
    return svg
  }
  y += 8
  for (const host of view.hosts) {
    y += 26
    svg += text("ik", X0, y, SMALLEST, host.name)
    host.lights.forEach((light, index) => {
      const x = 92 + (LIGHTS - host.lights.length + index) * 6
      const cls = light.failed ? "prs" : light.ms < 200 ? "gd" : light.ms < 800 ? "fr" : "pr"
      svg += light.failed ? `<circle class="prs" cx="${x}" cy="${y - 4.5}" r="2" fill="none" stroke-width="1.2"/>` : `<circle class="${cls}" cx="${x}" cy="${y - 4.5}" r="2.4"/>`
    })
    svg += text("dm mono", EDGE, y, SMALLEST, host.ms === undefined ? "—" : msText(host.ms), "end")
  }
  return svg
}

// ---------- the background ----------

// Packets along a wire at the foot of the window, download flowing left
// toward the dial and upload right, each at a pace set by its measured rate:
// 14 units a second times log2(1 + Mbps), so a slow line drifts and a fast
// one runs, rounded to two figures so a redraw rarely changes it. One moving
// element a lane, a row of evenly spaced packets slid by one spacing.
const SPACING = 56
export const laneSeconds = (mbps: number): number => significant(SPACING / (14 * Math.log2(1 + Math.max(0.05, mbps))), 2)

function lanes(view: NetView, now: number): { svg: string; css: string } {
  const row = (y: number) => {
    let d = ""
    for (let x = -2 * SPACING; x <= 1600 + 2 * SPACING; x += SPACING) d += `M${x} ${y}h7`
    return d
  }
  const moving = view.offline === undefined
  const seconds = now / 1000
  const ys = view.up === undefined ? [45] : [36, 54]
  let svg = `<path class="wr" d="${ys.map(y => `M-200 ${y}H1800`).join("")}" stroke-width="1.2"/>`
  let css = "@keyframes nd{to{transform:translateX(-56px)}}@keyframes nu{from{transform:translateX(-56px)}to{transform:translateX(0)}}"
  const lane = (cls: string, y: number, mbps: number | undefined, name: string) => {
    if (mbps === undefined || !moving) return `<path class="pq" d="${row(y)}" stroke-width="4" stroke-linecap="round"/>`
    const period = laneSeconds(mbps)
    css += `.${name}{animation:${name === "ld" ? "nd" : "nu"} ${period}s linear -${fx2(seconds % period)}s infinite}`
    return `<path class="${cls} ${name}" d="${row(y)}" stroke-width="4" stroke-linecap="round"/>`
  }
  svg += lane("pk", ys[0] ?? 45, view.down?.mbps, "ld")
  if (view.up !== undefined) svg += lane("pu", ys[1] ?? 54, view.up.mbps, "lu")
  return { svg, css }
}

// The whole backdrop, for the moment it is drawn.
export function renderNet(data: NetData, look: FeedLook, now: number = data.now): string {
  const view = netView(data, now)
  const moving = lanes(view, now)
  const colors = look === "dark" ? colorRules(NIGHT) : look === "light" ? colorRules(PAPER) : `${colorRules(PAPER)}@media (prefers-color-scheme: dark){${colorRules(NIGHT)}}`
  const style =
    "text{font-family:ui-sans-serif,system-ui,-apple-system,Helvetica,Arial,sans-serif}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}" +
    ".caps{letter-spacing:.14em}.strong{font-weight:600}" +
    colors +
    moving.css +
    // Without motion the packets rest where they are drawn.
    "@media (prefers-reduced-motion: reduce){*{animation:none!important}}"
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><style>${style}</style>` +
    `<defs><linearGradient id="net-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="nt"/><stop offset="1" class="nl"/></linearGradient>` +
    `<linearGradient id="net-band" x1="0" y1="0" x2="1" y2="0"><stop offset="0" class="nl" stop-opacity="0"/><stop offset=".12" class="nl" stop-opacity=".55"/>` +
    `<stop offset=".88" class="nl" stop-opacity=".55"/><stop offset="1" class="nl" stop-opacity="0"/></linearGradient></defs>` +
    `<rect width="100%" height="100%" fill="url(#net-sky)"/>` +
    `<svg x="0" y="88%" width="100%" height="9%" viewBox="0 0 1600 90" preserveAspectRatio="xMidYMid slice">${moving.svg}</svg>` +
    nested(LEFT, LEFT_W, dialPanel(view, data)) +
    nested(RIGHT, RIGHT_W, historyPanel(view, data, now)) +
    `<rect x="24%" y="0" width="56%" height="100%" fill="url(#net-band)"/></svg>`
  )
}
